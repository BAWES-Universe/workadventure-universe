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
import { heldBrickWords, startBrickHello } from "../../../Bricks/BrickFirstOpen";

function roomSending(sendMessage = vi.fn(() => Promise.resolve({ event_id: "$sent" }))) {
    const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
    const echoes = new Set<(event: unknown) => void>();
    let made = 0;
    Object.assign(room, {
        type: "direct",
        refusedSends: new Map(),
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

    it("waits for a Brick's saved first words, so a link sent to its chat can never reach the room first", async () => {
        const { room, sendMessage } = roomSending();
        let release: (status: "saved") => void = () => undefined;
        const opening = startBrickHello(
            room,
            "@me:chat",
            "brick",
            () =>
                new Promise<"saved">((resolve) => {
                    release = resolve;
                })
        );
        const sending = room.sendMessageConfirmed("https://example.com/a/1");
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        expect(sendMessage).not.toHaveBeenCalled();
        release("saved");
        await opening;
        await sending;
        expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it("shows the words while they wait for the Brick's first words, and asks before the tab is closed", async () => {
        const { room, sendMessage } = roomSending();
        let release: (status: "saved") => void = () => undefined;
        const opening = startBrickHello(
            room,
            "@me:chat",
            "brick",
            () =>
                new Promise<"saved">((resolve) => {
                    release = resolve;
                })
        );
        const closing = () => {
            const event = new Event("beforeunload", { cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
        };
        const words = () => get(heldBrickWords(room)).map((line) => line.words);
        expect(closing()).toBe(false);
        room.sendMessage("typed");
        const tapped = room.sendMessageConfirmed("tapped");
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        expect(words()).toEqual(["typed", "tapped"]);
        expect(closing()).toBe(true);
        release("saved");
        await opening;
        await tapped;
        expect(words()).toEqual([]);
        expect(closing()).toBe(false);
        expect((sendMessage.mock.calls as unknown as [string, { body: string }][]).map((call) => call[1].body)).toEqual(
            ["typed", "tapped"]
        );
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
});
