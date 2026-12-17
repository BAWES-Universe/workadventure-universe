import type { Readable, Unsubscriber, Writable } from "svelte/store";
import { defaultWoka } from "@workadventure/shared-utils";
import { derived, get, readable, writable } from "svelte/store";
import type {
    EmittedEvents,
    ICreateRoomOpts,
    ICreateRoomStateEvent,
    IPushRule,
    IRoomDirectoryOptions,
    MatrixClient,
    MatrixEvent,
    Room,
    User,
    Visibility,
} from "matrix-js-sdk";
import {
    ClientEvent,
    CryptoEvent,
    Direction,
    Filter,
    EventTimeline,
    EventType,
    MatrixError,
    PendingEventOrdering,
    Preset,
    PushRuleActionName,
    RoomEvent,
    RoomStateEvent,
    SetPresence,
    SyncState,
    UserEvent,
} from "matrix-js-sdk";
import * as Sentry from "@sentry/svelte";
import { MapStore } from "@workadventure/store-utils";
import { KnownMembership } from "matrix-js-sdk/lib/@types/membership";
import { slugify } from "@workadventure/shared-utils/src/Jitsi/slugify";
import { AvailabilityStatus } from "@workadventure/messages";
import type { VerificationRequest } from "matrix-js-sdk/lib/crypto-api";
import { canAcceptVerificationRequest } from "matrix-js-sdk/lib/crypto-api";
import { asError } from "catch-unknown";
import type {
    ChatConnectionInterface,
    ChatPresence,
    ChatRoom,
    ChatRoomMembershipManagement,
    ChatUser,
    ConnectionStatus,
    CreateRoomOptions,
} from "../ChatConnection";
import { selectedRoomStore } from "../../Stores/SelectRoomStore";
import LL from "../../../../i18n/i18n-svelte";
import type { RequestedStatus } from "../../../Rules/StatusRules/statusRules";
import { MATRIX_ADMIN_USER, MATRIX_DOMAIN } from "../../../Enum/EnvironmentVariable";
import { currentPlayerWokaLayersStore, currentPlayerWokaStore } from "../../../Stores/CurrentPlayerWokaStore";
import { MatrixRateLimiter } from "../../Services/MatrixRateLimiter";
import { ChatsStillLoadingError } from "../ChatsStillLoadingError";
import type { ChatPusher } from "../../../Notification/Push/PushChat";
import { FRIENDS_RETRY_DELAYS_MS } from "../../Stores/FriendsStore";
import { MatrixChatRoom } from "./MatrixChatRoom";
import { waitForMatrixCrypto } from "./MatrixCrypto";
import type { MatrixSecurity } from "./MatrixSecurity";
import { matrixSecurity as defaultMatrixSecurity } from "./MatrixSecurity";
import { MatrixRoomFolder } from "./MatrixRoomFolder";
import { clearMatrixMedia } from "./MatrixMedia";
import { chatUserFactory, mapMatrixPresenceToAvailabilityStatus, toChatPresence } from "./MatrixChatUser";
import { WokaAvatarSaver, wokaIdentity } from "./MatrixWokaAvatar";
import type { DirectMap, DirectRoomCandidate } from "./directRooms";
import { forgetRememberedRoomsAndRetry } from "./roomsToForget";
import {
    directInviterOf,
    holdsTheRoom,
    isListedAsDirect,
    pickChatWithPerson,
    saveDirectRooms,
    withDirectRoom,
} from "./directRooms";

const CLIENT_NOT_INITIALIZED_ERROR_MSG = "MatrixClient not yet initialized";
/** How long opening a chat waits for the first sync, so that a chat that exists is found before a new one is made. */
const ROOM_LIST_WAIT_MS = 8000;
/** How long opening a chat waits for a repair of the account's direct list that is still running. */
const DIRECT_REPAIR_WAIT_MS = 4000;
/** How long a repair that does not end can keep the list of direct chats withheld: after that the list is read as it is. */
const PARTNERS_WITHHELD_MAX_MS = 30_000;
// The one default woka (shared with the game), so the chat never mistakes it for a chosen woka.
export { defaultWoka };
export const defaultColor = "#626262";

export class MatrixChatConnection implements ChatConnectionInterface {
    private readonly roomList: MapStore<string, MatrixChatRoom>;
    private client: MatrixClient | undefined;
    private stopped = false;
    private downloadFailures = 0;
    private retryTimer: ReturnType<typeof setTimeout> | undefined;
    private wokaAvatarUnsubscriber: Unsubscriber | undefined;
    private wokaAvatarSaver: WokaAvatarSaver | undefined;
    private handleRoom: (room: Room) => void;
    private handleDeleteRoom: (roomId: string) => void;
    private handleMyMembership: (room: Room, membership: string, prevMembership: string | undefined) => void;
    private handleRoomStateEvent: (event: MatrixEvent) => void;
    private handleName: (room: Room) => void;
    private handleAccountDataEvent: (event: MatrixEvent) => void;
    private handleUserPresence: (event: MatrixEvent | undefined, user: User) => void;
    private handleVerificationRequestReceived: (request: VerificationRequest) => void;
    private statusUnsubscriber: Unsubscriber | undefined;
    private isClientReady = false;
    private usersStatus: MapStore<string, AvailabilityStatus>;
    private userIdsNeedingPresenceUpdate = new Set();
    private matrixRateLimiter: MatrixRateLimiter;
    connectionStatus: Writable<ConnectionStatus>;
    directRooms: Readable<MatrixChatRoom[]>;
    invitations: Readable<MatrixChatRoom[]>;
    rooms: Readable<MatrixChatRoom[]>;
    isEncryptionRequiredAndNotSet: Writable<boolean>;
    isGuest: Writable<boolean> = writable(false);
    hasUnreadMessages: Readable<boolean>;
    roomCreationInProgress: Writable<boolean> = writable(false);
    /** Opening a chat with someone is one at a time per person: pressing Message twice finds the same request. */
    private directRoomRequests = new Map<string, Promise<(ChatRoom & ChatRoomMembershipManagement) | undefined>>();
    private roomCreationsRunning = 0;
    /** Rooms whose first invite was already read this session, so each is looked at once. */
    private invitesChecked = new Set<string>();
    /** Rooms whose first invite could not be read last time: until it is, any of them could be the chat being opened. */
    private invitesUnread = new Set<string>();
    /** Repairs of the account's direct list that are running now, so opening a chat can wait for them. */
    /** The repairs of the account's direct list that are running, each with the rooms it is working on. */
    private directRepairs = new Map<Promise<unknown>, string[]>();
    /** The repairs that keep the list of direct chats withheld: each stops doing so when it ends, or after a while if it never does. */
    private withholdingRepairs = new Set<Promise<unknown>>();
    /** Direct chats repairs found or saved, until the client's own copy of the list shows them (it only does after the next sync). */
    private repairedDirect: DirectMap = {};
    /** Direct chats the account's list could not be saved with yet: counted as chat partners, but still to be repaired. */
    private unsavedDirect: DirectMap = {};
    private readonly _directChatPartners = writable<ReadonlySet<string> | undefined>(undefined);
    /**
     * The people the account lists a direct chat with: its `m.direct`, which every device of the account shares and which
     * keeps a person after the chat was left or cleared. Undefined until the chats are loaded (the first sync), then
     * kept up to date. A Brick's chat address in it means that chat was made, from some device, at some time.
     */
    readonly directChatPartners: Readable<ReadonlySet<string> | undefined> = {
        subscribe: this._directChatPartners.subscribe,
    };
    roomFolders: MapStore<MatrixRoomFolder["id"], MatrixRoomFolder> = new MapStore<
        MatrixRoomFolder["id"],
        MatrixRoomFolder
    >();
    folders: Readable<MatrixRoomFolder[]>;
    directRoomsUsers: Readable<ChatUser[]>;
    private readonly _ignoredUsers = writable<string[]>([]);
    readonly ignoredUsers: Readable<string[]> = { subscribe: this._ignoredUsers.subscribe };
    clientPromise: Promise<MatrixClient>;
    shouldRetrySendingEvents: Readable<boolean>;

