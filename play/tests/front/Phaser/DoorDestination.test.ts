import { describe, expect, it } from "vitest";
import { doorLinkName, parseDoorLink, sameRoom } from "../../../src/front/Phaser/Game/Doors/doorDestination";

const HERE = "https://play.example.test/@/acme/office/lobby";

describe("where a door goes", () => {
    it("takes a room address, a full link or a bare site", () => {
        expect(parseDoorLink(" /@/acme/office/cafe ")).toBe("/@/acme/office/cafe");
        expect(parseDoorLink("example.org/meet")).toBe("https://example.org/meet");
        expect(parseDoorLink("https://play.example.test/@/a/b/c")).toBe("https://play.example.test/@/a/b/c");
    });

    it("refuses words and anything that is not a web address", () => {
        for (const text of ["", "lantern", "javascript:alert(1)", "ftp://example.org/x", "two words.com here"]) {
            expect(parseDoorLink(text)).toBeUndefined();
        }
    });

    it("names a room by its own part of the address and anything else by its site", () => {
        expect(doorLinkName("/@/acme/office/caf%C3%A9", HERE)).toBe("café");
        expect(doorLinkName("https://example.org/meet", HERE)).toBe("example.org");
        expect(doorLinkName("/~/acme/cafe/map.wam", HERE)).toBe("cafe");
        expect(doorLinkName("/~/acme/cafe.wam", HERE)).toBe("cafe");
    });

    it("knows the same room however it is written", () => {
        expect(sameRoom("/@/acme/office/lobby/", HERE, HERE)).toBe(true);
        expect(sameRoom("/@/acme/office/cafe", HERE, HERE)).toBe(false);
    });
});
