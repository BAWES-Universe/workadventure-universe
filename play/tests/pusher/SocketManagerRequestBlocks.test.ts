import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";

// The pusher's environment is checked when SocketManager is imported
vi.hoisted(() => {
    process.env.SECRET_KEY ??= "test-secret";
    process.env.API_URL ??= "localhost:50051";
    process.env.MAP_STORAGE_API_TOKEN ??= "test-token";
    process.env.UPLOADER_URL ??= "http://uploader.example.com";
    process.env.ICON_URL ??= "http://icon.example.com";
});

vi.mock("../../src/pusher/services/MatrixProvider", () => ({ matrixProvider: {} }));

import { friendsService } from "../../src/pusher/services/FriendsService";
import type { Socket } from "../../src/pusher/services/SocketManager";
import { socketManager } from "../../src/pusher/services/SocketManager";

const tab = (userUuid: string) =>
    ({
        getUserData: () => ({ isLogged: true, userUuid, disconnecting: false }),
        send: vi.fn(),
    } as unknown as Socket & { send: ReturnType<typeof vi.fn> });

const act = (client: Socket, action: string) =>
    socketManager.handleFriendActionQuery(client, { action, targetUuid: "them" });

describe("an everyday Block sent on to Orbit", () => {
    const mine = tab("me");
    const myOtherTab = tab("me");
    const theirs = tab("them");
    let sentToOrbit: MockInstance<typeof friendsService.act>;

    beforeEach(() => {
        vi.restoreAllMocks();
        mine.send.mockClear();
        myOtherTab.send.mockClear();
        theirs.send.mockClear();
        vi.spyOn(friendsService, "isEnabled").mockReturnValue(true);
        sentToOrbit = vi.spyOn(friendsService, "act").mockResolvedValue("none");
        vi.spyOn(socketManager.friendsPresence, "socketsOf").mockImplementation((uuid) =>
            uuid === "me" ? [mine, myOtherTab] : [theirs]
        );
    });

    it("tells the blocker's other tabs, never the person blocked", async () => {
        await act(mine, "block_requests");
        await act(mine, "unblock_requests");
        expect(myOtherTab.send).toHaveBeenCalledTimes(2);
        expect(mine.send).not.toHaveBeenCalled();
        expect(theirs.send).not.toHaveBeenCalled();
    });

    it("dates a choice by its own clock, from how long ago the page says it was", async () => {
        vi.spyOn(Date, "now").mockReturnValue(10_000_000);
        const client = tab("clock");
        const sent = (chosenAgo?: number) =>
            socketManager.handleFriendActionQuery(client, {
                action: "block_requests",
                targetUuid: "them",
                chosenAgo,
            });
        await sent(180_000);
        // Older than the clock can say: not known
        await sent(20_000_000);
        await sent(undefined);
        expect(sentToOrbit.mock.calls.map((call) => call[3])).toEqual([9_820_000, 0, undefined]);
    });

    it("sends on no time ahead of its clock and no number or name Orbit would not read", async () => {
        vi.spyOn(Date, "now").mockReturnValue(10_000_000);
        const client = tab("bounds");
        const sent = (query: { chosenAgo?: number; device?: string; seq?: number; seen?: number }) =>
            socketManager.handleFriendActionQuery(client, {
                action: "block_requests",
                targetUuid: "them",
                ...query,
            });
        await sent({ chosenAgo: -60_000, device: "d".repeat(101), seq: Number.POSITIVE_INFINITY, seen: -1 });
        await sent({ chosenAgo: Number.NaN, device: "d".repeat(100), seq: 0, seen: Number.NaN });
        expect(sentToOrbit.mock.calls.map((call) => call[3])).toEqual([10_000_000, undefined]);
        expect(sentToOrbit.mock.calls.map((call) => call[4])).toEqual([
            { device: undefined, seq: undefined, seen: undefined },
            { device: "d".repeat(100), seq: undefined, seen: undefined },
        ]);
    });

    it("passes a choice's place on as the page said it, however long it took to arrive", async () => {
        const client = tab("place");
        const send = (seen?: number) =>
            socketManager.handleFriendActionQuery(client, {
                action: "unblock_requests",
                targetUuid: "them",
                chosenAgo: 5,
                device: "browser",
                seq: 1_000,
                seen,
            });
        vi.spyOn(Date, "now").mockReturnValue(2_000);
        await send(900);
        vi.spyOn(Date, "now").mockReturnValue(9_000);
        await send(900);
        expect(sentToOrbit.mock.calls.map((call) => call[4])).toEqual([
            { device: "browser", seq: 1_000, seen: 900 },
            { device: "browser", seq: 1_000, seen: 900 },
        ]);
    });

    it("has a limit of its own, so saved Blocks never use up friend actions", async () => {
        const client = tab("me");
        await Promise.all(Array.from({ length: 20 }, () => act(client, "block_requests")));
        expect(await act(client, "block_requests")).toEqual({ $case: "error", error: { message: "rate_limited" } });
        expect((await act(client, "request"))?.$case).toBe("friendActionAnswer");
    });
});
