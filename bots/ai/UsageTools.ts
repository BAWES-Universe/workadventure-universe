/** A usage signal is not a balance. Only Play reads the viewer's own Usage page. */
import type { AdminApiService, BotAccessPerson } from '../server/AdminApiService';
import type { BrickNote } from './BrickTools';

export const SHOW_USAGE_TOOL = 'show_usage';
export const USAGE_LINK = 'Your Usage page shows it: [Usage](#usage).';
export const USAGE_LINE = "Here's where you are.";
/** The facts belong to this one message. Future prompts receive only this neutral line. */
export const USAGE_SHOWN = 'I showed your Usage information.';

export type CostFacts = { status: 'ok'; starting: boolean; extra: boolean; billing: boolean; purchase: boolean } | { status: 'unreadable' | 'not_owner' };
type UsageAdmin = Pick<AdminApiService, 'usageCostFacts'>;
type Memory = { userUuid?: string; isGuest?: boolean; dmRoomId?: string; pendingBricks?: BrickNote[] };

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
                description: "When asked how much is left, used or when it resets, show the owner's live Usage card. For cost or payment questions set cost to true. Never state figures, prices, allowance sizes or reset periods, or assume a payment. The chat supplies the verified line. Don't repeat the card.",
                parameters: { type: 'object', properties: { cost: { type: 'boolean' } }, additionalProperties: false },
            },
        },
    ];
}

/** A billing arrangement does not establish payment. Only Orbit's purchase fact does. */
function costLine(facts: CostFacts, arabic: boolean): string {
    if (facts.status !== 'ok') return arabic ? 'تعذّر التحقق من سجل الدفع الآن.' : "I couldn't check your payment history just now.";
    const evidence = [
        facts.purchase ? (arabic ? 'يوجد في سجلك شراء رصيد.' : 'You have purchased credit on record.') : '',
        facts.billing ? (arabic ? 'لديك اتفاق فوترة منفصل ولا يمكنني تأكيد المبلغ المدفوع.' : "There's a separate billing arrangement. I can't confirm what you've paid for it.") : '',
        facts.starting ? (arabic ? 'حصلت على رصيد بداية.' : 'You received starting credit.') : '',
        facts.extra ? (arabic ? 'حصلت على استخدام إضافي.' : 'You received extra usage.') : '',
    ].filter(Boolean);
    const first = evidence.join(' ') || (arabic ? 'لا أرى عملية شراء في حسابك.' : "I don't see a purchase on your account.");
    return first + (arabic ? ' عند استخدام بريك بمفتاحك الخاص للذكاء الاصطناعي لا تُخصم ردوده من رصيد Universe AI.' : " Replies on your own AI key don't use your Universe AI allowance.");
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

// Retry and follow-up tool calls in the same turn share one read. The model receives no account data.
const costs = new WeakMap<BrickNote[], Promise<CostFacts>>();
function costFor(turn: BrickNote[], admin: UsageAdmin, botId: string, person: string) {
    const pending = costs.get(turn) ?? getCost(admin, botId, person);
    costs.set(turn, pending);
    return pending;
}

export async function runUsageTool(name: string, args: Record<string, unknown> | undefined, ctx: UsageContext): Promise<Record<string, unknown>> {
    const { admin, botId, memory, ownerUuid } = ctx;
    const person = memory?.userUuid;
    if (name !== SHOW_USAGE_TOOL || !ctx.direct || !admin || !botId || !memory?.dmRoomId || memory.isGuest !== false || !owns(ownerUuid, person)) return { error: USAGE_LINK };
    const notes = memory.pendingBricks ??= [];
    show(notes);
    if (args?.cost === true) costFor(notes, admin, botId, person);
    return { shown: true, note: `Say only “${USAGE_LINE}” The chat adds the verified cost line if requested. Do not repeat the card.` };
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
};

const asksUsage = /^(?:(?:what(?:'s| is)|show(?: me)?|check) my (?:usage|balance)|how much (?:have I used|do I have left|usage (?:do I have left|is left))|when does my usage reset|كم (?:باقي لي|استهلكت|استخدامي))[?.!؟ ]*$/iu;
const asksCost = /^(?:what does (?:this|universe|my brick) cost|how much does (?:this|universe|my brick) cost|كم (?:تكلفة بريك|يكلفني هذا))(?:[?.!؟ ]+(?:I didn['’]t pay(?: anything)?)?)?[?.!؟ ]*$/iu;

/** Recheck the owner before placing a live card on the message. Leave unrelated replies and job lines alone. */
export async function finishUsageReply(input: Reply): Promise<{ words: string; lines: string[]; kept?: string }> {
    const { admin, brick, botId, person, roomId, bricks, lines, words } = input;
    const question = input.question.trim();
    const arabic = /\p{Script=Arabic}/u.test(question);
    const link = arabic ? 'راجع صفحة [الاستخدام](#usage).' : USAGE_LINK;
    const explicit = asksCost.test(question) || asksUsage.test(question);
    const shown = bricks.some(note => note.kind === 'usage');
    if (!shown && !explicit) return { words, lines };
    if (!admin || !roomId || person.isGuest !== false || brick?.deleted || !owns(brick?.ownerUuid, person.uuid)) {
        if (shown) bricks.splice(0, bricks.length, ...bricks.filter(note => note.kind !== 'usage'));
        return { words: shown || brick ? link : words, lines };
    }
    show(bricks);
    const turn = input.turn ?? bricks;
    const pending = asksCost.test(question) ? costFor(turn, admin, botId, person.uuid) : costs.get(turn);
    if (!pending) return { words: arabic ? 'إليك استخدامك الحالي.' : USAGE_LINE, lines };
    const facts = await pending;
    if (facts.status === 'not_owner') {
        bricks.splice(0, bricks.length, ...bricks.filter(note => note.kind !== 'usage'));
        return { words: link, lines };
    }
    return { words: costLine(facts, arabic), lines, kept: USAGE_SHOWN };
}
