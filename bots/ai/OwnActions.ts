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
import { composeQuestion, sayable } from '../mcp/SpokenAsk';
import { saidMoney } from '../mcp/SpokenLines';
import { hideSecrets } from '../server/hideSecretsInChat';
import { createHash } from 'node:crypto';
import type { InstantRunResult } from './InstantTools';
import type { BrickItemView, ComputerControlJob, InstantToolInfo } from '../server/AdminApiService';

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
    items(): Promise<BrickItemView[] | null>;
    cancelItem(id: string): Promise<Record<string, unknown>>;
    /** Holds a cancelled one so it can be put back (BrickTasks.keepCancelled). */
    keepCancelled(item: BrickItemView): void;
    jobs(): Promise<ComputerControlJob[] | null>;
    findJob(words: string, jobs: ComputerControlJob[]): { job: ComputerControlJob } | { none: true } | { which: ComputerControlJob[] };
    control(tool: string, args: Record<string, unknown>, callId: string): Promise<Record<string, unknown>>;
}

/** `unsaved`: the card's lines and question while it waits, where they must not be saved with it (ProposeInput.unsaved). */
/** `asTyped`: said out loud, it needs no yes, and goes on as a typed one does. */
export type Prepared = { hold: Omit<OwnArgs, 'playerId'>; unsaved?: { lines: AskLine[]; say: OwnArgs['say'] } } | { result: Record<string, unknown> } | { asTyped: true };

export function isOwnActionCall(tool: string, args: Record<string, unknown>): boolean {
    return tool === FORGET_MEMORY_TOOL || tool === PAYMENT_TOOL || isInstantTool(tool) || (tool === CHANGE_TASK_TOOL && args.action === 'cancel') || tool === TELL_JOB_TOOL || tool === RESUME_JOB_TOOL || tool === JOB_FIRST_TOOL;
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

/** A remembered thing as its line on the card: a secret by its label alone ("Your bank password"). */
function cardLine(item: MemoryItem): AskLine {
    const words = yours(item);
    const plain = () => line(undefined, capital(words.en));
    if (item.kind === 'name' || item.kind === 'birthday') return plain();
    const label = item.label?.replace(/_/g, ' ').trim() ?? '';
    const secret = hideSecrets(words.en) !== words.en || SECRET_WORDS.test(`${label} ${item.value}`) || /\d[\d\s-]{6,}\d/.test(item.value);
    if (!secret) return isNamedFact(item) ? line(factName(item), item.value) : plain();
    const named = label && !label.toLowerCase().includes(item.value.toLowerCase()) && hideSecrets(label) === label ? label : '';
    return line(undefined, named ? `Your ${named}` : 'Something private you told me');
}

/** Words that make a fact's name a sentence about them ("allergic to peanuts"), not the kind of thing it is. */
const TELLS = /(^| )(is|are|am|was|has|have|likes|loves|hates|to|of|in|at|with|not|no)( |$)/i;

/**
 * What kind of thing a remembered one is, said out loud: never what it says, which the card shows. Null where its own name is not
 * safe to say: not a few plain words, or words that hold some of what it says.
 */
function kindSaid(item: MemoryItem): { en: string; ar: string } | null {
    if (item.kind === 'name') return { en: 'your name', ar: 'اسمك' };
    if (item.kind === 'birthday') return { en: 'your birthday', ar: 'تاريخ ميلادك' };
    if (item.kind === 'pref') return { en: 'something you like', ar: 'شيئًا تحبه' };
    if (item.label?.startsWith('dislike_')) return { en: "something you don't like", ar: 'شيئًا لا تحبه' };
    if (item.label === 'current_state') return { en: 'what you said about how you were', ar: 'ما قلته عن حالك' };
    const name = item.label?.replace(/_/g, ' ').trim() ?? '';
    const value = item.value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);
    const safe = /^\p{L}+( \p{L}+){0,2}$/u.test(name) && !TELLS.test(name) && hideSecrets(name) === name && !value.some((word) => name.toLowerCase().includes(word));
    return safe ? { en: `your ${name}`, ar: `«${name}»` } : null;
}

