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

import { EventStatus, MatrixEventEvent, RoomEvent } from "matrix-js-sdk";
import { MapStore } from "@workadventure/store-utils";
import { MatrixChatRoom } from "../MatrixChatRoom";

/** A local copy of a message the chat server did not take: it waits, not sent, for the chat's own Retry. */
class PendingEvent {
    status: EventStatus | null = EventStatus.NOT_SENT;
    private readonly listeners = new Set<(event: PendingEvent, status: EventStatus | null) => void>();
    constructor(private readonly txnId: string) {}
    getTxnId(): string {
        return this.txnId;
    }
    getId(): string {
        return `~!brick:chat.example.com:${this.txnId}`;
    }
    on(name: string, listener: (event: PendingEvent, status: EventStatus | null) => void): void {
        if (name === MatrixEventEvent.Status) this.listeners.add(listener);
    }
    off(name: string, listener: (event: PendingEvent, status: EventStatus | null) => void): void {
        if (name === MatrixEventEvent.Status) this.listeners.delete(listener);
    }
    setStatus(status: EventStatus | null): void {
        this.status = status;
        for (const listener of [...this.listeners]) listener(this, status);
    }
    get listening(): number {
        return this.listeners.size;
    }
}

function roomSending(sendMessage: (...args: unknown[]) => Promise<unknown>) {
    const pending: PendingEvent[] = [];
    const echoes = new Set<(event: unknown) => void>();
    const client = {
        makeTxnId: vi.fn(() => "m1.1"),
        sendMessage: vi.fn((...args: unknown[]) => sendMessage(...args)),
    };
    const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
    const notSentEvents = new MapStore<string, unknown>();
    Object.assign(room, {
        matrixRoom: {
            client,
            roomId: "!brick:chat.example.com",
            getPendingEvents: () => pending,
            on: (name: string, listener: (event: unknown) => void) => {
                if (name === RoomEvent.LocalEchoUpdated) echoes.add(listener);
            },
            off: (name: string, listener: (event: unknown) => void) => {
                if (name === RoomEvent.LocalEchoUpdated) echoes.delete(listener);
            },
        },
        notSentEvents,
    });
    /** The SDK's word that a local copy was made or changed */
    const echo = (event: unknown) => {
        for (const listener of [...echoes]) listener(event);
    };
    return { room, client, pending, echo, echoes, notSentEvents };
}

describe("words sent from a Brick's card", () => {
    it("are sent once, as plain words with their own transaction, and answered when the chat server has them", async () => {
        const { room, client } = roomSending(() => Promise.resolve({ event_id: "$sent" }));
        const notSent = vi.fn();
        await room.sendMessageTracked("Guide, it's in now. Please carry on.", notSent);
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        expect(client.sendMessage).toHaveBeenCalledWith(
            "!brick:chat.example.com",
            {
                body: "Guide, it's in now. Please carry on.",
                msgtype: "m.text",
                formatted_body: "Guide, it's in now. Please carry on.",
            },
            "m1.1"
        );
        expect(notSent).not.toHaveBeenCalled();
    });

    it("that the chat server refused wait on the chat's own Retry, with no second copy, and are answered once it sends them", async () => {
        const event = new PendingEvent("m1.1");
        const { room, client, pending } = roomSending(() => {
            pending.push(event);
            return Promise.reject(new Error("offline"));
        });
        const notSent = vi.fn();
        let done = false;
        const sending = room.sendMessageTracked("carry on", notSent).then(() => (done = true));
        await vi.waitFor(() => expect(notSent).toHaveBeenCalledTimes(1));
        expect(done).toBe(false);
        // The chat's Retry sends the same local copy
        event.setStatus(EventStatus.SENDING);
        await Promise.resolve();
        expect(done).toBe(false);
        event.setStatus(EventStatus.SENT);
        await sending;
        expect(done).toBe(true);
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        expect(event.listening).toBe(0);
    });

    it("count as sent when the server's copy replaces the local one", async () => {
        const event = new PendingEvent("m1.1");
        const { room, pending } = roomSending(() => {
            pending.push(event);
            return Promise.reject(new Error("offline"));
        });
        const sending = room.sendMessageTracked("carry on");
        await vi.waitFor(() => expect(event.listening).toBe(1));
        event.setStatus(null);
        await expect(sending).resolves.toBeUndefined();
    });

    it("that a failed retry dropped are told as not sent", async () => {
        const event = new PendingEvent("m1.1");
        const { room, pending } = roomSending(() => {
            pending.push(event);
            return Promise.reject(new Error("offline"));
        });
        const sending = room.sendMessageTracked("carry on");
        await vi.waitFor(() => expect(event.listening).toBe(1));
        event.setStatus(EventStatus.CANCELLED);
        await expect(sending).rejects.toThrow("offline");
        expect(event.listening).toBe(0);
    });

    it("that the chat server took before the request failed (its copy came back by sync) count as sent, with no Retry", async () => {
        const event = new PendingEvent("m1.1");
        const { room, echo, echoes } = roomSending(() => {
            // The local copy is made, then the server's copy replaces it (out of the pending list), then the request fails
            echo(event);
            event.setStatus(null);
            return Promise.reject(new Error("connection reset"));
        });
        const notSent = vi.fn();
        await expect(room.sendMessageTracked("carry on", notSent)).resolves.toBeUndefined();
        expect(notSent).not.toHaveBeenCalled();
        expect(echoes.size).toBe(0);
    });

    it("that wait on the chat's own Retry are handed to it (Refresh Chat can send them), and taken back once they went", async () => {
        const event = new PendingEvent("m1.1");
        const { room, pending, notSentEvents } = roomSending(() => {
            pending.push(event);
            return Promise.reject(new Error("offline"));
        });
        const sending = room.sendMessageTracked("carry on");
        await vi.waitFor(() => expect(event.listening).toBe(1));
        expect(notSentEvents.get(event.getId())).toBe(event);
        event.setStatus(EventStatus.SENT);
        await sending;
        expect(notSentEvents.size).toBe(0);
    });

    it("that left nothing waiting (another chat's message, or none) are told as not sent at once", async () => {
        const { room, pending } = roomSending(() => {
            pending.push(new PendingEvent("m9.9"));
            return Promise.reject(new Error("refused"));
        });
        const notSent = vi.fn();
        await expect(room.sendMessageTracked("carry on", notSent)).rejects.toThrow("refused");
        expect(notSent).not.toHaveBeenCalled();
    });
});
