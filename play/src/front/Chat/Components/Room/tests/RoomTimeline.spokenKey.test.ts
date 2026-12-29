import { beforeAll, describe, expect, it, vi } from "vitest";
import { Subject } from "rxjs";
import { get, writable } from "svelte/store";
import type { SpaceInterface, SpaceUserExtended } from "../../../../Space/SpaceInterface";
import type { SpaceRegistryInterface } from "../../../../Space/SpaceRegistry/SpaceRegistryInterface";
import type { RemotePlayersRepository } from "../../../../Phaser/Game/RemotePlayersRepository";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        MATRIX_ADMIN_USER: "admin",
        MATRIX_DOMAIN: "domain",
    };
});
// The tests run Svelte's server build, where onMount does nothing: the client build draws the timeline
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../Services/DraftMessageService", () => ({
    draftMessageService: {
        loadDraft: () => Promise.resolve(undefined),
        getDraft: () => Promise.resolve(undefined),
        saveDraft: vi.fn(),
        deleteDraft: vi.fn(),
    },
}));
vi.mock("../../../../Phaser/Game/GameManager", () => ({
    gameManager: {
        getCurrentGameScene: () => ({
            playSound: () => undefined,
            room: { isChatEnabled: true },
            userProviderMerger: new Promise(() => {
                // never settles: the users of the map do not matter here
            }),
        }),
        chatConnection: {},
        getPlayerName: () => "Khalid",
    },
}));
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.mock("../../../../Rules/StatusRules/statusChangerFunctions", () => ({}));
vi.mock("../../../../Phaser/Game/UI/UIWebsiteManager", () => ({ uiWebsiteManager: {} }));
// A sign-in card is never used here, and the Bricks page it can open pulls in the native peer-to-peer module
vi.mock("../../../../external-modules/bots/index", () => ({ openBotPage: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixMedia", () => ({ holdMatrixMedia: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixChatUser", () => ({ chatUserFactory: () => undefined }));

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

import { ProximityChatRoom } from "../../../Connection/Proximity/ProximityChatRoom";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { userIsConnected } from "../../../../Stores/MenuStore";
import RoomTimeline from "../RoomTimeline.svelte";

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
const hears = (state: string, text: string) => ({
    sender: nora,
    spaceName: "bubble",
    botVoiceDraft: { botId: BOT_ID, botName: "Nora", turnId: "1-1", state, text, reason: "" },
});

const KEY_WORDS = "my key is AIzaSyD4x9kQ2mT7vB1nC8pL5wR3jH6gF0aE2uY";

describe("a spoken line with a key in it, on the screen", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
        // jsdom has no scrolling
        Element.prototype.scroll = () => undefined;
    });

    it("reaches the message box without the key, unsent, under the warning, also when it came before the chat was on screen", async () => {
        const fake = createFakeSpace();
        const room = new ProximityChatRoom(
            "room_1",
            {
                joinSpace: () => Promise.resolve(fake.space as unknown as SpaceInterface),
                leaveSpace: () => Promise.resolve(),
            } as unknown as SpaceRegistryInterface,
            { newChatMessageWritingStatusStream: new Subject() },
            { getPlayers: () => new Map() } as unknown as RemotePlayersRepository,
            { playBubbleInSound: vi.fn(), playBubbleOutSound: vi.fn() },
            () => undefined
        );
        await room.joinSpace("bubble", [], true);
        fake.space.usersStore.set(
            new Map([[nora.spaceUserId, { ...nora, pictureStore: writable(undefined) } as SpaceUserExtended]])
        );

        fake.emit("botVoiceDraft", hears("final", KEY_WORDS) as unknown as PublicEvent);
        expect(get(room.spokenWordsHeld)).toEqual([KEY_WORDS]);

        const target = document.createElement("div");
        document.body.appendChild(target);
        const view = new RoomTimeline({ target, props: { room } });

        await vi.waitFor(() => expect(target.querySelector('[data-testid="keyPasteStrip"]')).not.toBeNull());
        const box = target.querySelector('[contenteditable="true"]')?.textContent;
        expect(box).toBe("my key is");
        expect(get(room.spokenWordsHeld)).toEqual([]);
        expect(fake.space.emitPublicMessage.mock.calls.filter(([event]) => event.$case === "spaceMessage")).toEqual([]);
        view.$destroy();
        room.destroy();
    });

    it("takes a pasted key out of the box at once, and holds a typed one until it is cleared", async () => {
        const fake = createFakeSpace();
        const room = new ProximityChatRoom(
            "room_2",
            {
                joinSpace: () => Promise.resolve(fake.space as unknown as SpaceInterface),
                leaveSpace: () => Promise.resolve(),
            } as unknown as SpaceRegistryInterface,
            { newChatMessageWritingStatusStream: new Subject() },
            { getPlayers: () => new Map() } as unknown as RemotePlayersRepository,
            { playBubbleInSound: vi.fn(), playBubbleOutSound: vi.fn() },
            () => undefined
        );
        await room.joinSpace("bubble", [], true);
        fake.space.usersStore.set(
            new Map([[nora.spaceUserId, { ...nora, pictureStore: writable(undefined) } as SpaceUserExtended]])
        );
        userIsConnected.set(true);
        const target = document.createElement("div");
        document.body.appendChild(target);
        const view = new RoomTimeline({ target, props: { room } });
        await vi.waitFor(() => expect(target.querySelector('[contenteditable="true"]')).not.toBeNull());
        const box = target.querySelector<HTMLDivElement>('[contenteditable="true"]');
        if (!box) throw new Error("no message box");
        const strip = () => target.querySelector('[data-testid="keyPasteStrip"]');
        const button = (name: string) => target.querySelector<HTMLButtonElement>(`[data-testid="${name}"]`);

        const range = document.createRange();
        range.selectNodeContents(box);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        const paste = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(paste, "clipboardData", { value: { files: [], getData: () => KEY_WORDS } });
        box.dispatchEvent(paste);

        await vi.waitFor(() => expect(strip()).not.toBeNull());
        expect(box.textContent).toBe("my key is");
        expect(strip()?.textContent).toContain("It's out of your message, and it was not sent.");
        expect(button("keyPasteSafeForm")).not.toBeNull();
        expect(button("keyPasteClear")).toBeNull();

        box.innerHTML = KEY_WORDS;
        box.dispatchEvent(new Event("input", { bubbles: true }));
        await vi.waitFor(() => expect(button("keyPasteClear")).not.toBeNull());
        expect(strip()?.textContent).toContain("This message was not sent. Add it on the safe form instead.");
        expect(box.textContent).toBe(KEY_WORDS);

        userIsConnected.set(false);
        await vi.waitFor(() => expect(button("keyPasteSafeForm")).toBeNull());
        expect(strip()?.textContent).not.toContain("safe form");
        view.$destroy();
        room.destroy();
    });

    it("leaves words put into a box as they are where no Brick reads them, and still cuts words held for their key", async () => {
        const fake = createFakeSpace();
        const room = new ProximityChatRoom(
            "room_3",
            {
                joinSpace: () => Promise.resolve(fake.space as unknown as SpaceInterface),
                leaveSpace: () => Promise.resolve(),
            } as unknown as SpaceRegistryInterface,
            { newChatMessageWritingStatusStream: new Subject() },
            { getPlayers: () => new Map() } as unknown as RemotePlayersRepository,
            { playBubbleInSound: vi.fn(), playBubbleOutSound: vi.fn() },
            () => undefined
        );
        await room.joinSpace("bubble", [], true);
        const target = document.createElement("div");
        document.body.appendChild(target);
        const view = new RoomTimeline({ target, props: { room } });
        await vi.waitFor(() => expect(target.querySelector('[contenteditable="true"]')).not.toBeNull());
        const box = () => target.querySelector('[contenteditable="true"]')?.textContent;

        room.voiceWordsForComposer.next(KEY_WORDS);
        await vi.waitFor(() => expect(box()).toBe(KEY_WORDS));
        expect(target.querySelector('[data-testid="keyPasteStrip"]')).toBeNull();

        // The Brick that heard them has left by the time they reach the box
        room.spokenWordsHeld.set([KEY_WORDS]);
        await vi.waitFor(() => expect(target.querySelector('[data-testid="keyPasteStrip"]')).not.toBeNull());
        expect(box()?.match(/AIza/g)).toHaveLength(1);
        view.$destroy();
        room.destroy();
    });
});
