import { describe, expect, it } from "vitest";
import { get } from "svelte/store";
import { parsePlaces, partnerPlaces, worldInitials } from "../PartnerPlaces";

const places = { universes: 1, worlds: 2, shared: [{ id: "w1", name: "Office", universe: "Bawes" }] };

describe("a person's places", () => {
    it("reads Orbit's answer and drops what isn't a world", () => {
        expect(parsePlaces({ ...places, shared: [...places.shared, { id: 3 }, null] })).toEqual(places);
        expect(parsePlaces({ universes: -1, worlds: "2", shared: [] })).toEqual({
            universes: 0,
            worlds: 0,
            shared: [],
        });
        expect(parsePlaces(null)).toBeUndefined();
        expect(parsePlaces({ error: "Unauthorized" })).toBeUndefined();
    });

    it("makes two letters for a world's tile", () => {
        expect(worldInitials("Bawes HQ")).toBe("BH");
        expect(worldInitials("playground")).toBe("PL");
        expect(worldInitials("")).toBe("");
    });

    it("keeps what was seen last while Orbit is asked again and does not answer", async () => {
        const stop = partnerPlaces("kept", () => Promise.resolve(places)).subscribe(() => undefined);
        await Promise.resolve();
        await Promise.resolve();
        stop();
        expect(get(partnerPlaces("kept", () => Promise.resolve(null)))).toEqual(places);
    });
});
