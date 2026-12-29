import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { SearchableArrayStore } from "@workadventure/store-utils";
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
    return {
        ...(await importOriginal<typeof MyBricksStoreModule>()),
        myBricksByChatId: readable(
            new Map([
                [
                    "@bot_0b7c1d2e-1111-4222-8333-944455556666:domain",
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
vi.mock("../../../Connection/Matrix/MatrixMedia", () => ({
    holdMatrixMedia: vi.fn((_client: unknown, mxc: string | undefined) => ({
        url: Promise.resolve(`blob:${mxc}`),
        release: vi.fn(),
    })),
}));
// Every message here is the Brick's own
vi.mock("../../../Connection/Matrix/MatrixChatUser", async () => {
    const { writable: store } = await import("svelte/store");
    return {
        chatUserFactory: () => ({
            chatId: "@bot_0b7c1d2e-1111-4222-8333-944455556666:domain",
            username: "Brick",
            pictureStore: store(undefined),
            availabilityStatus: store(undefined),
            color: undefined,
            uuid: undefined,
        }),
    };
});
const game = vi.hoisted(() => ({ getBrickItems: vi.fn(), tapBrickItem: vi.fn() }));
vi.mock("../../../../external-modules/bots/services/BotApiService", async (importOriginal) => {
    const original = await importOriginal<typeof BotApiServiceModule>();
    Object.assign(original.botApiService, game);
    return original;
});

import { MatrixChatRoom } from "../../../Connection/Matrix/MatrixChatRoom";
import type { MatrixChatMessage } from "../../../Connection/Matrix/MatrixChatMessage";
import { MediaGroupAssembler } from "../../../Connection/Matrix/MatrixMediaGroupAssembler";
import { localUserStore } from "../../../../Connection/LocalUserStore";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import RoomTimeline from "../RoomTimeline.svelte";

const ME = "@me:matrix.test";
const BRICK = "@bot_0b7c1d2e-1111-4222-8333-944455556666:domain";
const FOUND = "The parcel still says Pending.";
const HOW = "You can tell me: close it, keep going, or change it.";

function says(id: string, content: Record<string, unknown>) {
    return {
        getId: () => id,
        getDate: () => new Date(),
        localTimestamp: Date.now(),
        getSender: () => BRICK,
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

const question = says("$ask", {
    msgtype: "m.text",
    body: `${FOUND}\n\n${HOW}`,
    "universe.goal_ask": { v: 1, itemId: "item-1", run: "run-1", ask: "unsure", words: "Parcel here", answers: HOW },
});

const matrixRoom = {
    client: { getUserId: () => ME, getSafeUserId: () => ME, getUser: (userId: string) => ({ userId }) },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
} as unknown as Room;

function goal(asking: string | null) {
    return { items: [{ id: "item-1", kind: "goal", words: "Parcel here", state: "on", asking, askRun: "run-1" }] };
}

describe("a goal's question in the timeline", () => {
    let view: RoomTimeline | undefined;
    let target: HTMLElement;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
        // The timeline scrolls itself to the newest message; the test page cannot scroll
        HTMLElement.prototype.scroll = () => undefined;
        vi.spyOn(localUserStore, "getChatId").mockReturnValue(ME);
    });
    beforeEach(() => {
        game.getBrickItems.mockReset().mockResolvedValue(goal("unsure"));
    });
    afterEach(() => {
        view?.$destroy();
        view = undefined;
        target.remove();
    });

    function open(events = [question]) {
        const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
        const messages = new SearchableArrayStore<string, MatrixChatMessage>((item) => item.id);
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
            messages,
            notSentMessages: writable([]),
            members: writable([
                { id: ME, membership: writable("join"), stoppedTyping: () => undefined },
                { id: BRICK, membership: writable("join"), stoppedTyping: () => undefined },
            ]),
            areNotificationsMuted: writable(true),
            mediaGroups: new MediaGroupAssembler((lead, isFresh) => room["showLiveMessage"](lead, isFresh)),
            noteBubbles: new Map(),
            noteTranscripts: new Map(),
            inMemoryEventsContent: new Map(),
            addEventContentInMemory: () => undefined,
        });
        for (const event of events) room["handleNewMessage"](event, false);
        target = document.createElement("div");
        document.body.appendChild(target);
        view = new RoomTimeline({ target, props: { room } });
        return room;
    }

    async function settled() {
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        await tick();
        await tick();
    }
    const card = () => target.querySelector('[data-testid="goalAskCard"]');

    it("says how to answer in words only while its card is not there, when something else arrives", async () => {
        const room = open();
        await vi.waitFor(() => expect(card()).not.toBeNull());
        await settled();
        // The card under it has the three answers: the words are not said twice
        expect(target.textContent).toContain(FOUND);
        expect(target.textContent).not.toContain(HOW);

        room["handleNewMessage"](says("$later", { msgtype: "m.text", body: "Your brief is ready." }), false);
        await settled();
        expect(target.textContent).toContain("Your brief is ready.");
        expect(card()).toBeNull();
        expect(target.textContent).toContain(HOW);
    });

    it("says it in words while another card has the place above the message box", async () => {
        // An App action asked about earlier still waits: its card goes first
        const waiting = says("$waiting", {
            msgtype: "m.notice",
            body: "May I send it?",
            "universe.ask": {
                v: 1,
                id: "a-1",
                kind: "approval",
                title: "Send the email?",
                lines: [],
                options: [
                    { id: "approve", label: "Send it" },
                    { id: "decline", label: "Do not send" },
                ],
                revision: 0,
                now: Date.now(),
                expiresAt: Date.now() + 3_600_000,
            },
        });
        open([waiting, question]);
        await vi.waitFor(() => expect(target.textContent).toContain("Send the email?"));
        await vi.waitFor(() => expect(game.getBrickItems).toHaveBeenCalledTimes(0));
        await settled();
        expect(card()).toBeNull();
        expect(target.textContent).toContain(HOW);
    });

    it("offers nothing to tap once the question is answered, and keeps the words", async () => {
        game.getBrickItems.mockResolvedValue(goal(null));
        open();
        await vi.waitFor(() => expect(game.getBrickItems).toHaveBeenCalled());
        await settled();
        expect(card()).toBeNull();
        expect(target.textContent).toContain(HOW);
    });
});
