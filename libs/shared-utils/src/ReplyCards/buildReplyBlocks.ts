import { parseReplyBlocks, type ParseReason } from "./parseReplyBlocks";
import { plainText } from "./plainText";
import type { ReplyBlocks, ReplyCard, ReplySegment } from "./types";
import { REPLY_BLOCKS_VERSION } from "./types";

/** What the Brick means to say: its own words and cards, in order. */
export type ReplyPiece = { text: string } | { card: ReplyCard };

export interface BuiltReply {
    /** The one complete body: every card's plain version stands where the card is. */
    body: string;
    /** For the `universe.blocks` field. */
    blocks: ReplyBlocks;
}

export type BuildResult =
    | { ok: true; reply: BuiltReply }
    | { ok: false; /** Reason codes only, never the words. */ reasons: ParseReason[] };

const PARAGRAPH = "\n\n";

/**
 * Writes the body and the `universe.blocks` field from the same ordered pieces, so they cannot disagree. A card's segment
 * is its plain version exactly; the paragraph breaks between the pieces belong to the words beside them (or are a segment
 * of their own between two cards). The result is read back with the same parser the game uses: if any card would be
 * dropped, nothing is built, and the Brick sends its words as ordinary text.
 */
export function buildReplyBlocks(pieces: ReplyPiece[]): BuildResult {
    const segments: ReplySegment[] = [];
    pieces.forEach((piece) => {
        const last = segments[segments.length - 1];
        if ("card" in piece) {
            if (last) {
                if (last.card) segments.push({ text: PARAGRAPH });
                else last.text += PARAGRAPH;
            }
            segments.push({ text: plainText(piece.card), card: piece.card });
            return;
        }
        const text = piece.text.trim();
        if (text === "") return;
        if (!last) segments.push({ text });
        else if (last.card) segments.push({ text: PARAGRAPH + text });
        else last.text += PARAGRAPH + text;
    });
    const body = segments.map((segment) => segment.text).join("");
    const blocks: ReplyBlocks = { v: REPLY_BLOCKS_VERSION, segments };
    const read = parseReplyBlocks(body, blocks);
    if (read.dropped.length > 0 || !read.hasCards) return { ok: false, reasons: read.dropped };
    return { ok: true, reply: { body, blocks } };
}
