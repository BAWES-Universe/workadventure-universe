/**
 * The chat server's clock as this server reads it. A person's message carries the chat server's time, so what it is compared with (when a line of a Brick's reached them) is
 * timed on the same clock. A reading is taken the moment a transaction reaches this server: an event's `age` was fixed when the chat server sent it, so one read after it had
 * waited its turn, or had its files read, would put this server further ahead than it is, and a line stamped too early lets a message sent before it pass for an answer to it.
 */

// One reading for each of the last few transactions, and the least of them: what is over the least is the way here, not the clocks
const behind: number[] = [];

/** Timing a line early is the unsafe way, so one slow transaction never does it: the clock is set back only once this many have been read. Set forward at once. */
export const READINGS_TO_TRUST = 5;

/** The events of one transaction, as it arrives. */
export function noteServerTime(events: ReadonlyArray<{ origin_server_ts?: unknown; unsigned?: { age?: unknown } } | null | undefined>, now = Date.now()): void {
    const readings = events.flatMap((event) => {
        const sent = event?.origin_server_ts;
        const age = event?.unsigned?.age;
        if (typeof sent !== 'number' || typeof age !== 'number' || age < 0) return [];
        const reading = now - sent - age;
        // Clocks minutes apart are no reading to correct by (nor is a number that is none)
        return Math.abs(reading) <= 5 * 60_000 ? [reading] : [];
    });
    if (!readings.length) return;
    behind.push(Math.min(...readings));
    if (behind.length > 20) behind.shift();
}

export function serverNow(now = Date.now()): number {
    if (!behind.length) return now;
    const least = Math.min(...behind);
    return least > 0 && behind.length < READINGS_TO_TRUST ? now : now - least;
}
