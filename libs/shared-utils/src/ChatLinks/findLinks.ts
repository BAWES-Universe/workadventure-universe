/**
 * What a chat takes for a link, in one place: the chat's previews and its links (play/src/front/Chat/LinkPreview/ChatLinks.ts),
 * and the words of a Brick's reply cards, which must carry none that a chat would preview (ReplyCards/plainText.ts).
 */

// The message box sends its text as HTML: a space typed at the end comes as &nbsp;, and < and > as &lt; and &gt;.
// Each ends a link, like the character it stands for.
const ESCAPED_END = "&(?:nbsp|lt|gt);";

const FULL_URL = new RegExp(String.raw`https?:\/\/(?:(?!${ESCAPED_END})[^\s)<>"'\x60])+`, "gi");

// Common web suffixes.
const WEB_SUFFIXES = (
    "com net org dev app xyz info biz page site online store shop tech studio cloud blog news live world space club " +
    "link design media agency digital network social games chat wiki pro edu gov"
).split(" ");

// Every country's two-letter web suffix (workadventu.re, bawes.kw, bbc.co.uk).
const COUNTRY_CODES = (
    "ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bm bn bo br bs bt bv bw by bz ca cc " +
    "cd cf cg ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm fo fr ga gb " +
    "gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke " +
    "kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mg mh mk ml mm mn mo mp mq mr ms mt mu " +
    "mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw " +
    "sa sb sc sd se sg sh si sj sk sl sm sn so sr ss st su sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt tv tw tz " +
    "ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw"
).split(" ");

// Country codes that are also English words or times ("ok.so", "tell.me", "go.it", "at 10.am"), or file and
// code endings (readme.md, main.py, user.id), only count after www. (www.bawes.me).
const ONLY_AFTER_WWW = "ad am as at be by do gd id in is it md me mk ml my no pl pm ps py rs so tf to us".split(" ");

const BARE_SUFFIXES = [...WEB_SUFFIXES, ...COUNTRY_CODES.filter((code) => !ONLY_AFTER_WWW.includes(code))];
const ANY_SUFFIX = [...WEB_SUFFIXES, ...COUNTRY_CODES];
const LABEL = String.raw`[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.`;

export const BARE_DOMAIN = new RegExp(
    // Not glued to an e-mail, a path or another word.
    String.raw`(?<![\w@/.:-])` +
        String.raw`((?:www\.(?:${LABEL})+(?:${ANY_SUFFIX.join("|")})|(?:${LABEL})+(?:${BARE_SUFFIXES.join("|")}))` +
        // Optional path, stopping before trailing punctuation or brackets.
        String.raw`(?:\/(?:(?!${ESCAPED_END})[^\s)<>"'\x60])*)?)` +
        String.raw`(?![\w@-])`,
    "gi"
);

export const TRAILING_PUNCTUATION = /[.,!?;:*_~]+$/;

// Code is shown as code, not previewed.
const CODE = /```[\s\S]*?```|`[^`\n]*`/g;

export interface FoundLink {
    /** Where the link starts in the text, and its text as typed (without trailing punctuation). */
    index: number;
    raw: string;
    /** The link to open: bare names get https://. */
    url: string;
    /** Sent as <link>, the Discord way, to go without a preview. */
    noPreview: boolean;
}

/** Every link in the text, in order (code left out, unless it is to be read too). */
export function findLinks(text: string | undefined, readCode = false): FoundLink[] {
    // Images, files and deleted messages can come without a text body.
    if (typeof text !== "string") return [];
    const withoutCode = readCode ? text : text.replace(CODE, (code) => " ".repeat(code.length));
    const found: FoundLink[] = [];
    const fullRanges: Array<[number, number]> = [];
    // <link>, typed or sent: the message box writes a typed one as &lt;link&gt;.
    const wrapped = (index: number, raw: string) => {
        const before = withoutCode.slice(0, index);
        const after = withoutCode.slice(index + raw.length);
        return (before.endsWith("<") || before.endsWith("&lt;")) && (after.startsWith(">") || after.startsWith("&gt;"));
    };

    for (const match of withoutCode.matchAll(FULL_URL)) {
        const index = match.index ?? 0;
        const raw = match[0].replace(TRAILING_PUNCTUATION, "");
        fullRanges.push([index, index + match[0].length]);
        found.push({ index, raw, url: raw, noPreview: wrapped(index, raw) });
    }

    for (const match of withoutCode.matchAll(BARE_DOMAIN)) {
        const index = match.index ?? 0;
        // Already part of a full URL.
        if (fullRanges.some(([start, end]) => index >= start && index < end)) continue;
        const raw = match[1].replace(TRAILING_PUNCTUATION, "");
        found.push({ index, raw, url: `https://${raw}`, noPreview: wrapped(index, raw) });
    }

    return found.sort((a, b) => a.index - b.index);
}

// A bare name is found from after its last letter outside a-z ("nchen.de" in "münchen.de"): such a Latin name goes whole
const CUT_NAME = /(?:(?![a-z])\p{Script=Latin}\p{M}*|[a-z]\p{M}+)$/iu;
const NAME_PART = /[\p{Script=Latin}\p{M}0-9.-]/u;

/**
 * The text with each of the chosen links sent as <link>, the way Discord marks a link without a preview. It stays a link
 * (Markdown shows <https://…> as one) and tapping it opens the same address. A bare name gets https:// so Markdown sees a
 * link rather than a tag. `readCode` marks links inside code too: for words that are one piece of a longer message, where
 * a chat may pair the code marks differently.
 */
export function quietLinks(text: string, chosen: (link: FoundLink) => boolean = () => true, readCode = false): string {
    let result = text;
    const links = findLinks(text, readCode);
    // From the end, so earlier positions stay right.
    for (let at = links.length - 1; at >= 0; at -= 1) {
        const link = links[at];
        if (link.noPreview || !chosen(link)) continue;
        const end = link.index + link.raw.length;
        let start = link.index;
        if (link.raw !== link.url && CUT_NAME.test(text.slice(0, start))) {
            // Never back into the link before
            const floor = at > 0 ? links[at - 1].index + links[at - 1].raw.length : 0;
            while (start > floor && NAME_PART.test(text[start - 1])) start -= 1;
        }
        const shown = link.raw === link.url ? link.raw : `https://${text.slice(start, end)}`;
        // A "\" just before would make Markdown read the "<" as a plain character: it gets one of its own
        const escaped = /\\*$/.exec(text.slice(0, start))?.[0].length ?? 0;
        result = `${result.slice(0, start)}${escaped % 2 ? "\\" : ""}<${shown}>${result.slice(end)}`;
    }
    return result;
}