/** The question before forgetting: what kind of thing goes, or how many when they can't each be named apart. */
function forgetQuestion(things: readonly MemoryItem[]): { en: string; ar: string } {
    const kinds = things.map(kindSaid);
    const apart = kinds.length <= 3 && kinds.every((kind) => !!kind) && new Set(kinds.map((kind) => kind?.en)).size === kinds.length;
    const one = things.length === 1;
    const en = apart ? kinds.map((kind) => kind?.en).join(' and ') : one ? 'that memory' : `these ${things.length} memories`;
    const ar = apart ? kinds.map((kind) => kind?.ar).join(' و') : one ? 'تلك المعلومة' : `هذه المعلومات وعددها ${things.length}`;
    return { en: `I'll forget ${en} for good. OK?`, ar: `سأنسى ${ar} نهائيًا. تمام؟` };
}

/** "People will pay …": the page's name stands among the words when it is plain ones, else in quotes. */
function paymentQuestion(page: string, price: string, through: string, description: string): { en: string; ar: string } {
    const plain = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} '&-]*$/u.test(page);
    const en = !plain ? `your page “${page}”` : /\bpage$/i.test(page) ? `your ${page}` : `your ${page} page`;
    return {
        en: `People will pay ${price} on ${en}${through ? `, through ${through}` : ''}.${description ? ` It's for “${description}”.` : ''} OK?`,
        ar: `سيدفع الناس ${saidMoney(price, true)} في صفحتك «${page}»${through ? ` عبر ${through}` : ''}.${description ? ` وهو مقابل «${description}».` : ''} تمام؟`,
    };
}

const ITEM_KINDS: Record<string, { en: string; ar: string }> = {
    reminder: { en: 'reminder', ar: 'التذكير' },
    schedule: { en: 'briefing', ar: 'الموجز' },
    watch: { en: 'watch', ar: 'المتابعة' },
    goal: { en: 'goal', ar: 'الهدف' },
};

/**
 * One cancelled thing as it must be set again to be as it was, or why it can't be. Orbit deletes what a briefing, watch or goal
 * has already told (and a goal's checks and progress) with it, and a new one always starts on.
 */
