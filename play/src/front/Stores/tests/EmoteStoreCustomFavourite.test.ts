import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";

const kept = vi.hoisted(() => ({ favourites: new Map<number, unknown>() }));
vi.mock("../../Administration/AnalyticsClient", () => ({ analyticsClient: { launchEmote: vi.fn() } }));
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: {
        getEmojiFavorite: () => new Map([[1, { emoji: ":karak:", name: "karak" }]]),
        setEmojiFavorite: (value: Map<number, unknown>) => (kept.favourites = new Map(value)),
        getQuickPhrases: () => null,
        setQuickPhrases: () => {},
    },
}));

import { universeEmojis } from "../../Components/EmojiPicker/customEmoji";
import { displayEmote, emoteDataStore, emoteStore } from "../EmoteStore";
import { isEmoji } from "../Utils/emojiSchema";

function universe(universeId: string, id: string) {
    const karak = { id, name: "karak", url: `blob:${id}`, animated: false, addedByName: null, canRemove: false };
    return { universeId, universeName: universeId, canAdd: false, emojis: [karak] };
}

/** What the keyboard shortcut of the first slot sends. */
function press(): string | undefined {
    emoteStore.set(null);
    displayEmote(1, "keyboard");
    return get(emoteStore)?.emoji;
}

describe("a favourite that is a universe's own emoji", () => {
    beforeEach(() => {
        universeEmojis.set(universe("u1", "k1"));
        emoteDataStore.pushNewEmoji({ emoji: ":karak:", name: "karak" });
    });

    it("keeps which one was chosen, through being saved and read again", () => {
        const saved = isEmoji.parse(JSON.parse(JSON.stringify(kept.favourites.get(1))));
        expect(saved.origin).toEqual({ id: "k1", universeId: "u1" });
        expect(press()).toBe(":karak:");
    });

    it("is not sent in another universe that has its own emoji of that name", () => {
        universeEmojis.set(universe("u2", "k2"));
        expect(press()).toBeUndefined();
        universeEmojis.set(universe("u1", "k1"));
        expect(press()).toBe(":karak:");
    });

    it("is not sent once removed, also when another is added under its name", () => {
        universeEmojis.set({ universeId: "u1", universeName: "u1", canAdd: false, emojis: [] });
        expect(press()).toBeUndefined();
        universeEmojis.set(universe("u1", "k3"));
        expect(press()).toBeUndefined();
    });

    it("is not sent when which one it was is not known", () => {
        universeEmojis.set(undefined);
        emoteDataStore.pushNewEmoji({ emoji: ":karak:", name: "karak" });
        universeEmojis.set(universe("u1", "k1"));
        expect(press()).toBeUndefined();
    });

    it("leaves a standard favourite as it was", () => {
        emoteDataStore.pushNewEmoji({ emoji: "👍", name: "thumbs up" });
        expect(kept.favourites.get(1)).toEqual({ emoji: "👍", name: "thumbs up" });
        universeEmojis.set(undefined);
        expect(press()).toBe("👍");
    });
});
