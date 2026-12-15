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

/**
 * The private-use characters the readings use as their own stand-ins (U+E000 to U+E002) are taken out of what a person or a model wrote, so only the stand-ins are read as stand-ins. One that sat between two
 * words becomes a blank, not nothing: deleting it would glue a key to the word in front of it, and a key glued to a word is not hidden (`token\ue000ghp_…`).
 */
export function withoutStandIns(text: string): string {
    return text.replace(/(?<=\S)[\ue000-\ue002]+(?=\S)/g, ' ').replace(/[\ue000-\ue002]/g, '');
}
