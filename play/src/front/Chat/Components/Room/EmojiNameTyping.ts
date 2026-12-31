// Emoji names typed between colons in a message box, as Discord and Slack have it: ":sm" lists the names, and a
// finished ":smile:" turns into the emoji. Times (10:30), links and code are left alone.

import { withTone } from "../../../Components/EmojiPicker/emojiData";
import type { Emoji, SkinTone } from "../../../Components/EmojiPicker/emojiData";

/** The list scrolls, as Discord's does; past this many, typing one more letter finds it sooner than scrolling. */
export const LISTED = 50;

/** The name being typed just before the cursor. */
export interface TypedName {
    /** What stands after the colon, lower case. */
    query: string;
    /** The closing colon is there. */
    finished: boolean;
    /** Where the cursor is. */
    node: Text;
    offset: number;
    /** How many characters before the cursor the colons and the name take. */
    length: number;
}

// A colon starts a name at the start of a line, after a space, an opening mark or another emoji. After a letter, a
// digit, a slash or another colon it is part of a time, an address or a word.
const BEFORE = String.raw`(?<=^|[\s\u200B"'(\[{<>*~“‘«،]|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F)`;
const OPEN = new RegExp(`${BEFORE}:([a-z0-9_+\\-]{2,64})$`, "iu");
const FINISHED = new RegExp(`${BEFORE}:([a-z0-9_+\\-]{1,64}):$`, "iu");

// Code, as Markdown has it: from a run of backticks to the next run of the same length, or to the end while open
const CODE = /(?<!`)(`+)(?!`)(?:[\s\S]*?(?<!`)\1(?!`)|[\s\S]*$)/g;

/** The words typed on the cursor's line, up to the cursor. A box can hold one line as several pieces of text. */
function lineBefore(node: Text, offset: number): string {
    let line = node.data.slice(0, offset);
    for (let previous = node.previousSibling; previous instanceof Text; previous = previous.previousSibling) {
        line = previous.data + line;
    }
    return line;
}

/** The cursor in the box, as a place in a piece of text. */
function cursorIn(box: HTMLElement): { node: Text; offset: number } | undefined {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return undefined;
    const range = selection.getRangeAt(0);
    if (!range.collapsed || !box.contains(range.startContainer)) return undefined;
    let node: Node | null = range.startContainer;
    let offset = range.startOffset;
    if (!(node instanceof Text)) {
        node = node.childNodes[offset - 1] ?? null;
        offset = node instanceof Text ? node.length : 0;
    }
    return node instanceof Text ? { node, offset } : undefined;
}

/** True inside `code` or a ``` block, and in a word that is a web address. */
function inCodeOrAddress(box: HTMLElement, node: Text, offset: number, line: string): boolean {
    const word = line.slice(line.search(/\S*$/));
    if (word.includes("://") || /^www\./i.test(word)) return true;
    const all = document.createRange();
    all.setStart(box, 0);
    all.setEnd(node, offset);
    // Code that is still open takes in a letter put after the words; closed code ends before it
    const probe = `${all.toString()}x`;
    return [...probe.matchAll(CODE)].some((code) => code.index + code[0].length === probe.length);
}

export function typedName(box: HTMLElement): TypedName | undefined {
    const cursor = cursorIn(box);
    if (!cursor) return undefined;
    const line = lineBefore(cursor.node, cursor.offset);
    const found = FINISHED.exec(line) ?? OPEN.exec(line);
    if (!found || inCodeOrAddress(box, cursor.node, cursor.offset, line)) return undefined;
    return {
        query: found[1].toLowerCase(),
        finished: found[0].length === found[1].length + 2,
        node: cursor.node,
        offset: cursor.offset,
        length: found[0].length,
    };
}

export interface NamedEmoji {
    emoji: Emoji;
    /** The name shown in the list: the one that matched. */
    name: string;
}

/** The emoji a finished ":name:" stands for. Emoji earlier in the list win a shared name. */
export function emojiCalled(emojis: Emoji[], name: string): Emoji | undefined {
    return emojis.find((emoji) => emoji.names.includes(name));
}

/**
 * The emoji for what was typed after the colon, ordered as Discord orders them: those this person uses, the most used
 * first; then the name typed in full, usual names starting that way, other names starting that way, names holding it,
 * and emoji described by a word starting that way (":happy" lists the happy faces).
 */
export function emojisMatching(
    emojis: Emoji[],
    query: string,
    uses: Record<string, number> = {},
    limit = LISTED
): NamedEmoji[] {
    const ranks: NamedEmoji[][] = [[], [], [], [], []];
    for (const emoji of emojis) {
        if (emoji.names.includes(query)) {
            ranks[0].push({ emoji, name: query });
            continue;
        }
        const start = emoji.names.find((name) => name.startsWith(query));
        if (start) {
            ranks[start === emoji.names[0] ? 1 : 2].push({ emoji, name: start });
            continue;
        }
        const part = emoji.names.find((name) => name.includes(query));
        if (part) ranks[3].push({ emoji, name: part });
        else if (emoji.words.split(" ").some((word) => word.startsWith(query))) {
            ranks[4].push({ emoji, name: emoji.names[0] });
        }
    }
    // The sort keeps the order above between emoji used equally often
    const used = (named: NamedEmoji) => uses[named.emoji.char] ?? 0;
    return ranks
        .flat()
        .sort((a, b) => used(b) - used(a))
        .slice(0, limit);
}

/** Puts `text` where the colon and name were, and leaves the cursor after it. */
export function replaceTypedName(typed: TypedName, text: string): void {
    let node = typed.node;
    let offset = typed.offset - typed.length;
    while (offset < 0 && node.previousSibling instanceof Text) {
        node = node.previousSibling;
        offset += node.length;
    }
    const range = document.createRange();
    range.setStart(node, Math.max(offset, 0));
    range.setEnd(typed.node, typed.offset);
    range.deleteContents();
    const inserted = document.createTextNode(text);
    range.insertNode(inserted);
    range.setStart(inserted, inserted.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
}

/**
 * Words about to be sent, with every finished ":name:" left in them turned into its emoji: pasted ones, and ones a
 * keyboard put in all at once. Code and web addresses keep theirs, and so do the universe's own emojis (`own`), which
 * travel as their names. `words` can hold the box's own "&nbsp;".
 */
export function namesAsEmoji(
    words: string,
    emojis: Emoji[],
    tone: SkinTone = 0,
    own: { has(name: string): boolean } = new Set<string>()
): string {
    const afterBoundary = new RegExp(
        `(?:^|&nbsp;|[\\s\\u200B"'(\\[{*~“‘«،]|\\p{Extended_Pictographic}|\\p{Emoji_Modifier}|\\uFE0F)$`,
        "u"
    );
    const convert = (piece: string): string => {
        let replacedTo = -1;
        return piece.replace(/:([a-z0-9_+-]{1,64}):/gi, (whole: string, name: string, at: number) => {
            const before = piece.slice(0, at);
            if (at !== replacedTo && !afterBoundary.test(before)) return whole;
            const word = before.slice(before.search(/(?:(?!&nbsp;)\S)*$/));
            if (word.includes("://") || /^www\./i.test(word)) return whole;
            const emoji = own.has(name.toLowerCase()) ? undefined : emojiCalled(emojis, name.toLowerCase());
            if (!emoji) return whole;
            replacedTo = at + whole.length;
            return withTone(emoji, tone);
        });
    };
    let converted = "";
    let from = 0;
    for (const code of words.matchAll(CODE)) {
        converted += convert(words.slice(from, code.index)) + code[0];
        from = code.index + code[0].length;
    }
    return converted + convert(words.slice(from));
}
