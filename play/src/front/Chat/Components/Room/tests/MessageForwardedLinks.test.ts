import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

// The tests run Svelte's server build, where onMount does nothing: the client build listens for the link's tap
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
vi.mock("../../../../Connection/ConnectionManager", () => ({
    connectionManager: { applications: [], youtubeToolActivated: true },
}));
vi.mock("../../../../Stores/CoWebsiteStore", async () => {
    const { writable } = await import("svelte/store");
    return { coWebsites: writable([]), openedByPersonCoWebsite: <T>(coWebsite: T) => coWebsite };
});
vi.mock("../../../ChatSheetStore", () => ({ lowerChatSheet: vi.fn() }));
vi.mock("../../../../WebRtc/CoWebsite/SimpleCoWebsite", () => ({ SimpleCoWebsite: class {} }));
vi.mock("../../../../WebRtc/CoWebsite/ArtifactCoWebsite", () => ({ ArtifactCoWebsite: class {} }));
vi.mock("../../../../Artifacts/openArtifact", () => ({
    openArtifactFromCard: vi.fn(),
    openArtifactFromLink: vi.fn(),
}));
vi.mock("../../../../Enum/EnvironmentVariable", () => ({ ADMIN_URL: "https://orbit.example" }));
vi.mock("../../../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://pusher.test/" }));
vi.mock("../../../../Connection/LocalUserStore", () => ({ localUserStore: { getAuthToken: () => "token" } }));
vi.mock("../../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));
vi.mock("../../../LinkPreview/LinkPreviewFetcher", async () => {
    const { writable } = await import("svelte/store");
    return {
        fetchWebPreview: vi.fn((url: string) => Promise.resolve({ url, title: "BAWES", siteName: "bawes.net" })),
        fetchYoutubePreview: vi.fn(() => new Promise<never>(() => {})),
        playingChatVideoStore: writable(undefined),
    };
});
vi.mock("../../../../Stores/UserInputStore", async () => {
    const { writable } = await import("svelte/store");
    return { lightboxOpenStore: writable(false) };
});
vi.mock("../MessageActions/availableActions", () => ({ saveMessageFiles: vi.fn() }));
// A room's card asks Orbit about the room: only that it is drawn matters here
vi.mock("../../../LinkPreview/roomLinkOfChat", () => ({
    roomLinkOfChat: (url: string) => (url.includes("/@/") ? { url, path: new URL(url).pathname } : undefined),
}));
vi.mock("../../../LinkPreview/RoomLinkCard.svelte", async () => ({
    default: (await import("./LinkPreviewProbe.svelte")).default,
}));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { openArtifactFromLink } from "../../../../Artifacts/openArtifact";
import { forgetLinkedArtifacts } from "../../../../Artifacts/artifactLinkCard";
import { fetchWebPreview } from "../../../LinkPreview/LinkPreviewFetcher";
import MessageForwarded from "../Message/MessageForwarded.svelte";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const LINK = `https://orbit.example/a/${ID}`;

function answer(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const mayOpen = () =>
    answer(200, {
        artifact: { id: ID, title: "Computer report", kind: "page", makerName: "Brick", version: 1 },
        you: { owner: false },
    });

describe("links in a forwarded message", () => {
    let shown: MessageForwarded | undefined;
    let target: HTMLElement;

    beforeEach(() => {
        loadLocale("en-US");
        setLocale("en-US");
        forgetLinkedArtifacts();
        vi.restoreAllMocks();
        vi.mocked(fetchWebPreview).mockClear();
        vi.mocked(openArtifactFromLink).mockClear();
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    async function show(words: string, note = "", linkCards = true): Promise<void> {
        shown = new MessageForwarded({ target, props: { forwarded: { words, note }, part: "body", linkCards } });
        await tick();
    }

    const q = (selector: string) => target.querySelector<HTMLElement>(selector);
    const cards = () => target.querySelectorAll('[data-testid="artifactCard"]');
    const text = () => q('[data-testid="forwardedWords"] .message-body');

    async function cardShown(): Promise<void> {
        await vi.waitFor(() => {
            if (cards().length === 0) throw new Error("not yet");
        });
        await tick();
    }

    it("shows a forwarded artifact as its card, without the long address over it", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(mayOpen());
        await show(LINK);
        await cardShown();
        expect(q('[data-testid="forwardedWords"] [data-testid="artifactCard"]')?.textContent).toContain(
            "Computer report"
        );
        await vi.waitFor(() => expect(text()).toBeNull());
    });

    it("keeps the sentence around an artifact's link, with the card under it", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(mayOpen());
        await show(`here is the computer artifact ${LINK}`);
        await cardShown();
        expect(text()?.textContent).toContain("here is the computer artifact");
        expect(text()?.querySelector("a")?.getAttribute("href")).toBe(LINK);
    });

    it("opens the artifact in the game window when its link in the words is tapped", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(mayOpen());
        await show(`here it is ${LINK}`);
        const click = new MouseEvent("click", { bubbles: true, cancelable: true });
        text()?.querySelector("a")?.dispatchEvent(click);
        expect(click.defaultPrevented).toBe(true);
        expect(openArtifactFromLink).toHaveBeenCalledWith(ID, "", undefined);
    });

    it("leaves a Ctrl click on that link to open a new tab", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(mayOpen());
        await show(`here it is ${LINK}`);
        const click = new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true });
        text()?.querySelector("a")?.dispatchEvent(click);
        expect(click.defaultPrevented).toBe(false);
        expect(openArtifactFromLink).not.toHaveBeenCalled();
    });

    it("keeps the address when the person may not open the artifact", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(answer(404, { error: "not_found" }));
        await show(LINK);
        await vi.waitFor(() => expect(fetchWebPreview).toHaveBeenCalledWith(LINK));
        expect(cards()).toHaveLength(0);
        expect(text()?.querySelector("a")?.getAttribute("href")).toBe(LINK);
    });

    it("previews a web link, from the words first and else from the note, one card a message", async () => {
        await show("see https://bawes.net/about", "and https://example.com");
        await vi.waitFor(() => expect(fetchWebPreview).toHaveBeenCalledWith("https://bawes.net/about"));
        expect(fetchWebPreview).toHaveBeenCalledTimes(1);
        shown?.$destroy();
        vi.mocked(fetchWebPreview).mockClear();
        await show("no link here", "look at https://example.com");
        await vi.waitFor(() => expect(fetchWebPreview).toHaveBeenCalledWith("https://example.com"));
    });

    it("shows a forwarded room link as the room's card, as a typed one", async () => {
        await show("meet me here https://game.example/@/bawes/office/lobby");
        expect(q('[data-testid="forwardedWords"] [data-testid="linkPreviewProbe"]')).not.toBeNull();
        expect(text()?.textContent?.trim()).toBe("meet me here");
        expect(fetchWebPreview).not.toHaveBeenCalled();
    });

    it("asks nothing for a link forwarded quiet, as the links of a reply with cards are", async () => {
        await show("<https://bawes.net/about>");
        expect(fetchWebPreview).not.toHaveBeenCalled();
    });

    it("previews nothing where the message is not one of words, as for a file's caption", async () => {
        await show("https://bawes.net/about", "", false);
        expect(fetchWebPreview).not.toHaveBeenCalled();
    });
});
