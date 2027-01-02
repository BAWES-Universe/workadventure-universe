import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get, readable } from "svelte/store";

const { saveMessageFiles, sendFileTo } = vi.hoisted(() => ({
    saveMessageFiles: vi.fn((_files: { url: string; name: string }[]) => Promise.resolve()),
    sendFileTo: vi.fn(),
}));
vi.mock("../../Chat/Components/Room/MessageActions/availableActions", () => ({ saveMessageFiles, sendFileTo }));
const { lowerChatSheet } = vi.hoisted(() => ({ lowerChatSheet: vi.fn() }));
vi.mock("../../Chat/ChatSheetStore", () => ({ lowerChatSheet }));

import { laterAddress } from "../laterFiles";
import { saveFiles } from "../../Chat/Components/Room/MessageActions/saveFiles";
import { coWebsites, fullScreenCowebsite } from "../../Stores/CoWebsiteStore";
import { FileViewerCoWebsite } from "../../WebRtc/CoWebsite/FileViewerCoWebsite";
import type { SharedItem } from "../../Chat/Components/Room/Details/SharedItems";
import {
    createMapFileViewer,
    mapFileName,
    mapFileOpensInViewer,
    openChatFileInNewTab,
    openChatFileInViewer,
    openFileViewerKeys,
} from "../openFileViewer";

