import type { ParsedSegment, ReplyCard } from "@workadventure/shared-utils/src/ReplyCards";
import { previewedLinkOf } from "../../LinkPreview/ChatLinkKind";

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
 * Whether the link a reply would preview is one a card draws as something to open, which the card already shows: the words
 * around the cards repeating it.
 */
export function previewRepeatsACard(body: string | undefined, segments: ParsedSegment[]): boolean {
    const link = previewedLinkOf(body);
    if (link === undefined) return false;
    return segments.some(({ card }) => linksDrawnBy(card).some((drawn) => plain(drawn) === plain(link)));
}
