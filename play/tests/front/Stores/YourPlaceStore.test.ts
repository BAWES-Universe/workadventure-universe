import { get } from "svelte/store";
import { beforeEach, describe, expect, it } from "vitest";
import {
    closeYourPlaceCard,
    leaveYourPlace,
    showYourPlace,
    yourPlaceStore,
} from "../../../src/front/Stores/YourPlaceStore";

const ROOM = "https://play.example.test/@/sara/main/my-place";

describe("the card for your own place", () => {
    beforeEach(() => {
        localStorage.clear();
        leaveYourPlace();
    });

    it("shows to the person whose place it is, and to nobody else", () => {
        showYourPlace(ROOM, ["member"]);
        expect(get(yourPlaceStore)).toBeUndefined();
        showYourPlace(ROOM, ["member", "place-owner"]);
        expect(get(yourPlaceStore)).toEqual({ roomUrl: ROOM, membersOnly: false });
    });

    it("says members only only while the room is closed to others, visit by visit", () => {
        for (const [tags, membersOnly] of [
            [["place-owner", "place-members-only"], true],
            [["place-owner"], false],
            [["place-owner", "place-members-only"], true],
        ] as const) {
            leaveYourPlace();
            showYourPlace(ROOM, [...tags]);
            expect(get(yourPlaceStore)?.membersOnly).toBe(membersOnly);
        }
    });

    it("stays closed once closed, however the room's address ends", () => {
        showYourPlace(ROOM, ["place-owner"]);
        closeYourPlaceCard();
        expect(get(yourPlaceStore)).toBeUndefined();
        showYourPlace(`${ROOM}#start`, ["place-owner"]);
        expect(get(yourPlaceStore)).toBeUndefined();
    });
});
