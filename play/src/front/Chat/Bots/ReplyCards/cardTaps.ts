import { get, writable, type Writable } from "svelte/store";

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
