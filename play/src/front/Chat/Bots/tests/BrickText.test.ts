import { describe, expect, it } from "vitest";
import { brickImageLink, sanitizeBrickHTML } from "../BrickText";

/** Everything in some HTML that could ask a site for something without a tap. */
function loaders(html: string): string[] {
    const template = document.createElement("template");
    template.innerHTML = html;
    const found: string[] = [];
    for (const element of Array.from(template.content.querySelectorAll("*"))) {
        const tag = element.tagName.toLowerCase();
        if (
            [
                "img",
                "picture",
                "source",
                "video",
                "audio",
                "track",
                "iframe",
                "frame",
                "object",
                "embed",
                "svg",
                "link",
                "style",
                "meta",
                "base",
                "form",
                "input",
                "image",
                "use",
            ].includes(tag)
        ) {
            found.push(`<${tag}>`);
        }
        for (const attribute of Array.from(element.attributes)) {
            if (
                [
                    "src",
                    "srcset",
                    "poster",
                    "background",
                    "ping",
                    "data",
                    "action",
                    "formaction",
                    "xlink:href",
                ].includes(attribute.name)
            )
                found.push(`${tag}[${attribute.name}]`);
            if (attribute.name === "style" && attribute.value.trim().toLowerCase() !== "color: white;")
                found.push(`${tag}[style=${attribute.value}]`);
            if (attribute.name.startsWith("on")) found.push(`${tag}[${attribute.name}]`);
        }
    }
    return found;
}

describe("a Brick's text is made safe", () => {
    it("keeps a label for a picture inside a link when it has no description: the site it is on", () => {
        const out = sanitizeBrickHTML('<a href="https://shop.example/p"><img src="https://www.cdn.example/p.png"></a>');
        expect(out).toContain(">cdn.example</a>");
        expect(out).toContain('href="https://shop.example/p"');
        expect(out).not.toContain("<img");
        // a description it has is kept as it was, and a picture with no address stays empty
        expect(
            sanitizeBrickHTML(
                '<a href="https://shop.example/p"><img src="https://www.cdn.example/p.png" alt="Lamp"></a>'
            )
        ).toContain(">Lamp</a>");
        expect(
            sanitizeBrickHTML('<a href="https://shop.example/p"><img src="data:image/png;base64,AAAA"></a>')
        ).not.toContain("cdn");
    });

    it("turns a picture into a link to it, with its description or its site", () => {
        expect(sanitizeBrickHTML('<p><img src="https://shop.example/lamp.png" alt="A lamp"></p>')).toBe(
            '<p><a href="https://shop.example/lamp.png" style="color: white;" target="_blank" rel="noopener noreferrer">A lamp</a></p>'
        );
        expect(sanitizeBrickHTML('<img src="https://www.shop.example/lamp.png">')).toContain(">shop.example</a>");
    });

    it("leaves no words and no link for a picture without a web address", () => {
        expect(sanitizeBrickHTML('<p>a<img src="data:image/png;base64,AAAA" alt="x">b</p>')).toBe("<p>axb</p>");
        expect(sanitizeBrickHTML('<p>a<img src="javascript:alert(1)">b</p>')).toBe("<p>ab</p>");
        expect(sanitizeBrickHTML('<p>a<img src="/relative.png">b</p>')).toBe("<p>ab</p>");
    });

    it("never puts a link inside a link", () => {
        const out = sanitizeBrickHTML(
            '<a href="https://shop.example/p"><img src="https://shop.example/p.png" alt="Lamp"></a>'
        );
        expect(out).toBe('<a href="https://shop.example/p" target="_blank" rel="noopener noreferrer">Lamp</a>');
    });

    it.each([
        ["a frame", '<iframe src="https://evil.example/"></iframe>'],
        [
            "a video with a poster",
            '<video src="https://evil.example/v.mp4" poster="https://evil.example/p.png"></video>',
        ],
        ["audio", '<audio src="https://evil.example/a.mp3"></audio>'],
        [
            "a picture element",
            '<picture><source srcset="https://evil.example/a.webp"><img src="https://evil.example/a.png"></picture>',
        ],
        ["an image with a srcset", '<img srcset="https://evil.example/a.png 2x" src="https://evil.example/a.png">'],
        [
            "an SVG image",
            '<svg><image href="https://evil.example/a.png"/><use href="https://evil.example/a.svg#x"/></svg>',
        ],
        ["a style background", '<p style="background:url(https://evil.example/a.png)">x</p>'],
        ["a style import", "<style>@import url(https://evil.example/a.css);</style><p>x</p>"],
        ["a link element", '<link rel="stylesheet" href="https://evil.example/a.css">'],
        ["a base element", '<base href="https://evil.example/"><a href="x">x</a>'],
        ["a table background", '<table background="https://evil.example/a.png"><tr><td>x</td></tr></table>'],
        [
            "an object and an embed",
            '<object data="https://evil.example/a.swf"></object><embed src="https://evil.example/a.swf">',
        ],
        ["an image input", '<input type="image" src="https://evil.example/a.png">'],
        ["a form", '<form action="https://evil.example/"><button>go</button></form>'],
        ["a ping", '<a href="https://shop.example/" ping="https://evil.example/track">x</a>'],
        ["an event handler", '<a href="https://shop.example/" onclick="alert(1)" onmouseover="alert(2)">x</a>'],
        ["a refresh", '<meta http-equiv="refresh" content="0;url=https://evil.example/">'],
        ["a picture in an uppercase tag", '<IMG SRC="https://evil.example/a.png">'],
    ])("leaves nothing that loads by itself: %s", (_name, html) => {
        const out = sanitizeBrickHTML(`<p>words</p>${html}`);
        expect(loaders(out).filter((entry) => entry !== "")).toEqual([]);
        expect(out).toContain("words");
    });

    it("drops the hidden attribute, so no words are there that the person cannot see", () => {
        const out = sanitizeBrickHTML('<p hidden>secret words</p><span hidden="until-found">more</span><p>shown</p>');
        expect(out).not.toContain("hidden");
        expect(out).toContain("shown");
    });

    it("keeps ordinary text, links, lists, tables and code", () => {
        const out = sanitizeBrickHTML(
            '<p>Hi <strong>there</strong></p><ul><li><a href="https://shop.example/a">a</a></li></ul><table><tr><td>1</td></tr></table><pre><code>x</code></pre>'
        );
        const shown = document.createElement("div");
        shown.innerHTML = out;
        expect(shown.querySelector("strong")?.textContent).toBe("there");
        expect(shown.querySelector("li a")?.getAttribute("href")).toBe("https://shop.example/a");
        expect(shown.querySelector("td")?.textContent).toBe("1");
        expect(shown.querySelector("pre code")?.textContent).toBe("x");
    });

    it("keeps the link style the chat itself writes, and no other", () => {
        expect(sanitizeBrickHTML('<a href="https://a.example" style="color: white;">a</a>')).toContain(
            'style="color: white;"'
        );
        expect(
            sanitizeBrickHTML(
                '<a href="https://a.example" style="color: white; background: url(https://evil.example/x)">a</a>'
            )
        ).not.toContain("style");
    });

    it("sends every link to a new tab without the page it came from", () => {
        expect(sanitizeBrickHTML('<a href="https://a.example">a</a>')).toContain('rel="noopener noreferrer"');
    });
});

