/**
 * No email address in the bot server's log lines (and so none in Sentry Logs, which are made from them). A player is
 * never known by their email here (utils/playerId.ts); this covers what still quotes one: an account named by it in
 * Orbit, or an address in an error another server sent back.
 */
import { format, inspect } from "util";

const REDACTED = "[email]";

/**
 * An address needs a domain ending in letters, so `package@1.2.3` and chat ids are left alone. Its separator, and any
 * character of its domain, may be percent-encoded, more than once (`%40`, `%2540`, `%65`). The part before it may be
 * in quotes, escaped or not. Bounded, and a text reads
 * only one way, so a long line costs no more than its length.
 */
const ESCAPE = "%(?:25){0,4}";
/** The bytes an encoded letter is written with: ASCII letters, and those of a letter beyond ASCII. None of them is "25". */
const LETTER = "(?:4[1-9A-Fa-f]|5[0-9Aa]|6[1-9A-Fa-f]|7[0-9Aa]|[89A-Fa-f][0-9A-Fa-f])";
/** What a letter is written with besides itself: the marks on it (Indic vowels, a decomposed umlaut), and the two joiners. */
const MARKS = "\\p{M}\\u200C\\u200D";
const LABEL = `(?:[\\p{L}\\p{N}${MARKS}-]|${ESCAPE}(?:2[Dd]|3[0-9]|${LETTER})){1,63}`;
const DOT = `(?:\\.|${ESCAPE}2[Ee])`;
/** A local part in quotes, also as a text printed inside another one writes it (`\\"sam\\"`). */
const QUOTED = `(?:"(?:\\\\.|[^"\\\\\\r\\n]){1,64}"|\\\\"[^"\\\\\\r\\n]{1,64}\\\\")`;
const EMAIL = new RegExp(
    `(?:${QUOTED}|[\\p{L}\\p{N}${MARKS}._+%-]{1,64})(?:@|${ESCAPE}40)${LABEL}(?:${DOT}${LABEL}){0,8}${DOT}(?:\\p{L}|${ESCAPE}${LETTER})(?:[\\p{L}${MARKS}]|${ESCAPE}${LETTER}){1,23}`,
    "gu"
);

/** How far down an error's causes and a value are followed: far past any real one, and well short of what the stack can take. */
const DEEPEST = 100;
const TOO_DEEP = "[too deep]";
/** What a copy holds where the value could not be taken: nothing is run to get it, as console runs nothing to print it. */
const GETTER = "[Getter]";
const UNREADABLE = "[unreadable]";

/** An object's own field, without running its getter. */
function field(holder: object, key: string): unknown {
    const found = Object.getOwnPropertyDescriptor(holder, key);
    return found?.get ? GETTER : found?.value;
}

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

/** An error stays an error: what reports it still finds where it was thrown (withProviderFrames). `seen`: one can name itself, or its cause it. */
function errorWithoutEmails(error: Error, seen = new Map<Error, Error>(), depth = 0): Error {
    const done = seen.get(error);
    if (done) return done;
    // Whatever a library put there: this runs inside the console, and must never throw for the line it writes
    const text = (value: unknown) => (typeof value === "string" ? value : inspect(value)).replace(EMAIL, REDACTED);
    const inner = (value: unknown) => {
        if (!(value instanceof Error)) return withoutEmails(withoutEmailsDeep(value));
        return depth < DEEPEST ? errorWithoutEmails(value, seen, depth + 1) : TOO_DEEP;
    };
    // These four are read, as console reads them to print an error; one that throws is left out
    const read = (key: "message" | "name" | "stack" | "cause"): unknown => {
        try {
            return (error as { cause?: unknown })[key as "cause"];
        } catch {
            return UNREADABLE;
        }
    };
    const copy = new Error(text(read("message")));
    seen.set(error, copy);
    copy.name = text(read("name"));
    const stack = read("stack");
    if (stack !== undefined) copy.stack = text(stack);
    const cause = read("cause");
    for (const key of Object.keys(error)) if (!["message", "name", "stack", "cause"].includes(key)) Object.assign(copy, { [key]: inner(field(error, key)) });
    // An AggregateError keeps its errors where Object.keys does not look; console prints them
    const errors = field(error, "errors");
    if (Array.isArray(errors) && !Object.prototype.propertyIsEnumerable.call(error, "errors"))
        Object.defineProperty(copy, "errors", { value: errors.map(inner), writable: true, configurable: true });
    if (cause !== undefined) Object.assign(copy, { cause: inner(cause) });
    return copy;
}

/**
 * A copy with no address in any string, however deep, for what is sent as it is rather than printed (a log's values, an
 * error report). Nothing handed in is changed: it may be what the server is still using.
 */
export function withoutEmailsDeep<T>(value: T, seen = new Map<object, unknown>(), depth = 0): T {
    if (typeof value === "string") return value.replace(EMAIL, REDACTED) as T;
    if (typeof value !== "object" || value === null) return value;
    const plain =
        Array.isArray(value) ||
        Object.getPrototypeOf(value) === Object.prototype ||
        Object.getPrototypeOf(value) === null;
    if (!plain) return value;
    const done = seen.get(value);
    if (done) return done as T;
    // What is further down is left out, never handed on as it was
    if (depth >= DEEPEST) return TOO_DEEP as T;
    const copy = (Array.isArray(value) ? [] : {}) as Record<string, unknown>;
    seen.set(value, copy);
    for (const key of Object.keys(value)) copy[key] = withoutEmailsDeep(field(value, key), seen, depth + 1);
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
            else {
                const clean = args.map(withoutEmails);
                // A first value that became text is data, not a format: a `%j` in it would take the next value, and print
                // all of it, past where the check looked
                if (typeof args[0] !== "string" && typeof clean[0] === "string" && clean.length > 1) write("%s", ...clean);
                else write(...clean);
            }
        };
    }
}
