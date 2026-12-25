import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writable } from "svelte/store";

vi.mock("../../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));
vi.mock("../../../../Artifacts/openArtifactLink", () => ({ openArtifactLink: () => false }));
vi.mock("../../../LinkPreview/ChatLinkKind", () => ({ classifyChatLink: () => ({ kind: "web" }) }));

import type { ChatMessageContent } from "../../../Connection/ChatConnection";
import MessageText from "../Message/MessageText.svelte";
import { MESSAGE_SENDER_CONTEXT } from "../Message/messageSenderContext";

const content = (body: string): ChatMessageContent => ({
    body,
    url: undefined,
    urls: undefined,
    filename: undefined,
    fileNames: undefined,
});

// A Brick's picture becomes a link (reply cards F9). A picture that is itself a link must not become a link inside a link.
describe("a picture in a Brick's text", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    const draw = (body: string, brick: boolean) => {
        shown = new MessageText({
            target,
            props: { content: writable(content(body)), hasDepth: false },
            context: new Map([[MESSAGE_SENDER_CONTEXT, { name: "Brick", isMine: false, brickDirect: brick }]]),
        });
        return Array.from(target.querySelectorAll(".message-body a"));
    };

    it("is a link to the picture", () => {
        const links = draw("![Lamp](https://pictures.example/lamp.png)", true);
        expect(links.map((link) => link.getAttribute("href"))).toEqual(["https://pictures.example/lamp.png"]);
        expect(links[0].textContent).toBe("Lamp");
        expect(target.querySelector("img")).toBeNull();
    });

    it("keeps the link around a linked picture: one link, to the target, with the picture's description as its words", () => {
        const links = draw("[![Lamp](https://pictures.example/lamp.png)](https://shop.example/lamp)", true);
        expect(links).toHaveLength(1);
        expect(links[0].getAttribute("href")).toBe("https://shop.example/lamp");
        expect(links[0].textContent).toBe("Lamp");
        expect(target.querySelector("img")).toBeNull();
        expect(target.innerHTML).not.toContain("pictures.example");
    });

    it("does the same for a linked picture with no description, and for text beside it", () => {
        const links = draw(
            "Look: [![](https://pictures.example/lamp.png)](https://shop.example/lamp) and [more](https://shop.example/more)",
            true
        );
        expect(links.map((link) => link.getAttribute("href"))).toEqual([
            "https://shop.example/lamp",
            "https://shop.example/more",
        ]);
        expect(links[0].textContent).toBe("pictures.example");
        expect(links[1].textContent).toBe("more");
    });

    it("leaves a person's message as it was: the picture is drawn and loads", () => {
        draw("[![Lamp](https://pictures.example/lamp.png)](https://shop.example/lamp)", false);
        expect(target.querySelector("img")?.getAttribute("src")).toBe("https://pictures.example/lamp.png");
    });
});
