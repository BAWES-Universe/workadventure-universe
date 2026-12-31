import { describe, expect, it, vi } from "vitest";
import { readable } from "svelte/store";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = { ADMIN_URL: "https://orbit.test" };
});
vi.mock("../../../Artifacts/ArtifactApi", () => ({
    artifactLink: (id: string) => (id === "no-orbit" ? undefined : `https://orbit.test/a/${id}`),
}));

import type { ChatMessage, ChatMessageContent, ChatMessageType } from "../../Connection/ChatConnection";
import {
    FORWARDED_KEY,
    MAX_FORWARD_CHATS,
    MAX_FORWARD_FILES,
    MAX_FORWARD_NOTE,
    cleanNote,
    forwardEach,
    forwardFallbackBody,
    forwardMaterialOf,
    forwardTextContent,
    PartialForwardError,
    readForwarded,
    wordsTooLong,
} from "../forward";

function content(partial: Partial<ChatMessageContent>): ChatMessageContent {
    return { body: "", url: undefined, urls: undefined, filename: undefined, fileNames: undefined, ...partial };
}

function message(type: ChatMessageType, extra: Partial<ChatMessage> = {}): ChatMessage {
    return { id: "m1", type, content: readable(content({})), ...extra } as unknown as ChatMessage;
}

describe("what a message forwards", () => {
    it("is the words of a text or a nearby line", () => {
        expect(forwardMaterialOf(message("text"), content({ body: "Hello **there**" }))).toEqual({
            kind: "text",
            words: "Hello **there**",
            files: [],
        });
        expect(forwardMaterialOf(message("proximity"), content({ body: "Hi all" }))?.kind).toBe("text");
    });

    it("forwards a reply that carried cards with none of its links previewed", () => {
        const carded = { ...message("text"), wordsOutsideCards: "" };
        expect(forwardMaterialOf(carded, content({ body: "Lamp · shop.com · https://a.example/x" }))?.words).toBe(
            "Lamp · <https://shop.com> · <https://a.example/x>"
        );
    });

    it("is a document when the words are only the link to one (pasted, or forwarded on), so the same check of who can open it runs", () => {
        const link = "https://orbit.test/a/0b7c1d2e-1111-4222-8333-944455556666";
        const material = forwardMaterialOf(message("text"), content({ body: ` ${link}\n` }));
        expect(material).toEqual({
            kind: "document",
            words: link,
            files: [],
            document: { id: "0b7c1d2e-1111-4222-8333-944455556666", version: 0, title: link, link },
        });
        // A forwarded document arrives as plain words with the link in its field: forwarded on again, it is a document again
        const again = forwardMaterialOf(
            message("text"),
            content({ body: `Forwarded:\n> ${link}`, forwarded: { note: "", words: link } })
        );
        expect(again?.kind).toBe("document");
    });

    it("is a document too when the link is sent in a nearby chat", () => {
        const link = "https://orbit.test/a/0b7c1d2e-1111-4222-8333-944455556666";
        expect(forwardMaterialOf(message("proximity"), content({ body: link }))?.kind).toBe("document");
    });

    it("keeps the words exactly as written: code and symbols are not read as markup", () => {
        const words = "Use <b>bold</b> and &copy; in `a < b && c`";
        expect(forwardMaterialOf(message("text"), content({ body: ` ${words}\n` }))?.words).toBe(words);
    });

    it("is plain words when a link has words around it, or is not Universe's own address", () => {
        const link = "https://orbit.test/a/0b7c1d2e-1111-4222-8333-944455556666";
        expect(forwardMaterialOf(message("text"), content({ body: `Look at ${link}` }))?.kind).toBe("text");
        expect(
            forwardMaterialOf(
                message("text"),
                content({ body: "https://elsewhere.test/a/0b7c1d2e-1111-4222-8333-944455556666" })
            )?.kind
        ).toBe("text");
    });

    it("is nothing for a text with no words", () => {
        expect(forwardMaterialOf(message("text"), content({ body: "   " }))).toBeUndefined();
    });

    it("is a picture, with its caption as the words", () => {
        const picture = content({ body: "Sunset", url: "blob:a", filename: "a.jpg" });
        expect(forwardMaterialOf(message("image"), picture)).toEqual({
            kind: "photos",
            words: "Sunset",
            files: [{ url: "blob:a", name: "a.jpg" }],
        });
    });

    it("is a document file under its name, and a gallery as several files", () => {
        const doc = content({ body: "notes.pdf", url: "blob:n", filename: "notes.pdf" });
        expect(forwardMaterialOf(message("file"), doc)).toEqual({
            kind: "files",
            words: "",
            files: [{ url: "blob:n", name: "notes.pdf" }],
        });
        const gallery = content({
            url: "https://x.test/a.jpg",
            urls: ["https://x.test/b.jpg"],
            fileNames: ["a.jpg", "b.jpg"],
        });
        const found = forwardMaterialOf(message("gallery"), gallery);
        expect(found?.kind).toBe("photos");
        expect(found?.files).toHaveLength(2);
    });

    it("keeps a voice message's length and shape", () => {
        const voice = content({
            body: "Voice message",
            url: "blob:v",
            isVoice: true,
            voiceDuration: 3,
            voiceWaveform: [0.5],
        });
        expect(forwardMaterialOf(message("audio"), voice)).toMatchObject({
            kind: "voice",
            voice: { duration: 3, waveform: [0.5] },
        });
        expect(forwardMaterialOf(message("audio"), content({ url: "blob:s", filename: "song.mp3" }))?.kind).toBe(
            "audio"
        );
        expect(forwardMaterialOf(message("video"), content({ url: "blob:c", filename: "clip.mp4" }))?.kind).toBe(
            "video"
        );
    });

    it("is nothing for a picture or file that has not loaded yet", () => {
        expect(forwardMaterialOf(message("image"), content({ body: "a.jpg", filename: "a.jpg" }))).toBeUndefined();
    });

    it("is nothing for more files than a Brick is given", () => {
        const urls = Array.from({ length: MAX_FORWARD_FILES + 1 }, (_, index) => `blob:${index}`);
        expect(forwardMaterialOf(message("gallery"), content({ url: urls[0], urls: urls.slice(1) }))).toBeUndefined();
    });

    it("is a document card's link, with what the sheet needs to check who can open it", () => {
        const card = message("text", {
            artifact: { id: "d1", version: 3, title: "Trip plan", kind: "markdown", maker: undefined },
        });
        expect(forwardMaterialOf(card, content({ body: "Here you go" }))).toEqual({
            kind: "document",
            words: "https://orbit.test/a/d1",
            files: [],
            document: { id: "d1", version: 3, title: "Trip plan", link: "https://orbit.test/a/d1" },
        });
        const nowhere = message("text", {
            artifact: { id: "no-orbit", version: 1, title: "x", kind: "markdown", maker: undefined },
        });
        expect(forwardMaterialOf(nowhere, content({ body: "x" }))).toBeUndefined();
    });

    it("forwards a forwarded message's words again, not the first forwarder's note", () => {
        const again = content({ body: "", forwarded: { note: "Mine", words: "The original words" } });
        expect(forwardMaterialOf(message("text"), again)?.words).toBe("The original words");
        const file = content({
            body: "q3.pdf",
            filename: "q3.pdf",
            url: "blob:q",
            forwarded: { note: "See", words: "Numbers" },
        });
        expect(forwardMaterialOf(message("file"), file)).toMatchObject({ kind: "files", words: "Numbers" });
    });
});

