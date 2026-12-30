/** A usage signal is not a balance. Only Play reads the viewer's own Usage page. */
import type { AdminApiService, BotAccessPerson } from '../server/AdminApiService';
import type { ComputerReport } from '../server/ComputerReports';
import type { BrickNote } from './BrickTools';
import type { InstantTurn } from './InstantTools';
import { JOB_STATUS_WORDS } from './JobStatusLine';
import { CONTROL_WORDS } from './ComputerControlWords';

export const SHOW_USAGE_TOOL = 'show_usage';
export const ASK_FOR_MORE_TOOL = 'ask_for_more';
/** Shows the owner the choice to search with their own account (Khalid, 18 Dec 2026): a card the chat draws, with no figures in it. */
export const OFFER_OWN_SEARCH_TOOL = 'offer_own_search';
export const USAGE_LINK = 'Your Usage page shows it: [Usage](#usage).';
export const USAGE_LINE = "Here's where you are.";
/** What the history keeps of an answer about payments: the person saw the facts, the model never does. */
export const USAGE_SHOWN = 'I showed your Usage information.';
export const USAGE_RETRY = "I couldn't reach the Universe team just now, I'll try again when we next chat.";
export type UsageCategory = 'apps' | 'computer';
/** The two built-in tool names. A tool server's tool of the same name is the server's wherever these are not offered. */
export const isUsageTool = (name: string): boolean => name === SHOW_USAGE_TOOL || name === ASK_FOR_MORE_TOOL || name === OFFER_OWN_SEARCH_TOOL;
export type AskAnswer = { status: 'asked'; created: boolean; askedAt: string } | { status: 'not_owner' | 'not_used_up' | 'unreadable' };
export type CostFacts = { status: 'ok'; starting: boolean; extra: boolean; billing: boolean; purchase: boolean } | { status: 'unreadable' | 'not_owner' };
type UsageAdmin = Pick<AdminApiService, 'askForUsage' | 'usageCostFacts'>;
type Memory = { userUuid?: string; isGuest?: boolean; dmRoomId?: string; pendingBricks?: BrickNote[] };

export function readAsk(input: unknown): AskAnswer {
    const data = input as Record<string, unknown> | null;
    if (data?.status === 'asked' && typeof data.created === 'boolean' && typeof data.askedAt === 'string' && Number.isFinite(Date.parse(data.askedAt))) {
        return { status: 'asked', created: data.created, askedAt: data.askedAt };
    }
    return { status: data?.status === 'not_owner' || data?.status === 'not_used_up' ? data.status : 'unreadable' };
}

export function readFacts(input: unknown): CostFacts {
    const data = input as Record<string, unknown> | null;
    if (data?.status === 'ok' && typeof data.starting === 'boolean' && typeof data.extra === 'boolean' && typeof data.billing === 'boolean' && typeof data.purchase === 'boolean') {
        return { status: 'ok', starting: data.starting, extra: data.extra, billing: data.billing, purchase: data.purchase };
    }
    return { status: data?.status === 'not_owner' ? 'not_owner' : 'unreadable' };
}

function owns(owner: string | undefined, id: string | null | undefined): id is string {
    return !!id && !id.startsWith('temp-') && id === owner;
}

export function usageToolDefinitions(ownerUuid?: string, asking?: BotAccessPerson) {
    if (!asking?.signedIn || !owns(ownerUuid, asking.identifier)) return [];
    return [
        {
            type: 'function', function: {
                name: SHOW_USAGE_TOOL,
                description: "When asked how much is left, used or when it resets, show the owner's live Usage card. For cost or payment questions set cost to true. Universe AI usage fills up again. A Brick on the owner's own AI key does not use that bar. No paid plans. Never state figures, prices, allowance sizes or reset periods, or assume a payment. The chat supplies the verified line. Don't repeat the card.",
                parameters: { type: 'object', properties: { cost: { type: 'boolean' } }, additionalProperties: false },
            },
        },
        {
            type: 'function', function: {
                name: OFFER_OWN_SEARCH_TOOL,
                description: "When a question needs facts from the web and you cannot search on Universe's account right now, call this once in the chat: the owner gets a card to search with their own account or to ask for more. Never name an App. Don't repeat the card.",
                parameters: { type: 'object', properties: {}, additionalProperties: false },
            },
        },
        {
            type: 'function', function: {
                name: ASK_FOR_MORE_TOOL,
                description: "When the owner asks for more Instant Apps credit or computer time, ask the Universe team for them. A request is not a grant. No requests for Universe AI replies. Ask which if unclear. Never claim a request yourself. The chat adds the confirmed result.",
                parameters: { type: 'object', properties: { category: { type: 'string', enum: ['apps', 'computer'] } }, required: ['category'], additionalProperties: false },
            },
        },
    ];
}

