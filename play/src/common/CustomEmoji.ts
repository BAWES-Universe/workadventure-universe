/**
 * A universe's own emoji travels as its name between colons (":karak:"), in chat text, reactions and emotes above
 * avatars: never as an address. Each screen draws it from the list of the universe it is in.
 */
const CUSTOM_EMOJI = /^:([a-z0-9_]{2,32}):$/;

/** The name in ":name:", or undefined for anything else. */
export function customEmojiName(value: string): string | undefined {
    return CUSTOM_EMOJI.exec(value)?.[1];
}

/** Which emoji of which universe a name stands for, so that another universe does not draw its own of that name. */
export interface EmojiOrigin {
    id?: string;
    universeId?: string;
    /** A copy of the picture on the chat's server, for someone in another universe. A reaction and a forward carry it. */
    mxc?: string;
}

/** The most emojis of one message, or of one part of a forward, that are told apart. The rest read as their names. */
export const MAX_EMOJIS_PER_MESSAGE = 50;

/** The largest picture sent to be made into an emoji; Orbit resizes it. */
export const MAX_EMOJI_UPLOAD_BYTES = 5 * 1024 * 1024;

/**
 * Where the words name an emoji that `known` accepts. A name that is not accepted gives up its closing colon, which
 * may open the next one (":nope:tea:").
 */
export function findEmojiNames(
    words: string,
    known: (name: string) => boolean
): { name: string; start: number; end: number }[] {
    const name = /:([a-z0-9_]{2,32}):/g;
    const found: { name: string; start: number; end: number }[] = [];
    for (let match = name.exec(words); match; match = name.exec(words)) {
        const end = match.index + match[0].length;
        if (known(match[1])) found.push({ name: match[1], start: match.index, end });
        else name.lastIndex = end - 1;
    }
    return found;
}

/**
 * The one emoji that everyone on a reaction meant, with a copy of its picture if any of them sent one. Undefined when
 * they meant different ones of that name, or one of them did not say.
 */
export function sharedEmoji(origins: readonly (EmojiOrigin | undefined)[]): EmojiOrigin | undefined {
    const [first] = origins;
    if (!first?.id || !first.universeId) return undefined;
    if (origins.some((origin) => origin?.id !== first.id || origin?.universeId !== first.universeId)) return undefined;
    const mxc = origins.find((origin) => origin?.mxc)?.mxc;
    return { id: first.id, universeId: first.universeId, ...(mxc ? { mxc } : {}) };
}
