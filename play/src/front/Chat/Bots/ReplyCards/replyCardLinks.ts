import type { ParsedSegment, ReplyCard } from "@workadventure/shared-utils/src/ReplyCards";
import { extractChatLinks } from "../../LinkPreview/ChatLinks";

const plain = (address: string): string => address.replace(/&amp;/g, "&");

/** The links a card draws as something to open: a shortlist's items, a compare's columns, a facts card's one button. */
function linksDrawnBy(card: ReplyCard | undefined): string[] {
    const links =
        card?.kind === "shortlist"
            ? card.items.map((item) => item.link)
            : card?.kind === "compare"
            ? card.columns.map((column) => column.link)
            : card?.kind === "facts"
            ? [card.link]
            : [];
    return links.filter((link): link is string => link !== undefined);
}

/**
 * Whether the first link of a reply is an item's own Open link in a card. A message's link card (the picture preview under its words)
 * previews its first link; when that link is one a card draws, the card already shows it and the preview would repeat it. A
 * first link anywhere else keeps its preview: in the words, or in a card's title or caption, which are drawn as plain text and
 * cannot be opened.
 */
export function firstLinkIsInACard(segments: ParsedSegment[]): boolean {
    for (const segment of segments) {
        const first = extractChatLinks(segment.text, 1)[0];
        if (first === undefined) continue;
        const card = segment.card;
        return linksDrawnBy(card).some((link) => plain(link) === plain(first));
    }
    return false;
}
