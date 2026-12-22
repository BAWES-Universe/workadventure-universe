import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MatrixEvent, Room } from "matrix-js-sdk";

/** The room's history, oldest first, and what the fake timeline window did with it. */
const timeline = vi.hoisted(() => ({
    events: [] as unknown[],
    /** How many of the newest events the window holds once loaded (what the first sync gave). */
    initial: 8,
    paginateCalls: [] as number[],
    running: 0,
    maxRunning: 0,
    loadError: undefined as Error | undefined,
    /** How long the window takes to load (a read from the saved copy or the server). */
    loadDelayMs: 0,
    paginateError: undefined as { onCall: number; error: Error } | undefined,
    /** The handlers the room registered on the sdk room, by event name. */
    handlers: new Map<string, (...args: unknown[]) => void>(),
}));

vi.mock("matrix-js-sdk", async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    class FakeTimelineWindow {
        private start = 0;
        private end = 0;
        async load(): Promise<void> {
            if (timeline.loadError) throw timeline.loadError;
            if (timeline.loadDelayMs > 0) {
                await new Promise<void>((resolve) => {
                    setTimeout(resolve, timeline.loadDelayMs);
                });
            }
            this.end = timeline.events.length;
            this.start = Math.max(0, this.end - timeline.initial);
        }
        canPaginate(): boolean {
            return this.start > 0;
        }
        async paginate(_direction: unknown, size: number): Promise<boolean> {
            timeline.paginateCalls.push(size);
            const call = timeline.paginateCalls.length;
            timeline.running++;
            timeline.maxRunning = Math.max(timeline.maxRunning, timeline.running);
            // A request to the server.
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 5);
            });
            timeline.running--;
            if (timeline.paginateError?.onCall === call) throw timeline.paginateError.error;
            const count = Math.min(size, this.start);
            this.start -= count;
            return count > 0;
        }
        unpaginate(delta: number): void {
            this.end -= delta;
        }
        getEvents(): unknown[] {
            return timeline.events.slice(this.start, this.end);
        }
    }
    return { ...actual, TimelineWindow: FakeTimelineWindow };
});

/** Whether a chat room is on screen, and the chat panel's switch to it. */
const chatPanel = vi.hoisted(() => ({ roomVisible: true, switchToChat: vi.fn() }));
vi.mock("../../../Stores/ChatStore", async () => {
    const { writable } = await import("svelte/store");
    return {
        isAChatRoomIsVisible: () => chatPanel.roomVisible,
        navChat: { ...writable("chat"), switchToChat: chatPanel.switchToChat },
        selectedChatMessageToReply: writable(null),
        botsChatIds: writable([]),
    };
});
vi.mock("../../../Stores/SelectRoomStore", async () => {
    const { writable } = await import("svelte/store");
    return { selectedRoomStore: writable(undefined) };
});
/** The game's chat sound, for the room's own way of telling about a message. */
const ringing = vi.hoisted(() => ({
    playSound: vi.fn((_sound: string) => true),
    chatSoundPlayed: vi.fn(),
}));
vi.mock("../../../../Phaser/Game/GameManager", () => ({
    gameManager: {
        getCurrentGameScene: () => ({ playSound: ringing.playSound }),
        tryGetCurrentGameScene: () => ({ playSound: ringing.playSound }),
    },
}));
vi.mock("../../../../Connection/LocalUserStore", () => ({ localUserStore: { getChatSounds: () => true } }));
vi.mock("../../../../Notification/MessageNotification", () => ({ MessageNotification: class {} }));
vi.mock("../../../../Notification/NotificationManager", () => ({
    notificationManager: { createNotification: vi.fn() },
}));
vi.mock("../../../../Notification/ChatSound", () => ({ chatSoundPlayed: ringing.chatSoundPlayed }));
vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(),
    changingMatrixAvatarStore: () => ({ subscribe: () => () => {} }),
}));
vi.mock("../MatrixSecurity", () => ({
    matrixSecurity: { restoreRoomsMessages: () => Promise.resolve() },
}));
vi.mock("../MatrixChatRoomMember", () => ({ MatrixChatRoomMember: class {} }));
vi.mock("../MatrixChatMessage", () => ({
    MatrixChatMessage: class {
        readonly id: string;
        constructor(event: { getId: () => string }) {
            this.id = event.getId();
        }
        destroy = vi.fn();
    },
}));
vi.mock("../MatrixChatMessageReaction", () => ({ MatrixChatMessageReaction: class {} }));

