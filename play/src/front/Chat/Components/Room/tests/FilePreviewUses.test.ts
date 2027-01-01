import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable, writable } from "svelte/store";

const viewer = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock(
    "../../../../FileViewer/FilePreview.svelte",
    async () => await import("../../../../FileViewer/tests/FilePreviewStub.svelte")
);
vi.mock("../../../../FileViewer/openFileViewer", async () => {
    const { readable } = await import("svelte/store");
    return { openChatFileInViewer: viewer.open, openFileViewerKeys: readable(new Set<string>()) };
});
vi.mock("../Message/openSongInPlayer", () => ({ openSongInPlayer: vi.fn() }));
vi.mock("../Message/Lightbox.svelte", async () => await import("./LightboxStub.svelte"));
vi.mock("../MessageActions/availableActions", () => ({ saveMessageFiles: vi.fn() }));
vi.mock("../../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const labels = (path: string): unknown =>
        new Proxy(() => path, {
            get: (_target, key) => (typeof key === "string" ? labels(`${path}.${key}`) : undefined),
        });
    return { locale: readable("en-US"), default: readable(labels("LL")) };
});

import type { ChatMessage, ChatMessageContent } from "../../../Connection/ChatConnection";
import { faces, large } from "../../../../FileViewer/tests/previewStub";
import FileRow from "../Details/FileRow.svelte";
import MessageGallery from "../Message/MessageGallery.svelte";
import MessageVideoFile from "../Message/MessageVideoFile.svelte";

const content = (partial: Partial<ChatMessageContent>): ChatMessageContent => ({
    body: "",
    url: undefined,
    urls: undefined,
    filename: undefined,
    fileNames: undefined,
    ...partial,
});
let target: HTMLElement;
let shown: { $destroy: () => void } | undefined;
beforeEach(() => {
    faces.length = 0;
    large.clear();
    viewer.open.mockClear();
    target = document.createElement("div");
    document.body.appendChild(target);
});
afterEach(() => {
    shown?.$destroy();
    shown = undefined;
    target.remove();
    vi.unstubAllGlobals();
});
const lightbox = () => target.querySelector<HTMLElement>("[data-testid=lightbox]")!.dataset;

describe("a picture of a gallery that no browser shows by itself", () => {
    const gallery = (count: number) =>
        content({
            url: "blob:https://play.test/0",
            urls: Array.from({ length: count - 1 }, (_, i) => `blob:https://play.test/${i + 1}`),
            fileNames: Array.from({ length: count }, (_, i) => `${i}.psd`),
            itemTypes: Array.from({ length: count }, () => "image" as const),
            itemMedia: Array.from({ length: count }, (_, i) => ({ thumbnail: `blob:https://play.test/sent-${i}` })),
        });
    it.each([1, 2, 3, 4])("is loaded by the first tap and opened by the next, one of %i", async (count) => {
        shown = new MessageGallery({ target, props: { content: readable(gallery(count)) } });
        await tick();
        const last = `${count - 1}.psd`;
        large.add(last);
        const tile = () =>
            [...target.querySelectorAll<HTMLElement>("a, button")].find((one) => one.textContent?.includes(last));
        tile()?.click();
        await tick();
        expect(lightbox().show).toBe("false");
        tile()?.click();
        await tick();
        expect(lightbox().show).toBe("true");
    });
    it("shows the sender's small picture when it can't be drawn here, and its own once it is", async () => {
        shown = new MessageGallery({ target, props: { content: readable(gallery(2)) } });
        await tick();
        expect(lightbox().preview).toBe("blob:https://play.test/sent-0");
        faces[0].say("ready", { picture: "data:image/jpeg;base64,AA==" });
        await tick();
        expect(lightbox().preview).toBe("data:image/jpeg;base64,AA==");
    });
    it("says which file is lost beside one that waits for a tap", async () => {
        const waiting = content({ filename: "large.pdf", loadFile: () => undefined });
        const lost = content({ deferredFiles: [waiting], unavailable: [{ name: "lost.pdf", gone: false }] });
        shown = new MessageGallery({ target, props: { content: readable(lost) } });
        await tick();
        expect(target.textContent).toContain("lost.pdf");
        expect(target.textContent).toContain("large.pdf");
    });
});

describe("a file in the list of what a chat shared", () => {
    let listening = 0;
    function row() {
        const store = writable(content({}), () => {
            listening++;
            return () => {
                listening--;
            };
        });
        const message = { id: "a", content: store, date: null, isMyMessage: true } as unknown as ChatMessage;
        shown = new FileRow({ target, props: { message, name: "notes.pdf", size: 10 } });
        return store;
    }
    beforeEach(() => {
        listening = 0;
    });
    it("holds its file only while it is near, and keeps the picture it drew", async () => {
        const store = row();
        faces[0].say("near");
        store.set(content({ url: "blob:https://play.test/a" }));
        faces[0].say("ready", { picture: "drawn" });
        await tick();
        expect(listening).toBe(1);
        faces[0].say("far");
        await tick();
        expect(listening).toBe(0);
        expect(faces[0].href()).toBe("blob:https://play.test/a");
        faces[0].say("near");
        expect(listening).toBe(1);
    });
    it("asks again on the first tap after its download failed", async () => {
        const store = row();
        faces[0].say("near");
        store.set(content({ mediaFailed: true }));
        let started = 0;
        const { subscribe } = store;
        store.subscribe = (...args) => {
            started++;
            return subscribe(...args);
        };
        target.querySelector("button")?.click();
        expect(started).toBe(1);
        faces[0].say("far");
        store.set(content({ url: "blob:https://play.test/a" }));
        await tick();
        expect(viewer.open).toHaveBeenCalledOnce();
    });
});

describe("a silent look at a video", () => {
    it.each([true, false])("gives back the sound setting (muted: %s) and is not playing", async (muted) => {
        vi.stubGlobal("matchMedia", () => ({ matches: false }));
        shown = new MessageVideoFile({
            target,
            props: { content: readable(content({ url: "blob:https://play.test/v", filename: "clip.mp4" })) },
        });
        faces[0].say("ready", { picture: "data:image/jpeg;base64,AA==" });
        await tick();
        const player = target.querySelector("video")!;
        let paused = true;
        Object.defineProperty(player, "paused", { get: () => paused });
        player.play = () => {
            paused = false;
            return Promise.resolve();
        };
        player.pause = () => {
            paused = true;
            player.dispatchEvent(new Event("pause"));
        };
        player.muted = muted;
        const pointer = (type: string) =>
            player.dispatchEvent(Object.assign(new MouseEvent(type), { pointerType: "mouse" }));
        pointer("pointerenter");
        expect([player.muted, player.dataset.peek]).toEqual([true, ""]);
        pointer("pointerleave");
        expect([player.muted, player.dataset.peek]).toEqual([muted, undefined]);
    });
});
