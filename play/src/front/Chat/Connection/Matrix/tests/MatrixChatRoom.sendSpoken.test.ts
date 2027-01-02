import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        MATRIX_ADMIN_USER: "admin",
        MATRIX_DOMAIN: "domain",
    };
});
vi.mock("../../../Stores/ChatStore.ts", async () => {
    const { writable } = await import("svelte/store");
    return { selectedRoomStore: writable(undefined) };
});
vi.mock("../MatrixChatMessage", () => ({ MatrixChatMessage: class {} }));

import { MatrixChatRoom } from "../MatrixChatRoom";

function chatOf(joined: number, invited: number) {
    const sendMessage = vi.fn(() => Promise.resolve({ event_id: "$sent" }));
    const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
    Object.assign(room, {
        matrixRoom: {
            client: { sendMessage },
            roomId: "!brick:chat.example.com",
            getJoinedMemberCount: () => joined,
            getInvitedMemberCount: () => invited,
        },
    });
    return { room, sendMessage };
}

describe("words said in a call (#2004)", () => {
    it("go into the chat of the two of them, marked as said", async () => {
        const { room, sendMessage } = chatOf(2, 0);
        await expect(room.sendSpoken("what time is it", "t1")).resolves.toBe(true);
        expect(sendMessage).toHaveBeenCalledWith(
            "!brick:chat.example.com",
            expect.objectContaining({ body: "what time is it", "universe.spoken": { v: 1, turnId: "t1" } })
        );
    });

    it.each([
        ["a third person joined", 3, 0],
        ["a third person was invited", 2, 1],
        ["the other one left", 1, 0],
    ])("are not sent once %s", async (_why, joined, invited) => {
        const { room, sendMessage } = chatOf(joined, invited);
        await expect(room.sendSpoken("the code is 1234", "t2")).resolves.toBe(false);
        expect(sendMessage).not.toHaveBeenCalled();
    });
});
