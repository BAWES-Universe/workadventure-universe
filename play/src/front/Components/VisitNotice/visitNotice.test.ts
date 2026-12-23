// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { rememberVisitNoticeClosed, universeOfRoom, wasVisitNoticeClosed } from "./visitNotice";

afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
});

describe("universeOfRoom", () => {
    it("reads the universe of a universe's room, and nothing for other rooms", () => {
        expect(universeOfRoom("https://play.example/@/bawes/office/lobby")).toBe("bawes");
        expect(universeOfRoom("https://play.example/_/global/maps.example/map.tmj")).toBeUndefined();
        expect(universeOfRoom("https://play.example/~/maps/a.wam")).toBeUndefined();
        expect(universeOfRoom("not a url")).toBeUndefined();
        expect(universeOfRoom(undefined)).toBeUndefined();
    });
});

describe("the note's memory", () => {
    it("is kept for each person and universe on its own", () => {
        expect(wasVisitNoticeClosed("a", "me")).toBe(false);
        rememberVisitNoticeClosed("a", "me");
        expect(wasVisitNoticeClosed("a", "me")).toBe(true);
        expect(wasVisitNoticeClosed("b", "me")).toBe(false);
        expect(wasVisitNoticeClosed("a", "someone-else")).toBe(false);
    });

    it("never breaks the page when storage is refused", () => {
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new Error("refused");
        });
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("refused");
        });
        expect(() => rememberVisitNoticeClosed("a", "me")).not.toThrow();
        expect(wasVisitNoticeClosed("a", "me")).toBe(false);
    });
});
