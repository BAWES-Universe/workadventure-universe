/** A named participant listed in a Matrix event. */
export interface MentionedPerson {
    id: string;
    name: string;
}

/** A mention as a received message shows it: `me` is whether it is the person reading. */
export interface ShownMention extends MentionedPerson {
    me: boolean;
    /**
     * What the message's own words called this person, when that is not their name in the room now (they were renamed, or their pill
     * says something else). It only helps find their "@Name" in the words: a chip is always drawn with the name the room knows.
     */
    aka?: string;
}

/** The longest "also called" name taken from a message: a sender's pill label may be anything, and only has to match the words. */
export const MAX_AKA_LENGTH = 64;

/** The names a mention may stand under in a message's words: the room's name for the person, and what the message called them. */
function spokenNames(mention: ShownMention): string[] {
    return mention.aka && mention.aka !== mention.name && mention.aka.length <= MAX_AKA_LENGTH
        ? [mention.name, mention.aka]
        : [mention.name];
}

/** Class of a chip in a message. */
export const MENTION_CHIP_CLASS = "mention-chip";
/** The chip of the person reading, in a message. */
export const MENTION_ME_CLASS = "mention-chip-me";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const BEFORE_AT = "(^|[\\s(\\[{\"'\\u060C\\u200E\\u200F,;:!?.-])";
const AFTER_NAME = "(?![\\p{L}\\p{N}_])";

/**
 * A message's HTML with the mentions drawn as chips: each "@Name" of a person it mentions, wherever it stands in the words
 * (not inside a link or code). The chip of the person reading is marked, so it shows gold.
 */
export function chipsInHtml(html: string, mentions: readonly ShownMention[] | undefined): string {
    if (!mentions || mentions.length === 0 || !html.includes("@")) return html;
    // People who share a name are told apart by order: the first "@Name" in the words is the first person of that name the sender
    // picked, the next is the next (the box lists people in the order their chips stand). A pill names its person outright.
    const byName = new Map<string, ShownMention[]>();
    for (const mention of mentions) {
        for (const name of spokenNames(mention)) {
            if (name === "") continue;
            const same = byName.get(name);
            if (!same) byName.set(name, [mention]);
            else if (!same.some((other) => other.id === mention.id)) same.push(mention);
        }
    }
    const names = Array.from(byName.keys()).sort((a, b) => b.length - a.length);
    if (!names.length) return html;
    const pattern = new RegExp(`${BEFORE_AT}@(${names.map(escapeRegExp).join("|")})${AFTER_NAME}`, "gu");

    // The chat has already cleaned the markup. Create only local spans and text nodes for member names.
    const holder = document.createElement("template");
    holder.innerHTML = html;
    // A pill (a link to the person, which a chat app sends for a mention) is a chip as well
    const byId = new Map<string, ShownMention>();
    for (const mention of mentions) byId.set(mention.id, mention);
    const pilled = new Set<string>();
    for (const link of Array.from(
        holder.content.querySelectorAll<HTMLAnchorElement>('a[href^="https://matrix.to/#/"]')
    )) {
        let id = "";
        try {
            id = decodeURIComponent((link.getAttribute("href") ?? "").slice("https://matrix.to/#/".length));
        } catch {
            continue;
        }
        const mention = byId.get(id);
        if (!mention) continue;
        pilled.add(id);
        const chip = document.createElement("span");
        chip.className = mention.me ? `${MENTION_CHIP_CLASS} ${MENTION_ME_CLASS}` : MENTION_CHIP_CLASS;
        chip.setAttribute("dir", "ltr");
        chip.textContent = `@${mention.name}`;
        link.replaceWith(chip);
    }
    // The people of a name that no pill covers, in order, for the plain "@Name" words to take one by one
    const waiting = new Map<string, ShownMention[]>();
    for (const [name, same] of byName)
        waiting.set(
            name,
            same.filter((mention) => !pilled.has(mention.id))
        );
    const walker = document.createTreeWalker(holder.content, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = (node as Text).parentElement;
        if (parent?.closest(`a, code, pre, .${MENTION_CHIP_CLASS}`)) continue;
        texts.push(node as Text);
    }
    for (const text of texts) {
        const value = text.data;
        pattern.lastIndex = 0;
        let last = 0;
        const parts: Node[] = [];
        for (let found = pattern.exec(value); found; found = pattern.exec(value)) {
            const lead = found[1];
            const same = byName.get(found[2]);
            if (!same) continue;
            // The next person of this name not met yet; once all are, the words keep to the last one
            const queue = waiting.get(found[2]) ?? [];
            const mention = queue.length > 1 ? (queue.shift() as ShownMention) : queue[0] ?? same[same.length - 1];
            const start = found.index + lead.length;
            if (start > last) parts.push(document.createTextNode(value.slice(last, start)));
            const chip = document.createElement("span");
            chip.className = mention.me ? `${MENTION_CHIP_CLASS} ${MENTION_ME_CLASS}` : MENTION_CHIP_CLASS;
            chip.setAttribute("dir", "ltr");
            chip.textContent = `@${mention.name}`;
            parts.push(chip);
            last = start + 1 + found[2].length;
        }
        if (parts.length === 0) continue;
        if (last < value.length) parts.push(document.createTextNode(value.slice(last)));
        text.replaceWith(...parts);
    }
    return holder.innerHTML;
}

