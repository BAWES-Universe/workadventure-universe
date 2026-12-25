/**
 * Sentry's SDK attaches the request an error or a trace happened in: every header, the cookies, the body and the
 * address with its query string. Those carry sign-in tokens and keys, so they are taken out before anything is sent.
 *
 * A copy of libs/shared-utils/src/Sentry/withoutCredentials.ts: the uploader image does not ship libs/. A test keeps the
 * two the same.
 */
const FILTERED = "[Filtered]";

/** The name of a header, field or query parameter whose value is a credential. */
const SECRET_NAME = /authorization|cookie|password|secret|token|api[-_]?key|sec[-_]websocket[-_](key|protocol)/i;

/** A number is kept under such a name only when it counts tokens (`input_tokens`): a password can be all digits. */
const TOKEN_COUNT = /tokens|token[-_.]?count/i;

/** `token=…` in an address, its query string or its fragment, encoded or not; `code` is the one-time value of a sign-in. */
const SECRET_PARAM =
    /((?:^|[?&;#]|%3F|%26|%23)(?:[\w.-]{0,64}(?:token|secret|password|api[-_]?key)[\w.-]{0,64}|code)(?:=|%3D))(?:(?!%26)[^&#;\s"'])+/gi;

/** A sign-in's `session_uri` is an address of its own: its encoded `&`s belong to it, so it is read on to a plain one. */
const SESSION_PARAM = /((?:^|[?&;#]|%3F|%26|%23)session_uri(?:=|%3D))[^&#\s"']+/gi;

/** `"token":"…"` in a body that is kept as text. */
const SECRET_JSON_FIELD =
    /("[\w.-]{0,64}(?:token|secret|password|api[-_]?key|authorization)[\w.-]{0,64}"\s*:\s*")(?:[^"\\]|\\.)*/gi;

/** The same written another way: `authorization: 'value'`, `token="value"`, or JSON with its quotes escaped. */
const SECRET_QUOTED =
    /((?:authorization|cookie|password|secret|token|api[-_]?key)[\w.-]{0,64}\\{0,3}['"]?\s{0,8}[:=]\s{0,8}\\{0,3}['"])(?:[^'"\\]|\\(?!\\{0,3}['"]))+/gi;

const BEARER = /\b(Bearer\s+)[\w.~+/=-]{8,}/gi;

/** How deep an event is read. What is deeper is not sent, rather than sent unread. */
const MAX_DEPTH = 12;

function cleanText(value: string): string {
    return value
        .replace(SESSION_PARAM, `$1${FILTERED}`)
        .replace(SECRET_PARAM, `$1${FILTERED}`)
        .replace(SECRET_JSON_FIELD, `$1${FILTERED}`)
        .replace(SECRET_QUOTED, `$1${FILTERED}`)
        .replace(BEARER, `$1${FILTERED}`);
}

/**
 * A cleaned copy, read the way it is written out as JSON. Nothing handed in is changed: the SDK holds the very objects
 * the server is still using, such as a request's parsed body.
 */
function clean(value: unknown, depth: number, seen: Map<object, unknown>): unknown {
    if (typeof value === "string" || value instanceof String) return cleanText(String(value));
    if (typeof value !== "object" || value === null) return value;
    const done = seen.get(value);
    if (done !== undefined) return done;
    if (depth > MAX_DEPTH) return "[too deep to read]";
    const written = (value as { toJSON?: () => unknown }).toJSON;
    if (typeof written === "function") {
        let json: unknown;
        try {
            json = written.call(value);
        } catch {
            // One value that cannot be written out does not lose the rest of the report
            return "[could not be read]";
        }
        // One that hands back itself is read property by property below, as it would be written out
        if (json !== value) return clean(json, depth + 1, seen);
    }
    const copy = (Array.isArray(value) ? [] : {}) as Record<string, unknown>;
    seen.set(value, copy);
    for (const [key, inner] of Object.entries(value)) {
        // Never carried over: it could hand the uncleaned object back when the copy is written out
        if (key === "toJSON" && typeof inner === "function") continue;
        // The SDK's own working notes: it removes them itself and never sends them
        if (depth === 0 && key === "sdkProcessingMetadata") copy[key] = inner;
        else if (
            SECRET_NAME.test(key) &&
            inner !== null &&
            inner !== undefined &&
            typeof inner !== "boolean" &&
            !(typeof inner === "number" && TOKEN_COUNT.test(key))
        )
            copy[key] = FILTERED;
        else copy[key] = clean(inner, depth + 1, seen);
    }
    return copy;
}

export function withoutCredentials<E extends object>(event: E): E {
    return clean(event, 0, new Map()) as E;
}
