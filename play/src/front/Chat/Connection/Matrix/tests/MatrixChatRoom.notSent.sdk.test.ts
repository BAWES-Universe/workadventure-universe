/**
 * Messages the chat server does not take, against the real matrix-js-sdk (a real client, room, send queue and chat room; only the
 * network is faked), with pending events detached as the chat runs it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    ClientEvent,
    EventType,
    IndexedDBStore,
    MatrixEvent,
    PendingEventOrdering,
    Room,
    createClient,
} from "matrix-js-sdk";
import type { MatrixClient } from "matrix-js-sdk";
import { get } from "svelte/store";
import { universeEmojis } from "../../../../Components/EmojiPicker/customEmoji";
import { selectedChatMessageToReply } from "../../../Stores/ChatStore";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
vi.mock("../../../Stores/ChatStore", async () => {
    const { writable } = await import("svelte/store");
    return {
        isAChatRoomIsVisible: () => true,
        navChat: writable("chat"),
        selectedChatMessageToReply: writable(null),
        botsChatIds: writable([]),
    };
});
vi.mock("../../../Stores/SelectRoomStore", async () => {
    const { writable } = await import("svelte/store");
    return { selectedRoomStore: writable(undefined) };
});
vi.mock("../../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../../Connection/LocalUserStore", () => ({ localUserStore: {} }));
vi.mock("../../../../Notification/MessageNotification", () => ({ MessageNotification: class {} }));
vi.mock("../../../../Notification/NotificationManager", () => ({ notificationManager: {} }));
vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(() => ({ url: Promise.resolve(undefined), release: () => {} })),
    changingMatrixAvatarStore: () => ({ subscribe: () => () => {} }),
}));
vi.mock("../MatrixSecurity", () => ({
    matrixSecurity: { restoreRoomsMessages: () => Promise.resolve() },
}));
vi.mock("../MatrixChatRoomMember", () => ({ MatrixChatRoomMember: class {} }));
vi.mock("../MatrixChatUser", () => ({ chatUserFactory: () => undefined }));
vi.mock("../MatrixChatMessageReaction", () => ({ MatrixChatMessageReaction: class {} }));

import { MatrixChatRoom } from "../MatrixChatRoom";
import { SLOW_SEND_MS } from "../NotSentOutbox";
import { forgetNotSentMessages } from "../notSentStorage";
import type { ForwardMaterial } from "../../../Forward/forwardWire";

const ROOM_ID = "!dm:hs.test";
const USER_ID = "@me:hs.test";

interface Sent {
    txnId: string;
    content: Record<string, unknown>;
}

/** Every send request made, in order. */
let requests: Sent[] = [];
/** What the server says to a send: taken, refused, or no answer at all. */
let answer: (content: Record<string, unknown>) => "take" | "refuse" | "offline" | "trouble" = () => "take";

function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const sending = /\/(send|redact)\/[^/]+\/([^/?]+)/.exec(url);
    let said: ReturnType<typeof answer> = "take";
    if (sending) {
        const content = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>;
        requests.push({ txnId: decodeURIComponent(sending[2]), content });
        said = answer(content);
    }
    if (said === "offline") return Promise.reject(new TypeError("Failed to fetch"));
    if (said === "trouble") return Promise.resolve(new Response("{}", { status: 502 }));
    return Promise.resolve(
        new Response(
            JSON.stringify(said === "refuse" ? { errcode: "M_FORBIDDEN" } : { event_id: `$sent${requests.length}` }),
            { status: said === "refuse" ? 403 : 200, headers: { "Content-Type": "application/json" } }
        )
    );
}

const refuseWords = (words: string) => (content: Record<string, unknown>) => content.body === words ? "refuse" : "take";

/** How to close each page a test opened. */
const pages: (() => void)[] = [];

interface Page {
    encrypted?: boolean;
    savedBySdk?: object[];
    prepare?: (client: MatrixClient) => void;
    /** Who is signed in: me when left out. */
    user?: string;
    /** With the store the app uses, which saves what is on its way in the browser. */
    browserStore?: boolean;
}

