import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listeners = vi.hoisted((): Array<() => void> => []);
const api = vi.hoisted(() => ({
    getCorrections: vi.fn(),
    editCorrection: vi.fn(),
    forgetCorrection: vi.fn(),
    setLearnCorrections: vi.fn(),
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

import { correctionList, forgetCorrectionLists, parseCorrections } from "../BrickCorrections";

const saidAt = "2026-12-23T10:00:00.000Z";
const one = { id: "c1", text: "Keep answers short.", saidAt, savedAt: saidAt };
const refusal = (status: number) => Object.assign(new Error("no"), { status });

describe("how the person likes things done in one Brick", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        forgetCorrectionLists();
        api.getCorrections.mockResolvedValue({ learn: true, items: [one] });
    });

    it("reads Orbit's list, and leaves out what is not whole", () => {
        expect(parseCorrections({ learn: true, items: [one, { id: "x" }] })).toEqual({
            learn: true,
            items: [{ id: "c1", text: one.text, saidAt: Date.parse(saidAt) }],
        });
        expect(parseCorrections({})).toBeUndefined();
    });

    it("says an Orbit that keeps none, or a Brick that is not theirs, has nothing to show", async () => {
        api.getCorrections.mockRejectedValueOnce(refusal(404));
        const list = correctionList("b1");
        await list.load();
        expect(get(list)).toMatchObject({ state: "unavailable", items: [] });
    });

    it("forgets at once, brings it back if Orbit refuses, and takes already gone as done", async () => {
        const list = correctionList("b1");
        await list.load();
        const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        api.forgetCorrection.mockRejectedValueOnce(refusal(500));
        expect(await list.forget("c1")).toBe(false);
        expect(get(list).items).toHaveLength(1);
        api.forgetCorrection.mockRejectedValueOnce(refusal(404));
        expect(await list.forget("c1")).toBe(true);
        expect(get(list).items).toEqual([]);
        quiet.mockRestore();
    });

    it("says why new words were not kept", async () => {
        const list = correctionList("b1");
        await list.load();
        api.editCorrection.mockRejectedValueOnce(refusal(422));
        expect(await list.edit("c1", "a key")).toBe("secret");
        api.editCorrection.mockRejectedValueOnce(refusal(409));
        expect(await list.edit("c1", "twice")).toBe("known");
        api.editCorrection.mockResolvedValueOnce({ item: { ...one, text: "Very short." } });
        expect(await list.edit("c1", "Very short.")).toBeUndefined();
        expect(get(list).items[0].text).toBe("Very short.");
    });

    it("reads again after a read already out, so a line just drawn is not called gone", async () => {
        let answer: (value: unknown) => void = () => undefined;
        api.getCorrections.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        const list = correctionList("b1");
        const first = list.load();
        api.getCorrections.mockResolvedValueOnce({ learn: true, items: [one, { ...one, id: "c2" }] });
        const second = list.load();
        answer({ learn: true, items: [one] });
        await first;
        await second;
        expect(api.getCorrections).toHaveBeenCalledTimes(2);
        expect(get(list).items.map((item) => item.id)).toEqual(["c1", "c2"]);
    });

    it("keeps nothing of one account for the next", async () => {
        const list = correctionList("b1");
        await list.load();
        for (const listener of listeners) listener();
        expect(get(correctionList("b1")).items).toEqual([]);
    });
});
