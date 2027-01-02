import { beforeAll, describe, expect, it } from "vitest";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { i18nObject } from "../../../../../i18n/i18n-util";
import arabic from "../../../../../i18n/ar-SA/chat";
import english from "../../../../../i18n/en-US/chat";

// An Arabic reader sees the computer bar, card, jobs, screen and notices in Arabic: ar-SA is laid over en-US, so any key it
// lacks shows in English.
const placeholders = (text: string) =>
    Array.from(text.matchAll(/(?<!\{)\{([a-zA-Z]+)(?::[a-zA-Z]+)?\}(?!\})/g), (found) => found[1]).sort();
type Computer = { brick: { computer: Record<string, string> } };

describe("the computer screens in Arabic", () => {
    const en = (english as unknown as Computer).brick.computer;
    const ar = (arabic as unknown as Computer).brick.computer;

    beforeAll(() => {
        loadLocale("ar-SA");
    });

    it("has Arabic words for every key, with the same things filled in", () => {
        expect(Object.keys(en).filter((key) => !ar[key])).toEqual([]);
        for (const key of Object.keys(en)) {
            // An English {{file|files}} is a plural, not something filled in: Arabic writes its own forms
            expect([key, placeholders(ar[key])]).toEqual([key, placeholders(en[key])]);
            expect([key, /[\u0600-\u06FF]|^\{[a-z]+\} · \{[a-z]+\}$/.test(ar[key])]).toEqual([key, true]);
        }
    });

    it("says how many files without a counted noun, which would need a different word for two", () => {
        const words = i18nObject("ar-SA").chat.brick.computer;
        for (const count of [1, 2, 11]) expect(words.withFiles({ count })).toBe(`الملفات المرفقة: ${count}`);
    });

    it("fills in the lines the bar and the end question are made of", () => {
        const LL = i18nObject("ar-SA");
        expect(LL.chat.brick.computer.stepOf({ done: 2, total: 6 })).toBe("الخطوة 2 من 6");
        expect(LL.chat.brick.computer.stopAll({ count: 3 })).toBe("إيقاف الكل (3)");
        expect(LL.chat.brick.computer.barQueued({ count: 2 })).toBe("2 في الانتظار");
        expect(LL.chat.brick.computer.machine({ name: "Research Brick" })).toBe("حاسوب Research Brick");
        expect(LL.chat.brick.computer.stop()).toBe("إيقاف");
        expect(LL.chat.brick.computer.waitingPay()).toBe("إتمام الدفع");
        expect(LL.chat.brick.memory.close()).toBe("إغلاق");
    });
});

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
