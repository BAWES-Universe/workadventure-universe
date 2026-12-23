import Jwt from "jsonwebtoken";
import Debug from "debug";
import type {
    AddSpaceFilterMessage,
    AdminMessage,
    AdminPusherToBackMessage,
    AdminRoomMessage,
    BroadcastMeta,
    AnswerMessage,
    BanMessage,
    BanPlayerMessage,
    ChatMembersAnswer,
    ChatMembersQuery,
    ChatPersonAnswer,
    ChatPersonQuery,
    EmoteEventMessage,
    ErrorApiData,
    ErrorMessage,
    ErrorScreenMessage,
    FilterType,
    FriendActionQuery,
    FriendSearchQuery,
    FriendSettingsQuery,
    FriendsUpdateMessage,
    RingQuery,
    RingReplyQuery,
    RoomSharing,
    GetMemberAnswer,
    GetMemberQuery,
    JoinRoomMessage,
    MemberData,
    NonUndefinedFields,
    OauthRefreshTokenAnswer,
    OauthRefreshTokenQuery,
    PlayerDetailsUpdatedMessage,
    PlayGlobalMessage,
    PrivateEventFrontToPusher,
    PublicEventFrontToPusher,
    PusherToBackMessage,
    QueryMessage,
    RemoveSpaceFilterMessage,
    ReportPlayerMessage,
    SearchMemberAnswer,
    SearchMemberQuery,
    SearchTagsAnswer,
    SearchTagsQuery,
    ServerToAdminClientMessage,
    SayMessage,
    SetPlayerDetailsMessage,
    IceServersAnswer,
    UpdateSpaceUserMessage,
    UserMovesMessage,
    ViewportMessage,
    WalkInMessage,
} from "@workadventure/messages";
import {
    FilterType as FilterTypeValue,
    noUndefined,
    ServerToClientMessage,
    SetPlayerDetailsMessage as SetPlayerDetailsMessageTsProto,
} from "@workadventure/messages";
import { isEqual } from "lodash";
import * as Sentry from "@sentry/node";
import type { WebSocket } from "uWebSockets.js";
import { AbortError } from "@workadventure/shared-utils/src/Abort/AbortError";
import { hasPermission, Permission } from "@workadventure/shared-utils/src/Permissions/permissions";
import { isCallSpaceName } from "@workadventure/shared-utils/src/Space/callSpaceName";
import { PusherRoom } from "../models/PusherRoom";
import type { SocketData, BackConnection } from "../models/Websocket/SocketData";

import { ProtobufUtils } from "../models/Websocket/ProtobufUtils";
import type { GroupDescriptor, UserDescriptor, ZoneEventListener } from "../models/Zone";
import type { AdminConnection, AdminSocketData } from "../models/Websocket/AdminSocketData";
import {
    EMBEDDED_DOMAINS_WHITELIST,
    ENFORCE_AREA_SPACE_RIGHTS,
    GRPC_MAX_MESSAGE_SIZE,
    SECRET_KEY,
} from "../enums/EnvironmentVariable";
import type { SpaceInterface } from "../models/Space";
import { Space } from "../models/Space";
import { SpaceConnection } from "../models/SpaceConnection";
import type { UpgradeFailedData } from "../controllers/IoSocketController";
import { eventProcessor } from "../models/eventProcessorInit";
import { forgetSpeakInvitation, setMegaphoneSettings } from "../models/MegaphoneRights";
import { onlyForOfBotsOnly } from "../models/SpaceToFrontDispatcher";
import { areaSpacesToLeave } from "./AreaSpaceEviction";
import { emitInBatch } from "./IoSocketHelpers";
import { probeEmbeddableWebsite } from "./EmbeddableWebsiteProbe";
import { clientEventsEmitter } from "./ClientEventsEmitter";
import { gaugeManager } from "./GaugeManager";
import { apiClientRepository } from "./ApiClientRepository";
import { getPeopleInRooms } from "./PeopleInRooms";
import { adminService } from "./AdminService";
import { chatIdVerifier, verifyChatId, withoutChatIdUpdate, withoutUncheckedChatId } from "./ChatIdVerifier";
import type { ShortMapDescription } from "./ShortMapDescription";
import { matrixProvider } from "./MatrixProvider";
import { MatrixAreaMembership } from "./MatrixAreaMembership";
import {
    checkCallSpaceRoom,
    checkSpaceJoin,
    onlyListensIn,
    otherCallAccounts,
    takenFromListener,
} from "./SpaceJoinPolicy";
import { toGlobalSpaceName } from "./SpaceNames";
import { SocketsByIdentifier } from "./SocketsByIdentifier";
import { BubbleSpaceGrants } from "./BubbleSpaceGrants";
import { FriendsPresence } from "./FriendsPresence";
import type { UniverseRoomsData } from "./UniverseRooms";
import { FriendsRings } from "./FriendsRings";
import type { OrbitFriendSettings } from "./FriendsService";
import {
    FRIEND_SEARCH_MAX_LENGTH,
    FRIEND_SEARCH_MIN_LENGTH,
    FriendsError,
    friendsService,
    isFriendAction,
    PerSocketRateLimiter,
} from "./FriendsService";

const debug = Debug("socket");

export type AdminSocket = WebSocket<AdminSocketData>;
export type Socket = WebSocket<SocketData>;
export type SocketUpgradeFailed = WebSocket<UpgradeFailedData>;

export class SocketManager implements ZoneEventListener {
    private rooms: Map<string, PusherRoom> = new Map<string, PusherRoom>();
    private spaces: Map<string, SpaceInterface> = new Map<string, SpaceInterface>();
    private readonly matrixAreaMembership = new MatrixAreaMembership<Socket>({
        matrix: matrixProvider,
        joinSpace: (socket, spaceName) =>
            this.handleJoinSpace(socket, spaceName, spaceName, FilterTypeValue.ALL_USERS, [], {
                signal: new AbortController().signal,
            }),
        leaveSpace: (socket, spaceName) => this.handleLeaveSpace(socket, spaceName),
        getSpace: (spaceName) => this.spaces.get(spaceName),
    });
    private readonly bubbleSpaceGrants = new BubbleSpaceGrants<Socket>({
        getSocketData: (socket) => socket.getUserData(),
        leaveSpace: (socket, spaceName) => this.handleLeaveSpace(socket, spaceName),
    });
    // The leaves in progress, per socket and space, so that two leaves of the same space do not both unregister
    private readonly leavingSpaces = new WeakMap<Socket, Map<string, Promise<void>>>();
    private readonly socketsByIdentifier = new SocketsByIdentifier<Socket>();

    public readonly friendsPresence = new FriendsPresence<Socket>({
        send: (socket, friendsUpdateMessage) => this.sendFriendsUpdate(socket, friendsUpdateMessage),
        lookupPlaces: (playUris) => friendsService.getPlaces(playUris),
    });
    public readonly friendsRings = new FriendsRings<Socket>({
        send: (socket, friendsUpdateMessage) => this.sendFriendsUpdate(socket, friendsUpdateMessage),
        socketsOf: (userUuid) => this.friendsPresence.reachableSocketsOf(userUuid),
        statusOf: (userUuid) => this.friendsPresence.reachableStatusOf(userUuid),
        getRelationship: (userUuid, targetUuid) => friendsService.getRelationship(userUuid, targetUuid),
        lookupPlace: (playUri) => this.friendsPresence.placeOf(playUri),
    });
    private readonly friendActionLimiter = new PerSocketRateLimiter<Socket>(20, 60_000);
    private readonly friendSearchLimiter = new PerSocketRateLimiter<Socket>(10, 60_000);
    private readonly ringLimiter = new PerSocketRateLimiter<Socket>(10, 60_000);

    constructor(private _spaceConnection = new SpaceConnection()) {
        clientEventsEmitter.registerToClientJoin((clientUUid: string, roomId: string) => {
            gaugeManager.incNbClientPerRoomGauge(roomId);
        });
        clientEventsEmitter.registerToClientLeave((clientUUid: string, roomId: string) => {
            gaugeManager.decNbClientPerRoomGauge(roomId);
        });
        clientEventsEmitter.registerToCreateSpace((spaceName: string) => {
            gaugeManager.incNbSpaces();
        });
        clientEventsEmitter.registerToDeleteSpace((spaceName: string) => {
            gaugeManager.decNbSpaces();
        });
    }

    async handleAdminRoom(client: AdminSocket, roomId: string): Promise<void> {
        const apiClient = await apiClientRepository.getClient(roomId, GRPC_MAX_MESSAGE_SIZE);
        const socketData = client.getUserData();
        const adminRoomStream = apiClient.adminRoom();
        if (!socketData.adminConnections) {
            socketData.adminConnections = new Map<string, AdminConnection>();
        }
        if (socketData.adminConnections.has(roomId)) {
            socketData.adminConnections.get(roomId)?.end();
        }
        socketData.adminConnections.set(roomId, adminRoomStream);

        // Event listeners are valid for the lifetime of the connection
        /* eslint-disable listeners/no-missing-remove-event-listener, listeners/no-inline-function-event-listener */
        adminRoomStream
            .on("data", (message: ServerToAdminClientMessage) => {
                if (!message.message) {
                    console.error("Empty message returned on adminRoomStream");
                    return;
                }
                switch (message.message.$case) {
                    case "userJoinedRoom": {
                        const userJoinedRoomMessage = message.message.userJoinedRoom;
                        if (!socketData.disconnecting) {
                            client.send(
                                JSON.stringify({
                                    type: "MemberJoin",
                                    data: {
                                        uuid: userJoinedRoomMessage.uuid,
                                        name: userJoinedRoomMessage.name,
                                        ipAddress: userJoinedRoomMessage.ipAddress,
                                        roomId: roomId,
                                    },
                                })
                            );
                        }
                        break;
                    }
                    case "userLeftRoom": {
                        const userLeftRoomMessage = message.message.userLeftRoom;
                        if (!socketData.disconnecting) {
                            client.send(
                                JSON.stringify({
                                    type: "MemberLeave",
                                    data: {
                                        uuid: userLeftRoomMessage.uuid,
                                    },
                                })
                            );
                        }
                        break;
                    }
                    case "errorMessage": {
                        const errorMessage = message.message.errorMessage;
                        console.error("Error message received from adminRoomStream: " + errorMessage.message);
                        Sentry.captureException("Error message received from adminRoomStream: " + errorMessage.message);
                        if (!socketData.disconnecting) {
                            client.send(
                                JSON.stringify({
                                    type: "Error",
                                    data: {
                                        message: errorMessage.message,
                                    },
                                })
                            );
                        }
                        break;
                    }
                    default: {
                        const _exhaustiveCheck: never = message.message;
                    }
                }
            })
            .on("end", () => {
                // Let's close the front connection if the back connection is closed. This way, we can retry connecting from the start.
                if (!socketData.disconnecting) {
                    console.warn(
                        "Admin connection lost to back server '" +
                            apiClient.getChannel().getTarget() +
                            "' for room '" +
                            roomId +
                            "'"
                    );
                    this.closeAdminWebsocketConnection(client, 1011, "Admin Connection lost to back server");
                }
            })
            .on("error", (err: Error) => {
                console.error(
                    "Error in connection to back server '" +
                        apiClient.getChannel().getTarget() +
                        "' for room '" +
                        roomId +
                        "':",
                    err
                );
                if (!socketData.disconnecting) {
                    this.closeAdminWebsocketConnection(client, 1011, "Error while connecting to back server");
                }
            });

        const message: AdminPusherToBackMessage = {
            message: {
                $case: "subscribeToRoom",
                subscribeToRoom: roomId,
            },
        };

        console.info(
            `Admin socket handle room ${roomId} connections for a client on ${Buffer.from(
                client.getRemoteAddressAsText()
            ).toString()}`
        );

        adminRoomStream.write(message);
    }

