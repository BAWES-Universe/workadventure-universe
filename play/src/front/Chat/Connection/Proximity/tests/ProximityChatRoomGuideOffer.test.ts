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

const nora = {
    spaceUserId: "room_9",
    name: "Nora",
    uuid: "bot-nora",
    tags: ["bot"],
    reactiveUser: {},
} as unknown as SpaceUserExtended;
const sara = {
    spaceUserId: "room_3",
    name: "Sara",
    uuid: "u-sara",
    tags: [],
    reactiveUser: {},
} as unknown as SpaceUserExtended;
const said = (sender: SpaceUserExtended, id: string) => ({
    sender: sender.spaceUserId,
    spaceMessage: {
        message: "Nora can take you now.",
        characterTextures: [],
        id,
        guideOffer: { offerId: "offer", guideUserId: 7, guideName: "Nora" },
    },
});

describe("ProximityChatRoom: the offer of another guide (game #2406)", () => {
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
                [nora.spaceUserId, nora],
                [sara.spaceUserId, sara],
            ])
        );
    });

    afterEach(() => room.destroy());

    const offerOf = (id: string) => (room.messages.get(id) as ProximityChatMessage | undefined)?.guideOffer;

    it("is shown under a Brick's words and nobody else's", () => {
        fake.emit("spaceMessage", said(nora, "from-a-brick"));
        fake.emit("spaceMessage", said(sara, "from-a-person"));

        expect(offerOf("from-a-brick")).toMatchObject({ offerId: "offer", guideUserId: 7, guideName: "Nora" });
        expect(get(room.messages).find((message) => message.id === "from-a-person")).toBeDefined();
        expect(offerOf("from-a-person")).toBeUndefined();
    });

    it("comes on its own after the words, and is no message to be told about", () => {
        fake.emit("spaceMessage", said(nora, "words-of-the-brick"));
        const unread = () => [...get(room.unreadBySession).values()].reduce((total, count) => total + count, 0);
        const afterWords = unread();
        expect(afterWords).toBeGreaterThan(0);
        const card = said(nora, "card-on-its-own");
        fake.emit("spaceMessage", { ...card, spaceMessage: { ...card.spaceMessage, message: "" } });

        expect(offerOf("card-on-its-own")).toBeDefined();
        expect(unread()).toBe(afterWords);
    });
});
