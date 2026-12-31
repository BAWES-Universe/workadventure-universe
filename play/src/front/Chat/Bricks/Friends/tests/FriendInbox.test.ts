// @vitest-environment jsdom
import { writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const friendBricks = vi.fn();
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { signedIn: true, friendBricks, onIdentityChange: () => () => {}, onInitialize: () => () => {} },
}));
vi.mock("../../../../Stores/MenuStore", () => ({ userIsConnected: writable(true) }));
vi.mock("../../../Components/UserList/FriendActions", () => ({ runFriendAction: vi.fn() }));
vi.mock("../FriendAsk", () => ({ overview: () => ({}) }));

const reads = () => friendBricks.mock.calls.filter(([route]) => route === "asks").length;

describe("how often friends' cards are read", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.resetModules();
        friendBricks.mockReset().mockResolvedValue({});
    });
    afterEach(() => vi.useRealTimers());

    it("reads once quickly, then every minute, and at once on a new notice or a return", async () => {
        const inbox = await import("../FriendInbox");
        const stop = inbox.friendInbox.subscribe(() => {});
        await vi.advanceTimersByTimeAsync(0);
        expect(reads()).toBe(1);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(reads()).toBe(2);
        await vi.advanceTimersByTimeAsync(59_000);
        expect(reads()).toBe(2);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(reads()).toBe(3);

        inbox.friendNews();
        inbox.friendNews();
        await vi.advanceTimersByTimeAsync(0);
        expect(reads()).toBe(4);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(reads()).toBe(5);

        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(0);
        expect(reads()).toBe(6);
        stop();
        await vi.advanceTimersByTimeAsync(120_000);
        expect(reads()).toBe(6);
    });
});
