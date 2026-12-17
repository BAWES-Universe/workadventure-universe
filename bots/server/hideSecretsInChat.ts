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
import { HIDDEN, KNOWN_TOKENS, jwtRanges } from './redactSecrets';

export { HIDDEN };

/**
 * Of two readings of the same text, each with its secrets hidden, the one that leaves less showing (the hidden mark is not counted); the first when they tie.
 * Used where two orders of hiding and tidying each see what the other misses, and a single order cannot be shown to see everything.
 */
export function lessShowing(first: string, second: string): string {
    const showing = (text: string): number => text.split(HIDDEN).join('').length;
    return showing(second) < showing(first) ? second : first;
}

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
const START = '(?<![A-Za-z0-9_@./#\\-])';
/** Where a key with a known prefix may begin: as START, but a hash mark does not stop it (`#sk_live_…` is a key). After a hash mark a short prefix needs a run that is shaped like a key (see LOOSE_KEYS). */
const STRICT_START = '(?<![A-Za-z0-9_@./\\-])';
const ELLIPSIS = '(?:…|\\.{3})';

/** What a pattern may look ahead over: bounded, so a long text of look-alikes is read in linear time (a pattern that scans to the end at every try is quadratic). */
const AHEAD = '{0,64}';

/**
 * A key: its prefix and a run of 6 or more; or, cut short with an ellipsis, a run of 2 or more (4 for a loose prefix) (the first characters of a key, as a Brick quotes
 * them to name it). A STRICT prefix alone before an ellipsis ("pk_live_…") is a cut key too.
 */
const keysOf = (prefixes: readonly string[], strict: boolean): RegExp =>
    new RegExp(`${STRICT_START}((?:${prefixes.map(escape).join('|')}))(${RUN}{5,}[A-Za-z0-9_]|[A-Za-z0-9]{${strict ? 2 : 4},}(?=${ELLIPSIS})${strict ? `|(?=${ELLIPSIS})` : ''})(${ELLIPSIS})?`, 'g');
const STRICT_KEYS = keysOf(STRICT_PREFIXES, true);
const LOOSE_KEYS = keysOf(LOOSE_PREFIXES, false);

/** Whether the run after a LOOSE prefix looks like a key and not a word: a digit; or, uncut, a long run of both cases. A run cut short needs a digit or a capital. */
function looksLikeKeyRun(run: string, cut: boolean): boolean {
    if (!cut && /^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(run)) return false; // `re_run_job2`, `npm_run_build2`: a snake_case name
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
const SHAPED_KEY = new RegExp(`${START}[a-z]{2,6}_(?=[A-Za-z0-9]{0,40}\\d[A-Za-z0-9]{0,40}\\d)(?=[A-Za-z0-9]{0,40}[a-z])(?=[A-Za-z0-9]{0,40}[A-Z])[A-Za-z0-9]{6,}(?![A-Za-z0-9])(?![A-Za-z0-9_-]{0,64}@)(?!\\.[A-Za-z0-9]{1,5}\\b)`, 'g');
/** Code spans and fenced blocks of a text (the places a name is code, not a key). */
const CODE_SPANS = /```[\s\S]*?```|`[^`\n]*`/g;

/** The words that say a credential follows ("key", "token", "password", "secret", "passcode", "credentials", and the same in Arabic). */
const QCLOSE = '["\'`”’]?';
const CREDENTIAL_WORD =
    '(?:api[ _-]?keys?|access[ _-]?keys?|secret[ _-]?keys?|private[ _-]?keys?|keys?|tokens?|secrets?|passw[o0]rds?|passwd|passcode|credentials?|bearer|(?:مفتاح|كلمة المرور|كلمة السر)\\p{L}{0,2}|رمز الوصول|سر)';
/** What may sit between that word and the credential: a colon, "is", "was", "starts with", "begins", quotes, brackets. */
const LINK =
    '(?:\\s{0,3}(?:[:=]|->|=>)\\s{0,3}|\\s+(?:is(?:\\s+as\\s+follows)?|was|are|starts?(?:\\s+with)?|starting(?:\\s+with)?|begins?(?:\\s+with)?|beginning(?:\\s+with)?|reads?|looks?\\s+like|هو)\\s{0,3}:?\\s{0,3}|\\s{0,3}\\(\\s{0,3}|\\s{1,3})';
/**
 * Marks a chat writes around a word or its value: bold, strike, code ticks, table bars, `<b>` and `<strong>`: `**Token:** abc…`, `| Token | abc… |`.
 * Bounded, so it is read in linear time.
 */
const DECOR = '(?:\\s{0,2}(?:\\*{1,3}|~~|\\||`|<\\/?[a-z]{1,10}>)){0,4}\\s{0,2}';
/** The same marks plus Markdown underscores (`__Backup codes__:`, `_Backup codes_:`), for the label of a list of backup codes only: an underscore after another credential word is part of a name (`api_key`). */
const CODE_DECOR = '(?:\\s{0,2}(?:\\*{1,3}|~~|\\||`|_{1,2}|<\\/?[a-z]{1,10}>)){0,4}\\s{0,2}';
/** "password for admin: …", "token for the API: …" (a few words between the credential word and its value). */
const FOR_WHOM = '(?:\\s+for\\s+[\\p{L}\\p{N}_.@-]{1,30}){0,1}';
const OPEN = '[\'"`“‘]?';
const CRED_RUN = '[A-Za-z0-9._~+/=\\-]';
/** One character of a credential's run (CRED_RUN, as a test of one character). */
const CREDENTIAL_CHAR = /[A-Za-z0-9._~+/=-]/;

/**
 * A credential word, then a run that is a credential by what it holds: 8 or more characters with a digit and a letter; or cut short with an
 * ellipsis, 4 or more with a digit, or 6 or more mixing capitals and lowercase. "key named Main" and "password is required" are not (the run has no
 * digit); "key starting pl_7Hq2Xk9" and "token: a1B2c3D4e5" are.
 */
const AFTER_CREDENTIAL_WORD = new RegExp(
    `(?<![\\p{L}\\p{N}])(${CREDENTIAL_WORD}${QCLOSE}${DECOR}${FOR_WHOM}${DECOR}${LINK}${DECOR}${OPEN})(` +
        `(?=${CRED_RUN}${AHEAD}\\d)(?=${CRED_RUN}${AHEAD}[A-Za-z])(?:${CRED_RUN}{8,256}(?:${CRED_RUN}*[A-Za-z0-9_~+/=\\-])?|${CRED_RUN}{4,64}(?=${ELLIPSIS}))(?:${ELLIPSIS})?` +
        `|${CRED_RUN}{6,64}(?=${ELLIPSIS})${ELLIPSIS})`,
    'giu'
);
/** A run cut short with no digit in it is a key only if it mixes capitals and lowercase ("AbCdEfGh…"), not a word ("required…"). Read here, because the pattern's `i` flag makes `[A-Z]` match both. */
const mixedCase = (run: string): boolean => /[A-Z]/.test(run) && /[a-z]/.test(run);
/** The file endings a name after a credential word may carry (`key: config/settings2.json`): a path is not a credential. */
const FILE_PATH = new RegExp(
    '^(?:(?:\\.{1,2}|~)?/)?(?:[A-Za-z0-9._~-]{1,40}/){0,8}[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,59}\\.(?:json|ya?ml|toml|ini|cfg|conf|env|txt|md|csv|tsv|log|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|svg|webp|html?|css|[cm]?[jt]sx?|py|rb|go|rs|java|php|sh|sql|zip|tar|gz|pem|pub|key|lock|xml|svelte|vue)$',
    'i'
);
/** Whether a run is a file path (a known ending, and no piece of it shaped like a key: a long piece with a digit and both cases is hidden even with `.json` after it). */
function isFilePath(run: string): boolean {
    const bare = run.replace(/[.,;:!?)"'”’}\]]+$/u, '');
    if (!FILE_PATH.test(bare)) return false;
    return !bare.split(/[/._~-]+/).some((piece) => piece.length >= 16 && /\d/.test(piece) && /[a-z]/.test(piece) && /[A-Z]/.test(piece));
}
/** Whether the run after a credential word is a credential and not an id, a version or a name: not `INV-2026-0042`, `v2.0.1-beta`, `user_id_2fa`. */
function isCredentialRun(run: string): boolean {
    const bare = run.replace(/(?:…|\.{3})$/u, '');
    if (!/\d/.test(bare) && !mixedCase(bare)) return false;
    if (isFilePath(bare)) return false; // a file path: `config/settings2.json`
    if (/^[A-Za-z]{2,6}-\d[\d-]{1,20}$/.test(bare)) return false; // an invoice or ticket id
    if (/^v?\d+(?:\.\d+){1,3}(?:-[A-Za-z0-9.]{1,16})?$/.test(bare)) return false; // a version
    // a snake_case name (`user_id_2fa`, `max_retries_3`): short, and no piece of it a long run with a digit (`sbp_0a1b2c3d…`, `abcdef_0123456789` are keys)
    if (/^[a-z]+(?:_[a-z0-9]+)+$/.test(bare) && bare.length < 24 && !bare.split('_').some((piece) => piece.length >= 8 && /\d/.test(piece))) return false;
    if (/^\d{1,3}-[A-Za-z]+$/.test(bare)) return false; // "8-character"
    // A slug or a model name (`gpt-4o-mini-2024`, `2026Q4-report-final`): three or more dashed parts, one of them a plain lowercase word
    if (/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+){2,}$/.test(bare) && bare.split('-').some((part) => /^[a-z]{3,}$/.test(part))) return false;
    return true;
}

