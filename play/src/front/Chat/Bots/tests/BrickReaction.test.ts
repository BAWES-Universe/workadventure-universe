import { describe, expect, it } from "vitest";
import { cueForReply, type ReplyFacts } from "../BrickReaction";

const reply = (over: Partial<ReplyFacts> = {}): ReplyFacts => ({
    failed: false,
    waiting: false,
    hadWork: false,
    allOk: false,
    ...over,
});

describe("what a Brick's tile plays when a reply ends", () => {
    it("is calm for an ordinary reply, and looks up once", () => {
        expect(cueForReply(reply({ mood: "content" }), false)).toBe("up");
        expect(cueForReply(reply(), false)).toBe("up");
    });

    it("is playful only when the person jokes, teases, says goodbye or is very happy, on a reply with no steps", () => {
        expect(cueForReply(reply({ mood: "cheeky" }), false)).toBe("hop");
        expect(cueForReply(reply({ mood: "waving" }), false)).toBe("hop");
        expect(cueForReply(reply({ mood: "happy" }), false)).toBe("hop");
    });

    it("stays calm when the person sounds upset", () => {
        for (const mood of ["puzzled", "worried", "unimpressed", "annoyed"]) {
            expect(cueForReply(reply({ mood }), false)).toBe("upset");
        }
    });

    it("celebrates with confetti only when the person is very happy and every step worked", () => {
        expect(cueForReply(reply({ mood: "happy", hadWork: true, allOk: true }), false)).toBe("confetti");
        // Steps that did not all finish well, or a joke on a reply with work, are not a celebration
        expect(cueForReply(reply({ mood: "happy", hadWork: true, allOk: false }), false)).toBe("up");
        expect(cueForReply(reply({ mood: "cheeky", hadWork: true, allOk: true }), false)).toBe("up");
    });

    it("never plays confetti on two replies in a row: the second is the plain hop", () => {
        expect(cueForReply(reply({ mood: "happy", hadWork: true, allOk: true }), true)).toBe("hop");
    });

    it("looks concerned when anything failed, whatever the mood, and nothing playful plays", () => {
        for (const mood of ["happy", "cheeky", "waving", "content", undefined]) {
            expect(cueForReply(reply({ mood, failed: true, hadWork: true, allOk: false }), false)).toBe("concern");
        }
    });

    it("plays nothing while a card waits for the person's OK, so the waiting look holds", () => {
        expect(cueForReply(reply({ mood: "happy", waiting: true, hadWork: true }), false)).toBeUndefined();
    });

    it("lets a failure win over a card that waits", () => {
        expect(cueForReply(reply({ failed: true, waiting: true, hadWork: true }), false)).toBe("concern");
    });
});
