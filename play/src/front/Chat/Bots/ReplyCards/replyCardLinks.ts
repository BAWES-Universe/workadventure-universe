import type { ParsedSegment } from "@workadventure/shared-utils/src/ReplyCards";
import { extractChatLinks } from "../../LinkPreview/ChatLinks";

const plain = (address: string): string => address.replace(/&amp;/g, "&");

/**
 * Whether the first link of a reply is an item's own Open link in a card. A message's link card (the picture preview under its words)
 * previews its first link; when that link is the Open of a card's item, the card already shows it and the preview would repeat it. A
 * first link anywhere else keeps its preview: in the words, or in a card's title or caption, which are drawn as plain text and
 * cannot be opened.
 */
export function firstLinkIsInACard(segments: ParsedSegment[]): boolean {
    for (const segment of segments) {
        const first = extractChatLinks(segment.text, 1)[0];
        if (first === undefined) continue;
        const card = segment.card;
        if (card?.kind !== "shortlist") return false;
        return card.items.some((item) => item.link !== undefined && plain(item.link) === plain(first));
    }
    return false;
}