/** A billing arrangement doesn't establish payment. Only Orbit's purchase fact does. */
function costLine(facts: CostFacts): string {
    if (facts.status === 'not_owner') return USAGE_LINK;
    if (facts.status !== 'ok') return "I couldn't check your payment history just now. A Brick on your own AI key doesn't use the Universe AI bar.";
    const evidence = [
        facts.purchase ? 'You have purchased credit on record.' : '',
        facts.billing ? "There's a separate billing arrangement. I can't confirm what you've paid for it." : '',
        facts.starting ? 'You received starting credit.' : '',
        facts.extra ? 'The Universe team added extra usage for you.' : '',
    ].filter(Boolean);
    const first = evidence.join(' ') || "I don't see a purchase on your account.";
    return first + " Universe AI usage fills up again. A Brick on your own AI key doesn't use it. If your computer time or Instant Apps credit runs out in this chat, I'll ask the Universe team for more.";
}

type Outcome = { answer: AskAnswer; line: string };
type Turn = { costs?: Promise<CostFacts>; asks: Map<UsageCategory, Promise<Outcome>> };
const turns = new WeakMap<BrickNote[], Turn>();
function turnOf(notes: BrickNote[]): Turn {
    let turn = turns.get(notes);
    if (!turn) {
        turn = { asks: new Map() };
        turns.set(notes, turn);
    }
    return turn;
}

// Same working-set bound as DmReplyService.MAX_CACHED_CONFIGS. No account figures, prompts, or permanent history.
const MAX_PENDING = 1000;
const retryByService = new WeakMap<UsageAdmin, Set<string>>();
const inFlight = new WeakMap<UsageAdmin, Map<string, Promise<Outcome>>>();
const keyOf = (bot: string, person: string, category: UsageCategory) => JSON.stringify([bot, person, category]);
function remember(set: Set<string>, key: string) {
    set.add(key);
    if (set.size > MAX_PENDING) set.delete(set.values().next().value!);
}

// Use the engine's generated task id. No model text, receipt title or guessed threshold triggers an ask.
const outOfCredit = new Set<string>();
const researchByService = new WeakMap<object, Set<string>>();
export function observeResearch(admin: object, bot: string, person: string, usedUp: boolean): void {
    const standing = researchByService.get(admin) ?? new Set<string>();
    researchByService.set(admin, standing);
    const key = keyOf(bot, person, 'apps');
    if (usedUp) remember(standing, key);
    else standing.delete(key);
}
export function instantCreditUsedUp(taskKey?: string): void {
    if (taskKey) remember(outOfCredit, taskKey);
}

function request(admin: UsageAdmin, botId: string, person: string, category: UsageCategory): Promise<Outcome> {
    const key = keyOf(botId, person, category);
    const running = inFlight.get(admin) ?? new Map<string, Promise<Outcome>>();
    const pending = retryByService.get(admin) ?? new Set<string>();
    inFlight.set(admin, running);
    retryByService.set(admin, pending);
    const previous = running.get(key);
    if (previous) return previous;
    const asking = Promise.resolve().then(async (): Promise<Outcome> => {
        let answer: AskAnswer;
        try {
            answer = readAsk(await admin.askForUsage(botId, person, category));
        } catch {
            answer = { status: 'unreadable' };
        }
        if (answer.status === 'unreadable') {
            const line = pending.has(key) ? '' : USAGE_RETRY;
            remember(pending, key);
            return { answer, line };
        }
        pending.delete(key);
        if (answer.status === 'asked') {
            const line = answer.created
                ? (category === 'apps' ? 'I asked the Universe team for more Instant Apps credit.' : 'I asked the Universe team for more computer time.')
                : 'The Universe team already has your request.';
            return { answer, line };
        }
        return { answer, line: answer.status === 'not_owner' ? USAGE_LINK : "You haven't used it all yet. [Usage](#usage)" };
    }).finally(() => running.delete(key));
    running.set(key, asking);
    return asking;
}

function requestIn(turn: Turn, admin: UsageAdmin, botId: string, person: string, category: UsageCategory) {
    const promise = turn.asks.get(category) ?? request(admin, botId, person, category);
    turn.asks.set(category, promise);
    return promise;
}

function show(notes: BrickNote[]) {
    if (!notes.some(note => note.kind === 'usage')) notes.push({ kind: 'usage', at: Date.now() });
}

/** What the Brick says when the search could not run on Universe's account: one plain sentence; the card under it has the choices. */
export const OWN_SEARCH_NOTE =
    "Say one plain sentence in their language: this month's Apps credit is used up (or is not available to them), so you did not search, and nothing was taken. A card under your reply offers their own search account or asking for more. Never name an App, never list the choices, never promise more credit, never write a price. Then answer from what you know if you can, and say it may be out of date.";

