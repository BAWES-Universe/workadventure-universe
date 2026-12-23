import { describe, expect, it, vi } from "vitest";
import type { WokaData } from "../../../src/front/Components/Woka/WokaTypes";
import { anyOther, canBeWorn, QUICK_AVATARS, quickAvatars, withWorn } from "../../../src/front/Home/FirstLooks";

vi.hoisted(() => Object.assign(window, { env: {} }));

const collection = (name: string, ids: string[]) => ({
    name,
    position: 0,
    textures: ids.map((id, position) => ({ id, name: id, url: `${id}.png`, position })),
});
const everyones = Array.from({ length: 12 }, (_, i) => `man${i}`);
const nothing = { collections: [] };
const catalog: WokaData = {
    eyes: nothing,
    clothes: nothing,
    hat: nothing,
    accessory: nothing,
    woka: { collections: [collection("default", everyones), collection("members", ["gold"])] },
    body: { collections: [collection("default", ["body1"])] },
    hair: { collections: [collection("default", ["hair1"])] },
};

describe("the avatars of the first page", () => {
    it("offers a few of those everyone can wear, each once", () => {
        const row = quickAvatars(catalog);
        expect(row).toHaveLength(QUICK_AVATARS);
        expect(new Set(row.flat()).size).toBe(QUICK_AVATARS);
        expect(row.flat().every((id) => everyones.includes(id))).toBe(true);
    });

    it("does not give every new person the same ones", () => {
        expect(quickAvatars(catalog, () => 0)[0]).toEqual(["man0"]);
        expect(quickAvatars(catalog, () => 0.99)[0]).toEqual(["man11"]);
    });

    it("has nothing to offer where there are none", () => {
        expect(quickAvatars({ ...catalog, woka: nothing })).toEqual([]);
    });

    it("shows the one that is worn, picked elsewhere or built from parts, without moving the others", () => {
        const row = quickAvatars(catalog);
        expect(withWorn(row, row[3])).toBe(row);
        const built = withWorn(row, ["body1", "hair1"]);
        expect(built[0]).toEqual(["body1", "hair1"]);
        expect(built).toHaveLength(QUICK_AVATARS);
        expect(withWorn(row, [])).toBe(row);
    });

    it("knows an avatar this room does not have", () => {
        expect(canBeWorn(["gold"], catalog)).toBe(true);
        expect(canBeWorn(["body1", "hair1"], catalog)).toBe(true);
        expect(canBeWorn(["body1", "gone"], catalog)).toBe(false);
        expect(canBeWorn([], catalog)).toBe(false);
    });

    it("picks another one than now", () => {
        expect(anyOther(["a", "b"], "a", () => 0)).toBe("b");
        expect(anyOther(["a"], "a")).toBeUndefined();
    });
});
