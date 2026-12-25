import {
    MAX_BLOCKS_BYTES,
    MAX_BODY_BYTES,
    MAX_CARDS_PER_REPLY,
    MAX_CARD_TEXT_CHARS,
    MAX_NESTING,
    MAX_NODES,
    MAX_PICTURES_PER_REPLY,
    MAX_SEGMENTS,
} from "./limits";
import { barePlainText, plainText } from "./plainText";
import {
    byteLength,
    CardRejected,
    definesReference,
    graphemeLength,
    hasBracketPair,
    looksLikeMarkup,
    own,
} from "./text";
import { keepPictures, picturesOf, validateCard } from "./validateCard";
import { REPLY_BLOCKS_VERSION, type ReplyCard } from "./types";

/** A piece of the reply as the game draws it: words, or words that a card stands in for. */
export interface ParsedSegment {
    text: string;
    card?: ReplyCard;
}

/**
 * Why cards were not drawn, as reason codes only: never any of the reply's words, links or ids.
 * `blocks_*` means the whole field was set aside and the body shows as text; `card_dropped:*` means one card did.
 */
export type ParseReason =
    | "blocks_shape"
    | "blocks_version"
    | "blocks_too_big"
    | "blocks_too_deep"
    | "blocks_no_body"
    | "segment_mismatch"
    | "cards_over_cap"
    | `card_dropped:${string}`;

export interface ParsedReply {
    /** In order; put together, their `text` is the body, to the letter. Neighbouring text is already one segment. */
    segments: ParsedSegment[];
    /** True when at least one card is to be drawn. */
    hasCards: boolean;
    /** What was set aside, once for each time. Empty for a reply that never had cards. */
    dropped: ParseReason[];
}

const textOnly = (body: unknown, dropped: ParseReason[]): ParsedReply => ({
    segments: typeof body === "string" && body !== "" ? [{ text: body }] : [],
    hasCards: false,
    dropped,
});

/**
 * Counts the values of `value` and its depth, stopping as soon as a cap is passed, so a hostile field cannot take
 * more than a bounded amount of work. Walks without recursion.
 */
function withinShape(value: unknown): "ok" | "deep" | "big" {
    let nodes = 0;
    const stack: { value: unknown; depth: number }[] = [{ value, depth: 1 }];
    while (stack.length > 0) {
        const { value: current, depth } = stack.pop() as { value: unknown; depth: number };
        if (++nodes > MAX_NODES) return "big";
        if (typeof current === "object" && current !== null) {
            if (depth > MAX_NESTING) return "deep";
            const children = Array.isArray(current) ? current : Object.values(current);
            if (nodes + children.length > MAX_NODES) return "big";
            for (const child of children) stack.push({ value: child, depth: depth + 1 });
        }
    }
    return "ok";
}

function mergeText(segments: ParsedSegment[]): ParsedSegment[] {
    const merged: ParsedSegment[] = [];
    for (const segment of segments) {
        const last = merged[merged.length - 1];
        if (!segment.card && last && !last.card) last.text += segment.text;
        else merged.push(segment.card ? { text: segment.text, card: segment.card } : { text: segment.text });
    }
    return merged.filter((segment) => segment.card || segment.text !== "");
}

/**
 * Reads a reply's `universe.blocks` field against its body. This is the one parser the bot server and the game both use.
 *
 * It returns only valid cards. A card that is invalid, or whose plain version is not exactly its segment's text, turns
 * back into that text. If anything about the field as a whole is uncertain (not an object, another version, an unknown
 * key, a segment that is not words, segments that do not make the body exactly, a field that is too big or too deep) there
 * are no cards and the whole body is one piece of text. Nothing is repaired and nothing is looked for in the text.
 *
 * It does not know who sent the message: the game checks the sender, the message type and whether it was edited first.
 */
