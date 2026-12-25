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

/**
 * `token=…` in an address, its query string or its fragment, encoded or not; `code` is the one-time value of a sign-in. A
 * `%26` is part of the value, except where the pair was itself written in codes (`token%3D…`) and another such pair
 * follows it (`%26page%3D2`).
 */
const SECRET_PARAM =
    /((?:^|[?&;#]|%3F|%26|%23)(?:[\w.[\]-]{0,64}(?:token|secret|password|api[-_]?key)[\w.[\]-]{0,64}|code)=)(?:(?!\\{1,8}["'])[^&#;\s"'])+/gi;
const ENCODED_SECRET_PARAM =
    /((?:^|[?&;#]|%3F|%26|%23)(?:[\w.[\]-]{0,64}(?:token|secret|password|api[-_]?key)[\w.[\]-]{0,64}|code)%3D)(?:(?!%26(?:[\w.[\]-]|%(?!3[DF]|2[36])[0-9a-f]{2}){1,64}%3D|\\{1,8}["'])[^&#;\s"'])+/gi;

/** A sign-in's `session_uri` is an address of its own: its encoded `&`s belong to it, so it is read on to a plain one. */
const SESSION_PARAM = /((?:^|[?&;#]|%3F|%26|%23)session_uri(?:=|%3D))[^&#\s"']+/gi;

/** `"token":"…"` in a body that is kept as text. */
const SECRET_JSON_FIELD =
    /("[\w.-]{0,64}(?:token|secret|password|api[-_]?key|authorization)[\w.-]{0,64}"\s*:\s*")(?:[^"\\]|\\.)*/gi;

/** `"password":1234`: a number under a secret name in such a body, escaped quotes too. */
const SECRET_JSON_NUMBER =
    /(\\{0,3}"([\w.-]{0,64}(?:token|secret|password|api[-_]?key|authorization|cookie)[\w.-]{0,64})\\{0,3}"\s{0,8}:\s{0,8})-?\d[\d.eE+-]*/gi;

/** A header quoted in a message with no quotes of its own: `Authorization: Basic …` or a bare token, `cookie: a=b; c=d`. */
const AUTHORIZATION_TEXT =
    /(authorization\s{0,8}[:=]\s{0,8})(?:(?:digest|hawk|oauth|aws4-hmac-sha256)\s+[^\r\n]+|(?:basic|bearer|bot|token|apikey|negotiate|ntlm)\s+[\w.~+/=-]+|[\w.~+/=-]{8,})/gi;
const COOKIE_TEXT = /(cookie\s{0,8}:\s{0,8})[^\s;="'\\]{1,128}=(?:[^\r\n"'\\]|(?<==)"[^"\r\n\\,;]*")*/gi;

/** The same written another way: `authorization: 'value'`, `token="value"`, or JSON with its quotes escaped. */
const SECRET_QUOTED =
    /((?:authorization|cookie|password|secret|token|api[-_]?key)[\w.-]{0,64}\\{0,3}['"]?\s{0,8}(?:[:=]|%3D)\s{0,8}\\{0,3}['"])(?:[^'"\\]|\\(?!\\{0,3}['"]))+/gi;

/**
 * The same value read on to a quote of the kind that opened it (`"it's secret"`), or to the end of a text cut off before
 * it. After the rule above, never instead of it: with quotes that do not pair up, that one takes out what this would leave.
 * A quote right after a `=` or a `:` opens the next value and ends none, so it is read past.
 */
const SECRET_CLOSED =
    /((?:authorization|cookie|password|secret|token|api[-_]?key)[\w.-]{0,64}\\{0,3}['"]?\s{0,8}(?:[:=]|%3D)\s{0,8}\\{0,3}(['"]))(?:(?!\2)[^\\]|\\(?!\\{0,3}\2)|(?<=(?:[:=]|%3D)\s{0,8})\\{0,3}\2)+(?=\\{0,3}\2|$)/gi;

const BEARER = /\b(Bearer\s+)[\w.~+/=-]{8,}/gi;

/** How deep an event is read. What is deeper is not sent, rather than sent unread. */
const MAX_DEPTH = 12;

/** A parameter's name may be written in `%` codes (`access%5Ftoken=`): found up to its value, then read as the plain one. */
const ENCODED_NAME =
    /(?:^|[?&;#]|%3F|%26|%23)([\w.[\]-]{0,64}%(?!3[DF]|2[36])[0-9a-f]{2}(?:[\w.[\]-]|%(?!3[DF]|2[36])[0-9a-f]{2}){0,64})(?:=|%3D)/gi;
const NAMES_A_SECRET = /token|secret|password|api[-_]?key|^code$/i;
/** A value, from where its name ends: the same two ways as above, by how its `=` was written. */
const PARAM_VALUE = /(?:(?!\\{1,8}["'])[^&#;\s"'])+/y;
const ENCODED_PARAM_VALUE = /(?:(?!%26(?:[\w.[\]-]|%(?!3[DF]|2[36])[0-9a-f]{2}){1,64}%3D|\\{1,8}["'])[^&#;\s"'])+/y;
const SESSION_VALUE = /[^&#\s"']+/y;
/** The same value written in quotes (`pass%77ord="…"`): its opening quote, then what `SECRET_QUOTED` takes. */
const OPENING_QUOTE = /\s{0,8}\\{0,3}['"]/y;
const QUOTED_VALUE = /(?:[^'"\\]|\\(?!\\{0,3}['"]))+/y;
const CLOSED_VALUE = /(?<=(['"]))(?:(?!\1)[^\\]|\\(?!\\{0,3}\1)|(?<=(?:[:=]|%3D)\s{0,8})\\{0,3}\1)+(?=\\{0,3}\1|$)/iy;

/** A name written in `%` codes, as it reads. */
const readName = (name: string) =>
    name.replace(/%([0-9a-f]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));

/** `pass%77ord="…"`, by `QUOTED_VALUE` and then by `CLOSED_VALUE`: with the other quoted secrets, before a parameter's value can take the name in front of the quote. */
function withoutEncodedQuoted(text: string, quoted: RegExp): string {
    if (!text.includes("%")) return text;
    let out = "";
    let from = 0;
    for (const found of text.matchAll(ENCODED_NAME)) {
        OPENING_QUOTE.lastIndex = (found.index ?? 0) + found[0].length;
        if (OPENING_QUOTE.lastIndex < from || !NAMES_A_SECRET.test(readName(found[1])) || !OPENING_QUOTE.test(text))
            continue;
        const start = (quoted.lastIndex = OPENING_QUOTE.lastIndex);
        if (!quoted.test(text)) continue;
        out += text.slice(from, start) + FILTERED;
        from = quoted.lastIndex;
    }
    return out + text.slice(from);
}

/** A `session_uri` first, as when its name is plain: it takes what follows a `;`, which a value read past a `%26` would leave. */
function withoutEncodedSecrets(text: string): string {
    if (!text.includes("%")) return text;
    return withoutEncodedNamed(withoutEncodedNamed(text, true), false);
}

function withoutEncodedNamed(text: string, sessions: boolean): string {
    let out = "";
    let from = 0;
    for (const found of text.matchAll(ENCODED_NAME)) {
        const start = (found.index ?? 0) + found[0].length;
        const name = readName(found[1]);
        const session = name.toLowerCase() === "session_uri";
        const secret = session ? SESSION_VALUE : found[0].endsWith("=") ? PARAM_VALUE : ENCODED_PARAM_VALUE;
        secret.lastIndex = start;
        if (start < from || session !== sessions || !(session || NAMES_A_SECRET.test(name)) || !secret.test(text))
            continue;
        out += text.slice(from, start) + FILTERED;
        from = secret.lastIndex;
    }
    return out + text.slice(from);
}

function cleanText(value: string): string {
    // First what ends at a quote or a space: a parameter's value is read past a `%26`, and could take the name such a secret goes by
    // (and a `session_uri` is read on past a `;`, where theirs ends)
    // Every quoted value up to the first quote, before any is read on to its own: reading on can take the name of the next one
    const quoted = withoutEncodedQuoted(value, QUOTED_VALUE)
        .replace(SECRET_JSON_FIELD, `$1${FILTERED}`)
        .replace(SECRET_QUOTED, `$1${FILTERED}`);
    const text = withoutEncodedQuoted(quoted, CLOSED_VALUE)
        .replace(SECRET_CLOSED, `$1${FILTERED}`)
        .replace(SECRET_JSON_NUMBER, (all, before: string, name: string) =>
            TOKEN_COUNT.test(name) ? all : `${before}${FILTERED}`
        )
        .replace(BEARER, `$1${FILTERED}`)
        .replace(AUTHORIZATION_TEXT, `$1${FILTERED}`)
        .replace(COOKIE_TEXT, `$1${FILTERED}`)
        .replace(SESSION_PARAM, `$1${FILTERED}`);
    return withoutEncodedSecrets(text)
        .replace(SECRET_PARAM, `$1${FILTERED}`)
        .replace(ENCODED_SECRET_PARAM, `$1${FILTERED}`);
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
