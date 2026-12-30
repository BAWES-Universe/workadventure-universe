// Bound the input before matching. Even family and subdivision flag emojis fit in 32 UTF-16 code units.
export const MAX_EMOTE_LENGTH = 32;

// Accept emoji bases with optional presentation/skin-tone modifiers and ZWJ sequences,
// country flags, keycaps and subdivision flags. Components alone (e.g. digits or ZWJ) are not emotes, except a skin
// tone on its own: the emoji menu's search offers those (e.g. "skin tone"), so players can send them.
const EMOJI_BASE = String.raw`\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?`;
const EMOJI_ONLY_REGEXP = new RegExp(
    String.raw`^(?:${EMOJI_BASE}(?:\u200D${EMOJI_BASE})*|\p{Emoji_Modifier}|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\u{1F3F4}[\u{E0061}-\u{E007A}]+\u{E007F})+$`,
    "u"
);

// A universe's own emoji, by name between colons: the pusher has checked it against the universe's list, and each
// screen draws only what its own list has. Never an address.
const CUSTOM_EMOJI_REGEXP = /^:[a-z0-9_]{2,32}:$/;

/** Only emoji sequences and a universe's own emoji names may be broadcast to players in the sender's zone. */
export function isValidEmote(emote: string): boolean {
    if (CUSTOM_EMOJI_REGEXP.test(emote)) return true;
    return emote.length > 0 && emote.length <= MAX_EMOTE_LENGTH && EMOJI_ONLY_REGEXP.test(emote);
}
