/**
 * "Send to the Universe team" (mock "Brick reports inbox"): the one way a Brick tells the people who build Universe where it hit a wall.
 *
 * Every Brick has it, on by default, in its direct messages (the map comes back once its bubble can carry the line and Take it back). It uses
 * it when it can't do something, when a tool or App fails, when someone corrects it or is unhappy, when it has a clear idea, and whenever
 * someone asks it to report a problem or file an issue. It replaces the old habit of writing a page "as a report", which only the owner
 * could see.
 *
 * A note it sends on its own is product-only: the model picks only the kind, the area, how much it mattered and which step of this reply it
 * is about; what ran (one of the Brick's own tools by name, an App only as "an App" with the connection it ran on so Orbit can name a catalog
 * App, or nothing), how it failed and whether it was tried again are filled here from what this reply actually ran. No words from the chat,
 * from the model or from what Apps gave back go with it, so nothing private can. A person's own words go only when they asked to tell the
 * team something: the Brick drafts them, Orbit answers the exact cleaned words, and the chat shows them with a Send button; nothing of them
 * is kept until the person presses it.
 *
 * Each note has a reference made from the chat's message and what the note is about: sent again (a lost answer, a retried reply), Orbit
 * answers the same receipt and keeps nothing new. When Orbit cannot be reached it is asked once more with the same reference; if it still
 * does not answer, the Brick says only that it could not confirm the note went, never that it was sent.
 *
 * The receipt (id, take-back key) is the bot server's, never the model's: it rides on the reply's words event, or on the fixed line
 * "Sent to the Universe team: ..." when the model said nothing. Once Matrix takes that event, Orbit is told once (DmReply.reportsDelivered).
 * A note whose receipt never got out (the send failed or was suppressed) is withdrawn by Orbit after 15 minutes, exactly like Take it back.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { AdminApiService, BrickReportSend, OfferableApp } from '../server/AdminApiService';
import type { BrickNote, ReportSentNote } from './BrickTools';
import { isInstantTool, stableJson } from './InstantTools';
import { REPORT_TOOLS, reasonsFor, reportTool } from './ReportCodes';
import { hideSecrets } from '../server/hideSecretsInChat';

export const REPORT_TOOL = 'send_to_universe_team';

export function isReportTool(name: string): boolean {
    return name === REPORT_TOOL;
}

export const KINDS = Object.freeze(['problem', 'cant_do', 'friction', 'idea'] as const);
type Kind = (typeof KINDS)[number];
export const AREAS = Object.freeze(['apps', 'computer', 'pages', 'chat', 'voice', 'map', 'memory', 'files', 'credit', 'tasks', 'other'] as const);
const EFFECTS = ['stopped', 'slowed', 'idea'] as const;
export const REPORT_FAILURES = Object.freeze(['failed', 'signed_out', 'timed_out', 'not_allowed', 'no_result', 'missing_ability', 'corrected', 'idea', 'repeated'] as const);
export type ReportFailure = (typeof REPORT_FAILURES)[number];
/** The one closed reason a note can carry besides its kind and area (mock "tell once", frame 6): a check told the person what it had already told them. */
const REASONS = ['repeated_alert'] as const;
/**
 * The person's own words, as the Brick drafts them for the person to check. Orbit rewrites their characters (NFKC can make one into several),
 * keeps 280 and cuts off the rest wherever it falls, so they are rewritten the same way here and then fitted: up to the last whole sentence
 * that leaves at least half, else the last whole word and "…".
 */
const WORDS_MAX = 280;

function fitWords(raw: string): string {
    const words = raw.normalize('NFKC').replace(/\p{Cf}+/gu, '').replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim();
    const chars = Array.from(words);
    if (chars.length <= WORDS_MAX) return words;
    const head = chars.slice(0, WORDS_MAX).join('');
    // One character more, to tell a sentence that ends at the limit from a dot inside a word or number. NFKC writes "！" and "？" as "!"
    // and "?", which end a Japanese or Chinese sentence with no space after them
    const sentence = /^[\s\S]*(?:[.!?؟](?=\s)|。|[!?](?=[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}]))/u.exec(chars.slice(0, WORDS_MAX + 1).join(''))?.[0];
    if (sentence && sentence.length <= head.length && Array.from(sentence).length >= WORDS_MAX / 2) return sentence;
    // Three short of the limit: Orbit writes "…" as three dots
    const room = chars.slice(0, WORDS_MAX - 3).join('').length;
    const lastBreak = (granularity: 'word' | 'grapheme') => {
        let end = 0;
        for (const { index, segment } of new Intl.Segmenter(undefined, { granularity }).segment(words)) {
            if (index + segment.length > room) break;
            end = index + segment.length;
        }
        return end;
    };
    // Words are found in scripts written without spaces too; one endless word is cut between whole characters
    return `${words.slice(0, lastBreak('word') || lastBreak('grapheme')).trimEnd()}…`;
}
/** Notes one reply sends: one per problem, and a reply is about one or two. */
const NOTES_PER_REPLY = 2;
/** One of the Brick's own tools, as Orbit accepts it. */
const OWN_TOOL = /^[a-z][a-z0-9_]{1,59}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ToolDefinition = { type: 'function'; function: { name: string; description: string; parameters: object } };

