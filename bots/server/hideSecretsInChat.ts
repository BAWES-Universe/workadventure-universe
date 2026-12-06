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
import { HIDDEN, KNOWN_TOKENS } from './redactSecrets';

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

/** What a pattern may look ahead over: bounded, so a long text of look-alikes is read in linear time (a pattern that scans to the end at every try is quadratic). */
const AHEAD = '{0,64}';

/**
 * A key: its prefix and a run of 6 or more; or, cut short with an ellipsis, a run of 2 or more (the first characters of a key, as a Brick quotes
 * them to name it). A STRICT prefix alone before an ellipsis ("pk_live_…") is a cut key too.
 */
const keysOf = (prefixes: readonly string[], bare: boolean): RegExp =>
    new RegExp(`${START}((?:${prefixes.map(escape).join('|')}))(${RUN}{6,}|[A-Za-z0-9]{2,}(?=${ELLIPSIS})${bare ? `|(?=${ELLIPSIS})` : ''})(${ELLIPSIS})?`, 'g');
const STRICT_KEYS = keysOf(STRICT_PREFIXES, true);
const LOOSE_KEYS = keysOf(LOOSE_PREFIXES, false);

/** Whether the run after a LOOSE prefix looks like a key and not a word: a digit; or, uncut, a long run of both cases. A run cut short needs a digit or a capital. */
function looksLikeKeyRun(run: string, cut: boolean): boolean {
    if (/\d/.test(run)) return true;
    if (cut) return /[A-Z]/.test(run);
    return run.length >= 24 && /[a-z]/.test(run) && /[A-Z]/.test(run);
}

/**
 * A short prefix, an underscore, and a run with a digit and both cases (`pl_7Hq2Xk9`): the shape of an API key that no list knows. Cut short with an
 * ellipsis the run may be as short as 4. Uncut it needs two digits and is left alone inside a code span or block (a variable name a person asked for:
 * `my_var3Able`, `ab_Test123`); a name outside code that is shaped so is hidden, which is the safe side.
 */
const SHAPED_KEY_CUT = new RegExp(`${START}[a-z]{2,6}_(?=[A-Za-z0-9]{0,40}\\d)(?=[A-Za-z0-9]{0,40}[A-Z])[A-Za-z0-9]{4,}(?=${ELLIPSIS})(?:${ELLIPSIS})`, 'g');
const SHAPED_KEY = new RegExp(`${START}[a-z]{2,6}_(?=[A-Za-z0-9]{0,40}\\d[A-Za-z0-9]{0,40}\\d)(?=[A-Za-z0-9]{0,40}[a-z])(?=[A-Za-z0-9]{0,40}[A-Z])[A-Za-z0-9]{6,}(?![A-Za-z0-9_-]{0,64}@)`, 'g');
/** Code spans and fenced blocks of a text (the places a name is code, not a key). */
const CODE_SPANS = /```[\s\S]*?```|`[^`\n]*`/g;

/** The words that say a credential follows ("key", "token", "password", "secret", "passcode", "credentials", and the same in Arabic). */
const CREDENTIAL_WORD =
    '(?:api[ _-]?key|access[ _-]?key|secret[ _-]?key|private[ _-]?key|key|token|secret|passwords?|passwd|passcode|credentials?|bearer|(?:مفتاح|كلمة المرور|كلمة السر)\\p{L}{0,2}|رمز الوصول|سر)';
/** What may sit between that word and the credential: a colon, "is", "was", "starts with", "begins", quotes, brackets. */
const LINK =
    '(?:\\s{0,3}[:=]\\s{0,3}|\\s+(?:is|was|are|starts?(?:\\s+with)?|starting(?:\\s+with)?|begins?(?:\\s+with)?|beginning(?:\\s+with)?|reads?|looks?\\s+like|هو)\\s{0,3}:?\\s{0,3}|\\s{0,3}\\(\\s{0,3}|\\s{1,3})';
const OPEN = '[\'"`“‘]?';
const CRED_RUN = '[A-Za-z0-9._~+/=\\-]';

/**
 * A credential word, then a run that is a credential by what it holds: 8 or more characters with a digit and a letter; or cut short with an
 * ellipsis, 4 or more with a digit, or 6 or more mixing capitals and lowercase. "key named Main" and "password is required" are not (the run has no
 * digit); "key starting pl_7Hq2Xk9" and "token: a1B2c3D4e5" are.
 */