/** The owner's choice to search with their own account, once for a reply (the chat draws it; no figure or App name goes into it). */
export function showOwnSearch(notes: BrickNote[]): void {
    if (!notes.some(note => note.kind === 'search')) notes.push({ kind: 'search', at: Date.now() });
}

interface UsageContext {
    direct: boolean;
    admin?: UsageAdmin | null;
    botId?: string;
    ownerUuid?: string;
    memory?: Memory;
}

export async function runUsageTool(name: string, args: Record<string, unknown> | undefined, ctx: UsageContext): Promise<Record<string, unknown>> {
    const { admin, botId, memory, ownerUuid } = ctx;
    const person = memory?.userUuid;
    if (!ctx.direct || !admin || !botId || !memory?.dmRoomId || memory.isGuest !== false || !owns(ownerUuid, person)) return { error: USAGE_LINK };
    const notes = memory.pendingBricks ??= [];
    const turn = turnOf(notes);
    if (name === OFFER_OWN_SEARCH_TOOL) {
        showOwnSearch(notes);
        return { shown: true, note: OWN_SEARCH_NOTE };
    }
    if (name === SHOW_USAGE_TOOL) {
        show(notes);
        if (args?.cost === true) turn.costs ??= getCost(admin, botId, person);
        return { shown: true, note: `Say only “${USAGE_LINE}” The chat adds the verified cost line if requested. Do not repeat the card.` };
    }
    const category = args?.category;
    if (name !== ASK_FOR_MORE_TOOL || (category !== 'apps' && category !== 'computer')) return { error: 'Ask whether they mean Instant Apps or computer time.' };
    const { answer } = await requestIn(turn, admin, botId, person, category);
    if (answer.status === 'not_owner') return { error: USAGE_LINK };
    return { status: answer.status, note: 'The chat adds the result. Do not repeat it or claim a grant.' };
}

async function getCost(admin: UsageAdmin, botId: string, person: string): Promise<CostFacts> {
    try {
        return readFacts(await admin.usageCostFacts(botId, person));
    } catch {
        return { status: 'unreadable' };
    }
}

type Reply = {
    admin?: UsageAdmin | null;
    botId: string;
    brick?: { ownerUuid?: string; deleted?: boolean } | null;
    person: { uuid: string; isGuest: boolean };
    roomId?: string;
    bricks: BrickNote[];
    turn?: BrickNote[];
    words: string;
    question: string;
    lines: string[];
    instant?: InstantTurn;
};

// Only the two fixed status lines from the confirmation queue, never model output or arbitrary job titles.
function isLine(line: string, variant: { plain: string; titled: (title: string) => string }): boolean {
    const title = line.match(/^“[^“”]*”/)?.[0];
    return line === variant.plain || (!!title && line === variant.titled(title));
}
/** A job that has not started: it starts by itself once there is time. */
const waitingForTime = (line: string) => isLine(line, JOB_STATUS_WORDS.queued.allowance);
/** A job that was paused: whether it carries on by itself depends on who held the screen, so nothing is promised about it. */
const pausedForTime = (line: string) => isLine(line, CONTROL_WORDS.stillPausedAllowance);
function allowance(line: string): boolean {
    return waitingForTime(line) || pausedForTime(line);
}

