import { beforeAll, describe, expect, it } from "vitest";
import type { LivePerson } from "../../../src/front/Home/LivePlaces";
import { listNames, sayHour, sayHowLong, sayWhen, whoIsIn } from "../../../src/front/Home/placeWords";
import { withAppDigits } from "../../../src/front/Utils/appDigits";
import type { TranslationFunctions } from "../../../src/i18n/i18n-types";
import { i18nObject } from "../../../src/i18n/i18n-util";
import { loadLocaleAsync } from "../../../src/i18n/i18n-util.async";

const named = (...names: string[]) => names.map((name) => ({ name } as LivePerson));

describe("words about a place", () => {
    let LL: TranslationFunctions;
    beforeAll(async () => {
        await loadLocaleAsync("en-US");
        LL = i18nObject("en-US");
    });

    it("says who is in, with names for one or two of them", () => {
        expect(whoIsIn(LL, { people: [], count: 0 })).toBe("Quiet right now");
        expect(whoIsIn(LL, { people: named("Sara"), count: 1 })).toBe("Sara");
        expect(whoIsIn(LL, { people: named("Sara", "Dana"), count: 2 })).toBe("Sara, Dana");
        expect(whoIsIn(LL, { people: named("Sara", "Dana"), count: 5 })).toBe("Sara, Dana and 3 more");
    });

    it("counts people without a name, and never counts the one reading as another", () => {
        expect(whoIsIn(LL, { people: [], count: 4 })).toBe("4 here");
        expect(whoIsIn(LL, { people: named("Sara"), count: 3 })).toBe("3 here");
        expect(whoIsIn(LL, { people: named("Sara"), count: 2, you: true })).toBe("Sara");
    });

    it("never says that one more is there where the one name fits", () => {
        const more = (count: number) => `${count} more`;
        expect(listNames(["Sara", "Dana", "Omar"], "en-US", more)).toBe("Sara, Dana, and Omar");
        expect(listNames(["Sara", "Dana", "Omar", "Noor"], "en-US", more)).toBe("Sara, Dana, and 2 more");
    });

    it("names only who may be named, and counts the others with the rest", () => {
        const more = (count: number) => `${count} more`;
        expect(listNames(["Sara", "Dana"], "en-US", more, { unnamed: 1 })).toBe("Sara, Dana, and 1 more");
        expect(listNames(["Sara", "Dana", "Omar"], "en-US", more, { unnamed: 1 })).toBe("Sara, Dana, and 2 more");
        expect(listNames([], "en-US", more, { unnamed: 3 })).toBe("3 more");
    });

    it("counts in words where a language has them", async () => {
        await loadLocaleAsync("ar-SA");
        const words = i18nObject("ar-SA").home.space;
        expect([1, 2, 3, 11, 100].map((count) => words.roomCount(count))).toEqual([
            "غرفة واحدة",
            "غرفتان",
            "3 غرف",
            "11 غرفة",
            "100 غرفة",
        ]);
        expect([1, 2].map((count) => LL.home.space.roomCount(count))).toEqual(["1 room", "2 rooms"]);
    });

    it("writes hours with the digits of the counts next to them", () => {
        expect(sayHour(9, withAppDigits("ar-SA"))).toMatch(/\d/);
        // Asked twice, it is the same language still.
        expect(withAppDigits(withAppDigits("ar-SA"))).toBe(withAppDigits("ar-SA"));
        const now = Date.parse("2026-12-23T12:30:00Z");
        expect(sayWhen(LL, "2026-12-23T12:00:00Z", withAppDigits("en-US"), now)).toMatch(/^\d{1,2}:00 [AP]M$/);
    });

    it("says how long ago, and nothing where nobody came", () => {
        const now = Date.parse("2026-12-23T12:00:00Z");
        expect(sayHowLong(LL, null, "en-US", now)).toBe("–");
        expect(sayHowLong(LL, "2026-12-23T11:59:30Z", "en-US", now)).toBe("Now");
        expect(sayHowLong(LL, "2026-12-23T11:40:00Z", "en-US", now)).toBe("20 min");
        expect(sayHowLong(LL, "2026-12-23T09:00:00Z", "en-US", now)).toBe("3 hr");
        expect(sayHowLong(LL, "2026-12-21T09:00:00Z", "en-US", now)).toBe("2 days");
        expect(sayHour(null, "en-US")).toBe("–");
    });
});
