/**
 * The chat server's clock as this server reads it. A person's message carries the chat server's time, so what it is compared with (when a line of a Brick's reached them) is
 * timed on the same clock. A reading is taken the moment a transaction reaches this server: an event's `age` was fixed when the chat server sent it, so one read after it had
 * waited its turn, or had its files read, would put this server further ahead than it is, and a line stamped too early lets a message sent before it pass for an answer to it.
 */

// The least of the last few readings: what is over the least is the way here, not the clocks
const behind: number[] = [];

export function noteServerTime(originTs: unknown, age: unknown, now = Date.now()): void {
    if (typeof originTs !== 'number' || typeof age !== 'number' || !Number.isFinite(originTs + age) || age < 0) return;
    const reading = now - originTs - age;
    // Clocks minutes apart are no reading to correct by
    if (Math.abs(reading) > 5 * 60_000) return;
    behind.push(reading);
    if (behind.length > 20) behind.shift();
}

export function serverNow(now = Date.now()): number {
    return behind.length ? now - Math.min(...behind) : now;
}
