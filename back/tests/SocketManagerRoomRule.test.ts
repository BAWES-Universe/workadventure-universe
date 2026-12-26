import { describe, expect, it, vi } from "vitest";
import type { GameRoom } from "../src/Model/GameRoom";
import type { User } from "../src/Model/User";
import { socketManager } from "../src/Services/SocketManager";

describe("SocketManager room rule", () => {
    it("tells the pusher of everybody in the room, and nothing for a room nobody has open", async () => {
        const writes = [vi.fn(), vi.fn()];
        const users = writes.map((write) => ({ write } as unknown as User));
        const room = { getUsers: () => new Map(users.map((user, index) => [index, user])) } as unknown as GameRoom;
        const rooms = (socketManager as unknown as { roomsPromises: Map<string, Promise<GameRoom>> }).roomsPromises;
        rooms.set("https://play.test/@/acme/hq/finance", Promise.resolve(room));

        await socketManager.tellRoomRule("https://play.test/@/acme/hq/finance", "admin,finance");
        await socketManager.tellRoomRule("https://play.test/@/acme/hq/empty", "admin");

        for (const write of writes) {
            expect(write).toHaveBeenCalledExactlyOnceWith({
                $case: "roomRuleMessage",
                roomRuleMessage: { openTo: "admin,finance", roomPrivate: undefined },
            });
        }
        rooms.delete("https://play.test/@/acme/hq/finance");
    });
});
