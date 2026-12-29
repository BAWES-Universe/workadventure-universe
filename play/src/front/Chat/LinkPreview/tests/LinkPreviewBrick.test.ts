import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.mock("../../../Connection/ConnectionManager", () => ({
    connectionManager: { applications: [], youtubeToolActivated: true, googleDocsToolActivated: true },
}));
// Room links have their own tests (LinkPreviewRoom); their card reads the game's stores
vi.mock("../roomLinkOfChat", () => ({ roomLinkOfChat: () => undefined }));
vi.mock("../RoomLinkCard.svelte", () => ({ default: class {} }));
vi.mock("../../../Stores/CoWebsiteStore", () => ({
    coWebsites: { add: vi.fn() },
    openedByPersonCoWebsite: <T>(coWebsite: T) => coWebsite,
}));
vi.mock("../../ChatSheetStore", () => ({ lowerChatSheet: vi.fn() }));
vi.mock("../../../WebRtc/CoWebsite/SimpleCoWebsite", () => ({ SimpleCoWebsite: class {} }));
vi.mock("../../../WebRtc/CoWebsite/ArtifactCoWebsite", () => ({ ArtifactCoWebsite: class {} }));
vi.mock("../../../Artifacts/versionPicture", () => ({ versionPicture: vi.fn(() => Promise.resolve(undefined)) }));
vi.mock("../../../Artifacts/artifactLinkCard", () => ({
    artifactIdOfLink: () => undefined,
    linkedArtifactCard: vi.fn(),
}));
vi.mock("../LinkPreviewFetcher", async () => {
    const { writable } = await import("svelte/store");
    return {
        fetchWebPreview: vi.fn(() => Promise.resolve({ title: "A page", description: "About it" })),
        fetchYoutubePreview: vi.fn(() => new Promise<never>(() => {})),
        playingChatVideoStore: writable(undefined),
    };
});
vi.mock("../../../Stores/UserInputStore", async () => {
    const { writable } = await import("svelte/store");
    return { lightboxOpenStore: writable(false) };
});
vi.mock("../../Components/Room/MessageActions/availableActions", () => ({ saveMessageFiles: vi.fn() }));
vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const text = (value: string) => () => value;
    return {
        default: readable({
            chat: {
                linkPreview: {
                    openHere: text("Open here"),
                    newTab: text("New tab"),
                    play: text("Play"),
                    openOn: text("Open on"),
                },
                messageActions: { save: text("Save") },
            },
        }),
    };
});

import { fetchWebPreview } from "../LinkPreviewFetcher";
import LinkPreview from "../LinkPreview.svelte";

describe("a link's preview and a Brick's message (nothing asks the site when the message is read)", () => {
    let target: HTMLElement;
    let preview: LinkPreview | undefined;

    beforeEach(() => {
        vi.mocked(fetchWebPreview).mockClear();
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        preview?.$destroy();
        preview = undefined;
        target.remove();
    });

    it("does not ask our server to fetch another site's page for a Brick's link", async () => {
        preview = new LinkPreview({ target, props: { body: "https://track.example/a?u=1", alone: true, brick: true } });
        await tick();
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        expect(fetchWebPreview).not.toHaveBeenCalled();
        // The card is still there, drawn from the address alone: the site's name and a link to open it in a new tab
        const card = target.querySelector<HTMLAnchorElement>('[data-testid="webLinkPreview"]');
        expect(card?.getAttribute("href")).toBe("https://track.example/a?u=1");
        expect(card?.getAttribute("target")).toBe("_blank");
        expect(card?.getAttribute("rel")).toBe("noopener noreferrer");
        expect(card?.textContent).toContain("track.example");
        expect(card?.querySelector("img")).toBeNull();
        // A Brick's web card has no "Open here": whether the game may show a page in its window is the page's own answer, which is not asked for
        expect(target.querySelector('[data-testid="linkPreviewOpenHere"]')).toBeNull();
    });

    it("keeps Open here on a Brick's video card and App card (they need no answer from the site)", async () => {
        preview = new LinkPreview({
            target,
            props: { body: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", alone: true, brick: true },
        });
        await tick();
        expect(target.querySelector('[data-testid="youtubeLinkPreview"]')).not.toBeNull();
        expect(target.querySelector('[data-testid="linkPreviewOpenHere"]')).not.toBeNull();
    });

    it("does not ask for an App's page either (an enabled Google Docs link)", async () => {
        preview = new LinkPreview({
            target,
            props: { body: "https://docs.google.com/document/d/abc123/edit", alone: true, brick: true },
        });
        await tick();
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        expect(fetchWebPreview).not.toHaveBeenCalled();
    });

    it("still asks for an App's page in a person's message (the control)", async () => {
        preview = new LinkPreview({
            target,
            props: { body: "https://docs.google.com/document/d/abc123/edit", alone: true },
        });
        await vi.waitFor(() => expect(fetchWebPreview).toHaveBeenCalledTimes(1));
    });

    it("still gives a person's message its card", async () => {
        preview = new LinkPreview({ target, props: { body: "https://track.example/a?u=1", alone: true } });
        await vi.waitFor(() => expect(target.querySelector('[data-testid="webLinkPreview"]')).not.toBeNull());
        expect(fetchWebPreview).toHaveBeenCalledTimes(1);
    });
});
