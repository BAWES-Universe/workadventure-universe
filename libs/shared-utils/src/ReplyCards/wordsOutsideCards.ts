import { own } from "./text";

/**
 * The words of a reply that carries the cards field which no card stands for: the only ones a link preview may come from.
 * Replies already in a chat can carry a card's words with bare links and shop names, and a card that is not drawn shows
 * them as ordinary text: opening the message must still ask those sites for nothing. This reads the field only to tell
 * which words are a card's, so it holds for a card that is invalid and for a sender whose cards are not drawn. When the
 * pieces are not the body, to the letter, any of its words may be a card's, and there are none.
 */
export function wordsOutsideCards(body: string, blocks: unknown): string {
    if (typeof blocks !== "object" || blocks === null) return "";
    const list = own(blocks as Record<string, unknown>, "segments");
    if (!Array.isArray(list)) return "";
    let joined = "";
    const outside: string[] = [];
    for (const entry of list as unknown[]) {
        if (typeof entry !== "object" || entry === null) return "";
        const text = own(entry as Record<string, unknown>, "text");
        if (typeof text !== "string") return "";
        joined += text;
        if (!Object.prototype.hasOwnProperty.call(entry, "card")) outside.push(text);
    }
    // Parted by a line, so two pieces never read as one address
    return joined === body ? outside.join("\n") : "";
}
