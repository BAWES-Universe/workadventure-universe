import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, readable, writable } from "svelte/store";

// The DOM build of Svelte, so that the tray's onMount runs
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../Enum/EnvironmentVariable.ts", () => ({
    PEER_SCREEN_SHARE_RECOMMENDED_BANDWIDTH: 0,
    PEER_VIDEO_RECOMMENDED_BANDWIDTH: 0,
    MAX_USERNAME_LENGTH: 10,
}));
vi.mock("../../../Stores/ChatStore", () => ({
    chatInputFocusStore: writable(undefined),
    chatVisibilityStore: writable(false),
    INITIAL_SIDEBAR_WIDTH: 300,
}));
vi.mock("../../../Chat/ChatSidebarWidthStore", () => ({ hideActionBarStoreBecauseOfChatBar: writable(false) }));
vi.mock("../../../Stores/ActionsCamStore", () => ({ highlightFullScreen: writable(false) }));
vi.mock("../../../Stores/MapEditorStore", () => ({ mapEditorToolbarInUseStore: writable(false) }));
vi.mock("../../../Connection/ConnectionManager", () => ({
    connectionManager: { currentRoom: { isSayEnabled: true } },
}));
vi.mock("../../../Administration/AnalyticsClient", () => ({ analyticsClient: new Proxy({}, { get: () => () => {} }) }));
vi.mock("../../../Utils/svelte-floatingui-show", () => ({ showFloatingUi: () => () => {} }));
vi.mock("../../../Stores/MediaStore", () => ({
    availabilityStatusStore: writable(1),
    requestedStatusStore: writable(null),
}));
vi.mock("../../../Phaser/Game/Say/SayManager", () => ({ popupJustClosed: () => {} }));
vi.mock("../../../Phaser/Game/Say/sendSay", () => ({
    SAY_MAX_LENGTH: 64,
    sayTypeForcedByStatus: () => undefined,
    sendSayBubble: () => {},
}));
vi.mock("../../../../i18n/i18n-svelte", () => {
    const fn: unknown = new Proxy(() => "x", { get: () => fn, apply: () => "x" });
    return { default: readable(fn), LL: readable(fn) };
});

import { expressTrayOpenOptions, expressTrayStore } from "../../../Stores/ExpressStore";
import { mapEditorToolbarInUseStore } from "../../../Stores/MapEditorStore";
import { emoteDataStore, emoteStore } from "../../../Stores/EmoteStore";
import { enterRoomForEmojis, universeEmojis } from "../../EmojiPicker/customEmoji";
import ExpressButton from "./ExpressButton.svelte";

function trayState(): string {
    let state = "";
    expressTrayStore.subscribe((value) => (state = value))();
    return state;
}

async function settle() {
    await tick();
    await new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
    await tick();
}

const setMapEditor = (on: boolean) =>
    (mapEditorToolbarInUseStore as unknown as { set: (value: boolean) => void }).set(on);

