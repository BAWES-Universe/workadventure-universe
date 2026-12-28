import { derived, get, writable } from "svelte/store";
import type { ExpressionSource } from "../Administration/AnalyticsClient";
import { customEmojiName } from "../../common/CustomEmoji";
import { analyticsClient } from "../Administration/AnalyticsClient";
import { localUserStore } from "../Connection/LocalUserStore";
import {
    awaitedUniverseEmojis,
    customEmojiFor,
    emojiIsFromHere,
    favouriteIsHere,
    universeEmojis,
    type UniverseEmojis,
} from "../Components/EmojiPicker/customEmoji";
import type { Emoji } from "./Utils/emojiSchema";
import type { QuickPhrase } from "./Utils/quickPhraseSchema";
import { QUICK_PHRASE_KEYS, QUICK_PHRASE_MAX_LENGTH } from "./Utils/quickPhraseSchema";

function createEmoteMenuStore() {
    const { subscribe, set } = writable(false);

    return {
        subscribe,
        openEmoteMenu() {
            set(true);
        },
        closeEmoteMenu() {
            set(false);
        },
    };
}

const DEFAULT_FAVOURITES: readonly Emoji[] = [
    { emoji: "👍", name: "thumbs up" },
    { emoji: "❤️", name: "red heart" },
    { emoji: "😂", name: "face with tears of joy" },
    { emoji: "👏", name: "clapping hands" },
    { emoji: "😍", name: "smiling face with heart-eyes" },
    { emoji: "🙏", name: "folded hands" },
];
/** Slots count from 1. */
const defaultFavourite = (slot: number): Emoji => ({ ...DEFAULT_FAVOURITES[slot - 1] });

/** What fills a slot whose emoji is gone: its usual one, or another usual one where the row already has that. */
function replacement(slot: number, favourites: Map<number, Emoji>): Emoji {
    const taken = new Set(Array.from(favourites.values(), (favourite) => favourite.emoji));
    const usual = defaultFavourite(slot);
    const other = DEFAULT_FAVOURITES.find((favourite) => !taken.has(favourite.emoji));
    return !taken.has(usual.emoji) || !other ? usual : { ...other };
}

function createEmoteDataStore() {
    const { subscribe, set, update } = writable(new Map<number, Emoji>());

    //check if favorite emoji already define
    const mapStored = localUserStore.getEmojiFavorite();
    set(mapStored ?? new Map(DEFAULT_FAVOURITES.map((_, index) => [index + 1, defaultFavourite(index + 1)])));

    return {
        subscribe,
        pushNewEmoji(picked: Emoji) {
            // A universe's own emoji is kept as the one chosen, not only as its name
            const own = customEmojiFor(picked.emoji);
            const universeId = get(universeEmojis)?.universeId;
            const emoji: Emoji = { emoji: picked.emoji, name: picked.name };
            if (own && universeId) emoji.origin = { id: own.id, universeId };
            update((emojis: Map<number, Emoji>) => {
                emojis.set(get(emoteMenuSubCurrentEmojiSelectedStore), emoji);
                return emojis;
            });
        },
        /** A universe's own emoji that it no longer has, removed or replaced, leaves the favourites for good. */
        dropRemoved(universe: UniverseEmojis) {
            update((emojis: Map<number, Emoji>) => {
                for (const [slot, { origin }] of emojis) {
                    if (origin?.universeId === universe.universeId && !emojiIsFromHere(origin, universe)) {
                        emojis.set(slot, replacement(slot, emojis));
                    }
                }
                return emojis;
            });
        },
    };
}

function createEmoteMenuSubCurrentEmojiSelectedStore() {
    const { subscribe, set } = writable<number>(1);
    return {
        set,
        subscribe,
        select(selected: number) {
            set(selected);
        },
    };
}

export const emoteStore = writable<Emoji | null>(null);
/** The last emote played and where it came from, so the Express button can echo shortcut plays. */
export const emotePlayedStore = writable<{ emoji: string; source: ExpressionSource; at: number } | undefined>(
    undefined
);
export const emoteMenuSubCurrentEmojiSelectedStore = createEmoteMenuSubCurrentEmojiSelectedStore();
export const emoteMenuStore = createEmoteMenuStore();
export const emoteDataStore = createEmoteDataStore();

