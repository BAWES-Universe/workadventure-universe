import { describe, expect, it } from "vitest";
import { cleanGuestName, isMeetReaction, parseMeetParticipantInfo } from "../../src/Meet/meet";

describe("cleanGuestName", () => {
    it("drops what could disguise or break a name", () => {
        expect(cleanGuestName("  Sa\u202Era\n\t Ali\u0007 ", 32)).toBe("Sa ra Ali");
        expect(cleanGuestName("\u200B\u200F\u2066", 32)).toBe("");
    });

    it("keeps names as their languages write them", () => {
        expect(cleanGuestName("سارة", 32)).toBe("سارة");
        // The zero width non-joiner is part of Persian spelling
        expect(cleanGuestName("می\u200Cرود", 32)).toBe("می\u200Cرود");
    });

    it("drops what draws nothing, and needs something to see", () => {
        for (const unseen of [
            "\u3164",
            "\u115F\u1160\uFFA0",
            "\u00AD\u2062\u180E",
            "\u200C\u200D",
            "\u034F\uFE0F",
            "\u2800 \u{E0041}",
            "\u0301",
        ]) {
            expect(cleanGuestName(unseen, 32)).toBe("");
        }
        expect(cleanGuestName("Sa\u3164ra\u00AD", 32)).toBe("Sara");
    });

    it("keeps the zero width joiners inside words only", () => {
        expect(cleanGuestName("\u200DSara\u200C \u200C Ali\u200D", 32)).toBe("Sara Ali");
        expect(cleanGuestName("Sa\u200D\u200D\u200Cra", 32)).toBe("Sa\u200Dra");
        expect(cleanGuestName("👩\u200D💻", 32)).toBe("👩\u200D💻");
        expect(cleanGuestName("❤\uFE0F", 32)).toBe("❤\uFE0F");
        // A cut that lands after a joiner does not leave it hanging
        expect(cleanGuestName("ab\u200Dcd", 3)).toBe("ab");
    });

    it("cuts by character, never through one", () => {
        expect(cleanGuestName("ab😂cd", 3)).toBe("ab😂");
    });
});

describe("parseMeetParticipantInfo", () => {
    it("reads what the server writes, and nothing else", () => {
        expect(parseMeetParticipantInfo('{"role":"host"}')).toEqual({ role: "host" });
        expect(parseMeetParticipantInfo('{"role":"guest","guestId":"a"}')).toEqual({ role: "guest", guestId: "a" });
        expect(parseMeetParticipantInfo('{"role":"admin"}')).toBeUndefined();
        expect(parseMeetParticipantInfo("not json")).toBeUndefined();
        expect(parseMeetParticipantInfo(undefined)).toBeUndefined();
    });
});

describe("isMeetReaction", () => {
    it("lets only the offered reactions through", () => {
        expect(isMeetReaction("👍")).toBe(true);
        expect(isMeetReaction("<img>")).toBe(false);
        expect(isMeetReaction(3)).toBe(false);
    });
});
