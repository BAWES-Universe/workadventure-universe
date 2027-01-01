import { writable } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stopAppBadge, watchAppBadge } from "../AppBadge";

function install(standalone = true) {
    const device = {
        standalone,
        setAppBadge: vi.fn((_count: number) => Promise.resolve()),
        clearAppBadge: vi.fn(() => Promise.resolve()),
    };
    vi.stubGlobal("navigator", device);
    return device;
}

afterEach(async () => {
    stopAppBadge();
    await Promise.resolve();
    vi.unstubAllGlobals();
});

describe("installed app unread badge", () => {
    it("does not subscribe in a browser tab or on an unsupported device", () => {
        const unread = vi.fn(() => writable(3));
        const tab = install(false);
        expect(watchAppBadge(unread)).toBeUndefined();
        expect(tab.setAppBadge).not.toHaveBeenCalled();
        vi.stubGlobal("navigator", { standalone: true });
        expect(watchAppBadge(unread)).toBeUndefined();
        expect(unread).not.toHaveBeenCalled();
    });

    it("uses the exact count on an installed desktop and clears it at zero", async () => {
        const device = install(false);
        vi.stubGlobal("matchMedia", (query: string) => ({
            matches: query === "(display-mode: window-controls-overlay)",
        }));
        const count = writable(128);
        const stop = watchAppBadge(() => count);
        expect(device.setAppBadge).toHaveBeenCalledWith(128);
        count.set(0);
        await Promise.resolve();
        expect(device.clearAppBadge).toHaveBeenCalledTimes(1);
        stop?.();
        count.set(2);
        expect(device.setAppBadge).toHaveBeenCalledTimes(1);
    });

    it("clears stale numbers on startup and sign-out even if a previous write was refused", async () => {
        const device = install();
        const count = writable(0);
        watchAppBadge(() => count);
        expect(device.clearAppBadge).toHaveBeenCalledTimes(1);
        await Promise.resolve();
        device.setAppBadge.mockRejectedValueOnce(new Error("Unavailable"));
        count.set(4);
        await Promise.resolve();
        count.set(1);
        await Promise.resolve();
        expect(device.setAppBadge).toHaveBeenLastCalledWith(1);
        stopAppBadge();
        count.set(6);
        await Promise.resolve();
        expect(device.clearAppBadge).toHaveBeenCalledTimes(2);
        expect(device.setAppBadge).toHaveBeenCalledTimes(2);
    });

    it("lets the latest room win after a slow device write, even if the old room closes late", async () => {
        const device = install();
        let finish!: () => void;
        device.setAppBadge.mockImplementationOnce(
            () =>
                new Promise<undefined>((resolve) => {
                    finish = () => resolve(undefined);
                })
        );
        const previous = writable(7);
        const leave = watchAppBadge(() => previous);
        previous.set(6);
        const next = writable(4);
        watchAppBadge(() => next);
        leave?.();
        next.set(2);
        previous.set(9);
        expect(device.setAppBadge).toHaveBeenCalledTimes(1);
        finish();
        await Promise.resolve();
        expect(device.setAppBadge.mock.calls).toEqual([[7], [2]]);
        expect(device.clearAppBadge).not.toHaveBeenCalled();
    });
});
