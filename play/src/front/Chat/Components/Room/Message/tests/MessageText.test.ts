import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readable } from "svelte/store";
import { tick } from "svelte";
import type { ChatMessageContent } from "../../../../Connection/ChatConnection";

// What a click does is not drawn here: these are the parts of the game that need its whole environment
vi.mock("../../../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));
vi.mock("../../../../LinkPreview/EmbeddableLinks", () => ({
    isPlainClick: vi.fn(() => false),
    opensHere: vi.fn(() => false),
}));
vi.mock("../../../../LinkPreview/ChatLinkKind", () => ({ classifyChatLink: vi.fn(() => ({ kind: "web" })) }));

import MessageText from "../MessageText.svelte";
import { MESSAGE_SENDER_CONTEXT } from "../messageSenderContext";

describe("MessageText draws only words and what Markdown makes", { timeout: 20000 }, () => {
    let target: HTMLDivElement;
    let shown: MessageText | undefined;

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
        document.head.querySelectorAll("style[data-from-message]").forEach((style) => style.remove());
    });

    const draw = async (body: string, brickDirect = false) => {
        shown = new MessageText({
            target,
            props: { content: readable({ body } as ChatMessageContent), hasDepth: false },
            context: new Map([[MESSAGE_SENDER_CONTEXT, { name: "Brick", isMine: false, brickDirect }]]),
        });
        await tick();
        // A message with code waits for its highlighter
        // The highlighter is loaded on first use, which on a busy runner takes longer than the 1 s default
        await vi.waitFor(() => expect(target.querySelector(".message-body")?.innerHTML).not.toBe(""), {
            timeout: 10000,
        });
        return target.querySelector(".message-body") as HTMLElement;
    };

    it("draws a message's elements and nothing else", async () => {
        const body = await draw("Hello\n\n<style>x{color:red}</style>\n\n<h1>Title</h1>");
        expect(body.querySelector("style")).toBeNull();
        expect(body.innerHTML).not.toContain("x{color:red}");
        expect(body.querySelector("h1")?.textContent).toBe("Title");
        // The only style elements in the message's bubble are the component's own, written when it was built
        expect(target.querySelectorAll(".message-body style")).toHaveLength(0);
    });

    it("keeps a link a white link that opens in a new tab, without a style attribute of its own", async () => {
        const body = await draw("See [our page](https://example.com/a) and bawes.net too");
        const links = [...body.querySelectorAll("a")];
        expect(links.map((link) => link.getAttribute("href"))).toEqual(["https://example.com/a", "https://bawes.net"]);
        for (const link of links) {
            expect(link.hasAttribute("style")).toBe(false);
            expect(link.getAttribute("target")).toBe("_blank");
            expect(link.getAttribute("rel")).toBe("noopener noreferrer");
        }
        // The white is the bubble's own rule now
        const rules = [...target.querySelectorAll("style")].map((style) => style.textContent ?? "").join("\n");
        expect(rules).toMatch(/\.message-bubble a[^{]*\{\s*color:\s*white;/);
    });

    it("keeps a code block with its highlighting", async () => {
        const body = await draw("```js\nconst a = 1;\n```");
        const code = body.querySelector("pre code");
        expect(code?.getAttribute("class")).toBe("hljs language-js");
        expect(code?.querySelector(".hljs-keyword")?.textContent).toBe("const");
        expect(body.querySelector("[style]")).toBeNull();
    });

    it("keeps the colours of a css code block", async () => {
        const body = await draw("```css\ndiv.a > #b { color: red; }\n```");
        expect(body.querySelector("code")?.getAttribute("class")).toBe("hljs language-css");
        expect(body.querySelector(".hljs-selector-tag")?.textContent).toBe("div");
        expect(body.querySelector(".hljs-selector-class")?.textContent).toBe(".a");
        expect(body.querySelector(".hljs-selector-id")?.textContent).toBe("#b");
    });

    it("cleans a Brick's message the same way: elements only, and its links still white and in a new tab", async () => {
        const body = await draw(
            'Hi [page](https://example.com/a)\n\n<style>x{color:red}</style><h1 class="a-class" id="b" style="color: red">T</h1>',
            true
        );
        expect(body.querySelector("style")).toBeNull();
        expect(body.innerHTML).not.toContain("x{color:red}");
        expect(body.querySelector("h1")?.textContent).toBe("T");
        expect(body.querySelector("h1")?.hasAttribute("class")).toBe(false);
        expect(body.querySelector("h1")?.hasAttribute("id")).toBe(false);
        expect(body.querySelector("[style]")).toBeNull();
        const link = body.querySelector("a");
        expect(link?.getAttribute("href")).toBe("https://example.com/a");
        expect(link?.getAttribute("target")).toBe("_blank");
    });
});
