import { beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import type { Room } from "matrix-js-sdk";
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
        chatConnection: {},
        getPlayerName: () => "Khalid",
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
            new Map([
                [
                    "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test",
                    {
                        id: "0b7c1d2e-1111-4222-8333-944455556666",
                        name: "Recipe Brick",
                        description: "Keeps your mum's recipes",
                        characterTextureId: "brick-red",
                        enabled: true,
                        isDefault: false,
                        createdAt: "2026-12-08T10:00:00.000Z",
                        hello: "Hi Khalid, I'm Recipe Brick. Tap Start and I'll begin.",
                        madeBy: { id: "maker-1", name: "Brick" },
                    },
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
vi.mock("../../../Connection/Matrix/MatrixChatUser", () => ({ chatUserFactory: () => undefined }));

import { MatrixChatRoom } from "../../../Connection/Matrix/MatrixChatRoom";
import type { MatrixChatMessage } from "../../../Connection/Matrix/MatrixChatMessage";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import RoomTimeline from "../RoomTimeline.svelte";

const ME = "@me:matrix.test";

const matrixRoom = {
    client: { getUserId: () => ME, getSafeUserId: () => ME, getUser: () => null },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
} as unknown as Room;

describe("Start on a made Brick's card, in a chat that already exists", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
        Element.prototype.scroll = () => undefined;
    });

    async function open(send: (words: string) => Promise<void>, extraMember = false) {
        const sendMessageConfirmed = vi.fn(send);
        const room = Object.assign(Object.create(MatrixChatRoom.prototype) as MatrixChatRoom, {
            matrixRoom,
            id: "!r:matrix.test",
            name: writable("Recipe Brick"),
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
            notSentMessages: writable([]),
            members: writable([
                { id: "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test", membership: writable("join") },
                ...(extraMember ? [{ id: "@friend:matrix.test", membership: writable("join") }] : []),
            ]),
            areNotificationsMuted: writable(true),
            sendMessageConfirmed,
        });
        const target = document.createElement("div");
        document.body.appendChild(target);
        const view = new RoomTimeline({ target, props: { room } });
        if (extraMember) {
            await vi.waitFor(() => expect(target.querySelector('[data-testid="brickHello"]')).not.toBeNull());
        } else {
            await vi.waitFor(() => expect(target.querySelector('[data-choice="start"]')).not.toBeNull());
        }
        const start = () => target.querySelector<HTMLElement>('[data-choice="start"]')!;
        return {
            target,
            start,
            sendMessageConfirmed,
            close: () => {
                view.$destroy();
                target.remove();
            },
        };
    }

    it("keeps the maker and Start card out of a chat with another person", async () => {
        const { target, sendMessageConfirmed, close } = await open(() => Promise.resolve(), true);
        expect(target.querySelector('[data-testid="brickMadeBy"]')).toBeNull();
        expect(target.querySelector('[data-choice="start"]')).toBeNull();
        expect(sendMessageConfirmed).not.toHaveBeenCalled();
        close();
    });

    it("starts only on a tap with the words of the current language", async () => {
        loadLocale("ar-SA");
        setLocale("ar-SA");
        try {
            const { target, start, sendMessageConfirmed, close } = await open(() => Promise.resolve());
            expect(target.textContent).toContain("أنشأني");
            expect(start().textContent).toContain("ابدأ");
            expect(sendMessageConfirmed).not.toHaveBeenCalled();
            start().click();
            await vi.waitFor(() => expect(sendMessageConfirmed).toHaveBeenCalledWith("تفضّل وابدأ."));
            close();
        } finally {
            setLocale("en-US");
        }
    });

    it("says on the card when the server refuses the words, and sends the same words on the next tap", async () => {
        const answers = [Promise.reject.bind(Promise, new Error("refused")), () => Promise.resolve()];
        const { target, start, sendMessageConfirmed, close } = await open(() => answers.shift()!() as Promise<void>);
        const failedLine = () => target.querySelector('[data-testid="botAskSendFailed"]');

        start().click();
        await vi.waitFor(() => expect(failedLine()).not.toBeNull());
        // The card stays, ready for another try
        expect(start().hasAttribute("disabled")).toBe(false);

        start().click();
        await vi.waitFor(() => expect(sendMessageConfirmed).toHaveBeenCalledTimes(2));
        expect(sendMessageConfirmed.mock.calls).toEqual([["Go ahead and start."], ["Go ahead and start."]]);
        expect(failedLine()).toBeNull();
        close();
    });

    it("does not send twice while the first send is still out", async () => {
        let done: () => void = () => undefined;
        const { start, sendMessageConfirmed, close } = await open(
            () =>
                new Promise<void>((resolve) => {
                    done = resolve;
                })
        );
        start().click();
        await tick();
        start().click();
        await tick();
        expect(sendMessageConfirmed).toHaveBeenCalledTimes(1);
        done();
        close();
    });
});
