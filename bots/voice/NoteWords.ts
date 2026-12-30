/**
 * What a voice note is expected to sound like, and when its words are too unsure to act on.
 *
 * A short note in a dialect (Kuwaiti Arabic, say) heard among every language can come back as another one. So the hearing is told
 * which languages the person writes to this bot in: a hint that leans it, never a limit, so any other language is still heard. And
 * words the provider itself is unsure of are not answered: the person is asked to say it again or type it.
 */
import { PERSIAN_URDU_LETTERS, inferLanguage, type NoteLanguage } from '../utils/inferLanguage';

/** The words of a voice note as they are kept in a chat's history, after anything typed with it. */
const HEARD_MARK = /\[(?:Voice note|They forwarded a voice note)\b[\s\S]*$/i;
/**
 * A line without what the bot server writes into what a person sent ("[sent a file: …]"), in its own English: never the person's
 * language. One pass: each "[" goes with the first "]" after it, and with none left the rest stays, so a line costs its length.
 */
export function withoutServerNotes(line: string): string {
    let kept = '';
    let from = 0;
    for (;;) {
        const open = line.indexOf('[', from);
        const close = open < 0 ? -1 : line.indexOf(']', open + 1);
        if (close < 0) return kept + line.slice(from);
        kept += `${line.slice(from, open)} `;
        from = close + 1;
    }
}
/** How many of their typed lines are read: what they write now says more than what they wrote long ago. */
const LINES_READ = 20;

/**
 * The languages a person writes to a bot in, newest first: from what they typed, never from what a note was heard as. Someone whose
 * lines carry Persian or Urdu letters is not hinted Arabic: their other lines are in the same script and don't show which it is.
 */
export function typedLanguages(history: ReadonlyArray<{ sender: string; message: string; spoken?: boolean }>): string[] {
    const found = new Set<string>();
    let read = 0;
    let persianOrUrdu = false;
    for (let i = history.length - 1; i >= 0 && read < LINES_READ; i--) {
        const line = history[i];
        if (line.sender !== 'person' || line.spoken) continue;
        const typed = withoutServerNotes(line.message.replace(HEARD_MARK, '')).trim();
        if (!typed) continue;
        read++;
        persianOrUrdu ||= PERSIAN_URDU_LETTERS.test(typed);
        const language = inferLanguage(typed);
        if (language) found.add(language);
    }
    if (persianOrUrdu) found.delete('ar');
    return [...found];
}

/**
 * A hearing whose median token confidence is under this is not acted on: more than half of it was more likely wrong than right, by
 * the provider's own measure (0 to 1, https://soniox.com/docs/stt/concepts/confidence-scores). Low on purpose, so that a note in
 * doubt is acted on as before. Not a published standard: the right cut depends on the audio and the model
 * (https://soniox.com/wiki/confidence-scores), so it is a server setting (`VOICE_NOTE_UNCLEAR_CONFIDENCE`, 0 acts on everything),
 * to be tuned from a speaker's recordings with the scores in the log.
 */
export const UNCLEAR_CONFIDENCE = 0.5;

/**
 * How sure the provider was of what it heard: the median of its token confidences, so one odd word never turns a clear short note
 * away, and how many tokens that was. Of two middle values the higher is read, so an even split is acted on. Punctuation is not
 * counted. Undefined when the provider gave none.
 */
export function hearingConfidence(tokens: unknown): { confidence: number; tokens: number } | undefined {
    if (!Array.isArray(tokens)) return undefined;
    const found: number[] = [];
    for (const token of tokens) {
        const { text, confidence } = (token ?? {}) as {
            text?: unknown;
            confidence?: unknown;
        };
        if (typeof text !== 'string' || !/[\p{L}\p{N}]/u.test(text) || typeof confidence !== 'number' || !Number.isFinite(confidence)) continue;
        found.push(Math.min(1, Math.max(confidence, 0)));
    }
    if (!found.length) return undefined;
    found.sort((a, b) => a - b);
    return { confidence: found[found.length >> 1], tokens: found.length };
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

const ASK_AGAIN: Record<NoteLanguage, string> = {
    en: "I didn't hear it well. Can you say it again or type it?",
    ar: 'ما سمعت المقطع زين. ممكن تعيده أو تكتبه؟',
    ca: 'No ho he sentit bé. Ho pots repetir o escriure?',
    de: 'Ich habe das nicht gut verstanden. Kannst du es noch einmal sagen oder schreiben?',
    es: 'No lo he oído bien. ¿Puedes repetirlo o escribirlo?',
    fr: "Je n'ai pas bien entendu. Pouvez-vous le redire ou l'écrire ?",
    it: 'Non ho sentito bene. Puoi ripeterlo o scriverlo?',
    ja: 'うまく聞き取れませんでした。もう一度話すか、入力してもらえますか？',
    ko: '잘 듣지 못했어요. 다시 말하거나 입력해 주시겠어요?',
    nl: 'Ik heb het niet goed verstaan. Kun je het nog eens zeggen of typen?',
    pt: 'Não ouvi bem. Pode repetir ou digitar?',
    zh: '我没听清楚。可以再说一遍，或者打字告诉我吗？',
};

/**
 * What a bot says to a note it did not hear well: Arabic when they write Arabic or the note sounded Arabic, else the language they
 * last wrote in, else the one the note sounded like, else English. Fixed words, no model.
 */
export function askAgainLine(expected: readonly string[], heardAs?: string): string {
    if (expected.includes('ar') || heardAs === 'ar') return ASK_AGAIN.ar;
    const language = [...expected, heardAs].find((one): one is NoteLanguage => !!one && Object.prototype.hasOwnProperty.call(ASK_AGAIN, one));
    return ASK_AGAIN[language ?? 'en'];
}
