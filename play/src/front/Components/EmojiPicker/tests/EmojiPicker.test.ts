import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as SvelteRuntime from "svelte";
import { get } from "svelte/store";
import rows from "../emojiData.json";

// The tests run Svelte's server build, where onMount does nothing: the panel takes the game's keys as it mounts
vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});

vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const text = (value: string) => () => value;
    const named = (names: string[]) => Object.fromEntries(names.map((name) => [name, text(name)]));
    return {
        default: readable({
            chat: {
                emojiPicker: {
                    ...named(["title", "search", "results", "noResults", "frequentlyUsed", "skinTone"]),
                    ...named(["loading", "loadError", "retry", "addEmoji"]),
                    add: {
                        ...named(["choosePicture", "changePicture", "pictureHint", "name", "howItLooks"]),
                        ...named(["previewMessage", "cancel", "adding", "tooBig", "nameRules", "full", "notAPicture"]),
                        ...named(["forbidden", "failed"]),
                        title: ({ universe }: { universe: string }) => `addTo ${universe}`,
                        nameTaken: ({ name }: { name: string }) => `nameTaken ${name}`,
                        nameStandard: ({ name }: { name: string }) => `nameStandard ${name}`,
                    },
                    skinTones: named(["default", "light", "mediumLight", "medium", "mediumDark", "dark"]),
                    groups: named([
                        "smileysPeople",
                        "animalsNature",
                        "foodDrink",
                        "travelPlaces",
                        "activities",
                        "objects",
                        "symbols",
                        "flags",
                    ]),
                },
            },
        }),
    };
});

vi.mock("../../../Stores/EmoteStore", async () => {
    const { writable } = await import("svelte/store");
    const open = writable(false);
    return {
        emoteMenuStore: {
            subscribe: open.subscribe,
            openEmoteMenu: () => open.set(true),
            closeEmoteMenu: () => open.set(false),
        },
    };
});

import { emoteMenuStore } from "../../../Stores/EmoteStore";
import { universeEmojis } from "../customEmoji";
import EmojiPicker from "../EmojiPicker.svelte";

const onPick = vi.fn();
const onClose = vi.fn();
let picker: EmojiPicker | undefined;

async function open() {
    picker = new EmojiPicker({ target: document.body, props: { onPick, onClose } });
    await vi.waitFor(() => expect(document.querySelector("[data-pos]")).not.toBeNull());
}

const emojiButtons = () => [...document.querySelectorAll<HTMLButtonElement>("[data-pos]")];
const search = () => document.querySelector<HTMLInputElement>("[data-testid=emojiPickerSearch]")!;
const key = (target: EventTarget, name: string) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));

async function type(query: string) {
    search().value = query;
    search().dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
}