function toPutBack(item: BrickItemView, all: readonly BrickItemView[], now: number): { item: BrickItemView } | { why: { en: string; ar: string } } {
    const no = (en: string, ar: string) => ({ why: { en, ar } });
    if (item.state === 'done') return no("It's finished, so putting it back would start it again.", 'هو منتهي، وإرجاعه يشغّله من جديد.');
    if (item.state === 'paused' && item.pausedBy !== 'owner') {
        return item.pausedBy === 'template'
            ? no("It came with a template and isn't turned on yet, so I can't put it back as it was.", 'جاء مع قالب ولم يتم تشغيله بعد، فما أقدر أرجعه كما كان.')
            : no("It isn't paused by you, so I can't put it back as it was.", 'إيقافه المؤقت ليس منك، فما أقدر أرجعه كما كان.');
    }
    if (item.parentId && !all.some((one) => one.id === item.parentId && one.state === 'on')) return no("Its goal isn't running, so I can't put it back.", 'هدفه متوقف، فما أقدر أرجعه.');
    if (item.kind !== 'reminder' && item.lastRunAt) return no("It forgets what it already told you, so I can't put it back as it was.", 'سينسى ما أخبرك به من قبل، فما أقدر أرجعه كما كان.');
    if (item.kind === 'goal') {
        if (all.some((one) => one.parentId === item.id && one.state !== 'deleted')) return no("Its checks are deleted with it, and I can't put them back.", 'متابعاته تنحذف معه، وما أقدر أرجعها.');
        if (!Array.isArray(item.steps) || item.steps.length > 0 || item.statusLine) return no("Its progress is deleted with it, and I can't put that back.", 'تقدمه ينحذف معه، وما أقدر أرجعه.');
    }
    if (item.cadence.type === 'none' && !item.waitingFor) return no("I can't put it back as it was.", 'ما أقدر أرجعه كما كان.');
    if (item.cadence.type !== 'once') {
        return item.snoozedUntil ? no("One run of it is snoozed, and I can't put that snooze back.", 'إحدى مراته مؤجلة، وما أقدر أرجع التأجيل.') : { item };
    }
    // A one-off comes back at the time it would have come (a snoozed one at its snoozed time)
    const at = item.nextDueAt ?? item.cadence.at;
    return Date.parse(at) > now ? { item: { ...item, cadence: { type: 'once', at } } } : no("Its time has already passed, so I can't put it back.", 'وقته فات، فما أقدر أرجعه.');
}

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
        const count = things.length === 1 ? '1 thing I remember about you' : `${things.length} things I remember about you`;
        return {
            // Saved with Orbit: which things and a hash of them, never what they say
            hold: { kind: 'forget', tool, input: { ids, hash: hashOf(things) }, title: 'Forget for good', lines: [{ text: count }], approve: 'Forget', say: { en: null, ar: null } },
            // The card shows what goes; the question names only its kind
            unsaved: { lines: things.map(cardLine), say: forgetQuestion(things) },
        };
    }

    if (tool === PAYMENT_TOOL) {
        const apps = await deps.keyApps();
        const checked = checkPayment(args, apps);
        if ('error' in checked) return { result: nothing(checked.error) };
        const { app, artifact, amount, currency, description } = checked;
        if (!/^\d+(\.\d+)?$/.test(amount) || Number(amount) <= 0) return { result: nothing('Say how much, as a number. Nothing was set up. Ask them.') };
        const price = `${amount} ${currency.toUpperCase()}`;
        const page = await deps.pageTitle(artifact);
        // Which payments App takes it is said only where they have more than one
        const say = page ? paymentQuestion(page, price, apps.length > 1 ? app.short : '', description ?? '') : null;
        return held(
            'payment', tool, { artifact, connectionId: app.connectionId, amount, currency, ...(description ? { description } : {}) }, 'Take payments on a page',
            [line('page', page ?? artifact), line('price', price), line('through', app.short), ...(description ? [line('description', description)] : [])], 'Set up',
            // With no name for the page the question could not say which one: the card is tapped
            say?.en ?? null,
            say?.ar ?? null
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
        const ask = (arabic: boolean) => composeQuestion({ toolName: info.name, title, said, lines, notReviewed: false, usesCredit: true }, arabic);
        const price = 'not known before it runs, paid from your Instant Apps credit';
        return held('instant', tool, args, title, [...lines, line('price', price)], 'Run', ask(false), ask(true));
    }

    if (tool === CHANGE_TASK_TOOL) {
        const id = str(args.id);
        const all = await deps.items();
        const item = all?.find((one) => one.id === id && one.state !== 'deleted');
        if (!all || !item) return { result: nothing('Which one? Look it up with my_tasks. Nothing was cancelled.') };
        const kind = ITEM_KINDS[item.kind] ?? ITEM_KINDS.reminder;
        const back = toPutBack(item, all, Date.now());
        // It can be set again as it was: cancelled at once, and held for that
        if ('item' in back) {
            const result = await deps.cancelItem(id);
            if (result.cancelled !== true) return { result };
            deps.keepCancelled(back.item);
            return {
                result: {
                    cancelled: true,
                    id,
                    note: 'Done. Say only "Cancelled." in their language: nothing about undoing it. If they then take it back ("no!", "put it back"), call change_task with action put_back and this id.',
                },
            };
        }
        return held(
            'cancelTask', tool, { id, words: item.words }, `Cancel a ${kind.en}`, [line(kind.en, item.words)], 'Cancel it',
            `I'll cancel the ${kind.en} “${item.words}”. ${back.why.en} OK?`,
            `سألغي ${kind.ar} «${item.words}». ${back.why.ar} تمام؟`
        );
    }

    if (tool === RESUME_JOB_TOOL || tool === JOB_FIRST_TOOL) return prepareCarryOn(tool, args, deps);

    const message = typeof args.message === 'string' ? args.message.trim() : '';
    // With nothing to pass on, the typed path says so
    if (!message) return { asTyped: true };
    const jobs = await deps.jobs();
    if (!jobs) return { result: nothing(JOBS_UNREAD) };
    const found = deps.findJob(str(args.job), jobs);
    if (!('job' in found)) {
        return { result: { ...nothing('It is not clear which job they mean.'), jobs: ('which' in found ? found.which : jobs).map((job) => job.title), note: 'Nothing was done. Ask which one, by name.' } };
    }
    // Words for a job are always asked about: whatever they are, the job may act on them
    const { id, title } = found.job;
    // Words may be the go-ahead for a job that waits to pay or to send: the question says so first
    const at = found.job.waitingFor ?? '';
    const on = found.job.status === 'waiting' && (at === 'pay' || at === 'submit') ? WAITS_ON[at] : undefined;
    const step = on ? stepSaid(found.job) : '';
    return held(
        'job', tool, { job: id, title, message, ...standing(found.job) }, 'Tell the job', [line('job', title), line('message', message)], 'Tell it',
        on ? `“${title}” ${on.en}${step ? ` at “${step}”` : ''}. Tell it: “${message}”. OK?` : `Tell “${title}”: “${message}”. OK?`,
        on ? `«${title}» ${on.ar}${step ? ` عند «${step}»` : ''}. أخبرها: «${message}». تمام؟` : `أخبر «${title}»: «${message}». تمام؟`
    );
}

