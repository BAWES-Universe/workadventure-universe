// Event kinds and counts, and nothing else: never a message, name, code, secret, link, token, key or address.

export type Event =
    | "connected"
    | "closed"
    | "challenged"
    | "pairing_started"
    | "linked"
    | "signed_in"
    | "unlinked"
    | "refused"
    | "over"
    | "bye"
    | "outdated"
    | "busy"
    | "bricks_changed"
    | "rejected_message"
    | "over_limit"
    | "timed_out"
    | "replaced"
    | "turn_started"
    | "turn_refused"
    | "turn_sent"
    | "turn_answered"
    | "turn_failed"
    | "turn_stopped"
    | "failed";

export class Counts {
    private readonly counts = new Map<Event, number>();
    private changed = false;

    add(event: Event): void {
        this.counts.set(event, (this.counts.get(event) ?? 0) + 1);
        this.changed = true;
    }

    get(event: Event): number {
        return this.counts.get(event) ?? 0;
    }

    /** One line with every count, when anything happened since the last one. */
    report(write: (line: string) => void): void {
        if (!this.changed) return;
        this.changed = false;
        write(`[device-gateway] ${[...this.counts].map(([event, count]) => `${event}=${count}`).join(" ")}`);
    }
}
