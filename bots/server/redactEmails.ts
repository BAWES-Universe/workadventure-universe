/**
 * No email address in the bot server's log lines (and so none in Sentry Logs, which are made from them). A player is
 * never known by their email here (utils/playerId.ts); this covers what still quotes one: an account named by it in
 * Orbit, or an address in an error another server sent back.
 */
import { format, inspect } from "util";

const REDACTED = "[email]";

/** An address needs a domain ending in letters, so `package@1.2.3` and chat ids are left alone. Bounded, so a long line costs no more than its length. */
const EMAIL = /[\p{L}\p{N}._+%-]{1,64}(?:@|%40)[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){0,8}\.\p{L}{2,24}/gu;

export function withoutEmails(value: unknown): unknown {
    if (typeof value === "string") return value.replace(EMAIL, REDACTED);
    if (typeof value !== "object" || value === null) return value;
    // An object or an error is left as it is unless what would be printed of it holds an address. Printed to the depth
    // console itself stops at, so cleaning a line never writes out fields it would have left out
    const printed = inspect(value);
    const clean = printed.replace(EMAIL, REDACTED);
    if (clean === printed) return value;
    return value instanceof Error ? errorWithoutEmails(value) : clean;
}

/** An error stays an error: what reports it still finds where it was thrown (withProviderFrames). */
function errorWithoutEmails(error: Error): Error {
    const copy = new Error(error.message.replace(EMAIL, REDACTED));
    copy.name = error.name;
    if (error.stack !== undefined) copy.stack = error.stack.replace(EMAIL, REDACTED);
    for (const [key, value] of Object.entries(error)) Object.assign(copy, { [key]: withoutEmails(value) });
    const { cause } = error as { cause?: unknown };
    if (cause !== undefined) Object.assign(copy, { cause: withoutEmails(cause) });
    return copy;
}

/**
 * A copy with no address in any string, however deep, for what is sent as it is rather than printed (a log's values, an
 * error report). Nothing handed in is changed: it may be what the server is still using.
 */
export function withoutEmailsDeep<T>(value: T, seen = new Map<object, unknown>()): T {
    if (typeof value === "string") return value.replace(EMAIL, REDACTED) as T;
    if (typeof value !== "object" || value === null) return value;
    const plain =
        Array.isArray(value) ||
        Object.getPrototypeOf(value) === Object.prototype ||
        Object.getPrototypeOf(value) === null;
    if (!plain) return value;
    const done = seen.get(value);
    if (done) return done as T;
    const copy = (Array.isArray(value) ? [] : {}) as Record<string, unknown>;
    seen.set(value, copy);
    for (const [key, inner] of Object.entries(value)) copy[key] = withoutEmailsDeep(inner, seen);
    return copy as T;
}

const LEVELS = ["log", "info", "warn", "error", "debug"] as const;

/** Call after Sentry has started, so it is handed the clean line too. */
export function installEmailRedaction(target: Console = console): void {
    for (const level of LEVELS) {
        const write = target[level].bind(target);
        target[level] = (...args: unknown[]) => {
            // A line with a format mark is made first and then cleaned: `%s` writes an object out less deeply than the
            // check above looks (cleaning the object on its own would print what the line leaves out), `%j` and `%o` more
            if (typeof args[0] === "string" && /%[sdifjoOc]/.test(args[0])) write(withoutEmails(format(...args)));
            else write(...args.map(withoutEmails));
        };
    }
}
