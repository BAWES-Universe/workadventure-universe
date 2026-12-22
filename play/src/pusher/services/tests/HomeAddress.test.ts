import { describe, expect, it } from "vitest";
import { markedAsHome, withoutHomeMark } from "../HomeAddress";

describe("opening Universe's own address in a browser", () => {
    const START_ROOM = "https://play.test/@/default/default/default";

    it("marks the start room that / sends the browser to", () => {
        expect(markedAsHome("https://play.test/", START_ROOM)).toBe(`${START_ROOM}?home=1`);
        // Behind a proxy the page's own address can miss the https.
        expect(markedAsHome("http://play.test/", START_ROOM)).toBe(`${START_ROOM}?home=1`);
        expect(markedAsHome("https://play.test/?a=1", "/@/default/default/default")).toBe(`${START_ROOM}?home=1`);
    });

    it("leaves every other redirect as it is", () => {
        const other = "https://elsewhere.test/@/default/default/default";
        expect(markedAsHome("https://play.test/@/old/room/name", START_ROOM)).toBe(START_ROOM);
        expect(markedAsHome("https://play.test/", other)).toBe(other);
        expect(markedAsHome("https://play.test/", "https://play.test/")).toBe("https://play.test/");
        expect(markedAsHome("not an address", START_ROOM)).toBe(START_ROOM);
    });

    it("takes the mark off for Orbit, and nothing else", () => {
        expect(withoutHomeMark(`${START_ROOM}?home=1`)).toBe(START_ROOM);
        expect(withoutHomeMark(`${START_ROOM}?token=abc&home=1`)).toBe(`${START_ROOM}?token=abc`);
        expect(withoutHomeMark(`${START_ROOM}?token=a%20b`)).toBe(`${START_ROOM}?token=a%20b`);
    });
});
