/**
 * Reply cards F9 (no regression test 7, the network trace): a Brick's direct message makes no request to an outside site on its
 * own: not for a markdown or HTML picture in its text, not for the picture of a link card, a video's thumbnail or an App's icon.
 * People's messages are drawn as before (the control).
 *
 * Two proofs. First, the page the components draw is searched for every address a browser would load by itself. Second, the same
 * page is opened in a real Chromium whose network is watched: it must ask for nothing outside (the control must ask for plenty,
 * or the watch proves nothing).
 */
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";

// The tests run Svelte's server build, where onMount does nothing: the client build is what makes the chat's Shared > Links rows ask for a preview
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../Connection/ConnectionManager", () => ({
    connectionManager: {
        applications: [],
        youtubeToolActivated: true,
        googleDocsToolActivated: false,
        googleSheetsToolActivated: false,
        googleSlidesToolActivated: false,
        googleDriveToolActivated: false,
        klaxoonToolActivated: false,
        eraserToolActivated: false,
        excalidrawToolActivated: false,
        excalidrawToolDomains: [],
        cardsToolActivated: false,
        tldrawToolActivated: false,
    },
}));
// Room links have their own tests (LinkPreviewRoom); their card reads the game's stores
vi.mock("../../LinkPreview/roomLinkOfChat", () => ({ roomLinkOfChat: () => undefined }));
vi.mock("../../LinkPreview/RoomLinkCard.svelte", () => ({ default: class {} }));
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
vi.mock("../../LinkPreview/openChatLinkHere", () => ({ openChatLinkHere: vi.fn() }));
vi.mock("../../LinkPreview/LinkPreviewFetcher", async () => {
    const { writable: store } = await import("svelte/store");
    return {
        // The page's own picture, as the pusher would give it: an outside address
        fetchWebPreview: vi.fn(() =>
            Promise.resolve({ title: "A page", description: "About it", image: "https://pictures.example/og.png" })
        ),
        fetchYoutubePreview: vi.fn(() => Promise.resolve({ title: "A video", channel: "A channel" })),
        playingChatVideoStore: store(undefined),
    };
});
vi.mock("../../../Stores/UserInputStore", async () => {
    const { writable: store } = await import("svelte/store");
    return { lightboxOpenStore: store(false) };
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
                details: { sentBy: text("Sent by someone"), you: text("You") },
                session: { proximityTag: text("Nearby") },
            },
        }),
        locale: readable("en"),
    };
});

import { fetchWebPreview, fetchYoutubePreview } from "../../LinkPreview/LinkPreviewFetcher";
import type { ChatMessage, ChatMessageContent } from "../../Connection/ChatConnection";
import LinkPreview from "../../LinkPreview/LinkPreview.svelte";
import LinkRow from "../../Components/Room/Details/LinkRow.svelte";
import MessageText from "../../Components/Room/Message/MessageText.svelte";
import { MESSAGE_SENDER_CONTEXT } from "../../Components/Room/Message/messageSenderContext";

const content = (body: string): ChatMessageContent => ({
    body,
    url: undefined,
    urls: undefined,
    filename: undefined,
    fileNames: undefined,
});

/** What a Brick might put in a reply, and a link in each of the kinds a card draws. */
const TEXTS = [
    "Here you go ![Lamp](https://pictures.example/lamp.png) and ![](https://tracker.example/pixel.gif)",
    'A raw one: <img src="https://pictures.example/raw.png" alt="raw"> and <img src="https://tracker.example/p.gif" width="1" height="1">',
    '<picture><source srcset="https://pictures.example/a.webp"><img src="https://pictures.example/a.png"></picture>',
    '<p style="background:url(https://pictures.example/bg.png)">styled</p><table background="https://pictures.example/t.png"><tr><td>x</td></tr></table>',
    '<iframe src="https://frames.example/"></iframe><video poster="https://pictures.example/poster.png" src="https://pictures.example/v.mp4"></video>',
    '<svg><image href="https://pictures.example/s.png"/></svg><link rel="stylesheet" href="https://pictures.example/s.css">',
    "Reference style: ![shot][1]\n\n[1]: https://pictures.example/ref.png",
    "A normal link https://shop.example/lamp and bare shop.example/a",
    // The words a tap on a card sends as the person (drawn quietly too, because they carry the card's text)
    "I prefer the Lamp https://tracker.example/p.png from Shop www.tracker.example/x.png and tracker.example/y.png.",
];
const LINKS = [
    "https://shop.example/lamp", // a web card with a picture
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ", // a video card (thumbnail, title)
    "https://pictures.example/cat.png", // a picture link
    "https://static.klipy.com/ii/abc/cat.gif", // a GIF
    "https://tracker.example/p.png", // the picture link of a tap's words
];

