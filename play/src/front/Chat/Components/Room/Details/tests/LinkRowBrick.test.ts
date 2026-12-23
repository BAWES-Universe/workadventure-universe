import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The tests run Svelte's server build, where onMount does nothing: the client build is what draws the row
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
const fetched = vi.hoisted(() => vi.fn());
vi.mock("../../../../LinkPreview/LinkPreviewFetcher", () => ({ fetchWebPreview: fetched }));
vi.mock("../../../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));
vi.mock("../../../../../Artifacts/openArtifactLink", () => ({ openArtifactLink: () => false }));
vi.mock("../../../../LinkPreview/ChatLinkKind", () => ({ classifyChatLink: () => ({ kind: "web" }) }));

import type { ChatMessage } from "../../../../Connection/ChatConnection";
import LinkRow from "../LinkRow.svelte";

// A link in a Brick's direct chat asks no outside site for anything, also in the chat's Shared > Links tab (reply cards F9, D9)
describe("a link row of the Shared > Links tab", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    beforeEach(() => {
        // No observer: the row asks for its preview at once, which is what a row in view does
        vi.stubGlobal("IntersectionObserver", undefined);
        fetched.mockReset();
        fetched.mockResolvedValue({
            title: "Tracker page",
            siteName: "Tracker",
            image: "https://tracker.example/p.png",
        });
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    const draw = (brickDirect: boolean) => {
        const message = {
            id: "$m",
            date: new Date(0),
            sender: { chatId: "@x:matrix.test", username: "X" },
            brickDirect,
        } as unknown as ChatMessage;
        shown = new LinkRow({ target, props: { url: "https://tracker.example/u/123", message } });
        return new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
    };

    it("asks no page for a Brick's link and loads no picture from it", async () => {
        await draw(true);
        expect(fetched).not.toHaveBeenCalled();
        expect(target.querySelector("img")).toBeNull();
        expect(target.textContent).toContain("tracker.example");
    });

    it("still gives a person's link its preview (the control)", async () => {
        await draw(false);
        expect(fetched).toHaveBeenCalledTimes(1);
        expect(target.querySelector("img")?.getAttribute("src")).toBe("https://tracker.example/p.png");
    });
});