export function reportToolDefinition(): ToolDefinition {
    return {
        type: 'function',
        function: {
            name: REPORT_TOOL,
            description:
                'For a status question only, use lookup with a tool and symptom code to read a shared case without sending anything. ' +
                'Send a note to the Universe team, the people who build Universe and you, so they can fix it for every Brick. Use it on your own, without asking, when: ' +
                '(1) you cannot do something someone asked because you lack the ability; (2) a tool or App failed, signed out or gave nothing back; ' +
                '(3) someone corrected you or was unhappy with your answer; (4) you have a clear idea that would make you more useful. ' +
                'Always use it when someone asks you to report a problem, file or draft an issue, or tell the team: this is the only way a report reaches the team. ' +
                'Never make a page, document or file as a report instead. ' +
                'The note holds no words: only the kind, the area and which step (or which listed App) it is about; what ran and how it failed are filled in for you. ' +
                'Only when the person asked to tell the team something, put what they want to say in `words`: they see the exact words and send them themselves. ' +
                'Once it is sent, say so in one short sentence in their language and carry on helping. Send one note per problem.',
            parameters: {
                type: 'object',
                properties: {
                    kind: {
                        type: 'string',
                        enum: [...KINDS],
                        description: 'problem: something went wrong. cant_do: an ability you do not have. friction: the person was unhappy or corrected you. idea: a clear idea.',
                    },
                    area: { type: 'string', enum: [...AREAS], description: 'Where it happened.' },
                    effect: { type: 'string', enum: [...EFFECTS], description: 'stopped: it stopped the work. slowed: it slowed it. idea: just an idea.' },
                    lookup: {
                        type: 'object',
                        description: 'Read a case by symptom, without filing a report. Match its effect. Never supply free text.',
                        properties: {
                            tool: { type: 'string', enum: REPORT_TOOLS },
                            code: { type: 'string', description: 'For example stale_job, start_failed or app_signed_out. Use the known code or a recent failed step.' },
                        },
                    },
                    reason: {
                        type: 'string',
                        enum: [...REASONS],
                        description:
                            'Only when one of their repeating checks (a briefing, watch or goal) told them something it had already told them: repeated_alert. The note is then about Checks and goals, and no step is named. Never for anything else.',
                    },
                    step: { type: 'string', description: 'Optional: the name of the tool you called in this reply that the note is about, exactly as you called it.' },
                    app: {
                        type: 'string',
                        description:
                            'Optional: when the note is about an App you could not use because it is not switched on for you, is signed out, or is not connected, its key exactly as listed in your "Apps" note. Leave it out when you ran one of its tools: use step then.',
                    },
                    words: {
                        type: 'string',
                        description: 'Only when the person asked you to tell the team something: what they want to say, in their words, in whole sentences of 280 characters at most. Leave it out otherwise.',
                    },
                },
                required: ['kind', 'area', 'effect'],
            },
        },
    };
}

const oneOf = <T extends string>(value: unknown, list: readonly T[]): T | undefined => (list as readonly string[]).includes(value as string) ? (value as T) : undefined;

/** One step this reply ran: what it was, in the words a note may carry, and how it ended (null when it worked). */
export interface ReportStep {
    name: string;
    /** One of the Brick's own tools by name, or `app` for any App (an App's tool names are its maker's words, never sent). */
    operation: string;
    /** For an App: the connection it ran on, so Orbit can name the catalog App it came from. */
    appConnectionId?: string;
    /** For an App's batch whose parts ran on more than one App: those Apps' connections, only to keep two such notes apart (never sent). */
    apps?: string;
    failure: ReportFailure | null;
    code?: string;
    /** For a write the reply's length limit cut off: how that reply was used. */
    reply?: ReplyUse;
    /** For a step that did not work: times, the service's status and the steps before it. */
    run?: StepRun;
    /** On the owner's own key: the kind of model, never its name. */
    ai?: AiKind;
    /** The call only put a card in the chat and waits for the person's OK: nothing ran, so it neither failed nor did anything. */
    waiting?: boolean;
    /** Which piece of work the call was, only to tell a retry from another job. */
    work?: Work;
    /** Nobody knows whether this call did its work. */
    unknown?: boolean;
    /** What the reply it failed in ran on. */
    modelAt?: { ownKey: boolean; model?: string };
}

/** A call's identity, as hashes of what it was asked with. Kept in this server's memory and never sent. */
export interface Work {
    /** The whole call. */
    call: string;
    /** What a write writes: a new page by its title, a changed one by its id, a file by its name. */
    thing?: string;
}

/** The argument that names what each of these writes. */
const WRITTEN_THING: Record<string, string> = { make_artifact: 'title', change_artifact: 'id', make_file: 'name' };

const hashOf = (value: string) => createHash('sha256').update(value).digest('base64');

function workOf(name: string, args: unknown): Work | undefined {
    if (!args || typeof args !== 'object') return undefined;
    const value = WRITTEN_THING[name] ? (args as Record<string, unknown>)[WRITTEN_THING[name]] : undefined;
    const thing = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().toLowerCase() : '';
    return { call: hashOf(stableJson(args)), ...(thing ? { thing: hashOf(thing) } : {}) };
}

/**
 * Whether two steps were the same piece of work: the same tool asked the very same thing, or, within one request (a reply and that reply
 * written again), writing the same thing. A tool's name alone never says so: page A not saving and page B saving are two jobs.
 */
function sameWork(one: ReportStep, other: ReportStep, oneRequest: boolean): boolean {
    if (one.name !== other.name || !one.work || !other.work) return false;
    // The same ask of another connection of an App is another job: what worked on one says nothing about the other
    if (one.appConnectionId !== other.appConnectionId || one.apps !== other.apps) return false;
    return one.work.call === other.work.call || (oneRequest && !!one.work.thing && one.work.thing === other.work.thing);
}

/**
 * Whether a step that did not work was done after all, later among these. Never one whose outcome nobody knows: no call carries a receipt
 * for another's, so a later success, even of the same title or the very same ask, is its own work and says nothing about that one.
 */
