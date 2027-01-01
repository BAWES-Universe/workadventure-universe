/**
 * Brick tells the person how its computer job went (the report back). When a job ends, or waits for the person, Brick writes first in the person's own
 * chat with it, in its own voice: the same way a goal tells the person its news, so a locked phone shows the first sentence as the title.
 *
 * Orbit is the one that knows how a job went, and Orbit never speaks in a chat. So the bot server asks Orbit now and then for what is to be told, says
 * each item once, and tells Orbit what became of it:
 *  - the message goes with the item's own key as its Matrix transaction id, so a retry of the same item is the same message to Matrix;
 *  - "told" is only ever what reached the chat. One that did not go yet is offered again; one that can never go (no chat, not allowed, the conversation it began in is
 *    gone, the chat refuses it) is told to Orbit as undeliverable with the reason, never as told: what the job made stays with the person in Files;
 *  - it goes back to the conversation the job began in (`origin`) and nowhere else: never a chat made or picked for it;
 *  - what is said is only what Orbit's record proves: what reached a site and what is not known, the files that appeared while it ran, whether this try was
 *    given back. The computer's own sentence is only ever why it could not go on, and Orbit has cleaned it of links and markup.
 * The person's own Stop, a computer turned off and a Brick deleted are never offered: they just did it.
 *
 * The late follow-up (`late`): an App that was let go unconfirmed (so its hold was released and nothing was charged) may be confirmed later by the provider's log. Orbit then offers
 * one more message for the job, once per batch of Apps confirmed together (its key ends in the time the batch covers up to, `through`, which is said back in the acknowledgement), in the same conversation: "Update: <App> confirmed the step completed. You weren’t charged for that step." (a search App, Exa or Tavily: "Update: your Exa search completed. You weren’t charged for that step."; "those steps" for several). It never says "sent" or "delivered": Orbit names the App and nothing of what the step did. The game only says
 * it, from Orbit's facts: it never charges, refunds or decides anything. Orbit offers it only to a game that asks for it (`accepts=late`), so an older game never meets the kind.
 *
 * The file card: the files a finished job made come as `handed`: they are the person's own, kept by Orbit (and shown in their Files) whether or not the chat took them.
 * Each is fetched from Orbit one at a time, uploaded to the chat and sent as a file message under its own transaction id, after the message, and Orbit is told
 * as soon as each one is in, so a restart never sends one twice. A file that cannot go (too big for the chat, the chat kept refusing) is said so in a short
 * message and stays in Files.
 */

import type { StepsField } from '../ai/ToolSteps';
import { arabicJob, renewalDay, type ComputerTimeOut } from '../ai/ComputerTimeCard';
import { hideSecrets } from './hideSecretsInChat';

export type ReportKind = 'done' | 'failed' | 'needs' | 'unanswered' | 'month' | 'rule' | 'late' | 'paused' | 'carried_on' | 'can_carry_on' | 'back_in_line' | 'screen_back' | 'reminder';
/** Why Orbit paused a job by itself (computers plan, piece 3): the person's month of computer time is used up, or a spending limit they set was reached. */
export type PausedWhy = 'allowance' | 'rule';
export type Waiting = 'details' | 'signin' | 'upload' | 'pay' | 'submit' | 'answer';

/** A file a finished job made, handed over to be put in the chat as a card. */
export interface HandedFile {
    id: string;
    name: string;
    bytes: number;
    mime: string;
}

export interface ReportEffect {
    kind: string;
    state: 'done' | 'unknown';
    where: string | null;
}

/** One thing to tell, as Orbit gives it (GET /api/computer/jobs/reports). */
export interface ComputerReport {
    key: string;
    jobId: string;
    botId: string;
    matrixUserId: string | null;
    /** The conversation the job began in (a direct chat): what it made goes back there. Null for a job that began before this was kept. */
    origin: { kind: 'dm'; ref: string } | null;
    kind: ReportKind;
    title: string;
    writes: boolean;
    seconds: number;
    seq: number | null;
    waitingFor: Waiting | null;
    ready: { what: string; where: string } | null;
    waitedFor: Waiting | null;
    why: string | null;
    effects: ReportEffect[];
    /** Files that appeared while the job ran and were not handed over: only named. */
    files: string[];
    /** Files handed over to be put in the chat as cards. */
    handed: HandedFile[];
    givenBack: boolean;
    /**
     * Sending or paying was part of the job (Orbit: a record of something to send, fill in, upload, submit or pay, or a wait at such a step). Only then does an ending with nothing
     * of that kind say "nothing was sent or paid": after a render or a search on its own computer the line answers a question nobody asked. True when Orbit does not say (an older Orbit keeps the old words).
     */
    outward: boolean;
    /** Whole micros of a refund Orbit has promised and not paid yet (0 when none, or from an older Orbit): said as pending, never as given back. */
    refundPendingMicros: number;
    /** Only for `late`: the Apps (display names, in the order they were confirmed) that went out after all. Empty for every other kind. */
    apps: string[];
    /** Only for `late`: how many distinct Apps Orbit named in all (the whole of them, before `apps` keeps the few that are said), so "and N more" counts every one. 0 for every other kind. */
    appsTotal: number;
    /** Only for `late`: which of those Apps Orbit says are search Apps (their step is a search), by the same display names; read together with the names we know ourselves. Empty for every other kind, or from an Orbit that sends none. */
    searchApps: string[];
    /** Only for `late`: the time of the latest confirmation this batch covers, exactly as Orbit gave it (a time), said back in the acknowledgement so an App confirmed between the offer and the mark is not marked. Null for every other kind, or from an Orbit that sends none. */
    through: string | null;
    /** Only for `late`: Orbit let the Apps go unconfirmed, released their hold and was never paid for them: the one fact "you weren't charged" rests on. False for every other kind. */
    holdReleased: boolean;
    /** Only for `paused`: why Orbit paused the job (never the person's own Pause: they just did it). Null for every other kind. */
    pausedWhy: PausedWhy | null;
    /** On a finished job: most of this month's computer time is used, and this message is the one that says so (once a month; Orbit decides). */
    timeWarning: boolean;
    /** Only for `rule`: Orbit stopped a goal or task's job by its own rules, which is never said as a limit the person set. */
    goalStop: GoalStop | null;
    /** Only for `done`: what a goal or task's job answered, when its check ended before it did. */
    answer: string | null;
    /** Only for `paused`: the person held the job's screen when the limit was reached, so Brick took the screen back to pause it (decisions 23 Nov, section 7). False for every other kind. */
    heldScreen: boolean;
    renewsAt?: string;
    /** Only for `needs`: the person already holds the screen (they took over before they were told, or it was theirs when the wait began), so there is nothing to take over. False for every other kind. */
    screenYours: boolean;
}

