import type { ParsedSegment } from "@workadventure/shared-utils/src/ReplyCards";
import { previewedLinkOf } from "../../LinkPreview/ChatLinkKind";

const plain = (address: string): string => address.replace(/&amp;/g, "&");

/**
 * Whether the link a reply would preview is an item's own Open link in a card, which the card already shows: the words
 * around the cards repeating it.
 */
export function previewRepeatsACard(body: string | undefined, segments: ParsedSegment[]): boolean {
    const link = previewedLinkOf(body);
    if (link === undefined) return false;
    return segments.some(
        ({ card }) =>
            card?.kind === "shortlist" &&
            card.items.some((item) => item.link !== undefined && plain(item.link) === plain(link))
    );
}
