/** The coloured circle with a first letter that stands for someone with no camera (and no avatar: there is no map). */
const COLOURS = ["#2f7d6b", "#b4567f", "#a8642a", "#4a62c9", "#7a4fc0", "#2b7a99"];

export function avatarInitial(name: string): string {
    return (Array.from(name.trim())[0] ?? "?").toUpperCase();
}

export function avatarColour(name: string): string {
    let sum = 0;
    for (const letter of name) sum = (sum * 31 + (letter.codePointAt(0) ?? 0)) >>> 0;
    return COLOURS[sum % COLOURS.length];
}

/**
 * A name put inside a sentence, kept from rearranging it: a Latin name in an Arabic sentence (or the reverse) stays
 * where the sentence put it (Unicode's first strong isolate).
 */
export function isolated(name: string): string {
    return `\u2068${name}\u2069`;
}
