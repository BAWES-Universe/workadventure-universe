// @vitest-environment jsdom
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page as Answer } from "./model";
import Page from "./Page.svelte";

// Without this, vitest takes Svelte's server build, where onMount never runs and the page stays on "Opening".
vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});

// No avatar in this fixture. The sprite catalog normally comes from the live game.
vi.mock("../Chat/Bricks/BrickPicture.svelte", () => ({ default: class {} }));

const visible: Answer = {
    id: "scout",
    own: false,
    name: "Scout",
    description: null,
    ownerName: "Noor",
    since: "2026-03-01T12:00:00Z",
    thanks: 0,
    people: 0,
    madeCount: 2,
    madeBy: "Pip",
    skills: [],
    helped: [],
    work: [{ id: "winter", title: "Winter menu", version: 4, kind: "page", picture: "https://art.invalid/winter" }],
};
let view: Page;
let refresh: () => void;
async function settle() {
    await tick();
    await tick();
    await tick();
}

async function show(read: () => Promise<Answer | null>, language = "en-US") {
    view = new Page({
        target: document.body,
        props: {
            id: visible.id,
            language,
            read,
            sayHi: vi.fn(),
            back: vi.fn(),
            openWork: vi.fn(),
            hasLibrary: false,
            watch: (fn: () => void) => {
                refresh = fn;
                refresh();
                return () => undefined;
            },
        },
    });
    await settle();
}

afterEach(() => {
    view?.$destroy();
    document.body.innerHTML = "";
});

describe("viewing a Brick", () => {
    it("removes the published title, picture and ancestry together when the next read refuses access", async () => {
        const read = vi.fn().mockResolvedValueOnce(visible).mockResolvedValueOnce(null);
        await show(read);
        expect(document.body.textContent).toContain("Winter menu");
        expect(document.body.textContent).toContain("Pip");
        expect(document.body.textContent).toContain("Made 2 Bricks");
        expect(document.querySelector("img")?.src).toBe("https://art.invalid/winter");
        expect(document.body.textContent).not.toContain("Good at");
        expect(document.body.textContent).not.toContain("Visit");
        refresh();
        await settle();
        expect(document.body.textContent).toContain("This page isn’t available");
        expect(document.body.textContent).not.toContain("Winter menu");
        expect(document.body.textContent).not.toContain("Pip");
        expect(document.querySelector("img")).toBeNull();
    });
    it("gives the owner an Arabic empty state, without visitor buttons or an invented thanks count", async () => {
        await show(() => Promise.resolve({ ...visible, own: true, visibility: "onlyMe", work: [] }), "ar-SA");
        expect(document.querySelector("section")?.dir).toBe("rtl");
        expect(document.body.textContent).toContain("لا شيء هنا بعد");
        expect(document.querySelector(".visit")).toBeNull();
        expect(document.querySelector(".thanks")).toBeNull();
    });
});