    constructor(
        clientPromise: Promise<MatrixClient>,
        private statusStore: Readable<
            | AvailabilityStatus.ONLINE
            | AvailabilityStatus.SILENT
            | AvailabilityStatus.AWAY
            | AvailabilityStatus.JITSI
            | AvailabilityStatus.BBB
            | AvailabilityStatus.DENY_PROXIMITY_MEETING
            | AvailabilityStatus.SPEAKER
            | AvailabilityStatus.LIVEKIT
            | AvailabilityStatus.LISTENER
            | RequestedStatus
        >,
        private matrixSecurity: MatrixSecurity = defaultMatrixSecurity
    ) {
        this.connectionStatus = writable("CONNECTING");
        this.roomList = new AutoDestroyingMapStore<string, MatrixChatRoom>();
        this.matrixRateLimiter = MatrixRateLimiter.getInstance();
        this.clientPromise = clientPromise;
        this.directRooms = derived(this.roomList, (roomList) => {
            return Array.from(roomList.values()).filter(
                (room) => get(room.myMembership) === KnownMembership.Join && room.type === "direct"
            );
        });

        this.directRoomsUsers = derived(
            [this.directRooms, this.statusStore],
            ([directRooms, statusStore]) => {
                const myUserID = this.client?.getSafeUserId();
                const client = this.client;

                if (!client) {
                    return [];
                }

                return directRooms.reduce((acc, currentRoom) => {
                    get(currentRoom.members).forEach((member) => {
                        if (member.id !== myUserID) {
                            const user = this.client?.getUser(member.id);
                            if (user) {
                                acc.push(chatUserFactory(user, client));
                                this.userIdsNeedingPresenceUpdate.add(user.userId);
                            }
                        }
                    });
                    return acc;
                }, [] as ChatUser[]);
            },
            []
        );

        this.invitations = derived(
            [
                this.roomList,
                this.roomFolders,
                ...Array.from(this.roomList.values()).map((room) => room.myMembership),
                ...Array.from(this.roomFolders.values()).map((folder) => folder.myMembership),
            ],
            (memberships) => {
                return [
                    ...Array.from(this.roomList.values()).filter(
                        (room) => get(room.myMembership) === KnownMembership.Invite
                    ),
                    ...Array.from(this.roomFolders.values()).filter(
                        (folder) => get(folder.myMembership) === KnownMembership.Invite
                    ),
                ];
            }
        );

        this.rooms = derived(this.roomList, (roomList) => {
            return Array.from(roomList.values()).filter(
                (room) => get(room.myMembership) === KnownMembership.Join && room.type === "multiple"
            );
        });

        this.hasUnreadMessages = derived(
            this.roomList,
            (roomList, set) => {
                // Create a listener for each `hasUnreadMessages` store
                const unsubscribes = Array.from(roomList.values()).map((room) =>
                    room.hasUnreadMessages.subscribe(() => {
                        set(Array.from(roomList.values()).some((someRoom) => get(someRoom.hasUnreadMessages)));
                    })
                );

                // Cleanup function
                return () => unsubscribes.forEach((unsub) => unsub());
            },
            false
        );

        this.folders = derived(
            [this.roomFolders, ...Array.from(this.roomFolders.values()).map((folder) => folder.myMembership)],
            (folderList) => {
                return Array.from(this.roomFolders.values()).filter(
                    (folder) => get(folder.myMembership) === KnownMembership.Join
                );
            }
        );

        this.usersStatus = new MapStore<string, AvailabilityStatus>();
        this.isEncryptionRequiredAndNotSet = this.matrixSecurity.isEncryptionRequiredAndNotSet;

        this.shouldRetrySendingEvents = derived(
            Array.from(this.roomList.values()).map((room) => room.shouldRetrySendingEvents),
            (shouldRetrySendingEvents) =>
                shouldRetrySendingEvents.some((shouldRetrySendingEvent) => shouldRetrySendingEvent)
        );

        this.handleRoom = this.onClientEventRoom.bind(this);
        this.handleDeleteRoom = this.onClientEventDeleteRoom.bind(this);
        this.handleMyMembership = this.onRoomEventMembership.bind(this);
        this.handleRoomStateEvent = this.onRoomStateEvent.bind(this);
        this.handleName = this.onRoomNameEvent.bind(this);
        this.handleAccountDataEvent = this.onAccountDataEvent.bind(this);
        this.handleUserPresence = this.onUserPresenceEvent.bind(this);
        this.handleVerificationRequestReceived = this.onVerificationRequestReceived.bind(this);

        this.statusUnsubscriber = this.statusStore.subscribe((status: AvailabilityStatus) => {
            this.setPresence(status);
        });
    }

    async init(): Promise<void> {
        try {
            this.client = await this.clientPromise;
            if (this.stopped) return;
            // A missing JS chunk is never evidence of damaged IndexedDB. Finish this
            // attempt offline so the room opens, then retry before attaching listeners.
            try {
                await waitForMatrixCrypto();
            } catch {
                if (this.stopped) return;
                this.connectionStatus.set("OFFLINE");
                const delay =
                    FRIENDS_RETRY_DELAYS_MS[Math.min(this.downloadFailures++, FRIENDS_RETRY_DELAYS_MS.length - 1)];
                this.retryTimer = setTimeout(() => void this.init(), delay);
                return;
            }
            if (this.stopped) return;
            this.matrixSecurity.updateMatrixClientStore(this.client);
            await this.startMatrixClient();
            this.isGuest.set(this.client.isGuest());
            this.rebuildSpaceHierarchy();
        } catch (error: unknown) {
            this.connectionStatus.set("OFFLINE");
            console.error(error);
            Sentry.captureException(error);
        }
    }

    private setPresence(status: AvailabilityStatus): void {
        let matrixStatus: SetPresence;
        if (status === AvailabilityStatus.ONLINE) {
            matrixStatus = SetPresence.Online;
        } else {
            matrixStatus = SetPresence.Unavailable;
        }
        this.client?.setSyncPresence(matrixStatus).catch((error) => {
            console.error("Failed to send presence", error);
            Sentry.captureException(error);
        });
    }

    /** Forgets the chats this account deleted but could not forget at the time (see `roomsToForget`). */
    private forgetLeftRooms(): void {
        const client = this.client;
        const userId = client?.getUserId();
        if (!client || !userId) return;
        forgetRememberedRoomsAndRetry(client, userId).catch((error: unknown) => {
            console.warn("Could not forget the rooms that were left", error);
        });
    }

    private onUserPresenceEvent(event: MatrixEvent | undefined, user: User): void {
        const userStatus = get(this.usersStatus).get(user.userId);
        const newStatus = mapMatrixPresenceToAvailabilityStatus(user.presence);
        if (userStatus && newStatus !== userStatus && this.userIdsNeedingPresenceUpdate.has(user.userId)) {
            get(this.usersStatus).set(user.userId, newStatus);
        }
    }

