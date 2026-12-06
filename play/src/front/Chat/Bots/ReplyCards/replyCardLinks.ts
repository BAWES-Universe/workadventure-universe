import type { ParsedSegment } from "@workadventure/shared-utils/src/ReplyCards";
import { extractChatLinks } from "../../LinkPreview/ChatLinks";

/**
 * Whether the first link of a reply is the one inside a card. A message's link card (the picture preview under its words) previews its
 * first link; when that link is a card's own Open, the card already shows it and the preview would repeat it. A first link in the
 * words keeps its preview.
 */
export function firstLinkIsInACard(segments: ParsedSegment[]): boolean {
    for (const segment of segments) {
        if (extractChatLinks(segment.text, 1).length > 0) return segment.card !== undefined;
    }
    return false;
}