const MARKDOWN_MARK = /[\\`*_{}[\]()#+\-.!|~<>&]/;
/** A Markdown mark, or an HTML entity the box wrote for & < > (which stays as it is). */
const MARK_OR_ENTITY = new RegExp(`&(?:amp|lt|gt);|${MARKDOWN_MARK.source}`, "g");
const CODE_SPAN = "```[\\s\\S]*?```|`[^`\\n]*`";

/** The way the box writes a name in the words: & < > as entities. */
function boxSpelling(name: string): string {
    return name.replace(/[&<>]/g, (char) => ESCAPES[char]);
}

/**
 * A message's words with each mentioned "@Name" made literal for Markdown (a name like **Sara** or a_b_ would otherwise turn into
 * bold or italics, and the chip could no longer find the name). The name is found as typed and as the box writes it (& < > as
 * entities). Code (fenced or inline) is left as it was written, but a name whose own characters are backticks is still a name.
 */
export function protectMentionNames(body: string, mentions: readonly ShownMention[] | undefined): string {
    if (!mentions || mentions.length === 0 || !body.includes("@")) return body;
    const spellings = new Set<string>();
    for (const mention of mentions) {
        for (const name of spokenNames(mention)) {
            if (!MARKDOWN_MARK.test(name)) continue;
            spellings.add(name);
            spellings.add(boxSpelling(name));
        }
    }
    if (spellings.size === 0) return body;
    const names = Array.from(spellings).sort((a, b) => b.length - a.length);
    // Whichever starts first wins: a "@" that begins a name is a name even when backticks follow, and code that starts before it is code
    const pattern = new RegExp(`(${CODE_SPAN})|${BEFORE_AT}@(${names.map(escapeRegExp).join("|")})${AFTER_NAME}`, "gu");
    return body.replace(pattern, (all: string, code: string | undefined, lead: string | undefined, name: string) =>
        code !== undefined
            ? all
            : `${lead}@${name.replace(MARK_OR_ENTITY, (mark) => (mark.length > 1 ? mark : `\\${mark}`))}`
    );
}

/** Whether any of the mentions is the person reading. */
export function mentionsMe(mentions: readonly ShownMention[] | undefined): boolean {
    return mentions?.some((mention) => mention.me) === true;
}

/** The mentions of a received message, with which one is the reader's. */
export function shownMentions(mentions: readonly MentionedPerson[], myId: string | undefined): ShownMention[] {
    return mentions.map((mention) => ({ ...mention, me: myId !== undefined && mention.id === myId }));
}
