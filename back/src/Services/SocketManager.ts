import crypto from "crypto";
import type {
    ErrorScreenMessage,
    ZoneMessage,
    AskPositionMessage,
    BanUserMessage,
    BatchToPusherRoomMessage,
    EditMapCommandMessage,
    EditMapCommandsArrayMessage,
    EmoteEventMessage,
    EmotePromptMessage,
    FollowAbortMessage,
    FollowConfirmationMessage,
    FollowRequestMessage,
    ItemEventMessage,
    ItemStateMessage,
    JitsiJwtAnswer,
    JitsiJwtQuery,
    JoinBBBMeetingAnswer,
    JoinBBBMeetingQuery,
    JoinRoomMessage,
    KickOffMessage,
    LockGroupPromptMessage,
    PlayerDetailsUpdatedMessage,
    QueryMessage,
    RoomDescription,
    RoomsList,
    SendEventQuery,
    SendUserMessage,
    BroadcastMeta,
    SetPlayerDetailsMessage,
    SubToPusherRoomMessage,
    UpdateMapToNewestWithKeyMessage,
    UploadCopiesAnswer,
    UploadCopiesQuery,
    UpdateSpaceMetadataMessage,
    UpdateSpaceUserMessage,
    UserMovesMessage,
    VariableMessage,
    Zone as ProtoZone,
    PublicEvent,
    PrivateEvent,
    LeaveSpaceMessage,
    JoinSpaceMessage,
    ExternalModuleMessage,
    SyncSpaceUsersMessage,
    SpaceQueryMessage,
    AddSpaceUserToNotifyMessage,
    DeleteSpaceUserToNotifyMessage,
    AbortQueryMessage,
} from "@workadventure/messages";
import {
    AnswerMessage,
    RoomJoinedMessage,
    UserJoinedZoneMessage,
    FilterType,
    AskPositionMessage_AskType,
} from "@workadventure/messages";
import { hasPermission, Permission } from "@workadventure/shared-utils/src/Permissions/permissions";
import Jwt from "jsonwebtoken";
import BigbluebuttonJs from "bigbluebutton-js";
import Debug from "debug";
import * as Sentry from "@sentry/node";
import { z } from "zod";
import type { ServiceError } from "@grpc/grpc-js";
import { asError } from "catch-unknown";
import { GameRoom } from "../Model/GameRoom";
import type { UserSocket } from "../Model/User";
import { User } from "../Model/User";
import { ProtobufUtils } from "../Model/Websocket/ProtobufUtils";
import { Group } from "../Model/Group";
import { GROUP_RADIUS, MINIMUM_DISTANCE } from "../Enum/EnvironmentVariable";
import type { Movable } from "../Model/Movable";
import type { PositionInterface } from "../Model/PositionInterface";
import type { EventSocket, RoomSocket, VariableSocket } from "../RoomManager";
import type { Zone, ZonePosition } from "../Model/Zone";
import type { Admin } from "../Model/Admin";
import { Space } from "../Model/Space";
import type { SpacesWatcher } from "../Model/SpacesWatcher";
import { eventProcessor } from "../Model/EventProcessorInit";
import { gaugeManager } from "./GaugeManager";
import { clientEventsEmitter } from "./ClientEventsEmitter";
import { getMapStorageClient } from "./MapStorageClient";
import { describeRoom } from "./RoomDescription";
import { emitError } from "./MessageHelpers";
import { cpuTracker } from "./CpuTracker";
import { isValidEmote } from "./EmoteValidator";

const debug = Debug("socketmanager");

function emitZoneMessage(subMessage: SubToPusherRoomMessage, socket: RoomSocket): void {
    // TODO: should we batch those every 100ms?
    const batchMessage: BatchToPusherRoomMessage = {
        payload: [subMessage],
    };
    socket.write(batchMessage);
}

// How long a lookup waits for a room's missing WAM before going on without it.
const WAM_RECOVERY_WAIT_MS = 2_000;

/** A join still under way: `sendOut` is set when its player is banned or turned away meanwhile. */
type PendingJoin = { sendOut?: (room: GameRoom, user: User) => void };

/** How long a told rule is also given to whoever arrives: far longer than the way from the door into the room. */
const JUST_TOLD_MS = 60 * 1000;

export class SocketManager {
    /**
     * Helper to generate a SubToPusherRoomMessage zoneMessage
     */
    private static toZoneMessage(
        zonePosition: ZonePosition,
        zonePayload: ZoneMessage["message"]
    ): SubToPusherRoomMessage {
        return {
            message: {
                $case: "zoneMessage",
                zoneMessage: {
                    x: zonePosition.x,
                    y: zonePosition.y,
                    message: zonePayload,
                },
            },
        };
    }
    /**
     * List of rooms already loaded (note: never use this directly).
     * It is only here for the very specific getAllRooms case that needs to return all available rooms
     * without waiting for pending rooms.
     */
    private resolvedRooms = new Map<string, GameRoom>();
    // List of rooms (or rooms in process of loading).
    private roomsPromises = new Map<string, PromiseLike<GameRoom>>();
    // Room url => the rule just told for it, for whoever was still on their way in
    private readonly rulesJustTold = new Map<string, { openTo: string; roomPrivate?: boolean; toldAt: number }>();

    // `room uuid` => the joins still under way, counted from before the room itself is loaded
    private readonly joining = new Map<string, Set<PendingJoin>>();

    // Who is still on their way into a room. They are not in it yet, but it must not be let go under them.
    private arriving = new Map<GameRoom, number>();
    private released = new WeakSet<GameRoom>();
    // Rooms given a variable through the room API. One that is not persisted lives only in the room, so neither a failed
    // arrival nor the end of a listener lets such a room go.
    private readonly setFromOutside = new WeakSet<GameRoom>();

    private spaces = new Map<string, Space>();

    public async handleJoinRoom(
        socket: UserSocket,
        joinRoomMessage: JoinRoomMessage
    ): Promise<{ room: GameRoom; user: User }> {
        //join new previous room
        const { room, user } = await this.joinRoom(socket, joinRoomMessage);
        // Banned or turned away on their way in: already sent out, so nothing more goes to them
        if (user.disconnected) return { room, user };
        // Their door may have been answered before the rule changed, and they were not inside to be told
        const told = this.rulesJustTold.get(joinRoomMessage.roomId);
        if (told && Date.now() - told.toldAt < JUST_TOLD_MS) {
            const { openTo, roomPrivate } = told;
            user.write({ $case: "roomRuleMessage", roomRuleMessage: { openTo, roomPrivate, held: true } });
        }
        try {
            return await this.sendRoomJoinedMessage(socket, joinRoomMessage, room, user);
        } catch (e) {
            // The user is already in the room (and possibly in a bubble), but the caller never gets it back when the
            // join fails, so nothing would ever remove it: it would stay as an invisible "ghost" until back restarts.
            // This happens when map-storage cannot be reached, for instance while it is being redeployed.
            this.leaveRoom(room, user);
            throw e;
        }
    }

