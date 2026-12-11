/**
 * Several files sent together in a direct, group or area chat stay ordinary Matrix messages, one per file, so every
 * app (and the server's tools) sees each of them. Each carries the tag our chat already writes on a send of several
 * files (`universe.send_group` names the send, `universe.send_total` says how many files it has), which lets our app
 * draw them as the one gallery nearby chat already shows. Apps that do not know the tag show plain messages.
 */

/** Names the files sent together (several files in one send): the bot server reads it to answer the whole send once. */
export const SEND_GROUP_KEY = "universe.send_group";
/** How many files the send has (the ones that uploaded): written on each file beside the send mark. */
export const SEND_TOTAL_KEY = "universe.send_total";

/** The bot server cuts a send's name to this length when it reads it (`bots/matrix/SendGroup.ts`); it is cut the same way here. */
export const SEND_GROUP_MAX = 100;
/** A send never has more files than this: a larger number written by another app is not believed (the composer sends far fewer). */
export const SEND_TOTAL_MAX = 100;

export interface MediaGroupTag {
    /** The same on every message of the send. */
    id: string;
    /** How many messages the send has. */
    total: number;
}

const MEDIA_MESSAGE_TYPES: ReadonlySet<unknown> = new Set(["m.image", "m.video", "m.audio", "m.file"]);

/**
 * The tag of a message, or undefined when it has none or it is not usable. A group is at least two files, and only a file
 * can be part of one: a voice message never is (it has its own player and its words are a transcript's), nor is any other message
 * that carries the mark.
 */
export function readMediaGroup(content: unknown): MediaGroupTag | undefined {
    if (typeof content !== "object" || content === null) return undefined;
    const record = content as Record<string, unknown>;
    if (!MEDIA_MESSAGE_TYPES.has(record.msgtype)) return undefined;
    if ("org.matrix.msc3245.voice" in record) return undefined;
    const id: unknown = record[SEND_GROUP_KEY];
    const total: unknown = record[SEND_TOTAL_KEY];
    if (typeof id !== "string" || id === "") return undefined;
    if (typeof total !== "number" || !Number.isInteger(total)) return undefined;
    if (total < 2 || total > SEND_TOTAL_MAX) return undefined;
    return { id: id.slice(0, SEND_GROUP_MAX), total };
}
