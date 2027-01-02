import { Subject } from "rxjs";
import { get, readable, writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProximityChatRoom, type ProximityChatMessage } from "../ProximityChatRoom";
import { forgetBotFeelings } from "../../../Bots/BotMood";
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
            getCurrentGameScene: () => ({ playSound: () => undefined, connection: { getUserId: () => 7 } }),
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
    const publicEvents = new Map<string, Subject<PublicEvent>>();
    const eventSubject = (name: string) => {
        let subject = publicEvents.get(name);
        if (!subject) {
            subject = new Subject<PublicEvent>();
            publicEvents.set(name, subject);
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
const user = (spaceUserId: string, name: string, uuid: string, tags: string[]) =>
    ({
        spaceUserId,
        name,
        uuid,
        tags,
        pictureStore: readable(undefined),
        reactiveUser: { availabilityStatus: readable(0) },
    } as unknown as SpaceUserExtended);
const brick = user("room_9", "Brick", `bot-${BOT_ID}`, ["bot"]);
const sara = user("room_3", "Sara", "u-sara", []);

describe("ProximityChatRoom Stop and words kept, next to a Brick (#315)", () => {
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
        fake.space.usersStore.set(
            new Map([
                ["room_9", brick],
                ["room_3", sara],
            ])
        );
    });

    afterEach(() => {
        room.destroy();
        forgetBotFeelings();
    });

    const emit = (sender: string, spaceStreamMessage: Record<string, unknown>) =>
        fake.emit("spaceStreamMessage", {
            sender,
            spaceStreamMessage: { token: "", isFinal: false, isError: false, reset: false, ...spaceStreamMessage },
        } as unknown as PublicEvent);
    const writing = (sender: string, writingId: string, writingFor?: number) =>
        emit(sender, { responseId: `bot-writing-${writingId}`, writingId, writingFor });
    // The lines a bot streamed: the chat has lines of its own too (who joined)
    const messages = () => ([...room.messages] as ProximityChatMessage[]).filter((message) => message.voiceReply);

    it("offers Stop only while a Brick writes to this person", () => {
        writing("room_9", "r1", 8);
        expect(get(room.replyToStop)).toBeUndefined();
        writing("room_9", "r2", 7);
        expect(get(room.replyToStop)).toBe("r2");
        writing("room_9", "r2");
        expect(get(room.replyToStop)).toBeUndefined();
        expect(messages()).toEqual([]);
    });

    it("follows the Brick's newest reply, and ignores the end of an older one", () => {
        writing("room_9", "r1", 7);
        writing("room_9", "r2", 7);
        writing("room_9", "r1");
        expect(get(room.replyToStop)).toBe("r2");
    });

    it("takes no writing signal from a person", () => {
        writing("room_3", "r1", 7);
        expect(get(room.replyToStop)).toBeUndefined();
    });

    it("drops Stop when the Brick walks away or you leave", async () => {
        writing("room_9", "r1", 7);
        fake.space.observeUserLeft.next(brick);
        expect(get(room.replyToStop)).toBeUndefined();
        writing("room_9", "r2", 7);
        await room.leaveSpace("bubble", true);
        expect(get(room.replyToStop)).toBeUndefined();
    });

    it("keeps the words shown and marks the reply Stopped", () => {
        emit("room_9", { responseId: "s1", token: "Start with lentil soup, then" });
        emit("room_9", {
            responseId: "s1",
            isFinal: true,
            finalContent: "Start with lentil soup, then",
            stopped: true,
        });
        const [reply] = messages();
        expect(reply.stopped).toBe(true);
        expect(get(reply.content).body).toBe("Start with lentil soup, then");
    });

    it("keeps them when the stop says nothing about the words", () => {
        emit("room_9", { responseId: "s1", token: "Start with" });
        emit("room_9", { responseId: "s1", isFinal: true, stopped: true });
        expect(get(messages()[0].content).body).toBe("Start with");
        expect(messages()[0].stopped).toBe(true);
    });

    it("draws nothing for a reply stopped before its first word", () => {
        emit("room_9", { responseId: "s1", isFinal: true, stopped: true });
        expect(messages()).toEqual([]);
    });

    it("leaves a reply that simply ends unmarked", () => {
        emit("room_9", { responseId: "s1", token: "Done" });
        emit("room_9", { responseId: "s1", isFinal: true, finalContent: "Done." });
        expect(messages()[0].stopped).toBeUndefined();
    });
});
