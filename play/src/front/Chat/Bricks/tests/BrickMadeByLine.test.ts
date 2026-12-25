import { tick } from "svelte";
import type { writable } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({ openLink: vi.fn<(brickId: string) => Promise<void>>() }));
const mine = vi.hoisted(() => ({ value: [] as unknown[] }));

vi.mock("../BrickChatLink", () => ({ openBrickChatLink: game.openLink }));
vi.mock("../MyBricksStore", async () => {
    const store = await import("svelte/store");
    const bricks = store.writable<unknown[] | undefined>(mine.value);
    return {
        myBricksStore: bricks,
        brickPicture: (look: string | null | undefined) =>
            store.readable<string | undefined>(`/bricks/${look ?? "none"}.png`),
    };
});

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import type { BrickCard } from "../Brick";
import { myBricksStore } from "../MyBricksStore";
import BrickMadeByLine from "../BrickMadeByLine.svelte";

const brick = (over: Partial<BrickCard> = {}): BrickCard => ({
    id: "made-1",
    name: "Recipe Brick",
    description: "Keeps your mum's recipes",
    characterTextureId: "brick-red",
    enabled: true,
    isDefault: false,
    createdAt: new Date().toISOString(),
    hello: null,
    madeBy: { id: "maker-1", name: "Brick" },
    ...over,
});

describe("the Made by line under the hello of a Brick another Brick made", () => {
    let target: HTMLElement;
    let line: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        game.openLink.mockResolvedValue(undefined);
        (myBricksStore as unknown as ReturnType<typeof writable>).set([
            { id: "maker-1", name: "Brick", characterTextureId: "brick-orange" },
        ]);
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        line?.$destroy();
        line = undefined;
        target.remove();
    });

    async function show(value: BrickCard) {
        line = new BrickMadeByLine({ target, props: { brick: value } });
        await tick();
    }
    const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    it("says who made it, with the maker's own look", async () => {
        await show(brick());
        expect(byId("brickMadeBy")?.textContent?.replace(/\s+/g, " ").trim()).toBe("Made by Brick");
        expect(target.querySelector("img")?.getAttribute("src")).toBe("/bricks/brick-orange.png");
    });

    it("opens the maker's chat when it is tapped", async () => {
        await show(brick());
        byId("brickMadeByOpen")!.click();
        expect(game.openLink).toHaveBeenCalledWith("maker-1");
    });

    it("shows nothing for a Brick made any other way, or whose maker is gone", async () => {
        await show(brick({ madeBy: null }));
        expect(byId("brickMadeBy")).toBeNull();
        expect(target.textContent?.trim()).toBe("");
    });

    it("still names a maker the list does not hold yet, without a look", async () => {
        (myBricksStore as unknown as ReturnType<typeof writable>).set([]);
        await show(brick());
        expect(byId("brickMadeBy")?.textContent).toContain("Brick");
    });
});
