/**
 * Runs a watch, a briefing or a goal on a model (game #2002): the part between the runner and the AI service. It builds what the model is
 * told, gives it the two tools a check has (read a web page, and end the check), and reads what it ended with. A run is a system job: it
 * never touches the person's chat or memory, and each model call is its own usage row under the run's id.
 */
import type { AIService } from '../ai/AIService';
import type { BrickTaskModel, DueRun, TaskOutcome } from './BrickRunner';
import type { TaskApps, TaskAppsSession } from './BrickTaskApps';
import { cutWithNote } from './BrickAppAnswer';
import { NO_TOOLS_REFUSAL } from '../ai/replyProblem';
import { CheckReads } from './BrickCheckReads';
import { refOf } from './BrickCheckRecords';
import { decideCheck, INCOMPLETE, namedIn } from './BrickCheckDecision';
import { LEAVE_NOTES_TOOL, NIGHT_MAX_STEPS, nightChat, nightPrompt, nightToolDefinitions, readNightNotes, type NightLine, type NightNote } from './BrickNight';
import { FINISH_CHECK_TOOL, MESSAGE_MAX, NO_FINISH_REASON, READ_PAGE_TOOL, TASK_MAX_STEPS, readFinish, taskPrompt, taskToolDefinitions, type TaskResult } from './BrickTaskRun';

/** What the model of a Brick is told about the Brick itself. */
export interface TaskBrick {
    name: string;
    /** The Brick's own instructions, as it answers by in chat. */
    instructions: string;
    /** Which model it runs on; none, and it cannot run a check. */
    providerId: string | null;
    deleted: boolean;
}

export interface TaskModelDeps {
    ai: Pick<AIService, 'runBrickTask'>;
    brick(brickId: string): Promise<TaskBrick | null>;
    readPage(brickId: string, url: string): Promise<Record<string, unknown>>;
    /** The owner's Apps a run may use (BrickTaskApps); without it a run reads the web and nothing else. */
    apps?: Pick<TaskApps, 'open'>;
    /** The person's chat with the Brick with nobody else there, for a night over it. Null: it could not be read just now. */
    ownChat?(brickId: string, userId: string): Promise<NightLine[] | null>;
    now?: () => Date;
}

const KEY_TURNED_DOWN = 'The AI this Brick thinks with would not let it in, so the check could not run';
const ASK_TURNED_DOWN = 'The AI this Brick thinks with turned this check down';
/**
 * A provider that said no for good (the key was turned down, the ask was refused) will say it again: the person is told, not
 * charged with a try on every lease. A blip, a busy provider or no status at all says nothing about the task.
 */
function refusedOrUnsure(ended: { status?: number; refusal?: string }): TaskOutcome {
    const status = ended.status ?? 0;
    if (status === 401 || status === 403) return { kind: 'failed', error: KEY_TURNED_DOWN };
    if (status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status)) return { kind: 'failed', error: ASK_TURNED_DOWN };
    // A stream can say "this model cannot use tools" inside HTTP 200 (Responses). That is as final as the same refusal from a Chat 400: the model
    // will refuse the next lease too. Any other stream failure, with no status, still says nothing about the task.
    if (ended.refusal?.split(';')[0] === NO_TOOLS_REFUSAL) return { kind: 'failed', error: ASK_TURNED_DOWN };
    return { kind: 'unsure' };
}

export class ModelTaskRunner implements BrickTaskModel {
    constructor(private readonly deps: TaskModelDeps) {}

