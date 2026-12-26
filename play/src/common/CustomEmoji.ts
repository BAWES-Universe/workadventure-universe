/**
 * A universe's own emoji travels as its name between colons (":karak:"), in chat text, reactions and emotes above
 * avatars: never as an address. Each screen draws it from the list of the universe it is in.
 */
const CUSTOM_EMOJI = /^:([a-z0-9_]{2,32}):$/;

/** The name in ":name:", or undefined for anything else. */
export function customEmojiName(value: string): string | undefined {
    return CUSTOM_EMOJI.exec(value)?.[1];
}

/** The largest picture sent to be made into an emoji; Orbit resizes it. */
export const MAX_EMOJI_UPLOAD_BYTES = 5 * 1024 * 1024;