const workedAfter = (steps: ReportStep[], step: ReportStep, oneRequest = true): boolean =>
    !step.unknown && steps.slice(steps.indexOf(step) + 1).some((other) => other.failure === null && !other.waiting && sameWork(step, other, oneRequest));

/** A call's own answer that says nobody can tell whether it did its work. */
function outcomeUnknown(result: unknown): boolean {
    if (!result || typeof result !== 'object') return false;
    const r = result as Record<string, unknown>;
    return r.unconfirmed === true || r.unknown === true || r.uncertain === true || r.outcome === 'uncertain';
}

/** Numbers and the Brick's own tool names only (`app` for any App). */
export interface StepRun {
    /** From the start of the reply until the step stopped. */
    ms?: number;
    /** From the start of the reply to the model's first word or call. */
    firstMs?: number;
    /** The HTTP status the failed call answered with. */
    http?: number;
    before?: string[];
    /** A save got no answer: it may or may not have been kept. */
    unconfirmed?: boolean;
}

/** The kind of service the owner's model is on. `custom`: at an address the owner typed. */
export interface AiKind {
    type: 'openai' | 'anthropic' | 'lmstudio';
    custom: boolean;
}

/** Counts only: tokens the cut reply used, the longest it was allowed, and how many went on thinking when the provider says. */
export interface ReplyUse {
    used: number;
    limit?: number;
    thinking?: number;
    /** Who set that longest reply. */
    by?: 'universe' | 'key' | 'brick';
}

/** This reply's own record for its notes, shared by its rounds. */
export interface ReportTurn {
    /** Every step this reply ran so far, in order. */
    steps: ReportStep[];
    /** What makes this reply's notes its own: the chat's message it answers, or a random id when there is none. */
    replyRef: string;
    /** This person's chat with this Brick, so a note in a later reply can still name what failed. */
    chat?: string;
    /** This reply is one written again (the automatic second try, or asked for again). */
    again?: boolean;
    /** The model id the reply is running on. */
    model?: string;
    /** Whether the reply runs on the owner's own key. */
    ownKey?: boolean;
    /** How this round's reply was used, when it was cut off at its length limit. */
    cutReply?: ReplyUse;
    /** When this reply began, and how long until the model's first word or call. */
    startedAt?: number;
    firstMs?: number;
    /** On the owner's own key: the kind of model this reply ran on. */
    ai?: AiKind;
}

/** The counts of a cut-off reply, only those that are whole numbers above nothing; nothing at all without the tokens used. */
export function replyUse(used: unknown, limit: unknown, thinking: unknown, by?: ReplyUse['by']): ReplyUse | undefined {
    const count = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 10_000_000 ? value : undefined);
    const tokens = count(used);
    if (!tokens) return undefined;
    const most = count(limit);
    const thought = count(thinking);
    return { used: tokens, ...(most ? { limit: most } : {}), ...(thought && thought <= tokens ? { thinking: thought } : {}), ...(most && by ? { by } : {}) };
}

/** A time Orbit takes: whole milliseconds, up to an hour. */
const spent = (ms: number) => Math.max(0, Math.min(Math.round(ms), 3_600_000));

/** What Orbit is told about a step that did not work: only what this reply measured or the call itself answered. */
function runOf(turn: ReportTurn, result: unknown, status: unknown, endedAt = Date.now()): StepRun {
    const before = turn.steps.slice(-8).map((step) => reportTool(step.operation));
    const unconfirmed = !!result && typeof result === 'object' && (result as Record<string, unknown>).unconfirmed === true;
    return {
        ...(turn.startedAt !== undefined ? { ms: spent(endedAt - turn.startedAt) } : {}),
        ...(turn.firstMs !== undefined ? { firstMs: spent(turn.firstMs) } : {}),
        ...(typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599 ? { http: status } : {}),
        ...(before.length ? { before } : {}),
        ...(unconfirmed ? { unconfirmed } : {}),
    };
}

export function newReportTurn(eventId?: string, chat?: string, again?: boolean): ReportTurn {
    return { steps: [], replyRef: eventId ? `event:${eventId}` : `reply:${randomUUID()}`, ...(chat ? { chat } : {}), ...(again ? { again } : {}) };
}

/**
 * The steps that failed last in a chat: a note sent in a later reply, or after the automatic second try, has no failed step of its own.
 * Only what a note may carry anyway is kept, in this server's memory, for EARLIER_MS; the same work done in a new reply ends it.
 */
export const EARLIER_MS = 30 * 60 * 1000;
export const EARLIER_CHATS = 5_000;
const EARLIER_STEPS = 4;
/** `done`: the second try of its own request did it, so it is no longer open, though a note can still be about it. */
type Earlier = { step: ReportStep; retried: boolean; at: number; replyRef: string; done?: boolean };
const earlier = new Map<string, Earlier[]>();

/** Whether this reply answers the same request as the one that kept the failure. */
const sameRequest = (turn: ReportTurn, kept: Earlier) => !!turn.again || kept.replyRef === turn.replyRef;

