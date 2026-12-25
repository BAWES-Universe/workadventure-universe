import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { get, readable } from "svelte/store";

vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount } = await import("svelte/internal");
    return { ...svelte, onMount };
});

const sheet = vi.hoisted(() => ({ lowerChatSheet: vi.fn(), bringOpenHereInFront: vi.fn() }));
vi.mock("../../../src/front/Chat/ChatSheetStore", () => ({ lowerChatSheet: sheet.lowerChatSheet }));
vi.mock("../../../src/front/Stores/SideWindowInFrontStore", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    bringOpenHereInFront: sheet.bringOpenHereInFront,
}));
// A pasted link's card asks Orbit again on the tap; these cards are a bot's, which never do.
vi.mock("../../../src/front/Artifacts/artifactLinkCard", () => ({ refreshLinkedArtifactCard: vi.fn() }));
// Every text is its own key, with what was put in it: "chat.artifacts.cardBy(Page,Scout)".
vi.mock("../../../src/i18n/i18n-svelte", () => {
    const deep = (path: string): unknown =>
        new Proxy((values?: Record<string, unknown>) => `${path}(${Object.values(values ?? {}).join(",")})`, {
            get: (_, key) => deep(path ? `${path}.${String(key)}` : String(key)),
        });
    return { default: readable(deep("")) };
});
const api = vi.hoisted(() => ({
    fetchArtifact: vi.fn(),
    fetchArtifactCode: vi.fn(),
    ArtifactRequestError: class extends Error {
        constructor(public readonly status: number, public readonly code: string) {
            super(code);
        }
        get notAvailable(): boolean {
            return this.status === 404;
        }
    },
}));
vi.mock("../../../src/front/Artifacts/ArtifactApi", () => api);

import ArtifactCardView from "../../../src/front/Artifacts/ArtifactCardView.svelte";
import { forgetCardPreviews, previewDocument, PREVIEW_MAX_BYTES } from "../../../src/front/Artifacts/artifactPreview";
import { ARTIFACT_CHAT_CONTEXT } from "../../../src/front/Artifacts/artifactChatContext";
import { openArtifactWindow } from "../../../src/front/Artifacts/openArtifact";
import { coWebsites } from "../../../src/front/Stores/CoWebsiteStore";
import type { ArtifactCard } from "../../../src/front/Artifacts/artifactCard";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const card = (version: number): ArtifactCard => ({
    id: ID,
    version,
    title: "Quests board",
    kind: "app",
    maker: undefined,
});

