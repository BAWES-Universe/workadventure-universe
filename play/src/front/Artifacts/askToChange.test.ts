import { beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";
import type { ChatMessage } from "../Chat/Connection/ChatConnection";

const mocks = vi.hoisted(() => ({
    showRoom: vi.fn(),
    lowerChatSheet: vi.fn(),
    scene: vi.fn(),
    connection: vi.fn(),
}));
vi.mock("../Chat/Utils", () => ({ showRoom: mocks.showRoom }));
vi.mock("../Chat/ChatSheetStore", () => ({ lowerChatSheet: mocks.lowerChatSheet }));
vi.mock("../Phaser/Game/GameManager", () => ({
    gameManager: { getCurrentGameScene: mocks.scene, getChatConnection: mocks.connection },
}));
vi.mock("../Chat/Stores/ChatStore", async () => ({
    selectedChatMessageToReply: (await import("svelte/store")).writable(null),
}));
vi.mock("../Stores/ChatStore", async () => ({
    chatComposerFocusRequestStore: (await import("svelte/store")).writable(0),
}));

import { selectedChatMessageToReply } from "../Chat/Stores/ChatStore";
import { askToChange, newestCardMessage, watchChangeTarget, type ChangeTarget } from "./askToChange";
import { changingArtifactStore } from "./changingArtifact";

const ART = "0b7c1d2e-1111-4222-8333-944455556666";

function message(id: string, body: string, options: { bot?: boolean; canReply?: boolean; from?: string } = {}) {
    return {
        id,
        sender: { isBot: options.bot ?? true, spaceUserId: options.from ?? "room_1" },
        content: writable({ body }),
        isDeleted: writable(false),
        canReply: writable(options.canReply ?? true),
    } as unknown as ChatMessage;
}
const card = (version: number) => `::artifact:${ART}:${version}:app::Quests board`;

describe("the card a change is asked on", () => {
    it("is the newest card of that artifact a bot sent, that can be replied to and whose bot is here", () => {
        const first = message("1", card(1));
        const second = message("2", card(2), { from: "room_2" });
        const all = [first, second, message("3", card(3), { bot: false }), message("4", "hello")];
        expect(newestCardMessage(all, ART)).toBe(second);
        expect(newestCardMessage(all, ART, (m) => m.sender?.spaceUserId === "room_1")).toBe(first);
        expect(newestCardMessage([message("5", card(1), { canReply: false })], ART)).toBeUndefined();
        expect(newestCardMessage(all, "1c8d2e3f-2222-4333-9444-a55566667777")).toBeUndefined();
    });

    it("is offered in nearby chat only while this tab is in that bubble and the bot is in it", () => {
        const messages = writable<ChatMessage[]>([message("1", card(1))]);
        let here = true;
        const room = { messages, currentSpaceName: "bubble-1", isHere: () => here };
        mocks.scene.mockReturnValue({ proximityChatRoom: room });
        const found: (ChangeTarget | undefined)[] = [];
        const stop = watchChangeTarget({ kind: "nearby", ref: "bubble-1" }, ART, (target) => found.push(target));
        expect(found.at(-1)?.message.id).toBe("1");
        // The bot walks away: the chat says so, and there is nobody to ask
        here = false;
        messages.update((all) => [...all, message("2", "Nora left")]);
        expect(found.at(-1)).toBeUndefined();
        here = true;
        room.currentSpaceName = "bubble-2";
        messages.update((all) => all);
        expect(found.at(-1)).toBeUndefined();
        stop();
    });

    it("is offered in the bot's direct chat, and nowhere when the artifact was not opened from a chat", async () => {
        const room = { messages: writable([message("1", card(1))]) };
        mocks.connection.mockResolvedValue({ getRoomByID: () => room });
        const found: (ChangeTarget | undefined)[] = [];
        watchChangeTarget({ kind: "dm", ref: "!a:b" }, ART, (target) => found.push(target));
        await tick();
        await tick();
        expect(found.at(-1)?.room).toBe(room);
        const none: (ChangeTarget | undefined)[] = [];
        watchChangeTarget(undefined, ART, (target) => none.push(target));
        expect(none).toEqual([undefined]);
    });
});

describe("asking a bot to change an artifact", () => {
    beforeEach(() => {
        selectedChatMessageToReply.set(null);
        changingArtifactStore.set(undefined);
        vi.clearAllMocks();
    });

    it("opens the chat with a reply to the card and says what is changing, until the reply is sent or put away", async () => {
        const target = { room: {}, message: message("1", card(2)) } as unknown as ChangeTarget;
        await askToChange(target, { title: "Quests board", version: 2, maker: "Scout", kind: "app" });
        expect(mocks.showRoom).toHaveBeenCalledWith(target.room);
        expect(get(selectedChatMessageToReply)).toBe(target.message);
        expect(get(changingArtifactStore)).toEqual({
            messageId: "1",
            title: "Quests board",
            version: 2,
            maker: "Scout",
            kind: "app",
        });
        expect(mocks.lowerChatSheet).toHaveBeenCalled();
        selectedChatMessageToReply.set(null);
        expect(get(changingArtifactStore)).toBeUndefined();
    });
});