const AFTER_CREDENTIAL_WORD = new RegExp(
    `(?<![\\p{L}\\p{N}_])(${CREDENTIAL_WORD}${LINK}${OPEN})(` +
        `(?=${CRED_RUN}${AHEAD}\\d)(?=${CRED_RUN}${AHEAD}[A-Za-z])(?:${CRED_RUN}{8,}|${CRED_RUN}{4,}(?=${ELLIPSIS}))(?:${ELLIPSIS})?` +
        `|(?=${CRED_RUN}${AHEAD}[A-Z])(?=${CRED_RUN}${AHEAD}[a-z])${CRED_RUN}{6,}(?=${ELLIPSIS})${ELLIPSIS})`,
    'giu'
);

/** `password: hunter2`, `pwd = P@ssw0rd!`: a password's own value, when it has a digit or a symbol (a plain word after "password is" is not one). */
const PASSWORD_VALUE = new RegExp(
    `(?<![\\p{L}\\p{N}_])((?:passwords?|passwd|pwd|passcode|كلمة المرور|كلمة السر)(?:\\s{0,3}[:=]\\s{0,3}|\\s+is\\s+)${OPEN})((?=\\S${AHEAD}[\\d!@#$%^&*])\\S{6,})`,
    'giu'
);

/** A query value that is a secret: `?token=…`, `&api_key=…`, `&signature=…`; the name stays, the value goes. (`code=` is a promo or country code as often as a secret: only a long one.) */
const SECRET_QUERY =
    /([?&;#](?:access_token|refresh_token|id_token|token|api[_-]?key|apikey|key|secret|client_secret|sig|signature|password|passwd|pwd|auth|x-amz-signature|x-amz-credential|x-amz-security-token)=)[^&\s#"'<>)]+/gi;
const LONG_CODE_QUERY = /([?&;#]code=)[A-Za-z0-9._~%-]{20,}/gi;

/** A URL with a login in it: `https://user:pass@host`, `https://token@host`. The scheme and the login are bounded. */
const URL_LOGIN = /\b([A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/)[^\s/@'"]{1,200}@/g;

/** A private key block, to its end; or to the end of the text when it was cut before the end. */
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g;

const DIGIT = '\\p{Nd}';
/** The words that say a number is a login code. */
const CODE_WORD =
    '(?:(?:verification|confirmation|security|login|log-in|sign-in|signin|one[- ]time|auth(?:entication)?|access|reset|2fa|mfa|activation|sms|email|authenticator)\\s+(?:code|pin|password|passcode)|passcode|pin\\s+code)';
/** What sits between the word and the code: spaces, a colon, a dash, a bracket, a quote, "is", "was". Nothing else, so "code was asked for in 2026" is not one. */
const CODE_LINK = '(?:[\\s:=\\-–—()"\'“]|is|was){1,6}';
const CODE_DIGITS = `(?:[A-Z]{1,2}-)?(?<![${DIGIT}])(?:${DIGIT}{4,8}|${DIGIT}{3}[- ]${DIGIT}{3})(?![${DIGIT}])`;
/** Words that make "code" something else: an error code, a zip code, a promo code, a country code, source code. */
const NOT_A_LOGIN_CODE = '(?<!\\b(?:error|status|zip|area|postal|post|promo|coupon|country|source|exit|response|dial|discount|html|http|color|colour|barcode|qr|tax|bank|branch|sort|swift)\\s)';
/**
 * A login code by its words: "your verification code is 482913", "code: 482-913", "رمز التحقق الخاص بك هو 482913", a bare "code" only with "is" or a colon
 * ("your code is 482913", "the code to log in is 482913"), "use code 482913", "OTP: 482913", "OTP 482913" (six digits).
 */
const CODE_AFTER_WORD = new RegExp(
    `(?<![\\p{L}\\p{N}_])(` +
        `${CODE_WORD}${CODE_LINK}` +
        `|${NOT_A_LOGIN_CODE}\\bcode(?:\\s+to\\s+[a-z ]{1,20})?\\s{0,3}(?:is|was|:|=)\\s{0,3}` +
        `|(?:use|enter|type|input|paste)\\s+(?:the\\s+|this\\s+|your\\s+)?code\\s+` +
        `|otp\\s{0,3}(?:is|was|:|=)\\s{0,3}` +
        `|(?:رمز|كود)(?:\\s+[\\p{Script=Arabic}]{1,12}){0,4}[\\s:]{0,3}(?:هو[\\s:]{0,3})?)` +
        `(${CODE_DIGITS})`,
    'giu'
);
const OTP_SIX = new RegExp(`(?<![\\p{L}\\p{N}_])(otp\\s{1,3})((?<![${DIGIT}])${DIGIT}{6}(?![${DIGIT}]))`, 'giu');
/** "482913 is your verification code". */
const CODE_BEFORE_WORD = new RegExp(
    `(?<![${DIGIT}:/.-])(${CODE_DIGITS})(?![:/.-])(?=\\s+(?:is|was)\\s+(?:your|the|my)\\s+(?:[\\p{L}-]+\\s+){0,2}(?:code|otp|pin|passcode))`,
    'giu'
);

/** `Authorization: Bearer abc…`, `Authorization: Basic …`, `Authorization: <a run of 12 or more>`; the name stays. */
const AUTH_LINE = /\b(Authorization|Proxy-Authorization)\s{0,3}[:=]\s{0,3}(?:(?:Bearer|Basic|Token)\s{1,3})?[^\s'"]{12,}/gi;
/** `Bearer abc123…`: a run with a digit, 8 or more (so "Basic plan" and "bearer of the news" stay). */
const BEARER_RUN = /\b(Bearer|Basic)\s{1,3}(?=[A-Za-z0-9._~+/=-]{0,256}\d)[A-Za-z0-9._~+/=-]{8,}/g;

/** Characters that take no room and split a key to the eye: zero-width spaces and joiners, the word joiner, the byte order mark. */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g;
/** A text longer than this is read in pieces, each cut at a blank, so no pattern ever reads more than a piece however long the text. */
const PIECE = 32_000;

let hiddenSoFar = 0;

/** How many parts `hideSecrets` hid, in total since the bot server started: a count for the logs, never what was hidden. */
export function secretsHiddenCount(): number {
    return hiddenSoFar;
}

/**
 * Replaces every match with the hidden mark, counting them. `keep` is what stays of a match (a credential word, a query's name); `when` says
 * whether a match is a secret at all (a pattern wide enough to catch a key's shape can catch a word), given where it stands in the text.
 */
function replaceAll(
    text: string,
    pattern: RegExp,
    keep: (groups: string[]) => string = () => '',
    when: (groups: string[], at: number) => boolean = () => true,
    after = ''
): string {
    const own = new RegExp(pattern.source, pattern.flags);
    return text.replace(own, (...args) => {
        // The match and its groups (an unmatched group is undefined); the last two arguments are the match's place and the whole text
        const groups = args.slice(0, -2) as string[];
        if (!when(groups, args[args.length - 2] as number)) return groups[0];
        hiddenSoFar++;
        return `${keep(groups)}${HIDDEN}${after}`;
    });
}

/** The places in a text that are code (a span or a fenced block): `[from, to)` pairs. */
function codeRangesOf(text: string): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    for (const found of text.matchAll(CODE_SPANS)) ranges.push([found.index ?? 0, (found.index ?? 0) + found[0].length]);
    return ranges;
}

/** One piece of text with every credential hidden. */
function hidePiece(text: string): string {
    let out = text;
    out = replaceAll(out, PRIVATE_KEY);
    out = replaceAll(out, AUTH_LINE, (g) => `${g[1]}: `);
    out = replaceAll(out, BEARER_RUN, (g) => `${g[1]} `);
    out = replaceAll(out, URL_LOGIN, (g) => g[1], undefined, '@');
    out = replaceAll(out, SECRET_QUERY, (g) => g[1]);
    out = replaceAll(out, LONG_CODE_QUERY, (g) => g[1]);
    out = replaceAll(out, KNOWN_TOKENS);
    out = replaceAll(out, STRICT_KEYS);
    out = replaceAll(out, LOOSE_KEYS, () => '', (g) => looksLikeKeyRun(g[2], g[3] !== undefined));
    out = replaceAll(out, SHAPED_KEY_CUT);
    if (out.includes('_')) {
        const code = codeRangesOf(out);
        out = replaceAll(out, SHAPED_KEY, () => '', (_g, at) => !code.some(([from, to]) => at >= from && at < to));
    }
    out = replaceAll(out, AFTER_CREDENTIAL_WORD, (g) => g[1]);
    out = replaceAll(out, PASSWORD_VALUE, (g) => g[1]);
    out = replaceAll(out, CODE_AFTER_WORD, (g) => g[1]);
    out = replaceAll(out, OTP_SIX, (g) => g[1]);
    out = replaceAll(out, CODE_BEFORE_WORD);
    return out;
}

/**
 * The text with every credential in it hidden. Safe to call on any text of any length, any number of times (hiding twice changes nothing more); text
 * with no credential in it comes back unchanged, character for character (invisible characters are only taken out when a credential was found
 * around them: a joiner inside an emoji sequence stays).
 */
export function hideSecrets(text: string): string {
    if (typeof text !== 'string' || text.length < 4) return text;
    // A key split by invisible characters is read without them; the text is only changed when something was found
    const plain = text.replace(INVISIBLE, '');
    let hidden = '';
    for (let from = 0; from < plain.length; ) {
        let to = Math.min(plain.length, from + PIECE);
        // Cut at the last blank of the piece, so a key (which holds none) is never cut in two; one long run with no blank is cut where it is
        if (to < plain.length) {
            const blank = Math.max(plain.lastIndexOf(' ', to), plain.lastIndexOf('\n', to));
            if (blank > from) to = blank;
        }
        hidden += hidePiece(plain.slice(from, to));
        from = to;
    }
    return hidden === plain ? text : hidden;
}

/**
 * A reply that is written piece by piece (the map's streamed chat): what has come so far is read as one text, and only what ends at a blank is let
 * out, so a key that arrives in two pieces is never shown in the first. The words held back come out with the next piece or at the end. What was
 * let out is never taken back: if a later piece shows that earlier words held a secret (it cannot for any pattern here, which all look back), the
 * rest waits for the end, where the reply's final text replaces everything.
 */
/** Whether a last word, with its sentence marks taken off, may still become a key, a token or a code with what comes next. */
function couldBeginSecret(word: string): boolean {
    const bare = word.replace(/[.,;:!?)"'”’\]]+$/u, '');
    if (!bare) return false;
    if (/[\d_\-@=\u0660-\u0669]/u.test(bare) || bare.includes('…') || bare.includes('...')) return true;
    return KEY_STARTS.some((start) => start.startsWith(bare));
}
const KEY_STARTS: readonly string[] = [...STRICT_PREFIXES, ...LOOSE_PREFIXES];

/** A streamed reply longer than this is read a segment at a time (a chat reply is far shorter). */
const LONG_REPLY = 16_000;

export class StreamHider {
    private raw = '';
    private out = '';
    private lost = false;

    /** The piece to show for this one (empty when it is all held back). */
    push(piece: string): string {
        this.raw += piece;
        if (this.lost) return '';
        const blank = Math.max(this.raw.lastIndexOf(' '), this.raw.lastIndexOf('\n'), this.raw.lastIndexOf('\t')) + 1;
        // The last word waits for what follows only when it could be the beginning of a secret (it has a digit, an underscore or a dash, or it is the start of a
        // key's prefix); any other word, and any text that ends at a blank, goes out at once
        const end = couldBeginSecret(this.raw.slice(blank)) ? blank : this.raw.length;
        if (end === 0) return '';
        return this.show(this.raw.slice(0, end));
    }

    /** What is left at the end of the reply (the words held back at its last blank). */
    finish(): string {
        return this.lost ? '' : this.show(this.raw);
    }

    reset(): void {
        this.cursor = 0;
        this.raw = '';
        this.out = '';
        this.lost = false;
    }

    /** Where the part already let out of a very long reply ends in the raw text (a reply past `LONG_REPLY` is read a segment at a time, so the work stays linear). */
    private cursor = 0;

    private show(text: string): string {
        if (text.length > LONG_REPLY) {
            const segment = hideSecrets(text.slice(this.cursor));
            this.cursor = text.length;
            this.out += segment;
            return segment;
        }
        const hidden = hideSecrets(text);
        if (!hidden.startsWith(this.out)) {
            this.lost = true;
            return '';
        }
        const more = hidden.slice(this.out.length);
        this.out = hidden;
        return more;
    }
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
