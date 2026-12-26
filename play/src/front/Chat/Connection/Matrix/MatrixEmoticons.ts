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

/** Which emoji of which universe each name in the message is, so that one removed later shows as its name there. */
export const UNIVERSE_EMOJIS_KEY = "com.bawes.emojis";

/** One custom emoji of a received message. */
export interface MessageEmoticon {
    /** The picture on the chat's server. */
    mxc: string;
    id?: string;
    universeId?: string;
    /** The downloaded picture, once there is one. */
    url?: string;
}

const NAME = /:([a-z0-9_]{2,32}):/g;

/** The universe's emojis that the words name. */
export function universeEmojisIn(words: string): CustomEmoji[] {
    const byName = get(universeEmojisByName);
    const found = new Map<string, CustomEmoji>();
    NAME.lastIndex = 0;
    for (let match = NAME.exec(words); match; match = NAME.exec(words)) {
        const emoji = byName.get(match[1]);
        if (emoji) found.set(emoji.name, emoji);
        else NAME.lastIndex = match.index + match[0].length - 1;
    }
    return [...found.values()];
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
    const formatted = words.replace(/\n/g, "<br>").replace(NAME, (typed, name: string) => {
        const picture = pictures.get(name);
        return picture
            ? `<img data-mx-emoticon src="${picture.mxc}" alt="${typed}" title="${typed}" height="32">`
            : typed;
    });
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
    const known = content[UNIVERSE_EMOJIS_KEY] as Record<string, { id?: unknown; universeId?: unknown }> | undefined;
    const template = document.createElement("template");
    template.innerHTML = formatted;
    const found: Record<string, MessageEmoticon> = {};
    for (const picture of template.content.querySelectorAll("img[data-mx-emoticon]")) {
        const mxc = picture.getAttribute("src") ?? "";
        const name = /^:?([a-z0-9_]{2,32}):?$/.exec(picture.getAttribute("alt") ?? "")?.[1];
        if (!name || !mxc.startsWith("mxc://")) continue;
        const { id, universeId } = (Object.prototype.hasOwnProperty.call(known ?? {}, name) && known?.[name]) || {};
        found[name] = {
            mxc,
            ...(typeof id === "string" ? { id } : {}),
            ...(typeof universeId === "string" ? { universeId } : {}),
        };
    }
    return Object.keys(found).length > 0 ? found : undefined;
}

/** Formatted words with each emoji picture back as its name, for where the formatted words are the words shown. */
export function emoticonsAsNames(formatted: string): string {
    return formatted.replace(/<img\b[^>]*\bdata-mx-emoticon\b[^>]*>/gi, (picture) => {
        return /\balt="(:?[a-z0-9_]{2,32}:?)"/.exec(picture)?.[1] ?? "";
    });
}