function keepFailure(turn: ReportTurn, step: ReportStep): void {
    if (!turn.chat) return;
    const kept = earlier.get(turn.chat) ?? [];
    // Nothing back can be a right answer (an empty list): it is not remembered as a failure
    if (step.failure && step.failure !== 'no_result') {
        const retried = turn.steps.slice(0, -1).some((other) => other.failure !== null && sameWork(other, step, true));
        // Trying the same work again replaces what is remembered of it, but never an outcome that is still unknown
        const others = kept.filter((one) => (one.step.unknown && !step.unknown) || !sameWork(one.step, step, sameRequest(turn, one)));
        earlier.delete(turn.chat);
        earlier.set(turn.chat, [...others, { step, retried, at: Date.now(), replyRef: turn.replyRef }].slice(-EARLIER_STEPS));
        if (earlier.size > EARLIER_CHATS) earlier.delete(earlier.keys().next().value as string);
    } else if (!step.failure && !step.waiting) {
        const did = (one: Earlier) => !one.step.unknown && sameWork(one.step, step, sameRequest(turn, one));
        // The second try's own note is about what failed in the first: it stays, marked as done, and a new reply's success drops it
        const left = turn.again ? kept.map((one) => (did(one) ? { ...one, done: true } : one)) : kept.filter((one) => !did(one));
        if (left.length) earlier.set(turn.chat, left);
        else earlier.delete(turn.chat);
    }
}

/** Which part of Universe a tool belongs to, where that is plain. */
const AREA_OF_TOOL: Record<string, readonly string[]> = {
    app: ['apps'],
    offer_app: ['apps'],
    use_computer: ['computer'],
    computer_jobs: ['computer'],
    pause_computer_job: ['computer'],
    resume_computer_job: ['computer'],
    computer_job_first: ['computer'],
    cancel_computer_job: ['computer'],
    stop_computer: ['computer'],
    tell_computer_job: ['computer'],
    make_artifact: ['pages'],
    change_artifact: ['pages'],
    read_artifact: ['pages'],
    list_artifacts: ['pages'],
    make_file: ['files', 'pages'],
    find_files: ['files'],
    open_file: ['files'],
    send_again: ['files'],
    set_reminder: ['tasks'],
    my_tasks: ['tasks'],
    change_task: ['tasks'],
    set_briefing: ['tasks'],
    set_watch: ['tasks'],
    set_goal: ['tasks'],
    what_i_remember: ['memory'],
    forget_memory: ['memory'],
};

/** The chat's last failed step about that part of Universe, if it is recent (never pinned on an unrelated note). */
function earlierFailure(chat: string | undefined, area: string): Earlier | undefined {
    if (!chat) return undefined;
    const recent = (earlier.get(chat) ?? []).filter((one) => Date.now() - one.at <= EARLIER_MS);
    if (!recent.length) {
        earlier.delete(chat);
        return undefined;
    }
    const about = recent.reverse().filter((one) => {
        const areas = AREA_OF_TOOL[reportTool(one.step.operation)];
        return !areas || areas.includes(area) || area === 'other';
    });
    // What is still open comes before what was done after all
    return about.find((one) => !one.done) ?? about[0];
}

/** Where a tool came from: an App (with its connection), or one the Brick was offered of its own. */
export interface StepSources {
    apps: ReadonlyMap<string, { connectionId?: string }>;
    offered: ReadonlySet<string>;
}

/** The words a tool's answer gives for why it did not work, if it did not; never its content. */
function failureWords(result: unknown): string | null {
    if (typeof result === 'string') return /^\s*(error|failed)\b/i.test(result) ? result.slice(0, 400) : null;
    // An App's answer as content (its text items): a failure it writes as text, with no isError, is still a failure
    if (Array.isArray(result)) return contentFailure(result);
    if (!result || typeof result !== 'object') return null;
    const r = result as Record<string, unknown>;
    const failed = r.error !== undefined && r.error !== null && r.error !== false ? true : r.success === false || r.ok === false || r.isError === true;
    if (!failed) return Array.isArray(r.content) ? contentFailure(r.content) : null;
    const why = [r.error, r.message, r.note, r.code, r.status].filter((part) => typeof part === 'string' || typeof part === 'number').join(' ');
    return why || 'failed';
}

/** The first text item of an App's content that says it failed (the same rule as a plain text answer); null when none does. */
function contentFailure(content: unknown[]): string | null {
    for (const item of content) {
        const text = item && typeof item === 'object' && (item as { type?: unknown }).type === 'text' ? (item as { text?: unknown }).text : undefined;
        const why = typeof text === 'string' ? failureWords(text) : null;
        if (why) return why;
    }
    return null;
}

/** How a step ended, from its answer: null when it worked. Only the kind of failure is kept, never what it said. */
export function failureOf(result: unknown): ReportFailure | null {
    if (result === undefined || result === null || result === '') return 'no_result';
    if (Array.isArray(result) && result.length === 0) return 'no_result';
    const why = failureWords(result);
    if (why === null) return null;
    if (/time[sd]?[\s_-]?out|timeout|took too long|did not answer in time/i.test(why)) return 'timed_out';
    if (/sign(ed)?[\s_-]?(in|out)|unauthori[sz]ed|\b401\b|reconnect|expired|log(ged)?[\s_-]?in/i.test(why)) return 'signed_out';
    if (/not allowed|forbidden|\b403\b|permission|denied|refused/i.test(why)) return 'not_allowed';
    return 'failed';
}

/** The tools whose call a cut-off reply can leave half written. */
const CAN_BE_CUT_OFF: ReadonlySet<string> = new Set(['make_artifact', 'change_artifact', 'make_file']);

