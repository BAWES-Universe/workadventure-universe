import { describe, it, expect } from "vitest";
import { callMessage, lineOf, finishedLine } from "./CallHistory";

describe("direct chat call lines", () => {
    it("uses one deterministic transaction even if the caller reloads or changes language", () => {
        const missed = {
            callId: "example",
            chatId: "@fern:example.invalid",
            callerName: "Fern",
            missed: true,
            durationMs: 0,
        };
        const line = callMessage(missed, false);
        expect(line.body).toBe("Missed call from Fern");
        expect(callMessage({ ...missed }, true).txnId).toBe(line.txnId);
        expect(callMessage({ ...missed, callId: "another" }, false).txnId).not.toBe(line.txnId);
        expect(JSON.stringify(line)).not.toContain(missed.chatId);
        expect(lineOf(line["universe.call"])).toEqual({ missed: true, durationMs: 0 });
    });
    it("ignores a suggested callback target, malformed or negative durations", () => {
        expect(lineOf({ missed: true, durationMs: 0, target: "other" })).toEqual({ missed: true, durationMs: 0 });
        expect(lineOf({ missed: true, durationMs: -1 })).toBeUndefined();
        expect(lineOf({ missed: "yes", durationMs: 0 })).toBeUndefined();
        expect(finishedLine(240000, false)).toBe("Private call, 4 minutes");
    });
});
