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
const LOOSE_PREFIXES: readonly string[] = ['re_', 'tvly-', 'pplx-', 'xai-', 'gsk_', 'hf_', 'r8_', 'npm_', 'shpat_', 'sk-'];

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The characters a key's run is made of. */
const RUN = '[A-Za-z0-9_\\-.]';
/** Where a key may begin: not inside a word, an address or a longer name. */
const START = '(?<![A-Za-z0-9_@./\\-])';
const ELLIPSIS = '(?:…|\\.{3})';

/** What a pattern may look ahead over: bounded, so a long text of look-alikes is read in linear time (a pattern that scans to the end at every try is quadratic). */
const AHEAD = '{0,64}';

/**
 * A key: its prefix and a run of 6 or more; or, cut short with an ellipsis, a run of 2 or more (4 for a loose prefix) (the first characters of a key, as a Brick quotes
 * them to name it). A STRICT prefix alone before an ellipsis ("pk_live_…") is a cut key too.
 */
const keysOf = (prefixes: readonly string[], strict: boolean): RegExp =>
    new RegExp(`${START}((?:${prefixes.map(escape).join('|')}))(${RUN}{6,}|[A-Za-z0-9]{${strict ? 2 : 4},}(?=${ELLIPSIS})${strict ? `|(?=${ELLIPSIS})` : ''})(${ELLIPSIS})?`, 'g');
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
        `(?=${CRED_RUN}${AHEAD}\\d)(?=${CRED_RUN}${AHEAD}[A-Za-z])(?:${CRED_RUN}{8,256}|${CRED_RUN}{4,64}(?=${ELLIPSIS}))(?:${ELLIPSIS})?` +
        `|${CRED_RUN}{6,64}(?=${ELLIPSIS})${ELLIPSIS})`,
    'giu'
);
/** A run cut short with no digit in it is a key only if it mixes capitals and lowercase ("AbCdEfGh…"), not a word ("required…"). Read here, because the pattern's `i` flag makes `[A-Z]` match both. */
const mixedCase = (run: string): boolean => /[A-Z]/.test(run) && /[a-z]/.test(run);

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
/** Words that make "code" something else: an error code, a zip code, a promo code, an order code, source code. */
const NOT_A_LOGIN_CODE = '(?<!\\b(?:error|status|zip|area|postal|post|promo|coupon|country|source|exit|response|dial|discount|html|http|color|colour|barcode|qr|tax|bank|branch|sort|swift|order|sku|booking|tracking|product|line|item|invoice)\\s)';
/**
 * A login code by its words: "your verification code is 482913", "code: 482-913", "your code is 482913", "the code to log in is 482913", "the code we sent is
 * 482913", "OTP: 482913", "رمز التحقق الخاص بك هو 482913", "رمزك هو 482913". A bare "code" counts only when it is the person's own ("your code") or says it is for
 * signing in: "the code is 1200 lines long", "use code 2024" and "the code is 90210" are not.
 */
const CODE_AFTER_WORD = new RegExp(
    `(?<![\\p{L}\\p{N}_])(` +
        `${CODE_WORD}${CODE_LINK}` +
        `|${NOT_A_LOGIN_CODE}\\b(?:your|my)\\s+code\\s{0,3}(?:is|was|:|=)\\s{0,3}` +
        `|\\bcode\\s+(?:to\\s+(?:log|sign)[ -]?(?:in|on)|we\\s+(?:just\\s+)?sent(?:\\s+you)?|I\\s+(?:just\\s+)?sent(?:\\s+you)?)\\s{0,3}(?:is|was|:|=)?\\s{0,3}` +
        `|otp\\s{0,3}(?:is|was|:|=)\\s{0,3}` +
        `|(?:رمز|كود)\\s+(?:التحقق|الدخول|التفعيل|الأمان|التأكيد|المرور)(?:\\s+[\\p{Script=Arabic}]{1,12}){0,3}[\\s:]{0,3}(?:هو[\\s:]{0,3})?` +
        `|(?:رمزك|كودك)[\\s:]{0,3}(?:هو[\\s:]{0,3})?)` +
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
    out = replaceAll(out, AFTER_CREDENTIAL_WORD, (g) => g[1], (g) => /\d/.test(g[2]) || mixedCase(g[2].replace(/(?:…|\.{3})$/u, '')));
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
    if (/[\d_\-@=٠-٩]/u.test(bare) || bare.includes('…') || bare.includes('...')) return true;
    return KEY_STARTS.some((start) => start.startsWith(bare));
}
const KEY_STARTS: readonly string[] = [...STRICT_PREFIXES, ...LOOSE_PREFIXES];

