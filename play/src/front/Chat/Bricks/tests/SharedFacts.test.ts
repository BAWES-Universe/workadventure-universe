import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listeners = vi.hoisted((): Array<() => void> => []);
const api = vi.hoisted(() => ({
    getSharedFacts: vi.fn(),
    saveSharedFact: vi.fn(),
    editSharedFact: vi.fn(),
    forgetSharedFact: vi.fn(),
    onIdentityChange: vi.fn((listener: () => void): (() => void) => {
        listeners.push(listener);
        return () => undefined;
    }),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
vi.mock("../../../Stores/MenuStore", async () => {
    const store = await import("svelte/store");
    return { userIsConnected: store.writable(true) };
});

import { readMemoryUpdated } from "../Brick";
import { forgetSharedFact, forgetSharedFacts, loadSharedFacts, saveSharedFact, sharedFacts } from "../SharedFacts";

const BOT = "@bot_0b7c1d2e-1111-4222-8333-944455556666:chat.test";
const fact = { id: "f1", text: "Lina likes short answers.", offerId: "o1" };
const refusal = (status: number) => Object.assign(new Error("no"), { status });

describe("what a Brick's message says it kept", () => {
    const content = { msgtype: "m.notice", "universe.memory_updated": { id: "c1", text: " Keep answers  short. " } };

    it("is read from a bot's message only", () => {
        expect(readMemoryUpdated(BOT, content)).toEqual({ id: "c1", text: "Keep answers short." });
        expect(readMemoryUpdated("@lina:chat.test", content)).toBeUndefined();
        expect(readMemoryUpdated(BOT, { ...content, msgtype: "m.text" })).toBeUndefined();
        expect(
            readMemoryUpdated(BOT, { ...content, "universe.memory_updated": { id: "a b", text: "x" } })
        ).toBeUndefined();
        expect(
            readMemoryUpdated(BOT, { ...content, "universe.memory_updated": { id: "c1", text: " " } })
        ).toBeUndefined();
    });
});

describe("what all of the person's Bricks know", () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        api.getSharedFacts.mockResolvedValue({ facts: [] });
        await loadSharedFacts();
    });

    it("saves only when asked to, and says why when Orbit will not keep the words", async () => {
        expect(api.saveSharedFact).not.toHaveBeenCalled();
        api.saveSharedFact.mockResolvedValueOnce({ fact });
        expect(await saveSharedFact(fact.text, "o1")).toBeUndefined();
        expect(api.saveSharedFact).toHaveBeenCalledWith(fact.text, "o1");
        expect(get(sharedFacts).facts).toEqual([fact]);

        api.saveSharedFact.mockRejectedValueOnce(refusal(422));
        expect(await saveSharedFact("a key", "o2")).toBe("secret");
        api.saveSharedFact.mockRejectedValueOnce(refusal(409));
        expect(await saveSharedFact("one too many", "o3")).toBe("full");
        api.saveSharedFact.mockRejectedValueOnce(new Error("offline"));
        expect(await saveSharedFact("x", "o4")).toBe("failed");
        expect(get(sharedFacts).facts).toEqual([fact]);
    });

    it("forgets, also when it was already gone", async () => {
        api.saveSharedFact.mockResolvedValueOnce({ fact });
        await saveSharedFact(fact.text, "o1");
        api.forgetSharedFact.mockRejectedValueOnce(refusal(500));
        expect(await forgetSharedFact("f1")).toBe(false);
        expect(get(sharedFacts).facts).toHaveLength(1);
        api.forgetSharedFact.mockRejectedValueOnce(refusal(404));
        expect(await forgetSharedFact("f1")).toBe(true);
        expect(get(sharedFacts).facts).toEqual([]);
    });

    it("does not let an older read put back what was just forgotten", async () => {
        let answer: (value: unknown) => void = () => {};
        api.getSharedFacts.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        const reading = loadSharedFacts();
        api.forgetSharedFact.mockResolvedValueOnce({ forgotten: true });
        await forgetSharedFact("f9");
        answer({ facts: [{ id: "f9", text: "old", offerId: null }] });
        await reading;
        expect(get(sharedFacts).facts.map((one) => one.id)).not.toContain("f9");
    });

    it("never shows one account's facts to the next, whatever lands late", async () => {
        api.getSharedFacts.mockResolvedValue({ facts: [fact] });
        await loadSharedFacts();
        let land: (value: unknown) => void = () => undefined;
        api.getSharedFacts.mockReturnValueOnce(
            new Promise((resolve) => {
                land = resolve;
            })
        );
        const under = loadSharedFacts();
        forgetSharedFacts();
        land({ facts: [fact] });
        await under;
        expect(get(sharedFacts).facts).toEqual([]);
        const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        api.getSharedFacts.mockRejectedValueOnce(new Error("offline"));
        await loadSharedFacts();
        expect(get(sharedFacts)).toMatchObject({ state: "failed", facts: [] });
        api.getSharedFacts.mockRejectedValueOnce(refusal(404));
        await loadSharedFacts();
        expect(get(sharedFacts).state).toBe("unavailable");
        quiet.mockRestore();
    });

    it("reads the list again for whoever it is after an account change", async () => {
        api.getSharedFacts.mockResolvedValue({ facts: [fact] });
        await loadSharedFacts();
        api.getSharedFacts.mockClear();
        api.getSharedFacts.mockResolvedValue({ facts: [] });
        for (const listener of listeners) listener();
        await loadSharedFacts();
        expect(api.getSharedFacts).toHaveBeenCalledTimes(1);
        expect(get(sharedFacts)).toEqual({ state: "ready", facts: [] });
    });
});
