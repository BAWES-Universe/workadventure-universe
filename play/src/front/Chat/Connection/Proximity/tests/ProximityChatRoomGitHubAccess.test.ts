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
const CARD = {
    repo: "BAWES-Universe/universe-ux",
    account: "BAWES-Universe",
    accountType: "Organization",
    case: "not_let_in",
    yours: false,
    partly: true,
};
const github = (sender: SpaceUserExtended, card: unknown, revision = 1, botId = BOT_ID) => ({
    sender,
    spaceName: "bubble",
    botAsk: {
        botId,
        botName: "Nora",
        kind: "github",
        id: `github-${botId}`,
        revision,
        body: JSON.stringify(card),
    },
});

describe("ProximityChatRoom GitHub card (permission card, 7 Dec 2026)", () => {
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

    const cards = () => [...room.messages].filter((message) => (message as ProximityChatMessage).githubAccess);
    const emit = (event: ReturnType<typeof github>) => fake.emit("botAsk", event as unknown as PublicEvent);

    it("shows the bot's card, with nothing to reply to or react on", () => {
        emit(github(nora, CARD));
        const [shown] = cards();
        expect(shown.githubAccess).toEqual({ botId: BOT_ID, botName: "Nora", ...CARD });
        expect(get(shown.canReply)).toBe(false);
        expect(get(shown.canReact)).toBe(false);
    });

    it("keeps one card per bot: a newer one takes the last one's place, an older one arriving late is ignored", () => {
        emit(github(nora, CARD, 1));
        emit(github(nora, { ...CARD, case: "read_only" }, 3));
        emit(github(nora, { ...CARD, case: "key_refused" }, 2));
        expect(cards().map((message) => message.githubAccess?.case)).toEqual(["read_only"]);
    });

    it("draws nothing for a card that is not one (another account, a made-up case)", () => {
        emit(github(nora, { ...CARD, account: "someone-else" }));
        emit(github(nora, { ...CARD, case: "delete_everything" }));
        emit(github(nora, { ...CARD, repo: "../../etc" }));
        expect(cards()).toEqual([]);
    });

    it("takes no card from someone who is not that bot", () => {
        const person = {
            spaceUserId: "room_3",
            name: "Sam",
            uuid: "person-1",
            tags: [],
        } as unknown as SpaceUserExtended;
        emit(github(person, CARD));
        emit(github(nora, CARD, 1, "another-bot"));
        expect(cards()).toEqual([]);
    });

    it("drops the card when the bubble ends, so a later bubble never shows it or carries it on (CodeRabbit on db226c08)", async () => {
        emit(github(nora, CARD));
        expect(cards()).toHaveLength(1);
        await room.leaveSpace("bubble");
        expect(cards()).toEqual([]);
        // The next bubble starts without it, and takes the bot's next card as new (not as an older revision of the dropped one)
        await room.joinSpace("bubble", [], true);
        expect(cards()).toEqual([]);
        emit(github(nora, CARD, 1));
        expect(cards()).toHaveLength(1);
    });

    it("drops the card when a new bubble is joined after the last one ended without leaving through the chat", async () => {
        emit(github(nora, CARD));
        fake.space.destroyed = true;
        fake = createFakeSpace();
        await room.joinSpace("bubble", [], true);
        expect(cards()).toEqual([]);
    });

    it("marks the Stop button's line, so the bot stops by the mark and never by the words (#2346)", async () => {
        await room.sendBotStop("Stop", "reply-a");
        room.sendMessage("Stop");
        const ids = vi
            .mocked(fake.space.emitPublicMessage)
            .mock.calls.map(([sent]) => (sent as unknown as { spaceMessage: { id: string } }).spaceMessage.id);
        // The mark names the reply, so only the bot writing that one stops
        expect(ids[0].startsWith("universe-stop-reply-a~")).toBe(true);
        // Typed by hand it is an ordinary line, judged as before
        expect(ids[1].startsWith("universe-stop-")).toBe(false);
        // The others can't share the marked id, so a reaction on it would show only here: it takes none
        const sent = [...room.messages].filter((message) => message.isMyMessage).slice(-2);
        expect(sent.map((message) => get(message.canReact))).toEqual([false, true]);
    });

    it("sends a card's words only while a bubble is joined: with none they are refused, never shown as said", async () => {
        await expect(room.sendMessageTracked("Carry on")).resolves.toBeUndefined();
        expect(fake.space.emitPublicMessage).toHaveBeenCalledTimes(1);
        const before = [...room.messages].length;
        await room.leaveSpace("bubble");
        const afterLeave = [...room.messages].length;
        await expect(room.sendMessageTracked("Carry on")).rejects.toThrow();
        expect(fake.space.emitPublicMessage).toHaveBeenCalledTimes(1);
        // Nothing added for words nobody got
        expect([...room.messages].length).toBe(afterLeave);
        expect(afterLeave).toBeGreaterThanOrEqual(before);
    });

    it("does not hand the card over to the next map's chat", () => {
        emit(github(nora, CARD));
        expect(cards()).toHaveLength(1);
        room.stashHistoryForNextScene();
        const spaceRegistry = {
            joinSpace: () => Promise.resolve(fake.space as unknown as SpaceInterface),
            leaveSpace: () => Promise.resolve(),
        } as unknown as SpaceRegistryInterface;
        const next = new ProximityChatRoom(
            "room_2",
            spaceRegistry,
            { newChatMessageWritingStatusStream: new Subject() },
            { getPlayers: () => new Map() } as unknown as RemotePlayersRepository,
            { playBubbleInSound: vi.fn(), playBubbleOutSound: vi.fn() },
            () => undefined
        );
        try {
            expect([...next.messages].filter((message) => (message as ProximityChatMessage).githubAccess)).toEqual([]);
        } finally {
            next.destroy();
        }
    });
});