describe("ExpressButton", () => {
    let component: ExpressButton | undefined;

    afterEach(() => {
        component?.$destroy();
        document.body.innerHTML = "";
        expressTrayStore.close();
        setMapEditor(false);
    });

    it("can still be opened and closed after the map editor hid it while the tray was open", async () => {
        const target = document.createElement("div");
        document.body.appendChild(target);
        component = new ExpressButton({ target });
        const tray = () => target.querySelector('[data-testid="express-tray"]');
        const button = () => target.querySelector<HTMLButtonElement>('[data-testid="express-button"]');

        expressTrayStore.open();
        await settle();
        expect(tray()).not.toBeNull();

        // The map editor's toolbar hides the button and closes the tray.
        setMapEditor(true);
        await settle();
        expect(button()).toBeNull();
        expect(trayState()).toBe("closed");

        // Back from the map editor: the tray stays closed, and the button works again.
        setMapEditor(false);
        await settle();
        expect(tray()).toBeNull();

        button()?.click();
        await settle();
        expect(trayState()).toBe("open");
        expect(tray()).not.toBeNull();

        button()?.click();
        await settle();
        // jsdom doesn't run the tray's closing animation, so check the state rather than the DOM.
        expect(trayState()).toBe("closed");
        expect(button()?.getAttribute("aria-expanded")).toBe("false");
    });

    it("stays open while the emoji panel beside it is used, and closes on a click elsewhere", async () => {
        const target = document.createElement("div");
        document.body.appendChild(target);
        component = new ExpressButton({ target });
        // The panel floats outside the tray, marked so that the tray knows it
        const panel = document.createElement("div");
        panel.setAttribute("data-emoji-picker", "");
        const tab = document.createElement("button");
        panel.appendChild(tab);
        document.body.appendChild(panel);

        expressTrayStore.edit();
        await settle();
        tab.click();
        await settle();
        expect(trayState()).toBe("editing");

        document.body.click();
        await settle();
        expect(trayState()).toBe("closed");
    });

    it("opens ready to type when pressed from the keyboard, in Think mode with Ctrl+Enter", async () => {
        const target = document.createElement("div");
        document.body.appendChild(target);
        component = new ExpressButton({ target });
        const button = () => target.querySelector<HTMLButtonElement>('[data-testid="express-button"]');
        const options = () => {
            let value = {};
            expressTrayOpenOptions.subscribe((v) => (value = v))();
            return value;
        };

        // Enter on the focused button: the browser clicks it with detail 0 (no pointer).
        button()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        button()?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
        await settle();
        expect(trayState()).toBe("open");
        expect(options()).toEqual({ think: false, focusInput: true });

        expressTrayStore.close();
        await settle();

        // Ctrl+Enter: Think mode, even when the click doesn't carry the Ctrl key.
        button()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
        button()?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
        await settle();
        expect(trayState()).toBe("open");
        expect(options()).toEqual({ think: true, focusInput: true });

        expressTrayStore.close();
        await settle();

        // A tap or a mouse click opens it as before.
        button()?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        await settle();
        expect(trayState()).toBe("open");
        expect(options()).toEqual({});
    });

    it("shows a favourite chosen in another universe by its name, and does not send it", async () => {
        const universe = (universeId: string, id: string) => ({
            universeId,
            universeName: universeId,
            canAdd: false,
            emojis: [{ id, name: "karak", url: `blob:${id}`, animated: false, addedByName: null, canRemove: false }],
        });
        universeEmojis.set(universe("u1", "k1"));
        emoteDataStore.pushNewEmoji({ emoji: ":karak:", name: "karak" });
        const target = document.createElement("div");
        document.body.appendChild(target);
        component = new ExpressButton({ target });
        expressTrayStore.open();
        await settle();
        const slot = () => target.querySelector<HTMLButtonElement>('[data-testid="express-emote-1"]');
        expect(slot()?.querySelector("img")?.getAttribute("src")).toBe("blob:k1");
        expect(slot()?.getAttribute("aria-disabled")).toBe("false");

        // Another universe, with its own emoji of the same name
        universeEmojis.set(universe("u2", "k2"));
        await settle();
        expect(target.querySelector('img[src="blob:k2"]')).toBeNull();
        expect(slot()?.getAttribute("aria-disabled")).toBe("true");
        emoteStore.set(null);
        slot()?.click();
        await settle();
        expect(get(emoteStore)).toBeNull();
        // The tap says why instead, with nothing to replace: it still works where it was picked
        const why = () => target.querySelector('[data-testid="express-why"]');
        expect(why()).not.toBeNull();
        expect(target.querySelector('[data-testid="express-pick-again"]')).toBeNull();
        expect(slot()?.querySelector("img")?.getAttribute("src")).toBe("blob:k1");

        // Back in the first universe it works again
        universeEmojis.set(universe("u1", "k1"));
        await settle();
        expect(slot()?.querySelector("img")?.getAttribute("src")).toBe("blob:k1");
        expect(slot()?.getAttribute("aria-disabled")).toBe("false");
        expect(why()).toBeNull();

        // Removed there, and another added under its name
        universeEmojis.set(universe("u1", "k3"));
        await settle();
        expect(target.querySelector('img[src="blob:k3"]')).toBeNull();
        expect(slot()?.getAttribute("aria-disabled")).toBe("true");
        slot()?.click();
        await settle();
        expect(get(emoteStore)).toBeNull();
        expect(target.querySelector('[data-testid="express-pick-again"]')).not.toBeNull();

        // A standard favourite beside it still plays
        target.querySelector<HTMLButtonElement>('[data-testid="express-emote-2"]')?.click();
        await settle();
        expect(get(emoteStore)?.emoji).toBe("❤️");
        // One rising emote for one play
        expect(target.querySelectorAll(".express-burst")).toHaveLength(1);
        universeEmojis.set(undefined);
    });

    it("asks for an old list again on opening, so a replaced favourite is dimmed before it is pressed", async () => {
        let id = "k1";
        const fetch = vi.fn(() =>
            Promise.resolve(
                new Response(
                    JSON.stringify({
                        universeId: "u1",
                        universeName: "Here",
                        canAdd: false,
                        emojis: [{ id, name: "karak", url: `blob:${id}`, animated: false, canRemove: false }],
                    })
                )
            )
        );
        vi.stubGlobal("fetch", fetch);
        enterRoomForEmojis("http://play.test/_/global/a", { address: "http://play.test/", token: () => null });
        await settle();
        emoteDataStore.pushNewEmoji({ emoji: ":karak:", name: "karak" });

        // Someone else removes it and adds another under its name, some minutes later
        id = "k2";
        const later = Date.now() + 5 * 60_000;
        const now = vi.spyOn(Date, "now").mockReturnValue(later);
        const target = document.createElement("div");
        document.body.appendChild(target);
        component = new ExpressButton({ target });
        expressTrayStore.open();
        await settle();
        await settle();

        expect(fetch).toHaveBeenCalledTimes(2);
        expect(target.querySelector('[data-testid="express-emote-1"]')?.getAttribute("aria-disabled")).toBe("true");
        now.mockRestore();
        vi.unstubAllGlobals();
    });
});
