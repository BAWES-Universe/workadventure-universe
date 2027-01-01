import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import type { Room } from "matrix-js-sdk";
import { SearchableArrayStore } from "@workadventure/store-utils";
import type * as BrickScreenSessionModule from "../../../Bricks/Computer/BrickScreenSession";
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
        getPlayerName: () => "Khalid",
    },
}));
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.mock("../../../../Rules/StatusRules/statusChangerFunctions", () => ({}));
vi.mock("../../../../Phaser/Game/UI/UIWebsiteManager", () => ({ uiWebsiteManager: {} }));
// Whose chat it is: a Brick of the person's own, or somebody else (a group, a friend)
const chat = vi.hoisted(() => ({ ownBrick: true }));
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
                isBot: chat.ownBrick,
                isBlocked: false,
                isGameBlocked: false,
            }),
    };
});
vi.mock("../../../Bricks/MyBricksStore", async (importOriginal) => {
    const { readable } = await import("svelte/store");
    return {
        ...(await importOriginal<typeof MyBricksStoreModule>()),
        myBricksByChatId: {
            subscribe: (run: (value: Map<string, unknown>) => void) =>
                readable(
                    chat.ownBrick
                        ? new Map([
                              [
                                  "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test",
                                  { id: "0b7c1d2e-1111-4222-8333-944455556666", name: "Brick" },
                              ],
                          ])
                        : new Map()
                ).subscribe(run),
        },
        loadMyBricks: () => Promise.resolve(),
        loadMyBricksAfterPending: () => Promise.resolve(true),
    };
});
// A sign-in card is never used here, and the Bricks page it can open pulls in the native peer-to-peer module
vi.mock("../../../../external-modules/bots/index", () => ({ openBotPage: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixMedia", () => ({ holdMatrixMedia: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixChatUser", () => ({ chatUserFactory: () => undefined }));
vi.mock("../../../Bricks/Computer/BrickScreenSession", async (importOriginal) => ({
    ...(await importOriginal<typeof BrickScreenSessionModule>()),
    createScreenSession: () => ({ want: vi.fn(), destroy: vi.fn() }),
}));

import { botApiService } from "../../../../external-modules/bots/services/BotApiService";
import { MatrixChatRoom } from "../../../Connection/Matrix/MatrixChatRoom";
import type { MatrixChatMessage } from "../../../Connection/Matrix/MatrixChatMessage";
import { MediaGroupAssembler } from "../../../Connection/Matrix/MatrixMediaGroupAssembler";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import RoomTimeline from "../RoomTimeline.svelte";

const BRICK = "0b7c1d2e-1111-4222-8333-944455556666";
const ME = "@me:matrix.test";
const matrixRoom = {
    client: { getUserId: () => ME, getSafeUserId: () => ME, getUser: () => null },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
} as unknown as Room;

function chatRoom(): MatrixChatRoom {
    const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
    Object.assign(room, {
        matrixRoom,
        id: "!r:matrix.test",
        name: writable("Chat"),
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
        members: writable([
            {
                id: chat.ownBrick ? `@bot_${BRICK}:matrix.test` : "@friend:matrix.test",
                membership: writable("join"),
                name: writable("Brick"),
                pictureStore: writable(undefined),
                availabilityStatus: writable(0),
            },
        ]),
        areNotificationsMuted: writable(true),
        mediaGroups: new MediaGroupAssembler(() => undefined),
        noteBubbles: new Map(),
        noteTranscripts: new Map(),
        inMemoryEventsContent: new Map(),
        addEventContentInMemory: () => undefined,
    });
    return room;
}

const computer = (over: Record<string, unknown> = {}) => ({
    computer: {
        available: true,
        on: true,
        machine: "working",
        job: {
            id: "j1",
            title: "Book the table",
            status: "running",
            stepDone: 2,
            stepTotal: 5,
            stepLabel: "Opening the site",
            control: "brick",
        },
        queued: [],
        month: { leftFraction: 0.8, unlimited: false, endsAt: "2026-12-31T00:00:00.000Z" },
        files: { bytes: 0, savedAt: null },
        ...over,
    },
});

// The browser's seeing: the card's observer is the one that watches the card's own item
const watchers: { node: Element; callback: (entries: { isIntersecting: boolean }[]) => void }[] = [];
class FakeObserver {
    private readonly callback: (entries: { isIntersecting: boolean }[]) => void;
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        this.callback = callback;
    }
    observe(node: Element) {
        watchers.push({ node, callback: this.callback });
    }
    unobserve() {
        // nothing
    }
    disconnect() {
        // nothing
    }
}
const cardSees = (seen: boolean) =>
    watchers
        .filter((watcher) => (watcher.node as HTMLElement).dataset?.testid === "brickComputerCardItem")
        .forEach((watcher) => watcher.callback([{ isIntersecting: seen }]));

describe("the timeline's Brick screen card and the computer bar", () => {
    let target: HTMLElement;
    let view: RoomTimeline | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
        // jsdom has no scrolling
        Element.prototype.scroll = () => undefined;
        HTMLElement.prototype.scroll = () => undefined;
    });
    beforeEach(() => {
        watchers.length = 0;
        chat.ownBrick = true;
        vi.stubGlobal("IntersectionObserver", FakeObserver);
        vi.spyOn(botApiService, "getBrickComputerJobActivity").mockResolvedValue({ steps: [] });
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        view?.$destroy();
        view = undefined;
        target.remove();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });
    const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    async function open() {
        view = new RoomTimeline({ target, props: { room: chatRoom() } });
        await vi.waitFor(() => expect(byId("brickComputerBar") ?? byId("brickComputerCard")).not.toBeNull());
        await tick();
    }

    it("draws the card as the last item of the list in the person's own Brick chat, and hides the bar while it is on screen", async () => {
        vi.spyOn(botApiService, "getBrickComputer").mockResolvedValue(computer());
        await open();
        const card = byId("brickComputerCard");
        expect(card).not.toBeNull();
        const list = card?.closest("ul");
        expect(list?.lastElementChild).toBe(byId("brickComputerCardItem"));
        // drawn but not yet seen: the bar is still there with today's words
        expect(byId("brickComputerBar")).not.toBeNull();
        cardSees(true);
        await tick();
        await tick();
        expect(byId("brickComputerBar")).toBeNull();
        // scrolled away from: the bar comes back
        cardSees(false);
        await tick();
        await tick();
        expect(byId("brickComputerBar")).not.toBeNull();
        expect(byId("brickComputerBar")?.textContent).toContain("Brick's computer");
        expect(byId("brickComputerBarStop")).not.toBeNull();
        expect(byId("brickComputerBarWatch")).not.toBeNull();
    });

    it("never hides a notice: it only shows when no job holds the computer, so there is no card", async () => {
        vi.spyOn(botApiService, "getBrickComputer").mockResolvedValue(
            computer({ job: null, machine: "resting", notice: { jobId: "j0", how: "unanswered" } })
        );
        await open();
        await vi.waitFor(() => expect(byId("brickComputerBarNotice")).not.toBeNull());
        cardSees(true);
        await tick();
        expect(byId("brickComputerCard")).toBeNull();
        expect(byId("brickComputerBarNotice")).not.toBeNull();
    });

    it("draws no card in a chat that is not the person's own Brick's, and no bar either", async () => {
        chat.ownBrick = false;
        const read = vi.spyOn(botApiService, "getBrickComputer").mockResolvedValue(computer());
        view = new RoomTimeline({ target, props: { room: chatRoom() } });
        await tick();
        await tick();
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        expect(byId("brickComputerCard")).toBeNull();
        expect(byId("brickComputerCardItem")).toBeNull();
        expect(byId("brickComputerBar")).toBeNull();
        expect(read).not.toHaveBeenCalledWith(BRICK);
    });
});
