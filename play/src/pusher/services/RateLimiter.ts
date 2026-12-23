/**
 * At most `limit` requests per key (a person, an address, a link) in any `windowMs`. It counts per window and weighs
 * the previous window by how much of it still falls in the last `windowMs`, so a burst across a window boundary is
 * still capped, and memory holds only the keys that asked in the last two windows.
 */
export class PerUserRateLimiter {
    private previous = new Map<string, number>();
    private current = new Map<string, number>();
    private windowStart: number;

    constructor(
        private readonly limit: number,
        private readonly windowMs: number,
        private readonly now: () => number = Date.now
    ) {
        this.windowStart = now();
    }

    /** Counts a request; false when the key is over its limit (it is then not counted). */
    take(user: string): boolean {
        const now = this.now();
        const windowsPassed = Math.floor((now - this.windowStart) / this.windowMs);
        if (windowsPassed > 0) {
            this.previous = windowsPassed === 1 ? this.current : new Map();
            this.current = new Map();
            this.windowStart += windowsPassed * this.windowMs;
        }
        const previousWeight = 1 - (now - this.windowStart) / this.windowMs;
        const count = this.current.get(user) ?? 0;
        if ((this.previous.get(user) ?? 0) * previousWeight + count >= this.limit) return false;
        this.current.set(user, count + 1);
        return true;
    }
}