async function drawn(brick: boolean): Promise<string> {
    const page = document.createElement("div");
    document.body.appendChild(page);
    const parts: Array<{ $destroy: () => void }> = [];
    const context = new Map([[MESSAGE_SENDER_CONTEXT, { name: "Brick", isMine: false, brickDirect: brick }]]);
    for (const body of TEXTS) {
        const holder = document.createElement("div");
        page.appendChild(holder);
        parts.push(
            new MessageText({ target: holder, props: { content: writable(content(body)), hasDepth: false }, context })
        );
    }
    for (const link of LINKS) {
        for (const alone of [true, false]) {
            const holder = document.createElement("div");
            page.appendChild(holder);
            parts.push(new LinkPreview({ target: holder, props: { body: link, alone, brick } }));
        }
        // The chat's Shared > Links tab lists every link of the chat, a Brick's too
        const holder = document.createElement("div");
        page.appendChild(holder);
        const message = {
            id: "$m",
            date: new Date(0),
            sender: { chatId: "@x:matrix.test", username: "X" },
            brickDirect: brick,
        } as unknown as ChatMessage;
        parts.push(new LinkRow({ target: holder, props: { url: link, message } }));
    }
    // The previews' answers arrive, and the cards draw what they have
    await tick();
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 20);
    });
    await tick();
    const html = page.innerHTML;
    for (const part of parts) part.$destroy();
    page.remove();
    return html;
}

