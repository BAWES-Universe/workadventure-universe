import { beforeEach, describe, expect, it } from "vitest";
import { get } from "svelte/store";
import { opensOnHome, roomIdOfUrl, type HomeStartContext } from "../../src/front/Home/HomeStart";
import { lookingInStore, startLookingIn, stopLookingIn, walkedIntoRoom } from "../../src/front/Home/LookIn";

const ROOM = "/@/team/world/room";

const member: HomeStartContext = {
    signedIn: true,
    chatEnabled: true,
    embedded: false,
    returning: true,
    hash: "",
    roomId: ROOM,
    walkedInto: undefined,
};

describe("opensOnHome", () => {
    it("opens a returning member on their chats", () => {
        expect(opensOnHome(member)).toBe(true);
        expect(opensOnHome({ ...member, hash: "#" })).toBe(true);
    });

    it.each<[string, Partial<HomeStartContext>]>([
        ["a guest", { signedIn: false }],
        ["a room without chat", { chatEnabled: false }],
        ["a game inside another page", { embedded: true }],
        ["a first visit, or a link to another room", { returning: false }],
        ["a link to a place in the room", { hash: "#desk" }],
        ["a link to a person", { hash: "#moveToUser=abc" }],
        ["a reload by someone who walked in", { walkedInto: ROOM }],
    ])("puts %s in the room, as ever", (_, change) => {
        expect(opensOnHome({ ...member, ...change })).toBe(false);
    });

    it("looks in a room other than the one walked into", () => {
        expect(opensOnHome({ ...member, walkedInto: "/@/team/world/other" })).toBe(true);
    });
});

describe("roomIdOfUrl", () => {
    it("keeps the path only", () => {
        expect(roomIdOfUrl("https://play.test/@/team/world/room/?a=1#desk")).toBe(ROOM);
        expect(roomIdOfUrl("https://play.test/")).toBe("/");
        expect(roomIdOfUrl("not an address")).toBeUndefined();
    });
});

describe("looking in", () => {
    beforeEach(() => stopLookingIn(ROOM));

    it("remembers the room this tab walked into until the player leaves it", () => {
        expect(get(lookingInStore)).toBe(false);
        expect(walkedIntoRoom()).toBe(ROOM);
        startLookingIn();
        expect(get(lookingInStore)).toBe(true);
        expect(walkedIntoRoom()).toBeUndefined();
    });
});
