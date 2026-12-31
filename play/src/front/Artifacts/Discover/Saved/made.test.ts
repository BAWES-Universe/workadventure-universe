import { describe, expect, it } from "vitest";
import type { Creation } from "./api";
import { newerNote, stateOf } from "./made";

const creation = (over: Partial<Creation>): Creation => ({
    id: "a",
    title: "A",
    kind: "app",
    version: 1,
    botId: "b",
    botName: "Brick",
    openScope: "me",
    published: false,
    teams: [],
    ...over,
});

describe("The line under a creation on your page", () => {
    it.each([
        [{ discover: { state: "on_discover" as const } }, "On Discover", "on"],
        [{ discover: { state: "checking" as const } }, "Checking", "checking"],
        [{ discover: { state: "not_listed" as const }, openScope: "link" }, "Not listed", "attention"],
        [{ openScope: "link", published: true, teams: ["Studio"] }, "Anyone with the link", "plain"],
        [{ openScope: "public", published: true }, "Anyone with the link", "plain"],
        // A link with nothing published opens for nobody
        [{ openScope: "link" }, "Not published yet", "plain"],
        [{ openScope: "public" }, "Not published yet", "plain"],
        // Open to the people of its chat: not open to anyone from here, as the Share panel says outside that chat
        [{ openScope: "chat" }, "Just you", "plain"],
        [{ teams: ["Studio"] }, "Only you and Studio", "plain"],
        [{ teams: ["Studio", "Club"] }, "Only you and 2 teams", "plain"],
        [{}, "Just you", "plain"],
    ])("says %o as %s", (over, text, tone) => {
        expect(stateOf(creation(over), "en-US")).toEqual({ text, tone });
    });

    it("names the shelf in the person's language", () => {
        const listed = creation({ discover: { state: "on_discover", shelf: { en: "Games", ar: "ألعاب" } } });
        expect(stateOf(listed, "en-US").text).toBe("On Discover · Games");
        expect(stateOf(listed, "ar-SA").text).toContain("ألعاب");
    });

    it("says when the card shows a draft newer than what is published", () => {
        const listed = creation({ discover: { state: "on_discover" }, published: true, newer: true });
        expect(newerNote(listed, "en-US")).toBe("You have newer changes");
        expect(stateOf(listed, "en-US").text).toBe("On Discover");
        expect(newerNote(creation({ published: true }), "en-US")).toBeUndefined();
    });
});