    leaveAdminRoom(socket: AdminSocket): void {
        for (const adminConnection of socket.getUserData().adminConnections?.values() ?? []) {
            adminConnection.end();
        }
    }

    async handleJoinRoom(client: Socket): Promise<void> {
        const socketData = client.getUserData();
        const viewport = socketData.viewport;

        let streamToBack: BackConnection | undefined;
        let joinRoomEventEmitted = false;
        try {
            const joinRoomMessage: JoinRoomMessage = {
                userUuid: socketData.userUuid,
                IPAddress: socketData.ipAddress,
                roomId: socketData.roomId,
                name: socketData.name,
                availabilityStatus: socketData.availabilityStatus,
                positionMessage: ProtobufUtils.toPositionMessage(socketData.position),
                tag: socketData.tags,
                isLogged: socketData.isLogged,
                companionTexture: socketData.companionTexture,
                activatedInviteUser:
                    socketData.activatedInviteUser != undefined ? socketData.activatedInviteUser : true,
                canEdit: socketData.canEdit,
                permissions: socketData.permissions.toString(),
                characterTextures: socketData.characterTextures,
                applications: socketData.applications ? socketData.applications : [],
                visitCardUrl: socketData.visitCardUrl ?? "", // TODO: turn this into an optional field
                userRoomToken: socketData.userRoomToken ?? "", // TODO: turn this into an optional field
                lastCommandId: socketData.lastCommandId ?? "", // TODO: turn this into an optional field
                chatID: socketData.chatID,
                lookingIn: socketData.lookingIn === true,
                sharing: socketData.sharing,
            };

            debug("Calling joinRoom '" + socketData.roomId + "'");
            const apiClient = await apiClientRepository.getClient(socketData.roomId, GRPC_MAX_MESSAGE_SIZE);
            streamToBack = apiClient.joinRoom();
            clientEventsEmitter.emitClientJoin(socketData.userUuid, socketData.roomId);
            joinRoomEventEmitted = true;

            socketData.backConnection = streamToBack;

            streamToBack
                .on("data", (message: ServerToClientMessage) => {
                    if (!message.message) {
                        console.error("Empty message returned on streamToBack");
                        return;
                    }
                    switch (message.message.$case) {
                        case "roomJoinedMessage": {
                            socketData.userId = message.message.roomJoinedMessage.currentUserId;
                            socketData.spaceUserId =
                                socketData.roomId + "_" + message.message.roomJoinedMessage.currentUserId;
                            // The browser gets the same settings the pusher keeps, so it never leaves a space the pusher allows
                            message.message.roomJoinedMessage.megaphoneSettings = withAreaSpaceRights(
                                message.message.roomJoinedMessage.megaphoneSettings
                            );
                            setMegaphoneSettings(socketData, message.message.roomJoinedMessage.megaphoneSettings);
                            // What each role is called, for the badge next to people (nothing when Orbit sent no list)
                            message.message.roomJoinedMessage.roleCatalogue = socketData.roleCatalogue
                                ? { roles: socketData.roleCatalogue }
                                : undefined;

                            // If this is the first message sent, send back the viewport.
                            this.handleViewport(client, viewport);
                            break;
                        }
                        case "refreshRoomMessage": {
                            const refreshMessage = message.message.refreshRoomMessage;
                            this.refreshRoomData(refreshMessage.roomId, refreshMessage.versionNumber);
                            break;
                        }
                        // Must be recorded before the message is passed on below: the player joins the bubble only
                        // once it receives the request.
                        case "joinSpaceRequestMessage": {
                            this.bubbleSpaceGrants.grant(client, message.message.joinSpaceRequestMessage.spaceName);
                            break;
                        }
                        case "leaveSpaceRequestMessage": {
                            this.bubbleSpaceGrants.revoke(client, message.message.leaveSpaceRequestMessage.spaceName);
                            break;
                        }
                        case "batchMessage": {
                            // The back sends each user's broadcast channels again when the room's settings change
                            for (const subMessage of message.message.batchMessage.payload) {
                                if (subMessage.message?.$case === "megaphoneSettingsMessage") {
                                    subMessage.message.megaphoneSettingsMessage = withAreaSpaceRights(
                                        subMessage.message.megaphoneSettingsMessage
                                    );
                                    setMegaphoneSettings(socketData, subMessage.message.megaphoneSettingsMessage);
                                    this.leaveAreaSpacesNoLongerAllowed(client);
                                    this.stopCamerasNoLongerAllowed(client);
                                }
                            }
                            break;
                        }
                    }

                    // Let's pass data over from the back to the client.
                    if (!socketData.disconnecting) {
                        client.send(ServerToClientMessage.encode(message).finish(), true);
                    }
                })
                .on("end", () => {
                    // Let's close the front connection if the back connection is closed. This way, we can retry connecting from the start.
                    if (!socketData.disconnecting) {
                        console.warn(
                            `Connection lost to back server '${apiClient.getChannel().getTarget()}' for room '${
                                socketData.roomId
                            }' and user '${socketData.userUuid}'/'${socketData.name}'`
                        );
                        this.closeWebsocketConnection(client, 1011, "Connection lost to back server");
                    }
                })
                .on("error", (err: Error) => {
                    const date = new Date();
                    console.error(
                        "Error in connection to back server '" +
                            apiClient.getChannel().getTarget() +
                            "' for room '" +
                            socketData.roomId +
                            "'at :" +
                            date.toLocaleString("en-GB"),
                        err
                    );
                    if (!socketData.disconnecting) {
                        this.closeWebsocketConnection(client, 1011, "Error while connecting to back server");
                    }
                });

            const pusherToBackMessage: PusherToBackMessage = {
                message: {
                    $case: "joinRoomMessage",
                    joinRoomMessage,
                },
            };
            streamToBack.write(pusherToBackMessage);

            const pusherRoom = await this.getOrCreateRoom(socketData.roomId);
            pusherRoom.join(client);
            this.friendsPresence.track(client);
            // The socket may have left while the room was being made
            if (!client.getUserData().disconnecting) this.socketsByIdentifier.add(socketData.userIdentifier, client);
            this.friendsRings.joined(client);
        } catch (e) {
            Sentry.captureException(e);
            console.error(`An error occurred on "join_room" event`, e);

            // Proper unregister: make sure the back connection (stream) is closed if it was created and
            // undo the earlier emitted client join to keep metrics consistent.
            if (streamToBack) {
                try {
                    streamToBack.end();
                } catch (err) {
                    console.warn("Error while closing streamToBack after failed join:", err);
                    Sentry.captureException(err);
                }
            }

            // If we had emitted a client join event earlier, emit a leave to keep gauges correct
            try {
                if (joinRoomEventEmitted) {
                    clientEventsEmitter.emitClientLeave(socketData.userUuid, socketData.roomId);
                }
            } catch (emitErr) {
                console.warn("Error while emitting client leave after failed join:", emitErr);
                Sentry.captureException(emitErr);
            }

            // Let's close the websocket connection with an error code
            this.closeWebsocketConnection(client, 1011, "Error while connecting to back server");
        }
    }

    public handleUpdateSpaceMetadata(client: Socket, spaceName: string, metadata: { [key: string]: unknown }): void {
        try {
            const space = this.spaces.get(spaceName);
            if (!space) {
                throw new Error("Space not found");
            }
            if (onlyListensIn(space.localName, client.getUserData())) return;

            space.forwarder.updateMetadata(metadata);
        } catch (error) {
            Sentry.captureException(error);
            console.error(`An error occurred on "update_space_metadata" event`, error);
        }
    }

    /**
     * Whether an account (or guest) has a tab in the space with this name (the name the browser and the bots use,
     * without the world). The pusher uses it to vouch that a person is in the chat an artifact was made in.
     */
    public isUserInSpace(userIdentifier: string, localSpaceName: string): boolean {
        return this.socketsByIdentifier.of(userIdentifier).some((socket) => {
            const socketData = socket.getUserData();
            return !socketData.disconnecting && socketData.spaces.has(toGlobalSpaceName(socketData, localSpaceName));
        });
    }

    /**
     * Before someone joins a call space: a new socket of an account already in the call replaces its old one (a dropped
     * connection must not lock the person out of their own call), and what is left is counted as accounts besides the
     * one joining, including the sockets this pusher has just taken in because the back's list of users lags a join by a
     * round trip. Throws a SpaceJoinRefusedError when the call already has its two members.
     */
    private async makeRoomInCall(client: Socket, spaceName: string, localSpaceName: string): Promise<void> {
        const account = client.getUserData().userUuid;
        const held = this.spaces.get(spaceName);
        const replaced = (held instanceof Space ? [...held._localConnectedUser.values()] : []).filter(
            (other) => other !== client && other.getUserData().userUuid === account
        );
        await Promise.all(replaced.map((old) => this.handleLeaveSpace(old, spaceName)));
        // Leaving may have emptied the space, which then closes and is forgotten: look again, never count in the one
        // that was just closed
        const space = this.spaces.get(spaceName);
        if (!space) {
            return;
        }
        const localSockets = space instanceof Space ? [...space._localConnectedUser.values()] : [];
        checkCallSpaceRoom(
            localSpaceName,
            otherCallAccounts(
                [
                    ...[...space.users.values()].map((user) => user.uuid),
                    ...localSockets.filter((other) => other !== client).map((other) => other.getUserData().userUuid),
                ],
                account
            )
        );
    }

