import { describe, expect, it } from "vitest";
import { BRICK_CHANGED_KEY, readBrickChanged } from "../Brick";
import { addedWords, cardState, changeTo } from "../BrickChangedState";

const BOT = "@bot_brick-1:example.org";
const value = {
    name: { before: "Pixel", after: "Chef" },
    look: { before: "brick-orange", after: "brick-teal" },
    personality: { before: "Short.", after: "Short.\n\nBe playful." },
};
const read = (content: Record<string, unknown>, sender = BOT) =>
    readBrickChanged(sender, { msgtype: "m.text", [BRICK_CHANGED_KEY]: content });

describe("what a Brick says it changed about itself", () => {
    it("is read from a bot's own message only", () => {
        expect(read(value)).toEqual({ botId: "brick-1", ...value });
        expect(read(value, "@alice:example.org")).toBeUndefined();
        expect(readBrickChanged(BOT, { msgtype: "m.notice", [BRICK_CHANGED_KEY]: value })).toBeUndefined();
    });

    it("drops what is malformed, and everything when nothing is left", () => {
        expect(read({ name: { after: "Chef" }, look: { before: "a" }, personality: "x" })).toBeUndefined();
        expect(read({ personality: { long: true } })).toEqual({ botId: "brick-1", personality: { long: true } });
    });

    it("offers no Undo when what was there before is too long to carry", () => {
        const personality = { before: "x".repeat(20_001), after: "Be brief." };
        expect(read({ personality })?.personality).toEqual({ long: true });
    });

    it("offers Undo only while the Brick is still as the card left it", () => {
        const changed = read(value)!;
        const now = { name: "Chef", characterTextureId: "brick-teal" };
        expect(cardState(changed, now, "Short.\n\nBe playful.")).toBe("done");
        expect(cardState(changed, { name: "Pixel", characterTextureId: "brick-orange" }, "Short.")).toBe("undone");
        expect(cardState(changed, { ...now, name: "Cook" }, "Short.\n\nBe playful.")).toBe("since");
        expect(cardState(changed, now, "Something newer.")).toBe("since");
        // Words the card cannot put back: no Undo, even for the parts it could
        expect(cardState(read({ name: value.name, personality: { long: true } })!, now, undefined)).toBe("since");
    });

    it("puts the old values back, or the new ones again", () => {
        const changed = read(value)!;
        expect(changeTo(changed, "before")).toEqual({
            name: "Pixel",
            characterTextureId: "brick-orange",
            chatInstructions: "Short.",
            expected: { name: "Chef", characterTextureId: "brick-teal", chatInstructions: "Short.\n\nBe playful." },
        });
        expect(changeTo(changed, "after")).toMatchObject({ name: "Chef", characterTextureId: "brick-teal" });
    });

    it("shows what was added, or the new words when they were rewritten", () => {
        expect(addedWords(value.personality)).toBe("Be playful.");
        expect(addedWords({ before: "Short.", after: "Be formal." })).toBe("Be formal.");
    });
});
