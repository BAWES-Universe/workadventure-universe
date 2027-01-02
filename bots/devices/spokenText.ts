import { detectLanguage } from '../matrix/BotStatusNotes';
import { holdsAKey } from '../matrix/KeyInChat';
import { hideSecrets } from '../server/hideSecretsInChat';

/**
 * What a linked device shows and says of an answer: its first one or two sentences are said, and what comes after them can be
 * read on it, all as plain words. The whole answer is in the person's chat.
 */

/** The most of an answer a board shows, in characters. */
export const CAPTION_MAX = 200;
/** The most that is read aloud: the first sentences, never a long answer. */
export const SPOKEN_MAX = 600;
/** The most a board holds to be read after what is said. */
export const REST_MAX = 600;
/** The most of what was heard that a board shows back. */
export const HEARD_MAX = 120;

// Controls, the marks that change the direction of text, line separators and half characters
const UNSHOWN = /[\p{Cc}\p{Cs}\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu;

// Where a sentence ends: its mark, with any closing quote or bracket, before a space; or a mark that needs no space
const SENTENCE_END = /[.!?؟…]["'”’»)\]]*(?=\s)|[。！？]/gu;

// What a caption can't hold: code, a picture, a link or an address
const LEFT_OUT = /```|!?\[[^\]]*\]\([^)]*\)|\bhttps?:\/\//i;

/** An answer's words without its formatting, addresses or code, one line per paragraph. */
export function plainWords(text: string): string {
    return text
        .replace(/```[\s\S]*?(```|$)/g, ' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\bhttps?:\/\/\S+/gi, ' ')
        .replace(/^[ \t]*(#{1,6}|>|[-*+]|\d{1,2}[.)])[ \t]+/gm, '')
        .replace(/(\*\*|__|~~|`)/g, '')
        .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=$|[\s).,!?:;])/gm, '$1$2')
        .split('\n')
        .map((line) => line.replace(UNSHOWN, ' ').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join('\n');
}

/**
 * Cut at a word, with an ellipsis, counting characters as a person sees them (never through the middle of one). `maxUnits` is a
 * second bound, in what `length` counts, where some characters are two.
 */
export function cutAtWord(text: string, max: number, maxUnits = Infinity): string {
    const characters = Array.from(text);
    if (characters.length <= max && text.length <= maxUnits) return text;
    let head = '';
    for (const character of characters.slice(0, max - 1)) {
        if (head.length + character.length >= maxUnits) break;
        head += character;
    }
    const space = head.lastIndexOf(' ');
    return `${(space > head.length / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

/** Cut at the last sentence that ends in time, unless that leaves under half of the room: then at a word. */
function cutAtSentence(text: string, max: number): string {
    if (Array.from(text).length <= max) return text;
    const head = Array.from(text).slice(0, max + 1).join('');
    let whole = '';
    for (const end of head.matchAll(SENTENCE_END)) {
        const upTo = head.slice(0, end.index + end[0].length);
        if (Array.from(upTo).length <= max) whole = upTo;
    }
    return Array.from(whole).length >= max / 2 ? whole : cutAtWord(text, max);
}

/** The language a board words its own labels in: it knows Arabic and English, and is told nothing of any other. */
export function boardLanguage(text: string): 'ar' | 'en' | undefined {
    const language = detectLanguage(text);
    return language === 'ar' || language === 'en' ? language : undefined;
}

/**
 * What was heard, for the board to show back: one line, cut at a word. No words when they hold a key or anything else that is
 * hidden from a chat: then none of it is shown, not what is left of it.
 */
export function heardWords(transcript: string): { words?: string; lang?: 'ar' | 'en' } {
    const lang = boardLanguage(transcript);
    const line = transcript.replace(UNSHOWN, ' ').replace(/\s+/g, ' ').trim();
    const secret = holdsAKey(transcript) || hideSecrets(transcript) !== transcript;
    return { ...(line && !secret ? { words: cutAtWord(line, HEARD_MAX) } : {}), ...(lang ? { lang } : {}) };
}

export interface Spoken {
    /** Read aloud: the first one or two sentences. */
    said: string;
    /** Shown on the board: the same, cut to what it holds. */
    caption: string;
    /** The words that come after what is said, to be read and not heard. Left out when there are none. */
    rest?: string;
    /** The answer holds something that is neither said nor in `rest`: later words, or a link, picture or code. */
    more: boolean;
}

/**
 * The first one or two sentences of an answer. Two only when both fit on the board. `voiced`: what the voice took of them,
 * when its own limit cut them shorter: the words that were cut are then to be read.
 */
export function spokenFrom(answer: string, voiced?: string): Spoken {
    const plain = plainWords(answer);
    const sentences = plain
        .split(/(?<=[.!?؟…])\s+|(?<=[。！？])|\n+/u)
        .map((sentence) => sentence.trim())
        .filter(Boolean);
    const [first = '', second] = sentences;
    const both = second ? `${first} ${second}` : first;
    const chosen = Array.from(both).length <= CAPTION_MAX ? both : first;
    const said = voiced ?? cutAtWord(chosen, SPOKEN_MAX);
    const caption = cutAtWord(said, CAPTION_MAX);
    // What is said is the start of the sentences put together, but for the ellipsis of a cut one
    const after = sentences
        .join(' ')
        .slice(said === chosen ? said.length : said.length - 1)
        .trim();
    const rest = cutAtSentence(after, REST_MAX);
    return { said, caption, ...(rest ? { rest } : {}), more: LEFT_OUT.test(answer) || rest !== after };
}
