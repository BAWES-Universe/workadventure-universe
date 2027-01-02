import { readable, writable } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import type { ChatConnectionInterface, ConnectionStatus } from "../Connection/ChatConnection";
import { loadMyBricks, refreshMyChatId } from "../Bricks/MyBricksStore";
import { unreadCountOf } from "./UnreadCount";

vi.mock("../Bricks/BrickChat", () => ({ unopenedBrickCountOf: () => readable(1) }));
vi.mock("../Bricks/MyBricksStore", () => ({
    refreshMyChatId: vi.fn(),
    loadMyBricks: vi.fn(() => Promise.resolve()),
}));

function room(count: number) {
    return { unreadNotificationCount: writable(count) };
}

describe("the shared unread count", () => {
    it("follows rooms, invitations, direct chats, nearby chat and unopened Bricks without leaving old subscriptions", () => {
        const group = room(3);
        const direct = room(4);
        const invite = room(6);
        const nearby = writable(2);
        const rooms = writable([group]);
        const directRooms = writable([direct]);
        const invitations = writable([invite]);
        const connectionStatus = writable<ConnectionStatus>("OFFLINE");
        const connection = { rooms, directRooms, invitations, connectionStatus } as unknown as ChatConnectionInterface;
        const count = unreadCountOf(connection, nearby);
        const received = vi.fn();
        const stopFirst = count.subscribe(received);
        const stopSecond = unreadCountOf(connection, nearby).subscribe(vi.fn());
        expect(received).toHaveBeenLastCalledWith(16);
        connectionStatus.set("ONLINE");
        expect(loadMyBricks).toHaveBeenCalledTimes(1);
        expect(refreshMyChatId).toHaveBeenCalledTimes(1);
        rooms.set([group, invite]);
        expect(received).toHaveBeenLastCalledWith(16);
        invitations.set([]);
        invite.unreadNotificationCount.set(0);
        expect(received).toHaveBeenLastCalledWith(10);
        stopSecond();
        rooms.set([]);
        group.unreadNotificationCount.set(9);
        direct.unreadNotificationCount.set(2);
        expect(received).toHaveBeenLastCalledWith(5);
        stopFirst();
        connectionStatus.set("OFFLINE");
        connectionStatus.set("ONLINE");
        expect(loadMyBricks).toHaveBeenCalledTimes(1);
        nearby.set(1);
        expect(received).toHaveBeenLastCalledWith(5);
        const newRoom = unreadCountOf(connection, writable(10));
        expect(newRoom).not.toBe(count);
        newRoom.subscribe(received)();
        expect(received).toHaveBeenLastCalledWith(13);
    });
});
