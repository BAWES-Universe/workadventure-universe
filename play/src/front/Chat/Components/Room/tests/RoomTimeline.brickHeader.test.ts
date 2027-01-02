import { beforeAll, describe, expect, it, vi } from "vitest";
import { writable } from "svelte/store";
import { SearchableArrayStore } from "@workadventure/store-utils";
import type * as MyBricksStoreModule from "../../../Bricks/MyBricksStore";
import type * as DirectPartnerStoreModule from "../DirectChat/DirectPartnerStore";

const { BRICK_CHAT, ME } = vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        MATRIX_ADMIN_USER: "admin",
        MATRIX_DOMAIN: "domain",
    };
    return { BRICK_CHAT: "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test", ME: "@me:matrix.test" };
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
        getPlayerName: () => "Khalid",
    },
}));
vi.mock("../../../../Connection/LocalUserStore", async (importOriginal) => {
    const original = await importOriginal<{ localUserStore: object }>();
    return { ...original, localUserStore: Object.assign(original.localUserStore, { getChatId: () => ME }) };
});
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.mock("../../../../Rules/StatusRules/statusChangerFunctions", () => ({}));
vi.mock("../../../../Phaser/Game/UI/UIWebsiteManager", () => ({ uiWebsiteManager: {} }));
vi.mock("../DirectChat/DirectPartnerStore", async (importOriginal) => {
    const { writable: store } = await import("svelte/store");
    return {
        ...(await importOriginal<typeof DirectPartnerStoreModule>()),
        directPartnerStore: () =>
            store({
                chatId: BRICK_CHAT,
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
        myBricksByChatId: readable(new Map([[BRICK_CHAT, { id: "brick-1", name: "Brick" }]])),
        loadMyBricks: () => Promise.resolve(),
        loadMyBricksAfterPending: () => Promise.resolve(true),
    };
});
// A sign-in card is never used here, and the Bricks page it can open pulls in the native peer-to-peer module
vi.mock("../../../../external-modules/bots/index", () => ({ openBotPage: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixMedia", () => ({ holdMatrixMedia: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixChatUser", () => ({ chatUserFactory: () => undefined }));

import { MatrixChatRoom } from "../../../Connection/Matrix/MatrixChatRoom";
import type { MatrixChatMessage } from "../../../Connection/Matrix/MatrixChatMessage";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import RoomTimeline from "../RoomTimeline.svelte";

const matrixRoom = {
    client: { getUserId: () => ME, getSafeUserId: () => ME, getUser: () => null },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
};

const member = (id: string) => ({ id, name: writable(id), membership: writable("join") });

/** A chat the account does not list as a direct one, with these people in it. */
function open(memberIds: string[]) {
    const room = Object.assign(Object.create(MatrixChatRoom.prototype) as MatrixChatRoom, {
        matrixRoom,
        id: "!r:matrix.test",
        name: writable("Brick"),
        type: "multiple",
        isEncrypted: writable(false),
        isLoadingMessages: writable(false),
        hasPreviousMessage: writable(false),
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
        members: writable(memberIds.map(member)),
        areNotificationsMuted: writable(true),
    });
    const target = document.createElement("div");
    document.body.appendChild(target);
    const view = new RoomTimeline({ target, props: { room } });
    return {
        target,
        close: () => {
            view.$destroy();
            target.remove();
        },
    };
}

describe("the header of a chat that is not listed as a direct one", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
        // jsdom has no scrolling
        Element.prototype.scroll = () => undefined;
    });

    it("is the Brick's when the one other member is the person's own Brick", async () => {
        const { target, close } = open([ME, BRICK_CHAT]);
        await vi.waitFor(() => expect(target.querySelector('[data-testid="roomName"]')).not.toBeNull());
        expect(target.querySelector('[data-testid="roomMemberCount"]')).toBeNull();
        expect(target.querySelector('[data-testid="roomTitleButton"]')).toBeNull();
        close();
    });

    it("stays a group's with anyone else in it", async () => {
        const { target, close } = open([ME, BRICK_CHAT, "@friend:matrix.test"]);
        await vi.waitFor(() => expect(target.querySelector('[data-testid="roomMemberCount"]')).not.toBeNull());
        expect(target.querySelector('[data-testid="roomMemberCount"]')?.textContent).toContain("3");
        close();
    });
});
