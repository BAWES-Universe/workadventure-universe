import type {
    BackToPusherSpaceMessage,
    NonUndefinedFields,
    PrivateEventBackToPusher,
    PublicEvent,
    SubMessage,
} from "@workadventure/messages";
import { noUndefined, SpaceUser } from "@workadventure/messages";
import * as Sentry from "@sentry/node";
//import { asError } from "catch-unknown";
import debug from "debug";
import { merge } from "lodash";
import { applyFieldMask } from "protobuf-fieldmask";
import { z } from "zod";
import { Deferred } from "ts-deferred";
import type { Socket } from "../services/SocketManager";
import { WORLD_SPACE_NAME } from "../services/SpaceJoinPolicy";
import { forgetSpeakInvitation, recordSpeakInvitation } from "./MegaphoneRights";
import type { EventProcessor } from "./EventProcessor";
import type { SpaceUserExtended, Space, PartialSpaceUser } from "./Space";
import { asSeenBy, isInRoom, mayBeAllowed } from "./RoomPrivacy";
import type { RoomViewer } from "./RoomPrivacy";
import { roomVerdicts } from "./RoomVerdicts";
import type { RoomVerdicts } from "./RoomVerdicts";

/** How long the people of one telling of a room's rule are gathered before Orbit is asked. */
export const RULE_SETTLE_MS = 250;
/** How long after Orbit failed to say whether a viewer may be told a room it is asked again. */
export const ASK_AGAIN_MS = 30 * 1000;
/** Each try after that waits twice as long, up to this: it goes on for as long as there is somebody to show. */
export const ASK_AGAIN_MAX_MS = 8 * 60 * 1000;

/** The person an event says it is for alone, when it says so (whoever said it). */
function targetOf(event: NonNullable<PublicEvent["spaceEvent"]>["event"]): string | undefined {
    return event?.$case === "spaceStreamMessage"
        ? event.spaceStreamMessage.onlyFor || undefined
        : event?.$case === "spaceMessage"
        ? event.spaceMessage.onlyFor || undefined
        : undefined;
}

type SpaceEventOneof = NonNullable<PublicEvent["spaceEvent"]>["event"];

/** Whether a person in a space is a bot (a Brick): its tag or its uuid says so, both set by the world's own sign-in, never by the client. */
export function isBotSender(sender: Pick<SpaceUser, "tags" | "uuid"> | undefined): boolean {
    return !!sender && (sender.tags.includes("bot") || (sender.uuid ?? "").startsWith("bot-"));
}

/**
 * The one person a bot's reply is for (#1993): set by a bot when it writes to someone who is alone with it, on the reply
 * itself and on what it sends with it (a picture, a file, a card). Only a bot's word counts. From anyone else the event
 * goes to everyone in the space, as it always did.
 */
export function onlyReaderOf(
    event: SpaceEventOneof,
    sender: Pick<SpaceUser, "tags" | "uuid"> | undefined
): string | undefined {
    const onlyFor = targetOf(event);
    if (!onlyFor) return undefined;
    return isBotSender(sender) ? onlyFor : undefined;
}

/**
 * An event as the pusher forwards it for the person who sent it, from the sending socket (the one identity the pusher can trust): only a
 * bot's word that an event is for one person alone is kept. From anyone else the field is cleared, so every event that reaches the
 * dispatcher with that field set was said by a bot, even when the dispatcher no longer has the sender in its map (it left, or the space
 * lists only some of its people), and then it can safely go to that one person alone.
 */
export function onlyForOfBotsOnly<E extends SpaceEventOneof>(event: E, sender: Pick<SpaceUser, "tags" | "uuid">): E {
    if (!targetOf(event) || isBotSender(sender)) return event;
    if (event?.$case === "spaceStreamMessage") {
        return { ...event, spaceStreamMessage: { ...event.spaceStreamMessage, onlyFor: "" } };
    }
    if (event?.$case === "spaceMessage") {
        return { ...event, spaceMessage: { ...event.spaceMessage, onlyFor: "" } };
    }
    return event;
}

export interface SpaceToFrontDispatcherInterface {
    handleMessage(message: BackToPusherSpaceMessage): void;
    notifyMe(watcher: Socket, subMessage: SubMessage): void;
    notifyMeAddUser(watcher: Socket, user: SpaceUserExtended): void;
    notifyMeInit(watcher: Socket): Promise<void>;
    /**
     * Notify all watchers in this space. Notification is done only to watchers.
     */
    notifyAll(subMessage: SubMessage): void;
    /**
     * Notify everybody in this space, including non-watchers. Used to propagate the "disconnect" message.
     */
    notifyAllIncludingNonWatchers(subMessage: SubMessage): void;
}

