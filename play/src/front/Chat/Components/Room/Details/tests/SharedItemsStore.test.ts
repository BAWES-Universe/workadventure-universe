import { describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import type { ChatMessage, ChatMessageContent, ChatRoom } from "../../../../Connection/ChatConnection";
import { sharedItemsStore } from "../SharedItemsStore";

vi.mock("../../../../../Enum/EnvironmentVariable", () => ({ UPLOADER_URL: "https://uploader.example.com" }));
// Only the nearby chat joins in what was kept on the account.
vi.mock("../NearbySavedStore", () => ({ nearbySavedFor: () => undefined }));
vi.mock("../../../../Connection/Proximity/ProximityChatRoom", () => ({ ProximityChatRoom: class {} }));

import { ProximityChatRoom } from "../../../../Connection/Proximity/ProximityChatRoom";
import { selectedProximitySessionStore } from "../../../../Stores/ProximitySessionStore";

/** A message whose content counts who listens, as a Matrix message counts it as shown while anyone does. */
function countedMessage(id: string, body: string) {
    let listeners = 0;
    const content = writable<ChatMessageContent>(
        { body, url: undefined, urls: undefined, filename: undefined, fileNames: undefined },
        () => {
            listeners++;
            return () => listeners--;
        }
    );
    const message = {
        id,
        type: "text",
        content,
        isDeleted: writable(false),
        sharedFile: undefined,
    } as unknown as ChatMessage & { type: string };
    return { message, content, listeners: () => listeners };
}

describe("what a chat shared, kept up to date", () => {
    it("lets go of a message that turns out to be an image once decrypted, before it would download", () => {
        const late = countedMessage("$late", "");
        const room = { messages: writable([late.message]) } as unknown as ChatRoom;
        const unsubscribe = sharedItemsStore(room).subscribe(() => undefined);
        expect(late.listeners()).toBe(1);

        late.message.type = "image";
        late.content.set({
            body: "door.png",
            url: undefined,
            urls: undefined,
            filename: "door.png",
            fileNames: undefined,
        });

        expect(late.listeners()).toBe(0);
        unsubscribe();
    });

    it("lists the files of a gallery of one send each as its own picture or file, and drops one that is deleted", () => {
        const file = (id: string, type: string, name: string) => ({
            id,
            type,
            content: writable<ChatMessageContent>({
                body: name,
                url: `blob:${id}`,
                urls: undefined,
                filename: name,
                fileNames: undefined,
            }),
            isDeleted: writable(false),
            sharedFile: { name, size: 10, voice: false },
            date: null,
            isMyMessage: false,
        });
        const first = file("$a", "image", "a.png");
        const second = file("$b", "file", "b.pdf");
        const third = file("$c", "image", "c.png");
        // The gallery is the message of the first file, which lists each file it holds as the single file it is
        const gallery = {
            id: "$a",
            type: "gallery",
            content: writable<ChatMessageContent>({
                body: "",
                url: undefined,
                urls: undefined,
                filename: undefined,
                fileNames: undefined,
            }),
            isDeleted: first.isDeleted,
            galleryMessages: [first, second, third],
        } as unknown as ChatMessage;
        const room = { messages: writable([gallery]) } as unknown as ChatRoom;
        const shared = sharedItemsStore(room);
        const unsubscribe = shared.subscribe(() => undefined);

        // Newest first, each in the tab of its own kind
        expect(get(shared).media.map((item) => item.name)).toEqual(["c.png", "a.png"]);
        expect(get(shared).files.map((item) => item.name)).toEqual(["b.pdf"]);

        second.isDeleted.set(true);

        expect(get(shared).files).toEqual([]);
        expect(get(shared).media).toHaveLength(2);
        unsubscribe();
    });

    it("lists links from the forwarded words and the sender's note even when the body is empty", () => {
        const text = countedMessage("$copy", "");
        const room = { messages: writable([text.message]) } as unknown as ChatRoom;
        text.content.update((content) => ({
            ...content,
            forwarded: { words: "See https://example.com/one", note: "And https://example.com/two" },
        }));
        expect(
            get(sharedItemsStore(room))
                .links.map((link) => link.url)
                .sort()
        ).toEqual(["https://example.com/one", "https://example.com/two"]);
    });

    it("follows a text's edits", () => {
        const text = countedMessage("$text", "nothing yet");
        const room = { messages: writable([text.message]) } as unknown as ChatRoom;
        const shared = sharedItemsStore(room);
        const unsubscribe = shared.subscribe(() => undefined);

        text.content.update((content) => ({ ...content, body: "see https://bawes.net" }));

        expect(get(shared).links.map((link) => link.url)).toEqual(["https://bawes.net"]);
        unsubscribe();
        expect(text.listeners()).toBe(0);
    });

    it("lists only the proximity conversation the chat shows (#1615)", () => {
        const github = countedMessage("$github", "see https://github.com/Leonxlnx/taste-skill");
        const sales = countedMessage("$sales", "and https://bawes.net/leads");
        const room = Object.assign(new (ProximityChatRoom as unknown as new () => ProximityChatRoom)(), {
            messages: writable([github.message, sales.message]),
            sessions: writable([
                { id: "stay-github", stayIds: ["stay-github"], messages: [github.message] },
                { id: "stay-sales", stayIds: ["stay-sales"], messages: [sales.message] },
            ]),
        }) as unknown as ChatRoom;
        const shared = sharedItemsStore(room);
        const unsubscribe = shared.subscribe(() => undefined);

        selectedProximitySessionStore.set("stay-github");
        expect(get(shared).links.map((link) => link.url)).toEqual(["https://github.com/Leonxlnx/taste-skill"]);
        selectedProximitySessionStore.set("stay-sales");
        expect(get(shared).links.map((link) => link.url)).toEqual(["https://bawes.net/leads"]);
        // The whole timeline: everything.
        selectedProximitySessionStore.set(undefined);
        expect(get(shared).links).toHaveLength(2);
        unsubscribe();
    });
});
