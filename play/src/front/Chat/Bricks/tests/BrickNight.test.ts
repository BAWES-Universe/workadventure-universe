import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
    getOvernight: vi.fn(),
    stopOvernight: vi.fn(),
    getSharedFacts: vi.fn(),
    saveSharedFact: vi.fn(),
}));
const chat = vi.hoisted(() => ({ openBrickChat: vi.fn(() => Promise.resolve(undefined)) }));
// The tests run Svelte's server build, where onMount does nothing; the section reads on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
vi.mock("../BrickChat", () => chat);

import BrickNight from "../BrickNight.svelte";
import { noteOfferId, parseBrickNight } from "../BrickNight";

const NOTES = {
    on: true,
    notesAt: "2026-12-23T00:00:00.000Z",
    notes: [
        { text: "You asked for short answers twice.", kind: "save", fact: "Lina likes short answers." },
        { text: "You left a question open: which day for the picnic?", kind: "open" },
    ],
};

async function settled() {
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
    await tick();
}

describe("a Brick's page after a night", () => {
    let target: HTMLElement;
    let page: { $destroy: () => void } | undefined;
    const q = (testId: string) => target.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    const show = async () => {
        page = new BrickNight({ target, props: { botId: "brick-1" } }) as unknown as { $destroy: () => void };
        await settled();
    };

    beforeEach(() => {
        vi.clearAllMocks();
        target = document.body.appendChild(document.createElement("div"));
        api.getSharedFacts.mockResolvedValue({ facts: [], declined: [] });
    });
    afterEach(() => {
        page?.$destroy();
        target.remove();
    });

    it("shows nothing of it to someone who never asked, and nothing when it cannot be read", async () => {
        api.getOvernight.mockResolvedValueOnce({ on: false, notes: [], notesAt: null });
        await show();
        expect(target.textContent?.trim()).toBe("");
        page?.$destroy();
        api.getOvernight.mockRejectedValueOnce(Object.assign(new Error("no"), { status: 404 }));
        await show();
        expect(target.textContent?.trim()).toBe("");
    });

    it("shows the notes, saves only on the tap, and opens the chat for an open question", async () => {
        api.getOvernight.mockResolvedValue(NOTES);
        api.saveSharedFact.mockResolvedValue({ fact: { id: "f1", text: "Lina likes short answers.", offerId: "x" } });
        await show();
        expect(api.getOvernight).toHaveBeenCalledWith("brick-1");
        expect(target.textContent).toContain("which day for the picnic?");
        expect(api.saveSharedFact).not.toHaveBeenCalled();
        q("brickAwaySave")?.click();
        await settled();
        expect(api.saveSharedFact).toHaveBeenCalledWith("Lina likes short answers.", noteOfferId(NOTES.notesAt, 0));
        expect(q("brickAwaySave")).toBeNull();
        q("brickAwayOpen")?.click();
        expect(chat.openBrickChat).toHaveBeenCalledWith("brick-1");
    });

    it("stops on Stop, and keeps the notes", async () => {
        api.getOvernight.mockResolvedValue(NOTES);
        api.stopOvernight.mockResolvedValue({ on: false });
        await show();
        q("brickOvernightStop")?.click();
        await settled();
        expect(api.stopOvernight).toHaveBeenCalledWith("brick-1");
        expect(q("brickOvernight")).toBeNull();
        expect(q("brickAwayNotes")).not.toBeNull();
    });

    it("reads only well formed notes", () => {
        expect(
            parseBrickNight({ on: true, notes: [{ text: " " }, { text: "a", kind: "save" }, 5], notesAt: 3 })
        ).toEqual({
            on: true,
            notes: [{ text: "a", kind: "note" }],
            notesAt: null,
        });
        expect(parseBrickNight({ notes: [] })).toBeUndefined();
        expect(noteOfferId(null, 2)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    });
});