export class SpaceToFrontDispatcher implements SpaceToFrontDispatcherInterface {
    private initDeferred = new Deferred<void>();
    // Room url => the people whose room was just told its rule
    private readonly toldRooms = new Map<string, Set<string>>();
    // Viewer and room url => the people waiting for the next try
    private readonly retries = new Map<string, Set<string>>();

    constructor(
        private readonly _space: Space,
        private readonly eventProcessor: EventProcessor,
        private readonly verdicts: RoomVerdicts = roomVerdicts
    ) {}
    handleMessage(message: BackToPusherSpaceMessage): void {
        if (!message.message) {
            console.warn("spaceStreamToBack => Empty message received.", message);
            return;
        }

        try {
            switch (message.message.$case) {
                case "initSpaceUsersMessage": {
                    const initSpaceUsersMessage = noUndefined(message.message.initSpaceUsersMessage);
                    this.initSpaceUsersMessage(initSpaceUsersMessage.users);
                    break;
                }
                case "addSpaceUserMessage": {
                    const addSpaceUserMessage = noUndefined(message.message.addSpaceUserMessage);
                    this.addUser(addSpaceUserMessage.user);
                    break;
                }
                case "updateSpaceUserMessage": {
                    const updateSpaceUserMessage = noUndefined(message.message.updateSpaceUserMessage);
                    try {
                        this.updateUser(updateSpaceUserMessage.user, updateSpaceUserMessage.updateMask);
                    } catch (err) {
                        console.warn("User not found, maybe left the space", err);
                    }
                    break;
                }
                case "removeSpaceUserMessage": {
                    this.removeUser(message.message.removeSpaceUserMessage.spaceUserId);
                    break;
                }
                case "updateSpaceMetadataMessage": {
                    const updateSpaceMetadataMessage = message.message.updateSpaceMetadataMessage;

                    const isMetadata = z
                        .record(z.string(), z.unknown())
                        .safeParse(JSON.parse(updateSpaceMetadataMessage.metadata));
                    if (!isMetadata.success) {
                        Sentry.captureException(`Invalid metadata received. ${updateSpaceMetadataMessage.metadata}`);
                        console.error("Invalid metadata received.", updateSpaceMetadataMessage.metadata);
                        return;
                    }
                    this.updateMetadata(isMetadata.data);
                    break;
                }
                case "pingMessage": {
                    throw new Error(`${message.message.$case} should not be received by the dispatcher`);
                }
                case "kickOffMessage": {
                    debug("[space] kickOffSMessage received");
                    this._space.forwarder.forwardMessageToSpaceBack({
                        $case: "kickOffMessage",
                        kickOffMessage: {
                            userId: message.message.kickOffMessage.userId,
                            spaceName: message.message.kickOffMessage.spaceName,
                        },
                    });
                    break;
                }
                case "publicEvent": {
                    debug("[space] publicEvent received");
                    this.sendPublicEvent(noUndefined(message.message.publicEvent));
                    break;
                }
                case "privateEvent": {
                    debug("[space] privateEvent received");
                    const privateEvent = message.message.privateEvent;
                    this.sendPrivateEvent(noUndefined(privateEvent));
                    break;
                }
                case "spaceAnswerMessage": {
                    if (message.message.spaceAnswerMessage.answer === undefined) {
                        console.error("Invalid message received. Answer missing.", message.message.spaceAnswerMessage);
                        throw new Error("Invalid message received. Answer missing.");
                    }
                    this._space.query.receiveAnswer(
                        message.message.spaceAnswerMessage.id,
                        message.message.spaceAnswerMessage.answer
                    );
                    break;
                }
                default: {
                    const _exhaustiveCheck: never = message.message;
                }
            }
        } catch (error) {
            // TODO : remove this when we have finished the migration to the new space system
            // this.notifyAllUsers(
            //     {
            //         message: {
            //             $case: "errorMessage",
            //             errorMessage: {
            //                 message: "An error occurred in pusher connection to back: " + asError(error).message,
            //             },
            //         },
            //     },
            //     "pusher"
            // );

            console.error(error);
            Sentry.captureException(error);
        }
    }

