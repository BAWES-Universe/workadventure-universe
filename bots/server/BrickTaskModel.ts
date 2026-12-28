/**
 * Runs a watch, a briefing or a goal on a model (game #2002): the part between the runner and the AI service. It builds what the model is
 * told, gives it the two tools a check has (read a web page, and end the check), and reads what it ended with. A run is a system job: it
 * never touches the person's chat or memory, and each model call is its own usage row under the run's id.
 */
import { domainToUnicode } from 'node:url';
import type { AIService } from '../ai/AIService';
import type { BrickTaskModel, DueRun, TaskOutcome } from './BrickRunner';
import { DRAFT_KEPT, type TaskApps, type TaskAppsSession } from './BrickTaskApps';
import { cutWithNote } from './BrickAppAnswer';
import { NO_TOOLS_REFUSAL } from '../ai/replyProblem';
import { CheckReads } from './BrickCheckReads';
import { refOf } from './BrickCheckRecords';
import { decideCheck, INCOMPLETE, namedIn } from './BrickCheckDecision';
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
    now?: () => Date;
}

const KEY_TURNED_DOWN = 'The AI this Brick thinks with would not let it in, so the check could not run';
const ASK_TURNED_DOWN = 'The AI this Brick thinks with turned this check down';
/** Whether an address is on a site the words name ("example.com", or a link to it): the site itself or a part of it. */
export function namedInWords(address: string, words: string): boolean {
    let host: string;
    try {
        host = new URL(address).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
        return false;
    }
    // An email address names a person, not a site
    const spoken = words.toLowerCase().replace(/[\p{L}\p{M}\p{N}._%+-]+@[\p{L}\p{M}\p{N}.-]+/gu, ' ');
    const named = spoken.match(/(?:[\p{L}\p{M}\p{N}-]+\.)+(?:xn--[a-z0-9-]+|[\p{L}\p{M}]{2,})/gu) ?? [];
    // A site in other letters is written one way by people and another in an address
    const hosts = [host, domainToUnicode(host)];
    return named.some((site) => {
        const bare = site.replace(/^www\./, '');
        return hosts.some((one) => one === bare || one.endsWith(`.${bare}`));
    });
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

        // A run that cannot have its Apps just now goes on with the web alone
        let apps: TaskAppsSession | null = null;
        try {
            apps = (await this.deps.apps?.open(run)) ?? null;
        } catch {
            apps = null;
        }
        let result: TaskResult | null = null;
        // Something of this check waits for their OK: a card that holds it, or drafts to be shown when it ends
        const asked = () => !!apps && (apps.waiting() || apps.drafts() > 0);
        const reads = new CheckReads();
        let finish: Record<string, unknown> = {};
        // A run woken by an App reads text a stranger may have written: after that it opens only pages on a site the owner's own words name,
        // so what it read cannot be carried out in an address. The quoted last message may carry such text from the run's first step
        let readApp = !!run.history?.lastMessage;
        let askedShorter = false;
        // Ended on the last step with drafts written: there may be messages it did not reach, so it is looked at again
        let cut = false;
        // `last`: no round comes after this one, so a finish is judged as it is and nothing more is asked of it
        const runTool = async (name: string, args: Record<string, unknown>, last = false): Promise<string> => {
            if (name === READ_PAGE_TOOL) {
                if (run.wake && readApp && !namedInWords(typeof args.url === 'string' ? args.url : '', run.words)) {
                    return reads.add(JSON.stringify({ error: 'After reading an App in this check, only a page on a site named in their words can be opened.' }));
                }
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
                if (read.result.kind !== 'cannot' && !asked() && reads.needsReceiptLookup([...namedIn(read.result, args), ...(read.result.records?.held ?? [])])) {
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
                cut = last && !!apps && apps.drafts() > 0;
                if (cut && result.kind !== 'cannot' && result.records) result = { ...result, records: { ...result.records, complete: false } };
                return JSON.stringify({ ok: true });
            }
            if (apps?.has(name)) {
                readApp = true;
                let source: string | undefined;
                try {
                    const text = await apps.call(name, args, (id) => { source = id; });
                    if (apps.waiting() || text === DRAFT_KEPT) return text;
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
            closeOnLast: () => !!apps && apps.drafts() > 0,
            usage: { runId: run.runId, attempt: run.attempt, userId: run.userId },
        });
        switch (ended.ended) {
            case 'final': {
                if (!result) return { kind: 'failed', error: NO_FINISH_REASON };
                // A card waits for the person: it is the message, so a watch or goal does not say the same thing again in chat.
                // A briefing is always delivered, so it keeps its own message.
                const held = result as TaskResult;
                // Drafts go under the check's own words, once those are said
                const drafts = { ...(apps && apps.drafts() > 0 ? { drafts: (first?: Record<string, unknown>) => apps.showDrafts(first) } : {}), ...(cut ? { more: true as const } : {}) };
                if (apps?.waiting() && held.kind !== 'cannot' && run.kind !== 'schedule') return { kind: 'result', result: { kind: 'nothing_new', progress: held.progress }, ...(run.wake ? { asked: true as const } : {}), ...drafts };
                return { kind: 'result', result: decideCheck(run, held, reads, finish, asked()), ...drafts };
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
                // Out of steps before it finished, with drafts written: many messages can take every step. The drafts are still shown
                // (each card says what it is), never dropped with the run
                if (apps && apps.drafts() > 0) return { kind: 'result', result: { kind: 'nothing_new', progress: {} }, drafts: (first?: Record<string, unknown>) => apps.showDrafts(first) };
                return { kind: 'failed', error: NO_FINISH_REASON };
        }
    }

}