    private async sendRoomJoinedMessage(
        socket: UserSocket,
        joinRoomMessage: JoinRoomMessage,
        room: GameRoom,
        user: User
    ): Promise<{ room: GameRoom; user: User }> {
        const lastCommandId = joinRoomMessage.lastCommandId;
        let commandsToApply: EditMapCommandMessage[] | undefined = undefined;

        if (room.wamUrl) {
            const updateMapToNewestWithKeyMessage: UpdateMapToNewestWithKeyMessage = {
                mapKey: room.wamUrl,
                updateMapToNewestMessage: {
                    commandId: lastCommandId,
                },
            };

            commandsToApply = await new Promise<EditMapCommandMessage[]>((resolve, reject) => {
                getMapStorageClient().handleUpdateMapToNewestMessage(
                    updateMapToNewestWithKeyMessage,
                    (err: ServiceError | null, message: EditMapCommandsArrayMessage) => {
                        if (err) {
                            emitError(user.socket, err);
                            reject(err);
                            return;
                        }
                        resolve(message.editMapCommands);
                    }
                );
            });
        }

        if (!socket.writable) {
            console.warn("Socket was aborted");
            return {
                room,
                user,
            };
        }

        let editMapCommandsArrayMessage: EditMapCommandsArrayMessage | undefined = undefined;
        if (commandsToApply) {
            editMapCommandsArrayMessage = {
                editMapCommands: commandsToApply,
            };
        }

        const itemStateMessage: ItemStateMessage[] = [];
        for (const [itemId, item] of room.getItemsState().entries()) {
            itemStateMessage.push({
                itemId: itemId,
                stateJson: JSON.stringify(item),
            });
        }

        const variables = await room.getVariablesForTags(user.tags);
        const variablesMessage: VariableMessage[] = [];

        for (const [name, value] of variables.entries()) {
            variablesMessage.push({
                name: name,
                value: value,
            });
        }

        const playerVariables = user.getVariables().getVariables();
        const playerVariablesMessage: VariableMessage[] = [];

        for (const [name, value] of playerVariables.entries()) {
            playerVariablesMessage.push({
                name: name,
                value: value.value,
            });
        }

        // Read last, and again if everyone was told newer rules meanwhile: this user got those already, and the
        // reply must not put earlier ones back over them. Nothing may be awaited between this and the write.
        // After 5 reads that were each overtaken, the reply refuses and everyone is told again once it is sent.
        let areaPolicyVersion: number;
        let areaPolicy: Awaited<ReturnType<GameRoom["getAreaSpacePolicyFor"]>>;
        let objectSounds: Awaited<ReturnType<GameRoom["getObjectSounds"]>>;
        let reads = 0;
        do {
            areaPolicyVersion = room.areaPolicyVersion;
            // eslint-disable-next-line no-await-in-loop -- each read must follow the one it replaces
            areaPolicy = await room.getAreaSpacePolicyFor(user);
            // eslint-disable-next-line no-await-in-loop -- read after the rules, so that both are current
            objectSounds = await room.getObjectSounds();
        } while (areaPolicyVersion !== room.areaPolicyVersion && ++reads < 5);
        const outdated = areaPolicyVersion !== room.areaPolicyVersion;

        const roomJoinedMessage: Partial<RoomJoinedMessage> = {
            tag: joinRoomMessage.tag,
            userRoomToken: joinRoomMessage.userRoomToken,
            characterTextures: joinRoomMessage.characterTextures,
            companionTexture: joinRoomMessage.companionTexture,
            canEdit: joinRoomMessage.canEdit,
            permissions: user.permissions.toString(),
            editMapCommandsArrayMessage,
            item: itemStateMessage,
            variable: variablesMessage,
            currentUserId: user.id,
            activatedInviteUser: user.activatedInviteUser != undefined ? user.activatedInviteUser : true,
            applications: user.applications ?? [],
            playerVariable: playerVariablesMessage,
            megaphoneSettings: {
                ...room.getMegaphoneSettingsFor(user.tags, user.permissions),
                ...areaPolicy,
                ...(outdated ? { areaSpacesUnknown: true } : {}),
            },
            areaPropertyVariable: room.getAreaPropertyVariables(),
            objectSounds,
        };

        user.write({
            $case: "roomJoinedMessage",
            roomJoinedMessage: RoomJoinedMessage.fromPartial(roomJoinedMessage),
        });
        if (outdated) {
            void room.sendMegaphoneSettingsToUsers();
        }

        return {
            room,
            user,
        };
    }

    handleUserMovesMessage(room: GameRoom, user: User, userMoves: UserMovesMessage) {
        const position = userMoves.position;

        // If CPU is high, let's drop messages of users moving (we will only dispatch the final position)
        if (cpuTracker.isOverHeating() && userMoves.position?.moving === true) {
            return;
        }

        if (position === undefined) {
            throw new Error("Position not found in message");
        }
        const viewport = userMoves.viewport;
        if (viewport === undefined) {
            throw new Error("Viewport not found in message");
        }

        // update position in the world
        room.updatePosition(user, ProtobufUtils.toPointInterface(position));
        //room.setViewport(client, client.viewport);
    }

    handleSetPlayerDetails(room: GameRoom, user: User, playerDetailsMessage: SetPlayerDetailsMessage) {
        room.updatePlayerDetails(user, playerDetailsMessage);
    }

    handleItemEvent(room: GameRoom, user: User, itemEventMessage: ItemEventMessage) {
        const itemEvent = ProtobufUtils.toItemEvent(itemEventMessage);

        // Let's send the event without using the SocketIO room.
        // TODO: move this in the GameRoom class.
        for (const user of room.getUsers().values()) {
            user.emitInBatch({
                message: {
                    $case: "itemEventMessage",
                    itemEventMessage,
                },
            });
        }

        room.setItemState(itemEvent.itemId, itemEvent.state);
    }

    handleVariableEvent(room: GameRoom, user: User, variableMessage: VariableMessage): Promise<void> {
        return room.setVariable(variableMessage.name, variableMessage.value, user);
    }

    async readVariable(roomUrl: string, variable: string): Promise<string | undefined> {
        const room = await this.getOrCreateRoom(roomUrl);
        // Info: Admin tag is given to bypass the tags checking
        const variables = await room.getVariablesForTags(undefined);
        return variables.get(variable);
    }

    async saveVariable(roomUrl: string, variable: string, newValue: string): Promise<void> {
        // Held while the value is written, so that nobody leaving takes the room from under it.
        await this.enterRoom(roomUrl, (room) => {
            this.setFromOutside.add(room);
            return room.setVariable(variable, newValue, "RoomApi");
        });
    }

    leaveRoom(room: GameRoom, user: User) {
        // leave previous room and world
        try {
            //user leave previous world
            room.leave(user);
            this.cleanupRoomIfEmpty(room);
        } finally {
            clientEventsEmitter.clientLeaveSubject.next({ clientUUid: user.uuid, roomId: room.roomUrl });
        }
    }

