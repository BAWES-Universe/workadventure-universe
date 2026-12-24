/**
 * The spoken yes for a card that waits (the voice rule of 24 Dec 2026), in a call of a direct chat and in a held turn.
 *
 * The Brick asks in words made here from the card's own facts, never by the model, so they name the action that will run: who,
 * what and price. The ask counts only once those words were heard whole, only for a plain yes that began after them, only from
 * the person asked, and once. Anything else runs nothing: it is asked once more, and the card stays to tap.
 *
 * Where the voice worker says what its speech detector (Silero) heard, the yes also needs a voice heard in it. None heard:
 * asked once more. No view of it at all: asking again would bring no more, so the person is told to tap.
 *
 * Asks are kept in memory alone: a restart forgets them, and so never approves.
 */
import { plainWords } from '../ai/ComputerTryAgain';
import { hideSecrets } from '../server/hideSecretsInChat';
import { spokenVersion } from '../voice/SpokenText';
import type { AskLine } from './ApprovalCard';

/* -------------------------------------- the question -------------------------------------- */

/** As many of a card's lines, and as long a question, as can be said and taken in. More than that is read on the card and tapped. */
const MAX_LINES = 5;
const MAX_LINE_CHARS = 200;
const MAX_QUESTION_CHARS = 400;

export interface QuestionFacts {
    toolName: string;
    title: string;
    actsAs?: string;
    lines: AskLine[];
    notReviewed: boolean;
}

export const isArabic = (words: string): boolean => /[\u0600-\u06ff]/.test(words);

/** What is said when who, what or price can't be said from the card. Nothing is armed: only a tap goes ahead. */
export const cannotSayLine = (arabic: boolean): string => (arabic ? 'أحتاج موافقتك. راجع البطاقة واضغط.' : 'I need your OK for this. Check the card and tap.');

const SENDS = ['send', 'sends', 'reply', 'forward', 'publish', 'share', 'invite', 'post', 'message'];
const PAYS = ['buy', 'pay', 'payment', 'payout', 'purchase', 'order', 'checkout', 'book', 'subscribe', 'charge', 'transfer', 'donate'];
const WHO_LABEL = /\b(to|recipients?|attendees?|channel|e-?mails?|phone|users?|chat|contact)\b/i;
const PRICE_LABEL = /\b(price|amount|total|cost)\b/i;
const ARABIC_LABELS: Readonly<Record<string, string>> = {
    to: 'إلى',
    recipient: 'إلى',
    'recipient email': 'إلى',
    subject: 'الموضوع',
    body: 'النص',
    message: 'النص',
    text: 'النص',
    title: 'العنوان',
    summary: 'العنوان',
    name: 'الاسم',
    amount: 'المبلغ',
    total: 'المبلغ',
    price: 'السعر',
    currency: 'العملة',
    birthday: 'تاريخ الميلاد',
    likes: 'تحب',
    page: 'الصفحة',
    through: 'عبر',
    job: 'المهمة',
    'computer time': 'وقت الكمبيوتر',
    reminder: 'التذكير',
    briefing: 'الموجز',
    watch: 'المتابعة',
    goal: 'الهدف',
    also: 'وأيضا',
};

