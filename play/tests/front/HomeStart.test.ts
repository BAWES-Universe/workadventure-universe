import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import {
    openedUniverseBefore,
    opensOnHome,
    pageWasReloaded,
    rememberOpenedUniverse,
    roomIdOfUrl,
    type HomeStartContext,
} from "../../src/front/Home/HomeStart";
import {
    lookedInBefore,
    lookingInStore,
    startLookingIn,
    stopLookingIn,
    walkedIntoRoom,
} from "../../src/front/Home/LookIn";

const ROOM = "/@/team/world/room";

const member: HomeStartContext = {
    signedIn: true,
    chatEnabled: true,
    embedded: false,
    returning: true,
    hash: "",
    roomId: ROOM,
    openedNow: false,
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
        ["a first visit, or a link to a room", { returning: false }],
        ["a link to a place in the room", { hash: "#desk" }],
        ["a link to a person", { hash: "#moveToUser=abc" }],
        ["a reload by someone who walked in", { walkedInto: ROOM }],
    ])("puts %s in the room, as ever", (_, change) => {
        expect(opensOnHome({ ...member, ...change })).toBe(false);
    });

    it("opens on the chats when Universe itself is opened again in the tab that walked in", () => {
        expect(opensOnHome({ ...member, openedNow: true, walkedInto: ROOM })).toBe(true);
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

describe("pageWasReloaded", () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([
        ["navigate", false],
        ["reload", true],
        ["back_forward", true],
    ])("tells a link (%s) from a page loaded again", (type, reloaded) => {
        vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type } as unknown as PerformanceEntry]);
        expect(pageWasReloaded()).toBe(reloaded);
    });

    it("takes a browser that does not say for a link", () => {
        vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
        expect(pageWasReloaded()).toBe(false);
    });
});

describe("looking in", () => {
    beforeEach(() => stopLookingIn(ROOM));

    it("remembers the room this tab walked into until the player leaves it", () => {
        expect(get(lookingInStore)).toBe(false);
        expect(walkedIntoRoom()).toBe(ROOM);
        expect(lookedInBefore()).toBe(false);
        startLookingIn();
        expect(get(lookingInStore)).toBe(true);
        expect(walkedIntoRoom()).toBeUndefined();
        expect(lookedInBefore()).toBe(true);
    });
});

describe("signing in on the first page", () => {
    it("still knows that Universe itself was opened, once", () => {
        expect(openedUniverseBefore()).toBe(false);
        rememberOpenedUniverse();
        expect(openedUniverseBefore()).toBe(true);
        expect(openedUniverseBefore()).toBe(false);
    });
});