    public async handleJoinSpace(
        client: Socket,

        spaceName: string,

        localSpaceName: string,
        filterType: FilterType,
        propertiesToSync: string[],
        options: { signal: AbortSignal }
    ): Promise<void> {
        const socketData = client.getUserData();

        checkSpaceJoin({ localSpaceName, filterType, propertiesToSync }, socketData);

        // A call has its two members and no more, whoever else could name it (see makeRoomInCall)
        if (isCallSpaceName(localSpaceName)) {
            await this.makeRoomInCall(client, spaceName, localSpaceName);
        }

        let space: SpaceInterface | undefined = this.spaces.get(spaceName);

        if (!space) {
            const onSpaceEmpty = (space: SpaceInterface) => {
                this.spaces.delete(space.name);
                clientEventsEmitter.emitDeleteSpace(space.name);
            };

            space = new Space(
                spaceName,
                localSpaceName,
                eventProcessor,
                filterType,
                onSpaceEmpty,
                this._spaceConnection,
                client.getUserData().world,
                propertiesToSync
            );

            this.spaces.set(spaceName, space);
            clientEventsEmitter.emitCreateSpace(spaceName);

            space.initSpace();
        }

        if (space.filterType !== filterType) {
            throw new Error("Error: Space filter type mismatch");
        }

        if (socketData.joinSpacesPromise.has(spaceName)) {
            // Maybe we are in the process of leaving the space (the joinSpacesPromise is deleted only when the unregisterUser is done)
            // Let's wait for that to finish
            await socketData.joinSpacesPromise.get(spaceName);
            if (options.signal.aborted) {
                // The user has aborted the request, we should not add him to the space
                throw new Error("Join space aborted by the user (before space was joined in the back)");
            }
        }

        const joinPromise = (async () => {
            try {
                await space.forwarder.registerUser(client, filterType);
                if (options.signal.aborted) {
                    // The user has aborted the request, we should not add them to the space
                    await space.forwarder.unregisterUser(client);
                    throw options.signal.reason ?? new AbortError("Join space aborted");
                }
            } catch (e) {
                // Deleting the promise BEFORE unregistering the user (in case unregistering fails)
                socketData.joinSpacesPromise.delete(spaceName);
                throw e;
            }
        })();

        socketData.joinSpacesPromise.set(spaceName, joinPromise);

        await joinPromise;

        // We are done joining the space
        // We could still receive an abort message afterwards (because the client could send the abort while we
        // are sending the answer). In this case, we will just leave the space in the abort handler.
        options.signal.addEventListener("abort", () => {
            if (space == undefined) {
                console.error("Space is undefined while unregistering user from space after abort");
                Sentry.captureException(
                    new Error("Space is undefined while unregistering user from space after abort")
                );
                return;
            }
            if (!socketData.spaces.has(spaceName)) {
                // Already left (for instance, the server made the player leave a bubble)
                return;
            }
            space.forwarder.unregisterUser(client).catch((error) => {
                console.error("Error while unregistering user from space after abort", error);
                Sentry.captureException(error);
            });
        });
    }

    private closeAdminWebsocketConnection(client: AdminSocket, code: number, reason: string): void {
        client.getUserData().disconnecting = true;
        client.end(code, reason);
    }

    private closeWebsocketConnection(client: Socket, code: number, reason: string): void {
        this.cleanupSocket(client);
        client.end(code, reason);
    }

    public cleanupSocket(client: Socket): void {
        const socketData = client.getUserData();

        if (socketData.disconnecting) {
            // Cleanup already called
            return;
        }

        socketData.disconnecting = true;

        if (socketData.keepAliveInterval) {
            clearInterval(socketData.keepAliveInterval);
            socketData.keepAliveInterval = undefined;
        }

        // A call-only connection never joined the room, so there is nothing to leave or to untrack
        const roomless = socketData.callOnly === true;

        try {
            if (!roomless) this.leaveRoom(client);
        } catch (e) {
            Sentry.captureException(e);
            console.error("Error while leaving room", e);
        }
        try {
            if (!roomless) {
                this.socketsByIdentifier.remove(client.getUserData().userIdentifier, client);
                this.friendsPresence.untrack(client);
            }
        } catch (e) {
            Sentry.captureException(e);
            console.error("Error while removing the friends presence", e);
        }
        try {
            // After untrack: a ring ends once its friend has no tab left.
            this.friendsRings.closed(client);
        } catch (e) {
            Sentry.captureException(e);
            console.error("Error while ending the rings of a socket", e);
        }
        try {
            // Must run before leaveSpaces: it reads which Matrix area spaces this socket is in.
            this.leaveChatRoomArea(client).catch((error) => {
                console.error("Error while leaving chat room area", error);
                Sentry.captureException(error);
            });
        } catch (e) {
            Sentry.captureException(e);
            console.error(e);
        }
        try {
            this.leaveSpaces(client).catch((error) => {
                console.error("Error while leaving spaces", error);
                Sentry.captureException(error);
            });
        } catch (e) {
            Sentry.captureException(e);
            console.error(e);
        }
        socketData.currentChatRoomArea = [];
    }

    handleViewport(client: Socket, viewport: ViewportMessage): void {
        const socketData = client.getUserData();
        try {
            socketData.viewport = viewport;

            const room = this.rooms.get(socketData.roomId);
            if (!room) {
                console.error("In SET_VIEWPORT, could not find world with id '", socketData.roomId, "'");
                Sentry.captureException("In SET_VIEWPORT, could not find world with id ' " + socketData.roomId);
                return;
            }
            room.setViewport(client, socketData.viewport);
        } catch (e) {
            Sentry.captureException(`An error occurred on "SET_VIEWPORT" event ${e}`);
            console.error(`An error occurred on "SET_VIEWPORT" event ${e}`);
        }
    }

    handleUserMovesMessage(client: Socket, userMovesMessage: UserMovesMessage): void {
        const socketData = client.getUserData();
        if (!socketData.backConnection) {
            Sentry.captureException("Client has no back connection");
            throw new Error("Client has no back connection");
        }

        socketData.backConnection.write({
            message: {
                $case: "userMovesMessage",
                userMovesMessage,
            },
        });

        const viewport = userMovesMessage.viewport;
        if (viewport === undefined) {
            throw new Error("Missing viewport in UserMovesMessage");
        }

        // Now, we need to listen to the correct viewport.
        this.handleViewport(client, viewport);
    }

    /**
     * A player who was only looking in walks in: the back puts them in the room, and the people lists learn where they
     * are.
     */
    handleWalkIn(client: Socket, walkInMessage: WalkInMessage): void {
        const socketData = client.getUserData();
        if (!socketData.lookingIn) {
            return;
        }
        socketData.lookingIn = undefined;
        // People in the room see each other, whatever they share with those outside it
        this.showWords(client);
        this.showWhoMayBeSeen(client);
        this.forwardMessageToBack(client, { $case: "walkInMessage", walkInMessage });
        this.friendsPresence.walkedIn(client);
        socketData.recordVisit?.().catch((e) => {
            console.error("Could not record the visit of a player who walked in", e);
            Sentry.captureException(e);
        });

        for (const spaceName of socketData.spaces) {
            const changed = this.spaces.get(spaceName)?.applyAndGetUpdatedPlace(client);
            if (changed) {
                this.spaces.get(spaceName)?.forwarder.updateUser(changed.partialSpaceUser, changed.changedFields);
            }
        }
    }

    onGroupUsersUpdated(group: GroupDescriptor, listener: Socket): void {
        emitInBatch(listener, {
            message: {
                $case: "groupUsersUpdateMessage",
                groupUsersUpdateMessage: {
                    groupId: group.groupId,
                    userIds: group.userIds,
                },
            },
        });
    }

    onEmote(emoteMessage: EmoteEventMessage, listener: Socket): void {
        if (listener.getUserData().hiddenPeople?.has(emoteMessage.actorUserId)) {
            return;
        }
        emitInBatch(listener, {
            message: {
                $case: "emoteEventMessage",
                emoteEventMessage: emoteMessage,
            },
        });
    }

    onPlayerDetailsUpdated(playerDetailsUpdatedMessage: PlayerDetailsUpdatedMessage, listener: Socket): void {
        if (listener.getUserData().hiddenPeople?.has(playerDetailsUpdatedMessage.userId)) {
            return;
        }
        const { userId, details } = playerDetailsUpdatedMessage;
        const kept = details?.sayMessage && this.keptUnheard(userId, details.sayMessage, listener);
        emitInBatch(listener, {
            message: {
                $case: "playerDetailsUpdatedMessage",
                playerDetailsUpdatedMessage: kept
                    ? { userId, details: { ...details, sayMessage: undefined } }
                    : playerDetailsUpdatedMessage,
            },
        });
    }

    onError(errorMessage: ErrorMessage, listener: Socket): void {
        emitInBatch(listener, {
            message: {
                $case: "errorMessage",
                errorMessage,
            },
        });
    }

    // Useless now, will be useful again if we allow editing details in game
    async handleSetPlayerDetails(client: Socket, playerDetailsMessage: SetPlayerDetailsMessage): Promise<void> {
        const socketData = client.getUserData();
        const pusherToBackMessage: PusherToBackMessage["message"] = {
            $case: "setPlayerDetailsMessage",
            setPlayerDetailsMessage: playerDetailsMessage,
        };

        this.forwardMessageToBack(client, pusherToBackMessage);
        this.friendsPresence.setStatus(client, playerDetailsMessage.availabilityStatus);

        const spacePromises = Array.from(socketData.spaces).map(async (spaceName: string) => {
            const space = this.spaces.get(spaceName);
            if (space) {
                await this.checkClientIsPartOfSpace(client, spaceName);
                const changedFields = space.applyAndGetUpdatedFieldsForUserFromSetPlayerDetails(
                    client,
                    playerDetailsMessage
                );
                if (changedFields) {
                    return space.forwarder.updateUser(changedFields.partialSpaceUser, changedFields.changedFields);
                }
            } else {
                console.error(
                    `User ${socketData.name} thinks he is in space ${spaceName} but this space does not exist anymore.`
                );
                Sentry.captureException(
                    new Error(
                        `User ${socketData.name} thinks he is in space ${spaceName} but this space does not exist anymore.`
                    )
                );
            }
        });

        await Promise.all(spacePromises);
    }

