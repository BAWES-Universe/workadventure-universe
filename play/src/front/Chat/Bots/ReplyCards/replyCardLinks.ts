import type { ParsedSegment } from "@workadventure/shared-utils/src/ReplyCards";
import { previewedLinkOf } from "../../LinkPreview/ChatLinkKind";

const plain = (address: string): string => address.replace(/&amp;/g, "&");

/**
 * Whether the link a reply would preview is an item's own Open link in a card, which the card already shows. Only a reply
 * sent with bare destinations, or words that repeat an item's link, can do this: a card's links are now sent without a preview.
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
