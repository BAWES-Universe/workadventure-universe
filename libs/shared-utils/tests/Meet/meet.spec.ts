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
