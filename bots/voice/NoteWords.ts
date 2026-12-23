/**
 * What a voice note is expected to sound like, and when its words are too unsure to act on.
 *
 * A short note in a dialect (Kuwaiti Arabic, say) heard among every language can come back as another one. So the hearing is told
 * which languages the person writes to this bot in: a hint that leans it, never a limit, so any other language is still heard. And
 * words the provider itself is unsure of are not answered: the person is asked to say it again or type it.
 */
import { inferLanguage } from '../utils/inferLanguage';

/** The words of a voice note as they are kept in a chat's history, after anything typed with it. */
const HEARD_MARK = /\[(?:Voice note|They forwarded a voice note)\b[\s\S]*$/i;
/** Lines the bot server writes into what a person sent ("[sent a file: …]"), in its own English: never the person's language. */
const SERVER_NOTE = /\[[^\]]*\]/g;
/** How many of their typed lines are read: what they write now says more than what they wrote long ago. */
const LINES_READ = 20;

/** The languages a person writes to a bot in, newest first: from what they typed, never from what a note was heard as. */
export function typedLanguages(history: ReadonlyArray<{ sender: string; message: string }>): string[] {
    const found = new Set<string>();
    let read = 0;
    for (let i = history.length - 1; i >= 0 && read < LINES_READ; i--) {
        const line = history[i];
        if (line.sender !== 'person') continue;
        const typed = line.message.replace(HEARD_MARK, '').replace(SERVER_NOTE, ' ').trim();
        if (!typed) continue;
        read++;
        const language = inferLanguage(typed);
        if (language) found.add(language);
    }
    return [...found];
}

/**
 * The average log probability under which a hearing is not acted on: openai/whisper's default `logprob_threshold` ("treat the
 * decoding as failed"), https://github.com/openai/whisper/blob/main/whisper/transcribe.py. A server setting
 * (`VOICE_NOTE_UNCLEAR_LOGPROB`); borrowed for Soniox's token confidences, so a speaker's check decides whether it stays.
 */
export const UNCLEAR_LOG_PROBABILITY = -1;

/** The average log probability of the words heard, from each token's confidence (0 to 1). Undefined when the provider gave none. */
export function averageLogProbability(tokens: unknown): number | undefined {
    if (!Array.isArray(tokens)) return undefined;
    let sum = 0;
    let count = 0;
    for (const token of tokens) {
        const { text, confidence } = (token ?? {}) as {
            text?: unknown;
            confidence?: unknown;
        };
        if (typeof text !== 'string' || !text.trim() || typeof confidence !== 'number' || !Number.isFinite(confidence)) continue;
        sum += Math.log(Math.min(1, Math.max(confidence, 1e-6)));
        count++;
    }
    return count ? sum / count : undefined;
}

/** The language most of the words were taken for, when the provider says. */
export function mainLanguage(tokens: unknown): string | undefined {
    if (!Array.isArray(tokens)) return undefined;
    const counts = new Map<string, number>();
    for (const token of tokens) {
        const { language } = (token ?? {}) as { language?: unknown };
        if (typeof language === 'string' && language) counts.set(language, (counts.get(language) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** What a bot says to a note it did not hear well. Arabic when they write Arabic or the note sounded Arabic. Fixed words, no model. */
export function askAgainLine(expected: readonly string[], heardAs?: string): string {
    return expected.includes('ar') || heardAs === 'ar'
        ? 'ما سمعت المقطع زين. ممكن تعيده أو تكتبه؟'
        : "I didn't hear it well. Can you say it again or type it?";
}
