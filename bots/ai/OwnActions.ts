/**
 * The Brick's own actions that have no card when typed and can't be undone, asked for out loud (the voice rule of 24 Dec 2026):
 * each waits on a card (mcp/OwnActionCard.ts) that names it, and runs once on a spoken yes or a tap.
 *
 * `prepareOwnAction` reads what would be done and holds exactly that. `runOwnAction` reads it all again right before doing it: what
 * changed since is not done. Both use the same calls as a typed request, so the owner, credit and money checks are the typed ones,
 * made at the moment of running.
 */
import { CHANGE_TASK_TOOL } from './BrickTasks';
import { isInstantTool } from './InstantTools';
import { checkPayment, PAYMENT_TOOL } from './KeyTools';
import type { KeyApp } from '../mcp/KeyApps';
import { FORGET_MEMORY_TOOL, runMemoryTool, type MemoryToolContext } from './MemoryTools';
import { JOB_FIRST_TOOL, RESUME_JOB_TOOL, TELL_JOB_TOOL } from './ComputerControlTools';
import { memoryItemsOf, type MemoryItem } from '../memory/MemoryItems';
import { cardWords, type AskLine } from '../mcp/ApprovalCard';
import type { OwnArgs, OwnKind } from '../mcp/OwnActionCard';
import { composeQuestion } from '../mcp/SpokenAsk';
import { spendKind } from '../mcp/SaidBack';
import { hideSecrets } from '../server/hideSecretsInChat';
import { createHash } from 'node:crypto';
import type { InstantRunResult } from './InstantTools';
import type { InstantToolInfo } from '../server/AdminApiService';

/** What the actions are made of. Each is the call a typed request makes. */
export interface OwnDeps {
    memory: MemoryToolContext['memory'];
    forget: MemoryToolContext['forget'];
    keyApps(): Promise<KeyApp[]>;
    keyTool(args: Record<string, unknown>): Promise<Record<string, unknown>>;
    pageTitle(artifactId: string): Promise<string | null>;
    /** The Instant App tool as it is offered to them now, or null. */
    instant(name: string): Promise<InstantToolInfo | null>;
    runInstant(tool: InstantToolInfo, args: Record<string, unknown>, callId: string): Promise<InstantRunResult>;
    items(): Promise<Array<{ id: string; kind: string; words: string; state: string }> | null>;
    cancelItem(id: string): Promise<Record<string, unknown>>;
    jobs(): Promise<Array<{ id: string; title: string }> | null>;
    findJob(words: string, jobs: Array<{ id: string; title: string }>): { job: { id: string; title: string } } | { none: true } | { which: Array<{ title: string }> };
    control(tool: string, args: Record<string, unknown>, callId: string): Promise<Record<string, unknown>>;
}

/** `unsaved`: the card's lines and question while it waits, where they must not be saved with it (ProposeInput.unsaved). */
export type Prepared = { hold: Omit<OwnArgs, 'playerId'>; unsaved?: { lines: AskLine[]; say: OwnArgs['say'] } } | { result: Record<string, unknown> };

const JOB_TOOLS: readonly string[] = [TELL_JOB_TOOL, RESUME_JOB_TOOL, JOB_FIRST_TOOL];

export function isOwnActionCall(tool: string, args: Record<string, unknown>): boolean {
    return tool === FORGET_MEMORY_TOOL || tool === PAYMENT_TOOL || isInstantTool(tool) || (tool === CHANGE_TASK_TOOL && args.action === 'cancel') || JOB_TOOLS.includes(tool);
}

const nothing = (error: string): Record<string, unknown> => ({ success: false, outcome: 'not_sent', error });
const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);
/** A line of a card. Its label starts with a capital, as the labels of every other card do. */
const line = (label: string | undefined, text: string): AskLine => ({ ...(label ? { label: capital(label) } : {}), text: hideSecrets(text) });
const held = (kind: OwnKind, tool: string, input: Record<string, unknown>, title: string, lines: AskLine[], approve: string, en: string | null, ar: string | null): Prepared => ({
    hold: { kind, tool, input, title, lines, approve, say: { en, ar } },
});
const str = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

