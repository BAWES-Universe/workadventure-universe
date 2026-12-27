// A universe's own emojis in a Matrix chat, the way other Matrix apps know them (MSC2545): the words keep ":name:",
// and the formatted words hold a picture kept on the chat's own server.
import type { MatrixClient } from "matrix-js-sdk";
import { get } from "svelte/store";
import {
    universeEmojiPicture,
    universeEmojis,
    universeEmojisByName,
} from "../../../Components/EmojiPicker/customEmoji";
import type { CustomEmoji } from "../../../Components/EmojiPicker/customEmoji";
import { findEmojiNames, MAX_EMOJIS_PER_MESSAGE } from "../../../../common/CustomEmoji";
import type { EmojiOrigin } from "../../../../common/CustomEmoji";
import type { ForwardedEmojis, ForwardMaterial } from "../../Forward/forwardWire";

/** Which emoji of which universe each name in the message is, so that one removed later shows as its name there. */
export const UNIVERSE_EMOJIS_KEY = "com.bawes.emojis";

/** One custom emoji of a received message. */
export interface MessageEmoticon extends EmojiOrigin {
    /** The picture on the chat's server. */
    mxc: string;
    /** The downloaded picture, once there is one. */
    url?: string;
}

/** The universe's emojis that the words name. */
export function universeEmojisIn(words: string): CustomEmoji[] {
    const byName = get(universeEmojisByName);
    const found = new Map<string, CustomEmoji>();
    for (const { name } of findEmojiNames(words, (candidate) => byName.has(candidate))) {
        const emoji = byName.get(name);
        if (emoji) found.set(name, emoji);
    }
    return [...found.values()];
}

/** Which of this universe's emojis the words name, by name. Undefined when they name none. */
export function emojiOriginsIn(words: string): Record<string, EmojiOrigin> | undefined {
    const universeId = get(universeEmojis)?.universeId;
    const named = universeEmojisIn(words).slice(0, MAX_EMOJIS_PER_MESSAGE);
    if (named.length === 0) return undefined;
    return Object.fromEntries(named.map(({ name, id }) => [name, { id, universeId }]));
}

/** Which emojis a forward says its names mean: the words' as their message said, the note's from where it is written. */
export function forwardEmojis(
    material: Pick<ForwardMaterial, "words" | "emojis" | "emojisFromHere">,
    note: string
): ForwardedEmojis {
    const wordsEmojis = material.emojisFromHere ? emojiOriginsIn(material.words) : material.emojis;
    const noteEmojis = emojiOriginsIn(note);
    return { ...(wordsEmojis ? { wordsEmojis } : {}), ...(noteEmojis ? { noteEmojis } : {}) };
}

/** What a reaction with one of the universe's own emojis says beside its name. */
export function reactionEmojiContent(key: string): Record<string, unknown> {
    const origins = emojiOriginsIn(key);
    return origins ? { [UNIVERSE_EMOJIS_KEY]: origins } : {};
}

const EMOTICON_NAME = /^:?([a-z0-9_]{2,32}):?$/;

/** The name an emoji picture gives in its words. Another app may give it without its colons. */
function emoticonName(picture: Element): string | undefined {
    return EMOTICON_NAME.exec(picture.getAttribute("alt") ?? "")?.[1];
}

function stored(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

/** A message waits this long for a picture, then goes with the name alone. */
const UPLOAD_WAIT_MS = 10_000;

function inTime<T>(work: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        const late = setTimeout(() => reject(new Error("Emoji picture upload took too long")), UPLOAD_WAIT_MS);
        work.then(resolve, reject).finally(() => clearTimeout(late));
    });
}

/** The emoji's picture on the chat's server, uploaded the first time it is used. */
async function pictureOnChatServer(client: MatrixClient, emoji: CustomEmoji): Promise<string> {
    const key = `emojiMxc:${client.getHomeserverUrl()}:${emoji.id}`;
    const known = stored(key);
    if (known?.startsWith("mxc://")) return known;
    const picture = await universeEmojiPicture(emoji.id);
    const { content_uri: mxc } = await client.uploadContent(picture, {
        type: "image/webp",
        name: `${emoji.name}.webp`,
    });
    try {
        localStorage.setItem(key, mxc);
    } catch {
        // Storage off or full: it is uploaded again another time
    }
    return mxc;
}

