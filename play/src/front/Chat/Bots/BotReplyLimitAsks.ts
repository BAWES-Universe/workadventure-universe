import { writable } from "svelte/store";

/**
 * The reply limit cards whose "Ask <bot>'s maker" this person already tapped, by bot and window, so the button stays
 * "Asked" when the card is drawn again (a newer card, the chat reopened). In memory only: Orbit counts an ask once per
 * person and window anyway.
 */
function createAskedStore() {
    const { subscribe, update } = writable(new Set<string>());
    return {
        subscribe,
        add(key: string) {
            update((asked) => new Set(asked).add(key));
        },
    };
}

export const askedBotMakers = createAskedStore();

/**
 * When this person tapped "Ask for more" on a limit card, by bot and window, so a card drawn again still says so. In
 * memory only: Orbit keeps one open ask a person, and asking again answers with the first one's time.
 */
function createAskedForMoreStore() {
    const { subscribe, update } = writable(new Map<string, string>());
    return {
        subscribe,
        add(key: string, askedAt: string) {
            update((asked) => new Map(asked).set(key, askedAt));
        },
        remove(key: string) {
            update((asked) => {
                const rest = new Map(asked);
                rest.delete(key);
                return rest;
            });
        },
    };
}

export const askedForMoreReplies = createAskedForMoreStore();

/** The cards whose "Go on" moved the Brick to the person's own key, with that key's name. */
function createSwitchedStore() {
    const { subscribe, update } = writable(new Map<string, string>());
    return {
        subscribe,
        add(key: string, keyName: string) {
            update((switched) => new Map(switched).set(key, keyName));
        },
    };
}

export const switchedToOwnKey = createSwitchedStore();