    // This function is called when we received a message from the back (initialization of the user list)
    private initSpaceUsersMessage(spaceUsers: SpaceUser[]) {
        for (const spaceUser of spaceUsers) {
            const user: Partial<SpaceUserExtended> = spaceUser;
            user.lowercaseName = spaceUser.name.toLowerCase();

            if (this._space.users.has(spaceUser.spaceUserId)) {
                throw new Error(
                    `During init... user ${spaceUser.spaceUserId} already exists in space ${this._space.name}`
                );
            }
            this._space.users.set(spaceUser.spaceUserId, user as SpaceUserExtended);
            debug(`${this._space.name} : user added during init ${spaceUser.spaceUserId}.`);
        }
        debug(`${this._space.name} : init done. User count ${this._space.users.size}`);
        this.initDeferred.resolve();
    }

    // This function is called when we received a message from the back
    private addUser(spaceUser: SpaceUser) {
        const user: Partial<SpaceUserExtended> = spaceUser;
        user.lowercaseName = spaceUser.name.toLowerCase();

        if (this._space.users.has(spaceUser.spaceUserId)) {
            console.warn(`User ${spaceUser.spaceUserId} already exists in space ${this._space.name}`); // Probably already added
            return;
        }
        this._space.users.set(spaceUser.spaceUserId, user as SpaceUserExtended);
        debug(`${this._space.name} : user added ${spaceUser.spaceUserId}. User count ${this._space.users.size}`);

        if (spaceUser.roomOpenTo === undefined) {
            this.notifyAll(this.addMessage({ ...spaceUser }));
            return;
        }
        // In a room kept to chosen roles, each watcher gets their own view
        this.forEachWatcher((watcher) => this.addFor(watcher, spaceUser));
    }

    /** Somebody as one viewer may see them, by what has been answered so far. */
    private viewFor<T extends SpaceUser>(viewer: RoomViewer, user: T): T {
        const told = !!user.roomOpenTo && this.verdicts.known(viewer.userUuid, user.playUri);
        return asSeenBy(viewer, user, told);
    }

    private addFor(watcher: Socket, user: SpaceUser) {
        this.notifyMe(watcher, this.addMessage(this.viewFor(watcher.getUserData(), user)));
        this.confirm(watcher, user);
    }

    /**
     * Only the world's people list files people by room. It alone takes somebody off and puts them back to show
     * another room name: anywhere else that reads as leaving, which ends a call or drops a screen.
     */
    private get filesPeopleByRoom(): boolean {
        return this._space.localName === WORLD_SPACE_NAME;
    }

    /** Somebody outside the room is shown it once Orbit says they may be told: a role may be newer than they are. */
    private confirm(watcher: Socket, user: SpaceUser, tries = 0) {
        const viewer = watcher.getUserData();
        if (!this.filesPeopleByRoom || !user.roomOpenTo || isInRoom(viewer, user)) return;
        if (this.verdicts.known(viewer.userUuid, user.playUri) !== undefined) return;
        this.askThenShow(watcher, user.spaceUserId, user.playUri, false, tries);
    }

    /** Asks Orbit, then shows them again: with `whatever`, also when the answer takes the name away. */
    private askThenShow(watcher: Socket, spaceUserId: string, playUri: string, whatever: boolean, tries = 0) {
        void this.verdicts.ask(watcher.getUserData().userUuid, playUri).then((may) => {
            if (may || whatever) this.showAgain(watcher, spaceUserId);
            if (may) this.showWaiting(watcher, spaceUserId, playUri);
            if (may === undefined) this.askLater(watcher, spaceUserId, playUri, tries);
        });
    }

    /** A yes for one person of a room is a yes for the others this viewer was still waiting to hear about. */
    private showWaiting(watcher: Socket, answeredId: string, playUri: string) {
        const waiting = this.retries.get(`${watcher.getUserData().spaceUserId} ${playUri}`);
        if (!waiting) return;
        for (const id of waiting) {
            if (id !== answeredId) this.showAgain(watcher, id);
        }
        // The next try stays set, for anybody who could not be answered about after this
        waiting.clear();
    }

    /** One next try for each viewer and room, however many people are in it. */
    private askLater(watcher: Socket, spaceUserId: string, playUri: string, tries: number) {
        const key = `${watcher.getUserData().spaceUserId} ${playUri}`;
        const waiting = this.retries.get(key);
        if (waiting) {
            waiting.add(spaceUserId);
            return;
        }
        const people = new Set([spaceUserId]);
        this.retries.set(key, people);
        setTimeout(() => {
            this.retries.delete(key);
            if (!this.stillWatching(watcher)) return;
            for (const id of people) {
                const user = this._space.users.get(id);
                if (!user) continue;
                // Answered meanwhile, for somebody else in that room: these are still shown without its name
                if (this.verdicts.known(watcher.getUserData().userUuid, user.playUri)) this.showAgain(watcher, id);
                else this.confirm(watcher, user, tries + 1);
            }
        }, Math.min(ASK_AGAIN_MS * 2 ** tries, ASK_AGAIN_MAX_MS));
    }

