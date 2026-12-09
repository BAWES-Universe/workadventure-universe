import { describe, expect, it, vi } from "vitest";
import type { Room } from "matrix-js-sdk";

vi.mock("matrix-js-sdk", async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    class FakeTimelineWindow {
        load(): Promise<void> {
            return Promise.resolve();
        }
        canPaginate(): boolean {
            return false;
        }
        getEvents(): unknown[] {
            return [];
        }
    }
    return { ...actual, TimelineWindow: FakeTimelineWindow };
});

vi.mock("../../../Stores/ChatStore", async () => {
    const { writable } = await import("svelte/store");
    return {
        isAChatRoomIsVisible: () => false,
        navChat: { switchToChat: () => undefined },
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
vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(),
    changingMatrixAvatarStore: () => ({ subscribe: () => () => {} }),
}));
vi.mock("../MatrixSecurity", () => ({
    matrixSecurity: { restoreRoomsMessages: () => Promise.resolve() },
}));
vi.mock("../MatrixChatRoomMember", async () => {
    const { writable } = await import("svelte/store");
    return {
        MatrixChatRoomMember: class {
            id: string;
            name: unknown;
            membership: unknown;
            pictureStore = writable(undefined);
            isTypingInformation = writable(null);
            stoppedTyping() {}
            constructor(member: { userId: string; name: string; membership: string }) {
                this.id = member.userId;
                this.name = writable(member.name);
                this.membership = writable(member.membership);
            }
        },
    };
});
vi.mock("../MatrixChatMessage", () => ({ MatrixChatMessage: class {} }));
vi.mock("../MatrixChatMessageReaction", () => ({ MatrixChatMessageReaction: class {} }));

import { get } from "svelte/store";
import { MatrixChatRoom } from "../MatrixChatRoom";
import { selectedChatMessageToReply } from "../../../Stores/ChatStore";

const ME = "@me:matrix.test";
const SARA = "@sara:matrix.test";
const OMAR = "@omar:matrix.test";
const BOT = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";

describe("@ mentions in a group chat", () => {
    const sent: unknown[] = [];
    let highlights = 0;
    const members = [
        { userId: ME, name: "Me", membership: "join" },
        { userId: SARA, name: "Sara", membership: "join" },
        { userId: OMAR, name: "Omar", membership: "invite" },
        { userId: BOT, name: "Salma", membership: "join" },
    ];

    function build(notify = vi.fn()): MatrixChatRoom {
        const room = {
            roomId: "!group:matrix.test",
            name: "Team",
            myUserId: ME,
            client: {
                getAccountData: () => undefined,
                getRoom: () => null,
                getUserId: () => ME,
                getSafeUserId: () => ME,
                sendReadReceipt: () => Promise.resolve({}),
                sendMessage: (_roomId: string, content: unknown) => {
                    sent.push(content);
                    return Promise.resolve({});
                },
            },
            getUnreadNotificationCount: (type?: string) => (type === "highlight" ? highlights : 0),
            setUnreadNotificationCount: () => undefined,
            getMyMembership: () => "join",
            getJoinedMemberCount: () => 3,
            getDMInviter: () => undefined,
            getMembers: () => members.map((member) => ({ ...member, getDMInviter: () => undefined })),
            getLiveTimeline: () => ({ getTimelineSet: () => ({}) }),
            hasEncryptionStateEvent: () => false,
            isSpaceRoom: () => false,
            getMxcAvatarUrl: () => undefined,
            getAvatarFallbackMember: () => undefined,
            getPendingEvents: () => [],
            getLastLiveEvent: () => undefined,
            on: () => {},
            off: () => {},
        } as unknown as Room;
        return new MatrixChatRoom(room, notify as never);
    }

    const event = (sender: string, content: Record<string, unknown>) =>
        ({
            getId: () => `$${Math.random()}`,
            getSender: () => sender,
            getContent: () => content,
            getType: () => "m.room.message",
        } as never);

    it("lists the people who have joined, not this person, not a bot, not someone only invited", () => {
        highlights = 0;
        const room = build();
        expect(get(room.mentionables).map((candidate) => [candidate.id, candidate.name, candidate.isBot])).toEqual([
            [SARA, "Sara", false],
        ]);
    });

    it("sends the people picked in the event's own list, with a pill each", () => {
        const room = build();
        sent.length = 0;
        room.sendMentioning("hi @Sara", [{ id: SARA, name: "Sara" }]);
        const content = sent[0] as Record<string, unknown>;
        expect(content["m.mentions"]).toEqual({ user_ids: [SARA] });
        expect(content.formatted_body).toContain("https://matrix.to/#/");
        expect(content.body).toBe("hi @Sara");
    });

    it("also tells the person replied to", () => {
        const room = build();
        sent.length = 0;
        selectedChatMessageToReply.set({ id: "$reply", sender: { chatId: OMAR } } as never);
        room.sendMentioning("on it @Sara", [{ id: SARA, name: "Sara" }]);
        expect((sent[0] as Record<string, unknown>)["m.mentions"]).toEqual({ user_ids: [SARA, OMAR] });
        selectedChatMessageToReply.set(null);
    });

    it("starts from the server's count of unread mentions", () => {
        highlights = 2;
        const room = build();
        expect(get(room.unreadMentions)).toBe(2);
        highlights = 0;
    });

    it("counts a mention that arrives while the chat is closed, and clears it when read", () => {
        const room = build();
        (room as unknown as { handleNewMessage: (e: unknown) => void }).handleNewMessage(
            event(SARA, { body: "@Me look", "m.mentions": { user_ids: [ME] } })
        );
        expect(get(room.unreadMentions)).toBe(1);
        room.setTimelineAsRead();
        expect(get(room.unreadMentions)).toBe(0);
    });

    it("does not count a message that mentions someone else", () => {
        const room = build();
        (room as unknown as { handleNewMessage: (e: unknown) => void }).handleNewMessage(
            event(SARA, { body: "@Omar look", "m.mentions": { user_ids: [OMAR] } })
        );
        expect(get(room.unreadMentions)).toBe(0);
    });

    it("tells of a mention even when the chat is muted, and of nothing else", () => {
        const notify = vi.fn();
        const room = build(notify);
        room.areNotificationsMuted.set(true);
        const handle = (room as unknown as { handleNewMessage: (e: unknown) => void }).handleNewMessage.bind(room);
        handle(event(SARA, { body: "chatter" }));
        expect(notify).not.toHaveBeenCalled();
        handle(event(SARA, { body: "@Me look", "m.mentions": { user_ids: [ME] } }));
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify.mock.calls[0][1]).toBe(true);
    });
});