/**
 * The favourites as the Express button and tray show them. Where a slot holds another universe's own emoji, or one that
 * cannot be told apart yet, its usual emoji stands in. The choice itself is kept, for its own universe.
 */
export const shownEmoteStore = derived([emoteDataStore, universeEmojis], ([$favourites, $universe]) => {
    const shown = new Map($favourites);
    for (const [slot, favourite] of shown) {
        if (!favouriteIsHere(favourite, $universe)) shown.set(slot, replacement(slot, shown));
    }
    return shown;
});

// This is a singleton, so we don't need to unsubscribe.
// eslint-disable-next-line svelte/no-ignored-unsubscribe
universeEmojis.subscribe((universe) => {
    if (universe) emoteDataStore.dropRemoved(universe);
});

//subscribe to update localstorage favorite emoji
// This is a singleton, so we don't need to unsubscribe.
// eslint-disable-next-line svelte/no-ignored-unsubscribe
emoteDataStore.subscribe((map: Map<number, Emoji>) => {
    localUserStore.setEmojiFavorite(map);
});

export type EmoteIndex = 1 | 2 | 3 | 4 | 5 | 6;

export const isEmoteIndex = (value: number): value is EmoteIndex => {
    return value >= 1 && value <= 6;
};

/** A favourite that waited longer than this for the list is dropped: it would play long after it was pressed. */
const LATE_EMOTE_MS = 3_000;
let presses = 0;

export const displayEmote = (emoteIndex: EmoteIndex, source: ExpressionSource) => {
    const emoji: Emoji | null | undefined = get(emoteDataStore).get(emoteIndex);
    if (!emoji) return;
    const press = ++presses;
    const custom = customEmojiName(emoji.emoji) !== undefined;
    const shownAsItself = favouriteIsHere(emoji, get(universeEmojis));
    const send = () => {
        const here = favouriteIsHere(emoji, get(universeEmojis));
        // Removed or replaced since it was pressed: nothing goes, as it is not the one that was chosen
        if (!here && shownAsItself) return;
        // What the slot showed is what goes
        const sent = here ? emoji : get(shownEmoteStore).get(emoteIndex);
        if (!sent) return;
        // A universe's own emoji is its people's words: only that one was used is counted
        const own = customEmojiName(sent.emoji) !== undefined;
        analyticsClient.launchEmote(own ? { emoji: "custom", name: "custom" } : sent, source);
        emoteStore.set(sent);
        emotePlayedStore.set({ emoji: sent.emoji, source, at: Date.now() });
    };
    // Someone may have removed or replaced a universe's own emoji since an old list was read: it is asked for first
    const list = custom ? awaitedUniverseEmojis() : undefined;
    if (!list) {
        send();
        return;
    }
    const pressedAt = Date.now();
    list.then(() => {
        if (press === presses && Date.now() - pressedAt < LATE_EMOTE_MS) send();
    }).catch((error) => console.warn(error));
};

const defaultQuickPhrases = (): QuickPhrase[] => QUICK_PHRASE_KEYS.map((key) => ({ key }));

function createQuickPhrasesStore() {
    const { subscribe, update } = writable<QuickPhrase[]>(localUserStore.getQuickPhrases() ?? defaultQuickPhrases());

    return {
        subscribe,
        /** Replaces a phrase with custom text. Empty text restores the translated default. */
        setPhrase(index: number, text: string) {
            if (index < 0 || index >= QUICK_PHRASE_KEYS.length) return;
            const trimmed = text.trim().slice(0, QUICK_PHRASE_MAX_LENGTH);
            update((phrases) => {
                const next = [...phrases];
                next[index] = trimmed === "" ? { key: QUICK_PHRASE_KEYS[index] } : { text: trimmed };
                return next;
            });
        },
    };
}

/** The four quick phrases of the Express tray. Shared across tabs like favourite emotes. */
export const quickPhrasesStore = createQuickPhrasesStore();

// This is a singleton, so we don't need to unsubscribe.
// eslint-disable-next-line svelte/no-ignored-unsubscribe
quickPhrasesStore.subscribe((phrases) => {
    localUserStore.setQuickPhrases(phrases);
});