    async run(run: DueRun, permit: (paidBy?: 'universe') => Promise<boolean>): Promise<TaskOutcome> {
        let brick: TaskBrick | null;
        try {
            brick = await this.deps.brick(run.brickId);
        } catch {
            // Could not read the Brick just now: says nothing about the run
            return { kind: 'unsure' };
        }
        if (!brick || brick.deleted) return { kind: 'stopped' };
        if (!brick.providerId) return { kind: 'failed', error: 'This Brick has no AI set up to think with' };
        if (run.kind === 'dream') return this.night(run, permit, brick.name, brick.providerId);

        // A run that cannot have its Apps just now goes on with the web alone
        let apps: TaskAppsSession | null = null;
        try {
            apps = (await this.deps.apps?.open(run)) ?? null;
        } catch {
            apps = null;
        }
        let result: TaskResult | null = null;
        const reads = new CheckReads();
        let finish: Record<string, unknown> = {};
        let askedShorter = false;
        // `last`: no round comes after this one, so a finish is judged as it is and nothing more is asked of it
        const runTool = async (name: string, args: Record<string, unknown>, last = false): Promise<string> => {
            if (name === READ_PAGE_TOOL) {
                try {
                    const page = await this.deps.readPage(run.brickId, typeof args.url === 'string' ? args.url : '');
                    return reads.add(cutWithNote(JSON.stringify(page)));
                } catch {
                    return reads.add(JSON.stringify({ error: 'I could not read this page.' }));
                }
            }
            if (name === FINISH_CHECK_TOOL) {
                const read = readFinish(args, run.kind);
                if ('error' in read) return JSON.stringify({ error: read.error });
                if (read.result.kind !== 'cannot' && !apps?.waiting() && reads.needsReceiptLookup([...namedIn(read.result, args), ...(read.result.records?.held ?? [])])) {
                    if (!last) return JSON.stringify({ error: 'Look again in that App for a later receipt or reversal for the same reference before reporting a bill. If you cannot check, use cannot.' });
                    // No round is left to look in: the run ends saying it could not check, never as a failed one
                    finish = args;
                    result = { kind: 'cannot', reason: INCOMPLETE };
                    return JSON.stringify({ ok: true });
                }
                // Asked once for a message that fits, so no end is cut off (decideCheck handles one that still does not)
                if (!last && !askedShorter && read.result.kind !== 'cannot' && read.result.kind !== 'nothing_new' && typeof args.message === 'string' && args.message.trim().length > MESSAGE_MAX) {
                    askedShorter = true;
                    return JSON.stringify({ error: `The message is longer than ${MESSAGE_MAX} characters, so its end would be lost. Call finish_check again with a shorter one that keeps every item, and give every raised item a short name and detail.` });
                }
                finish = args;
                result = read.result;
                return JSON.stringify({ ok: true });
            }
            if (apps?.has(name)) {
                let source: string | undefined;
                try {
                    const text = await apps.call(name, args, (id) => { source = id; });
                    if (apps.waiting()) return text;
                    const evidence = reads.add(text, source ?? null, args);
                    return source ? `Source id: ${source}\n${evidence}` : evidence;
                } catch {
                    return reads.add(JSON.stringify({ error: 'I could not read this App.' }));
                }
            }
            if (run.checkpoint) reads.incomplete = true;
            return JSON.stringify({ error: 'That is not something a check can do.' });
        };
        const tools = [...taskToolDefinitions(), ...(apps?.definitions ?? [])];
        const ended = await this.deps.ai.runBrickTask({
            botId: run.brickId,
            providerId: brick.providerId,
            system: taskPrompt(run, { name: brick.name, instructions: brick.instructions }, (this.deps.now ?? (() => new Date()))(), { apps: !!apps }),
            user: 'Do this check now, then end it with finish_check.',
            tools,
            maxSteps: TASK_MAX_STEPS,
            permit,
            runTool,
            final: FINISH_CHECK_TOOL,
            usage: { runId: run.runId, attempt: run.attempt, userId: run.userId },
        });
        switch (ended.ended) {
            case 'final': {
                if (!result) return { kind: 'failed', error: NO_FINISH_REASON };
                // A card waits for the person: it is the message, so a watch or goal does not say the same thing again in chat.
                // A briefing is always delivered, so it keeps its own message.
                const held = result as TaskResult;
                if (apps?.waiting() && held.kind !== 'cannot' && run.kind !== 'schedule') return { kind: 'result', result: { kind: 'nothing_new', progress: held.progress } };
                return { kind: 'result', result: decideCheck(run, held, reads, finish, apps?.waiting() ?? false) };
            }
            case 'not_permitted':
                return { kind: 'stopped' };
            case 'failed':
                return refusedOrUnsure(ended);
            case 'resting':
                // Its key is resting: says nothing about the task, so it is tried again when its lease is over
                return { kind: 'unsure' };
            default:
                return { kind: 'failed', error: NO_FINISH_REASON };
        }
    }

    /** A night over the owner's own chat: what was said since the last one, one model, one tool, nothing sent. */
    private async night(run: DueRun, permit: () => Promise<boolean>, brickName: string, providerId: string): Promise<TaskOutcome> {
        let lines: NightLine[] | null;
        try {
            lines = (await this.deps.ownChat?.(run.brickId, run.userId)) ?? null;
        } catch {
            lines = null;
        }
        if (!lines) return { kind: 'unsure' };
        const since = run.since ? Date.parse(run.since) : NaN;
        const fresh = Number.isNaN(since) ? lines : lines.filter((line) => line.at > since);
        // Nothing they said since the last night: no model is asked and nothing is counted
        if (!fresh.some((line) => line.sender === 'person')) return { kind: 'notes', notes: [] };
        let notes: NightNote[] | null = null;
        const ended = await this.deps.ai.runBrickTask({
            botId: run.brickId,
            providerId,
            system: nightPrompt(brickName),
            user: `The chat since last time:\n${nightChat(fresh)}`,
            tools: nightToolDefinitions(),
            maxSteps: NIGHT_MAX_STEPS,
            permit,
            runTool: (name, args) => {
                if (name !== LEAVE_NOTES_TOOL) return Promise.resolve(JSON.stringify({ error: 'That is not something a night can do.' }));
                const read = readNightNotes(args);
                if ('error' in read) return Promise.resolve(JSON.stringify({ error: read.error }));
                notes = read.notes;
                return Promise.resolve(JSON.stringify({ ok: true }));
            },
            final: LEAVE_NOTES_TOOL,
            usage: { runId: run.runId, attempt: run.attempt, userId: run.userId },
        });
        if (ended.ended === 'final' && notes) return { kind: 'notes', notes };
        if (ended.ended === 'not_permitted') return { kind: 'stopped' };
        if (ended.ended === 'resting') return { kind: 'unsure' };
        if (ended.ended === 'failed') return refusedOrUnsure(ended);
        return { kind: 'failed', error: NO_FINISH_REASON };
    }
}
