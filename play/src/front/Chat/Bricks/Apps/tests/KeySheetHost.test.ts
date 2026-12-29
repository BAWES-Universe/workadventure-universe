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

const game = vi.hoisted(() => ({
    connectListedApp: vi.fn<(key: string, secret?: string) => Promise<string>>(),
    loadMyApps: vi.fn<(afterChange?: boolean) => Promise<void>>(),
    getAppCatalog: vi.fn<() => Promise<unknown>>(),
}));
// The tests run Svelte's server build, where onMount does nothing
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { connectListedApp: game.connectListedApp, getAppCatalog: game.getAppCatalog },
}));
vi.mock("../AppsStore", () => ({ loadMyApps: game.loadMyApps }));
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

const click = async (selector: string) => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`nothing at ${selector}`);
    element.click();
    await settle();
};

const pressEscape = async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
};

/** The three ways a person closes a sheet */
const ways: [string, () => Promise<void>][] = [
    ["Cancel", () => click('[data-testid="keyConnectCancel"]')],
    ["Escape", pressEscape],
    ["a tap outside", () => click(".sh-scrim")],
];

/** The next connect waits until the test answers it */
const holdTheAnswer = () => {
    const held = { accept: (_id: string) => {}, refuse: (_error: Error) => {} };
    game.connectListedApp.mockImplementationOnce(
        () =>
            new Promise((resolve, reject) => {
                held.accept = resolve;
                held.refuse = reject;
            })
    );
    return held;
};

const sheet = () => document.querySelector('[data-testid="keyConnectSheet"]');

const watch = (ask: Promise<ConnectResult>) => {
    const seen: ConnectResult[] = [];
    void ask.then((result) => seen.push(result));
    return seen;
};

beforeEach(() => {
    game.connectListedApp.mockReset();
    game.loadMyApps.mockReset();
    game.loadMyApps.mockResolvedValue(undefined);
    game.getAppCatalog.mockReset();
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

    it.each(ways)("closes on %s before Connect is pressed", async (_name, leave) => {
        const x = watch(askListedKey({ key: "maker-x", name: "Maker X" }));
        await settle();
        await leave();
        expect(x).toEqual([{ status: "stopped" }]);
        expect(sheet()).toBeNull();
    });

    it.each(ways)("stays open on %s while the key is checked, and says connected when it is", async (_name, leave) => {
        const held = holdTheAnswer();
        const x = watch(askListedKey({ key: "maker-x", name: "Maker X" }));
        await settle();
        await sendKey("key-for-x");

        await leave();
        expect(x).toEqual([]);
        expect(sheet()).not.toBeNull();

        held.accept("app-x");
        await settle();
        expect(x).toEqual([{ status: "connected", appId: "app-x" }]);
    });

    it.each(ways)("can be closed with %s again once the App refused the key", async (_name, leave) => {
        const held = holdTheAnswer();
        const x = watch(askListedKey({ key: "maker-x", name: "Maker X" }));
        await settle();
        await sendKey("key-for-x");
        await leave();

        held.refuse(Object.assign(new Error("refused"), { status: 422 }));
        await settle();
        expect(x).toEqual([]);
        expect(document.querySelector('[data-testid="keyConnectProblem"]')).not.toBeNull();

        await leave();
        expect(x).toEqual([{ status: "stopped" }]);
    });

    const listed = (connectionId: string | null) => ({ apps: [{ key: "maker-x", name: "Maker X", connectionId }] });
    const lost: [string, Error][] = [
        ["no answer in time", new Error("Orbit did not answer in time")],
        ["a gateway's 502", Object.assign(new Error("bad gateway"), { status: 502 })],
        ["a gateway's 504", Object.assign(new Error("gateway timeout"), { status: 504 })],
    ];
    const problem = () => document.querySelector('[data-testid="keyConnectProblem"]')?.textContent ?? "";

    it.each(lost)("says connected after %s when the App is there now", async (_name, error) => {
        game.connectListedApp.mockRejectedValue(error);
        game.getAppCatalog.mockResolvedValue(listed("app-x"));
        const x = watch(askListedKey({ key: "maker-x", name: "Maker X" }));
        await settle();
        await sendKey("key-for-x");

        expect(x).toEqual([{ status: "connected", appId: "app-x" }]);
        expect(game.loadMyApps).toHaveBeenCalledWith(true);
    });

    it.each([
        ["is not there", () => game.getAppCatalog.mockResolvedValue(listed(null))],
        ["cannot be read", () => game.getAppCatalog.mockRejectedValue(new Error("offline"))],
    ])("says it could not reach the App when the list %s, and reads the Apps again on closing", async (_name, list) => {
        game.connectListedApp.mockRejectedValue(new Error("Orbit did not answer in time"));
        list();
        const x = watch(askListedKey({ key: "maker-x", name: "Maker X" }));
        await settle();
        await sendKey("key-for-x");

        expect(x).toEqual([]);
        expect(problem()).toContain("Couldn't reach Maker X just now");
        expect(problem()).not.toContain("Nothing was saved");
        expect(game.loadMyApps).toHaveBeenCalledTimes(1);

        await click('[data-testid="keyConnectCancel"]');
        expect(x).toEqual([{ status: "stopped" }]);
        expect(game.loadMyApps).toHaveBeenCalledTimes(2);
    });

    it("says nothing was saved only when Orbit itself answered", async () => {
        game.connectListedApp.mockRejectedValue(Object.assign(new Error("broken"), { status: 500 }));
        const x = watch(askListedKey({ key: "maker-x", name: "Maker X" }));
        await settle();
        await sendKey("key-for-x");
        expect(problem()).toContain("Nothing was saved");

        await click('[data-testid="keyConnectCancel"]');
        expect(x).toEqual([{ status: "stopped" }]);
        expect(game.getAppCatalog).not.toHaveBeenCalled();
        expect(game.loadMyApps).not.toHaveBeenCalled();
    });

    it("never lets one App's late answer finish the ask that took its place, and reads the Apps again", async () => {
        const held = holdTheAnswer();
        const x = watch(askListedKey({ key: "maker-x", name: "Maker X" }));
        await settle();
        await sendKey("key-for-x");

        const y = watch(askListedKey({ key: "maker-y", name: "Maker Y" }));
        await settle();
        expect(x).toEqual([{ status: "stopped" }]);
        expect(game.loadMyApps).not.toHaveBeenCalled();

        held.accept("app-x");
        await settle();
        expect(game.loadMyApps).toHaveBeenCalledWith(true);
        expect(y).toEqual([]);
        expect(document.body.textContent).toContain("Maker Y");

        game.connectListedApp.mockResolvedValue("app-y");
        await sendKey("key-for-y");
        expect(game.connectListedApp).toHaveBeenLastCalledWith("maker-y", "key-for-y");
        expect(y).toEqual([{ status: "connected", appId: "app-y" }]);
    });
});
