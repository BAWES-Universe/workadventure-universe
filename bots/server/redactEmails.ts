/**
 * No email address in the bot server's log lines (and so none in Sentry Logs, which are made from them). A player is
 * never known by their email here (utils/playerId.ts); this covers what still quotes one: an account named by it in
 * Orbit, or an address in an error another server sent back.
 */
import { inspect } from "util";

const REDACTED = "[email]";

/** An address needs a domain ending in letters, so `package@1.2.3` and chat ids are left alone. Bounded, so a long line costs no more than its length. */
const EMAIL = /[\w.+%-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/g;

export function withoutEmails(value: unknown): unknown {
    if (typeof value === "string") return value.replace(EMAIL, REDACTED);
    if (typeof value !== "object" || value === null) return value;
    // An object or an error is left as it is unless what would be printed of it holds an address
    const printed = inspect(value, { depth: 4 });
    const clean = printed.replace(EMAIL, REDACTED);
    return clean === printed ? value : clean;
}

const LEVELS = ["log", "info", "warn", "error", "debug"] as const;

/** Call after Sentry has started, so it is handed the clean line too. */
export function installEmailRedaction(target: Console = console): void {
    for (const level of LEVELS) {
        const write = target[level].bind(target);
        target[level] = (...args: unknown[]) => write(...args.map(withoutEmails));
    }
}
