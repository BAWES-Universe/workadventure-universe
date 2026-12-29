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
        expect(get(yourPlaceStore)).toBe(ROOM);
    });

    it("stays closed once closed, however the room's address ends", () => {
        showYourPlace(ROOM, ["place-owner"]);
        closeYourPlaceCard();
        expect(get(yourPlaceStore)).toBeUndefined();
        showYourPlace(`${ROOM}#start`, ["place-owner"]);
        expect(get(yourPlaceStore)).toBeUndefined();
    });
});
