import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The person's own Bricks, as the chat knows them: undefined until Orbit has answered
const bricks = vi.hoisted(() => ({
    subscribers: new Set<(value: unknown) => void>(),
    value: undefined as { id: string }[] | undefined,
}));
const game = vi.hoisted(() => ({
    getMyMemory: vi.fn<(botId: string) => Promise<unknown>>(),
    forgetMyMemory: vi.fn<(botId: string, what: unknown) => Promise<unknown>>(),
    closeModal: vi.fn<() => void>(),
    warn: vi.fn<(message: string) => void>(),
}));
// The tests run Svelte's server build, where onMount does nothing; the groups read on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("svelte-modals", () => ({ closeModal: game.closeModal }));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        getMyMemory: game.getMyMemory,
        forgetMyMemory: game.forgetMyMemory,
    },
}));
vi.mock("../MyBricksStore", () => ({
    myBricksStore: {
        subscribe: (run: (value: unknown) => void) => {
            bricks.subscribers.add(run);
            run(bricks.value);
            return () => bricks.subscribers.delete(run);
        },
    },
}));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import BrickMemoryGroup from "../BrickMemoryGroup.svelte";
import MemorySheet from "../MemorySheet.svelte";

const BOT = "0b7c1d2e-1111-4222-8333-944455556666";
const thing = (id: string, value: string, over: Record<string, unknown> = {}) => ({
    id,
    kind: "pref",
    value,
    label: null,
    at: Date.parse("2026-11-06T10:00:00.000Z"),
    private: false,
    ...over,
});
const FIVE = [
    thing("k1", "lo-fi", { private: true }),
    thing("k2", "jazz"),
    thing("k3", "rain"),
    thing("k4", "tea"),
    thing("k5", "walks"),
];
async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
    await tick();
}

