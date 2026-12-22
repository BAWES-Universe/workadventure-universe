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

/** `token=…` in an address or a query string, encoded or not; `code` is the one-time code of a sign-in. */
const SECRET_PARAM =
    /((?:^|[?&;]|%3F|%26)(?:[\w.-]{0,64}(?:token|secret|password|api[-_]?key)[\w.-]{0,64}|code)(?:=|%3D))(?:(?!%26)[^&#;\s"'])+/gi;

/** `"token":"…"` in a body that is kept as text. */
const SECRET_JSON_FIELD =
    /("[\w.-]{0,64}(?:token|secret|password|api[-_]?key|authorization)[\w.-]{0,64}"\s*:\s*")(?:[^"\\]|\\.)*/gi;

/** The same written another way: `authorization: 'value'`, `token="value"`, or JSON with its quotes escaped. */
const SECRET_QUOTED =
    /((?:authorization|cookie|password|secret|token|api[-_]?key)[\w.-]{0,64}\\{0,3}['"]?\s{0,8}[:=]\s{0,8}\\{0,3}['"])(?:[^'"\\]|\\(?!\\{0,3}['"]))+/gi;

const BEARER = /\b(Bearer\s+)[\w.~+/=-]{8,}/g;

/** How deep an event is read. What is deeper is not sent, rather than sent unread. */
const MAX_DEPTH = 12;

function cleanText(value: string): string {
    return value
        .replace(SECRET_PARAM, `$1${FILTERED}`)
        .replace(SECRET_JSON_FIELD, `$1${FILTERED}`)
        .replace(SECRET_QUOTED, `$1${FILTERED}`)
        .replace(BEARER, `$1${FILTERED}`);
}

function clean(holder: Record<string, unknown>, depth: number, seen: WeakSet<object>): void {
    if (seen.has(holder)) return;
    seen.add(holder);
    for (const [key, value] of Object.entries(holder)) {
        // The SDK's own working notes: it removes them itself and never sends them
        if (depth === 0 && key === "sdkProcessingMetadata") continue;
        if (value === null || value === undefined) continue;
        if (SECRET_NAME.test(key) && typeof value !== "number" && typeof value !== "boolean") {
            holder[key] = FILTERED;
        } else if (typeof value === "string") {
            holder[key] = cleanText(value);
        } else if (typeof value === "object") {
            if (depth >= MAX_DEPTH) holder[key] = "[too deep to read]";
            else clean(value as Record<string, unknown>, depth + 1, seen);
        }
    }
}

export function withoutCredentials<E extends object>(event: E): E {
    clean(event as Record<string, unknown>, 0, new WeakSet());
    return event;
}