/**
 * A password's own value: after an opening quote it runs to the closing quote, spaces included (a quote inside it only when a word goes on after it; a quote followed by `.`, `!` or `?` and then a blank ends it, as the end of a sentence does), so the
 * fields beside it in `{"password":"…","name":"Main"}` stay; it needs a digit or a mark in its first hundred characters, so `"is required"` is not one, and then it has no top size (a token of a few thousand characters, then words, is hidden to its closing quote). Unquoted it is the whole word.
 */
const PASSWORD_BODY = '(?:(?<=["\'“‘`])(?=[^"\'”’`\\n]{0,100}[\\d@#$%^&*!])(?:[^"\'”’`\\n]|["\'”’`](?=[^\\s,}\\]):;.!?]|[.!?][^\\s"\'”’`])){5,}|(?=\\S' + AHEAD + '(?:[\\d@#$%^&*]|!\\S))\\S{5,})';
/** `password: hunter2`, `pwd = P@ssw0rd!`: a password's own value, when it has a digit or a symbol (a plain word after "password is" is not one). */
const PASSWORD_VALUE = new RegExp(
    `(?<![\\p{L}\\p{N}])((?:passw[o0]rds?|passwd|passwort|pwd|passcode|contrase[ñn]as?|mot de passe|senha|wachtwoord|password|كلمة المرور|كلمة السر)${QCLOSE}${DECOR}${FOR_WHOM}${DECOR}(?:\\s{0,3}(?:[:=]|->|=>|—|–)\\s{0,3}|\\s{0,3}\\|\\s{0,3}|\\s+is\\s+)${DECOR}${OPEN})((?!\\d{1,3}[- ][a-z]{3,})${PASSWORD_BODY})`,
    'giu'
);

/** "your key ends in 8Yvo", "key ending 3PqLmN": the last characters of a key are a leak too (a plain word or a year after "ends in" is not one). */
const KEY_ENDS = new RegExp(
    `(?<![\\p{L}\\p{N}])(${CREDENTIAL_WORD}${QCLOSE}${DECOR}\\s{1,3}(?:ending|ended|ends?)(?![A-Za-z])(?:\\s{1,3}(?:in|with))?${DECOR}${OPEN})([A-Za-z0-9_~+/=-]{3,64})`,
    'giu'
);
/** A key's tail quoted with a leading ellipsis: `…3PqLmN2kT`: a run with a digit, a capital and a lowercase letter. */
const KEY_TAIL = /(?<![\p{L}\p{N}…])(?:…|\.\.\.)(?=[A-Za-z0-9_-]{0,63}\d)(?=[A-Za-z0-9_-]{0,63}[A-Z])(?=[A-Za-z0-9_-]{0,63}[a-z])[A-Za-z0-9_-]{6,64}(?![A-Za-z0-9_-])/gu;
/** A sign-in, reset or invite link carries its secret in the path: `/magic/<token>`, `/reset-password/<token>`; the path stays, the token goes. */
const PATH_TOKEN =
    /(\/(?:magic(?:-?link)?|reset(?:-?password)?|verify(?:-?email)?|confirm(?:-?email)?|sign-?in|log-?in|auth|invite|activate|unsubscribe|token|session|recover(?:y)?)\/)([A-Za-z0-9._~-]{20,200})(?![A-Za-z0-9._~-])/gi;
/** Whether a run in a path reads as a token: a digit, or a mix of capitals and lowercase (a word like `dashboard-settings-page` is not one). */
const tokenLike = (run: string): boolean => /\d/.test(run) || (/[A-Z]/.test(run) && /[a-z]/.test(run));

/**
 * `pass: Xk9#aZ2!`, `pw=…`: the short words only with a colon or an equals sign, never a result ("Tests pass: 42/42", "Boarding pass: AB1234", a table's "| pass |"),
 * and never a count, a fraction or a date.
 */
