import { get, writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    fetchArtifact: vi.fn(),
    refresh: vi.fn(() => Promise.resolve()),
    lowerChatSheet: vi.fn(),
    bringOpenHereInFront: vi.fn(),
    saveMessageFiles: vi.fn(() => Promise.resolve()),
    player: { currentTime: 0 },
}));

vi.mock("../FileViewer/audioWaves", () => ({ windowAudioElement: () => mocks.player }));

vi.mock("./ArtifactApi", () => ({ fetchArtifact: mocks.fetchArtifact }));
vi.mock("./artifactDownload", () => ({ fileNameOf: (title: string, ending: string) => `${title}.${ending}` }));
vi.mock("./chatArtifactsList", () => ({ yourMusicList: () => ({ refresh: mocks.refresh }) }));
vi.mock("../Chat/ChatSheetStore", () => ({ lowerChatSheet: mocks.lowerChatSheet }));
vi.mock("../Stores/SideWindowInFrontStore", () => ({ bringOpenHereInFront: mocks.bringOpenHereInFront }));
vi.mock("../Chat/Components/Room/MessageActions/availableActions", () => ({
    saveMessageFiles: mocks.saveMessageFiles,
}));
vi.mock("../WebRtc/CoWebsite/FileViewerCoWebsite", () => ({
    FileViewerCoWebsite: class {
        constructor(public readonly source: unknown) {}
    },
}));
vi.mock("../Stores/CoWebsiteStore", () => {
    const items = writable<object[]>([]);
    return {
        coWebsites: {
            subscribe: items.subscribe,
            add: (item: object) => items.update((all) => [...all, item]),
            remove: (item: object) => items.update((all) => all.filter((one) => one !== item)),
            empty: () => items.set([]),
        },
        openedByPersonCoWebsite: <T>(item: T) => item,
    };
});

import { coWebsites } from "../Stores/CoWebsiteStore";
import type { FileViewerCoWebsite } from "../WebRtc/CoWebsite/FileViewerCoWebsite";
import { songKey } from "./artifactCard";
import { loadSong, openSong } from "./openSong";

const items = coWebsites as unknown as { add(item: object): void; empty(): void };
const open = () => get(coWebsites) as unknown as FileViewerCoWebsite[];
const desert = { id: "a1", title: "Desert Drive", maker: "Imagine", version: 2 };

const answer = (version: Record<string, unknown> = {}) => ({
    artifact: { title: "Desert Drive", makerName: "Imagine" },
    version: {
        number: 2,
        createdAt: "2026-10-30T11:17:00Z",
        url: "https://files.example.com/art/abc/index.html",
        song: { name: "song.mp3", contentType: "audio/mpeg", sizeBytes: 1700000 },
        ...version,
    },
});

const revoke = vi.fn();

beforeEach(() => {
    items.empty();
    vi.clearAllMocks();
    mocks.fetchArtifact.mockResolvedValue(answer());
    vi.stubGlobal(
        "fetch",
        vi.fn(() => Promise.resolve({ ok: true, blob: () => Promise.resolve(new Blob(["x"])) }))
    );
    URL.createObjectURL = vi.fn(() => "blob:song");
    URL.revokeObjectURL = revoke;
});

afterEach(() => vi.unstubAllGlobals());

describe("a Music artifact in the player (#1643)", () => {
    it("reads the song beside the artifact's page and holds it", async () => {
        const song = await loadSong("a1", undefined, 2);
        expect(fetch).toHaveBeenCalledWith("https://files.example.com/art/abc/song.mp3", { signal: undefined });
        expect(song).toMatchObject({ url: "blob:song", fileName: "Desert Drive.mp3", maker: "Imagine", version: 2 });
    });

    it("plays from its address when the file cannot be held", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.reject(new Error("CORS")))
        );
        vi.spyOn(console, "warn").mockImplementation(() => {});
        expect((await loadSong("a1", undefined, 2)).url).toBe("https://files.example.com/art/abc/song.mp3");
    });

    it("opens the page of a Just you song first, in a frame that runs nothing", async () => {
        mocks.fetchArtifact.mockResolvedValue(answer({ urlLifeMs: 60000 }));
        const loading = loadSong("a1", undefined, 2);
        await vi.waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());
        const frame = document.querySelector("iframe")!;
        expect(frame.getAttribute("sandbox")).toBe("");
        expect(fetch).not.toHaveBeenCalled();
        frame.dispatchEvent(new Event("load"));
        await loading;
        expect(document.querySelector("iframe")).toBeNull();
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("is one window: the same version comes back, another song or version takes its place", () => {
        openSong(desert, undefined, true);
        const first = open()[0];
        expect(first.source.key).toBe(songKey("a1"));
        expect(first.source.audio).toMatchObject({ url: "", startPlaying: true });
        expect(mocks.refresh).toHaveBeenCalledTimes(1);
        openSong(desert, undefined, true);
        expect(open()).toEqual([first]);
        openSong({ ...desert, version: 3 }, undefined, true);
        expect(open()).toHaveLength(1);
        expect(open()[0]).not.toBe(first);
    });

    it("lists your songs only when opened from Your artifacts", () => {
        openSong(desert, { kind: "dm", ref: "!r" }, false);
        expect(open()[0].source.audio?.song?.yourMusic).toBeUndefined();
        expect(mocks.refresh).not.toHaveBeenCalled();
    });

    it("has your songs when the open one is asked for from Your artifacts, and not when asked from a chat", () => {
        openSong(desert, { kind: "dm", ref: "!r" }, false);
        mocks.player.currentTime = 42;
        openSong(desert, undefined, true);
        expect(open()).toHaveLength(1);
        expect(open()[0].source.audio?.song?.yourMusic).toBeDefined();
        // The same song carries on; another version starts at its beginning
        expect(open()[0].source.audio?.startAt).toBe(42);
        openSong(desert, { kind: "dm", ref: "!r" }, false);
        expect(open()).toHaveLength(1);
        expect(open()[0].source.audio?.song?.yourMusic).toBeUndefined();
        openSong({ ...desert, version: 3 }, undefined, true);
        expect(open()[0].source.audio?.startAt).toBeUndefined();
        mocks.player.currentTime = 0;
    });

    it("downloads the file it plays, read once", async () => {
        openSong(desert, undefined, true);
        const source = open()[0].source;
        await source.audio?.song?.load();
        await source.download(undefined);
        expect(mocks.fetchArtifact).toHaveBeenCalledTimes(1);
        expect(mocks.saveMessageFiles).toHaveBeenCalledWith([{ url: "blob:song", name: "Desert Drive.mp3" }]);
        source.audio?.song?.release();
        expect(revoke).toHaveBeenCalledWith("blob:song");
    });
});
