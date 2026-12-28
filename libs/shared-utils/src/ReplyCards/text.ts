import {
    CONTROL,
    EXTEND,
    HANGUL_L,
    HANGUL_T,
    HANGUL_V,
    INDIC_CONSONANT,
    INDIC_LINKER,
    PICTOGRAPH,
    PREPEND,
    SPACING_MARK,
} from "./graphemeData";
import { MAX_BYTES_PER_CHAR, MAX_REF_CHARS, MAX_URL_CHARS } from "./limits";

/**
 * Why a card was not drawn. Only these codes are ever logged (never the card's words, links or ids).
 */
export type CardRejection =
    | "unknown_kind"
    | "unknown_field"
    | "missing_field"
    | "bad_type"
    | "bad_text"
    | "too_long"
    | "too_many_items"
    | "too_few_items"
    | "bad_colour"
    | "bad_link"
    | "bad_picture"
    | "bad_number"
    | "bad_choice"
    | "text_mismatch"
    | "too_big";

export class CardRejected extends Error {
    constructor(public readonly reason: CardRejection) {
        super(reason);
        this.name = "CardRejected";
    }
}

/**
 * Characters a card's words may not have: controls and line breaks (every field is one line), the characters that
 * reorder or hide text (bidirectional overrides and isolates, the byte order mark), and lone surrogates.
 */
const FORBIDDEN_RANGES: [number, number][] = [
    [0x0000, 0x001f], // controls, including line breaks
    [0x007f, 0x009f],
    [0x2028, 0x2029], // line and paragraph separators
    [0x202a, 0x202e], // bidirectional embeddings and overrides
    [0x2066, 0x2069], // bidirectional isolates
    [0xfeff, 0xfeff], // byte order mark
    [0x00ad, 0x00ad], // soft hyphen
    [0x061c, 0x061c], // Arabic letter mark
    [0x200b, 0x200b], // zero width space
    [0x200e, 0x200f], // left-to-right and right-to-left marks
    [0x2060, 0x206f], // word joiner, invisible operators, and the deprecated format controls (the whole block)
    [0x034f, 0x034f], // combining grapheme joiner (shows nothing)
    [0x115f, 0x1160], // Hangul fillers
    [0x17b4, 0x17b5], // Khmer inherent vowels (show nothing)
    [0x180b, 0x180f], // Mongolian variation selectors and vowel separator
    [0x2800, 0x2800], // blank braille pattern
    [0x3164, 0x3164], // Hangul filler
    [0xffa0, 0xffa0], // halfwidth Hangul filler
    [0xfff9, 0xfffb], // interlinear annotation marks (hide text between them)
];
const hex = (code: number): string => "\\u" + code.toString(16).padStart(4, "0");
const FORBIDDEN = new RegExp(
    `[${FORBIDDEN_RANGES.map(([from, to]) => `${hex(from)}-${hex(to)}`).join("")}]` +
        "|[\\uD800-\\uDBFF](?![\\uDC00-\\uDFFF])|(?<![\\uD800-\\uDBFF])[\\uDC00-\\uDFFF]"
);

/**
 * More that no one can see: the tag characters (U+E0000 block, which can carry a hidden message), the supplementary variation selectors
 * (U+E0100 block; the emoji ones, U+FE00 to U+FE0F, stay allowed), and a zero width joiner or non-joiner
 * that is doubled or stands at an end. One of them inside a word stays allowed: Persian words and emoji sequences need it.
 */
const INVISIBLE = /[\u{E0000}-\u{E007F}]|[\u{E0100}-\u{E01EF}]|[\u200C\u200D]{2,}|^[\u200C\u200D]|[\u200C\u200D]$/u;

const HTML_TAGS: ReadonlySet<string> = new Set(
    (
        "a abbr address applet area article aside audio b base big blockquote body br button canvas caption center code col colgroup " +
        "data dd del details dfn dialog div dl dt em embed fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 " +
        "head header hr html i iframe img input ins kbd label legend li link main map mark marquee math menu meta meter nav noscript " +
        "object ol optgroup option output p param picture pre progress q rp rt ruby s samp script section select slot small source " +
        "span strike strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track tt u ul var " +
        "video wbr"
    ).split(" ")
);

