import { MAX_EMOJIS_PER_MESSAGE } from "../../../common/CustomEmoji";
import type { EmojiOrigin } from "../../../common/CustomEmoji";
import type { SaveableFile } from "../Components/Room/MessageActions/messageActions";

/**
 * Forward (game, 8 Dec): the shape of a forwarded message on the wire. Nothing here reads a store or loads any of the game, so the chat
 * connection can read a forwarded message with it, and every rule can be unit tested.
 */

/** The forward went in part: some of its files are in the chat and the rest are not. Sent again, it carries on with the rest. */
export class PartialForwardError extends Error {
    constructor(cause: unknown) {
        super("Only part of the forward went", { cause });
        this.name = "PartialForwardError";
    }
}

/** The field a forwarded message carries. Namespaced: no other app writes it, and our client alone draws it. */
export const FORWARDED_KEY = "universe.forwarded";

/** Up to this many chats at once (WhatsApp and Discord use the same limit). */
export const MAX_FORWARD_CHATS = 5;

/** The most files one forward carries: a Brick is given at most ten files of one send. */
export const MAX_FORWARD_FILES = 10;

/**
 * The forwarded words, and the same words again in the plain-text form older apps show, must both fit one chat event (64 KB
 * in all). Words longer than this are not forwarded, never cut: a copy that is missing its end would mislead.
 */
export const MAX_FORWARD_WORDS_BYTES = 22_000;

/**
 * What the event's content may take up once written, with the forwarded words and the note in both forms (the field and the plain copy), their
 * quotes and line breaks escaped: a text of quotation marks is twice its length there. The chat server takes 64 KB for the whole event, and an
 * encrypted chat sends it larger by a third (and adds its envelope): 48 000 bytes of content stays under that.
 */
export const MAX_FORWARD_CONTENT_BYTES = 48_000;

/** The note the person adds is kept to this many characters. */
export const MAX_FORWARD_NOTE = 1000;

/** What a forwarded message says it is, read from the event. */
export interface Forwarded {
    /** What the person who forwarded it wrote with it. May be empty. */
    note: string;
    /** The forwarded words: the text itself, a file's caption, or the link to a document. May be empty for a file. */
    words: string;
    /** Which of a universe's own emojis the names in the words and in the note mean, by name. */
    wordsEmojis?: Record<string, EmojiOrigin>;
    noteEmojis?: Record<string, EmojiOrigin>;
}

/** What the event carries. `v` lets a later shape be told from this one. */
export interface ForwardedField extends Forwarded {
    v: 1;
}

export type ForwardKind = "text" | "photos" | "files" | "video" | "audio" | "voice" | "document";

/** A document's card in a chat: forwarded as a link to it, and only where that link would open. */
export interface ForwardDocument {
    id: string;
    version: number;
    title: string;
    link: string;
}

/** What is being forwarded, as the sheet and the sending need to see it. */
export interface ForwardMaterial {
    kind: ForwardKind;
    /** The words that go along: the text, a caption, or a document's link. */
    words: string;
    /** The files, forwarded as fresh files (a copy, never a link back to the original). */
    files: SaveableFile[];
    /** A voice message keeps its length and shape so it still plays as a voice message. */
    voice?: { duration: number; waveform: number[] | undefined };
    document?: ForwardDocument;
    /** Which emojis the words' names mean, as the message they come from said. */
    emojis?: Record<string, EmojiOrigin>;
    /** The words were said nearby, where a name means the emoji of the universe the person is in. */
    emojisFromHere?: boolean;
}

/** The part of a forward's field that says which emojis its names mean. */
export type ForwardedEmojis = Pick<Forwarded, "wordsEmojis" | "noteEmojis">;

const MAX_FIELD_WORDS = 60_000;

function byteLength(text: string): number {
    return new TextEncoder().encode(text).length;
}

/**
 * Whether the words are too long to travel: as they are, and (with the note, as it will be sent) as the event that carries them, which
 * has both twice: as the field and as the plain form.
 */