import { get } from "svelte/store";
import { selectedRoomStore } from "../../../Stores/SelectRoomStore";
import { MatrixChatRoom } from "../MatrixChatRoom";
import { beforeMap } from "../../../FirstConversation/link";

let nextId = 0;
/** A message from the other person, `ageMs` old when it reaches this device. */
function message(ageMs?: number): MatrixEvent {
    const id = `$m${++nextId}`;
    return {
        getId: () => id,
        getType: () => "m.room.message",
        getSender: () => "@you:matrix.test",
        getAge: () => ageMs,
        status: null,
        isEncrypted: () => false,
        getRelation: () => undefined,
        getContent: () => ({ body: id }),
    } as unknown as MatrixEvent;
}

function fakeRoom(): Room {
    return {
        roomId: "!dm:matrix.test",
        name: "DM",
        myUserId: "@me:matrix.test",
        client: {
            getAccountData: () => undefined,
            getUserId: () => "@me:matrix.test",
            getSafeUserId: () => "@me:matrix.test",
        },
        getUnreadNotificationCount: () => 0,
        getMyMembership: () => "join",
        getDMInviter: () => "@you:matrix.test",
        getMembers: () => [],
        getLiveTimeline: () => ({ getTimelineSet: () => ({}) }),
        hasEncryptionStateEvent: () => false,
        isSpaceRoom: () => false,
        getMxcAvatarUrl: () => undefined,
        getAvatarFallbackMember: () => undefined,
        getPendingEvents: () => [],
        on: (name: string, handler: (...args: unknown[]) => void) => timeline.handlers.set(name, handler),
        off: () => {},
    } as unknown as Room;
}

/** What the sdk emits for an event of the live timeline (`liveEvent`), or one added at the start of it. */
function emitTimeline(event: MatrixEvent, options: { live?: boolean; toStart?: boolean } = {}) {
    timeline.handlers.get("Room.timeline")?.(
        event,
        { getUnreadNotificationCount: () => 0 },
        options.toStart ?? false,
        false,
        {
            liveEvent: options.live ?? true,
        }
    );
}
function emitTimelineReset() {
    timeline.handlers.get("Room.timelineReset")?.();
}

const ids = (room: MatrixChatRoom): string[] => [...room.messages].map((m) => m.id);
const shortWait = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, 5);
    });
const settle = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, 40);
    });

