/** A usage signal is not a balance. Only Play reads the viewer's own Usage page. */
import type { AdminApiService, BotAccessPerson } from '../server/AdminApiService';
import type { ComputerReport } from '../server/ComputerReports';
import type { BrickNote } from './BrickTools';
import type { InstantTurn } from './InstantTools';
import { JOB_STATUS_WORDS } from './JobStatusLine';
import { CONTROL_WORDS } from './ComputerControlWords';

export const SHOW_USAGE_TOOL = 'show_usage';
export const ASK_FOR_MORE_TOOL = 'ask_for_more';
export const USAGE_LINK = 'Your Usage page shows it: [Usage](#usage).';
export const USAGE_LINE = "Here's where you are.";
export const USAGE_RETRY = "I couldn't reach the Universe team just now, I'll try again when we next chat.";
export type UsageCategory = 'apps' | 'computer';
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
function allowance(line: string): boolean {
    const title = line.match(/^“[^“”]*”/)?.[0];
    return [JOB_STATUS_WORDS.queued.allowance, CONTROL_WORDS.stillPausedAllowance].some(
        variant => line === variant.plain || (!!title && line === variant.titled(title))
    );
}

const asksUsage = /^(?:(?:what(?:'s| is)|show(?: me)?|check) my (?:usage|balance)|how much (?:have I used|do I have left|usage (?:do I have left|is left))|when does my usage reset|كم (?:باقي لي|استهلكت|استخدامي))[?.!؟ ]*$/iu;
const asksCost = /^(?:what does (?:this|universe|my brick) cost|how much does (?:this|universe|my brick) cost|كم (?:تكلفة بريك|يكلفني هذا))(?:[?.!؟ ]+(?:I didn['’]t pay(?: anything)?)?)?[?.!؟ ]*$/iu;

/** The owner and room are checked again at handoff. Never infer the result of an ask from what the model wrote. */
export async function finishUsageReply(input: Reply): Promise<{ words: string; lines: string[] }> {
    const { admin, brick, botId, person, roomId, bricks, lines } = input;
    let words = input.words;
    const question = input.question.trim();
    const cost = asksCost.test(question);
    const explicit = cost || asksUsage.test(question);
    const owner = person.uuid;
    if (!admin || !roomId || person.isGuest !== false || brick?.deleted || !owns(brick?.ownerUuid, owner)) {
        const hadCard = bricks.some(n => n.kind === 'usage' || n.kind === 'asked');
        if (hadCard) bricks.splice(0, bricks.length, ...bricks.filter(n => n.kind !== 'usage' && n.kind !== 'asked'));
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
    } else if (bricks.some(n => n.kind === 'usage')) words = USAGE_LINE;
    const manual = new Set(turn.asks.keys());
    const computer = lines.some(allowance);
    const research = researchByService.get(admin)?.delete(keyOf(botId, owner, 'apps'));
    const apps = input.instant?.tasks.map(task => outOfCredit.delete(task.key)).some(Boolean) === true;
    for (const category of ['apps', 'computer'] as const) {
        const retry = retryByService.get(admin)?.has(keyOf(botId, owner, category));
        if (retry || (category === 'apps' ? (apps || research) : computer)) requestIn(turn, admin, botId, owner, category);
    }
    if (!turn.asks.size) return { words, lines };
    const rest = new Set<string>();
    let output = lines;
    // Only an ask the model made itself clears its words (it must not claim the result). The automatic paths keep the answer and add the fixed lines.
    if (manual.size) words = '';
    if (apps) rest.add("Your Instant Apps credit doesn't cover this. Nothing ran.");
    for (const [category, result] of turn.asks) {
        const { answer, line } = await result;
        if (answer.status === 'asked') {
            if (category === 'apps' && research && !apps && !manual.has(category) && !answer.created) continue;
            bricks.push({ kind: 'asked', at: Date.now(), category });
            if (category === 'computer' && computer) {
                let said = false;
                output = lines.map(text => {
                    if (said || !allowance(text)) return text;
                    said = true;
                    const requestLine = answer.created ? text.replace(/\.$/, ', so I asked the Universe team for more.') : text + ' ' + line;
                    return requestLine + ' Your job carries on when they add some.';
                });
                continue;
            }
        }
        if (line && (manual.has(category) || answer.status === 'asked' || answer.status === 'unreadable')) rest.add(line);
    }
    return { words: [words, ...rest].filter(Boolean).join(' ') || (output.length ? '' : USAGE_LINK), lines: output };
}

const reportResults = new WeakMap<ComputerReport, string>();
export function usageReportLine(report: ComputerReport): string {
    return reportResults.get(report) ?? '';
}

/** Orbit sends job reports outside a model turn. Resolve the recipient using the same verified DM identity as a chat. */
export async function askForReport(admin: UsageAdmin & Pick<AdminApiService, 'checkDmAccess'>, report: ComputerReport): Promise<void> {
    if (report.kind !== 'month' && !(report.kind === 'paused' && report.pausedWhy === 'allowance')) return;
    const recipient = report.matrixUserId;
    if (!recipient) return;
    const access = await admin.checkDmAccess(report.botId, recipient).catch(() => null);
    if (!access?.allowed || !access.user || access.user.isGuest || !access.user.uuid) return;
    const { answer, line } = await request(admin, report.botId, access.user.uuid, 'computer');
    if (line && (answer.status === 'asked' || answer.status === 'unreadable')) reportResults.set(report, ' ' + line);
}