    async startMatrixClient() {
        if (!this.client) return;
        this.client.on(ClientEvent.Sync, (state, prevState, res) => {
            if (!this.client) return;
            switch (state) {
                case SyncState.Prepared:
                    // Ready first: whoever waits for the status to settle then finds the chats loaded.
                    this.isClientReady = true;
                    // Repairs first: the list of direct chats is not read while a repair is still running (see refreshDirectChatPartners)
                    this.repairDirectAccountData();
                    this.refreshDirectChatPartners();
                    this.connectionStatus.set("ONLINE");
                    this._ignoredUsers.set(this.client.getIgnoredUsers());
                    this.startSavingWokaAsAvatar();
                    this.forgetLeftRooms();
                    break;
                case SyncState.Error:
                    this.connectionStatus.set("ON_ERROR");
                    if (res?.error) {
                        console.error("Matrix sync error (previous state: ", prevState, "): ", res?.error);
                        Sentry.captureException(res?.error);
                    }
                    break;
                case SyncState.Reconnecting:
                    this.connectionStatus.set("CONNECTING");
                    break;
                case SyncState.Stopped:
                    this.connectionStatus.set("OFFLINE");
                    break;
                case SyncState.Syncing:
                    if (get(this.connectionStatus) !== "ONLINE" && this.isClientReady) {
                        this.connectionStatus.set("ONLINE");
                    }
                    // The connection is back: chats that were left but not forgotten while it was down are forgotten now.
                    if (prevState === SyncState.Error || prevState === SyncState.Reconnecting) this.forgetLeftRooms();
                    break;
            }
        });

        if (!this.client) {
            throw new Error("Matrix client not initialized");
        }

        this.client.on(ClientEvent.Room, this.handleRoom);
        this.client.on(ClientEvent.DeleteRoom, this.handleDeleteRoom);
        this.client.on(RoomEvent.MyMembership, this.handleMyMembership);
        this.client.on(RoomStateEvent.Events as EmittedEvents, this.handleRoomStateEvent);
        this.client.on(RoomEvent.Name, this.handleName);
        this.client.on(ClientEvent.AccountData, this.handleAccountDataEvent);
        this.client.on(UserEvent.Presence, this.handleUserPresence);
        this.client.on(CryptoEvent.VerificationRequestReceived, this.handleVerificationRequestReceived);
        await this.client.store.startup();

        try {
            await this.client.initRustCrypto();
        } catch {
            await this.client.clearStores();
            await this.client.initRustCrypto();
        }

        await this.client.startClient({
            threadSupport: false,
            //Detached to prevent using listener on localIdReplaced for each event
            pendingEventOrdering: PendingEventOrdering.Detached,
        });

        try {
            await this.waitInitialSync();
        } catch (error) {
            console.error("Failed to wait initial sync:", error);
        }
    }

    private onVerificationRequestReceived(request: VerificationRequest) {
        if (!canAcceptVerificationRequest(request) || !request.isSelfVerification) return;
        const otherDeviceId = request.otherDeviceId;

        if (otherDeviceId) {
            this.getDeviceInformationForAskStartVerificationModal(otherDeviceId)
                .then((otherDeviceInformation) => {
                    this.matrixSecurity.openAskStartVerification({
                        request,
                        otherDeviceInformation,
                    });
                })
                .catch((error) => {
                    console.error("Failed to get information from other device : ", error);
                    Sentry.captureException(error);
                });
        }
    }

    private async getDeviceInformationForAskStartVerificationModal(deviceId: string) {
        const otherDeviceInformation = await this.getOwnDeviceInformation(deviceId);
        const myOtherDeviceInformation = await this.client?.getDevice(deviceId);
        const ip = myOtherDeviceInformation?.last_seen_ip;

        return {
            ip,
            id: deviceId,
            name: otherDeviceInformation?.displayName,
        };
    }
    private async getDevicesInformationFor(userId: string) {
        const client = this.client;
        if (!client) return;
        const crypto = this.client?.getCrypto();
        if (!crypto) return;
        const devicesMap = await crypto.getUserDeviceInfo([userId], true);
        return devicesMap.get(userId);
    }

    private getOwnDevicesInformation() {
        const myUserid = this.client?.getSafeUserId();
        if (!myUserid) return;
        return this.getDevicesInformationFor(myUserid);
    }

    private async getOwnDeviceInformation(deviceId: string) {
        const devicesMap = await this.getOwnDevicesInformation();
        if (!devicesMap) return;

        return devicesMap.get(deviceId);
    }
    private waitInitialSync(timeout = 30_000, interval = 3500): Promise<void> {
        return new Promise((resolve, reject) => {
            const startTime = Date.now();
            const checkSync = () => {
                if (this.client?.isInitialSyncComplete()) {
                    resolve();
                } else {
                    if (Date.now() - startTime >= timeout) {
                        reject(new Error(`Failed to wait initial sync : timeout ${timeout} ms`));
                    } else {
                        setTimeout(checkSync, interval);
                    }
                }
            };
            checkSync();
        });
    }

    private getParentRoomID(room: Room): string[] {
        return (
            room.getLiveTimeline().getState(EventTimeline.FORWARDS)?.getStateEvents(EventType.SpaceParent) || []
        ).reduce((acc, currentMatrixEvent) => {
            const parentID = currentMatrixEvent.getStateKey();
            if (parentID) acc.push(parentID);
            return acc;
        }, [] as string[]);
    }

    private onAccountDataEvent(event: MatrixEvent) {
        if (event.getType() === EventType.Direct) {
            this.repairDirectAccountData();
            this.refreshDirectChatPartners();
            this.refreshRoomTypes();
        }
        if (event.getType() === EventType.IgnoredUserList) {
            this._ignoredUsers.set(this.client?.getIgnoredUsers() ?? []);
        }
        if (event.getType() === "m.push_rules") {
            const content = event.getContent();

            content.global.override.forEach((rule: IPushRule) => {
                const room = this.roomList.get(rule.rule_id);
                if (!room) return;
                if (rule.actions.includes(PushRuleActionName.DontNotify)) {
                    room.setNotificationSilent(true);
                }
            });

            Array.from(this.roomList.values())
                .filter((room) => {
                    return !content.global.override.some(
                        (rule: IPushRule) =>
                            rule.rule_id === room.id && rule.actions.includes(PushRuleActionName.DontNotify)
                    );
                })
                .forEach((room) => {
                    room.setNotificationSilent(false);
                });
        }
    }

    /**
     * A chat's type (direct or group) is decided when it is created, but the account's list of direct chats can arrive
     * after the chat itself. Chats that turn out to be direct are made again, so they show the person and not the
     * chat account's name (#834). Chats inside folders are made again in the same folder (#853).
     */
    private refreshRoomTypes(): void {
        for (const room of Array.from(this.roomList.values())) {
            if (!room.hasOutdatedType()) continue;
            const matrixRoom = this.client?.getRoom(room.id);
            if (!matrixRoom) continue;
            this.roomList.delete(room.id);
            this.createAndAddNewRootRoom(matrixRoom);
        }

        for (const folder of Array.from(this.roomFolders.values())) {
            this.refreshRoomTypesInFolder(folder);
        }
    }

    private refreshRoomTypesInFolder(folder: MatrixRoomFolder): void {
        for (const room of Array.from(folder.roomList.values())) {
            if (!room.hasOutdatedType()) continue;
            const matrixRoom = this.client?.getRoom(room.id);
            if (!matrixRoom) continue;
            // A folder's room list does not destroy chats it drops, unlike the main list
            room.destroy();
            const newRoom = this.createChatRoom(matrixRoom);
            folder.roomList.set(newRoom.id, newRoom);
            if (get(selectedRoomStore)?.id === newRoom.id) {
                selectedRoomStore.set(newRoom);
            }
        }

        for (const subFolder of Array.from(folder.folderList.values())) {
            this.refreshRoomTypesInFolder(subFolder);
        }
    }

    private createChatRoom(room: Room): MatrixChatRoom {
        return new MatrixChatRoom(room);
    }

    private onRoomNameEvent(room: Room): void {
        const { roomId, name } = room;

        this.findRoomOrFolder(roomId)
            .then((roomInConnection) => {
                if (roomInConnection) {
                    roomInConnection.name.set(name);
                    return;
                }

                return this.manageRoomOrFolder(room);
            })
            .catch((e) => {
                console.error("Failed to manage room or folder : ", e);
            });
    }
    private onRoomStateEvent(event: MatrixEvent): void {
        if (!this.client) {
            return;
        }

        const eventType = event.getType();
        if (eventType !== "m.space.child") {
            return;
        }

        const roomID = event.getStateKey();

        if (!roomID) {
            return;
        }
        const room = this.client.getRoom(roomID);
        if (!room) {
            return;
        }

        this.roomList.delete(roomID);
        this.roomFolders.delete(roomID);

        const parentID = event.getRoomId();
        if (!parentID) {
            return;
        }

        this.moveRoomToParentFolder(room, parentID).catch((e) => {
            console.error("Failed to move room to parent folder : ", e);
        });
    }
    private onClientEventRoom(room: Room) {
        this.manageRoomOrFolder(room).catch((e) => {
            console.error("Failed to manage : ", e);
        });
    }

