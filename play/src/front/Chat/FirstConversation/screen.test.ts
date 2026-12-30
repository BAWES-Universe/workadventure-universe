import { tick } from "svelte";
import { closeAllModals, openModal } from "svelte-modals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Game } from "../../Phaser/Game/Game";
import Empty from "../../../../tests/front/Chat/stubs/Empty.svelte";
import { selectedRoomStore } from "../Stores/SelectRoomStore";
import { leaveAttachments, takeAttachments } from "../Stores/CarriedAttachments";
import Conversation from "./Conversation.svelte";
import ConversationLoader from "./ConversationLoader.svelte";
import { keepFirstWords, keptFirstWords, type Contact } from "./link";

const mock = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock("./open", () => ({ resolveContact: mock.resolve, continueChat: vi.fn(), continueToApps: vi.fn() }));
vi.mock("../Bricks/Apps/KeyPasteStrip.svelte", async () => ({
    default: (await import("../../../../tests/front/Chat/stubs/Empty.svelte")).default,
}));
vi.mock("../../Connection/ConnectionManager", () => ({ connectionManager: {} }));
vi.mock("../../Connection/LocalUserStore", () => ({ localUserStore: { getChatId: () => "@me:chat" } }));
vi.mock("../../Phaser/Game/GameManager", () => ({ gameManager: { getPlayerName: () => "Me" } }));
vi.mock("../../Components/Login/LoginScene.svelte", async () => ({
    default: (await import("../../../../tests/front/Chat/stubs/Empty.svelte")).default,
}));
vi.mock("../Components/Room/RoomTimeline.svelte", async () => ({
    default: (await import("../../../../tests/front/Chat/stubs/Empty.svelte")).default,
}));
vi.mock("../Stores/SelectRoomStore", async () => ({
    selectedRoomStore: (await import("svelte/store")).writable(undefined),
}));
vi.mock("../../../i18n/i18n-svelte", async () => ({ locale: (await import("svelte/store")).readable("en-US") }));

const game = {} as Game;
const sara: Contact = { kind: "person", id: "@sara:chat" };
const settle = async () => {
    await new Promise((resolve) => {
        setTimeout(resolve, 0);
    });
    await tick();
};
const input = () => document.querySelector<HTMLInputElement>("input");
const toMap = () => document.querySelector<HTMLButtonElement>('[data-testid="conversationMap"]');

function type(words: string) {
    const box = input();
    if (!box) throw new Error("No message box");
    box.value = words;
    box.dispatchEvent(new Event("input"));
}

