import { describe, expect, it } from "vitest";
import { layoutMarkdown, type PageMark } from "../preview/markdownPage";

// There is no canvas in jsdom: every letter is 15 wide here, so the page takes 44 letters a line.
const measure = (text: string) => text.length * 15;
const layout = (source: string) => layoutMarkdown(source, measure);
type Words = Extract<PageMark, { kind: "words" }>;
const words = (marks: PageMark[]) => marks.filter((mark): mark is Words => mark.kind === "words");
const lines = (marks: PageMark[]) => {
    const rows = new Map<number, string[]>();
    for (const mark of words(marks).sort((a, b) => a.y - b.y || a.x - b.x)) {
        rows.set(mark.y, [...(rows.get(mark.y) ?? []), mark.text]);
    }
    return [...rows.values()].map((row) => row.join(" "));
};

describe("the small picture of a Markdown file", () => {
    it("typesets headings and bold words and shows no marks", () => {
        const marks = layout("# Universe, a world\n## Proposal\n\n**Author:** GPT Dot\n**Date:** 2 January");
        expect(lines(marks)).toEqual(["Universe, a world", "Proposal", "Author: GPT Dot", "Date: 2 January"]);
        expect(words(marks)[0].font).toBe("700 44px sans-serif");
        expect(words(marks).find((mark) => mark.text === "Author:")?.font).toBe("700 30px sans-serif");
    });

    it("keeps a wrapped paragraph as one paragraph", () => {
        expect(lines(layout("one two\nthree"))).toEqual(["one two three"]);
        expect(lines(layout("see **this\nnow** please"))).toEqual(["see this now please"]);
    });

    it("breaks between whole words, and cuts only a word wider than the page", () => {
        expect(lines(layout("alpha beta gamma delta epsilon zeta eta theta iota"))).toEqual([
            "alpha beta gamma delta epsilon zeta eta",
            "theta iota",
        ]);
        expect(lines(layout("a".repeat(60)))).toEqual(["a".repeat(44), "a".repeat(16)]);
    });

    it("draws list marks and check boxes beside their words", () => {
        const marks = layout("- one\n- [x] done\n\n3. three");
        expect(marks.filter((mark) => mark.kind === "dot")).toHaveLength(1);
        expect(words(marks).map((mark) => mark.text)).toEqual(["one", "\u2611", "done", "3.", "three"]);
    });

    it("puts an Arabic page, its bold words and its dots on the right", () => {
        const marks = layout("# عالم حي\n\n- نبدأ **بنموذج صغير** معًا");
        const drawn = words(marks);
        expect(drawn.every((mark) => mark.rtl)).toBe(true);
        const [first, bold] = drawn.slice(1);
        expect(bold.x).toBeLessThan(first.x);
        const dot = marks.find((mark) => mark.kind === "dot");
        expect(dot && dot.kind === "dot" && dot.x).toBeGreaterThan(660);
    });

    it("keeps an English name in its own order inside a bold Arabic line", () => {
        const drawn = words(layout("مقترح **GPT Dot** اليوم"));
        const x = (text: string) => drawn.find((mark) => mark.text === text)!.x;
        expect(x("GPT")).toBeLessThan(x("Dot"));
        expect(x("Dot")).toBeLessThan(x("مقترح"));
        expect(x("اليوم")).toBeLessThan(x("GPT"));
    });

    it("leaves out settings, comments, pictures and HTML tags", () => {
        const source = [
            "---",
            "name: notes",
            "---",
            "<!-- hidden -->",
            '<p align="center"><img src="https://example.com/a.png"><b>Title</b></p>',
            "",
            "![badge](https://example.com/b.svg) a < b & c",
        ].join("\n");
        expect(lines(layout(source))).toEqual(["Title", "a < b & c"]);
    });

    it("stops at the last whole line the page holds", () => {
        const marks = words(layout(Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n\n")));
        expect(marks.length).toBeLessThan(10);
        expect(Math.max(...marks.map((mark) => mark.y))).toBeLessThanOrEqual(444);
    });

    it("has nothing to draw for a file of comments", () => {
        expect(layout("<!-- nothing -->")).toEqual([]);
    });
});