/** A value that can't be said as it is: an address of a page, data, something cut short, or an id nobody can check by ear. */
const UNSAYABLE = /https?:\/\/|www\.|[{}[\]…]|(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{16,}/;

/**
 * The question for a card, or null when it can't be said from the card's own facts: a tool nobody reviewed, a line too long or
 * not sayable, an id, a send with no one named, a payment with no price, or words the voice would not say exactly as written.
 */
export function composeQuestion(facts: QuestionFacts, arabic: boolean): string | null {
    if (facts.notReviewed || facts.lines.length > MAX_LINES) return null;
    const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();
    const lines = facts.lines.map((line) => ({ label: oneLine(line.label ?? ''), text: oneLine(line.text) }));
    for (const line of lines) {
        if (/\bids?\b/i.test(line.label) || line.label.length + line.text.length > MAX_LINE_CHARS) return null;
        if (UNSAYABLE.test(line.label) || UNSAYABLE.test(line.text)) return null;
    }
    const words = `${facts.toolName} ${facts.title}`.toLowerCase().split(/[^a-z]+/);
    if (words.some((word) => SENDS.includes(word)) && !lines.some((line) => WHO_LABEL.test(line.label))) return null;
    if (words.some((word) => PAYS.includes(word)) && !lines.some((line) => PRICE_LABEL.test(line.label))) return null;
    const title = oneLine(facts.title);
    if (!title || UNSAYABLE.test(title)) return null;
    const app = oneLine(facts.actsAs ?? '');
    const details = lines.map((line) => {
        const label = arabic ? (ARABIC_LABELS[line.label.toLowerCase()] ?? line.label) : line.label;
        const text = line.text.replace(/[.!؟?]+$/, '');
        return label ? `${label}: ${text}.` : `${text}.`;
    });
    const question = arabic
        ? [`سأنفّذ هذا: ${title}${app ? ` في ${app}` : ''}.`, ...details, 'هل أتابع؟'].join(' ')
        : [`I'll do this: ${title}${app ? ` in ${app}` : ''}.`, ...details, 'Shall I go ahead?'].join(' ');
    return sayable(question);
}

/** These words when they can be a question asked out loud, else null. */
export function sayable(question: string): string | null {
    if (question.length > MAX_QUESTION_CHARS) return null;
    // The voice leaves out markup and links: what is heard must be what is written, and no secret is read out
    return spokenVersion(question, MAX_QUESTION_CHARS * 2) === question && hideSecrets(question) === question ? question : null;
}

/* --------------------------------------- the answer --------------------------------------- */

export type SpokenAnswer = 'yes' | 'no' | 'unclear';

/**
 * Words of refusing or changing, as plainWords leaves them (ComputerTryAgain), wherever they stand in a line said out loud. The
 * list is wide on purpose: a card closed once too often only has to be asked again, and nothing runs.
 */
const REFUSING_OR_CHANGING = new RegExp(
    ' (?:' +
        [
            'no|nope|nah|not|never|cancel|stop|abort|wait|hold on|hang on|actually|instead|rather|change|changed|make (?:it|that)|i meant|i mean',
            'forget|scratch|undo|wrong|mistake|later|leave it|drop it|skip|don t|dont|won t|can t|doesn t|isn t|shouldn t',
            '[وف]?(?:لا|مو|مش|مب|بلاش|خلاص|لحظه|لحظة|استني|استنا|انتظر|اصبر|اوقف|وقف|وقفه|وقفها|الغ|الغي|الغه|الغها|الغيه|الغيها|الغاء)',
            '[وف]?(?:غير|غيره|غيرها|غيري|بدل|بداله|بدالها|بدله|بدلها|خلها|خليها|خله|خليه|قصدي|اقصد|غلط|غلطت|بعدين|لاحقا)',
            '[وف]?ما (?:ابي|ابغي|ابغا|اريد|بدي|ابيه|ابيها|تسوي|ترسل|ترسله|ترسلها|تدفع|تحجز|تشتري)',
        ].join('|') +
        ')(?= )'
);

export const refusesOrChanges = (words: string): boolean => REFUSING_OR_CHANGING.test(plainWords(words));

const YES = ['yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'go ahead', 'do it', 'please do', 'go for it', 'confirm', 'confirmed', 'approved', 'absolutely', 'نعم', 'ايه', 'اي', 'ايوه', 'ايوا', 'ايوة', 'يب', 'اوكي', 'اوك', 'تمام', 'يلا', 'موافق', 'موافقه', 'موافقة', 'اكيد', 'طيب', 'زين', 'ماشي', 'سوها', 'سويها', 'سوه'];
/** A yes only to a question about sending something. */
const YES_SEND = ['send it', 'ارسلها', 'ارسله', 'ارسل'];
/** Words that may stand beside a yes and change nothing. Alone they are not one. */
const POLITE = ['please', 'thanks', 'thank you', 'now', 'sir', 'لو سمحت', 'من فضلك', 'شكرا', 'الحين'];
const MAX_YES_WORDS = 6;

/**
 * What a line said out loud answers: only a whole plain yes is a yes (every word of it, English, Arabic or both), words of
 * refusing or changing are a no, and everything else, a question included, is neither.
 */
export function parseSpokenAnswer(words: string, sends = false): SpokenAnswer {
    if (refusesOrChanges(words)) return 'no';
    if (/[?؟]/.test(words)) return 'unclear';
    const said = plainWords(words).trim().split(' ').filter(Boolean);
    if (said.length === 0 || said.length > MAX_YES_WORDS) return 'unclear';
    const phrases = (list: readonly string[]) => list.map((phrase) => plainWords(phrase).trim().split(' '));
    const yes = phrases(sends ? [...YES, ...YES_SEND] : YES);
    const polite = phrases(POLITE);
    let agreed = false;
    for (let at = 0; at < said.length; ) {
        const fits = (phrase: string[]) => phrase.every((word, i) => said[at + i] === word);
        const found = yes.find(fits);
        const filler = found ?? polite.find(fits);
        if (!filler) return 'unclear';
        if (found) agreed = true;
        at += filler.length;
    }
    return agreed ? 'yes' : 'unclear';
}

/* ----------------------------------------- the asks ----------------------------------------- */

/**
 * A question about the Brick's computer that is no card of Orbit's: the yes is handed back to the turn, which then does what a typed
 * yes or a tap would. `newJob`: the "Start a new job?" card. `retry`: trying a failed job again. `control`: "Cancel …?", "Stop …?".
 */
export type ComputerYes = { kind: 'newJob'; title: string } | { kind: 'retry'; id: string; title: string } | { kind: 'control' };

/** How a spoken line reached the bot: when it began, and what the worker heard of it being speech. */
export interface Heard {
    startedAt?: number;
    /** True where the worker reports `speech` at all: a line of its without the value is then not taken as heard. An older worker never does. */
    speechReported?: boolean;
    speech?: string;
}

export interface SpokenAskOf {
    cardId: string;
    revision: number;
    question: string;
    /** The question is about sending something, so "send it" answers it. */
    sends: boolean;
    /** The question was asked in Arabic, and so is the line that says to tap. */
    arabic?: boolean;
    /** Set for a question about the computer (no card of Orbit's). */
    then?: ComputerYes;
}

interface Ask extends SpokenAskOf {
    preparedAt: number;
    /** When the question was heard whole. Unset: not yet, and no yes counts. */
    heardAt?: number;
    askedAgain: boolean;
    /** The person has said something since it was prepared: a later card's question replaces it. */
    passed: boolean;
}

export type SpokenVerdict =
    /** A yes to this ask, which is used up with this answer. */
    | { kind: 'yes'; ask: SpokenAskOf & { preparedAt: number } }
    /** Refused or changed: the ask is gone. */
    | { kind: 'no' }
    /** Nothing runs: the question is asked once more. */
    | { kind: 'again'; question: string }
    /** Nothing runs and the ask is gone: whether a voice said the yes can't be told, so the card is for a tap. */
    | { kind: 'tap'; line: string }
    /** Nothing runs and the ask is gone: the line is answered as any other, and the card stays to tap. */
    | { kind: 'dropped' }
    /** Nothing was asked. */
    | { kind: 'none' };

const MAX_ASKS = 500;

export class SpokenAsks {
    /** One per bot, chat and person. */
    private readonly asks = new Map<string, Ask>();

    constructor(private readonly now: () => number = Date.now) {}

    static key(botId: string, roomId: string, person: string): string {
        return JSON.stringify([botId, roomId, person]);
    }

    /**
     * Keeps the question about to be said. False when the question of another card is still on its way in the same turn: a yes
     * could not be told to mean either, so only the first is asked.
     */
    prepare(key: string, ask: SpokenAskOf): boolean {
        const standing = this.asks.get(key);
        if (standing && standing.cardId !== ask.cardId && standing.heardAt === undefined && !standing.passed) return false;
        this.asks.delete(key);
        this.asks.set(key, { ...ask, preparedAt: this.now(), askedAgain: false, passed: false });
        if (this.asks.size > MAX_ASKS) this.asks.delete(this.asks.keys().next().value as string);
        return true;
    }

    get(key: string): (SpokenAskOf & { preparedAt: number; heardAt?: number }) | undefined {
        return this.asks.get(key);
    }

    /** Whether these words hold a question that is being asked (it is then said as it is, never asked of the model again). */
    holds(words: string): boolean {
        return [...this.asks.values()].some((ask) => words.includes(ask.question));
    }

    /** The question was heard whole. `question`: what was said, so an older question's end never arms a newer card. */
    heardWhole(key: string, question: string): void {
        const ask = this.asks.get(key);
        if (ask && ask.question === question) ask.heardAt = this.now();
    }

    /** The person wrote or said something else: typed words end the ask, spoken ones are judged by `answer`. */
    said(key: string, typed: boolean): void {
        if (typed) return void this.asks.delete(key);
        const ask = this.asks.get(key);
        if (ask) ask.passed = true;
    }

    drop(key: string): void {
        this.asks.delete(key);
    }

    answer(key: string, words: string, heard: Heard, waitMs: number): SpokenVerdict {
        const ask = this.asks.get(key);
        if (!ask) return { kind: 'none' };
        const answer = parseSpokenAnswer(words, ask.sends);
        if (answer === 'no') {
            this.asks.delete(key);
            return { kind: 'no' };
        }
        const inTime = ask.heardAt !== undefined && heard.startedAt !== undefined && heard.startedAt >= ask.heardAt && heard.startedAt - ask.heardAt <= waitMs;
        if (answer === 'yes' && inTime) {
            // The one place what the worker heard of the voice holds a spoken yes back
            const isSpeech = !heard.speechReported || heard.speech === 'heard';
            if (isSpeech) {
                // Used up before anything is awaited: the same words again find nothing
                this.asks.delete(key);
                return { kind: 'yes', ask };
            }
            // Not `none`: the detector had no view of it (off, failed, too slow, not watching them), so none is promised next time
            if (heard.speech !== 'none') {
                this.asks.delete(key);
                // Only the new job has a card to tap. The others are answered as any line, and can be typed
                return ask.then && ask.then.kind !== 'newJob' ? { kind: 'dropped' } : { kind: 'tap', line: cannotSayLine(ask.arabic === true) };
            }
        }
        if (ask.askedAgain) {
            this.asks.delete(key);
            return { kind: 'dropped' };
        }
        ask.askedAgain = true;
        ask.heardAt = undefined;
        return { kind: 'again', question: ask.question };
    }
}
