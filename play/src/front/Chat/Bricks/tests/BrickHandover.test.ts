import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
    writeHandover: vi.fn(),
    getHandovers: vi.fn(),
    saveHandover: vi.fn(),
    deleteHandover: vi.fn(),
    onIdentityChange: vi.fn(
        (_listener: () => void): (() => void) =>
            () =>
                undefined
    ),
}));
const chat = vi.hoisted(() => ({ openBrickChat: vi.fn(() => Promise.resolve(undefined)) }));
const bricks = vi.hoisted(() => ({ makeMyBrick: vi.fn() }));
const warn = vi.hoisted(() => vi.fn());
// The tests run Svelte's server build, where onMount does nothing; the screens read on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
vi.mock("../BrickChat", () => chat);
vi.mock("../../../Stores/MenuStore", async () => {
    const store = await import("svelte/store");
    return { userIsConnected: store.writable(true) };
});
vi.mock("../MyBricksStore", async () => {
    const store = await import("svelte/store");
    return { myBricksStore: store.writable([]), makeMyBrick: bricks.makeMyBrick };
});
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: warn } }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import BrickHandoverPage from "../BrickHandoverPage.svelte";
import HandoverList from "../HandoverList.svelte";
import { loadHandovers, parseHandoverNote } from "../BrickHandover";

const DRAFT = {
    did: ["Planned the picnic list", "Kept the guest names"],
    learned: ["Lina likes short answers"],
    open: ["Which day for the picnic?"],
    goodbye: "It was good working with you.",
};

async function settled() {
    for (let i = 0; i < 2; i++) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        // eslint-disable-next-line no-await-in-loop
        await tick();
    }
}