function nextRenewal(): string {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

const KINDS: readonly ReportKind[] = ['done', 'failed', 'needs', 'unanswered', 'month', 'rule', 'late', 'paused', 'carried_on', 'can_carry_on', 'back_in_line', 'screen_back', 'reminder'];

/** The longest an App's name is said, and how many are named before "and N more": a follow-up is one short message. */
const APP_NAME_MAX = 40;
const APPS_NAMED = 5;
const APPS_KEPT = 12;

/** What a chat reads as a link in a name: a scheme's `://`, and the dot between two letters or digits of a domain (`example.com`, `www.example.com`, an address). Written `: //` and `·`. */
const LINK_SCHEME = /:\/\//g;
const DOMAIN_DOT = /(?<=[\p{L}\p{N}])[.\u3002\uff0e\uff61](?=[\p{L}\p{N}])/gu;

/**
 * The Apps of a late report as plain names: no markup or control characters, and nothing a chat could turn into a link (the name of an App is not ours: an address or a
 * domain in it is written `example·com`, `https: //example·com`, which reads as what it is and is no link), whole characters, no repeats, in the order Orbit gave them.
  * `names` are the ones to say (at most `keep`, APPS_KEPT unless said); `total` is how many distinct names there were in all, counted before that limit.
 */
function appsOf(raw: unknown, keep = APPS_KEPT): { names: string[]; total: number } {
    if (!Array.isArray(raw)) return { names: [], total: 0 };
    const seen = new Set<string>();
    const names: string[] = [];
    for (const one of raw) {
        if (typeof one !== 'string') continue;
        // A name is a name: nothing a chat could read as a link, a tag or a line of its own
        // eslint-disable-next-line no-control-regex
        const flat = one.replace(/[\u0000-\u001f\u007f<>[\]`]+/g, ' ').replace(/\s+/g, ' ').trim().replace(LINK_SCHEME, ': //').replace(DOMAIN_DOT, '\u00b7');
        // Cut to the length said, whole characters
        const plain = Array.from(flat)
            .slice(0, APP_NAME_MAX)
            .join('')
            .trim();
        if (!plain || seen.has(plain.toLowerCase())) continue;
        seen.add(plain.toLowerCase());
        if (names.length < keep) names.push(plain);
    }
    return { names, total: seen.size };
}
const WAITINGS: readonly Waiting[] = ['details', 'signin', 'upload', 'pay', 'submit', 'answer'];

/** The files handed over, each kept only when it has what a card needs. */
function handedOf(raw: unknown): HandedFile[] {
    if (!Array.isArray(raw)) return [];
    const out: HandedFile[] = [];
    for (const one of raw) {
        const file = one as { id?: unknown; name?: unknown; bytes?: unknown; mime?: unknown } | null;
        if (typeof file?.id === 'string' && file.id && typeof file.name === 'string' && file.name && typeof file.bytes === 'number' && file.bytes >= 0 && typeof file.mime === 'string' && file.mime) {
            out.push({ id: file.id, name: file.name, bytes: file.bytes, mime: file.mime });
        }
    }
    return out;
}

const GOAL_STOPS = ['not_agreed', 'goal_stopped', 'goals_time'] as const;
export type GoalStop = (typeof GOAL_STOPS)[number];

/** One report of Orbit's answer, kept only when it has what a message needs. */
export function computerReportOf(raw: unknown): ComputerReport | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const report = raw as Record<string, unknown>;
    const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
    if (!text(report.key) || !text(report.jobId) || !text(report.botId) || !text(report.title)) return null;
    if (typeof report.kind !== 'string' || !(KINDS as readonly string[]).includes(report.kind)) return null;
    const waiting = (value: unknown): Waiting | null => (typeof value === 'string' && (WAITINGS as readonly string[]).includes(value) ? (value as Waiting) : null);
    const ready = report.ready as { what?: unknown; where?: unknown } | null | undefined;
    const effects: ReportEffect[] = [];
    if (Array.isArray(report.effects)) {
        for (const one of report.effects) {
            const effect = one as { kind?: unknown; state?: unknown; where?: unknown } | null;
            if (typeof effect?.kind === 'string' && (effect.state === 'done' || effect.state === 'unknown')) effects.push({ kind: effect.kind, state: effect.state, where: typeof effect.where === 'string' && effect.where ? effect.where : null });
        }
    }
    const origin = report.origin as { kind?: unknown; ref?: unknown } | null | undefined;
    const kind = report.kind as ReportKind;
    const seq = typeof report.seq === 'number' && Number.isFinite(report.seq) ? report.seq : null;
    const { names: apps, total: appsTotal } = kind === 'late' ? appsOf(report.apps) : { names: [], total: 0 };
    // Which of the Apps were searches is known for EVERY name Orbit listed (not only the ones the message says): an App that is said can come last in a long list of searches
    const searchApps = kind === 'late' ? appsOf(report.searchApps, Number.POSITIVE_INFINITY).names : [];
    // "You weren't charged" is only said when Orbit says the hold was released, and an App is only named when there is a name to say: otherwise there is nothing true to tell
    // Orbit numbers every late report, and refuses (400) the acknowledgement of one that has no number: a late report without a number is never told, so it is never acknowledged without one (a refusal that would come back for ever)
    // Orbit numbers every late report (a batch) and marks as told only the runs of THAT batch when it is acknowledged with the number, so the report is told with its number and `through` is optional: passed back when Orbit says it
    const through = kind === 'late' && typeof report.through === 'string' && Number.isFinite(Date.parse(report.through)) ? report.through : null;
    if (kind === 'late' && (apps.length === 0 || report.holdReleased !== true || seq === null)) return null;
    // A wait is told by its number: without one it could not be marked as told for that wait only
    if (kind === 'needs' && (seq === null || waiting(report.waitingFor) === null)) return null;
    // A pause Orbit made (the month or the person's own limit) and its carrying on are told once each, by the pause's number: without one they could not be marked for that pause only
    const pausedWhy = kind === 'paused' && (report.pausedWhy === 'allowance' || report.pausedWhy === 'rule') ? (report.pausedWhy as PausedWhy) : null;
    if (kind === 'paused' && (seq === null || pausedWhy === null)) return null;
    // Carrying on by itself, and "it can carry on now" (something changed while it waited, so it asks): each told once, by its number, the way Orbit names them
    if ((kind === 'carried_on' || kind === 'can_carry_on' || kind === 'back_in_line' || kind === 'screen_back' || kind === 'reminder') && seq === null) return null;
    return {
        key: report.key,
        jobId: report.jobId,
        botId: report.botId,
        matrixUserId: typeof report.matrixUserId === 'string' && report.matrixUserId ? report.matrixUserId : null,
        origin: origin && origin.kind === 'dm' && typeof origin.ref === 'string' && origin.ref ? { kind: 'dm', ref: origin.ref } : null,
        kind,
        title: report.title,
        writes: report.writes !== false,
        seconds: typeof report.seconds === 'number' && report.seconds > 0 ? Math.round(report.seconds) : 0,
        seq,
        waitingFor: waiting(report.waitingFor),
        ready: ready && typeof ready.what === 'string' && ready.what && typeof ready.where === 'string' && ready.where ? { what: ready.what, where: ready.where } : null,
        waitedFor: waiting(report.waitedFor),
        why: typeof report.why === 'string' && report.why ? report.why : null,
        effects,
        files: Array.isArray(report.files) ? report.files.filter((name): name is string => typeof name === 'string' && name.length > 0) : [],
        handed: handedOf(report.handed),
        givenBack: report.givenBack === true,
        outward: report.outward !== false,
        refundPendingMicros: typeof report.refundPendingMicros === 'number' && Number.isFinite(report.refundPendingMicros) && report.refundPendingMicros > 0 ? Math.round(report.refundPendingMicros) : 0,
        apps,
        appsTotal,
        searchApps,
        holdReleased: kind === 'late' && report.holdReleased === true,
        through,
        pausedWhy,
        ...((kind === 'month' || pausedWhy === 'allowance') && typeof report.renewsAt === 'string' && report.renewsAt === nextRenewal()
            ? { renewsAt: report.renewsAt }
            : {}),
        heldScreen: kind === 'paused' && report.heldScreen === true,
        screenYours: kind === 'needs' && report.screenYours === true,
        timeWarning: (kind === 'done' || kind === 'failed') && report.timeWarning === true,
        goalStop: kind === 'rule' && (GOAL_STOPS as readonly unknown[]).includes(report.goalStop) ? (report.goalStop as GoalStop) : null,
        answer: kind === 'done' && typeof report.answer === 'string' && report.answer.trim() ? hideSecrets(report.answer.trim()) : null,
    };
}

/**
 * Money as the person reads it, exactly as Orbit's `dollars()` says it (the game's Usage page says it the same way): "$0", "less than $0.001"
 * under half a thousandth, thousandths of a dollar under a cent (`$0.009`), cents from a cent up (`$0.05`, `$2.50`).
 */
export function moneyText(micros: number): string {
    if (!(micros > 0)) return '$0';
    if (micros < 500) return 'less than $0.001';
    if (micros < 10_000) return `$${(micros / 1_000_000).toFixed(3)}`;
    return `$${(micros / 1_000_000).toFixed(2)}`;
}

// --- the words -------------------------------------------------------------------------------------------------------------------------------

/** A job's title as the first words of a message: no stop at its end (a sentence of its own follows it), and short enough to be a headline on a locked phone. */
function nameOf(title: string, max = 48): string {
    const name = title.replace(/\s+/g, ' ').trim().replace(/[.!?…:;,\s]+$/, '');
    // By whole characters, never in the middle of an emoji (a half of one is no text a chat accepts)
    const letters = Array.from(name);
    return letters.length > max ? `${letters.slice(0, max - 1).join('').trimEnd()}…` : name;
}

const sentence = (text: string): string => {
    const trimmed = text.trim().replace(/[\s]+/g, ' ');
    return /[.!?…]["”’)]?$/.test(trimmed) ? trimmed : `${trimmed}.`;
};
const capital = (text: string): string => (text ? text[0].toUpperCase() + text.slice(1) : text);
/** The Apps whose step is a search (it sends nothing): their late confirmation is said as the search that completed. */
const SEARCH_APPS = new Set(['exa', 'tavily']);
const searchName = (name: string): string => name.toLowerCase().replace(/\s+search$/, '').trim();
const isSearchApp = (name: string, told: readonly string[] = []): boolean => SEARCH_APPS.has(searchName(name)) || told.some((one) => searchName(one) === searchName(name));
/** The "N more" entry that stands for the Apps left out of the names. */
const MORE_APPS = /^\d+ more$/;

const list = (items: string[]): string => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

const DONE_WORDS: Record<string, (where: string | null) => string> = {
    send: (where) => (where ? `Sent to ${where}.` : 'It was sent.'),
    publish: (where) => (where ? `Published at ${where}.` : 'It was published.'),
    upload: (where) => (where ? `Uploaded to ${where}.` : 'It was uploaded.'),
    details: (where) => (where ? `Your details were filled in at ${where}.` : 'Your details were filled in.'),
    submit: (where) => (where ? `Submitted at ${where}.` : 'It was submitted.'),
    pay: (where) => (where ? `Paid at ${where}.` : 'It was paid.'),
};
const UNSURE_NOUN: Record<string, string> = { send: 'message', publish: 'publishing', upload: 'upload', details: 'filling in of your details', submit: 'submission', pay: 'payment' };

/**
 * What reached other places, from the record only: what is known to have gone, what was tried and is not known, and (only then) that the record
 * shows nothing went. A job that was only to look says that instead. An ending of a job that sending or paying was never part of (`outward` false)
 * says nothing about it: the empty string (5 Dec, Khalid: "nothing was sent or paid" after a render read as if the computer time cost nothing).
 */
export function receiptOf(report: Pick<ComputerReport, 'effects' | 'writes'> & { outward?: boolean; refundPendingMicros?: number }, quiet: 'ended' | 'waiting' = 'ended'): string {
    const said = receiptWords(report, quiet);
    // A refund Orbit has promised and not paid is said as pending, after what the record proves: it is not said as given back
    const refund = report.refundPendingMicros && report.refundPendingMicros > 0 ? `${moneyText(report.refundPendingMicros)} refund pending.` : '';
    return [said, refund].filter(Boolean).join(' ');
}

/** The receipt as the next sentence of a message: a space and the receipt, or nothing when there is nothing to say. */
const thenReceipt = (receipt: string): string => (receipt ? ` ${receipt}` : '');

function receiptWords(report: Pick<ComputerReport, 'effects' | 'writes'> & { outward?: boolean }, quiet: 'ended' | 'waiting'): string {
    const done = report.effects.filter((effect) => effect.state === 'done').map((effect) => (DONE_WORDS[effect.kind] ?? (() => 'Something was done.'))(effect.where));
    const unsure = report.effects
        .filter((effect) => effect.state === 'unknown')
        .map((effect) => `I'm not sure the ${UNSURE_NOUN[effect.kind] ?? 'step'}${effect.where ? ` at ${effect.where}` : ''} went through, so check it before you rely on it.`);
    const parts = [...done, ...unsure];
    if (parts.length > 0) return parts.join(' ');
    if (!report.writes) return 'I only looked, so nothing was sent, filled in or changed.';
    if (quiet === 'waiting') return 'Nothing has been sent or paid yet.';
    // Said only where sending or paying was part of the job; when Orbit does not say, as before
    return report.outward === false ? '' : 'My record shows nothing was sent or paid.';
}

const STEP_NAME: Record<Waiting, string> = {
    details: 'step for your details',
    signin: 'sign-in',
    upload: 'upload',
    pay: 'payment step',
    submit: 'submit step',
    answer: 'question',
};

const NEEDS_NEXT: Record<Waiting, string> = {
    details: 'Tap Take over, then “Fill in my details”.',
    signin: 'Tap Take over and sign in, then hand it back and I’ll carry on.',
    upload: 'Tap Take over and choose the file to upload, then hand it back.',
    pay: 'The next step is paying, and that is always yours. Tap Take over, pay, then hand it back.',
    submit: 'The next step is submitting, and that is always yours. Tap Take over, look it over, submit, then hand it back.',
    answer: 'I need something from you. Tap Take over to see what, then hand it back.',
};

/** The same asks when the screen is already the person's (8 Dec): nothing to take over, so it says what to do on the screen they have. */
const NEEDS_NEXT_YOURS: Record<Waiting, string> = {
    details: 'You have the screen: tap “Fill in my details”.',
    signin: 'You have the screen: sign in, then hand it back and I’ll carry on.',
    upload: 'You have the screen: choose the file to upload, then hand it back.',
    pay: 'The next step is paying, and that is always yours. You have the screen: pay, then hand it back.',
    submit: 'The next step is submitting, and that is always yours. You have the screen: look it over, submit, then hand it back.',
    answer: 'I need something from you. You have the screen: have a look, then hand it back.',
};

const NEEDS_NEXT_YOURS_AR: Record<Waiting, string> = {
    details: 'الشاشة بيدك. اضغط على «أدخِل بياناتي».',
    signin: 'الشاشة بيدك. سجّل الدخول ثم أعد التحكم لأتابع.',
    upload: 'الشاشة بيدك. اختر الملف الذي تريد رفعه ثم أعد التحكم.',
    pay: 'الخطوة التالية هي الدفع، وهي لك وحدك. الشاشة بيدك. ادفع ثم أعد التحكم.',
    submit: 'الخطوة التالية هي الإرسال، وهي لك وحدك. الشاشة بيدك. راجع ما سترسله، ثم أرسله وأعد التحكم.',
    answer: 'أحتاج منك شيئًا. الشاشة بيدك. ألقِ نظرة ثم أعد التحكم.',
};

/** The same receipt while waiting, in the language of the job. Keep the outcome of each attempt and any pending refund distinct. */
function waitingReceiptAr(report: ComputerReport, ended = false): string {
    const names: Record<string, string> = { send: 'الإرسال', publish: 'النشر', upload: 'الرفع', details: 'إدخال بياناتك', submit: 'تقديم الطلب', pay: 'الدفع' };
    const parts = report.effects.map((effect) => {
        const step = (names[effect.kind] ?? 'تنفيذ الخطوة') + (effect.where ? ` في ${effect.where}` : '');
        return effect.state === 'done' ? `تمّ ${step}.` : `لست متأكدًا من اكتمال ${step}. تحقّق من ذلك قبل الاعتماد عليه.`;
    });
    if (parts.length === 0 && (!ended || !report.writes || report.outward)) {
        parts.push(!report.writes ? 'اكتفيت بالاطّلاع، فلم أرسل أو أدخل أو أغيّر شيئًا.' : ended ? 'لا يظهر في سجلي أنني أرسلت أو دفعت شيئًا.' : 'لم يُرسل أو يُدفع شيء بعد.');
    }
    if (report.refundPendingMicros > 0) {
        const amount = moneyText(report.refundPendingMicros).replace('less than ', 'أقل من ');
        parts.push(`لا يزال ردّ مبلغ ${amount} قيد الانتظار.`);
    }
    return parts.join(' ');
}

/** What Brick says, in its own voice. */
export function reportText(report: ComputerReport): string {
    const words = bareReportText(report);
    // Said once a month, on a finished job, with no number
    const arabic = arabicJob(report.title);
    const said = report.timeWarning ? `${words} ${arabic ? TIME_WARNING_AR : TIME_WARNING_TEXT}` : words;
    // A goal or task's job that outlasted its check: what it found comes with the news
    return report.answer ? `${said}\n\n${arabic ? 'ما وجدته' : 'What it found'}:\n${report.answer}` : said;
}

/** Why Orbit stopped a goal or task's job, in words: its own rules, never "a rule you set". */
const GOAL_STOP_SAID: Record<GoalStop, (name: string) => string> = {
    goals_time: (name) => `I stopped ${name}: goals and tasks have used their share of this month's computer time.`,
    not_agreed: (name) => `I stopped ${name}: the goal or task it was for no longer has your yes to use my computer.`,
    goal_stopped: (name) => `I stopped ${name} because the goal or task it was for was paused, changed or ended.`,
};

const GOAL_STOP_AR: Record<GoalStop, (name: string) => string> = {
    goals_time: (name) => `أوقفت «${name}» لأن الأهداف والمهام استنفدت حصتها من وقت الحاسوب لهذا الشهر.`,
    not_agreed: (name) => `أوقفت «${name}» لأنك لم تعد تسمح لهذا الهدف أو المهمة باستخدام حاسوبي.`,
    goal_stopped: (name) => `أوقفت «${name}» لأن الهدف أو المهمة المرتبطة بها توقفت مؤقتًا أو تغيّرت أو انتهت.`,
};

export const TIME_WARNING_AR = 'استخدمت معظم وقت الحاسوب لهذا الشهر. سأواصل المحادثة كالمعتاد، وتتوقف مهام الحاسوب مؤقتًا إذا نفد الوقت. [عرض الاستخدام](#usage).';
export const TIME_WARNING_TEXT = "One thing to know: most of this month's computer time is used. I'll keep chatting as always, and computer jobs pause if it runs out. [See usage](#usage).";

/** The card under a report of the month running out: what they can do, and whether the job starts again by itself. */
export function computerTimeOf(report: ComputerReport): ComputerTimeOut | undefined {
    if (!report.renewsAt) return undefined;
    // A job that ended does not start again; a paused one does, unless the person held its screen (it asks first)
    // The card carries the title in a field of its own, which the send does not mask
    return { title: hideSecrets(report.title), renewsAt: report.renewsAt, resumes: report.kind === 'paused' && !report.heldScreen };
}

function bareReportText(report: ComputerReport): string {
    const name = nameOf(report.title);
    const arabic = arabicJob(report.title);
    switch (report.kind) {
        case 'done': {
            // What it made is said to be on its way, never that it is attached: the file card is the proof, and what could not go is said after, in its own message
            const attached = report.handed.length > 0 ? ` It made ${list(report.handed.map((file) => file.name))}, and I'm sending ${report.handed.length === 1 ? 'it' : 'them'} below.` : '';
            const saved = report.files.length > 0 ? ` ${report.handed.length > 0 ? 'It also saved' : 'It saved'} ${list(report.files.slice(0, 3))}${report.files.length > 3 ? ` and ${report.files.length - 3} more` : ''} on its computer.` : '';
            return `${name} is done.${thenReceipt(receiptOf(report))}${attached}${saved}`;
        }
        case 'needs': {
            const showReceipt = report.effects.length > 0 || report.waitingFor === 'pay' || report.waitingFor === 'submit' || report.refundPendingMicros > 0;
            const details = report.waitingFor === 'details' && report.ready && !report.effects.some((effect) => effect.kind === 'details' && (effect.state === 'done' || effect.state === 'unknown'))
                ? { what: report.ready.what.trim().replace(/[.!?]+$/, ''), where: report.ready.where.trim().replace(/[.!?]+$/, '') }
                : undefined;
            if (arabic && report.screenYours) {
                const ready = details ? ` أنا جاهز لإدخال ${details.what} في ${details.where}، ولم يصله شيء من بياناتك بعد.` : '';
                return `«${name}» تنتظرك.${ready}${showReceipt ? ' ' + waitingReceiptAr(report) : ''} ${NEEDS_NEXT_YOURS_AR[report.waitingFor ?? 'answer']}`;
            }
            const next = (report.screenYours ? NEEDS_NEXT_YOURS : NEEDS_NEXT)[report.waitingFor ?? 'answer'];
            const ready = details ? ` I'm ready to put in ${details.what} at ${details.where}, and nothing of yours has reached it yet.` : '';
            const so = showReceipt ? ` ${receiptOf(report, 'waiting')}` : '';
            return `${name} needs you.${ready}${so} ${next}`;
        }
        case 'failed': {
            const why = report.why ? ` ${capital(sentence(report.why))}` : '';
            // A refund that is still pending is said in the receipt as pending: the try is not said to be given back until it is
            const back = report.givenBack && report.refundPendingMicros <= 0 ? " This try won't count against your month." : '';
            return `I couldn't finish ${name}.${why}${thenReceipt(receiptOf(report))} My computer kept what I had ready.${back} Want me to try again, or would you rather do that step yourself?`;
        }
        case 'unanswered': {
            const step = report.waitedFor ? `the ${STEP_NAME[report.waitedFor]}` : 'a step that needed you';
            return `${name} stopped waiting for you. I waited at ${step} and nobody came, so my computer went to rest.${thenReceipt(receiptOf(report))} Everything is saved: tell me when you're ready and I'll pick it up from there.`;
        }
        case 'month':
            if (arabic) return `نفد وقت الحاسوب لهذا الشهر أثناء «${name}». حُفظ ما أنجزته.${thenReceipt(waitingReceiptAr(report, true))} للمتابعة، اضغط على «اطلب المزيد» في الاستخدام ثم اطلب مني المتابعة.${report.renewsAt ? ` لن تُستأنف تلقائيًا، ويتجدّد وقت الحاسوب في ${renewalDay(report.renewsAt, true)}.` : ''}`;
            return `My computer time for this month ran out partway through ${name}. What I'd done is saved.${thenReceipt(receiptOf(report))} To go on, tap Ask for more in Usage, then ask me to carry on.${report.renewsAt ? ` It won't start again by itself; computer time comes back on ${renewalDay(report.renewsAt)}.` : ''}`;
        case 'rule': {
            if (arabic && report.goalStop) return `${GOAL_STOP_AR[report.goalStop](name)}${thenReceipt(waitingReceiptAr(report, true))} احتفظ حاسوبي بما أعددته.`;
            if (report.goalStop) return `${GOAL_STOP_SAID[report.goalStop](name)}${thenReceipt(receiptOf(report))} My computer kept what I had ready.`;
            const said = report.why ? ` You said: “${report.why.replace(/[.!?]+$/, '')}”.` : '';
            return `I stopped ${name} because of a rule you set.${said}${thenReceipt(receiptOf(report))} My computer kept what I had ready.`;
        }
        // A job Orbit paused by itself mid-job (decisions 23 Nov, section 1): said once, with no number and no price; nothing of it is lost and it carries on by itself
        case 'paused':
            if (arabic && report.pausedWhy === 'allowance') {
                if (report.heldScreen) return `استعدت التحكم بالشاشة وأوقفت «${name}» مؤقتًا لنفاد وقت الحاسوب لهذا الشهر. المهمة وملفاتها محفوظة. اضغط على «اطلب المزيد» في [الاستخدام](#usage)، وسأستأذنك قبل المتابعة.${report.renewsAt ? ` يتجدّد وقت الحاسوب في ${renewalDay(report.renewsAt, true)}.` : ''}`;
                return `أوقفت «${name}» مؤقتًا لنفاد وقت الحاسوب لهذا الشهر. لم يَضِع شيء. اضغط على «اطلب المزيد» في [الاستخدام](#usage) وستُستأنف تلقائيًا.${report.renewsAt ? ` ستُستأنف أيضًا تلقائيًا في ${renewalDay(report.renewsAt, true)}.` : ''}`;
            }
            // The person held the screen when the limit was reached: Brick took it back to pause the job, and it never carries on by itself (it asks first), so these two lines are said in place of the usual ones (section 7)
            if (report.heldScreen) {
                return report.pausedWhy === 'rule'
                    ? `I had to take the screen back and pause “${name}”: it reached the spending limit you set. The job and its files are kept. Raise the limit or say resume.`
                    : `I had to take the screen back and pause “${name}”: this month's computer time is used up. The job and its files are kept. Tap Ask for more in [Usage](#usage), and I'll ask you before I carry on.${report.renewsAt ? ` Computer time comes back on ${renewalDay(report.renewsAt)}.` : ''}`;
            }
            return report.pausedWhy === 'rule'
                ? `I paused “${name}”: it reached the spending limit you set. Nothing is lost. Raise the limit or say resume.`
                : `I paused “${name}”: this month's computer time is used up. Nothing is lost. Tap Ask for more in [Usage](#usage) and it carries on by itself.${report.renewsAt ? ` It also starts again by itself on ${renewalDay(report.renewsAt)}.` : ''}`;
        // And once when it carries on by itself
        case 'carried_on':
            return `I'm carrying on with “${name}”.`;
        // More time arrived and the pause is over, but another job has the computer (or every computer is busy): it is in line, not running. One line for either reason: "when its turn comes" is true for both (GPT's sixth answer, finding 5)
        case 'back_in_line':
            return `“${name}” is back in line. It carries on by itself when its turn comes.`;
        // More time arrived, but something about the job changed while it waited (or the person held its screen), so it asks: a yes is the person's own resume
        case 'can_carry_on':
            return `“${name}” can carry on now. Want me to?`;
        // The person's screen was gone (closed, hidden, or they left Universe) and did not come back, so Orbit gave the computer back (8 Dec): said once
        case 'screen_back':
            if (arabic) return `أغلقت شاشتي فاستعدت التحكم وتابعت العمل على «${name}». يمكنك الضغط على «تولَّ التحكم» في أي وقت.`;
            return `You closed my screen, so I took it back and carried on with “${name}”. Tap Take over any time.`;
        // Halfway through a wait nobody answered: one reminder, never another (the wait itself ends as it always did)
        case 'reminder':
            if (arabic) return `«${name}» ما زالت تنتظرك. اضغط على «تولَّ التحكم» لترى ما تحتاجه.`;
            return `“${name}” is still waiting for you. Tap Take over to see what it needs.`;
        case 'late': {
            // Only what Orbit's record proves: the provider's log confirmed it later, nothing was ever charged for it. Said once, as one message, whatever the number of Apps
            // The count of ALL the distinct Apps Orbit named (the names kept are only the first few): "and N more" is how many were left out, whatever the limit of names kept
            const total = Math.max(report.appsTotal, report.apps.length);
            const named = total > APPS_NAMED ? [...report.apps.slice(0, APPS_NAMED - 1), `${total - (APPS_NAMED - 1)} more`] : report.apps;
            // What Orbit's record proves is that the provider confirmed a step of the App completed: "sent" or "delivered" is never said (Orbit names the App and nothing of what the step did;
            // a search App's step is a search, which sends nothing). A search App is said as its search that completed
            const searches = named.filter((one) => isSearchApp(one, report.searchApps)).map((one) => one.replace(/\s+search$/i, ''));
            const others = named.filter((one) => !isSearchApp(one, report.searchApps));
            const several = others.length > 1 || others.some((one) => MORE_APPS.test(one));
            const said = [
                ...(searches.length > 0 ? [`your ${list(searches)} ${searches.length === 1 ? 'search' : 'searches'} completed`] : []),
                ...(others.length > 0 ? [`${list(others)} confirmed the ${several ? 'steps' : 'step'} completed`] : []),
            ];
            return `Update: ${said.join(', and ')}. You weren’t charged for ${total === 1 ? 'that step' : 'those steps'}.`;
        }
    }
}

/** The "Worked on its computer · 9 min" line a finished job shows above its message, in the field the game already draws for a reply's steps. */
export function workedLine(report: Pick<ComputerReport, 'title' | 'seconds'>, now: number = Date.now()): { field: StepsField; text: string } {
    const secs = Math.max(1, report.seconds);
    const detail = nameOf(report.title, 60);
    const field: StepsField = {
        v: 1,
        state: 'done',
        line: 'Worked on its computer',
        startedAt: Math.round(now - secs * 1000),
        tookMs: Math.round(secs * 1000),
        steps: [{ doing: 'Working on its computer', done: 'Worked on its computer', ...(detail ? { detail } : {}), state: 'done', kind: 'write', ms: Math.round(secs * 1000) }],
    };
    return { field, text: 'Worked on its computer' };
}

// --- saying it -------------------------------------------------------------------------------------------------------------------------------

/** What this part asks of Orbit. */
export interface ComputerReportsApi {
    /** What is to be told now; throws when Orbit cannot be asked (nothing is lost: it is offered again). */
    reports(): Promise<ComputerReport[]>;
    /** Orbit is told it reached the chat. False when Orbit did not take it: it is offered again and said again as the same message. */
    /** `warned`: the message in the chat carries the once-a-month computer time line, so Orbit counts it as said. */
    keepTold(report: Pick<ComputerReport, 'jobId' | 'kind' | 'seq'> & { through?: string | null; warned?: boolean }): Promise<boolean>;
    /** Orbit is told it can never reach the chat, and why: it is not offered again and is not "told"; what the job made stays in Files. False when Orbit did not take it. */
    keepUndeliverable(report: Pick<ComputerReport, 'jobId' | 'kind' | 'seq'> & { through?: string | null }, why: UndeliverableWhy): Promise<boolean>;
    /** Orbit is told this file is in the chat, so a restart never sends it again and Files shows it as delivered. False when Orbit did not take it. */
    keepFileDelivered(jobId: string, fileId: string): Promise<boolean>;
    /** The bytes of one handed-over file, or null when Orbit no longer has it. Throws when Orbit cannot be asked (it is asked again). */
    file(jobId: string, fileId: string): Promise<Buffer | null>;
}

/** A file to put in the chat as a card. Its bytes are fetched only when it is its turn, so a report with several never holds them all at once. */
export interface AttachedFile {
    id: string;
    name: string;
    mime: string;
    bytes: number;
    load(): Promise<Buffer | null>;
    /** Said the moment the file is in the chat. */
    delivered(): Promise<void>;
}

/** What happened to the files of one message: the ones in the chat, and the ones that did not go (`again`: it may go on a later try; `gone`: Orbit no longer keeps it). */
export interface FilesAnswer {
    attached: string[];
    missed: { id: string; name: string; again: boolean; gone?: boolean }[];
}

/** Why a report can never reach the chat (the words Orbit keeps). `refused`: the chat server turned the message down for good. */
export type UndeliverableWhy = 'no_chat' | 'not_allowed' | 'origin_gone' | 'refused';

/** What saying something came to: in the chat, not yet (try again), or never (and why). */
/**
 * What is in the chat under that transaction id when it is not these words (asked for with `again`): the words there (null when they
 * cannot be read), and whether that message tells the very same things.
 */
export interface EarlierWords {
    words: string | null;
    sameThings: boolean;
}

export type ComputerSpoke = { ok: true; eventId: string; earlier?: EarlierWords; files?: FilesAnswer } | { ok: false; reason: UndeliverableWhy | 'unsure' };

/** Says something in a person's own chat with a Brick; `steps` puts a "Worked on its computer" line above it, `files` follow it as file cards. */
export interface ComputerSpeaker {
    say(
        brickId: string,
        matrixUserId: string,
        text: string,
        transactionId: string,
        extra?: { steps?: { field: StepsField; text: string }; files?: AttachedFile[]; room?: string; computerTime?: ComputerTimeOut; again?: boolean; fields?: { 'universe.computerRenewsAt': string } }
    ): Promise<ComputerSpoke>;
}

/** How many times a file that keeps failing to reach the chat is tried before it is given up on (the message says it did not go). Each try is a round, 10 seconds apart. */
export const FILE_TRIES = 6;

/** Said once for the files that did not go: where each one is (in Files, unless Orbit no longer has it). */
export function missedText(files: { name: string; gone?: boolean }[]): string {
    const kept = files.filter((file) => !file.gone).map((file) => file.name);
    const lost = files.filter((file) => file.gone).map((file) => file.name);
    const parts: string[] = [];
    if (kept.length > 0) parts.push(`I couldn't attach ${list(kept)} here. ${kept.length === 1 ? "It's" : "They're"} saved in your Files.`);
    if (lost.length > 0) parts.push(`I can't attach ${list(lost)}: ${lost.length === 1 ? 'it is' : 'they are'} no longer kept.`);
    return parts.join(' ');
}

export class ComputerReports {
    private running = false;
    private timer: NodeJS.Timeout | undefined;
    private stopped = false;
    /** Files of a report already in the chat, and how many rounds a report's files have failed: only so a retry does the rest and gives up in the end. */
    private readonly attached = new Map<string, Set<string>>();
    private readonly failedRounds = new Map<string, number>();
    /** Files of a report that were given up on and said so in the chat (they are in Files): never tried again on a later round, so a card never follows the words "I couldn't attach it". */
    private readonly givenUp = new Map<string, Set<string>>();
    /** How many rounds Orbit did not take a file's "delivered" mark for a report: bounded, like the rounds of files that could not go. */
    private readonly unmarkedRounds = new Map<string, number>();

    constructor(
        private readonly api: ComputerReportsApi,
        private readonly speaker: ComputerSpeaker,
        private readonly log: Pick<Console, 'warn'> = console
    ) {}

    /** Asks Orbit every `everyMs`, one round after another: a slow round never overlaps the next. */
    start(everyMs: number): void {
        this.stopped = false;
        const next = () => {
            if (this.stopped) return;
            this.timer = setTimeout(async () => {
                await this.tick();
                next();
            }, everyMs);
            this.timer.unref?.();
        };
        next();
    }

    stop(): void {
        this.stopped = true;
        if (this.timer) clearTimeout(this.timer);
    }

    /** One round: what is to be told is said, oldest first, each once. Returns how many were said. Safe to call twice at once: the second does nothing. */
    async tick(): Promise<number> {
        if (this.running) return 0;
        this.running = true;
        try {
            let reports: ComputerReport[];
            try {
                reports = await this.api.reports();
            } catch (error) {
                this.log.warn('[ComputerReports] Could not ask Orbit what is to be told:', error instanceof Error ? error.message : error);
                return 0;
            }
            let said = 0;
            for (const report of reports) {
                if (this.stopped) break;
                try {
                    if (await this.sayOne(report)) said += 1;
                } catch (error) {
                    // One report that breaks never stops the ones behind it; Orbit offers it again
                    this.log.warn(`[ComputerReports] Could not tell about job ${report.jobId}:`, error instanceof Error ? error.message : error);
                }
            }
            return said;
        } finally {
            this.running = false;
        }
    }

    /** True when it went out. One that can never go is told to Orbit as undeliverable, with why (never as told); one that could not go just now is left for the next round. */
    private async sayOne(report: ComputerReport): Promise<boolean> {
        if (!report.matrixUserId) return this.letGo(report, 'no_chat');
        const sent = this.attached.get(report.key) ?? new Set<string>();
        const files: AttachedFile[] =
            report.kind === 'done'
                ? report.handed
                      .filter((file) => !sent.has(file.id) && !this.givenUp.get(report.key)?.has(file.id))
                      .map((file) => ({ ...file, load: () => this.api.file(report.jobId, file.id), delivered: async () => void (await this.api.keepFileDelivered(report.jobId, file.id)) }))
                : [];
        // The Game renders the renewal in the owner's locale. Only an addressed, current report gets the matching card.
        const renewal = report.origin && report.renewsAt === nextRenewal() && (report.kind === 'month' || (report.kind === 'paused' && report.pausedWhy === 'allowance'));
        const card = renewal ? computerTimeOf(report) : undefined;
        const words = report.renewsAt ? reportText({ ...report, renewsAt: undefined }) : reportText(report);
        const spoke = await this.speaker.say(report.botId, report.matrixUserId, words, report.key, {
            // Back to the conversation the job began in: never a chat made or picked for it
            ...(report.origin ? { room: report.origin.ref } : {}),
            ...(card ? { fields: { 'universe.computerRenewsAt': card.renewsAt }, computerTime: card } : {}),
            ...(report.kind === 'done' ? { steps: workedLine(report), ...(files.length > 0 ? { files } : {}) } : {}),
            // Read back what is in the chat: another bot server may have posted this report first, without the computer time line
            ...(report.timeWarning ? { again: true } : {}),
        });
        if ('eventId' in spoke) {
            for (const id of spoke.files?.attached ?? []) sent.add(id);
            this.attached.set(report.key, sent);
            const missed = spoke.files?.missed ?? [];
            // A file that could not go just now (the chat or Orbit did not answer) is tried again on the next round, a few times; the message and the files already in the chat are the same events
            const rounds = (this.failedRounds.get(report.key) ?? 0) + (missed.some((file) => file.again) ? 1 : 0);
            if (missed.some((file) => file.again) && rounds < FILE_TRIES) {
                this.failedRounds.set(report.key, rounds);
                return false;
            }
            if (missed.length > 0) {
                // Said once, as its own message, so nobody waits for a card that will not come: the file is in Files
                const noted = await this.speaker.say(report.botId, report.matrixUserId, missedText(missed), `${report.key}:missed`, report.origin ? { room: report.origin.ref } : undefined);
                if (!('eventId' in noted) && noted.reason === 'unsure') return false;
                // It is said: these files are not tried again, even when the report stays open for a mark Orbit has not taken yet
                const given = this.givenUp.get(report.key) ?? new Set<string>();
                for (const file of missed) given.add(file.id);
                this.givenUp.set(report.key, given);
            }
            // Orbit may have missed a file's own mark (it is said again, and is safe to say twice): Files must not show a file in the chat as not delivered
            // A mark Orbit did not take keeps the report open: the files already in the chat are remembered in `sent` and are not sent again, only the mark is made again next round,
            // and the report is not "told" while a file in the chat still shows as not delivered
            let unmarked = 0;
            for (const id of sent) if (!(await this.api.keepFileDelivered(report.jobId, id))) unmarked += 1;
            if (unmarked > 0) {
                // Never told while a file in the chat still shows as not delivered: telling it would make Orbit stop offering the report, and Files would keep saying "not delivered"
                // for good. Only the mark is made again, every round, until Orbit takes it (a file Orbit no longer holds counts as marked), and nothing is sent twice
                const tries = (this.unmarkedRounds.get(report.key) ?? 0) + 1;
                this.unmarkedRounds.set(report.key, tries);
                // Said on the first round and then every FILE_TRIES rounds, so an Orbit that stays down does not fill the log
                if (tries === 1 || tries % FILE_TRIES === 0) {
                    this.log.warn(`[ComputerReports] Orbit did not keep that ${unmarked} file(s) of job ${report.jobId} reached the chat (round ${tries}); the mark is made again next round, nothing is sent twice`);
                }
                return false;
            }
            this.unmarkedRounds.delete(report.key);
            this.attached.delete(report.key);
            this.failedRounds.delete(report.key);
            this.givenUp.delete(report.key);
            const warned = report.timeWarning && (!spoke.earlier || !!spoke.earlier.words?.includes(arabicJob(report.title) ? TIME_WARNING_AR : TIME_WARNING_TEXT));
            if (!(await this.api.keepTold(warned ? { ...report, warned } : report))) this.log.warn(`[ComputerReports] Orbit did not keep that job ${report.jobId} (${report.kind}) was told; it goes out again as the same message`);
            return true;
        }
        if (spoke.reason === 'unsure') return false;
        return this.letGo(report, spoke.reason);
    }

    /** It can never reach the chat: Orbit is told so, and why. It is not "told", and the result stays with the person in Files. Always false (nothing was said). */
    private async letGo(report: ComputerReport, why: UndeliverableWhy): Promise<false> {
        this.log.warn(`[ComputerReports] Job ${report.jobId} (${report.kind}) cannot be told in chat (${why}); kept as undelivered, its result stays in Files`);
        await this.api.keepUndeliverable(report, why);
        this.attached.delete(report.key);
        this.failedRounds.delete(report.key);
        this.givenUp.delete(report.key);
        this.unmarkedRounds.delete(report.key);
        return false;
    }
}
