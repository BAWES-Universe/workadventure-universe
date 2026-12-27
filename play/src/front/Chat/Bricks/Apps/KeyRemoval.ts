import { KEY_SHAPES, looksLikeAKeyPastedWords } from "./KeyShapes";

/**
 * Takes keys out of words put into the message box in one go (pasted or spoken), so they can't be sent. A shape often
 * matches only part of a key, so more goes than the match: the whole word it sits in, a private key block to its end, and
 * any other long code pasted with it (the secret beside a key id). Ordinary words stay.
 */

/** Where the key is added: an AI account's key, or an App's. */
export type KeyKind = "ai" | "app";

export interface TakenKeys {
    rest: string;
    kind: KeyKind;
}

const AI_KEY = /\bsk-|\bsk_[a-f0-9]{40}|\bAIza|\bgsk_|\bxai-|\bhf_/;

const PRIVATE_KEY_BLOCK =
    /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g;

/** A run long enough to be a secret by itself. */
const CODE_RUN = /[A-Za-z0-9+/=_-]{16,}/g;

function isLongCode(word: string): boolean {
    // A plain link is not a secret; one with a name and password in it may be
    if (/^https?:\/\/[^@]*$/i.test(word)) return false;
    return (word.match(CODE_RUN) ?? []).some(
        (run) =>
            (/\d/.test(run) && /[A-Za-z]/.test(run)) || (run.length >= 32 && /[a-z]/.test(run) && /[A-Z]/.test(run))
    );
}

/** The words without every stretch a shape matches, each widened to the spaces around it. */
function withoutMatches(words: string): string {
    const taken: Array<[number, number]> = [];
    for (const shape of KEY_SHAPES) {
        for (const match of words.matchAll(new RegExp(shape.source, `${shape.flags}g`))) {
            let start = match.index ?? 0;
            let end = start + match[0].length;
            while (start > 0 && !/\s/.test(words[start - 1])) start--;
            while (end < words.length && !/\s/.test(words[end])) end++;
            taken.push([start, end]);
        }
    }
    taken.sort((a, b) => a[0] - b[0]);
    let rest = "";
    let from = 0;
    for (const [start, end] of taken) {
        if (start > from) rest += words.slice(from, start);
        from = Math.max(from, end);
    }
    return rest + words.slice(from);
}

/** What is left of the words and where the key goes; undefined when there is no key in them. */
export function takeOutKeys(words: string): TakenKeys | undefined {
    if (!looksLikeAKeyPastedWords(words)) return undefined;
    const kind: KeyKind = AI_KEY.test(words) ? "ai" : "app";
    const lines = words.replace(PRIVATE_KEY_BLOCK, (block) => (looksLikeAKeyPastedWords(block) ? "" : block));
    let rest = withoutMatches(lines)
        .split(/\r?\n/)
        .map((line) =>
            line
                .split(/[ \t]+/)
                .filter((word) => !isLongCode(word))
                .join(" ")
                .trim()
        )
        .filter((line) => line !== "")
        .join("\n");
    // Looked at once more: should anything still read as a key, none of the words are put in
    if (looksLikeAKeyPastedWords(rest)) rest = "";
    return { rest, kind };
}