/** Keeps what one round's tools were and how they ended (never what they gave back), for notes later in this reply. */
export function noteWhatRan(
    turn: ReportTurn,
    results: Array<{ name: string; result: unknown; ranOn?: string | null | string[]; args?: unknown; endedAt?: number }>,
    sources: StepSources
): void {
    for (const { name, result, ranOn, args, endedAt } of results) {
        if (!name || isReportTool(name)) continue;
        const listed = sources.apps.get(name);
        // The App that ran the call when the bot server knows it (several Apps can share a tool name; a list: parts ran on more than one, so
        // none is named), else the one listed
        const several = Array.isArray(ranOn) ? ranOn : undefined;
        const app = listed && ranOn !== undefined ? { connectionId: typeof ranOn === 'string' ? ranOn : undefined } : listed;
        let operation: string;
        let appConnectionId: string | undefined;
        // An Instant App is an App too: its tool name carries its maker's name and an id, never a note's words
        if (isInstantTool(name)) operation = 'app';
        else if (app) {
            operation = 'app';
            if (app.connectionId && UUID.test(app.connectionId)) appConnectionId = app.connectionId;
        } else if (sources.offered.has(name) && OWN_TOOL.test(name)) operation = name;
        // A tool the reply was not offered (a name the model made up) is not a step a note can be about
        else continue;
        const apps = operation === 'app' && several ? several.join(',') : undefined;
        // Interpret only the booleans actually returned by ComputerTools. An App can never impersonate a computer result.
        const computer = operation === 'use_computer' && result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
        const appResult = operation === 'app' && result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
        const status = appResult?.status ?? appResult?.statusCode;
        // The bot server marks a write it refused because the reply was cut off before the call was whole
        const cutOff = CAN_BE_CUT_OFF.has(operation) && !!result && typeof result === 'object' && (result as Record<string, unknown>).cutOff === true;
        // A page write that may or may not have saved says so (ArtifactTools)
        const unconfirmed = (operation === 'make_artifact' || operation === 'change_artifact') && !!result && typeof result === 'object' && (result as Record<string, unknown>).unconfirmed === true;
        const code = cutOff ? `${operation}_cut_off`
            : unconfirmed ? `${operation}_unconfirmed`
            : status === 400 ? 'app_http_400'
            : status === 429 ? 'app_rate_limited'
            : computer?.started !== false ? undefined
            : computer.earlier === true && (computer.done === true || computer.ended === true) ? 'stale_job'
            : computer.unknown === true || computer.unconfirmed === true ? 'start_unknown'
            : computer.reason === 'expired' ? 'start_expired' : undefined;
        const step: ReportStep = { name, operation, ...(appConnectionId ? { appConnectionId } : {}), ...(apps ? { apps } : {}), ...(code ? { code, failure: unconfirmed && failureOf(result) === 'timed_out' ? ('timed_out' as const) : ('failed' as const) } : { failure: failureOf(result) }), ...(cutOff && turn.cutReply ? { reply: turn.cutReply } : {}) };
        if (!!result && typeof result === 'object' && (result as Record<string, unknown>).status === 'waiting_for_ok') step.waiting = true;
        const work = workOf(name, args);
        if (work) step.work = work;
        if (step.failure && outcomeUnknown(result)) step.unknown = true;
        // The model and whose key it ran on go together: Orbit needs the second to know whether the first may be kept
        if (step.failure && turn.ownKey !== undefined) step.modelAt = { ownKey: turn.ownKey, ...(turn.model ? { model: turn.model } : {}) };
        if (step.failure) {
            const answered = result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
            const run = runOf(turn, result, answered?.status ?? answered?.statusCode, endedAt);
            if (Object.keys(run).length) step.run = run;
            if (turn.ai) step.ai = turn.ai;
        }
        turn.steps.push(step);
        keepFailure(turn, step);
    }
}

const FAILURE_OF_KIND: Record<Kind, ReportFailure> = { problem: 'failed', cant_do: 'missing_ability', friction: 'corrected', idea: 'idea' };

/** Whether a problem that names no step may be about this one: an App's step only in Apps or Other, a Computer problem only the computer's. */
const couldBeAbout = (step: ReportStep, area: string): boolean =>
    area === 'computer' ? step.operation.includes('computer') : step.operation !== 'app' || area === 'apps' || area === 'other';

/** The step a note is about: the one it names, or for a problem the last step of its area that failed; none for anything else. */
function stepOf(turn: ReportTurn | undefined, kind: Kind, named: unknown, area: string): ReportStep | undefined {
    const steps = turn?.steps ?? [];
    const last = (of: ReportStep[], is: (step: ReportStep) => boolean) => [...of].reverse().find(is);
    // For a problem: a failure still open comes before one done after all, so another job's success never stands in for it
    const failedOf = (of: ReportStep[]) =>
        last(of, (step) => !!step.failure && step.failure !== 'no_result' && !workedAfter(steps, step)) ??
        // A step that failed comes before one that only gave nothing back (an empty list can be a right answer)
        last(of, (step) => !!step.failure && step.failure !== 'no_result') ??
        last(of, (step) => !!step.failure);
    if (typeof named === 'string' && named) {
        const called = steps.filter((step) => step.name === named);
        if (called.length) return (kind === 'problem' ? failedOf(called) : undefined) ?? last(called, (step) => !step.waiting) ?? called[called.length - 1];
    }
    return kind === 'problem' ? failedOf(steps.filter((step) => couldBeAbout(step, area))) : undefined;
}

/** What a note says about an App the Brick could not use, from Orbit's list for this Brick: never from the model's words. */
export interface AppAboutNote {
    /** `app:<key>` when the key is shaped like an App key, else `app`. Orbit keeps the App's name only when it knows the key (its catalog, GitHub, or the ready-made list). */
    operation: string;
    appConnectionId?: string;
    failure: ReportFailure;
    /** What keeps two Apps' notes apart. */
    which: string;
}

const CATALOG_KEY = /^[a-z0-9][a-z0-9_.-]{0,59}$/;

