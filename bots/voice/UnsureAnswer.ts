/**
 * What a person says out loud to a line that waits because the check was not sure it was for the bot (approved 31 December 2026).
 * Pure: only the words are read here. Which line they answer, and whether they count now, is decided by `VoiceCalls`.
 *
 * With the bot's name ("Sam, yes", "yes Sam", "Sam, that was for you", "Sam, no") an answer can be taken at any time the line
 * can still be answered. Without it ("yes", "no") only right after the bot asked "Was that for me?" out loud.
 */
import { matchesName } from '../client/SpokenAddress';

export type Answer = 'yes' | 'no';

interface Word {
    /** Lowercase, without accents, Arabic marks or the hamza. */
    plain: string;
    /** Where it starts in the line as it was heard. */
    at: number;
}

const plain = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

function wordsOf(text: string): Word[] {
    return [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
        .map((match) => ({ plain: plain(match[0]), at: match.index }))
        .filter((word) => word.plain !== '');
}

const phrases = (list: readonly string[]): string[][] =>
    list.map((phrase) => wordsOf(phrase).map((word) => word.plain)).sort((a, b) => b.length - a.length);

/** A yes that may be followed by more, after the name: "Sam, yes, and book it". */
const CLEAR_YES = phrases([
    'yes', 'yeah', 'yep', 'yup', 'yes please', 'that was for you', 'that was for u', 'yeah you', 'yes you',
    'نعم', 'إي', 'اي', 'إيه', 'أيوه', 'أيوا', 'أكيد', 'أقصدك', 'إي والله',
]);
/** Words that answer yes alone but just as often begin another sentence ("Sam, I was wondering"): the whole line only. */
const YES = phrases([...CLEAR_YES.map((words) => words.join(' ')), 'it was', 'I was', 'sure', 'of course', 'correct', 'طبعا', 'صح']);
const NO = phrases([
    'no', 'nope', 'nah', 'no thanks', 'not for you', 'not you', 'that was not for you', "no it wasn't", 'no it was not',
    "it wasn't", 'it was not', 'لا', 'لا شكرا', 'مو لك', 'مو أنت',
]);
/** Sounds that are no answer and no line: they leave the question standing. */
const FILLER = /^(m+|h+m+|mh+m|u+h+|u+m+|e+r+|a+h+|ا+م+|ا+ه+|ه+م+|م+)$/u;
/** Words people put before a name when they call someone. */
const CALLING = new Set(phrases(['hey', 'hi', 'hello', 'ok', 'okay', 'يا', 'ya']).map((words) => words[0]));

/** How many words from `at` are whole yes (or no) phrases, one after another. */
function run(words: readonly Word[], at: number, list: readonly string[][]): number {
    let next = at;
    for (;;) {
        const found = list.find((phrase) => phrase.every((word, i) => words[next + i]?.plain === word));
        if (!found) return next - at;
        next += found.length;
    }
}

/**
 * The same name in the other script, a little more forgiving than in a group because a yes has to come with it: "ck" is one
 * sound, and ي between consonants is a vowel ("بريك" is Brick).
 */
const sameName = (name: string, candidate: string): boolean => {
    const loose = (word: string) => word.replace(/ck/g, 'k').replace(/(?<=[\u0621-\u064a])ي(?=[\u0621-\u064a])/g, '');
    return matchesName(name, candidate) || (candidate !== '' && matchesName(loose(name), loose(candidate)));
};

/** How many words from `at` are the bot's name, with any calling word before it. 0: it is not there. */
function nameAt(words: readonly Word[], at: number, name: readonly string[]): number {
    let next = at;
    while (CALLING.has(words[next]?.plain ?? '')) next++;
    return name.length && name.every((part, i) => sameName(part, words[next + i]?.plain ?? '')) ? next + name.length - at : 0;
}

/**
 * A yes or no said with the bot's name. With the name first, a clear yes may go on: `rest` is what was said after it, as
 * heard, which is a line of its own. With the yes first ("Yes, Sam is great" is talk about the bot), and for a no, only the
 * whole line counts.
 */
export function namedAnswer(botName: string, text: string): { answer: Answer; rest: string } | undefined {
    const name = wordsOf(botName).map((word) => word.plain);
    const words = wordsOf(text);
    if (!name.length || !words.length || /[?؟]\s*$/u.test(text)) return undefined;

    // The name first: "Sam, yes", "Sam, that was for you", "Sam, no"
    const first = nameAt(words, 0, name);
    if (first) {
        const no = run(words, first, NO);
        if (no && first + no === words.length) return { answer: 'no', rest: '' };
        if (first + run(words, first, YES) === words.length && words.length > first) return { answer: 'yes', rest: '' };
        const clear = run(words, first, CLEAR_YES);
        if (clear) return { answer: 'yes', rest: text.slice(words[first + clear].at).trim() };
    }
    // The answer first: "yes Sam", "نعم يا سام"
    for (const [list, answer] of [[NO, 'no'], [YES, 'yes']] as const) {
        const said = run(words, 0, list);
        if (!said) continue;
        const named = nameAt(words, said, name);
        if (!named) continue;
        const after = said + named;
        if (after + (answer === 'yes' ? run(words, after, YES) : 0) === words.length) return { answer, rest: '' };
    }
    return undefined;
}

/** A whole line that is only a yes or a no, or only a filler sound. Anything else: undefined. */
export function plainAnswer(text: string): Answer | 'filler' | undefined {
    const words = wordsOf(text);
    if (!words.length || /[?؟]\s*$/u.test(text)) return undefined;
    if (words.every((word) => FILLER.test(word.plain))) return 'filler';
    if (run(words, 0, NO) === words.length) return 'no';
    return run(words, 0, YES) === words.length ? 'yes' : undefined;
}

/** Whether the words hold the bot's name anywhere. */
export function namesBot(botName: string, text: string): boolean {
    const name = wordsOf(botName).map((word) => word.plain);
    const words = wordsOf(text);
    return words.some((_word, i) => nameAt(words, i, name) > 0);
}

/** What the bot asks out loud, in the script the line was heard in. */
export const askLine = (heard: string): string => (/[\u0600-\u06ff]/.test(heard) ? 'الكلام لي؟' : 'Was that for me?');

/** Whether the words are the bot's own question, heard back. */
export function isAskLine(text: string): boolean {
    const said = wordsOf(text).map((word) => word.plain).join(' ');
    return ['الكلام لي', 'Was that for me'].some((line) => said === wordsOf(line).map((word) => word.plain).join(' '));
}

/** Whether the line starts with the bot's name, with or without a calling word before it. */
export function opensWithName(botName: string, text: string): boolean {
    return nameAt(wordsOf(text), 0, wordsOf(botName).map((word) => word.plain)) > 0;
}

/** The line with the bot's name, and any calling word before it, taken off its start or its end: as heard, and as plain words. */
export function lineWithoutName(botName: string, text: string): { heard: string; words: string[] } {
    const name = wordsOf(botName).map((word) => word.plain);
    const words = wordsOf(text);
    let from = nameAt(words, 0, name);
    let to = words.length;
    for (let i = from; i < to; i++) {
        if (i + nameAt(words, i, name) === words.length && nameAt(words, i, name)) to = i;
    }
    // The name alone is the line
    if (from >= to) [from, to] = [0, words.length];
    return { heard: text.slice(words[from]?.at ?? 0, words[to]?.at ?? text.length), words: words.slice(from, to).map((word) => word.plain) };
}

/** The words of a line, without case, accents or the hamza. */
export const plainWords = (text: string): string[] => wordsOf(text).map((word) => word.plain);