/** A markdown reference definition at the start of a line, with the list markers and quote marks that may come before it. */
/** A numeric character reference, or a named one for a character the lists above refuse (a line break, a hidden or reordering mark). */
const CHARACTER_REFERENCE =
    /&#(?:[0-9]|[xX][0-9a-fA-F])|&(?:NewLine|Tab|shy|lrm|rlm|zwj|zwnj|ZeroWidthSpace|NoBreak|ApplyFunction|InvisibleTimes|InvisibleComma|af|it|ic|NonBreakingSpace|nbsp|ensp|emsp|thinsp|hairsp|MediumSpace|ThickSpace|ThinSpace|VeryThinSpace|NegativeThinSpace|NegativeMediumSpace|NegativeThickSpace|NegativeVeryThinSpace|emsp13|emsp14|numsp|puncsp);/;

const REFERENCE_DEFINITION = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+|>\s*)*\[[^\]]{1,600}\]:\s*\S/;

/**
 * A line that starts like a reference definition (`[label]:`, also in a list item or a quote), whatever follows the colon. The label may run over line
 * breaks (markdown reads `[sa\nle]` as the label "sa le"), so the match is made over the whole text, with `^` at every line start; the label is at most
 * 600 characters, so a start costs a bounded amount of work. Spaces before it never include a line end of any kind (`^` with `/m` also
 * restarts after `\r`, `\u2028` and `\u2029`): a run of those would otherwise be walked again from every start.
 */
const REFERENCE_LABEL_START =
    /^[^\S\r\n\u2028\u2029]*(?:(?:[-*+]|\d{1,9}[.)])[^\S\r\n\u2028\u2029]+|>[^\S\r\n\u2028\u2029]*)*\[[^\]]{1,600}\]:/m;

/**
 * True when `text` has, or may have, a markdown reference definition. The destination may sit on the next line, a label is matched without regard to
 * case and may span lines, so the test is deliberately wide: it asks only for `[label]:` at the start of a line.
 * Used on the words around a card: once the card's words and these words are one body, a `![label]` or `[label]` in the card
 * would be drawn as the link or the picture that definition names, though each piece is harmless alone.
 */
export function definesReference(text: string): boolean {
    return REFERENCE_LABEL_START.test(text);
}

/** True when `text` has a `[` with a `]` after it: the shape a shortcut reference (`![label]`, `[label]`) needs. Linear. */
export function hasBracketPair(text: string): boolean {
    const open = text.indexOf("[");
    return open !== -1 && text.indexOf("]", open + 1) !== -1;
}

/**
 * Words are plain words. These are what turns them into something else once the same words are the message body (Show as text, an app that
 * does not draw cards yet): a markdown link or picture (`[a](b)`, `![a](b)`, `[a][b]`, `[a]: b`), and an HTML tag.
 * One pass over the text, no backtracking, so no input makes it slow. It is also run on a card's WHOLE plain text (fields joined by
 * " · " and lines), because markup can be split across two fields that are each harmless alone.
 */
