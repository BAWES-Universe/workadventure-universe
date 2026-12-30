import { createHash } from 'node:crypto';
import type { AdminApiService, BrickItemView } from './AdminApiService';
import type { HeldNotice } from './BrickRunner';

export const PAUSE_FIELD = 'universe.goal_pause';
export interface GoalPause {
    v: 1;
    ref: string;
    stage: 'pause' | 'less' | 'why' | 'key' | 'owner' | 'requested' | 'changed';
    canRaise: boolean;
    resumesAt: string;
    intervals: number[];
}
export type PauseAccess =
    | { status: 'held'; canRaiseGoalsShare: boolean; asked: boolean; created: boolean }
    | { status: 'not_held' | 'not_owner' | 'unreadable' };
export type PauseApi = Pick<AdminApiService, 'listBrickItems' | 'changeBrickItem' | 'goalPauseAccess'>;
export type GoalAnswer = { text: string; pause?: GoalPause };
/** `ownerId` and `lease` bind the claim to its owner and chat link; every check and confirmation sends them back unchanged. */
export type GoalReply = { id: string; botId: string; ownerId: string; matrixUserId: string; body: string; lease: string };

function reference(itemId: string, waitId: string) {
    return createHash('sha256')
        .update(JSON.stringify([itemId, waitId]))
        .digest('hex');
}

// The identifier only matches the exact live wait. Neither task text nor account identifiers travel on the card.
export function pauseField(n: Pick<HeldNotice, 'itemId' | 'waitId' | 'resumesAt'>, canRaise: boolean): GoalPause {
    return { v: 1, ref: reference(n.itemId, n.waitId), stage: 'pause', canRaise, resumesAt: n.resumesAt, intervals: [] };
}

const choices = new Map<string, string | number>([
    ['use my own ai key', 'key'],
    ['use my own key', 'key'],
    ['استخدم مفتاح الذكاء الاصطناعي الخاص بي', 'key'],
    ['check less often', 'less'],
    ['تحقّق بوتيرة أقل', 'less'],
    ['تحقق بوتيرة أقل', 'less'],
    ['ask for more', 'ask'],
    ['اطلب المزيد', 'ask'],
    ['raise the goals share', 'owner'],
    ['ارفع حصة الأهداف', 'owner'],
    ['why did you stop', 'why'],
    ['why did you pause', 'why'],
    ['لماذا توقفت', 'why'],
    ['every 8 hours', 480],
    ['كل ٨ ساعات', 480],
    ['twice a day', 720],
    ['مرّتين في اليوم', 720],
    ['مرتين في اليوم', 720],
    ['once a day', 1440],
    ['مرّة في اليوم', 1440],
    ['مرة في اليوم', 1440],
]);
export function pauseChoice(words: string): string | number | undefined {
    const clean = words
        .toLowerCase()
        .trim()
        .replace(/[?.!؟]+$/, '')
        .trim();
    const exact = choices.get(clean);
    if (exact !== undefined) return exact;
    const hours = /^(?:check )?every ([1-9]\d{0,3}) hours?$/.exec(clean);
    return hours ? Number(hours[1]) * 60 : undefined;
}

function clock(at: string, zone: string) {
    return new Date(at).toLocaleString('en-US', { timeZone: zone, weekday: 'short', hour: 'numeric', minute: '2-digit' });
}
function slowerThan(item: BrickItemView) {
    if (item.cadence.type === 'every') return item.cadence.minutes;
    if (item.cadence.type === 'daily' && item.cadence.days.length === 7) return 1440;
    return Infinity; // Don't turn a workday or one-off task into an around-the-clock job.
}

/** How often a check runs, said plainly: "every hour", "every 8 hours", and minutes when it is not a whole number of hours. */
export function everyText(minutes: number): string {
    if (minutes % 60 !== 0) return `every ${minutes} minutes`;
    const hours = minutes / 60;
    return hours === 1 ? 'every hour' : `every ${hours} hours`;
}

export async function answerPause(
    api: PauseApi,
    brickId: string,
    personId: string,
    field: unknown,
    choice: string | number
): Promise<GoalAnswer | undefined> {
    const prior = field as GoalPause | undefined;
    if (prior?.v !== 1 || !['pause', 'why', 'less'].includes(prior.stage) || typeof prior.ref !== 'string') return;
    if (typeof choice === 'number' && prior.stage !== 'less') return;
    const changed = { text: 'That pause has ended or the check has changed. I haven’t changed anything.' };
    const unavailable = { text: 'I couldn’t confirm that change. Please check Goals and tasks before trying again.' };
    try {
        const list = await api.listBrickItems(brickId, personId);
        if (!list.ok) return unavailable;
        const item = list.items.find((row) => row.heldSince && reference(row.id, row.heldSince) === prior.ref);
        if (!item?.heldSince || item.state !== 'on' || item.kind === 'reminder' || !item.nextDueAt) return changed;
        const access = await api.goalPauseAccess(brickId, personId, item.id, item.heldSince, choice === 'ask' ? 'ask' : 'read');
        if (access.status !== 'held') return access.status === 'unreadable' ? unavailable : changed;
        const pause = pauseField({ itemId: item.id, waitId: item.heldSince, resumesAt: item.nextDueAt }, access.canRaiseGoalsShare);
        const say = (stage: GoalPause['stage'], text: string): GoalAnswer => ({ text, pause: { ...pause, stage } });
        const when = clock(item.nextDueAt, item.timeZone);
        if (choice === 'why')
            return say(
                'why',
                `My checks use only part of your Universe AI so there’s room for chat. I’ve used that share. I’ll start again on ${when}.`
            );
        if (choice === 'key') return say('key', 'With your own AI key, I can check using your account. Add the key privately in your settings.');
        if (choice === 'owner' || choice === 'ask') {
            if (access.canRaiseGoalsShare) return say('owner', 'You can change the share my checks use in Universe AI limits.');
            if (choice !== 'ask' || !access.asked) return { text: 'I couldn’t confirm a request for more room for checks.' };
            return say(
                'requested',
                `${
                    access.created ? 'I’ve asked the Universe team for more room for my checks.' : 'Your request is already with the Universe team.'
                } I’ll tell you here when they answer. Until then I start again on ${when}.`
            );
        }
        const current = slowerThan(item);
        pause.intervals = [480, 720, 1440].filter((n) => n > current);
        if (choice === 'less')
            return Number.isFinite(current)
                ? say('less', 'How often should I check?')
                : { text: 'This check has a specific schedule. Ask me to change the days or time.' };
        if (typeof choice !== 'number' || choice <= current) return say('less', 'Please choose a longer interval than this check uses now.');
        const answer = await api.changeBrickItem(brickId, item.id, {
            userId: personId,
            action: 'change',
            change: { cadence: { type: 'every', minutes: choice } },
        });
        if (
            !answer.ok ||
            answer.item.id !== item.id ||
            !answer.item.nextDueAt ||
            answer.item.cadence.type !== 'every' ||
            answer.item.cadence.minutes !== choice
        )
            return unavailable;
        return say('changed', `Done. I’ll check ${everyText(choice)}. Next check on ${clock(answer.item.nextDueAt, answer.item.timeZone)}.`);
    } catch {
        return unavailable;
    }
}
