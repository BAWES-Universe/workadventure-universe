import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
        tryGetCurrentGameScene: () => ({
            room: { isChatEnabled: true },
            userProviderMerger: new Promise(() => {
                // never settles: the users of the map do not matter here
            }),
        }),
        currentMapRoom: { isChatEnabled: true },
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
vi.mock("../../../Connection/Matrix/MatrixMedia", () => ({
    holdMatrixMedia: vi.fn((_client: unknown, mxc: string | undefined) => ({
        url: Promise.resolve(`blob:${mxc}`),
        release: vi.fn(),
    })),
}));
vi.mock("../../../Connection/Matrix/MatrixChatUser", () => ({ chatUserFactory: () => undefined }));

import { MatrixChatRoom } from "../../../Connection/Matrix/MatrixChatRoom";
import type { MatrixChatMessage } from "../../../Connection/Matrix/MatrixChatMessage";
import { MEDIA_GROUP_QUIET_MS, MediaGroupAssembler } from "../../../Connection/Matrix/MatrixMediaGroupAssembler";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import RoomTimeline from "../RoomTimeline.svelte";

const ME = "@me:matrix.test";

import { SEND_GROUP_KEY, SEND_TOTAL_KEY } from "../../../Connection/Matrix/MatrixMediaGroup";

const FRIEND = "@friend:matrix.test";

function fileEvent(place: number, total: number) {
    const name = `shot-${place + 1}.png`;
    const content = {
        msgtype: "m.image",
        body: name,
        info: { mimetype: "image/png" },
        url: `mxc://matrix.test/${name}`,
        [SEND_GROUP_KEY]: "send-1",
        [SEND_TOTAL_KEY]: total,
    };
    return {
        getId: () => `$send-1-${place}`,
        getDate: () => new Date(place * 1000),
        localTimestamp: 5,
        getSender: () => FRIEND,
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

describe("the timeline when a file of a send comes after the first one was already shown", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
        // The timeline scrolls itself to the newest message; the test page cannot scroll
        HTMLElement.prototype.scroll = () => undefined;
    });
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("draws the first file as a gallery of both, in the bubble already on screen", async () => {
        const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
        const messages = new SearchableArrayStore<string, MatrixChatMessage>((item) => item.id);
        Object.assign(room, {
            matrixRoom,
            id: "!r:matrix.test",
            name: writable("Friend"),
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
            messages,
            notSentMessages: writable([]),
            members: writable([]),
            areNotificationsMuted: writable(true),
            mediaGroups: new MediaGroupAssembler((lead, isFresh) => room["showLiveMessage"](lead, isFresh)),
            noteBubbles: new Map(),
            noteTranscripts: new Map(),
            inMemoryEventsContent: new Map(),
            addEventContentInMemory: () => undefined,
        });
        room["handleNewMessage"](fileEvent(0, 2), false);
        // The wait for the second file ends: the first one is shown alone
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        const target = document.createElement("div");
        document.body.appendChild(target);
        const view = new RoomTimeline({ target, props: { room } });
        await tick();
        await tick();
        expect(target.querySelectorAll("img")).toHaveLength(1);

        // The second file comes late, while the chat is open
        room["handleNewMessage"](fileEvent(1, 2), false);
        await tick();
        await tick();
        await tick();

        expect(target.querySelectorAll("img")).toHaveLength(2);
        expect(target.querySelector(".gallery-container")).not.toBeNull();
        view.$destroy();
        target.remove();
    });
});