export function looksLikeMarkup(text: string): boolean {
    if (text.includes("<!--")) return true;
    // A character reference turns into the character it names once the words are drawn as a message (`&#x202E;` is a bidirectional
    // override, `&#8203;` a zero width space, `&NewLine;` a line break): the lists above would never see them
    if (CHARACTER_REFERENCE.test(text)) return true;
    const lastClose = text.lastIndexOf(">");
    // How many `[` are open: link text may hold balanced brackets of its own (`[a[b]](c)`), and the `]` that ends the text is the last of them
    let depth = 0;
    // A `<name ...` whose attributes are not closed yet (`<x y>`, `<x y=1>`): HTML reads it as a tag, with or without a value
    let open = false;
    for (let at = 0; at < text.length; at++) {
        const char = text[at];
        if (char === "[") {
            depth++;
        } else if (char === "]" && depth > 0) {
            depth--;
            // A link is `](` or a reference `][` with nothing between (markdown allows no space there): "Lamp [white] (2 pack)" is just words
            const next = text[at + 1];
            if (next === "(" || next === "[") return true;
        } else if (char === "<") {
            // A declaration or an instruction (`<!DOCTYPE`, `<![CDATA[`, `<?xml`): no tag name, but still markup once something shuts it
            if ((text[at + 1] === "!" || text[at + 1] === "?") && at < lastClose) return true;
            if (open && at < lastClose) return true;
            open = false;
            const start = text[at + 1] === "/" ? at + 2 : at + 1;
            let end = start;
            while (end < text.length && /[A-Za-z0-9:-]/.test(text[end])) end++;
            if (end === start || !/[A-Za-z]/.test(text[start]) || at >= lastClose) continue;
            const after = text[end] ?? "";
            // A known tag, or any name shut at once (`<x>`, `</x>`, `<x/>`), is markup
            if (HTML_TAGS.has(text.slice(start, end).toLowerCase()) || after === ">" || after === "/") return true;
            // A name, a space, and a `>` after it (`<y and z>`) is a tag with attributes. "a < b > c" (a space after the `<`) is just words
            open = /\s/.test(after);
        } else if (open && char === ">") {
            return true;
        }
    }
    // A reference definition (`[1]: https://...`) at the start of a line, also inside a list item or a quote (`- [1]: https://...`)
    return text.split("\n").some((line) => REFERENCE_DEFINITION.test(line));
}

/**
 * The number of user-perceived characters: the grapheme cluster rules of Unicode (UAX #29), with the character classes written into
 * graphemeData.ts, so a limit counts the same on every browser and server, whatever its `Intl.Segmenter` or Unicode version (the
 * limits here decide whether a card is shown, so they cannot depend on the runtime). The classes are generated from the Unicode version
 * named in that file (scripts/generateGraphemeData.mjs). A character newer than that version counts as one character, as an unassigned one.
 */
type Hangul = "L" | "V" | "T" | "LV" | "LVT";
type Break = "CR" | "LF" | "Control" | "Prepend" | "Extend" | "ZWJ" | "Spacing" | "RI" | "Other";

/** Binary search in a list of pairs (first, last) in order */
function inRanges(code: number, ranges: readonly number[]): boolean {
    let low = 0;
    let high = ranges.length / 2 - 1;
    while (low <= high) {
        const middle = (low + high) >> 1;
        if (code < ranges[middle * 2]) high = middle - 1;
        else if (code > ranges[middle * 2 + 1]) low = middle + 1;
        else return true;
    }
    return false;
}

function breakClassOf(code: number): Break {
    if (code === 0x0d) return "CR";
    if (code === 0x0a) return "LF";
    if (code === 0x200d) return "ZWJ";
    if (code >= 0x1f1e6 && code <= 0x1f1ff) return "RI";
    if (code >= 0xd800 && code <= 0xdfff) return "Control"; // a lone surrogate
    if (inRanges(code, EXTEND)) return "Extend";
    if (inRanges(code, SPACING_MARK)) return "Spacing";
    if (inRanges(code, PREPEND)) return "Prepend";
    if (inRanges(code, CONTROL)) return "Control";
    return "Other";
}

function hangulOf(code: number): Hangul | null {
    if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 === 0 ? "LV" : "LVT";
    // The syllable parts come from the generated data: the Hangul jamo and the other scripts that follow the same rules (the Kirat Rai vowels)
    if (inRanges(code, HANGUL_L)) return "L";
    if (inRanges(code, HANGUL_V)) return "V";
    if (inRanges(code, HANGUL_T)) return "T";
    return null;
}

function hangulJoins(before: Hangul, next: Hangul): boolean {
    if (before === "L") return next !== "T";
    if (before === "LV" || before === "V") return next === "V" || next === "T";
    return next === "T"; // LVT or T
}

