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

/** Room for one more: windows that are over go, then the oldest. The rest keep their window and their count. */
function makeRoom(now: number): void {
    for (const [key, { at }] of seen) {
        if (seen.size < MOST_KEPT && now - at < EVERY_MS) break;
        seen.delete(key);
    }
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
        // Re-entered at the end, so the list stays in the order the windows opened
        seen.delete(key);
        if (seen.size >= MOST_KEPT) makeRoom(now);
        seen.set(key, { at: now, held: 0 });
        const safe = new Error(`${area}: ${step} (${code})`);
        safe.name = "OurFailure";
        // Only the accepted frames. With none, no stack: the one this line would have made names dependency files too
        safe.stack = [`${safe.name}: ${safe.message}`, ...framesOf(error)].join("\n");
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

/**
 * What such a report leaves with: a new event built field by field from the list below. Nothing the SDK, a request or a scope put on the
 * one handed in is carried over, at any depth, so a field a later SDK adds is left out too. The SDK adds its own name afterwards.
 */
type Fields = Record<string, unknown>;

const record = (value: unknown): Fields => (value && typeof value === "object" ? (value as Fields) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const only = (entries: Fields): Fields =>
    Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));
const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const count = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
// An address of a source file without whatever was asked with it
const file = (value: unknown): string | undefined => text(value)?.split(/[?#]/)[0];

/** A runtime or a system: its name and version, when they are short words. */
function named(value: unknown): Fields | undefined {
    const word = (part: unknown) => (typeof part === "string" && /^[\w .+()-]{1,60}$/.test(part) ? part : undefined);
    const kept = only({ name: word(record(value).name), version: word(record(value).version) });
    return Object.keys(kept).length ? kept : undefined;
}

/** For Sentry's beforeSend: a report made here is rebuilt from its allowed fields; any other event is left as it is. */
export function keepAllowlisted<E extends object>(event: E): E {
    const sent = event as Fields;
    const tags = record(sent.tags);
    if (tags.report !== "allowlisted") return event;
    const area = text(tags.area) ?? "unknown";
    const step = text(tags.step) ?? "unknown";
    const code = text(tags.code) ?? "unknown";
    const thrown = record(list(record(sent.exception).values).pop());
    const frames = list(record(thrown.stacktrace).frames).map((value) => {
        const frame = record(value);
        return only({
            filename: file(frame.filename),
            abs_path: file(frame.abs_path),
            lineno: count(frame.lineno),
            colno: count(frame.colno),
            in_app: typeof frame.in_app === "boolean" ? frame.in_app : undefined,
        });
    });
    // What ties a built file to its source map
    const images = list(record(sent.debug_meta).images)
        .map(record)
        .filter((image) => image.type === "sourcemap")
        .map((image) => only({ type: "sourcemap", code_file: file(image.code_file), debug_id: text(image.debug_id) }));
    const contexts = record(sent.contexts);
    return only({
        event_id: text(sent.event_id),
        timestamp: typeof sent.timestamp === "number" ? sent.timestamp : undefined,
        platform: text(sent.platform),
        level: "error",
        release: text(sent.release),
        environment: text(sent.environment),
        dist: text(sent.dist),
        fingerprint: ["our-failure", area, step, code],
        tags: { area, step, code, report: "allowlisted" },
        extra: { heldSinceLast: count(record(sent.extra).heldSinceLast) ?? 0 },
        // No trace ids: they would tie a report to one request, and so to whoever made it
        contexts: only({ runtime: named(contexts.runtime), os: named(contexts.os) }),
        exception: {
            values: [
                only({
                    type: "OurFailure",
                    value: `${area}: ${step} (${code})`,
                    mechanism: { type: "generic", handled: true },
                    stacktrace: frames.length ? { frames } : undefined,
                }),
            ],
        },
        debug_meta: images.length ? { images } : undefined,
    }) as unknown as E;
}