/** The words and marks after which a secret may follow: a credential word, a header scheme, a link's `://`, a key block, a code word. */
const TRIGGER =
    /\b(?:api[ _-]?key|access[ _-]?key|secret[ _-]?key|private[ _-]?key|key|token|secret|passwords?|passwd|pwd|passcode|credentials?|bearer|basic|authorization|otp|code|pin)\b|مفتاح|كلمة|رمز|كود|:\/\/|-----BEGIN/giu;
/** How far a secret may run after its trigger (a key, a token, a header value): the text since a trigger is held back for this long. */
const TRIGGER_REACH = 120;
/** A run of digits (or a digit with a dash or space inside) that may be a code, whose words can come after it ("482913 is your verification code"). */
const DIGIT_RUN = /\p{Nd}[\p{Nd}\- ]{2,}\p{Nd}|\p{Nd}{4,}/gu;
/** How far after a digit run its words may come. */
const DIGIT_REACH = 60;

/** Where the part of `text` that is not yet safe to show begins (the length of the text when all of it is). */
function holdFrom(text: string): number {
    const blank = Math.max(text.lastIndexOf(' '), text.lastIndexOf('\n'), text.lastIndexOf('\t')) + 1;
    let from = couldBeginSecret(text.slice(blank)) ? blank : text.length;
    // What follows a trigger or a run of digits may still turn out to be a secret: it waits until enough has come after it
    const window = text.slice(-(TRIGGER_REACH + 40));
    const base = text.length - window.length;
    for (const found of window.matchAll(TRIGGER)) {
        const at = base + (found.index ?? 0);
        if (text.length - at <= TRIGGER_REACH) from = Math.min(from, at);
    }
    for (const found of window.matchAll(DIGIT_RUN)) {
        const at = base + (found.index ?? 0);
        if (text.length - at <= DIGIT_REACH) from = Math.min(from, at);
    }
    return from;
}

/** A streamed reply longer than this is read with a window of context, not whole (a chat reply is far shorter). */
const LONG_REPLY = 16_000;
/** How much of what was already shown a long reply is read again with what follows, so a secret's trigger is still in sight. */
const CONTEXT_BACK = 400;

/**
 * A reply that is written piece by piece (the map's streamed chat): what has come so far is read as one text, and the end of it that could still turn
 * out to be (or be part of) a secret is held back: a last word with a digit, `_` or `-` or the start of a key's prefix, and everything since a credential
 * word, a header scheme, a link's `://`, a key block or a run of digits for as long as a secret could still follow. The rest goes out at once, so ordinary
 * words are not held up. The held part comes out with the pieces that follow it, hidden if it was a secret. What was let out is never taken back: should
 * a later piece show that it held a secret anyway, the rest waits for the end, where `all()` is the reply's whole text to put in its final message.
 */
export class StreamHider {
    private raw = '';
    private out = '';
    private lost = false;
    /** How much of the raw text has been shown (as `out`), for a long reply that is read with a window of context. */
    private shownRaw = 0;

    /** The piece to show for this one (empty when it is all held back). */
    push(piece: string): string {
        this.raw += piece;
        if (this.lost) return '';
        // The line of what may be shown can move back when later words reveal a trigger (a last word that now holds a digit): what is out stays out, nothing more is let out until the line is past it again
        const cut = holdFrom(this.raw);
        return cut <= this.shownRaw ? '' : this.show(this.raw.slice(0, cut));
    }

    /** The rest at the end of the reply, when its final message carries no text of its own. */
    finish(): string {
        return this.lost ? '' : this.show(this.raw);
    }

    /** The whole reply with every secret hidden: what its final message says, replacing what was streamed. */
    all(): string {
        return hideSecrets(this.raw);
    }

    /** Whether any text came in. */
    get started(): boolean {
        return this.raw.length > 0;
    }

    reset(): void {
        this.raw = '';
        this.out = '';
        this.lost = false;
        this.shownRaw = 0;
    }

    private show(text: string): string {
        if (text.length > LONG_REPLY) {
            // Read from a little before what was already shown, so the words before a secret are in sight; only what is new is let out
            let start = Math.max(0, this.shownRaw - CONTEXT_BACK);
            const blank = Math.max(text.lastIndexOf(' ', start), text.lastIndexOf('\n', start)) + 1;
            if (start > 0 && blank > 0 && blank <= start) start = blank;
            const shownBefore = hideSecrets(text.slice(start, this.shownRaw));
            const hidden = hideSecrets(text.slice(start));
            if (!hidden.startsWith(shownBefore)) {
                this.lost = true;
                return '';
            }
            this.shownRaw = text.length;
            const more = hidden.slice(shownBefore.length);
            this.out += more;
            return more;
        }
        const hidden = hideSecrets(text);
        if (!hidden.startsWith(this.out)) {
            this.lost = true;
            return '';
        }
        const more = hidden.slice(this.out.length);
        this.out = hidden;
        this.shownRaw = text.length;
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