    async handleReportMessage(client: Socket, reportPlayerMessage: ReportPlayerMessage): Promise<void> {
        const socketData = client.getUserData();
        try {
            await adminService.reportPlayer(
                reportPlayerMessage.reportedUserUuid,
                reportPlayerMessage.reportComment,
                socketData.userUuid,
                socketData.roomId,
                "en"
            );
        } catch (e) {
            Sentry.captureException(`An error occurred on "handleReportMessage" ${e}`);
            console.error(`An error occurred on "handleReportMessage" ${e}`);
        }
    }

    async handleBanPlayerMessage(client: Socket, banPlayerMessage: BanPlayerMessage): Promise<void> {
        const socketData = client.getUserData();
        // Ban a player only with the "Ban and answer appeals" permission
        if (!hasPermission(socketData.permissions, Permission.BAN_AND_APPEALS)) return;
        try {
            await adminService.banUserByUuid(
                banPlayerMessage.banUserUuid,
                socketData.roomId,
                banPlayerMessage.banUserName,
                `User banned by admin ${socketData.userUuid}`,
                socketData.userUuid
            );
            await this.emitBan(
                banPlayerMessage.banUserUuid,
                "You have been banned by an admin",
                "ban",
                socketData.roomId
            );
        } catch (e) {
            Sentry.captureException(`An error occurred on "handleBanPlayerMessage" ${e}`);
            console.error(`An error occurred on "handleBanPlayerMessage" ${e}`);
        }
    }

    leaveRoom(socket: Socket): void {
        // leave previous room and world
        const socketData = socket.getUserData();
        try {
            if (socketData.roomId) {
                try {
                    //user leaves room
                    const room: PusherRoom | undefined = this.rooms.get(socketData.roomId);
                    if (room) {
                        debug("Leaving room %s.", socketData.roomId);

                        room.leave(socket);
                        this.deleteRoomIfEmpty(room);
                    } else {
                        console.error("Could not find the GameRoom the user is leaving!");
                        Sentry.captureException("Could not find the GameRoom the user is leaving!");
                    }
                    //user leave previous room
                    //Client.leave(Client.roomId);
                } finally {
                    //delete Client.roomId;
                    clientEventsEmitter.emitClientLeave(socketData.userUuid, socketData.roomId);
                    debug("User ", socketData.name, " left: ", socketData.userUuid);
                }
            }
        } finally {
            if (socketData.backConnection) {
                socketData.backConnection.end();
            }
        }
    }

    async leaveSpaces(socket: Socket) {
        const socketData = socket.getUserData();

        // Create an array of operations to perform
        const leaveSpacePromises = Array.from(socketData.spaces).map(async (spaceName) => {
            const space = this.spaces.get(spaceName);

            if (space) {
                try {
                    socketData.joinSpacesPromise.delete(spaceName);

                    await space.forwarder.unregisterUser(socket);

                    return { space, spaceName, success: true };
                } catch (error) {
                    console.error(`Error unregistering user from space ${spaceName}:`, error);
                    Sentry.captureException(error);
                    return { space, spaceName, success: false };
                }
            } else {
                console.error(
                    `User ${socketData.name} thinks he is in space ${spaceName} but this space does not exist anymore.`
                );
                Sentry.captureException(
                    new Error(
                        `User ${socketData.name} thinks he is in space ${spaceName} but this space does not exist anymore.`
                    )
                );
                return { space: null, spaceName, success: false };
            }
        });

        await Promise.all(leaveSpacePromises);

        socketData.spaces.clear();
    }

    private deleteRoomIfEmpty(room: PusherRoom): void {
        if (room.isEmpty()) {
            room.close();
            this.rooms.delete(room.roomUrl);
            debug("Room %s is empty. Deleting.", room.roomUrl);
        }
    }

    public deleteRoomIfEmptyFromId(roomUrl: string): void {
        const room = this.rooms.get(roomUrl);
        if (room) {
            this.deleteRoomIfEmpty(room);
        }
    }

    async getOrCreateRoom(roomUrl: string): Promise<PusherRoom> {
        //check and create new world for a room
        let room = this.rooms.get(roomUrl);
        if (room === undefined) {
            room = new PusherRoom(roomUrl, this);
            room.backConnectionClosedSignal.addEventListener(
                "abort",
                () => {
                    this.rooms.delete(roomUrl);
                },
                { once: true }
            );
            await room.init();
            this.rooms.set(roomUrl, room);
        }
        return room;
    }

    public getWorlds(): Map<string, PusherRoom> {
        return this.rooms;
    }

    public async emitSendUserMessage(userUuid: string, message: string, type: string, roomId: string): Promise<void> {
        /*const client = this.searchClientByUuid(userUuid);
        if(client) {
            const adminMessage = new SendUserMessage();
            adminMessage.setMessage(message);
            adminMessage.setType(type);
            const pusherToBackMessage = new PusherToBackMessage();
            pusherToBackMessage.setSendusermessage(adminMessage);
            client.backConnection.write(pusherToBackMessage);
            return;
        }*/

        const backConnection = await apiClientRepository.getClient(roomId, GRPC_MAX_MESSAGE_SIZE);
        const backAdminMessage: AdminMessage = {
            message,
            roomId,
            recipientUuid: userUuid,
            type,
        };
        backConnection.sendAdminMessage(backAdminMessage, (error: unknown) => {
            if (error !== null) {
                Sentry.captureException(error);
                console.error("Error while sending admin message", error);
            }
        });
    }

    public async emitBan(userUuid: string, message: string, type: string, roomId: string): Promise<void> {
        const backConnection = await apiClientRepository.getClient(roomId, GRPC_MAX_MESSAGE_SIZE);
        const banMessage: BanMessage = {
            message,
            roomId,
            recipientUuid: userUuid,
            type,
        };
        backConnection.ban(banMessage, (error: unknown) => {
            if (error !== null) {
                Sentry.captureException("Error while sending admin message", error);
                console.error("Error while sending admin message", error);
            }
        });
    }

    /**
     * Someone who only looks in is not told about the people who chose not to be seen from outside. They are kept aside,
     * as they are now, for when this player walks in.
     */
    private keptHidden(user: UserDescriptor, listener: Socket): boolean {
        const socketData = listener.getUserData();
        if (user.mayBeSeenBy(socketData)) {
            return false;
        }
        socketData.hiddenPeople ??= new Map();
        socketData.hiddenPeople.set(user.userId, user);
        return true;
    }

    onSharingChanged(user: UserDescriptor, listener: Socket): void {
        const { hiddenPeople } = listener.getUserData();
        if (hiddenPeople?.has(user.userId)) {
            if (user.mayBeSeenBy(listener.getUserData())) {
                hiddenPeople.delete(user.userId);
                this.onUserEnters(user, listener);
            }
        } else if (!user.mayBeSeenBy(listener.getUserData())) {
            this.onUserLeaves(user.userId, listener);
            this.keptHidden(user, listener);
        }
    }

    /** They changed who may be told where they are, or blocked someone: every room and list they are in goes by it at once. */
    private changeSharing(userUuid: string, change: (sharing: RoomSharing) => RoomSharing): void {
        for (const socket of this.friendsPresence.socketsOf(userUuid)) {
            const socketData = socket.getUserData();
            if (!socketData.sharing) continue;
            const sharing = change(socketData.sharing);
            if (isEqual(sharing, socketData.sharing)) continue;
            socketData.sharing = sharing;
            this.handleSetPlayerDetails(socket, SetPlayerDetailsMessageTsProto.fromPartial({ sharing })).catch((e) => {
                console.error("Could not tell the rooms who may see this player", e);
                Sentry.captureException(e);
            });
        }
    }

    /** What people say above their heads is said to the room: someone who only looks in reads it once they walk in. */
    private keptUnheard(userId: number, words: SayMessage, listener: Socket): boolean {
        const socketData = listener.getUserData();
        if (!socketData.lookingIn) {
            return false;
        }
        socketData.unheardWords ??= new Map();
        if (words.message) {
            socketData.unheardWords.set(userId, words);
        } else {
            socketData.unheardWords.delete(userId);
        }
        return true;
    }

    /** Someone walked in: the words that are above heads at this moment. */
    private showWords(client: Socket): void {
        const socketData = client.getUserData();
        const words = socketData.unheardWords;
        socketData.unheardWords = undefined;
        for (const [userId, sayMessage] of words ?? []) {
            this.onPlayerDetailsUpdated(
                { userId, details: SetPlayerDetailsMessageTsProto.fromPartial({ sayMessage }) },
                client
            );
        }
    }

    /** Whoever this player was not shown so far, and may see now, appears: on the map, and with their room in the lists. */
    private showWhoMayBeSeen(client: Socket): void {
        const socketData = client.getUserData();
        for (const person of [...(socketData.hiddenPeople?.values() ?? [])]) {
            if (person.mayBeSeenBy(socketData)) {
                socketData.hiddenPeople?.delete(person.userId);
                this.onUserEnters(person, client);
            }
        }
        for (const spaceName of socketData.spaces) {
            this.spaces.get(spaceName)?.dispatcher.showPlacesNowSeen(client);
        }
    }

    public onUserEnters(user: UserDescriptor, listener: Socket): void {
        if (this.keptHidden(user, listener)) {
            return;
        }
        const userJoinedMessage = user.toUserJoinedMessage();
        if (userJoinedMessage.sayMessage && this.keptUnheard(user.userId, userJoinedMessage.sayMessage, listener)) {
            userJoinedMessage.sayMessage = undefined;
        }
        emitInBatch(listener, {
            message: {
                $case: "userJoinedMessage",
                userJoinedMessage,
            },
        });
    }

