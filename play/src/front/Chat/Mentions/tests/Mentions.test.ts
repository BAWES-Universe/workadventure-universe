import { Marked } from "marked";
import { describe, expect, it } from "vitest";
import { chipsInHtml, mentionsMe, protectMentionNames, shownMentions } from "../Mentions";

describe("a message with mentions", () => {
    it("draws each @Name of a person it mentions as a chip, wherever it stands, and marks the reader's", () => {
        const mentions = shownMentions(
            [
                { id: "room_7", name: "Khalid" },
                { id: "room_12", name: "Salma" },
            ],
            "room_7"
        );
        const html = chipsInHtml("<p>@Khalid can you ask @Salma, please?</p>", mentions);
        expect(html).toBe(
            '<p><span class="mention-chip mention-chip-me" dir="ltr">@Khalid</span> can you ask <span class="mention-chip" dir="ltr">@Salma</span>, please?</p>'
        );
        expect(mentionsMe(mentions)).toBe(true);
    });

    it("leaves @names nobody was picked for, longer names that only start the same, links and code", () => {
        const mentions = shownMentions([{ id: "room_7", name: "Al" }], "room_1");
        const html = '<p>@Alex and @Al! <a href="https://x.test/@Al">@Al</a> <code>@Al</code> mail@Al</p>';
        const drawn = chipsInHtml(html, mentions);
        expect(drawn).toContain("@Alex and ");
        expect(drawn).toContain('<span class="mention-chip" dir="ltr">@Al</span>!');
        expect(drawn).toContain('<a href="https://x.test/@Al">@Al</a>');
        expect(drawn).toContain("<code>@Al</code>");
        expect(drawn).toContain("mail@Al");
        expect(mentionsMe(mentions)).toBe(false);
    });

    it("never turns a name into markup", () => {
        const mentions = shownMentions([{ id: "room_5", name: "<img src=x onerror=alert(1)>" }], undefined);
        const drawn = chipsInHtml("<p>@&lt;img src=x onerror=alert(1)&gt; hi</p>", mentions);
        expect(drawn).not.toContain("<img");
    });

    it("tells people who share a name apart by order, so the reader's own chip is gold wherever they stand", () => {
        const mentions = shownMentions(
            [
                { id: "room_7", name: "Sara" },
                { id: "room_9", name: "Sara" },
            ],
            "room_9"
        );
        const html = chipsInHtml("<p>@Sara and @Sara</p>", mentions);
        expect(html).toBe(
            '<p><span class="mention-chip" dir="ltr">@Sara</span> and <span class="mention-chip mention-chip-me" dir="ltr">@Sara</span></p>'
        );
    });

    it("lets a pill name its person outright, and the plain words take the people left", () => {
        const mentions = shownMentions(
            [
                { id: "@a:m.test", name: "Sara" },
                { id: "@b:m.test", name: "Sara" },
            ],
            "@b:m.test"
        );
        const html = chipsInHtml('<p><a href="https://matrix.to/#/%40b%3Am.test">@Sara</a> and @Sara</p>', mentions);
        expect(html).toBe(
            '<p><span class="mention-chip mention-chip-me" dir="ltr">@Sara</span> and <span class="mention-chip" dir="ltr">@Sara</span></p>'
        );
    });

    it("changes nothing without mentions", () => {
        expect(chipsInHtml("<p>@Khalid</p>", [])).toBe("<p>@Khalid</p>");
        expect(chipsInHtml("<p>@Khalid</p>", undefined)).toBe("<p>@Khalid</p>");
    });
});

describe("a chip in Arabic text", () => {
    it("is written left to right, inside right-to-left words, in a message", () => {
        const shown = chipsInHtml("مرحبا @Salma كيف الحال", [{ id: "u1", name: "Salma", me: false }]);
        expect(shown).toContain('<span class="mention-chip" dir="ltr">@Salma</span>');
        expect(shown.startsWith("مرحبا ")).toBe(true);
    });
});

describe("mentioned names that hold Markdown", () => {
    const people = (name: string) => shownMentions([{ id: "room_3", name }], undefined);
    const drawn = (name: string) => {
        const text = document.createElement("span");
        text.textContent = `hi @${name} ok`;
        const words = text.innerHTML;
        const mentions = people(name);
        return chipsInHtml(
            new Marked({ breaks: true }).parse(protectMentionNames(words, mentions)) as string,
            mentions
        );
    };

    it("makes the name literal, so the chip can find it, and leaves code alone", () => {
        const mentions = people("**Sara**");
        expect(protectMentionNames("hi @**Sara** ok", mentions)).toBe("hi @\\*\\*Sara\\*\\* ok");
        expect(protectMentionNames("`@**Sara**` and @**Sara**", mentions)).toBe("`@**Sara**` and @\\*\\*Sara\\*\\*");
    });

    it("changes nothing for names with no Markdown, or without mentions", () => {
        expect(protectMentionNames("hi @Sara", people("Sara"))).toBe("hi @Sara");
        expect(protectMentionNames("hi @**Sara**", [])).toBe("hi @**Sara**");
    });

    it("draws a chip for a name made of backticks, the way the box writes it", () => {
        expect(drawn("`Sara`")).toContain('<span class="mention-chip" dir="ltr">@`Sara`</span>');
        expect(drawn("**Sara**")).toContain("@**Sara**</span>");
    });

    it("finds a name with & < > in the way the box writes it, and keeps its entities", () => {
        expect(drawn("**A&B**")).toContain("@**A&amp;B**</span>");
        expect(drawn("A&B")).toContain("@A&amp;B</span>");
        expect(drawn("*A<B>*")).toContain("@*A&lt;B&gt;*</span>");
    });

    it("still leaves a real code span alone", () => {
        const mentions = people("**Sara**");
        expect(protectMentionNames("see `x` and `@**Sara**`", mentions)).toBe("see `x` and `@**Sara**`");
    });
});