/** A remembered thing as the person is told it, in each language. */
function yours(item: MemoryItem): { en: string; ar: string } {
    if (item.kind === 'name') return { en: `your name, ${item.value}`, ar: `اسمك، ${item.value}` };
    if (item.kind === 'birthday') return { en: `your birthday, ${item.value}`, ar: `تاريخ ميلادك، ${item.value}` };
    if (item.kind === 'pref') return { en: `that you like ${item.value}`, ar: `أنك تحب ${item.value}` };
    if (item.label?.startsWith('dislike_')) return { en: `that you do not like ${item.value}`, ar: `أنك لا تحب ${item.value}` };
    if (item.label === 'current_state') return { en: `that you said you were ${item.value}`, ar: `أنك قلت إنك ${item.value}` };
    const label = factName(item);
    return { en: `${label}: ${item.value}`, ar: `${label}: ${item.value}` };
}

const factName = (item: MemoryItem): string => item.label?.replace(/_/g, ' ') ?? 'a fact';
/** A fact kept under a name ("home address"), not one that is told as a sentence. */
const isNamedFact = (item: MemoryItem): boolean =>
    item.kind !== 'name' && item.kind !== 'birthday' && item.kind !== 'pref' && !item.label?.startsWith('dislike_') && item.label !== 'current_state';

const thingsOf = (memory: OwnDeps['memory'], ids: readonly string[]) => (memory ? memoryItemsOf(memory).filter((item) => ids.includes(item.id)) : []);

/** What the things say, to tell at the yes whether they are still what was asked about. Only this hash is saved, never the words. */
const hashOf = (things: readonly MemoryItem[]) => createHash('sha256').update(JSON.stringify(things.map((item) => [item.id, yours(item).en]))).digest('hex');

/** What is kept but never put on a card or said aloud: a password, a code, a card or account or document number. */
const SECRET_WORDS = /passw|pass ?code|\bpin\b|\bcvv\b|\bcvc\b|secret|token|api ?key|private key|\bcard\b|credit|\biban\b|account|passport|civil ?id|national ?id|\bssn\b|رمز|السر|سري|بطاقة|بطاقه|حساب|جواز|المدني/i;

/** A remembered thing as it is said (`en`, `ar`) and as its line on the card (`card`). */
type Told = { en: string; ar: string; card: AskLine };
const told = (words: { en: string; ar: string }): Told => ({ ...words, card: line(undefined, capital(words.en)) });

/** A remembered thing as it is shown and said: a secret by its label alone ("your bank password"). */
function shown(item: MemoryItem): Told {
    const words = yours(item);
    if (item.kind === 'name' || item.kind === 'birthday') return told(words);
    const label = item.label?.replace(/_/g, ' ').trim() ?? '';
    const secret = hideSecrets(words.en) !== words.en || SECRET_WORDS.test(`${label} ${item.value}`) || /\d[\d\s-]{6,}\d/.test(item.value);
    if (!secret) {
        if (!isNamedFact(item)) return told(words);
        // Said with a comma: the question has its own colon ("I'll forget this for good: home address, ...")
        const name = factName(item);
        return { en: `${name}, ${item.value}`, ar: `${name}، ${item.value}`, card: line(name, item.value) };
    }
    const named = label && !label.toLowerCase().includes(item.value.toLowerCase()) && hideSecrets(label) === label ? label : '';
    return told(named ? { en: `your ${named}`, ar: `«${named}»` } : { en: 'something private you told me', ar: 'معلومة خاصة قلتها لي' });
}

const ITEM_KINDS: Record<string, { en: string; ar: string }> = {
    reminder: { en: 'reminder', ar: 'التذكير' },
    schedule: { en: 'briefing', ar: 'الموجز' },
    watch: { en: 'watch', ar: 'المتابعة' },
    goal: { en: 'goal', ar: 'الهدف' },
};