/** Every address in some HTML a browser asks for without a tap. */
function autoLoads(html: string): string[] {
    const template = document.createElement("template");
    template.innerHTML = html;
    const found: string[] = [];
    for (const element of Array.from(template.content.querySelectorAll("*"))) {
        const tag = element.tagName.toLowerCase();
        for (const name of ["src", "srcset", "poster", "background", "data"]) {
            const value = element.getAttribute(name);
            if (value) found.push(`${tag}[${name}]=${value}`);
        }
        const style = element.getAttribute("style") ?? "";
        if (/url\(/i.test(style)) found.push(`${tag}[style]=${style}`);
        // The components' own style block and icons are the game's; what counts is anything that names an address to load
        if (tag === "style" && /url\(|@import/i.test(element.textContent ?? "")) found.push("<style with an address>");
        if (
            [
                "link",
                "iframe",
                "frame",
                "object",
                "embed",
                "video",
                "audio",
                "source",
                "image",
                "use",
                "foreignobject",
            ].includes(tag)
        )
            found.push(`<${tag}>`);
    }
    return found;
}

describe("a Brick's direct message, drawn", () => {
    it("asks for nothing outside by itself: the page has no picture, frame, media or style address", async () => {
        const html = await drawn(true);
        // The page was really drawn (the pictures became links, the cards are there)
        expect(html).toContain('href="https://pictures.example/lamp.png"');
        expect(html).toContain('data-testid="youtubeLinkPreview"');
        // Another site's page is not looked up for a card either: the card is drawn from the address alone (no title or picture of the page)
        expect(html).toContain('data-testid="webLinkPreview"');
        // The chat's Shared > Links rows are in the page too, with no page asked for and no picture
        expect(html).toContain('data-testid="sharedLink"');
        expect(html).not.toContain("About it");
        // Only the Universe's own icons may load: data and blob addresses, or a root-relative path (one slash: "//host/x" is an outside host)
        const outside = autoLoads(html).filter((entry) => !/=(?:data:|blob:|\/(?!\/))/.test(entry));
        expect(outside).toEqual([]);
    });

    it("does not ask YouTube for the video's title either", async () => {
        vi.mocked(fetchYoutubePreview).mockClear();
        vi.mocked(fetchWebPreview).mockClear();
        await drawn(true);
        expect(fetchYoutubePreview).not.toHaveBeenCalled();
        // Nor does our server ask another site for its page when the message is read (a read signal for a tracking link)
        expect(fetchWebPreview).not.toHaveBeenCalled();
    });

    it("keeps the words and the links of the message, and the actions of its video card", async () => {
        const html = await drawn(true);
        expect(html).not.toContain("A page");
        expect(html).toContain('href="https://shop.example/lamp"');
        expect(html).toContain("shop.example");
        expect(html).toContain('data-testid="youtubeLinkPreviewPlay"');
        // A picture that is the whole message is still reachable as a link
        expect(html).toContain('href="https://pictures.example/cat.png"');
    });

    it("draws a person's message as before (the control): its pictures are there to be loaded", async () => {
        const html = await drawn(false);
        const hosts = autoLoads(html).join("\n");
        expect(hosts).toContain("https://pictures.example/lamp.png");
        expect(hosts).toContain("https://pictures.example/og.png");
        expect(hosts).toContain("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
        expect(hosts).toContain("https://pictures.example/cat.png");
        // A person's links in the Shared > Links tab do load their page's picture (so the empty answer for a Brick means something)
        const rows = document.createElement("template");
        rows.innerHTML = html;
        expect(rows.content.querySelectorAll('[data-testid="sharedLink"] img').length).toBeGreaterThan(0);
    });
});

// The real network watch. Needs a Chromium: the one Playwright installed, or the sandbox's own; without one only this part is skipped.
interface WatchedRoute {
    request: () => { url: () => string };
    fulfill: (response: { status: number; contentType: string; body: Buffer }) => Promise<void>;
}
interface WatchedPage {
    route: (pattern: string, handler: (route: WatchedRoute) => Promise<void>) => Promise<void>;
    setContent: (html: string, options: { waitUntil: "load" }) => Promise<void>;
    waitForTimeout: (ms: number) => Promise<void>;
}
interface WatchedBrowser {
    newContext: () => Promise<{ newPage: () => Promise<WatchedPage>; close: () => Promise<void> }>;
    close: () => Promise<void>;
}
interface BrowserType {
    launch: (options?: object) => Promise<WatchedBrowser>;
}

async function launchChromium(): Promise<WatchedBrowser | undefined> {
    let chromium: BrowserType;
    try {
        chromium = (createRequire(import.meta.url)("playwright") as { chromium: BrowserType }).chromium;
    } catch {
        return undefined;
    }
    const own = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? "/opt/pw-browsers/chromium";
    return chromium
        .launch()
        .catch(() => chromium.launch({ executablePath: own, args: ["--no-sandbox"] }))
        .catch(() => undefined);
}

describe("the same page in a real browser (network trace)", () => {
    let browser: WatchedBrowser | undefined;
    beforeAll(async () => {
        browser = await launchChromium();
        if (!browser)
            console.warn("[BrickNoOutsideRequests] no Chromium here: the real-browser network trace is skipped");
    }, 60_000);
    afterAll(async () => {
        await browser?.close();
    });

    /** The addresses the page asked for, with every one of them answered with an empty picture so the page itself finishes loading. */
    async function trace(html: string): Promise<string[]> {
        const context = await (browser as WatchedBrowser).newContext();
        const page = await context.newPage();
        const asked: string[] = [];
        await page.route("**/*", (route) => {
            const url = route.request().url();
            if (!url.startsWith("about:") && !url.startsWith("data:")) asked.push(url);
            return route.fulfill({
                status: 200,
                contentType: "image/gif",
                body: Buffer.from("R0lGODlhAQABAAAAACw=", "base64"),
            });
        });
        await page.setContent(`<!doctype html><html><body>${html}</body></html>`, { waitUntil: "load" });
        await page.waitForTimeout(300);
        await context.close();
        return asked;
    }

    it("a Brick's message: no request at all to any outside site", async ({ skip }) => {
        if (!browser) skip();
        expect(await trace(await drawn(true))).toEqual([]);
    }, 60_000);

    it("a person's message: the watch does see the outside requests (so the empty list above means something)", async ({
        skip,
    }) => {
        if (!browser) skip();
        const asked = await trace(await drawn(false));
        expect(asked.some((url) => url.startsWith("https://pictures.example/"))).toBe(true);
        expect(asked.some((url) => url.startsWith("https://i.ytimg.com/"))).toBe(true);
        expect(asked.some((url) => url.startsWith("https://tracker.example/"))).toBe(true);
    }, 60_000);
});