    private async moveRoomToParentFolder(room: Room, parentID: string): Promise<void> {
        const isSpaceRoom = room.isSpaceRoom();
        const parentFolder = await this.findParentFolder(parentID);

        if (!parentFolder) {
            return;
        }

        this.addRoomToFolder(room, parentFolder, isSpaceRoom);
    }
    private addRoomToFolder(room: Room, targetFolder: MatrixRoomFolder, isSpaceRoom: boolean): void {
        if (isSpaceRoom) {
            const newFolder = new MatrixRoomFolder(room);
            targetFolder.folderList.set(room.roomId, newFolder);

            newFolder.init();
        } else {
            targetFolder.roomList.set(room.roomId, new MatrixChatRoom(room));
        }
    }
    private async manageRoomOrFolder(room: Room): Promise<void> {
        const parentsIds = this.getParentRoomID(room);

        try {
            if (parentsIds.length === 0) {
                this.handleOrphanRoom(room);
                return;
            }

            await Promise.allSettled(parentsIds.map((parentId) => this.tryAddRoomToParentFolder(room, parentId)));
        } catch (e) {
            console.error("Failed to manage room or folder : ", e);
            Sentry.captureException(e);
        }
    }

    private async tryAddRoomToParentFolder(room: Room, parentRoomID: string): Promise<boolean> {
        try {
            const parentFolder = await this.findParentFolder(parentRoomID);

            if (!parentFolder) {
                const parentRoom = this.client?.getRoom(parentRoomID);
                if (parentRoom) {
                    await this.manageRoomOrFolder(parentRoom);
                } else {
                    this.handleOrphanRoom(room);
                }

                return false;
            }

            await this.addRoomToParentFolder(room, parentFolder);
            // await parentFolder.refreshAllChildRooms();
            return true;
        } catch (e) {
            console.error("Error in tryAddRoomToParentFolder:", e);
            return false;
        }
    }

    private async findParentFolder(parentRoomID: string): Promise<MatrixRoomFolder | null> {
        const folderPromises = Array.from(this.roomFolders.values()).map(async (folder) =>
            folder.id === parentRoomID ? Promise.resolve(folder) : await folder.getNode(parentRoomID)
        );

        const folders = await Promise.all(folderPromises);
        const parentFolder = folders.find((folder) => folder && folder instanceof MatrixRoomFolder);

        if (parentFolder && parentFolder instanceof MatrixRoomFolder) {
            return parentFolder;
        }
        return null;
    }

    private async addRoomToParentFolder(room: Room, parentFolder: MatrixRoomFolder): Promise<void> {
        const isSpaceRoom = room.isSpaceRoom();
        const roomId = room.roomId;

        // Add room/folder to parent's lists
        if (isSpaceRoom) {
            const roomFolder = new MatrixRoomFolder(room);
            await roomFolder.refreshRooms();
            // await roomFolder.refreshAllChildRooms();
            // await roomFolder.refreshSuggestedRooms();
            parentFolder.folderList.set(roomId, roomFolder);
        } else {
            parentFolder.roomList.set(roomId, new MatrixChatRoom(room));
        }

        if (get(parentFolder.myMembership) === KnownMembership.Join) {
            this.roomList.delete(roomId);
            this.roomFolders.delete(roomId);
            return;
        }

        const rootList = isSpaceRoom ? this.roomFolders : this.roomList;
        const RoomClass = isSpaceRoom ? MatrixRoomFolder : MatrixChatRoom;
        rootList.set(roomId, new RoomClass(room));
    }

    private handleOrphanRoom(room: Room): void {
        if (room.isSpaceRoom()) {
            this.createAndAddNewRootFolder(room);
            return;
        }

        this.createAndAddNewRootRoom(room);
    }

    private async findRoomOrFolder(roomId: string): Promise<MatrixRoomFolder | MatrixChatRoom | undefined> {
        const roomInRoomList = this.roomList.get(roomId);
        if (roomInRoomList) {
            return roomInRoomList;
        }

        const getNodePromise = Array.from(this.roomFolders.values()).map(async (folder) => {
            return folder.id === roomId ? Promise.resolve(folder) : await folder.getNode(roomId);
        });

        const nodes = await Promise.all(getNodePromise);
        const node = nodes.filter((node) => node)[0];

        if (!node) {
            return undefined;
        }

        return node;
    }

    private createAndAddNewRootFolder(room: Room): void {
        if (this.roomFolders.get(room.roomId)) return;
        const newFolder = new MatrixRoomFolder(room);
        this.roomFolders.set(newFolder.id, newFolder);
        newFolder.init();

        newFolder
            .getRoomsIdInNode()
            .then((roomIDs) => {
                if (get(newFolder.myMembership) === KnownMembership.Invite) {
                    return;
                }
                roomIDs.forEach((roomID) => {
                    this.roomList.delete(roomID);
                    this.roomFolders.delete(roomID);
                });
            })
            .catch((e) => {
                console.error("Failed to get child room IDs");
                Sentry.captureException(e);
            });
    }
    private createAndAddNewRootRoom(room: Room, knownDirect = false): MatrixChatRoom {
        const newRoom = new MatrixChatRoom(room, undefined, knownDirect);
        this.roomList.set(newRoom.id, newRoom);
        if (get(selectedRoomStore)?.id === newRoom.id) {
            selectedRoomStore.set(newRoom);
        }
        return newRoom;
    }
    private onClientEventDeleteRoom(roomId: string) {
        this.deleteRoom(roomId).catch((e) => {
            console.error("Failed to delete room : ", e);
        });
    }
    private async deleteRoom(roomId: string) {
        const isRootRoom = this.roomList.delete(roomId);
        if (isRootRoom) {
            return;
        }
        const isRootFolder = this.roomFolders.delete(roomId);

        if (isRootFolder) {
            return;
        }

        const deleteRoomPromise = Array.from(this.roomFolders.values()).map((roomFolder) => {
            return roomFolder.deleteNode(roomId);
        });

        await Promise.all(deleteRoomPromise);

        const currentRoom = get(selectedRoomStore)?.id;
        if (currentRoom && currentRoom === roomId) selectedRoomStore.set(undefined);
    }

    private onRoomEventMembership(room: Room, membership: string, prevMembership: string | undefined): void {
        const { roomId } = room;

        if (membership !== prevMembership && membership === KnownMembership.Join) {
            this.roomList.delete(roomId);
            this.roomFolders.delete(roomId);

            this.manageRoomOrFolder(room).catch((e) => {
                console.error("Failed to manageRoomOrFolder :", e);
            });
            return;
        }

        if (membership === KnownMembership.Invite) {
            // This is used to automatically join rooms that are created by the admin, like tag-based rooms invitation
            this.clientPromise
                .then((client) => {
                    const userId = client.getSafeUserId();
                    if (!userId) throw new Error("userId not found");

                    const inviteEvent = room
                        .getLiveTimeline()
                        .getState(EventTimeline.FORWARDS)
                        ?.getStateEvents("m.room.member", userId);

                    const ADMIN_CHAT_ID = `@${MATRIX_ADMIN_USER}:${MATRIX_DOMAIN}`;

                    if (inviteEvent?.getSender() === ADMIN_CHAT_ID) {
                        client.joinRoom(room.roomId).catch((e) => {
                            console.error("Failed to joinRoom : ", e);
                            this.createAndAddNewRootRoom(room);
                        });
                    }

                    this.roomList.delete(room.roomId);
                    this.roomFolders.delete(room.roomId);
                    this.manageRoomOrFolder(room).catch((e) => {
                        console.error("Failed to manageRoomOrFolder : ", e);
                    });
                })
                .catch((e) => {
                    console.error("Failed to get client : ", e);
                });
        }

        if (membership === KnownMembership.Leave || membership === KnownMembership.Ban) {
            this.deleteRoom(roomId).catch((e) => {
                console.error("Failed to delete room : ", e);
            });
            return;
        }
    }
    //TODO createOptions only on matrix size
    async createRoom(roomOptions?: CreateRoomOptions): Promise<{
        room_id: string;
    }> {
        if (roomOptions === undefined) {
            return Promise.reject(new Error("CreateRoomOptions is empty"));
        }

        if (!this.client) {
            return Promise.reject(new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG));
        }

