import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as SvelteRuntime from "svelte";
import NewVersionSheet from "../../../src/front/Components/Home/Sheets/NewVersionSheet.svelte";
import {
    MAX_AUTO_RELOADS,
    NEW_VERSION_COUNTDOWN_MS,
    recordAutoReload,
} from "../../../src/front/Connection/NewVersionReload";
import { roomFailureOf } from "../../../src/front/Home/ChatBeforeRoom";
import { setLocale } from "../../../src/i18n/i18n-svelte";
import { loadLocale } from "../../../src/i18n/i18n-util.sync";

vi.hoisted(() => Object.assign(window, { env: {} }));
// Vitest's Node conditions select Svelte's server onMount, which does nothing.
vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount } = await import("svelte/internal");
    return { ...svelte, onMount };
});

const reload = vi.fn();
let sheet: NewVersionSheet | undefined;
const show = (wasInRoom: boolean) => {
    sheet?.$destroy();
    sheet = new NewVersionSheet({ target: document.body, props: { wasInRoom } });
};
const seconds = () => document.querySelector('[data-testid="newVersionSeconds"]');

beforeEach(() => {
    loadLocale("en-US");
    setLocale("en-US");
    vi.useFakeTimers();
    vi.stubGlobal("location", { ...window.location, reload });
    window.sessionStorage.clear();
    reload.mockClear();
});
afterEach(() => {
    sheet?.$destroy();
    sheet = undefined;
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("a page older than Universe", () => {
    it("is why the room did not open", () => {
        expect(roomFailureOf("NEW_VERSION")).toBe("old");
    });

    it("loads the new version by itself for someone who was in the room", async () => {
        show(true);
        await vi.advanceTimersByTimeAsync(NEW_VERSION_COUNTDOWN_MS - 1000);
        expect(seconds()?.textContent).toContain("1");
        expect(reload).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(2000);
        expect(reload).toHaveBeenCalledOnce();
    });

    it("leaves someone who only looks in where they are, until they press", async () => {
        show(false);
        await vi.advanceTimersByTimeAsync(NEW_VERSION_COUNTDOWN_MS * 2);
        expect(seconds()).toBeNull();
        expect(reload).not.toHaveBeenCalled();
        document.querySelector<HTMLButtonElement>('[data-testid="newVersionLoad"]')?.click();
        expect(reload).toHaveBeenCalledOnce();
    });

    it("stops counting when they close it, and when loading did not bring a newer one", async () => {
        show(true);
        await vi.advanceTimersByTimeAsync(3000);
        sheet?.$destroy();
        sheet = undefined;
        await vi.advanceTimersByTimeAsync(NEW_VERSION_COUNTDOWN_MS);
        expect(reload).not.toHaveBeenCalled();

        for (let time = 0; time < MAX_AUTO_RELOADS; time++) recordAutoReload();
        show(true);
        await vi.advanceTimersByTimeAsync(NEW_VERSION_COUNTDOWN_MS * 2);
        expect(reload).not.toHaveBeenCalled();
        expect(seconds()).toBeNull();
    });
});