    async getOrCreateRoom(roomId: string): Promise<GameRoom> {
        // Recover in place: a resident may still be in this room. Look up the promise *after* the
        // check in case the last user left and the room was removed while waiting for storage.
        const recovery = this.resolvedRooms.get(roomId)?.recoverWamIfMissing();
        if (recovery) {
            // Failure to restore an overlay must not block access to an already running room. Nor may a slow
            // store: recovery goes on by itself and tells everyone in the room when it succeeds.
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
                recovery.catch((error) => console.warn("Could not restore the room's WAM", error)),
                new Promise<void>((resolve) => {
                    timer = setTimeout(resolve, WAM_RECOVERY_WAIT_MS);
                }),
            ]);
            clearTimeout(timer);
        }
        //check and create new room
        let roomPromise = this.roomsPromises.get(roomId);
        if (roomPromise === undefined) {
            roomPromise = GameRoom.create(
                roomId,
                (user: User, group: Group) => {
                    this.joinWebRtcRoom(user, group);
                },
                (user: User, group: Group) => {
                    this.disConnectedUser(user, group);
                },
                MINIMUM_DISTANCE,
                GROUP_RADIUS,
                (thing: Movable, currentZone: ZonePosition, fromZone: Zone | null, listener: RoomSocket) => {
                    this.onZoneEnter(thing, currentZone, fromZone, listener);
                },
                (thing: Movable, currentZone: ZonePosition, position: PositionInterface, listener: RoomSocket) =>
                    this.onClientMove(thing, currentZone, position, listener),
                (thing: Movable, currentZone: ZonePosition, newZone: Zone | null, listener: RoomSocket) =>
                    this.onClientLeave(thing, currentZone, newZone, listener),
                (emoteEventMessage: EmoteEventMessage, currentZone: ZonePosition, listener: RoomSocket) =>
                    this.onEmote(emoteEventMessage, currentZone, listener),
                (currentZone: ZonePosition, groupId: number, listener: RoomSocket) => {
                    this.onLockGroup(currentZone, groupId, listener, roomPromise).catch((e) => {
                        console.error("An error happened while handling a lock group event:", e);
                        Sentry.captureException(e);
                    });
                },
                (
                    currentZone: ZonePosition,
                    playerDetailsUpdatedMessage: PlayerDetailsUpdatedMessage,
                    listener: RoomSocket
                ) => this.onPlayerDetailsUpdated(currentZone, playerDetailsUpdatedMessage, listener),
                (currentZone: ZonePosition, group: Group, listener: RoomSocket) => {
                    this.onUserEntersOrLeavesBubble(currentZone, group, listener);
                }
            )
                .then((gameRoom) => {
                    gaugeManager.incNbRoomGauge();
                    this.resolvedRooms.set(roomId, gameRoom);
                    return gameRoom;
                })
                .catch((e) => {
                    this.roomsPromises.delete(roomId);
                    throw e;
                });
            this.roomsPromises.set(roomId, roomPromise);
        }
        return roomPromise;
    }

    /** Finds the room and brings someone into it, without it emptying and being dropped on the way. */
    private async enterRoom<T>(
        roomId: string,
        enter: (room: GameRoom) => T | Promise<T>
    ): Promise<{ room: GameRoom; result: T }> {
        const room = await this.getOrCreateRoom(roomId);
        // It may have been let go between being found and this line running.
        if (this.released.has(room)) return this.enterRoom(roomId, enter);
        this.arriving.set(room, (this.arriving.get(room) ?? 0) + 1);
        try {
            return { room, result: await enter(room) };
        } finally {
            const others = (this.arriving.get(room) ?? 1) - 1;
            if (others > 0) this.arriving.set(room, others);
            else this.arriving.delete(room);
            this.cleanupUnlessSetFromOutside(room);
        }
    }

    private async joinRoom(
        socket: UserSocket,
        joinRoomMessage: JoinRoomMessage
    ): Promise<{ room: GameRoom; user: User }> {
        const roomId = joinRoomMessage.roomId;

        // Somebody banned or turned away from here on is not in the room yet: it is done as soon as they are
        const key = `${roomId} ${joinRoomMessage.userUuid}`;
        const pending: PendingJoin = {};
        const sameJoins = this.joining.get(key) ?? new Set<PendingJoin>();
        this.joining.set(key, sameJoins.add(pending));
        try {
            //join world
            const { room, result: user } = await this.enterRoom(roomId, (room) => room.join(socket, joinRoomMessage));

            clientEventsEmitter.clientJoinSubject.next({ clientUUid: user.uuid, roomId: roomId });
            pending.sendOut?.(room, user);

            return { room, user };
        } finally {
            sameJoins.delete(pending);
            if (sameJoins.size === 0) this.joining.delete(key);
        }
    }

    private onZoneEnter(thing: Movable, currentZone: ZonePosition, fromZone: Zone | null, listener: RoomSocket) {
        if (thing instanceof User) {
            const subMessage = SocketManager.toUserJoinedZoneMessage(thing, currentZone, fromZone);
            emitZoneMessage(subMessage, listener);
            //listener.emitInBatch(subMessage);
        } else if (thing instanceof Group) {
            this.emitCreateUpdateGroupEvent(listener, currentZone, fromZone, thing);
        } else {
            console.error("Unexpected type for Movable.");
            Sentry.captureException("Unexpected type for Movable.");
        }
    }

    private static toUserJoinedZoneMessage(
        user: User,
        currentZone: ZonePosition,
        fromZone?: Zone | null
    ): SubToPusherRoomMessage {
        if (!Number.isInteger(user.id)) {
            throw new Error(`clientUser.userId is not an integer ${user.id}`);
        }
        const userJoinedZoneMessage: Partial<UserJoinedZoneMessage> = {
            userId: user.id,
            userUuid: user.uuid,
            name: user.name,
            availabilityStatus: user.getAvailabilityStatus(),
            characterTextures: user.characterTextures,
            position: ProtobufUtils.toPositionMessage(user.getPosition()),
            chatID: user.chatID,
        };
        if (fromZone) {
            userJoinedZoneMessage.fromZone = SocketManager.toProtoZone(fromZone);
        }
        if (user.visitCardUrl) {
            userJoinedZoneMessage.visitCardUrl = user.visitCardUrl;
        }
        userJoinedZoneMessage.companionTexture = user.companionTexture;
        const outlineColor = user.getOutlineColor();
        if (outlineColor === undefined) {
            userJoinedZoneMessage.hasOutline = false;
        } else {
            userJoinedZoneMessage.hasOutline = true;
            userJoinedZoneMessage.outlineColor = outlineColor;
        }
        userJoinedZoneMessage.variables = {};
        for (const entry of user.getVariables().getVariables().entries()) {
            const key = entry[0];
            const value = entry[1].value;
            const isPublic = entry[1].isPublic;
            if (isPublic) {
                userJoinedZoneMessage.variables[key] = value;
            }
        }
        userJoinedZoneMessage.sayMessage = user.getSayMessage();

        return SocketManager.toZoneMessage(currentZone, {
            $case: "userJoinedZoneMessage",
            userJoinedZoneMessage: UserJoinedZoneMessage.fromPartial(userJoinedZoneMessage),
        });
    }

    private onClientMove(
        thing: Movable,
        currentZone: ZonePosition,
        position: PositionInterface,
        listener: RoomSocket
    ): void {
        if (thing instanceof User) {
            // Note: the position parameter is not used because the thing has already been User.setPosition
            const posMsg = ProtobufUtils.toPositionMessage(thing.getPosition());
            /*const posMsg = ProtobufUtils.toPositionMessage({
                x: position.x,
                y: position.y,
                direction: "down",
                moving: false,
            });*/
            emitZoneMessage(
                SocketManager.toZoneMessage(currentZone, {
                    $case: "userMovedMessage",
                    userMovedMessage: {
                        userId: thing.id,
                        position: posMsg,
                    },
                }),
                listener
            );
        } else if (thing instanceof Group) {
            this.emitCreateUpdateGroupEvent(listener, currentZone, null, thing);
        } else {
            console.error("Unexpected type for Movable.");
            Sentry.captureException("Unexpected type for Movable.");
        }
    }

    private onClientLeave(thing: Movable, currentZone: ZonePosition, newZone: Zone | null, listener: RoomSocket) {
        if (thing instanceof User) {
            this.emitUserLeftEvent(listener, currentZone, thing.id, newZone);
        } else if (thing instanceof Group) {
            this.emitDeleteGroupEvent(listener, currentZone, thing.getId(), newZone);
        } else {
            console.error("Unexpected type for Movable.");
            Sentry.captureException("Unexpected type for Movable.");
        }
    }

    private onUserEntersOrLeavesBubble(currentZone: ZonePosition, group: Group, client: RoomSocket) {
        emitZoneMessage(
            SocketManager.toZoneMessage(currentZone, {
                $case: "groupUsersUpdateMessage",
                groupUsersUpdateMessage: {
                    groupId: group.getId(),
                    userIds: group.getUsers().map((user) => user.id),
                },
            }),
            client
        );
    }

    private onEmote(emoteEventMessage: EmoteEventMessage, currentZone: ZonePosition, client: RoomSocket) {
        // Ideally, we should pass the position of the concerned user
        emitZoneMessage(
            SocketManager.toZoneMessage(currentZone, {
                $case: "emoteEventMessage",
                emoteEventMessage,
            }),
            client
        );
    }

    private async onLockGroup(
        currentZone: ZonePosition,
        groupId: number,
        client: RoomSocket,
        roomPromise: PromiseLike<GameRoom> | undefined
    ): Promise<void> {
        if (!roomPromise) {
            return;
        }
        const group = (await roomPromise).getGroupById(groupId);
        if (!group) {
            return;
        }
        this.emitCreateUpdateGroupEvent(client, currentZone, null, group);
    }

    private onPlayerDetailsUpdated(
        currentZone: ZonePosition,
        playerDetailsUpdatedMessage: PlayerDetailsUpdatedMessage,
        client: RoomSocket
    ) {
        // Ideally, we should pass the position of the concerned user
        emitZoneMessage(
            SocketManager.toZoneMessage(currentZone, {
                $case: "playerDetailsUpdatedMessage",
                playerDetailsUpdatedMessage,
            }),
            client
        );
    }

    private emitCreateUpdateGroupEvent(
        client: RoomSocket,
        currentZone: ZonePosition,
        fromZone: Zone | null,
        group: Group
    ): void {
        const position = group.getPosition();
        emitZoneMessage(
            SocketManager.toZoneMessage(currentZone, {
                $case: "groupUpdateZoneMessage",
                groupUpdateZoneMessage: {
                    groupId: group.getId(),
                    position: {
                        x: Math.floor(position.x),
                        y: Math.floor(position.y),
                    },
                    groupSize: group.getSize,
                    fromZone: SocketManager.toProtoZone(fromZone),
                    locked: group.isLocked(),
                    userIds: group.getUsers().map((user) => user.id),
                },
            }),
            client
        );
    }

    private emitDeleteGroupEvent(
        client: RoomSocket,
        currentZone: ZonePosition,
        groupId: number,
        newZone: Zone | null
    ): void {
        emitZoneMessage(
            SocketManager.toZoneMessage(currentZone, {
                $case: "groupLeftZoneMessage",
                groupLeftZoneMessage: {
                    groupId,
                    toZone: SocketManager.toProtoZone(newZone),
                },
            }),
            client
        );
    }

    private emitUserLeftEvent(
        client: RoomSocket,
        currentZone: ZonePosition,
        userId: number,
        newZone: Zone | null
    ): void {
        emitZoneMessage(
            SocketManager.toZoneMessage(currentZone, {
                $case: "userLeftZoneMessage",
                userLeftZoneMessage: {
                    userId,
                    toZone: SocketManager.toProtoZone(newZone),
                },
            }),
            client
        );
    }

    private static toProtoZone(zone: Zone | null): ProtoZone | undefined {
        if (zone !== null) {
            return {
                x: zone.x,
                y: zone.y,
            };
        }
        return undefined;
    }

    private joinWebRtcRoom(user: User, group: Group) {
        user.write({
            $case: "joinSpaceRequestMessage",
            joinSpaceRequestMessage: {
                // FIXME: before fixing the fact that spaceName is undefined, let's try to understand why I don't have any info about the user in the error caught above
                spaceName: group.spaceName,
                propertiesToSync: ["cameraState", "microphoneState", "screenSharingState"],
            },
        });
    }

    //disconnect user
    private disConnectedUser(user: User, group: Group) {
        user.write({
            $case: "leaveSpaceRequestMessage",
            leaveSpaceRequestMessage: {
                spaceName: group.spaceName,
            },
        });
    }

    public getWorlds(): Map<string, PromiseLike<GameRoom>> {
        return this.roomsPromises;
    }

    public async handleQueryMessage(gameRoom: GameRoom, user: User, queryMessage: QueryMessage): Promise<void> {
        if (!queryMessage.query) {
            console.error("QueryMessage has no query");
            Sentry.captureException("QueryMessage has no query");
            return;
        }
        const queryCase = queryMessage.query.$case;
        const answerMessage: Partial<AnswerMessage> = {
            id: queryMessage.id,
        };
        const abortController = new AbortController();
        user.queryMessageAbortControllers.set(queryMessage.id, abortController);

        try {
            switch (queryCase) {
                case "jitsiJwtQuery": {
                    const answer = await this.handleQueryJitsiJwtMessage(
                        gameRoom,
                        user,
                        queryMessage.query.jitsiJwtQuery
                    );
                    answerMessage.answer = {
                        $case: "jitsiJwtAnswer",
                        jitsiJwtAnswer: answer,
                    };
                    break;
                }
                case "joinBBBMeetingQuery": {
                    const answer = await this.handleJoinBBBMeetingMessage(
                        gameRoom,
                        user,
                        queryMessage.query.joinBBBMeetingQuery
                    );
                    answerMessage.answer = {
                        $case: "joinBBBMeetingAnswer",
                        joinBBBMeetingAnswer: answer,
                    };
                    break;
                }
                case "uploadCopiesQuery": {
                    answerMessage.answer = {
                        $case: "uploadCopiesAnswer",
                        uploadCopiesAnswer: await this.handleUploadCopiesQuery(
                            gameRoom,
                            user,
                            queryMessage.query.uploadCopiesQuery
                        ),
                    };
                    break;
                }
                case "sendEventQuery": {
                    // TODO: in the future, if the event system is abused, we can throttle message by user id, here.
                    this.handleSendEventQuery(gameRoom, user, queryMessage.query.sendEventQuery);
                    answerMessage.answer = {
                        $case: "sendEventAnswer",
                        sendEventAnswer: {},
                    };
                    break;
                }
                case "iceServersQuery":
                case "embeddableWebsiteQuery":
                case "roomTagsQuery":
                case "roomsFromSameWorldQuery":
                case "roomsFromSameUniverseQuery":
                case "friendsListQuery":
                case "friendActionQuery":
                case "friendSearchQuery":
                case "friendSettingsQuery":
                case "ringQuery":
                case "ringReplyQuery":
                case "searchMemberQuery":
                case "getMemberQuery":
                case "searchTagsQuery":
                case "chatMembersQuery":
                case "chatPersonQuery":
                case "oauthRefreshTokenQuery":
                case "joinSpaceQuery":
                case "leaveSpaceQuery":
                case "mapStorageJwtQuery":
                case "enterChatRoomAreaQuery": {
                    break;
                }
                default: {
                    const _exhaustiveCheck: never = queryCase;
                }
            }
        } catch (e) {
            const error = asError(e);
            console.error("An error happened while answering a query:", e);
            Sentry.captureException(`An error happened while answering a query: ${error.message}`, {
                extra: { queryKind: queryMessage.query?.$case, userId: user.id, roomId: gameRoom.roomUrl },
            });
            answerMessage.answer = {
                $case: "error",
                error: {
                    message: error.message,
                },
            };
        } finally {
            user.queryMessageAbortControllers.delete(queryMessage.id);
        }

        user.write({
            $case: "answerMessage",
            answerMessage: AnswerMessage.fromPartial(answerMessage),
        });
    }

    /**
     * Where an upload is placed, room by room, asked of map-storage with this person's rights: only someone who could
     * delete the upload is told (#1690).
     */
    private handleUploadCopiesQuery(
        gameRoom: GameRoom,
        user: User,
        uploadCopiesQuery: UploadCopiesQuery
    ): Promise<UploadCopiesAnswer> {
        const mapKey = gameRoom.wamUrl;
        if (!mapKey) {
            return Promise.reject(new Error("WAM file url is undefined. Cannot read the uploads without WAM file."));
        }
        return new Promise<UploadCopiesAnswer>((resolve, reject) => {
            getMapStorageClient().handleUploadCopiesQuery(
                {
                    mapKey,
                    id: uploadCopiesQuery.id,
                    connectedUserTags: user.tags,
                    userCanEdit: user.canEdit,
                    userUUID: user.uuid,
                },
                (err: ServiceError | null, answer: UploadCopiesAnswer) => {
                    if (err) {
                        reject(asError(err));
                        return;
                    }
                    resolve(answer);
                }
            );
        });
    }

    /** The rooms this back holds that are one of these map files. */
    public getLoadedRoomsByWamUrl(wamUrls: string[]): GameRoom[] {
        // Compared as the web address parser writes them, so a room whose name has a space or another special
        // character is found however its address was written.
        const normalize = (url: string): string => {
            try {
                return new URL(url).href;
            } catch {
                return url;
            }
        };
        const urls = new Set(wamUrls.map(normalize));
        return [...this.resolvedRooms.values()].filter(
            (room) => room.wamUrl !== undefined && urls.has(normalize(room.wamUrl))
        );
    }

    public handleAbortQueryMessage(room: GameRoom, user: User, abortQueryMessage: AbortQueryMessage) {
        const controller = user.queryMessageAbortControllers.get(abortQueryMessage.id);
        if (controller) {
            controller.abort();
        }
    }

    public async handleQueryJitsiJwtMessage(
        gameRoom: GameRoom,
        user: User,
        queryJitsiJwtMessage: JitsiJwtQuery
    ): Promise<JitsiJwtAnswer> {
        const jitsiRoom = queryJitsiJwtMessage.jitsiRoom;
        const jitsiSettings = gameRoom.getJitsiSettings();

        if (jitsiSettings === undefined || !jitsiSettings.secret) {
            throw new Error("You must set the SECRET_JITSI_KEY key to the secret to generate JWT tokens for Jitsi.");
        }

        // Let's see if the current client has moderator rights
        let isAdmin = false;
        if (hasPermission(user.permissions, Permission.MODERATE_CALLS)) {
            isAdmin = true;
        } else {
            const moderatorTag = await gameRoom.getModeratorTagForJitsiRoom(jitsiRoom);
            if (moderatorTag && user.tags.includes(moderatorTag)) {
                isAdmin = true;
            }
        }

        const jwt = Jwt.sign(
            {
                aud: "jitsi",
                context: {
                    user: {
                        id: user.id,
                        name: user.name,
                    },
                    features: {
                        livestreaming: isAdmin,
                        recording: isAdmin,
                    },
                },
                iss: jitsiSettings.iss,
                sub: jitsiSettings.url,
                room: jitsiRoom,
                moderator: isAdmin,
            },
            jitsiSettings.secret,
            {
                expiresIn: "1d",
                algorithm: "HS256",
                header: {
                    alg: "HS256",
                    typ: "JWT",
                },
            }
        );

        return {
            jwt,
            url: jitsiSettings.url,
        };
    }

    public async handleJoinBBBMeetingMessage(
        gameRoom: GameRoom,
        user: User,
        joinBBBMeetingQuery: JoinBBBMeetingQuery
    ): Promise<JoinBBBMeetingAnswer> {
        const meetingId = joinBBBMeetingQuery.meetingId;
        const localMeetingId = joinBBBMeetingQuery.localMeetingId;
        const meetingName = joinBBBMeetingQuery.meetingName;
        const bbbSettings = gameRoom.getBbbSettings();

        if (bbbSettings === undefined) {
            throw new Error(
                "Unable to join the conference because either " +
                    "the BBB_URL or BBB_SECRET environment variables are not set."
            );
        }

        // Let's see if the current client has moderator rights
        let isAdmin = false;
        if (hasPermission(user.permissions, Permission.MODERATE_CALLS)) {
            isAdmin = true;
        } else {
            const moderatorTag = await gameRoom.getModeratorTagForBbbMeeting(localMeetingId);
            if (moderatorTag && user.tags.includes(moderatorTag)) {
                isAdmin = true;
            } else if (moderatorTag === undefined) {
                // If the bbbMeetingAdminTag is not set, everyone is a moderator.
                isAdmin = true;
            }
        }

        if (bbbSettings === undefined || !bbbSettings.secret) {
            throw new Error("You must set the SECRET_BBB_KEY key to the secret to generate JWT tokens for BBB.");
        }

        const api = BigbluebuttonJs.api(bbbSettings.url, bbbSettings.secret);
        // It seems bbb-api is limiting password length to 50 chars
        const maxPWLen = 50;
        const attendeePW = crypto
            .createHmac("sha256", bbbSettings.secret)
            .update(`attendee-${meetingId}`)
            .digest("hex")
            .slice(0, maxPWLen);
        const moderatorPW = crypto
            .createHmac("sha256", bbbSettings.secret)
            .update(`moderator-${meetingId}`)
            .digest("hex")
            .slice(0, maxPWLen);

        // This is idempotent, so we call it on each join in order to be sure that the meeting exists.
        const createOptions = { attendeePW, moderatorPW, record: true };
        const createURL = api.administration.create(meetingName, meetingId, createOptions);
        await BigbluebuttonJs.http(createURL);

        const joinParams: Record<string, string> = {};

        // XXX: figure out how to know if the user has admin status and use the moderatorPW
        // in that case
        const clientURL = api.administration.join(user.name, meetingId, isAdmin ? moderatorPW : attendeePW, {
            ...joinParams,
            userID: user.id,
            joinViaHtml5: true,
        });
        debug(
            `User "${user.name}" (${user.uuid}) joined the BBB meeting "${meetingName}" as ${
                isAdmin ? "Admin" : "Participant"
            }.`
        );

        return {
            meetingId,
            clientURL,
        };
    }

    public handleSendUserMessage(user: User, sendUserMessageToSend: SendUserMessage) {
        user.write({
            $case: "sendUserMessage",
            sendUserMessage: sendUserMessageToSend,
        });
    }

    public handleBanUserMessage(room: GameRoom, user: User, banUserMessageToSend: BanUserMessage) {
        user.write({
            $case: "sendUserMessage",
            sendUserMessage: banUserMessageToSend,
        });

        setTimeout(() => {
            // Let's leave the room now.
            room.leave(user);
            // Let's close the connection when the user is banned.
            user.socket.end();
        }, 10000);
    }

    public async addZoneListener(call: RoomSocket, roomId: string, x: number, y: number): Promise<void> {
        const room = await this.roomsPromises.get(roomId);
        if (!room) {
            throw new Error("In addZoneListener, could not find room with id '" + roomId + "'");
        }

        const things = room.addZoneListener(call, x, y);

        const batchMessage: BatchToPusherRoomMessage = {
            payload: [],
        };

        for (const thing of things) {
            if (thing instanceof User) {
                const subMessage = SocketManager.toUserJoinedZoneMessage(thing, { x, y });
                batchMessage.payload.push(subMessage);
            } else if (thing instanceof Group) {
                const position = thing.getPosition();
                batchMessage.payload.push(
                    SocketManager.toZoneMessage(
                        { x, y },
                        {
                            $case: "groupUpdateZoneMessage",
                            groupUpdateZoneMessage: {
                                groupId: thing.getId(),
                                position: ProtobufUtils.toPointMessage(position),
                                groupSize: thing.getSize,
                                fromZone: undefined,
                                locked: thing.isLocked(),
                                userIds: thing.getUsers().map((user) => user.id),
                            },
                        }
                    )
                );
            } else {
                console.error("Unexpected type for Movable returned by setViewport");
                Sentry.captureException("Unexpected type for Movable returned by setViewport");
            }
        }

        call.write(batchMessage);
    }

    async removeZoneListener(call: RoomSocket, roomId: string, x: number, y: number): Promise<void> {
        const room = await this.roomsPromises.get(roomId);
        if (!room) {
            console.warn("In removeZoneListener, could not find room with id '" + roomId + "'");
            return;
        }

        room.removeZoneListener(call, x, y);
        this.cleanupRoomIfEmpty(room);
    }

    async addRoomListener(call: RoomSocket, roomId: string) {
        await this.enterRoom(roomId, (room) => room.addRoomListener(call));

        /*const batchMessage = new BatchToPusherRoomMessage();

        call.write(batchMessage);*/
    }

    async removeRoomListener(call: RoomSocket, roomId: string) {
        const room = await this.roomsPromises.get(roomId);
        // Gone with its last listener already: a connection can report its end more than once.
        if (!room) return;

        room.removeRoomListener(call);
        this.cleanupUnlessSetFromOutside(room);
    }

    async addVariableListener(call: VariableSocket) {
        await this.enterRoom(call.request.room, (room) => room.addVariableListener(call));
    }

    async removeVariableListener(call: VariableSocket) {
        const room = await this.roomsPromises.get(call.request.room);
        if (!room) {
            throw new Error("In removeVariableListener, could not find room with id '" + call.request.room + "'");
        }

        room.removeVariableListener(call);

        this.cleanupRoomIfEmpty(room);
    }

    public async handleJoinAdminRoom(admin: Admin, roomId: string): Promise<GameRoom> {
        const { room } = await this.enterRoom(roomId, (room) => room.adminJoin(admin));

        return room;
    }

    public leaveAdminRoom(room: GameRoom, admin: Admin) {
        room.adminLeave(admin);
        this.cleanupRoomIfEmpty(room);
    }

    private cleanupUnlessSetFromOutside(room: GameRoom): void {
        if (!this.setFromOutside.has(room)) this.cleanupRoomIfEmpty(room);
    }

    private cleanupRoomIfEmpty(room: GameRoom): void {
        // A room already dropped must not take a newer one at the same address with it.
        if (this.resolvedRooms.get(room.roomUrl) !== room || this.arriving.has(room) || !room.isEmpty()) return;
        this.roomsPromises.delete(room.roomUrl);
        this.resolvedRooms.delete(room.roomUrl);
        this.released.add(room);
        gaugeManager.decNbRoomGauge();
        debug('Room is empty. Deleting room "%s"', room.roomUrl);
    }

    public async sendAdminMessage(roomId: string, recipientUuid: string, message: string, type: string): Promise<void> {
        const room = await this.roomsPromises.get(roomId);
        if (!room) {
            console.error(
                "In sendAdminMessage, could not find room with id '" +
                    roomId +
                    "'. Maybe the room was closed a few milliseconds ago and there was a race condition?"
            );
            Sentry.captureException(
                "In sendAdminMessage, could not find room with id '" +
                    roomId +
                    "'. Maybe the room was closed a few milliseconds ago and there was a race condition?"
            );
            return;
        }

        const recipients = room.getUsersByUuid(recipientUuid);
        if (recipients.size === 0) {
            console.error(
                "In sendAdminMessage, could not find user with id '" +
                    recipientUuid +
                    "'. Maybe the user left the room a few milliseconds ago and there was a race condition?"
            );
            Sentry.captureException(
                "In sendAdminMessage, could not find the user. Maybe the user left the room a few milliseconds ago and there was a race condition?"
            );
            return;
        }

        for (const recipient of recipients) {
            recipient.write({
                $case: "sendUserMessage",
                sendUserMessage: {
                    message,
                    type,
                },
            });
        }
    }

    /** A room's "Who can enter" changed: the pusher of everybody inside is told, and shows them to others by it. */
    public async tellRoomRule(roomId: string, openTo: string, roomPrivate?: boolean): Promise<void> {
        const now = Date.now();
        for (const [id, { toldAt }] of this.rulesJustTold) {
            if (now - toldAt >= JUST_TOLD_MS) this.rulesJustTold.delete(id);
        }
        // Only a rule that keeps something back is held for latecomers. One that lifts it is not: a room closed again
        // while empty is told to nobody, and their door knows better than what was last said here.
        if (openTo || roomPrivate) this.rulesJustTold.set(roomId, { openTo, roomPrivate, toldAt: now });
        else this.rulesJustTold.delete(roomId);
        const room = await this.roomsPromises.get(roomId);
        for (const user of room?.getUsers().values() ?? []) {
            user.write({ $case: "roomRuleMessage", roomRuleMessage: { openTo, roomPrivate } });
        }
    }

    public async banUser(
        roomId: string,
        recipientUuid: string,
        message: string,
        errorScreen?: ErrorScreenMessage
    ): Promise<void> {
        const sendOut = (room: GameRoom, recipient: User): void => {
            // Let's leave the room now.
            room.leave(recipient);

            // Let's close the connection when the user is banned, or turned away from a room closed to them.
            // Sent straight to the socket: for one still on their way in it would be held back, then lost.
            recipient.socket.write({
                message: errorScreen
                    ? { $case: "errorScreenMessage", errorScreenMessage: errorScreen }
                    : { $case: "banUserMessage", banUserMessage: { message, type: "banned" } },
            });
            recipient.socket.end();
        };

        // Marked before anything is waited for: who is still joining was let in by the old rule
        const joining = this.joining.get(`${roomId} ${recipientUuid}`);
        for (const pending of joining ?? []) pending.sendOut = sendOut;
        const wasJoining = !!joining?.size;

        const room = await this.roomsPromises.get(roomId);
        if (!room) {
            console.error(
                "In banUser, could not find room with id '" +
                    roomId +
                    "'. Maybe the room was closed a few milliseconds ago and there was a race condition?"
            );
            Sentry.captureException(
                "In banUser, could not find room with id '" +
                    roomId +
                    "'. Maybe the room was closed a few milliseconds ago and there was a race condition?"
            );
            return;
        }

        const recipients = new Set(room.getUsersByUuid(recipientUuid));
        if (recipients.size === 0 && !wasJoining) {
            // Turning away names whoever may not be there, a Brick that is already gone included: nothing to report
            if (errorScreen) {
                return;
            }
            console.error(
                "In banUser, could not find user with id '" +
                    recipientUuid +
                    "'. Maybe the user left the room a few milliseconds ago and there was a race condition?"
            );
            Sentry.captureException(
                "In banUser, could not find the user. Maybe the user left the room a few milliseconds ago and there was a race condition?"
            );
            return;
        }

        for (const recipient of recipients) sendOut(room, recipient);
    }

    async sendAdminRoomMessage(roomId: string, message: string, type: string, broadcast?: BroadcastMeta) {
        const room = await this.roomsPromises.get(roomId);
        if (!room) {
            //todo: this should cause the http call to return a 500
            console.error(
                "In sendAdminRoomMessage, could not find room with id '" +
                    roomId +
                    "'. Maybe the room was closed a few milliseconds ago and there was a race condition?"
            );
            Sentry.captureException(
                "In sendAdminRoomMessage, could not find room with id '" +
                    roomId +
                    "'. Maybe the room was closed a few milliseconds ago and there was a race condition?"
            );
            return;
        }

        room.getUsers().forEach((recipient) => {
            recipient.write({
                $case: "sendUserMessage",
                sendUserMessage: {
                    message,
                    type,
                    broadcast,
                },
            });
        });
    }

    async dispatchWorldFullWarning(roomId: string): Promise<void> {
        const room = await this.roomsPromises.get(roomId);
        if (!room) {
            //todo: this should cause the http call to return a 500
            console.error(
                "In dispatchWorldFullWarning, could not find room with id '" +
                    roomId +
                    "'. Maybe the room was closed a few milliseconds ago and there was a race condition?"
            );
            Sentry.captureException(
                "In dispatchWorldFullWarning, could not find room with id '" +
                    roomId +
                    "'. Maybe the room was closed a few milliseconds ago and there was a race condition?"
            );
            return;
        }

        room.getUsers().forEach((recipient) => {
            recipient.write({
                $case: "worldFullWarningMessage",
                worldFullWarningMessage: {},
            });
        });
    }

    async dispatchRoomRefresh(roomId: string): Promise<void> {
        const room = await this.roomsPromises.get(roomId);
        if (!room) {
            return;
        }

        const versionNumber = await room.incrementVersion();
        room.getUsers().forEach((recipient) => {
            recipient.write({
                $case: "refreshRoomMessage",
                refreshRoomMessage: {
                    roomId,
                    versionNumber,
                },
            });
        });
    }

    handleEmoteEventMessage(room: GameRoom, user: User, emotePromptMessage: EmotePromptMessage) {
        if (!isValidEmote(emotePromptMessage.emote)) {
            debug("Invalid emote received. Dropping message.");
            return;
        }
        room.emitEmoteEvent(user, {
            emote: emotePromptMessage.emote,
            actorUserId: user.id,
        });
    }

    handleFollowRequestMessage(room: GameRoom, user: User, message: FollowRequestMessage) {
        // Everyone else in the bubble is asked at once. Remember who, so that cancelling (or the time running out)
        // reaches the same people and a late answer is ignored.
        user.startFollowRequest(user.group?.getUsers().filter((currentUser) => currentUser !== user) ?? []);
        room.sendToOthersInGroupIncludingUser(user, {
            message: {
                $case: "followRequestMessage",
                followRequestMessage: {
                    ...message,
                    leader: user.id,
                },
            },
        });
    }

    handleFollowConfirmationMessage(room: GameRoom, user: User, message: FollowConfirmationMessage) {
        const leader = room.getUserById(message.leader);
        if (!leader) {
            const message = `Could not follow user "{message.getLeader()}" in room "{room.roomUrl}".`;
            console.info(message, "Maybe the user just left.");
            return;
        }

        // A "yes" after the request was cancelled or timed out starts nothing. The sender's screen may already show
        // them following: tell them the request is over.
        if (!leader.takeFollowRequestAnswer(user)) {
            user.socket.write({
                message: {
                    $case: "followAbortMessage",
                    followAbortMessage: {
                        leader: leader.id,
                        follower: 0,
                    },
                },
            });
            return;
        }

        // By security, we look at the group leader. If the group leader is NOT the leader in the message,
        // everybody should stop following the group leader (to avoid having 2 group leaders)
        if (user?.group?.leader && user?.group?.leader !== leader) {
            user?.group?.leader?.stopLeading();
        }

        leader.addFollower(user);
    }

    handleFollowAbortMessage(room: GameRoom, user: User, message: FollowAbortMessage) {
        if (user.id === message.leader) {
            // The leader cancels the request or stops leading: the question leaves the screens of those who have not
            // answered yet, and the followers stop following.
            user.cancelFollowRequest();
            user.stopLeading();
        } else {
            // A follower stops following, or someone asked says no: the leader is told.
            const leader = room.getUserById(message.leader);
            leader?.takeFollowRequestAnswer(user);
            leader?.delFollower(user);
        }
    }

    handleLockGroupPromptMessage(room: GameRoom, user: User, message: LockGroupPromptMessage) {
        const group = user.group;
        if (!group) {
            return;
        }
        group.lock(message.lock);
        room.emitLockGroupEvent(user, group.getId());
    }

    handleUpdateMapToNewestMessage(room: GameRoom, user: User, message: UpdateMapToNewestWithKeyMessage) {
        getMapStorageClient().handleUpdateMapToNewestMessage(
            message,
            (err: ServiceError | null, message: EditMapCommandsArrayMessage) => {
                if (err) {
                    emitError(user.socket, err);
                    throw err;
                }
                const commands = message.editMapCommands;
                for (const editMapCommandMessage of commands) {
                    user.emitInBatch({
                        message: {
                            $case: "editMapCommandMessage",
                            editMapCommandMessage,
                        },
                    });
                }
            }
        );
    }

    getAllRooms(): RoomsList {
        const roomsList: RoomDescription[] = [];

        for (const room of this.resolvedRooms.values()) {
            roomsList.push(describeRoom(room.roomUrl, room.getUsers().values()));
        }

        return {
            roomDescription: roomsList,
        };
    }

    handleAskPositionMessage(room: GameRoom, user: User, askPositionMessage: AskPositionMessage) {
        if (room) {
            // A specific avatar of that account when one is asked for (another tab or device of the same person),
            // else the first one found.
            const avatar =
                askPositionMessage.userId !== undefined ? room.getUserById(askPositionMessage.userId) : undefined;
            const userToJoin =
                avatar && avatar.uuid === askPositionMessage.userIdentifier
                    ? avatar
                    : room.getUserByUuid(askPositionMessage.userIdentifier);
            const position = userToJoin?.getPosition();
            if (position && askPositionMessage.askType === AskPositionMessage_AskType.MOVE) {
                user.write({
                    $case: "moveToPositionMessage",
                    moveToPositionMessage: {
                        position: ProtobufUtils.toPositionMessage(position),
                    },
                });
            } else if (userToJoin && position && askPositionMessage.askType === AskPositionMessage_AskType.LOCATE) {
                user.write({
                    $case: "locatePositionMessage",
                    locatePositionMessage: {
                        position: ProtobufUtils.toPositionMessage(position),
                        userId: userToJoin.id,
                        userUuid: userToJoin.uuid,
                    },
                });
            }

            if (room.isEmpty()) {
                // TODO delete room;
            }
        }
    }

    handleJoinSpaceMessage(pusher: SpacesWatcher, joinSpaceMessage: JoinSpaceMessage) {
        let space: Space | undefined = this.spaces.get(joinSpaceMessage.spaceName);
        if (!space) {
            if (joinSpaceMessage.filterType === FilterType.UNRECOGNIZED) {
                throw new Error("Unrecognized filter type when joining space");
            }
            space = new Space(
                joinSpaceMessage.spaceName,
                joinSpaceMessage.filterType,
                eventProcessor,
                joinSpaceMessage.propertiesToSync,
                joinSpaceMessage.world
            );
            this.spaces.set(joinSpaceMessage.spaceName, space);
            clientEventsEmitter.newSpaceSubject.next(space);
        }

        if (space.filterType !== joinSpaceMessage.filterType) {
            throw new Error("Filter type mismatch when joining space");
        }

        pusher.watchSpace(space.name);
        try {
            space.addWatcher(pusher);
        } catch (e) {
            pusher.unwatchSpace(space.name);
            throw e;
        }
    }

    handleLeaveSpaceMessage(pusher: SpacesWatcher, leaveSpaceMessage: LeaveSpaceMessage) {
        const space: Space | undefined = this.spaces.get(leaveSpaceMessage.spaceName);
        if (!space) {
            throw new Error(
                `In handleLeaveSpaceMessage, can't unwatch space ${leaveSpaceMessage.spaceName}, space not found`
            );
        }
        this.removeSpaceWatcher(pusher, space);
    }

    handleUnwatchAllSpaces(pusher: SpacesWatcher) {
        pusher.spacesWatched.forEach((spaceName) => {
            const space = this.spaces.get(spaceName);
            if (!space) {
                console.error(`In handleUnwatchAllSpaces, can't unwatch space ${spaceName}, space not found`);
                return;
            }
            this.removeSpaceWatcher(pusher, space);
        });
    }

    private removeSpaceWatcher(watcher: SpacesWatcher, space: Space) {
        watcher.unwatchSpace(space.name);
        space.removeWatcher(watcher);

        // If there are no more watchers, we delete the space
        if (space.canBeDeleted()) {
            debug("[space] Space %s => deleted", space.name);
            this.spaces.delete(space.name);
            clientEventsEmitter.deleteSpaceSubject.next(space);
        }
    }

    handleUpdateSpaceUserMessage(pusher: SpacesWatcher, updateSpaceUserMessage: UpdateSpaceUserMessage) {
        const updateMask = updateSpaceUserMessage.updateMask;
        if (!updateSpaceUserMessage.user || !updateMask) {
            console.error("UpdateSpaceUserMessage has no user or updateMask");
            Sentry.captureException("UpdateSpaceUserMessage has no user or updateMask");
            return;
        }

        const space = this.spaces.get(updateSpaceUserMessage.spaceName);
        if (!space) {
            console.error("Could not find space to update in UpdateSpaceUserMessage");
            Sentry.captureException("Could not find space to update in UpdateSpaceUserMessage");
            return;
        }

        space.updateUser(pusher, updateSpaceUserMessage.user, updateMask);
    }

    handleUpdateSpaceMetadataMessage(pusher: SpacesWatcher, updateSpaceMetadataMessage: UpdateSpaceMetadataMessage) {
        const space = this.spaces.get(updateSpaceMetadataMessage.spaceName);

        const isMetadata = z.record(z.string(), z.unknown()).safeParse(JSON.parse(updateSpaceMetadataMessage.metadata));
        if (!isMetadata.success) {
            console.error("Metadata is not a valid json object");
            return;
        }

        if (space) {
            space.updateMetadata(pusher, isMetadata.data);
        }
    }

    handleKickSpaceUserMessage(pusher: SpacesWatcher, kickUserMessage: KickOffMessage) {
        const space = this.spaces.get(kickUserMessage.spaceName);
        if (!space) return;
        pusher.write({
            message: {
                $case: "kickOffMessage",
                kickOffMessage: {
                    spaceName: kickUserMessage.spaceName,
                    userId: kickUserMessage.userId,
                },
            },
        });
    }

    handleSyncSpaceUsersMessage(pusher: SpacesWatcher, syncSpaceUsersMessage: SyncSpaceUsersMessage) {
        const { spaceName, users } = syncSpaceUsersMessage;
        const space = this.spaces.get(spaceName);
        if (!space) {
            console.error("Could not find space to sync users in SyncSpaceUsersMessage");
            Sentry.captureException("Could not find space to sync users in SyncSpaceUsersMessage");
            return;
        }
        space.syncUsersFromPusher(pusher, users);
    }

    handlePublicEvent(pusher: SpacesWatcher, publicEvent: PublicEvent) {
        const space = this.spaces.get(publicEvent.spaceName);
        if (!space) {
            throw new Error(`Could not find space ${publicEvent.spaceName} to dispatch public event`);
        }
        space.dispatchPublicEvent(publicEvent);
    }

    handlePrivateEvent(pusher: SpacesWatcher, privateEvent: PrivateEvent) {
        const space = this.spaces.get(privateEvent.spaceName);
        if (!space) {
            throw new Error(`Could not find space ${privateEvent.spaceName} to dispatch public event`);
        }
        space.dispatchPrivateEvent(privateEvent);
    }

    private handleSendEventQuery(gameRoom: GameRoom, user: User, sendEventQuery: SendEventQuery) {
        gameRoom.dispatchEvent(sendEventQuery.name, sendEventQuery.data, user.id, sendEventQuery.targetUserIds);
    }

    async dispatchEvent(roomUrl: string, name: string, value: unknown, targetUserIds: number[]): Promise<void> {
        const roomPromise = this.roomsPromises.get(roomUrl);
        if (!roomPromise) {
            // The room does not exist. No need to instantiate it, there is no one in.
            return Promise.resolve();
        }
        const room = await roomPromise;
        room.dispatchEvent(name, value, "RoomApi", targetUserIds);
    }

    async addEventListener(call: EventSocket) {
        await this.enterRoom(call.request.room, (room) => room.addEventListener(call));
    }

    async removeEventListener(call: EventSocket) {
        const room = await this.roomsPromises.get(call.request.room);
        if (!room) {
            throw new Error("In removeEventListener, could not find room with id '" + call.request.room + "'");
        }

        room.removeEventListener(call);

        this.cleanupRoomIfEmpty(room);
    }

    dispatchGlobalEvent(name: string, value: unknown) {
        for (const room of this.resolvedRooms.values()) {
            room.dispatchEvent(name, value, "RoomApi", []);
        }
    }

    // TODO: connect this.
    handleKickOffUserMessage(user: User, userKickedUuid: string) {
        const group = user.group;
        if (!group) {
            return;
        }
        if (!hasPermission(user.permissions, Permission.MODERATE_CALLS)) {
            return;
        }
        const usersKiked = group.getUsers().filter((user) => user.uuid === userKickedUuid);
        if (usersKiked.length === 0) return;
        for (const userKiked of usersKiked) {
            group.leave(userKiked);
        }
        // TODO fixme to notify only user kiked
        group.setOutOfBounds(true);
    }

    async handleExternalModuleMessage(externalModuleMessage: ExternalModuleMessage) {
        if (!externalModuleMessage.roomId) {
            console.error("externalModuleMessage has no roomId. This feature isn't implemented yet.");
            return;
        }
        if (!externalModuleMessage.recipientUuid) {
            console.error("externalModuleMessage has no recipientUuid. This feature isn't implemented yet.");
            return;
        }
        const roomId = externalModuleMessage.roomId;
        const recipientUuid = externalModuleMessage.recipientUuid;

        const room = await this.roomsPromises.get(externalModuleMessage.roomId);
        if (!room) {
            console.info(
                "In handleExternalModuleMessage, could not find room with id '" +
                    roomId +
                    "'. Maybe the room was closed a few milliseconds ago and there was a race condition?"
            );
            return;
        }

        const recipients = room.getUsersByUuid(recipientUuid);
        if (recipients.size === 0) {
            console.info(
                "In handleExternalModuleMessage, could not find user with id '" +
                    recipientUuid +
                    "'. Maybe the user left the room a few milliseconds ago and there was a race condition?"
            );
            return;
        }

        for (const recipient of recipients) {
            recipient.socket.write({
                message: {
                    $case: "externalModuleMessage",
                    externalModuleMessage: externalModuleMessage,
                },
            });
        }
    }

    /*
     * This function is used to close the connection of the space. for testing purpose.
     */
    closeSpaceConnection(spaceName: string) {
        const space = this.spaces.get(spaceName);
        if (!space) {
            throw new Error(`Space ${spaceName} not found`);
        }
        space.closeAllWatcherConnections();
        this.spaces.delete(spaceName);
        clientEventsEmitter.deleteSpaceSubject.next(space);
    }

    handleSpaceQueryMessage(pusher: SpacesWatcher, spaceQueryMessage: SpaceQueryMessage) {
        const space = this.spaces.get(spaceQueryMessage.spaceName);

        if (!space) {
            throw new Error(`Could not find space ${spaceQueryMessage.spaceName} to handle query`);
        }

        if (!spaceQueryMessage.query) {
            console.error("SpaceQueryMessage has no query");
            Sentry.captureException("SpaceQueryMessage has no query");
            return;
        }

        try {
            const answer = space.handleQuery(pusher, spaceQueryMessage);
            pusher.write({
                message: {
                    $case: "spaceAnswerMessage",
                    spaceAnswerMessage: {
                        id: spaceQueryMessage.id,
                        answer: answer.answer,
                        spaceName: spaceQueryMessage.spaceName,
                    },
                },
            });
        } catch (e) {
            console.error("Error while handling space query", e);
            Sentry.captureException("Error while handling space query");
            return;
        }
    }

    handleAddSpaceUserToNotifyMessage(pusher: SpacesWatcher, addSpaceUserToNotifyMessage: AddSpaceUserToNotifyMessage) {
        const space = this.spaces.get(addSpaceUserToNotifyMessage.spaceName);
        if (!space) {
            throw new Error(`Could not find space ${addSpaceUserToNotifyMessage.spaceName} to add user to notify`);
        }
        if (!addSpaceUserToNotifyMessage.user) {
            throw new Error(`User to add to notify is undefined in AddSpaceUserToNotifyMessage`);
        }
        space.addUserToNotify(pusher, addSpaceUserToNotifyMessage.user);
    }

    handleDeleteSpaceUserToNotifyMessage(
        pusher: SpacesWatcher,
        deleteSpaceUserToNotifyMessage: DeleteSpaceUserToNotifyMessage
    ) {
        const space = this.spaces.get(deleteSpaceUserToNotifyMessage.spaceName);
        if (!space) {
            throw new Error(
                `Could not find space ${deleteSpaceUserToNotifyMessage.spaceName} to delete user to notify`
            );
        }
        if (!deleteSpaceUserToNotifyMessage.user) {
            throw new Error(`User to delete from notify is undefined in DeleteSpaceUserToNotifyMessage`);
        }
        space.deleteUserToNotify(pusher, deleteSpaceUserToNotifyMessage.user);
    }
}

export const socketManager = new SocketManager();
