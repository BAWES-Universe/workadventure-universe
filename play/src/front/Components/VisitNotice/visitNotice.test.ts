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
    it("is kept for each universe on its own", () => {
        expect(wasVisitNoticeClosed("a")).toBe(false);
        rememberVisitNoticeClosed("a");
        expect(wasVisitNoticeClosed("a")).toBe(true);
        expect(wasVisitNoticeClosed("b")).toBe(false);
    });

    it("never breaks the page when storage is refused", () => {
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new Error("refused");
        });
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("refused");
        });
        expect(() => rememberVisitNoticeClosed("a")).not.toThrow();
        expect(wasVisitNoticeClosed("a")).toBe(false);
    });
});
