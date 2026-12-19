import type { Readable } from "svelte/store";

/**
 * @ mentions in chat (bots and people, in bubbles and group chats).
 *
 * A mention is picked from the @ list and rides on the message as the id of the person picked: it is never guessed from the
 * words. The words keep a plain "@Name" so every chat, old or new, still reads sensibly.
 */

/** Someone who can be picked from the @ list. */
export interface MentionCandidate {
    /** Who they are in this chat: their space user id in nearby chat, their Matrix user id in a group chat. */
    id: string;
    name: string;
    /** A bot is listed like a person, with a line saying how to talk to it. */
    isBot: boolean;
    /** The chat's own picture of them (the one message rows show). */
    pictureStore?: Readable<string | undefined>;
    /** Their chat account: it gives their picture the colour message rows draw it on. */
    chatId?: string;
}

/** Someone a message mentions, as its sender picked them. */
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

/**
 * The most people one message mentions (the same limit the game server keeps): Discord's API documents the same cap for the users a
 * message can mention ("Array of user ids to mention, max 100", Allowed Mentions Object).
 */
export const MAX_MENTIONS = 100;

/** Class of the chip, in the box and in a message. */
export const MENTION_CHIP_CLASS = "mention-chip";
/** The chip of the person reading, in a message. */
export const MENTION_ME_CLASS = "mention-chip-me";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

/** Lowercase letters and numbers, accents and Arabic marks dropped: "Núra" and "nura" are the same name for the list. */
export function plainName(text: string): string {
    return text
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
}

/**
 * Who the list shows for what was typed after the @: names that start with it, or have a word that does, accents ignored.
 * Names that start with it come first, then the order they were given in is kept.
 */
export function filterCandidates(candidates: readonly MentionCandidate[], query: string): MentionCandidate[] {
    return filterAll(candidates, query).slice(0, MAX_LIST_ROWS);
}

/** The most rows the list draws: a big room shows its first matches, and more letters narrow it. */
export const MAX_LIST_ROWS = 50;

function filterAll(candidates: readonly MentionCandidate[], query: string): MentionCandidate[] {
    const wanted = plainName(query);
    if (wanted === "") return [...candidates];
    const starts: MentionCandidate[] = [];
    const inside: MentionCandidate[] = [];
    for (const candidate of candidates) {
        const name = plainName(candidate.name);
        if (name.startsWith(wanted)) starts.push(candidate);
        else if (name.split(" ").some((word) => word.startsWith(wanted))) inside.push(candidate);
    }
    return [...starts, ...inside];
}

/** The chip as the message box holds it: one piece that is picked, moved and deleted whole. */
export function mentionChipHtml(person: MentionedPerson): string {
    return `<span class="${MENTION_CHIP_CLASS}" contenteditable="false" data-mention-id="${escapeHtml(
        person.id
    )}" data-mention-name="${escapeHtml(person.name)}" dir="ltr">@${escapeHtml(person.name)}</span>`;
}

/**
 * What to send for what is in the box (HTML where the only markup is a line break and the chips): the chips become a plain
 * "@Name" in the words and their ids go in `mentions`. A chip whose person is listed twice counts once.
 */
export function readComposer(html: string): { words: string; mentions: MentionedPerson[] } {
    if (!html.includes(MENTION_CHIP_CLASS)) return { words: html, mentions: [] };
    // A template is inert: the words are parsed without anything in them loading or running
    const holder = document.createElement("template");
    holder.innerHTML = html;
    const mentions: MentionedPerson[] = [];
    for (const chip of Array.from(
        holder.content.querySelectorAll<HTMLElement>(`span.${MENTION_CHIP_CLASS}[data-mention-id]`)
    )) {
        const id = chip.dataset.mentionId ?? "";
        const name = chip.dataset.mentionName ?? "";
        if (id === "" || name === "") continue;
        if (!mentions.some((known) => known.id === id) && mentions.length < MAX_MENTIONS) mentions.push({ id, name });
        // The space the box puts after a chip is a plain one in the words
        const next = chip.nextSibling;
        if (next?.nodeType === Node.TEXT_NODE && (next as Text).data.startsWith("\u00A0")) {
            (next as Text).data = ` ${(next as Text).data.slice(1)}`;
        }
        chip.replaceWith(document.createTextNode(`@${name}`));
    }
    return { words: holder.innerHTML, mentions };
}