/**
 * What a message naming these emojis carries beside its words. `words` is the composer's text, already escaped as
 * HTML. An emoji whose picture cannot be uploaded stays as its name; none at all leaves the message as it was.
 */
export async function emoticonContent(
    client: MatrixClient,
    words: string,
    emojis: CustomEmoji[]
): Promise<Record<string, unknown> | undefined> {
    const universeId = get(universeEmojis)?.universeId;
    const pictures = new Map<string, { mxc: string; id: string }>();
    await Promise.all(
        emojis.map(async (emoji) => {
            try {
                pictures.set(emoji.name, { mxc: await inTime(pictureOnChatServer(client, emoji)), id: emoji.id });
            } catch (error) {
                console.warn(error);
            }
        })
    );
    if (pictures.size === 0) return undefined;
    const lines = words.replace(/\n/g, "<br>");
    let formatted = "";
    let kept = 0;
    for (const { name, start, end } of findEmojiNames(lines, (candidate) => pictures.has(candidate))) {
        const typed = lines.slice(start, end);
        const mxc = pictures.get(name)?.mxc;
        formatted += `${lines.slice(
            kept,
            start
        )}<img data-mx-emoticon src="${mxc}" alt="${typed}" title="${typed}" height="32">`;
        kept = end;
    }
    formatted += lines.slice(kept);
    return {
        format: "org.matrix.custom.html",
        formatted_body: formatted,
        [UNIVERSE_EMOJIS_KEY]: Object.fromEntries([...pictures].map(([name, { id }]) => [name, { id, universeId }])),
    };
}

/** The custom emojis a received message's content carries, by name. */
export function readEmoticons(content: Record<string, unknown>): Record<string, MessageEmoticon> | undefined {
    const formatted = content.formatted_body;
    if (typeof formatted !== "string" || !formatted.includes("data-mx-emoticon")) return undefined;
    const known = content[UNIVERSE_EMOJIS_KEY];
    const template = document.createElement("template");
    template.innerHTML = formatted;
    const found = new Map<string, MessageEmoticon>();
    for (const picture of template.content.querySelectorAll("img[data-mx-emoticon]")) {
        const mxc = picture.getAttribute("src") ?? "";
        const name = emoticonName(picture);
        if (!name || !mxc.startsWith("mxc://")) continue;
        // Each is downloaded: a message names only so many, and any after that read as their names
        if (!found.has(name) && found.size >= MAX_EMOJIS_PER_MESSAGE) continue;
        found.set(name, { mxc, ...originOf(known, name) });
    }
    return found.size > 0 ? Object.fromEntries(found) : undefined;
}

function originOf(known: unknown, name: string): EmojiOrigin {
    if (!known || typeof known !== "object" || !Object.prototype.hasOwnProperty.call(known, name)) return {};
    const { id, universeId } = ((known as Record<string, unknown>)[name] ?? {}) as Record<string, unknown>;
    return {
        ...(typeof id === "string" ? { id } : {}),
        ...(typeof universeId === "string" ? { universeId } : {}),
    };
}

/** Formatted words with each emoji picture back as its name, for where the formatted words are the words shown. */
export function emoticonsAsNames(formatted: string): string {
    if (!/data-mx-emoticon/i.test(formatted)) return formatted;
    // Parsed, never matched with a pattern: these words are whatever their sender wrote
    const template = document.createElement("template");
    template.innerHTML = formatted;
    for (const picture of template.content.querySelectorAll("img[data-mx-emoticon]")) {
        const name = emoticonName(picture);
        picture.replaceWith(name ? `:${name}:` : "");
    }
    return template.innerHTML;
}

/** The origin a reaction's or a forward's content gives for a name. */
export function readEmojiOrigin(content: Record<string, unknown>, name: string): EmojiOrigin {
    return originOf(content[UNIVERSE_EMOJIS_KEY], name);
}
