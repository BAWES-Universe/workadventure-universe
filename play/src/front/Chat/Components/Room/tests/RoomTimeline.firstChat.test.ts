import { beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { SearchableArrayStore } from "@workadventure/store-utils";
import type * as BotStatusStoreModule from "../../../Bots/BotStatusStore";
import type * as BotApiServiceModule from "../../../../external-modules/bots/services/BotApiService";
import type * as MyBricksStoreModule from "../../../Bricks/MyBricksStore";
import type * as DirectPartnerStoreModule from "../DirectChat/DirectPartnerStore";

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
            room: { isChatEnabled: true },
            userProviderMerger: new Promise(() => {
                // never settles: the users of the map do not matter here
            }),
        }),
        chatConnection: {},
        getPlayerName: () => "Layla",
    },
}));
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.mock("../../../../Rules/StatusRules/statusChangerFunctions", () => ({}));
vi.mock("../../../../Phaser/Game/UI/UIWebsiteManager", () => ({ uiWebsiteManager: {} }));
vi.mock("../DirectChat/DirectPartnerStore", async (importOriginal) => {
    const { writable: store } = await import("svelte/store");
    return {
        ...(await importOriginal<typeof DirectPartnerStoreModule>()),
        directPartnerStore: () =>
            store({
                chatId: "@bot_0b7c1d2e-1111-4222-8333-944455556666:domain",
                user: undefined,
                uuid: undefined,
                place: { kind: "offline" },
                actions: { walkTo: false, locate: false },
                isBot: true,
                isBlocked: false,
                isGameBlocked: false,
            }),
    };
});
vi.mock("../../../Bricks/MyBricksStore", async (importOriginal) => {
    const { readable } = await import("svelte/store");
    const brick = {
        id: "brick-1",
        name: "Brick",
        description: null,
        isDefault: true,
        enabled: true,
        characterTextureId: "brick-orange",
        createdAt: "",
        hello: null,
    };
    return {
        ...(await importOriginal<typeof MyBricksStoreModule>()),
        myBricksByChatId: readable(new Map([["@bot_0b7c1d2e-1111-4222-8333-944455556666:domain", brick]])),
        myBricksStore: readable([brick]),

        loadMyBricks: () => Promise.resolve(),
        loadMyBricksAfterPending: () => Promise.resolve(true),
    };
});
// A sign-in card is never used here, and the Bricks page it can open pulls in the native peer-to-peer module
vi.mock("../../../../external-modules/bots/index", () => ({ openBotPage: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixMedia", () => ({
    holdMatrixMedia: vi.fn((_client: unknown, mxc: string | undefined) => ({
        url: Promise.resolve(`blob:${mxc}`),
        release: vi.fn(),
    })),
}));
vi.mock("../../../Connection/Matrix/MatrixChatUser", () => ({ chatUserFactory: () => undefined }));
// The Brick's own status is the one thing a test moves: it comes online while the chat is open
// What Orbit offers the first chat, and what the game keeps as suggested
const offered = vi.hoisted(() => ({
    answer: { apps: [] as unknown[] },
    keep: (_brickId: string, _keys: string[]) => Promise.resolve(),
}));
vi.mock("../../../Bots/BotStatusStore", async (importOriginal) => {
    const { writable: store } = await import("svelte/store");
    const real = await importOriginal<typeof BotStatusStoreModule>();
    const status = store<string | undefined>("unready");
    return {
        ...real,
        botStatusCache: Object.assign(Object.create(real.botStatusCache), {
            store: () => status,
            learn: () => undefined,
        }),
        brickStatusForTest: status,
    };
});
vi.mock("../../../../external-modules/bots/services/BotApiService", async (importOriginal) => {
    const real = await importOriginal<typeof BotApiServiceModule>();
    // No Orbit here: no App is offered, and no status is read
    Object.assign(real.botApiService, {
        getBrickAppOffers: () => Promise.resolve(offered.answer),
        keepFirstChatApps: (brickId: string, keys: string[]) => offered.keep(brickId, keys),
        getDmStatus: () => Promise.resolve({}),
    });
    return real;
});

import * as BotStatusStore from "../../../Bots/BotStatusStore";
import { MatrixChatRoom } from "../../../Connection/Matrix/MatrixChatRoom";
import type { MatrixChatMessage } from "../../../Connection/Matrix/MatrixChatMessage";
import { closeBrickCard, startersCardKey } from "../../../Bricks/ClosedBrickCards";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import RoomTimeline from "../RoomTimeline.svelte";

const ME = "@me:matrix.test";
const BOT = "@bot_0b7c1d2e-1111-4222-8333-944455556666:domain";
const status = (BotStatusStore as unknown as { brickStatusForTest: ReturnType<typeof writable<string | undefined>> })
    .brickStatusForTest;

const matrixRoom = {
    client: { getUserId: () => ME, getSafeUserId: () => ME, getUser: () => null },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
} as unknown as Room;

