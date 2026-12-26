import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    open: vi.fn<(chatId: string) => Promise<object | undefined>>(),
    refresh: vi.fn(),
    warn: vi.fn(),
}));
vi.mock("../../Utils", () => ({ openDirectChatRoom: game.open }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));
vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    return { default: readable({ chat: { chatsStillLoading: () => "Still loading" } }) };
});
vi.mock("../../Stores/FriendsStore", async () => {
    const { writable } = await import("svelte/store");
    const state = writable({ status: "failed", list: { friends: [] as { uuid: string; chatId?: string }[] } });
    return { friendsStore: { subscribe: state.subscribe, set: state.set, refresh: game.refresh } };
});

import { friendsStore } from "../../Stores/FriendsStore";
import { openChatWithFriend } from "../MeetActions";

const state = friendsStore as unknown as { set: (value: unknown) => void };

describe("opening the chat with a new friend", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        state.set({ status: "failed", list: { friends: [] } });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("asks for the list again, and says so when the friend never shows", async () => {
        const opened = openChatWithFriend("uuid-adam");
        expect(game.refresh).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(opened).resolves.toBe(false);
        expect(game.open).not.toHaveBeenCalled();
        expect(game.warn).toHaveBeenCalledWith("Still loading");
    });

    it("says it did not open when the chat itself would not", async () => {
        state.set({ status: "ready", list: { friends: [{ uuid: "uuid-adam", chatId: "!room" }] } });
        game.open.mockResolvedValue(undefined);
        await expect(openChatWithFriend("uuid-adam")).resolves.toBe(false);
    });

    it("opens it once the list shows them", async () => {
        game.open.mockResolvedValue({});
        const opened = openChatWithFriend("uuid-adam");
        state.set({ status: "ready", list: { friends: [{ uuid: "uuid-adam", chatId: "!room" }] } });
        await expect(opened).resolves.toBe(true);
        expect(game.open).toHaveBeenCalledWith("!room");
    });
});
