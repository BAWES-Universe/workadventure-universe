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

const YES = phrases([
    'yes', 'yeah', 'yep', 'yup', 'that was for you', 'that was for u', 'yeah you', 'yes you',
    'نعم', 'إي', 'اي', 'إيه', 'أيوه', 'أيوا', 'أكيد', 'أقصدك',
]);
const NO = phrases(['no', 'nope', 'nah', 'no thanks', 'not for you', 'that was not for you', 'لا', 'لا شكرا', 'مو لك', 'مو أنت']);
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

/** How many words from `at` are the bot's name, with any calling word before it. 0: it is not there. */
function nameAt(words: readonly Word[], at: number, name: readonly string[]): number {
    let next = at;
    while (CALLING.has(words[next]?.plain ?? '')) next++;
    return name.length && name.every((part, i) => matchesName(part, words[next + i]?.plain ?? '')) ? next + name.length - at : 0;
}

/**
 * A yes or no said with the bot's name. A yes may go on: `rest` is what was said after it, as heard, which is a line of its own.
 * A no counts only as the whole line.
 */
export function namedAnswer(botName: string, text: string): { answer: Answer; rest: string } | undefined {
    const name = wordsOf(botName).map((word) => word.plain);
    const words = wordsOf(text);
    if (!name.length || !words.length || /[?؟]\s*$/u.test(text)) return undefined;
    const answered = (answer: Answer, end: number): { answer: Answer; rest: string } | undefined => {
        if (end >= words.length) return { answer, rest: '' };
        return answer === 'yes' ? { answer, rest: text.slice(words[end].at).trim() } : undefined;
    };
    // The name first: "Sam, yes", "Sam, that was for you", "Sam, no"
    const first = nameAt(words, 0, name);
    if (first) {
        const no = run(words, first, NO);
        if (no && first + no === words.length) return { answer: 'no', rest: '' };
        const yes = run(words, first, YES);
        if (yes) return answered('yes', first + yes);
    }
    // The answer first: "yes Sam", "نعم يا سام"
    for (const [list, answer] of [[NO, 'no'], [YES, 'yes']] as const) {
        const said = run(words, 0, list);
        if (!said) continue;
        const named = nameAt(words, said, name);
        if (!named) continue;
        const after = said + named;
        return answered(answer, after + (answer === 'yes' ? run(words, after, YES) : 0));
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
