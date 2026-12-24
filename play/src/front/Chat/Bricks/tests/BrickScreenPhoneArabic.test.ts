import { describe, expect, it } from "vitest";
import arabic from "../../../../i18n/ar-SA/chat";
import english from "../../../../i18n/en-US/chat";

// The computer screen on a phone (zoom, full screen, touch) in Arabic: ar-SA is laid over en-US, so a key it lacks shows in English.
const PHONE_KEYS = [
    "watchingLabel",
    "fit",
    "fitZoomed",
    "fullScreen",
    "leaveFullScreen",
    "hintWatchTap",
    "hintWatchZoom",
    "hintWatchTake",
    "hintControlTap",
    "hintControlDrag",
    "hintControlType",
    "gotIt",
    "watchTapNote",
    "turnSideways",
    "inControlTop",
    "inControlTopLine",
    "handBackShort",
    "keyboard",
    "keyboardHide",
    "keyEsc",
    "keyTab",
    "keyEnter",
    "typeNote",
    "rightClick",
    "typeBoxLabel",
    "screenMap",
];
const placeholders = (text: string) =>
    Array.from(text.matchAll(/(?<!\{)\{([a-zA-Z]+)(?::[a-zA-Z]+)?\}(?!\})/g), (found) => found[1]).sort();
type Computer = { brick: { computer: Record<string, string> } };

describe("the computer screen on a phone, in Arabic", () => {
    const en = (english as unknown as Computer).brick.computer;
    const ar = (arabic as unknown as Computer).brick.computer;

    it("has Arabic words for every phone key, with the same things filled in", () => {
        for (const key of PHONE_KEYS) {
            expect([key, typeof en[key]]).toEqual([key, "string"]);
            expect([key, placeholders(ar[key] ?? "")]).toEqual([key, placeholders(en[key])]);
            expect([key, /[\u0600-\u06FF]/.test(ar[key] ?? "")]).toEqual([key, true]);
        }
    });
});
