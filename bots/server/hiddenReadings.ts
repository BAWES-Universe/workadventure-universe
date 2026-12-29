/**
 * Laying two readings of one text over each other, for a text that is read for keys in more than one form (a bot's message with its tool markers in or out, a card's text as it was written
 * or on one line): a stretch is hidden if any reading hides it.
 */
import { HIDDEN, hiddenBetweenDifferences, hiddenWhere, hideSecrets, maybeHidden } from './hideSecretsInChat';

export { hiddenBetweenDifferences, hiddenWhere, maybeHidden };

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

/** A numbered marker as the stand-in reads it (`withoutToolMarkers(text, true)`): the open stand-in, its digits, the close stand-in. */
const STAND_RUN = new RegExp(`${STAND_OPEN}\\d*${STAND_CLOSE}?|${STAND_CLOSE}`, 'g');

/**
 * A text on one line with every key and code hidden, read with its tool markers taken out AND with the digits of its numbered markers kept (`password: "[get_2]mango lemon river"`: the marker holds the
 * only digit that shows the words are a password; and a key held apart by a marker is one key only once the marker is gone): a stretch is hidden if either reading hides it. Cannot be laid over
 * the text (what the hider returned is no longer the text with stretches hidden): the reading that shows less is kept with what lies between where the two differ hidden in it.
 */
export function hideSecretsWithAndWithoutMarkers(value: string): string {
    const plain = withoutToolMarkers(value, false);
    const marked = withoutToolMarkers(value, true);
    const outPlain = hideSecretsAsWrittenAndOnOneLine(plain);
    if (marked === plain || !marked.includes(STAND_OPEN)) return outPlain;
    const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
    // (a marker that a numbered one held open is whole again once the stand-in is gone, and goes then)
    const outMarked = oneLine(withoutToolMarkers(hideSecretsAsWrittenAndOnOneLine(marked).replace(STAND_RUN, ''), false));
    if (outMarked === outPlain) return outPlain;
    // both are read over the text on one line (the stand-ins taken out of the marked reading, as the markers are in the plain one)
    const base = oneLine(plain.replace(/\ue002/g, ''));
    const maskPlain = maybeHidden(base, outPlain);
    const maskMarked = maybeHidden(base, outMarked);
    if (maskPlain && maskMarked) {
        const either = Uint8Array.from(maskPlain);
        for (let i = 0; i < either.length; i++) if (maskMarked[i]) either[i] = 1;
        return hiddenWhere(base, either);
    }
    const showing = (out: string): number => out.split(HIDDEN).join('').length;
    const [shows, other] = showing(outPlain) <= showing(outMarked) ? [outPlain, outMarked] : [outMarked, outPlain];
    return hiddenBetweenDifferences(shows, other);
}

/** How many glue runs are each tried as the only blank, and in how long a text (a longer text, or one with more, is read with the blanks and with nothing, which is two readings). */
const STAND_IN_TRIES = 8;
const STAND_IN_TRIES_UP_TO = 20_000;

/**
 * A text read for keys that may hold private-use stand-in characters (U+E000 to U+E002), as a person or a model may have written them (icon fonts use them). One that sat between two words glued a key to the word
 * in front of it when deleted; one inside a key splits it when left as a blank. So the text is read with every one of them a blank where it sat between two words, and with every one deleted, and (in a short text) with
 * each of those blanks alone (one glyph may be glued in front of a key and another inside it), and a stretch is hidden if any reading hides it. `read` takes a text with none of them in it.
 * The readings differ in length, so when they come out different (other than in blanks: a secret one of them hid is what differs, and a `[hidden]` the text holds itself may have taken it in) the reading that shows
 * less is kept with everything from where it first differs from each of the others to where it last differs hidden in it; readings that come out the same give the one with the blanks.
 */
export function readEitherWithoutStandIns(text: string, read: (text: string) => string): string {
    if (!/[\ue000-\ue002]/.test(text)) return read(text);
    const runs = Array.from(text.matchAll(/[\ue000-\ue002]+/g), (found) => ({ from: found.index ?? 0, to: (found.index ?? 0) + found[0].length }));
    const glue = new Set<number>();
    runs.forEach((run, at) => {
        if (run.from > 0 && !/\s/.test(text[run.from - 1]) && run.to < text.length && !/\s/.test(text[run.to])) glue.add(at);
    });
    // The text with the runs `blank` says as blanks and every other run gone
    const written = (blank: (at: number) => boolean): string => {
        const parts: string[] = [];
        let from = 0;
        runs.forEach((run, at) => {
            parts.push(text.slice(from, run.from), blank(at) ? ' ' : '');
            from = run.to;
        });
        parts.push(text.slice(from));
        return parts.join('');
    };
    const withBlanks = read(written((at) => glue.has(at)));
    // (and the reading the card had before: U+E000 and U+E001 a blank wherever they are, U+E002 nothing, so that a text no longer than develop's reading is never read less)
    const others = [written(() => false), written((at) => /[\ue000\ue001]/.test(text.slice(runs[at].from, runs[at].to)))];
    if (text.length <= STAND_IN_TRIES_UP_TO) for (const only of Array.from(glue).slice(0, STAND_IN_TRIES)) others.push(written((at) => at === only));
    const outs = [...new Set(others.map((other) => read(other)))].filter((out) => out !== withBlanks);
    const bare = (out: string): string => out.replace(/\s+/g, '');
    const same = bare(withBlanks);
    const differing = outs.filter((out) => bare(out) !== same);
    if (differing.length === 0) return withBlanks;
    const showing = (out: string): number => out.split(HIDDEN).join('').length;
    const [shows, ...rest] = [withBlanks, ...differing].sort((x, y) => showing(x) - showing(y));
    return rest.reduce((kept, other) => (kept === other ? kept : hiddenBetweenDifferencesIgnoringBlanks(kept, other)), shows);
}

/**
 * `hiddenBetweenDifferences` for two readings that also differ in blanks (a glyph that is a blank in one and nothing in the other): the stretch of `shows` from where the two first differ to where they last differ is
 * found with the blanks left out of both, so a blank that one has and the other has not never makes the stretch begin there, and that stretch is hidden (widened to the blanks around it).
 */
function hiddenBetweenDifferencesIgnoringBlanks(shows: string, other: string): string {
    const bareShows = shows.replace(/\s+/g, '');
    const bareOther = other.replace(/\s+/g, '');
    const most = Math.min(bareShows.length, bareOther.length);
    let head = 0;
    while (head < most && bareShows[head] === bareOther[head]) head++;
    let tail = 0;
    while (tail < most - head && bareShows[bareShows.length - 1 - tail] === bareOther[bareOther.length - 1 - tail]) tail++;
    const from = head;
    const to = bareShows.length - tail;
    // nothing of its own between the two ends (the other only holds more): it stays as it is
    if (from >= to) return shows;
    // the places of those characters in `shows`
    let start = shows.length;
    let end = shows.length;
    let count = 0;
    for (let i = 0; i < shows.length; i++) {
        if (/\s/.test(shows[i])) continue;
        if (count === from && start === shows.length) start = i;
        if (count === to) {
            end = i;
            break;
        }
        count++;
    }
    if (start === shows.length) return shows;
    while (start > 0 && !/\s/.test(shows[start - 1])) start--;
    while (end < shows.length && !/\s/.test(shows[end])) end++;
    return shows.slice(0, start) + HIDDEN + shows.slice(end);
}
