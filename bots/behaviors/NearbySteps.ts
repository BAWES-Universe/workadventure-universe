/**
 * The steps line of a nearby-chat reply (#1545): the same one line a direct message shows while the bot uses its tools,
 * instead of a "🔍 tool_name..." bubble per call. It wraps the reply's stream, keeps the steps, and sends the line as a
 * stream message of its own that each change replaces. The plain text is the body, so a game that doesn't know the
 * line still reads it.
 */
import type { AIStreamChunk } from '../ai/types';
import { ReplySteps, type StepsField } from '../ai/ToolSteps';
import { ReplyProgress } from '../ai/ReplyProgress';

export interface NearbyStepsLine {
    /** Whether this bot shows its tool calls, its own "Show tool calls" switch (#742). Asked once per reply. */
    shouldShow: () => Promise<boolean>;
    /** Send the line: its own response id, the plain text, whether it is final, and the field the game draws. */
    send: (responseId: string, text: string, isFinal: boolean, field: StepsField) => void;
    /** A fresh response id for the line. */
    newResponseId: () => string;
    /** The reply was cut off, e.g. the person walked away or spoke again. */
    aborted?: () => boolean;
    /** The player who asked: only they are offered Stop (#2346). */
    askedBy?: number;
    /** The reply being made, which Stop names. */
    replyId?: string;
    /** The reply was cut off with App actions already gone: the ones done, and the ones that may have. */
    gone?: (out: { done: string[]; maybe: string[] }) => void;
    /** The caller's record of what ran, for one that tells what left itself (a direct message's second try). */
    ran?: ReplySteps;
}

export async function* withNearbySteps(stream: AsyncIterable<AIStreamChunk>, line: NearbyStepsLine): AsyncGenerator<AIStreamChunk> {
    let shown: boolean | undefined;
    let responseId: string | undefined;
    // The answer came: the stream ran out, or gave its last chunk. A reply that stops before that didn't finish.
    let answered = false;
    const show = () => {
        // A reply cut off while something was being read shows nothing new
        if (!progress.steps || (line.aborted?.() && progress.steps.field().state === 'working')) return;
        responseId ??= line.newResponseId();
        const field = { ...progress.steps.field(), ...(line.askedBy !== undefined ? { askedBy: line.askedBy } : {}), ...(line.replyId ? { replyId: line.replyId } : {}) };
        line.send(responseId, progress.steps.text(), field.state !== 'working', field);
    };
    // What the line says while no call runs: thinking, or how far a file written in parts has got (#2346)
    const progress = new ReplyProgress(show);
    // What ran, kept whether or not the line is shown
    const ran = line.ran ?? new ReplySteps();
    try {
        for await (const chunk of stream) {
            if (chunk.thinking) {
                if (!line.aborted?.()) progress.thinking();
                continue;
            }
            if (chunk.build) {
                if (!line.aborted?.()) progress.build(chunk.build);
                continue;
            }
            if (chunk.toolSteps?.length) {
                ran.start(chunk.toolSteps);
                shown ??= await line.shouldShow();
                const waited = progress.moved();
                // A reply cut off while the switch was read shows nothing
                if (shown && !line.aborted?.()) progress.line().start(chunk.toolSteps);
                if (shown || waited) show();
                // Calls that only began: the reply's bubbles wait for the reset that comes with their arguments
                if (!chunk.reset) continue;
            }
            if (chunk.toolStepResults) {
                ran.finish(chunk.toolStepResults);
                if (progress.steps?.finish(chunk.toolStepResults)) show();
                // Only the line needs it: the reply goes on without it
                continue;
            }
            if (chunk.content && progress.moved()) show();
            // A provider that failed part-way ends with an error on its last chunk: that is no answer
            if (chunk.done && !chunk.metadata?.error) answered = true;
            yield chunk;
        }
        answered = true;
    } finally {
        // Also runs when the reply's loop stops early: after its last chunk, when it was cut off, or when it failed
        progress.close();
        if (line.aborted?.() && !line.ran) {
            const out = ran.wentOut();
            if (out.done.length || out.maybe.length) line.gone?.(out);
        }
        if (progress.steps) {
            if (line.aborted?.()) progress.steps.stop(Date.now(), true);
            else if (!answered) progress.steps.stop();
            else progress.steps.end();
            show();
        }
    }
}
