/**
 * Limits of a Brick reply with cards (`universe.blocks`, version 1).
 *
 * The visible limits follow what the big messaging platforms already enforce for bot cards (the sources are in the
 * build brief, `a2ui-6-dec/reply-cards-build-brief.md`, section 6). They exist so that a Brick cannot flood a chat with
 * oversized cards; a normal reply never comes near them. The internal caps below the line are safety caps, not product
 * choices. Text is counted in user-perceived characters (graphemes), and also in bytes.
 */

/**
 * Items in one card: 8 (OpenAI Apps SDK UI guidelines: 3 to 8 per carousel). A shortlist is 2 to 8 items; one item is not a
 * choice and is a facts card instead. 8 is a ceiling, not a target: a Brick offers about three well-chosen options.
 */
export const MAX_ITEMS_PER_CARD = 8;
/** Fewest items of a shortlist. A single item is read as words, not drawn as a list to choose from. */
export const MIN_SHORTLIST_ITEMS = 2;
/** Cards in one reply (Teams: ten cards per message). Further cards stay as ordinary text. */
export const MAX_CARDS_PER_REPLY = 10;
/** Pictures in one reply, at most one per item: one full shortlist. A picture over the cap is left out and its tile shows. */
export const MAX_PICTURES_PER_REPLY = 8;
/** A title, in characters (Slack header: 150). The game shows at most two lines of it. */
export const MAX_TITLE_CHARS = 150;
/** A caption, a source, a price, a label or a value: one short line (WhatsApp list row description: 72). */
export const MAX_CAPTION_CHARS = 72;
/**
 * Buttons on one item: one, "I prefer this" (OpenAI Apps SDK UI guidelines: one call to action per item). The item's title and
 * shop are one real link, not a button. There is no field for more; this is the number the game draws.
 */
export const MAX_BUTTONS_PER_ITEM = 1;
/** The longest side of a card picture, in pixels (Teams inline card images: 1024). PNG, JPEG or a static GIF only. */
export const MAX_PICTURE_SIDE_PX = 1024;
/** All the text of one card, as its plain version, in characters (Discord embeds: 6000). */
export const MAX_CARD_TEXT_CHARS = 6000;

/* ---- Internal safety caps (not visible product choices) ---- */

/** A text field may not take more than this many bytes per character it is allowed (a family emoji is one character of 25 bytes). */
export const MAX_BYTES_PER_CHAR = 32;
/** A link, in characters. */
export const MAX_URL_CHARS = 2048;
/** An opaque id (a picture's media reference, a room, an App or a file), in characters. */
export const MAX_REF_CHARS = 300;
/** Entries in `segments`: each card with the words beside it, with room for cards over the cap that stay text. */
export const MAX_SEGMENTS = 4 * MAX_CARDS_PER_REPLY + 1;
/** Levels of objects and lists in `universe.blocks`. */
export const MAX_NESTING = 8;
/** Values (objects, lists, strings, numbers) in `universe.blocks`. */
export const MAX_NODES = 3000;
/**
 * The whole `universe.blocks` field as JSON, in bytes, and the body beside it. A Matrix event may not pass 65,536 bytes,
 * and an encrypted event grows by about a third (base64) plus its wrapper; the body's text is also inside the segments,
 * so the two together are about twice the words. 16,000 + 24,000 bytes leaves about 20% below the event limit once encrypted.
 */
export const MAX_BODY_BYTES = 16_000;
export const MAX_BLOCKS_BYTES = 24_000;

/** The line above a room card that says what the room is for ("Room to meet in"). */
export const MAX_ROOM_HEADING_CHARS = 60;