    private stillWatching(watcher: Socket): boolean {
        const viewer = watcher.getUserData();
        return !viewer.disconnecting && this._space._localWatchers.has(viewer.spaceUserId);
    }

    /** Takes someone off and puts them back for one watcher of the world's people list. */
    private showAgain(watcher: Socket, spaceUserId: string) {
        const user = this._space.users.get(spaceUserId);
        // They may have left meanwhile, or the watcher may have
        if (!user || !this.stillWatching(watcher)) return;
        this.notifyMe(watcher, {
            message: {
                $case: "removeSpaceUserMessage",
                removeSpaceUserMessage: { spaceName: this._space.localName, spaceUserId },
            },
        });
        this.notifyMe(watcher, this.addMessage(this.viewFor(watcher.getUserData(), user)));
    }

    /** The room somebody is in was told its rule: who sees its name may have changed. */
    private ruleTold(before: SpaceUserExtended, after: SpaceUserExtended) {
        if (!this.filesPeopleByRoom || (!before.roomOpenTo && !after.roomOpenTo)) return;
        // First, so that nothing answered about the old rule is used from here on
        this.askAgain(after.playUri, after.spaceUserId);
        // Whoever holds no way in by their tags is dealt with at once: Orbit may have shown them the name before
        this.forEachWatcher((watcher) => {
            const viewer = watcher.getUserData();
            if (isInRoom(viewer, after) || mayBeAllowed(viewer, after)) return;
            this.showAgain(watcher, after.spaceUserId);
        });
    }

    /** A rule is told once for each person inside: those are gathered, so each viewer asks Orbit once. */
    private askAgain(playUri: string, spaceUserId: string) {
        const gathered = this.toldRooms.get(playUri);
        if (gathered) {
            gathered.add(spaceUserId);
            return;
        }
        // Nothing answered about the old rule is shown to anybody from here on
        this.verdicts.forget(playUri);
        const people = new Set([spaceUserId]);
        this.toldRooms.set(playUri, people);
        setTimeout(() => {
            this.toldRooms.delete(playUri);
            this.verdicts.forget(playUri);
            this.forEachWatcher((watcher) => {
                const viewer = watcher.getUserData();
                for (const id of people) {
                    const user = this._space.users.get(id);
                    if (user?.roomOpenTo && !isInRoom(viewer, user)) {
                        // Those hidden at once are only shown again if Orbit says yes
                        this.askThenShow(watcher, id, playUri, mayBeAllowed(viewer, user));
                    }
                }
            });
        }, RULE_SETTLE_MS);
    }

    private addMessage(user: SpaceUser): SubMessage {
        return {
            message: {
                $case: "addSpaceUserMessage",
                addSpaceUserMessage: {
                    spaceName: this._space.localName,
                    user,
                },
            },
        };
    }

    // This function is called when we received a message from the back
    private updateUser(spaceUser: PartialSpaceUser, updateMask: string[]) {
        const user = this._space.users.get(spaceUser.spaceUserId);
        if (!user) {
            throw new Error(`User not found in this space ${spaceUser.spaceUserId}`);
        }
        const updateValues = applyFieldMask(spaceUser, updateMask);
        const before = { ...user };

        merge(user, updateValues);

        if (spaceUser.name) user.lowercaseName = spaceUser.name.toLowerCase();
        debug(`${this._space.name} : user updated ${spaceUser.spaceUserId}`);
        // The room's rule is the pusher's own business: it is never passed on, only what it changes
        const passedOn = updateMask.filter((field) => field !== "roomOpenTo");
        if (passedOn.length !== updateMask.length) {
            this.ruleTold(before, user);
            if (passedOn.length === 0) return;
        }
        const subMessage: SubMessage = {
            message: {
                $case: "updateSpaceUserMessage",
                updateSpaceUserMessage: {
                    spaceName: this._space.localName,
                    // Only what changed: the back may send the whole record, room and address included
                    user: SpaceUser.fromPartial({
                        ...(applyFieldMask(spaceUser, passedOn) as Partial<SpaceUser>),
                        spaceUserId: spaceUser.spaceUserId,
                    }),
                    updateMask: passedOn,
                },
            },
        };
        this.notifyAll(subMessage);
    }