const asksUsage = /^(?:(?:what(?:'s| is)|show(?: me)?|check) my (?:usage|balance)|how much (?:have I used|do I have left|usage (?:do I have left|is left))|when does my usage reset|كم (?:باقي لي|استهلكت|استخدامي))[?.!؟ ]*$/iu;
const asksCost = /^(?:what does (?:this|universe|my brick) cost|how much does (?:this|universe|my brick) cost|كم (?:تكلفة بريك|يكلفني هذا))(?:[?.!؟ ]+(?:I didn['’]t pay(?: anything)?)?)?[?.!؟ ]*$/iu;

/** The owner and room are checked again at handoff. Never infer the result of an ask from what the model wrote. */
export async function finishUsageReply(input: Reply): Promise<{ words: string; lines: string[]; kept?: string }> {
    const { admin, brick, botId, person, roomId, bricks, lines } = input;
    let words = input.words;
    // The chat's own verified words (never the model's), and the neutral line the history keeps in place of billing facts
    let fixed = false;
    let history: string | undefined;
    const question = input.question.trim();
    const cost = asksCost.test(question);
    const explicit = cost || asksUsage.test(question);
    const owner = person.uuid;
    if (!admin || !roomId || person.isGuest !== false || brick?.deleted || !owns(brick?.ownerUuid, owner)) {
        const hadCard = bricks.some(n => n.kind === 'usage' || n.kind === 'asked' || n.kind === 'search');
        if (hadCard) bricks.splice(0, bricks.length, ...bricks.filter(n => n.kind !== 'usage' && n.kind !== 'asked' && n.kind !== 'search'));
        return { words: hadCard || (brick && explicit) ? USAGE_LINK : words, lines };
    }
    const turn = turnOf(input.turn ?? bricks);
    if (explicit) show(bricks);
    if (cost) turn.costs ??= getCost(admin, botId, owner);
    if (turn.costs) {
        const facts = await turn.costs;
        if (facts.status === 'not_owner') {
            bricks.splice(0, bricks.length, ...bricks.filter(note => note.kind !== 'usage'));
            return { words: USAGE_LINK, lines };
        }
        words = costLine(facts);
        fixed = true;
        // What the person was told about their payments is for this message only: the history keeps that Usage was shown, never the facts
        if (facts.status === 'ok') history = USAGE_SHOWN;
    } else if (bricks.some(n => n.kind === 'usage')) {
        words = USAGE_LINE;
        fixed = true;
    }
    const manual = new Set(turn.asks.keys());
    const computer = lines.some(allowance);
    const research = researchByService.get(admin)?.delete(keyOf(botId, owner, 'apps'));
    const apps = input.instant?.tasks.map(task => outOfCredit.delete(task.key)).some(Boolean) === true;
    // An ask that is a retry of one that did not get through is told in full when it does: it is never the quiet research skip below
    const retried = new Set<UsageCategory>();
    for (const category of ['apps', 'computer'] as const) {
        const retry = retryByService.get(admin)?.has(keyOf(botId, owner, category));
        if (retry) retried.add(category);
        if (retry || (category === 'apps' ? (apps || research) : computer)) requestIn(turn, admin, botId, owner, category);
    }
    if (!turn.asks.size) return { words, lines, ...(history ? { kept: history } : {}) };
    const rest = new Set<string>();
    let output = lines;
    // Only an ask the model made itself clears the model's words (it must not claim the result). The chat's own verified words stay, and the
    // automatic paths keep the answer and add the fixed lines.
    if (manual.size && !fixed) words = '';
    // A task can hold several actions: only the one that ran out of credit is said not to have run
    if (apps) rest.add("Your Instant Apps credit doesn't cover this. The action that ran out of credit did not run.");
    for (const [category, result] of turn.asks) {
        const { answer, line } = await result;
        if (answer.status === 'asked') {
            if (category === 'apps' && research && !apps && !manual.has(category) && !retried.has(category) && !answer.created) continue;
            bricks.push({ kind: 'asked', at: Date.now(), category });
            if (category === 'computer' && computer) {
                let said = false;
                output = lines.map(text => {
                    if (said || !allowance(text)) return text;
                    said = true;
                    const requestLine = answer.created ? text.replace(/\.$/, ', so I asked the Universe team for more.') : text + ' ' + line;
                    // Only a job that has not started carries on by itself. A paused one may need the person's word first, so nothing is promised
                    return waitingForTime(text) ? requestLine + ' Your job carries on when they add some.' : requestLine;
                });
                continue;
            }
        }
        if (line && (manual.has(category) || answer.status === 'asked' || answer.status === 'unreadable')) rest.add(line);
    }
    return {
        words: [words, ...rest].filter(Boolean).join(' ') || (output.length ? '' : USAGE_LINK),
        lines: output,
        ...(history ? { kept: [history, ...rest].join(' ') } : {}),
    };
}

const reportResults = new WeakMap<ComputerReport, string>();
export function usageReportLine(report: ComputerReport): string {
    return reportResults.get(report) ?? '';
}

/** Only the month running out, and a pause for the month's computer time, say anything about asking for more. */
export const reportAsksForMore = (report: Pick<ComputerReport, 'kind' | 'pausedWhy'>): boolean =>
    report.kind === 'month' || (report.kind === 'paused' && report.pausedWhy === 'allowance');

/**
 * Orbit sends job reports outside a model turn. Resolve the recipient using the same verified DM identity as a chat.
 * `later`: the recipient could not be checked just now (Orbit did not answer), so nothing was asked and the report should wait for the next round.
 * An access that Orbit says no to is final: nothing is asked and nothing is promised.
 */
export async function askForReport(admin: UsageAdmin & Pick<AdminApiService, 'checkDmAccess'>, report: ComputerReport): Promise<'done' | 'later'> {
    if (!reportAsksForMore(report)) return 'done';
    const recipient = report.matrixUserId;
    if (!recipient) return 'done';
    const access = await admin.checkDmAccess(report.botId, recipient).catch(() => null);
    if (!access || access.reason === 'admin_api_error') return 'later';
    if (!access.allowed || !access.user || access.user.isGuest || !access.user.uuid) return 'done';
    const { answer, line } = await request(admin, report.botId, access.user.uuid, 'computer');
    if (line && (answer.status === 'asked' || answer.status === 'unreadable')) reportResults.set(report, ' ' + line);
    return 'done';
}
