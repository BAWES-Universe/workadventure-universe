import { Subject } from "rxjs";
import { readable, writable } from "svelte/store";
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

const openChat = vi.hoisted(() => vi.fn());
vi.mock("../../../openChat", () => ({ openChat }));
const readsAbove = vi.hoisted(() => vi.fn(() => true));
vi.mock("../../../Bots/BrickCaption", () => ({ readsAboveBrick: readsAbove }));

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
const nora = user("room_9", "Nora", `bot-${BOT_ID}`, ["bot"]);
const sara = user("room_3", "Sara", "u-sara", []);
const reply = (responseId: string, extra: Record<string, unknown>) => ({
    sender: "room_9",
    spaceStreamMessage: { responseId, token: "Hello", isFinal: false, isError: false, reset: false, ...extra },
});
const speaking = (responseId: string, on: boolean, said?: string) =>
    reply(responseId, { token: "", isFinal: true, speaking: on, said });

describe("ProximityChatRoom: a Brick's words above it", () => {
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
            { getPlayers: () => new Map([[9, {}]]) } as unknown as RemotePlayersRepository,
            { playBubbleInSound: vi.fn(), playBubbleOutSound: vi.fn() },
            () => undefined
        );
        await room.joinSpace("bubble", [], true);
        fake.space.usersStore.set(
            new Map([
                ["room_9", nora],
                ["room_3", sara],
            ])
        );
        openChat.mockClear();
        readsAbove.mockReturnValue(true);
    });

    afterEach(() => room.destroy());

    const emit = (event: ReturnType<typeof reply>) => fake.emit("spaceStreamMessage", event as unknown as PublicEvent);

    it("opens the chat for a Brick that is not set to it, as before", () => {
        emit(reply("r1", {}));
        expect(openChat).toHaveBeenCalledWith("bubble");
        expect(readsAbove).not.toHaveBeenCalled();
    });

    it("opens the chat for someone who does not hear the Brick", () => {
        readsAbove.mockReturnValue(false);
        emit(reply("r1", { wordsAbove: true }));
        expect(openChat).toHaveBeenCalledWith("bubble");
    });

    it("leaves the chat closed while the words are said above the Brick, and keeps every word in it", () => {
        emit(reply("r1", { wordsAbove: true }));
        emit(reply("r1", { wordsAbove: true, isFinal: true, finalContent: "Hello there." }));
        emit(speaking("r1", true, "Hello there."));
        emit(speaking("r1", false));
        expect(openChat).not.toHaveBeenCalled();
        expect([...room.messages].filter((message) => (message as ProximityChatMessage).voiceReply)).toHaveLength(1);
        expect(readsAbove).toHaveBeenCalledWith("room_9", "bubble", true);
    });

    it("opens the chat after all for a reply that is not said", () => {
        emit(reply("r1", { wordsAbove: true }));
        // Another sender cannot speak for it
        fake.emit("spaceStreamMessage", { ...speaking("r1", false), sender: "room_3" } as unknown as PublicEvent);
        expect(openChat).not.toHaveBeenCalled();
        emit(speaking("r1", false));
        expect(openChat).toHaveBeenCalledTimes(1);
    });

    it("opens the chat for a reply that ends in an error", () => {
        emit(reply("r1", { wordsAbove: true }));
        emit(reply("r1", { isError: true, errorMessage: "Sorry" }));
        expect(openChat).toHaveBeenCalledWith("bubble");
    });
});