export function graphemeLength(text: string): number {
    let count = 0;
    let before: Break | null = null; // the break class of the character right before (null: at the start)
    let pictures: 0 | 1 | 2 = 0; // 1: a pictograph and its extenders just came; 2: and then a joiner
    let flagHalf = false; // the character right before is the first half of a flag
    let hangul: Hangul | null = null; // the character right before is a Hangul jamo or syllable of this type
    let indic: 0 | 1 | 2 = 0; // 1: a consonant and its extenders just came; 2: and then a virama
    for (const char of text) {
        const code = char.codePointAt(0) ?? 0;
        const kind = breakClassOf(code);
        const jamo = kind === "Other" ? hangulOf(code) : null;
        const consonant = kind === "Other" && inRanges(code, INDIC_CONSONANT);
        let joins: boolean;
        if (before === null || before === "CR" || before === "LF" || before === "Control") {
            joins = before === "CR" && kind === "LF"; // only CR LF is one character; any other control stands alone
        } else if (kind === "CR" || kind === "LF" || kind === "Control") {
            joins = false;
        } else if (kind === "Extend" || kind === "ZWJ" || kind === "Spacing" || before === "Prepend") {
            joins = true;
        } else if (hangul && jamo && hangulJoins(hangul, jamo)) {
            joins = true;
        } else if (kind === "RI") {
            joins = flagHalf;
        } else if (pictures === 2 && inRanges(code, PICTOGRAPH)) {
            joins = true;
        } else {
            joins = indic === 2 && consonant;
        }
        if (!joins) count++;

        // What the next character may join to
        if (inRanges(code, PICTOGRAPH)) pictures = 1;
        else if (kind === "Extend" && pictures === 1) pictures = 1;
        else if (kind === "ZWJ" && pictures === 1) pictures = 2;
        else pictures = 0;
        flagHalf = kind === "RI" && !(joins && flagHalf);
        hangul = jamo;
        if (consonant) indic = 1;
        else if (kind === "Extend" && indic >= 1 && inRanges(code, INDIC_LINKER)) indic = 2;
        else if (!(((kind === "Extend" && code !== 0x200c) || kind === "ZWJ") && indic >= 1)) indic = 0; // extenders and the joiner keep a conjunct going, a non-joiner ends it
        before = kind;
    }
    return count;
}

const encoder = new TextEncoder();

export function byteLength(text: string): number {
    return encoder.encode(text).length;
}

/**
 * What a chat turns into a link, in any spelling a person's browser reads as one (checked on the NFKC form, so full-width and
 * compatibility characters count as what they look like): a scheme separator, "www.", a punycode label ("xn--"), a host name followed
 * by a path or a port ("tracker.com/p.png", "tracker.co.uk:443"). A bare shop name ("amazon.com") is words and stays.
 */
const WEB_ADDRESS = /:\/\/|www[.\u3002]|xn--|(?:[\p{L}\p{N}-]+[.\u3002])+\p{L}{2,}(?::\d{1,5}(?![\p{L}\p{N}])|\/)/iu;

/** One line of plain words: not empty, no spaces at either end, only allowed characters, within the limits. */
export function readText(value: unknown, maxChars: number): string {
    if (typeof value !== "string") throw new CardRejected("bad_type");
    if (value.length === 0 || value !== value.trim()) throw new CardRejected("bad_text");
    // Cheap checks first: the bytes cap also bounds the work of every search below and of counting characters
    if (value.length > maxChars * MAX_BYTES_PER_CHAR || byteLength(value) > maxChars * MAX_BYTES_PER_CHAR) {
        throw new CardRejected("too_long");
    }
    if (FORBIDDEN.test(value) || INVISIBLE.test(value) || looksLikeMarkup(value)) throw new CardRejected("bad_text");
    // A web address belongs in `link` only: words a tap later sends as the person's own message must never carry one
    if (WEB_ADDRESS.test(value.normalize("NFKC"))) throw new CardRejected("bad_text");
    if (graphemeLength(value) > maxChars) throw new CardRejected("too_long");
    return value;
}

