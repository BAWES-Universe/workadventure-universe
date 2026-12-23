import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";
import type { ChatMessage } from "../../../Connection/ChatConnection";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        MATRIX_ADMIN_USER: "admin",
        MATRIX_DOMAIN: "domain",
    };
});
// The tests run Svelte's server build, where onMount does nothing: the client build draws the composer
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
const drafts = vi.hoisted(() => new Map<string, Record<string, unknown>>());
vi.mock("../../../Services/DraftMessageService", () => ({
    draftMessageService: {
        loadDraft: (id: string) => Promise.resolve(drafts.get(id)),
        saveDraft: (draft: { id: string }) => void drafts.set(draft.id, draft),
        deleteDraftIfMessage: () => Promise.resolve(),
    },
}));
vi.mock("../../../../Phaser/Game/GameManager", () => ({
    gameManager: { getCurrentGameScene: () => ({ room: { isChatUploadEnabled: true } }) },
}));
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.mock("../../../../Rules/StatusRules/statusChangerFunctions", () => ({}));
vi.mock("../../../../Phaser/Game/UI/UIWebsiteManager", () => ({ uiWebsiteManager: {} }));
vi.mock("../../../../external-modules/bots/index", () => ({ openBotPage: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixMedia", () => ({ holdMatrixMedia: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixChatUser", () => ({ chatUserFactory: () => undefined }));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { MatrixChatRoom } from "../../../Connection/Matrix/MatrixChatRoom";
import { ProximityChatRoom } from "../../../Connection/Proximity/ProximityChatRoom";
import { leaveChat } from "../../../ChatBack";
import { selectedChatMessageToReply } from "../../../Stores/ChatStore";
import MessageInputBar from "../MessageInputBar.svelte";

function message(id: string): ChatMessage {
    return {
        id,
        type: "text",
        content: writable({ body: `words of ${id}`, url: undefined }),
        isMyMessage: true,
        sender: undefined,
    } as unknown as ChatMessage;
}

/** A saved chat that knows its own messages, as far as the message box asks. */
function chat(id: string, getMessageById: (messageId: string) => Promise<ChatMessage | undefined>) {
    const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
    Object.assign(room, {
        id,
        typingMembers: writable([]),
        messages: Object.assign([], writable([])),
        name: writable(id),
        startTyping: () => Promise.resolve(),
        stopTyping: () => Promise.resolve(),
        getMessageById,
    });
    return room;
}

const chatA = () => chat("!a", (id) => Promise.resolve(message(id)));
const chatB = () => chat("!b", () => Promise.resolve(undefined));

const open: MessageInputBar[] = [];
async function openBox(room: MatrixChatRoom | ProximityChatRoom) {
    const target = document.body.appendChild(document.createElement("div"));
    const box = new MessageInputBar({ target, props: { room } });
    open.push(box);
    await settle();
    return { box, target };
}
function closeBox(box: MessageInputBar) {
    open.splice(open.indexOf(box), 1);
    box.$destroy();
}
async function settle() {
    for (let i = 0; i < 5; i++) {
        // One round at a time: each may start the next
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
        // eslint-disable-next-line no-await-in-loop
        await tick();
    }
}
const replyShown = (target: HTMLElement) => target.querySelector('[data-testid="replyPreview"]')?.textContent;

describe("a reply picked in one chat, when another chat is opened", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        drafts.clear();
        selectedChatMessageToReply.set(null);
    });
    afterEach(() => {
        [...open].forEach(closeBox);
        document.body.innerHTML = "";
    });

    it("opens the other chat's message box without it", async () => {
        const first = await openBox(chatA());
        selectedChatMessageToReply.set(message("$one"));
        await settle();

        // As the chat list does it: the old box goes, the new one is made
        closeBox(first.box);
        const second = await openBox(chatB());

        expect(second.target.querySelector('[data-testid="messageInput"]')).not.toBeNull();
        expect(replyShown(second.target)).toBeUndefined();
        expect(get(selectedChatMessageToReply)).toBeNull();
    });

    it("keeps the reply with its own chat, and shows it there again", async () => {
        const first = await openBox(chatA());
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        closeBox(first.box);
        closeBox((await openBox(chatB())).box);

        const again = await openBox(chatA());

        expect(replyShown(again.target)).toContain("words of $one");
    });

    it("keeps it when the person goes back to all chats", async () => {
        const first = await openBox(chatA());
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        leaveChat();
        closeBox(first.box);
        expect(get(selectedChatMessageToReply)).toBeNull();

        const again = await openBox(chatA());

        expect(replyShown(again.target)).toContain("words of $one");
    });

    it("keeps the nearby chat's reply too", async () => {
        const nearby = Object.create(ProximityChatRoom.prototype) as ProximityChatRoom;
        const one = message("$near");
        Object.defineProperties(nearby, {
            id: { value: "proximity" },
            typingMembers: { value: writable([]) },
            messages: { value: Object.assign([one], writable([one]), { get: () => one }) },
            name: { value: writable("Nearby") },
            sessions: { value: writable([]) },
            currentSessionId: { value: undefined },
            spaceGeneration: { value: 1 },
            startTyping: { value: () => Promise.resolve() },
            stopTyping: { value: () => Promise.resolve() },
        });
        const first = await openBox(nearby);
        selectedChatMessageToReply.set(one);
        await settle();
        closeBox(first.box);
        closeBox((await openBox(chatB())).box);

        const again = await openBox(nearby);

        expect(replyShown(again.target)).toContain("words of $near");
    });

    it("does not bring back a reply that was already sent", async () => {
        const first = await openBox(chatA());
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        // The chat lets the reply go once the server has the message
        selectedChatMessageToReply.set(null);
        closeBox(first.box);

        const again = await openBox(chatA());

        expect(replyShown(again.target)).toBeUndefined();
        expect(get(selectedChatMessageToReply)).toBeNull();
    });

    it("does not hand a slowly restored reply to the chat opened meanwhile", async () => {
        let found: (answer: ChatMessage) => void = () => {};
        const slow = chat(
            "!a",
            () =>
                new Promise((resolve) => {
                    found = resolve;
                })
        );
        const before = await openBox(slow);
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        closeBox(before.box);

        // Opened again, and left before the message it replies to has been fetched
        closeBox((await openBox(slow)).box);
        const second = await openBox(chatB());
        found(message("$one"));
        await settle();

        expect(replyShown(second.target)).toBeUndefined();
        expect(get(selectedChatMessageToReply)).toBeNull();

        // And it is still there for its own chat
        closeBox(second.box);
        expect(drafts.get("!a-0")?.replyingToMessageId).toBe("$one");
    });

    it("does not fail when a reply is already picked before the box exists", async () => {
        selectedChatMessageToReply.set(message("$one"));

        const { target } = await openBox(chatA());

        expect(target.querySelector('[data-testid="messageInput"]')).not.toBeNull();
    });
});