describe("the conversation screen", () => {
    let components: { $destroy: () => void }[] = [];
    const show = () => {
        const component = new Conversation({ target: document.body, props: { game, contact: sara, go: vi.fn() } });
        components.push(component);
        return component;
    };

    beforeEach(() => {
        localStorage.clear();
        mock.resolve.mockReset().mockResolvedValue({ address: "@sara:chat", start: vi.fn() });
    });
    afterEach(() => {
        closeAllModals();
        components.forEach((component) => component.$destroy());
        components = [];
        document.body.innerHTML = "";
    });

    it("shows a dialog opened from it, without waiting for the map", async () => {
        show();
        await settle();
        const shown = () => document.body.querySelectorAll(".backdrop").length;
        expect(shown()).toBe(0);
        openModal(Empty);
        await settle();
        expect(shown()).toBe(1);
    });

    it("keeps words typed to a new contact when the person goes to the map and comes back", async () => {
        const first = show();
        await settle();
        type("hello Sara");
        toMap()?.click();
        first.$destroy();
        components = [];
        document.body.innerHTML = "";

        show();
        await settle();
        expect(input()?.value).toBe("hello Sara");
    });

    const submitWords = async () => {
        show();
        await settle();
        type("hello Sara");
        await settle();
        document.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
        await settle();
    };

    it("keeps the first message editable when sending fails without an echo", async () => {
        const sendMessageTracked = vi.fn().mockRejectedValue(new Error("unavailable"));
        mock.resolve.mockResolvedValue({ address: sara.id, start: () => Promise.resolve({ sendMessageTracked }) });
        await submitWords();
        expect(sendMessageTracked).toHaveBeenCalledOnce();
        expect(input()?.value).toBe("hello Sara");
        expect(input()?.disabled).toBe(false);
        expect(keptFirstWords("@me:chat", sara.id)).toBe("hello Sara");
        expect(document.querySelector('[role="alert"]')?.textContent).toContain("confirm delivery");
    });

    it("hands the pending transaction to the room and never replays it on map entry", async () => {
        let sent: (() => void) | undefined;
        const sendMessageTracked = vi.fn((_message: string, pending: () => void) => {
            pending();
            return new Promise<void>((resolve) => {
                sent = resolve;
            });
        });
        const room = { id: "!sara:chat", sendMessageTracked };
        mock.resolve.mockResolvedValue({ address: sara.id, start: () => Promise.resolve(room) });
        await submitWords();
        expect(input()).toBeNull();
        expect(keptFirstWords("@me:chat", sara.id)).toBe("");
        toMap()?.click();
        sent?.();
        await settle();
        expect(sendMessageTracked).toHaveBeenCalledOnce();
    });

    it("waits for acceptance and never clears a later contact edit", async () => {
        let sent: (() => void) | undefined;
        const sendMessageTracked = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    sent = resolve;
                })
        );
        mock.resolve.mockResolvedValue({
            address: sara.id,
            start: () => Promise.resolve({ id: "!sara:chat", sendMessageTracked }),
        });
        await submitWords();
        expect(keptFirstWords("@me:chat", sara.id)).toBe("hello Sara");
        keepFirstWords("@me:chat", sara.id, "newer");
        sent?.();
        await settle();
        expect(input()).toBeNull();
        expect(keptFirstWords("@me:chat", sara.id)).toBe("newer");
    });

    it("never sends a key to a Brick as the first message", async () => {
        const start = vi.fn();
        mock.resolve.mockResolvedValue({ address: "@bot_a:chat", start });
        show();
        await settle();
        type("sk-proj-" + "a1B2c3D4".repeat(6));
        await settle();
        document.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
        await settle();
        expect(start).not.toHaveBeenCalled();
    });

    it("goes to the map when the chat on screen is left or deleted", async () => {
        mock.resolve.mockResolvedValue({ room: { id: "!a:chat" } });
        const go = vi.fn();
        components.push(new Conversation({ target: document.body, props: { game, contact: sara, go } }));
        await settle();
        expect(go).not.toHaveBeenCalled();
        selectedRoomStore.set(undefined);
        await settle();
        expect(go).toHaveBeenCalledOnce();
    });

    it("asks the chat's message box to keep its attachments on the way to the map", async () => {
        mock.resolve.mockResolvedValue({ room: { id: "!a:chat" } });
        show();
        await settle();
        toMap()?.click();
        leaveAttachments("!a:chat", [new File(["x"], "notes.txt")]);
        expect(takeAttachments("!a:chat")).toHaveLength(1);
    });

    it("never keeps a key", async () => {
        show();
        await settle();
        type("sk-proj-" + "a1B2c3D4".repeat(6));
        expect(localStorage.length).toBe(0);
    });
});

describe("loading the conversation screen", () => {
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("has the way to the map while its code is still coming", async () => {
        const go = vi.fn();
        const component = new ConversationLoader({
            target: document.body,
            props: { game, contact: sara, go, load: () => new Promise<never>(() => {}) },
        });
        await tick();
        const button = document.querySelector("button");
        expect(button?.textContent).toBe("Go to the map");
        button?.click();
        expect(go).toHaveBeenCalledOnce();
        component.$destroy();
    });

    it("starts the screen afresh for another chat", async () => {
        mock.resolve.mockReset().mockResolvedValue("unavailable");
        const component = new ConversationLoader({
            target: document.body,
            props: { game, contact: sara, go: vi.fn() },
        });
        await vi.waitFor(() => expect(mock.resolve).toHaveBeenLastCalledWith(sara));
        const omar: Contact = { kind: "room", id: "!omar:chat" };
        component.$set({ contact: omar });
        await settle();
        expect(mock.resolve).toHaveBeenLastCalledWith(omar);
        expect(mock.resolve).toHaveBeenCalledTimes(2);
        component.$destroy();
    });
});
