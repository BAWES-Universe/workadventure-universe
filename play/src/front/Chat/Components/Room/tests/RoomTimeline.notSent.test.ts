import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
        currentMapRoom: { isChatEnabled: true },
        tryGetCurrentGameScene: () => ({
            userProviderMerger: new Promise(() => {
                // never settles, as above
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
vi.mock("../../../Connection/Matrix/MatrixMedia", () => ({
    holdMatrixMedia: vi.fn((_client: unknown, mxc: string | undefined) => ({
        url: Promise.resolve(`blob:${mxc}`),
        release: vi.fn(),
    })),
}));
vi.mock("../../../Connection/Matrix/MatrixChatUser", () => ({ chatUserFactory: () => undefined }));

import { MatrixChatRoom } from "../../../Connection/Matrix/MatrixChatRoom";
import { MatrixChatMessage } from "../../../Connection/Matrix/MatrixChatMessage";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import RoomTimeline from "../RoomTimeline.svelte";

const ME = "@me:matrix.test";

function wordsEvent(id: string, sentAt: number) {
    const content = { msgtype: "m.text", body: id };
    return {
        getId: () => id,
        getDate: () => new Date(sentAt),
        localTimestamp: sentAt,
        getSender: () => ME,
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

function notSent(id: string, sentAt: number) {
    return Object.assign(new MatrixChatMessage(wordsEvent(id, sentAt), matrixRoom), {
        sending: writable(false),
        unsent: { eventId: () => id, retry: () => {}, discard: () => {} },
    });
}

describe("the timeline when a message is not sent while the reader is higher up", () => {
    const scroll = vi.fn();
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
        HTMLElement.prototype.scroll = scroll;
        // A list longer than its window
        vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1_000);
        vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
        vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
    });

    async function openAndScrollUp() {
        const notSentMessages = writable<MatrixChatMessage[]>([]);
        const room = Object.assign(Object.create(MatrixChatRoom.prototype) as MatrixChatRoom, {
            matrixRoom,
            id: "!r:matrix.test",
            name: writable("Friend"),
            type: "direct",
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
            notSentMessages,
            members: writable([]),
            areNotificationsMuted: writable(true),
        });
        const target = document.createElement("div");
        document.body.appendChild(target);
        const view = new RoomTimeline({ target, props: { room } });
        // The first fill ends at the newest message
        await vi.waitFor(() => expect(scroll).toHaveBeenCalled());
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        const list = scroll.mock.contexts[0] as HTMLElement;
        const scrollUp = () => {
            for (const place of [800, 100]) {
                list.scrollTop = place;
                list.dispatchEvent(new Event("scroll"));
            }
            scroll.mockClear();
        };
        scrollUp();
        const show = async (...rows: MatrixChatMessage[]) => {
            notSentMessages.set(rows);
            await tick();
            await tick();
        };
        return {
            show,
            scrollUp,
            target,
            close: () => {
                view.$destroy();
                target.remove();
            },
        };
    }

    afterEach(() => scroll.mockClear());

    it("goes down to it once, when it first shows", async () => {
        const { show, scrollUp, target, close } = await openAndScrollUp();
        const row = notSent("just now", Date.now() + 1);
        await show(row);
        expect(target.textContent).toContain("just now");
        expect(scroll).toHaveBeenCalledWith({ top: 1_000, behavior: "smooth" });
        scrollUp();
        await show(row);
        expect(scroll).not.toHaveBeenCalled();
        close();
    });

    it("stays where it is for one kept from before the chat was opened", async () => {
        const { show, target, close } = await openAndScrollUp();
        await show(notSent("from before", Date.now() - 60_000));
        expect(target.textContent).toContain("from before");
        expect(scroll).not.toHaveBeenCalled();
        close();
    });
});