/** What would be done, held for the card. `result`: nothing to hold, and this is what the model hears. Null: not one of these. */
export async function prepareOwnAction(tool: string, args: Record<string, unknown>, deps: OwnDeps): Promise<Prepared | null> {
    if (!isOwnActionCall(tool, args)) return null;

    if (tool === FORGET_MEMORY_TOOL) {
        // The typed path's own reading of what they mean, with a forget that only notes what would go
        let ids: string[] | undefined;
        const result = await runMemoryTool(tool, args, {
            memory: deps.memory,
            forget: async (keys) => {
                ids = [...keys].sort();
                return keys.size;
            },
        });
        if (!ids) return { result };
        const things = thingsOf(deps.memory, ids);
        const named = things.map(shown);
        const count = named.length === 1 ? '1 thing I remember about you' : `${named.length} things I remember about you`;
        return {
            // Saved with Orbit: which things and a hash of them, never what they say
            hold: { kind: 'forget', tool, input: { ids, hash: hashOf(things) }, title: 'Forget for good', lines: [{ text: count }], approve: 'Forget', say: { en: null, ar: null } },
            unsaved: {
                lines: named.map((one) => one.card),
                say: {
                    en: `I'll forget this for good: ${named.map((one) => one.en).join('; ')}. Shall I go ahead?`,
                    ar: `سأنسى هذا نهائيًا: ${named.map((one) => one.ar).join('؛ ')}. هل أتابع؟`,
                },
            },
        };
    }

    if (tool === PAYMENT_TOOL) {
        const checked = checkPayment(args, await deps.keyApps());
        if ('error' in checked) return { result: nothing(checked.error) };
        const { app, artifact, amount, currency, description } = checked;
        if (!/^\d+(\.\d+)?$/.test(amount) || Number(amount) <= 0) return { result: nothing('Say how much, as a number. Nothing was set up. Ask them.') };
        const price = `${amount} ${currency.toUpperCase()}`;
        const page = await deps.pageTitle(artifact);
        return held(
            'payment', tool, { artifact, connectionId: app.connectionId, amount, currency, ...(description ? { description } : {}) }, 'Take payments on a page',
            [line('page', page ?? artifact), line('price', price), line('through', app.short), ...(description ? [line('description', description)] : [])], 'Set up',
            // With no name for the page the question could not say which one: the card is tapped
            page ? `I'll set up the page “${page}” to take ${price} through ${app.short}. Shall I go ahead?` : null,
            page ? `سأجهّز الصفحة «${page}» لتستلم ${price} عبر ${app.short}. هل أتابع؟` : null
        );
    }

    if (isInstantTool(tool)) {
        const info = await deps.instant(tool);
        if (!info) return { result: nothing('That Instant App is not available right now.') };
        const what = info.name.toLowerCase().split('_').filter(Boolean).join(' ');
        const app = info.app ?? '';
        const startsWithApp = !!app && `${what} `.startsWith(`${app.toLowerCase()} `);
        const title = startsWithApp ? `${app}${what.slice(app.length)}` : app ? `${app}: ${capital(what)}` : capital(what);
        // Said as any other App's question is, "<action> in <App>": the card's title keeps the App first
        const action = startsWithApp ? what.slice(app.length).trim() : what;
        const said = app && action ? { action: capital(action), app } : undefined;
        const { lines } = cardWords(info.name, title, args, info.inputSchema);
        // What a run costs is not known before it runs (InstantToolInfo.fromMicros is never a price), and the question says so
        // The price line says it, so the question does not add that the price isn't known. One that reads as moving money is left
        // to the usual rule: with no price and no one named it is not asked out loud, and the card is tapped
        const priceSaid = spendKind(info.name, title) !== 'money';
        const ask = (price: string, arabic: boolean) =>
            composeQuestion({ toolName: info.name, title, said, lines: [...lines, { label: 'Price', text: price }], notReviewed: false, priceSaid }, arabic);
        const en = 'not known before it runs, paid from your Instant Apps credit';
        const ar = 'غير معروف قبل التشغيل، ويُدفع من رصيد التطبيقات الفورية';
        return held('instant', tool, args, title, [...lines, line('price', en)], 'Run', ask(en, false), ask(ar, true));
    }

    if (tool === CHANGE_TASK_TOOL) {
        const id = str(args.id);
        const item = (await deps.items())?.find((one) => one.id === id && one.state !== 'deleted');
        if (!item) return { result: nothing('Which one? Look it up with my_tasks. Nothing was cancelled.') };
        const kind = ITEM_KINDS[item.kind] ?? ITEM_KINDS.reminder;
        return held(
            'cancelTask', tool, { id, words: item.words }, `Cancel a ${kind.en}`, [line(kind.en, item.words)], 'Cancel it',
            `I'll cancel the ${kind.en} “${item.words}” for good. Shall I go ahead?`,
            `سأحذف ${kind.ar} «${item.words}» نهائيًا. هل أتابع؟`
        );
    }

    const jobs = await deps.jobs();
    if (!jobs) return { result: nothing("Their jobs could not be read just now. Say so in one plain sentence.") };
    const found = deps.findJob(str(args.job), jobs);
    if (!('job' in found)) {
        return { result: { ...nothing('It is not clear which job they mean.'), jobs: ('which' in found ? found.which : jobs).map((job) => job.title), note: 'Nothing was done. Ask which one, by name.' } };
    }
    const { id, title } = found.job;
    const job = line('job', title);
    if (tool === TELL_JOB_TOOL) {
        const message = typeof args.message === 'string' ? args.message.trim() : '';
        if (!message) return { result: nothing('Say what to tell the job.') };
        return held(
            'job', tool, { job: id, title, message }, 'Tell the job', [job, line('message', message)], 'Tell it',
            `I'll tell the job “${title}”: “${message}”. Shall I go ahead?`,
            `سأخبر المهمة «${title}»: «${message}». هل أتابع؟`
        );
    }
    const time = line(undefined, 'Uses your computer time');
    if (tool === RESUME_JOB_TOOL) {
        return held(
            'job', tool, { job: id, title }, 'Carry on a job', [job, time], 'Carry on',
            `I'll carry on the job “${title}” on my computer. It uses your computer time. Shall I go ahead?`,
            `سأكمل المهمة «${title}» على الكمبيوتر. تستهلك من وقت الكمبيوتر. هل أتابع؟`
        );
    }
    const pause = args.pause_running === true;
    return held(
        'job', tool, { job: id, title, ...(pause ? { pause_running: true } : {}) }, 'Do a job first', [job, ...(pause ? [line('also', 'pause the one running')] : []), time], 'Do it first',
        `I'll do the job “${title}” first${pause ? ' and pause the one running' : ''}. It uses your computer time. Shall I go ahead?`,
        `سأبدأ بالمهمة «${title}» أولًا${pause ? ' وأوقف الجارية مؤقتًا' : ''}. تستهلك من وقت الكمبيوتر. هل أتابع؟`
    );
}

