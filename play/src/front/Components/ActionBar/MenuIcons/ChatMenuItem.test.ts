import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, readable, writable } from "svelte/store";

vi.mock("../../../Administration/AnalyticsClient", () => ({ analyticsClient: new Proxy({}, { get: () => () => {} }) }));
vi.mock("../../../Phaser/Game/GameManager", () => {
    const room = () => ({
        unreadNotificationCount: writable(0),
        hasUnreadMessages: writable(false),
    });
    const proximityChatRoom = room();
    return {
        gameManager: {
            getCurrentGameScene: () => ({ proximityChatRoom }),
            getChatConnection: () => Promise.resolve(),
            chatConnection: {
                rooms: readable([]),
                directRooms: readable([]),
                invitations: readable([]),
                connectionStatus: readable("OFFLINE"),
            },
        },
    };
});
const unopenedBricks = vi.hoisted(() => ({ count: undefined as unknown as { set: (value: number) => void } }));
vi.mock("../../../Chat/Bricks/BrickChat", async () => {
    const { writable: store } = await import("svelte/store");
    const count = store(0);
    unopenedBricks.count = count;
    return { unopenedBrickCountOf: () => count };
});
vi.mock("../../../Chat/Bricks/MyBricksStore", () => ({
    refreshMyChatId: vi.fn(),
    loadMyBricks: vi.fn(() => Promise.resolve()),
}));
const switchToChat = vi.hoisted(() => vi.fn());
vi.mock("../../../Chat/Stores/ChatStore", () => ({
    navChat: { switchToChat },
}));
vi.mock("../../../Chat/Stores/SelectRoomStore", () => ({ selectedRoomStore: writable(undefined) }));
vi.mock("../../../Stores/MenuStore", () => ({
    activeSubMenuStore: { activateByIndex: vi.fn() },
    menuVisiblilityStore: writable(false),
    helpTextDisabledStore: writable(false),
}));
vi.mock("../../../../i18n/i18n-svelte", () => {
    const fn: unknown = new Proxy(() => "x", { get: () => fn, apply: () => "x" });
    return { default: readable(fn), LL: readable(fn) };
});

import { chatComposerFocusRequestStore, chatVisibilityStore } from "../../../Stores/ChatStore";
import { gameManager } from "../../../Phaser/Game/GameManager";
import { unreadCountOf } from "../../../Chat/Stores/UnreadCount";
import { watchAppBadge, stopAppBadge } from "../../../Install/AppBadge";
import ChatMenuItem from "./ChatMenuItem.svelte";

describe("ChatMenuItem", () => {
    let component: ChatMenuItem | undefined;
    let target: HTMLDivElement;

    function mount(props: { alwaysOpen?: boolean }) {
        component = new ChatMenuItem({ target, props });
    }

    async function clickChatButton() {
        // The button stays disabled until the chat connection promise has resolved.
        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });
        await tick();
        const button = target.querySelector<HTMLElement>('[data-testid="chat-btn"]');
        expect(button).not.toBeNull();
        button?.click();
        await tick();
    }

    beforeEach(() => {
        target = document.createElement("div");
        document.body.append(target);
        chatVisibilityStore.set(false);
        chatComposerFocusRequestStore.set(0);
        switchToChat.mockClear();
        unopenedBricks.count.set(0);
    });

    afterEach(() => {
        component?.$destroy();
        component = undefined;
        target.remove();
    });

    it("opens the chat from the Picture in Picture button when it is closed, and asks for the cursor", async () => {
        mount({ alwaysOpen: true });
        await clickChatButton();
        expect(get(chatVisibilityStore)).toBe(true);
        expect(get(chatComposerFocusRequestStore)).toBeGreaterThan(0);
    });

    it("keeps the chat open from the Picture in Picture button when it is already open", async () => {
        chatVisibilityStore.set(true);
        mount({ alwaysOpen: true });
        await clickChatButton();
        expect(get(chatVisibilityStore)).toBe(true);
        expect(switchToChat).toHaveBeenCalled();
        expect(get(chatComposerFocusRequestStore)).toBeGreaterThan(0);
    });

    it("still closes an open chat from the normal chat button, without grabbing the cursor", async () => {
        chatVisibilityStore.set(true);
        mount({});
        await clickChatButton();
        expect(get(chatVisibilityStore)).toBe(false);
        expect(get(chatComposerFocusRequestStore)).toBe(0);
    });

    it("counts a Brick the person never opened as one unread message on the chat button", async () => {
        mount({});
        await tick();
        expect(target.querySelector('[data-testid="chatUnreadBadge"]')).toBeNull();
        unopenedBricks.count.set(2);
        await tick();
        expect(target.querySelector('[data-testid="chatUnreadBadge"]')?.textContent?.trim()).toBe("2");
    });

    it("keeps sharing the number with the installed icon while chat hides the button", async () => {
        const nearby = gameManager.getCurrentGameScene().proximityChatRoom.unreadNotificationCount;
        const setAppBadge = vi.fn(() => Promise.resolve());
        const clearAppBadge = vi.fn(() => Promise.resolve());
        vi.stubGlobal("navigator", { standalone: true, setAppBadge, clearAppBadge });
        const subscriptions = vi.spyOn(nearby, "subscribe");
        try {
            watchAppBadge(() => unreadCountOf(gameManager.chatConnection, nearby));
            mount({});
            await tick();
            unopenedBricks.count.set(3);
            nearby.set(100);
            await tick();
            expect(target.querySelector('[data-testid="chatUnreadBadge"]')?.textContent?.trim()).toBe("99+");
            expect(setAppBadge).toHaveBeenLastCalledWith(103);
            component?.$destroy();
            component = undefined;
            nearby.set(0);
            await tick();
            expect(setAppBadge).toHaveBeenLastCalledWith(3);
            mount({ alwaysOpen: true });
            await tick();
            expect(subscriptions).toHaveBeenCalledTimes(1);
            expect(target.querySelector('[data-testid="chatUnreadBadge"]')?.textContent?.trim()).toBe("3");
            unopenedBricks.count.set(0);
            await tick();
            expect(clearAppBadge).toHaveBeenCalled();
        } finally {
            stopAppBadge();
            await tick();
            vi.unstubAllGlobals();
            subscriptions.mockRestore();
            nearby.set(0);
        }
    });
});
