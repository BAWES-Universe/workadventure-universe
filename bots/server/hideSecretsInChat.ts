/**
 * Keeps keys, tokens, passwords and login codes out of what a Brick SAYS: a chat reply, a check's message and what it saves of its result, a note
 * to the Universe team, what it remembers (mock "tell once" 6 Dec, frame 1: "Brick never shows any part of a key, password or login code").
 *
 * Why a second hider and not `redactSecrets`: that one reads raw commands and shell lines for a computer job's step label, and would damage normal
 * words (it hides every long run with a digit, every `name=value`). A chat message is prose, so this one hides only what reads as a credential:
 *
 *  - a key by its provider's shape (`re_…`, `sk-…`, `ghp_…`, `tvly-…`), whole or CUT SHORT ("re_XWcA8Yvo…", the first characters a Brick quotes to
 *    name a key are enough to find it, and a revoked key's first characters still say which one it was);
 *  - a made-up looking prefixed token (`pl_7Hq2Xk9`: a short prefix, an underscore or dash, a run with a digit and both cases);
 *  - what a credential word points at ("your key starts XYZ123abc", "password: hunter2", "token is …");
 *  - bearer and basic headers, URLs with a login in them, a secret in a link's query (`?token=…`, `&signature=…`);
 *  - private key blocks (to their end, or to the end of the text when it is cut);
 *  - a login code where the words say it is one ("your verification code is 482913", "رمز التحقق 482913").
 *
 * What stays: ordinary words, dates and times, invoice and order numbers, links without a secret in them, a key named by its label and date
 * ("your key named Main, made 16 May"). It is defence in depth, not a promise to catch every possible secret: the model is also told never to say
 * one (brickRules.ts), and a Brick's chat never goes through a hider that is switched off by a setting.
 *
 * Pure: no network, no clock, no logging of what was found (only how many).
 */
import { HIDDEN, KNOWN_TOKENS, URL_CREDENTIALS } from './redactSecrets';

export { HIDDEN };

/**
 * Provider key prefixes. A STRICT prefix is a key whatever follows it. A LOOSE prefix is short or common enough to begin an ordinary word or a name
 * in snake_case (`re_run_job`), so what follows must also look like a key: a digit, or a long run of both cases.
 */
const STRICT_PREFIXES: readonly string[] = [
    'sk-ant-', 'sk-or-', 'sk-proj-', 'sk_live_', 'sk_test_', 'pk_live_', 'pk_test_', 'rk_live_', 'rk_test_', 'whsec_', 'glpat-', 'AIza', 'ya29.', 'cjt_',
    'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_', 'xoxb-', 'xoxp-', 'xoxa-', 'xoxs-', 'AKIA', 'SG.', 'lin_api_',
];
const LOOSE_PREFIXES: readonly string[] = ['re_', 'tvly-', 'pplx-', 'xai-', 'gsk_', 'hf_', 'r8_', 'npm_', 'shpat_', 'fc-', 'sk-'];

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The characters a key's run is made of. */
const RUN = '[A-Za-z0-9_\\-.]';
/** Where a key may begin: not inside a word, an address or a longer name. */
const START = '(?<![A-Za-z0-9_@./\\-])';
const ELLIPSIS = '(?:…|\\.{3})';

const keysOf = (prefixes: readonly string[]): RegExp =>
    new RegExp(`${START}((?:${prefixes.map(escape).join('|')}))(${RUN}{6,}|[A-Za-z0-9]{4,}(?=${ELLIPSIS}))(${ELLIPSIS})?`, 'g');
const STRICT_KEYS = keysOf(STRICT_PREFIXES);
const LOOSE_KEYS = keysOf(LOOSE_PREFIXES);

/** Whether the run after a LOOSE prefix looks like a key and not a word: a digit; or, uncut, a long run of both cases. A run cut short needs a digit or a capital. */
function looksLikeKeyRun(run: string, cut: boolean): boolean {
    if (/\d/.test(run)) return true;
    if (cut) return /[A-Z]/.test(run);
    return run.length >= 24 && /[a-z]/.test(run) && /[A-Z]/.test(run);
}

/**
 * A short prefix, a `_` or `-`, and a run with a digit and both cases (`pl_7Hq2Xk9`, `ab_3fK9zQw1`): the shape of an API key that no list knows.
 * Cut short with an ellipsis, the run may be as short as 4 (digit and a capital still needed). Words, product codes and ids that are only one case,
 * or have no digit, do not match.
 */
