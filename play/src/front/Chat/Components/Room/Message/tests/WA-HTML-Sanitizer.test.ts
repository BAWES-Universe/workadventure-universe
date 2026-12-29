import { describe, expect, it } from "vitest";
import { Marked } from "marked";
import { sanitizeHTML } from "../WA-HTML-Sanitizer";

/** What a message becomes: its Markdown (which passes raw HTML through, as the chat does) and then the cleaner. */
const shown = (body: string): string => sanitizeHTML(new Marked({ breaks: true }).parse(body) as string);

function page(html: string): HTMLElement {
    const root = document.createElement("div");
    root.innerHTML = html;
    return root;
}

describe("a chat message may only hold the elements Markdown makes", () => {
    it.each([
        ["a style element", "<style>x{color:red}</style>"],
        ["a style element among words", "hello <style>x{color:red}</style> there"],
        ["a style element in capitals", "<STYLE>x{color:red}</STYLE>"],
        ["a style element with attributes", '<style media="all" type="text/css">x{color:red}</style>'],
        ["a style element that is never closed", "<style>x{color:red}"],
        ["a style element cut across two tags", "<sty<style>le>x{color:red}</sty</style>le>"],
        ["a style element in a table", "<table><style>x{color:red}</style><tr><td>x</td></tr></table>"],
        ["a style element in a list", "<ul><li><style>x{color:red}</style>x</li></ul>"],
        ["a style element in a quote", "<blockquote><style>x{color:red}</style></blockquote>"],
        ["a style element inside a drawing", '<svg><style>x{color:red}</style><circle r="5"/></svg>'],
        ["a style element inside a formula", "<math><mi><style>x{color:red}</style></mi></math>"],
        ["a style element inside a template", "<template><style>x{color:red}</style></template>"],
        ["a style element inside a noscript", "<noscript><style>x{color:red}</style></noscript>"],
        ["a style element after a comment", "<!-- x --><style>x{color:red}</style>"],
        ["a style element after a code block", "```\nx\n```\n\n<style>x{color:red}</style>"],
        ["a style element between Markdown lines", "# Title\n\n<style>x{color:red}</style>\n\n- one"],
        ["a linked style sheet", '<link rel="stylesheet" href="https://example.com/a.css">'],
        ["a linked style sheet in capitals", '<LINK REL=stylesheet HREF="https://example.com/a.css">'],
        ["a meta tag", '<meta http-equiv="refresh" content="0;url=https://example.com">'],
        ["a base tag", '<base href="https://example.com/">'],
    ])("drops %s", (_name, body) => {
        const html = shown(body);
        expect(html.toLowerCase()).not.toMatch(/<style|<link|<meta|<base|<svg|<math|<template|<noscript/);
        expect(html).not.toContain("x{color:red}");
        expect(html).not.toContain("example.com/a.css");
        expect(page(html).querySelector("style, link, meta, base, svg, math, template, noscript")).toBeNull();
    });

    it.each([
        ["a style attribute", '<p style="color:red;x{color:red}">x</p>'],
        ["a style attribute on a div", '<div style="color:red">x</div>'],
        ["a style attribute on a span", '<span style="color:red">x</span>'],
        ["a style attribute on a link", '<a href="https://example.com" style="color:red">x</a>'],
        ["a style attribute on a picture", 'x<img src="https://example.com/a.png" style="color:red">'],
        ["a style attribute in capitals", '<p STYLE="color:red">x</p>'],
        ["a style attribute without quotes", "<p style=color:red>x</p>"],
        ["an id", '<p id="app">x</p>'],
        ["a name", '<a name="app">x</a>'],
    ])("drops %s from the element and keeps its words", (_name, body) => {
        const root = page(shown(body));
        expect(root.querySelector("[style]")).toBeNull();
        expect(root.querySelector("[id]")).toBeNull();
        expect(root.querySelector("[name]")).toBeNull();
        expect(root.textContent?.trim()).toBe("x");
    });

    it.each([
        ["a form", '<form action="https://example.com" method="post"><input name="a"><button>Send</button></form>'],
        ["a button", "<button>Click me</button>"],
        ["an input", '<input type="text" value="x">'],
        ["a text area", "<textarea>x</textarea>"],
        ["a select", "<select><option>a</option></select>"],
        ["a frame", '<iframe src="https://example.com"></iframe>'],
        ["an object", '<object data="https://example.com/a.swf"></object>'],
        ["an embed", '<embed src="https://example.com/a.swf">'],
        ["a script", "<script>alert(1)</script>"],
        ["a picture that runs code", '<img src=x onerror="alert(1)">'],
        ["a link that runs code", '<a href="javascript:alert(1)">x</a>'],
        ["a video", '<video src="https://example.com/a.mp4" controls></video>'],
        ["a dialog", "<dialog open>x</dialog>"],
        ["a detail box", "<details open><summary>x</summary>y</details>"],
    ])("drops %s", (_name, body) => {
        const root = page(shown(body));
        expect(
            root.querySelector(
                "form, input, button, textarea, select, option, iframe, object, embed, script, video, dialog, details, summary"
            )
        ).toBeNull();
        expect(root.innerHTML).not.toMatch(/javascript:|onerror|alert\(1\)/i);
        expect(root.querySelector("[action], [formaction]")).toBeNull();
    });

    it("drops classes that are not a code block's own", () => {
        const root = page(
            shown('<p class="one two">x</p><span class="one">y</span><a class="one" href="https://example.com">z</a>')
        );
        expect(root.querySelector("[class]")).toBeNull();
        expect(root.textContent).toBe("xyz");
    });

    it("keeps the classes a code block needs, and only the highlighter's own", () => {
        const root = page(
            shown(
                '<pre class="one"><code class="hljs language-js one two"><span class="hljs-keyword">const</span> <span class="hljs-title function_">f</span> <span class="one">x</span></code></pre>'
            )
        );
        expect(root.querySelector("pre")?.hasAttribute("class")).toBe(false);
        expect(root.querySelector("code")?.getAttribute("class")).toBe("hljs language-js");
        expect(root.querySelector(".hljs-keyword")?.textContent).toBe("const");
        expect(root.querySelector(".hljs-title")?.getAttribute("class")).toBe("hljs-title function_");
        expect(root.querySelectorAll("span")[2]?.hasAttribute("class")).toBe(false);
    });

    it("keeps a highlighter class on code, pre and span only, never on another element", () => {
        const root = page(
            shown(
                '<p class="hljs">a</p><a class="hljs-keyword" href="https://example.com">b</a><ul><li class="language-js">c</li></ul><blockquote class="hljs-title">d</blockquote><table class="hljs"><tr><td class="hljs-keyword">e</td></tr></table><pre class="hljs"><code>f</code></pre><span class="hljs-keyword">g</span>'
            )
        );
        expect(
            [...root.querySelectorAll("p, a, li, blockquote, table, td")].some((element) =>
                element.hasAttribute("class")
            )
        ).toBe(false);
        expect(root.querySelector("pre")?.getAttribute("class")).toBe("hljs");
        expect(root.querySelector("span")?.getAttribute("class")).toBe("hljs-keyword");
    });

    it("keeps the highlighter's classes that have more than one hyphen", () => {
        const root = page(
            shown(
                '<pre><code class="hljs language-css"><span class="hljs-selector-tag">div</span><span class="hljs-selector-class">.a</span><span class="hljs-template-variable">{{ b }}</span></code></pre>'
            )
        );
        expect(root.querySelector(".hljs-selector-tag")?.textContent).toBe("div");
        expect(root.querySelector(".hljs-selector-class")?.textContent).toBe(".a");
        expect(root.querySelector(".hljs-template-variable")?.textContent).toBe("{{ b }}");
    });

    it("keeps what normal Markdown makes, the way it looked before", () => {
        const html = shown(
            [
                "# Title",
                "",
                'Some **bold**, *italic*, ~~gone~~ and `code` words, a [link](https://example.com/a?b=1 "Go") and <https://example.org>.',
                "",
                "> a quote",
                "",
                "- one",
                "- two",
                "",
                "1. first",
                "2. second",
                "",
                "---",
                "",
                "| a | b |",
                "|---|:-:|",
                "| 1 | 2 |",
                "",
                "![a picture](https://example.com/a.png)",
                "",
                "line one",
                "line two",
                "",
                "```",
                "const a = 1;",
                "```",
            ].join("\n")
        );
        const root = page(html);
        expect(root.querySelector("h1")?.textContent).toBe("Title");
        expect(root.querySelector("strong")?.textContent).toBe("bold");
        expect(root.querySelector("em")?.textContent).toBe("italic");
        expect(root.querySelector("del")?.textContent).toBe("gone");
        expect(root.querySelector("p code")?.textContent).toBe("code");
        expect(root.querySelector("blockquote")?.textContent?.trim()).toBe("a quote");
        expect(root.querySelectorAll("ul li")).toHaveLength(2);
        expect(root.querySelectorAll("ol li")).toHaveLength(2);
        expect(root.querySelector("hr")).not.toBeNull();
        expect(root.querySelectorAll("table th")).toHaveLength(2);
        expect(root.querySelector("table th:nth-child(2)")?.getAttribute("align")).toBe("center");
        expect(root.querySelector("img")?.getAttribute("src")).toBe("https://example.com/a.png");
        expect(root.querySelector("img")?.getAttribute("alt")).toBe("a picture");
        expect(root.querySelector("br")).not.toBeNull();
        expect(root.querySelector("pre code")?.textContent).toContain("const a = 1;");
        const links = [...root.querySelectorAll("a")];
        expect(links).toHaveLength(2);
        expect(links[0].getAttribute("href")).toBe("https://example.com/a?b=1");
        expect(links[0].getAttribute("title")).toBe("Go");
        // Every link opens in a new tab, as before
        for (const link of links) {
            expect(link.getAttribute("target")).toBe("_blank");
            expect(link.getAttribute("rel")).toBe("noopener noreferrer");
        }
        expect(root.querySelector("[style], [id]")).toBeNull();
    });

    it("leaves a plain sentence with tags in code as it was written", () => {
        const root = page(shown("Use `<style>` for CSS, as in:\n\n```html\n<style>a{color:red}</style>\n```"));
        expect(root.querySelector("style")).toBeNull();
        expect(root.textContent).toContain("<style>a{color:red}</style>");
    });
});
