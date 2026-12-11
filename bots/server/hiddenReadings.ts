/**
 * Laying two readings of one text over each other, for a text that is read for keys in more than one form (a bot's message with its tool markers in or out, a card's text as it was written
 * or on one line): a stretch is hidden if any reading hides it.
 */
import { HIDDEN, hideSecrets } from './hideSecretsInChat';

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

/** Stands in for a "[hidden]" the text holds itself while the readings are laid over each other. */
const OWN = '';

/**
 * A text that is read as it was written AND on one line (its whitespace made plain: a password's words may be spread over lines and tabs, and are read whole only once they are one line, while a
 * line break can also keep a code span from being one): the text on one line, with a stretch hidden if either reading hides it. When the two cannot be laid over each other, the one that shows less
 * is kept with everything from where they first differ to where they last differ hidden in it.
 */
export function hideSecretsAsWrittenAndOnOneLine(value: string): string {
    const written = value.replace(//g, '').split(HIDDEN).join(OWN);
    const oneLine = written.replace(/\s+/g, ' ').trim();
    const outWritten = hideSecrets(written);
    const outOneLine = hideSecrets(oneLine);
    const back = (text: string): string => text.split(OWN).join(HIDDEN);
    const maskWritten = maybeHidden(written, outWritten);
    const maskOneLine = maybeHidden(oneLine, outOneLine);
    if (maskWritten && maskOneLine) {
        // the written text's mask is carried over to the one line: a character keeps its mark, a blank run is hidden when all of it is or when both sides of it are
        const either = Uint8Array.from(maskOneLine);
        let at = 0;
        while (at < written.length && /\s/.test(written[at])) at++;
        for (let i = 0; i < oneLine.length; i++) {
            if (oneLine[i] === ' ') {
                let end = at;
                let all = true;
                while (end < written.length && /\s/.test(written[end])) all = !!maskWritten[end++] && all;
                if (all || (at > 0 && maskWritten[at - 1] && end < written.length && maskWritten[end])) either[i] = 1;
                at = end;
            } else {
                if (maskWritten[at]) either[i] = 1;
                at++;
            }
        }
        return back(hiddenWhere(oneLine, either));
    }
    const [shows, other] = visibleCount(outOneLine) <= visibleCount(outWritten) ? [outOneLine, outWritten] : [outWritten, outOneLine];
    return back(hiddenBetweenDifferences(shows, other).replace(/\s+/g, ' ').trim());
}
const visibleCount = (text: string): number => text.split(HIDDEN).join('').replace(/[^\p{L}\p{N}]/gu, '').length;

export const STAND_OPEN = '\ue000';
export const STAND_CLOSE = '\ue001';

/**
 * The markers a bot line carries (`[END_TOOL_REQUEST]`, `[END_TOOL_RESPONSE]`, `[get_…]`, and `[People on map: …]` on one line) taken out of a text in one pass, also those that only come together once another is taken
 * out from inside them (`[END_[get_2]TOOL_REQUEST]`, `[get_[get_1]2]`, `[Peo[get_1]ple on map: Sam]`). The text is built as it is read; a marker that ends the built text is taken off it, so what is left joins up and is
 * looked at again. A `[` that a `]` has shown cannot begin a marker is not looked at again, so each part of the text is looked at once. With `standIn`, a `[get_…]` with a digit in it is put as STAND_OPEN, its digits, STAND_CLOSE.
 */
export function withoutToolMarkers(text: string, standIn: boolean): string {
    if (!text.includes(']')) return text;
    // What is built, one character to a place (a string built a character at a time and read in the middle is flattened at each read)
    const out: string[] = [];
    // Where each `[` that may still begin a marker stands in what is built
    const opens: number[] = [];
    // Where the last line break in what is built stands (a People marker is on one line)
    let lastBreak = -1;
    for (let i = 0; i < text.length; i++) {
        const one = text[i];
        if (one === '[') opens.push(out.length);
        if (one !== ']' || opens.length === 0) {
            if (one === '\n' || one === '\r' || one === '\u2028' || one === '\u2029') lastBreak = out.length;
            out.push(one);
            continue;
        }
        const from = opens.pop() as number;
        let end = from + 1;
        while (end < out.length && /\w/.test(out[end])) end++;
        // (the characters after the `[` all have to be word characters: a `[` or a `]` or anything else in between is no marker)
        const name = end === out.length ? out.slice(from + 1, end).join('') : '';
        if (name === 'END_TOOL_REQUEST' || name === 'END_TOOL_RESPONSE' || /^get_\w+$/.test(name)) {
            out.length = from;
            if (standIn && name.startsWith('get_') && /\d/.test(name)) out.push(`${STAND_OPEN}${name.replace(/\D/g, '')}${STAND_CLOSE}`);
        } else if (lastBreak < from && out.slice(from + 1, from + 15).join('') === 'People on map:') {
            out.length = from;
        } else {
            out.push(one);
        }
    }
    return out.join('');
}
