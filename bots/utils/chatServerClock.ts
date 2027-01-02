/**
 * The chat server's clock as this server reads it, for a line of a Brick's whose own time in the chat is not known (`ConversationMessage.chatAt`). A person's message carries
 * the chat server's time, so what it is compared with is timed on the same clock, and never too early: a line timed before it arrived lets a message sent before it pass for an
 * answer to it. A reading is how far this server is ahead PLUS the way here, so one that says ahead may be nothing but a slow transaction: the clock is never set back by it,
 * only forward, for a server that is behind. A reading is taken the moment a transaction reaches this server: an event's `age` was fixed when the chat server sent it.
 */

// One reading for each of the last few transactions, and the least of them: what is over the least is the way here, not the clocks
const behind: number[] = [];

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
    return behind.length ? now - Math.min(0, ...behind) : now;
}
