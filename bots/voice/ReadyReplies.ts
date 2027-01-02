/**
 * Replies that are ready while people are talking. Each waits for a moment of quiet and is then said; a new line that goes
 * to the bot drops it, and so does MAX_WAIT_MS without that moment: it stays in the chat.
 */
export const QUIET_MS = 700;
export const MAX_WAIT_MS = 20_000;
const LOOK_MS = 100;

export interface ReadyHost {
    /** How long it has been since anyone was heard: 0 while someone is speaking, or a line is still being judged. */
    quietMs(spaceName: string): number;
    /** Whether a line went to the bot after this time. */
    sentSince(spaceName: string, at: number): boolean;
    /** This reply will not be said. */
    drop(spaceName: string, responseId: string): void;
    now(): number;
}

interface Ready {
    spaceName: string;
    /** Goes on with the reply, through the same checks as one that did not wait. */
    go: () => void;
    at: number;
    timer?: ReturnType<typeof setTimeout>;
}

export class ReadyReplies {
    private readonly waiting = new Map<string, Ready>();
    /** When each reply first had to wait: MAX_WAIT_MS counts from then, however often it waits again. */
    private readonly since = new Map<string, number>();
    /** Told to go ahead: it waits no more. */
    private readonly forced = new Set<string>();

    constructor(private readonly host: ReadyHost) {}

    /** True: the reply has to wait (or was dropped for waiting too long), and `go` is called when it may be said. */
    hold(spaceName: string, responseId: string, at: number, go: () => void): boolean {
        if (this.forced.has(responseId) || this.host.quietMs(spaceName) >= QUIET_MS) return false;
        const now = this.host.now();
        const since = this.since.get(responseId) ?? now;
        this.since.set(responseId, since);
        if (now - since >= MAX_WAIT_MS) {
            this.end(responseId);
            this.host.drop(spaceName, responseId);
            return true;
        }
        const ready: Ready = { spaceName, go, at };
        this.waiting.set(responseId, ready);
        this.look(responseId, ready);
        return true;
    }

    has(responseId: string): boolean {
        return this.waiting.has(responseId);
    }

    holds(spaceName: string): boolean {
        return [...this.waiting.values()].some((ready) => ready.spaceName === spaceName);
    }

    /** "Go ahead": what waits here is said at once. False when nothing waits. */
    goAhead(spaceName: string): boolean {
        let any = false;
        for (const [responseId, ready] of [...this.waiting]) {
            if (ready.spaceName !== spaceName) continue;
            any = true;
            this.stop(responseId);
            this.forced.add(responseId);
            ready.go();
        }
        return any;
    }

    /** Drops what waits in this space (every space: undefined), or only the replies `of` picks. */
    drop(spaceName: string | undefined, of: (responseId: string) => boolean = () => true): void {
        for (const [responseId, ready] of [...this.waiting]) {
            if ((spaceName !== undefined && ready.spaceName !== spaceName) || !of(responseId)) continue;
            this.end(responseId);
            this.host.drop(ready.spaceName, responseId);
        }
    }

    /** A reply was said, or will not be: nothing more is kept about it. */
    end(responseId: string): void {
        this.stop(responseId);
        this.since.delete(responseId);
        this.forced.delete(responseId);
    }

    private stop(responseId: string): void {
        clearTimeout(this.waiting.get(responseId)?.timer);
        this.waiting.delete(responseId);
    }

    private look(responseId: string, ready: Ready): void {
        ready.timer = setTimeout(() => {
            if (this.waiting.get(responseId) !== ready) return;
            const { spaceName, at, go } = ready;
            if (this.host.sentSince(spaceName, at) || this.host.now() - this.since.get(responseId)! >= MAX_WAIT_MS) {
                this.end(responseId);
                this.host.drop(spaceName, responseId);
            } else if (this.host.quietMs(spaceName) >= QUIET_MS) {
                this.stop(responseId);
                go();
            } else this.look(responseId, ready);
        }, LOOK_MS);
        ready.timer.unref?.();
    }
}
