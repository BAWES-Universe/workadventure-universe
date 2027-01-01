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
        updateDraft: (id: string, next: (saved: unknown) => Record<string, unknown>) => {
            drafts.set(id, next(drafts.get(id)));
            return Promise.resolve();
        },
        deleteDraftIfMessage: () => Promise.resolve(),
        addReplyIfSavedBy: (id: string, savedBy: string, replyingToMessageId: string) => {
            const draft = drafts.get(id);
            if (draft?.savedBy === savedBy && !draft.replyingToMessageId) {
                drafts.set(id, { ...draft, replyingToMessageId });
            }
            return Promise.resolve();
        },
    },
}));
vi.mock("../../../../Phaser/Game/GameManager", () => ({
    gameManager: { getCurrentGameScene: () => ({ room: { isChatUploadEnabled: true } }) },
}));
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.mock("../../../../Rules/StatusRules/statusChangerFunctions", () => ({}));
vi.mock("../../../../Phaser/Game/UI/UIWebsiteManager", () => ({ uiWebsiteManager: {} }));
const recorder = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("../../../VoiceNote/VoiceNoteRecorder", () => ({ startVoiceNoteRecording: recorder.start }));
const upload = vi.hoisted(() => ({
    uploadToUploader: vi.fn<(file: File) => Promise<{ location: string; name: string; type: string }>>(),
}));
vi.mock("../UploadToUploader", () => upload);
vi.mock("../../../../external-modules/bots/index", () => ({ openBotPage: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixMedia", () => ({ holdMatrixMedia: vi.fn() }));
vi.mock("../../../Connection/Matrix/MatrixChatUser", () => ({ chatUserFactory: () => undefined }));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { MatrixChatRoom } from "../../../Connection/Matrix/MatrixChatRoom";
import { ProximityChatRoom } from "../../../Connection/Proximity/ProximityChatRoom";
import { leaveChat } from "../../../ChatBack";
import { composerDraftStore } from "../../../Stores/ComposerDraftStore";
import { draftMessageService } from "../../../Services/DraftMessageService";
import { selectedChatMessageToReply } from "../../../Stores/ChatStore";
import DropPickedReply from "../DropPickedReply.svelte";
import { GuestBrickChatRoom } from "../../../Bricks/GuestBrickChatRoom";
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

function nearbyChat(one: ChatMessage, sendMessage: (...line: unknown[]) => void = () => {}) {
    const nearby = Object.create(ProximityChatRoom.prototype) as ProximityChatRoom;
    Object.defineProperties(nearby, {
        id: { value: "proximity" },
        typingMembers: { value: writable([]) },
        messages: { value: Object.assign([one], writable([one]), { get: () => one }) },
        name: { value: writable("Nearby") },
        sessions: { value: writable([]) },
        currentSessionId: { value: undefined },
        spaceGeneration: { value: 1 },
        isJoiningSpace: { value: false },
        startTyping: { value: () => Promise.resolve() },
        stopTyping: { value: () => Promise.resolve() },
        sendMessage: { value: sendMessage },
    });
    return nearby;
}

/** A promise the test settles itself. */
function held<T>() {
    let resolve: (value: T) => void = () => {};
    let reject: (error: Error) => void = () => {};
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

async function sendFile(box: MessageInputBar, target: HTMLElement) {
    // The test's page has none: the composer only needs somewhere to gather the files
    vi.stubGlobal(
        "DataTransfer",
        class {
            files: File[] = [];
            items = { add: (file: File) => this.files.push(file) };
        }
    );
    box.handleFiles(new CustomEvent("files", { detail: [new File(["x"], "a.txt")] as unknown as FileList }));
    await settle();
    target.querySelector<HTMLButtonElement>('[data-testid="sendMessageButton"]')?.click();
    await settle();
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
        composerDraftStore.clear("proximity");
        selectedChatMessageToReply.set(null);
    });
    afterEach(() => {
        [...open].forEach(closeBox);
        document.body.innerHTML = "";
        vi.unstubAllGlobals();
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
        const one = message("$near");
        const nearby = nearbyChat(one);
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

    it("forgets a draft's reply when the server says the message is not there", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        drafts.set("!a-0", { id: "!a-0", message: "half a line", replyingToMessageId: "$gone" });
        const gone = Object.assign(new Error("Event not found."), { errcode: "M_NOT_FOUND" });

        const box = await openBox(chat("!a", () => Promise.reject(gone)));
        closeBox(box.box);

        expect(drafts.get("!a-0")).toMatchObject({ message: "half a line", replyingToMessageId: null });
    });

    it("keeps a draft's reply for later when the message cannot be looked up offline", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        drafts.set("!a-0", { id: "!a-0", message: "half a line", replyingToMessageId: "$one" });

        const box = await openBox(chat("!a", () => Promise.reject(new Error("offline"))));
        closeBox(box.box);

        expect(drafts.get("!a-0")).toMatchObject({ message: "half a line", replyingToMessageId: "$one" });
    });

    it("drops that unseen reply once something is sent without it", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        drafts.set("!a-0", { id: "!a-0", message: "half a line", replyingToMessageId: "$one" });
        const room = chat("!a", () => Promise.reject(new Error("offline")));
        Object.assign(room, { sendMessage: () => {} });
        const box = await openBox(room);

        box.target.querySelector<HTMLButtonElement>('[data-testid="sendMessageButton"]')?.click();
        await settle();
        closeBox(box.box);

        expect(drafts.get("!a-0")?.replyingToMessageId).toBeNull();
    });

    it("puts the reply back into the draft of a chat left while its files failed to upload", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const uploading = held<number[]>();
        const room = chatA();
        Object.assign(room, { sendFilesWithWords: () => uploading.promise });
        drafts.set("!a-0", { id: "!a-0", message: "look at this", replyingToMessageId: null });
        const first = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();

        await sendFile(first.box, first.target);
        closeBox(first.box);
        const second = await openBox(chatB());
        uploading.reject(new Error("offline"));
        await settle();

        expect(replyShown(second.target)).toBeUndefined();
        expect(drafts.get("!a-0")).toMatchObject({ message: "look at this", replyingToMessageId: "$one" });
    });

    it("leaves a draft saved since alone when the old box's files fail to upload", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const uploading = held<number[]>();
        const room = chatA();
        Object.assign(room, { sendFilesWithWords: () => uploading.promise });
        drafts.set("!a-0", { id: "!a-0", message: "look at this", replyingToMessageId: null });
        const first = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();

        await sendFile(first.box, first.target);
        closeBox(first.box);
        // Opened and left again, with the very same words
        closeBox((await openBox(room)).box);
        uploading.reject(new Error("offline"));
        await settle();

        expect(drafts.get("!a-0")).toMatchObject({ message: "look at this", replyingToMessageId: null });
    });

    it("gives a nearby file's reply back to its chat when the upload fails after it was left", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const uploading = held<{ location: string; name: string; type: string }>();
        upload.uploadToUploader.mockReturnValueOnce(uploading.promise);
        const one = message("$near");
        const nearby = nearbyChat(one);
        const first = await openBox(nearby);
        selectedChatMessageToReply.set(one);
        await settle();

        await sendFile(first.box, first.target);
        closeBox(first.box);
        uploading.reject(new Error("offline"));
        await settle();

        const again = await openBox(nearby);
        expect(replyShown(again.target)).toContain("words of $near");
    });

    it("keeps a reply still being looked up when the files sent with it do not go", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const looking = held<ChatMessage>();
        const uploading = held<number[]>();
        drafts.set("!a-0", { id: "!a-0", message: "look at this", replyingToMessageId: "$one" });
        const room = chat("!a", () => looking.promise);
        Object.assign(room, { sendFilesWithWords: () => uploading.promise });
        const box = await openBox(room);

        await sendFile(box.box, box.target);
        uploading.reject(new Error("offline"));
        await settle();
        looking.resolve(message("$one"));
        await settle();

        expect(replyShown(box.target)).toContain("words of $one");
    });

    it("keeps it in the draft when that chat was left before the files failed", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const uploading = held<number[]>();
        drafts.set("!a-0", { id: "!a-0", message: "look at this", replyingToMessageId: "$one" });
        const room = chat("!a", () => held<ChatMessage>().promise);
        Object.assign(room, { sendFilesWithWords: () => uploading.promise });
        const box = await openBox(room);

        await sendFile(box.box, box.target);
        closeBox(box.box);
        uploading.reject(new Error("offline"));
        await settle();

        expect(drafts.get("!a-0")).toMatchObject({ message: "look at this", replyingToMessageId: "$one" });
    });

    it("leaves a box opened since alone when the old box's files fail to upload", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const uploading = held<number[]>();
        const room = chatA();
        Object.assign(room, { sendFilesWithWords: () => uploading.promise });
        drafts.set("!a-0", { id: "!a-0", message: "look at this", replyingToMessageId: null });
        const first = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();

        await sendFile(first.box, first.target);
        closeBox(first.box);
        const again = await openBox(room);
        uploading.reject(new Error("offline"));
        await settle();

        expect(replyShown(again.target)).toBeUndefined();
        expect(get(selectedChatMessageToReply)).toBeNull();
    });

    it("does not bring the reply back over a newer pick that was then cancelled", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const uploading = held<void>();
        const room = chatA();
        Object.assign(room, { sendFiles: () => uploading.promise });
        const box = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();

        await sendFile(box.box, box.target);
        selectedChatMessageToReply.set(message("$two"));
        await settle();
        box.target.querySelector<HTMLButtonElement>('[data-testid="cancelReplyButton"]')?.click();
        await settle();
        uploading.reject(new Error("no"));
        await settle();

        expect(replyShown(box.target)).toBeUndefined();
    });

    it("lets an unshown reply go once another box of the chat sends without it", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const looking = held<ChatMessage>();
        const uploading = held<number[]>();
        drafts.set("!a-0", { id: "!a-0", message: "look at this", replyingToMessageId: "$one" });
        const room = chat("!a", () => looking.promise);
        Object.assign(room, { sendFilesWithWords: () => uploading.promise, sendMessage: () => {} });
        const first = await openBox(room);
        const second = await openBox(room);

        await sendFile(first.box, first.target);
        second.target.querySelector<HTMLButtonElement>('[data-testid="sendMessageButton"]')?.click();
        await settle();
        uploading.reject(new Error("offline"));
        looking.resolve(message("$one"));
        await settle();

        expect(replyShown(first.target)).toBeUndefined();
        expect(get(selectedChatMessageToReply)).toBeNull();
    });

    it("does not save back an unshown reply that the other box of the chat sent without", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        drafts.set("!a-0", { id: "!a-0", message: "half a line", replyingToMessageId: "$one" });
        const room = chat("!a", () => Promise.reject(new Error("offline")));
        Object.assign(room, { sendMessage: () => {} });
        const departing = await openBox(room);
        const staying = await openBox(room);

        staying.target.querySelector<HTMLButtonElement>('[data-testid="sendMessageButton"]')?.click();
        await settle();
        closeBox(departing.box);

        expect(drafts.get("!a-0")?.replyingToMessageId).toBeNull();
    });

    it("keeps an unshown reply in the draft when the newer of two boxes closes first", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        drafts.set("!a-0", { id: "!a-0", message: "half a line", replyingToMessageId: "$one" });
        const room = chat("!a", () => Promise.reject(new Error("offline")));
        const older = await openBox(room);
        const newer = await openBox(room);

        closeBox(newer.box);
        closeBox(older.box);

        expect(drafts.get("!a-0")?.replyingToMessageId).toBe("$one");
    });

    it("picks the reply again when a send with it fails after something else was sent", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const uploading = held<number[]>();
        drafts.set("!a-0", { id: "!a-0", message: "look at this", replyingToMessageId: null });
        const room = chatA();
        Object.assign(room, { sendFilesWithWords: () => uploading.promise, sendMessage: () => {} });
        const box = await openBox(room);
        const other = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();

        await sendFile(box.box, box.target);
        // A line sent meanwhile: the file's reply is still the file's
        other.target.querySelector<HTMLButtonElement>('[data-testid="sendMessageButton"]')?.click();
        await settle();
        uploading.reject(new Error("no"));
        await settle();

        expect(replyShown(box.target)).toContain("words of $one");
    });

    it("does not bring back through the other box a reply already sent without", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
        drafts.set("!a-0", { id: "!a-0", message: "half a line", replyingToMessageId: "$one" });
        // Offline while both boxes open, back afterwards
        const lookUp = vi.fn((id: string) => Promise.resolve(message(id)));
        lookUp.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
        const room = chat("!a", lookUp);
        Object.assign(room, { sendMessage: () => {}, sendFilesWithWords: () => Promise.reject(new Error("no")) });
        const box = await openBox(room);
        const other = await openBox(room);

        box.target.querySelector<HTMLButtonElement>('[data-testid="sendMessageButton"]')?.click();
        await settle();
        await sendFile(other.box, other.target);

        expect(replyShown(other.target)).toBeUndefined();
    });

    it("does not give a second box the saved reply that an upload has taken", async () => {
        const uploading = held<number[]>();
        drafts.set("!a-0", { id: "!a-0", message: "look at this", replyingToMessageId: "$one" });
        const room = chatA();
        Object.assign(room, { sendFilesWithWords: () => uploading.promise });
        const box = await openBox(room);
        await sendFile(box.box, box.target);

        const other = await openBox(room);
        uploading.resolve([]);
        await settle();

        expect(replyShown(other.target)).toBeUndefined();
        expect(get(selectedChatMessageToReply)).toBeNull();
    });

    /** A box of a chat with a saved draft, whose read the test answers when it likes. */
    async function openUnread() {
        const saved = { id: "!a-0", message: "saved words", replyingToMessageId: "$one" };
        drafts.set("!a-0", saved);
        const reading = held<typeof saved>();
        const read = vi.spyOn(draftMessageService, "loadDraft").mockReturnValueOnce(reading.promise as never);
        const room = chatA();
        const first = await openBox(room);
        const answer = async () => {
            reading.resolve(saved);
            await settle();
            read.mockRestore();
        };
        return { room, first, saved, answer };
    }

    it("keeps the saved draft when the chat is left before it was read, and left again", async () => {
        const { room, first, saved, answer } = await openUnread();

        closeBox(first.box);
        const again = await openBox(room);
        await answer();

        expect(replyShown(again.target)).toContain("words of $one");
        closeBox(again.box);
        expect(drafts.get("!a-0")).toMatchObject({ message: saved.message, replyingToMessageId: "$one" });
    });

    it("keeps the saved reply under words typed before the draft was read", async () => {
        const { first, answer } = await openUnread();
        const field = first.target.querySelector<HTMLElement>('[data-testid="messageInput"]')!;
        field.innerHTML = "typed at once";
        field.dispatchEvent(new Event("input"));
        await settle();

        closeBox(first.box);
        await answer();

        expect(drafts.get("!a-0")).toMatchObject({ message: "typed at once", replyingToMessageId: "$one" });
    });

    it("keeps the saved words under a reply picked before the draft was read", async () => {
        const { first, saved, answer } = await openUnread();
        selectedChatMessageToReply.set(message("$two"));
        await settle();

        closeBox(first.box);
        await answer();

        expect(drafts.get("!a-0")).toMatchObject({ message: saved.message, replyingToMessageId: "$two" });
    });

    it("keeps the nearby chat's saved draft when it is left before the box got ready", async () => {
        composerDraftStore.save("proximity", {
            message: "saved words",
            replyingToMessageId: "$near",
            spaceGeneration: 1,
        });
        const target = document.body.appendChild(document.createElement("div"));
        const box = new MessageInputBar({ target, props: { room: nearbyChat(message("$near")) } });

        box.$destroy();
        await settle();

        expect(composerDraftStore.load("proximity", 1)).toMatchObject({
            message: "saved words",
            replyingToMessageId: "$near",
        });
    });

    /** Files sent from a box that the layout then slides away from, the upload failing before or after it is gone. */
    it.each([
        ["left as it is", ""],
        ["with new words", "typed at once"],
    ])(
        "lets the saved reply go after a pick was cancelled before the draft was read, the chat then %s",
        async (_, typed) => {
            const { first, saved, answer } = await openUnread();
            selectedChatMessageToReply.set(message("$two"));
            await settle();
            selectedChatMessageToReply.set(null);
            const field = first.target.querySelector<HTMLElement>('[data-testid="messageInput"]')!;
            field.innerHTML = typed;
            field.dispatchEvent(new Event("input"));
            await settle();

            closeBox(first.box);
            await answer();

            expect(drafts.get("!a-0")).toMatchObject({ message: typed || saved.message, replyingToMessageId: null });
        }
    );

    it("does not show the saved reply after a pick was cancelled before the draft was read", async () => {
        const { first, saved, answer } = await openUnread();
        selectedChatMessageToReply.set(message("$two"));
        await settle();
        selectedChatMessageToReply.set(null);
        await answer();

        expect(replyShown(first.target)).toBeUndefined();
        closeBox(first.box);
        expect(drafts.get("!a-0")).toMatchObject({ message: saved.message, replyingToMessageId: null });
    });

    async function recordAndSend(sendVoiceNote: () => Promise<void>, room = chatA()) {
        vi.stubGlobal("MediaRecorder", Object.assign(class {}, { isTypeSupported: () => true }));
        vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { mediaDevices: {} }));
        URL.createObjectURL = () => "blob:note";
        URL.revokeObjectURL = () => {};
        HTMLMediaElement.prototype.pause = () => {};
        recorder.start.mockResolvedValue({
            level: () => 0,
            cancel: () => {},
            stop: () =>
                Promise.resolve({ file: new File(["x"], "note.ogg"), details: { duration: 3, waveform: [0.5] } }),
        });
        Object.defineProperty(room, "sendVoiceNote", { configurable: true, value: sendVoiceNote });
        const first = await openBox(room);
        await press(first.target, "voiceRecordButton");
        await press(first.target, "voiceSendButton");
        return { room, first };
    }
    async function press(target: HTMLElement, testId: string) {
        target.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click();
        await settle();
    }
    const noteShown = (target: HTMLElement) => target.querySelector('[data-testid="voiceReview"]') !== null;

    it("keeps a voice note refused after its chat was left, for when that chat is opened again", async () => {
        const sending = held<void>();
        const { room, first } = await recordAndSend(() => sending.promise);
        closeBox(first.box);
        sending.reject(new Error("refused"));
        await settle();

        const other = await openBox(chatB());
        expect(noteShown(other.target)).toBe(false);
        closeBox(other.box);
        const again = await openBox(room);
        expect(noteShown(again.target)).toBe(true);

        // Left once more without sending, it still waits; deleted, it is gone
        closeBox(again.box);
        const third = await openBox(room);
        expect(noteShown(third.target)).toBe(true);
        await press(third.target, "voiceDeleteButton");
        closeBox(third.box);
        expect(noteShown((await openBox(room)).target)).toBe(false);
    });

    it("keeps a voice note that did not go when the chat is left after the error, until it is sent", async () => {
        const sendVoiceNote = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error("refused"));
        const { room, first } = await recordAndSend(sendVoiceNote);
        expect(noteShown(first.target)).toBe(true);
        closeBox(first.box);
        await settle();

        const again = await openBox(room);
        expect(noteShown(again.target)).toBe(true);
        sendVoiceNote.mockResolvedValue();
        await press(again.target, "voiceSendButton");
        closeBox(again.box);
        expect(noteShown((await openBox(room)).target)).toBe(false);
    });

    async function leaveRefusedNote() {
        const sending = held<void>();
        const { room, first } = await recordAndSend(() => sending.promise);
        closeBox(first.box);
        sending.reject(new Error("refused"));
        await settle();
        return room;
    }

    it("puts a kept voice note back although the saved draft cannot be read", async () => {
        const room = await leaveRefusedNote();
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const read = vi.spyOn(draftMessageService, "loadDraft").mockRejectedValueOnce(new Error("no storage"));

        const again = await openBox(room);
        read.mockRestore();

        expect(noteShown(again.target)).toBe(true);
        await press(again.target, "voiceDeleteButton");
    });

    it("keeps a voice note aside while the chat takes no voice notes", async () => {
        const room = await leaveRefusedNote();
        const target = document.body.appendChild(document.createElement("div"));
        const closed = new MessageInputBar({ target, props: { room, allowVoiceNotes: false } });
        open.push(closed);
        await settle();
        expect(noteShown(target)).toBe(false);
        closeBox(closed);

        const again = await openBox(room);
        expect(noteShown(again.target)).toBe(true);
        await press(again.target, "voiceDeleteButton");
    });

    it.each([
        ["is still the same one", true],
        ["ran out", false],
    ])("gives a guest's kept voice note back only while their chat %s", async (_, same) => {
        const guest = guestChat(() => same);
        const sending = held<void>();
        const { first } = await recordAndSend(() => sending.promise, guest);
        closeBox(first.box);
        sending.reject(new Error("refused"));
        await settle();

        const again = await openBox(guest);
        expect(noteShown(again.target)).toBe(same);
        if (same) await press(again.target, "voiceDeleteButton");
    });

    it("does not send again a voice note that showed up in the chat after its send failed", async () => {
        const arrived = vi.fn(() => false);
        const room = chatA();
        Object.defineProperty(room, "voiceNoteArrived", { value: arrived });
        const sendVoiceNote = vi.fn<() => Promise<void>>().mockRejectedValue(new Error("answer lost"));
        const { first } = await recordAndSend(sendVoiceNote, room);
        expect(noteShown(first.target)).toBe(true);

        arrived.mockReturnValue(true);
        await press(first.target, "voiceSendButton");

        expect(sendVoiceNote).toHaveBeenCalledOnce();
        expect(noteShown(first.target)).toBe(false);
    });

    it("does not offer again a kept voice note that showed up in the chat meanwhile", async () => {
        const arrived = vi.fn(() => false);
        const room = chatA();
        Object.defineProperty(room, "voiceNoteArrived", { value: arrived });
        const { first } = await recordAndSend(() => Promise.reject(new Error("answer lost")), room);
        closeBox(first.box);
        await settle();

        arrived.mockReturnValue(true);

        expect(noteShown((await openBox(room)).target)).toBe(false);
    });

    function guestChat(same: () => boolean) {
        const guest = Object.create(GuestBrickChatRoom.prototype) as GuestBrickChatRoom;
        Object.defineProperties(guest, {
            id: { value: "guest-brick" },
            typingMembers: { value: writable([]) },
            messages: { value: writable([]) },
            name: { value: writable("Brick") },
            startTyping: { value: () => Promise.resolve() },
            stopTyping: { value: () => Promise.resolve() },
            sameChatCheck: { value: () => same },
        });
        vi.stubGlobal("fetch", () =>
            Promise.resolve({ ok: true, json: () => Promise.resolve({ cdnConfigured: true }) })
        );
        return guest as never;
    }

    it("does not send a guest's voice note into a chat that took the place of the one it was tried in", async () => {
        let same = true;
        const sendVoiceNote = vi.fn<() => Promise<void>>().mockRejectedValue(new Error("no uploads"));
        const { first } = await recordAndSend(
            sendVoiceNote,
            guestChat(() => same)
        );
        expect(noteShown(first.target)).toBe(true);

        same = false;
        await press(first.target, "voiceSendButton");

        expect(sendVoiceNote).toHaveBeenCalledOnce();
        expect(noteShown(first.target)).toBe(false);
    });

    async function slideDuringUpload(draftReply: string | null) {
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const uploading = held<number[]>();
        const looking = held<ChatMessage>();
        drafts.set("!a-0", { id: "!a-0", message: "look at this", replyingToMessageId: draftReply });
        const room = chat("!a", () => looking.promise);
        Object.assign(room, { sendFilesWithWords: () => uploading.promise });
        const first = await openBox(room);
        if (!draftReply) selectedChatMessageToReply.set(message("$one"));
        await settle();
        await sendFile(first.box, first.target);
        const second = await openBox(room);
        const fail = async () => {
            uploading.reject(new Error("offline"));
            looking.resolve(message("$one"));
            await settle();
        };
        return { first, second, fail };
    }

    it("picks the reply again in the box the layout slid to, when the upload fails", async () => {
        const { first, second, fail } = await slideDuringUpload(null);
        closeBox(first.box);

        await fail();

        expect(replyShown(second.target)).toContain("words of $one");
    });

    it("keeps the reply for that box when the upload fails while both boxes are still there", async () => {
        const { first, second, fail } = await slideDuringUpload(null);

        await fail();
        closeBox(first.box);

        expect(replyShown(second.target)).toContain("words of $one");
    });

    it("looks up a draft's reply in the box the layout slid to, when the upload fails", async () => {
        const { first, second, fail } = await slideDuringUpload("$one");
        closeBox(first.box);

        await fail();

        expect(replyShown(second.target)).toContain("words of $one");
    });

    it("moves a reply still being looked up to the box that stays", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const uploading = held<number[]>();
        const looking = held<ChatMessage>();
        drafts.set("!a-0", { id: "!a-0", message: "look at this", replyingToMessageId: "$one" });
        const room = chat("!a", () => looking.promise);
        Object.assign(room, { sendFilesWithWords: () => uploading.promise });
        const first = await openBox(room);
        await sendFile(first.box, first.target);
        const second = await openBox(room);
        uploading.reject(new Error("offline"));
        await settle();

        closeBox(first.box);
        looking.resolve(message("$one"));
        await settle();

        expect(replyShown(second.target)).toContain("words of $one");
    });

    it("keeps the reply in the draft when the chat is left after the slide, before the upload fails", async () => {
        const { first, second, fail } = await slideDuringUpload(null);
        closeBox(first.box);
        closeBox(second.box);

        await fail();

        expect(drafts.get("!a-0")?.replyingToMessageId).toBe("$one");
    });

    /** Two files attached and sent. */
    async function attachAndSend(box: MessageInputBar, target: HTMLElement) {
        vi.stubGlobal(
            "DataTransfer",
            class {
                files: File[] = [];
                items = { add: (file: File) => this.files.push(file) };
            }
        );
        const picked = ["a.txt", "b.txt"].map((name) => new File(["x"], name));
        box.handleFiles(new CustomEvent("files", { detail: picked as unknown as FileList }));
        await settle();
        target.querySelector<HTMLButtonElement>('[data-testid="sendMessageButton"]')?.click();
        await settle();
    }
    const removeFailed = async (target: HTMLElement) => {
        target.querySelector<HTMLButtonElement>('[aria-label*="b.txt"]')?.click();
        await settle();
    };

    it("does not remove with a failed file a reply picked again, even to the same message", async () => {
        const uploading = held<number[]>();
        const room = chatA();
        Object.assign(room, { sendFiles: () => uploading.promise });
        const { box, target } = await openBox(room);
        const one = message("$one");
        selectedChatMessageToReply.set(one);
        await settle();
        await attachAndSend(box, target);
        selectedChatMessageToReply.set(one);
        uploading.resolve([1]);
        await settle();

        await removeFailed(target);

        expect(replyShown(target)).toContain("words of $one");
    });

    it("still ends the reply with the files after another box of the chat has opened", async () => {
        const uploading = held<number[]>();
        const room = chatA();
        Object.assign(room, { sendFiles: () => uploading.promise });
        const { box, target } = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        await attachAndSend(box, target);
        uploading.resolve([1]);
        await settle();
        // The layout sliding between phone and desktop
        await openBox(room);

        await removeFailed(target);

        expect(get(selectedChatMessageToReply)).toBeNull();
    });

    it("lets the reply of failed files go with their box while another box of the chat stays", async () => {
        const uploading = held<number[]>();
        const room = chatA();
        Object.assign(room, { sendFiles: () => uploading.promise });
        const { box, target } = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        await attachAndSend(box, target);
        uploading.resolve([1]);
        await settle();
        await openBox(room);

        closeBox(box);

        expect(get(selectedChatMessageToReply)).toBeNull();
    });

    it("does not quote in the nearby chat with a file a message that is not its own", async () => {
        upload.uploadToUploader.mockResolvedValue({
            location: "http://files/a.txt",
            name: "a.txt",
            type: "text/plain",
        });
        const nearby = nearbyChat(message("$near"));
        const quoting = vi.spyOn(nearby, "quoting");
        const { box, target } = await openBox(nearby);
        const elsewhere = message("$elsewhere");
        selectedChatMessageToReply.set(elsewhere);
        await settle();

        await sendFile(box, target);

        expect(quoting).toHaveBeenCalled();
        expect(quoting.mock.calls.every(([reply]) => reply === undefined)).toBe(true);
    });

    it("does not keep in the draft the reply of failed files that went with the box", async () => {
        const uploading = held<number[]>();
        const room = chatA();
        Object.assign(room, { sendFiles: () => uploading.promise });
        const { box, target } = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        await attachAndSend(box, target);
        uploading.resolve([1]);
        await settle();

        closeBox(box);

        expect(drafts.get("!a-0")?.replyingToMessageId).toBeNull();
    });

    it("keeps the reply of failed files with a new line left in the box", async () => {
        const uploading = held<number[]>();
        const room = chatA();
        Object.assign(room, { sendFiles: () => uploading.promise });
        const { box, target } = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        await attachAndSend(box, target);
        uploading.resolve([1]);
        await settle();
        const field = target.querySelector<HTMLElement>('[data-testid="messageInput"]')!;
        field.innerHTML = "a new line";
        field.dispatchEvent(new Event("input"));
        await settle();

        closeBox(box);

        expect(drafts.get("!a-0")).toMatchObject({ message: "a new line", replyingToMessageId: "$one" });
    });

    it("still ends the reply with the files after a retry of them fails altogether", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const room = chatA();
        const sendFiles = vi.fn(() => Promise.resolve<number[]>([1]));
        sendFiles.mockResolvedValueOnce([1]).mockRejectedValueOnce(new Error("no"));
        Object.assign(room, { sendFiles });
        const { box, target } = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        await attachAndSend(box, target);
        target.querySelector<HTMLButtonElement>('[data-testid="sendMessageButton"]')?.click();
        await settle();
        expect(replyShown(target)).toContain("words of $one");

        await removeFailed(target);

        expect(replyShown(target)).toBeUndefined();
    });

    it("keeps the reply for words typed in a second box as the box with the failed files leaves", async () => {
        const uploading = held<number[]>();
        const room = chatA();
        Object.assign(room, { sendFiles: () => uploading.promise });
        const { box, target } = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        await attachAndSend(box, target);
        uploading.resolve([1]);
        await settle();
        const second = await openBox(room);
        const field = second.target.querySelector<HTMLElement>('[data-testid="messageInput"]')!;
        field.innerHTML = "new words";
        field.dispatchEvent(new Event("input"));
        await settle();

        closeBox(box);

        expect(get(selectedChatMessageToReply)?.id).toBe("$one");
    });

    it("keeps the reply for words put in without typing, as the box with the failed files leaves", async () => {
        const uploading = held<number[]>();
        const room = chatA();
        Object.assign(room, { sendFiles: () => uploading.promise });
        const { box, target } = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        await attachAndSend(box, target);
        uploading.resolve([1]);
        await settle();
        const second = await openBox(room);
        await second.box.putText("words from the voice bot");
        await settle();

        closeBox(box);

        expect(get(selectedChatMessageToReply)?.id).toBe("$one");
    });

    it("saves no reply when words typed beside the failed files were erased before leaving", async () => {
        const room = chatA();
        Object.assign(room, { sendFiles: () => Promise.resolve([1]) });
        const { box, target } = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        await attachAndSend(box, target);
        const field = target.querySelector<HTMLElement>('[data-testid="messageInput"]')!;
        const type = async (words: string) => {
            field.innerHTML = words;
            field.dispatchEvent(new Event("input"));
            await settle();
        };
        await type("new words");
        await type("");

        closeBox(box);

        expect(drafts.get("!a-0")?.replyingToMessageId).toBeNull();
        expect(get(selectedChatMessageToReply)).toBeNull();
    });

    it("adds no reply when a retry of the kept files fails after their box left", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const retrying = held<number[]>();
        const room = chatA();
        const sendFiles = vi.fn(() => retrying.promise);
        sendFiles.mockResolvedValueOnce([1]);
        Object.assign(room, { sendFiles });
        const { box, target } = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        await attachAndSend(box, target);
        target.querySelector<HTMLButtonElement>('[data-testid="sendMessageButton"]')?.click();
        await settle();
        closeBox(box);

        retrying.reject(new Error("no"));
        await settle();

        expect(sendFiles).toHaveBeenCalledTimes(2);
        expect(drafts.get("!a-0")?.replyingToMessageId).toBeNull();
    });

    it("keeps what was typed while the draft was being read", async () => {
        const reading = held<unknown>();
        vi.spyOn(draftMessageService, "loadDraft").mockReturnValueOnce(reading.promise as never);
        const room = chatA();
        const { box, target } = await openBox(room);
        const field = target.querySelector<HTMLElement>('[data-testid="messageInput"]')!;
        field.innerHTML = "new words";
        field.dispatchEvent(new Event("input"));
        await settle();

        reading.resolve({ id: "!a-0", message: "old words", replyingToMessageId: null });
        await settle();
        closeBox(box);

        expect(drafts.get("!a-0")?.message).toBe("new words");
    });

    it("keeps what was typed in the nearby chat before the uploader answered", async () => {
        const nearby = nearbyChat(message("$near"));
        closeBox((await openBox(nearby)).box);
        const config = held<unknown>();
        vi.stubGlobal("fetch", () => config.promise);
        const { box, target } = await openBox(nearby);
        const field = target.querySelector<HTMLElement>('[data-testid="messageInput"]')!;
        field.innerHTML = "new words";
        field.dispatchEvent(new Event("input"));
        await settle();

        config.resolve({ ok: true, json: () => Promise.resolve({ cdnConfigured: true }) });
        await settle();
        closeBox(box);

        expect(composerDraftStore.load("proximity", 1)?.message).toBe("new words");
    });

    it("does not restore from a draft read that began before the sending box closed", async () => {
        drafts.set("!a-0", { id: "!a-0", message: "look at this", replyingToMessageId: "$one" });
        const room = chatA();
        Object.assign(room, { sendFilesWithWords: () => held<number[]>().promise });
        const box = await openBox(room);
        await sendFile(box.box, box.target);
        const reading = held<unknown>();
        const before = drafts.get("!a-0");
        vi.spyOn(draftMessageService, "loadDraft").mockReturnValueOnce(reading.promise as never);
        const other = await openBox(room);

        closeBox(box.box);
        reading.resolve(before);
        await settle();

        expect(replyShown(other.target)).toBeUndefined();
    });

    it("does not bring back a draft's reply that was looked up only after a send", async () => {
        const looking = held<ChatMessage>();
        drafts.set("!a-0", { id: "!a-0", message: "half a line", replyingToMessageId: "$one" });
        const room = chat("!a", () => looking.promise);
        Object.assign(room, { sendMessage: () => {} });
        const box = await openBox(room);

        box.target.querySelector<HTMLButtonElement>('[data-testid="sendMessageButton"]')?.click();
        await settle();
        looking.resolve(message("$one"));
        await settle();

        expect(replyShown(box.target)).toBeUndefined();
        expect(get(selectedChatMessageToReply)).toBeNull();
    });

    it("lets go at once of a message picked in a chat that has no message box", async () => {
        const guard = new DropPickedReply({ target: document.body });

        selectedChatMessageToReply.set(message("$one"));
        await settle();
        expect(get(selectedChatMessageToReply)).toBeNull();

        guard.$destroy();
        selectedChatMessageToReply.set(message("$two"));
        expect(get(selectedChatMessageToReply)?.id).toBe("$two");
    });

    it("keeps the reply while a second box of the same chat is on screen", async () => {
        const room = chatA();
        const old = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();

        // Crossing the phone and desktop width: the new box is there before the old one has slid away
        const next = await openBox(room);
        closeBox(old.box);
        await settle();

        expect(replyShown(next.target)).toContain("words of $one");
        closeBox(next.box);
        expect(get(selectedChatMessageToReply)).toBeNull();
    });

    it("sends a nearby file with its reply when another chat is opened during the upload", async () => {
        const uploading = held<{ location: string; name: string; type: string }>();
        upload.uploadToUploader.mockReturnValueOnce(uploading.promise);
        const one = message("$near");
        const quoted: unknown[] = [];
        const nearby = nearbyChat(one, () => {
            quoted.push((nearby as unknown as { heldReply?: { message?: ChatMessage } }).heldReply?.message);
        });
        const first = await openBox(nearby);
        selectedChatMessageToReply.set(one);
        await settle();

        await sendFile(first.box, first.target);
        closeBox(first.box);
        const second = await openBox(chatB());
        uploading.resolve({ location: "https://files.test/a.txt", name: "a.txt", type: "text/plain" });
        await settle();

        expect(quoted).toEqual([one]);
        expect(replyShown(second.target)).toBeUndefined();
    });

    it.each([
        ["some files fail", "", [true, false]],
        ["every file fails and the words go", "look at this", [false, false]],
    ])("keeps the reply for the nearby files left to send again when %s", async (_, words, results) => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        for (const goes of results) {
            upload.uploadToUploader.mockImplementationOnce((file) =>
                goes
                    ? Promise.resolve({ location: "https://files.test/x", name: file.name, type: "text/plain" })
                    : Promise.reject(new Error("no"))
            );
        }
        composerDraftStore.save("proximity", { message: words, replyingToMessageId: null, spaceGeneration: 1 });
        const one = message("$near");
        const box = await openBox(nearbyChat(one));
        selectedChatMessageToReply.set(one);
        await settle();
        vi.stubGlobal(
            "DataTransfer",
            class {
                files: File[] = [];
                items = { add: (file: File) => this.files.push(file) };
            }
        );
        const picked = ["a.txt", "b.txt"].map((name) => new File(["x"], name));
        box.box.handleFiles(new CustomEvent("files", { detail: picked as unknown as FileList }));
        await settle();

        box.target.querySelector<HTMLButtonElement>('[data-testid="sendMessageButton"]')?.click();
        await settle();

        expect(box.target.querySelector('[title="b.txt"]')).not.toBeNull();
        expect(replyShown(box.target)).toContain("words of $near");

        for (const remove of box.target.querySelectorAll<HTMLButtonElement>('[data-testid="chatUploadRemove"]')) {
            remove.click();
        }
        await settle();
        expect(replyShown(box.target)).toBeUndefined();
    });

    it("does not leave a sent file's reply in the draft of a chat left during the upload", async () => {
        const uploading = held<void>();
        const room = chatA();
        Object.assign(room, { sendFiles: () => uploading.promise });
        const first = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();

        await sendFile(first.box, first.target);
        closeBox(first.box);
        uploading.resolve();
        await settle();

        expect(drafts.get("!a-0")?.replyingToMessageId).toBeNull();
    });

    it("picks the reply again when the file did not go", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const uploading = held<void>();
        const room = chatA();
        Object.assign(room, { sendFiles: () => uploading.promise });
        const box = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();

        await sendFile(box.box, box.target);
        expect(replyShown(box.target)).toBeUndefined();
        uploading.reject(new Error("no"));
        await settle();

        expect(replyShown(box.target)).toContain("words of $one");
    });

    it.each([
        ["without words", ""],
        ["with words", "look at this"],
    ])("keeps a file that did not upload, with its reply, when the others went %s", async (_, words) => {
        const uploading = held<number[]>();
        drafts.set("!a-0", { id: "!a-0", message: words, replyingToMessageId: null });
        const room = chatA();
        Object.assign(room, { sendFiles: () => uploading.promise, sendFilesWithWords: () => uploading.promise });
        const box = await openBox(room);
        selectedChatMessageToReply.set(message("$one"));
        await settle();
        vi.stubGlobal(
            "DataTransfer",
            class {
                files: File[] = [];
                items = { add: (file: File) => this.files.push(file) };
            }
        );
        const attach = async (...names: string[]) => {
            const picked = names.map((name) => new File(["x"], name));
            box.box.handleFiles(new CustomEvent("files", { detail: picked as unknown as FileList }));
            await settle();
        };
        await attach("a.txt", "b.txt");
        box.target.querySelector<HTMLButtonElement>('[data-testid="sendMessageButton"]')?.click();
        await settle();
        await attach("later.txt");

        uploading.resolve([1]);
        await settle();

        expect(box.target.querySelector('[title="a.txt"]')).toBeNull();
        expect(box.target.querySelector('[title="b.txt"]')).not.toBeNull();
        expect(box.target.querySelector('[title="later.txt"]')).not.toBeNull();
        expect(box.target.querySelector('[data-testid="chatUploadError"]')).not.toBeNull();
        expect(replyShown(box.target)).toContain("words of $one");

        // The file left to send again is given up: its reply goes with it, whatever else was attached since
        box.target.querySelector<HTMLButtonElement>('[aria-label*="b.txt"]')?.click();
        await settle();
        expect(replyShown(box.target)).toBeUndefined();
    });
});

