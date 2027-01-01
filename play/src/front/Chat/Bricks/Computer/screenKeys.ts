/**
 * The phone's keyboard, sent to a Brick's computer (item 53). A phone keyboard does not report which key was pressed (autocorrect,
 * swiping and other languages only change the text), so what is sent is what changed in a hidden text box: the characters taken away
 * as Backspace, then the characters added. Key codes are X11 keysyms, which the screen protocol (RFB) uses.
 */

export const KEY_BACKSPACE = 0xff08;
export const KEY_TAB = 0xff09;
export const KEY_ENTER = 0xff0d;
export const KEY_ESCAPE = 0xff1b;
export const KEY_DELETE = 0xffff;
export const KEY_LEFT = 0xff51;
export const KEY_F5 = 0xffc2;
export const KEY_CONTROL = 0xffe3;
export const KEY_ALT = 0xffe9;

/** One key message: pressed and let go when `down` is left out. */
export interface KeyStroke {
    key: number;
    down?: boolean;
}

/** The longest address typed into the computer's browser (the 2,000-character length every common browser and server takes). */
export const ADDRESS_MAX = 2000;

const held = (modifier: number, key: number): KeyStroke[] => [
    { key: modifier, down: true },
    { key },
    { key: modifier, down: false },
];

/** The browser's own shortcuts, as a person at the computer would press them: Alt+Left goes back, F5 reloads. */
export const BROWSER_BACK: readonly KeyStroke[] = held(KEY_ALT, KEY_LEFT);
export const BROWSER_RELOAD: readonly KeyStroke[] = [{ key: KEY_F5 }];

/**
 * The keys that open an address: Ctrl+L puts the cursor in the browser's own address bar with what is there selected, the
 * address is typed over it, Delete removes what the browser suggests after the cursor, and Enter goes. Nothing for an
 * address of only spaces; line breaks and other control characters are never typed.
 */
export function keysForAddress(address: string): KeyStroke[] {
    const printable = Array.from(address).filter((character) => character >= " " && character !== "\u007f");
    const typed = Array.from(printable.join("").trim()).slice(0, ADDRESS_MAX);
    if (typed.length === 0) return [];
    return [
        ...held(KEY_CONTROL, "l".charCodeAt(0)),
        ...typed.map((character) => ({ key: keysymOf(character) })),
        { key: KEY_DELETE },
        { key: KEY_ENTER },
    ];
}

/** Words that are no address are searched for, with the search the computer's own Home page uses. */
const SEARCH = "https://www.google.com/search?q=";
/** How long the words may be once written into an address: under the 2,000 characters every browser and server takes. */
const SEARCH_WORDS_MAX = 1900;

/** What was typed as the address to open: a whole http(s) link, a site's name, or else a search for the words. */
export function webAddress(typed: string): string {
    const said = typed.trim();
    const whole = /^https?:\/\//i.test(said)
        ? said
        : /^[^\s/:?#]+\.[^\s.]/.test(said) && !/\s/.test(said)
        ? `https://${said}`
        : "";
    try {
        return new URL(whole).href;
    } catch {
        // Whole characters only: half of one cannot be written into an address
        let words = Array.from(said).filter((character) => !/\p{Surrogate}/u.test(character));
        while (encodeURIComponent(words.join("")).length > SEARCH_WORDS_MAX) {
            words = words.slice(0, Math.floor(words.length * 0.9));
        }
        return SEARCH + encodeURIComponent(words.join(""));
    }
}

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