    // This function is called when we received a message from the back
    private removeUser(spaceUserId: string) {
        const user = this._space.users.get(spaceUserId);
        if (user) {
            this._space.users.delete(spaceUserId);
            debug(`${this._space.name} : user removed ${spaceUserId}. User count ${this._space.users.size}`);

            const subMessage: SubMessage = {
                message: {
                    $case: "removeSpaceUserMessage",
                    removeSpaceUserMessage: {
                        spaceName: this._space.localName,
                        spaceUserId,
                    },
                },
            };

            this.notifyAll(subMessage);
        } else {
            console.warn(`User not found in this space ${spaceUserId}`); // Probably already removed
        }
    }

    private updateMetadata(metadata: { [key: string]: unknown }) {
        // Set all value of metadata in the space
        for (const [key, value] of Object.entries(metadata)) {
            this._space.metadata.set(key, value);
        }

        const subMessage: SubMessage = {
            message: {
                $case: "updateSpaceMetadataMessage",
                updateSpaceMetadataMessage: {
                    spaceName: this._space.localName,
                    metadata: JSON.stringify(metadata),
                },
            },
        };
        this.notifyAllMetadata(subMessage);
    }

    private notifyAllMetadata(subMessage: SubMessage) {
        this._space._localConnectedUser.forEach((watcher) => {
            const socketData = watcher.getUserData();
            if (subMessage.message?.$case === "updateSpaceMetadataMessage") {
                debug(`${this._space.name} : metadata update sent to ${socketData.name}`);
                subMessage.message.updateSpaceMetadataMessage.spaceName = this._space.localName;

                socketData.emitInBatch(subMessage);
            }
        });
    }

    /**
     * Notify all watchers in this space. Notification is done only to watchers.
     */
    public notifyAll(subMessage: SubMessage) {
        this.forEachWatcher((watcher) => this.notifyMe(watcher, subMessage));
    }

    private forEachWatcher(act: (watcher: Socket) => void) {
        this._space._localWatchers.forEach((watcherId) => {
            const watcher = this._space._localConnectedUser.get(watcherId);

            if (!watcher) {
                console.error(`Watcher ${watcherId} not found`);
                Sentry.captureException(`Watcher ${watcherId} not found`);
                return;
            }

            act(watcher);
        });
    }

    /**
     * Notify everybody in this space, including non-watchers. Used to propagate the "disconnect" message.
     */
    public notifyAllIncludingNonWatchers(subMessage: SubMessage) {
        this._space._localConnectedUser.forEach((socket) => {
            this.notifyMe(socket, subMessage);
        });
    }

    public notifyMe(watcher: Socket, subMessage: SubMessage) {
        watcher.getUserData().emitInBatch(subMessage);
    }

    public notifyMeAddUser(watcher: Socket, user: SpaceUserExtended) {
        const subMessage: SubMessage = {
            message: {
                $case: "addSpaceUserMessage",
                addSpaceUserMessage: {
                    spaceName: this._space.localName,
                    user: this.viewFor(watcher.getUserData(), user),
                },
            },
        };
        this.notifyMe(watcher, subMessage);
        this.confirm(watcher, user);
    }

    public async notifyMeInit(watcher: Socket) {
        await this.waitForInit();
        const subMessage: SubMessage = {
            message: {
                $case: "initSpaceUsersMessage",
                initSpaceUsersMessage: {
                    spaceName: this._space.localName,
                    users: Array.from(this._space.users.values(), (user) => this.viewFor(watcher.getUserData(), user)),
                },
            },
        };
        this.notifyMe(watcher, subMessage);
        for (const user of this._space.users.values()) this.confirm(watcher, user);
    }

