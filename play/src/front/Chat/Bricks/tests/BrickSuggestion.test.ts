import { describe, expect, it } from "vitest";
import { BRICK_HELPED_KEY, BRICK_SUGGESTION_KEY, readBrickHelped, readBrickSuggestion } from "../BrickSuggestion";

const bot = "@bot_brick-1:example.test";
const field = {
    token: "sealed",
    title: "Sort files by date",
    change: "Files get a “Newest first” order.",
    words: "I wish.",
};
const content = (key: string, value: unknown) => ({ msgtype: "m.text", body: "Here", [key]: value });

describe("a suggestion on a Brick's answer", () => {
    it("is read from a Brick's words only, and needs its token, title and change", () => {
        expect(readBrickSuggestion(bot, content(BRICK_SUGGESTION_KEY, field))).toEqual(field);
        expect(readBrickSuggestion("@sara:example.test", content(BRICK_SUGGESTION_KEY, field))).toBeUndefined();
        expect(readBrickSuggestion(bot, content(BRICK_SUGGESTION_KEY, { ...field, token: "" }))).toBeUndefined();
        expect(readBrickSuggestion(bot, content(BRICK_SUGGESTION_KEY, { ...field, change: " " }))).toBeUndefined();
    });

    it("takes only a secure Try it address from the live message", () => {
        const helped = (link: string) => readBrickHelped(bot, content(BRICK_HELPED_KEY, { title: "T", link }));
        expect(helped("https://example.test/files")?.link).toBe("https://example.test/files");
        expect(helped("javascript:alert(1)")?.link).toBe("");
        expect(helped("http://example.test")?.link).toBe("");
    });
});
