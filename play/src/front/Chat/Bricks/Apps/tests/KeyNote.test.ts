import { describe, expect, it } from "vitest";
import { KEY_NOTE_FIELD, readKeyNote } from "../KeyNote";

describe("readKeyNote", () => {
    const content = { [KEY_NOTE_FIELD]: "$note" };

    it("reads the voice message a Brick's line about a key is about", () => {
        expect(readKeyNote("@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test", content)).toBe("$note");
    });

    it("takes no one else's word for it, so a person cannot put the button under a message of yours", () => {
        expect(readKeyNote("@alice:matrix.test", content)).toBeUndefined();
        expect(readKeyNote(undefined, content)).toBeUndefined();
    });

    it("is nothing on any other line of a Brick", () => {
        expect(readKeyNote("@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test", { body: "Hello" })).toBeUndefined();
    });
});
