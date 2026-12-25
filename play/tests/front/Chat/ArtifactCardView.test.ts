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
import {
    forgetCardPreviews,
    PREVIEW_KEPT_MS,
    PREVIEW_MAX_BYTES,
    PREVIEW_MAX_ELEMENTS,
    stillDocument,
} from "../../../src/front/Artifacts/artifactPreview";
import { blackListManager } from "../../../src/front/WebRtc/BlackListManager";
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

    function mountCard(version: number, props: Record<string, unknown> = {}): HTMLButtonElement {
        component = new ArtifactCardView({
            target,
            props: { card: card(version), makerName: "Scout", ...props },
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

        const CHAT = { kind: "nearby", ref: "bubble" };
        const MENU = "<h1>Menu</h1><p>Soup of the day</p>";
        const answer = (version: Record<string, unknown> = {}, content = MENU) => ({
            version: {
                number: 2,
                createdAt: new Date().toISOString(),
                sizeBytes: 900,
                url: "https://files.example/a/2",
                ...version,
            },
            content,
        });
        const page = (version: number) => ({ card: { ...card(version), kind: "page" } });
        const picture = () => target.querySelector<HTMLIFrameElement>('[data-testid="artifactCardPicture"]');

        beforeEach(() => {
            forgetCardPreviews();
            api.fetchArtifactCode.mockResolvedValue(answer());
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

        afterEach(() => {
            vi.unstubAllGlobals();
            vi.useRealTimers();
            blackListManager.cancelBlackList("sender-uuid");
        });

        /** happy-dom lays nothing out, so the picture's box is given a width. */
        async function visible(): Promise<void> {
            Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 316 });
            show(true);
            await vi.waitFor(() => expect(api.fetchArtifactCode).toHaveBeenCalled());
            await tick();
            await tick();
        }

        it("asks for nothing until the card is on screen, then draws the card's version as a still", async () => {
            mountCard(2, page(2));
            await tick();
            expect(api.fetchArtifactCode).not.toHaveBeenCalled();

            await visible();
            expect(api.fetchArtifactCode).toHaveBeenCalledWith(ID, 2, CHAT);
            await vi.waitFor(() => expect(picture()).not.toBeNull());
            // An empty sandbox: nothing in the page runs
            expect(picture()?.getAttribute("sandbox")).toBe("");
            expect(picture()?.getAttribute("srcdoc")).toContain("default-src 'none'");
            expect(picture()?.getAttribute("srcdoc")).toContain("Soup of the day");
            expect(target.textContent).toContain("chat.artifacts.cardUpdatedNow(");

            // Scrolled away: the frame goes.
            show(false);
            await tick();
            expect(picture()).toBeNull();
        });

        it.each([
            ["is a mini app, which its scripts make", {}, {}],
            ["is larger than the chat draws", page(2), { sizeBytes: PREVIEW_MAX_BYTES + 1 }],
            ['has no address, as a "Just you" page', page(2), { url: null }],
        ])("shows no picture when the page %s", async (_, props, version) => {
            api.fetchArtifactCode.mockResolvedValue(answer(version));
            mountCard(2, props);
            await visible();
            await vi.waitFor(() => expect(target.textContent).toContain("chat.artifacts.cardUpdatedNow("));
            expect(picture()).toBeNull();
            expect(target.querySelector(".picture")).toBeNull();
        });

        it("keeps the card without a picture for someone who may not open it", async () => {
            api.fetchArtifactCode.mockRejectedValue(new api.ArtifactRequestError(404, "not_found"));
            const button = mountCard(2, page(2));
            await visible();
            await vi.waitFor(() => expect(target.querySelector(".picture")).toBeNull());
            expect(button.textContent).toContain("Quests board");
            expect(button.textContent).toContain("chat.artifacts.cardVersion(");
        });

        it("asks again after a few minutes, so a page since made private stops being drawn", async () => {
            vi.useFakeTimers({ toFake: ["Date"] });
            mountCard(2, page(2));
            await visible();
            await vi.waitFor(() => expect(picture()).not.toBeNull());

            api.fetchArtifactCode.mockRejectedValue(new api.ArtifactRequestError(404, "not_found"));
            show(false);
            await tick();
            vi.setSystemTime(Date.now() + PREVIEW_KEPT_MS + 1);
            await visible();
            await vi.waitFor(() => expect(target.querySelector(".picture")).toBeNull());
            expect(api.fetchArtifactCode).toHaveBeenCalledTimes(2);
        });

        it("draws nothing for someone who is blocked, and takes it away when they are blocked later", async () => {
            mountCard(2, { ...page(2), senderUuid: "sender-uuid" });
            await visible();
            await vi.waitFor(() => expect(picture()).not.toBeNull());

            blackListManager.blackList("sender-uuid");
            await tick();
            expect(picture()).toBeNull();
            expect(target.querySelector(".picture")).toBeNull();

            component?.$destroy();
            component = undefined;
            forgetCardPreviews();
            api.fetchArtifactCode.mockClear();
            mountCard(2, { ...page(2), senderUuid: "sender-uuid" });
            show(true);
            await tick();
            expect(api.fetchArtifactCode).not.toHaveBeenCalled();
        });
    });

    describe("the still of a page", () => {
        const read = (content: string, address = "https://files.example/p/v2.html", drawing = false) => {
            const still = stillDocument(content, address, drawing);
            return still === undefined ? undefined : new DOMParser().parseFromString(still, "text/html");
        };

        it("lets in only the page's own files and fonts, under a policy ahead of anything it holds", () => {
            const still = stillDocument(
                '<img src="https://evil.example/?x">',
                'https://files.example/p/a;b,c/v2.html"',
                false
            )!;
            const doc = new DOMParser().parseFromString(still, "text/html");
            const policy = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute("content")!;
            expect(policy).toContain("default-src 'none'");
            expect(policy).toContain("img-src https://files.example/p/a%3Bb%2Cc/ data:");
            expect(policy).not.toContain("script-src");
            expect(policy).not.toContain("connect-src");
            expect(policy).not.toContain("evil.example");
            expect(still.indexOf("Content-Security-Policy")).toBeLessThan(still.indexOf("evil.example"));
        });

        it("takes out what could run, move the frame or reach another site", () => {
            const doc = read(
                `<head><meta http-equiv="refresh" content="0;url=https://evil.example/">
                <base href="https://evil.example/"><link rel="preconnect" href="https://evil.example">
                <link rel="dns-prefetch" href="//evil.example"><link rel="prefetch" href="https://evil.example/a">
                <link rel="stylesheet" href="https://evil.example/a.css">
                <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter"></head>
                <body><p>Soup of the day</p><script>new RTCPeerConnection()</script><noscript>on</noscript>
                <iframe src="https://evil.example/"></iframe><object data="x"></object><embed src="x">
                <template shadowrootmode="open"><link rel="preconnect" href="https://evil.example"></template>
                <svg><animate attributeName="x"/><script>1</script></svg>
                <p>Enough words are written here for this page to be drawn as it is.</p></body>`
            )!;
            expect(doc.querySelector("script,noscript,template,iframe,object,embed,animate")).toBeNull();
            expect([...doc.querySelectorAll("link")].map((link) => link.getAttribute("href"))).toEqual([
                "https://fonts.googleapis.com/css2?family=Inter",
            ]);
            expect([...doc.querySelectorAll("meta[http-equiv]")].map((m) => m.getAttribute("http-equiv"))).toEqual([
                "Content-Security-Policy",
                "x-dns-prefetch-control",
            ]);
            // Only our own base, at the page's address
            expect([...doc.querySelectorAll("base")].map((base) => base.getAttribute("href"))).toEqual([
                "https://files.example/p/v2.html",
            ]);
        });

        it("has no picture for a page that its scripts build, or one too big to lay out", () => {
            expect(read('<div id="root"></div><script src="app.js"></script>')).toBeUndefined();
            expect(read(`<h1>Loading</h1><script>build()</script>`)).toBeUndefined();
            expect(read(`<img src="a.png"><script>zoom()</script>`)).not.toBeUndefined();
            expect(read("<p>x</p>".repeat(PREVIEW_MAX_ELEMENTS))).toBeUndefined();
            expect(read("x", "javascript:alert(1)")).toBeUndefined();
        });
    });
});
