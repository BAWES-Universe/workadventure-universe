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
import { allRepeats, hasRecords, onlySeen, type CheckRecords } from './BrickCheckRecords';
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
/** How much of what a run's tools gave back is kept to check the ids a check names against (the rest is not looked at). */
const SEEN_MAX = 600_000;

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
        // What this run's tools gave back: an id a check names must be in it, as given
        let seenText = '';
        const seen = (text: string): string => {
            if (seenText.length < SEEN_MAX) seenText += `\n${text.slice(0, SEEN_MAX - seenText.length)}`;
            return text;
        };
        const runTool = async (name: string, args: Record<string, unknown>): Promise<string> => {
            if (name === READ_PAGE_TOOL) {
                const page = await this.deps.readPage(run.brickId, typeof args.url === 'string' ? args.url : '');
                // The room a chat reply has; a page longer than that says it was cut
                return seen(cutWithNote(JSON.stringify(page)));
            }
            if (name === FINISH_CHECK_TOOL) {
                const read = readFinish(args, run.kind);
                if ('error' in read) return JSON.stringify({ error: read.error });
                result = read.result;
                return JSON.stringify({ ok: true });
            }
            if (apps?.has(name)) return seen(await apps.call(name, args));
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
                if (apps?.waiting() && held.kind === 'tell' && run.kind !== 'schedule') return { kind: 'result', result: { kind: 'nothing_new', progress: held.progress } };
                return { kind: 'result', result: this.tellOnce(run, held, seenText) };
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

    /**
     * What a check ended with, read for what it already told its person. The ids it names count only when its own tools gave them back as written.
     * A watch or a goal whose message is only about things already told in that same state says nothing: it is a quiet check, and those things are
     * kept as seen again. A briefing is always delivered, and a thing that changed is not a repeat.
     */
    private tellOnce(run: DueRun, result: TaskResult, seenText: string): TaskResult {
        if (result.kind === 'cannot' || !result.records) return result;
        const records: CheckRecords = { raised: onlySeen(result.records.raised, seenText), held: onlySeen(result.records.held, seenText), complete: result.records.complete };
        // An id that did not come back as written is left out of the records, but the message may be about that very thing: it is never
        // taken for a repeat, so a message is silenced only when every id it named was verified and every one is a repeat.
        const namedAll = records.raised.length === result.records.raised.length;
        if ((run.kind === 'watch' || run.kind === 'goal') && result.kind === 'tell' && namedAll && allRepeats(run.checkpoint ?? null, records.raised)) {
            const quiet: CheckRecords = { raised: [], held: [...records.held, ...records.raised], complete: records.complete };
            return { kind: 'nothing_new', progress: result.progress, ...(hasRecords(quiet) ? { records: quiet } : {}) };
        }
        const { records: _dropped, ...bare } = result;
        return hasRecords(records) ? ({ ...bare, records } as TaskResult) : (bare as TaskResult);
    }

}
