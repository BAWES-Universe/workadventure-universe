import { describe, expect, it, vi } from "vitest";
import { ChangeAppearanceQuery, SetPlayerDetailsMessage } from "@workadventure/messages";
import type { WokaList, WokaMine } from "@workadventure/messages";
import { resolveAppearance, withoutAppearance } from "../../src/pusher/services/AppearanceChange";
import type { AppearanceSources } from "../../src/pusher/services/AppearanceChange";

const list: WokaList = {
    body: { collections: [{ name: "c", textures: [{ id: "body1", name: "b", url: "body1.png" }] }] },
    hair: { collections: [{ name: "c", textures: [{ id: "hair1", name: "h", url: "hair1.png" }] }] },
    woka: { collections: [{ name: "c", textures: [{ id: "male1", name: "m", url: "male1.png" }] }] },
};

const mine: WokaMine = {
    current: { textures: [{ id: "granted", url: "granted.png" }], wearableHere: true },
    recent: [],
};

function sources(wokaList: WokaList | undefined = list) {
    const mocks = {
        wokaList: vi.fn().mockResolvedValue(wokaList),
        wokaMine: vi.fn().mockResolvedValue(mine),
        companionList: vi.fn().mockResolvedValue([{ name: "c", textures: [{ id: "dog1", url: "dog1.png" }] }]),
    };
    return { mocks, from: mocks satisfies AppearanceSources };
}

const guest = { roomUrl: "https://play.example/@/u/w/r", identifier: "guest-uuid", isLogged: false };
const member = { ...guest, identifier: "sara@example.com", isLogged: true };

const ask = (query: Partial<ChangeAppearanceQuery>, person = guest, from: AppearanceSources = sources().from) =>
    resolveAppearance(ChangeAppearanceQuery.fromPartial(query), person, from, { maxLength: 8, isFixed: false });

describe("a change of name, avatar or companion made in the room", () => {
    it("takes the name trimmed, and nothing else", async () => {
        const { mocks, from } = sources();
        expect(await ask({ name: "  Sara  " }, guest, from)).toEqual({ name: "Sara" });
        expect(mocks.wokaList).not.toHaveBeenCalled();
        expect(mocks.companionList).not.toHaveBeenCalled();
    });

    it.each(["", "   ", "nine chars"])("refuses the name %j", async (name) => {
        await expect(ask({ name })).rejects.toThrow("name");
    });

    it("refuses a very long name at once, before doing anything with it", async () => {
        const name = `a${"\uFE0F\u200D".repeat(50_000)}`;
        const started = performance.now();
        await expect(ask({ name })).rejects.toThrow("name");
        expect(performance.now() - started).toBeLessThan(1000);
    });

    it("refuses any name when the sign-in fixes it", async () => {
        const query = ChangeAppearanceQuery.fromPartial({ name: "Sara" });
        const fixed = { maxLength: 8, isFixed: true };
        await expect(resolveAppearance(query, member, sources().from, fixed)).rejects.toThrow("name");
    });

    it("refuses a picture asked for twice", async () => {
        await expect(ask({ characterTextureIds: ["male1", "male1"] })).rejects.toThrow("avatar");
    });

    it("does not put on the outfit a player wears elsewhere when it may not be worn here", async () => {
        const elsewhere: WokaMine = {
            current: { ...mine.current!, wearableHere: false, reason: "no_access" },
            recent: [],
        };
        const from: AppearanceSources = { ...sources().from, wokaMine: () => Promise.resolve(elsewhere) };
        await expect(ask({ characterTextureIds: ["granted"] }, member, from)).rejects.toThrow("avatar");
    });

    it("looks the pictures up in the list this person may choose from, in the order asked", async () => {
        const { mocks, from } = sources();
        expect(await ask({ characterTextureIds: ["hair1", "body1"] }, guest, from)).toEqual({
            characterTextures: [
                { id: "hair1", url: "hair1.png" },
                { id: "body1", url: "body1.png" },
            ],
        });
        expect(mocks.wokaList).toHaveBeenCalledWith(guest.roomUrl, "guest-uuid");
    });

    it("finds a signed-in player's own outfit that the picker doesn't list", async () => {
        expect(await ask({ characterTextureIds: ["granted"] }, member)).toEqual({
            characterTextures: [{ id: "granted", url: "granted.png" }],
        });
    });

    it("does not give a guest a picture that is not in the list", async () => {
        const { mocks, from } = sources();
        await expect(ask({ characterTextureIds: ["granted"] }, guest, from)).rejects.toThrow("avatar");
        expect(mocks.wokaMine).not.toHaveBeenCalled();
    });

    it("refuses when the list cannot be read, and more layers than an avatar has", async () => {
        const unreadable: AppearanceSources = { ...sources().from, wokaList: () => Promise.resolve(undefined) };
        await expect(ask({ characterTextureIds: ["male1"] }, guest, unreadable)).rejects.toThrow("avatar");
        const many = Array.from({ length: 8 }, () => "male1");
        await expect(ask({ characterTextureIds: many })).rejects.toThrow("avatar");
    });

    it("puts on a listed companion, or none", async () => {
        expect(await ask({ companionTextureId: "dog1" })).toEqual({
            companionTexture: { id: "dog1", url: "dog1.png" },
        });
        expect(await ask({ companionTextureId: "" })).toEqual({ removeCompanion: true });
        await expect(ask({ companionTextureId: "dragon" })).rejects.toThrow("companion");
    });

    it("drops the name, pictures and companion a browser puts in a details message, and keeps the rest", () => {
        const sent = SetPlayerDetailsMessage.fromPartial({
            name: "Someone else",
            characterTextures: [{ id: "x", url: "https://elsewhere.example/x.png" }],
            companionTexture: { id: "y", url: "https://elsewhere.example/y.png" },
            removeCompanion: true,
            outlineColor: 5,
        });
        const kept = withoutAppearance(sent);
        expect(kept.name).toBe("");
        expect(kept.characterTextures).toEqual([]);
        expect(kept.companionTexture).toBeUndefined();
        expect(kept.removeCompanion).toBe(false);
        expect(kept.outlineColor).toBe(5);
    });
});
