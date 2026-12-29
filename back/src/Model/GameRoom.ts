import { createHash } from "crypto";
import path from "path";
import { isDeepStrictEqual } from "util";
import { Metadata } from "@grpc/grpc-js";
import * as Sentry from "@sentry/node";
import { isAxiosError } from "axios";
import type { AreaData, WAMFileFormat } from "@workadventure/map-editor";
import { AREA_LOCK_KEY, GameMapProperties, WAMSettingsUtils } from "@workadventure/map-editor";
import { LocalUrlError } from "@workadventure/map-editor/src/LocalUrlError";
import { mapFetcher } from "@workadventure/map-editor/src/MapFetcher";
import type {
    AreaPropertyVariableMessage,
    ClickObjectSoundMessage,
    ObjectSoundMessage,
    EditMapCommandMessage,
    EmoteEventMessage,
    JoinRoomMessage,
    MapBbbData,
    MapDetailsData,
    MapJitsiData,
    MapThirdPartyData,
    ServerToClientMessage,
    SetAreaPropertyVariableMessage,
    SetPlayerDetailsMessage,
    SubToPusherRoomMessage,
    MegaphoneSettings,
} from "@workadventure/messages";
import { isMapDetailsData, RefreshRoomMessage, VariableWithTagMessage } from "@workadventure/messages";
import { Jitsi } from "@workadventure/shared-utils";
import type { ITiledMap, ITiledMapProperty, Json } from "@workadventure/tiled-map-type-guard";
import { asError } from "catch-unknown";
import {
    ADMIN_API_URL,
    BBB_SECRET,
    BBB_URL,
    ENABLE_CHAT,
    ENABLE_CHAT_UPLOAD,
    INTERNAL_MAP_STORAGE_URL,
    JITSI_ISS,
    JITSI_URL,
    PUBLIC_MAP_STORAGE_PREFIX,
    PUBLIC_MAP_STORAGE_URL,
    SECRET_JITSI_KEY,
    STORE_VARIABLES_FOR_LOCAL_MAPS,
} from "../Enum/EnvironmentVariable";
import type { Admin } from "../Model/Admin";
import type { Movable } from "../Model/Movable";
import type { PositionInterface } from "../Model/PositionInterface";
import { ProtobufUtils } from "../Model/Websocket/ProtobufUtils";
import type {
    EmoteCallback,
    EntersCallback,
    GroupUsersUpdatedCallback,
    LeavesCallback,
    LockGroupCallback,
    MovesCallback,
    PlayerDetailsUpdatedCallback,
} from "../Model/Zone";
import type { EventSocket, RoomSocket, VariableSocket } from "../RoomManager";
import { adminApi } from "../Services/AdminApi";
import { MapLoadingError } from "../Services/MapLoadingError";
import { getMapStorageClient } from "../Services/MapStorageClient";
import { emitError, emitErrorOnRoomSocket } from "../Services/MessageHelpers";
import {
    attendeeCameraAreaSpaces,
    bypassesAreaSpaceRights,
    listenOnlyAreaSpaces,
    refusedAreaSpaces,
} from "../Services/AreaSpaceRights";
import { ModeratorTagFinder } from "../Services/ModeratorTagFinder";
import { VariableError } from "../Services/VariableError";
import { VariablesManager } from "../Services/VariablesManager";
import { wamRetryToken } from "../Services/WamRetryToken";
import { AreaOccupancy } from "./AreaOccupancy";
import { ObjectSounds, sharedSoundOf } from "./ObjectSounds";
import type { BrothersFinder } from "./BrothersFinder";
import { Group } from "./Group";
import { PositionNotifier } from "./PositionNotifier";
import type { UserSocket } from "./User";
import { User } from "./User";
import type { PointInterface } from "./Websocket/PointInterface";

export type ConnectCallback = (user: User, group: Group) => void;
export type DisconnectCallback = (user: User, group: Group) => void;

/**
 * Map storage cannot hold a file for every address: a name with "..", or one that would change the path. Orbit opens
 * such a room on its base map for good, so there is no WAM to wait for. The same rule as Orbit's.
 */
