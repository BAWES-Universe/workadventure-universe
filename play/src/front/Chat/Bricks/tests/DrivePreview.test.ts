import { afterEach, describe, expect, it, vi } from "vitest";

// Use the browser onMount hook so an accidental second read by the tile is observable.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));

import DrivePreview from "../Drive/DrivePreview.svelte";
import { loadPreview } from "../Drive/drivePreview";

describe("Drive tile previews", () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it.each([
        { sizeBytes: null, shown: false },
        { sizeBytes: 1024 * 1024 + 1, shown: false },
        { sizeBytes: 1024 * 1024, shown: true },
    ])("only reads small pictures through the lazy image ($sizeBytes bytes)", async ({ sizeBytes, shown }) => {
        const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
        const target = document.createElement("div");
        const tile = new DrivePreview({ target, props: { name: "photo.jpg", href: "/photo.jpg", sizeBytes } });
        try {
            await Promise.resolve();
            expect(target.querySelector("img")?.getAttribute("src")).toBe(shown ? "/photo.jpg" : undefined);
            expect(target.querySelector(".dp-mark") !== null).toBe(!shown);
            expect(fetcher).not.toHaveBeenCalled();
        } finally {
            tile.$destroy();
        }
    });

    it("aborts a stalled body, moves on to the next file and lets the first tile retry", async () => {
        vi.useFakeTimers();
        const stalled = new Response();
        vi.spyOn(stalled, "arrayBuffer").mockReturnValue(new Promise<ArrayBuffer>(() => {}));
        const fetcher = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(stalled)
            .mockResolvedValueOnce(new Response("second"))
            .mockResolvedValueOnce(new Response("first"));
        const first = loadPreview("text", "first.txt", "/first");
        const second = loadPreview("text", "second.txt", "/second");
        await vi.advanceTimersByTimeAsync(0);
        expect(fetcher).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
        expect(await first).toBeUndefined();
        expect(await second).toEqual({ as: "lines", text: "second" });
        expect(await loadPreview("text", "first.txt", "/first")).toEqual({ as: "lines", text: "first" });
        expect(vi.getTimerCount()).toBe(0);
    });

    it("shares one request, retries an HTTP failure and keeps the successful preview", async () => {
        const fetcher = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(new Response(null, { status: 503 }))
            .mockResolvedValueOnce(new Response("ready"));
        const read = () => loadPreview("text", "notes.txt", "/notes");
        const pending = read();
        expect(read()).toBe(pending);
        expect(await pending).toBeUndefined();
        const retry = read();
        expect(await retry).toEqual({ as: "lines", text: "ready" });
        expect(read()).toBe(retry);
        expect(fetcher).toHaveBeenCalledTimes(2);
    });
});
