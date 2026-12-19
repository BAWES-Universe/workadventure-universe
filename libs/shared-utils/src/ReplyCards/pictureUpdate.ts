import type { ParsedReply } from "./parseReplyBlocks";
import { keepPictures } from "./validateCard";
import type { ReplyCard, ReplyPicture, ShortlistCard } from "./types";

/** The same value written the same way whatever the order its keys were set in. */
function stable(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (typeof value === "object" && value !== null) {
        const record = value as Record<string, unknown>;
        return `{${Object.keys(record)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`)
            .join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
}

const samePicture = (a: ReplyPicture, b: ReplyPicture): boolean => a.source === b.source && a.media === b.media;

function shortlistOnlyAddsPictures(before: ShortlistCard, after: ShortlistCard): boolean {
    if (before.items.length !== after.items.length) return false;
    return before.items.every((item, index) => {
        const next = after.items[index];
        // A picture that was there stays exactly as it was; an item without one may gain one
        return item.picture === undefined || (next.picture !== undefined && samePicture(item.picture, next.picture));
    });
}

/**
 * Whether `after` is `before` with pictures added to items that had none: the same words, the same cards, the same items, in the same
 * order, and nothing else different. This is the only change a Brick's picture update (the pictures event of `cardPictures.ts`, which carries no words) may make
 * to the reply it points at, and `applyCardPictures` applies it on both sides (the bot server before it sends the event, the game before it accepts one). A picture that was
 * there is never replaced or removed, and a word, a link or a price never changes.
 */
export function onlyAddsPictures(before: ParsedReply, after: ParsedReply): boolean {
    if (!before.hasCards || !after.hasCards) return false;
    if (before.segments.length !== after.segments.length) return false;
    return before.segments.every((segment, index) => {
        const next = after.segments[index];
        if (segment.text !== next.text) return false;
        if (segment.card === undefined || next.card === undefined) return segment.card === next.card;
        const bare = (card: ReplyCard) => stable(keepPictures(card, 0));
        if (bare(segment.card) !== bare(next.card)) return false;
        // Only a shortlist is drawn with pictures in this release
        if (segment.card.kind !== "shortlist" || next.card.kind !== "shortlist") {
            return stable(segment.card) === stable(next.card);
        }
        return shortlistOnlyAddsPictures(segment.card, next.card);
    });
}