export function parseReplyBlocks(body: unknown, blocks: unknown): ParsedReply {
    if (blocks === undefined) return textOnly(body, []);
    if (typeof body !== "string") return { segments: [], hasCards: false, dropped: ["blocks_no_body"] };
    if (typeof blocks !== "object" || blocks === null || Array.isArray(blocks)) {
        return textOnly(body, ["blocks_shape"]);
    }
    const shape = withinShape(blocks);
    if (shape !== "ok") return textOnly(body, [shape === "deep" ? "blocks_too_deep" : "blocks_too_big"]);
    let json: string;
    try {
        json = JSON.stringify(blocks);
    } catch {
        return textOnly(body, ["blocks_shape"]);
    }
    if (byteLength(body) > MAX_BODY_BYTES || byteLength(json) > MAX_BLOCKS_BYTES) {
        return textOnly(body, ["blocks_too_big"]);
    }
    const record = blocks as Record<string, unknown>;
    const proto: unknown = Object.getPrototypeOf(record);
    const keys = Object.keys(record);
    if (
        (proto !== Object.prototype && proto !== null) ||
        keys.length !== 2 ||
        !keys.includes("v") ||
        !keys.includes("segments")
    ) {
        return textOnly(body, ["blocks_shape"]);
    }
    if (own(record, "v") !== REPLY_BLOCKS_VERSION) return textOnly(body, ["blocks_version"]);
    const list = own(record, "segments");
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_SEGMENTS)
        return textOnly(body, ["blocks_shape"]);

    const raw: { text: string; card?: unknown; hasCard: boolean }[] = [];
    for (const entry of list as unknown[]) {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry))
            return textOnly(body, ["blocks_shape"]);
        const segment = entry as Record<string, unknown>;
        const segmentProto: unknown = Object.getPrototypeOf(segment);
        if (segmentProto !== Object.prototype && segmentProto !== null) return textOnly(body, ["blocks_shape"]);
        const segmentKeys = Object.keys(segment);
        if (segmentKeys.some((key) => key !== "text" && key !== "card")) return textOnly(body, ["blocks_shape"]);
        const text = own(segment, "text");
        if (typeof text !== "string") return textOnly(body, ["blocks_shape"]);
        raw.push({ text, card: own(segment, "card"), hasCard: segmentKeys.includes("card") });
    }
    // The pieces make the body to the letter, or nothing is drawn
    if (raw.map((segment) => segment.text).join("") !== body) return textOnly(body, ["segment_mismatch"]);

    // A definition anywhere in the body (the Brick's own words, or a card that will not be drawn) names links and pictures that a
    // `![label]` or `[label]` in a drawn card's words would then become, once the card is shown as text. The whole body is
    // read, not each piece: the pieces are one body to a reader, so a definition cut across two pieces (`[sa` + `le]: https://...`)
    // is still a definition
    const bodyDefinesReference = definesReference(body);

    const dropped: ParseReason[] = [];
    const segments: ParsedSegment[] = [];
    let cards = 0;
    let pictures = 0;
    for (const { text, card, hasCard } of raw) {
        if (!hasCard) {
            segments.push({ text });
            continue;
        }
        if (cards >= MAX_CARDS_PER_REPLY) {
            if (cards === MAX_CARDS_PER_REPLY) dropped.push("cards_over_cap");
            cards++;
            segments.push({ text });
            continue;
        }
        try {
            let valid = validateCard(card);
            const bare = plainText(valid) !== text;
            // A reply sent before destinations were bracketed is still its card's words, exactly
            if (bare && barePlainText(valid) !== text) throw new CardRejected("text_mismatch");
            // Each field was checked alone; markup can be split across two of them (a title ending in "[" and a shop name that closes it).
            // The brackets plainText puts round each destination are its own, not markup
            if (looksLikeMarkup(bare ? text : text.replace(/<(https:\/\/[^\s<>]*)>/gi, "$1")))
                throw new CardRejected("bad_text");
            // ...and so can a reference that another part of the body defines (`![sale]` here, `[sale]: https://...` in the words around)
            if (bodyDefinesReference && hasBracketPair(text)) throw new CardRejected("bad_text");
            if (graphemeLength(text) > MAX_CARD_TEXT_CHARS) throw new CardRejected("too_big");
            // A picture cap only removes pictures: the card's words are the same
            const found = picturesOf(valid).length;
            if (pictures + found > MAX_PICTURES_PER_REPLY)
                valid = keepPictures(valid, MAX_PICTURES_PER_REPLY - pictures);
            pictures += Math.min(found, Math.max(0, MAX_PICTURES_PER_REPLY - pictures));
            cards++;
            segments.push({ text, card: valid });
        } catch (error) {
            cards++;
            dropped.push(`card_dropped:${error instanceof CardRejected ? error.reason : "bad_type"}`);
            segments.push({ text });
        }
    }
    const merged = mergeText(segments);
    return { segments: merged, hasCards: merged.some((segment) => segment.card), dropped };
}
