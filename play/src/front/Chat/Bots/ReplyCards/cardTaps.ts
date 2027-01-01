import { get, writable, type Writable } from "svelte/store";
import type { ReplyCardsActions } from "./replyCardsContext";

/** What a card's buttons are doing: what is on its way now, what was sent, and what could not be. */
export type CardTaps = { pending?: string; sent: ReadonlySet<string>; failed?: string };

/** The taps of every card of ONE message, by the card's place in the reply. It lives with the message, so showing the reply as text and back keeps them. */
export type MessageCardTaps = Writable<Record<number, CardTaps>>;

export const noTaps: CardTaps = { sent: new Set() };

export function messageCardTaps(): MessageCardTaps {
    return writable<Record<number, CardTaps>>({});
}

export function tapsOf(all: Record<number, CardTaps>, card: number): CardTaps {
    return all[card] ?? noTaps;
}

/** Change one card's taps from what they are NOW (an answer that comes late builds on what happened meanwhile). */
export function changeTaps(store: MessageCardTaps, card: number, change: (now: CardTaps) => CardTaps): void {
    store.update((all) => ({ ...all, [card]: change(tapsOf(all, card)) }));
}

export function currentTaps(store: MessageCardTaps, card: number): CardTaps {
    return tapsOf(get(store), card);
}

/** What a card knows about where it is drawn, for a tap that sends words. */
export interface CardTapContext {
    taps: MessageCardTaps;
    cardIndex: number;
    actions: ReplyCardsActions | undefined;
    /** The account the card was drawn for: it acts for no other. */
    drawnFor: string | null;
    /** The message was edited or deleted: its buttons no longer act. */
    stale: boolean;
    messageId: string | undefined;
}

/**
 * Sends a tap's words once, and keeps what became of it under `key`. A second tap while one is on its way, a tap on what was already sent, a
 * card of an edited message, or a chat that is no longer this account's: nothing is sent.
 */
export async function sendCardTap(
    context: CardTapContext,
    key: string,
    words: string,
    pick: { item?: number; compare?: true }
): Promise<void> {
    const { taps, cardIndex, actions, drawnFor, stale, messageId } = context;
    const now = currentTaps(taps, cardIndex);
    if (now.pending !== undefined || !actions || stale || now.sent.has(key)) return;
    if (!actions.usable() || actions.accountId() !== drawnFor) {
        changeTaps(taps, cardIndex, (before) => ({ ...before, failed: key }));
        return;
    }
    changeTaps(taps, cardIndex, (before) => ({ ...before, pending: key, failed: undefined }));
    try {
        await actions.send(words, messageId ? { event: messageId, card: cardIndex, ...pick } : undefined);
        changeTaps(taps, cardIndex, (before) => ({ ...before, sent: new Set(before.sent).add(key) }));
    } catch (error) {
        console.warn("A card's choice could not be sent", error instanceof Error ? error.name : "error");
        changeTaps(taps, cardIndex, (before) => ({ ...before, failed: key }));
    } finally {
        // Only this tap ever set `pending` (a second tap returned at the top)
        changeTaps(taps, cardIndex, (before) => ({ ...before, pending: undefined }));
    }
}

/** The line under a button: what is being sent, what went, or what could not. Its inputs are passed in so the card redraws when they change. */
export function tapLine(
    key: string,
    sending: string | undefined,
    done: ReadonlySet<string>,
    notSent: string | undefined,
    words: { sending: () => string; sent: () => string; failed: () => string }
): string {
    if (sending === key) return words.sending();
    if (done.has(key)) return words.sent();
    return notSent === key ? words.failed() : "";
}