describe("a gallery with a file that waits for a tap", () => {
    it("is not forwarded without it", () => {
        const ready = { url: "https://f.test/small.pdf", urls: [], fileNames: ["small.pdf"] };
        const large = content({ filename: "large.pdf", loadFile: () => undefined });
        expect(forwardMaterialOf(message("gallery"), content(ready))?.files).toHaveLength(1);
        expect(forwardMaterialOf(message("gallery"), content({ ...ready, deferredFiles: [large] }))).toBeUndefined();
    });
});

describe("the forwarded event", () => {
    it("writes the plain form older apps show: that it was forwarded, the words quoted, then the note", () => {
        expect(forwardFallbackBody("My note", "line one\nline two", "")).toBe(
            "Forwarded:\n> line one\n> line two\n\nMy note"
        );
        expect(forwardFallbackBody("", "only words", "")).toBe("Forwarded:\n> only words");
        expect(forwardFallbackBody("", "", "a.png")).toBe("a.png");
    });

    it("is one text event with the field and no relation", () => {
        const event = forwardTextContent({ kind: "text", words: "hi", files: [] }, "note");
        expect(event).toEqual({
            msgtype: "m.text",
            body: "Forwarded:\n> hi\n\nnote",
            [FORWARDED_KEY]: { v: 1, note: "note", words: "hi" },
            // Words that were forwarded mention nobody
            "m.mentions": {},
        });
    });

    it("cleans the note: trimmed and kept to its limit", () => {
        expect(cleanNote("  hi  ")).toBe("hi");
        expect(cleanNote("x".repeat(MAX_FORWARD_NOTE + 50))).toHaveLength(MAX_FORWARD_NOTE);
    });

    it("measures words in bytes, so a long text in another script is not let through", () => {
        expect(wordsTooLong({ words: "a".repeat(22_000) })).toBe(false);
        expect(wordsTooLong({ words: "a".repeat(22_001) })).toBe(true);
        expect(wordsTooLong({ words: "é".repeat(11_001) })).toBe(true);
    });

    it("measures the event with the note in it too: words that fit alone can fail to fit with a long note", () => {
        const words = "a".repeat(22_000);
        expect(wordsTooLong({ words }, "")).toBe(false);
        // The note goes in the event twice, and quotation marks are twice their length there
        expect(wordsTooLong({ words }, '"'.repeat(1_000))).toBe(true);
        expect(wordsTooLong({ words: "a".repeat(10_000) }, "n".repeat(1_000))).toBe(false);
        // Only the note as it is sent counts: trimmed, and cut to its limit
        expect(wordsTooLong({ words }, `${" ".repeat(5_000)}hi`)).toBe(false);
    });

    it("measures the event as it is written too: quotation marks and line breaks are twice their length there, in both forms", () => {
        expect(wordsTooLong({ words: '"'.repeat(20_000) })).toBe(true);
        expect(wordsTooLong({ words: "\n".repeat(20_000) })).toBe(true);
        expect(wordsTooLong({ words: '"'.repeat(10_000) })).toBe(false);
    });
});