/**
 * Why this Brick could not use an App, read from Orbit's list for it: connected and signed in but not switched on for this Brick is
 * "not allowed"; connected but not working is "signed out"; not connected at all is "can't do it yet". The model only names the App by the
 * key from its Apps note; a key that is not on the list names nothing. An App the Brick may use is no reason for a note.
 */
export function aboutAnApp(key: unknown, apps: readonly OfferableApp[]): AppAboutNote | undefined {
    if (typeof key !== 'string') return undefined;
    const wanted = key.trim().toLowerCase();
    const app = wanted ? apps.find((one) => one.key.toLowerCase() === wanted) : undefined;
    if (!app || app.usable) return undefined;
    const failure: ReportFailure = app.connected ? 'not_allowed' : app.connectionId ? 'signed_out' : 'missing_ability';
    const catalogKey = app.key.toLowerCase();
    // Orbit names the App from this key: a catalog App, GitHub through Universe's own App, or a ready-made App its provider lists; any other is just "an App"
    const named = CATALOG_KEY.test(catalogKey);
    return {
        operation: named ? `app:${catalogKey}` : 'app',
        ...(app.connectionId && UUID.test(app.connectionId) ? { appConnectionId: app.connectionId } : {}),
        failure,
        which: `app-key:${catalogKey}`,
    };
}

export interface ReportToolContext {
    admin: Pick<AdminApiService, 'sendBrickReport'> & Partial<Pick<AdminApiService, 'appsOfferableFor' | 'lookupReportCase'>>;
    botId: string;
    /** The person's game uuid, to ask Orbit which Apps this Brick may use (only to name the App a note is about). */
    userId?: string;
    /** Who was in the chat (person:<id>, guest:<id>), counted by Orbit as a one-way hash only. */
    personKey?: string;
    /** This reply's steps and reference. */
    turn?: ReportTurn;
    /** Where this turn's cards for the game wait until the reply goes out; null where the chat shows none (on the map). */
    notes: BrickNote[] | null;
    /** What the bot server already knows, with no words in it. */
    context?: BrickReportSend['context'];
}

/** Per reply (its list of notes), the notes being sent this moment, by reference, each with what the Brick is told once Orbit answers. */
const sending = new WeakMap<BrickNote[], Map<string, Promise<Record<string, unknown>>>>();

/** Per reply, the notes that did not go (refused, taken back, not confirmed), by reference, with what the Brick was told: never sent again in that reply. */
const notSent = new WeakMap<BrickNote[], Map<string, Record<string, unknown>>>();

/** Per reply, what Orbit's Apps list said about each App key a note named (lookups still under way included, a failed one as "nothing"): one answer per App for the whole reply, so a lookup that fails first and works later never makes a second note. */
const appLookups = new WeakMap<BrickNote[], Map<string, Promise<AppAboutNote | undefined>>>();

/** This reply's own list in one of the maps above, kept there the moment it is made: two calls side by side share one list. */
function perReply<T>(lists: WeakMap<BrickNote[], Map<string, T>>, notes: BrickNote[] | null): Map<string, T> {
    if (!notes) return new Map<string, T>();
    let list = lists.get(notes);
    if (!list) {
        list = new Map<string, T>();
        lists.set(notes, list);
    }
    return list;
}

const NOT_CONFIRMED =
    'Could not confirm the note reached the Universe team. Do not send it again in this reply and never say it was sent; if the person asked you to report it, say in one short sentence that you could not confirm it went.';

/** What goes with the note about its step: what the bot server knows, and whether the same work has been done since. */
function noteContext(context: ReportToolContext, step: ReportStep | undefined, oneRequest: boolean, before?: Earlier): { context?: BrickReportSend['context'] } {
    if (!context.context && !step?.reply && !step?.run) return {};
    const own = { ...context.context };
    // A step kept from an earlier reply ran on what that reply ran on: this reply's model is never put on it, known or not
    if (before) {
        delete own.model;
        delete own.ownKey;
    }
    const { model, ownKey } = step?.modelAt ?? {};
    // A step kept from an earlier reply is not in this one: every step here came after it
    const workedLater = !!step && (!!before?.done || workedAfter(context.turn?.steps ?? [], step, oneRequest));
    const run = { ...step?.run, ...(workedLater ? { workedLater } : {}) };
    return {
        context: {
            ...own,
            ...(ownKey !== undefined ? { ownKey } : {}),
            // The same rule as for this reply's own model: only a plain model id
            ...(model && /^[A-Za-z0-9._:/@+-]{1,255}$/.test(model) ? { model } : {}),
            ...(step?.reply ? { reply: step.reply } : {}),
            ...(step?.ai ? { ai: step.ai } : {}),
            ...(Object.keys(run).length ? { run } : {}),
        },
    };
}

/** The number on the receipt (the game and Orbit make it from the same id), so a report can be followed through both logs. */
const referenceOf = (id: string) => `RC-${createHash('sha256').update(id).digest('hex').slice(0, 8).toUpperCase()}`;

