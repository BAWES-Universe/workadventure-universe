/**
 * A person's own AI key whose replies keep failing, told to us once (8 Dec: seven refused replies in 14 minutes on two keys, and the only signal was the
 * person's own report). Orbit marks a key Down only for some failures (a refusal like a 400 never counts), so nothing else notices a key that refuses
 * every message. This keeps, per key, how many replies in a row ended failing; one that works clears the run. In memory only: a restart starts again,
 * and it holds the key's id (never the key), a count and a status.
 */

/** Replies in a row that must fail before we are told. */
export const KEY_FAILURES_BEFORE_ALERT = 3;
/** After the first alert, told again every this many failures, so one key that stays broken is a growing count and not a flood. */
export const KEY_FAILURES_REPEAT_EVERY = 20;
/** Keys kept at once; the oldest is forgotten first. */
const MAX_KEYS = 500;

export interface KeyFailureRun {
    /** Replies in a row that failed on this key. */
    count: number;
    /** What the provider answered the latest one with, when it said. */
    status?: number;
}

export class KeyFailureRuns {
    private readonly runs = new Map<string, KeyFailureRun>();

    /**
     * Notes how one reply on a key ended. Returns the run when it is time to tell us (the third failure in a row, then every 20th), else undefined.
     */
    note(keyId: string, outcome: { failed: boolean; status?: number }): KeyFailureRun | undefined {
        if (!keyId) return undefined;
        if (!outcome.failed) {
            this.runs.delete(keyId);
            return undefined;
        }
        const run: KeyFailureRun = { count: (this.runs.get(keyId)?.count ?? 0) + 1, ...(outcome.status !== undefined ? { status: outcome.status } : {}) };
        // Moved to the end so the oldest key is the one forgotten
        this.runs.delete(keyId);
        this.runs.set(keyId, run);
        if (this.runs.size > MAX_KEYS) this.runs.delete(this.runs.keys().next().value as string);
        const tell = run.count === KEY_FAILURES_BEFORE_ALERT || (run.count > KEY_FAILURES_BEFORE_ALERT && run.count % KEY_FAILURES_REPEAT_EVERY === 0);
        return tell ? run : undefined;
    }
}