describe("an artifact card in the chat", () => {
    let target: HTMLElement;
    let component: { $destroy(): void } | undefined;

    beforeEach(() => {
        vi.clearAllMocks();
        coWebsites.empty();
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        component?.$destroy();
        component = undefined;
        target.remove();
        coWebsites.empty();
    });

    function mountCard(version: number): HTMLButtonElement {
        component = new ArtifactCardView({
            target,
            props: { card: card(version), makerName: "Scout" },
            context: new Map([[ARTIFACT_CHAT_CONTEXT, () => ({ kind: "nearby", ref: "bubble" })]]),
        });
        return [
            ...target.querySelectorAll<HTMLButtonElement>('[data-testid="artifactCard"]'),
        ].pop() as HTMLButtonElement;
    }

    it("shows its title and opens the window at its version, naming the chat and the maker", async () => {
        const button = mountCard(2);
        expect(button.textContent).toContain("Quests board");
        expect(button.classList.contains("open")).toBe(false);

        button.click();
        await tick();

        const opened = openArtifactWindow(ID);
        expect(opened?.chat).toEqual({ kind: "nearby", ref: "bubble" });
        expect(get(opened!.version)).toBe(2);
        expect(get(opened!.summary).makerName).toBe("Scout");
        expect(sheet.lowerChatSheet).toHaveBeenCalledTimes(1);
        expect(button.classList.contains("open")).toBe(true);
    });

    it("reuses the open window for another card of the same artifact and moves it to that version", async () => {
        const first = mountCard(1);
        first.click();
        await tick();
        const opened = openArtifactWindow(ID);

        const second = mountCard(3);
        second.click();
        await tick();

        expect(get(coWebsites)).toHaveLength(1);
        expect(openArtifactWindow(ID)).toBe(opened);
        expect(get(opened!.version)).toBe(3);
        expect(sheet.bringOpenHereInFront).toHaveBeenCalledTimes(2);
    });

    describe("with the page drawn on it", () => {
        /** Says which cards are on screen, as the browser's observer would. */
        let show: (visible: boolean) => void = () => undefined;

        beforeEach(() => {
            forgetCardPreviews();
            api.fetchArtifactCode.mockResolvedValue({ content: "<h1>Menu</h1>" });
            vi.stubGlobal(
                "IntersectionObserver",
                class {
                    constructor(report: (entries: { isIntersecting: boolean }[]) => void) {
                        show = (visible) => report([{ isIntersecting: visible }]);
                    }
                    observe() {}
                    disconnect() {}
                }
            );
        });

        afterEach(() => vi.unstubAllGlobals());

        const opened = (version: Record<string, unknown>) => ({
            artifact: { id: ID, title: "Quests board", kind: "app", version: 2 },
            version: { number: 2, createdAt: new Date().toISOString(), sizeBytes: 900, ...version },
        });
        const picture = () => target.querySelector<HTMLIFrameElement>('[data-testid="artifactCardPicture"]');
        /** happy-dom lays nothing out, so the picture's box is given a width. */
        async function visible(): Promise<void> {
            Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 316 });
            show(true);
            await vi.waitFor(() => expect(api.fetchArtifact).toHaveBeenCalled());
            await tick();
            await tick();
        }

        it("asks for nothing until the card is on screen, then draws the card's version, shut off", async () => {
            api.fetchArtifact.mockResolvedValue(opened({ url: "https://files.example/a/2" }));
            mountCard(2);
            await tick();
            expect(api.fetchArtifact).not.toHaveBeenCalled();

            await visible();
            expect(api.fetchArtifact).toHaveBeenCalledWith(ID, { kind: "nearby", ref: "bubble" }, 2);
            await vi.waitFor(() => expect(picture()).not.toBeNull());
            expect(api.fetchArtifactCode).toHaveBeenCalledWith(ID, 2, { kind: "nearby", ref: "bubble" });
            expect(picture()?.getAttribute("sandbox")).toBe("allow-scripts");
            expect(picture()?.getAttribute("srcdoc")).toContain("default-src 'none'");
            expect(picture()?.getAttribute("srcdoc")).toContain("Menu");
            expect(target.textContent).toContain("chat.artifacts.cardUpdatedNow(");

            // Scrolled away: the page stops running.
            show(false);
            await tick();
            expect(picture()).toBeNull();
        });

        it.each([
            ["is larger than the chat draws", { url: "https://files.example/a/2", sizeBytes: PREVIEW_MAX_BYTES + 1 }],
            ["has no address to draw from", { url: null }],
        ])("shows no picture when the page %s", async (_, version) => {
            api.fetchArtifact.mockResolvedValue(opened(version));
            mountCard(2);
            await visible();
            await vi.waitFor(() => expect(target.textContent).toContain("chat.artifacts.cardUpdatedNow("));
            expect(picture()).toBeNull();
            expect(target.querySelector(".picture")).toBeNull();
        });

        it("keeps the card without a picture for someone who may not open it", async () => {
            api.fetchArtifact.mockRejectedValue(new api.ArtifactRequestError(404, "not_found"));
            const button = mountCard(2);
            await visible();
            await vi.waitFor(() => expect(target.querySelector(".picture")).toBeNull());
            expect(button.textContent).toContain("Quests board");
            expect(button.textContent).toContain("chat.artifacts.cardVersion(");
        });

        it("shuts the page in: its own files, code libraries and fonts, and nowhere else", () => {
            const holder = previewDocument(
                '<img src="https://evil.example/?x">',
                'https://files.example/p/a;b,c/v2.html"',
                false
            )!;
            const doc = new DOMParser().parseFromString(holder, "text/html");
            const policy = doc.querySelector("meta[http-equiv]")!.getAttribute("content")!;
            expect(policy).toContain("default-src 'none'");
            expect(policy).toContain("img-src https://files.example/p/a%3Bb%2Cc/ data: blob:");
            expect(policy).toContain("connect-src data: blob:");
            expect(policy).not.toContain("evil.example");
            // The page's own frame has the same rules, ahead of anything the page holds
            const page = doc.querySelector("iframe")!.getAttribute("srcdoc")!;
            expect(doc.querySelector("iframe")!.getAttribute("sandbox")).toBe("allow-scripts");
            expect(page.indexOf("Content-Security-Policy")).toBeLessThan(page.indexOf("evil.example"));

            expect(previewDocument("<svg/>", "https://files.example/p/v2.svg", true)).not.toContain("script-src");
            expect(previewDocument("x", "javascript:alert(1)", false)).toBeUndefined();
        });
    });
});
