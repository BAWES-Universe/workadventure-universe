import { describe, expect, it } from "vitest";
import arabic from "../../../../../i18n/ar-SA/chat";
import english from "../../../../../i18n/en-US/chat";

/** The job's Stop and Cancel buttons, and the sheet each opens (ComputerEndAsk). */
const KEYS = [
    "stop",
    "cancel",
    "cancelJob",
    "keepIt",
    "keepThem",
    "stopAll",
    "askCancelOne",
    "askEndsHere",
    "askStopAll",
    "askStopsNow",
    "askEndsTooPaused",
    "askEndsTooWaiting",
    "askFilesKept",
    "askJustOne",
] as const;

const words = (chat: unknown, key: string) =>
    (chat as { brick?: { computer?: Record<string, string> } }).brick?.computer?.[key] ?? "";
const slots = (text: string) => (text.match(/\{\w+/g) ?? []).sort();

describe("Stopping and cancelling a computer job, in Arabic", () => {
    it.each(KEYS)("has its own words for %s, with the same values in them", (key) => {
        expect(words(arabic, key)).toMatch(/\p{Script=Arabic}/u);
        expect(slots(words(arabic, key))).toEqual(slots(words(english, key)));
    });
});
