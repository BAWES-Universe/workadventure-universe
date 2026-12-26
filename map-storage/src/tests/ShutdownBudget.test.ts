import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import packageJson from "../../package.json";
import { mapsManager } from "../MapsManager";
import { registerShutdown } from "../Shutdown";

vi.hoisted(() => {
    process.env.API_URL = "localhost:50051";
    process.env.PUSHER_URL = "http://localhost";
    process.env.MAP_STORAGE_API_TOKEN = "test";
});

const never = () =>
    new Promise<void>(() => {
        // Nothing ever settles it.
    });

/** Run the SIGTERM handler without signalling the test runner. */
function start(drainServers: () => Promise<void>) {
    const handlers = new Map<string | symbol, () => void>();
    vi.spyOn(process, "on").mockImplementation((signal, handler) => {
        handlers.set(signal, handler as () => void);
        return process;
    });
    registerShutdown(drainServers);
    handlers.get("SIGTERM")?.();
}

describe("shutdown within Docker's default 10 seconds", () => {
    const exit = vi.fn();
    beforeEach(() => {
        vi.useFakeTimers();
        exit.mockReset();
        vi.spyOn(process, "exit").mockImplementation(exit as unknown as typeof process.exit);
        vi.spyOn(mapsManager.mapListService, "drain").mockResolvedValue(undefined);
    });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it("saves and exits even when the servers never finish draining", async () => {
        const flush = vi.spyOn(mapsManager, "flushLoadedMaps").mockResolvedValue(undefined);
        start(() => never());
        await vi.advanceTimersByTimeAsync(5_000);
        expect(flush).toHaveBeenCalledTimes(2);
        expect(exit).toHaveBeenCalledWith(0);
    });

    it("repairs the map list while a save is still being retried", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        let saved!: () => void;
        vi.spyOn(mapsManager, "flushLoadedMaps").mockReturnValue(
            new Promise<void>((resolve) => {
                saved = resolve;
            })
        );
        const repair = vi.spyOn(mapsManager.mapListService, "drain").mockResolvedValue(undefined);
        start(() => Promise.resolve());
        await vi.advanceTimersByTimeAsync(59_000);
        expect(repair).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(2_000);
        expect(repair).toHaveBeenCalledOnce();
        // The save goes on until the hard limit.
        expect(exit).not.toHaveBeenCalled();
        saved();
        await vi.advanceTimersByTimeAsync(0);
        // A save that succeeded late added to the list after that repair.
        expect(repair).toHaveBeenCalledTimes(2);
        expect(exit).toHaveBeenCalledWith(0);
    });

    it("repairs again once the saves are through, after a repair that failed", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        let saved!: () => void;
        vi.spyOn(mapsManager, "flushLoadedMaps").mockReturnValue(
            new Promise<void>((resolve) => {
                saved = resolve;
            })
        );
        const repair = vi
            .spyOn(mapsManager.mapListService, "drain")
            .mockResolvedValue(undefined)
            .mockRejectedValueOnce(new Error("store away"));
        start(() => Promise.resolve());
        await vi.advanceTimersByTimeAsync(61_000);
        expect(exit).not.toHaveBeenCalled();
        saved();
        await vi.advanceTimersByTimeAsync(0);
        expect(repair).toHaveBeenCalledTimes(2);
        expect(exit).toHaveBeenCalledOnce();
        expect(exit).toHaveBeenCalledWith(0);
    });

    it("finishes the first save before closing the servers", async () => {
        let saved!: () => void;
        vi.spyOn(mapsManager, "flushLoadedMaps")
            .mockResolvedValue(undefined)
            .mockReturnValueOnce(
                new Promise<void>((resolve) => {
                    saved = resolve;
                })
            );
        const drain = vi.fn().mockResolvedValue(undefined);
        start(drain);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(drain).not.toHaveBeenCalled();
        saved();
        await vi.advanceTimersByTimeAsync(0);
        expect(drain).toHaveBeenCalledOnce();
        expect(exit).toHaveBeenCalledWith(0);
    });

    it("reports what is still unsaved before Docker would kill the process", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(mapsManager, "flushLoadedMaps").mockReturnValue(never());
        start(() => Promise.resolve());
        await vi.advanceTimersByTimeAsync(9_000);
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining("still saving"), expect.anything());
    });

    it("passes SIGTERM to Node when started through npm", () => {
        expect(packageJson.scripts.start).toContain("exec tsx ./src/index.ts");
    });
});
