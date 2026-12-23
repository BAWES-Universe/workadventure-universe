/**
 * What a voice bot says out loud for a reply it has written (#1665). The chat always has the reply in full; this is
 * the same words as speech: no markup to read out, tables, code and links left to the chat with a short line saying
 * so, and nothing past the limit. A plain reply is returned as it is. A Brick set to say less says the answer in a
 * sentence or two, and one asked to read it all reads it in parts.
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
    return joined(text.replace(/\s*\n+\s*/g, ' '));
}

/** The markers of what stays in the chat turned into their lines, and spaces tidied. */
function joined(text: string): string {
    return text
        .replace(/\u0001(table|code|link)\u0001(?:\s*\u0001\1\u0001)+/g, '\u0001$1\u0001')
        // A web address inside a sentence ("The board is at https://…") becomes part of it, not a sentence of its own
        .replace(/([\p{L}\p{N},;]\s*)\u0001link\u0001/gu, `$1${SPOKEN_PHRASES.linkInSentence}`)
        .replace(/\s*\u0001(table|code|link)\u0001[.!?]?/g, (_all, kind: string) => ` ${MARKERS[kind]}`)
        .replace(/\s{2,}/g, ' ')
        .trim();
}

const SOMETHING_TO_SAY = /[\p{L}\p{N}]/u;

/** Where to cut `text` so that at most `room` characters are kept: after the last whole sentence, else after the last word. */
function cutAt(text: string, room: number): string {
    const head = text.slice(0, room + 1);
    const sentenceEnd = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '), head.lastIndexOf('؟ '), head.lastIndexOf('。'));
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

/** A Brick set to say less says this many sentences from the start of its answer. */
const SHORT_SENTENCES = 2;

/**
 * Sentences a short answer never leaves out, wherever they stand: a question, a cost, a warning. The Brick is asked to put them
 * first (ai/systemPrompt.ts); this is for when it did not. Questions and amounts with a currency sign are caught in any
 * language; the words are English and Arabic. It errs towards saying one sentence too many.
 */
const QUESTION = /[?؟？]["'”’)\]]*$/;
const COST = /[$€£¥₹]\s?\d|\d\s?[$€£¥₹]|\b(?:KD|KWD|USD|EUR|GBP|SAR|AED|QAR|BHD|OMR)\b|\b(?:costs?|price[sd]?|fees?|charge[sd]?|pay|paid|payment|credits)\b|تكلف|يكلف|التكلفة|سعر|السعر|رسوم|الرسوم|دينار|ريال|درهم|دولار|فلس|تدفع|الدفع|ادفع/i;
const WARNING =
    /⚠|\b(?:warning|warn(?:s|ed)?|careful|caution|beware|danger(?:ous)?|do not|don['’]t|never|permanently|can(?:not|['’]t) be undone|will (?:be )?(?:delete[sd]?|erase[sd]?|lost|lose))\b|تحذير|انتبه|احذر|خطر|تنبيه|لا يمكن التراجع|سيتم حذف/i;

const mustBeSaid = (sentence: string): boolean => QUESTION.test(sentence) || COST.test(sentence) || WARNING.test(sentence);

/**
 * Where one sentence ends and the next begins: after its closing mark and a space, unless what follows is in small letters ("e.g.
 * the"); Chinese and Japanese marks need no space.
 */
const SENTENCE_BREAK = /(?<=[.!?…؟]["'”’)\]]?)\s+(?!\p{Ll})|(?<=[。！？])/u;

/** The reply's sentences as speech. A line of its own (a paragraph, a list item) ends a sentence, with or without a full stop. */
function sentencesOf(reply: string): string[] {
    const out: string[] = [];
    for (const line of plain(withoutTables(reply.replace(/\r\n?/g, '\n'))).split(/\n+/)) {
        const speech = joined(line);
        if (!SOMETHING_TO_SAY.test(speech)) continue;
        for (const part of speech.split(SENTENCE_BREAK)) {
            let sentence = part.trim();
            if (!SOMETHING_TO_SAY.test(sentence)) continue;
            if (!/[.!?…:;,؟。！？]["'”’)\]]*$/.test(sentence)) sentence += '.';
            if (out[out.length - 1] !== sentence) out.push(sentence);
        }
    }
    return out;
}

/** The answer in a sentence or two, with any question, cost or warning from the rest of it. */
function shortVersion(reply: string, maxChars: number): string {
    const sentences = sentencesOf(reply);
    const chosen = sentences.map((sentence, index) => ({ sentence, must: mustBeSaid(sentence), head: index < SHORT_SENTENCES })).filter((s) => s.head || s.must);
    const whole = chosen.map((s) => s.sentence).join(' ');
    if (whole.length <= maxChars) return whole;
    // Over the longest spoken reply: what must be said is kept first, then the start, and the person is told there is more
    let room = maxChars - SPOKEN_PHRASES.rest.length - 1;
    const kept = new Set<string>();
    for (const s of [...chosen.filter((c) => c.must), ...chosen.filter((c) => !c.must)]) {
        if (s.sentence.length + 1 > room) continue;
        kept.add(s.sentence);
        room -= s.sentence.length + 1;
    }
    if (kept.size === 0) return startOf(whole, maxChars);
    return `${chosen.filter((s) => kept.has(s.sentence)).map((s) => s.sentence).join(' ')} ${SPOKEN_PHRASES.rest}`;
}

/**
 * The reply as speech, at most `maxChars` characters; empty when there is nothing to say. `short`: a Brick set to say the answer in
 * a sentence or two, after which it listens (the chat has it all, and "read it all" reads it all).
 */
export function spokenVersion(reply: string, maxChars: number, short = false): string {
    const text = asSpeech(reply);
    if (!SOMETHING_TO_SAY.test(text)) return '';
    if (short) return shortVersion(reply, maxChars);
    if (text.length <= maxChars) return text;
    // Too long to say: whole sentences up to the limit, then where the rest is
    return startOf(text, maxChars);
}

/**
 * The whole reply as speech ("read it all"), in parts of at most `maxChars` characters each: every part is one spoken reply under
 * the same limit as any other, said one after another.
 */
export function spokenParts(reply: string, maxChars: number): string[] {
    let text = asSpeech(reply);
    if (!SOMETHING_TO_SAY.test(text)) return [];
    const parts: string[] = [];
    while (text.length > maxChars) {
        const cut = cutAt(text, maxChars - 1).trim() || text.slice(0, maxChars);
        parts.push(cut);
        text = text.slice(cut.length).trim();
    }
    if (text) parts.push(text);
    return parts;
}