const PASSWORD_SHORT = new RegExp(
    `(?<![\\p{L}\\p{N}])(?<!\\b(?:boarding|bus|train|day|season|ski|free|press|vip|tests?|checks?|builds?|all|will|did|to|not|can|must|should|and|that|which)\\s)((?:pass|pw)${QCLOSE}\\s{0,3}[:=]\\s{0,3}${DECOR}${OPEN})((?!\\d+/\\d+)(?!\\d{4}-\\d\\d-\\d\\d)(?!\\d{1,3}[- ][a-z]{3,})${PASSWORD_BODY})`,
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
/** The words that say a number is a login code (English, French, Spanish). A "reset password 2026" or a "pin code 560001" (a postal code) is not one. */
const CODE_WORD =
    '(?:(?:(?:verification|confirmation|security|login|log-in|sign-in|signin|one[- ]time|auth(?:entication)?|access|reset|2fa|mfa|activation|sms|email|authenticator)\\s+(?:codes?|pins?|passcode)|c[oó]digo\\s+de\\s+(?:verificaci[oó]n|seguridad|acceso)|code\\s+de\\s+(?:v[eé]rification|s[eé]curit[eé]|connexion))|passcode)';
/** What sits between the word and the code: spaces, a colon, a dash, a bracket, a quote, "is", "was". Nothing else, so "code was asked for in 2026" is not one. */
const CODE_LINK = '(?:[\\s:=\\-–—()"\'“]|is|was){1,6}';
/** Not the start of a date (`2024-12-06`, `2024/12/06`, `2024.12.06`) or a longer number. */
const CODE_DIGITS = `(?:[A-Z]{1,2}-)?(?<![${DIGIT}])(?:${DIGIT}{4,8}|${DIGIT}{3}[- ]${DIGIT}{3}|${DIGIT}(?: ${DIGIT}){3,7})(?![${DIGIT}])(?![-/.]${DIGIT})`;
/** Six digits, or three and three: the shape of a code when only "your code" says it is one ("your code is 1200 lines long" is not). */
const SIX_DIGITS = `(?:[A-Z]{1,2}-)?(?<![${DIGIT}])(?:${DIGIT}{6}|${DIGIT}{3}[- ]${DIGIT}{3})(?![${DIGIT}])(?![-/.]${DIGIT})`;
/** A PIN: 4 to 8 digits after "your PIN". */
const PIN_DIGITS = `(?<![${DIGIT}])${DIGIT}{4,8}(?![${DIGIT}])(?![-/.]${DIGIT})`;
/** Words that make "code" something else: an error code, a zip code, a promo code, an order code, source code. */
const NOT_A_LOGIN_CODE = '(?<!\\b(?:pin|error|status|zip|area|postal|post|promo|coupon|country|source|exit|response|dial|discount|html|http|color|colour|barcode|qr|tax|bank|branch|sort|swift|order|sku|booking|tracking|product|line|item|invoice)\\s)';
/**
 * A login code by the words that name it ("your verification code is 482913", "OTP: 482913", "code to sign in is 482913", "رمز التحقق الخاص بك هو 482913",
 * "Código de verificación: 482913"), marks around them allowed (`**Your verification code:** 482913`).
 */
const CODE_AFTER_WORD = new RegExp(
    `(?<![\\p{L}\\p{N}])(` +
        `${CODE_WORD}${DECOR}${CODE_LINK}${DECOR}` +
        `|\\bcode\\s+(?:to\\s+(?:log|sign)[ -]?(?:in|on)|we\\s+(?:just\\s+)?sent(?:\\s+you)?|I\\s+(?:just\\s+)?sent(?:\\s+you)?)\\s{0,3}(?:is|was|:|=)?${DECOR}` +
        `|otp${DECOR}\\s{0,3}(?:is|was|:|=)${DECOR}` +
        `|(?:رمز|كود)\\s+(?:التحقق|الدخول|التفعيل|الأمان|التأكيد|المرور)(?:\\s+[\\p{Script=Arabic}]{1,12}){0,3}[\\s:]{0,3}(?:هو[\\s:]{0,3})?` +
        `|(?:رمزك|كودك)[\\s:]{0,3}(?:هو[\\s:]{0,3})?)` +
        `(${CODE_DIGITS})`,
    'giu'
);
/** "your code is 482913", "Code: 482913" (6 digits: a bare "code" with fewer is a line count or a year) and "your PIN is 1234". */
const CODE_AFTER_BARE = new RegExp(
    `(?<![\\p{L}\\p{N}])(` +
        `${NOT_A_LOGIN_CODE}\\b(?:(?:your|my|the)\\s+code|code)(?:\\s{1,3}(?:from|for|sent\\s+by)\\s{1,3}[\\p{L}][\\p{L} .'’-]{0,30}?)?${DECOR}\\s{0,3}(?:is|was|:|=)${DECOR}\\s{0,3})(${SIX_DIGITS})`,
    'giu'
);
/** A code in another wording: "contains the code 482913", "the code from Apple: 482913", "Enter 482913 to sign in", "recovery code is 4k8d-9fh2", "code is K7Q2ZP". */
const CODE_IN_SENTENCE = new RegExp(
    `(?<![\\p{L}\\p{N}])((?:\\b(?:contain(?:s|ed|ing)?|sent|sends?|sending|received?|got|here(?:['’]s| is)|use|enter|type)\\s{1,3}(?:you\\s{1,3})?(?:the|your|my|this)\\s+(?:[\\p{L}-]{1,40}\\s+){0,2}${NOT_A_LOGIN_CODE}code(?:\\s{1,3}(?:from|for|sent|by)\\s{1,3}[\\p{L}][\\p{L} .'-]{0,30}?)?${DECOR}\\s{0,3}[:=]?${DECOR}\\s{0,3}))(${SIX_DIGITS})`,
    'giu'
);
const CODE_ENTER = new RegExp(
    `(?<=\\b(?:enter|use|type|input)\\s{1,3})(${CODE_DIGITS})(?![:/.-])(?=\\s+(?:to|in order to)\\s+(?:sign|log|verify|confirm|activate|reset|continue|complete))`,
    'giu'
);
/** One backup or recovery code: 4 to 10 letters and digits with a digit in it, or up to four such parts with dashes (`4k8d-9fh2`). */
const CODE_ITEM = '(?=[A-Za-z0-9-]{0,24}\\d)[A-Za-z0-9]{4,10}(?:-[A-Za-z0-9]{4,10}){0,3}(?![A-Za-z0-9])';
/** "Backup codes: 12345678, 23456789", "your recovery codes are 4k8d-9fh2 7m2q-5zx1", a bulleted list: the whole list goes, not only the first. */
const CODE_LIST = new RegExp(
    `(?<![\\p{L}\\p{N}])((?:backup|recovery)\\s+codes?${CODE_DECOR}(?:[\\s:=\\-–—()"'“]|is|are|was){1,8}${CODE_DECOR})(${CODE_ITEM}(?:(?:[\\s,;]|and|or|[-*•]){1,6}${CODE_ITEM})*)`,
    'giu'
);
/** The label of a list of codes, or the start of it, at the very end of a text: `Backup codes:`, `your recovery codes are`, `Backup` (the cut came at a blank inside it). */
const CODE_LABEL_END = new RegExp(`(?<![\\p{L}\\p{N}])(?:backup|recovery)(?:\\s+codes?${CODE_DECOR}(?:[\\s:=\\-–—()"'“]|is|are|was){0,8}${CODE_DECOR}|\\s*)$`, 'iu');
const CODE_LETTERS = new RegExp(
    `(?<![\\p{L}\\p{N}])(${CODE_WORD.replace('(?:verification|', '(?:recovery|backup|verification|')}${DECOR}${CODE_LINK}${DECOR})((?=[A-Za-z0-9-]{0,24}\\d)(?=[A-Za-z0-9-]{0,24}[A-Za-z])[A-Za-z0-9]{4,10}(?:-[A-Za-z0-9]{4,10}){0,3})(?![A-Za-z0-9])`,
    'giu'
);
const PIN_AFTER_WORD = new RegExp(`(?<![\\p{L}\\p{N}])((?:your|my)\\s+pin${DECOR}\\s{0,3}(?:is|was|:|=)${DECOR}\\s{0,3})(${PIN_DIGITS})`, 'giu');
const OTP_SIX = new RegExp(`(?<![\\p{L}\\p{N}_])(otp\\s{1,3})((?<![${DIGIT}])${DIGIT}{6}(?![${DIGIT}]))`, 'giu');
/** "482913 is your verification code" (only "your" or "my", or the full login words, make it one: "2026 is the best code I wrote" is not). */
const CODE_BEFORE_WORD = new RegExp(
    `(?<![${DIGIT}:/.-])(${CODE_DIGITS})(?![:/.-])(?=\\s+(?:is|was)\\s+(?:(?:your|my)\\s+(?:[\\p{L}-]{1,40}\\s+){0,3}(?:code|otp|pin|passcode)|the\\s+(?:verification|confirmation|security|login|one-time|authentication)\\s+(?:code|passcode)))`,
    'giu'
);

/** `Authorization: Bearer abc…`, `Authorization: Basic …`, `Authorization: <a run of 12 or more>`; the name stays. */
const AUTH_LINE = /\b(Authorization|Proxy-Authorization)\s{0,3}[:=]\s{0,3}(?:(?:Bearer|Basic|Token)\s{1,3})?[^\s'"]{12,}/gi;
/** `Bearer abc123…`: a run with a digit, 8 or more (so "bearer of the news" stays). */
const BEARER_RUN = /\b(Bearer)\s{1,3}(?=[A-Za-z0-9._~+/=-]{0,256}\d)[A-Za-z0-9._~+/=-]{8,}/g;
/** `Basic dXNlcjpwYXNz`: base64 (no dash), 12 or more with a digit and a letter, so "Basic plan" and "Basic 2026-12-06" stay. */
const BASIC_RUN = /\b(Basic)\s{1,3}(?=[A-Za-z0-9+/]{0,256}\d)(?=[A-Za-z0-9+/]{0,256}[A-Za-z])[A-Za-z0-9+/]{12,256}={0,2}(?![A-Za-z0-9+/=-])/g;

/** Characters that take no room and split a key to the eye: zero-width spaces and joiners, the word joiner, the byte order mark. Only those next to a letter, a digit or a key's mark are read out (a joiner inside an emoji sequence is not next to one). */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]+/g;
/** A Markdown escape inside a key (`sk\_live\_…`): a backslash between a word character and `_` or `-`. */
const ESCAPED = /(?<=[A-Za-z0-9])\\(?=[_-])/g;
/** What stands before and after a run of invisible characters, as far as two code units reach. */
const EMOJI_BEFORE = /(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F)$/u;
const EMOJI_AFTER = /^\p{Extended_Pictographic}/u;
const NON_ASCII_WORD_BEFORE = /(?![\x00-\x7F])[\p{L}\p{M}]$/u;
const NON_ASCII_WORD_AFTER = /^(?![\x00-\x7F])[\p{L}\p{M}]/u;
const JOINERS = /^[\u200C\u200D]+$/;
/**
 * The text with the invisible characters that split a key to the eye taken out (zero-width spaces and joiners, the word joiner, the byte order mark), wherever they stand:
 * between blanks they cut a label from its value, inside a key they split it, and whitespace flattening reads U+FEFF as a blank. For a text that is SHOWN, so that two places
 * keep theirs because there they are part of the writing: a joiner between two emoji (a family, a flag), and a joiner or non-joiner (U+200C, U+200D only: no script spells with
 * the others) between two letters or marks that are not ASCII (Persian, Indic scripts; a key is ASCII). A secret read from such a text is still found through them, because
 * `hideSecrets` reads without any invisible character and changes the text only where it finds one. One pass over each run, so a long run costs no more than any other text.
 */
export function withoutKeySplitters(text: string): string {
    return invisibleOut(text, true);
}
/** `keepWriting`: the joiners inside non-ASCII writing stay too (for a text that is shown); a joiner between two emoji always stays. */
function invisibleOut(text: string, keepWriting: boolean): string {
    return text.replace(INVISIBLE, (run, at: number, whole: string) => {
        const before = whole.slice(Math.max(0, at - 2), at);
        const after = whole.slice(at + run.length, at + run.length + 2);
        if (run === '\u200D' && EMOJI_BEFORE.test(before) && EMOJI_AFTER.test(after)) return run;
        if (keepWriting && JOINERS.test(run) && NON_ASCII_WORD_BEFORE.test(before) && NON_ASCII_WORD_AFTER.test(after)) return run;
        return '';
    });
}
/** What `readableWithInserts` took out of the writing of a text and gives back where it stays visible: a place in the copy, and the characters that go there. */
interface Insert {
    at: number;
    run: string;
}
/**
 * One to twelve letters or marks that are not ASCII, after a run of eight or more characters a key is made of and before one more (a dot counts: a token's parts are joined by dots): a key that is broken in the middle by some Persian or Indic letters is one key to the
 * eye that wants to read it, and a key whose tail is left showing there is no hidden key.
 */
const INTERRUPTERS = /([A-Za-z0-9_.-]{8})((?:(?![\x00-\x7F])[\p{L}\p{M}]){1,12})(?=[A-Za-z0-9_.-])/gu;
/**
 * The text as it is read for keys, and what was taken out of it that is part of the writing (so it can be given back). Taken out: every invisible character but a joiner between two emoji (a text with a code
 * hidden keeps its emoji sequences), Markdown escapes (read as plain; not given back), and the few non-ASCII letters that break a long run of key characters in two. Given back where the text stays visible: the
 * joiners of Persian and Indic writing, and those letters. A text in which nothing is hidden comes back as it was.
 */
function readableWithInserts(text: string, interrupters: boolean): { copy: string; inserts: Insert[]; interrupted: boolean } {
    const inserts: Insert[] = [];
    // The invisible characters
    let copy = '';
    let last = 0;
    for (const found of text.matchAll(INVISIBLE)) {
        const run = found[0];
        const at = found.index ?? 0;
        copy += text.slice(last, at);
        last = at + run.length;
        const before = text.slice(Math.max(0, at - 2), at);
        const after = text.slice(at + run.length, at + run.length + 2);
        if (run === '\u200D' && EMOJI_BEFORE.test(before) && EMOJI_AFTER.test(after)) copy += run;
        else if (JOINERS.test(run) && NON_ASCII_WORD_BEFORE.test(before) && NON_ASCII_WORD_AFTER.test(after)) inserts.push({ at: copy.length, run });
    }
    copy += text.slice(last);
    // The Markdown escapes: each place moves up by the escapes in front of it
    if (copy.includes('\\')) {
        const escapes = Array.from(copy.matchAll(ESCAPED), (found) => found.index ?? 0);
        if (escapes.length > 0) {
            let passed = 0;
            for (const insert of inserts) {
                while (passed < escapes.length && escapes[passed] < insert.at) passed++;
                insert.at -= passed;
            }
            copy = copy.replace(ESCAPED, '');
        }
    }
    // The letters that break a key in two (a joiner among them goes back with them)
    let interrupted = false;
    if (interrupters && /[^\x00-\x7F]/.test(copy)) {
        const runs: Array<{ from: number; to: number }> = [];
        for (const found of copy.matchAll(INTERRUPTERS)) {
            const from = (found.index ?? 0) + found[1].length;
            const to = from + found[2].length;
            // A word that has a non-ASCII letter near its end (`contraseña`, `verificación`) is no broken key: what follows the letters is eight more key characters, or a few after a run that has a digit and a letter
            if (!/^[A-Za-z0-9_.-]{8}/.test(copy.slice(to, to + 8)) && !(/\d/.test(found[1]) && /[A-Za-z]/.test(found[1]))) continue;
            runs.push({ from, to });
        }
        if (runs.length > 0) {
            interrupted = true;
            const kept: Insert[] = [];
            const given: Insert[] = [];
            let removed = 0;
            let next = 0;
            let out = '';
            let end = 0;
            for (const { from, to } of runs) {
                while (next < inserts.length && inserts[next].at <= from) kept.push({ at: inserts[next].at - removed, run: inserts[next++].run });
                // a joiner inside the run goes back in its place in it
                let run = '';
                let upTo = from;
                while (next < inserts.length && inserts[next].at < to) {
                    run += copy.slice(upTo, inserts[next].at) + inserts[next].run;
                    upTo = inserts[next++].at;
                }
                run += copy.slice(upTo, to);
                out += copy.slice(end, from);
                given.push({ at: from - removed, run });
                removed += to - from;
                end = to;
            }
            while (next < inserts.length) kept.push({ at: inserts[next].at - removed, run: inserts[next++].run });
            out += copy.slice(end);
            copy = out;
            inserts.length = 0;
            // both lists are in order of their places; a joiner at the very place of a given run (never one at its edge: the letter before it is ASCII) comes first
            let a = 0;
            let b = 0;
            while (a < kept.length || b < given.length) inserts.push(b >= given.length || (a < kept.length && kept[a].at <= given[b].at) ? kept[a++] : given[b++]);
        }
    }
    return { copy, inserts, interrupted };
}

/**
 * The text a key was looked for in (`copy`, with the writing's joiners taken out), with what was hidden in it (`hidden`), given its joiners back where they stand in visible text:
 * the pieces of `hidden` between its hidden stretches are found in the copy, in order, and a joiner that lies inside a piece goes back into it. A joiner at the edge of a hidden stretch is not put back.
 * What cannot be laid over the copy is returned as it is.
 */
/** How far before the next piece a piece may be looked for as late as it can lie (a hidden stretch between two visible ones is no longer than this in any text a person writes). */
const LATE_REACH = 4096;
function withWritingBack(copy: string, hidden: string, inserts: Insert[]): string {
    if (inserts.length === 0) return hidden;
    const pieces = hidden.split(HIDDEN);
    let out = '';
    let at = 0;
    let next = 0;
    // Where each piece lies as late as it can (found from the end of the copy): a visible word that begins like a hidden one must not be taken for it (`Bearer abcdef… abcdef…`: the second is the visible one)
    // (the search looks back no further than a hidden stretch can reach, so a piece that is not in the copy at all, one the hider rewrote, never makes it read the whole copy back)
    const late: number[] = [];
    let limit = copy.length;
    for (let i = pieces.length - 1; i >= 1; i--) {
        const piece = pieces[i];
        if (piece === '') continue;
        const floor = Math.max(0, limit - piece.length - LATE_REACH);
        let place = -1;
        if (i === pieces.length - 1) place = copy.endsWith(piece) ? copy.length - piece.length : -1;
        else if (limit - piece.length - 1 >= 0) {
            const back = copy.slice(floor, limit - 1).lastIndexOf(piece);
            place = back < 0 ? -1 : floor + back;
        }
        if (place >= 0) {
            late[i] = place;
            limit = place;
        }
    }
    for (let i = 0; i < pieces.length; i++) {
        const piece = pieces[i];
        if (i > 0) out += HIDDEN;
        if (piece === '') continue;
        // Where the piece lies in the copy and how much of it is the copy's own words. A piece the hider also rewrote (`Authorization = Bearer …` read as `Authorization: …`) is found by its first
        // characters and read as far as it agrees with the copy; what follows the rewrite gets no letters back, and the pieces after it are found again by their own words
        let found = i === 0 ? (copy.startsWith(piece) ? 0 : -1) : late[i] !== undefined && late[i] > at ? late[i] : copy.indexOf(piece, at + 1);
        let length = piece.length;
        if (found < 0) {
            const head = piece.slice(0, 12);
            found = i === 0 ? (copy.startsWith(head) ? 0 : -1) : copy.indexOf(head, at + 1);
            if (found < 0) {
                out += piece;
                continue;
            }
            length = 0;
            while (length < piece.length && found + length < copy.length && copy[found + length] === piece[length]) length++;
        }
        let shown = '';
        let from = 0;
        while (next < inserts.length && inserts[next].at <= found) next++;
        while (next < inserts.length && inserts[next].at < found + length) {
            const place = inserts[next].at - found;
            shown += piece.slice(from, place) + inserts[next].run;
            from = place;
            next++;
        }
        out += shown + piece.slice(from);
        at = found + length;
    }
    return out;
}
/**
 * A password's label up to the quote that opens its value: `password: "`, `the wifi password is '`, `{"pwd":"`. The label is a whole word (`passport's` is not one), and the quote that opens
 * the value does not follow a letter (the apostrophe of `password isn't` is no quote); `pass` and `pw` count only before a colon or an equals sign.
 */
const QUOTED_LABEL =
    /(?<![\p{L}\p{N}])(?:(?:passw[o0]rds?|passwd|passwort|pwd|passcode|contrase[ñn]as?|mot de passe|senha|wachtwoord)(?![\p{L}\p{N}])|(?:pass|pw)(?=["'”’`]?\s{0,3}[:=]))["'”’`]?[^\n"'“‘`]{0,40}(?<![\p{L}\p{N}])["'“‘`]/giu;
const QUOTE_CHARS = '"\'”’`';
/** What may follow the quote that ends a quoted value (a blank, a mark that ends a clause or a sentence, a bracket). */
const AFTER_CLOSING_QUOTE = /[\s,}\]):;.!?]/;
const SENTENCE_MARKS = '.!?';