    private sendPublicEvent(message: NonUndefinedFields<PublicEvent>) {
        const spaceEvent = noUndefined(message.spaceEvent);

        // FIXME: this should be unnecessary because of the noUndefined call above
        // noUndefined does not seem to return an appropriate type
        if (!spaceEvent.event) {
            throw new Error("Event is required in spaceEvent");
        }

        const sender = this._space.users.get(message.senderUserId);

        // An event that says it is for one person alone, from someone this pusher has no record of: they left the space while it was on its
        // way, or the space lists only some of its people (a live stream lists the streamers: a sender who is not listed is not in the map).
        // Whether the sender was a bot is not known here, but it was when the event came in: the socket that sent it clears the field unless the
        // sender is a bot (see onlyForOfBotsOnly), so a field that is set is a bot's word. It goes to that person alone, never on to everyone, and
        // never dropped (the person it was written for still gets it).
        const unknownSenderTarget = sender ? undefined : targetOf(spaceEvent.event);

        const subMessage: SubMessage = {
            message: {
                $case: "publicEvent",
                publicEvent: {
                    senderUserId: message.senderUserId,
                    spaceEvent: {
                        event: this.eventProcessor.processPublicEvent(spaceEvent.event, sender),
                    },
                    // The name of the space in the browser is the local name (i.e. the name without the "world" prefix)
                    spaceName: this._space.localName,
                },
            },
        };

        // A bot's reply to someone who was alone with it is for that person and nobody else (#1993): someone who walks up
        // while it is being written is never sent any of it
        const onlyReader = unknownSenderTarget ?? onlyReaderOf(spaceEvent.event, sender);
        if (onlyReader !== undefined) {
            this.notifyOnly(subMessage, onlyReader);
            return;
        }

        this.notifyAllUsers(subMessage, message.senderUserId);
    }

    private sendPrivateEvent(message: NonUndefinedFields<PrivateEventBackToPusher>) {
        const spaceEvent = noUndefined(message.spaceEvent);

        // FIXME: this should be unnecessary because of the noUndefined call above
        // noUndefined does not seem to return an appropriate type
        if (!spaceEvent.event) {
            throw new Error("Event is required in spaceEvent");
        }

        const receiver = this._space._localConnectedUser.get(message.receiverUserId);

        if (!receiver) {
            console.warn(
                `Private message receiver ${message.receiverUserId} not found in space ${this._space.name}. Possibly disconnected or left the space.`
            );
            return;
        }

        const receiverSpaceUser = this._space._localConnectedUserWithSpaceUser.get(receiver);
        if (!receiverSpaceUser) {
            console.warn(
                `Private message receiver ${message.receiverUserId} not found in space ${this._space.name}. Possibly disconnected or left the space.`
            );
            return;
        }

        const receiverSocket = this._space._localConnectedUser.get(message.receiverUserId);

        if (!receiverSocket) {
            console.warn(`Private message receiver ${message.receiverUserId} not connected to this pusher`);
            return;
        }

        const extendedSender = {
            ...this.viewFor(receiverSocket.getUserData(), message.sender),
            lowercaseName: message.sender.name.toLowerCase(),
        };

        const processedEvent = this.eventProcessor.processPrivateEvent(
            spaceEvent.event,
            extendedSender,
            receiverSpaceUser
        );

        // Remembered before the receiver is told, so their answer (going live) never beats the invitation. Only a
        // stage whose speaker zone is closed to them needs it (see canGoLiveIn).
        if (processedEvent.$case === "inviteToSpeak") {
            recordSpeakInvitation(receiverSocket.getUserData(), this._space.localName);
        } else if (processedEvent.$case === "moveToAudience") {
            forgetSpeakInvitation(receiverSocket.getUserData(), this._space.localName);
        }

        receiverSocket.getUserData().emitInBatch({
            message: {
                $case: "privateEvent",
                privateEvent: {
                    sender: extendedSender,
                    receiverUserId: message.receiverUserId,
                    spaceEvent: {
                        event: processedEvent,
                    },
                    // The name of the space in the browser is the local name (i.e. the name without the "world" prefix)
                    spaceName: this._space.localName,
                },
            },
        });
    }
    /** Notify one user of this space and nobody else, when they are connected to this pusher. */
    private notifyOnly(subMessage: SubMessage, spaceUserId: string) {
        for (const [socket, spaceUser] of this._space._localConnectedUserWithSpaceUser.entries()) {
            if (spaceUser.spaceUserId === spaceUserId) {
                socket.getUserData().emitInBatch(subMessage);
            }
        }
    }

    /**
     * Notify all users in this space expect the sender. Notification is done despite users watching or not.
     * It is used solely for public events.
     */
    private notifyAllUsers(subMessage: SubMessage, senderId: string) {
        for (const [socket, spaceUser] of this._space._localConnectedUserWithSpaceUser.entries()) {
            if (spaceUser.spaceUserId !== senderId) {
                socket.getUserData().emitInBatch(subMessage);
            }
        }
    }

    private waitForInit(): Promise<void> {
        return this.initDeferred.promise;
    }
}
