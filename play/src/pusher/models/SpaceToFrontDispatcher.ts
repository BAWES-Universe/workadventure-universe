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
import { onlyListensIn, WORLD_SPACE_NAME } from "../services/SpaceJoinPolicy";
import type { SeenAs } from "./SeenFromOutside";
import { seenFromOutside, shareAUniverse } from "./SeenFromOutside";
import { forgetSpeakInvitation, recordSpeakInvitation } from "./MegaphoneRights";
import type { EventProcessor } from "./EventProcessor";
import type { SpaceUserExtended, Space, PartialSpaceUser } from "./Space";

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
    /** Someone who only looked in walked in, or their friends are known now: tells them of the people they may see now. */
    showPlacesNowSeen(watcher: Socket): void;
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
    /** In the people list of the world: who each watcher is not told of, by the person's space user id. */
    private readonly unseen = new WeakMap<Socket, Set<string>>();

    constructor(private readonly _space: Space, private readonly eventProcessor: EventProcessor) {}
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

        const subMessage: SubMessage = {
            message: {
                $case: "addSpaceUserMessage",
                addSpaceUserMessage: {
                    spaceName: this._space.localName,
                    user: spaceUser,
                },
            },
        };
        this.notifyAll(subMessage);
    }

    // This function is called when we received a message from the back
    private updateUser(spaceUser: PartialSpaceUser, updateMask: string[]) {
        const user = this._space.users.get(spaceUser.spaceUserId);
        if (!user) {
            throw new Error(`User not found in this space ${spaceUser.spaceUserId}`);
        }
        const updateValues = applyFieldMask(spaceUser, updateMask);

        merge(user, updateValues);
        // Merging never shortens a list: someone unblocked would stay blocked.
        if (updateMask.includes("sharing")) user.sharing = spaceUser.sharing;

        if (spaceUser.name) user.lowercaseName = spaceUser.name.toLowerCase();
        debug(`${this._space.name} : user updated ${spaceUser.spaceUserId}`);
        const subMessage: SubMessage = {
            message: {
                $case: "updateSpaceUserMessage",
                updateSpaceUserMessage: {
                    spaceName: this._space.localName,
                    user: SpaceUser.fromPartial(spaceUser),
                    updateMask,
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
        this._space._localWatchers.forEach((watcherId) => {
            const watcher = this._space._localConnectedUser.get(watcherId);

            if (!watcher) {
                console.error(`Watcher ${watcherId} not found`);
                Sentry.captureException(`Watcher ${watcherId} not found`);
                return;
            }

            this.notifyMe(watcher, subMessage);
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
        const seen = this.asSeenBy(watcher, subMessage);
        if (seen) watcher.getUserData().emitInBatch(seen);
    }

    /**
     * What this watcher is told about the people here: without the room of anyone who does not share it with them, and in
     * the world's own list nothing at all of people who are only a number to them. Undefined when there is nothing to tell.
     */
    private asSeenBy(watcher: Socket, { message }: SubMessage): SubMessage | undefined {
        const { localName: spaceName } = this._space;
        switch (message?.$case) {
            case "initSpaceUsersMessage": {
                const { users } = message.initSpaceUsersMessage;
                const unseen = users.filter((user) => this.seenAs(watcher, user) === "unseen");
                this.unseen.set(watcher, new Set(unseen.map(({ spaceUserId }) => spaceUserId)));
                const told = users
                    .filter((user) => !unseen.includes(user))
                    .map((user) => this.personFor(watcher, user));
                return {
                    message: { $case: "initSpaceUsersMessage", initSpaceUsersMessage: { spaceName, users: told } },
                };
            }
            case "addSpaceUserMessage": {
                const { user } = message.addSpaceUserMessage;
                if (!user) break;
                if (this.seenAs(watcher, user) === "unseen") {
                    this.unseenBy(watcher).add(user.spaceUserId);
                    return undefined;
                }
                this.unseenBy(watcher).delete(user.spaceUserId);
                return this.addedFor(watcher, user);
            }
            case "updateSpaceUserMessage": {
                const { user, updateMask } = message.updateSpaceUserMessage;
                const known = user && this._space.users.get(user.spaceUserId);
                if (!known) break;
                const unseen = this.unseenBy(watcher);
                if (this.seenAs(watcher, known) === "unseen") {
                    if (unseen.has(known.spaceUserId)) return undefined;
                    unseen.add(known.spaceUserId);
                    return {
                        message: {
                            $case: "removeSpaceUserMessage",
                            removeSpaceUserMessage: { spaceName, spaceUserId: known.spaceUserId },
                        },
                    };
                }
                if (unseen.delete(known.spaceUserId)) return this.addedFor(watcher, known);
                // Who may be told their room changed: so may the room be, for this watcher.
                const fields = (updateMask ?? []).flatMap((field) =>
                    field === "sharing" ? ["playUri", "roomName"] : field
                );
                if (!fields.includes("playUri") && !fields.includes("roomName")) break;
                const { playUri, roomName } = this.personFor(watcher, known);
                return {
                    message: {
                        $case: "updateSpaceUserMessage",
                        updateSpaceUserMessage: {
                            spaceName,
                            user: { ...user, playUri, roomName, sharing: undefined },
                            updateMask: fields,
                        },
                    },
                };
            }
            case "removeSpaceUserMessage": {
                if (this.unseenBy(watcher).delete(message.removeSpaceUserMessage.spaceUserId)) return undefined;
            }
        }
        return { message };
    }

    private unseenBy(watcher: Socket): Set<string> {
        let unseen = this.unseen.get(watcher);
        if (!unseen) {
            unseen = new Set();
            this.unseen.set(watcher, unseen);
        }
        return unseen;
    }

    /** In a conversation or in front of a stage, whoever is there is seen: only the room they are in may be left out. */
    private seenAs(watcher: Socket, user: SpaceUser): SeenAs {
        const seen = seenFromOutside(
            { uuid: user.uuid, playUri: user.playUri, sharing: user.sharing },
            watcher.getUserData()
        );
        return seen === "unseen" && this._space.localName !== WORLD_SPACE_NAME ? "online" : seen;
    }

    private personFor(watcher: Socket, user: SpaceUser): SpaceUser {
        const place = this.seenAs(watcher, user) === "placed" ? {} : { playUri: "", roomName: undefined };
        const sharesUniverse = shareAUniverse(user.sharing, watcher.getUserData().sharing) || undefined;
        return { ...user, ...place, sharing: undefined, sharesUniverse };
    }

    private addedFor(watcher: Socket, user: SpaceUser): SubMessage {
        return {
            message: {
                $case: "addSpaceUserMessage",
                addSpaceUserMessage: { spaceName: this._space.localName, user: this.personFor(watcher, user) },
            },
        };
    }

    public showPlacesNowSeen(watcher: Socket) {
        for (const { spaceUserId, sharing, playUri, roomName } of this._space.users.values()) {
            if (sharing === undefined) continue;
            this.notifyMe(watcher, {
                message: {
                    $case: "updateSpaceUserMessage",
                    updateSpaceUserMessage: {
                        spaceName: this._space.localName,
                        user: SpaceUser.fromPartial({ spaceUserId, playUri, roomName }),
                        updateMask: ["playUri", "roomName"],
                    },
                },
            });
        }
    }

    public notifyMeAddUser(watcher: Socket, user: SpaceUserExtended) {
        const subMessage: SubMessage = {
            message: {
                $case: "addSpaceUserMessage",
                addSpaceUserMessage: {
                    spaceName: this._space.localName,
                    user,
                },
            },
        };
        this.notifyMe(watcher, subMessage);
    }

    public async notifyMeInit(watcher: Socket) {
        await this.waitForInit();
        const subMessage: SubMessage = {
            message: {
                $case: "initSpaceUsersMessage",
                initSpaceUsersMessage: {
                    spaceName: this._space.localName,
                    users: Array.from(this._space.users.values()),
                },
            },
        };
        this.notifyMe(watcher, subMessage);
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
            ...message.sender,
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
     * It is used solely for public events: the chat, and what speakers tell everyone. Whoever only looks into the room
     * gets none of them.
     */
    private notifyAllUsers(subMessage: SubMessage, senderId: string) {
        for (const [socket, spaceUser] of this._space._localConnectedUserWithSpaceUser.entries()) {
            if (spaceUser.spaceUserId !== senderId && !onlyListensIn(this._space.localName, socket.getUserData())) {
                socket.getUserData().emitInBatch(subMessage);
            }
        }
    }

    private waitForInit(): Promise<void> {
        return this.initDeferred.promise;
    }
}