/** A page: a new client and room, as after a load. `prepare` runs before the SDK reads back what it had saved. */
function open(options: Page = {}) {
    const user = options.user ?? USER_ID;
    let closed = false;
    const client = createClient({
        baseUrl: "https://hs.test",
        userId: user,
        store: options.browserStore ? new IndexedDBStore({ indexedDB: {} as IDBFactory, localStorage }) : undefined,
        accessToken: "token",
        // The SDK of a closed page may still try: that is neither asked nor answered
        fetchFn: ((...asked: Parameters<typeof fakeFetch>) =>
            closed ? new Promise<Response>(() => {}) : fakeFetch(...asked)) as unknown as typeof fetch,
    });
    options.prepare?.(client);
    client.uploadContent = (file) => Promise.resolve({ content_uri: `mxc://hs.test/${(file as File).name}` });
    if (options.encrypted) {
        const crypto = {
            stop: () => {},
            isEncryptionEnabledInRoom: () => Promise.resolve(true),
            encryptEvent: (event: MatrixEvent) => {
                event.makeEncrypted(EventType.RoomMessageEncrypted, { ciphertext: "sealed" }, "key", "key");
                return Promise.resolve();
            },
            decryptEvent: () =>
                Promise.resolve({
                    clearEvent: { type: "m.room.message", content: { msgtype: "m.text", body: "opened" } },
                }),
        };
        (client as unknown as { cryptoBackend: unknown }).cryptoBackend = crypto;
    }
    if (options.savedBySdk) void client.store.setPendingEvents(ROOM_ID, options.savedBySdk);
    const room = new Room(ROOM_ID, client, user, { pendingEventOrdering: PendingEventOrdering.Detached });
    if (options.encrypted) {
        room.currentState.setStateEvents([
            new MatrixEvent({
                type: EventType.RoomEncryption,
                state_key: "",
                room_id: ROOM_ID,
                sender: USER_ID,
                event_id: "$encryption",
                content: { algorithm: "m.megolm.v1.aes-sha2" },
            }),
        ]);
    }
    client.store.storeRoom(room);
    client.emit(ClientEvent.Room, room);
    const chat = new MatrixChatRoom(room, vi.fn() as never);
    const close = () => {
        if (closed) return;
        closed = true;
        client.stopClient();
        chat.destroy();
    };
    pages.push(close);
    return { client, room, chat, close };
}

const rows = (chat: MatrixChatRoom) => get(chat.notSentMessages);
const words = (chat: MatrixChatRoom) => rows(chat).map((row) => get(row.content).body);
const bodies = () => requests.map((request) => request.content.body);
const listed = (chat: MatrixChatRoom) => Array.from(get(chat.messages), (message) => get(message.content).body);
const sendingNow = (chat: MatrixChatRoom) => rows(chat).map((row) => get(row.sending!));

/** The server's own copy of a send, as sync brings it. */
async function echo(room: Room, request: Sent) {
    await room.addLiveEvents(
        [
            new MatrixEvent({
                type: "m.room.message",
                content: request.content,
                sender: USER_ID,
                room_id: ROOM_ID,
                event_id: `$real-${request.txnId}`,
                origin_server_ts: Date.now(),
                unsigned: { transaction_id: request.txnId, age: 0 },
            }),
        ],
        { addToState: false } as never
    );
}

/** Everything the device keeps. */
const onDevice = () =>
    Object.keys(localStorage)
        .map((key) => `${key} ${localStorage.getItem(key)}`)
        .join();

const SPARE = "universe-chat-not-sent-spare";
/** The keys of what the device keeps of the messages. */
const keptKeys = () => Object.keys(localStorage).filter((key) => key !== SPARE);

/** Leaves no room at all on the device: the browser's own limit does the rest. Returns how to give it back. */
function fillDevice() {
    for (let size = 4_194_304, n = 0; size >= 1; size /= 2) {
        try {
            for (;;) localStorage.setItem(`fill${String(n++).padStart(4, "0")}`, "x".repeat(size));
        } catch {
            // Smaller, then
        }
    }
    return () => {
        for (const key of Object.keys(localStorage)) if (key.startsWith("fill")) localStorage.removeItem(key);
    };
}

/** Lets the sends under way (and what follows them) finish. */
const settle = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, 30);
    });

const files = (...names: string[]) =>
    names.map((name) => new File([new Uint8Array(8)], name, { type: "image/png" })) as unknown as FileList;

