/**
 * The few lines that are read by their words, not judged: each counts only as the whole line. Which of them counts when
 * is decided by `VoiceCalls`.
 */
import { standaloneStop } from './AddressedSpeech';
import { lineWithoutName, plainWords } from './UnsureAnswer';

const lines = (list: readonly string[]): ReadonlySet<string> => new Set(list.map((line) => plainWords(line).join(' ')));

/** Stop words beside the ones `standaloneStop` knows. */
const STOP = lines(['بس', 'كفاية']);
const STOP_OPENERS = lines(['please', 'ok', 'okay', 'oh', 'hey', 'so', 'just', 'no', 'يا', 'طيب']);
const GO_AHEAD = lines(['go ahead', 'تفضل', 'تفضلي']);
const KEEP_GOING = lines(['keep going', 'go on', 'continue', 'كمل', 'كملي']);
/** What people say while someone else talks. */
const SMALL = ['yeah', 'yep', 'mm', 'mhm', 'uh huh', 'okay', 'ok', 'right', 'إي', 'إيه', 'أوكي', 'تمام', 'زين', 'صح', 'والله']
    .map((line) => plainWords(line))
    .sort((a, b) => b.length - a.length);
const LAUGHTER = /^(?:a?(?:ha){2,}h?|(?:he){2,}h?|lol|ه{2,}|خ{2,})$/u;

const named = (botName: string, text: string): string => lineWithoutName(botName, text).words.join(' ');

/** Only a stop: "stop", "Brick, stop", "بس". More words make it a line like any other. */
export function isStopLine(botName: string, text: string): boolean {
    const line = lineWithoutName(botName, text);
    if (standaloneStop(line.heard)) return true;
    const words = [...line.words];
    for (let i = 0; i < 2 && STOP_OPENERS.has(words[0]); i++) words.shift();
    return STOP.has(words.join(' '));
}

export const isGoAhead = (botName: string, text: string): boolean => GO_AHEAD.has(named(botName, text));

export const isKeepGoing = (botName: string, text: string): boolean => KEEP_GOING.has(named(botName, text));

/** Nothing but small words, one or several, or laughter. A question ("right?") is not one. */
export function isSmallTalk(text: string): boolean {
    if (/[?؟]\s*$/u.test(text)) return false;
    const words = plainWords(text);
    let at = 0;
    while (at < words.length) {
        const small = SMALL.find((phrase) => phrase.every((word, i) => words[at + i] === word));
        if (small) at += small.length;
        else if (LAUGHTER.test(words[at])) at++;
        else return false;
    }
    return words.length > 0;
}
