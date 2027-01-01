import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The tests run Svelte's server build, where onMount does nothing: the client build is what draws the row
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
const fetched = vi.hoisted(() => vi.fn());
vi.mock("../../../../LinkPreview/LinkPreviewFetcher", () => ({ fetchWebPreview: fetched }));
vi.mock("../../../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));
vi.mock("../../../../../Artifacts/openArtifactLink", () => ({ openArtifactLink: vi.fn(() => false) }));
vi.mock("../../../../LinkPreview/ChatLinkKind", () => ({ classifyChatLink: () => ({ kind: "web" }) }));

import type { ChatMessage } from "../../../../Connection/ChatConnection";
import { ARTIFACT_CHAT_CONTEXT } from "../../../../../Artifacts/artifactChatContext";
import { openArtifactLink } from "../../../../../Artifacts/openArtifactLink";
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

    const chat = { kind: "dm", ref: "!room:example.org" } as const;
    const draw = (brickDirect: boolean, url = "https://tracker.example/u/123") => {
        const message = {
            id: "$m",
            date: new Date(0),
            sender: { chatId: "@x:matrix.test", username: "X" },
            brickDirect,
        } as unknown as ChatMessage;
        shown = new LinkRow({
            target,
            props: { url, message },
            context: new Map([[ARTIFACT_CHAT_CONTEXT, () => chat]]),
        });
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

    it("opens an artifact from Shared with its chat only on an ordinary click", async () => {
        const url = "https://orbit.example/a/0f8fad5b-d9cb-469f-a165-70867728950e";
        await draw(true, url);
        vi.mocked(openArtifactLink).mockReturnValueOnce(true);
        const row = target.querySelector("a");
        for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { button: 1 }]) {
            const alternate = new MouseEvent("click", { cancelable: true, ...modifiers });
            row?.dispatchEvent(alternate);
            expect(alternate.defaultPrevented).toBe(false);
        }
        expect(openArtifactLink).not.toHaveBeenCalled();
        const plain = new MouseEvent("click", { cancelable: true });
        row?.dispatchEvent(plain);
        expect(plain.defaultPrevented).toBe(true);
        expect(openArtifactLink).toHaveBeenCalledWith(url, "", chat);
    });
});