describe("a message the chat server does not take", () => {
    beforeEach(() => {
        requests = [];
        answer = () => "take";
        localStorage.clear();
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
        pages.splice(0).forEach((close) => close());
    });

    it.each(["refuse", "offline"] as const)(
        "stays as one Not sent (%s), and the next one is asked for and goes",
        async (how) => {
            const { chat, room } = open();
            answer = (content) => (content.body === "first" ? how : "take");
            chat.sendMessage("first");
            await settle();
            expect(words(chat)).toEqual(["first"]);
            expect(sendingNow(chat)).toEqual([false]);
            expect(get(rows(chat)[0].canReply)).toBe(false);
            expect(get(rows(chat)[0].canDelete)).toBe(false);
            expect(room.getPendingEvents()).toHaveLength(0);

            chat.sendMessage("second");
            await settle();
            expect(bodies()).toEqual(["first", "second"]);
            await echo(room, requests[1]);
            await settle();
            expect(listed(chat)).toEqual(["second"]);
            expect(words(chat)).toEqual(["first"]);
        }
    );

    // Such a message is handed on only after its pictures, so the box lets its words go later than for any other
    it.each(["could not be uploaded", "is there"])(
        "keeps a refused message whose emoji picture %s, with its reply, over a reload, and sends it once",
        async (picture) => {
            const tea = {
                id: "tea",
                name: "tea",
                url: "blob:tea",
                animated: false,
                addedByName: null,
                canRemove: false,
            };
            universeEmojis.set({ universeId: "u1", universeName: "Here", canAdd: false, emojis: [tea] });
            // With none known and no server to ask, the upload fails and the words go alone
            if (picture === "is there") localStorage.setItem("emojiMxc:https://hs.test:tea", "mxc://hs.test/tea");
            const { chat } = open();
            answer = refuseWords("time for :tea:");
            selectedChatMessageToReply.set({ id: "$asked" } as never);

            chat.sendMessage("time for :tea:");
            await chat.wordsOnTheWay();
            await vi.waitFor(() => expect(words(chat)).toEqual(["time for :tea:"]));
            expect(String(requests[0].content.formatted_body).includes("mxc://hs.test/tea")).toBe(
                picture === "is there"
            );
            chat.destroy();

            const again = open();
            await settle();
            expect(words(again.chat)).toEqual(["time for :tea:"]);

            answer = () => "take";
            rows(again.chat)[0].unsent!.retry();
            await vi.waitFor(() => expect(requests).toHaveLength(2));
            expect(requests[1].txnId).toBe(requests[0].txnId);
            expect(requests[1].content).toMatchObject({
                body: "time for :tea:",
                "m.relates_to": { "m.in_reply_to": { event_id: "$asked" } },
            });
            await echo(again.room, requests[1]);
            await settle();
            expect(listed(again.chat)).toEqual(["time for :tea:"]);
            expect(words(again.chat)).toEqual([]);
            universeEmojis.set(undefined);
        }
    );

    it("does not take the one queued behind it along: two in flight, the first refused, the second still goes", async () => {
        const { chat, room } = open();
        answer = refuseWords("first");
        chat.sendMessage("first");
        chat.sendMessage("second");
        await settle();
        expect(bodies()).toEqual(["first", "second"]);
        expect(words(chat)).toEqual(["first"]);
        await echo(room, requests[1]);
        await settle();
        expect(listed(chat)).toEqual(["second"]);
    });

    it("shows a message the server is slow to take as on its way, then as sent, never as both", async () => {
        const { chat, room } = open();
        answer = () => "trouble";
        chat.sendMessage("slow");
        await settle();
        expect(words(chat)).toEqual([]);
        await vi.waitFor(() => expect(words(chat)).toEqual(["slow"]), { timeout: SLOW_SEND_MS + 1_000 });
        expect(sendingNow(chat)).toEqual([true]);
        answer = () => "take";
        // The SDK's own next try
        await vi.waitFor(() => expect(requests.length).toBeGreaterThan(1), { timeout: 6_000 });
        await settle();
        await echo(room, requests[requests.length - 1]);
        await settle();
        expect(new Set(requests.map((request) => request.txnId)).size).toBe(1);
        expect(words(chat)).toEqual([]);
        expect(listed(chat)).toEqual(["slow"]);
    }, 15_000);

    it("turns a slow message that is refused in the end into Not sent, and keeps it over a reload", async () => {
        const { chat, room } = open();
        answer = () => "trouble";
        chat.sendMessage("slow");
        await vi.waitFor(() => expect(sendingNow(chat)).toEqual([true]), { timeout: SLOW_SEND_MS + 1_000 });
        answer = () => "refuse";
        await vi.waitFor(() => expect(sendingNow(chat)).toEqual([false]), { timeout: 6_000 });
        expect(room.getPendingEvents()).toHaveLength(0);
        chat.destroy();
        const again = open();
        await settle();
        expect(words(again.chat)).toEqual(["slow"]);
    }, 15_000);

    it("is kept for each refused file of a send, while the others go", async () => {
        const { chat } = open();
        answer = refuseWords("b.png");
        await chat.sendFiles(files("a.png", "b.png", "c.png"));
        expect(bodies()).toEqual(["a.png", "b.png", "c.png"]);
        expect(words(chat)).toEqual(["b.png"]);
    });

    it("is kept for a file with words, and words typed after it go", async () => {
        const { chat } = open();
        answer = refuseWords("the new sign");
        await chat.sendFilesWithWords(files("sign.png"), "the new sign");
        expect(words(chat)).toEqual(["the new sign"]);
        chat.sendMessage("keys please");
        await settle();
        expect(bodies()).toEqual(["the new sign", "keys please"]);
    });

    it("goes again on Try again as the same event under the same transaction id, once", async () => {
        const { chat, room } = open();
        answer = () => "refuse";
        chat.sendMessage("hello");
        await settle();
        const row = rows(chat)[0];

        row.unsent!.retry();
        await settle();
        // Refused again: the line comes back
        expect(sendingNow(chat)).toEqual([false]);

        answer = () => "take";
        row.unsent!.retry();
        // A second tap while it goes does nothing
        expect(sendingNow(chat)).toEqual([true]);
        row.unsent!.retry();
        await settle();
        expect(requests).toHaveLength(3);
        expect(new Set(requests.map((request) => request.txnId)).size).toBe(1);
        // Taken, its copy not back yet: still drawn, faded
        expect(sendingNow(chat)).toEqual([true]);
        await echo(room, requests[2]);
        await settle();
        expect(rows(chat)).toEqual([]);
        expect(listed(chat)).toEqual(["hello"]);
    });

    it("is gone on Delete, with no request to the server, also after a reload", async () => {
        const { chat } = open();
        answer = () => "refuse";
        chat.sendMessage("hello");
        await settle();
        rows(chat)[0].unsent!.discard();
        await settle();
        expect(rows(chat)).toEqual([]);
        expect(requests).toHaveLength(1);
        const after = open();
        await settle();
        expect(rows(after.chat)).toEqual([]);
    });

    it("turns into the normal message when the server had it after all, never both", async () => {
        const { chat, room } = open();
        answer = () => "offline";
        chat.sendMessage("hello");
        await settle();
        expect(words(chat)).toEqual(["hello"]);
        await echo(room, requests[0]);
        await settle();
        expect(rows(chat)).toEqual([]);
        expect(listed(chat)).toEqual(["hello"]);
    });

    it("is still there after a reload, and Try again sends it under its old transaction id", async () => {
        const first = open();
        answer = () => "refuse";
        first.chat.sendMessage("hello");
        await settle();
        first.chat.destroy();

        const { chat, room } = open();
        await settle();
        expect(words(chat)).toEqual(["hello"]);
        expect(sendingNow(chat)).toEqual([false]);
        expect(room.getPendingEvents()).toHaveLength(0);
        expect(requests).toHaveLength(1);
        answer = () => "take";
        rows(chat)[0].unsent!.retry();
        await settle();
        expect(requests[1].txnId).toBe(requests[0].txnId);
        // Taken by the server: nothing is left to come back at the next load
        expect(onDevice()).not.toContain("hello");
        const after = open();
        await settle();
        expect(rows(after.chat)).toEqual([]);
    });

    it("is kept when the page was closed on it mid-send and sending it again on load fails", async () => {
        const saved = {
            type: "m.room.message",
            content: { msgtype: "m.text", body: "half way" },
            sender: USER_ID,
            room_id: ROOM_ID,
            event_id: `~${ROOM_ID}:m1.1`,
            origin_server_ts: Date.now(),
            txn_id: "m1.1",
        };
        answer = () => "refuse";
        const { chat, room } = open({ savedBySdk: [saved] });
        await settle();
        expect(requests.map((request) => request.txnId)).toEqual(["m1.1"]);
        expect(words(chat)).toEqual(["half way"]);
        expect(room.getPendingEvents()).toHaveLength(0);
    });

    it("keeps what each of two tabs could not send, and what one deletes does not come back from the other", async () => {
        answer = () => "refuse";
        const one = open();
        const two = open();
        one.chat.sendMessage("from one");
        await settle();
        two.chat.sendMessage("from two");
        await settle();
        one.chat.sendMessage("also from one");
        await settle();
        rows(two.chat)[0].unsent!.discard();
        one.chat.sendMessage("last from one");
        await settle();

        const { chat } = open();
        await settle();
        expect(words(chat)).toEqual(["from one", "also from one", "last from one"]);
    });

    describe("kept in two tabs", () => {
        /** One refused message, seen in two tabs. */
        async function inTwoTabs() {
            answer = () => "refuse";
            const one = open();
            one.chat.sendMessage("hello");
            await settle();
            const two = open();
            await settle();
            expect(words(two.chat)).toEqual(["hello"]);
            return { one, two };
        }
        async function afterReload() {
            const { chat } = open();
            await settle();
            return words(chat);
        }

        it("does not come back when one deletes it while the other tries again and is refused", async () => {
            const { one, two } = await inTwoTabs();
            rows(two.chat)[0].unsent!.retry();
            rows(one.chat)[0].unsent!.discard();
            await settle();
            expect(requests).toHaveLength(2);
            expect(rows(two.chat)).toEqual([]);
            expect(await afterReload()).toEqual([]);
        });

        it("is not sent by Try again in one after the other deleted it", async () => {
            const { one, two } = await inTwoTabs();
            const row = rows(two.chat)[0];
            rows(one.chat)[0].unsent!.discard();
            row.unsent!.retry();
            await settle();
            expect(requests).toHaveLength(1);
            expect(rows(two.chat)).toEqual([]);
        });

        it("leaves the other tab as soon as one deletes it", async () => {
            const { one, two } = await inTwoTabs();
            const [key] = keptKeys();
            rows(one.chat)[0].unsent!.discard();
            window.dispatchEvent(new StorageEvent("storage", { key }));
            expect(rows(two.chat)).toEqual([]);
        });

        it("is not sent twice: once one tab's went, the other lets it go", async () => {
            const { one, two } = await inTwoTabs();
            const row = rows(two.chat)[0];
            answer = () => "take";
            rows(one.chat)[0].unsent!.retry();
            await settle();
            row.unsent!.retry();
            await settle();
            expect(requests).toHaveLength(2);
            expect(rows(two.chat)).toEqual([]);
        });

        it("is not read back when it is deleted while another tab is still opening it", async () => {
            const { one } = await inTwoTabs();
            const opening = open({
                prepare: (client) => {
                    client.decryptEventIfNeeded = () => {
                        rows(one.chat)[0]?.unsent!.discard();
                        return Promise.resolve();
                    };
                },
            });
            await settle();
            expect(rows(opening.chat)).toEqual([]);
            expect(await afterReload()).toEqual([]);
        });

        it("leaves none of its words on the device once deleted, and a tab left open since does not bring it back", async () => {
            const { one, two } = await inTwoTabs();
            const row = rows(two.chat)[0];
            rows(one.chat)[0].unsent!.discard();
            const [said, ...more] = keptKeys();
            expect(more).toEqual([]);
            expect(localStorage.getItem(said)).toMatch(/^\d+$/);
            vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30 * 24 * 60 * 60 * 1000);
            row.unsent!.retry();
            await settle();
            vi.mocked(Date.now).mockRestore();
            expect(requests).toHaveLength(1);
            expect(await afterReload()).toEqual([]);
        });

        it("remembers a deletion for a month, and longer while the SDK could still read the message back", async () => {
            const { one } = await inTwoTabs();
            rows(one.chat)[0].unsent!.discard();
            const [said] = keptKeys();
            const txnId = requests[0].txnId;
            const now = Date.now();
            const clock = vi.spyOn(Date, "now");
            const daysLater = async (days: number) => {
                clock.mockReturnValue(now + days * 24 * 60 * 60 * 1000);
                expect(await afterReload()).toEqual([]);
                return localStorage.getItem(said) !== null;
            };
            expect(await daysLater(29)).toBe(true);
            localStorage.setItem(`mx_pending_events_${ROOM_ID}`, JSON.stringify([{ txn_id: txnId }]));
            expect(await daysLater(31)).toBe(true);
            localStorage.removeItem(`mx_pending_events_${ROOM_ID}`);
            // One that a tab wrote before it heard, found only now
            localStorage.setItem(
                said.replace("-over:", ":"),
                JSON.stringify({
                    type: "m.room.message",
                    content: { msgtype: "m.text", body: "hello" },
                    sender: USER_ID,
                    room_id: ROOM_ID,
                    event_id: `~${ROOM_ID}:${txnId}`,
                    origin_server_ts: now,
                    txn_id: txnId,
                })
            );
            expect(await daysLater(31)).toBe(false);
            expect(keptKeys()).toEqual([]);
            clock.mockRestore();
        });

        it("is not written again when it is refused again, so nothing can undo a deletion in the other", async () => {
            const { two } = await inTwoTabs();
            const write = vi.spyOn(Storage.prototype, "setItem");
            rows(two.chat)[0].unsent!.retry();
            await settle();
            expect(requests).toHaveLength(2);
            expect(write.mock.calls.filter(([, value]) => value.includes("hello"))).toEqual([]);
            write.mockRestore();
            expect(words(two.chat)).toEqual(["hello"]);
            expect(await afterReload()).toEqual(["hello"]);
        });
    });

    it("leaves the SDK's send queue alone when it is not built as expected", () => {
        const scheduler = createClient({ baseUrl: "https://hs.test" }).scheduler as unknown as Record<string, unknown>;
        const { client } = open({ prepare: (made) => Object.assign(made.scheduler!, { removeNextEvent: undefined }) });
        expect((client.scheduler as unknown as Record<string, unknown>).clearQueue).toBe(scheduler.clearQueue);
        const usual = open();
        expect((usual.client.scheduler as unknown as Record<string, unknown>).clearQueue).not.toBe(
            scheduler.clearQueue
        );
    });

    it("writes only the sealed form to the device in an encrypted chat", async () => {
        const first = open({ encrypted: true });
        answer = () => "refuse";
        first.chat.sendMessage("a secret");
        await settle();
        expect(words(first.chat)).toEqual(["a secret"]);
        const written = Object.keys(localStorage)
            .map((key) => localStorage.getItem(key))
            .join();
        expect(written).toContain("sealed");
        expect(written).not.toContain("a secret");
        first.chat.destroy();

        const { chat } = open({ encrypted: true });
        await settle();
        expect(words(chat)).toEqual(["opened"]);
    });

    it("leaves nothing on the device after signing out", async () => {
        const { chat } = open();
        answer = () => "refuse";
        chat.sendMessage("hello");
        await settle();
        forgetNotSentMessages();
        expect(onDevice()).not.toContain("hello");
        // Nor does a send that fails while signing out
        chat.sendMessage("late");
        await settle();
        expect(onDevice()).not.toContain("late");
        expect(onDevice()).not.toContain(USER_ID);
    });

    it("keeps nothing more in a tab whose person signed out in another", async () => {
        const { chat } = open();
        answer = () => "refuse";
        // What the other tab's sign-out leaves
        localStorage.setItem("universe-chat-not-sent-signed-out", "elsewhere");
        chat.sendMessage("late");
        await settle();
        expect(words(chat)).toEqual(["late"]);
        expect(onDevice()).not.toContain("late");
    });

    /** What another tab's sign-out does to the storage the tabs share. */
    function signOutElsewhere() {
        for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
        localStorage.setItem("universe-chat-not-sent-signed-out", "elsewhere");
    }

    it("leaves nothing on the device when another tab signs out just as this one writes", async () => {
        const { chat } = open();
        answer = () => "refuse";
        const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce((key, value) => {
            // Between the look at who is signed in and the write
            signOutElsewhere();
            localStorage.setItem(key, value);
        });
        chat.sendMessage("late");
        await settle();
        spy.mockRestore();
        expect(words(chat)).toEqual(["late"]);
        expect(onDevice()).not.toContain("late");
    });

    it("clears what it wrote when another tab says it signed out", async () => {
        const { chat } = open();
        answer = () => "refuse";
        chat.sendMessage("late");
        await settle();
        expect(onDevice()).toContain("late");
        // The other tab cleared the device before this one's words were there
        localStorage.setItem("universe-chat-not-sent-signed-out", "elsewhere");
        window.dispatchEvent(new StorageEvent("storage", { key: "universe-chat-not-sent-signed-out" }));
        expect(onDevice()).not.toContain("late");
        // It stays on screen until the page goes
        expect(words(chat)).toEqual(["late"]);
    });

    describe("deleted in one tab while the one it was sent in is still trying", () => {
        /** Sent in one tab while the server is in trouble; the second finds the SDK's copy, sends it too and is refused. */
        async function deleteInSecond(beforeDelete?: () => void) {
            answer = () => "trouble";
            const sender = open({ browserStore: true });
            sender.chat.sendMessage("hello");
            await settle();
            answer = () => "refuse";
            const second = open({ browserStore: true });
            await settle();
            expect(words(second.chat)).toEqual(["hello"]);
            const [key] = Object.keys(localStorage).filter((kept) => kept.startsWith("universe-chat-not-sent:"));
            beforeDelete?.();
            rows(second.chat)[0].unsent!.discard();
            /** The browser tells the other tab. */
            const tell = () => window.dispatchEvent(new StorageEvent("storage", { key, newValue: null }));
            return { sender, second, tell };
        }
        /** The SDK's own next try in the first tab, refused. */
        async function nextTry() {
            const before = requests.length;
            await vi.waitFor(() => expect(requests.length).toBeGreaterThan(before), { timeout: 6_000 });
            await settle();
        }

        it("does not come back when that try is refused", async () => {
            const { sender, tell } = await deleteInSecond();
            tell();
            await nextTry();
            expect(rows(sender.chat)).toEqual([]);
            expect(onDevice()).not.toContain("hello");
        }, 15_000);

        it("goes again when that try was refused just before the tab heard of it", async () => {
            const { sender, tell } = await deleteInSecond();
            await nextTry();
            tell();
            expect(rows(sender.chat)).toEqual([]);
            expect(onDevice()).not.toContain("hello");
        }, 15_000);

        it.each(["kept as not sent", "still in the SDK's own copy"])(
            "stays deleted when the first tab closes before it heard of it, with the message %s",
            async (left) => {
                const { sender } = await deleteInSecond();
                const pending = `mx_pending_events_${ROOM_ID}`;
                // A tab sees what another one writes a little later: until then it does not find the deletion
                const spy = vi
                    .spyOn(Storage.prototype, "getItem")
                    .mockImplementation((key) =>
                        key.startsWith("universe-chat-not-sent-over:")
                            ? null
                            : (localStorage as unknown as Record<string, string | undefined>)[key] ?? null
                    );
                if (left === "kept as not sent") await nextTry();
                else sender.room["savePendingEvents"]();
                expect(onDevice()).toContain("hello");
                spy.mockRestore();
                sender.close();
                expect(localStorage.getItem(pending) !== null).toBe(left !== "kept as not sent");
                requests = [];
                const third = open({ browserStore: true });
                await settle();
                expect(rows(third.chat)).toEqual([]);
                expect(requests).toEqual([]);
                expect(onDevice()).not.toContain("hello");
            },
            15_000
        );

        /** What a page opened after all the others were closed shows. */
        async function inThird(...opened: ReturnType<typeof open>[]) {
            for (const page of opened) page.close();
            requests = [];
            const third = open({ browserStore: true });
            await settle();
            expect(requests).toEqual([]);
            return words(third.chat);
        }

        it("stays deleted when the storage was full at that moment", async () => {
            let makeRoom = () => {};
            const { sender, second } = await deleteInSecond(() => {
                // Not even the kept message is there to make room
                for (const key of keptKeys()) localStorage.removeItem(key);
                makeRoom = fillDevice();
                expect(localStorage.getItem(SPARE)).not.toBeNull();
            });
            second.close();
            makeRoom();
            await nextTry();
            expect(await inThird(sender)).toEqual([]);
        }, 15_000);

        it("stays deleted when there was no room even for that, as long as its tab is there once there is some", async () => {
            let makeRoom = () => {};
            const { sender, second } = await deleteInSecond(() => {
                for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
                makeRoom = fillDevice();
            });
            expect(keptKeys().filter((key) => !key.startsWith("fill"))).toEqual([]);
            makeRoom();
            window.dispatchEvent(new StorageEvent("storage", { key: "fill0000", newValue: null }));
            expect(keptKeys()).toEqual([expect.stringContaining("universe-chat-not-sent-over:")]);
            await nextTry();
            expect(await inThird(sender, second)).toEqual([]);
        }, 15_000);

        it("stays deleted when a tab on an earlier version deleted it, which only takes it away", async () => {
            const { sender, second, tell } = await deleteInSecond();
            for (const key of keptKeys()) if (key.includes("-over:")) localStorage.removeItem(key);
            expect(onDevice()).not.toContain("not-sent-over");
            tell();
            await nextTry();
            expect(rows(sender.chat)).toEqual([]);
            expect(await inThird(sender, second)).toEqual([]);
        }, 15_000);

        it("is not saved again with the next message, so a reload neither shows nor sends it", async () => {
            const { sender, tell } = await deleteInSecond();
            tell();
            answer = () => "trouble";
            sender.chat.sendMessage("next");
            await settle();
            expect(onDevice()).toContain("next");
            expect(onDevice()).not.toContain("hello");
            sender.close();
            requests = [];
            answer = () => "refuse";
            const after = open({ browserStore: true });
            await settle();
            expect(words(after.chat)).toEqual(["next"]);
            expect(bodies()).not.toContain("hello");
        }, 15_000);
    });

    describe("on a browser two people share", () => {
        const OTHER = "@other:hs.test";
        const saved = (sender: string, more: object = {}) => ({
            type: "m.room.message",
            content: { msgtype: "m.text", body: `from ${sender}` },
            sender,
            room_id: ROOM_ID,
            event_id: `~${ROOM_ID}:${sender}`,
            origin_server_ts: Date.now(),
            txn_id: `t-${sender}`,
            ...more,
        });

        it("is neither sent, shown nor kept for the next person when it was still on its way at sign-out", async () => {
            answer = () => "trouble";
            const first = open({ browserStore: true });
            first.chat.sendMessage("private");
            await settle();
            expect(onDevice()).toContain("private");
            forgetNotSentMessages();
            expect(onDevice()).not.toContain("private");
            // The page goes on for a moment, and the SDK saves again
            first.chat.sendMessage("private too");
            await settle();
            expect(onDevice()).not.toContain("private");
            const before = requests.length;

            const second = open({ browserStore: true, user: OTHER });
            await settle();
            expect(requests).toHaveLength(before);
            expect(rows(second.chat)).toEqual([]);
            expect(onDevice()).not.toContain("private");
            first.client.stopClient();
        });

        it("keeps the next person's copy when an old tab of the first one goes on", async () => {
            answer = () => "trouble";
            const old = open({ browserStore: true });
            old.chat.sendMessage("private");
            await settle();
            forgetNotSentMessages();
            const next = open({ browserStore: true, user: OTHER });
            next.chat.sendMessage("mine");
            await settle();
            answer = () => "refuse";
            old.chat.sendMessage("private too");
            await settle();
            const copy = localStorage.getItem(`mx_pending_events_${ROOM_ID}`);
            expect(copy).toContain("mine");
            expect(copy).not.toContain("private");
            old.client.stopClient();
            next.client.stopClient();
        });

        it("drops what the SDK still had of the first person, and sends the second's own", async () => {
            answer = () => "refuse";
            const deletion = saved(USER_ID, {
                type: "m.room.redaction",
                content: {},
                redacts: "$theirs",
                event_id: `~${ROOM_ID}:deletion`,
                txn_id: "t-deletion",
            });
            localStorage.setItem(
                `mx_pending_events_${ROOM_ID}`,
                JSON.stringify([saved(USER_ID), deletion, saved(OTHER)])
            );
            const { chat, room } = open({ browserStore: true, user: OTHER });
            await settle();
            expect(requests.map((request) => request.txnId)).toEqual([`t-${OTHER}`]);
            expect(words(chat)).toEqual([`from ${OTHER}`]);
            expect(room.getPendingEvents()).toHaveLength(0);
            expect(onDevice()).not.toContain(USER_ID);
        });

        it("is not kept by a chat opened after signing out in another tab", async () => {
            const { client } = open();
            signOutElsewhere();
            answer = () => "refuse";
            const room = new Room("!new:hs.test", client, USER_ID, {
                pendingEventOrdering: PendingEventOrdering.Detached,
            });
            client.store.storeRoom(room);
            client.emit(ClientEvent.Room, room);
            const chat = new MatrixChatRoom(room, vi.fn() as never);
            pages.push(() => chat.destroy());
            chat.sendMessage("late");
            await settle();
            expect(words(chat)).toEqual(["late"]);
            expect(onDevice()).not.toContain("late");
        });
    });

    it("keeps chatting when the device's storage is full", async () => {
        const { chat } = open();
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("full");
        });
        answer = refuseWords("first");
        chat.sendMessage("first");
        await settle();
        chat.sendMessage("second");
        await settle();
        expect(words(chat)).toEqual(["first"]);
        expect(bodies()).toEqual(["first", "second"]);
        vi.restoreAllMocks();
    });

    it("stays when the chat's list is built again after a gap", async () => {
        const { chat, room } = open();
        answer = () => "refuse";
        chat.sendMessage("hello");
        await settle();
        room.resetLiveTimeline("back", undefined);
        await settle();
        expect(words(chat)).toEqual(["hello"]);
    });

    const forward: ForwardMaterial = { kind: "text", words: "passed on", files: [] };
    const [note] = files("voice.png") as unknown as File[];
    it.each([
        ["a voice note", (chat: MatrixChatRoom) => chat.sendVoiceNote(note, { duration: 1, waveform: [1] })],
        ["words that must be confirmed", (chat: MatrixChatRoom) => chat.sendMessageConfirmed("hi")],
        ["a forward", (chat: MatrixChatRoom) => chat.sendForwardOrThrow(forward, "")],
        ["a file from Send to", (chat: MatrixChatRoom) => chat.sendFileOrThrow(note)],
        ["a Brick's starter", (chat: MatrixChatRoom) => chat.sendStarter("hi", "ideas")],
        ["an App signal", (chat: MatrixChatRoom) => chat.sendAppConnected({ app: "a", name: "A" })],
    ])("shows no Not sent for %s, which says so itself, and blocks nothing", async (_what, send) => {
        const { chat, room } = open();
        answer = () => "refuse";
        await expect(send(chat)).rejects.toThrow("403");
        expect(rows(chat)).toEqual([]);
        expect(room.getPendingEvents()).toHaveLength(0);
        answer = () => "take";
        chat.sendMessage("next");
        await settle();
        expect(bodies()[bodies().length - 1]).toBe("next");
    });

    it("tries a refused forward again as the same event", async () => {
        const { chat } = open();
        const material: ForwardMaterial = { kind: "text", words: "passed on", files: [] };
        answer = () => "refuse";
        await expect(chat.sendForwardOrThrow(material, "")).rejects.toThrow("403");
        answer = () => "take";
        await chat.sendForwardOrThrow(material, "");
        expect(requests).toHaveLength(2);
        expect(requests[1].txnId).toBe(requests[0].txnId);
    });

    it("tries a voice note again as the same event, without a second upload, once the answer was lost", async () => {
        const { chat, client } = open();
        const upload = vi.spyOn(client, "uploadContent");
        const [recorded] = files("voice.png") as unknown as File[];
        const send = () => chat.sendVoiceNote(recorded, { duration: 1, waveform: [1] });
        answer = () => "offline";
        await expect(send()).rejects.toThrow();
        await expect(send()).rejects.toThrow();
        answer = () => "take";
        await send();
        expect(requests).toHaveLength(3);
        expect(new Set(requests.map((request) => request.txnId)).size).toBe(1);
        expect(upload).toHaveBeenCalledTimes(1);
    });

    it("does not send a voice note again when its copy came back after the failure", async () => {
        const { chat, room } = open();
        const [recorded] = files("voice.png") as unknown as File[];
        const send = () => chat.sendVoiceNote(recorded, { duration: 1, waveform: [1] });
        answer = () => "offline";
        await expect(send()).rejects.toThrow();
        await echo(room, requests[0]);
        await settle();
        answer = () => "take";
        await send();
        expect(requests).toHaveLength(1);
        expect(listed(chat)).toEqual(["Voice message"]);
    });

    it("sends the same confirmed words again as a new message once the first went", async () => {
        const { chat } = open();
        await chat.sendMessageConfirmed("yes");
        await chat.sendMessageConfirmed("yes");
        expect(new Set(requests.map((request) => request.txnId)).size).toBe(2);
    });

    it.each([
        [
            "edit",
            (client: ReturnType<typeof open>["client"]) =>
                client.sendEvent(ROOM_ID, EventType.RoomMessage, {
                    msgtype: "m.text",
                    body: "* new",
                    "m.relates_to": { rel_type: "m.replace", event_id: "$old" },
                } as never),
        ],
        [
            "reaction",
            (client: ReturnType<typeof open>["client"]) =>
                client.sendEvent(ROOM_ID, EventType.Reaction, {
                    "m.relates_to": { rel_type: "m.annotation", event_id: "$old", key: "+" },
                } as never),
        ],
        ["deletion", (client: ReturnType<typeof open>["client"]) => client.redactEvent(ROOM_ID, "$old")],
    ])("lets a refused %s block nothing and keeps no row for it", async (_what, send) => {
        const { chat, room, client } = open();
        answer = () => "refuse";
        await expect(send(client)).rejects.toThrow("403");
        expect(rows(chat)).toEqual([]);
        expect(room.getPendingEvents()).toHaveLength(0);
        answer = () => "take";
        chat.sendMessage("next");
        await settle();
        expect(bodies()[bodies().length - 1]).toBe("next");
    });

    it("from a Brick's card waits for Try again and resolves when that goes", async () => {
        const { chat, room } = open();
        answer = () => "refuse";
        const notSent = vi.fn();
        let done = false;
        const sending = chat.sendMessageTracked("carry on", notSent).then(() => (done = true));
        await settle();
        expect(notSent).toHaveBeenCalledTimes(1);
        expect(words(chat)).toEqual(["carry on"]);
        expect(done).toBe(false);
        answer = () => "take";
        rows(chat)[0].unsent!.retry();
        await sending;
        await echo(room, requests[1]);
        await settle();
        expect(rows(chat)).toEqual([]);
    });

    it("from a Brick's card rejects when the person deletes it", async () => {
        const { chat } = open();
        answer = () => "refuse";
        const sending = chat.sendMessageTracked("carry on");
        const outcome = expect(sending).rejects.toThrow("403");
        await settle();
        rows(chat)[0].unsent!.discard();
        await outcome;
        expect(rows(chat)).toEqual([]);
    });
});
