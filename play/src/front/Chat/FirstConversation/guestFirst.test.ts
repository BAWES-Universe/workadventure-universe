import { afterEach, describe, expect, it, vi } from "vitest";
import {
    isGuestBrickContact,
    GUEST_BRICK_CONTACT,
    roomPicture,
    talksToBrickFirst,
    type GuestArrival,
} from "./guestFirst";

const arrival = (
    over: Partial<GuestArrival> = {},
    address = "https://play.test/_/global/maps.test/x"
): GuestArrival => ({
    url: new URL(address),
    room: { isChatEnabled: true, authenticationMandatory: false },
    orbitUrl: "https://orbit.test",
    signedIn: false,
    named: false,
    hasAvatar: false,
    embedded: false,
    ...over,
});

describe("who talks to a Brick before being asked anything", () => {
    it("is a guest who would be asked for a name or an avatar first", () => {
        expect(talksToBrickFirst(arrival())).toBe(true);
        expect(talksToBrickFirst(arrival({ named: true }))).toBe(true);
        expect(talksToBrickFirst(arrival({ hasAvatar: true }))).toBe(true);
    });

    it.each([
        ["a guest who has both", { named: true, hasAvatar: true }],
        ["a member", { signedIn: true }],
        ["a room inside another site's page", { embedded: true }],
        ["an install without Orbit", { orbitUrl: undefined }],
        ["a room that needs an account", { room: { isChatEnabled: true, authenticationMandatory: true } }],
        ["a room without chat", { room: { isChatEnabled: false, authenticationMandatory: false } }],
        [
            "a room that is over",
            { room: { isChatEnabled: true, authenticationMandatory: false, expireOn: new Date(0) } },
        ],
    ])("is not %s", (_who, over) => {
        expect(talksToBrickFirst(arrival(over))).toBe(false);
    });

    it.each([
        "https://play.test/_/global/maps.test/x?invite=a",
        "https://play.test/_/global/maps.test/x#moveToUser=a",
        "https://play.test/_/global/maps.test/x#moveToUser=a&moveToAvatar=3",
        "https://play.test/_/global/maps.test/x#start&moveTo=3,4",
        "https://play.test/_/global/maps.test/x#&moveTo=3,4",
        "https://play.test/_/global/maps.test/x?visit=a",
        "https://play.test/@/team/world/room#moveTo=3,4",
        "https://play.test/login",
    ])("leaves a link that goes somewhere else alone: %s", (address) => {
        expect(talksToBrickFirst(arrival({}, address))).toBe(false);
    });

    it("shows the Brick first on the plain room address Copy link gives, with or without an entry point", () => {
        expect(talksToBrickFirst(arrival({}, "https://play.test/@/team/world/room#start"))).toBe(true);
        expect(talksToBrickFirst(arrival({}, "https://play.test/"))).toBe(true);
    });

    it("knows the Brick for guests from any other chat", () => {
        expect(isGuestBrickContact(GUEST_BRICK_CONTACT)).toBe(true);
        expect(isGuestBrickContact({ kind: "brick", id: "other" })).toBe(false);
    });
});

describe("the room's picture on a guest's first screen", () => {
    afterEach(() => vi.unstubAllGlobals());
    const wam = (body: unknown, ok = true) =>
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok, json: () => Promise.resolve(body) }));

    it("is the map's own thumbnail, read beside the map's address", async () => {
        wam({ metadata: { thumbnail: "pictures/a.png" } });
        expect(await roomPicture("https://maps.test/room/map.wam")).toBe("https://maps.test/room/pictures/a.png");
    });

    it.each([
        ["no thumbnail", { metadata: {} }, true],
        ["an address that is not a web one", { metadata: { thumbnail: "javascript:alert(1)" } }, true],
        ["a map that can't be read", {}, false],
    ])("is none with %s", async (_what, body, ok) => {
        wam(body, ok);
        expect(await roomPicture("https://maps.test/room/map.wam")).toBeUndefined();
    });

    it("is none for a room with no map file, or when the fetch fails", async () => {
        expect(await roomPicture(undefined)).toBeUndefined();
        vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
        expect(await roomPicture("https://maps.test/room/map.wam")).toBeUndefined();
    });
});
