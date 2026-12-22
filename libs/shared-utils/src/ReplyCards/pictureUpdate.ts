import type { ParsedReply } from "./parseReplyBlocks";
import { keepPictures, pictureSlots } from "./validateCard";
import type { ReplyCard, ReplyPicture } from "./types";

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

function entriesOnlyAddPictures(before: ReplyCard, after: ReplyCard): boolean {
    const were = pictureSlots(before);
    const are = pictureSlots(after);
    if (!were || !are || were.length !== are.length) return false;
    return were.every((entry, index) => {
        const next = are[index];
        // A picture that was there stays exactly as it was; an entry without one may gain one
        return entry.picture === undefined || (next.picture !== undefined && samePicture(entry.picture, next.picture));
    });
}

/**
 * Whether `after` is `before` with pictures added to shortlist items or compare columns that had none: the same words, the same cards, the same entries, in the same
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
        // Only a shortlist and a compare are given pictures after their words
        if (!pictureSlots(segment.card)) return stable(segment.card) === stable(next.card);
        return entriesOnlyAddPictures(segment.card, next.card);
    });
}
