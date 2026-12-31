import { describe, expect, it } from "vitest";
import {
    hereLine,
    othersInOrder,
    parseRoomCardAnswer,
    pointsAtSpot,
    presenceIn,
    readRoomLink,
    type RoomPerson,
} from "../RoomCard";

const GAME = "https://universe.example";

describe("readRoomLink", () => {
    it("reads a room link on this game's address, keeping where to arrive", () => {
        expect(readRoomLink(`${GAME}/@/bawes/bawes/diwaniya#from-door`, GAME)).toEqual({
            url: `${GAME}/@/bawes/bawes/diwaniya#from-door`,
            path: "/@/bawes/bawes/diwaniya",
        });
        expect(readRoomLink(`${GAME}/@/a/b/c/`, GAME)?.path).toBe("/@/a/b/c");
    });

    it("reads an address the message box wrote with &amp;", () => {
        expect(readRoomLink(`${GAME}/@/a/b/c#moveToUser=u&amp;moveToAvatar=3`, GAME)?.url).toBe(
            `${GAME}/@/a/b/c#moveToUser=u&moveToAvatar=3`
        );
    });

    it("tells a spot in the room from the room", () => {
        expect(pointsAtSpot(`${GAME}/@/a/b/c`)).toBe(false);
        expect(pointsAtSpot(`${GAME}/@/a/b/c#start`)).toBe(false);
        expect(pointsAtSpot(`${GAME}/@/a/b/c#stage`)).toBe(true);
        expect(pointsAtSpot(`${GAME}/@/a/b/c#start&moveTo=3,4`)).toBe(true);
        expect(pointsAtSpot(`${GAME}/@/a/b/c#moveToUser=u`)).toBe(true);
    });

    it.each([
        "https://elsewhere.example/@/a/b/c",
        `${GAME}/@/a/b`,
        `${GAME}/@/a/b/c/d`,
        `${GAME}/_/global/maps.example/map.tmj`,
        `${GAME}/@/a/b/c?token=secret`,
        `${GAME}/@/a/b/c#start&emailInvite=abc`,
        "https://user@universe.example/@/a/b/c",
        "not a link",
    ])("leaves %s as it is", (url) => {
        expect(readRoomLink(url, GAME)).toBeUndefined();
    });
});

describe("parseRoomCardAnswer", () => {
    const open = {
        status: "open",
        room: { id: "r1", name: " Diwaniya " },
        world: { name: "BAWES World" },
        universe: { name: "BAWES Universe" },
        pictureUrl: "https://files.example/p.png",
        mapUrl: "https://storage.example/play/bawes/bawes/diwaniya.wam",
    };

    it("reads Orbit's answers", () => {
        expect(parseRoomCardAnswer(open)).toEqual({
            status: "open",
            roomId: "r1",
            room: "Diwaniya",
            world: "BAWES World",
            universe: "BAWES Universe",
            pictureUrl: "https://files.example/p.png",
            mapUrl: "https://storage.example/play/bawes/bawes/diwaniya.wam",
        });
        expect(parseRoomCardAnswer({ status: "unavailable" })).toEqual({ status: "unavailable" });
        expect(parseRoomCardAnswer({ status: "sign_in" })).toEqual({ status: "sign_in" });
    });

    it("takes only an https picture", () => {
        expect(parseRoomCardAnswer({ ...open, pictureUrl: "javascript:alert(1)" })).toMatchObject({
            pictureUrl: undefined,
        });
    });

    it("reads an Orbit that names no file and no universe", () => {
        const before = { ...open, universe: undefined, mapUrl: undefined };
        expect(parseRoomCardAnswer(before)).toMatchObject({ room: "Diwaniya", universe: "", mapUrl: undefined });
        expect(parseRoomCardAnswer({ ...open, mapUrl: "file:///etc/passwd" })).toMatchObject({ mapUrl: undefined });
    });

    it.each([undefined, null, {}, { error: "Unauthorized" }, { status: "open" }, { ...open, room: { id: "r1" } }])(
        "is nothing for %j",
        (value) => {
            expect(parseRoomCardAnswer(value)).toBeUndefined();
        }
    );
});

const person = (name: string, more: Partial<RoomPerson> = {}): RoomPerson => ({
    uuid: name,
    name,
    woka: [],
    you: false,
    friend: false,
    ...more,
});

describe("presenceIn", () => {
    const view = {
        available: true,
        places: [{ roomId: "r1", count: 3, people: [person("Omar")] }],
        botRooms: [{ roomId: "bots", count: 0, people: [] }],
    };

    it("finds the room", () => {
        expect(presenceIn(view, "r1")).toEqual({ count: 3, people: [person("Omar")] });
        expect(presenceIn(view, "bots")).toEqual({ count: 0, people: [] });
    });

    it("says a room the view leaves out is empty", () => {
        expect(presenceIn(view, "r2")).toEqual({ count: 0, people: [] });
    });

    it("says nothing when there is no view to read", () => {
        expect(presenceIn(undefined, "r1")).toBeUndefined();
        expect(presenceIn(null, "r1")).toBeUndefined();
        expect(presenceIn({ available: false, places: [] }, "r1")).toBeUndefined();
        expect(presenceIn({ error: "Unauthorized" }, "r1")).toBeUndefined();
    });
});

describe("who is there", () => {
    const people = [person("Noor"), person("Me", { you: true }), person("Omar", { friend: true }), person("Khalid")];

    it("puts the sender first, then friends, and leaves the reader out", () => {
        expect(othersInOrder(people, "Khalid").map((p) => p.name)).toEqual(["Khalid", "Omar", "Noor"]);
    });

    it("names up to three", () => {
        expect(hereLine({ count: 4, people }, "Khalid")).toEqual({ kind: "names", names: ["Khalid", "Omar", "Noor"] });
    });

    it("counts the rest, people without a name included", () => {
        expect(hereLine({ count: 6, people }, undefined)).toEqual({
            kind: "andOthers",
            names: ["Omar", "Noor"],
            rest: 3,
        });
        expect(hereLine({ count: 3, people: [person("Omar")] }, undefined)).toEqual({
            kind: "andOthers",
            names: ["Omar"],
            rest: 2,
        });
    });

    it("says nobody only for an empty room", () => {
        expect(hereLine({ count: 0, people: [] }, undefined)).toEqual({ kind: "nobody" });
        expect(hereLine({ count: 1, people: [person("Me", { you: true })] }, undefined)).toEqual({ kind: "none" });
        expect(hereLine({ count: 2, people: [] }, undefined)).toEqual({ kind: "none" });
    });
});