        try {
            this.roomCreationInProgress.set(true);
            const result = await this.client.createRoom(
                this.mapCreateRoomOptionsToMatrixCreateRoomOptions(roomOptions)
            );

            if (roomOptions.parentSpaceID && result) {
                await this.addRoomToSpace(roomOptions.parentSpaceID, result.room_id, roomOptions.suggested);
            }

            return result;
        } catch (error) {
            throw this.handleMatrixError(error);
        } finally {
            this.roomCreationInProgress.set(false);
        }
    }

    private async waitForNextSync() {
        await new Promise<void>((resolve, reject) => {
            const resolveIfIsASyncingEvent = (state: SyncState) => {
                if (state === SyncState.Syncing) {
                    if (timer) clearTimeout(timer);
                    if (!this.client) {
                        reject(new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG));
                        return;
                    }
                    this.client.off(ClientEvent.Sync, resolveIfIsASyncingEvent);
                    resolve();
                }
            };

            const timer = setTimeout(() => {
                if (!this.client) {
                    reject(new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG));
                    return;
                }
                this.client.off(ClientEvent.Sync, resolveIfIsASyncingEvent);
                reject(new Error("waitForSync event timeout"));
            }, 30000);

            this.client?.on(ClientEvent.Sync, resolveIfIsASyncingEvent);
        });
    }

    async createFolder(roomOptions?: CreateRoomOptions): Promise<{ room_id: string }> {
        if (roomOptions === undefined) {
            return Promise.reject(new Error("CreateRoomOptions is empty"));
        }

        try {
            const result = await this.client?.createRoom(
                this.mapCreateRoomOptionsToMatrixCreateFolderOptions(roomOptions)
            );
            await this.waitForNextSync();

            if (roomOptions.parentSpaceID && result) {
                try {
                    await this.addRoomToSpace(roomOptions.parentSpaceID, result.room_id, roomOptions.suggested);

                    await this.waitForNextSync();
                    return result;
                } catch {
                    this.roomFolders.delete(result.room_id);
                    return Promise.reject(new Error(get(LL).chat.addRoomToFolderError()));
                }
            }

            if (!result) {
                return Promise.reject(new Error(get(LL).chat.addRoomToFolderError()));
            }

            return result;
        } catch (error) {
            throw this.handleMatrixError(error);
        }
    }
    private handleMatrixError(error: unknown): Error {
        if (error instanceof MatrixError) {
            // eslint-disable-next-line @typescript-eslint/ban-ts-comment
            //@ts-ignore
            return new Error(error.data.error, { cause: error });
        }
        return asError(error);
    }
    private mapCreateRoomOptionsToMatrixCreateRoomOptions(roomOptions: CreateRoomOptions): ICreateRoomOpts {
        const roomName = roomOptions.name;
        if (roomName === undefined) {
            throw new Error("Room name is undefined");
        }

        return {
            name: roomName.trim(),
            visibility: roomOptions.visibility as Visibility | undefined,
            room_alias_name: slugify(roomName),
            invite:
                roomOptions.invite
                    ?.map((invitation) => invitation.value)
                    .filter((invitation) => invitation !== undefined && invitation !== this.client?.getSafeUserId()) ??
                [],
            is_direct: roomOptions.is_direct,
            initial_state: this.computeInitialState(roomOptions),
            power_level_content_override: {
                // @ts-ignore TODO: fix type
                suggested: roomOptions.suggested ?? false,
            },
        };
    }

    private mapCreateRoomOptionsToMatrixCreateFolderOptions(roomOptions: CreateRoomOptions): ICreateRoomOpts {
        const roomName = roomOptions.name;
        if (roomName === undefined) {
            throw new Error("Room name is undefined");
        }

        return {
            name: roomName.trim(),
            visibility: (roomOptions.visibility === "public" ? "public" : "private") as Visibility | undefined,
            room_alias_name: slugify(roomName),
            invite:
                roomOptions.invite
                    ?.map((invitation) => invitation.value)
                    .filter((invitation) => invitation !== undefined && invitation !== this.client?.getSafeUserId()) ??
                [],
            initial_state: this.computeInitialState(roomOptions),
            topic: roomOptions.description,
            creation_content: {
                "m.federate": true, //TODO : read doc on federate space
                type: "m.space",
            },
        };
    }

    private computeInitialState(roomOptions: CreateRoomOptions) {
        const { encrypt, historyVisibility } = roomOptions;
        const initial_state: ICreateRoomStateEvent[] = [];
        if (encrypt) {
            initial_state.push({ type: EventType.RoomEncryption, content: { algorithm: "m.megolm.v1.aes-sha2" } });
        }
        if (historyVisibility !== undefined) {
            initial_state.push({
                type: EventType.RoomHistoryVisibility,
                content: { history_visibility: roomOptions?.historyVisibility },
            });
        }

        if (roomOptions.parentSpaceID) {
            initial_state.push({
                type: EventType.SpaceParent,
                state_key: roomOptions.parentSpaceID,
                content: {
                    via: [this.client?.getDomain()],
                },
            });
            if (roomOptions.visibility === "restricted") {
                initial_state.push({
                    type: "m.room.join_rules",
                    state_key: "",
                    content: {
                        join_rule: "restricted",
                        allow: [
                            {
                                type: "m.room_membership",
                                room_id: roomOptions.parentSpaceID, // Replace with your space room ID
                            },
                        ],
                    },
                });
            }
        }

        initial_state.push({ type: EventType.RoomGuestAccess, content: { guest_access: "can_join" } });

        return initial_state;
    }

    async createDirectRoom(userToInvite: string): Promise<(ChatRoom & ChatRoomMembershipManagement) | undefined> {
        if (!this.client) {
            return Promise.reject(new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG));
        }

        if (userToInvite === this.client.getUserId()) {
            return Promise.reject(new Error("There is no direct chat with yourself"));
        }

        // Two presses on Message, or both people pressing it at once on this device, must not make two rooms.
        const running = this.directRoomRequests.get(userToInvite);
        if (running) return running;

        const request = this.openOrCreateDirectRoom(userToInvite).finally(() => {
            this.directRoomRequests.delete(userToInvite);
        });
        this.directRoomRequests.set(userToInvite, request);
        return request;
    }

    /**
     * The chat with that person: the one already there (the other person is invited back into it when they deleted
     * it), and only when there is none, a new one.
     */
    private async openOrCreateDirectRoom(
        userToInvite: string
    ): Promise<(ChatRoom & ChatRoomMembershipManagement) | undefined> {
        const client = this.client;
        if (!client) throw new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG);
        // Before the first sync is over the room list is still being filled, and a chat that exists would not be found.
        const roomListLoaded = await this.waitForRoomList();
        // Making a room now could duplicate a chat that is only not loaded yet, so the player tries again instead.
        if (!roomListLoaded) throw new ChatsStillLoadingError();
        // A chat that is only missing from the account's list is put back first, so it is found and not made twice.
        this.repairDirectAccountData();
        await this.waitForDirectRepair(userToInvite);

        const existingDirectRoom = this.getDirectRoomFor(userToInvite);

        if (existingDirectRoom) {
            await this.bringPartnerBack(existingDirectRoom, userToInvite);
            this.listAsDirect(userToInvite, existingDirectRoom.id);
            return existingDirectRoom;
        }

        // A room still being checked could be this chat: making one now would leave two when the check is over.
        if (this.repairsRunningFor(userToInvite).length > 0) throw new ChatsStillLoadingError();
        // So could a room whose check failed (the server did not answer): it is read again on the next press.
        if (this.unreadRoomsFor(userToInvite).length > 0) throw new ChatsStillLoadingError();

        this.startRoomCreation();

        const createRoomOptions = {
            //TODO not clean code
            invite: [{ value: userToInvite, label: userToInvite }],
            is_direct: true,
            preset: "trusted_private_chat",
            visibility: "private",
        } as CreateRoomOptions;

        try {
            const { room_id } = await client.createRoom({
                visibility: "private" as Visibility | undefined,
                // Both people get the same power level, so neither can delete the other's messages from any app.
                preset: Preset.TrustedPrivateChat,
                invite: createRoomOptions.invite?.map((invitation) => invitation.value) ?? [],
                is_direct: true,
                initial_state: this.computeInitialState(createRoomOptions),
            });

            await this.addDMRoomInAccountData(userToInvite, room_id);

            //Wait Sync Event before use/update roomList otherwise room not exist in the client
            await this.waitForNextSync();

            const room = client.getRoom(room_id);
            if (!room) return;
            // Made as a direct chat: it is one even before the account's list of direct chats has come back from the server
            return this.createAndAddNewRootRoom(room, true);
        } catch (error) {
            throw this.handleMatrixError(error);
        } finally {
            this.endRoomCreation();
        }
    }

    private startRoomCreation(): void {
        this.roomCreationsRunning++;
        this.roomCreationInProgress.set(true);
    }

    private endRoomCreation(): void {
        this.roomCreationsRunning = Math.max(0, this.roomCreationsRunning - 1);
        if (this.roomCreationsRunning === 0) this.roomCreationInProgress.set(false);
    }

    /**
     * Waits (a few seconds at most) for the first sync, when the chats of the account are loaded.
     * Resolves to false when they are not loaded in the end: the wait ran out, or the connection failed before the
     * first sync (the list is then empty, whatever the account has).
     */
    private async waitForRoomList(): Promise<boolean> {
        if (this.isClientReady) return true;
        if (get(this.connectionStatus) !== "CONNECTING") return false;
        return new Promise<boolean>((resolve) => {
            const waiting: { unsubscribe?: Unsubscriber; timer?: ReturnType<typeof setTimeout>; done: boolean } = {
                done: false,
            };
            const finish = (loaded: boolean) => {
                if (waiting.done) return;
                waiting.done = true;
                clearTimeout(waiting.timer);
                waiting.unsubscribe?.();
                resolve(loaded);
            };
            waiting.timer = setTimeout(() => finish(false), ROOM_LIST_WAIT_MS);
            waiting.unsubscribe = this.connectionStatus.subscribe((status) => {
                if (status !== "CONNECTING") finish(this.isClientReady);
            });
            // The status was already settled: the subscription ran before there was anything to unsubscribe.
            if (waiting.done) waiting.unsubscribe();
        });
    }

    /**
     * Waits (a few seconds at most) for the repairs of the account's direct list that are working on a room that could
     * be the chat with that person. Repairs of other people's rooms are not waited for.
     */
    private async waitForDirectRepair(userId: string): Promise<void> {
        const repairs = this.repairsRunningFor(userId);
        if (repairs.length === 0) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<void>((resolve) => {
            timer = setTimeout(resolve, DIRECT_REPAIR_WAIT_MS);
        });
        try {
            await Promise.race([Promise.allSettled(repairs), timeout]);
        } finally {
            clearTimeout(timer);
        }
    }

    /** The running repairs that are working on a room that could be my chat with that person. */
    private repairsRunningFor(userId: string): Promise<unknown>[] {
        const repairs: Promise<unknown>[] = [];
        for (const [repair, roomIds] of this.directRepairs) {
            if (roomIds.some((roomId) => this.couldBeChatWith(roomId, userId))) repairs.push(repair);
        }
        return repairs;
    }

    /** The rooms whose first invite could not be read and that could be my chat with that person. */
    private unreadRoomsFor(userId: string): string[] {
        return Array.from(this.invitesUnread).filter((roomId) => this.couldBeChatWith(roomId, userId));
    }

    /** Whether the room has that person in it, or does not say yet who the other person is. */
    private couldBeChatWith(roomId: string, userId: string): boolean {
        const room = this.allRooms().find((candidate) => candidate.id === roomId);
        // A room that left the lists is no chat to open.
        if (!room) return false;
        const myUserId = this.client?.getUserId();
        const others = get(room.members).filter((member) => member.id !== myUserId);
        if (others.length === 0 || others.some((member) => member.id === userId)) return true;
        return this.client?.getRoom(roomId)?.getDMInviter() === userId;
    }

    private trackDirectRepair(repair: Promise<unknown>, roomIds: string[]): void {
        this.directRepairs.set(repair, roomIds);
        this.withholdingRepairs.add(repair);
        // A repair whose request never answers must not hide the unread count for the rest of the session
        const giveUp = setTimeout(() => {
            if (!this.withholdingRepairs.delete(repair)) return;
            console.warn("A repair of the list of direct chats is taking long: the chats listed so far are counted");
            this.refreshDirectChatPartners();
        }, PARTNERS_WITHHELD_MAX_MS);
        const done = () => {
            clearTimeout(giveUp);
            this.directRepairs.delete(repair);
            this.withholdingRepairs.delete(repair);
            // The list of direct chats is read again once the last repair is over
            this.refreshDirectChatPartners();
        };
        // Whoever starts a repair (the account's list arriving, or a chat being opened), the list read before it is withheld at once
        this.refreshDirectChatPartners();
        repair.then(done, done);
    }

    /**
     * Saves rooms to the account's direct list and remembers them as listed, since the client's copy lags behind.
     * Resolves to whether the list was saved; a failure is logged and the repair is tried again on the next call.
     */
    private saveRepairedRooms(client: MatrixClient, rooms: { userId: string; roomId: string }[]): Promise<boolean> {
        return saveDirectRooms(client, rooms)
            .then(() => {
                this.rememberDirect(rooms);
                return true;
            })
            .catch((error: unknown) => {
                console.warn("Unable to repair the list of direct chats", error);
                // Not listed, so the repair is tried again; but they are still my direct chats, and a chat left out of the
                // partners would show as one nobody opened
                for (const { userId, roomId } of rooms) {
                    this.unsavedDirect = withDirectRoom(this.unsavedDirect, userId, roomId) ?? this.unsavedDirect;
                }
                this.refreshDirectChatPartners();
                return false;
            });
    }

    /** Remembers these rooms as my direct chats for as long as the page lives, whether or not the list is saved yet. */
    private rememberDirect(rooms: { userId: string; roomId: string }[]): void {
        for (const { userId, roomId } of rooms) {
            this.repairedDirect = withDirectRoom(this.repairedDirect, userId, roomId) ?? this.repairedDirect;
        }
        this.refreshDirectChatPartners();
    }

    /**
     * Reads who the account lists a direct chat with again, from its own list and from what this page saved to it. Not
     * before the chats are loaded, and not while a repair of the list is running (it is withheld until the last one ends): a chat that is only
     * about to be listed would show as one nobody opened. A chat whose first invite could not be read is not known to be unopened either, so
     * the people in it count as chat partners.
     */
    private refreshDirectChatPartners(): void {
        if (!this.isClientReady) return;
        // Withheld, not kept as it was: a list read before the repair ends could still miss a chat that is about to be listed
        if (this.withholdingRepairs.size > 0) {
            this._directChatPartners.set(undefined);
            return;
        }
        const partners = new Set<string>();
        for (const map of [this.directMap(), this.repairedDirect, this.unsavedDirect]) {
            for (const [userId, roomIds] of Object.entries(map ?? {})) {
                if (roomIds && roomIds.length > 0) partners.add(userId);
            }
        }
        if (this.invitesUnread.size > 0) {
            const myUserId = this.client?.getUserId();
            for (const room of this.allRooms()) {
                if (!this.invitesUnread.has(room.id)) continue;
                for (const member of get(room.members)) if (member.id !== myUserId) partners.add(member.id);
            }
        }
        this._directChatPartners.set(partners);
    }

    /** When the other person deleted the chat but I still have it, they are invited back into the same room. */
    private async bringPartnerBack(room: ChatRoom & ChatRoomMembershipManagement, userId: string): Promise<void> {
        const partner = get(room.members).find((member) => member.id === userId);
        if (!partner || get(partner.membership) !== "leave") return;
        if (get(room.myMembership) !== "join" || !this.client) return;
        this.startRoomCreation();
        try {
            await this.client.invite(room.id, userId);
        } catch (error) {
            throw this.handleMatrixError(error);
        } finally {
            this.endRoomCreation();
        }
    }

    /** Lists the room as my chat with that person when the account's list does not say so yet. Best effort. */
    private listAsDirect(userId: string, roomId: string): void {
        if (!this.client || isListedAsDirect(this.directMap(), userId, roomId)) return;
        this.addDMRoomInAccountData(userId, roomId).catch((error: unknown) => {
            console.warn("Unable to list the chat as a direct chat", error);
        });
    }

    private directMap(): DirectMap | undefined {
        return this.client?.getAccountData(EventType.Direct)?.getContent<DirectMap>() ?? undefined;
    }

    /**
     * Every room of the account: the top list and the rooms inside every folder, folders in folders too. A chat put in a
     * folder is kept in that folder's list only, so a lookup of the top list alone would not find it.
     */
    private allRooms(): MatrixChatRoom[] {
        // A room can be in the top list and in its folder's list while the folder is not joined: counted once.
        const rooms = new Map<string, MatrixChatRoom>(this.roomList);
        const addFolder = (folder: MatrixRoomFolder) => {
            for (const [id, room] of folder.roomList) if (!rooms.has(id)) rooms.set(id, room);
            for (const subFolder of folder.folderList.values()) addFolder(subFolder);
        };
        for (const folder of this.roomFolders.values()) addFolder(folder);
        return Array.from(rooms.values());
    }

    /**
     * Rooms that still carry the direct flag of the invite I accepted, but that the account's list does not hold,
     * are added to it. Accepting an invite did not save it before, so those chats turn into groups when the flag is lost.
     */
    private repairDirectAccountData(): void {
        const client = this.client;
        if (!client) return;
        const directMap = this.directMap();
        const missing: { userId: string; roomId: string }[] = [];
        const toCheck: string[] = [];
        for (const room of this.allRooms()) {
            if (get(room.myMembership) !== KnownMembership.Join) continue;
            const inviter = client.getRoom(room.id)?.getDMInviter();
            if (inviter && inviter !== client.getUserId()) {
                if (
                    !isListedAsDirect(directMap, inviter, room.id) &&
                    !isListedAsDirect(this.repairedDirect, inviter, room.id)
                ) {
                    missing.push({ userId: inviter, roomId: room.id });
                }
                continue;
            }
            // The sdk loses the direct flag of an invite when the person changes their profile, which the game
            // does on every load. Rooms of at most two people that no direct list holds have their first invite read.
            const listed = Object.values(directMap ?? {}).some((roomIds) => roomIds?.includes(room.id));
            const holders = get(room.members).filter((member) => holdsTheRoom(get(member.membership))).length;
            if (!listed && holders <= 2 && !this.invitesChecked.has(room.id)) toCheck.push(room.id);
        }
        if (missing.length > 0) {
            this.trackDirectRepair(
                this.saveRepairedRooms(client, missing),
                missing.map(({ roomId }) => roomId)
            );
        }
        // A room that failed its check and is not read again now no longer could be a chat (it was listed, or has more
        // people now), or is being read already (and is waited for like any other).
        for (const roomId of this.invitesUnread) if (!toCheck.includes(roomId)) this.invitesUnread.delete(roomId);
        if (toCheck.length > 0) void this.repairFromFirstInvites(toCheck);
    }

    /** Reads the start of each room's history for the invite I accepted, and lists the rooms it says are direct chats. */
    private repairFromFirstInvites(roomIds: string[]): Promise<void> {
        const client = this.client;
        const myUserId = client?.getUserId();
        if (!client || !myUserId) return Promise.resolve();
        for (const roomId of roomIds) this.invitesChecked.add(roomId);
        const filter = new Filter(myUserId);
        filter.setDefinition({ room: { timeline: { types: [EventType.RoomMember] } } });
        const checks = roomIds.map(async (roomId) => {
            try {
                const { chunk } = await client.createMessagesRequest(roomId, null, 12, Direction.Forward, filter);
                this.invitesUnread.delete(roomId);
                const inviter = directInviterOf(chunk, myUserId);
                if (!inviter) return undefined;
                // The invite says this is a direct chat, so opening a chat finds it at once, even while the other
                // rooms are still being read and even if the save below fails.
                this.rememberDirect([{ userId: inviter, roomId }]);
                return { userId: inviter, roomId };
            } catch (error) {
                // Looked at again the next time a chat is opened or the page loads; until then no chat is made
                // with someone this room could be the chat with.
                this.invitesChecked.delete(roomId);
                this.invitesUnread.add(roomId);
                console.warn("Unable to read the first invite of", roomId, error);
                return undefined;
            }
        });
        // Opening a chat only waits for the rooms that could be its chat, each one over as soon as it has been read.
        roomIds.forEach((roomId, index) => this.trackDirectRepair(checks[index], [roomId]));
        return Promise.all(checks)
            .then(async (found) => {
                const direct = found.filter((entry) => entry !== undefined);
                if (direct.length === 0) return;
                if (await this.saveRepairedRooms(client, direct)) return;
                // Not saved: looked at again the next time chats are opened or the page loads.
                for (const { roomId } of direct) this.invitesChecked.delete(roomId);
            })
            .catch((error: unknown) => console.warn("Unable to repair the list of direct chats", error));
    }

    getDirectRoomFor(userID: string): (ChatRoom & ChatRoomMembershipManagement) | undefined {
        // You are a member of every direct room you have, so your own id would match the first one found.
        if (userID === this.client?.getUserId()) return undefined;
        const directMap = this.directMap();
        const candidates = this.allRooms().map((room): DirectRoomCandidate<MatrixChatRoom> => {
            const members = get(room.members);
            const partnerMembership = members.find((member) => member.id === userID)?.membership;
            const sdkRoom = this.client?.getRoom(room.id);
            return {
                room,
                myMembership: get(room.myMembership),
                // An invitation shows the person who invited me even when the rest of the room is not loaded yet.
                partnerMembership: partnerMembership
                    ? get(partnerMembership)
                    : sdkRoom?.getDMInviter() === userID
                    ? KnownMembership.Join
                    : undefined,
                othersHolding: members.filter(
                    (member) =>
                        member.id !== userID &&
                        member.id !== this.client?.getUserId() &&
                        ["join", "invite"].includes(get(member.membership))
                ).length,
                // Only what says "direct chat", never the number of members: a group of two stays a group.
                looksDirect:
                    room.type === "direct" ||
                    isListedAsDirect(directMap, userID, room.id) ||
                    isListedAsDirect(this.repairedDirect, userID, room.id),
                lastActivity: room.lastMessageTimestamp,
            };
        });
        return pickChatWithPerson(candidates);
    }

    userPresence(userChatId: string): Readable<ChatPresence> {
        return readable<ChatPresence>(toChatPresence(this.client?.getUser(userChatId)?.presence), (set) => {
            const client = this.client;
            if (!client) return;
            set(toChatPresence(client.getUser(userChatId)?.presence));
            const onPresence = (_event: MatrixEvent | undefined, user: User) => {
                if (user.userId === userChatId) set(toChatPresence(user.presence));
            };
            client.on(UserEvent.Presence, onPresence);
            return () => {
                client.off(UserEvent.Presence, onPresence);
            };
        });
    }

    async setUserIgnored(userChatId: string, ignored: boolean): Promise<void> {
        if (!this.client) throw new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG);
        const current = this.client.getIgnoredUsers();
        const next = ignored
            ? Array.from(new Set([...current, userChatId]))
            : current.filter((userId) => userId !== userChatId);
        await this.client.setIgnoredUsers(next);
        this._ignoredUsers.set(next);
    }

    async setPusher(pusher: ChatPusher): Promise<boolean> {
        if (!this.client) throw new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG);
        // Guests have no account to send notifications for, and a chat signed out (left for a room without chat) has
        // no session to set it on
        if (this.client.isGuest() || !this.client.getAccessToken()) return false;
        await this.client.setPusher(pusher);
        return true;
    }

    async searchChatUsers(searchText: string, limit = 20) {
        try {
            if (!this.client) {
                throw new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG);
            }
            const searchUserResponse = await this.client.searchUserDirectory({ term: searchText, limit });
            return searchUserResponse.results.map((user) => ({ id: user.user_id, name: user.display_name }));
        } catch (error) {
            console.error("Unable to search matrix chat user with searchText: ", searchText, error);
            Sentry.captureException(error);
        }
        return;
    }

    async searchAccessibleRooms(searchText = ""): Promise<
        {
            id: string;
            name: string | undefined;
        }[]
    > {
        const isGuestUser = get(this.isGuest);
        return new Promise((res, rej) => {
            if (!this.client) {
                rej(new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG));
                return;
            }

            const searchOption: IRoomDirectoryOptions = {
                include_all_networks: true,
                filter: {
                    generic_search_term: searchText,
                },
            };
            this.client
                .publicRooms(searchOption)
                .then(({ chunk }) => {
                    const publicRoomsChunkRoom = chunk
                        .filter(({ room_id, guest_can_join }) => {
                            if (this.roomList.has(room_id)) {
                                return false;
                            }
                            if (!isGuestUser) {
                                return true;
                            } else {
                                return guest_can_join;
                            }
                        })
                        .map((chunkRoom) => {
                            return {
                                id: chunkRoom.room_id,
                                name: chunkRoom.name,
                            };
                        });
                    res(publicRoomsChunkRoom);
                })
                .catch((error) => {
                    rej(asError(error));
                });
        });
    }

    async joinRoom(roomId: string): Promise<ChatRoom> {
        return new Promise((res, rej) => {
            if (!this.client) {
                rej(new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG));
                return;
            }

            this.client
                .joinRoom(roomId)
                .then(async (_) => {
                    //Wait Sync Event before use/update roomList otherwise room not exist in the client
                    await this.waitForNextSync();

                    if (!this.client) {
                        rej(new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG));
                        return;
                    }
                    const roomAfterSync = this.client.getRoom(roomId);
                    if (!roomAfterSync) {
                        return Promise.reject(new Error("Room not present after synchronization"));
                    }
                    const dmInviterId = roomAfterSync.getDMInviter();
                    if (dmInviterId) {
                        await this.addDMRoomInAccountData(dmInviterId, roomId);
                    }
                    const room = await this.findRoomOrFolder(roomAfterSync.roomId);
                    if (room instanceof MatrixChatRoom) {
                        res(room);
                        return;
                    }

                    const roomFromRoomList = this.createAndAddNewRootRoom(roomAfterSync);
                    res(roomFromRoomList);
                    return;
                })
                .catch((error) => {
                    console.error("Unable to join", error);
                    Sentry.captureException(error);
                    rej(this.handleMatrixError(error));
                });
        });
    }

    initEndToEndEncryption(): Promise<void> {
        return this.matrixSecurity.openChooseDeviceVerificationMethodModal();
    }

    private async addRoomToSpace(spaceRoomId: string, childRoomId: string, suggested = false): Promise<void> {
        if (!this.client) {
            return Promise.reject(new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG));
        }

        const domain = this.client.getDomain();

        if (!domain) {
            return Promise.reject(new Error("Domain is not available"));
        }

        try {
            await this.client.sendStateEvent(
                spaceRoomId,
                EventType.SpaceChild,
                { via: [domain], suggested },
                childRoomId
            );
            return;
        } catch (error) {
            console.error("Error adding room to space: ", error);
            Sentry.captureException(error);
            throw new Error(get(LL).chat.addRoomToFolderError(), { cause: error });
        }
    }

    private async addDMRoomInAccountData(userId: string, roomId: string) {
        if (!this.client) {
            throw new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG);
        }
        await saveDirectRooms(this.client, [{ userId, roomId }]);
        // Saved: the person has a chat with them from now on, on every device, before the next sync says so
        this.rememberDirect([{ userId, roomId }]);
    }

    async isUserExist(address: string): Promise<boolean> {
        const user = await this.searchChatUsers(address, 1);
        if (!user) return false;
        return user && user.some((user) => user.id === address);
    }

    /**
     * The chat or folder this connection already holds for the id. Each one follows its room's new messages and rings
     * for them, so a second one made for the same room would ring twice for every message from then on (a tapped
     * notification opened its chat that way). A new one is made only for a room none of the lists holds.
     */
    getRoomByID(roomId: string): ChatRoom {
        if (!this.client) {
            throw new Error(CLIENT_NOT_INITIALIZED_ERROR_MSG);
        }
        const known = this.knownRoomOrFolder(roomId);
        if (known) {
            return known;
        }
        const room = this.client.getRoom(roomId);
        if (!room) {
            throw new Error("Room not found");
        }

        return new MatrixChatRoom(room);
    }

    private knownRoomOrFolder(roomId: string): MatrixChatRoom | undefined {
        const room = this.allRooms().find((candidate) => candidate.id === roomId);
        if (room) return room;
        const findFolder = (folders: Iterable<MatrixRoomFolder>): MatrixRoomFolder | undefined => {
            for (const folder of folders) {
                if (folder.id === roomId) return folder;
                const inside = findFolder(folder.folderList.values());
                if (inside) return inside;
            }
            return undefined;
        };
        return findFolder(this.roomFolders.values());
    }

    private rebuildSpaceHierarchy() {
        const client = this.client;
        if (!client) return;

        this.roomFolders.forEach((folder) => {
            this.roomFolders.delete(folder.id);
        });
        const visibleSpaces = client.getVisibleRooms().filter((room) => room.isSpaceRoom());

        visibleSpaces.forEach((space) => {
            const spaceFolder = new MatrixRoomFolder(space);
            //TODO: maybe delay init until folder is opened
            spaceFolder.init();
            if (this.getParentRoomID(space).length === 0) {
                this.roomFolders.set(spaceFolder.id, spaceFolder);
                // Process room IDs asynchronously without blocking
                spaceFolder
                    .getRoomsIdInNode()
                    .then((roomIDs) => {
                        roomIDs.forEach((roomID) => {
                            this.roomList.delete(roomID);
                            this.roomFolders.delete(roomID);
                        });
                    })
                    .catch((error) => {
                        console.error("Failed to get room IDs for space folder:", error);
                        Sentry.captureException(error);
                    });
            }
        });
    }

    retrySendingEvents = async () => {
        try {
            const roomList = Array.from(this.roomList.values());
            await Promise.allSettled(roomList.map((room) => room.retrySendingEvents()));
        } catch (error) {
            console.error("Unable to retry sending events", error);
            Sentry.captureException(error);
        }
    };

    /** Keeps the chat profile picture in step with the woka, so other chat apps and offline lists show it too. */
    private startSavingWokaAsAvatar(): void {
        if (this.wokaAvatarUnsubscriber) return;
        const client = this.client;
        if (!client) return;
        const saver = new WokaAvatarSaver(client);
        this.wokaAvatarSaver = saver;
        this.wokaAvatarUnsubscriber = currentPlayerWokaStore.subscribe((woka) => {
            if (!woka || woka === defaultWoka) return;
            saver.update(woka, wokaIdentity(woka, get(currentPlayerWokaLayersStore)));
        });
    }

    clearListener() {
        this.wokaAvatarUnsubscriber?.();
        this.wokaAvatarUnsubscriber = undefined;
        this.wokaAvatarSaver?.stop();
        this.wokaAvatarSaver = undefined;
        this.roomList.forEach((room) => {
            this.roomList.delete(room.id);
        });
        this.client?.off(ClientEvent.Room, this.handleRoom);
        this.client?.off(ClientEvent.DeleteRoom, this.handleDeleteRoom);
        this.client?.off(RoomEvent.MyMembership, this.handleMyMembership);
        this.client?.off("RoomState.events" as EmittedEvents, this.handleRoomStateEvent);
        this.client?.off(RoomEvent.Name, this.handleName);
        this.client?.off(UserEvent.Presence, this.handleUserPresence);
        this.client?.off(CryptoEvent.VerificationRequestReceived, this.handleVerificationRequestReceived);
        if (this.statusUnsubscriber) this.statusUnsubscriber();
        clearMatrixMedia();
    }
    async destroy(): Promise<void> {
        this.stopped = true;
        clearTimeout(this.retryTimer);
        clearMatrixMedia();
        await this.client?.logout(true);
    }
}

class AutoDestroyingMapStore<K, V extends Required<{ destroy: () => void }>> extends MapStore<K, V> {
    override delete(key: K): boolean {
        this.get(key)?.destroy();
        return super.delete(key);
    }
}