describe("MatrixChatRoom catching up after a reload or a sleeping tab", () => {
    let notify: ReturnType<typeof vi.fn>;
    /** Builds the room with the first `loaded` events of the history in its first window (the saved copy). */
    async function roomWithSavedCopy(history: MatrixEvent[], loaded: number) {
        timeline.events = history.slice(0, loaded);
        const room = new MatrixChatRoom(fakeRoom(), notify as never);
        await settle();
        return room;
    }

    beforeEach(() => {
        nextId = 0;
        timeline.events = [];
        timeline.initial = 8;
        timeline.paginateCalls = [];
        timeline.running = 0;
        timeline.maxRunning = 0;
        timeline.loadError = undefined;
        timeline.loadDelayMs = 0;
        timeline.paginateError = undefined;
        timeline.handlers.clear();
        notify = vi.fn();
        chatPanel.roomVisible = true;
        chatPanel.switchToChat.mockClear();
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    it("adds a message that arrives minutes after it was sent, without a sound", async () => {
        const saved = [message(), message()];
        const room = await roomWithSavedCopy(saved, 2);

        const missed = message(5 * 60_000);
        emitTimeline(missed);
        await settle();

        expect(ids(room)).toEqual([...saved.map((m) => m.getId()), missed.getId()]);
        expect(notify).not.toHaveBeenCalled();
    });

    it("keeps catch-up messages in the order they came", async () => {
        const saved = [message()];
        const room = await roomWithSavedCopy(saved, 1);

        const first = message(90_000);
        const second = message(60_000);
        emitTimeline(first);
        emitTimeline(second);
        await settle();

        expect(ids(room)).toEqual([saved[0].getId(), first.getId(), second.getId()]);
    });

    it("still plays the sound for a message that arrives now", async () => {
        const room = await roomWithSavedCopy([message()], 1);

        const fresh = message(300);
        emitTimeline(fresh);
        await settle();

        expect(ids(room)).toContain(fresh.getId());
        expect(notify).toHaveBeenCalledTimes(1);
    });

    it("tells about a bot's answer but not its steps line (#1646)", async () => {
        await roomWithSavedCopy([message()], 1);
        const fromBot = (id: string, content: Record<string, unknown>) =>
            ({
                ...message(300),
                getId: () => id,
                getSender: () => "@bot_music:matrix.test",
                getContent: () => content,
            } as unknown as MatrixEvent);
        const steps = {
            v: 1,
            state: "working",
            line: "Using Generate music",
            startedAt: 1,
            steps: [{ doing: "Using Generate music", done: "Used Generate music", state: "running", again: false }],
        };

        emitTimeline(
            fromBot("$steps", { msgtype: "m.notice", body: "Using Generate music…", "universe.steps": steps })
        );
        await settle();
        expect(notify).not.toHaveBeenCalled();

        emitTimeline(fromBot("$answer", { msgtype: "m.text", body: "Here is your song" }));
        await settle();
        expect(notify).toHaveBeenCalledTimes(1);
    });

    it("does not open the chat on a bot's steps line, only on its answer", async () => {
        chatPanel.roomVisible = false;
        selectedRoomStore.set(undefined);
        const room = await roomWithSavedCopy([message()], 1);
        const fromBot = (id: string, content: Record<string, unknown>) =>
            ({
                ...message(300),
                getId: () => id,
                getSender: () => "@bot_music:matrix.test",
                getContent: () => content,
            } as unknown as MatrixEvent);
        const steps = {
            v: 1,
            state: "working",
            line: "Using Generate music",
            startedAt: 1,
            steps: [{ doing: "Using Generate music", done: "Used Generate music", state: "running", again: false }],
        };

        emitTimeline(
            fromBot("$steps", { msgtype: "m.notice", body: "Using Generate music…", "universe.steps": steps })
        );
        await settle();
        expect(get(selectedRoomStore)).toBeUndefined();
        expect(chatPanel.switchToChat).not.toHaveBeenCalled();

        emitTimeline(fromBot("$answer", { msgtype: "m.text", body: "Here is your song" }));
        await settle();
        expect(get(selectedRoomStore)).toBe(room);
        expect(chatPanel.switchToChat).toHaveBeenCalledTimes(1);
    });

    it("selects no chat under the conversation screen that comes before the map", async () => {
        const room = await roomWithSavedCopy([message()], 1);
        selectedRoomStore.set(undefined);
        chatPanel.roomVisible = false;
        beforeMap.set({ contact: { kind: "room", id: "!other:matrix.test" }, go: vi.fn() });
        try {
            emitTimeline(message(300));
            await settle();
            expect(room.messages.length).toBe(2);
            expect(get(selectedRoomStore)).toBeUndefined();
            expect(chatPanel.switchToChat).not.toHaveBeenCalled();
        } finally {
            beforeMap.set(undefined);
            chatPanel.roomVisible = true;
        }
    });

    it("plays the chat sound for each new message, and notes it for the notification that follows (#1493)", async () => {
        ringing.playSound.mockClear();
        ringing.chatSoundPlayed.mockClear();
        timeline.events = [message()];
        new MatrixChatRoom(fakeRoom());
        await settle();

        emitTimeline(message(300));
        emitTimeline(message(300));
        await settle();

        expect(ringing.playSound.mock.calls).toEqual([["new-message"], ["new-message"]]);
        expect(ringing.chatSoundPlayed.mock.calls).toEqual([["!dm:matrix.test"], ["!dm:matrix.test"]]);
    });

    it("notes no sound when the status keeps the chat sound quiet", async () => {
        ringing.playSound.mockClear().mockReturnValueOnce(false);
        ringing.chatSoundPlayed.mockClear();
        timeline.events = [message()];
        new MatrixChatRoom(fakeRoom());
        await settle();

        emitTimeline(message(300));
        await settle();

        expect(ringing.playSound).toHaveBeenCalledWith("new-message");
        expect(ringing.chatSoundPlayed).not.toHaveBeenCalled();
    });

    it("does not add a catch-up message the list already has, or replace it", async () => {
        const saved = [message(), message()];
        const room = await roomWithSavedCopy(saved, 2);
        const alreadyThere = [...room.messages][1];

        // The same event, delivered again as catch-up.
        const again = message(120_000);
        (again as unknown as { getId: () => string }).getId = () => saved[1].getId()!;
        emitTimeline(again);
        await settle();

        expect(ids(room)).toEqual(saved.map((m) => m.getId()));
        expect([...room.messages][1]).toBe(alreadyThere);
    });

    it("waits for the first load before adding a catch-up message, so the order holds", async () => {
        const history = [message(), message(), message(120_000)];
        timeline.events = history;
        timeline.initial = 3;
        const room = new MatrixChatRoom(fakeRoom(), notify as never);

        // Arrives while the first load is still going: it is already in the window, and must not be doubled.
        emitTimeline(history[2]);
        await settle();

        expect(ids(room)).toEqual(history.map((m) => m.getId()));
    });

    it("ignores events that are not at the live end", async () => {
        const room = await roomWithSavedCopy([message()], 1);

        emitTimeline(message(120_000), { toStart: true });
        emitTimeline(message(120_000), { live: false });
        await settle();

        expect(ids(room)).toHaveLength(1);
    });

    describe("a gap in the history", () => {
        it("builds the list again from the new end and pages the earlier messages in", async () => {
            const all = Array.from({ length: 60 }, () => message());
            // The saved copy holds the first 8; then a long time passes and the sync starts a new timeline.
            const room = await roomWithSavedCopy(all, 8);
            expect(ids(room)).toHaveLength(8);

            timeline.events = all;
            timeline.initial = 8;
            timeline.paginateCalls = [];
            emitTimelineReset();
            await settle();
            await settle();

            // The newest 8 messages and the page loaded behind them: nothing missing at the end, in order.
            const shown = ids(room);
            expect(shown[shown.length - 1]).toBe(all[59].getId());
            expect(shown).toEqual(all.slice(60 - shown.length).map((m) => m.getId()));
            expect(shown.length).toBeGreaterThanOrEqual(20);
            expect(new Set(shown).size).toBe(shown.length);
        });

        it("keeps the messages the person had when the list cannot be built again", async () => {
            const all = Array.from({ length: 3 }, () => message());
            const room = await roomWithSavedCopy(all, 3);
            const before = ids(room);
            expect(before).toHaveLength(3);

            timeline.loadError = new Error("offline");
            emitTimelineReset();
            await settle();

            expect(ids(room)).toEqual(before);
        });

        it("keeps the order when a message arrives while the list is being built again", async () => {
            const all = Array.from({ length: 3 }, () => message());
            const room = await roomWithSavedCopy(all, 1);

            // The sync skipped a stretch: the new window will hold A, B and then the live message C.
            const [a, b, c] = [message(), message(), message(400)];
            timeline.events = [a, b];
            timeline.loadDelayMs = 30;
            emitTimelineReset();
            await shortWait();
            // C arrives live while the window is still loading, and is part of the window when it has loaded.
            timeline.events = [a, b, c];
            emitTimeline(c);
            await settle();
            await settle();

            expect(ids(room)).toEqual([a, b, c].map((m) => m.getId()));
        });

        it("adds a catch-up message that arrives while the list is being built again once, in order", async () => {
            const room = await roomWithSavedCopy([message()], 1);

            const [a, b, c] = [message(), message(), message(120_000)];
            timeline.events = [a, b];
            timeline.loadDelayMs = 30;
            emitTimelineReset();
            await shortWait();
            timeline.events = [a, b, c];
            emitTimeline(c);
            await settle();
            await settle();

            expect(ids(room)).toEqual([a, b, c].map((m) => m.getId()));
        });

        it("rings once for a live message that arrives while the list is being built again", async () => {
            const room = await roomWithSavedCopy([message()], 1);

            const [a, c] = [message(), message(400)];
            timeline.events = [a];
            timeline.loadDelayMs = 30;
            emitTimelineReset();
            await shortWait();
            timeline.events = [a, c];
            emitTimeline(c);
            await settle();
            await settle();

            expect(ids(room)).toEqual([a, c].map((m) => m.getId()));
            expect(notify).toHaveBeenCalledTimes(1);
        });

        it("brings back as much history as the person had loaded", async () => {
            const all = Array.from({ length: 100 }, () => message());
            const room = await roomWithSavedCopy(all, 100);
            await room.loadMorePreviousMessages();
            await room.loadMorePreviousMessages();
            const before = ids(room).length;
            expect(before).toBeGreaterThan(60);

            emitTimelineReset();
            await settle();
            await settle();
            await settle();

            const shown = ids(room);
            expect(shown.length).toBeGreaterThanOrEqual(before);
            expect(shown).toEqual(all.slice(100 - shown.length).map((m) => m.getId()));
        });

        it("waits for the first load when the gap is found while it is still going", async () => {
            const all = Array.from({ length: 12 }, () => message());
            timeline.events = all;
            const room = new MatrixChatRoom(fakeRoom(), notify as never);

            emitTimelineReset();
            await settle();
            await settle();

            expect(ids(room)).toEqual(all.map((m) => m.getId()));
        });
    });
});