function canHaveWam(roomUrl: string): boolean {
    try {
        const [at, ...names] = new URL(roomUrl).pathname.split("/").filter(Boolean).map(decodeURIComponent);
        return at !== "@" || !names.some((name) => name.includes("..") || /[\\/#?%\t\r\n]/.test(name));
    } catch {
        return true;
    }
}

// The base map Orbit can fall back to is also served while map-storage, or the store behind it, is failing. There is no
// WAM to wait for only if map-storage is up and says itself that it holds no file at this room's address. The ping
// comes first: a proxy also answers 404 for a service that is down. An absence map-storage only inferred from a refusal
// does not count.
async function storageHasNoWam(roomUrl: string): Promise<boolean> {
    const storage = INTERNAL_MAP_STORAGE_URL || PUBLIC_MAP_STORAGE_URL;
    if (!storage || !PUBLIC_MAP_STORAGE_URL) return false;
    try {
        const { hostname, pathname } = new URL(roomUrl);
        const [at, universe, world, room] = pathname.split("/").filter(Boolean).map(decodeURIComponent);
        if (at !== "@" || !room) return false;
        const ping = await fetch(`${storage.replace(/\/+$/, "")}/ping`, { signal: AbortSignal.timeout(3000) });
        if (!ping.ok || (await ping.text()).trim() !== "pong") return false;
        // Encoded again: map-storage reads a bare "+" in an address as a space.
        const file = [universe, world, room].map(encodeURIComponent).join("/");
        const wamUrl = `${PUBLIC_MAP_STORAGE_URL.replace(/\/+$/, "")}/${hostname}/${file}/map.wam`;
        await mapFetcher.fetchFile(wamUrl, true, true, INTERNAL_MAP_STORAGE_URL, PUBLIC_MAP_STORAGE_PREFIX);
        return false;
    } catch (error) {
        if (!isAxiosError(error) || error.response?.status !== 404) return false;
        return !error.response.headers["x-absence-inferred"];
    }
}

/** Who asked for an edit of a room they are not in, with their rights there. */
export interface ElsewhereEditor {
    tags: string[];
    canEdit: boolean;
    uuid: string;
    name: string;
}

/** Saves one edit of a room's map, and returns it as map-storage accepted it. */
export function saveEditForRoom(
    wamUrl: string,
    message: EditMapCommandMessage,
    editor: ElsewhereEditor
): Promise<EditMapCommandMessage> {
    return new Promise<EditMapCommandMessage>((resolve, reject) => {
        getMapStorageClient().handleEditMapCommandWithKeyMessage(
            {
                mapKey: wamUrl,
                editMapCommandMessage: message,
                connectedUserTags: editor.tags,
                userCanEdit: editor.canEdit,
                userUUID: editor.uuid,
                userName: editor.name,
            },
            (err: unknown, saved: EditMapCommandMessage) => {
                if (err) {
                    reject(asError(err));
                } else if (saved.editMapMessage?.message?.$case === "errorCommandMessage") {
                    reject(new Error(saved.editMapMessage.message.errorCommandMessage.reason));
                } else {
                    resolve(saved);
                }
            }
        );
    });
}

export class GameRoom implements BrothersFinder {
    public readonly id: string;
    // Users, sorted by ID
    private readonly users = new Map<number, User>();
    private readonly usersByUuid = new Map<string, Set<User>>();
    private readonly groups: Map<number, Group> = new Map<number, Group>();
    private readonly admins = new Set<Admin>();

    private itemsState = new Map<number, unknown>();

    private readonly positionNotifier: PositionNotifier;
    private versionNumber = 1;
    private nextUserId = 1;

    private roomListeners: Set<RoomSocket> = new Set<RoomSocket>();
    // How many people are inside each area with a "Max people" setting, shared with everyone in the room
    private readonly areaOccupancy = new AreaOccupancy((areaPropertyVariableMessage) =>
        this.dispatchRoomMessage({
            message: {
                $case: "areaPropertyVariableMessage",
                areaPropertyVariableMessage,
            },
        })
    );
    // The objects' clicked sounds that other people hear (#1627)
    private readonly objectSounds = new ObjectSounds((objectSoundMessage) =>
        this.dispatchRoomMessage({
            message: {
                $case: "objectSoundMessage",
                objectSoundMessage,
            },
        })
    );
    private variableListeners: Map<string, Set<VariableSocket>> = new Map<string, Set<VariableSocket>>();
    // The key is the event name
    private eventListeners: Map<string, Set<EventSocket>> = new Map<string, Set<EventSocket>>();

    private constructor(
        public readonly _roomUrl: string,
        private _roomGroup: string | null,
        private readonly connectCallback: ConnectCallback,
        private readonly disconnectCallback: DisconnectCallback,
        private readonly minDistance: number,
        private readonly groupRadius: number,
        onEnters: EntersCallback,
        onMoves: MovesCallback,
        onLeaves: LeavesCallback,
        onEmote: EmoteCallback,
        onLockGroup: LockGroupCallback,
        onPlayerDetailsUpdated: PlayerDetailsUpdatedCallback,
        onGroupUsersUpdated: GroupUsersUpdatedCallback,
        private thirdParty: MapThirdPartyData | undefined,
        private editable: boolean,
        private _mapUrl: string,
        private _wamUrl?: string,
        private _wamSettings: WAMFileFormat["settings"] = {}
    ) {
        // uniq id for the room is timestamp
        this.id = Date.now().toString();

        // A zone is 10 sprites wide.
        this.positionNotifier = new PositionNotifier(
            320,
            320,
            onEnters,
            onMoves,
            onLeaves,
            onEmote,
            onLockGroup,
            onPlayerDetailsUpdated,
            onGroupUsersUpdated
        );
    }

    public static async create(
        roomUrl: string,
        connectCallback: ConnectCallback,
        disconnectCallback: DisconnectCallback,
        minDistance: number,
        groupRadius: number,
        onEnters: EntersCallback,
        onMoves: MovesCallback,
        onLeaves: LeavesCallback,
        onEmote: EmoteCallback,
        onLockGroup: LockGroupCallback,
        onPlayerDetailsUpdated: PlayerDetailsUpdatedCallback,
        onGroupUsersUpdated: GroupUsersUpdatedCallback
    ): Promise<GameRoom> {
        const mapDetails = await GameRoom.getMapDetails(roomUrl);
        const wamUrl = mapDetails.wamUrl;

        let mapUrl: string;
        let wamFile: WAMFileFormat | undefined = undefined;

        if (!wamUrl && mapDetails.mapUrl) {
            mapUrl = mapDetails.mapUrl;
        } else if (wamUrl) {
            wamFile = await mapFetcher.fetchWamFile(wamUrl, INTERNAL_MAP_STORAGE_URL, PUBLIC_MAP_STORAGE_PREFIX);
            mapUrl = new URL(wamFile.mapUrl, wamUrl).toString();
        } else {
            throw new Error("No mapUrl or wamUrl");
        }

        const gameRoom = new GameRoom(
            roomUrl,
            mapDetails.group,
            connectCallback,
            disconnectCallback,
            minDistance,
            groupRadius,
            onEnters,
            onMoves,
            onLeaves,
            onEmote,
            onLockGroup,
            onPlayerDetailsUpdated,
            onGroupUsersUpdated,
            mapDetails.thirdParty ?? undefined,
            mapDetails.editable ?? false,
            mapUrl,
            wamUrl,
            wamFile ? wamFile.settings : undefined
        );
        // The areas read to create the room are the first copy to fall back on (see getAreaSpacePolicyFor)
        gameRoom.lastGoodWam = wamFile;
        gameRoom.areaOccupancy.setAreas(areasOf(wamFile), []);

        return gameRoom;
    }

    // Older Orbit versions can return just the base map while map-storage restarts. Standalone TMJs
    // and Orbit's start/sign-in maps (no group) are intentionally bare.
    private mayHaveMissingWam(): boolean {
        return !!(
            ADMIN_API_URL &&
            (PUBLIC_MAP_STORAGE_URL || INTERNAL_MAP_STORAGE_URL) &&
            this._roomGroup &&
            !this._wamUrl &&
            canHaveWam(this._roomUrl)
        );
    }

    // Set once Orbit has answered without a WAM and map-storage holds none either: the room is a plain TMJ map, so its
    // areas open. A file can still be written later, so an occupied room keeps looking, without making anyone wait.
    private bareByDesign = false;

    private selectTmj(mapUrl: string): void {
        if (mapUrl === this._mapUrl) return;
        this._mapUrl = mapUrl;
        this.resetMapCaches();
    }

    private wamRecovery?: Promise<void>;
    private wamRetryTimer?: ReturnType<typeof setTimeout>;
    private mapSelection = 0;
    private selectingMap = false;
    // Goes up only when a map switch went through: one that failed chose nothing over what a replaced file says.
    private mapChoice = 0;

    public recoverWamIfMissing(): Promise<void> | undefined {
        if (!this.mayHaveMissingWam() || this.bareByDesign) return;
        return this.startWamRecovery();
    }

    private startWamRecovery(): Promise<void> {
        this.wamRecovery ??= this.recoverWam().finally(() => {
            this.wamRecovery = undefined;
        });
        return this.wamRecovery;
    }

    // Lookups can create a room long before its first resident joins. Keep one retry loop only
    // while occupied. After the initial 90 seconds, check every two minutes plus on demand.
    private updateWamRetry(attempt = 0): void {
        if (!this.mayHaveMissingWam() || (this.users.size === 0 && this.admins.size === 0)) {
            if (this.wamRetryTimer !== undefined) clearTimeout(this.wamRetryTimer);
            this.wamRetryTimer = undefined;
            return;
        }
        if (this.wamRetryTimer !== undefined) return;
        const timer = setTimeout(
            () => {
                void this.startWamRecovery()
                    .catch((error) => console.warn("Could not restore the room's WAM", error))
                    .finally(() => {
                        // Still closed after the first 90 seconds: someone has to hear about it.
                        if (attempt === 5 && this.mayHaveMissingWam() && !this.bareByDesign) {
                            Sentry.captureMessage("A room has no WAM address: its restricted areas stay closed", {
                                level: "error",
                                extra: { roomUrl: this._roomUrl },
                            });
                        }
                        // The room may have emptied and been occupied again while the read ran.
                        if (this.wamRetryTimer !== timer) return;
                        this.wamRetryTimer = undefined;
                        this.updateWamRetry(attempt + 1);
                    });
            },
            this.bareByDesign || attempt >= 6 ? 120000 : Math.min(2000 * 2 ** attempt, 30000)
        );
        this.wamRetryTimer = timer;
        timer.unref?.();
    }

    private async recoverWam(): Promise<void> {
        if (this.selectingMap) return;
        const selection = this.mapSelection;
        let details = await GameRoom.getMapDetails(this._roomUrl, AbortSignal.timeout(10000));
        // An answer without a WAM can be a storage failure, or a room that has none. It is the second only if
        // map-storage holds no file for it and Orbit still gives none when asked again.
        if (!details.wamUrl && (await storageHasNoWam(this._roomUrl))) {
            details = await GameRoom.getMapDetails(this._roomUrl, AbortSignal.timeout(10000));
            if (selection === this.mapSelection && !details.wamUrl && details.group === this._roomGroup) {
                if (this.bareByDesign) return;
                this.bareByDesign = true;
                this.updateWamRetry();
                await this.sendMegaphoneSettingsToUsers();
                return;
            }
        }
        const { wamUrl } = details;
        if (selection !== this.mapSelection || !wamUrl || details.group !== this._roomGroup) return;

        const wasBare = this.bareByDesign;
        // There is a file after all: the areas stay closed until its rules are read.
        this.bareByDesign = false;
        // Said before anything is waited for: the people here still hold the open rules of a room without a file.
        if (wasBare) void this.sendMegaphoneSettingsToUsers();
        await this.applyRecoveredWam(wamUrl, details.editable ?? false, selection);
    }

    private async applyRecoveredWam(wamUrl: string, editable: boolean, selection: number): Promise<void> {
        const wam = await mapFetcher.fetchWamFile(wamUrl, INTERNAL_MAP_STORAGE_URL, PUBLIC_MAP_STORAGE_PREFIX);
        if (selection !== this.mapSelection) return;
        // A replacement can clear the command queue while an editor still serves an old WAM.
        // Require positive confirmation of the durable copy, since old servers ignore the digest.
        const digest = createHash("sha256").update(JSON.stringify(wam)).digest("hex");
        const metadata = new Metadata();
        metadata.set("x-wam-sha256", digest);
        const synced = await new Promise<boolean>((resolve, reject) => {
            let verified = false;
            const call = getMapStorageClient().handleUpdateMapToNewestMessage(
                { mapKey: wamUrl, updateMapToNewestMessage: { commandId: wam.lastCommandId } },
                metadata,
                { deadline: Date.now() + 3000 },
                (error, result) => {
                    if (error) reject(error);
                    else resolve(verified && result.editMapCommands.length === 0);
                }
            );
            call.once("metadata", (reply: Metadata) => {
                const confirmation = reply.get("x-wam-verified-sha256");
                verified = confirmation.length === 1 && confirmation[0] === digest;
            });
        });
        if (!synced || selection !== this.mapSelection) return;
        // Check the editor again after sync.
        const current = await this.fetchConfirmedWam(wamUrl);
        if (selection !== this.mapSelection || !isDeepStrictEqual(wam, current)) return;
        const mapUrl = new URL(wam.mapUrl, wamUrl).toString();
        if (mapUrl !== this._mapUrl) {
            this.selectTmj(mapUrl);
        } else if (this.mapPromise) {
            // Keep live variables on a healthy map. A failed or still failing TMJ read also
            // cached a manager without map rules, and a failed moderator lookup.
            const previous = this.mapPromise;
            void previous.catch(() => {
                if (this.mapPromise === previous) this.resetMapCaches();
            });
        }
        this.jitsiModeratorTagFinderPromise = undefined;
        // From here a replacement's notice finds this room. One committed since the reads above had nothing to find,
        // so their copy is not published: the file is read again, and the areas stay closed until it has been.
        this._wamUrl = wamUrl;
        this.updateWamRetry();
        this.editable = editable;
        await this.reloadWamRules();
        this.sendRefreshRoomMessageToUsers();
    }

    // A fresh address each time: no cache answers it, and map-storage compares its copy with the file first.
    private fetchConfirmedWam(wamUrl: string): Promise<WAMFileFormat> {
        const url = new URL(wamUrl);
        url.searchParams.append("_wamRetry", wamRetryToken());
        return mapFetcher.fetchWamFile(url.href, INTERNAL_MAP_STORAGE_URL, PUBLIC_MAP_STORAGE_PREFIX);
    }

    private wamSettingsVersion = 0;
    // A reload still owes the broadcast settings: the first read begun since then applies them.
    private settingsToRead: { settingsVersion: number; from: number } | undefined;
    // It owes the TMJ too, which a replaced file can change.
    private tmjToRead: { choice: number; from: number } | undefined;

    // The TMJ comes from the same copy as the rules. A map switch made here since the reload began is newer than it.
    private selectTmjOf(wam: WAMFileFormat, choice: number): void {
        if (choice !== this.mapChoice || !this._wamUrl) return;
        this.selectTmj(new URL(wam.mapUrl, this._wamUrl).toString());
    }

    // Replacements of the file announced to this room, and the latest one people were asked to reload for.
    // Nobody is asked while map-storage may still serve the copy from before a replacement.
    private replacements = 0;
    private reloadAsked = 0;

    /**
     * Another writer replaced the file: its rules are read again, and the people here are owed a reload.
     * Returns the number of this replacement, for askOwedReload.
     */
    public reloadReplacedWam(): number {
        this.replacements += 1;
        void this.reloadWamRules();
        return this.replacements;
    }

    /**
     * Once map-storage has let go of its old copy, or the new file has been read back from it. A later replacement
     * stays owed: a read begun for it covers the earlier ones, an answer about an earlier one does not cover it.
     */
    public askOwedReload(replacement = this.replacements): void {
        if (replacement <= this.reloadAsked) return;
        this.reloadAsked = replacement;
        this.sendRefreshRoomMessageToUsers();
    }

    /** The file was replaced outside this room's own edits: read its rules again, or take them from `confirmed`. */
    public async reloadWamRules(
        confirmed?: WAMFileFormat,
        keepSettings = false,
        choice = this.mapChoice
    ): Promise<void> {
        this.wamPromise = confirmed && Promise.resolve(confirmed);
        this.confirmWamFrom = confirmed ? undefined : this.wamVersion + 1;
        if (confirmed) {
            this.lastGoodWam = confirmed;
            this.lastGoodWamVersion = ++this.wamVersion;
            this.tmjToRead = undefined;
            this.selectTmjOf(confirmed, choice);
        } else {
            this.tmjToRead = { choice, from: this.wamVersion + 1 };
        }
        this.jitsiModeratorTagFinderPromise = undefined;
        // A newer reload, or a settings edit made in this room, wins over this read. A reload that keeps the
        // settings leaves alone whatever an earlier one still owes.
        if (!keepSettings) {
            const settingsVersion = ++this.wamSettingsVersion;
            this.settingsToRead = confirmed ? undefined : { settingsVersion, from: this.wamVersion + 1 };
            if (confirmed) this._wamSettings = confirmed.settings ?? {};
        }
        try {
            await this.getWam();
        } catch (e) {
            console.warn(`Could not read the broadcast settings of ${this._roomUrl}`, e);
        }
        await Promise.all([this.sendMegaphoneSettingsToUsers(), this.refreshAreaOccupancy()]);
    }

    public getUsers(): Map<number, User> {
        return this.users;
    }

    public dispatchRoomMessage(message: SubToPusherRoomMessage): void {
        // Dispatch the message on the room listeners
        for (const socket of this.roomListeners) {
            socket.write({
                payload: [message],
            });
        }
    }

    public sendRefreshRoomMessageToUsers(): void {
        // Through User.write: for someone whose join reply is not out yet, it follows that reply, or it is lost.
        this.users.forEach((user) =>
            user.write({
                $case: "refreshRoomMessage",
                refreshRoomMessage: RefreshRoomMessage.fromPartial({
                    roomId: this._roomUrl,
                    timeToRefresh: 30,
                }),
            })
        );
    }

    public getUserByUuid(uuid: string): User | undefined {
        const users = this.usersByUuid.get(uuid);
        if (users === undefined) {
            return undefined;
        }
        const [user] = users;
        return user;
    }

    public getUserById(id: number): User | undefined {
        return this.users.get(id);
    }

    public getUsersByUuid(uuid: string): Set<User> {
        return this.usersByUuid.get(uuid) ?? new Set();
    }

    public async join(socket: UserSocket, joinRoomMessage: JoinRoomMessage): Promise<User> {
        const positionMessage = joinRoomMessage.positionMessage;
        if (positionMessage === undefined) {
            throw new Error("Missing position message");
        }
        const position = ProtobufUtils.toPointInterface(positionMessage);

        this.nextUserId++;
        const user = await User.create(
            this.nextUserId,
            joinRoomMessage.userUuid,
            joinRoomMessage.isLogged,
            joinRoomMessage.IPAddress,
            position,
            this.positionNotifier,
            joinRoomMessage.availabilityStatus,
            socket,
            joinRoomMessage.tag,
            joinRoomMessage.canEdit,
            joinRoomMessage.visitCardUrl ?? null,
            joinRoomMessage.name,
            joinRoomMessage.characterTextures,
            this._roomUrl,
            this._roomGroup ?? undefined,
            this,
            joinRoomMessage.companionTexture,
            undefined,
            undefined,
            joinRoomMessage.activatedInviteUser,
            joinRoomMessage.applications,
            joinRoomMessage.chatID,
            undefined,
            joinRoomMessage.permissions
        );

        this.users.set(user.id, user);
        this.updateWamRetry();
        let set = this.usersByUuid.get(user.uuid);
        if (set === undefined) {
            set = new Set<User>();
            this.usersByUuid.set(user.uuid, set);
        }
        set.add(user);
        this.areaOccupancy.userMoved(user);
        this.updateUserGroup(user);

        // Notify admins
        for (const admin of this.admins) {
            admin.sendUserJoin(user.uuid, user.name, user.IPAddress);
        }

        return user;
    }

    public leave(user: User) {
        if (user.disconnected === true) {
            console.warn("User ", user.id, "already disconnected!");
            return;
        }
        user.disconnected = true;

        if (!this.users.has(user.id)) {
            console.warn("User ", user.id, "does not belong to this game room! It should!");
        }

        // If a user leaves the group, it cannot lead or follow anymore.
        user.cancelFollowRequest();
        if (user.hasFollowers()) {
            user.stopLeading();
        }
        if (user.following) {
            user.following.delFollower(user);
        }

        if (user.group !== undefined) {
            this.leaveGroup(user);
        }

        this.users.delete(user.id);
        this.updateWamRetry();
        this.areaOccupancy.userLeft(user);

        const set = this.usersByUuid.get(user.uuid);
        if (set !== undefined) {
            set.delete(user);
            if (set.size === 0) {
                this.usersByUuid.delete(user.uuid);
            }
        }

        if (user !== undefined) {
            this.positionNotifier.leave(user);
        }

        // Notify admins
        for (const admin of this.admins) {
            admin.sendUserLeft(user.uuid /*, user.name, user.IPAddress*/);
        }
    }

    public isEmpty(): boolean {
        return (
            this.users.size === 0 &&
            this.admins.size === 0 &&
            this.roomListeners.size === 0 &&
            this.variableListeners.size === 0 &&
            this.eventListeners.size === 0
        );
    }

    public updatePosition(user: User, userPosition: PointInterface): void {
        user.setPosition(userPosition);
        this.areaOccupancy.userMoved(user);
        this.updateUserGroup(user);
    }

    /** The live state of the room's area settings, for a player who arrives (see AreaOccupancy). */
    public getAreaPropertyVariables(): AreaPropertyVariableMessage[] {
        return this.areaOccupancy.getVariables();
    }

    /**
     * Whether two players may share a bubble: not when one is inside a full or locked room and the other outside it,
     * so nobody talks into it from its edge.
     */
    public canMeet(user1: User, user2: User): boolean {
        return !this.areaOccupancy.separatesClosedArea(user1.getPosition(), user2.getPosition());
    }

    /**
     * A player asks to change the live state of an area setting: lock or unlock a lockable room (#1622). Who may is
     * checked by AreaOccupancy; anything else is ignored.
     */
    public setAreaPropertyVariable(user: User, message: SetAreaPropertyVariableMessage): void {
        if (message.key !== AREA_LOCK_KEY || (message.value !== "true" && message.value !== "false")) {
            return;
        }
        this.areaOccupancy.setLocked(user, message.areaId, message.propertyId, message.value === "true");
    }

    /**
     * A player clicks an object whose sound other people hear (#1627). The room's saved map must have that sound, and
     * gives its loop, its wait and its length. Nothing the clicker sends about the sound is used.
     */
    public async clickObjectSound(message: ClickObjectSoundMessage): Promise<void> {
        const wam = await this.wamForObjectSounds();
        const sound = sharedSoundOf(wam, message.entityId, message.propertyId);
        if (!sound) {
            return;
        }
        this.objectSounds.click({
            ...message,
            loop: sound.loop,
            waitSeconds: sound.waitSeconds,
            // Never the clicker's: a sound without a saved length counts as unknown (0), like a live stream
            durationSeconds: sound.durationSeconds,
        });
    }

    /**
     * The objects' clicked sounds still playing, for a player who arrives. A sound whose object was deleted, or that
     * the saved map no longer has as it was clicked, is left out.
     */
    public async getObjectSounds(): Promise<ObjectSoundMessage[]> {
        const wam = await this.wamForObjectSounds();
        return this.objectSounds.getMessages((entityId, propertyId) => sharedSoundOf(wam, entityId, propertyId));
    }

    /** The saved map the objects' sounds are read from, or the last copy read when it can't be read now */
    private async wamForObjectSounds(): Promise<WAMFileFormat | undefined> {
        try {
            return await this.getWam();
        } catch (e) {
            console.warn(`Could not read the objects of ${this._roomUrl} for their sounds`, e);
            return this.lastGoodWam;
        }
    }

    private canJoinGroup(user: User, group: Group): boolean {
        return group.getUsers().every((member) => this.canMeet(user, member));
    }

    updatePlayerDetails(user: User, playerDetailsMessage: SetPlayerDetailsMessage) {
        user.updateDetails(playerDetailsMessage);
        if (user.group !== undefined && user.silent) {
            this.leaveGroup(user);
        }
    }

    private updateUserGroup(user: User): void {
        if (user.silent) {
            return;
        }

        const group = user.group;
        const closestItem: User | Group | null = this.searchClosestAvailableUserOrGroup(user);

        if (group === undefined) {
            // If the user is not part of a group:
            //  should he join a group?

            // If the user is moving, don't try to join
            if (user.getPosition().moving) {
                return;
            }

            if (closestItem !== null) {
                if (closestItem instanceof Group) {
                    // Let's join the group!
                    closestItem.join(user);
                    closestItem.setOutOfBounds(false);
                } else {
                    const closestUser: User = closestItem;
                    const group: Group = new Group(
                        this._roomUrl,
                        [user, closestUser],
                        this.groupRadius,
                        this.connectCallback,
                        this.disconnectCallback,
                        this.positionNotifier,
                        (candidate, group) => this.canJoinGroup(candidate, group)
                    );
                    this.groups.set(group.getId(), group);
                }
            }
        } else {
            let hasKickOutSomeone = false;
            let followingMembers: User[] = [];

            const previewNewGroupPosition = group.previewGroupPosition();

            if (!previewNewGroupPosition) {
                this.leaveGroup(user);
                return;
            }

            if (user.hasFollowers() || user.following) {
                followingMembers = user.hasFollowers()
                    ? group.getUsers().filter((currentUser) => currentUser.following === user)
                    : group.getUsers().filter((currentUser) => currentUser.following === user.following);

                // If all group members are part of the same follow group
                if (group.getUsers().length - 1 === followingMembers.length) {
                    let isOutOfBounds = false;

                    // If a follower is far away from the leader, "outOfBounds" is set to true
                    for (const member of followingMembers) {
                        const distance = GameRoom.computeDistanceBetweenPositions(
                            member.getPosition(),
                            previewNewGroupPosition
                        );

                        if (distance > this.groupRadius) {
                            isOutOfBounds = true;
                            break;
                        }
                    }
                    group.setOutOfBounds(isOutOfBounds);
                }
            }

            // Check if the moving user has kicked out another user
            for (const headMember of group.getGroupHeads()) {
                if (!headMember.group) {
                    this.leaveGroup(headMember);
                    continue;
                }

                const headPosition = headMember.getPosition();
                const distance = GameRoom.computeDistanceBetweenPositions(headPosition, previewNewGroupPosition);

                if (distance > this.groupRadius) {
                    hasKickOutSomeone = true;
                    break;
                }
            }

            /**
             * If the current moving user has kicked another user from the radius,
             * the moving user leaves the group because he is too far away.
             */
            const userDistance = GameRoom.computeDistanceBetweenPositions(user.getPosition(), previewNewGroupPosition);

            if (hasKickOutSomeone && userDistance > this.groupRadius) {
                if (user.hasFollowers() && group.getUsers().length === 3 && followingMembers.length === 1) {
                    const other = group
                        .getUsers()
                        .find((currentUser) => !currentUser.hasFollowers() && !currentUser.following);
                    if (other) {
                        this.leaveGroup(other);
                    }
                } else if (user.hasFollowers()) {
                    this.leaveGroup(user);
                    for (const member of followingMembers) {
                        this.leaveGroup(member);
                    }

                    // Re-create a group with the followers
                    const newGroup: Group = new Group(
                        this._roomUrl,
                        [user, ...followingMembers],
                        this.groupRadius,
                        this.connectCallback,
                        this.disconnectCallback,
                        this.positionNotifier,
                        (candidate, group) => this.canJoinGroup(candidate, group)
                    );
                    this.groups.set(newGroup.getId(), newGroup);
                } else {
                    this.leaveGroup(user);
                }
            }
        }

        user.group?.updatePosition();
        user.group?.searchForNearbyUsers();
    }

    public sendToOthersInGroupIncludingUser(user: User, message: ServerToClientMessage): void {
        user.group?.getUsers().forEach((currentUser: User) => {
            if (currentUser.id !== user.id) {
                currentUser.socket.write(message);
            }
        });
    }

    /**
     * Makes a user leave a group and closes and destroy the group if the group contains only one remaining person.
     *
     * @param user
     */
    private leaveGroup(user: User): void {
        const group = user.group;
        if (group === undefined) {
            throw new Error("The user is part of no group");
        }

        group.leave(user);
        if (group.isEmpty()) {
            group.destroy();
            if (!this.groups.has(group.getId())) {
                throw new Error(`Could not find group ${group.getId()} referenced by user ${user.id} in World.`);
            }
            this.groups.delete(group.getId());
            //todo: is the group garbage collected?
        } else {
            group.updatePosition();
            //this.positionNotifier.updatePosition(group, group.getPosition(), oldPosition);
        }
    }

    /**
     * Looks for the closest user that is:
     * - close enough (distance <= minDistance)
     * - not in a group
     * - not silent
     * OR
     * - close enough to a group (distance <= groupRadius)
     */
    private searchClosestAvailableUserOrGroup(user: User): User | Group | null {
        let minimumDistanceFound: number = Math.max(this.minDistance, this.groupRadius);
        let matchingItem: User | Group | null = null;
        this.users.forEach((currentUser) => {
            // Let's only check users that are not part of a group
            if (typeof currentUser.group !== "undefined") {
                return;
            }
            if (currentUser === user) {
                return;
            }
            if (currentUser.silent) {
                return;
            }
            if (!this.canMeet(user, currentUser)) {
                return;
            }

            const distance = GameRoom.computeDistance(user, currentUser); // compute distance between peers.

            if (distance <= minimumDistanceFound && distance <= this.minDistance) {
                minimumDistanceFound = distance;
                matchingItem = currentUser;
            }
        });

        this.groups.forEach((group: Group) => {
            if (group.isFull() || group.isLocked() || !this.canJoinGroup(user, group)) {
                return;
            }
            const distance = GameRoom.computeDistanceBetweenPositions(user.getPosition(), group.getPosition());
            if (distance <= minimumDistanceFound && distance <= this.groupRadius) {
                minimumDistanceFound = distance;
                matchingItem = group;
            }
        });

        return matchingItem;
    }

    public static computeDistance(user1: User, user2: User): number {
        const user1Position = user1.getPosition();
        const user2Position = user2.getPosition();
        return Math.sqrt(
            Math.pow(user2Position.x - user1Position.x, 2) + Math.pow(user2Position.y - user1Position.y, 2)
        );
    }

    public static computeDistanceBetweenPositions(position1: PositionInterface, position2: PositionInterface): number {
        return Math.sqrt(Math.pow(position2.x - position1.x, 2) + Math.pow(position2.y - position1.y, 2));
    }

    public setItemState(itemId: number, state: unknown) {
        this.itemsState.set(itemId, state);
    }

    public getItemsState(): Map<number, unknown> {
        return this.itemsState;
    }

    public async setVariable(name: string, value: string, user: User | "RoomApi"): Promise<void> {
        // First, let's check if "user" is allowed to modify the variable.
        const variableManager = await this.getVariableManager();

        try {
            const readableBy = variableManager.setVariable(name, value, user);

            // If the variable was not changed, let's not dispatch anything.
            if (readableBy === false) {
                return;
            }

            // TODO: should we batch those every 100ms?
            const variableMessage: Partial<VariableWithTagMessage> = {
                name,
                value,
            };
            if (readableBy) {
                variableMessage.readableBy = readableBy;
            }

            // Dispatch the message on the room listeners
            this.sendSubMessageToRoom({
                message: {
                    $case: "variableMessage",
                    variableMessage: VariableWithTagMessage.fromPartial(variableMessage),
                },
            });

            // Dispatch the variable update to variable listeners
            const listeners = this.variableListeners.get(name);
            for (const listener of listeners ?? []) {
                listener.write(JSON.parse(value));
            }
        } catch (e) {
            if (e instanceof VariableError) {
                // Ok, we have an error setting a variable. Either the user is trying to hack the map... or the map
                // is not up-to-date. So let's try to reload the map from scratch.
                if (this.variableManagerLastLoad === undefined) {
                    throw e;
                }
                const lastLoaded = new Date().getTime() - this.variableManagerLastLoad.getTime();
                if (lastLoaded < 10000) {
                    console.error(
                        'An error occurred while setting the "' +
                            name +
                            "\" variable. But we tried to reload the map less than 10 seconds ago, so let's fail."
                    );
                    // Do not try to reload if we tried to reload less than 10 seconds ago.
                    throw e;
                }

                // Reset the variable manager
                this.variableManagerPromise = undefined;
                this.mapPromise = undefined;

                console.error(
                    'An error occurred while setting the "' + name + "\" variable. Let's reload the map and try again"
                );
                // Try to set the variable again!
                await this.setVariable(name, value, user);
            } else {
                throw e;
            }
        }
    }

    public addZoneListener(call: RoomSocket, x: number, y: number): Set<Movable> {
        return this.positionNotifier.addZoneListener(call, x, y);
    }

    public removeZoneListener(call: RoomSocket, x: number, y: number): void {
        return this.positionNotifier.removeZoneListener(call, x, y);
    }

    public adminJoin(admin: Admin): void {
        this.admins.add(admin);
        this.updateWamRetry();

        // Let's send all connected users
        for (const user of this.users.values()) {
            admin.sendUserJoin(user.uuid, user.name, user.IPAddress);
        }
    }

    public adminLeave(admin: Admin): void {
        this.admins.delete(admin);
        this.updateWamRetry();
    }

    public async incrementVersion(): Promise<number> {
        // Invalidate pending recovery before either read. Only the newest selection may publish
        // its result or allow recovery again, including when two refresh requests overlap.
        const selection = ++this.mapSelection;
        this.selectingMap = true;
        try {
            const mapDetails = await GameRoom.getMapDetails(this._roomUrl, AbortSignal.timeout(10000));
            const mapUrl = await mapFetcher.getMapUrl(
                mapDetails.mapUrl,
                mapDetails.wamUrl,
                INTERNAL_MAP_STORAGE_URL,
                PUBLIC_MAP_STORAGE_PREFIX
            );
            if (selection !== this.mapSelection) return this.versionNumber;
            this.mapChoice++;
            if (this._mapUrl !== mapUrl) {
                this._mapUrl = mapUrl;
                this.resetMapCaches();
            }
            return ++this.versionNumber;
        } finally {
            if (selection === this.mapSelection) this.selectingMap = false;
        }
    }

    public emitEmoteEvent(user: User, emoteEventMessage: EmoteEventMessage) {
        this.positionNotifier.emitEmoteEvent(user, emoteEventMessage);
    }

    public emitLockGroupEvent(user: User, groupId: number) {
        this.positionNotifier.emitLockGroupEvent(user, groupId);
    }

    public addRoomListener(socket: RoomSocket) {
        this.roomListeners.add(socket);
    }

    public removeRoomListener(socket: RoomSocket) {
        this.roomListeners.delete(socket);
    }

    public addVariableListener(socket: VariableSocket) {
        let listenersSet = this.variableListeners.get(socket.request.name);
        if (!listenersSet) {
            listenersSet = new Set<VariableSocket>();
            this.variableListeners.set(socket.request.name, listenersSet);
        }
        listenersSet.add(socket);
    }

    public removeVariableListener(socket: VariableSocket) {
        let listenersSet = this.variableListeners.get(socket.request.name);
        if (!listenersSet) {
            listenersSet = new Set<VariableSocket>();
            this.variableListeners.set(socket.request.name, listenersSet);
        }
        listenersSet.add(socket);
    }

    public addEventListener(socket: EventSocket) {
        let listenersSet = this.eventListeners.get(socket.request.name);
        if (!listenersSet) {
            listenersSet = new Set<EventSocket>();
            this.eventListeners.set(socket.request.name, listenersSet);
        }
        listenersSet.add(socket);
    }

    public removeEventListener(socket: EventSocket) {
        const listenersSet = this.eventListeners.get(socket.request.name);
        if (listenersSet) {
            listenersSet.delete(socket);
            if (listenersSet.size === 0) {
                this.eventListeners.delete(socket.request.name);
            }
        }
    }

    /**
     * Connects to the admin server to fetch map details.
     * If there is no admin server, the map details are generated by analysing the map URL (that must be in the form: /_/instance/map_url)
     */
    private static async getMapDetails(roomUrl: string, signal?: AbortSignal): Promise<MapDetailsData> {
        if (!ADMIN_API_URL) {
            const roomUrlObj = new URL(roomUrl);

            let mapUrl = undefined;
            let wamUrl = undefined;
            let canEdit = false;
            const match = /\/~\/(.+)/.exec(roomUrlObj.pathname);
            if (match && PUBLIC_MAP_STORAGE_URL) {
                if (path.extname(roomUrlObj.pathname) === ".tmj") {
                    mapUrl = `${PUBLIC_MAP_STORAGE_URL}/${match[1]}`;
                } else {
                    wamUrl = `${PUBLIC_MAP_STORAGE_URL}/${match[1]}`;
                }
                canEdit = true;
            } else {
                const match = /\/_\/[^/]+\/(.+)/.exec(roomUrlObj.pathname);
                if (!match) {
                    console.error("Unexpected room URL", roomUrl);
                    Sentry.captureException(`Unexpected room URL ${roomUrl}`);
                    throw new Error('Unexpected room URL "' + roomUrl + '"');
                }

                mapUrl = roomUrlObj.protocol + "//" + match[1];
            }
            return {
                mapUrl,
                wamUrl,
                editable: canEdit,
                authenticationMandatory: null,
                group: null,
                showPoweredBy: true,
                enableChat: ENABLE_CHAT,
                enableChatUpload: ENABLE_CHAT_UPLOAD,
            };
        }

        const result = isMapDetailsData.safeParse(await adminApi.fetchMapDetails(roomUrl, signal));

        if (result.success) {
            return result.data;
        }

        console.error(result.error.issues);
        console.error("Unexpected room redirect or error received while querying map details", result);
        Sentry.captureException(result.error.issues);
        Sentry.captureException(
            `Unexpected room redirect or error received while querying map details ${JSON.stringify(result)}`
        );
        throw new Error("Unexpected room redirect received or error while querying map details");
    }

    private mapPromise: Promise<ITiledMap> | undefined;

    private resetMapCaches(): void {
        this.mapPromise = undefined;
        this.variableManagerPromise = undefined;
        this.bbbModeratorTagFinderPromise = undefined;
        this.jitsiModeratorTagFinderPromise = undefined;
    }

    /**
     * Returns a promise to the map file.
     * @throws LocalUrlError if the map we are trying to load is hosted on a local network
     * @throws Error
     */
    private getMap(canLoadLocalUrl = false): Promise<ITiledMap> {
        if (!this.mapPromise) {
            this.mapPromise = mapFetcher.fetchMap(
                this._mapUrl,
                this._wamUrl,
                canLoadLocalUrl,
                STORE_VARIABLES_FOR_LOCAL_MAPS,
                INTERNAL_MAP_STORAGE_URL,
                PUBLIC_MAP_STORAGE_PREFIX
            );
        }

        return this.mapPromise;
    }

    private wamPromise: Promise<WAMFileFormat> | undefined;
    // The last copy of the room's areas that was read successfully, and which read it came from (see getWam)
    private lastGoodWam: WAMFileFormat | undefined;
    private wamVersion = 0;
    private lastGoodWamVersion = 0;
    // Set by a reload that brought no confirmed copy: until a confirmed read succeeds, the ordinary address could
    // still serve what was replaced.
    private confirmWamFrom: number | undefined;

    /**
     * Returns a promise to the WAM file.
     * @throws LocalUrlError if the map we are trying to load is hosted on a local network
     * @throws Error
     */
    private getWam(): Promise<WAMFileFormat | undefined> {
        if (!this._wamUrl) return Promise.resolve(undefined);
        if (!this.wamPromise) {
            const version = ++this.wamVersion;
            const confirm = this.confirmWamFrom !== undefined;
            const read = confirm
                ? this.fetchConfirmedWam(this._wamUrl)
                : mapFetcher.fetchWamFile(this._wamUrl, INTERNAL_MAP_STORAGE_URL, PUBLIC_MAP_STORAGE_PREFIX);
            const promise: Promise<WAMFileFormat> = read.then(
                (wam) => {
                    if (confirm && this.confirmWamFrom !== undefined && version >= this.confirmWamFrom) {
                        this.confirmWamFrom = undefined;
                        // "Max people" and locks were last counted from the file that was replaced.
                        void this.refreshAreaOccupancy();
                        this.askOwedReload();
                        // Whoever was refused for lack of this read is told, and a join still reading asks again.
                        void this.sendMegaphoneSettingsToUsers();
                    }
                    // An older read that finishes after a newer one must not replace what the newer one found
                    if (version >= this.lastGoodWamVersion) {
                        this.lastGoodWam = wam;
                        this.lastGoodWamVersion = version;
                    }
                    if (this.settingsToRead && version >= this.settingsToRead.from) {
                        if (this.settingsToRead.settingsVersion === this.wamSettingsVersion) {
                            this._wamSettings = wam.settings ?? {};
                        }
                        this.settingsToRead = undefined;
                    }
                    if (this.tmjToRead && version >= this.tmjToRead.from) {
                        this.selectTmjOf(wam, this.tmjToRead.choice);
                        this.tmjToRead = undefined;
                    }
                    return wam;
                },
                (e) => {
                    // Do not keep a failed read: the next question reads the map again
                    if (this.wamPromise === promise) {
                        this.wamPromise = undefined;
                    }
                    throw e;
                }
            );
            this.wamPromise = promise;
        }
        return this.wamPromise;
    }

    private variableManagerPromise: Promise<VariablesManager> | undefined;
    private variableManagerLastLoad: Date | undefined;

    private getVariableManager(): Promise<VariablesManager> {
        if (!this.variableManagerPromise) {
            this.variableManagerLastLoad = new Date();
            this.variableManagerPromise = this.getMap()
                .then(async (map) => {
                    const variablesManager = await VariablesManager.create(this._roomUrl, map);
                    return variablesManager.init();
                })
                .catch(async (e) => {
                    if (e instanceof LocalUrlError) {
                        // If we are trying to load a local URL, we are probably in test mode.
                        // In this case, let's bypass the server-side checks completely.

                        // Note: we run this message inside a setTimeout so that the room listeners can have time to connect.
                        setTimeout(() => {
                            for (const roomListener of this.roomListeners) {
                                emitErrorOnRoomSocket(
                                    roomListener,
                                    "You are loading a local map. If you use the scripting API in this map, please be aware that server-side checks and variable persistence is disabled."
                                );
                            }
                        }, 1000);

                        const variablesManager = await VariablesManager.create(this._roomUrl, null);
                        return variablesManager.init();
                    } else {
                        // An error occurred while loading the map
                        // Right now, let's bypass the error. In the future, we should make sure the user is aware of that
                        // and that he/she will act on it to fix the problem.

                        // Note: we run this message inside a setTimeout so that the room listeners can have time to connect.
                        setTimeout(() => {
                            for (const roomListener of this.roomListeners) {
                                emitErrorOnRoomSocket(
                                    roomListener,
                                    "Your map does not seem accessible from the WorkAdventure servers. Is it behind a firewall or a proxy? Your map should be accessible from the WorkAdventure servers. If you use the scripting API in this map, please be aware that server-side checks and variable persistence is disabled."
                                );
                            }
                        }, 1000);

                        const variablesManager = await VariablesManager.create(this._roomUrl, null);
                        return variablesManager.init();
                    }
                });
        }
        return this.variableManagerPromise;
    }

    public async getVariablesForTags(tags: string[] | undefined): Promise<Map<string, string>> {
        const variablesManager = await this.getVariableManager();
        return variablesManager.getVariablesForTags(tags);
    }

    public getGroupById(id: number): Group | undefined {
        return this.groups.get(id);
    }

    private jitsiModeratorTagFinderPromise: Promise<ModeratorTagFinder> | undefined;

    /**
     * Returns the moderator tag associated with jitsiRoom
     */
    public async getModeratorTagForJitsiRoom(jitsiRoom: string): Promise<string | undefined> {
        if (this.jitsiModeratorTagFinderPromise === undefined) {
            this.jitsiModeratorTagFinderPromise = Promise.all([this.getMap(), this.getWam()])
                .then(([map, wam]) => {
                    return new ModeratorTagFinder(
                        map,
                        (properties: ITiledMapProperty[]): { mainValue: string; tagValue: string } | undefined => {
                            // We need to detect the "jitsiRoom" and "jitsiRoomAdminTag" properties AND to slugify the "jitsiRoom" in the same way
                            // as we do on the front.
                            let mainValue: string | undefined = undefined;
                            let tagValue: string | undefined = undefined;
                            for (const property of properties ?? []) {
                                if (property.name === "jitsiRoom" && typeof property.value === "string") {
                                    mainValue = property.value;
                                } else if (
                                    property.name === "jitsiRoomAdminTag" &&
                                    typeof property.value === "string"
                                ) {
                                    tagValue = property.value;
                                }
                            }
                            if (mainValue !== undefined && tagValue !== undefined) {
                                // Compute allprops (needed for utility function)
                                const allProps = new Map<string, string | number | boolean | Json>();
                                for (const property of properties ?? []) {
                                    if (property.value !== undefined) {
                                        allProps.set(property.name, property.value);
                                    }
                                }
                                return {
                                    mainValue: Jitsi.slugifyJitsiRoomName(
                                        mainValue,
                                        this._roomUrl,
                                        allProps.has(GameMapProperties.JITSI_NO_PREFIX)
                                    ),
                                    tagValue,
                                };
                            }
                            return undefined;
                        },
                        this._roomUrl,
                        wam
                    );
                })
                .catch((e) => {
                    if (e instanceof LocalUrlError) {
                        // If we are trying to load a local URL, we are probably in test mode.
                        // In this case, let's bypass the server-side checks completely.

                        for (const roomListener of this.roomListeners) {
                            emitErrorOnRoomSocket(
                                roomListener,
                                "You are loading a local map. The 'jitsiRoomAdminTag' property cannot be read from local maps."
                            );
                        }
                    } else {
                        // An error occurred while loading the map
                        // Right now, let's bypass the error. In the future, we should make sure the user is aware of that
                        // and that he/she will act on it to fix the problem.

                        for (const roomListener of this.roomListeners) {
                            emitErrorOnRoomSocket(
                                roomListener,
                                "Your map does not seem accessible from the WorkAdventure servers. Is it behind a firewall or a proxy? Your map should be accessible from the WorkAdventure servers. The 'jitsiRoomAdminTag' property cannot be read from local maps."
                            );
                        }
                    }
                    throw new MapLoadingError(
                        e instanceof Error ? e.message : typeof e === "string" ? e : "unknown_error"
                    );
                });
        }

        try {
            const jitsiModeratorTagFinder = await this.jitsiModeratorTagFinderPromise;
            return jitsiModeratorTagFinder.getModeratorTag(jitsiRoom);
        } catch (e) {
            console.warn("Could not access map file.", e);
            if (e instanceof MapLoadingError) {
                return undefined;
            }
            throw e;
        }
    }

    private bbbModeratorTagFinderPromise: Promise<ModeratorTagFinder> | undefined;

    /**
     * Returns the moderator tag associated with bbbMeeting
     */
    public async getModeratorTagForBbbMeeting(bbbRoom: string): Promise<string | undefined> {
        if (this.bbbModeratorTagFinderPromise === undefined) {
            this.bbbModeratorTagFinderPromise = this.getMap()
                .then((map) => {
                    return new ModeratorTagFinder(
                        map,
                        (properties: ITiledMapProperty[]): { mainValue: string; tagValue: string } | undefined => {
                            let mainValue: string | undefined = undefined;
                            let tagValue: string | undefined = undefined;
                            for (const property of properties ?? []) {
                                if (property.name === "bbbMeeting" && typeof property.value === "string") {
                                    mainValue = property.value;
                                } else if (
                                    property.name === "bbbMeetingAdminTag" &&
                                    typeof property.value === "string"
                                ) {
                                    tagValue = property.value;
                                }
                            }
                            if (mainValue !== undefined && tagValue !== undefined) {
                                return {
                                    mainValue,
                                    tagValue,
                                };
                            }
                            return undefined;
                        }
                    );
                })
                .catch((e) => {
                    if (e instanceof LocalUrlError) {
                        // If we are trying to load a local URL, we are probably in test mode.
                        // In this case, let's bypass the server-side checks completely.

                        for (const roomListener of this.roomListeners) {
                            emitErrorOnRoomSocket(
                                roomListener,
                                "You are loading a local map. The 'bbbMeetingAdminTag' property cannot be read from local maps."
                            );
                        }
                    } else {
                        // An error occurred while loading the map
                        // Right now, let's bypass the error. In the future, we should make sure the user is aware of that
                        // and that he/she will act on it to fix the problem.

                        for (const roomListener of this.roomListeners) {
                            emitErrorOnRoomSocket(
                                roomListener,
                                "Your map does not seem accessible from the WorkAdventure servers. Is it behind a firewall or a proxy? Your map should be accessible from the WorkAdventure servers. The 'bbbMeetingAdminTag' property cannot be read from local maps."
                            );
                        }
                    }
                    throw new MapLoadingError(
                        e instanceof Error ? e.message : typeof e === "string" ? e : "unknown_error"
                    );
                });
        }

        try {
            const bbbModeratorTagFinder = await this.bbbModeratorTagFinderPromise;
            return bbbModeratorTagFinder.getModeratorTag(bbbRoom);
        } catch (e) {
            console.warn("Could not access map file.", e);
            if (e instanceof MapLoadingError) {
                return undefined;
            }
            throw e;
        }
    }

    public getJitsiSettings(): MapJitsiData | undefined {
        const jitsi = this.thirdParty?.jitsi;

        if (jitsi) {
            return jitsi;
        }
        if (JITSI_URL) {
            return {
                url: JITSI_URL,
                iss: JITSI_ISS,
                secret: SECRET_JITSI_KEY,
            };
        }
        return undefined;
    }

    public getBbbSettings(): MapBbbData | undefined {
        const bbb = this.thirdParty?.bbb;
        if (bbb) {
            return bbb;
        }
        if (BBB_URL && BBB_SECRET) {
            return {
                url: BBB_URL,
                secret: BBB_SECRET,
            };
        }
        return undefined;
    }

    /**
     * Returns the list of users in this room that share the same UUID
     */
    public getBrothers(user: User): Array<User> {
        const family = this.usersByUuid.get(user.uuid);
        if (family === undefined) {
            return [];
        }
        return [...family].filter((theUser) => theUser !== user);
    }

    public sendSubMessageToRoom(subMessage: SubToPusherRoomMessage) {
        // Dispatch the message on the room listeners
        for (const socket of this.roomListeners) {
            socket.write({
                payload: [subMessage],
            });
        }
    }

    private mapStorageLock: Promise<void> = Promise.resolve();

    forwardEditMapCommandMessage(user: User, message: EditMapCommandMessage) {
        this.mapStorageLock = this.mapStorageLock.then(() =>
            new Promise<void>((resolve, reject) => {
                if (!this._wamUrl) {
                    emitError(user.socket, "WAM file url is undefined. Cannot edit map without WAM file.");
                    // A refused edit must not keep the lock: the edits that follow it still have to be saved.
                    resolve();
                    return;
                }

                getMapStorageClient().handleEditMapCommandWithKeyMessage(
                    {
                        mapKey: this._wamUrl,
                        editMapCommandMessage: message,
                        connectedUserTags: user.tags,
                        userCanEdit: user.canEdit,
                        userUUID: user.uuid,
                        userName: user.name,
                    },
                    (err: unknown, editMapCommandMessage: EditMapCommandMessage) => {
                        if (err) {
                            reject(asError(err));
                            return;
                        }
                        if (editMapCommandMessage.editMapMessage?.message?.$case === "errorCommandMessage") {
                            // Return the error message to the sender and don't dispatch it to the room
                            user.socket.write({
                                message: {
                                    $case: "batchMessage",
                                    batchMessage: {
                                        event: "",
                                        payload: [
                                            {
                                                message: {
                                                    $case: "editMapCommandMessage",
                                                    editMapCommandMessage,
                                                },
                                            },
                                        ],
                                    },
                                },
                            });
                            // Same here: release the lock even though nothing is dispatched to the room.
                            resolve();
                            return;
                        }
                        this.applySavedEdit(editMapCommandMessage);
                        resolve();
                    }
                );
            }).catch((err) => {
                const error = asError(err);
                emitError(user.socket, error.message);
            })
        );
    }

    /** What follows an edit map-storage saved: forget what it changed, and show it to the people here. */
    private applySavedEdit(editMapCommandMessage: EditMapCommandMessage): void {
        if (editMapCommandMessage.editMapMessage?.message?.$case === "updateWAMSettingsMessage") {
            if (!this._wamSettings) {
                this._wamSettings = {};
            }
            if (
                editMapCommandMessage.editMapMessage.message.updateWAMSettingsMessage.message?.$case ===
                "updateMegaphoneSettingMessage"
            ) {
                const update =
                    editMapCommandMessage.editMapMessage.message.updateWAMSettingsMessage.message
                        .updateMegaphoneSettingMessage;
                this.wamSettingsVersion++;
                this._wamSettings.megaphone = {
                    enabled: update.enabled,
                    title: update.title,
                    scope: update.scope,
                    rights: update.rights,
                    scopes: update.scopes?.scopes,
                };
                void this.sendMegaphoneSettingsToUsers();
            }
        }
        if (editMapCommandMessage.editMapMessage?.message?.$case === "modifyAreaMessage") {
            // If the area is modified, we need to reset the WAM and the moderator tag finder.
            // So that the next call to getModeratorTagForJitsiRoom will reload the map and the WAM.
            // We also check if the settings like jitsi admin tag have been modified.
            // IMPROVE ME: We could imagine directly updating the jitsi admin tag in the finder moderator tag and don't have useless reloads or calls to get the WAM file.
            this.wamPromise = undefined;
            this.jitsiModeratorTagFinderPromise = undefined;
        }
        const editedCase = editMapCommandMessage.editMapMessage?.message?.$case;
        if (
            editedCase === "modifyAreaMessage" ||
            editedCase === "createAreaMessage" ||
            editedCase === "deleteAreaMessage"
        ) {
            // Who may join which meeting room depends on the areas: read them again and tell the users.
            this.wamPromise = undefined;
            void this.sendMegaphoneSettingsToUsers();
            void this.refreshAreaOccupancy();
        }
        if (editedCase === "createEntityMessage" || editedCase === "deleteEntityMessage") {
            // Which objects have a sound other people hear is read from the saved map (#1627)
            this.wamPromise = undefined;
        }
        if (editMapCommandMessage.editMapMessage?.message?.$case === "deleteEntityMessage") {
            // A deleted object's sound is no longer playing
            this.objectSounds.forget(editMapCommandMessage.editMapMessage.message.deleteEntityMessage.id);
        }
        if (editMapCommandMessage.editMapMessage?.message?.$case === "modifyEntityMessage") {
            // If the area is modified, we need to reset the WAM and the moderator tag finder.
            // So that the next call to getModeratorTagForJitsiRoom will reload the map and the WAM.
            // We also check if the settings like jitsi admin tag have been modified.
            // IMPROVE ME: We could imagine directly updating the jitsi admin tag in the finder moderator tag and don't have useless reloads or calls to get the WAM file.
            this.wamPromise = undefined;
            this.jitsiModeratorTagFinderPromise = undefined;
        }
        if (editMapCommandMessage.editMapMessage?.message?.$case === "deleteCustomEntityMessage") {
            // The copies are gone from the saved maps: read them again, so their sounds count as gone
            // too (#1627). The people in the other rooms of the world are told by map-storage, through
            // every back server (#1722).
            this.wamPromise = undefined;
        }
        this.dispatchRoomMessage({
            message: {
                $case: "editMapCommandMessage",
                editMapCommandMessage,
            },
        });
    }

    /**
     * An edit made for this room by someone who is in another one ("door back"): saved and shown as any edit is, once
     * their rights in this room have been checked.
     */
    public editFromElsewhere(message: EditMapCommandMessage, editor: ElsewhereEditor): Promise<void> {
        const saved = this.mapStorageLock.then(async () => {
            if (!this._wamUrl) {
                throw new Error("WAM file url is undefined. Cannot edit map without WAM file.");
            }
            this.applySavedEdit(await saveEditForRoom(this._wamUrl, message, editor));
        });
        // A refused edit must not keep the lock: the edits that follow it still have to be saved.
        this.mapStorageLock = saved.catch(() => undefined);
        return saved;
    }

    /** The saved areas and map of a room, which may have nobody in it. Undefined when it has no editable map. */
    public static async readSavedMap(
        roomUrl: string
    ): Promise<{ wamUrl: string; wam: WAMFileFormat; map: ITiledMap } | undefined> {
        const { wamUrl } = await GameRoom.getMapDetails(roomUrl);
        if (!wamUrl) return undefined;
        const wam = await mapFetcher.fetchWamFile(wamUrl, INTERNAL_MAP_STORAGE_URL, PUBLIC_MAP_STORAGE_PREFIX);
        const mapUrl = new URL(wam.mapUrl, wamUrl).toString();
        // A map kept in map-storage is read from there, as its areas file is; any other goes through the usual checks.
        const map =
            PUBLIC_MAP_STORAGE_URL && new URL(mapUrl).origin === new URL(PUBLIC_MAP_STORAGE_URL).origin
                ? ((await mapFetcher.fetchFile(mapUrl, true, true, INTERNAL_MAP_STORAGE_URL, PUBLIC_MAP_STORAGE_PREFIX))
                      .data as ITiledMap)
                : await mapFetcher.fetchMap(mapUrl, wamUrl, false, STORE_VARIABLES_FOR_LOCAL_MAPS);
        return { wamUrl, wam, map };
    }

    /**
     * An upload was deleted from another room of the world, with every copy of it (#1690): the people in this room see
     * its copies go, as when an editor deletes an object in their own room.
     */
    public receiveUploadDeletion(command: EditMapCommandMessage): void {
        // The copies are gone from the saved map: read it again, so their sounds count as gone too (#1627)
        this.wamPromise = undefined;
        this.dispatchRoomMessage({
            message: {
                $case: "editMapCommandMessage",
                editMapCommandMessage: command,
            },
        });
    }

    public dispatchEvent(name: string, data: unknown, senderId: number | "RoomApi", targetUserIds: number[]): void {
        if (targetUserIds.length === 0) {
            // Dispatch to all users
            this.sendSubMessageToRoom({
                message: {
                    $case: "receivedEventMessage",
                    receivedEventMessage: {
                        name,
                        data,
                        senderId: senderId === "RoomApi" ? undefined : senderId,
                    },
                },
            });

            // Dispatch to RoomApi listeners
            const listeners = this.eventListeners.get(name);
            for (const eventListener of listeners ?? []) {
                eventListener.write({
                    senderId: senderId === "RoomApi" ? undefined : senderId,
                    data,
                });
            }
        } else {
            for (const targetUserId of targetUserIds) {
                const targetUser = this.getUserById(targetUserId);
                if (targetUser) {
                    targetUser.emitInBatch({
                        message: {
                            $case: "receivedEventMessage",
                            receivedEventMessage: {
                                name,
                                data,
                                senderId: senderId === "RoomApi" ? undefined : senderId,
                            },
                        },
                    });
                }
            }
        }
    }

    get mapUrl(): string {
        return this._mapUrl;
    }

    get wamUrl(): string | undefined {
        return this._wamUrl;
    }

    get roomUrl(): string {
        return this._roomUrl;
    }

    get roomGroup(): string | null {
        return this._roomGroup;
    }

    /**
     * The broadcast channels this room listens to, and which of them a user carrying these tags and permissions may go
     * live on.
     */
    public getMegaphoneSettingsFor(tags: string[], permissions?: number): MegaphoneSettings {
        const channels = WAMSettingsUtils.getMegaphoneChannels(
            this._wamSettings,
            this._roomGroup,
            this._roomUrl,
            tags,
            permissions
        );
        const firstStreamable = channels.find((channel) => channel.canStream);
        return {
            enabled: firstStreamable !== undefined,
            url: firstStreamable?.url,
            channels,
            // Filled in from the room's areas by whoever sends it (see getAreaSpacePolicyFor)
            refusedAreaSpaces: [],
            listenOnlyAreaSpaces: [],
            attendeeCameraAreaSpaces: [],
            areaSpacesUnknown: false,
        };
    }

    /**
     * Who may join which meeting room and speak on which stage, for this user (see refusedAreaSpaces and
     * listenOnlyAreaSpaces), and on which stages the audience may show their camera to the speakers
     * (attendeeCameraAreaSpaces). Asked from the room's saved map, which is read again after every area change.
     *
     * When the map cannot be read, the rules from the last time it could be read keep applying, so a hiccup never
     * turns a closed area into an open one. When it has never been read, nothing is known and the answer says so:
     * the pusher then refuses the meeting rooms and speaker zones until the back can say (it asks again shortly).
     */
    public async getAreaSpacePolicyFor(
        user: Pick<User, "tags" | "uuid" | "canEdit"> & Partial<Pick<User, "permissions">>
    ): Promise<{
        refusedAreaSpaces: string[];
        listenOnlyAreaSpaces: string[];
        attendeeCameraAreaSpaces: string[];
        areaSpacesUnknown: boolean;
    }> {
        const compute = (wam: WAMFileFormat | undefined) => ({
            refusedAreaSpaces: refusedAreaSpaces(wam, this._roomUrl, user),
            listenOnlyAreaSpaces: listenOnlyAreaSpaces(wam, this._roomUrl, user),
            attendeeCameraAreaSpaces: attendeeCameraAreaSpaces(wam, this._roomUrl),
            areaSpacesUnknown: false,
        });
        // Even the first join can precede Orbit returning a WAM address. Recovery sends everyone
        // the actual restrictions once the file is synchronized.
        if (this.mayHaveMissingWam() && !this.bareByDesign && !bypassesAreaSpaceRights(user)) {
            return { ...compute(undefined), areaSpacesUnknown: true };
        }
        try {
            const wam = await this.getWam();
            this.areaPolicyRetries = 0;
            return compute(wam);
        } catch (e) {
            console.warn(`Could not read the areas of ${this._roomUrl} to check who may join them`, e);
        }
        // After a replacement that has not been read yet, the earlier rules are known to be out of date.
        if (this.lastGoodWam !== undefined && this.confirmWamFrom === undefined) {
            try {
                return compute(this.lastGoodWam);
            } catch (e) {
                console.warn(`Could not apply the earlier areas of ${this._roomUrl} either`, e);
            }
        }
        // Asked for everyone: editors alone in a room still wait for its broadcast settings and Stage cameras.
        this.scheduleAreaPolicyRetry();
        if (bypassesAreaSpaceRights(user)) {
            // Nothing in the map changes where they may go, so a map that cannot be read changes nothing for them
            // (only showing a camera on a Stage waits until the map says which Stages allow it)
            return compute(undefined);
        }
        return {
            refusedAreaSpaces: [],
            listenOnlyAreaSpaces: [],
            attendeeCameraAreaSpaces: [],
            areaSpacesUnknown: true,
        };
    }

    private areaPolicyRetryTimer: ReturnType<typeof setTimeout> | undefined;
    private areaPolicyRetries = 0;
    private _areaPolicyVersion = 0;

    /** Goes up each time everyone is about to be told the area rules again. */
    get areaPolicyVersion(): number {
        return this._areaPolicyVersion;
    }

    /** Asks again, a few times with growing pauses, so people refused for lack of an answer are told once there is one. */
    private scheduleAreaPolicyRetry(): void {
        // A replacement still unread is asked for until it is read, more slowly after the first tries.
        const replaced = this.confirmWamFrom !== undefined;
        if (this.areaPolicyRetryTimer !== undefined || (this.areaPolicyRetries >= 6 && !replaced)) {
            return;
        }
        const delay = this.areaPolicyRetries >= 6 ? 120000 : Math.min(2000 * 2 ** this.areaPolicyRetries, 30000);
        this.areaPolicyRetries++;
        this.areaPolicyRetryTimer = setTimeout(() => {
            this.areaPolicyRetryTimer = undefined;
            void this.sendMegaphoneSettingsToUsers();
        }, delay);
        this.areaPolicyRetryTimer.unref?.();
    }

    private areaOccupancyVersion = 0;

    /** Recounts who is inside the areas with a "Max people" setting, from the room's areas as saved now. */
    private async refreshAreaOccupancy(): Promise<void> {
        // Two refreshes can overlap (two area edits in a row): an older read that finishes late is dropped.
        const version = ++this.areaOccupancyVersion;
        try {
            const wam = await this.getWam();
            if (version !== this.areaOccupancyVersion) {
                return;
            }
            this.areaOccupancy.setAreas(areasOf(wam), this.users.values());
        } catch (e) {
            console.error("Could not read the areas to count who is inside the full-room areas", e);
        }
    }

    /**
     * After the room's broadcast settings or its areas change, every user learns which channels the room now listens
     * to and which they may go live on, and which meeting rooms they may not join (the pusher does not know the
     * room's group, settings or areas, so the back tells them).
     */
    public async sendMegaphoneSettingsToUsers(): Promise<void> {
        // Two refreshes can overlap (two area edits in a row). Only the newest one tells the users, so an older read
        // that finishes late never puts an earlier rule back.
        const version = ++this._areaPolicyVersion;
        await Promise.all(
            [...this.getUsers().values()].map(async (user) => {
                const policy = await this.getAreaSpacePolicyFor(user);
                if (version !== this._areaPolicyVersion) {
                    return;
                }
                user.socket.write({
                    message: {
                        $case: "batchMessage",
                        batchMessage: {
                            event: "",
                            payload: [
                                {
                                    message: {
                                        $case: "megaphoneSettingsMessage",
                                        megaphoneSettingsMessage: {
                                            ...this.getMegaphoneSettingsFor(user.tags, user.permissions),
                                            ...policy,
                                        },
                                    },
                                },
                            ],
                        },
                    },
                });
            })
        );
    }

    get wamSettings(): WAMFileFormat["settings"] {
        return this._wamSettings;
    }
}

/** The areas of a map file. The file is read raw, and some hold their areas by id rather than in a list. */
function areasOf(wam: WAMFileFormat | undefined): AreaData[] {
    if (wam === undefined) {
        return [];
    }
    const areas: AreaData[] | Record<string, AreaData> = wam.areas;
    return Array.isArray(areas) ? areas : Object.values(areas);
}