/**
 * Where a job stands: a yes counts only while it stands there, so it never answers a later question of the same job. A job
 * that waits is held to what it waits for and its step. A running one moves on by itself: it only has to be still not waiting.
 */
const standing = (job: ComputerControlJob) =>
    job.status === 'waiting'
        ? { waiting: true, waitingFor: job.waitingFor ?? null, stepLabel: job.stepLabel ?? null, stepDone: job.stepDone ?? null }
        : { waiting: false };

/** As much of a step's name as is said in a question. */
const STEP_SAID_CHARS = 60;

/** The step a job is at, in a few words, or '' when it has none that can be said. */
function stepSaid(job: ComputerControlJob): string {
    const whole = str(job.stepLabel).replace(/[.!؟?…]+$/, '');
    const short = whole.length > STEP_SAID_CHARS ? whole.slice(0, STEP_SAID_CHARS + 1).replace(/\s+\S*$/, '') : whole;
    return short && sayable(short) ? short : '';
}

const JOBS_UNREAD = 'Their jobs could not be read just now. Say so in one plain sentence.';

/** What a waiting job waits on where a "carry on" may be the go-ahead for it, as it is asked. */
const WAITS_ON: Record<string, { en: string; ar: string }> = {
    answer: { en: 'is waiting for your answer', ar: 'تنتظر إجابتك' },
    pay: { en: 'is waiting to pay', ar: 'تنتظر الدفع' },
    submit: { en: 'is waiting to send something off', ar: 'تنتظر الإرسال' },
};

/**
 * "Carry on" and "do this first", said out loud. They pass no words to a job, so they run as typed ones do, except on a job that
 * waits for an answer, to pay or to send something off: there it is asked, and the yes tells that job to carry on.
 */
async function prepareCarryOn(tool: string, args: Record<string, unknown>, deps: OwnDeps): Promise<Prepared> {
    const jobs = await deps.jobs();
    if (!jobs) return { result: nothing(JOBS_UNREAD) };
    const waits = (job: ComputerControlJob) => job.status === 'waiting' && Object.prototype.hasOwnProperty.call(WAITS_ON, job.waitingFor ?? '');
    const waiting = jobs.filter(waits);
    if (!waiting.length) return { asTyped: true };
    const words = str(args.job);
    let job: ComputerControlJob;
    if (words) {
        const found = deps.findJob(words, jobs);
        // Where it is not sure which one they mean, the typed path asks
        if (!('job' in found) || !waits(found.job)) return { asTyped: true };
        job = found.job;
    } else {
        // With no job named: a paused one is what is carried on, and one in line is what is done first
        const other = tool === RESUME_JOB_TOOL ? jobs.some((one) => one.status === 'queued' && one.queuedFor === 'paused') : jobs.some((one) => one.status === 'queued');
        if (other) return { asTyped: true };
        job = waiting[0];
    }
    const { id, title } = job;
    const on = WAITS_ON[job.waitingFor as string];
    const message = 'Carry on.';
    const step = stepSaid(job);
    return held(
        'job', TELL_JOB_TOOL, { job: id, title, message, ...standing(job) }, 'Tell the job', [line('job', title), line('message', message)], 'Tell it',
        `The job “${title}” ${on.en}${step ? ` at “${step}”` : ''}. I'll tell it to carry on. OK?`,
        `المهمة «${title}» ${on.ar}${step ? ` عند «${step}»` : ''}. سأخبرها أن تكمل. تمام؟`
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
            // A yes asked about a job at one step, or waiting for one thing, is no yes to where it stands by now
            const moved = !job || Object.entries(standing(job)).some(([key, value]) => input[key] !== value);
            if (!job || job.title !== input.title || moved) return nothing('That job is not as it was when I asked, so nothing was done.');
            const { title, waiting, waitingFor, stepLabel, stepDone, ...args } = input;
            const result = await deps.control(own.tool, args, callId);
            // Anything but done is not claimed either way: the line in `note` says how it went
            return result.done === true ? result : { ...result, error: "I can't tell that it was done." };
        }
    }
}
