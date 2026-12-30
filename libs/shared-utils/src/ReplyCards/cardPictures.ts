import { MAX_PICTURES_PER_REPLY } from "./limits";
import { onlyAddsPictures } from "./pictureUpdate";
import { parseReplyBlocks, type ParsedReply } from "./parseReplyBlocks";
import { pictureSlots, picturesOf } from "./validateCard";
import type { ReplyBlocks, ReplyPicture } from "./types";

/**
 * The event a Brick sends after a reply with cards to give its shortlist items and compare columns their pictures. It is NOT a message: it has no body, no words and
 * no card, only references to pictures, and it points at the reply it belongs to (`m.relates_to`, a reference). A client that does not know
 * the event type does not show it (an unknown event type is not a message), so it keeps the reply as it was: the words and the tiles.
 */
export const CARD_PICTURES_EVENT = "app.universe.card_pictures";
export const CARD_PICTURES_VERSION = 1;

/** One picture for one entry: `segment` is the index in the reply's `universe.blocks.segments`, `item` the index of the shortlist item or compare column. */
export interface CardPictureEntry {
    segment: number;
    item: number;
    picture: ReplyPicture;
}

export interface CardPicturesContent {
    v: typeof CARD_PICTURES_VERSION;
    pictures: CardPictureEntry[];
    "m.relates_to": { rel_type: "m.reference"; event_id: string };
}

/** The content of the pictures event of the reply whose words are the event `wordsEventId`. */
export function buildCardPictures(wordsEventId: string, pictures: CardPictureEntry[]): CardPicturesContent {
    return {
        v: CARD_PICTURES_VERSION,
        pictures,
        "m.relates_to": { rel_type: "m.reference", event_id: wordsEventId },
    };
}

/** What the bot server found: the pictures that `after` has on shortlist items and compare columns and `before` did not, as entries. */
export function picturesBetween(before: ReplyBlocks, after: ReplyBlocks): CardPictureEntry[] {
    const entries: CardPictureEntry[] = [];
    after.segments.forEach((segment, index) => {
        const card = segment.card;
        const was = before.segments[index]?.card;
        if (!card || !was || card.kind !== was.kind) return;
        const earlier = pictureSlots(was);
        pictureSlots(card)?.forEach((item, position) => {
            if (item.picture && !earlier?.[position]?.picture) {
                entries.push({
                    segment: index,
                    item: position,
                    picture: { source: item.picture.source, media: item.picture.media },
                });
            }
        });
    });
    return entries;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const hasOnly = (record: Record<string, unknown>, keys: string[]): boolean =>
    Object.keys(record).every((key) => keys.includes(key));

const isIndex = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

/**
 * The reply as it reads once the pictures of `update` are added to it, or undefined when the update is anything but that. This is the one rule
 * both the bot server (before it sends the event) and the game (before it accepts one) apply, on top of the checks each does on its own (who sent
 * it, which reply it points at, which chat it is in).
 *
 * `body` and `blocks` are those of the reply's own message, exactly as that message carried them: the update cannot change a word, because it has
 * none, and nothing is read from it but picture references for shortlist items and compare columns. The result is read again with the one parser, and must have exactly one
 * more picture for each entry (so an entry for an item that already has a picture, two for one item, a reference that does not pass, or a reply that would
 * go past its picture cap is refused) and be the reply with only those pictures added.
 */
export function applyCardPictures(body: unknown, blocks: unknown, update: unknown): ParsedReply | undefined {
    if (!isRecord(update) || update.v !== CARD_PICTURES_VERSION || !Array.isArray(update.pictures)) return undefined;
    // Nothing but the version, the pictures and the pointer at the words: an event that carries anything else (a body, say) is not this event, so a later change
    // cannot send words along with the pictures by accident
    if (!hasOnly(update, ["v", "pictures", "m.relates_to"])) return undefined;
    const entries = update.pictures as unknown[];
    // Also the bound on the work: an event with more entries than a reply may hold is turned away before any entry is read
    if (entries.length < 1 || entries.length > MAX_PICTURES_PER_REPLY) return undefined;
    const before = parseReplyBlocks(body, blocks);
    if (!before.hasCards || !isRecord(blocks) || !Array.isArray(blocks.segments)) return undefined;
    // A copy to change: the message's own content is never touched
    const next = JSON.parse(JSON.stringify(blocks)) as ReplyBlocks;
    for (const entry of entries) {
        if (!isRecord(entry) || !hasOnly(entry, ["segment", "item", "picture"])) return undefined;
        if (!isIndex(entry.segment) || !isIndex(entry.item) || !isRecord(entry.picture)) return undefined;
        const card = next.segments[entry.segment]?.card as
            | { kind?: unknown; items?: unknown; columns?: unknown }
            | undefined;
        if (!card || (card.kind !== "shortlist" && card.kind !== "compare")) return undefined;
        // The blocks are the message's own raw content: a card the parser dropped (no list of items, an item that is not an object) can sit at
        // that place, and is turned away here instead of throwing
        const items: unknown = card.kind === "shortlist" ? card.items : card.columns;
        if (!Array.isArray(items)) return undefined;
        const item: unknown = items[entry.item];
        if (!isRecord(item)) return undefined;
        item.picture = entry.picture as unknown as ReplyPicture;
    }
    const after = parseReplyBlocks(body, next);
    // Every entry added exactly one picture: the count is the one check that sees a picture that replaced another (or was given twice to one item), one that was set
    // aside for the cap, and a card the parser dropped for a picture reference that does not pass. Then the result must be the reply with only pictures added
    const count = (reply: ParsedReply) =>
        reply.segments.reduce((sum, segment) => sum + (segment.card ? picturesOf(segment.card).length : 0), 0);
    if (count(after) !== count(before) + entries.length) return undefined;
    return onlyAddsPictures(before, after) ? after : undefined;
}