const SHAPED_KEY = new RegExp(
    `${START}[a-z]{2,6}[_](?:(?=[A-Za-z0-9]*\\d)(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[A-Z])[A-Za-z0-9]{6,}(?![A-Za-z0-9_-]*@)|(?=[A-Za-z0-9]*\\d)(?=[A-Za-z0-9]*[A-Z])[A-Za-z0-9]{4,}(?=${ELLIPSIS}))(?:${ELLIPSIS})?`,
    'g'
);

/** The words that say a credential follows ("key", "token", "password", "secret", "passcode", "credentials", and the same in Arabic). */
const CREDENTIAL_WORD = '(?:api[ _-]?key|access[ _-]?key|secret[ _-]?key|private[ _-]?key|key|token|secret|passwords?|passwd|passcode|credentials?|bearer|مفتاح|رمز الوصول|كلمة المرور|كلمة السر|سر)';
/** What may sit between that word and the credential: a colon, "is", "was", "starts with", "begins", quotes, brackets. */
const LINK = '(?:\\s*[:=]\\s*|\\s+(?:is|was|are|starts?(?:\\s+with)?|starting(?:\\s+with)?|begins?(?:\\s+with)?|beginning(?:\\s+with)?|reads?|looks?\\s+like)\\s*:?\\s*|\\s*\\(\\s*|\\s+)';
const OPEN = '[\'"`“‘]?';

/**
 * A credential word, then a run that is a credential by what it holds: 8 or more characters with a digit and a letter (or 4+ cut short with an
 * ellipsis). "key named Main" and "password is required" are not (the run has no digit); "key starting pl_7Hq2Xk9" and "token: a1B2c3D4e5" are.
 */
const AFTER_CREDENTIAL_WORD = new RegExp(
    `(?<![\\p{L}\\p{N}_])(${CREDENTIAL_WORD}${LINK}${OPEN})((?=[A-Za-z0-9._~+/=\\-]*\\d)(?=[A-Za-z0-9._~+/=\\-]*[A-Za-z])(?:[A-Za-z0-9._~+/=\\-]{8,}|[A-Za-z0-9._~+/=\\-]{4,}(?=${ELLIPSIS}))(?:${ELLIPSIS})?)`,
    'giu'
);

/** `password: hunter2`, `pwd = P@ssw0rd!`: a password's own value, when it has a digit or a symbol (a plain word after "password is" is not one). */
const PASSWORD_VALUE = new RegExp(
    `(?<![\\p{L}\\p{N}_])((?:passwords?|passwd|pwd|passcode|كلمة المرور|كلمة السر)(?:\\s*[:=]\\s*|\\s+is\\s+)${OPEN})((?=\\S*[\\d!@#$%^&*])\\S{6,})`,
    'giu'
);