    public onUserMoves(user: UserDescriptor, listener: Socket): void {
        if (listener.getUserData().hiddenPeople?.has(user.userId)) {
            listener.getUserData().hiddenPeople?.set(user.userId, user);
            return;
        }
        emitInBatch(listener, {
            message: {
                $case: "userMovedMessage",
                userMovedMessage: user.toUserMovedMessage(),
            },
        });
    }

    public onUserLeaves(userId: number, listener: Socket): void {
        listener.getUserData().unheardWords?.delete(userId);
        if (listener.getUserData().hiddenPeople?.delete(userId)) {
            return;
        }
        emitInBatch(listener, {
            message: {
                $case: "userLeftMessage",
                userLeftMessage: {
                    userId,
                },
            },
        });
    }

    public onGroupEnters(group: GroupDescriptor, listener: Socket): void {
        emitInBatch(listener, {
            message: {
                $case: "groupUpdateMessage",
                groupUpdateMessage: group.toGroupUpdateMessage(),
            },
        });
    }

    public onGroupMoves(group: GroupDescriptor, listener: Socket): void {
        this.onGroupEnters(group, listener);
    }

    public onGroupLeaves(groupId: number, listener: Socket): void {
        emitInBatch(listener, {
            message: {
                $case: "groupDeleteMessage",
                groupDeleteMessage: {
                    groupId,
                },
            },
        });
    }

    public emitWorldFullMessage(client: Socket): void {
        const socketData = client.getUserData();
        if (!socketData.disconnecting) {
            client.send(
                ServerToClientMessage.encode({
                    message: {
                        $case: "worldFullMessage",
                        worldFullMessage: {},
                    },
                }).finish(),
                true
            );
        }
    }

    public emitTokenExpiredMessage(client: SocketUpgradeFailed): void {
        client.send(
            ServerToClientMessage.encode({
                message: {
                    $case: "tokenExpiredMessage",
                    tokenExpiredMessage: {},
                },
            }).finish(),
            true
        );
    }

    public emitInvalidCharacterTextureMessage(client: SocketUpgradeFailed): void {
        client.send(
            ServerToClientMessage.encode({
                message: {
                    $case: "invalidCharacterTextureMessage",
                    invalidCharacterTextureMessage: {
                        message: "Invalid character textures",
                    },
                },
            }).finish(),
            true
        );
    }

    public emitInvalidCompanionTextureMessage(client: SocketUpgradeFailed): void {
        client.send(
            ServerToClientMessage.encode({
                message: {
                    $case: "invalidCompanionTextureMessage",
                    invalidCompanionTextureMessage: {
                        message: "Invalid companion texture",
                    },
                },
            }).finish(),
            true
        );
    }

    public emitConnectionErrorMessage(client: SocketUpgradeFailed, message: string): void {
        client.send(
            ServerToClientMessage.encode({
                message: {
                    $case: "worldConnectionMessage",
                    worldConnectionMessage: {
                        message,
                    },
                },
            }).finish(),
            true
        );
    }

    public emitErrorScreenMessage(client: SocketUpgradeFailed, errorApi: ErrorApiData): void {
        // FIXME: improve typing of ErrorScreenMessage
        const errorScreenMessage: ErrorScreenMessage = {
            type: errorApi.type,
            code: "",
            title: undefined,
            subtitle: "",
            details: "",
            image: "",
            imageLogo: "",
            buttonTitle: "",
            canRetryManual: false,
            timeToRetry: 0,
            urlToRedirect: "",
        };

        if (errorApi.type == "retry" || errorApi.type == "error" || errorApi.type == "unauthorized") {
            errorScreenMessage.code = errorApi.code;
            errorScreenMessage.title = errorApi.title;
            errorScreenMessage.subtitle = errorApi.subtitle;
            errorScreenMessage.details = errorApi.details;
            errorScreenMessage.image = errorApi.image;
            errorScreenMessage.imageLogo = errorApi.imageLogo;
            if (errorApi.type == "unauthorized" && errorApi.buttonTitle) {
                errorScreenMessage.buttonTitle = errorApi.buttonTitle;
            }
        }
        if (errorApi.type == "retry") {
            if (errorApi.buttonTitle) {
                errorScreenMessage.buttonTitle = errorApi.buttonTitle;
            }
            if (errorApi.canRetryManual !== undefined) errorScreenMessage.canRetryManual = errorApi.canRetryManual;
            if (errorApi.timeToRetry) errorScreenMessage.timeToRetry = errorApi.timeToRetry;
        }
        if (errorApi.type == "redirect" && errorApi.urlToRedirect) {
            errorScreenMessage.urlToRedirect = errorApi.urlToRedirect;
        }

        //if (!client.disconnecting) {
        client.send(
            ServerToClientMessage.encode({
                message: {
                    $case: "errorScreenMessage",
                    errorScreenMessage,
                },
            }).finish(),
            true
        );
        //}
    }

    private refreshRoomData(roomId: string, versionNumber: number): void {
        const room = this.rooms.get(roomId);
        //this function is run for every users connected to the room, so we need to make sure the room wasn't already refreshed.
        if (!room || !room.needsUpdate(versionNumber)) return;
        //TODO check right of user in admin
    }

    /**
     * A written notice or a voice note from someone with the "Send messages and voice notes" permission, sent to
     * everyone in this room, in every room of the world, or in every room of the universe (which also needs "Reach all
     * of the universe"). Who sent it and the reach travel with it, so receivers see them.
     */
    public async emitPlayGlobalMessage(client: Socket, playGlobalMessageEvent: PlayGlobalMessage): Promise<void> {
        const socketData = client.getUserData();
        if (!hasPermission(socketData.permissions, Permission.SEND_MESSAGES)) {
            throw new Error("Needs the Send messages and voice notes permission");
        }

        const clientRoomUrl = socketData.roomId;
        // Only the three known reaches route; anything else falls back the way an old client would.
        const requested = playGlobalMessageEvent.broadcast?.reach;
        const reach =
            requested === "room" || requested === "world" || requested === "universe"
                ? requested
                : playGlobalMessageEvent.broadcastToWorld
                ? "world"
                : "room";
        let tabUrlRooms: string[];
        let universe: UniverseRoomsData | undefined;

        if (reach === "universe") {
            if (!hasPermission(socketData.permissions, Permission.REACH_UNIVERSE)) {
                throw new Error("Needs the Reach all of the universe permission");
            }
            universe = await adminService.getRoomsFromSameUniverse(clientRoomUrl, socketData.userUuid, "en");
            tabUrlRooms = universe.worlds.flatMap((world) => world.rooms.map((room) => room.roomUrl));
            if (!tabUrlRooms.includes(clientRoomUrl)) {
                tabUrlRooms.push(clientRoomUrl);
            }
        } else if (reach === "world") {
            const shortDescriptions = await adminService.getUrlRoomsFromSameWorld(clientRoomUrl, "en", [], true);
            tabUrlRooms = shortDescriptions.map((shortDescription) => shortDescription.roomUrl);
        } else {
            tabUrlRooms = [clientRoomUrl];
        }

        const broadcast: BroadcastMeta = {
            // The sender's name, the name of what the message covers and the Woka come from the server, not from what the
            // client sent: the card shows who really sent it, and where.
            senderName: socketData.name,
            reach,
            reachLabel: await this.broadcastReachLabel(socketData, reach, universe),
            caption: playGlobalMessageEvent.broadcast?.caption,
            senderTextures: socketData.characterTextures,
        };

        for (const roomUrl of tabUrlRooms) {
            //eslint-disable-next-line no-await-in-loop
            const apiRoom = await apiClientRepository.getClient(roomUrl, GRPC_MAX_MESSAGE_SIZE);
            const roomMessage: AdminRoomMessage = {
                message: playGlobalMessageEvent.content,
                type: playGlobalMessageEvent.type,
                roomId: roomUrl,
                broadcast,
            };
            apiRoom.sendAdminMessageToRoom(roomMessage, () => {
                return;
            });
        }
    }

    /**
     * The name of what a broadcast covers (the room, the world or the universe the sender is in), asked from the admin
     * rather than taken from the sender. Without one, the card simply names no place.
     */
    private async broadcastReachLabel(
        socketData: SocketData,
        reach: "room" | "world" | "universe",
        universe: UniverseRoomsData | undefined
    ): Promise<string | undefined> {
        try {
            const names =
                universe ?? (await adminService.getRoomsFromSameUniverse(socketData.roomId, socketData.userUuid, "en"));
            switch (reach) {
                case "universe":
                    return names.universeName || undefined;
                case "world":
                    return names.worlds.find((world) => world.isCurrent)?.name || undefined;
                case "room":
                    return (
                        names.worlds.flatMap((world) => world.rooms).find((room) => room.isCurrent)?.name ||
                        socketData.roomName ||
                        undefined
                    );
            }
        } catch (e) {
            console.warn("SocketManager => broadcastReachLabel => could not get the names of the reach", e);
        }
        return reach === "room" ? socketData.roomName || undefined : undefined;
    }

    forwardMessageToBack(client: Socket, message: PusherToBackMessage["message"]): void {
        const socketData = client.getUserData();
        const pusherToBackMessage: PusherToBackMessage = {
            message: message,
        };

        if (!socketData.backConnection) {
            Sentry.captureException(new Error("forwardMessageToBack => client.backConnection is undefined"));
            throw new Error("forwardMessageToBack => client.backConnection is undefined");
        }

        socketData.backConnection.write(pusherToBackMessage);
    }

    forwardAdminMessageToBack(client: Socket, message: PusherToBackMessage["message"]): void {
        const socketData = client.getUserData();
        if (!socketData.canEdit) {
            Sentry.captureException(
                new Error(`Security exception, the client tried to update the map: ${JSON.stringify(socketData)}`)
            );
            // Emit error message
            socketData.emitInBatch({
                message: {
                    $case: "errorMessage",
                    errorMessage: {
                        message: "You are not allowed to edit the map",
                    },
                },
            });
            return;
        }
        this.forwardMessageToBack(client, message);
    }

    private async checkClientIsPartOfSpace(client: Socket, spaceName: string): Promise<void> {
        const joinSpacesPromise = client.getUserData().joinSpacesPromise;
        const joinSpacePromise = joinSpacesPromise.get(spaceName);
        if (joinSpacePromise) {
            await joinSpacePromise;
        }

        const socketData = client.getUserData();
        if (!socketData.spaces.has(spaceName)) {
            throw new Error(`Client is trying to do an operation on space ${spaceName} whose he is not part of`);
        }
    }

