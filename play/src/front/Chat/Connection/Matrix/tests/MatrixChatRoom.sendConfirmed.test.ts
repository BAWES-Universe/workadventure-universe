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
    return {
        selectedRoomStore: writable(undefined),
        selectedChatMessageToReply: writable(null),
    };
});
vi.mock("../MatrixChatMessage", () => ({ MatrixChatMessage: class {} }));

import { get } from "svelte/store";
import { EventStatus, RoomEvent } from "matrix-js-sdk";
import type { ChatMessage } from "../../ChatConnection";
import { selectedChatMessageToReply } from "../../../Stores/ChatStore";
import { MatrixChatRoom } from "../MatrixChatRoom";

function roomSending(sendMessage = vi.fn(() => Promise.resolve({ event_id: "$sent" }))) {
    const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
    const echoes = new Set<(event: unknown) => void>();
    let made = 0;
    Object.assign(room, {
        cardTapTransactions: new Map<string, string>(),
        matrixRoom: {
            client: { sendMessage, makeTxnId: () => (made++ === 0 ? "m1.7" : `m1.${7 + made}`) },
            roomId: "!brick:chat.example.com",
            getPendingEvents: () => [],
            on: (name: string, listener: (event: unknown) => void) => {
                if (name === RoomEvent.LocalEchoUpdated) echoes.add(listener);
            },
            off: (name: string, listener: (event: unknown) => void) => {
                if (name === RoomEvent.LocalEchoUpdated) echoes.delete(listener);
            },
        },
    });
    /** The SDK's word that a local copy was made or changed */
    const echo = (event: unknown) => {
        for (const listener of [...echoes]) listener(event);
    };
    return { room, sendMessage, echo, echoes };
}

describe("a message the chat server confirms (what was written while a Brick's chat was made)", () => {
    it("is sent as plain words, even when a reply was picked in another chat, and leaves that reply target alone", async () => {
        const other = { id: "$other" } as unknown as ChatMessage;
        selectedChatMessageToReply.set(other);
        const { room, sendMessage } = roomSending();
        await room.sendMessageConfirmed("brief at 8?");
        expect(sendMessage).toHaveBeenCalledTimes(1);
        expect(sendMessage).toHaveBeenCalledWith(
            "!brick:chat.example.com",
            {
                body: "brief at 8?",
                msgtype: "m.text",
                formatted_body: "brief at 8?",
            },
            "m1.7"
        );
        // The reply the person picked in the other chat is still picked there
        expect(get(selectedChatMessageToReply)).toBe(other);
        selectedChatMessageToReply.set(null);
    });

    it("tells the caller when the chat server did not take it", async () => {
        const { room } = roomSending(vi.fn(() => Promise.reject(new Error("offline"))));
        await expect(room.sendMessageConfirmed("hi")).rejects.toThrow("offline");
    });

    it("counts as sent when the server's copy came back by sync before the request failed", async () => {
        const echoed = { getTxnId: () => "m1.7", status: null };
        const holder: { echo?: (event: unknown) => void } = {};
        const { room, echo, echoes } = roomSending(
            vi.fn(() => {
                holder.echo?.(echoed);
                return Promise.reject(new Error("timeout"));
            })
        );
        holder.echo = echo;
        await expect(room.sendMessageConfirmed("brief at 8?")).resolves.toBeUndefined();
        expect(echoes.size).toBe(0);
        // the same for a copy the server says is sent
        const sentCopy = { getTxnId: () => "m1.7", status: EventStatus.SENT };
        const second = roomSending(
            vi.fn(() => {
                second.echo(sentCopy);
                return Promise.reject(new Error("timeout"));
            })
        );
        await expect(second.room.sendMessageConfirmed("again")).resolves.toBeUndefined();
    });

    it("is still a failure when the only copy seen is another message's or one that never went", async () => {
        const other = { getTxnId: () => "m9.9", status: null };
        const unsent = { getTxnId: () => "m1.7", status: EventStatus.NOT_SENT };
        const holder: { echo?: (event: unknown) => void } = {};
        const { room, echo } = roomSending(
            vi.fn(() => {
                holder.echo?.(other);
                holder.echo?.(unsent);
                return Promise.reject(new Error("offline"));
            })
        );
        holder.echo = echo;
        await expect(room.sendMessageConfirmed("hi")).rejects.toThrow("offline");
    });

    it("tries a tap that got no answer again as the SAME transaction (the server makes no second event), and a new tap as a new one", async () => {
        const sendMessage = vi
            .fn()
            .mockRejectedValueOnce(new Error("answer lost"))
            .mockResolvedValue({ event_id: "$sent" });
        const { room } = roomSending(sendMessage);
        const pick = { event: "$words", card: 1, item: 0 };
        await expect(room.sendMessageConfirmed("I prefer the first", pick)).rejects.toThrow("answer lost");
        await room.sendMessageConfirmed("I prefer the first", pick);
        expect(sendMessage.mock.calls[0][2]).toBe("m1.7");
        expect(sendMessage.mock.calls[1][2]).toBe("m1.7");
        // it went: the same pick later is a new send, and another pick never shares it
        await room.sendMessageConfirmed("I prefer the first", pick);
        expect(sendMessage.mock.calls[2][2]).not.toBe("m1.7");
        await expect(
            room.sendMessageConfirmed("I prefer the second", { event: "$words", card: 1, item: 1 })
        ).resolves.toBeUndefined();
        expect(sendMessage.mock.calls[3][2]).not.toBe(sendMessage.mock.calls[2][2]);
    });
});