/** A query value that is a secret: `?token=…`, `&api_key=…`, `&signature=…`; the name stays, the value goes. */
const SECRET_QUERY = /([?&;#](?:access_token|refresh_token|id_token|token|api[_-]?key|apikey|key|secret|client_secret|sig|signature|password|passwd|pwd|auth|code|x-amz-signature|x-amz-credential|x-amz-security-token)=)[^&\s#"'<>)]+/gi;

/** A private key block, to its end; or to the end of the text when it was cut before the end. */
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;

/** A secret that no credential word is near but whose own shape says so: a JWT is in KNOWN_TOKENS; this is a long base64/hex run on a line of its own after "Authorization". */
const DIGIT = '\\p{Nd}';
/** The words that say a number is a login code. */
const CODE_WORD =
    '(?:(?:verification|confirmation|security|login|log-in|sign-in|signin|one[- ]time|auth(?:entication)?|access|reset|2fa|mfa|activation|sms|email|authenticator)\\s+(?:code|pin|password|passcode)|otp|passcode|pin\\s+code|رمز(?:\\s+(?:التحقق|الدخول|التأكيد|الأمان|المرور))?|كود(?:\\s+(?:التحقق|الدخول|التأكيد))?)';
/** What sits between the word and the code: spaces, a colon, a dash, a bracket, a quote, "is", "was". Nothing else, so "code was asked for in 2026" is not one. */
const CODE_LINK = '(?:[\\s:=\\-–—()"\'“]|is|was|هو){1,6}';
const CODE_DIGITS = `(?<![${DIGIT}])(?:${DIGIT}{4,8}|${DIGIT}{3}[- ]${DIGIT}{3})(?![${DIGIT}])`;
/** "your verification code is 482913", "code: 482-913", "OTP 4829", "رمز التحقق 482913". */
const CODE_AFTER_WORD = new RegExp(`(?<![\\p{L}\\p{N}_])(${CODE_WORD}${CODE_LINK})(${CODE_DIGITS})`, 'giu');
/** "482913 is your verification code". */
const CODE_BEFORE_WORD = new RegExp(`(?<![${DIGIT}:/.-])(${CODE_DIGITS})(?![:/.-])(?=\\s+(?:is|was)\\s+(?:your|the|my)\\s+(?:[\\p{L}-]+\\s+){0,2}(?:code|otp|pin|passcode))`, 'giu');

/** `Authorization: Bearer abc…`, `Authorization: Basic …`, `Authorization: <a run of 12 or more>`; the name stays. */
const AUTH_LINE = /\b(Authorization|Proxy-Authorization)\s*[:=]\s*(?:(?:Bearer|Basic|Token)\s+)?[^\s'"]{12,}/gi;
/** `Bearer abc123…`: a run with a digit, 8 or more (so "Basic plan" and "bearer of the news" stay). */
const BEARER_RUN = /\b(Bearer|Basic)\s+(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{8,}/g;

let hiddenSoFar = 0;

/** How many parts `hideSecrets` hid, in total since the bot server started: a count for the logs, never what was hidden. */
export function secretsHiddenCount(): number {
    return hiddenSoFar;
}

/**
 * Replaces every match with the hidden mark, counting them. `keep` is what stays of a match (a credential word, a query's name); `when` says
 * whether a match is a secret at all (a pattern wide enough to catch a key's shape can catch a word).
 */
function replaceAll(text: string, pattern: RegExp, keep: (groups: string[]) => string = () => '', when: (groups: string[]) => boolean = () => true, after = ''): string {
    const own = new RegExp(pattern.source, pattern.flags);
    return text.replace(own, (...args) => {
        // The match and its groups (an unmatched group is undefined); the last two arguments are the match's place and the whole text
        const groups = args.slice(0, -2) as string[];
        if (!when(groups)) return groups[0];
        hiddenSoFar++;
        return `${keep(groups)}${HIDDEN}${after}`;
    });
}

/**
 * The text with every credential in it hidden. Safe to call on any text, any number of times (hiding twice changes nothing more); text with no
 * credential in it comes back unchanged, character for character.
 */
export function hideSecrets(text: string): string {
    if (typeof text !== 'string' || text.length < 4) return text;
    let out = text;
    out = replaceAll(out, PRIVATE_KEY);
    out = replaceAll(out, AUTH_LINE, (g) => `${g[1]}: `);
    out = replaceAll(out, BEARER_RUN, (g) => `${g[1]} `);
    out = replaceAll(out, URL_CREDENTIALS, (g) => g[1], undefined, '@');
    out = replaceAll(out, SECRET_QUERY, (g) => g[1]);
    out = replaceAll(out, KNOWN_TOKENS);
    out = replaceAll(out, STRICT_KEYS);
    out = replaceAll(out, LOOSE_KEYS, () => '', (g) => looksLikeKeyRun(g[2], g[3] !== undefined));
    out = replaceAll(out, SHAPED_KEY);
    out = replaceAll(out, AFTER_CREDENTIAL_WORD, (g) => g[1]);
    out = replaceAll(out, PASSWORD_VALUE, (g) => g[1]);
    out = replaceAll(out, CODE_AFTER_WORD, (g) => g[1]);
    out = replaceAll(out, CODE_BEFORE_WORD);
    return out;
}

/** Whether the text holds anything `hideSecrets` would hide. */
export function holdsSecret(text: string): boolean {
    return hideSecrets(text) !== text;
}

/**
 * A Matrix message content with its words cleaned: `body`, `formatted_body` and the words of an edit. Nothing else of the content is touched
 * (an event id, a media address or a card's fields are never prose, and some are long runs that look like keys). A content with no words is returned as is.
 */
export function hideSecretsInContent<T extends Record<string, unknown>>(content: T): T {
    const type = content.msgtype;
    // Only messages made of words: a file or an image carries its file name there, which is not said as prose
    if (type !== 'm.text' && type !== 'm.notice' && type !== 'm.emote') return content;
    let changed = false;
    const next: Record<string, unknown> = { ...content };
    for (const field of ['body', 'formatted_body'] as const) {
        const value = content[field];
        if (typeof value !== 'string') continue;
        const cleaned = hideSecrets(value);
        if (cleaned !== value) {
            next[field] = cleaned;
            changed = true;
        }
    }
    const edit = content['m.new_content'];
    if (edit && typeof edit === 'object') {
        const cleanedEdit = hideSecretsInContent(edit as Record<string, unknown>);
        if (cleanedEdit !== edit) {
            next['m.new_content'] = cleanedEdit;
            changed = true;
        }
    }
    return changed ? (next as T) : content;
}