export function wordsTooLong(
    material: Pick<ForwardMaterial, "words">,
    note = "",
    emojis: ForwardedEmojis = {}
): boolean {
    if (byteLength(material.words) > MAX_FORWARD_WORDS_BYTES) return true;
    const content = forwardTextContent({ kind: "text", words: material.words, files: [] }, cleanNote(note), emojis);
    return byteLength(JSON.stringify(content)) > MAX_FORWARD_CONTENT_BYTES;
}

/** The note as it is sent: trimmed, and kept to its limit. */
export function cleanNote(note: string): string {
    return note.trim().slice(0, MAX_FORWARD_NOTE);
}

/** The field written on the event. */
export function forwardedField(note: string, words: string, emojis: ForwardedEmojis = {}): ForwardedField {
    return { v: 1, note, words, ...emojis };
}

/**
 * The plain words an app that does not know the field shows: that it was forwarded, the forwarded words quoted, then the
 * note. Our own client and the Bricks read the field, never this.
 */
export function forwardFallbackBody(note: string, words: string, fallbackName: string): string {
    const quoted =
        words === ""
            ? ""
            : words
                  .split("\n")
                  .map((line) => `> ${line}`)
                  .join("\n");
    const lines = ["Forwarded:", ...(quoted ? [quoted] : []), ...(note ? ["", note] : [])];
    // A file with no words and no note keeps its own name, as any file does
    return words === "" && note === "" ? fallbackName : lines.join("\n");
}

/** The event for forwarded words: one event, the note inside it, never a reply and never an edit. */
export function forwardTextContent(
    material: ForwardMaterial,
    note: string,
    emojis: ForwardedEmojis = {}
): Record<string, unknown> {
    return {
        msgtype: "m.text",
        body: forwardFallbackBody(note, material.words, ""),
        [FORWARDED_KEY]: forwardedField(note, material.words, emojis),
        // Nobody is mentioned by words that were forwarded: the plain copy carries a name or "@room", and no old push rule is to run on it
        "m.mentions": {},
    };
}

/**
 * The forwarded field of an event's content, or undefined when it has none (or has one that is not this shape). Written by
 * people's clients, so every part is checked and cut to size.
 */
export function readForwarded(content: Record<string, unknown> | undefined): Forwarded | undefined {
    const value = content?.[FORWARDED_KEY];
    if (!value || typeof value !== "object") return undefined;
    const { v, note, words, wordsEmojis, noteEmojis } = value as Record<string, unknown>;
    if (v !== 1) return undefined;
    const noteText = typeof note === "string" ? note.slice(0, MAX_FORWARD_NOTE * 4) : "";
    const wordsText = typeof words === "string" ? words.slice(0, MAX_FIELD_WORDS) : "";
    const emojis = { wordsEmojis: readOrigins(wordsEmojis), noteEmojis: readOrigins(noteEmojis) };
    return {
        note: noteText,
        words: wordsText,
        ...(emojis.wordsEmojis ? { wordsEmojis: emojis.wordsEmojis } : {}),
        ...(emojis.noteEmojis ? { noteEmojis: emojis.noteEmojis } : {}),
    };
}

function readOrigins(value: unknown): Record<string, EmojiOrigin> | undefined {
    if (!value || typeof value !== "object") return undefined;
    const origins: [string, EmojiOrigin][] = [];
    for (const [name, origin] of Object.entries(value).slice(0, MAX_EMOJIS_PER_MESSAGE)) {
        if (!origin || typeof origin !== "object") continue;
        const { id, universeId, mxc } = origin as Record<string, unknown>;
        if (typeof id !== "string" || typeof universeId !== "string") continue;
        const picture = typeof mxc === "string" && mxc.startsWith("mxc://") ? { mxc } : {};
        origins.push([name, { id, universeId, ...picture }]);
    }
    return origins.length > 0 ? Object.fromEntries(origins) : undefined;
}