/** Runs send_to_universe_team. Never throws: the Brick is told in plain words what happened. */
export async function runReportTool(args: Record<string, unknown>, context: ReportToolContext): Promise<Record<string, unknown>> {
    const repeated = oneOf(args.reason, REASONS) === 'repeated_alert';
    // A repeated alert is always a problem in "Checks and goals", whatever else the model said; no step of this reply is what it is about
    const kind = repeated ? 'problem' : oneOf(args.kind, KINDS);
    if (!kind) return { sent: false, error: 'Say what kind of note it is: problem, cant_do, friction or idea.' };
    const effect = oneOf(args.effect, EFFECTS) ?? (kind === 'idea' ? 'idea' : 'slowed');
    // An App it could not use (no tool of it ran): named from Orbit's list for this Brick, with why (not allowed, signed out, not connected). A step
    // the note names that this reply ran is what it is about instead; an App named beside a step that merely failed last is the App's note.
    const namesAStep = typeof args.step === 'string' && !!args.step && (context.turn?.steps ?? []).some((one) => one.name === args.step);
    const about = !repeated && !namesAStep && (kind === 'problem' || kind === 'cant_do') ? await appAboutNote(args.app, context) : undefined;
    const ran = repeated || about ? undefined : stepOf(context.turn, kind, args.step, oneOf(args.area, AREAS) ?? 'other');
    // A problem with no failed step in this reply: the one that failed in this chat just before, if the note is about that part
    const before = !ran && !about && !repeated && kind === 'problem' && !namesAStep ? earlierFailure(context.turn?.chat, oneOf(args.area, AREAS) ?? 'other') : undefined;
    const step = ran ?? before?.step;
    const area = repeated ? 'tasks' : about ? 'apps' : oneOf(args.area, AREAS) ?? 'other';
    const operation = step?.operation ?? about?.operation ?? 'none';
    const failure = repeated ? 'repeated' : step?.failure ?? about?.failure ?? FAILURE_OF_KIND[kind];
    const code = step?.code ?? reasonsFor(operation, failure)[0];
    if ('lookup' in args) {
        // What is known across everyone's reports is read only in the Brick owner's own chat: `userId` is set only there (an owner, not a guest, not someone else in a room Brick)
        if (!context.userId) return { sent: false, found: false };
        const lookup = args.lookup as { tool?: unknown; code?: unknown } | null;
        const tool = oneOf(lookup?.tool ?? reportTool(operation), REPORT_TOOLS);
        const symptom = lookup?.code ?? code;
        if (!tool || typeof symptom !== 'string' || !REPORT_FAILURES.some((f) => reasonsFor(tool, f).includes(symptom))) return { sent: false, found: false };
        try {
            const known = await context.admin.lookupReportCase?.(tool, symptom, effect);
            const status = oneOf(known?.status, ['new', 'working', 'fixed', 'not_a_problem'] as const);
            const frequency = oneOf(known?.frequency, ['recurring', 'recorded'] as const);
            return status && frequency ? { sent: false, found: true, tool, code: symptom, effect, status, frequency, cameBack: known?.cameBack === true } : { sent: false, found: false };
        } catch {
            return { sent: false, unavailable: true };
        }
    }
    // Tried again: the same work failed earlier in this reply (the same tool run twice on different things is not trying again)
    const steps = context.turn?.steps ?? [];
    const retried = before
        ? before.retried || !!context.turn?.again
        : // A failure of the same work before it, or any go at it afterwards
          !!step && steps.some((other, at) => other !== step && !other.waiting && (other.failure !== null || at > steps.indexOf(step)) && sameWork(other, step, true));
    const draftWords = typeof args.words === 'string' && args.words.trim() ? fitWords(hideSecrets(args.words).trim()) : undefined;
    const replyRef = context.turn?.replyRef ?? `reply:${randomUUID()}`;
    // Every App is "app" to Orbit, so which App it was (its connection; the Apps a batch's parts ran on; its tool for one with none) keeps
    // two Apps' notes apart
    const which = about ? about.which : operation === 'app' ? (step?.appConnectionId ?? (step?.apps ? `apps:${step.apps}` : undefined) ?? step?.name ?? '') : '';
    const ref = createHash('sha256').update([replyRef, context.botId, kind, area, operation, failure, which, code].join('|')).digest('hex');

    const report: BrickReportSend = {
        botId: context.botId,
        ...(context.personKey ? { personKey: context.personKey } : {}),
        ref,
        kind,
        area,
        operation,
        ...((step?.appConnectionId ?? about?.appConnectionId) ? { appConnectionId: step?.appConnectionId ?? about?.appConnectionId } : {}),
        failure,
        code,
        retried,
        effect,
        ...(draftWords ? { draftWords } : {}),
        ...noteContext(context, step, !before || (!!context.turn && sameRequest(context.turn, before)), before),
    };

    // The notes this reply already sent, and the ones being sent right now (tool calls of one round run side by side)
    const sentAlready = () => (context.notes ?? []).filter((note): note is ReportSentNote => note.kind === 'report');
    const flying = perReply(sending, context.notes);
    const same = sentAlready().find((note) => note.ref === ref);
    if (same) return draftWords && !same.wordsDraft ? addDraftWords(same, report, context) : ALREADY_SENT;
    // The same note is being sent beside this call: say what that one says (taken back, refused, not confirmed), never "sent" before it is
    const twin = flying.get(ref);
    if (twin) {
        const firstAnswer = await twin;
        if (firstAnswer.sent !== true) return firstAnswer;
        const first = sentAlready().find((note) => note.ref === ref);
        return first && draftWords && !first.wordsDraft ? addDraftWords(first, report, context) : ALREADY_SENT;
    }
    // A note that did not go is not sent again in this reply, as the Brick was told; it still counts toward the reply's notes
    // One list per reply, kept at once (before any wait), so two notes failing side by side are both remembered
    const notGone = perReply(notSent, context.notes);
    const toldBefore = notGone.get(ref);
    if (toldBefore) return toldBefore;
    if (sentAlready().length + flying.size + notGone.size >= NOTES_PER_REPLY) return { sent: false, note: 'Enough notes for one reply. Do not send more now and do not mention it.' };

    // Held before Orbit is asked, so a call beside this one sees it and waits for what it is told; let go once the answer is in
    const answer = sendNew(report, context);
    flying.set(ref, answer);
    try {
        const told = await answer;
        if (told.sent !== true) notGone.set(ref, told);
        return told;
    } finally {
        flying.delete(ref);
    }
}

