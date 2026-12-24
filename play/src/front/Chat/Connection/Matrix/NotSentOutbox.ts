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
import { EventStatus, EventType, RelationType, RoomEvent } from "matrix-js-sdk";
import type { IEvent, MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import type { Readable } from "svelte/store";
import { writable } from "svelte/store";
import { notSentGeneration, readNotSent, writeNotSent } from "./notSentStorage";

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
    private readonly generation = notSentGeneration();
    /** By transaction id, in the order they were first kept. An entry with no event yet is one still being read back. */
    private readonly records = new Map<string, { event?: MatrixEvent; stored?: Record<string, unknown> }>();
    private readonly owned = new Map<string, OwnedSend>();
    private readonly restoring = new Set<string>();
    private readonly list = writable<readonly NotSentEntry[]>([]);
    readonly entries: Readable<readonly NotSentEntry[]> = { subscribe: this.list.subscribe };
    /** Settled once what the device kept from before is back. */
    readonly ready: Promise<void>;
    /** Set by the chat's room: sends again what else (a deletion, mostly) the SDK read back late from before a reload. */
    onLeftover: (() => void) | undefined;

    private constructor(private readonly room: Room) {
        this.client = room.client;
        keepQueueAfterRefusal(this.client);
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
        return Array.from(this.records.values()).flatMap(({ event }) =>
            event && !this.isFirstTry(event) ? [event.getContent()] : []
        );
    }

    /** Sends a kept message again, as the same event under the same transaction id. Nothing happens while it is on its way. */
    retry(txnId: string): void {
        const event = this.records.get(txnId)?.event;
        if (event?.status !== EventStatus.NOT_SENT) return;
        this.resend(event);
    }

    /** Lets a kept message go, on this device only: nothing is asked of the server. */
    discard(txnId: string): void {
        const event = this.records.get(txnId)?.event;
        if (!event || event.status !== EventStatus.NOT_SENT) return;
        try {
            this.client.cancelPendingEvent(event);
        } catch (error) {
            console.warn("Unable to cancel an unsent message", error);
        }
        this.forget(txnId);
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
            if (event.status === EventStatus.NOT_SENT) {
                // No former status: the SDK has just put it in its list, so it was not this page's send that failed
                this.onNotSent(txnId, event, oldStatus === undefined);
            } else if (this.records.has(txnId)) {
                if (event.status === null || event.status === EventStatus.CANCELLED) this.forget(txnId);
                else this.changed();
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
        this.records.set(txnId, { event });
        this.changed();
    }

    /** In the SDK's own list, which looks after it: it has not been refused. */
    private isFirstTry(event: MatrixEvent): boolean {
        return this.room.hasPendingEvent(event.getId() ?? "");
    }

    private onNotSent(txnId: string, event: MatrixEvent, readBack: boolean): void {
        if (this.restoring.has(txnId)) return;
        if (this.records.has(txnId)) {
            this.unlist(event);
            this.changed();
            return;
        }
        const owned = this.owned.get(txnId);
        if (owned === "keep") {
            this.unlist(event);
        } else if (owned === "drop") {
            this.client.cancelPendingEvent(event);
        } else if (readBack) {
            if (!this.recover(event)) this.onLeftover?.();
        } else if (isMessage(event)) {
            this.keep(txnId, event);
        } else {
            this.client.cancelPendingEvent(event);
        }
    }

    private keep(txnId: string, event: MatrixEvent): void {
        this.records.set(txnId, { event });
        this.unlist(event);
        this.changed();
    }

    /** Out of the SDK's list of pending events, which holds back every later send while one in it is not sent. */
    private unlist(event: MatrixEvent): void {
        const id = event.getId();
        if (id) this.room.removePendingEvent(id);
    }

    private forget(txnId: string): void {
        if (this.records.delete(txnId)) this.changed();
    }

    private changed(): void {
        this.list.set(
            Array.from(this.records, ([txnId, { event }]) =>
                event ? { txnId, event, status: event.status } : undefined
            ).filter((entry) => entry !== undefined)
        );
        this.save();
    }

    /** The same rule as the SDK's own saved copy: in an encrypted chat only the encrypted form is ever written. */
    private save(): void {
        if (this.generation !== notSentGeneration()) return;
        const encryptedRoom = this.room.hasEncryptionStateEvent();
        const kept: object[] = [];
        for (const [txnId, { event, stored }] of this.records) {
            if (!event) {
                if (stored) kept.push(stored);
                continue;
            }
            // Taken by the server, only waiting for its copy to come back: nothing to bring back after a reload
            if (event.status === EventStatus.SENT) continue;
            // The SDK saves its own
            if (this.isFirstTry(event)) continue;
            if (encryptedRoom && event.event.type !== EventType.RoomMessageEncrypted) continue;
            kept.push({ ...event.event, txn_id: txnId });
        }
        writeNotSent(this.userId, this.room.roomId, kept);
    }

    private async restore(): Promise<void> {
        const stored = readNotSent(this.userId, this.room.roomId);
        if (stored.length === 0) return;
        for (const entry of stored) {
            if (typeof entry.txn_id === "string") this.records.set(entry.txn_id, { stored: entry });
        }
        const mapper = this.client.getEventMapper({ toDevice: false, decrypt: false });
        const arrived = new Set(
            this.room
                .getLiveTimeline()
                .getEvents()
                .map((event) => event.getUnsigned().transaction_id)
        );
        for (const [txnId, record] of Array.from(this.records)) {
            if (!record.stored) continue;
            try {
                // The server had it after all, and the chat shows it already
                if (arrived.has(txnId) || this.room.getEventForTxnId(txnId)) {
                    this.records.delete(txnId);
                    continue;
                }
                const event = mapper(record.stored as Partial<IEvent>);
                // One at a time, so they keep the order they were sent in
                // eslint-disable-next-line no-await-in-loop
                await this.client.decryptEventIfNeeded(event).catch((error) => console.warn(error));
                event.setTxnId(txnId);
                event.setStatus(EventStatus.NOT_SENT);
                this.restoring.add(txnId);
                // Known to the SDK again by its transaction id (for Try again and for the server's copy), and out of its list
                this.room.addPendingEvent(event, txnId);
                this.records.set(txnId, { event });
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

/**
 * The SDK sends messages one behind the other, and when one is refused it fails everything queued behind it (in every chat) with
 * that one's error, without a request. Only the refused one is to fail: the queue then goes on, as the scheduler's own
 * documentation says it does.
 */
function keepQueueAfterRefusal(client: MatrixClient): void {
    const scheduler = client.scheduler as unknown as QueueInternals | undefined;
    if (!scheduler || patched.has(scheduler)) return;
    patched.add(scheduler);
    scheduler.clearQueue = (queueName, error) => {
        scheduler.removeNextEvent(queueName)?.defer.reject(error);
        scheduler.processQueue(queueName);
    };
}
