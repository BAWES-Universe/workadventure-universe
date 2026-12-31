import { describe, expect, it } from "vitest";
import { changesSince, clockLabel, publishLineOf, publishStateOf, publishWhen } from "./publishState";

const words = { today: "today", yesterday: "yesterday", justNow: "just now" };
const at = "2026-12-08T09:12:00.000Z";

describe("publishStateOf", () => {
    it("has nothing to publish for Just you or the chat", () => {
        expect(publishStateOf({ openScope: "me", published: null, followsLatest: false, latest: 3 })).toEqual({
            kind: "none",
        });
        expect(
            publishStateOf({ openScope: "chat", published: undefined, followsLatest: undefined, latest: 3 })
        ).toEqual({ kind: "none" });
    });

    it("is not published for a link that nothing was published on, never or after Unpublish", () => {
        expect(publishStateOf({ openScope: "link", published: null, followsLatest: false, latest: 3 })).toEqual({
            kind: "notPublished",
        });
        // An Orbit that does not say it yet has no followsLatest: a plain link was published from its first change
        expect(publishStateOf({ openScope: "public", published: null, followsLatest: undefined, latest: 3 })).toEqual({
            kind: "notPublished",
        });
    });

    it("is Every change goes live only for an older link", () => {
        expect(publishStateOf({ openScope: "link", published: null, followsLatest: true, latest: 3 })).toEqual({
            kind: "live",
        });
        expect(publishStateOf({ openScope: "public", published: null, followsLatest: true, latest: 3 })).toEqual({
            kind: "notPublished",
        });
    });

    it("says when the latest has changes that are not published", () => {
        expect(
            publishStateOf({ openScope: "link", published: { version: 3, at }, followsLatest: false, latest: 3 })
        ).toEqual({
            kind: "published",
            version: 3,
            at,
            changes: false,
        });
        expect(
            publishStateOf({ openScope: "link", published: { version: 2, at }, followsLatest: false, latest: 3 })
        ).toMatchObject({
            kind: "published",
            changes: true,
        });
    });

    it("treats a published version that is gone as not published", () => {
        expect(
            publishStateOf({
                openScope: "link",
                published: { version: 2, at, available: false },
                followsLatest: false,
                latest: 3,
            })
        ).toEqual({
            kind: "notPublished",
        });
    });
});

describe("clockLabel", () => {
    it("always uses the 12-hour clock with AM or PM", () => {
        expect(clockLabel(new Date(2026, 11, 8, 9, 12), "en-US")).toBe("9:12 AM");
        expect(clockLabel(new Date(2026, 11, 8, 18, 40), "en-US")).toBe("6:40 PM");
        expect(clockLabel(new Date(2026, 11, 8, 0, 5), "en-US")).toBe("12:05 AM");
        expect(clockLabel(new Date(2026, 11, 8, 12, 0), "de-DE")).toBe("12:00 PM");
    });

    it("uses Arabic digits and the morning and evening words in Arabic", () => {
        expect(clockLabel(new Date(2026, 11, 8, 9, 12), "ar-SA")).toBe("٩:١٢ صباحًا");
        expect(clockLabel(new Date(2026, 11, 8, 18, 40), "ar-SA")).toBe("٦:٤٠ مساءً");
    });
});

describe("publishWhen", () => {
    const now = new Date(2026, 11, 8, 10, 0);
    it("says just now for a moment ago, today with the time, yesterday with the time, and the date after that", () => {
        expect(publishWhen(new Date(2026, 11, 8, 9, 59).toISOString(), "en-US", words, now)).toBe("just now");
        expect(publishWhen(new Date(2026, 11, 8, 9, 12).toISOString(), "en-US", words, now)).toBe("today 9:12 AM");
        expect(publishWhen(new Date(2026, 11, 7, 18, 40).toISOString(), "en-US", words, now)).toBe("yesterday 6:40 PM");
        expect(publishWhen(new Date(2026, 11, 2, 9, 12).toISOString(), "en-US", words, now)).toBe("Dec 2 9:12 AM");
    });

    it("tells a time in the other language with its own digits", () => {
        const arabic = { today: "اليوم", yesterday: "أمس", justNow: "الآن" };
        expect(publishWhen(new Date(2026, 11, 8, 9, 12).toISOString(), "ar-SA", arabic, now)).toBe("اليوم ٩:١٢ صباحًا");
        expect(publishWhen(new Date(2026, 11, 7, 18, 40).toISOString(), "ar-SA", arabic, now)).toBe("أمس ٦:٤٠ مساءً");
        // An older day has the same digits as its clock
        expect(publishWhen(new Date(2026, 11, 2, 9, 12).toISOString(), "ar-SA", arabic, now)).not.toMatch(/[0-9]/);
    });

    it("says nothing for a time that cannot be read", () => {
        expect(publishWhen(undefined, "en-US", words, now)).toBe("");
        expect(publishWhen("not a time", "en-US", words, now)).toBe("");
    });
});

describe("changesSince", () => {
    const versions = [
        { number: 5, summary: "Moved demos", askedByName: "Sara" },
        { number: 4, summary: "Added the list", askedByName: null },
        { number: 3, summary: "Published one", askedByName: "Sara" },
    ];
    it("lists every version after the published one, oldest first", () => {
        expect(changesSince(versions, 3).map((row) => row.number)).toEqual([4, 5]);
        expect(changesSince(versions, 5)).toEqual([]);
    });
    it("lists nothing when nothing was published or the versions are not here yet", () => {
        expect(changesSince(versions, undefined)).toEqual([]);
        expect(changesSince(undefined, 3)).toEqual([]);
    });
});

describe("publishLineOf", () => {
    const base = { published: null, followsLatest: false, version: 5 };
    it("names who sees it in the words of a row of Your artifacts", () => {
        expect(publishLineOf({ ...base, openScope: "me" })).toBe("justYou");
        expect(publishLineOf({ ...base, openScope: "chat" })).toBeUndefined();
        expect(publishLineOf({ ...base, openScope: "link", followsLatest: true })).toBe("live");
        expect(publishLineOf({ ...base, openScope: "link" })).toBe("notPublished");
        expect(publishLineOf({ ...base, openScope: "link", published: { version: 5, at } })).toBe("published");
        expect(publishLineOf({ ...base, openScope: "link", published: { version: 3, at } })).toBe("publishedChanges");
    });
});