function setPhoneScreen(isPhone: boolean) {
    window.matchMedia = vi.fn((query: string) => ({
        matches: isPhone && query === "(max-width: 640px)",
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
}

function opened(): FileViewerCoWebsite[] {
    return get(coWebsites).filter(
        (coWebsite): coWebsite is FileViewerCoWebsite => coWebsite instanceof FileViewerCoWebsite
    );
}

describe("opening a chat file in the viewer", () => {
    beforeEach(() => {
        setPhoneScreen(false);
        coWebsites.removeAll();
        fullScreenCowebsite.set(false);
        saveMessageFiles.mockClear();
        lowerChatSheet.mockClear();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        coWebsites.removeAll();
        fullScreenCowebsite.set(false);
    });

    it("adds one panel that knows its name and who sent the file", () => {
        openChatFileInViewer({ url: "blob:http://play/abc", name: "Q3 roadmap.pdf", senderName: "Sara" });

        const [viewer] = opened();
        expect(opened()).toHaveLength(1);
        expect(viewer.source.name).toBe("Q3 roadmap.pdf");
        expect(viewer.source.senderName).toBe("Sara");
        expect(viewer.isClosable()).toBe(true);
        expect(get(fullScreenCowebsite)).toBe(false);
    });

    it("does not open the same file twice", () => {
        const file = { url: "blob:http://play/abc", name: "plan.pdf" };
        openChatFileInViewer(file);
        openChatFileInViewer(file);

        expect(opened()).toHaveLength(1);
    });

    it("lets the card of the open file show as open, and not once it is closed", () => {
        openChatFileInViewer({ url: "blob:http://play/abc", name: "plan.pdf" });
        expect(get(openFileViewerKeys).has("chat:blob:http://play/abc")).toBe(true);

        coWebsites.remove(opened()[0]);
        expect(get(openFileViewerKeys).has("chat:blob:http://play/abc")).toBe(false);
    });

    it("does not fill a phone's screen: the window there is chat's own sheet", () => {
        setPhoneScreen(true);
        openChatFileInViewer({ url: "blob:http://play/abc", name: "plan.pdf" });

        expect(get(fullScreenCowebsite)).toBe(false);
    });

    it("drops the chat sheet to its lowest height for a file, and again for the same file tapped twice", () => {
        const file = { url: "blob:http://play/abc", name: "plan.pdf" };
        openChatFileInViewer(file);
        expect(lowerChatSheet).toHaveBeenCalledTimes(1);

        openChatFileInViewer(file);
        expect(lowerChatSheet).toHaveBeenCalledTimes(2);
        expect(opened()).toHaveLength(1);
    });

    it("reads the bytes chat already fetched, with no token in any link", async () => {
        const fetched = vi.fn(() => Promise.resolve(new Response(new Uint8Array([1, 2, 3]))));
        vi.stubGlobal("fetch", fetched);
        openChatFileInViewer({ url: "blob:http://play/abc", name: "plan.pdf" });

        const bytes = await opened()[0].source.load(new AbortController().signal);

        expect(new Uint8Array(bytes)).toEqual(new Uint8Array([1, 2, 3]));
        expect(fetched).toHaveBeenCalledWith("blob:http://play/abc", expect.anything());
        vi.unstubAllGlobals();
    });

    it("fetches a file the chat still holds back only when the window reads it", async () => {
        const fetched = vi.fn(() => Promise.resolve(new Response("<p>big</p>")));
        vi.stubGlobal("fetch", fetched);
        const address = laterAddress("$big", () => Promise.resolve("blob:http://play/fetched"));

        openChatFileInViewer({ url: address, name: "tour.html" });
        expect(fetched).not.toHaveBeenCalled();

        await opened()[0].source.load(new AbortController().signal);
        expect(fetched).toHaveBeenCalledWith("blob:http://play/fetched", expect.anything());
        vi.unstubAllGlobals();
    });

    it("shares each held file on the phone and releases its prepared bytes when the temporary URL goes", async () => {
        // Reuse the same temporary address to detect a stale cache hit on the second save.
        const fetch = vi.fn(() => Promise.resolve({ ok: true, blob: () => Promise.resolve(new Blob(["abc"])) }));
        const share = vi.fn((_data: ShareData) => Promise.resolve());
        const revoke = vi.fn();
        const save = async (files: { url: string; name: string }[]) => {
            expect(await saveFiles(files)).toBe("shared");
        };
        saveMessageFiles.mockImplementationOnce(save).mockImplementationOnce(save);
        vi.stubGlobal("fetch", fetch);
        vi.stubGlobal("matchMedia", () => ({ matches: true }));
        vi.stubGlobal("navigator", { canShare: () => true, share });
        vi.stubGlobal(
            "URL",
            class extends URL {
                static createObjectURL = () => "blob:temporary";
                static revokeObjectURL = revoke;
            }
        );
        try {
            const url = laterAddress("$save", () => Promise.resolve("blob:fetched"));
            openChatFileInViewer({ url, name: "tour.html" });
            const bytes = new Uint8Array([1, 2, 3]).buffer;
            await opened()[0].source.download(bytes);
            await opened()[0].source.download(bytes);
            expect(share).toHaveBeenCalledTimes(2);
            expect(share.mock.calls[0][0].files?.[0]).toMatchObject({ name: "tour.html", size: 3 });
            expect(fetch).toHaveBeenCalledTimes(2);
            expect(revoke).toHaveBeenCalledTimes(2);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("saves with the same call as the card's Download button and the message menu", async () => {
        openChatFileInViewer({ url: "blob:http://play/abc", name: "plan.pdf" });

        await opened()[0].source.download(undefined);

        expect(saveMessageFiles).toHaveBeenCalledWith([{ url: "blob:http://play/abc", name: "plan.pdf" }]);
    });

    it("gives the window a Send to that opens the same pick of who and what as the card's menu", () => {
        openChatFileInViewer({ url: "blob:http://play/abc", name: "Calendar notes.xlsx" });
        const [viewer] = opened();
        viewer.source.sendTo?.(undefined);
        expect(sendFileTo).toHaveBeenCalledExactlyOnceWith({
            url: "blob:http://play/abc",
            name: "Calendar notes.xlsx",
        });
    });

    it("says a file you sent is from you", () => {
        openChatFileInViewer({ url: "blob:http://play/mine", name: "plan.pdf", sentByMe: true });

        expect(opened()[0].source.sentByMe).toBe(true);
    });

    it("plays a song from the link chat holds, with the chat it came from", () => {
        const tracks = readable<SharedItem[]>([]);
        openChatFileInViewer({
            url: "blob:http://play/song",
            name: "447c3eec.mp3",
            senderName: "Imagine [Music]",
            inChat: { tracks, key: "$event 0" },
        });

        expect(opened()[0].source.audio).toMatchObject({
            url: "blob:http://play/song",
            inChat: { tracks, key: "$event 0" },
            openOther: openChatFileInViewer,
        });
    });

    it("holds one song: another song takes its place, and a document stays", () => {
        openChatFileInViewer({ url: "blob:http://play/doc", name: "plan.pdf" });
        openChatFileInViewer({ url: "blob:http://play/one", name: "one.mp3" });
        openChatFileInViewer({ url: "blob:http://play/two", name: "two.mp3", startPlaying: true });

        expect(opened().map((viewer) => viewer.source.name)).toEqual(["plan.pdf", "two.mp3"]);
        expect(opened()[1].source.audio?.startPlaying).toBe(true);
        expect(opened()[0].source.audio).toBeUndefined();
    });

    it("plays a song that is open already from where its card was, instead of only bringing it back", () => {
        const song = { url: "blob:http://play/song", name: "Desert Drive.mp3" };
        openChatFileInViewer(song);
        openChatFileInViewer({ ...song, startPlaying: true, startAt: 44 });

        expect(opened()).toHaveLength(1);
        expect(opened()[0].source.audio).toMatchObject({ startPlaying: true, startAt: 44 });
    });

    it("opens a PDF in the browser's own viewer in a new tab with a PDF type", () => {
        const open = vi.spyOn(window, "open").mockReturnValue(null);
        const createObjectURL = vi.fn(() => "blob:http://play/new");
        URL.createObjectURL = createObjectURL;
        URL.revokeObjectURL = vi.fn();
        openChatFileInViewer({ url: "blob:http://play/abc", name: "plan.pdf" });

        opened()[0].source.openInNewTab?.(new Uint8Array([37, 80, 68, 70]).buffer);

        expect(open).toHaveBeenCalledWith("blob:http://play/new", "_blank", "noopener,noreferrer");
        const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
        expect(blob.type).toBe("application/pdf");
    });

    it("opens a card clicked with Ctrl or Cmd as a new tab, without the panel", async () => {
        const tab = { location: { href: "" }, opener: {} as unknown, close: vi.fn() };
        const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
        URL.createObjectURL = vi.fn(() => "blob:http://play/new");
        URL.revokeObjectURL = vi.fn();
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve(new Response(new Uint8Array([37, 80, 68, 70]))))
        );

        openChatFileInNewTab({ url: "blob:http://play/abc", name: "plan.pdf" });
        // The tab is opened inside the click, before the file is read, so no pop-up blocker can stop it.
        expect(open).toHaveBeenCalledWith("about:blank", "_blank");
        expect(tab.opener).toBeNull();
        await vi.waitFor(() => expect(tab.location.href).toBe("blob:http://play/new"));

        expect(opened()).toHaveLength(0);
        expect(tab.close).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
    });

    it("closes the new tab again when the file cannot be read", async () => {
        const tab = { location: { href: "" }, opener: {} as unknown, close: vi.fn() };
        vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.reject(new Error("gone")))
        );

        openChatFileInNewTab({ url: "blob:http://play/abc", name: "plan.pdf" });
        await vi.waitFor(() => expect(tab.close).toHaveBeenCalled());

        warn.mockRestore();
        vi.unstubAllGlobals();
    });

    it("opens no tab for a file the browser has no viewer for, which is saved instead", () => {
        const open = vi.spyOn(window, "open").mockReturnValue(null);
        vi.stubGlobal(
            "fetch",
            vi.fn(() => new Promise<Response>(() => {}))
        );

        openChatFileInNewTab({ url: "blob:http://play/abc", name: "notes.zip" });

        expect(open).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
    });
});

describe("opening a map's file in the viewer", () => {
    const link = "https://map-storage.example.com/files/room/Plan%20A.pdf?token=a.b.c";

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("shows PDFs and pictures, and leaves other files to the plain panel", () => {
        expect(mapFileOpensInViewer(link)).toBe(true);
        expect(mapFileOpensInViewer("https://x.example.com/a.png?token=t")).toBe(true);
        expect(mapFileOpensInViewer("https://x.example.com/a.docx")).toBe(false);
        expect(mapFileOpensInViewer("https://x.example.com/page")).toBe(false);
    });

    it("has no Send to for a map's file: it is not the person's to pass on", () => {
        expect(
            createMapFileViewer({ link: "https://maps.test/files/plan.pdf?token=abc" }).source.sendTo
        ).toBeUndefined();
    });

    it("names the panel after the file, never its address", () => {
        expect(mapFileName(link)).toBe("Plan A.pdf");
        const viewer = createMapFileViewer({ link });
        expect(viewer.source.name).toBe("Plan A.pdf");
        expect(viewer.getUrl().toString()).toBe("about:blank");
        expect(viewer.source.key).toBe("map:https://map-storage.example.com/files/room/Plan%20A.pdf");
    });

    it("keeps the object's or zone's width, can be closed and Hide URL", () => {
        const viewer = createMapFileViewer({ link, width: 40, closable: false, hideUrl: true });

        expect(viewer.getWidthPercent()).toBe(40);
        expect(viewer.isClosable()).toBe(false);
        expect(viewer.getHideUrl()).toBe(true);
    });

    it("fetches the file with the pass from the link", async () => {
        const fetched = vi.fn(() => Promise.resolve(new Response(new Uint8Array([1]))));
        vi.stubGlobal("fetch", fetched);

        await createMapFileViewer({ link }).source.load(new AbortController().signal);

        expect(fetched).toHaveBeenCalledWith(link, expect.anything());
    });

    it("fails a file the map storage refuses, so the panel can say it can't preview it", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve(new Response("Forbidden", { status: 403 })))
        );

        await expect(createMapFileViewer({ link }).source.load(new AbortController().signal)).rejects.toThrow("403");
    });

    it("opens the original link in a new tab, unless Hide URL is on", () => {
        const open = vi.spyOn(window, "open").mockReturnValue(null);

        createMapFileViewer({ link }).source.openInNewTab?.(undefined);
        expect(open).toHaveBeenCalledWith(link, "_blank", "noopener,noreferrer");
        expect(createMapFileViewer({ link, hideUrl: true }).source.openInNewTab).toBeUndefined();
    });

    it("downloads the bytes under the file's real name, as a download type", () => {
        const createObjectURL = vi.fn(() => "blob:http://play/dl");
        URL.createObjectURL = createObjectURL;
        URL.revokeObjectURL = vi.fn();
        const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

        void createMapFileViewer({ link }).source.download(new Uint8Array([1, 2]).buffer);

        expect(click).toHaveBeenCalled();
        const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
        expect(blob.type).toBe("application/octet-stream");
    });

    it("falls back to the link for a file that could not be read, unless Hide URL is on", () => {
        const open = vi.spyOn(window, "open").mockReturnValue(null);

        const plain = createMapFileViewer({ link }).source;
        void plain.download(undefined);
        expect(open).toHaveBeenCalledWith(link, "_blank", "noopener,noreferrer");
        expect(plain.downloadNeedsFile).toBeFalsy();

        open.mockClear();
        const hidden = createMapFileViewer({ link, hideUrl: true }).source;
        void hidden.download(undefined);
        expect(open).not.toHaveBeenCalled();
        expect(hidden.downloadNeedsFile).toBe(true);
    });

    it("shows only a PDF or a picture from a map's Open file, never the chat's text types", () => {
        expect(mapFileOpensInViewer("https://maps.example/a.pdf?token=x")).toBe(true);
        expect(mapFileOpensInViewer("https://maps.example/a.png")).toBe(true);
        for (const name of ["a.md", "a.txt", "a.json", "a.csv", "a.zip"]) {
            expect(mapFileOpensInViewer(`https://maps.example/${name}?token=x`)).toBe(false);
        }
    });

    it("opens a text file in a new tab as plain text, so the browser never runs it", () => {
        const open = vi.spyOn(window, "open").mockReturnValue(null);
        const createObjectURL = vi.fn(() => "blob:http://play/text");
        URL.createObjectURL = createObjectURL;
        URL.revokeObjectURL = vi.fn();
        openChatFileInViewer({ url: "blob:http://play/abc", name: "notes.md" });

        opened()[0].source.openInNewTab?.(new TextEncoder().encode("<script>x</script>").buffer);

        expect(open).toHaveBeenCalled();
        const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
        expect(blob.type).toBe("text/plain;charset=utf-8");
    });

    it("tells the new tab when a text file is UTF-16, so it does not show as noise", () => {
        vi.spyOn(window, "open").mockReturnValue(null);
        const createObjectURL = vi.fn(() => "blob:http://play/text16");
        URL.createObjectURL = createObjectURL;
        URL.revokeObjectURL = vi.fn();
        openChatFileInViewer({ url: "blob:http://play/abc", name: "notes.txt" });

        // A little-endian byte order mark, then "hi".
        opened()[0].source.openInNewTab?.(new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00]).buffer);

        const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
        expect(blob.type).toBe("text/plain;charset=utf-16le");
    });
});
