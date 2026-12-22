import { tick } from "svelte";
import { closeAllModals, openModal } from "svelte-modals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Game } from "../../Phaser/Game/Game";
import Empty from "../../../../tests/front/Chat/stubs/Empty.svelte";
import Conversation from "./Conversation.svelte";
import ConversationLoader from "./ConversationLoader.svelte";
import type { Contact } from "./link";

const mock = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock("./open", () => ({ resolveContact: mock.resolve, continueChat: vi.fn() }));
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
