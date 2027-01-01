/**
 * The phone's keyboard, sent to a Brick's computer (item 53). A phone keyboard does not report which key was pressed (autocorrect,
 * swiping and other languages only change the text), so what is sent is what changed in a hidden text box: the characters taken away
 * as Backspace, then the characters added. Key codes are X11 keysyms, which the screen protocol (RFB) uses.
 */

export const KEY_BACKSPACE = 0xff08;
export const KEY_TAB = 0xff09;
export const KEY_ENTER = 0xff0d;
export const KEY_ESCAPE = 0xff1b;

/**
 * What the hidden box holds between keys: something to delete (a Backspace in an empty box reports nothing), ending in a space so the
 * keyboard does not autocorrect or capitalise what follows into it.
 */
export const KEY_BOX_SEED = "____ ";

/** The keysym of one character: itself for Latin-1, the Unicode range above 0x01000000 for everything else. */
export function keysymOf(character: string): number {
    const code = character.codePointAt(0) ?? 0;
    if (code === 0x0a || code === 0x0d) return KEY_ENTER;
    if (code === 0x09) return KEY_TAB;
    return code >= 0x20 && code <= 0xff ? code : 0x01000000 + code;
}

/** The keys that turn what was in the box into what is in it now, in order. */
export function keysForChange(before: string, after: string): number[] {
    const old = Array.from(before);
    const next = Array.from(after);
    let same = 0;
    while (same < old.length && same < next.length && old[same] === next[same]) same += 1;
    return [...old.slice(same).map(() => KEY_BACKSPACE), ...next.slice(same).map(keysymOf)];
}