describe("the markdown picture renderer", () => {
    it("writes a link with the description, or the site when there is none", () => {
        expect(brickImageLink("https://shop.example/lamp.png", null, "A lamp")).toBe(
            '<a href="https://shop.example/lamp.png" target="_blank" rel="noopener noreferrer" style="color: white;">A lamp</a>'
        );
        expect(brickImageLink("https://www.shop.example/lamp.png", null, "")).toContain(">shop.example</a>");
    });

    it("writes only the words for anything that is not a web address", () => {
        // marked leaves character references in an address: `&amp;` is the separator it was written as, not a parameter named "amp;h"
        const withQuery = brickImageLink("https://shop.example/p.png?w=100&amp;h=200", null, "A lamp");
        expect(withQuery).toContain('href="https://shop.example/p.png?w=100&amp;h=200"');
        expect(brickImageLink("https://shop.example/p.png?w=100&#38;h=200", null, "A lamp")).toContain(
            'href="https://shop.example/p.png?w=100&amp;h=200"'
        );
        // read as an attribute is read: an old name without its `;` followed by `=` stays as written (`&not=200` is a parameter, not a sign)
        expect(brickImageLink("https://shop.example/p.png?w=100&not=200", null, "A lamp")).toContain(
            'href="https://shop.example/p.png?w=100&amp;not=200"'
        );
        expect(brickImageLink("https://shop.example/p.png?w=100&amp;not=200&amp;h=1", null, "A lamp")).toContain(
            'href="https://shop.example/p.png?w=100&amp;not=200&amp;h=1"'
        );
        expect(brickImageLink("javascript:alert(1)", null, "x")).toBe("x");
        // an entity cannot hide a script address either
        expect(brickImageLink("&#106;avascript:alert(1)", null, "x")).toBe("x");
        expect(brickImageLink("data:image/png;base64,AAAA", null, "x")).toBe("x");
        expect(brickImageLink("/a.png", null, "x")).toBe("x");
        expect(brickImageLink(null, null, "x")).toBe("x");
    });

    it("cannot be broken out of with quotes in the address", () => {
        const out = brickImageLink('https://shop.example/a.png" onerror="alert(1)', null, "x");
        expect(out).not.toContain('onerror="');
        expect(loaders(sanitizeBrickHTML(out))).toEqual([]);
    });
});