/** The @ typed just before the caret, and what follows it up to the caret: "@sa" is `{ query: "sa" }`. */
export interface ActiveMention {
    query: string;
    /** From the @ to the caret: what picking replaces. */
    range: Range;
}

const QUERY_BEFORE_CARET = /(^|[\s\u00A0([{"'،,;:!?.-])@([^\s@\u00A0]{0,40})$/u;

/** Whether the caret is right after an @ typed at the start of a word, and what was typed after it. */
export function activeMention(root: HTMLElement): ActiveMention | undefined {
    const selection = root.ownerDocument.defaultView?.getSelection();
    if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return undefined;
    const caret = selection.getRangeAt(0);
    const node = caret.startContainer;
    if (node.nodeType !== Node.TEXT_NODE || !root.contains(node)) return undefined;
    // A chip is one piece: never typed into
    if (node.parentElement?.closest(`.${MENTION_CHIP_CLASS}`)) return undefined;
    const before = (node.textContent ?? "").slice(0, caret.startOffset);
    const found = QUERY_BEFORE_CARET.exec(before);
    if (!found) return undefined;
    const query = found[2];
    const range = root.ownerDocument.createRange();
    range.setStart(node, caret.startOffset - query.length - 1);
    range.setEnd(node, caret.startOffset);
    return { query, range };
}

/** Whether the box holds as many people as a message can mention, so a person not in it yet cannot be added. */
export function mentionLimitReached(root: HTMLElement, personId: string): boolean {
    const chips = Array.from(root.querySelectorAll<HTMLElement>(`.${MENTION_CHIP_CLASS}`));
    return chips.length >= MAX_MENTIONS && !chips.some((chip) => chip.dataset.mentionId === personId);
}

/**
 * Puts the chip where the @ and what followed it were typed, with a space after it, and the caret after that. Says what happened:
 * "added"; "again" for a person already picked in this box (their name stays as words); "limit" when the box holds as many
 * people as a message can mention, in which case nothing is touched and what was typed stays.
 */
export function insertMention(
    root: HTMLElement,
    active: ActiveMention,
    person: MentionedPerson
): "added" | "again" | "limit" {
    const doc = root.ownerDocument;
    const chips = Array.from(root.querySelectorAll<HTMLElement>(`.${MENTION_CHIP_CLASS}`));
    const already = chips.some((chip) => chip.dataset.mentionId === person.id);
    if (!already && chips.length >= MAX_MENTIONS) return "limit";
    const holder = doc.createElement("template");
    holder.innerHTML = mentionChipHtml(person);
    const chip = holder.content.firstElementChild as HTMLElement;
    active.range.deleteContents();
    if (already) {
        // Picked twice: the words stay as typed, so nothing is lost
        active.range.insertNode(doc.createTextNode(`@${person.name} `));
        const selection = doc.defaultView?.getSelection();
        selection?.removeAllRanges();
        const after = doc.createRange();
        after.setStartAfter(active.range.endContainer);
        after.collapse(true);
        selection?.addRange(after);
        return "again";
    }
    const space = doc.createTextNode("\u00A0");
    active.range.insertNode(space);
    active.range.insertNode(chip);
    const selection = doc.defaultView?.getSelection();
    if (selection) {
        const after = doc.createRange();
        after.setStart(space, 1);
        after.collapse(true);
        selection.removeAllRanges();
        selection.addRange(after);
    }
    return "added";
}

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
    const pattern = new RegExp(`${BEFORE_AT}@(${names.map(escapeRegExp).join("|")})${AFTER_NAME}`, "gu");

    // A template is inert: a message is parsed here before it is cleaned, and nothing in it may load or run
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

/**
 * The words of a line a bot did not read, ready to send again with the bot mentioned ("Ask {bot}"): where the bot's name stands in
 * the sentence it becomes the mention, and when the line never said the name (it came right after the bot answered someone else) the
 * mention goes first. Words are the box's own (HTML where only a line break is markup), so the name is written as words.
 */
export function askAgainWords(words: string, botName: string): string {
    const name = botName.replace(/[&<>]/g, (char) => ESCAPES[char]);
    if (name.trim() === "") return words;
    const mention = `@${name}`;
    const lower = words.toLowerCase();
    if (lower.includes(mention.toLowerCase())) return words;
    const wholeWord = new RegExp(`(^|[^\\p{L}\\p{N}_])(${escapeRegExp(name)})(?![\\p{L}\\p{N}_])`, "iu");
    const found = wholeWord.exec(words);
    if (found) {
        const start = found.index + found[1].length;
        return `${words.slice(0, start)}${mention}${words.slice(start + found[2].length)}`;
    }
    return `${mention} ${words}`;
}

/** The box with a person's chip added at the end, after what is typed and followed by a space. A person already in the box is not added twice, and a box that holds the most a message can mention is left as it is. */
export function withMentionAdded(current: string, person: MentionedPerson): string {
    if (current.includes(`data-mention-id="${escapeHtml(person.id)}"`)) return current;
    // The same limit as the typed path: a chip past it would be sent as plain words, with no mention behind it
    const holder = document.createElement("template");
    holder.innerHTML = current;
    if (holder.content.querySelectorAll(`.${MENTION_CHIP_CLASS}`).length >= MAX_MENTIONS) return current;
    const typed = current.replace(/(?:<br\s*\/?>|&nbsp;|\s)+$/i, "");
    return `${typed === "" ? "" : `${typed}&nbsp;`}${mentionChipHtml(person)}&nbsp;`;
}

/** What a key does while the @ list is open: move the highlight, pick the highlighted row, or close the list. Other keys type on. */
export type MentionKeyAction = { kind: "move"; active: number } | { kind: "pick" } | { kind: "close" };

export function mentionKeyAction(
    key: string,
    options: { count: number; active: number; shift?: boolean; composing?: boolean }
): MentionKeyAction | undefined {
    const { count, active } = options;
    // A key pressed while a phone keyboard composes a word belongs to the keyboard
    if (options.composing || count <= 0) return undefined;
    switch (key) {
        case "ArrowDown":
            return { kind: "move", active: (active + 1) % count };
        case "ArrowUp":
            return { kind: "move", active: (active - 1 + count) % count };
        case "Enter":
        case "Tab":
            // Shift+Enter is a new line, and Shift+Tab leaves the box
            return options.shift ? undefined : { kind: "pick" };
        case "Escape":
            return { kind: "close" };
        default:
            return undefined;
    }
}

/**
 * Lets a mention break through a muted chat only now and then per sender: anyone in a chat can mention anyone, so a muted reader
 * is told at most once a minute by each person, never once for every line.
 */
export class MentionAlertLimiter {
    private readonly last = new Map<string, number>();

    constructor(private readonly gapMs = 60_000) {}

    allow(sender: string, now = Date.now()): boolean {
        const before = this.last.get(sender);
        if (before !== undefined && now - before < this.gapMs) return false;
        this.last.set(sender, now);
        // The oldest are forgotten, so a long-running page keeps a short list
        if (this.last.size > 200) {
            for (const [key, at] of this.last) if (now - at >= this.gapMs) this.last.delete(key);
        }
        return true;
    }
}

/** True when this person shares a name with a bot in the list: the row then says so, since bots and people look alike. */
export function lookalikeOfBot(candidate: MentionCandidate, candidates: readonly MentionCandidate[]): boolean {
    if (candidate.isBot) return false;
    const name = lookalikeKey(candidate.name);
    return candidates.some((other) => other.isBot && lookalikeKey(other.name) === name);
}

/** Letters of other alphabets that are drawn like Latin ones (a Cyrillic "а" for "a"). */
const LOOKALIKE_LETTERS: Record<string, string> = {
    а: "a",
    е: "e",
    о: "o",
    р: "p",
    с: "c",
    х: "x",
    у: "y",
    ѕ: "s",
    ј: "j",
    ԁ: "d",
    һ: "h",
    к: "k",
    м: "m",
    т: "t",
    в: "b",
    н: "h",
    α: "a",
    ο: "o",
    ρ: "p",
    ν: "v",
    κ: "k",
    τ: "t",
    υ: "u",
    χ: "x",
    // l, I, i, 1 and the Cyrillic і are drawn alike, and so are 0 and o
    i: "l",
    і: "l",
    ι: "l",
    ı: "l",
    "1": "l",
    "0": "o",
};

/** A name as the eye reads it: invisible characters dropped, spaces and accents ignored, drawn-alike letters the same. */
function lookalikeKey(name: string): string {
    return plainName(name.normalize("NFKC").replace(/\p{Cf}/gu, ""))
        .replace(/[^\p{L}\p{N}]/gu, "")
        .replace(/./gu, (char) => LOOKALIKE_LETTERS[char] ?? char);
}
