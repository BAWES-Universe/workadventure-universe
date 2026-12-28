import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as LocalUserStoreModule from "../../Connection/LocalUserStore";

const kept = vi.hoisted(() => ({ favourites: new Map<number, unknown>() }));
vi.mock("../../Enum/EnvironmentVariable", () => ({ DEBUG_MODE: false, MAX_USERNAME_LENGTH: 10 }));
vi.mock("../../Administration/AnalyticsClient", () => ({ analyticsClient: { launchEmote: vi.fn() } }));
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: {
        getEmojiFavorite: () => new Map([[1, { emoji: ":karak:", name: "karak" }]]),
        setEmojiFavorite: (value: Map<number, unknown>) => (kept.favourites = new Map(value)),
        getQuickPhrases: () => null,
        setQuickPhrases: () => {},
    },
}));

import { enterRoomForEmojis, universeEmojis } from "../../Components/EmojiPicker/customEmoji";
import { displayEmote, emoteDataStore, emoteMenuSubCurrentEmojiSelectedStore, emoteStore } from "../EmoteStore";
import { isEmoji } from "../Utils/emojiSchema";

function universe(universeId: string, id: string) {
    const karak = { id, name: "karak", url: `blob:${id}`, animated: false, addedByName: null, canRemove: false };
    return { universeId, universeName: universeId, canAdd: false, emojis: [karak] };
}

const pause = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
    });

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

    it("gives way to the slot's usual emoji in another universe, and stays chosen", () => {
        universeEmojis.set(universe("u2", "k2"));
        expect(press()).toBe("👍");
        universeEmojis.set(universe("u1", "k1"));
        expect(press()).toBe(":karak:");
    });

    it("leaves the favourites for good once removed, also when another is added under its name", () => {
        universeEmojis.set({ universeId: "u1", universeName: "u1", canAdd: false, emojis: [] });
        expect(kept.favourites.get(1)).toEqual({ emoji: "👍", name: "thumbs up" });
        universeEmojis.set(universe("u1", "k3"));
        expect(press()).toBe("👍");
    });

    it("gives its slot to a usual emoji the row does not have yet", () => {
        emoteMenuSubCurrentEmojiSelectedStore.select(2);
        emoteDataStore.pushNewEmoji({ emoji: "👍", name: "thumbs up" });
        emoteMenuSubCurrentEmojiSelectedStore.select(1);
        universeEmojis.set({ universeId: "u1", universeName: "u1", canAdd: false, emojis: [] });
        expect(kept.favourites.get(1)).toEqual({ emoji: "❤️", name: "red heart" });
    });

    it("gives way to the usual emoji when which one it was is not known", () => {
        universeEmojis.set(undefined);
        emoteDataStore.pushNewEmoji({ emoji: ":karak:", name: "karak" });
        universeEmojis.set(universe("u1", "k1"));
        // The second slot already holds 👍
        expect(press()).toBe("❤️");
    });

    it("waits for a current list before an old one lets it through", async () => {
        const realNow = Date.now.bind(Date);
        let minutes = 0;
        const now = vi.spyOn(Date, "now").mockImplementation(() => realNow() + minutes * 60_000);
        let id = "k1";
        // While held, the list's answer waits until it is let go
        let held = false;
        let release = () => {};
        const fetch = vi.fn(async () => {
            const body = JSON.stringify(universe("u1", id));
            if (held) {
                await new Promise<void>((resolve) => {
                    release = resolve;
                });
            }
            return new Response(body);
        });
        vi.stubGlobal("fetch", fetch);
        enterRoomForEmojis("http://play.test/_/global/a", { address: "http://play.test/", token: () => null });
        await vi.waitFor(() => expect(get(universeEmojis)?.emojis[0].id).toBe("k1"));
        emoteDataStore.pushNewEmoji({ emoji: ":karak:", name: "karak" });

        // Nothing changed: it goes once the list has answered
        minutes = 1;
        expect(press()).toBeUndefined();
        await vi.waitFor(() => expect(get(emoteStore)?.emoji).toBe(":karak:"));

        // Another emoji picked since, on a second slot, is the one that stands
        emoteMenuSubCurrentEmojiSelectedStore.select(2);
        emoteDataStore.pushNewEmoji({ emoji: "👍", name: "thumbs up" });
        emoteMenuSubCurrentEmojiSelectedStore.select(1);
        minutes = 2;
        expect(press()).toBeUndefined();
        displayEmote(2, "keyboard");
        await pause();
        expect(get(emoteStore)?.emoji).toBe("👍");

        // An answer that comes too late is not played after all that time
        held = true;
        minutes = 3;
        expect(press()).toBeUndefined();
        minutes = 4;
        release();
        await pause();
        expect(get(emoteStore)).toBeNull();

        // Removed and added again by someone else: the first press does not send it
        held = false;
        id = "k2";
        minutes = 5;
        expect(press()).toBeUndefined();
        await vi.waitFor(() => expect(get(universeEmojis)?.emojis[0].id).toBe("k2"));
        await pause();
        expect(get(emoteStore)).toBeNull();
        // The second slot already holds 👍, so this one takes another usual emoji
        expect(kept.favourites.get(1)).toEqual({ emoji: "❤️", name: "red heart" });
        now.mockRestore();
        vi.unstubAllGlobals();
    });

    it("leaves a standard favourite as it was", () => {
        emoteDataStore.pushNewEmoji({ emoji: "👍", name: "thumbs up" });
        expect(kept.favourites.get(1)).toEqual({ emoji: "👍", name: "thumbs up" });
        universeEmojis.set(undefined);
        expect(press()).toBe("👍");
    });
});

describe("the saved favourites", () => {
    it("still say which emoji was chosen after a reload", async () => {
        const { localUserStore } = await vi.importActual<typeof LocalUserStoreModule>(
            "../../Connection/LocalUserStore"
        );
        const chosen = { emoji: ":karak:", name: "karak", origin: { id: "k1", universeId: "u1" } };
        localUserStore.setEmojiFavorite(new Map([[1, chosen]]));
        expect(localUserStore.getEmojiFavorite()?.get(1)).toEqual(chosen);
    });
});
