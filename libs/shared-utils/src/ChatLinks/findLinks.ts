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

/** Every link in the text, in order (code left out). */
export function findLinks(text: string | undefined): FoundLink[] {
    // Images, files and deleted messages can come without a text body.
    if (typeof text !== "string") return [];
    const withoutCode = text.replace(CODE, (code) => " ".repeat(code.length));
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

/**
 * The text with each of the chosen links sent as <link>, the way Discord marks a link without a preview. It stays a link
 * (Markdown shows <https://…> as one) and tapping it opens the same address. A bare name gets https:// so Markdown sees a
 * link rather than a tag.
 */
export function quietLinks(text: string, chosen: (link: FoundLink) => boolean = () => true): string {
    let result = text;
    // From the end, so earlier positions stay right.
    for (const link of findLinks(text).reverse()) {
        if (link.noPreview || !chosen(link)) continue;
        const shown = link.raw === link.url ? link.raw : link.url;
        result = `${result.slice(0, link.index)}<${shown}>${result.slice(link.index + link.raw.length)}`;
    }
    return result;
}
