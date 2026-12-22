/**
 * Keeps secrets out of anything that leaves the bot server as words for people or for logs: the step label of a computer job (it reaches Orbit, the
 * person's screen and Activity), the computer's own sentence about why it could not go on, and the logs of the runner.
 *
 * A machine's tools show raw commands, and a raw command carries what the machine was given to run it: the job's own key in an environment assignment
 * (`T=cjt_… curl …`), an `Authorization: Bearer …` header, a `-H` header, a URL with a password in it. Every such part is hidden; and a label that is
 * a raw command at all is said as a plain description instead.
 */

export const HIDDEN = '[hidden]';

/** What a label says when the machine's step is a command: a plain description, never the command. */
export const PLAIN_STEP = 'Working on the computer';

/** Tokens that are secrets by their shape: Universe's job keys (`cjt_…`), provider keys (`sk-…`), GitHub, Slack and AWS style tokens. (A sign-in token, a JWT, is found by `jwtRanges`.) */
export const KNOWN_TOKENS = /\b(?:cjt_[A-Za-z0-9_-]{6,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})/g;

const isTokenChar = (code: number): boolean =>
    (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 45;

/**
 * Where the sign-in tokens (JWTs: `eyJ…` header, dot, payload, dot, signature, each part at least 8 letters, digits, `_` or `-`) are in a text, with no top size on any part (a header can hold a
 * certificate chain, a signature is as long as its key). Read run by run, each run once: a regular expression would try again at every `eyJ` in a run such as `eyJ-eyJ-…` and read the whole run
 * each time before it found no dot (a quadratic read: 64K characters held the bot server for about 1.6 s). The parts are runs, so a token is the earliest `eyJ` that begins a word (or follows a dash)
 * in the run before the first dot, and nothing in that run can make a token if the dots and the sizes that follow do not.
 */
export function jwtRanges(text: string): Array<[number, number]> {
    const found: Array<[number, number]> = [];
    const length = text.length;
    const runEnd = (from: number): number => {
        let at = from;
        while (at < length && isTokenChar(text.charCodeAt(at))) at++;
        return at;
    };
    for (let at = 0; at < length; ) {
        if (!isTokenChar(text.charCodeAt(at))) {
            at++;
            continue;
        }
        const runStart = at;
        const headerEnd = runEnd(runStart);
        at = headerEnd;
        if (text.charCodeAt(headerEnd) !== 46) continue;
        const payloadEnd = runEnd(headerEnd + 1);
        if (payloadEnd - (headerEnd + 1) < 8) continue;
        const signatureEnd = text.charCodeAt(payloadEnd) === 46 ? runEnd(payloadEnd + 1) : payloadEnd;
        if (text.charCodeAt(payloadEnd) !== 46 || signatureEnd - (payloadEnd + 1) < 8) {
            // A payload and its signature with no header in front (`key.eyJ….sig`): the part a key left behind when it was cut at the dot
            if (runStart > 0 && text.charCodeAt(runStart - 1) === 46 && headerEnd - runStart >= 11 && text.startsWith('eyJ', runStart)) {
                found.push([runStart, payloadEnd]);
                at = payloadEnd;
            }
            continue;
        }
        // The header needs eight characters after `eyJ`; the token begins where a word does (the start of the run, or after a dash)
        for (let start = runStart; start + 11 <= headerEnd; start++) {
            if (text.startsWith('eyJ', start) && (start === runStart || text.charCodeAt(start - 1) === 45)) {
                found.push([start, signatureEnd]);
                at = signatureEnd;
                break;
            }
        }
    }
    return found;
}

/** `Authorization: Bearer x`, `Authorization: Basic x`, `Bearer x`, with or without quotes around the header. */
const AUTH_HEADER = /\b(Authorization|Proxy-Authorization)\s*[:=]\s*(?:Bearer|Basic|Token)?\s*(?:\\[\s\S]|[^\s'"\\])+/gi;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/g;

// curl's short flags that take no value: `-sH` and `-sSLH` are `-H` joined to them (other letters in front, `-dH`, `-rH`, are other commands' flags)
const CURL_FLAGS = "[#0-9aBfgGiIjJklLMnNOpqRsSvVZh]";

/**
 * A URL with credentials in it: `https://user:pass@host`, `https://token@host`. Read from where `urlCredentialSpans` says a scheme begins (it is not found by trying every letter: every letter of a long run
 * of `a.a.a.` or `sk-sk-` would start a try that read the whole run before it found no `://`, a quadratic read of about a second for 64K characters).
 */
// The login ends at `/`, `?` or `#` when no `:` came before it (`https://host.test?alice@example.test` has no login); a login with a `:` (user:password) may hold `?` and `#`, for a password that holds them is still a password
// A host and a port before a query that holds an `@` (`https://example.test:8443?alice@example.test`) are hidden with it: the end of a login cannot be told from the end of a port (a password may begin with
// digits and hold a raw `?` or `#`: `postgres://app.user:1234?x@host`), and a login shown in part is a leak. Hiding the host is the price (a vote of GPT and the auditor, 9 Dec).
const URL_CREDENTIALS_AT = /([A-Za-z][A-Za-z0-9+.-]*:\/\/)(?:[^\s/?#@'":]*:[^\s/@'"]*|[^\s/?#@'":]+)@/y;
/** A run of the characters a scheme is made of that is followed by `://`, found once from its first character (a start inside a run is never tried). */
const SCHEME_RUN = /(?<![A-Za-z0-9+.-])[A-Za-z0-9+.-]+(?=:\/\/)/g;

/** Where a shell assignment `NAME=` begins (an environment variable given to a command, or a query parameter); its value is read by `endOfShellWord`. */
const ASSIGNMENT_START = /(^|[\s;&|?(])(['"]?)([A-Za-z_][A-Za-z0-9_]*)=/g;

/**
 * Where the value that starts at `from` ends in `text` (which has its line continuations taken out, as Bash does before it reads a word), read as the shell
 * reads one word: plain characters, an escaped character (`two\ words`, `a\"b`, a lone
 * backslash at the end, a backslash before a line break), a double-quoted part (escapes inside it), a single-quoted part, an ANSI-C quoted part
 * (`$'it\'s'`), a command substitution (`$(…)` with its own quotes, parentheses and comments, `$((…))`, backticks), a `${…}` expansion and an array
 * `(…)`, any of them joined (`a"b c"d`).
 *
 * Where the end cannot be told for sure, the value runs to the end of the text and nothing of it is left showing: a quote, a substitution, a brace or a
 * parenthesis that is never closed; a here-document (`<<EOF`), whose body is free text; a `case` inside a substitution, whose patterns hold a `)` that
 * closes nothing. A `#` that begins a word inside `$(…)` starts a comment to the end of its line, and nothing in it (a `)`, a quote) closes or opens anything;
 * a `#` anywhere else (inside quotes, `$#`, `${#x}`, in the middle of a word) is an ordinary character.
 */
function endOfShellWord(text: string, from: number, origin: number[], shared?: { left: number }): number {
    const end = text.length;
    // One work budget for the whole value, across every scan inside it: a value of a few hundred characters that holds expansions inside expansions inside
    // double quotes could otherwise be scanned over and over (a scan that has to try two readings reads what is inside each of them once for each reading,
    // so every level doubles the work) and hold the bot server's event loop. When it runs out, the end cannot be told: the rest of the value is hidden
    // `shared` is one budget for every read in a text (every assignment, every glued header): without it a text of many short values, each of them a deep nest, would
    // get a fresh budget for each, and the work would be the budget times the number of values
    const meter = shared ?? { left: Math.max(2000, 12 * (end - from)) };
    const spend = (): void => {
        if (--meter.left < 0) throw OUT_OF_WORK;
    };
    // Where a line continuation was taken out, a physical line ended: a comment does not go on past it, and what follows it begins a line
    const cut = (index: number): boolean => index > 0 && origin[index] > origin[index - 1] + 1;
    const lineStarts = new Set<number>();
    // The character at `at` is escaped by a backslash before it (an odd run of them): `\ #` is one word, not a blank and a comment
    const escapedAt = (at: number): boolean => {
        // A line break is never escaped here: the continuations are out of the text, so a backslash left before one ends a comment's line, and continues nothing
        if (text[at] === '\n') return false;
        let run = 0;
        while (at - 1 - run >= 0 && text[at - 1 - run] === '\\') run++;
        return run % 2 === 1;
    };
    // The character before `at` begins a new word (as in Bash, where `#` starts a comment only then): the start of the text, a blank or line break, or one
    // of `; & | ( ) < >`, none of them escaped
    const wordStart = (index: number): boolean => index === 0 || lineStarts.has(index) || (/[\s;&|()<>]/.test(text[index - 1]) && !escapedAt(index - 1));
    // After a `<<` that is a here-document (not the `<<<` here-string)
    const heredocAt = (at: number): boolean => text[at] === '<' && text[at + 1] === '<' && text[at + 2] !== '<' && text[at - 1] !== '<';
    const quoted = (start: number, quote: '"' | "'", ansi = false): number => {
        // `start` is the character after the opening quote; returns the index after the closing quote (or the end)
        let i = start;
        while (i < end) {
            spend();
            const c = text[i];
            if ((quote === '"' || ansi) && c === '\\') i += 2;
            else if (c === quote) return i + 1;
            else if (quote === '"' && c === '$' && (text[i + 1] === '(' || text[i + 1] === '{')) i = nested(i + 1);
            else if (quote === '"' && c === '`') i = backticks(i + 1);
            else i++;
        }
        return end;
    };
    const backticks = (start: number): number => {
        let i = start;
        while (i < end) {
            spend();
            if (text[i] === '\\') i += 2;
            else if (text[i] === '`') return i + 1;
            else if (heredocAt(i)) return end;
            else i++;
        }
        return end;
    };
    // `open` is the index of a `[` that follows a name (`a[`, `echodo[[`): Bash reads what is up to the matching `]` as one word, a `)` or a blank in it
    // included (the subscript of an array assignment, read wherever a command may begin). Returns the index after the `]`, or the end when there is none
    const subscript = (open: number): number => {
        let depth = 1;
        let i = open + 1;
        while (i < end) {
            spend();
            const c = text[i];
            if (c === '\\') i += 2;
            else if (c === "'") i = quoted(i + 1, "'");
            else if (c === '"') i = quoted(i + 1, '"');
            else if (c === '`') i = backticks(i + 1);
            else if (c === '$' && (text[i + 1] === '(' || text[i + 1] === '{')) i = nested(i + 1);
            else if (c === '[') {
                depth++;
                i++;
            } else if (c === ']') {
                depth--;
                i++;
                if (depth === 0) return i;
            } else i++;
        }
        return end;
    };
    // `open` is the index of the first `(` of a `$((`. Bash reads it as arithmetic only when what follows the two parentheses holds balanced parentheses up to
    // a `)` that is IMMEDIATELY followed by another `)` (no comment, here-document or `case` in it: `<<` is a shift there); otherwise it is a command
    // substitution that begins with a subshell. Returns the index after the `))`, or null when it is not arithmetic, or the end when no `)` closes it at all
    const arithmetic = (open: number): number | null => {
        let depth = 0;
        let i = open + 2;
        while (i < end) {
            spend();
            const c = text[i];
            if (c === '\\') i += 2;
            else if (c === "'") i = quoted(i + 1, "'");
            else if (c === '"') i = quoted(i + 1, '"');
            else if (c === '`') i = backticks(i + 1);
            else if (c === '$' && (text[i + 1] === '(' || text[i + 1] === '{')) i = nested(i + 1);
            else if (c === '(') {
                depth++;
                i++;
            } else if (c === ')') {
                if (depth > 0) {
                    depth--;
                    i++;
                } else return text[i + 1] === ')' ? i + 2 : null;
            } else i++;
        }
        return end;
    };
    // `open` is the index of the `(` or `{` after a `$`; returns the index after its balanced close (or the end)
    const nested = (open: number): number => {
        spend();
        if (text[open] === '(' && text[open + 1] === '(') {
            const asArithmetic = arithmetic(open);
            if (asArithmetic !== null) return asArithmetic;
        }
        return command(open);
    };
    const command = (open: number): number => {
        const stack: string[] = [text[open] === '(' ? ')' : '}'];
        let i = open + 1;
        while (i < end && stack.length > 0) {
            spend();
            const c = text[i];
            const inCommand = stack[stack.length - 1] === ')';
            if (c === '\\') i += 2;
            else if (c === "'") i = quoted(i + 1, "'");
            else if (c === '"') i = quoted(i + 1, '"');
            else if (c === '$' && text[i + 1] === "'") i = quoted(i + 2, "'", true);
            else if (c === '`') i = backticks(i + 1);
            else if (inCommand && c === '#' && wordStart(i)) {
                // A comment: to the end of its physical line, whatever it holds (a backslash at its end continues nothing: the line after it is a line of its
                // own). No line end after it: it runs to the end, and so does the value
                let lineEnd = i + 1;
                while (lineEnd < end && text[lineEnd] !== '\n' && !cut(lineEnd)) lineEnd++;
                // What is read is paid for, however long the line: a substitution read twice (as arithmetic, then as a command) reads the comment twice
                meter.left -= lineEnd - i;
                if (meter.left < 0) throw OUT_OF_WORK;
                if (lineEnd >= end) return end;
                if (text[lineEnd] !== '\n') lineStarts.add(lineEnd);
                i = lineEnd;
            } else if (inCommand && heredocAt(i)) return end;
            else if (inCommand && c === 'c' && wordStart(i) && /^case\s/.test(text.slice(i, i + 5))) return end;
            else if (c === '$' && text[i + 1] === '(' && text[i + 2] === '(') i = nested(i + 1);
            else if (inCommand && c === '[' && /[A-Za-z0-9_]/.test(text[i - 1] ?? '')) i = subscript(i);
            else if (c === '(') {
                stack.push(')');
                i++;
            } else if (c === '{' && text[i - 1] === '$') {
                stack.push('}');
                i++;
            } else if (c === stack[stack.length - 1]) {
                stack.pop();
                i++;
            } else i++;
        }
        return stack.length > 0 ? end : i;
    };
    let i = from;
    try {
        // An array: `NAME=(a b)`
        if (text[i] === '(') i = nested(i);
        while (i < end) {
            spend();
            const c = text[i];
            if (c === '\\') i += 2;
            else if (c === '"' || c === "'") i = quoted(i + 1, c);
            else if (c === '$' && text[i + 1] === "'") i = quoted(i + 2, "'", true);
            else if (c === '`') i = backticks(i + 1);
            else if (c === '$' && (text[i + 1] === '(' || text[i + 1] === '{')) i = nested(i + 1);
            else if (/[\s&;|)]/.test(c)) break;
            else i++;
        }
    } catch (error) {
        // Out of work, or out of stack (a value that opens thousands of substitutions inside one another): the end cannot be told, the rest is hidden
        if (error !== OUT_OF_WORK && !(error instanceof RangeError)) throw error;
        return end;
    }
    return Math.min(i, end);
}

/** Thrown inside `endOfShellWord` when its work budget is spent. */
const OUT_OF_WORK = new Error('out of work');

/** A part of a text to say as something else, by its place in the original text. */
interface Span {
    start: number;
    end: number;
    text: string;
    /** An assignment: the one to give way when another pass found the same part (a base64 run that ends in `=` reads as an assignment, and its name is the secret). */
    weak?: true;
    /**
     * Where the part of the ORIGINAL text that `text` copies ends (it begins at `start`): the name of a header, a flag, a scheme or an assignment is said as it was
     * written. When any other secret found in the text touches that part, the copy would show it, so the union is hidden as a whole instead.
     */
    keepEnd?: number;
}

/**
 * Takes out the line continuations (a backslash before a line break, not itself escaped), keeping where each character of what is left stood. Not in a
 * comment: a `#` that begins a word (outside quotes) comments out the rest of its line, and a backslash at the end of that line continues nothing, so
 * the line break stays and the line after it begins a line of its own.
 */
function joinContinuations(text: string): { logical: string; at: number[] } {
    let logical = '';
    // The last character taken, kept apart: read out of `logical` (a string built by adding to it) it makes the engine flatten the string each time, a time with the square of the text's size on a run of comments
    let last = '';
    const at: number[] = [];
    let run = 0;
    let comment = false;
    let quote: '"' | "'" | null = null;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        const escaped = run % 2 === 1;
        if (comment) {
            // To the end of the physical line, whatever it holds
            if (c === '\n') comment = false;
            run = 0;
            logical += c;
            last = c;
            at.push(i);
            continue;
        }
        if (c === '\\') {
            run++;
            // A backslash that is not escaped and is followed by a line break is a continuation: it and the line break go
            if (run % 2 === 1 && text[i + 1] === '\n') {
                i++;
                run = 0;
                continue;
            }
        } else {
            run = 0;
            if (quote === null && c === '#' && !escaped && (last === '' || /[\s;&|()<>]/.test(last))) comment = true;
            else if (!escaped && (c === '"' || c === "'")) {
                if (quote === null) quote = c;
                else if (quote === c) quote = null;
            }
        }
        logical += c;
        last = c;
        at.push(i);
    }
    at.push(text.length);
    return { logical, at };
}

/**
 * The parts found by place or shape (a header, a flag, a URL's login, a key) that end in a quote, asked in the order the text is read: where the earliest of them that holds a position
 * (it begins before it and ends after it) ends. Kept in a heap by end, so the whole text is read once (every assignment set against every part took time with the square of the text's size).
 */
class QuotedParts {
    private readonly parts: Span[];
    private next = 0;
    private readonly ends: number[] = [];

    constructor(spans: Span[], text: string) {
        this.parts = spans.filter((one) => /["']$/.test(text.slice(one.start, one.end))).sort((a, b) => a.start - b.start);
    }

    /** Where the earliest part that holds `position` ends, or null when none does. Positions asked must not go back. */
    endHolding(position: number): number | null {
        const ends = this.ends;
        while (this.next < this.parts.length && this.parts[this.next].start < position) {
            ends.push(this.parts[this.next++].end);
            for (let at = ends.length - 1; at > 0; ) {
                const up = (at - 1) >> 1;
                if (ends[up] <= ends[at]) break;
                [ends[up], ends[at]] = [ends[at], ends[up]];
                at = up;
            }
        }
        // A part that ended at or before this position ends before any later one's start too
        while (ends.length > 0 && ends[0] <= position) {
            const last = ends.pop() as number;
            if (ends.length === 0) break;
            ends[0] = last;
            for (let at = 0; ; ) {
                let small = at;
                for (const child of [2 * at + 1, 2 * at + 2]) if (child < ends.length && ends[child] < ends[small]) small = child;
                if (small === at) break;
                [ends[small], ends[at]] = [ends[at], ends[small]];
                at = small;
            }
        }
        return ends.length > 0 ? ends[0] : null;
    }
}

/** Where a quoted string that is read from `from` ends: at its closing quote (not itself part of the value), or the end of the text when it never closes. A double-quoted string skips escaped characters. */
function endOfQuotedString(text: string, from: number, quote: string): number {
    for (let i = from; i < text.length; i++) {
        if (quote === '"' && text[i] === '\\') i++;
        else if (text[i] === quote) return i;
    }
    return text.length;
}

/** Every shell assignment in the text (and every query parameter): its value goes, the name stays. Read from the text as it was written. */
function assignmentSpans(text: string, quoted: QuotedParts): Span[] {
    const { logical, at } = joinContinuations(text);
    const spans: Span[] = [];
    const shared = { left: Math.max(2000, 12 * logical.length) };
    ASSIGNMENT_START.lastIndex = 0;
    for (let found = ASSIGNMENT_START.exec(logical); found !== null; found = ASSIGNMENT_START.exec(logical)) {
        // A name that opens a quoted string (`'P=secret'`, `\"pw=abc\"`): its value ends at the quote that closes the string, which stays
        const quote = found[2];
        const nameStart = found.index + found[1].length + quote.length;
        const valueStart = found.index + found[0].length;
        // Inside a quoted part its value ends where the part does: the text is read only that far, and what follows the part is read for assignments of its own
        const holder = quoted.endHolding(at[nameStart]);
        // The text is read only as far as the part that holds the name ends (where it is inside one): a quote in front of the name is a character of the part, so the
        // string it opens ends before the part does, whatever follows, and what follows is read for assignments of its own
        let limit = logical.length;
        if (holder !== null) {
            let low = valueStart;
            let high = at.length - 1;
            while (low < high) {
                const middle = (low + high) >> 1;
                if (at[middle] >= holder) high = middle;
                else low = middle + 1;
            }
            limit = low;
        }
        const readable = holder === null ? logical : logical.slice(0, limit);
        let end: number;
        // A quoted name is the start of a shell word (`'PASSWORD=hun'ter2`, `"TOKEN=$(printf "%s" x)"`): the word is read as the shell reads it (a quote inside a
        // substitution closes nothing, what is glued to the closing quote belongs to the word), and its closing quote stays
        let closing = '';
        if (quote !== '') {
            const opening = nameStart - 1;
            end = endOfShellWord(readable, opening, at, shared);
            if (end > valueStart && (readable[end - 1] === quote || readable.slice(valueStart, end).includes(quote))) {
                // The closing quote ends the word: it stays as it is written. Glued text after it goes with the value, and the quote is said in its place
                if (readable[end - 1] === quote) end--;
                else closing = quote;
            }
        } else end = endOfShellWord(readable, valueStart, at, shared);
        // The name is read from the joined text (a name can run across a continuation): joined, it can be a known key or a long opaque run that the original text
        // does not show whole to any pass, so it is looked at as it will be said, and a name that is one is not said
        const joinedIsSecret = nameIsSecret(found[3]);
        spans.push({ start: at[nameStart], end: holder === null ? at[end] : Math.min(at[end], holder), text: joinedIsSecret ? HIDDEN : `${found[3]}=${HIDDEN}${closing}`, weak: true, ...(joinedIsSecret ? {} : { keepEnd: at[valueStart] }) });
        ASSIGNMENT_START.lastIndex = Math.max(end, valueStart);
    }
    return spans;
}

/** Whether a name (an assignment's, as it is about to be said) is a secret by its shape: a known key or a long opaque run. */
function nameIsSecret(name: string): boolean {
    return new RegExp(KNOWN_TOKENS.source).test(name) || jwtRanges(name).length > 0 || new RegExp(LONG_OPAQUE.source).test(name);
}

/**
 * The credentials in URLs, as the pattern `\b([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@'"]+@` finds them (the same parts, said the same), in straight-line time: for each run of scheme characters that is
 * followed by `://`, the scheme begins at the first letter of the run that follows a non-word character (or the start of the text), and what follows `://` is read once.
 */
function urlCredentialSpans(text: string): Span[] {
    const spans: Span[] = [];
    SCHEME_RUN.lastIndex = 0;
    for (let run = SCHEME_RUN.exec(text); run !== null; run = SCHEME_RUN.exec(text)) {
        let from = -1;
        for (let i = 0; i < run[0].length && from < 0; i++) {
            if (!/[A-Za-z]/.test(run[0][i])) continue;
            const before = i === 0 ? text[run.index - 1] : run[0][i - 1];
            // A scheme begins after anything that is not a letter or a digit (an underscore in front of `https://` is no reason to leave the login showing)
            if (before === undefined || !/[A-Za-z0-9]/.test(before)) from = run.index + i;
        }
        if (from < 0) continue;
        URL_CREDENTIALS_AT.lastIndex = from;
        const found = URL_CREDENTIALS_AT.exec(text);
        if (found === null) continue;
        spans.push({ start: from, end: from + found[0].length, text: `${found[1]}${HIDDEN}@`, keepEnd: from + found[1].length });
        SCHEME_RUN.lastIndex = from + found[0].length;
    }
    return spans;
}

/** The flag of a header as the shell passes it to the command (what its quotes and backslashes were taken out of): `-H`, `-sH`, `--header`. */
const FLAG_AT_START = new RegExp(`^(?:-${CURL_FLAGS}*H|--header)`);
/** How much of a word is read to tell whether it begins with a header flag. */
const HEAD_LENGTH = 256;
const CAPPED_FLAGS = new RegExp(`^(?:-${CURL_FLAGS}*|--(?:h(?:e(?:a(?:d(?:er?)?)?)?)?)?)$`);
const HEAD_STEPS = 1024;
const SECOND_OF_FLAG = new RegExp(`[-H${CURL_FLAGS.slice(1, -1)}]`);
/** A quoted string at a position (`'…'`, `$'…'` with backslash escapes, `"…"` and `$"…"`), read in one pass. */
const QUOTED_STRING = /'[^']*'|\$'(?:[^'\\]|\\[\s\S])*'|\$?"(?:[^"\\]|\\[\s\S])*"/y;

/** The start of a word as the shell passes it on, with where each of its characters was written. */
interface WordHead {
    /** The characters of the word, at most `HEAD_LENGTH`, with empty quotes, quotes and backslashes taken out. */
    head: string;
    /** For each character of `head`, the index after it in the text, and the quote it was inside ('' when none). */
    after: number[];
    quoteOf: string[];
    /** Where the read stopped, and whether that is the end of the word (a blank, an operator or the end of the text). */
    end: number;
    ended: boolean;
    /** False when the word cannot begin with a header flag (it begins with anything but `-`, or `-` and a letter that is not a flag). */
    viable: boolean;
    /** Where the first character of the word is written (the empty quotes in front of it begin where the read did): a word that begins anywhere before it reads the same. */
    first: number;
}

/**
 * Reads the start of the word that begins at `from`. Empty quotes (`""`, `''`, `$""`, `$''`) and quotes round letters are taken out as the shell does; `\"` is a quote and `$-` is a
 * parameter, so neither is nothing. The read stops at the end of the word, after `HEAD_LENGTH` characters, or after `HEAD_STEPS` quotes and characters once the word has begun (a long
 * run of empty quotes in front of the word costs nothing more: `headerSpans` does not begin a word inside it).
 */
function headOfWord(text: string, from: number): WordHead {
    const word: WordHead = { head: '', after: [], quoteOf: [], end: from, ended: true, viable: true, first: from };
    let steps = 0;
    const take = (c: string, next: number, quote: string, token: number): boolean => {
        word.head += c;
        word.after.push(next);
        word.quoteOf.push(quote);
        if (word.head.length === 1) word.first = token;
        // The word begins `-`, and the next character is a flag letter or a second `-`: nothing else is worth reading
        return word.head.length === 1 ? c === '-' : word.head.length !== 2 || SECOND_OF_FLAG.test(c);
    };
    let i = from;
    while (i < text.length) {
        if (word.head.length >= HEAD_LENGTH || (word.head.length > 0 && ++steps > HEAD_STEPS)) {
            word.end = i;
            word.ended = false;
            return word;
        }
        const c = text[i];
        if (/[\s;&|()<>]/.test(c)) break;
        const token = i;
        if (c === '\\') {
            if (i + 1 >= text.length) break;
            if (!take(text[i + 1], i + 2, '', token)) return { ...word, viable: false };
            i += 2;
        } else if (c === "'" || c === '"' || (c === '$' && (text[i + 1] === "'" || text[i + 1] === '"'))) {
            const ansi = c === '$' && text[i + 1] === "'";
            const quote = c === '$' ? text[i + 1] : c;
            i += c === '$' ? 2 : 1;
            while (i < text.length && text[i] !== quote) {
                if (word.head.length >= HEAD_LENGTH) {
                    word.end = i;
                    word.ended = false;
                    return word;
                }
                // A backslash in `'…'` is itself; in `$'…'` it escapes anything; in `"…"` it escapes `"`, `\`, `$` and a backtick
                const escapes = text[i] === '\\' && i + 1 < text.length && quote !== "'" ? ansi || '"\\$`'.includes(text[i + 1]) : false;
                if (escapes) {
                    if (!take(text[i + 1], i + 2, quote, token)) return { ...word, viable: false };
                    i += 2;
                } else {
                    if (!take(text[i], i + 1, quote, token)) return { ...word, viable: false };
                    i++;
                }
            }
            if (i < text.length) i++;
        } else {
            if (!take(c, i + 1, '', token)) return { ...word, viable: false };
            i++;
        }
    }
    word.end = i;
    if (word.head.length === 0) word.first = i;
    return word;
}

/** Whether the character at `index` has a backslash in front of it that is not itself escaped (an odd number of backslashes stand right before it). */
function backslashedAt(text: string, index: number): boolean {
    let slashes = 0;
    for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) slashes++;
    return slashes % 2 === 1;
}

/**
 * Headers given to a command (`-H 'X-Api-Key: …'`, `--header "…"`, `-HX:a`, `"-HX: a"`, `-"H"X:'a b'`): the word the shell reads for the flag, and the word it reads for the value, are
 * found as the shell reads them (once each, in straight-line time), and the whole value goes, whatever it holds and whatever is glued to it. A word begins at the start of the text, after a
 * blank that no backslash escapes, or where a line continuation was taken out. It is a header when its flag stands alone and the next word is the value, or when a value is joined to the
 * flag (after `=`, a quote, or a header name and a colon: `-H:` is no header). The flag is said as it was written, the header (up to the end of its first quoted string, which is where an
 * assignment inside it ends) and the whole word it is part of are two parts.
 */
function headerSpans(text: string): Span[] {
    const { logical, at } = joinContinuations(text);
    const spans: Span[] = [];
    const shared = { left: Math.max(2000, 12 * logical.length) };
    for (let i = 0; i < logical.length; i++) {
        const blankBefore = i > 0 && /\s/.test(logical[i - 1]);
        const start = i === 0 || (blankBefore && !((logical[i - 1] === ' ' || logical[i - 1] === '\t') && backslashedAt(logical, i - 1))) || (!blankBefore && at[i] > at[i - 1] + 1);
        if (!start || /\s/.test(logical[i])) continue;
        const word = headOfWord(logical, i);
        // A flag cluster too long to read (`-sssss…`) may hold the `H` past the end of the read: it counts as a flag (fail closed)
        const real = word.viable ? FLAG_AT_START.exec(word.head) : null;
        const cluster = real === null && word.viable && !word.ended && CAPPED_FLAGS.test(word.head);
        const flag: string[] | null = real ?? (cluster ? ['-'] : null);
        if (flag === null) {
            // A word that begins inside the empty quotes in front of this one reads the same, and one that begins inside a word read as far as the read goes is not worth reading
            // again (a flag after a line continuation in a short word is, as in a long run of them it is not): they are not read again
            // (a read cut short is skipped only as far as its first blank: a blank inside a quote is a word start of its own, and a real flag may follow it)
            let stop = word.end;
            if (!word.ended) {
                for (let k = 0; k < word.head.length; k++) {
                    if (/[\s;&|()<>]/.test(word.head[k])) {
                        stop = word.after[k] - 1;
                        break;
                    }
                }
            }
            i = Math.max(i, word.ended ? word.first - 1 : stop - 1);
            continue;
        }
        const rest = word.head.slice(flag[0].length);
        // Where the flag ends as it was written: after the quote that closes round it, and the empty quotes that follow
        let flagEnd = word.after[flag[0].length - 1];
        const quote = word.quoteOf[flag[0].length - 1];
        let written = true;
        if (quote !== '') {
            if (logical[flagEnd] === quote) flagEnd++;
            else written = false;
        }
        while (written && (logical.startsWith('""', flagEnd) || logical.startsWith("''", flagEnd))) flagEnd += 2;
        let from: number;
        if (!word.ended) {
            // A flag with a word too long to read (a header name of 250 characters is no header name, but nothing it holds may show): the whole word goes
            from = i;
        } else if (rest === '') {
            // The flag alone: the next word is its value
            if (!/\s/.test(logical[word.end] ?? '')) {
                i = Math.max(i, word.first - 1);
                continue;
            }
            from = word.end;
            while (from < logical.length && /\s/.test(logical[from])) from++;
        } else if (written && (rest[0] === '=' || /^[^:]+:/.test(rest) || /^\$?['"]/.test(logical.slice(flagEnd, flagEnd + 2)))) {
            from = flagEnd;
        } else if (!written && /^[^:]+:/.test(rest)) {
            from = i;
        } else {
            // (a flag that begins no header: a word that begins inside the empty quotes in front of it reads the same, so none of them is read again)
            i = Math.max(i, word.first - 1);
            continue;
        }
        if (from >= logical.length) {
            i = Math.max(i, word.first - 1);
            continue;
        }
        let wordEnd = endOfShellWord(logical, from, at, shared);
        if (wordEnd <= from) {
            i = Math.max(i, word.first - 1);
            continue;
        }
        if (cluster || (!word.ended && rest === '' && /^(?:\$?""|\$?'')*$/.test(logical.slice(word.end, wordEnd)))) {
            // the `H` may stand past what was read: the next word may be its value
            let next = wordEnd;
            while (next < logical.length && /\s/.test(logical[next])) next++;
            if (next > wordEnd && next < logical.length) wordEnd = Math.max(wordEnd, endOfShellWord(logical, next, at, shared));
        }
        // The header ends with its first quoted string (what is glued to it is a part of its own)
        let valueEnd = wordEnd;
        if (from === flagEnd || rest === '') {
            QUOTED_STRING.lastIndex = from;
            const quoted = QUOTED_STRING.exec(logical);
            if (quoted !== null) valueEnd = Math.min(wordEnd, from + quoted[0].length);
        }
        const begin = at[i];
        const say = written ? `${text.slice(begin, at[flagEnd])} ${HIDDEN}` : `${flag[0]} ${HIDDEN}`;
        const keepEnd = written ? { keepEnd: at[flagEnd] } : {};
        // (a quoted string ends with its closing quote, not where the next character stands after a line continuation)
        spans.push({ start: begin, end: valueEnd < wordEnd ? at[valueEnd - 1] + 1 : at[wordEnd], text: say, ...keepEnd });
        if (wordEnd > valueEnd) spans.push({ start: begin, end: at[wordEnd], text: say, ...keepEnd });
        // The empty quotes in front of the flag were read with it: a word that begins inside them reads the same header, and is not read again. (A word that begins inside the quoted
        // value is read: the reader starts a word at every blank, in a quote or not, and a flag that is a part of the value for one reading may be a real header for the other. A value
        // that ends in a flag-like word, `-H "X: a -H" https://x`, hides what follows it: a quote that opens in a word hides to its end.)
        i = Math.max(i, word.first - 1);
        if (wordEnd >= logical.length) break;
    }
    return spans;
}

/** The parts of the text a pattern finds, each said as `say` makes it. `keep` is how much of the front of the match `say` copies as it was written. */
function spansOf(text: string, pattern: RegExp, say: (found: RegExpExecArray) => { start: number; text: string; keep?: number }): Span[] {
    const spans: Span[] = [];
    pattern.lastIndex = 0;
    for (let found = pattern.exec(text); found !== null; found = pattern.exec(text)) {
        const one = say(found);
        spans.push({ start: found.index + one.start, end: found.index + found[0].length, text: one.text, ...(one.keep === undefined ? {} : { keepEnd: found.index + one.start + one.keep }) });
        if (found[0].length === 0) pattern.lastIndex++;
    }
    return spans;
}

/** A long run of letters and digits with at least one digit (base64, hex, an id used as a secret) that is no word. */
const LONG_OPAQUE = /(?<![A-Za-z0-9+/_-])(?=[A-Za-z0-9+/_-]*\d)[A-Za-z0-9+/_-]{32,}={0,2}(?![A-Za-z0-9+/_-])/g;

/** The words that start a raw command (at the start of the label or of a part after `;`, `&`, `|`, `(`), and the shapes only a command has. */
const COMMAND_WORDS =
    /(^|[;&|(]\s*)(curl|wget|bash|sh|zsh|python3?|node|npm|npx|pnpm|yarn|sudo|cd|export|echo|cat|grep|sed|awk|chmod|chown|rm|mv|cp|ssh|scp|git|pip3?|apt(?:-get)?|docker|kill|pkill|nohup|xdotool|xclip|jq|tee|printf|eval|exec|env|source|ls|mkdir|touch|tar|unzip)(?=\s|$)/;
/** A command given by its path (`/usr/bin/python3 login.py …`, `./run.sh`, `~/bin/tool`, `../x`): the first word of the label, or of a part after `;`, `&`, `|`, `(`. */
const EXECUTABLE_PATH = /(^|[;&|(]\s*)(?:\.{0,2}\/|~\/)[^\s;&|()]+(?=\s|$)/;
const COMMAND_SHAPES = /&&|\|\||\$\(|`|\s\|\s|\s>>?\s|\s2>&?1|(^|\s)--?[A-Za-z][\w-]*(\s|=|$)|\\\n|\n/;

/**
 * Hides every part of the text that is a secret, by its place (a header, an assignment, a URL's credentials) or by its shape (a known key, a long opaque
 * run). Every part is found in the text as it was written, never in text another pass has changed (a pass that hid part of a quoted value would change
 * where the value ends); parts that touch are hidden together, said as the longest of them says it, and a shape that gives its name to an assignment says it.
 */
export function redactSecrets(text: string): string {
    const found: Span[] = [
        ...spansOf(text, AUTH_HEADER, (found) => ({ start: 0, text: `${found[1]}: ${HIDDEN}`, keep: found[1].length })),
        ...headerSpans(text),
        ...spansOf(text, BEARER, (found) => ({ start: 0, text: `${found[1]} ${HIDDEN}`, keep: found[1].length })),
        ...urlCredentialSpans(text),
        ...spansOf(text, KNOWN_TOKENS, () => ({ start: 0, text: HIDDEN })),
        ...jwtRanges(text).map(([start, end]): Span => ({ start, end, text: HIDDEN })),
        ...spansOf(text, LONG_OPAQUE, () => ({ start: 0, text: HIDDEN })),
    ];
    // An assignment that begins inside a part that ends in a quote (a `-H "Cookie: a=b"` header) is inside that quoted string: its value ends with the part, and the quote that closes the
    // string is not one that opens another (so what follows the part is read for assignments of its own)
    const spans: Span[] = [...found, ...assignmentSpans(text, new QuotedParts(found, text))];
    spans.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
    let out = '';
    let at = 0;
    for (let i = 0; i < spans.length; ) {
        let chosen = spans[i];
        // The union of the spans that overlap begins where the earliest of them does (they are sorted by start)
        const unionStart = chosen.start;
        let end = chosen.end;
        let j = i + 1;
        // Spans that overlap are one part: all of it goes, said as the longest says it (a strong one before a weak one when they are as long)
        for (; j < spans.length && spans[j].start < end; j++) {
            const next = spans[j];
            end = Math.max(end, next.end);
            const longer = next.end - next.start > chosen.end - chosen.start;
            const same = next.end - next.start === chosen.end - chosen.start;
            if (longer || (same && chosen.weak && !next.weak)) chosen = next;
        }
        if (unionStart >= at) {
            // All of the union goes. The longest span says it, unless it begins later than the union does (a header that begins inside a URL's login and goes
            // on past it): then what it says would leave the front of the union showing, and the union is hidden as a whole
            // What the longest span says includes a part of the original text as it was written (a header's name, a flag, a scheme, an assignment's name). When ANY
            // other secret found in the text touches that part (a key that is the name of an assignment, a scheme that is itself a key's shape: `sk-…://user:pw@host`),
            // saying the part as it was written would leave that secret showing, so the union is hidden as a whole. An ordinary name, flag or scheme is kept
            // "Touches" is by what the part says: the secret of another span is what it hides (a header's or an assignment's value, the whole of a key or an opaque
            // run), and the two meet when some letter or digit of the kept part is in it (the `//` that an opaque run happens to begin with is no secret)
            const keeps =
                chosen.keepEnd === undefined
                    ? false
                    : spans.slice(i, j).some((one) => {
                          if (one === chosen) return false;
                          const from = Math.max(chosen.start, one.keepEnd ?? one.start);
                          const to = Math.min(chosen.keepEnd as number, one.end);
                          return from < to && /[A-Za-z0-9_]/.test(text.slice(from, to));
                      });
            out += text.slice(at, unionStart) + (chosen.start === unionStart && !keeps ? chosen.text : HIDDEN);
            at = end;
        }
        i = j;
    }
    return out + text.slice(at);
}

/** Whether the tool that ran is a terminal or a shell: what it shows as its label is the command itself. */
export function isTerminalTool(tool: string | undefined): boolean {
    return typeof tool === 'string' && /terminal|shell|bash|command|exec|process/i.test(tool);
}

/** Whether a label is a raw command (or has what only a raw command has), rather than a description a person can read. */
export function looksLikeCommand(label: string): boolean {
    const text = label.trim();
    // Starts with an assignment (`T=… curl …`), or holds a command word or a command's shapes
    return /^[A-Za-z_][A-Za-z0-9_]*=/.test(text) || COMMAND_WORDS.test(text) || EXECUTABLE_PATH.test(text) || COMMAND_SHAPES.test(text);
}

/**
 * A step's label as it may leave the bot server: a description is kept (with anything secret in it hidden), a raw command is said as a plain description.
 * The count the machine adds after a command ("+ 7 commands") is kept: it says how much was done, and holds nothing.
 */
export function safeStepLabel(label: string, tool?: string): string {
    // Read as the machine wrote it: the line breaks and tabs are what tell a command (`Checking\nPASSWORD=… curl …`) from a description, and where an
    // assignment begins, so nothing is collapsed before the label has been judged and its secrets hidden
    // The machine's own word for the kind of tool is the surest sign: a terminal's label is a command, whatever it looks like. The text check is for the rest
    if (isTerminalTool(tool) || looksLikeCommand(label)) {
        const more = /\+\s*(\d+)\s+(commands?|steps?)\s*$/i.exec(label.trim());
        return more ? `${PLAIN_STEP} + ${more[1]} ${more[2].toLowerCase()}` : PLAIN_STEP;
    }
    return redactSecrets(label).replace(/\s+/g, ' ').trim();
}