/** `value` as one line of plain words, by the rules of a card's words, or undefined when it isn't that. */
export function plainWords(value: unknown, maxChars: number): string | undefined {
    if (typeof value !== "string") return undefined;
    try {
        return readText(value.trim(), maxChars);
    } catch {
        return undefined;
    }
}

/** An `https:` link with a host and no sign-in part. Never `http:`, `javascript:`, `data:` or anything else. */
export function readLink(value: unknown): string {
    if (typeof value !== "string") throw new CardRejected("bad_type");
    if (
        value.length === 0 ||
        value.length > MAX_URL_CHARS ||
        FORBIDDEN.test(value) ||
        // No joiner and no tag character anywhere in an address (they hide in a path or a query; a link needs neither)
        /\u200C|\u200D|[\u{E0000}-\u{E007F}]|[\u{E0100}-\u{E01EF}]/u.test(value) ||
        /[\s\\]/.test(value) ||
        !/^https:\/\//i.test(value)
    ) {
        throw new CardRejected("bad_link");
    }
    let parsed: URL;
    try {
        parsed = new URL(value);
    } catch {
        throw new CardRejected("bad_link");
    }
    if (parsed.protocol !== "https:" || parsed.hostname === "" || parsed.username !== "" || parsed.password !== "") {
        throw new CardRejected("bad_link");
    }
    return value;
}

const REF = /^[A-Za-z0-9][A-Za-z0-9._~:@/+=-]*$/;
const REF_SCHEME = /^(?:https?|data|javascript|blob|file|ftp|ws|wss):/i;

/** An opaque id (a media reference, a room, an App or a file). It is never a web address. */
export function readRef(value: unknown, reason: "bad_picture" | "bad_text"): string {
    if (typeof value !== "string" || value.length > MAX_REF_CHARS || !REF.test(value) || value.includes("..")) {
        throw new CardRejected(reason);
    }
    if (REF_SCHEME.test(value)) throw new CardRejected(reason);
    return value;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

export function readHex(value: unknown): string {
    if (typeof value !== "string" || !HEX.test(value)) throw new CardRejected("bad_colour");
    return value;
}

/** A number from 0 to 5 with at most two decimals (a rating). */
export function readRating(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 5) {
        throw new CardRejected("bad_number");
    }
    if (Math.round(value * 100) / 100 !== value) throw new CardRejected("bad_number");
    return value;
}

export function readChoice<T extends string>(value: unknown, choices: readonly T[]): T {
    if (typeof value !== "string" || !(choices as readonly string[]).includes(value)) {
        throw new CardRejected("bad_choice");
    }
    return value as T;
}

export function readInteger(value: unknown, min: number, max: number): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
        throw new CardRejected("bad_number");
    }
    return value;
}

/** An own data property of an object read from the wire, or undefined. */
export function own(record: Record<string, unknown>, key: string): unknown {
    return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

/**
 * An object read from the wire: a plain object whose fields are all named in `required` or `optional`.
 * An optional field that is absent is left out; one sent as `null` or `undefined` is refused (`bad_type`).
 */
export function readRecord(
    value: unknown,
    required: readonly string[],
    optional: readonly string[] = []
): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new CardRejected("bad_type");
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new CardRejected("bad_type");
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
        if (!required.includes(key) && !optional.includes(key)) throw new CardRejected("unknown_field");
        if (record[key] === undefined || record[key] === null) throw new CardRejected("bad_type");
    }
    for (const key of required) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) throw new CardRejected("missing_field");
    }
    return record;
}

/** A list read from the wire, with a count within `min` and `max`. The length is checked before any element is read. */
export function readList(value: unknown, min: number, max: number): unknown[] {
    if (!Array.isArray(value)) throw new CardRejected("bad_type");
    if (value.length > max) throw new CardRejected("too_many_items");
    if (value.length < min) throw new CardRejected("too_few_items");
    return value;
}
