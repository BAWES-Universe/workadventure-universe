import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});

const game = vi.hoisted(() => ({ connectListedApp: vi.fn<(key: string, secret?: string) => Promise<string>>() }));
// The tests run Svelte's server build, where onMount does nothing
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { connectListedApp: game.connectListedApp },
}));
// The other sheet the host draws (a Brick's "Replace key") is not under test, and it loads the whole chat
vi.mock("../KeySheet.svelte", () => ({ default: class {} }));
vi.mock("../../../../Stores/MobileLayoutStore", async () => {
    const store = await import("svelte/store");
    return { mobileLayoutStore: store.writable(true) };
});

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { askListedKey } from "../ListedKey";
import KeySheetHost from "../KeySheetHost.svelte";
import type { ConnectResult } from "../ConnectApp";

beforeAll(() => {
    loadLocale("en-US");
    setLocale("en-US");
});

let target: HTMLElement;
let host: KeySheetHost;

const settle = async () => {
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
    await tick();
};

const sendKey = async (typed: string) => {
    const field = document.querySelector<HTMLInputElement>('[data-testid="keyConnectField"]');
    if (!field) throw new Error("no key field");
    field.value = typed;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    field.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
};

const watch = (ask: Promise<ConnectResult>) => {
    const seen: ConnectResult[] = [];
    void ask.then((result) => seen.push(result));
    return seen;
};

beforeEach(() => {
    game.connectListedApp.mockReset();
    target = document.body.appendChild(document.createElement("div"));
    host = new KeySheetHost({ target });
});

afterEach(() => {
    host.$destroy();
    document.body.innerHTML = "";
});

describe("the key sheet of an App of Orbit's list", () => {
    it("sends the key for the App asked and answers that ask", async () => {
        game.connectListedApp.mockResolvedValue("app-x");
        const x = watch(askListedKey({ key: "maker-x", name: "Maker X" }));
        await settle();
        await sendKey("key-for-x");
        expect(game.connectListedApp).toHaveBeenCalledWith("maker-x", "key-for-x");
        expect(x).toEqual([{ status: "connected", appId: "app-x" }]);
    });

    it("never lets one App's late answer finish the ask that took its place", async () => {
        let answer: (id: string) => void = () => {};
        game.connectListedApp.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        const x = watch(askListedKey({ key: "maker-x", name: "Maker X" }));
        await settle();
        await sendKey("key-for-x");

        const y = watch(askListedKey({ key: "maker-y", name: "Maker Y" }));
        await settle();
        expect(x).toEqual([{ status: "stopped" }]);

        answer("app-x");
        await settle();
        expect(y).toEqual([]);
        expect(document.body.textContent).toContain("Maker Y");

        game.connectListedApp.mockResolvedValue("app-y");
        await sendKey("key-for-y");
        expect(game.connectListedApp).toHaveBeenLastCalledWith("maker-y", "key-for-y");
        expect(y).toEqual([{ status: "connected", appId: "app-y" }]);
    });
});
