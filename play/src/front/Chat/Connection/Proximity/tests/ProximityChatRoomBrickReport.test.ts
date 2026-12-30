import { Subject } from "rxjs";
import { get, writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProximityChatRoom, type ProximityChatMessage } from "../ProximityChatRoom";
import type { SpaceInterface, SpaceUserExtended } from "../../../../Space/SpaceInterface";
import type { SpaceRegistryInterface } from "../../../../Space/SpaceRegistry/SpaceRegistryInterface";
import type { RemotePlayersRepository } from "../../../../Phaser/Game/RemotePlayersRepository";

// The front reads its configuration from window.env at import time.
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

vi.mock("../../../../Phaser/Game/GameManager", () => {
    return {
        gameManager: {
            getCurrentGameScene: () => ({ playSound: () => undefined }),
        },
    };
});

vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => {
    return {
        CharacterLayerManager: {
            wokaBase64(): Promise<string> {
                return Promise.resolve("");
            },
        },
    };
});

vi.mock("../../../../Api/IframeListener", () => {
    return {
        iframeListener: {
            newChatMessageWritingStatusStream: { subscribe: () => ({ unsubscribe: () => undefined }) },
            startListeningToStreamInBubbleStream: { subscribe: () => ({ unsubscribe: () => undefined }) },
            stopListeningToStreamInBubbleStream: { subscribe: () => ({ unsubscribe: () => undefined }) },
            sendLeaveProximityMeetingEvent: () => undefined,
            sendUserInputChat: () => undefined,
        },
    };
});

vi.mock("../../../../WebRtc/AudioStream/ScriptingOutputAudioStreamManager", () => {
    return {
        ScriptingOutputAudioStreamManager: class {
            close(): void {}
        },
    };
});

vi.mock("../../../../WebRtc/AudioStream/ScriptingInputAudioStreamManager", () => {
    return {
        ScriptingInputAudioStreamManager: class {
            close(): void {}
        },
    };
});

type PublicEvent = { sender: string } & Record<string, unknown>;

function createFakeSpace() {
    const events = new Map<string, Subject<PublicEvent>>();
    const eventSubject = (name: string) => {
        let subject = events.get(name);
        if (!subject) {
            subject = new Subject<PublicEvent>();
            events.set(name, subject);
        }
        return subject;
    };
    const space = {
        destroyed: false,
        usersStore: writable(new Map<string, SpaceUserExtended>()),
        observeUserJoined: new Subject<SpaceUserExtended>(),
        observeUserLeft: new Subject<SpaceUserExtended>(),
        onLeaveSpace: new Subject<void>(),
        observePublicEvent: (name: string) => eventSubject(name).asObservable(),
        observePrivateEvent: (name: string) => eventSubject(name).asObservable(),
        emitPublicMessage: vi.fn(),
        getName: () => "bubble",
    };
    const emit = (name: string, event: PublicEvent) => eventSubject(name).next(event);
    return { space, emit };
}

const BOT_ID = "0b7c1d2e-1111-4222-8333-944455556666";
const nora = {
    spaceUserId: "room_9",
    name: "Nora",
    uuid: `bot-${BOT_ID}`,
    tags: ["bot"],
} as unknown as SpaceUserExtended;
const REPORT = {
    id: "note-1",
    key: "key-1234567890abcdef",
    kind: "problem",
    area: "pages",
    title: "Failed: Pages",
    failure: "failed",
    retried: false,
    sentAt: 1798614000000,
};
const report = (sender: SpaceUserExtended, body: unknown, id = "reply-1", botId = BOT_ID) => ({
    sender,
    spaceName: "bubble",
    botAsk: { botId, botName: "Nora", kind: "report", id, revision: 0, body: JSON.stringify(body) },
});

describe("ProximityChatRoom: a note to the Universe team sent from nearby chat (30 Dec 2026)", () => {
    let room: ProximityChatRoom;
    let fake: ReturnType<typeof createFakeSpace>;

    beforeEach(async () => {
        fake = createFakeSpace();
        const spaceRegistry = {
            joinSpace: () => Promise.resolve(fake.space as unknown as SpaceInterface),
            leaveSpace: () => Promise.resolve(),
        } as unknown as SpaceRegistryInterface;
        room = new ProximityChatRoom(
            "room_1",
            spaceRegistry,
            { newChatMessageWritingStatusStream: new Subject() },
            { getPlayers: () => new Map() } as unknown as RemotePlayersRepository,
            { playBubbleInSound: vi.fn(), playBubbleOutSound: vi.fn() },
            () => undefined
        );
        await room.joinSpace("bubble", [], true);
    });

    afterEach(() => room.destroy());

    const lines = () => [...room.messages].filter((message) => (message as ProximityChatMessage).reportLine);
    const emit = (event: ReturnType<typeof report>) => fake.emit("botAsk", event as unknown as PublicEvent);

    it("adds the line for this person, with nothing to reply to, react on or forward, and nothing unread", () => {
        emit(report(nora, { "universe.brick_reports": [REPORT] }));
        const [line] = lines() as ProximityChatMessage[];
        expect(line.reportLine).toEqual({
            reports: [expect.objectContaining({ id: "note-1", key: REPORT.key, title: "Failed: Pages" })],
            unconfirmed: false,
        });
        expect(get(line.content).body).toBe("");
        expect(get(line.canReply)).toBe(false);
        expect(get(line.canReact)).toBe(false);
        expect(line.forwardable).toBe(false);
        expect(get(room.unreadNotificationCount)).toBe(0);
    });

    it("says a note may not have gone when that is all the Brick knows", () => {
        emit(report(nora, { "universe.brick_report_unconfirmed": true }));
        expect((lines() as ProximityChatMessage[]).map((line) => line.reportLine)).toEqual([
            { reports: [], unconfirmed: true },
        ]);
    });

    it("draws it once, and nothing for a message that says neither", () => {
        emit(report(nora, { "universe.brick_reports": [REPORT] }));
        emit(report(nora, { "universe.brick_reports": [REPORT] }));
        emit(report(nora, { "universe.brick_reports": [] }, "reply-2"));
        emit(report(nora, "not a note", "reply-3"));
        expect(lines()).toHaveLength(1);
    });

    it("takes none from someone who is not that bot", () => {
        const person = { spaceUserId: "room_3", name: "Sam", uuid: "person-1", tags: [] };
        emit(report(person as unknown as SpaceUserExtended, { "universe.brick_reports": [REPORT] }));
        emit(report(nora, { "universe.brick_reports": [REPORT] }, "reply-1", "another-bot"));
        expect(lines()).toEqual([]);
    });
});
