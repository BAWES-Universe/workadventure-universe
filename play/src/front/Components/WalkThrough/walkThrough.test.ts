import { describe, expect, it } from "vitest";
import { walkThroughOf } from "./walkThrough";

const at = (room: string) => `https://play.test/@/bawes/hq/${room}`;

describe("walkThroughOf", () => {
    it("knows a walk-through by its address, and where its buttons lead", () => {
        expect(walkThroughOf(`${at("_try-9b2c-4d-0123456789abcdef")}?x=1#start`)).toEqual({
            mapId: "9b2c-4d",
            back: "/admin/rooms/new?walked=1&pick=1",
            use: "/admin/rooms/new?walked=1&templateMapId=9b2c-4d",
        });
        expect(walkThroughOf(at("_check-map1-0123456789abcdef"))).toEqual({
            mapId: "map1",
            back: "/admin/templates/maps",
        });
    });

    it("leaves every other room alone", () => {
        for (const room of ["lobby", "_try-map1", "_try-map1-nothex0000000000", "try-map1-0123456789abcdef"]) {
            expect(walkThroughOf(at(room))).toBeNull();
        }
        expect(walkThroughOf("not a link")).toBeNull();
    });
});