    async handleAddSpaceFilterMessage(
        client: Socket,
        addSpaceFilterMessage: NonUndefinedFields<AddSpaceFilterMessage>
    ) {
        const newFilter = addSpaceFilterMessage.spaceFilterMessage;

        await this.checkClientIsPartOfSpace(client, newFilter.spaceName);

        const space = this.spaces.get(newFilter.spaceName);
        if (space) {
            await space.handleWatch(client);
        } else {
            console.error(`Add space filter called on a space (${newFilter.spaceName}) that does not exist`);
            Sentry.captureException(
                new Error(`Add space filter called on a space (${newFilter.spaceName}) that does not exist`)
            );
        }
    }

    handleRemoveSpaceFilterMessage(
        client: Socket,
        removeSpaceFilterMessage: NonUndefinedFields<RemoveSpaceFilterMessage>
    ) {
        const oldFilter = removeSpaceFilterMessage.spaceFilterMessage;
        // We don't check that the client is part of the space here, because we could stop watching a space after leaving it.
        //await this.checkClientIsPartOfSpace(client, oldFilter.spaceName);
        const space = this.spaces.get(oldFilter.spaceName);
        if (space) {
            space.handleUnwatch(client);
        } else {
            // This function is called when the userStore of a space in front is unsubscribed.
            // This could happen after we leave the space. Therefore, we don't display an error here.
            // When leaving the space, we take care of removing the filters anyway.
            /*console.error(`Remove space filter called on a space (${oldFilter.spaceName}) that does not exist`);
            Sentry.captureException(
                new Error(`Remove space filter called on a space (${oldFilter.spaceName}) that does not exist`)
            );*/
        }
    }

    async handleUpdateSpaceUser(client: Socket, updateSpaceUserMessage: UpdateSpaceUserMessage) {
        // The chat ID is only ever set by the server, once checked (handleUpdateChatId).
        const message = withoutChatIdUpdate(noUndefined(updateSpaceUserMessage));
        if (message.updateMask.length === 0) {
            return;
        }

        await this.checkClientIsPartOfSpace(client, message.spaceName);
        const space = this.spaces.get(message.spaceName);
        if (!space) {
            throw new Error(
                `Could not find space ${message.spaceName} when updating value(s) ${message.updateMask.join(", ")}`
            );
        }

        const updatedSpaceUser = space.applyAndGetUpdatedFieldsForUserFromUpdateSpaceUserMessage(client, message);
        if (updatedSpaceUser) {
            space.forwarder.updateUser(updatedSpaceUser.partialSpaceUser, updatedSpaceUser.changedFields);
        }
    }

    async handleRoomTagsQuery(client: Socket, queryMessage: QueryMessage) {
        let tags: string[];
        try {
            tags = await adminService.getTagsList(client.getUserData().roomId);
        } catch (e) {
            console.warn("SocketManager => handleRoomTagsQuery => error while getting tags list", e);
            // Nothing to do with the error
            tags = [];
        }
        client.send(
            ServerToClientMessage.encode({
                message: {
                    $case: "answerMessage",
                    answerMessage: {
                        id: queryMessage.id,
                        answer: {
                            $case: "roomTagsAnswer",
                            roomTagsAnswer: {
                                tags,
                            },
                        },
                    },
                },
            }).finish(),
            true
        );
    }

    async handleRoomsFromSameWorldQuery(client: Socket, queryMessage: QueryMessage) {
        let roomDescriptions: ShortMapDescription[];
        try {
            roomDescriptions = await adminService.getUrlRoomsFromSameWorld(
                client.getUserData().roomId,
                undefined,
                client.getUserData().tags
            );
            client.send(
                ServerToClientMessage.encode({
                    message: {
                        $case: "answerMessage",
                        answerMessage: {
                            id: queryMessage.id,
                            answer: {
                                $case: "roomsFromSameWorldAnswer",
                                roomsFromSameWorldAnswer: {
                                    roomDescriptions: roomDescriptions.map((room) => ({
                                        ...room,
                                        name: room.name ?? "",
                                        roomUrl: room.roomUrl ?? "",
                                        description: room.description ?? undefined, // Add this line to ensure description is not null
                                        wamUrl: room.wamUrl ?? undefined, // Add this line to ensure wamUrl is not null
                                        copyright: room.copyright ?? undefined, // Add this line to ensure copyright is not null
                                        thumbnail: room.thumbnail ?? undefined, // Add this line to ensure thumbnail is not null
                                        areasSearchable: room.areasSearchable ?? undefined, // Add this line to ensure areasSearchable is not null
                                        entitiesSearchable: room.entitiesSearchable ?? undefined, // Add this line to ensure entitiesSearchable is not null
                                    })),
                                },
                            },
                        },
                    },
                }).finish(),
                true
            );
        } catch (e) {
            console.warn("SocketManager => handleRoomsFromSameWorldQuery => error while getting other rooms list", e);
            try {
                client.send(
                    ServerToClientMessage.encode({
                        message: {
                            $case: "answerMessage",
                            answerMessage: {
                                id: queryMessage.id,
                                answer: {
                                    $case: "error",
                                    error: {
                                        message: e instanceof Error ? e.message + e.stack : "Unknown error",
                                    },
                                },
                            },
                        },
                    }).finish(),
                    true
                );
                // Nothing to do with the error
                Sentry.captureException(e);
                return;
            } catch (e) {
                Sentry.captureException(e);
                console.warn("SocketManager => handleRoomsFromSameWorldQuery => error while sending error message", e);
            }
        }
    }

    async handleRoomsFromSameUniverseQuery(client: Socket, queryMessage: QueryMessage) {
        let answer: AnswerMessage["answer"];
        try {
            const { roomId, userUuid } = client.getUserData();
            const [universe, peopleInRooms] = await Promise.all([
                adminService.getRoomsFromSameUniverse(roomId, userUuid),
                // Broadcast shows how many people each reach covers; without the counts it still shows the rest.
                getPeopleInRooms().catch((e) => {
                    console.warn("SocketManager => handleRoomsFromSameUniverseQuery => could not count people", e);
                    return undefined;
                }),
            ]);
            answer = {
                $case: "roomsFromSameUniverseAnswer",
                roomsFromSameUniverseAnswer: {
                    ...universe,
                    worlds: universe.worlds.map((world) => ({
                        ...world,
                        rooms: world.rooms.map((room) => ({
                            ...room,
                            peopleNow: peopleInRooms ? peopleInRooms.get(room.roomUrl) ?? 0 : undefined,
                        })),
                    })),
                },
            };
        } catch (e) {
            console.warn("SocketManager => handleRoomsFromSameUniverseQuery => error while getting the rooms", e);
            Sentry.captureException(e);
            answer = {
                $case: "error",
                error: { message: e instanceof Error ? e.message : "Unknown error" },
            };
        }
        try {
            client.send(
                ServerToClientMessage.encode({
                    message: {
                        $case: "answerMessage",
                        answerMessage: { id: queryMessage.id, answer },
                    },
                }).finish(),
                true
            );
        } catch (e) {
            Sentry.captureException(e);
            console.warn("SocketManager => handleRoomsFromSameUniverseQuery => error while sending the answer", e);
        }
    }

    async handleFriendsListQuery(client: Socket): Promise<AnswerMessage["answer"]> {
        const refused = this.refuseFriendsQuery(client);
        if (refused) {
            return refused;
        }
        const userUuid = client.getUserData().userUuid;
        // A block or a removal that happens while the list loads wins over the list: it still has that person in it.
        const load = this.friendsPresence.startListLoad();
        try {
            const list = await friendsService.getFriends(userUuid);
            const watches = this.friendsPresence
                .withoutUnlinked(load, userUuid, list.friends)
                .map((friend) => ({ uuid: friend.uuid, shareLocation: friend.shareLocation }));
            this.friendsPresence.watch(client, watches);
            // Friends may see more than anyone else who looks in
            this.showWhoMayBeSeen(client);
            const presences = await this.friendsPresence.presencesOf(watches);
            // Looking up room names takes a moment: someone may have been blocked or removed meanwhile.
            const friends = this.friendsPresence.withoutUnlinked(load, userUuid, list.friends);
            return {
                $case: "friendsListAnswer",
                friendsListAnswer: {
                    friends: friends.map((friend) => ({
                        uuid: friend.uuid,
                        name: friend.name ?? "",
                        chatId: friend.chatId ?? "",
                        characterTextures: friend.characterTextures ?? [],
                        presence: presences.get(friend.uuid),
                        lastSeenAt: friend.lastSeenAt ?? "",
                    })),
                    incoming: list.incoming.map((request) => ({
                        uuid: request.uuid,
                        name: request.name ?? "",
                        chatId: "",
                        characterTextures: request.characterTextures ?? [],
                        sharedWorld: request.sharedWorld ?? "",
                        at: request.requestedAt,
                    })),
                    outgoing: list.outgoing.map((request) => ({
                        uuid: request.uuid,
                        name: request.name ?? "",
                        chatId: "",
                        characterTextures: request.characterTextures ?? [],
                        sharedWorld: "",
                        at: request.sentAt,
                    })),
                    blocked: list.blocked.map((person) => ({ uuid: person.uuid, name: person.name ?? "" })),
                },
            };
        } catch (e) {
            return this.friendsErrorAnswer("handleFriendsListQuery", e);
        } finally {
            this.friendsPresence.finishListLoad(load);
        }
    }

