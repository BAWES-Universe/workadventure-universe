import type { Writable } from "svelte/store";
import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";

const chat = vi.hoisted(() => ({ close: vi.fn() }));
vi.mock("../../../src/front/Chat/ChatBack", async () => {
    const { writable } = await import("svelte/store");
    const chatDepthStore = writable(0);
    return { chatDepthStore, closeChatLevel: () => (chat.close(), chatDepthStore.update((depth) => depth - 1)) };
});
vi.mock("../../../src/front/Chat/Stores/ChatStore", async () => {
    const { writable } = await import("svelte/store");
    return { bricksPageOpenStore: writable(false), findGroupOpenStore: writable(false) };
});
vi.mock("../../../src/front/Stores/MenuStore", async () => {
    const { writable } = await import("svelte/store");
    return { menuVisiblilityStore: writable(false) };
});
vi.mock("../../../src/front/Home/HomePanelStore", async () => {
    const { writable } = await import("svelte/store");
    return { homeNavShownStore: writable(true), homeTabStore: writable("chats") };
});
vi.mock("../../../src/front/Home/HomeUniverse", async () => {
    const { writable } = await import("svelte/store");
    const open = writable<unknown>(undefined);
    return { homeUniverseStore: { subscribe: open.subscribe, set: open.set, close: () => open.set(undefined) } };
});

import { chatDepthStore as depth } from "../../../src/front/Chat/ChatBack";
import { bricksPageOpenStore } from "../../../src/front/Chat/Stores/ChatStore";
import { backDepthStore, goBackOne } from "../../../src/front/Home/HomeBack";
import { homeNavShownStore as shown, homeTabStore as tab } from "../../../src/front/Home/HomePanelStore";
import { homeSheetStore } from "../../../src/front/Home/HomeSheets";
import { homeUniverseStore as universe } from "../../../src/front/Home/HomeUniverse";
import { menuVisiblilityStore } from "../../../src/front/Stores/MenuStore";

const chatDepthStore = depth as unknown as Writable<number>;
const homeNavShownStore = shown as unknown as Writable<boolean>;
const homeTabStore = tab as unknown as Writable<string>;
const homeUniverseStore = universe as unknown as Writable<unknown>;

describe("Back", () => {
    beforeEach(() => {
        chat.close.mockReset();
        chatDepthStore.set(0);
        homeNavShownStore.set(true);
        homeTabStore.set("chats");
        homeUniverseStore.set(undefined);
        bricksPageOpenStore.set(false);
        menuVisiblilityStore.set(false);
        homeSheetStore.set(undefined);
    });

    it("closes what is on top, one at a time, until there is nothing left to go back over", () => {
        homeTabStore.set("space");
        homeUniverseStore.set({ id: "olive" });
        menuVisiblilityStore.set(true);
        homeSheetStore.set({ kind: "avatar" });
        homeSheetStore.open({ kind: "avatarBuild" });
        expect(get(backDepthStore)).toBe(4);

        goBackOne();
        expect(get(homeSheetStore)).toEqual({ kind: "avatar" });
        goBackOne();
        expect(get(homeSheetStore)).toBeUndefined();
        goBackOne();
        expect(get(menuVisiblilityStore)).toBe(false);
        goBackOne();
        expect(get(universe)).toBeUndefined();
        expect(get(backDepthStore)).toBe(0);
        expect(chat.close).not.toHaveBeenCalled();
    });

    it("leaves alone what is open in a tab that is not on screen", () => {
        homeUniverseStore.set({ id: "olive" });
        expect(get(backDepthStore)).toBe(0);
    });

    it("closes a conversation before the page of the chats under it", () => {
        bricksPageOpenStore.set(true);
        chatDepthStore.set(1);
        goBackOne();
        expect(chat.close).toHaveBeenCalledOnce();
        expect(get(bricksPageOpenStore)).toBe(true);
        goBackOne();
        expect(get(bricksPageOpenStore)).toBe(false);
    });

    it("is the chat's alone without the tabs", () => {
        homeNavShownStore.set(false);
        menuVisiblilityStore.set(true);
        chatDepthStore.set(1);
        expect(get(backDepthStore)).toBe(1);
        goBackOne();
        expect(chat.close).toHaveBeenCalledOnce();
        expect(get(menuVisiblilityStore)).toBe(true);
    });
});