describe("EmojiPicker", () => {
    beforeEach(() => {
        localStorage.clear();
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve(new Response(JSON.stringify(rows))))
        );
    });

    afterEach(() => {
        picker?.$destroy();
        picker = undefined;
        document.body.innerHTML = "";
        vi.clearAllMocks();
        vi.unstubAllGlobals();
    });

    it("draws only the rows in view", async () => {
        await open();
        expect(emojiButtons().length).toBeGreaterThan(30);
        expect(emojiButtons().length).toBeLessThan(200);
    });

    it("gives the picked emoji and its name", async () => {
        await open();
        const first = emojiButtons()[0];
        expect(first.getAttribute("aria-label")).toBe("thumbs up");
        first.click();
        expect(onPick).toHaveBeenCalledWith({ emoji: "👍", name: "thumbs up" });
    });

    it("searches as you type, Enter takes the first result, and says when there is none", async () => {
        await open();
        await type("hankey");
        await vi.waitFor(() => expect(emojiButtons()[0].getAttribute("title")).toBe(":poop:"));
        key(search(), "Enter");
        expect(onPick).toHaveBeenCalledWith({ emoji: "💩", name: "pile of poo" });
        await type("qqqqzz");
        await vi.waitFor(() => expect(document.body.textContent).toContain("noResults"));
    });

    it("moves with the arrow keys from the search box into the emoji and back", async () => {
        await open();
        search().focus();
        key(search(), "ArrowDown");
        await vi.waitFor(() => expect(document.activeElement).toBe(emojiButtons()[0]));
        key(document.activeElement!, "ArrowRight");
        await vi.waitFor(() => expect(document.activeElement).toBe(emojiButtons()[1]));
        expect(emojiButtons().filter((button) => button.tabIndex === 0)).toEqual([emojiButtons()[1]]);
        key(document.activeElement!, "ArrowUp");
        expect(document.activeElement).toBe(search());
    });

    it("keeps the chosen skin tone", async () => {
        await open();
        document.querySelector<HTMLButtonElement>("[data-testid=emojiSkinTone]")!.click();
        await vi.waitFor(() => expect(document.querySelector("[data-testid=emojiSkinTone-3]")).not.toBeNull());
        document.querySelector<HTMLButtonElement>("[data-testid=emojiSkinTone-3]")!.click();
        await vi.waitFor(() => expect(emojiButtons()[0].textContent).toBe("👍🏽"));
        expect(localStorage.getItem("emojiSkinTone")).toBe("3");
        expect(onClose).not.toHaveBeenCalled();
    });

    it("closes on Escape and on a click outside, not on a click inside", async () => {
        await open();
        search().click();
        expect(onClose).not.toHaveBeenCalled();
        key(window, "Escape");
        expect(onClose).toHaveBeenCalledTimes(1);
        document.body.click();
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it("holds the game's keys only while it is shown", async () => {
        // Closed while its code was still loading: it mounts hidden.
        picker = new EmojiPicker({ target: document.body, props: { onPick, onClose, isShown: () => false } });
        await vi.waitFor(() => expect(document.querySelector("[data-pos]")).not.toBeNull());
        expect(get(emoteMenuStore)).toBe(false);
        picker.$destroy();

        await open();
        expect(get(emoteMenuStore)).toBe(true);
    });

    describe("with the universe's own", () => {
        const karak = {
            id: "e1",
            name: "karak",
            url: "http://cdn.test/karak.webp",
            animated: false,
            addedByName: null,
            canRemove: false,
        };
        const universe = { universeId: "u1", universeName: "BAWES", emojis: [karak], canAdd: true };
        const byTestId = <T extends HTMLElement = HTMLElement>(id: string) =>
            document.querySelector<T>(`[data-testid=${id}]`);

        beforeEach(() => universeEmojis.set(universe));
        afterEach(() => universeEmojis.set(undefined));

        it("lists them in the universe's own section, draws the picture and gives the typed name", async () => {
            await open();
            expect(byTestId("emojiTab-universe")?.getAttribute("aria-label")).toBe("BAWES");
            const own = emojiButtons().find((button) => button.getAttribute("title") === ":karak:")!;
            expect(own.querySelector("img")?.getAttribute("src")).toBe(karak.url);
            own.click();
            expect(onPick).toHaveBeenCalledWith({ emoji: ":karak:", name: "karak" });
        });

        it("finds them in a search, ahead of the standard ones", async () => {
            await open();
            await type("karak");
            await vi.waitFor(() => expect(emojiButtons()[0].getAttribute("title")).toBe(":karak:"));
        });

        it("opens on the list again after being left on the Add sheet", async () => {
            await open();
            byTestId("emojiAdd")!.click();
            await vi.waitFor(() => expect(byTestId("addEmojiSheet")).not.toBeNull());
            document.body.click();
            await vi.waitFor(() => expect(byTestId("addEmojiSheet")).toBeNull());
            expect(onClose).toHaveBeenCalled();
        });

        it("offers to add one only to whoever may, and Escape leaves the sheet before the panel", async () => {
            universeEmojis.set({ ...universe, canAdd: false });
            await open();
            expect(byTestId("emojiAdd")).toBeNull();

            universeEmojis.set(universe);
            await vi.waitFor(() => expect(byTestId("emojiAdd")).not.toBeNull());
            byTestId("emojiAdd")!.click();
            await vi.waitFor(() => expect(byTestId("addEmojiSheet")?.textContent).toContain("addTo BAWES"));
            expect(byTestId<HTMLButtonElement>("addEmojiSave")?.disabled).toBe(true);
            expect(onClose).not.toHaveBeenCalled();

            key(window, "Escape");
            await vi.waitFor(() => expect(byTestId("addEmojiSheet")).toBeNull());
            expect(onClose).not.toHaveBeenCalled();
        });
    });
});