describe("a Brick's handover note (universe-ux #145)", () => {
    let target: HTMLElement;
    let screen: { $destroy: () => void } | undefined;
    const all = (testId: string) => [...target.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)];
    const q = (testId: string) => all(testId)[0] ?? null;
    const back = vi.fn();

    async function page() {
        screen = new BrickHandoverPage({
            target,
            props: { botId: "brick-1", name: "Juno", onBack: back },
        }) as unknown as { $destroy: () => void };
        await settled();
    }
    async function list() {
        screen = new HandoverList({ target }) as unknown as { $destroy: () => void };
        await settled();
    }
    const tickLine = async (index: number) => {
        all("brickHandoverLine")[index].querySelector<HTMLInputElement>("input")?.click();
        await settled();
    };

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        target = document.body.appendChild(document.createElement("div"));
        api.getHandovers.mockResolvedValue({ handovers: [] });
    });
    afterEach(() => {
        screen?.$destroy();
        screen = undefined;
        target.remove();
    });

    it("opens with nothing ticked, and saves only the ticked lines", async () => {
        api.writeHandover.mockResolvedValue(DRAFT);
        api.saveHandover.mockResolvedValue({ handover: {} });
        await page();
        expect(api.writeHandover).toHaveBeenCalledWith("brick-1");
        expect(all("brickHandoverLine")).toHaveLength(5);
        expect([...target.querySelectorAll("input")].some((box) => box.checked)).toBe(false);
        expect((q("brickHandoverSave") as HTMLButtonElement).disabled).toBe(true);
        expect(api.saveHandover).not.toHaveBeenCalled();
        await tickLine(0);
        await tickLine(3);
        q("brickHandoverSave")?.click();
        await settled();
        expect(api.saveHandover).toHaveBeenCalledWith({
            botId: "brick-1",
            did: ["Planned the picnic list"],
            learned: [],
            open: ["Which day for the picnic?"],
            goodbye: null,
        });
        expect(back).toHaveBeenCalledTimes(1);
    });

    it("saves a line as the person changed it", async () => {
        api.writeHandover.mockResolvedValue(DRAFT);
        api.saveHandover.mockResolvedValue({ handover: {} });
        await page();
        q("brickHandoverText")?.click();
        await settled();
        const field = q("brickHandoverField") as HTMLTextAreaElement;
        field.value = "Planned the whole picnic";
        field.dispatchEvent(new Event("input"));
        field.dispatchEvent(new Event("blur"));
        await settled();
        await tickLine(0);
        q("brickHandoverSave")?.click();
        await settled();
        expect(api.saveHandover.mock.calls[0][0]).toMatchObject({ did: ["Planned the whole picnic"] });
    });

    it("stays open and says why when a line holds a key", async () => {
        api.writeHandover.mockResolvedValue(DRAFT);
        api.saveHandover.mockRejectedValue(Object.assign(new Error("secret"), { status: 422 }));
        await page();
        await tickLine(0);
        q("brickHandoverSave")?.click();
        await settled();
        expect(warn).toHaveBeenCalledWith("That looks like a password or a key, so it was not saved.");
        expect(back).not.toHaveBeenCalled();
    });

    it("offers to try again when the note cannot be written, and Skip saves nothing", async () => {
        const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        api.writeHandover.mockRejectedValueOnce(Object.assign(new Error("limit"), { status: 429 }));
        api.writeHandover.mockResolvedValueOnce(DRAFT);
        await page();
        expect(q("brickHandoverFailed")?.textContent).toContain("No replies left");
        q("brickHandoverRetry")?.click();
        await settled();
        expect(all("brickHandoverLine")).toHaveLength(5);
        q("brickHandoverSkip")?.click();
        expect(back).toHaveBeenCalledTimes(1);
        expect(api.saveHandover).not.toHaveBeenCalled();
        quiet.mockRestore();
    });

    const saved = (over: Record<string, unknown> = {}) => ({
        id: "h1",
        botId: "brick-1",
        name: "Pip",
        characterTextureId: "brick-orange",
        gone: true,
        savedAt: "2026-12-23T10:00:00.000Z",
        ...DRAFT,
        ...over,
    });

    it("makes a new Brick from the note of one that is gone, and opens its chat", async () => {
        api.getHandovers.mockResolvedValue({ handovers: [saved()] });
        bricks.makeMyBrick.mockResolvedValue({ id: "new-1" });
        await list();
        expect(target.textContent).toContain("Pip is gone for good");
        expect(target.textContent).toContain("It is not Pip");
        q("handoverMake")?.click();
        await settled();
        const [, , options] = bricks.makeMyBrick.mock.calls[0] as [string, string, Record<string, unknown>];
        // Only the note's id goes: none of its lines becomes instructions a visitor or a template would read
        expect(options.handoverId).toBe("h1");
        expect(JSON.stringify(bricks.makeMyBrick.mock.calls[0])).not.toContain("picnic");
        expect(chat.openBrickChat).toHaveBeenCalledWith("new-1");
    });

    it("deletes a note only on the second tap, and offers no new Brick while the old one is still there", async () => {
        api.getHandovers.mockResolvedValue({ handovers: [saved({ gone: false, name: "Juno" })] });
        api.deleteHandover.mockResolvedValue({ deleted: true });
        await list();
        expect(q("handoverMake")).toBeNull();
        q("handoverCard")?.querySelector<HTMLButtonElement>("button")?.click();
        await settled();
        expect(target.textContent).toContain("Lina likes short answers");
        q("handoverDelete")?.click();
        await settled();
        expect(api.deleteHandover).not.toHaveBeenCalled();
        q("handoverDelete")?.click();
        await settled();
        expect(api.deleteHandover).toHaveBeenCalledWith("h1");
        expect(q("handoverList")).toBeNull();
    });

    it("reads only well formed notes, and cannot tell from an Orbit that keeps none", async () => {
        expect(parseHandoverNote({ did: ["a", " ", 3], learned: [], open: [], goodbye: "" })).toEqual({
            did: ["a"],
            learned: [],
            open: [],
            goodbye: null,
        });
        expect(parseHandoverNote({ did: ["a"] })).toBeUndefined();
        const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        api.getHandovers.mockRejectedValueOnce(Object.assign(new Error("no"), { status: 404 }));
        expect(await loadHandovers()).toBeUndefined();
        expect(await loadHandovers()).toEqual([]);
        quiet.mockRestore();
    });

    it("drops the list of the account before when another takes its place", async () => {
        api.getHandovers.mockResolvedValue({ handovers: [saved()] });
        await list();
        expect(q("handoverList")).not.toBeNull();
        api.getHandovers.mockClear();
        api.getHandovers.mockResolvedValue({ handovers: [] });
        for (const [listener] of api.onIdentityChange.mock.calls) listener();
        await settled();
        expect(api.getHandovers).toHaveBeenCalledTimes(1);
        expect(q("handoverList")).toBeNull();
    });
});
