import { describe, expect, it } from "vitest";
import { canOfferBringAlong, parseBrickVisit, visitingWith, waitLine } from "../BrickVisit";

describe("what Orbit says about a Brick's visit (#2005)", () => {
    it("reads the three answers, with the place trimmed", () => {
        expect(parseBrickVisit({ state: "none", place: "Universe" })).toEqual({ state: "none", place: "Universe" });
        expect(parseBrickVisit({ state: "none", place: null })).toEqual({ state: "none", place: null });
        expect(parseBrickVisit({ state: "visiting", place: "  Studio  " })).toEqual({
            state: "visiting",
            place: "Studio",
        });
        expect(parseBrickVisit({ state: "blocked", place: "Lobby" })).toEqual({ state: "blocked", place: "Lobby" });
    });

    it("does not make up a place: a visit without one still shows, a blocked place without a name does not", () => {
        expect(parseBrickVisit({ state: "visiting" })).toEqual({ state: "visiting", place: "" });
        expect(parseBrickVisit({ state: "blocked", place: " " })).toBeUndefined();
        expect(parseBrickVisit({ state: "none", place: 4 })).toEqual({ state: "none", place: null });
    });

    it("keeps a long place name short", () => {
        const answer = parseBrickVisit({ state: "visiting", place: "x".repeat(300) });
        expect(answer?.place).toHaveLength(100);
    });

    it("ignores anything that is not an answer", () => {
        expect(parseBrickVisit(undefined)).toBeUndefined();
        expect(parseBrickVisit(null)).toBeUndefined();
        expect(parseBrickVisit("visiting")).toBeUndefined();
        expect(parseBrickVisit({ state: "walking", place: "Universe" })).toBeUndefined();
        expect(parseBrickVisit({ place: "Universe" })).toBeUndefined();
    });
});

describe("when a Brick can be brought along (#2005)", () => {
    it("only a Brick that is on, in a room where nothing walks with the person yet", () => {
        const none = { state: "none", place: "Universe" } as const;
        expect(canOfferBringAlong({ enabled: true }, none)).toBe(true);
        expect(canOfferBringAlong({ enabled: false }, none)).toBe(false);
        expect(canOfferBringAlong({ enabled: true }, undefined)).toBe(false);
        expect(canOfferBringAlong({ enabled: true }, { state: "visiting", place: "Universe" })).toBe(false);
        expect(canOfferBringAlong({ enabled: true }, { state: "blocked", place: "Universe" })).toBe(false);
    });
});

describe("who a visiting Brick walks with, read from its tags (#2005)", () => {
    it("names the person", () => {
        expect(visitingWith(["bot", "visiting:Khalid"])).toBe("Khalid");
        expect(visitingWith(["visiting:  Dana Lee "])).toBe("Dana Lee");
    });

    it("is nobody for any other player", () => {
        expect(visitingWith(undefined)).toBeUndefined();
        expect(visitingWith([])).toBeUndefined();
        expect(visitingWith(["bot", "admin"])).toBeUndefined();
        expect(visitingWith(["visiting:"])).toBeUndefined();
        expect(visitingWith(["visiting:   "])).toBeUndefined();
    });
});

describe("a wait after a host asked it to leave (game #2406)", () => {
    const words = {
        bringAlongWait: ({ name, place, when }: { name: string; place: string; when: string }) =>
            `${name}|${place}|${when}`,
        waitToday: ({ time }: { time: string }) => `today ${time}`,
        waitTomorrow: ({ time }: { time: string }) => `tomorrow ${time}`,
        waitOn: ({ day, time }: { day: string; time: string }) => `${day} ${time}`,
    };
    const now = new Date(2026, 11, 25, 12, 0);
    const line = (at: Date) =>
        waitLine(words, "en-US", { name: "Moss", place: "Souk", retryAt: at.toISOString() }, now).replace(/\s/g, " ");

    it("says today, tomorrow or the date, with the clock time", () => {
        expect(line(new Date(2026, 11, 25, 15, 40))).toBe("Moss|Souk|today 3:40 PM");
        expect(line(new Date(2026, 11, 26, 15, 40))).toBe("Moss|Souk|tomorrow 3:40 PM");
        expect(line(new Date(2026, 11, 28, 9, 5))).toBe("Moss|Souk|December 28 9:05 AM");
    });

    it("reads Orbit's wait only with a place and a time, and offers no Bring along", () => {
        const retryAt = "2026-12-26T15:40:00.000Z";
        expect(parseBrickVisit({ state: "wait", place: "Souk", retryAt })).toEqual({
            state: "wait",
            place: "Souk",
            retryAt,
        });
        expect(parseBrickVisit({ state: "wait", place: "Souk" })).toBeUndefined();
        expect(canOfferBringAlong({ enabled: true }, { state: "wait", place: "Souk", retryAt })).toBe(false);
    });
});
