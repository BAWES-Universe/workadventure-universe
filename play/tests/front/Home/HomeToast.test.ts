import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { homeToastStore } from "../../../src/front/Home/HomeToast";

describe("homeToastStore", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        homeToastStore.leave();
    });

    it("goes by itself, and only then is it done", () => {
        const done = vi.fn();
        homeToastStore.show("Ignored.", undefined, done);
        expect(done).not.toHaveBeenCalled();
        vi.advanceTimersByTime(10_000);
        expect(get(homeToastStore)).toBeUndefined();
        expect(done).toHaveBeenCalledOnce();
    });

    it("is undone by its button, and never done after that", () => {
        const done = vi.fn();
        const undo = vi.fn();
        homeToastStore.show("Ignored.", { label: "Undo", run: undo }, done);
        homeToastStore.act();
        vi.advanceTimersByTime(10_000);
        expect(undo).toHaveBeenCalledOnce();
        expect(done).not.toHaveBeenCalled();
    });

    it("is done when another line takes its place", () => {
        const done = vi.fn();
        homeToastStore.show("Ignored.", undefined, done);
        homeToastStore.show("Star taken back.");
        expect(done).toHaveBeenCalledOnce();
        expect(get(homeToastStore)?.text).toBe("Star taken back.");
    });
});
