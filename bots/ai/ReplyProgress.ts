/**
 * What the chat says while a reply is being made (#2346): "Thinking…" once the model has thought for a few seconds,
 * "Working…" when nothing at all has come for longer, and how far a file written in parts has got. The same for a
 * direct message and a bubble; the caller sends the line each time `show` is called.
 */
import { ReplySteps } from './ToolSteps';
import type { DraftBuild } from './types';

export const THINKING_SHOWN_AFTER_MS = 3000;
export const WORKING_SHOWN_AFTER_MS = 10_000;

export class ReplyProgress {
    /** The reply's line, once there is something to say. */
    steps: ReplySteps | undefined;
    private readonly began = Date.now();
    private thinkingSince: number | undefined;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private closed = false;

    constructor(private readonly show: () => void) {
        this.arm(WORKING_SHOWN_AFTER_MS, 'working', this.began);
    }

    line(): ReplySteps {
        return (this.steps ??= new ReplySteps(this.began));
    }

    /** The model says it is thinking. A line that is already up says so at once; otherwise after a moment, so a quick thought shows nothing. */
    thinking(): void {
        if (this.closed || this.thinkingSince !== undefined) return;
        this.disarm();
        const since = (this.thinkingSince = Date.now());
        if (this.steps) {
            this.steps.wait('thinking', since);
            this.show();
        } else this.arm(THINKING_SHOWN_AFTER_MS, 'thinking', since);
    }

    /** Words, a call or a part came: the wait is over. True when the line showed one, so the caller sends it again. */
    moved(): boolean {
        this.disarm();
        this.thinkingSince = undefined;
        return this.steps?.proceed() === true;
    }

    build(build: DraftBuild): void {
        this.moved();
        // Nothing to say about a saved file on a line that never showed it
        if (build.state === 'done' && !this.steps) return;
        this.line().building(build);
        this.show();
    }

    /** No more timers: the reply is over, however it ended. */
    close(): void {
        this.closed = true;
        this.disarm();
    }

    private arm(after: number, what: 'thinking' | 'working', since: number): void {
        this.timer = setTimeout(() => {
            this.timer = undefined;
            if (this.closed) return;
            this.line().wait(what, since);
            this.show();
        }, after);
        this.timer.unref?.();
    }

    private disarm(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
    }
}