    async handleFriendActionQuery(client: Socket, query: FriendActionQuery): Promise<AnswerMessage["answer"]> {
        const refused = this.refuseFriendsQuery(client);
        if (refused) {
            return refused;
        }
        if (!this.friendActionLimiter.take(client)) {
            return { $case: "error", error: { message: "rate_limited" } };
        }
        const { action, targetUuid } = query;
        if (!isFriendAction(action)) {
            return { $case: "friendActionAnswer", friendActionAnswer: { relationship: "", error: "unknown_action" } };
        }
        const userUuid = client.getUserData().userUuid;
        try {
            const relationship = await friendsService.act(userUuid, targetUuid, action);
            if (action === "remove" || action === "block") {
                this.friendsPresence.unlink(userUuid, targetUuid);
            }
            if (action === "block" || action === "unblock") {
                this.changeSharing(userUuid, (sharing) => {
                    const others = sharing.hiddenFrom.filter((uuid) => uuid !== targetUuid);
                    return { ...sharing, hiddenFrom: action === "block" ? [...others, targetUuid] : others };
                });
            }
            if (targetUuid !== userUuid) {
                const toTell = [
                    ...this.friendsPresence.socketsOf(targetUuid),
                    ...this.friendsPresence.socketsOf(userUuid).filter((socket) => socket !== client),
                ];
                for (const socket of toTell) {
                    this.sendFriendsUpdate(socket, { update: { $case: "listChanged", listChanged: {} } });
                }
            }
            return { $case: "friendActionAnswer", friendActionAnswer: { relationship, error: "" } };
        } catch (e) {
            if (e instanceof FriendsError && e.status !== undefined) {
                return { $case: "friendActionAnswer", friendActionAnswer: { relationship: "", error: e.code } };
            }
            return this.friendsErrorAnswer("handleFriendActionQuery", e);
        }
    }

    async handleFriendSearchQuery(client: Socket, query: FriendSearchQuery): Promise<AnswerMessage["answer"]> {
        const refused = this.refuseFriendsQuery(client);
        if (refused) {
            return refused;
        }
        const searchText = query.searchText.trim();
        if (searchText.length < FRIEND_SEARCH_MIN_LENGTH || searchText.length > FRIEND_SEARCH_MAX_LENGTH) {
            return { $case: "error", error: { message: "query_length" } };
        }
        if (!this.friendSearchLimiter.take(client)) {
            return { $case: "error", error: { message: "rate_limited" } };
        }
        try {
            const { results } = await friendsService.search(client.getUserData().userUuid, searchText);
            return {
                $case: "friendSearchAnswer",
                friendSearchAnswer: {
                    results: results.map((result) => ({
                        uuid: result.uuid,
                        name: result.name ?? "",
                        chatId: result.chatId ?? "",
                        characterTextures: result.characterTextures ?? [],
                        universes: result.universes,
                        relationship: result.relationship,
                    })),
                },
            };
        } catch (e) {
            return this.friendsErrorAnswer("handleFriendSearchQuery", e);
        }
    }

    async handleFriendSettingsQuery(client: Socket, query: FriendSettingsQuery): Promise<AnswerMessage["answer"]> {
        const refused = this.refuseFriendsQuery(client);
        if (refused) {
            return refused;
        }
        const userUuid = client.getUserData().userUuid;
        try {
            let settings: OrbitFriendSettings;
            if (query.update) {
                const { ringFrom, friendRequestsFrom, findableByName, friendsSeeLocation, shareRoom } = query.update;
                // Fields left undefined are not in the JSON body, so Orbit keeps them as they are.
                settings = await friendsService.updateSettings(userUuid, {
                    ringFrom,
                    friendRequestsFrom,
                    findableByName,
                    friendsSeeLocation,
                    shareRoom,
                });
                if (friendsSeeLocation !== undefined || shareRoom !== undefined) {
                    this.friendsPresence.setShareLocation(userUuid, settings.friendsSeeLocation);
                }
            } else {
                settings = await friendsService.getSettings(userUuid);
            }
            // Read as well as saved: it may have been changed in Orbit since they walked in.
            const { shareRoom } = settings;
            if (shareRoom !== undefined) {
                this.changeSharing(userUuid, (sharing) => ({ ...sharing, shareRoom }));
            }
            return { $case: "friendSettingsAnswer", friendSettingsAnswer: { settings } };
        } catch (e) {
            return this.friendsErrorAnswer("handleFriendSettingsQuery", e);
        }
    }

    async handleRingQuery(client: Socket, query: RingQuery): Promise<AnswerMessage["answer"]> {
        const refused = this.refuseRingQuery();
        if (refused) {
            return refused;
        }
        if (!this.ringLimiter.take(client)) {
            return { $case: "error", error: { message: "rate_limited" } };
        }
        try {
            const ringAnswer = await this.friendsRings.ring(client, query.targetUuid);
            return { $case: "ringAnswer", ringAnswer };
        } catch (e) {
            return this.friendsErrorAnswer("handleRingQuery", e);
        }
    }

    handleRingReplyQuery(client: Socket, query: RingReplyQuery): AnswerMessage["answer"] {
        const refused = this.refuseRingQuery();
        if (refused) {
            return refused;
        }
        return {
            $case: "ringReplyAnswer",
            ringReplyAnswer: this.friendsRings.reply(client, query.ringId, query.action),
        };
    }

    /** Invites need an admin but not a signed-in player: guests can send and answer them. */
    private refuseRingQuery(): AnswerMessage["answer"] | undefined {
        if (!friendsService.isEnabled()) {
            return { $case: "error", error: { message: "friends_unavailable" } };
        }
        return undefined;
    }

    /** Friends need an admin and a signed-in player: answers why not, or undefined when the query can go on. */
    private refuseFriendsQuery(client: Socket): AnswerMessage["answer"] | undefined {
        if (!friendsService.isEnabled()) {
            return { $case: "error", error: { message: "friends_unavailable" } };
        }
        if (!client.getUserData().isLogged) {
            return { $case: "error", error: { message: "sign_in_required" } };
        }
        return undefined;
    }

    private friendsErrorAnswer(handler: string, e: unknown): AnswerMessage["answer"] {
        if (e instanceof FriendsError) {
            return { $case: "error", error: { message: e.code } };
        }
        console.warn(`SocketManager => ${handler} => error while calling the admin`, e);
        Sentry.captureException(e);
        // Not "friends_unavailable": that one tells the player's game this server has no friends at all.
        return { $case: "error", error: { message: "friends_error" } };
    }

    private sendFriendsUpdate(client: Socket, friendsUpdateMessage: FriendsUpdateMessage): void {
        if (client.getUserData().disconnecting) {
            return;
        }
        try {
            client.send(
                ServerToClientMessage.encode({
                    message: { $case: "friendsUpdateMessage", friendsUpdateMessage },
                }).finish(),
                true
            );
        } catch (e) {
            Sentry.captureException(e);
            console.warn("SocketManager => sendFriendsUpdate => error while sending", e);
        }
    }

    /**
     * New rules for the room's areas arrived: the player leaves the meeting rooms and stages they may no longer be in
     * (the leave also takes them out of the call on the media server, see the back).
     */
    private leaveAreaSpacesNoLongerAllowed(client: Socket): void {
        const socketData = client.getUserData();
        const toLeave = areaSpacesToLeave(
            socketData,
            (serverSpaceName) =>
                this.spaces.get(serverSpaceName)?.users.get(socketData.spaceUserId)?.megaphoneState === true
        );
        for (const spaceName of toLeave) {
            this.handleLeaveSpace(client, spaceName).catch((error) => {
                console.error(
                    `Error while making a player leave the space ${spaceName} they may no longer be in`,
                    error
                );
                Sentry.captureException(error);
            });
        }
    }

    /**
     * New rules for the room's areas arrived: a player showing their camera to the speakers of a Stage that no longer
     * sees the audience's cameras (#1623) stops showing it, even if their browser does not stop it.
     */
    private stopCamerasNoLongerAllowed(client: Socket): void {
        const socketData = client.getUserData();
        for (const spaceName of socketData.spaces) {
            const space = this.spaces.get(spaceName);
            if (!space) {
                continue;
            }
            try {
                const updated = space.stopCameraNoLongerAllowed(client);
                if (updated) {
                    space.forwarder.updateUser(updated.partialSpaceUser, updated.changedFields);
                }
            } catch (error) {
                console.error(`Error while stopping the camera shown to the speakers in ${spaceName}`, error);
                Sentry.captureException(error);
            }
        }
    }

    async handleLeaveSpace(client: Socket, spaceName: string): Promise<void> {
        let leavingSpaces = this.leavingSpaces.get(client);
        const leaving = leavingSpaces?.get(spaceName);
        if (leaving) {
            // The same space is already being left (e.g. the player leaves while the server makes it leave)
            return leaving;
        }
        const socketData = client.getUserData();
        if (!socketData.spaces.has(spaceName) && !socketData.joinSpacesPromise.has(spaceName)) {
            // Not in this space (anymore): nothing to do. This happens when the server already made the player leave.
            return;
        }
        if (!leavingSpaces) {
            leavingSpaces = new Map<string, Promise<void>>();
            this.leavingSpaces.set(client, leavingSpaces);
        }
        const leavePromise = this.leaveSpace(client, spaceName).finally(() => {
            leavingSpaces?.delete(spaceName);
        });
        leavingSpaces.set(spaceName, leavePromise);
        return leavePromise;
    }

    private async leaveSpace(client: Socket, spaceName: string): Promise<void> {
        const socketData = client.getUserData();
        const space = this.spaces.get(spaceName);
        if (space) {
            // Let's wait for the user to be fully joined to the space before leaving it
            await this.checkClientIsPartOfSpace(client, spaceName);

            await space.forwarder.unregisterUser(client);
            socketData.joinSpacesPromise.delete(space.name);
            // An invitation to speak ends with the visit
            forgetSpeakInvitation(socketData, space.localName);
        } else {
            console.error("Could not find space", spaceName, "to leave");
            Sentry.captureException(new Error("Could not find space " + spaceName + " to leave"));
        }
    }

    async handleEmbeddableWebsiteQuery(client: Socket, queryMessage: QueryMessage) {
        if (queryMessage.query?.$case !== "embeddableWebsiteQuery") {
            return;
        }

        const url = queryMessage.query.embeddableWebsiteQuery.url;

        const emitAnswerMessage = (state: boolean, embeddable: boolean, message: string | undefined = undefined) => {
            client.send(
                ServerToClientMessage.encode({
                    message: {
                        $case: "answerMessage",
                        answerMessage: {
                            id: queryMessage.id,
                            answer: {
                                $case: "embeddableWebsiteAnswer",
                                embeddableWebsiteAnswer: {
                                    url,
                                    state,
                                    embeddable,
                                    message,
                                },
                            },
                        },
                    },
                }).finish(),
                true
            );
        };

        // If the URL is in the white list, we send a message to the client
        if (verifyUrlAsDomainInWhiteList(url)) {
            return emitAnswerMessage(true, true);
        }

        const answer = await probeEmbeddableWebsite(url);
        // Catch is used to avoid crash if the client is disconnected
        try {
            emitAnswerMessage(answer.state, answer.embeddable, answer.message);
        } catch (e) {
            console.error(e);
        }
    }