describe("words put into the box from outside", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        drafts.clear();
        composerDraftStore.clear("proximity");
        selectedChatMessageToReply.set(null);
    });
    afterEach(() => {
        [...open].forEach(closeBox);
        document.body.innerHTML = "";
        vi.unstubAllGlobals();
    });

    /** The next read of a saved draft waits until the test lets it go. */
    function slowDraft() {
        const read = held<null>();
        vi.spyOn(draftMessageService, "loadDraft").mockReturnValueOnce(read.promise);
        return read;
    }

    it("go in without waiting for a saved reply to be looked up", async () => {
        drafts.set("!words-a-0", {
            id: "!words-a-0",
            roomId: "!words-a",
            message: "saved",
            replyingToMessageId: "$one",
        });
        const slow = held<ChatMessage | undefined>();
        const { box } = await openBox(chat("!words-a", () => slow.promise));

        box.putText("and more").catch(() => {});
        await settle();

        expect(box.currentText()).toBe("saved<br>and more");
    });

    it("are kept for the chat when it is left before its box got ready", async () => {
        const read = slowDraft();
        const first = await openBox(chat("!words-b", () => Promise.resolve(undefined)));
        first.box.putText("said aloud").catch(() => {});
        closeBox(first.box);
        read.resolve(null);
        closeBox((await openBox(chatB())).box);

        const again = await openBox(chat("!words-b", () => Promise.resolve(undefined)));
        expect(again.box.currentText()).toBe("said aloud");
        closeBox(again.box);
        // Taken once: the box after holds what was saved, not the words twice
        expect((await openBox(chat("!words-b", () => Promise.resolve(undefined)))).box.currentText()).toBe(
            "said aloud"
        );
    });

    it("move to the box that stays", async () => {
        const read = slowDraft();
        const room = chat("!words-c", () => Promise.resolve(undefined));
        const going = await openBox(room);
        going.box.putText("carried over").catch(() => {});
        const staying = await openBox(room);
        closeBox(going.box);
        read.resolve(null);
        await settle();

        expect(staying.box.currentText()).toBe("carried over");
    });
});
