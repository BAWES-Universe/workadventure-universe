import { tick } from "svelte";
import { writable } from "svelte/store";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BrickCard } from "../Brick";

const game = vi.hoisted(() => ({
    changeMyBrick: vi.fn<(id: string, change: unknown) => Promise<boolean>>(),
    getBot: vi.fn<(id: string) => Promise<unknown>>(),
    onInitialize: () => undefined,
}));
const mine = writable<BrickCard[] | undefined>([]);
// None of the test Bricks wears a WOKA, so there is no map to load.
vi.mock("../BrickLookPicture", () => ({ brickPicture: vi.fn() }));

// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../MyBricksStore", () => ({
    myBricksStore: { subscribe: (run: (value: BrickCard[] | undefined) => void) => mine.subscribe(run) },
    changeMyBrick: game.changeMyBrick,
    loadMyBricksAfterPending: () => Promise.resolve(true),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import BrickChangedCard from "../BrickChangedCard.svelte";

const brick = { id: "brick-1", name: "Chef", characterTextureId: "brick-teal" } as BrickCard;
const changed = { botId: "brick-1", personality: { before: "Short.", after: "Short.\n\nBe playful." } };

const find = (testid: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`);
/** Lets the card's reads finish and the page catch up. */
const settle = async () => {
    await vi.dynamicImportSettled();
    await new Promise((resolve) => {
        setTimeout(resolve, 20);
    });
    await tick();
};
let card: BrickChangedCard | undefined;
const draw = () => (card = new BrickChangedCard({ target: document.body, props: { changed } }));

beforeAll(() => {
    loadLocale("en-US");
    setLocale("en-US");
});
afterEach(() => {
    card?.$destroy();
    document.body.innerHTML = "";
    vi.clearAllMocks();
});

describe("the card of a change a Brick made to itself", () => {
    it("is drawn only for one of the person's own Bricks", async () => {
        mine.set([]);
        draw();
        await settle();
        expect(find("brickChangedCard")).toBeNull();
    });

    it("saves the old words naming what it replaces, and stops offering Undo once the Brick changed again", async () => {
        mine.set([brick]);
        game.getBot.mockResolvedValue({ chatInstructions: "Short.\n\nBe playful." });
        game.changeMyBrick.mockResolvedValue(false);
        draw();
        await settle();
        const undo = find("brickChangedUndo");
        expect(undo).not.toBeNull();
        game.getBot.mockResolvedValue({ chatInstructions: "Something newer." });
        undo!.click();
        await settle();
        expect(game.changeMyBrick).toHaveBeenCalledWith("brick-1", {
            chatInstructions: "Short.",
            expected: { chatInstructions: "Short.\n\nBe playful." },
        });
        expect(find("brickChangedUndo")).toBeNull();
    });

    it("can undo and redo with the corresponding old value, and drops actions on a removed message", async () => {
        mine.set([brick]);
        game.getBot.mockResolvedValue({ chatInstructions: changed.personality.after });
        game.changeMyBrick.mockResolvedValue(true);
        const deleted = writable(false);
        const edited = writable(false);
        card = new BrickChangedCard({ target: document.body, props: { changed, deleted, edited } });
        await settle();
        find("brickChangedUndo")!.click();
        await settle();
        expect(find("brickChangedAgain")).not.toBeNull();
        find("brickChangedAgain")!.click();
        await settle();
        expect(game.changeMyBrick).toHaveBeenLastCalledWith("brick-1", {
            chatInstructions: changed.personality.after,
            expected: { chatInstructions: changed.personality.before },
        });
        expect(find("brickChangedUndo")).not.toBeNull();
        edited.set(true);
        await tick();
        expect(find("brickChangedCard")).toBeNull();
        edited.set(false);
        await settle();
        deleted.set(true);
        await tick();
        expect(find("brickChangedCard")).toBeNull();
    });

    it("does not interpret a missing personality as an empty one", async () => {
        mine.set([brick]);
        game.getBot.mockResolvedValue({});
        card = new BrickChangedCard({
            target: document.body,
            props: { changed: { botId: brick.id, personality: { before: null, after: "Short." } } },
        });
        await settle();
        expect(find("brickChangedAgain")).toBeNull();
        expect(find("brickChangedUndo")).toBeNull();
    });

    it("stops offering Undo when another change reloads the person's Bricks", async () => {
        mine.set([brick]);
        game.getBot.mockResolvedValue({ chatInstructions: "Short.\n\nBe playful." });
        draw();
        await settle();
        expect(find("brickChangedUndo")).not.toBeNull();
        game.getBot.mockResolvedValue({ chatInstructions: "Short.\n\nBe playful.\n\nUse lists." });
        mine.set([{ ...brick }]);
        await settle();
        expect(find("brickChangedUndo")).toBeNull();
    });
});