function emptyBrickChat(id: string): MatrixChatRoom {
    const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
    Object.assign(room, {
        matrixRoom,
        id,
        name: writable("Brick"),
        type: "direct",
        isEncrypted: writable(false),
        isLoadingMessages: writable(false),
        pictureStore: writable(undefined),
        hasPermissionTo: () => writable(false),
        pinnedMessageIds: writable([]),
        typingMembers: writable([]),
        sessions: writable([]),
        currentSessionId: writable(undefined),
        isChatUploadEnabled: writable(false),
        takeUnsentDraft: () => undefined,
        setTimelineAsRead: () => undefined,
        currentRoomMember: writable({ permissionLevel: writable(0) }),
        messages: new SearchableArrayStore<string, MatrixChatMessage>((item) => item.id),
        notSentMessages: writable([]),
        members: writable([{ id: BOT, membership: writable("join") }]),
        areNotificationsMuted: writable(true),
        noteBubbles: new Map(),
        noteTranscripts: new Map(),
        inMemoryEventsContent: new Map(),
        addEventContentInMemory: () => undefined,
    });
    return room;
}

const app = (key: string, name: string) => ({
    key,
    name,
    kind: "listed",
    connected: false,
    connectionId: null,
    usable: false,
});

function textEvent(id: string, sender: string) {
    const content = { msgtype: "m.text", body: "Morning" };
    return {
        getId: () => id,
        getDate: () => new Date(1000),
        localTimestamp: 5,
        getSender: () => sender,
        getType: () => "m.room.message",
        getContent: () => content,
        getOriginalContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        replyEventId: undefined,
        on: () => {},
        off: () => {},
    } as unknown as MatrixEvent;
}

function open(room: MatrixChatRoom) {
    const target = document.createElement("div");
    document.body.appendChild(target);
    return { target, view: new RoomTimeline({ target, props: { room } }) };
}

describe("the timeline of the first chat with the owner's own Brick", () => {
    beforeAll(() => {
        loadLocale("en-US");
        loadLocale("ar-SA");
        // The timeline scrolls itself to the newest message; the test page cannot scroll
        HTMLElement.prototype.scroll = () => undefined;
    });

    it("still asks for the name and offers Apps after the person closed the starters card", async () => {
        setLocale("en-US");
        status.set("online");
        const room = emptyBrickChat("!closed:matrix.test");
        closeBrickCard(startersCardKey(room.id));
        const { target, view } = open(room);
        await vi.waitFor(() => expect(target.querySelector('[data-testid="brickHello"]')).not.toBeNull());
        await tick();
        // The starters card is closed and stays so, the onboarding is a part of the chat of its own
        expect(target.textContent).not.toContain("Start with");
        expect(target.querySelector('[data-testid="brickFirstChat"]')).not.toBeNull();
        view.$destroy();
        target.remove();
    });

    it("greets in the language of the first chat once the Brick comes online, not only before it", async () => {
        setLocale("ar-SA");
        status.set("unready");
        const room = emptyBrickChat("!late:matrix.test");
        const { target, view } = open(room);
        await vi.waitFor(() => expect(target.querySelector('[data-testid="brickHello"]')).not.toBeNull());
        await tick();
        // It cannot answer yet: the ordinary hello, and no first-chat controls
        expect(target.querySelector('[data-testid="brickFirstChat"]')).toBeNull();
        expect(target.querySelector('[data-testid="brickHello"]')?.textContent).not.toContain("مساعدك الخاص");

        status.set("online");
        await vi.waitFor(() => expect(target.querySelector('[data-testid="brickFirstChat"]')).not.toBeNull());
        await tick();
        expect(target.querySelector('[data-testid="brickHello"]')?.textContent).toContain("مساعدك الخاص");
        view.$destroy();
        target.remove();
    });

    it("keeps the shown Apps as suggested only when the person writes, once, and never for a local copy", async () => {
        setLocale("en-US");
        status.set("online");
        offered.answer = { apps: [app("mail", "Email"), app("dates", "My Calendar"), app("notes", "My Notes")] };
        const keep = vi.fn((_brickId: string, _keys: string[]) => Promise.resolve());
        offered.keep = keep;
        const room = emptyBrickChat("!kept:matrix.test");
        // Matrix lets the room's own writer through: the messages of the room come from its events
        (room as unknown as { mediaGroups: unknown }).mediaGroups = {
            hasJoined: () => false,
            addLive: (message: unknown) => message,
            takeFresh: () => undefined,
        };
        Object.assign(room, {
            trackTranscript: () => undefined,
            showLiveMessage: (message: MatrixChatMessage) => room.messages.push(message),
        });
        const { target, view } = open(room);
        await vi.waitFor(() => expect(target.querySelectorAll('[data-testid="firstApp"]')).toHaveLength(2));
        await tick();
        // Shown, not answered: the chat is still empty, so nothing is kept and the rows stay for the next visit
        expect(keep).not.toHaveBeenCalled();

        // A message of theirs that is only a local copy so far is no answer
        room["handleNewMessage"](textEvent("~!kept:matrix.test:txn1", ME), true);
        await tick();
        await tick();
        expect(keep).not.toHaveBeenCalled();

        // The message the chat server has: exactly the Apps that were shown are kept
        room["handleNewMessage"](textEvent("$real1", ME), true);
        await vi.waitFor(() => expect(keep).toHaveBeenCalledTimes(1));
        expect(keep).toHaveBeenCalledWith("brick-1", ["mail", "dates"]);

        // Once: a second message keeps nothing again
        room["handleNewMessage"](textEvent("$real2", ME), true);
        await tick();
        await tick();
        expect(keep).toHaveBeenCalledTimes(1);
        view.$destroy();
        target.remove();
    });
});
