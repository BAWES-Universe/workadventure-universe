import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable } from "svelte/store";

vi.hoisted(() => {
    // The game reads its settings from window.env when its parts are loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
vi.mock("../../../VoiceNote/AudioShape", () => ({ readAudioShape: () => Promise.resolve(undefined) }));
vi.mock("../Message/openSongInPlayer", () => ({ openSongInPlayer: vi.fn() }));
// Opening a file in the viewer reaches the whole game: the card is drawn as it is, with that part left out.
vi.mock("../../../../FileViewer/openFileViewer", async () => {
    const { readable } = await import("svelte/store");
    return {
        openChatFileInNewTab: vi.fn(),
        openChatFileInViewer: vi.fn(),
        openFileViewerKeys: readable(new Set<string>()),
    };
});
vi.mock("../../../../Stores/UserInputStore", async () => {
    const { writable } = await import("svelte/store");
    return { lightboxOpenStore: writable(false) };
});
vi.mock("../MessageActions/availableActions", () => ({ saveMessageFiles: vi.fn() }));
vi.mock("../../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    // Every label reads as its own path, so the golden shows which label sits where without caring for the wording.
    const labels = (path: string): unknown =>
        new Proxy(() => path, {
            get: (_target, key) => (typeof key === "string" ? labels(`${path}.${key}`) : undefined),
        });
    return { locale: readable("en-US"), default: readable(labels("LL")) };
});

import type { ChatMessageContent } from "../../../Connection/ChatConnection";
import MessageGallery from "../Message/MessageGallery.svelte";

const PIC = (n: number) => `https://cdn.example/files/pic-${n}.jpg`;

function content(urls: string[], body = ""): ChatMessageContent {
    const [url, ...rest] = urls;
    return {
        body,
        url,
        urls: rest,
        filename: undefined,
        fileNames: urls.map((u) => u.split("/").pop() ?? u),
    };
}

/** What the nearby chat sends today for N files: first in `url`, the rest in `urls`, their names in `fileNames`. */
const CASES: Record<string, string[]> = {
    "2 pictures": [PIC(1), PIC(2)],
    "3 pictures": [PIC(1), PIC(2), PIC(3)],
    "4 pictures": [PIC(1), PIC(2), PIC(3), PIC(4)],
    "6 pictures": [1, 2, 3, 4, 5, 6].map(PIC),
    "8 pictures (+2)": [1, 2, 3, 4, 5, 6, 7, 8].map(PIC),
    "2 pictures + pdf + audio": [
        PIC(1),
        PIC(2),
        "https://cdn.example/files/report.pdf",
        "https://cdn.example/files/note.mp3",
    ],
    "pictures + video": [PIC(1), "https://cdn.example/files/clip.mp4", PIC(2)],
    "pdf + audio only": ["https://cdn.example/files/report.pdf", "https://cdn.example/files/note.mp3"],
};

describe("the nearby gallery renders the same with no caption and no upload state (golden)", () => {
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
        document.querySelectorAll("[data-lightbox]").forEach((viewer) => viewer.remove());
    });

    for (const [name, urls] of Object.entries(CASES)) {
        for (const body of ["", "Look at these"]) {
            it(`${name}, words: ${body === "" ? "none" : "yes"}`, async () => {
                shown = new MessageGallery({ target, props: { content: readable(content(urls, body)) } });
                await tick();
                const html = target.innerHTML.replace(/ svelte-[a-z0-9]+/g, "").replace(/\s+/g, " ");
                expect(html).toMatchSnapshot();
            });
        }
    }
});

describe("a gallery of files kept by the chat server (their addresses have no ending)", () => {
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

    const blobs = ["blob:https://play.test/a", "blob:https://play.test/b", "blob:https://play.test/c"];
    const draw = async (extra: Partial<ChatMessageContent>) => {
        shown = new MessageGallery({
            target,
            props: {
                content: readable({ ...content(blobs, "words"), fileNames: ["a.jpg", "b.jpg", "c.mp4"], ...extra }),
            },
        });
        await tick();
        return target.innerHTML;
    };

    it("is read from the end of each address when nothing says what the files are, as today", async () => {
        const html = await draw({});
        // No ending: every address reads as a file, so there are no picture tiles.
        expect(html).not.toContain("<img");
        expect(html.match(/data-testid="fileCard"/g)).toHaveLength(3);
    });

    it("draws pictures and a video when the content says what each file is", async () => {
        const html = await draw({ itemTypes: ["image", "image", "video"] });
        expect(html.match(/<img/g)).toHaveLength(2);
        expect(html).toContain('data-testid="filePreview"');
        expect(html).not.toContain(">FILE<");
    });
});

describe("the width of a gallery", () => {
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

    const draw = async (props: { capped?: boolean }) => {
        shown = new MessageGallery({
            target,
            props: { content: readable(content([PIC(1), PIC(2), PIC(3)])), ...props },
        });
        await tick();
        return target.querySelector(".gallery-container");
    };

    it("is kept to about one picture's width in a chat that keeps one message per file", async () => {
        expect((await draw({ capped: true }))?.classList.contains("gallery-capped")).toBe(true);
    });

    it("is left to its bubble in nearby chat, as before", async () => {
        expect((await draw({}))?.classList.contains("gallery-capped")).toBe(false);
    });
});

describe("a gallery whose files are not here yet", () => {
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

    const draw = async (extra: Partial<ChatMessageContent>) => {
        shown = new MessageGallery({
            target,
            props: {
                content: readable({
                    body: "",
                    url: undefined,
                    urls: undefined,
                    filename: undefined,
                    fileNames: ["a.jpg", "b.jpg"],
                    ...extra,
                }),
            },
        });
        await tick();
        return target;
    };

    it("shows the loading placeholder, with or without words, never an empty bubble", async () => {
        const view = await draw({});
        expect(view.querySelector('[data-testid="messageGalleryLoading"]')).not.toBeNull();
    });

    it("says the files could not be loaded when every download failed", async () => {
        const view = await draw({ mediaFailed: true });
        expect(view.querySelector('[data-testid="messageGalleryFailed"]')).not.toBeNull();
        expect(view.querySelector('[data-testid="messageGalleryLoading"]')).toBeNull();
    });

    it("says the files are gone when none exists any more", async () => {
        const view = await draw({ mediaFailed: true, mediaGone: true });
        expect(view.querySelector('[data-testid="messageGalleryGone"]')).not.toBeNull();
    });

    it("names a file that could not be fetched beside the ones that could, and a file that is gone", async () => {
        const view = await draw({
            url: PIC(1),
            urls: [PIC(2)],
            unavailable: [
                { name: "notes.md", gone: false },
                { name: "old.png", gone: true },
            ],
        });
        const lines = [...view.querySelectorAll('[data-testid="messageGalleryUnavailable"] > div')].map((line) =>
            line.textContent?.replace(/\s+/g, " ").trim()
        );
        expect(lines).toEqual(["notes.md: LL.chat.audioFile.cantLoad", "old.png: LL.chat.file.gone"]);
        expect(view.querySelectorAll("img")).toHaveLength(2);
    });

    it("says nothing about files when all of them are here", async () => {
        const view = await draw({ url: PIC(1), urls: [PIC(2)] });
        expect(view.querySelector('[data-testid="messageGalleryUnavailable"]')).toBeNull();
    });

    it("shows no placeholder once the files are here", async () => {
        const view = await draw({ url: PIC(1), urls: [PIC(2)] });
        expect(view.querySelector('[data-testid="messageGalleryLoading"]')).toBeNull();
        expect(view.querySelectorAll("img")).toHaveLength(2);
    });
});
