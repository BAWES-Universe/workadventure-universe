/**
 * The messages of this person that the chat server did not take, per chat.
 *
 * Pending events are detached (see `MatrixChatConnection`), so a refused message never reaches the timeline: the SDK keeps it in a
 * hidden list, and while one stands there it marks every later send "not sent" without a request. The outbox takes each refused
 * event out of that list the moment the SDK says so. A message is kept here, where the chat draws it with Try again and Delete,
 * and on the device so it is still there after a reload; anything else (an edit, a reaction, a deletion, a signal to a bot) is
 * cancelled, and its sender's own code tells the person.
 *
 * A kept event is not cancelled: it stays NOT_SENT and known by its transaction id, so `resendEvent` sends the same event again
 * (never a double when only the answer was lost) and the server's copy still replaces it when it turns out to have arrived.
 *
 * A message that is only slow to go (the SDK tries again by itself for about half a minute when the server is in trouble) is shown too,
 * faded, once it has waited `SLOW_SEND_MS`: until it goes, or becomes "Not sent".
 *
 * There is one outbox for each SDK room, however many times the chat's own room object is made for it.
 */
import { CALL_SPOKEN_KEY } from "@workadventure/shared-utils/src/Space/callSpaceName";
import { EventStatus, EventType, MatrixError, RelationType, RoomEvent } from "matrix-js-sdk";
import type { IEvent, MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import type { Readable } from "svelte/store";
import { writable } from "svelte/store";
import {
    endNotSent,
    forgetOldOver,
    hasNotSent,
    isNotSentOver,
    keepSpareRoom,
    notSentGeneration,
    onNotSentElsewhere,
    readNotSent,
    removeNotSent,
    removeSavedBySdk,
    sayUnsaid,
    writeNotSent,
} from "./notSentStorage";

export interface NotSentEntry {
    txnId: string;
    event: MatrixEvent;
    /** NOT_SENT: it waits for the person. Anything else: it is on its way. */
    status: EventStatus | null;
}

/**
 * How a send that answers for its own failure is let go when it is refused: "drop" cancels its event, "keep" leaves the event
 * to be sent again by that code (a forward).
 */
export type OwnedSend = "drop" | "keep";

/** How long a message may be on its way before it is shown as such. A normal send is over sooner and is never drawn twice. */
export const SLOW_SEND_MS = 2_000;

const outboxes = new WeakMap<Room, NotSentOutbox>();

const signedInSince = new WeakMap<MatrixClient, string>();

/**
 * The sign-in a client belongs to, as of the first time this is asked (when it connects): a chat it opens after a sign-out in another
 * tab is not taken for one of a new sign-in.
 */
export function signInOf(client: MatrixClient): string {
    const known = signedInSince.get(client);
    if (known !== undefined) return known;
    const generation = notSentGeneration();
    signedInSince.set(client, generation);
    watchSdkSaves(client, generation);
    return generation;
}

/**
 * The SDK in this page saves its whole list of what is on its way each time it changes. What another tab deleted is left out of it,
 * and once signed out, here or in another tab, nothing more is saved: the copy may be the next person's by then.
 */
function watchSdkSaves(client: MatrixClient, generation: string): void {
    const store = client.store as Partial<MatrixClient["store"]> | undefined;
    const save = store?.setPendingEvents?.bind(store);
    if (!store || !save) return;
    store.setPendingEvents = async (roomId, events) => {
        if (generation !== notSentGeneration()) return;
        const room = client.getRoom(roomId);
        const outbox = room ? outboxes.get(room) : undefined;
        await save(roomId, outbox?.withoutOver(events) ?? events);
        sayUnsaid();
        // From here on another tab can find it and delete it
        if (events.length > 0) keepSpareRoom();
        // Signed out at that very moment
        if (generation !== notSentGeneration()) removeSavedBySdk(roomId);
    };
}

export class NotSentOutbox {
    static of(room: Room): NotSentOutbox {
        let outbox = outboxes.get(room);
        if (!outbox) {
            outbox = new NotSentOutbox(room);
            outboxes.set(room, outbox);
        }
        return outbox;
    }

    private readonly client: MatrixClient;
    private readonly generation: string;
    /** By transaction id, in the order they were first kept. */
    private readonly records = new Map<string, MatrixEvent>();
    private readonly owned = new Map<string, OwnedSend>();
    private readonly restoring = new Set<string>();
    /** Which of them this page wrote to the device or read back from it. */
    private readonly stored = new Set<string>();
    private readonly list = writable<readonly NotSentEntry[]>([]);
    readonly entries: Readable<readonly NotSentEntry[]> = { subscribe: this.list.subscribe };
    /** Settled once what the device kept from before is back. */
    readonly ready: Promise<void>;
    /** Set by the chat's room: sends again what else (a deletion, mostly) the SDK read back late from before a reload. */
    onLeftover: (() => void) | undefined;

    private constructor(private readonly room: Room) {
        this.client = room.client;
        this.generation = signInOf(this.client);
        keepQueueAfterRefusal(this.client);
        keepSpokenBetweenTwo(this.client);
        room.on(RoomEvent.LocalEchoUpdated, this.onLocalEcho);
        this.ready = this.restore().catch((error) => console.warn("Unable to read back the unsent messages", error));
    }

    private get userId(): string {
        return this.client.getUserId() ?? "";
    }

    /** Said BEFORE a send whose failure the caller tells the person itself: it is never kept here. */
    own(txnId: string, how: OwnedSend): void {
        this.owned.set(txnId, how);
    }

    /** The contents of the messages that were not sent. */
    contents(): Record<string, unknown>[] {
        return Array.from(this.records.values())
            .filter((event) => !this.isFirstTry(event))
            .map((event) => event.getContent());
    }

    /** Sends a kept message again, as the same event under the same transaction id. Nothing happens while it is on its way. */
    retry(txnId: string): void {
        const event = this.records.get(txnId);
        if (event?.status !== EventStatus.NOT_SENT) return;
        if (this.isOver(txnId)) this.discard(txnId);
        else this.resend(event);
    }

    /** Lets go what another tab deleted or saw go, now and whenever one does. Returns how to stop. */
    followOtherTabs(): () => void {
        const letGo = (takenAway?: string) => {
            this.clearAfterSignOut();
            // Said again here: a tab still on an earlier version only takes the message away
            if (takenAway !== undefined) this.end(takenAway);
            // One on its way is left to its outcome
            for (const txnId of Array.from(this.records.keys())) if (this.isOver(txnId)) this.discard(txnId);
        };
        letGo();
        return onNotSentElsewhere(this.userId, this.room.roomId, letGo);
    }

    /** Another tab deleted it or saw it go. A sign-out empties the device too, and says nothing of the kind. */
    private isOver(txnId: string): boolean {
        if (this.generation !== notSentGeneration()) return false;
        if (isNotSentOver(this.userId, this.room.roomId, txnId)) return true;
        // Said so long ago that it is forgotten
        return this.stored.has(txnId) && !hasNotSent(this.userId, this.room.roomId, txnId);
    }

    /** What the SDK is about to save of this chat, without what another tab deleted or saw go. */
    withoutOver(events: Partial<IEvent>[]): Partial<IEvent>[] {
        return events.filter((event) => !event.txn_id || !this.isOver(event.txn_id));
    }

    /** Signed out here or in another tab: what this one wrote at that very moment goes too. */
    private clearAfterSignOut(): void {
        if (this.generation === notSentGeneration()) return;
        for (const txnId of this.stored) removeNotSent(this.userId, this.room.roomId, txnId);
    }

    /** Lets a kept message go, on this device only: nothing is asked of the server. */
    discard(txnId: string): void {
        const event = this.records.get(txnId);
        if (!event || event.status !== EventStatus.NOT_SENT) return;
        try {
            this.client.cancelPendingEvent(event);
        } catch (error) {
            console.warn("Unable to cancel an unsent message", error);
        }
        this.forget(txnId);
    }

    /**
     * Lets go what the SDK read back that is not mine (it saves what is on its way by chat, not by person), or that another tab
     * deleted or saw go.
     */
    dropStray(event: MatrixEvent): boolean {
        const txnId = event.getTxnId();
        if (event.getSender() === this.userId && !(txnId && this.isOver(txnId))) return false;
        this.client.cancelPendingEvent(event);
        return true;
    }

    /** A message the page was closed on before it went (the SDK read it back): sent again, and kept here if that fails. */
    recover(event: MatrixEvent): boolean {
        const txnId = event.getTxnId();
        if (!txnId || !isMessage(event)) return false;
        this.keep(txnId, event);
        this.resend(event);
        return true;
    }

    /** An event of the chat read from the server: one of ours that carries a kept transaction id did arrive. */
    seen(event: MatrixEvent): void {
        const txnId: unknown = event.getUnsigned?.()?.transaction_id;
        if (typeof txnId !== "string" || event.getSender() !== this.userId || event.status) return;
        if (this.records.has(txnId)) this.forget(txnId);
    }

    private resend(event: MatrixEvent): void {
        try {
            // Refused again, the listener keeps it as before
            this.client.resendEvent(event, this.room).catch((error) => console.warn("Unable to send again", error));
        } catch (error) {
            console.warn("Unable to send again", error);
        }
    }

    private readonly onLocalEcho = (event: MatrixEvent, _room: unknown, _oldId?: string, oldStatus?: unknown) => {
        // An error here would surface inside the SDK's own send
        try {
            const txnId = event.getTxnId();
            if (!txnId) return;
            if (event.status === null || event.status === EventStatus.SENT) this.owned.delete(txnId);
            if (event.status === EventStatus.NOT_SENT) {
                // No former status: the SDK has just put it in its list, so it was not this page's send that failed
                this.onNotSent(txnId, event, oldStatus === undefined);
            } else if (this.records.has(txnId)) {
                if (event.status === null || event.status === EventStatus.CANCELLED) this.forget(txnId);
                else {
                    // Taken, only waiting for its copy to come back: nothing to bring back after a reload
                    if (event.status === EventStatus.SENT) this.end(txnId);
                    this.changed();
                }
            } else if (oldStatus === undefined && isMessage(event) && !this.owned.has(txnId)) {
                setTimeout(() => this.showIfSlow(txnId, event), SLOW_SEND_MS);
            }
        } catch (error) {
            console.warn("Unable to look after an unsent message", error);
        }
    };

    /** Still on its way after a while: shown, so the person does not take it for lost. */
    private showIfSlow(txnId: string, event: MatrixEvent): void {
        if (this.records.has(txnId) || !this.isFirstTry(event)) return;
        this.records.set(txnId, event);
        this.changed();
    }

    /** In the SDK's own list, which looks after it: it has not been refused. */
    private isFirstTry(event: MatrixEvent): boolean {
        return this.room.hasPendingEvent(event.getId() ?? "");
    }

    private onNotSent(txnId: string, event: MatrixEvent, readBack: boolean): void {
        if (this.restoring.has(txnId)) return;
        if (this.records.has(txnId)) {
            // Deleted in another tab while this one tried again
            if (this.isOver(txnId)) {
                this.discard(txnId);
                return;
            }
            // Kept before, or shown as slow until now
            this.save(txnId, event);
            this.unlist(event);
            this.changed();
            return;
        }
        const owned = this.owned.get(txnId);
        if (owned === "keep") {
            this.unlist(event);
        } else if (owned === "drop" || this.isOver(txnId)) {
            this.client.cancelPendingEvent(event);
        } else if (readBack) {
            if (!this.dropStray(event) && !this.recover(event)) this.onLeftover?.();
        } else if (isMessage(event)) {
            this.keep(txnId, event);
        } else {
            this.client.cancelPendingEvent(event);
        }
    }

    private keep(txnId: string, event: MatrixEvent): void {
        this.records.set(txnId, event);
        this.save(txnId, event);
        this.unlist(event);
        this.changed();
    }

    /** Out of the SDK's list of pending events, which holds back every later send while one in it is not sent. */
    private unlist(event: MatrixEvent): void {
        const id = event.getId();
        if (id) this.room.removePendingEvent(id);
    }

    private end(txnId: string): void {
        endNotSent(this.userId, this.room.roomId, txnId, this.generation);
    }

    private forget(txnId: string): void {
        this.end(txnId);
        if (this.records.delete(txnId)) this.changed();
    }

    private changed(): void {
        this.list.set(Array.from(this.records, ([txnId, event]) => ({ txnId, event, status: event.status })));
    }

    /**
     * Written once, however often it is refused: writing it again could bring back what another tab has just deleted.
     * The same rule as the SDK's own saved copy: in an encrypted chat only the encrypted form.
     */
    private save(txnId: string, event: MatrixEvent): void {
        if (this.stored.has(txnId)) return;
        if (this.room.hasEncryptionStateEvent() && event.event.type !== EventType.RoomMessageEncrypted) return;
        const saved = { ...event.event, txn_id: txnId };
        if (writeNotSent(this.userId, this.room.roomId, txnId, saved, this.generation)) this.stored.add(txnId);
    }

    private async restore(): Promise<void> {
        const stored = readNotSent(this.userId, this.room.roomId);
        // Only now: until here it can still tell that one of these is over
        forgetOldOver(this.userId, this.room.roomId);
        if (stored.length === 0) return;
        const mapper = this.client.getEventMapper({ toDevice: false, decrypt: false });
        const arrived = new Set(
            this.room
                .getLiveTimeline()
                .getEvents()
                .map((event) => event.getUnsigned().transaction_id)
        );
        for (const [txnId, saved] of stored) {
            try {
                // The server had it after all, and the chat shows it already
                if (arrived.has(txnId)) {
                    this.end(txnId);
                    continue;
                }
                if (this.room.getEventForTxnId(txnId)) continue;
                this.stored.add(txnId);
                const event = mapper(saved as Partial<IEvent>);
                // One at a time, so they keep the order they were sent in
                // eslint-disable-next-line no-await-in-loop
                await this.client.decryptEventIfNeeded(event).catch((error) => console.warn(error));
                // Deleted in another tab meanwhile, or the chat got it
                if (this.isOver(txnId) || this.room.getEventForTxnId(txnId)) continue;
                event.setTxnId(txnId);
                event.setStatus(EventStatus.NOT_SENT);
                this.restoring.add(txnId);
                // Known to the SDK again by its transaction id (for Try again and for the server's copy), and out of its list
                this.room.addPendingEvent(event, txnId);
                this.records.set(txnId, event);
                this.unlist(event);
            } catch (error) {
                console.warn("Unable to read back an unsent message", error);
            } finally {
                this.restoring.delete(txnId);
            }
        }
        this.changed();
    }
}

/** Nobody but the person and one other, joined or invited. */
export function isChatOfTwo(room: Room): boolean {
    return room.getJoinedMemberCount() + room.getInvitedMemberCount() === 2;
}

/** What the person wrote or attached: the only thing kept when refused. An edit is not: its editor still holds the words. */
function isMessage(event: MatrixEvent): boolean {
    return event.getType() === EventType.RoomMessage && event.getRelation()?.rel_type !== RelationType.Replace;
}

interface QueueInternals {
    clearQueue(queueName: string, error: unknown): void;
    removeNextEvent(queueName: string): { defer: { reject(error: unknown): void } } | undefined;
    processQueue(queueName: string): void;
}

const patched = new WeakSet<object>();
const guarded = new WeakSet<object>();

/**
 * Words said in a call go only into the chat of the two of them. Asked at each request, so it also holds for the SDK's own
 * retries, a message queued behind a slow one, and one sent again later. Refused here, it shows as "Not sent".
 */
function keepSpokenBetweenTwo(client: MatrixClient): void {
    const scheduler = client.scheduler as unknown as { procFn?: (event: MatrixEvent) => Promise<unknown> } | undefined;
    if (!scheduler || guarded.has(scheduler)) return;
    const send = scheduler.procFn;
    if (typeof send !== "function") return;
    guarded.add(scheduler);
    scheduler.procFn = (event) => {
        const room = client.getRoom(event.getRoomId());
        if (event.getContent()[CALL_SPOKEN_KEY] && !(room && isChatOfTwo(room))) {
            // As a refusal by the server, which the SDK does not try again
            return Promise.reject(new MatrixError({ errcode: "M_FORBIDDEN" }, 403));
        }
        return send(event);
    };
}

/**
 * The SDK sends messages one behind the other, and when one is refused it fails everything queued behind it (in every chat) with
 * that one's error, without a request. Only the refused one is to fail: the queue then goes on, as the scheduler's own
 * documentation says it does. An SDK that no longer has these methods is left as it is: what was queued then shows as "Not sent"
 * too, and the test with two sends in flight fails.
 */
function keepQueueAfterRefusal(client: MatrixClient): void {
    const scheduler = client.scheduler as unknown as QueueInternals | undefined;
    if (!scheduler || patched.has(scheduler)) return;
    const { clearQueue, removeNextEvent, processQueue } = scheduler as Partial<QueueInternals>;
    if ([clearQueue, removeNextEvent, processQueue].some((method) => typeof method !== "function")) return;
    patched.add(scheduler);
    scheduler.clearQueue = (queueName, error) => {
        scheduler.removeNextEvent(queueName)?.defer.reject(error);
        scheduler.processQueue(queueName);
    };
}
