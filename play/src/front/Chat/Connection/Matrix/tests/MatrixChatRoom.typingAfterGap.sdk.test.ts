import { afterEach, describe, expect, it, vi } from "vitest";
import { get, readable } from "svelte/store";
import { createClient, MatrixEvent, PendingEventOrdering, Room } from "matrix-js-sdk";
import type { MatrixClient } from "matrix-js-sdk";
import { MatrixChatRoomMember } from "../MatrixChatRoomMember";
import { MatrixChatRoom } from "../MatrixChatRoom";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = { MATRIX_DOMAIN: "chat.test" };
});
vi.mock("../../../Stores/ChatStore", async () => {
    const { writable } = await import("svelte/store");
    return {
        isAChatRoomIsVisible: () => true,
        navChat: writable("chat"),
        selectedChatMessageToReply: writable(null),
        botsChatIds: writable([]),
    };
});
vi.mock("../../../Stores/SelectRoomStore", async () => {
    const { writable } = await import("svelte/store");
    return { selectedRoomStore: writable(undefined) };
});
vi.mock("../../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../../Connection/LocalUserStore", () => ({ localUserStore: {} }));
vi.mock("../../../../Notification/MessageNotification", () => ({ MessageNotification: class {} }));
vi.mock("../../../../Notification/NotificationManager", () => ({ notificationManager: {} }));
vi.mock("../MatrixSecurity", () => ({
    matrixSecurity: { restoreRoomsMessages: () => Promise.resolve() },
}));
vi.mock("../MatrixChatUser", () => ({ chatUserFactory: () => undefined }));
vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: () => ({ url: Promise.resolve(undefined), release: () => {} }),
    changingMatrixAvatarStore: () => readable(undefined),
}));

const ME = "@me:chat.test";
const BOT = "@bot_0b7c1d2e-1111-4222-8333-944455556666:chat.test";

function join(room: Room, ...userIds: string[]): void {
    room.currentState.setStateEvents(
        userIds.map(
            (userId) =>
                new MatrixEvent({
                    type: "m.room.member",
                    room_id: room.roomId,
                    sender: userId,
                    state_key: userId,
                    event_id: `$${userId}`,
                    content: { membership: "join" },
                })
        )
    );
}

// The SDK's own room: which member objects it keeps across a gap is what is tested here.
function roomWith(...userIds: string[]): { room: Room; client: MatrixClient } {
    const client = createClient({ baseUrl: "http://chat.test", userId: ME });
    const room = new Room("!dm:chat.test", client, ME, {
        timelineSupport: true,
        pendingEventOrdering: PendingEventOrdering.Detached,
    });
    join(room, ...userIds);
    return { room, client };
}

const roomWithBot = () => roomWith(ME, BOT);

const typing = (...userIds: string[]) => [new MatrixEvent({ type: "m.typing", content: { user_ids: userIds } })];

/** What a "limited" sync does: more happened than it carries, so the SDK starts a new timeline. */
const gap = (room: Room) => room.resetLiveTimeline("back", "since");

describe("typing after a gap in the sync", () => {
    let member: MatrixChatRoomMember | undefined;
    afterEach(() => member?.destroy());

    function botIn(room: Room, client: MatrixClient): MatrixChatRoomMember {
        const roomMember = room.getMember(BOT);
        if (!roomMember) throw new Error("no bot in the room");
        return new MatrixChatRoomMember(roomMember, client);
    }

    function follow(room: Room, followed: MatrixChatRoomMember): void {
        const current = room.getMember(BOT);
        if (current) followed.follow(current);
    }

    it("the SDK replaces the member objects", () => {
        const { room } = roomWithBot();
        const before = room.getMember(BOT);
        gap(room);
        expect(room.getMember(BOT)).not.toBe(before);
    });

    it("shows the dots for typing that starts after the gap", () => {
        const { room, client } = roomWithBot();
        member = botIn(room, client);
        gap(room);
        follow(room, member);
        room.addEphemeralEvents(typing(BOT));
        expect(get(member.isTypingInformation)).toMatchObject({ id: BOT });
    });

    it("keeps dots that were on, and hides them on the stop that comes after", () => {
        const { room, client } = roomWithBot();
        member = botIn(room, client);
        room.addEphemeralEvents(typing(BOT));
        gap(room);
        follow(room, member);
        expect(get(member.isTypingInformation)).toMatchObject({ id: BOT });
        room.addEphemeralEvents(typing());
        expect(get(member.isTypingInformation)).toBeNull();
    });

    it("shows the dots of one already typing when it is built", () => {
        const { room, client } = roomWithBot();
        room.addEphemeralEvents(typing(BOT));
        member = botIn(room, client);
        expect(get(member.isTypingInformation)).toMatchObject({ id: BOT });
    });
});

describe("who the chat says is typing", () => {
    let chat: MatrixChatRoom | undefined;
    let stop: (() => void) | undefined;
    afterEach(() => {
        stop?.();
        chat?.destroy();
    });

    function open(room: Room): () => string[] {
        chat = new MatrixChatRoom(room);
        let ids: string[] = [];
        stop = chat.typingMembers.subscribe((members) => (ids = members.map((member) => member.id)));
        return () => ids;
    }

    it("still hears the bot after a gap in the sync", () => {
        const { room } = roomWithBot();
        const typingNow = open(room);
        gap(room);
        room.addEphemeralEvents(typing(BOT));
        expect(typingNow()).toEqual([BOT]);
        room.addEphemeralEvents(typing());
        expect(typingNow()).toEqual([]);
    });

    it("hears a bot that joins after the chat was built", () => {
        const { room } = roomWith(ME);
        const typingNow = open(room);
        join(room, BOT);
        room.addEphemeralEvents(typing(BOT));
        expect(typingNow()).toEqual([BOT]);
    });
});
