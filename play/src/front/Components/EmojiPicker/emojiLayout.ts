// Where everything in the emoji list sits, worked out before anything is drawn: only the rows in view are put on the
// page, so the panel opens and scrolls quickly however many emoji there are.
import type { Emoji } from "./emojiData";

export const HEADING_HEIGHT = 32;
const SECTION_GAP = 4;

export interface EmojiSection {
    id: string;
    title: string;
    emojis: Emoji[];
    /** Its heading offers to add one. */
    addable?: boolean;
}

export type EmojiListRow =
    | { kind: "heading"; key: string; top: number; height: number; title: string; section: number; addable: boolean }
    | {
          kind: "emojis";
          key: string;
          top: number;
          height: number;
          emojis: Emoji[];
          section: number;
          /** This row's place among the emoji rows, for the arrow keys. */
          line: number;
      };

export interface EmojiListLayout {
    rows: EmojiListRow[];
    /** The emoji rows alone, in order. */
    lines: Extract<EmojiListRow, { kind: "emojis" }>[];
    /** Where each section's heading starts. */
    tops: number[];
    height: number;
}

export function layoutEmojiList(sections: EmojiSection[], columns: number, cell: number): EmojiListLayout {
    const layout: EmojiListLayout = { rows: [], lines: [], tops: [], height: 0 };
    let top = 0;
    sections.forEach((section, index) => {
        layout.tops.push(top);
        layout.rows.push({
            kind: "heading",
            key: `${section.id}:title`,
            top,
            height: HEADING_HEIGHT,
            title: section.title,
            section: index,
            addable: section.addable === true,
        });
        top += HEADING_HEIGHT;
        for (let start = 0; start < section.emojis.length; start += columns) {
            const row = {
                kind: "emojis" as const,
                key: `${section.id}:${start}`,
                top,
                height: cell,
                emojis: section.emojis.slice(start, start + columns),
                section: index,
                line: layout.lines.length,
            };
            layout.rows.push(row);
            layout.lines.push(row);
            top += cell;
        }
        top += SECTION_GAP;
    });
    layout.height = top;
    return layout;
}

/** The rows that fall between `from` and `to` pixels down the list: the first one, and one past the last. */
export function rowsBetween(rows: EmojiListRow[], from: number, to: number): [number, number] {
    let low = 0;
    let high = rows.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (rows[middle].top + rows[middle].height <= from) low = middle + 1;
        else high = middle;
    }
    let end = low;
    while (end < rows.length && rows[end].top < to) end++;
    return [low, end];
}

/** The section the list is scrolled to. */
export function sectionAt(tops: number[], scrollTop: number): number {
    let section = 0;
    while (section + 1 < tops.length && tops[section + 1] <= scrollTop + 8) section++;
    return section;
}

export interface EmojiPosition {
    line: number;
    column: number;
}

export type EmojiMove = "left" | "right" | "up" | "down" | "rowStart" | "rowEnd";

/** Where a key goes from an emoji: another emoji, "search" above the first row, or nowhere. */
export function emojiNeighbour(
    lines: { emojis: unknown[] }[],
    { line, column }: EmojiPosition,
    move: EmojiMove
): EmojiPosition | "search" | undefined {
    const last = (index: number) => lines[index].emojis.length - 1;
    switch (move) {
        case "left":
            if (column > 0) return { line, column: column - 1 };
            return line > 0 ? { line: line - 1, column: last(line - 1) } : undefined;
        case "right":
            if (column < last(line)) return { line, column: column + 1 };
            return line + 1 < lines.length ? { line: line + 1, column: 0 } : undefined;
        case "up":
            return line > 0 ? { line: line - 1, column: Math.min(column, last(line - 1)) } : "search";
        case "down":
            return line + 1 < lines.length ? { line: line + 1, column: Math.min(column, last(line + 1)) } : undefined;
        case "rowStart":
            return { line, column: 0 };
        case "rowEnd":
            return { line, column: last(line) };
    }
}
