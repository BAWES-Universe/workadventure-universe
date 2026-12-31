import { beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { SearchableArrayStore } from "@workadventure/store-utils";
import type * as MyBricksStoreModule from "../../../Bricks/MyBricksStore";
import type * as DirectPartnerStoreModule from "../DirectChat/DirectPartnerStore";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        MATRIX_ADMIN_USER: "admin",
        // Bots are on the game's own Matrix server
        MATRIX_DOMAIN: "matrix.test",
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
                chatId: "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test",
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
    return {
        ...(await importOriginal<typeof MyBricksStoreModule>()),
        myBricksByChatId: readable(
            new Map([["@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test", { id: "brick-1", name: "Brick" }]])
        ),
        loadMyBricks: () => Promise.resolve(),
        loadMyBricksAfterPending: () => Promise.resolve(true),
    };
});
// A sign-in card is never used here, and the Bricks page it can open pulls in the native peer-to-peer module
vi.mock("../../../../external-modules/bots/index", () => ({ openBotPage: vi.fn() }));
// The picture's file is never fetched here: it stays loading
vi.mock("../../../Connection/Matrix/MatrixMedia", () => ({
    holdMatrixMedia: () => ({ url: new Promise(() => {}), release: () => undefined }),
}));
vi.mock("../../../Connection/Matrix/MatrixChatUser", () => ({ chatUserFactory: () => undefined }));

import { MatrixChatRoom } from "../../../Connection/Matrix/MatrixChatRoom";
import type { MatrixChatMessage } from "../../../Connection/Matrix/MatrixChatMessage";
import { MediaGroupAssembler } from "../../../Connection/Matrix/MatrixMediaGroupAssembler";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import RoomTimeline from "../RoomTimeline.svelte";

const ME = "@me:matrix.test";
const BRICK = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";

/** A message as it reaches the room, already decrypted. */
function eventOf(id: string, sender: string, at: number, content: Record<string, unknown>): MatrixEvent {
    return {
        getId: () => id,
        getDate: () => new Date(at),
        localTimestamp: at,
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

const matrixRoom = {
    client: { getUserId: () => ME, getSafeUserId: () => ME, getUser: () => null },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
} as unknown as Room;

function brickChat(): MatrixChatRoom {
    const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
    Object.assign(room, {
        matrixRoom,
        id: "!r:matrix.test",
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
        members: writable([{ id: BRICK, membership: writable("join"), stoppedTyping: () => undefined }]),
        mediaGroups: new MediaGroupAssembler(() => undefined),
        noteBubbles: new Map(),
        noteTranscripts: new Map(),
        addEventContentInMemory: () => undefined,
    });
    return room;
}

// The Brick's question that comes with its offer to connect an App: it stays in the chat as the Brick's words
const ASK = "Shall I look at your database?";
// The card's button, only ever drawn on the card above the message box
const CARD_LINE = "Opens Supabase's own sign-in page";
const offer = {
    msgtype: "m.text",
    body: ASK,
    "universe.app_offer": {
        topic: "supabase",
        app: "supabase",
        name: "Supabase",
        state: "new",
        ask: ASK,
        asked: false,
    },
};
const picture = {
    msgtype: "m.image",
    body: "schema.png",
    url: "mxc://matrix.test/schema",
    info: { mimetype: "image/png" },
};

describe("a Brick's card to connect an App, when more messages come after it", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
        // The test's document lays nothing out: scrolling to the newest message does nothing
        Element.prototype.scroll = () => undefined;
    });

    async function drawn(room: MatrixChatRoom) {
        const target = document.createElement("div");
        document.body.appendChild(target);
        const view = new RoomTimeline({ target, props: { room } });
        await tick();
        await tick();
        return { target, view };
    }

    it("stays open when the same reply ends with a picture from the Brick", async () => {
        const room = brickChat();
        room["handleNewMessage"](eventOf("$offer", BRICK, 1, offer), false);
        const { target, view } = await drawn(room);
        expect(target.textContent).toContain(CARD_LINE);

        room["handleNewMessage"](eventOf("$picture", BRICK, 2, picture), false);
        await tick();
        await tick();
        // The picture is in the chat, and the card the person has not answered is still there to tap
        expect(room.messages.length).toBe(2);
        expect(target.textContent).toContain(CARD_LINE);
        view.$destroy();
    });

    it("goes once the person writes on", async () => {
        const room = brickChat();
        room["handleNewMessage"](eventOf("$offer", BRICK, 1, offer), false);
        room["handleNewMessage"](eventOf("$picture", BRICK, 2, picture), false);
        const { target, view } = await drawn(room);
        expect(target.textContent).toContain(CARD_LINE);

        room["handleNewMessage"](eventOf("$mine", ME, 3, { msgtype: "m.text", body: "Something else first" }), false);
        await tick();
        await tick();
        // Its question stays in the chat as the Brick's words, once; the card above the message box is gone
        expect(target.textContent).toContain(ASK);
        expect(target.textContent).not.toContain(CARD_LINE);
        view.$destroy();
    });
});
