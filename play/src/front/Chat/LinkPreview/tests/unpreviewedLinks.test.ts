/** @vitest-environment jsdom */
import { quietLinks } from "@workadventure/shared-utils/src/ChatLinks/findLinks";
import { describe, expect, it } from "vitest";
import { toPlainText } from "../../Components/OneList/OneListOrder";
import { pinnedText } from "../../Components/Room/Details/PinnedSummaryText";
import { bodyToPlainText, getCopyableText } from "../../Components/Room/MessageActions/messageActions";
import { buildQuote, quoteContent } from "../../Connection/Proximity/ProximityMessageRelations";
import { extractChatLinks, linksAfterEditing, linksForEditing, unwrapLinks } from "../ChatLinks";

// Words a tap or a card sends are written with each link as <link>. Every place that shows them as plain text, or
// hands them to the edit box, must keep the link.
const tapped = quietLinks("I prefer the Lumo from Amazon.com.");

/** What the edit box holds: the words are set as its HTML, and what is read back is its HTML. */
function throughTheEditBox(written: string): string {
    const box = document.createElement("div");
    box.innerHTML = linksForEditing(written);
    return box.innerHTML;
}

describe("links sent with no preview", () => {
    it("are written in brackets", () => {
        expect(tapped).toBe("I prefer the Lumo from <https://Amazon.com>.");
    });

    it("stay in a chat row and in Copy text", () => {
        const shown = "I prefer the Lumo from https://Amazon.com.";
        expect(toPlainText(tapped)).toBe(shown);
        expect(bodyToPlainText(tapped)).toBe(shown);
        expect(getCopyableText("text", { body: tapped } as never)).toBe(shown);
    });

    it("leave a row that is only a link with words in it", () => {
        expect(toPlainText("<https://Amazon.com>")).toBe("https://Amazon.com");
    });

    it("keep every part of the address", () => {
        const body = "See <https://a.example/?x=1&copy=2&amp;y=3>";
        expect(toPlainText(body)).toBe("See https://a.example/?x=1&copy=2&y=3");
        expect(bodyToPlainText(body)).toBe("See https://a.example/?x=1&copy=2&y=3");
    });

    it("keep their brackets inside code, which is shown as written", () => {
        const body = "Run `curl <https://a.example>` then see <https://b.example>";
        expect(toPlainText(body)).toBe("Run `curl <https://a.example>` then see https://b.example");
        expect(unwrapLinks(body)).toBe("Run `curl <https://a.example>` then see https://b.example");
    });

    it("stay in the copy of a forwarded message", () => {
        const content = { body: "", forwarded: { note: "", words: tapped } } as never;
        expect(getCopyableText("text", content)).toBe("I prefer the Lumo from https://Amazon.com.");
    });

    it("leave typed markup as it was", () => {
        expect(toPlainText("<b>bold</b> &lt;https://a.example&gt;")).toBe("bold <https://a.example>");
    });

    it("survive an edit, still with no preview", () => {
        const written = "Lumo from <https://Amazon.com>, see <https://a.example/?x=1&y=2>";
        const sent = linksAfterEditing(throughTheEditBox(written), written);
        expect(sent).toBe(written);
        expect(extractChatLinks(sent, 5)).toEqual([]);
    });

    it("go back after an edit exactly as they were written, entities and all", () => {
        for (const written of [
            "see <https://a.example/?q=&amp;lt;x> ok",
            "see <https://a.example/?q=&amp;nbsp;x> ok",
            "see <https://a.example/?a=1&amp;b=2&c=3> ok",
        ]) {
            const sent = linksAfterEditing(throughTheEditBox(written), written);
            expect(sent).toBe(written);
            expect(extractChatLinks(sent, 5)).toEqual([]);
        }
    });

    it("stay whole in a nearby-chat quote that is cut, sent or received", () => {
        const link = "<https://shop.example/a/long/path>";
        const body = `${"w".repeat(266)} ${link} after`;
        const sent = buildQuote({ id: "1", sender: undefined } as never, { body } as never);
        expect(bodyToPlainText(sent.message)).toContain("https://shop");
        const received = quoteContent({ ...sent, message: body });
        expect(bodyToPlainText(received.body)).toContain("https://shop");
        const onlyLink = `<https://shop.example/${"a".repeat(300)}>`;
        expect(bodyToPlainText(quoteContent({ ...sent, message: onlyLink }).body)).toContain("https://shop");
    });

    it("go back each in its own form when the same link was also typed in brackets", () => {
        for (const written of [
            "&lt;https://a.example&gt; then <https://a.example>",
            "<https://a.example> then &lt;https://a.example&gt; then <https://a.example>",
        ]) {
            expect(linksAfterEditing(throughTheEditBox(written), written)).toBe(written);
        }
    });

    it("lose their brackets in a pinned media caption", () => {
        const words = { chat: { messageActions: { photo: () => "Photo" } } } as never;
        const content = { body: "Shop: <https://a.example>", filename: "a.png" } as never;
        expect(pinnedText({ type: "image" } as never, content, words)).toBe("Shop: https://a.example");
    });

    it("leave brackets the person typed themselves as the edit box sends them", () => {
        const written = "Lumo from <https://Amazon.com>";
        const typed = " and &lt;https://b.example&gt;";
        expect(linksAfterEditing(throughTheEditBox(written) + typed, written)).toBe(written + typed);
    });
});