describe("what is read from an event", () => {
    it("reads the field and checks every part", () => {
        expect(readForwarded({ [FORWARDED_KEY]: { v: 1, note: "n", words: "w" } })).toEqual({ note: "n", words: "w" });
        expect(readForwarded({ [FORWARDED_KEY]: { v: 1, note: 3, words: undefined } })).toEqual({
            note: "",
            words: "",
        });
        expect(readForwarded({ [FORWARDED_KEY]: { v: 2, note: "n", words: "w" } })).toBeUndefined();
        expect(readForwarded({ [FORWARDED_KEY]: "x" })).toBeUndefined();
        // A carried picture is kept only when it is on the chat's own media
        const tea = (mxc: string) => ({ tea: { id: "t", universeId: "u", mxc } });
        const read = readForwarded({
            [FORWARDED_KEY]: {
                v: 1,
                words: ":tea:",
                wordsEmojis: tea("mxc://chat.test/t"),
                noteEmojis: tea("https://track.example/t.png"),
            },
        });
        expect(read?.wordsEmojis).toEqual(tea("mxc://chat.test/t"));
        expect(read?.noteEmojis).toEqual({ tea: { id: "t", universeId: "u" } });
        expect(readForwarded(undefined)).toBeUndefined();
        expect(readForwarded({})).toBeUndefined();
    });

    it("cuts what is too long to size", () => {
        const read = readForwarded({ [FORWARDED_KEY]: { v: 1, note: "n".repeat(99_999), words: "w".repeat(99_999) } });
        expect(read?.note.length).toBeLessThanOrEqual(MAX_FORWARD_NOTE * 4);
        expect(read?.words.length).toBe(60_000);
    });
});

describe("forwarding to several chats", () => {
    it("goes to each chat in the order given, once", async () => {
        const order: string[] = [];
        const outcome = await forwardEach(["a", "b", "a", "c"], (id) => {
            order.push(id);
            return Promise.resolve();
        });
        expect(order).toEqual(["a", "b", "c"]);
        expect(outcome).toEqual({ sent: ["a", "b", "c"], failed: [], partial: [] });
    });

    it("says which chats failed, and goes on to the next after one that failed", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const outcome = await forwardEach(["a", "b", "c"], (id) =>
            id === "b" ? Promise.reject(new Error("offline")) : Promise.resolve()
        );
        expect(outcome).toEqual({ sent: ["a", "c"], failed: ["b"], partial: [] });
    });

    it("names a chat that got only part of its files apart from one that got none", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const outcome = await forwardEach(["a", "b", "c"], (id) => {
            if (id === "b") return Promise.reject(new PartialForwardError(new Error("offline")));
            if (id === "c") return Promise.reject(new Error("offline"));
            return Promise.resolve();
        });
        expect(outcome).toEqual({ sent: ["a"], failed: ["b", "c"], partial: ["b"] });
    });

    it("never sends to more than five: the rest are counted as not sent", async () => {
        const send = vi.fn(() => Promise.resolve());
        const ids = ["1", "2", "3", "4", "5", "6", "7"];
        const outcome = await forwardEach(ids, send);
        expect(send).toHaveBeenCalledTimes(MAX_FORWARD_CHATS);
        expect(outcome.sent).toEqual(["1", "2", "3", "4", "5"]);
        expect(outcome.failed).toEqual(["6", "7"]);
    });
});

describe("the emojis a forward's words name", () => {
    it("keeps the ones the message said, so another universe does not draw its own", () => {
        const karak = { mxc: "mxc://chat.test/karak", id: "k1", universeId: "u2" };
        const material = forwardMaterialOf(message("text"), content({ body: ":karak:", emoticons: { karak } }));
        // With the message's own copy of the picture, for a chat read in yet another universe
        expect(material?.emojis).toEqual({ karak: { id: "k1", universeId: "u2", mxc: "mxc://chat.test/karak" } });
        expect(material?.emojisFromHere).toBeUndefined();
    });

    it("says words from nearby mean the emojis of the universe they were said in", () => {
        const material = forwardMaterialOf(message("proximity"), content({ body: ":karak:", universeEmoji: true }));
        expect(material?.emojisFromHere).toBe(true);
    });

    it("reads them back off a forward, and drops what is not an emoji", () => {
        const origin = { id: "k1", universeId: "u2" };
        const read = readForwarded({
            "universe.forwarded": { v: 1, note: "", words: ":karak:", wordsEmojis: { karak: origin, bad: 4 } },
        });
        expect(read).toEqual({ note: "", words: ":karak:", wordsEmojis: { karak: origin } });
    });
});