/** Does what the card holds, after reading it all again. The result is what the card and the model are told. */
export async function runOwnAction(own: OwnArgs, deps: OwnDeps, callId: string): Promise<Record<string, unknown>> {
    const input = own.input;
    switch (own.kind) {
        case 'forget': {
            const ids = Array.isArray(input.ids) ? input.ids.filter((id): id is string => typeof id === 'string') : [];
            if (!deps.memory || hashOf(thingsOf(deps.memory, ids)) !== input.hash) return nothing('What I remember changed since I asked, so I forgot nothing.');
            const result = await runMemoryTool(FORGET_MEMORY_TOOL, { ids }, { memory: deps.memory, forget: deps.forget });
            // What went is not said again, nor written under the card
            const { forgotten, ...rest } = result;
            return Array.isArray(forgotten) && forgotten.length ? rest : result;
        }
        case 'payment': {
            const apps = await deps.keyApps();
            const app = apps.find((one) => one.connectionId === input.connectionId);
            const checked = app ? checkPayment({ ...input, app: app.short }, apps) : null;
            if (!checked || 'error' in checked || checked.app.connectionId !== input.connectionId) return nothing('That App changed since I asked, so nothing was set up.');
            const result = await deps.keyTool({ ...input, app: checked.app.short });
            if (typeof result.error !== 'string') return result;
            // Orbit was asked and did not confirm: it may have been saved
            return /not confirmed/i.test(result.error) ? result : { ...result, outcome: 'not_sent' };
        }
        case 'instant': {
            const info = await deps.instant(own.tool);
            if (!info) return nothing('That Instant App is off now, so nothing ran.');
            const ran = await deps.runInstant(info, input, callId);
            if (ran.ended === 'worked') return ran.result;
            const error = str(ran.result.error) || 'It did not run.';
            return { ...ran.result, error, outcome: ran.ended === 'not_sent' ? 'not_sent' : ran.ended === 'failed' ? 'failed' : 'uncertain' };
        }
        case 'cancelTask': {
            const items = await deps.items();
            const item = items?.find((one) => one.id === input.id && one.state !== 'deleted');
            if (!item || item.words !== input.words) return nothing(items ? 'That changed since I asked, so nothing was cancelled.' : "I couldn't read it just now, so nothing was cancelled.");
            return deps.cancelItem(item.id);
        }
        case 'job': {
            const job = (await deps.jobs())?.find((one) => one.id === input.job);
            if (!job || job.title !== input.title) return nothing('That job is not as it was when I asked, so nothing was done.');
            const { title, ...args } = input;
            const result = await deps.control(own.tool, args, callId);
            // Anything but done is not claimed either way: the line in `note` says how it went
            return result.done === true ? result : { ...result, error: "I can't tell that it was done." };
        }
    }
}
