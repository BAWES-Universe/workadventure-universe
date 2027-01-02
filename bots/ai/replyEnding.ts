/**
 * Whether a reply's tool calls are whole enough to write a file from (#2346). A file is written only from a reply the provider ended the
 * ordinary way and from arguments that were complete as they came: half a file that was closed by repair is never saved.
 */

/** The ways a provider says the model finished what it was saying. Anything else, or nothing at all, is not a finish. */
const WHOLE_ENDINGS = new Set(['stop', 'tool_calls', 'function_call', 'end_turn', 'tool_use', 'stop_sequence', 'eos', 'eos_token']);

export function endedWhole(reason: string | null | undefined): boolean {
    return WHOLE_ENDINGS.has((reason ?? '').toLowerCase());
}

/**
 * True when a call's arguments are complete JSON just as they came. The start of a JSON object is never one itself, so this alone shows
 * nothing is missing: what is asked of a reply whose provider closed the stream without ever saying why.
 */
export function readsAsItCame(raw: unknown): boolean {
    if (typeof raw !== 'string') return true;
    try {
        JSON.parse(raw);
        return true;
    } catch {
        return false;
    }
}

/**
 * Whether a quote at the end of a string really ends it: what follows is what may follow a string. A quote left unescaped inside the
 * text (a 6" ruler) is not the end, and the repair reads it as part of the string too.
 */
function endsString(raw: string, from: number): boolean {
    let i = from;
    while (i < raw.length && !raw[i].trim()) i++;
    return i === raw.length || ',:}]+/'.includes(raw[i]);
}

/**
 * True when a call's arguments stop inside a string or before their last closing bracket, so that only a repair would make them readable.
 * Other small faults a repair mends (a raw new line in a string, a trailing comma, code fences) are not this: nothing is missing from them.
 */
export function neededClosing(raw: unknown): boolean {
    if (typeof raw !== 'string' || !raw.trim()) return false;
    try {
        JSON.parse(raw);
        return false;
    } catch {
        // Not valid as it came: see whether anything was left open
    }
    let depth = 0;
    /** The mark that closes the string being read. The repair also takes single-quoted ones, so they are read as strings here too. */
    let quote = '';
    /** The last mark outside a string: a single quote starts one only where a name or value can, never as an apostrophe in a bare word. */
    let last = '';
    /** No comment that opens from here on is ever closed: the rest is not searched again for each one. */
    let noCommentEnd = false;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (quote) {
            if (ch === '\\') i++;
            else if (ch === quote && endsString(raw, i + 1)) quote = '';
            continue;
        }
        // A whole comment (the repair drops them) opens and closes nothing, whatever it holds. One never closed is read as it stands
        if (ch === '/' && raw[i + 1] === '*') {
            const end = noCommentEnd ? -1 : raw.indexOf('*/', i + 2);
            if (end !== -1) {
                i = end + 1;
                continue;
            }
            noCommentEnd = true;
        } else if (ch === '/' && raw[i + 1] === '/' && raw[i - 1] !== ':') {
            const end = raw.indexOf('\n', i + 2);
            i = end === -1 ? raw.length : end;
            continue;
        }
        if (ch === '"' || (ch === "'" && ['', '{', '[', ',', ':'].includes(last))) quote = ch;
        else if (ch === '{' || ch === '[') depth++;
        else if (ch === '}' || ch === ']') depth--;
        if (ch.trim()) last = ch;
    }
    return quote !== '' || depth > 0;
}