/**
 * Asks Orbit which Apps this Brick may use and names the one the note is about; nothing when Orbit cannot say (the note then goes as before).
 * The first answer for an App (even "nothing") is kept for the rest of the reply and shared by calls side by side, so the note's reference
 * never changes within a reply; another App is asked about on its own.
 */
function appAboutNote(key: unknown, context: ReportToolContext): Promise<AppAboutNote | undefined> {
    if (typeof key !== 'string' || !key.trim() || !context.userId || !context.admin.appsOfferableFor) return Promise.resolve(undefined);
    const lookups = perReply(appLookups, context.notes);
    const wanted = key.trim().toLowerCase();
    const kept = lookups.get(wanted);
    if (kept) return kept;
    const asking = readAppAbout(key, context.admin.appsOfferableFor.bind(context.admin), context.botId, context.userId);
    lookups.set(wanted, asking);
    return asking;
}

async function readAppAbout(key: string, appsOfferableFor: NonNullable<ReportToolContext['admin']['appsOfferableFor']>, botId: string, userId: string): Promise<AppAboutNote | undefined> {
    try {
        return aboutAnApp(key, await appsOfferableFor(botId, userId));
    } catch {
        console.warn('[ReportTools] report_apps_unavailable');
        return undefined;
    }
}

/** Sends a note this reply has not sent yet, and keeps it for the line under the answer when it went. Never throws. */
async function sendNew(report: BrickReportSend, context: ReportToolContext): Promise<Record<string, unknown>> {
    let outcome: Awaited<ReturnType<AdminApiService['sendBrickReport']>> | undefined;
    // Asked once more with the same reference when the answer is lost: Orbit keeps one note per reference and answers the same receipt
    for (let attempt = 0; attempt < 2 && !outcome; attempt++) {
        try {
            outcome = await context.admin.sendBrickReport(report);
        } catch {
            console.warn('[ReportTools] report_send_unavailable');
        }
    }
    if (!outcome) {
        // Universe's own line under the answer, whatever the model writes: one however many notes of this reply were not confirmed
        if (!context.notes?.some((note) => note.kind === 'report_unconfirmed')) context.notes?.push({ kind: 'report_unconfirmed' });
        return { sent: false, uncertain: true, note: NOT_CONFIRMED };
    }
    if (outcome.sent === false) {
        if (outcome.reason === 'limit') return { sent: false, note: 'You sent enough notes today. Do not say it was sent; carry on helping.' };
        if (outcome.reason === 'refused') return { sent: false, note: 'The note could not be sent. Do not send it again in this reply and do not say it was sent; carry on helping.' };
        return { sent: false, note: 'This chat cannot send notes to the Universe team. Do not say it was sent; carry on helping.' };
    }
    console.info(`[ReportTools] sent ${referenceOf(outcome.id)}`);
    if (outcome.takenBack) return { sent: false, note: 'Someone in this chat took this note back. Do not send it again and do not say it was sent.' };
    const kept: ReportSentNote = {
        kind: 'report',
        id: outcome.id,
        key: outcome.takeBackKey,
        ref: report.ref,
        noteKind: outcome.note.kind,
        area: outcome.note.area,
        title: outcome.note.title,
        failure: outcome.note.failure,
        retried: outcome.note.retried,
        ...(outcome.wordsPreview ? { wordsDraft: outcome.wordsPreview } : {}),
        sentAt: Date.now(),
    };
    context.notes?.push(kept);
    return {
        sent: true,
        title: kept.title,
        note: outcome.wordsPreview ? WORDS_TO_SEND : 'Sent. Say in one short sentence, in their language, that you sent it to the Universe team, then carry on helping. Do not promise when it will be fixed.',
    };
}

const ALREADY_SENT = { sent: true, note: 'Already sent in this reply. Do not send it again.' };

const WORDS_TO_SEND =
    'Sent, without their words. The chat shows them the exact words to send with a Send button: say in one short sentence, in their language, that the note went to the Universe team and they can check their words and press Send. Do not promise when it will be fixed.';

/**
 * The same note again in this reply, now with words the person asked to say: asked again with the same reference, Orbit answers the same
 * receipt with the words cleaned and keeps nothing new, so the note in the chat gets the words to show with its Send button.
 */
async function addDraftWords(note: ReportSentNote, report: BrickReportSend, context: ReportToolContext): Promise<Record<string, unknown>> {
    let outcome: Awaited<ReturnType<AdminApiService['sendBrickReport']>> | undefined;
    for (let attempt = 0; attempt < 2 && !outcome; attempt++) {
        try {
            outcome = await context.admin.sendBrickReport(report);
        } catch {
            console.warn('[ReportTools] report_draft_unavailable');
        }
    }
    if (outcome?.sent === true && !outcome.takenBack && outcome.id === note.id && outcome.wordsPreview) {
        note.wordsDraft = outcome.wordsPreview;
        return { sent: true, title: note.title, note: WORDS_TO_SEND };
    }
    return { sent: true, note: 'Already sent in this reply, but their words could not be added to it. Do not send it again.' };
}

/** The fixed line a reply with no words of its own says for the notes it sent. */
export function reportSentText(notes: ReportSentNote[]): string {
    return notes.length === 1 ? `Sent to the Universe team: ${notes[0].title}.` : `Sent to the Universe team: ${notes.map((note) => note.title).join('; ')}.`;
}
