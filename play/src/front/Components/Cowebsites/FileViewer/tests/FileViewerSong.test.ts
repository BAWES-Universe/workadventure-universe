/* eslint-disable no-await-in-loop -- each tick has to finish before the next one starts */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
import { tick } from "svelte";
import { writable } from "svelte/store";

// The tests run Svelte's server build, where onMount does nothing; the player needs the browser one.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    return { ...(await import("../../../Woka/tests/i18nStub")).i18nStub, locale: readable("en-US") };
});
vi.mock("../../../../Administration/AnalyticsClient", () => ({
    analyticsClient: new Proxy({}, { get: () => () => {} }),
}));

import type { ChatArtifact } from "../../../../Artifacts/ArtifactApi";
import type { ArtifactsList } from "../../../../Artifacts/chatArtifactsList";
import { FileViewerCoWebsite, type FileViewerSong } from "../../../../WebRtc/CoWebsite/FileViewerCoWebsite";
import FileViewerCowebsiteComponent from "../../FileViewerCowebsiteComponent.svelte";

const row = (id: string, title: string) =>
    ({ id, title, version: 1, songBytes: 1700000, updatedAt: "2026-10-30T11:17:00Z" } as ChatArtifact);

describe("a Music artifact in the window (#1643)", () => {
    let component: FileViewerCowebsiteComponent | undefined;
    let target: HTMLDivElement;

    const flush = async () => {
        for (let i = 0; i < 10; i++) await tick();
    };

    beforeEach(() => {
        target = document.createElement("div");
        document.body.append(target);
        window.matchMedia = vi.fn(() => ({
            matches: true,
            addEventListener: () => {},
            removeEventListener: () => {},
        })) as unknown as typeof window.matchMedia;
        vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
        vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
        vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    });

    afterEach(() => {
        component?.$destroy();
        component = undefined;
        target.remove();
        vi.restoreAllMocks();
    });

    async function show(song: Partial<FileViewerSong>) {
        const release = vi.fn();
        const viewer = new FileViewerCoWebsite({
            key: "artifact:a2",
            name: "Desert Drive",
            audio: {
                url: "",
                song: {
                    id: "a2",
                    title: "Desert Drive",
                    maker: "Imagine",
                    version: 2,
                    release,
                    load: () =>
                        Promise.resolve({
                            url: "https://files.example.com/song.mp3",
                            fileName: "Desert Drive.mp3",
                            sizeBytes: 1700000,
                            madeAt: "2026-10-30T11:17:00Z",
                            title: "Desert Drive",
                            maker: "Imagine",
                            version: 2,
                        }),
                    ...song,
                },
            },
            load: () => Promise.resolve(new ArrayBuffer(0)),
            download: () => Promise.resolve(),
        });
        component = new FileViewerCowebsiteComponent({
            target,
            props: { actualCowebsite: viewer, visible: true, parked: false },
        });
        await flush();
        return release;
    }

    it("plays it under the Music badge, with your songs listed and a tap opening another", async () => {
        const open = vi.fn();
        const state = writable({
            artifacts: [row("a1", "Neon Souk"), row("a2", "Desert Drive")],
            total: 2,
            next: null,
            loading: false,
            failed: false,
            loaded: true,
        });
        const songs = { subscribe: state.subscribe, loadMore: vi.fn() } as unknown as ArtifactsList;
        const release = await show({ yourMusic: { songs, open } });
        expect(target.querySelector('[data-testid="fileViewerAudio"]')).not.toBeNull();
        expect(target.textContent).toContain("chat.artifacts.badgeMusic");
        expect(target.textContent).toContain("chat.audioFile.madeWith");
        expect(target.textContent).toContain("chat.audioFile.yourMusic");
        const rows = target.querySelectorAll<HTMLButtonElement>(".queue-row");
        expect(rows).toHaveLength(2);
        expect(rows[1].getAttribute("aria-current")).toBe("true");
        rows[0].click();
        expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: "a1" }));
        component?.$destroy();
        component = undefined;
        expect(release).toHaveBeenCalled();
    });

    it("says it cannot be opened when the song cannot be read", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        await show({ load: () => Promise.reject(new Error("not_found")) });
        expect(target.textContent).toContain("chat.artifacts.cantOpen");
        expect(target.querySelector('[data-testid="fileViewerAudio"]')).toBeNull();
    });
});