describe("Memory on a Brick's page (#2003)", () => {
    let target: HTMLElement;
    let part: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        bricks.value = [];
        game.getMyMemory.mockResolvedValue({ items: FIVE });
        game.forgetMyMemory.mockResolvedValue({ forgotten: 1 });
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        part?.$destroy();
        part = undefined;
        target.remove();
    });

    const byId = <T extends HTMLElement = HTMLElement>(id: string) => target.querySelector<T>(`[data-testid="${id}"]`);
    const all = (id: string) => [...target.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
    const text = () => target.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const rowsText = (id: string) => all(id).map((row) => row.textContent?.replace(/\s+/g, " ").trim());

    describe("Memory", () => {
        async function openGroup(props: Record<string, unknown> = {}) {
            part = new BrickMemoryGroup({
                target,
                props: { botId: BOT, name: "Brick", open: true, onToggle: () => undefined, ...props },
            });
            await settle();
        }

        it("says how many things it remembers, shows the first four with their words and Forget, and keeps the rest behind See all", async () => {
            await openGroup();
            expect(game.getMyMemory).toHaveBeenCalledWith(BOT);
            expect(byId("bot-page-group-memory")?.textContent).toContain("Memory");
            expect(byId("bot-page-group-memory")?.textContent).toContain("What Brick knows about you. 5 things");
            expect(text()).toContain(
                "What Brick remembers about you, from your chats with it. Only you see this list."
            );
            expect(rowsText("memoryRow")).toEqual([
                "Likes lo-fi Said privately · kept out of group chats Forget",
                "Likes jazz From a chat on 6 Nov Forget",
                "Likes rain From a chat on 6 Nov Forget",
                "Likes tea From a chat on 6 Nov Forget",
            ]);
            expect(byId("memorySeeAll")?.textContent).toContain("See all 5");
            expect(text()).toContain("You can also just say “forget that” in its chat.");
            byId("memorySeeAll")?.click();
            await tick();
            expect(all("memoryRow")).toHaveLength(5);
            expect(byId("memorySeeAll")).toBeNull();
        });

        it("forgets a thing with one tap, by its key, and it is gone from the list", async () => {
            await openGroup();
            all("memoryForget")[1].click();
            await settle();
            expect(game.forgetMyMemory).toHaveBeenCalledWith(BOT, { itemId: "k2" });
            expect(rowsText("memoryRow").join(" ")).not.toContain("jazz");
            expect(byId("bot-page-group-memory")?.textContent).toContain("What Brick knows about you. 4 things");
        });

        it("says so, and keeps the thing, when Orbit refuses", async () => {
            game.forgetMyMemory.mockRejectedValue(new Error("offline"));
            await openGroup();
            all("memoryForget")[0].click();
            await settle();
            expect(game.warn).toHaveBeenCalledWith("Couldn't forget that. Try again.");
            expect(all("memoryRow")).toHaveLength(4);
            expect(rowsText("memoryRow")[0]).toContain("lo-fi");
        });

        it("asks once before forgetting everything, says what stays, then starts fresh", async () => {
            await openGroup();
            expect(byId("memoryForgetEverything")?.textContent).toContain("Forget everything");
            expect(text()).toContain("Brick starts fresh with you. Your chats and files stay.");
            byId("memoryForgetEverything")?.click();
            await tick();
            expect(game.forgetMyMemory).not.toHaveBeenCalled();
            byId("memoryKeep")?.click();
            await tick();
            expect(byId("memoryForgetEverything")).not.toBeNull();
            byId("memoryForgetEverything")?.click();
            await tick();
            byId("memoryForgetEverythingConfirm")?.click();
            await settle();
            expect(game.forgetMyMemory).toHaveBeenCalledWith(BOT, { everything: true });
            expect(byId("memoryEmpty")?.textContent).toContain("doesn't remember anything about you yet");
            expect(byId("bot-page-group-memory")?.textContent).toContain("Nothing yet");
        });

        it("says when it could not read the list, and reads again on Try again", async () => {
            game.getMyMemory.mockRejectedValueOnce(new Error("offline"));
            await openGroup();
            expect(text()).toContain("Couldn't read what Brick remembers. Try again.");
            expect(all("memoryRow")).toHaveLength(0);
            byId("memoryRetry")?.click();
            await settle();
            expect(all("memoryRow")).toHaveLength(4);
        });
    });

    describe("the sheet from a bot's chat menu", () => {
        async function openSheet(props: Record<string, unknown> = {}) {
            part = new MemorySheet({
                target,
                props: { isOpen: true, botId: BOT, name: "Melody", owner: "Omar", ...props },
                intro: false,
            });
            await settle();
        }

        it("shows the same list for someone else's bot and says its maker cannot see it", async () => {
            await openSheet();
            expect(byId("memorySheet")?.textContent).toContain("What Melody remembers about you");
            expect(text()).toContain("Only you see this. Omar, who made Melody, can't.");
            expect(all("memoryRow")).toHaveLength(5);
            all("memoryForget")[0].click();
            await settle();
            expect(game.forgetMyMemory).toHaveBeenCalledWith(BOT, { itemId: "k1" });
            expect(all("memoryRow")).toHaveLength(4);
        });

        it("does not name a maker it does not know, and a Brick of your own needs none", async () => {
            await openSheet({ owner: undefined });
            expect(text()).toContain("Only you see this. Whoever made Melody can't.");
            part?.$destroy();
            await openSheet({ owner: undefined, own: true });
            expect(text()).toContain("Only you see this.");
            expect(text()).not.toContain("Whoever made");
        });

        it("knows a Brick of your own from the person's Bricks, and says nothing about a maker while they are still loading", async () => {
            bricks.value = [{ id: BOT }];
            await openSheet({ owner: "Omar" });
            expect(text()).toContain("Only you see this.");
            expect(text()).not.toContain("who made");
            part?.$destroy();
            // Not read yet: it cannot tell whose bot this is, so it claims neither
            bricks.value = undefined;
            await openSheet({ owner: undefined });
            expect(text()).toContain("Only you see this.");
            expect(text()).not.toContain("Whoever made");
        });

        it("closes with Done", async () => {
            await openSheet();
            byId("memoryDone")?.click();
            expect(game.closeModal).toHaveBeenCalled();
        });

        it("forgets everything after one more tap", async () => {
            await openSheet();
            byId("memoryForgetEverything")?.click();
            await tick();
            byId("memoryForgetEverythingConfirm")?.click();
            await settle();
            expect(game.forgetMyMemory).toHaveBeenCalledWith(BOT, { everything: true });
            expect(byId("memoryEmpty")).not.toBeNull();
            expect(byId("memoryForgetEverything")).toBeNull();
        });
    });
});