/** Where the quote that ends a value opened at `from` is (the end of the line ends it too), or -1 when it has not come yet (a quote last in the text waits for what follows it). */
function closingOfQuotedValue(text: string, from: number): number {
    for (let at = from; at < text.length; at++) {
        const one = text[at];
        if (one === '\n') return at;
        if (!QUOTE_CHARS.includes(one) || at + 1 >= text.length || !AFTER_CLOSING_QUOTE.test(text[at + 1])) continue;
        if (!SENTENCE_MARKS.includes(text[at + 1])) return at;
        // a quote and a sentence mark end the value only when a blank, a quote or the end of the text comes next (`"x7 a".b` goes on, as the password pattern reads it); a mark last in the text waits
        if (at + 2 >= text.length) return -1;
        if (/[\s"'”’`]/.test(text[at + 2])) return at;
    }
    return -1;
}

/**
 * Finds a password's quoted value that has been opened and not closed yet, in a text that grows: where its label begins (-1 when there is none). A cut or a live
 * show must not fall inside such a value, or its end would be shown with no label in sight. Each part of the text is read once however it comes.
 */
class QuotedPasswordWatch {
    /** Where the search for a label goes on from. */
    private searchFrom = 0;
    /** The open value: where its label begins, and how far its end was looked for. */
    private openAt = -1;
    private lookedTo = 0;

    update(text: string): number {
        if (this.openAt >= 0) {
            const closing = closingOfQuotedValue(text, this.lookedTo);
            if (closing < 0) {
                this.lookedTo = Math.max(this.lookedTo, text.length - 2);
                return this.openAt;
            }
            this.openAt = -1;
            this.searchFrom = closing + 1;
        }
        const label = new RegExp(QUOTED_LABEL.source, QUOTED_LABEL.flags);
        label.lastIndex = this.searchFrom;
        for (let found = label.exec(text); found !== null; found = label.exec(text)) {
            const opened = found.index + found[0].length;
            const closing = closingOfQuotedValue(text, opened);
            if (closing < 0) {
                this.openAt = found.index;
                this.lookedTo = Math.max(opened, text.length - 2);
                return this.openAt;
            }
            label.lastIndex = closing + 1;
            this.searchFrom = closing + 1;
        }
        // (a label or its quote may still be arriving at the end of the text)
        this.searchFrom = Math.max(this.searchFrom, text.length - 60);
        return -1;
    }
}

/**
 * What the next piece of a long text needs in front of it when this one ends inside a password's quoted value: the label up to its opening quote, and a run of digits
 * so the value counts as a password whatever its own words are. Empty when no quoted value is open at the end (`read` ends with the first character of the next piece).
 */
function openQuoteCarry(read: string): string {
    const open = new QuotedPasswordWatch().update(read);
    if (open < 0) return '';
    const label = new RegExp(QUOTED_LABEL.source, QUOTED_LABEL.flags.replace('g', 'y'));
    label.lastIndex = open;
    const found = label.exec(read);
    if (!found) return '';
    // The value counts as a password by its own first hundred characters (a digit or a mark): a value that has shown none is ordinary words, and carrying a run of digits would
    // make them one in the next piece; a value whose first hundred characters are not all here yet is carried as a password
    const value = read.slice(open + found[0].length);
    const qualifies = /^[^"'”’`\n]{0,100}[\d@#$%^&*!]/.test(value);
    const undecided = /^[^"'”’`\n]{0,99}$/.test(value);
    if (!qualifies && !undecided) return '';
    const carry = `${found[0]}0000000`;
    // Only a label a password rule itself reads (`password: "`, `pw: "`) is carried: for `password reset page says: "` it would take the place of the label of a backup-code list for nothing
    return [PASSWORD_VALUE, PASSWORD_SHORT].some((rule) => new RegExp(rule.source, rule.flags).test(carry)) ? carry : '';
}

/** A text longer than this is read in pieces, each cut at a blank, so no pattern ever reads more than a piece however long the text. */
const PIECE = 32_000;

/** A character a key, a token or a link with a login in it is made of (for not cutting a long text inside one), and how far back a run of them is followed. */
const KEY_CHAR = /[A-Za-z0-9_\-.…@:/?=&%+~]/;
const KEY_REACH = 600;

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
    after: string | ((groups: string[]) => string) = ''
): string {
    const own = new RegExp(pattern.source, pattern.flags);
    return text.replace(own, (...args) => {
        // The match and its groups (an unmatched group is undefined); the last two arguments are the match's place and the whole text
        const groups = args.slice(0, -2) as string[];
        if (!when(groups, args[args.length - 2] as number)) return groups[0];
        hiddenSoFar++;
        return `${keep(groups)}${HIDDEN}${typeof after === 'function' ? after(groups) : after}`;
    });
}

/** The places in a text that are code (a span or a fenced block): `[from, to)` pairs. */
function codeRangesOf(text: string): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    for (const found of text.matchAll(CODE_SPANS)) ranges.push([found.index ?? 0, (found.index ?? 0) + found[0].length]);
    return ranges;
}

/** The key rules, each as a test that keeps no place in the text (their own patterns carry one). A sign-in token is no pattern: `jwtRanges` is asked beside them. */
const KEY_PROBES: RegExp[] = [KNOWN_TOKENS, STRICT_KEYS, LOOSE_KEYS].map((pattern) => new RegExp(pattern.source, pattern.flags.replace('g', '')));
/** A password label that ends in an opening quote: its value is the quoted words. */
const QUOTE_BEFORE = /["'“‘`]$/;
/** The sign-in tokens (JWTs) of a text, found by one read of it (a pattern would read it again from every `eyJ`), each replaced by the hidden mark. */
function hideJwts(text: string): string {
    const ranges = jwtRanges(text);
    if (ranges.length === 0) return text;
    let out = '';
    let at = 0;
    for (const [start, end] of ranges) {
        out += text.slice(at, start) + HIDDEN;
        at = end;
        hiddenSoFar++;
    }
    return out + text.slice(at);
}

/** One piece of text with every credential hidden. */
function hidePiece(text: string): string {
    let out = text;
    out = replaceAll(out, PRIVATE_KEY);
    out = replaceAll(out, AUTH_LINE, (g) => `${g[1]}: `);
    out = replaceAll(out, BEARER_RUN, (g) => `${g[1]} `);
    out = replaceAll(out, BASIC_RUN, (g) => `${g[1]} `);
    out = replaceAll(out, URL_LOGIN, (g) => g[1], undefined, '@');
    out = replaceAll(out, PATH_TOKEN, (g) => g[1], (g) => tokenLike(g[2]) && isCredentialRun(g[2]));
    out = replaceAll(out, SECRET_QUERY, (g) => g[1]);
    out = replaceAll(out, LONG_CODE_QUERY, (g) => g[1]);
    // A quoted password is read whole, on the text as it came, before any key inside it is replaced: if the rules below took its first word as a key, the words after it
    // would no longer show the digit or mark that makes it a password (`password: "AIza… mango lemon river"`)
    // (only a quoted password that holds a key and no quote of its own: everything else is read by the rules below, as before)
    const quotedWithKey = (g: string[]) => QUOTE_BEFORE.test(g[1]) && !/["'”’`]/.test(g[2]) && !isFilePath(g[2]) && (KEY_PROBES.some((probe) => probe.test(g[2])) || jwtRanges(g[2]).length > 0);
    out = replaceAll(out, PASSWORD_VALUE, (g) => g[1], quotedWithKey);
    out = replaceAll(out, PASSWORD_SHORT, (g) => g[1], quotedWithKey);
    out = hideJwts(out);
    out = replaceAll(out, KNOWN_TOKENS);
    // A web address is not a SendGrid key (`SG.gov.sg`): after `SG.` a key's run is long
    out = replaceAll(out, STRICT_KEYS, undefined, (g) => g[1] !== 'SG.' || g[2].length >= 16 || g[3] !== undefined);
    // (after a hash mark a short prefix is a key only when its run has a digit and both cases: `#re_summit2026` is a hashtag, `#re_XWcA8Yvo1234` is not)
    const before = out;
    out = replaceAll(out, LOOSE_KEYS, () => '', (g, at) => looksLikeKeyRun(g[2], g[3] !== undefined) && (before[at - 1] !== '#' || (/\d/.test(g[2]) && mixedCase(g[2]))));
    out = replaceAll(out, SHAPED_KEY_CUT);
    out = replaceAll(out, KEY_TAIL, undefined, (g) => !/^…?(?:\.\.\.)?[A-Z][a-z]{3,}/.test(g[0]));
    if (out.includes('_')) {
        const code = codeRangesOf(out);
        out = replaceAll(out, SHAPED_KEY, () => '', (_g, at) => !code.some(([from, to]) => at >= from && at < to));
    }
    // A password's own value is read first, whole: if its first 8 characters were hidden by the rule below, the rest would no longer show the digit that marks it
    out = replaceAll(out, PASSWORD_VALUE, (g) => g[1], (g) => !isFilePath(g[2]), (g) => /["'”’}\],]+$/.exec(g[2])?.[0] ?? '');
    out = replaceAll(out, PASSWORD_SHORT, (g) => g[1], (g) => !isFilePath(g[2]), (g) => /["'”’}\],]+$/.exec(g[2])?.[0] ?? '');
    out = replaceAll(out, KEY_ENDS, (g) => g[1], (g) => /\d/.test(g[2]) && /[A-Za-z]/.test(g[2]) && isCredentialRun(g[2]));
    out = replaceAll(out, AFTER_CREDENTIAL_WORD, (g) => g[1], (g) => isCredentialRun(g[2]));
    out = replaceAll(out, CODE_LIST, (g) => g[1]);
    out = replaceAll(out, CODE_AFTER_WORD, (g) => g[1]);
    out = replaceAll(out, CODE_AFTER_BARE, (g) => g[1]);
    out = replaceAll(out, CODE_IN_SENTENCE, (g) => g[1]);
    out = replaceAll(out, CODE_ENTER);
    out = replaceAll(out, CODE_LETTERS, (g) => g[1]);
    out = replaceAll(out, PIN_AFTER_WORD, (g) => g[1]);
    out = replaceAll(out, OTP_SIX, (g) => g[1]);
    out = replaceAll(out, CODE_BEFORE_WORD);
    return out;
}

/**
 * Where the hider may have hidden something in `text`, given what it returned (`out`: the text with each hidden stretch put as HIDDEN). `out` is cut at its HIDDEN marks into the pieces that stayed visible;
 * the pieces are found in `text` in order, as early as they can be and as late as they can be: a character that is inside a piece wherever the pieces can lie stays visible, and every other one may be hidden
 * (where the pieces can lie one way only, that is exact; where they could lie two ways, more is hidden, never less). Null when `out` is not `text` with stretches hidden (nothing is then assumed).
 */
export function maybeHidden(text: string, out: string): Uint8Array | null {
    const mask = new Uint8Array(text.length);
    if (out === text) return mask;
    if (text.includes(HIDDEN)) return null;
    const pieces = out.split(HIDDEN);
    if (pieces.length < 2) return null;
    const last = pieces.length - 1;
    const head = pieces[0];
    const tail = pieces[last];
    if (!text.startsWith(head) || !text.endsWith(tail) || head.length + tail.length >= text.length) return null;
    const early: number[] = [];
    const late: number[] = [];
    let at = head.length;
    for (let i = 1; i < last; i++) {
        const found = text.indexOf(pieces[i], at + 1);
        if (found < 0) return null;
        early[i] = found;
        at = found + pieces[i].length;
    }
    if (text.length - tail.length < at + 1) return null;
    at = text.length - tail.length;
    for (let i = last - 1; i >= 1; i--) {
        const from = at - pieces[i].length - 1;
        const found = from < 0 ? -1 : text.lastIndexOf(pieces[i], from);
        if (found < 0) return null;
        late[i] = found;
        at = found;
    }
    if (at < head.length + 1) return null;
    mask.fill(1);
    mask.fill(0, 0, head.length);
    mask.fill(0, text.length - tail.length);
    for (let i = 1; i < last; i++) {
        const from = late[i];
        const to = early[i] + pieces[i].length;
        if (to > from) mask.fill(0, from, to);
    }
    return mask;
}
/**
 * When the two readings cannot be laid over the text (what the hider returned is not the text with stretches replaced: it also took zero-width characters or Markdown escapes out), the reading that shows less is kept
 * and everything from where the two readings first differ to where they last differ is hidden in it: what one reading hid and the other showed is inside that stretch, so nothing either reading hid is left showing
 * (the stretch is widened to the blanks around it).
 */
export function hiddenBetweenDifferences(shows: string, other: string): string {
    // two readings that came out the same hid the same: nothing lies between their differences, and the text stays as it came out
    if (shows === other) return shows;
    const most = Math.min(shows.length, other.length);
    let head = 0;
    while (head < most && shows[head] === other[head]) head++;
    let tail = 0;
    while (tail < most - head && shows[shows.length - 1 - tail] === other[other.length - 1 - tail]) tail++;
    // where the reading that shows less has nothing of its own between the two ends (the other only holds more, such as a marker the first one has taken out), there is nothing in it to hide: it stays as it is
    if (head >= shows.length - tail) return shows;
    while (head > 0 && !/\s/.test(shows[head - 1])) head--;
    let end = shows.length - tail;
    while (end < shows.length && !/\s/.test(shows[end])) end++;
    return shows.slice(0, head) + HIDDEN + shows.slice(end);
}
/** The text with a stretch hidden where `either` says (a stretch is a run of marked characters). */
export function hiddenWhere(text: string, either: Uint8Array): string {
    let result = '';
    for (let i = 0; i < text.length; ) {
        if (either[i]) {
            while (i < text.length && either[i]) i++;
            result += HIDDEN;
        } else {
            const from = i;
            while (i < text.length && !either[i]) i++;
            result += text.slice(from, i);
        }
    }
    return result;
}


/**
 * The text with every credential in it hidden. Safe to call on any text of any length, any number of times (hiding twice changes nothing more); text
 * with no credential in it comes back unchanged, character for character (invisible characters are only taken out when a credential was found
 * around them: a joiner inside an emoji sequence stays).
 */
export function hideSecrets(text: string): string {
    if (typeof text !== 'string' || text.length < 4) return text;
    // A key split by invisible characters is read without them; the text is only changed when something was found
    const first = readableWithInserts(text, false);
    const asItStands = hideReading(text, first.copy, first.inserts);
    if (!/[^\x00-\x7F]/.test(first.copy)) return asItStands;
    // A key broken in the middle by a few non-ASCII letters is read once more with those letters taken out; a stretch is hidden if either reading hides it (taking the letters out can also glue an ASCII word
    // to a key that follows them, so that its prefix no longer begins a word: the reading with the letters in is the one that finds it then)
    const second = readableWithInserts(text, true);
    if (!second.interrupted) return asItStands;
    const withoutLetters = hideReading(text, second.copy, second.inserts);
    if (withoutLetters === asItStands) return asItStands;
    const maskStands = maybeHidden(text, asItStands);
    const maskWithout = maybeHidden(text, withoutLetters);
    if (maskStands && maskWithout) {
        const either = Uint8Array.from(maskStands);
        for (let i = 0; i < either.length; i++) if (maskWithout[i]) either[i] = 1;
        return hiddenWhere(text, either);
    }
    // The readings cannot be laid over the text: the one that shows less is kept, with everything from where they first differ to where they last differ hidden in it
    const showing = (out: string): number => out.split(HIDDEN).join('').length;
    const [shows, other] = showing(withoutLetters) <= showing(asItStands) ? [withoutLetters, asItStands] : [asItStands, withoutLetters];
    return hiddenBetweenDifferences(shows, other);
}

/** One reading of a text: what is hidden in its copy (`plain`), with the letters of the writing given back where the text stays visible (`text` comes back as it was when nothing is hidden). */
function hideReading(text: string, plain: string, inserts: Insert[]): string {
    // A key block is read over the whole text, before it is cut in pieces: a block longer than a piece must not show its body in the second one
    const whole = replaceAll(plain, PRIVATE_KEY);
    let hidden = '';
    // What the last piece ended in, for the next one (see contextAtEnd)
    let carry = '';
    for (let from = 0; from < whole.length; ) {
        let to = Math.min(whole.length, from + PIECE);
        // Cut at the last blank of the piece, so a key (which holds none) is never cut in two; one long run with no blank is cut where it is
        if (to < whole.length) {
            const blank = Math.max(whole.lastIndexOf(' ', to), whole.lastIndexOf('\n', to));
            if (blank > from) to = blank;
            else {
                // No blank in the whole piece (a long text in a script that has none): never cut inside a run of a key's characters, move the cut back to where it begins
                const floor = Math.max(from + 1, to - KEY_REACH);
                let back = to;
                while (back > floor && KEY_CHAR.test(whole[back - 1]) && KEY_CHAR.test(whole[back])) back--;
                if (back > floor) to = back;
                else {
                    // A run of key-like characters longer than that: the piece is stretched to the end of the run instead (bounded), so a key that follows it is never cut
                    const cap = Math.min(whole.length, to + PIECE);
                    let forward = to;
                    while (forward < cap && KEY_CHAR.test(whole[forward])) forward++;
                    if (forward < cap) to = forward;
                }
            }
            // Never cut inside a password's quoted value: the cut moves back to where its label begins (a value longer than a piece is read from its label in the next one)
            // (the character after the cut is read with the piece: a quote that ends the piece is closed or not by what follows it)
            const open = new QuotedPasswordWatch().update(whole.slice(from, to + 1));
            if (open > 0) to = from + open;
            // Never cut between a credential word (or an opened key block) and what follows it: the cut moves back to where that begins
            const unsafe = unsafeFrom(whole.slice(from, to));
            if (unsafe > 0) to = from + unsafe;
            // Never cut inside a backup code of a list that goes on (a list with no blanks has no better place): the cut moves back to the separator before it
            if (whole[to] && /[A-Za-z0-9]/.test(whole[to - 1]) && /[A-Za-z0-9]/.test(whole[to])) {
                const head = carry + whole.slice(from, to);
                const listEnd = codeListEnd(head);
                const inCode = listEnd >= 0 ? /[-,;*•][A-Za-z0-9-]{0,10}$/.exec(head) : null;
                if (inCode && inCode.index + 1 > carry.length && listEnd >= head.length - 12) to = from + inCode.index + 1 - carry.length;
            } else if (whole[to] && /[,;*•]/.test(whole[to]) && /[A-Za-z0-9]/.test(whole[to - 1])) {
                // The cut falls right before a separator, which would begin the next piece (`backup codes:,10001…` is no list): the separator stays with the code before it
                const head = carry + whole.slice(from, to);
                if (codeListEnd(head) === head.length) to += 1;
            }
        }
        const piece = whole.slice(from, to);
        // What the piece before ended in (a credential word, or a list of codes that goes on) is put in front of this one while it is read, and taken off again
        const read = carry + piece;
        const shown = carry ? hidePiece(carry) : '';
        const both = carry ? hidePiece(read) : hidePiece(piece);
        hidden += carry ? (both.startsWith(shown) ? both.slice(shown.length) : hidePiece(piece)) : both;
        // A password's quoted value that goes on in the next piece is carried with its label (its words must not show for want of it); otherwise what contextAtEnd says
        carry = to < whole.length ? openQuoteCarry(`${read}${whole[to]}`) || contextAtEnd(read, !/\s/.test(whole[to])) : '';
        from = to;
    }
    return hidden === plain ? text : withWritingBack(plain, hidden, inserts);
}

/** Where the last list of backup codes in a text ends (-1 when there is none). */
function codeListEnd(text: string): number {
    let end = -1;
    for (const found of text.matchAll(CODE_LIST)) end = (found.index ?? 0) + found[0].length;
    return end;
}
/** How many characters of a credential word's own words are carried into the next piece of a long text. */
const CARRY_REACH = 140;
/**
 * What the next piece of a long text needs in front of it so a secret that goes on across the cut is still read with its label: the credential word and the marks
 * after it when the piece ends in them (or in the run that follows them, which goes on), or the label of a list of codes that goes on. Empty when the cut is clean.
 */
function contextAtEnd(read: string, goesOn: boolean): string {
    // A list of backup codes that reaches the end of the piece goes on in the next one, which begins with more codes and no label
    const listEnd = codeListEnd(read);
    // (a cut inside a code leaves a piece of one at the end, which is no code yet: what is left after the list may be such a piece when the text goes on)
    if (listEnd >= 0 && (goesOn ? /^(?:[\s,;]|and|or|[-*•])*[A-Za-z0-9-]{0,10}$/i : /^(?:[\s,;]|and|or|[-*•])*$/i).test(read.slice(listEnd))) return 'backup codes:';
    // A piece that ends in the label of such a list, or in its first word (the codes run on with no blank, so the cuts came at the blanks of the label): the list is still to come
    const labelEnd = CODE_LABEL_END.exec(read);
    if (labelEnd) return labelEnd[0];
    // A piece that is only a credential word and its marks (a label at the start of a text whose value is one long run with no blank)
    if (read.length <= TRIGGER_REACH && holdFrom(read) === 0) return read;
    if (!goesOn) return '';
    // A run that goes on across the cut: its credential word (when it is just before it, or at its start) is carried with it
    const runAt = Math.max(read.lastIndexOf(' '), read.lastIndexOf('\n'), read.lastIndexOf('\t')) + 1;
    const scanFrom = Math.max(0, runAt - CARRY_REACH);
    const window = read.slice(scanFrom, Math.min(read.length, runAt + 40));
    let label = '';
    for (const found of window.matchAll(TRIGGER)) {
        const at = scanFrom + (found.index ?? 0);
        label = read.slice(at, Math.max(runAt, at + found[0].length + 1));
    }
    return label;
}

/**
 * A reply that is written piece by piece (the map's streamed chat): what has come so far is read as one text, and only what ends at a blank is let
 * out, so a key that arrives in two pieces is never shown in the first. The words held back come out with the next piece or at the end. What was
 * let out is never taken back: if a later piece shows that earlier words held a secret (it cannot for any pattern here, which all look back), the
 * rest waits for the end, where the reply's final text replaces everything.
 */
/** Whether a last word, with its sentence marks taken off, may still become a key, a token or a code with what comes next. */
function couldBeginSecret(word: string): boolean {
    // A long run with no blank is read by its end (a key is short; a run of 60,000 letters is read in the same time as one of 200)
    const tail = word.length > 200 ? word.slice(-200) : word;
    let end = tail.length;
    while (end > 0 && '.,;:!?)"\'”’]'.includes(tail[end - 1])) end--;
    const bare = tail.slice(0, end);
    if (!bare) return false;
    if (/[\d_\-@=\\٠-٩]/u.test(bare) || bare.includes('…') || bare.includes('...')) return true;
    // A short lowercase word may be the first part of a made-up key prefix (`pl` of `pl_7Hq2Xk9`, and its first letter `p`): it waits for the next piece
    // (one that ends in a sentence mark is finished: `pl.` is not the start of `pl_7Hq2Xk9`)
    if (/(?:^|[^A-Za-z0-9_@./\-])[a-z]{1,6}$/.test(tail)) return true;
    // A word that begins like a provider's key (`AKIA…`, `AIza…`, `SG.…`) waits for its end: its first characters are already a leak
    // (also after the marks that open a word: `(AIza`, `"AIza`, a Markdown `*AIza`, where the key's first character is the one after them)
    const start = bare.replace(/^[("'“‘`\[{<*]+/u, '');
    return start !== '' && KEY_STARTS.some((prefix) => prefix.startsWith(start) || start.startsWith(prefix));
}
/** (`eyJ` begins every sign-in token: its first part is public but it is held with the rest, as a token is read whole) */
const KEY_STARTS: readonly string[] = [...STRICT_PREFIXES, ...LOOSE_PREFIXES, 'eyJ'];

/** The words and marks after which a secret may follow: a credential word, a header scheme, a link's `://`, a key block, a code word. */
const TRIGGER =
    /(?<![\p{L}\p{N}])(?:api[ _-]?keys?|access[ _-]?keys?|secret[ _-]?keys?|private[ _-]?keys?|keys?|tokens?|secrets?|passw[o0]rds?|passwd|pwd|passcode|passwort|contrase[ñn]as?|mot de passe|senha|wachtwoord|credentials?|bearer|basic|authorization|otp|codes?|pin|c[oó]digo)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:pass|pw)(?=\s{0,3}[:=])|مفتاح|كلمة|رمز|كود|:\/\/|-----BEGIN/giu;
/** How far a secret may run after its trigger (a key, a token, a header value): the text since a trigger is held back for this long. */
const TRIGGER_REACH = 120;
/** A link's login may run 200 characters before its `@` (URL_LOGIN): its text is held that long. */
const LINK_REACH = 210;
/** A run of digits (or a digit with a dash or space inside) that may be a code, whose words can come after it ("482913 is your verification code"). */
const DIGIT_RUN = /\p{Nd}[\p{Nd}\- ]{2,}\p{Nd}|\p{Nd}{4,}/gu;
/** How far after a digit run its words may come. */
const DIGIT_REACH = 160;

/** Where a piece of a long text must not be cut: before an opened key block, or before a credential word whose value has not come yet (0 when it can be cut anywhere). */
function unsafeFrom(text: string): number {
    const begin = text.lastIndexOf('-----BEGIN');
    if (begin > 0 && text.indexOf('-----END', begin) === -1) return begin;
    const cut = holdFrom(text);
    return cut > 0 && cut < text.length ? cut : 0;
}

/** Where the part of `text` that is not yet safe to show begins (the length of the text when all of it is). */
function holdFrom(text: string, wordStart?: number): number {
    // (the last blank is looked for in the last stretch only: the work for each piece must not grow with a long reply that has no blank)
    const tailAt = Math.max(0, text.length - 400);
    const tailText = tailAt > 0 ? text.slice(tailAt) : text;
    const blankIn = Math.max(tailText.lastIndexOf(' '), tailText.lastIndexOf('\n'), tailText.lastIndexOf('\t'));
    // (a reply that is read piece by piece knows where its last word begins, however long that word is: a key with no blanks is held from its first character)
    const blank = wordStart !== undefined ? wordStart : blankIn >= 0 ? tailAt + blankIn + 1 : tailAt;
    let from = couldBeginSecret(text.slice(blank)) ? blank : text.length;
    // What follows a trigger or a run of digits may still turn out to be a secret: it waits until enough has come after it
    const window = text.slice(-(LINK_REACH + 40));
    const base = text.length - window.length;
    for (const found of window.matchAll(TRIGGER)) {
        const at = base + (found.index ?? 0);
        if (text.length - at <= (found[0] === '://' ? LINK_REACH : TRIGGER_REACH)) from = Math.min(from, at);
    }
    // Digits wait with whatever is held after them: their words (`... is your code`) are among it, and are not in sight until it is let out
    const heldAt = from;
    for (const found of window.matchAll(DIGIT_RUN)) {
        const at = base + (found.index ?? 0);
        if (heldAt - at <= DIGIT_REACH) from = Math.min(from, at);
    }
    // A hold that begins inside a word begins at the word: the start of a key is never let out while its digits are held
    if (wordStart !== undefined && from > wordStart && from < text.length) from = wordStart;
    else for (let back = 0; from > 0 && from < text.length && back < 200 && !/\s/.test(text[from - 1]); back++) from--;
    return from;
}

/** A streamed reply longer than this is read with a window of context, not whole, so the work for each piece does not grow with the reply (reading it whole at every piece is quadratic). */
const LONG_REPLY = 3_000;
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
    /** Where each `-----BEGIN` is in the raw text (found as it comes in, so a long reply is not searched again at every piece). */
    private begins: number[] = [];
    /** Where the last word of the raw text begins (after the last blank). */
    private wordStart = 0;
    /** Finds a password's quoted value that is still open: its words are held from its label until the quote that ends it comes. */
    private quoted = new QuotedPasswordWatch();
    /** `backup codes: ` while a list of backup codes reaches the end of what was shown (the list's label may be far behind the window a long reply is read with), else empty. */
    private listLabel = '';

    /** The piece to show for this one (empty when it is all held back). */
    push(piece: string): string {
        const before = this.raw.length;
        this.raw += piece;
        for (let i = piece.length - 1; i >= 0; i--) {
            if (/\s/.test(piece[i])) {
                this.wordStart = before + i + 1;
                break;
            }
        }
        for (let at = this.raw.indexOf('-----BEGIN', Math.max(0, before - 9)); at !== -1; at = this.raw.indexOf('-----BEGIN', at + 1)) {
            if (!this.begins.includes(at)) this.begins.push(at);
        }
        if (this.lost) return '';
        // The line of what may be shown can move back when later words reveal a trigger (a last word that now holds a digit): what is out stays out, nothing more is let out until the line is past it again
        let cut = holdFrom(this.raw, this.wordStart);
        const open = this.quoted.update(this.raw);
        if (open >= 0 && open < cut) cut = open;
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
        this.begins = [];
        this.wordStart = 0;
        this.quoted = new QuotedPasswordWatch();
        this.listLabel = '';
        this.listCodesAt = 0;
    }

    /** Where the first code of that list is in the raw text (the window of a long reply begins there, so it never begins inside the label). */
    private listCodesAt = 0;

    /** Where the codes of a list of backup codes that reaches the end of this text begin in it (its codes go on in what comes next, with no label of their own); -1 when no list does. */
    private static listGoesOn(read: string): number {
        let end = -1;
        let codesAt = -1;
        for (const found of read.matchAll(CODE_LIST)) {
            end = (found.index ?? 0) + found[0].length;
            codesAt = (found.index ?? 0) + found[1].length;
        }
        return end >= 0 && /^(?:[\s,;]|and|or|[-*•])*[A-Za-z0-9-]{0,10}$/i.test(read.slice(end)) ? codesAt : -1;
    }

    private show(text: string): string {
        if (text.length > LONG_REPLY) {
            // What was shown ends in a hidden key and the run goes on: the rest of that key is no more shown than its start was, whether or not its label is still in the window
            if (this.out.endsWith(HIDDEN)) {
                let from = this.shownRaw;
                while (from < text.length && CREDENTIAL_CHAR.test(text[from])) from++;
                this.shownRaw = from;
                if (from >= text.length) return '';
            }
            // Read from a little before what was already shown, so the words before a secret are in sight; only what is new is let out
            let start = Math.max(0, this.shownRaw - CONTEXT_BACK);
            // (a run with no blank for a long way is read from where the window begins, not from its start: the work must not grow with the run)
            if (start > 0) {
                const back = text.slice(Math.max(0, start - CONTEXT_BACK), start);
                const blankIn = Math.max(back.lastIndexOf(' '), back.lastIndexOf('\n'));
                if (blankIn >= 0) start = Math.max(0, start - CONTEXT_BACK) + blankIn + 1;
            }
            // A list of backup codes that was still going when the last piece was shown is read with its label in front, so its codes are hidden although the label is out of the window
            const lead = this.listLabel;
            // (the window of such a list begins at its first code, not inside its label, which would be no label)
            if (lead && this.listCodesAt > start && this.listCodesAt <= this.shownRaw) start = this.listCodesAt;
            else if (lead && start > this.listCodesAt) {
                // The window falls inside the list: it begins at a whole code, not inside one or at the word between two (`and`, `or`), so the label in front of it is read as one of a list
                if (start < this.shownRaw && /[A-Za-z0-9]/.test(text[start - 1]) && /[A-Za-z0-9]/.test(text[start])) {
                    const next = /[\s,;*•-]/.exec(text.slice(start, Math.min(this.shownRaw, start + 14)));
                    if (next) start += next.index + 1;
                }
                const gap = /^(?:[\s,;]|and(?![A-Za-z0-9])|or(?![A-Za-z0-9])|[-*•])+/i.exec(text.slice(start, this.shownRaw));
                if (gap) start += gap[0].length;
            }
            // (a key block that began further back still wins: it is read from its first line, below)
            // A key block that began before the window and is not closed yet, or that closes in text not shown yet, is read from its first line, whatever its length
            let begin = -1;
            for (let i = this.begins.length - 1; i >= 0; i--) {
                if (this.begins[i] <= this.shownRaw) {
                    begin = this.begins[i];
                    break;
                }
            }
            if (begin >= 0 && begin < start) {
                const end = text.indexOf('-----END', begin);
                if (end === -1 || end >= this.shownRaw) start = begin;
            }
            const shownBefore = hideSecrets(lead + text.slice(start, this.shownRaw));
            const hidden = hideSecrets(lead + text.slice(start));
            if (!hidden.startsWith(shownBefore)) {
                this.lost = true;
                return '';
            }
            const codesAt = StreamHider.listGoesOn(lead + text.slice(start));
            this.listLabel = codesAt >= 0 ? 'backup codes: ' : '';
            if (codesAt >= lead.length) this.listCodesAt = start + codesAt - lead.length;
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
        const codesAt = StreamHider.listGoesOn(text);
        this.listLabel = codesAt >= 0 ? 'backup codes: ' : '';
        if (codesAt >= 0) this.listCodesAt = codesAt;
        return more;
    }
}

/** Whether the text holds anything `hideSecrets` would hide. */
export function holdsSecret(text: string): boolean {
    return hideSecrets(text) !== text;
}

/**
 * A question card's words (its title, and each choice's label and line) with every credential hidden. An approval card is left as it is: it shows exactly
 * what will be sent. Anything that is not a question card comes back as it is (the same object when nothing changed).
 */
export function hideSecretsInAsk<T>(field: T): T {
    if (!field || typeof field !== 'object') return field;
    const card = field as Record<string, unknown>;
    if (card.kind !== 'question') return field;
    let changed = false;
    const next: Record<string, unknown> = { ...card };
    const clean = (value: unknown): unknown => {
        if (typeof value !== 'string') return value;
        const cleaned = hideSecrets(value);
        if (cleaned !== value) changed = true;
        return cleaned;
    };
    next.title = clean(card.title);
    if (Array.isArray(card.choices)) {
        next.choices = card.choices.map((choice) => {
            if (!choice || typeof choice !== 'object') return choice;
            const one = choice as Record<string, unknown>;
            return { ...one, label: clean(one.label), ...(one.line !== undefined ? { line: clean(one.line) } : {}) };
        });
    }
    return changed ? (next as T) : field;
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
    const ask = content['universe.ask'];
    if (ask) {
        const cleanedAsk = hideSecretsInAsk(ask);
        if (cleanedAsk !== ask) {
            next['universe.ask'] = cleanedAsk;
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
