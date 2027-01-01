import { writable } from "svelte/store";
import type { Writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const BRICK = "0b7c1d2e-1111-4222-8333-944455556666";
const ME = "@omar:chat.test";
const partnerOf = (id: string) => `@bot_${id}:chat.test`;

const game = vi.hoisted(() => ({
    saveBrickHello: vi.fn<(brickId: string, chatId: string, roomId: string, signal: AbortSignal) => Promise<string>>(),
    bringGuestChatInto: vi.fn<(brickId: string) => Promise<string>>(),
    guestChat: null as string | null,
    bricks: undefined as unknown,
    signedIn: undefined as unknown,
}));
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: { getChatId: () => "@omar:chat.test", getGuestBrickChat: () => game.guestChat },
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { saveBrickHello: game.saveBrickHello },
}));
vi.mock("../../../../i18n/i18n-svelte", () => ({ LL: { subscribe: () => () => undefined } }));
vi.mock("../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: vi.fn() } }));
vi.mock("../../Utils", () => ({ openDirectChatRoom: vi.fn(), showRoom: vi.fn() }));
vi.mock("../GuestBrickStore", () => ({
    openGuestBrickChat: vi.fn(),
    bringGuestChatInto: game.bringGuestChatInto,
}));
vi.mock("../../Bots/BotChatStatus", () => ({
    botIdFromChatId: (chatId: string | undefined) => /^@bot_(.+):chat\.test$/.exec(chatId ?? "")?.[1],
}));
vi.mock("../../../Stores/MenuStore", async () => {
    const store = await import("svelte/store");
    game.signedIn = store.writable(true);
    return { userIsConnected: game.signedIn };
});
vi.mock("../../Stores/SelectRoomStore", async () => {
    const store = await import("svelte/store");
    return { selectedRoomStore: store.writable(undefined) };
});
vi.mock("../MyBricksStore", async () => {
    const store = await import("svelte/store");
    game.bricks = store.writable(undefined);
    return { myBricksStore: game.bricks, myBricksByChatId: store.writable(new Map()) };
});
vi.mock("@sentry/svelte", () => ({ captureException: vi.fn() }));
vi.mock("../../Services/DraftMessageService", () => ({ draftMessageService: { saveDraft: vi.fn() } }));
vi.mock("../BrickLookPicture", async () => {
    const store = await import("svelte/store");
    return { brickPicture: () => store.readable(undefined) };
});

import type { ChatRoom } from "../../Connection/ChatConnection";
import type { BrickCard } from "../Brick";
import { newGuestChat, serializeGuestChat, withLine } from "../GuestBrick";
import { pendingBrickHello } from "../BrickFirstOpen";
import { prepareBrickHello } from "../BrickChat";

const myBricks = game.bricks as Writable<BrickCard[] | undefined>;
const card = (isDefault: boolean): BrickCard => ({
    id: BRICK,
    name: "Brick",
    description: null,
    characterTextureId: "brick-orange",
    enabled: true,
    isDefault,
    createdAt: "2026-11-11T10:00:00.000Z",
    hello: null,
});
function directRoom(memberIds: string[] = []) {
    const members = writable(memberIds.map((id) => ({ id })));
    const room = { id: "!dm:chat.test", type: "direct", members, messages: writable([]) } as unknown as ChatRoom;
    return { room, members };
}

describe("the first words of a Brick's chat", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        game.saveBrickHello.mockReset().mockResolvedValue("saved");
        game.bringGuestChatInto.mockReset().mockResolvedValue("none");
        game.guestChat = null;
        myBricks.set([card(false)]);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("holds the person's first words while the other member of a sendable chat has not loaded, then starts the greeting", async () => {
        const { room, members } = directRoom();
        const opening = prepareBrickHello(room);
        expect(pendingBrickHello(room)).toBe(opening);
        await vi.advanceTimersByTimeAsync(1000);
        expect(pendingBrickHello(room)).toBeDefined();
        expect(game.saveBrickHello).not.toHaveBeenCalled();
        members.set([{ id: ME }, { id: partnerOf(BRICK) }]);
        await vi.advanceTimersByTimeAsync(400);
        await opening;
        expect(game.saveBrickHello).toHaveBeenCalledTimes(1);
        expect(game.saveBrickHello.mock.calls[0].slice(0, 3)).toEqual([BRICK, ME, "!dm:chat.test"]);
        expect(pendingBrickHello(room)).toBeUndefined();
    });

    it("never holds a chat with a person, and gives up on a member list that never arrives", async () => {
        const person = directRoom([ME, "@bob:chat.test"]);
        await prepareBrickHello(person.room);
        expect(pendingBrickHello(person.room)).toBeUndefined();
        const lonely = directRoom();
        const waiting = prepareBrickHello(lonely.room);
        await vi.advanceTimersByTimeAsync(5000);
        await waiting;
        expect(pendingBrickHello(lonely.room)).toBeUndefined();
        expect(game.saveBrickHello).not.toHaveBeenCalled();
    });

    describe("with a chat the person had as a guest", () => {
        beforeEach(() => {
            myBricks.set([card(true)]);
            game.guestChat = serializeGuestChat(
                withLine(newGuestChat("guest", 1), { from: "guest", text: "hi", at: 2 })
            );
        });

        it("suppresses the greeting only once the hand-over really put the chat in", async () => {
            game.bringGuestChatInto.mockResolvedValue("carried");
            await prepareBrickHello(directRoom([ME, partnerOf(BRICK)]).room);
            expect(game.saveBrickHello).not.toHaveBeenCalled();
        });

        it("stays retryable while the hand-over is undecided, and tries again on the next open", async () => {
            game.bringGuestChatInto.mockResolvedValue("later");
            const first = directRoom([ME, partnerOf(BRICK)]);
            const opening = prepareBrickHello(first.room);
            await vi.advanceTimersByTimeAsync(5000);
            await opening;
            expect(game.bringGuestChatInto.mock.calls.length).toBeGreaterThan(1);
            expect(game.saveBrickHello).not.toHaveBeenCalled();
            // The hand-over is rejected on a later open: the empty chat asks for its own greeting
            game.bringGuestChatInto.mockResolvedValue("none");
            await vi.advanceTimersByTimeAsync(5000);
            await prepareBrickHello(first.room);
            expect(game.saveBrickHello).toHaveBeenCalledTimes(1);
        });

        it("lets the empty chat ask for its greeting once the hand-over is rejected", async () => {
            game.bringGuestChatInto.mockResolvedValue("none");
            await prepareBrickHello(directRoom([ME, partnerOf(BRICK)]).room);
            expect(game.saveBrickHello).toHaveBeenCalledTimes(1);
        });
    });
});
