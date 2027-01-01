import { beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { MatrixEventEvent } from "matrix-js-sdk";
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
        myBricksStore: readable([
            { id: "0b7c1d2e-1111-4222-8333-944455556666", name: "Brick", characterTextureId: "brick-teal" },
        ]),
        myBricksByChatId: readable(
            new Map([
                [
                    "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test",
                    { id: "0b7c1d2e-1111-4222-8333-944455556666", name: "Brick" },
                ],
            ])
        ),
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
import { MediaGroupAssembler } from "../../../Connection/Matrix/MatrixMediaGroupAssembler";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import LL, { setLocale } from "../../../../../i18n/i18n-svelte";
import RoomTimeline from "../RoomTimeline.svelte";

const ME = "@me:matrix.test";
const BRICK = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";

/** An encrypted Brick message whose keys arrive after the room took it in. */
function encryptedFromBrick(sender = BRICK) {
    let content: Record<string, unknown> = { algorithm: "m.megolm.v1.aes-sha2", ciphertext: "..." };
    const listeners: (() => void)[] = [];
    const event = {
        getId: () => "$late",
        getDate: () => new Date(0),
        localTimestamp: 5,
        getSender: () => sender,
        getContent: () => content,
        getOriginalContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        replyEventId: undefined,
        on: (name: string, listener: () => void) => {
            if (name === MatrixEventEvent.Decrypted) listeners.push(listener);
        },
        off: () => {},
    } as unknown as MatrixEvent;
    return {
        event,
        decrypt: (clear: Record<string, unknown>) => {
            content = clear;
            listeners.forEach((listener) => listener());
        },
    };
}

const matrixRoom = {
    client: { getUserId: () => ME, getSafeUserId: () => ME, getUser: () => null },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
} as unknown as Room;

describe("the timeline of a chat with a Brick whose message is decrypted after it came in", () => {
    beforeAll(() => {
        Element.prototype.scroll = () => undefined;
        loadLocale("en-US");
        setLocale("en-US");
    });

    function openMessage(sender = BRICK) {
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
        const { event, decrypt } = encryptedFromBrick(sender);
        room["handleNewMessage"](event, false);

        const target = document.createElement("div");
        document.body.appendChild(target);
        const view = new RoomTimeline({ target, props: { room } });
        return { view, target, decrypt, event };
    }

    it("shows the Brick's card of ideas once the late decryption says so, without the list of messages being built again", async () => {
        const { view, target, decrypt } = openMessage();
        await tick();
        // Still encrypted: no card
        expect(target.textContent).not.toContain("A few things");

        decrypt({ msgtype: "m.text", body: "A few things I could take off your plate.", "universe.brick_ideas": true });
        await tick();
        await tick();
        expect(target.textContent).toContain(get(LL).chat.brick.ideasTitle());
        view.$destroy();
        target.remove();
    });

    it.each([BRICK, "@bot_other:matrix.test", "@friend:matrix.test"])(
        "draws Undo only in the owner's conversation with the right Brick (%s)",
        async (sender) => {
            const { view, target, decrypt } = openMessage(sender);
            try {
                await tick();
                decrypt({
                    msgtype: "m.text",
                    body: "Done",
                    "universe.brick_changed": {
                        name: { before: "Helper", after: "Brick" },
                        look: { before: "brick-orange", after: "brick-teal" },
                    },
                });
                await tick();
                await tick();
                expect(!!target.querySelector('[data-testid="brickChangedUndo"]')).toBe(sender === BRICK);
            } finally {
                view.$destroy();
                target.remove();
            }
        }
    );

    const now = new Date();
    const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
    const report = {
        msgtype: "m.text",
        body: "Computer time is used up.",
        "net.bawes.universe.alone": true,
        "universe.computerRenewsAt": at,
    };

    it.each(["en-US", "ar-SA"] as const)("shows the current UTC date in the owner's %s report", async (lang) => {
        loadLocale(lang);
        setLocale(lang);
        const { view, target, decrypt, event } = openMessage();
        try {
            await tick();
            decrypt(report);
            await tick();
            await tick();
            const date = new Date(at);
            const day = date.toLocaleDateString(lang === "en-US" ? "en-GB" : lang, {
                day: "numeric",
                month: "short",
                calendar: "gregory",
                timeZone: "UTC",
            });
            expect(target.textContent).toContain(lang === "en-US" ? `Renews ${day}` : `يتجدد ${day}`);
            expect(event.getContent().body).toBe(report.body);
        } finally {
            view.$destroy();
            target.remove();
            setLocale("en-US");
        }
    });

    it.each([
        { from: BRICK, date: "2020-01-01T00:00:00.000Z", alone: true },
        { from: BRICK, date: "bad date", alone: true },
        { from: BRICK, date: at, alone: false },
        { from: "@bot_other:matrix.test", date: at, alone: true },
    ])("keeps the original report for other senders or dates: %o", async ({ from, date, alone }) => {
        const { view, target, decrypt } = openMessage(from);
        try {
            await tick();
            decrypt({ ...report, "universe.computerRenewsAt": date, "net.bawes.universe.alone": alone });
            await tick();
            await tick();
            expect(target.textContent).toContain(report.body);
            expect(target.textContent).not.toContain("Renews");
        } finally {
            view.$destroy();
            target.remove();
        }
    });
});
