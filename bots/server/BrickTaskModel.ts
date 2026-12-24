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
import { contradictedBy, decideCheck } from './BrickCheckDecision';
import { keyOf } from './BrickCheckRecords';
import { FINISH_CHECK_TOOL, NO_FINISH_REASON, READ_PAGE_TOOL, TASK_MAX_STEPS, readFinish, taskPrompt, taskToolDefinitions, type TaskResult } from './BrickTaskRun';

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
    now?: () => Date;
}

const KEY_TURNED_DOWN = 'The AI this Brick thinks with would not let it in, so the check could not run';
const ASK_TURNED_DOWN = 'The AI this Brick thinks with turned this check down';
export class ModelTaskRunner implements BrickTaskModel {
    constructor(private readonly deps: TaskModelDeps) {}

    async run(run: DueRun, permit: () => Promise<boolean>): Promise<TaskOutcome> {
        let brick: TaskBrick | null;
        try {
            brick = await this.deps.brick(run.brickId);
        } catch {
            // Could not read the Brick just now: says nothing about the run
            return { kind: 'unsure' };
        }
        if (!brick || brick.deleted) return { kind: 'stopped' };
        if (!brick.providerId) return { kind: 'failed', error: 'This Brick has no AI set up to think with' };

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
        // A goal that says it reached its outcome against a later receipt is shown the receipt once; the state it must then give is kept here
        const disputes = new Map<string, string | undefined>();
        let disputed = false;
        let askedToShow = false;
        const runTool = async (name: string, args: Record<string, unknown>): Promise<string> => {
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
                if (read.result.kind !== 'cannot' && !apps?.waiting() && reads.needsReceiptLookup([...(read.result.records?.raised ?? []), ...(read.result.records?.held ?? [])])) {
                    return JSON.stringify({ error: 'Look again in that App for a later receipt or reversal for the same reference before reporting a bill. If you cannot check, use cannot.' });
                }
                if (read.result.kind === 'reached' && !apps?.waiting()) {
                    const cited = [...(read.result.records?.raised ?? []), ...(read.result.records?.held ?? [])];
                    const seen = reads.verify(cited);
                    const later = seen.filter((one) => contradictedBy(one) && !disputes.has(keyOf(one.actual)));
                    if (later.length) {
                        for (const one of later) disputes.set(keyOf(one.actual), one.actual.state);
                        return JSON.stringify({ error: `A later receipt says otherwise: ${later.map((one) => `${one.actual.ref} is now ${one.actual.state}`).join(', ')}. If the outcome is not reached after all, do not use reached. If it still is, keep each of these listed with its latest state.` });
                    }
                    if (seen.length < cited.length && !askedToShow) {
                        askedToShow = true;
                        return JSON.stringify({ error: 'A reference you listed is not in anything you read. Look again, or leave it out.' });
                    }
                    disputed = [...disputes].some(([key, state]) => !seen.some((one) => keyOf(one.actual) === key && one.original.state === state));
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
                return { kind: 'result', result: decideCheck(run, held, reads, finish, apps?.waiting() ?? false, disputed) };
            }
            case 'not_permitted':
                return { kind: 'stopped' };
            case 'failed': {
                // A provider that said no for good (the key was turned down, the ask was refused) will say it again: the person is told, not
                // charged with a try on every lease. A blip, a busy provider or no status at all says nothing about the task.
                const status = ended.status ?? 0;
                if (status === 401 || status === 403) return { kind: 'failed', error: KEY_TURNED_DOWN };
                if (status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status)) return { kind: 'failed', error: ASK_TURNED_DOWN };
                // A stream can say "this model cannot use tools" inside HTTP 200 (Responses). That is as final as the same refusal from a Chat 400: the model
                // will refuse the next lease too. Any other stream failure, with no status, still says nothing about the task.
                if (ended.refusal?.split(';')[0] === NO_TOOLS_REFUSAL) return { kind: 'failed', error: ASK_TURNED_DOWN };
                return { kind: 'unsure' };
            }
            case 'resting':
                // Its key is resting: says nothing about the task, so it is tried again when its lease is over
                return { kind: 'unsure' };
            default:
                return { kind: 'failed', error: NO_FINISH_REASON };
        }
    }

}
