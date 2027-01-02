/**
 * What a voice bot says out loud for a reply it has written (#1665). The chat always has the reply in full; this is
 * the same words as speech: no markup to read out, tables, code and links left to the chat with a short line saying
 * so, and nothing past the limit. A plain reply is returned as it is. One asked to read it all, or a Brick set to read
 * every answer whole, reads it in parts.
 */

/** What is said where something stays in the chat, and where the rest of a long reply does. */
export const SPOKEN_PHRASES = {
    table: "I've put the table in the chat.",
    code: "I've put the code in the chat.",
    link: "I've put the link in the chat.",
    /** A web address in the middle of a sentence: the sentence goes on around it. */
    linkInSentence: 'the link in the chat',
    rest: "I've put the rest in the chat.",
};

const FENCE = /```[\s\S]*?(?:```|$)/g;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** Replaces each markdown table (a header, a rule, rows) with a marker. */
function withoutTables(text: string): string {
    const lines = text.split('\n');
    const out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
        if (TABLE_ROW.test(lines[i]) && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1])) {
            i += 1;
            while (i + 1 < lines.length && TABLE_ROW.test(lines[i + 1])) i += 1;
            out.push('\u0001table\u0001');
        } else {
            out.push(lines[i]);
        }
    }
    return out.join('\n');
}

function plain(text: string): string {
    return text
        .replace(FENCE, '\u0001code\u0001')
        .replace(/!?\[([^\]]*)\]\((?:[^()\s]|\([^()\s]*\))*\)/g, '$1')
        .replace(/https?:\/\/\S*[^\s.,!?;:'")\]]/g, '\u0001link\u0001')
        .replace(/^\s{0,3}#{1,6}\s+/gm, '')
        .replace(/^\s*>\s?/gm, '')
        .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, '')
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?;:]|$)/g, '$1$2')
        .replace(/`([^`\n]*)`/g, '$1');
}

const MARKERS: Record<string, string> = { table: SPOKEN_PHRASES.table, code: SPOKEN_PHRASES.code, link: SPOKEN_PHRASES.link };

/** The reply as one line of speech, whole: no markup, and what stays in the chat said in a short line. */
function asSpeech(reply: string): string {
    const text = plain(withoutTables(reply.replace(/\r\n?/g, '\n')));
    // Lines run on as one thought; a marker that stands alone is a sentence of its own, and the same one twice in a row is said once
    return text
        .replace(/\s*\n+\s*/g, ' ')
        .replace(/\u0001(table|code|link)\u0001(?:\s*\u0001\1\u0001)+/g, '\u0001$1\u0001')
        // A web address inside a sentence ("The board is at https://…") becomes part of it, not a sentence of its own
        .replace(/([\p{L}\p{N},;]\s*)\u0001link\u0001/gu, `$1${SPOKEN_PHRASES.linkInSentence}`)
        .replace(/\s*\u0001(table|code|link)\u0001[.!?]?/g, (_all, kind: string) => ` ${MARKERS[kind]}`)
        .replace(/\s{2,}/g, ' ')
        .trim();
}

const SOMETHING_TO_SAY = /[\p{L}\p{N}]/u;

const SENTENCE_ENDS: readonly string[] = ['. ', '! ', '? ', '。'];
/** A reading in parts also ends a part at an Arabic question mark. */
const PART_ENDS: readonly string[] = [...SENTENCE_ENDS, '؟ '];

/** Where to cut `text` so that at most `room` characters are kept: after the last whole sentence, else after the last word. */
function cutAt(text: string, room: number, ends: readonly string[] = SENTENCE_ENDS): string {
    const head = text.slice(0, room + 1);
    const sentenceEnd = Math.max(...ends.map((end) => head.lastIndexOf(end)));
    return sentenceEnd > 0 ? head.slice(0, sentenceEnd + 1) : head.slice(0, Math.max(head.lastIndexOf(' '), 0));
}

/** The start of a reply too long to say, up to the limit, then where the rest is. */
function startOf(text: string, maxChars: number): string {
    const room = Math.max(0, maxChars - SPOKEN_PHRASES.rest.length - 1);
    const cut = cutAt(text, room)
        .replace(/[,;:\s]+$/, '')
        .trim();
    return cut ? `${cut} ${SPOKEN_PHRASES.rest}` : SPOKEN_PHRASES.rest;
}

/** The reply as speech, at most `maxChars` characters; empty when there is nothing to say. */
export function spokenVersion(reply: string, maxChars: number): string {
    const text = asSpeech(reply);
    if (!SOMETHING_TO_SAY.test(text)) return '';
    if (text.length <= maxChars) return text;
    // Too long to say: whole sentences up to the limit, then where the rest is
    return startOf(text, maxChars);
}

/** Writing said far slower than letter by letter: Chinese, Japanese and Korean characters, and digits. */
const SLOW_TO_SAY = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}]/u;
/** One of those takes about as long to say as this many letters. */
const SLOW_WEIGHT = 2.5;

/** How many characters from the start of `text` go in one part: at most `maxChars`, taking no longer to say than `maxLetters` letters. */
function fitting(text: string, maxChars: number, maxLetters: number): number {
    let length = 0;
    let letters = 0;
    for (const char of text) {
        letters += SLOW_TO_SAY.test(char) ? SLOW_WEIGHT : 1;
        if (length > 0 && (letters > maxLetters || length + char.length > maxChars)) break;
        length += char.length;
    }
    return length;
}

/**
 * The whole reply as speech ("read it all"), in parts of at most `maxChars` characters each: every part is one spoken reply under
 * the same limit as any other, said one after another. `maxLetters`: how much can be said in the seconds one reply may take, so
 * that no part is cut off before its end.
 */
export function spokenParts(reply: string, maxChars: number, maxLetters = Infinity): string[] {
    let text = asSpeech(reply);
    if (!SOMETHING_TO_SAY.test(text)) return [];
    const parts: string[] = [];
    for (let room = fitting(text, maxChars, maxLetters); text.length > room; room = fitting(text, maxChars, maxLetters)) {
        const cut = cutAt(text, room - 1, PART_ENDS).trim() || text.slice(0, room);
        parts.push(cut);
        text = text.slice(cut.length).trim();
    }
    if (text) parts.push(text);
    return parts;
}
