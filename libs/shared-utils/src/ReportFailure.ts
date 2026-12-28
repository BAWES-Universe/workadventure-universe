/**
 * Our own failures that would otherwise reach only a server's log, sent to Sentry with a fixed set of fields.
 *
 * Call it beside the log line: `reportFailure("back/SocketManager", "An error occurred while joining", e)`. `area` and `step` are words
 * written in the code, never data. From the error only its code (or class) and the places in our code it passed through are taken: never
 * its message, which can quote what a person typed or a key. A service says at start where reports go (`setFailureSender`) and passes
 * every event through `keepAllowlisted`, which drops what Sentry would attach around one (console lines among it).
 */

/** One report for a place and code in this long; what was held back in between is counted on the next one. */
const EVERY_MS = 10 * 60_000;
const MOST_KEPT = 1_000;
const seen = new Map<string, { at: number; held: number }>();

/**
 * A system, library, database or our own code word, told by its shape alone: an address or a sentence fits none of them. One lowercase
 * word could be something a person typed, so it has to be one of ours.
 */
const CODE =
    /^(?=.{1,40}$)(?:[A-Z]+(?:_[A-Z]+)*|(?:UND_)?ERR_[A-Z0-9_]+|P\d{4}|\d{2}[0-9A-Z]{3}|\d[A-Z][0-9A-Z]{3}|XX\d{3}|F0\d{3}|HV\d{3}|E2BIG|[a-z]+(?:_[a-z]+)+|allowed|blocked|busy|changed|clash|failed|fenced|forbidden|gone|internal|limit|off|past|paused|refused|secret|size|stale|superseded|timeout|unavailable|unreachable)$/;
// A class name may hold one short number, as Agent37Unreached does
const CLASS_NAME = /^(?=.{1,40}$)[A-Z][A-Za-z]*\d{0,3}[A-Za-z]*$/;

export interface FailureContext {
    level: "error";
    fingerprint: string[];
    tags: { area: string; step: string; code: string; report: "allowlisted" };
    extra: { heldSinceLast: number };
}

let send: ((error: Error, context: FailureContext) => void) | undefined;

export const setFailureSender = (sender: (error: Error, context: FailureContext) => void): void => {
    send = sender;
};

export function failureCode(error: unknown): string {
    if (!error || typeof error !== "object") return "no_error_object";
    const { code, status, name, response } = error as {
        code?: unknown;
        status?: unknown;
        name?: unknown;
        response?: { status?: unknown };
    };
    const answered = [status, response?.status].find(
        (value): value is number => typeof value === "number" && Number.isInteger(value) && value >= 100 && value < 600
    );
    // Axios names every refused answer the same: the status says more
    const vague = answered !== undefined && (code === "ERR_BAD_REQUEST" || code === "ERR_BAD_RESPONSE");
    if (typeof code === "string" && CODE.test(code) && !vague) return code;
    // gRPC gives its status as a number
    if (typeof code === "number" && Number.isInteger(code)) return `code_${code}`;
    if (answered !== undefined) return `http_${answered}`;
    return typeof name === "string" && CLASS_NAME.test(name) ? name : "unnamed";
}

/** Where our code is checked out, read from this file's own frame: a path from anywhere else is not one of ours. */
const ROOT = /(?:file:\/\/)?(\/[^\s():]*?\/)libs\/shared-utils\//.exec(new Error().stack ?? "")?.[1] ?? "/usr/src/";

/** A line of a stack that names a source file by its full path. Only the place is taken. */
const FRAME = /^\s+at (?:async )?(?:.*? \()?((?:file:\/\/)?\/[\w.\-/[\]()%]+\.[cm]?[jt]sx?:\d+:\d+)\)?$/;

/**
 * The places in our code a stack passed through. They are taken only from what follows the whole message, and only when a frame comes
 * straight after it. A message changed after the stack was read can still leave a line shaped like a frame behind, so a place is all that
 * is kept: a full path with no room for a sentence or an address, never the name written before it, and never a dependency's file.
 */
function framesOf(error: unknown): string[] {
    if (!(error instanceof Error) || typeof error.stack !== "string") return [];
    const { stack, message } = error;
    let rest = stack.slice(Math.max(stack.indexOf("\n"), 0));
    if (message) {
        const head = /^[^\n:]{0,120}: /.exec(stack)?.[0];
        if (!head || !stack.startsWith(message, head.length)) return [];
        rest = stack.slice(head.length + message.length);
    }
    if (!/^\n\s+at /.test(rest)) return [];
    return rest.split("\n").flatMap((line) => {
        const place = FRAME.exec(line)?.[1];
        const ours = place?.replace(/^file:\/\//, "").startsWith(ROOT);
        return ours && !place?.includes("/node_modules/") ? [`    at ${place}`] : [];
    });
}

export function reportFailure(area: string, step: string, error?: unknown): void {
    try {
        if (!send) return;
        // A sign-in that was turned away is not our failure. A web address we refuse to call is not one of those
        if (error instanceof Error && /^(Unauthorized|Forbidden)\b(?! Resource URL)/.test(error.message)) return;
        const code = failureCode(error);
        const key = `${area}|${step}|${code}`;
        const now = Date.now();
        const last = seen.get(key);
        if (last && now - last.at < EVERY_MS) {
            last.held += 1;
            return;
        }
        if (seen.size >= MOST_KEPT) seen.clear();
        seen.set(key, { at: now, held: 0 });
        const safe = new Error(`${area}: ${step} (${code})`);
        safe.name = "OurFailure";
        const frames = framesOf(error);
        if (frames.length) safe.stack = [`${safe.name}: ${safe.message}`, ...frames].join("\n");
        send(safe, {
            level: "error",
            fingerprint: ["our-failure", area, step, code],
            tags: { area, step, code, report: "allowlisted" },
            extra: { heldSinceLast: last?.held ?? 0 },
        });
    } catch {
        // Telling Sentry never makes a failure worse
    }
}

/** What such a report may leave with. Whatever else the SDK or a request put on it (its address, who asked, their room) is removed. */
const KEPT = new Set([
    "event_id",
    "timestamp",
    "platform",
    "level",
    "message",
    "exception",
    "fingerprint",
    "tags",
    "extra",
    "contexts",
    "sdk",
    "release",
    "environment",
    "dist",
    "debug_meta",
]);
const KEPT_TAGS = ["area", "step", "code", "report"];

interface SentEvent {
    tags?: Record<string, unknown>;
    extra?: Record<string, unknown>;
    contexts?: Record<string, unknown>;
    exception?: { values?: { stacktrace?: { frames?: { vars?: unknown }[] } }[] };
}

/** For Sentry's beforeSend: a report made here leaves with its own fields and nothing the SDK collected around it. */
export function keepAllowlisted<E extends object>(event: E): E {
    const sent = event as SentEvent;
    const tags = sent.tags;
    if (tags?.report !== "allowlisted") return event;
    for (const key of Object.keys(sent)) if (!KEPT.has(key)) delete (sent as Record<string, unknown>)[key];
    sent.tags = Object.fromEntries(KEPT_TAGS.filter((key) => tags[key] !== undefined).map((key) => [key, tags[key]]));
    sent.extra = { heldSinceLast: sent.extra?.heldSinceLast ?? 0 };
    // No trace ids: they would tie the report to a recorded request
    const { runtime, os } = sent.contexts ?? {};
    sent.contexts = { ...(runtime ? { runtime } : {}), ...(os ? { os } : {}) };
    for (const value of sent.exception?.values ?? [])
        for (const frame of value.stacktrace?.frames ?? []) delete frame.vars;
    return event;
}