    async handleSearchMemberQuery(client: Socket, searchMemberQuery: SearchMemberQuery): Promise<SearchMemberAnswer> {
        const { roomId } = client.getUserData();
        const members = await adminService.searchMembers(roomId, searchMemberQuery.searchText);
        return {
            members: members.map((member: MemberData) => ({
                name: member.name ?? undefined,
                id: member.id,
                // No email address goes to a browser: it is never needed there, and any browser can ask.
                characterTextures: member.characterTextures ?? [],
            })),
        };
    }

    async handleSearchTagsQuery(client: Socket, searchTagsQuery: SearchTagsQuery): Promise<SearchTagsAnswer> {
        const { roomId } = client.getUserData();
        const tags = await adminService.searchTags(roomId, searchTagsQuery.searchText);
        return {
            tags,
        };
    }

    async handleIceServersQuery(client: Socket): Promise<IceServersAnswer> {
        const { userId, userUuid, roomId } = client.getUserData();
        if (!userId) {
            throw new Error("User id not found");
        }

        return { iceServers: await adminService.getIceServers(userId, userUuid, roomId) };
    }

    async handleGetMemberQuery(client: Socket, getMemberQuery: GetMemberQuery): Promise<GetMemberAnswer | undefined> {
        try {
            const memberFromApi = await adminService.getMember(getMemberQuery.uuid, client.getUserData().roomId);
            return {
                member: {
                    id: memberFromApi.id,
                    name: memberFromApi.name ?? undefined,
                    // No email address goes to a browser (see handleSearchMemberQuery).
                    visitCardUrl: memberFromApi.visitCardUrl ?? undefined,
                    chatID: memberFromApi.chatID ?? undefined,
                    characterTextures: memberFromApi.characterTextures ?? [],
                },
            };
        } catch (e) {
            console.warn(
                `No member found for uuid ${getMemberQuery.uuid}. Probably the user doesn’t exist in the administration console`,
                e
            );
            return undefined; // Ensure a value is returned in the catch block
        }
    }

    async handleChatMembersQuery(client: Socket, chatMemberQuery: ChatMembersQuery): Promise<ChatMembersAnswer> {
        const { roomId } = client.getUserData();
        const { total, members } = await adminService.getWorldChatMembers(roomId, chatMemberQuery.searchText);
        return {
            total,
            // Only what the chat list shows. No email address goes to a browser (see handleSearchMemberQuery).
            members: members.map((member) => ({
                uuid: member.uuid,
                wokaName: member.wokaName,
                chatId: member.chatId,
                tags: member.tags,
                characterTextures: member.characterTextures,
            })),
        };
    }

    /**
     * One person's current name and Woka by chat ID, for a direct chat with someone outside the player's world. Only
     * for signed-in players. Anyone the admin does not know is an answer without a name or a Woka (the chat keeps what
     * it has); when the admin cannot answer at all the query fails, and the chat asks again a minute later.
     */
    async handleChatPersonQuery(client: Socket, chatPersonQuery: ChatPersonQuery): Promise<ChatPersonAnswer> {
        const { roomId, isLogged } = client.getUserData();
        if (!isLogged || !chatPersonQuery.chatId) return { characterTextures: [] };
        const person = await adminService.getChatPerson(chatPersonQuery.chatId, roomId);
        return {
            wokaName: person?.wokaName ?? undefined,
            characterTextures: person?.characterTextures ?? [],
        };
    }

    /**
     * The browser sends the player's Matrix access token; the Matrix server tells us whose token it is, and that is
     * the player's chat ID. It is saved for this socket's own user only, and shown to the other players.
     * Whatever chat ID or email the browser sends along is ignored.
     */
    handleUpdateChatId(client: Socket, matrixAccessToken: string): Promise<void> {
        const userData = client.getUserData();
        return verifyChatId(userData, matrixAccessToken, chatIdVerifier, async (chatId) => {
            await Promise.all([
                adminService.updateChatId(userData.userUuid, chatId, userData.roomId).catch((e) => {
                    console.error("Could not save the checked chat ID", e);
                    Sentry.captureException(e);
                }),
                // Same message the browser used to send itself: shows the chat ID to the other players.
                this.handleSetPlayerDetails(client, SetPlayerDetailsMessageTsProto.fromPartial({ chatID: chatId })),
            ]);
        });
    }

    /**
     * A chat ID in a player details message is only accepted when it is the checked one (see handleUpdateChatId).
     */
    sanitizePlayerDetailsFromClient(
        client: Socket,
        playerDetailsMessage: SetPlayerDetailsMessage
    ): SetPlayerDetailsMessage {
        return withoutUncheckedChatId({ ...playerDetailsMessage, sharing: undefined }, client.getUserData().chatID);
    }

    async handleOauthRefreshTokenQuery(
        oauthRefreshTokenQuery: OauthRefreshTokenQuery
    ): Promise<OauthRefreshTokenAnswer> {
        const { token, message } = await adminService.refreshOauthToken(
            oauthRefreshTokenQuery.tokenToRefresh,
            oauthRefreshTokenQuery.provider,
            oauthRefreshTokenQuery.userIdentifier
        );
        return { message, token };
    }

    // handle the public event for proximity message
    async handlePublicEvent(client: Socket, publicEvent: PublicEventFrontToPusher) {
        const socketData = client.getUserData();

        await this.checkClientIsPartOfSpace(client, publicEvent.spaceName);
        const space = this.spaces.get(publicEvent.spaceName);
        if (!space) {
            throw new Error(
                `Trying to send a public event to a space that does not exist: "${publicEvent.spaceName}".`
            );
        }
        // A call-only connection has no room, so no room user id: it is known by its id in the space (spaceUserId)
        if (!socketData.userId && !socketData.callOnly) {
            throw new Error("User id not found");
        }

        if (onlyListensIn(space.localName, socketData)) return;

        // Only a bot may say that an event is for one person alone (#1993): the sending socket's own tags and uuid are the identity the pusher
        // trusts, so from anyone else that field is cleared before the event goes on
        const spaceEvent = publicEvent.spaceEvent?.event
            ? {
                  ...publicEvent.spaceEvent,
                  event: onlyForOfBotsOnly(publicEvent.spaceEvent.event, {
                      tags: socketData.tags,
                      uuid: socketData.userUuid,
                  }),
              }
            : publicEvent.spaceEvent;

        space.forwarder.forwardMessageToSpaceBack({
            $case: "publicEvent",
            publicEvent: {
                ...publicEvent,
                ...(spaceEvent ? { spaceEvent } : {}),
                senderUserId: socketData.spaceUserId,
            },
        });
    }

    async handlePrivateEvent(client: Socket, privateEvent: PrivateEventFrontToPusher) {
        const socketData = client.getUserData();

        await this.checkClientIsPartOfSpace(client, privateEvent.spaceName);
        const space = this.spaces.get(privateEvent.spaceName);
        if (!space) {
            throw new Error(
                `Trying to send a private event to a space that does not exist: "${privateEvent.spaceName}"`
            );
        }
        // A call-only connection has no room, so no room user id: it is known by its id in the space (spaceUserId)
        if (!socketData.userId && !socketData.callOnly) {
            throw new Error("User id not found");
        }

        if (onlyListensIn(space.localName, socketData) && !takenFromListener(privateEvent.spaceEvent?.event)) return;

        // Turning down an invitation to speak ends it
        if (privateEvent.spaceEvent?.event?.$case === "declineToSpeak") {
            forgetSpeakInvitation(socketData, space.localName);
        }

        space.forwarder.forwardMessageToSpaceBack({
            $case: "privateEvent",
            privateEvent: {
                ...privateEvent,
                senderUserId: socketData.spaceUserId,
            },
        });
    }

    /**
     * The socket is closing: the account is removed from each area room only if none of its other tabs is still there.
     */
    async leaveChatRoomArea(socket: Socket): Promise<void> {
        const { currentChatRoomArea } = socket.getUserData();

        if (!currentChatRoomArea) {
            return Promise.reject(new Error("currentChatRoomArea is undefined"));
        }

        return this.matrixAreaMembership.leaveAll(socket);
    }

    async handleLeaveChatRoomArea(socket: Socket, chatRoomAreaToLeave: string) {
        try {
            await this.matrixAreaMembership.leave(socket, chatRoomAreaToLeave);
        } catch (error) {
            console.error(error);
        }
    }

    async handleEnterChatRoomAreaQuery(socket: Socket, roomID: string): Promise<void> {
        const { chatID, chatIdVerification } = socket.getUserData();
        if (!chatID && chatIdVerification) {
            // The player walked into the area while their chat ID was being checked: wait for it.
            await chatIdVerification;
        }
        return this.matrixAreaMembership.enter(socket, roomID);
    }

    async handleMapStorageJwtQuery(socket: Socket): Promise<string> {
        const userData = socket.getUserData();

        const mapDetails = await adminService.fetchMapDetails(userData.roomId);

        const wamUrl = !("wamUrl" in mapDetails) ? "" : mapDetails.wamUrl;

        return Jwt.sign({ wamUrl, tags: userData.tags }, SECRET_KEY, {
            expiresIn: "1h",
        });
    }

    deleteSpaceIfEmpty(spaceName: string) {
        const space = this.spaces.get(spaceName);
        if (space && space.isEmpty()) {
            space.cleanup();
        }
    }
}

// Verify that the domain of the url in parameter is in the white list of embeddable domains defined in the .env file (EMBEDDED_DOMAINS_WHITELIST)
/** The back's broadcast settings, without the list of refused meeting rooms when ENFORCE_AREA_SPACE_RIGHTS is off. */
export function withAreaSpaceRights<
    T extends { refusedAreaSpaces?: string[]; listenOnlyAreaSpaces?: string[]; areaSpacesUnknown?: boolean } | undefined
>(settings: T): T {
    if (ENFORCE_AREA_SPACE_RIGHTS || settings === undefined) {
        return settings;
    }
    return { ...settings, refusedAreaSpaces: [], listenOnlyAreaSpaces: [], areaSpacesUnknown: false };
}

const verifyUrlAsDomainInWhiteList = (url: string) => {
    return EMBEDDED_DOMAINS_WHITELIST.some((domain) => url.includes(domain));
};

export const socketManager = new SocketManager();
