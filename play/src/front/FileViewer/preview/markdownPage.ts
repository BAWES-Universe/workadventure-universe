/**
 * The small picture of a Markdown file: its top as a typeset page, without the marks. It is drawn on a canvas like every
 * other file picture, so nothing in the file can run or reach an outside address: pictures and HTML tags are left out.
 */
import { Marked, type Token, type Tokens } from "marked";
import { HEIGHT, NOTE_INK as INK, NOTE_PAPER as PAPER, WIDTH, imageOf, sheet } from "./canvas";

const QUIET = "#b9b1cc";
const CODE_PAPER = "#181528";
const CODE_INK = "#dfccff";
const EDGE = "#3d3459";
const SIDE = 40;
const TOP = 30;
/** Far more than one page of words: the rest of a long file is never read for its picture. */
const READ = 6000;

interface Run {
    text: string;
    bold?: boolean;
    italic?: boolean;
    mono?: boolean;
    /** A new line starts before these words. */
    newLine?: boolean;
}

interface Block {
    runs: Run[];
    size: number;
    line: number;
    above: number;
    below: number;
    indent: number;
    marker?: string;
    code?: boolean;
    quote?: boolean;
    rule?: boolean;
}

export type PageMark =
    | { kind: "words"; text: string; font: string; x: number; y: number; rtl: boolean; color: string }
    | { kind: "box"; x: number; y: number; width: number; height: number; color: string }
    | { kind: "dot"; x: number; y: number };

export type Measure = (text: string, font: string) => number;

const marked = new Marked({ gfm: true, async: false });

function isRtl(text: string): boolean {
    return /^[^a-zA-Z]*[\u0590-\u08ff]/.test(text);
}

/** The words as a person reads them: marked keeps signs such as & and < as their HTML names. */
function plain(text: string): string {
    if (!text.includes("&")) return text;
    const holder = document.createElement("textarea");
    holder.innerHTML = text;
    return holder.value;
}

/** HTML written inside a file gives its words only. The parsed page is inert: nothing in it loads or runs. */
function wordsOfHtml(html: string): string {
    const page = new DOMParser().parseFromString(html, "text/html");
    page.querySelectorAll("script, style").forEach((node) => node.remove());
    return (page.body.textContent ?? "").replace(/\s+/g, " ").trim();
}

function inline(tokens: Token[] | undefined, style: Omit<Run, "text"> = {}): Run[] {
    const runs: Run[] = [];
    for (const token of tokens ?? []) {
        if (token.type === "br") runs.push({ ...style, text: "", newLine: true });
        else if (token.type === "image" || token.type === "html") continue;
        else if (token.type === "codespan")
            runs.push({ ...style, mono: true, text: plain((token as Tokens.Codespan).text) });
        else {
            const nested = (token as Tokens.Generic).tokens;
            const next = {
                ...style,
                bold: style.bold || token.type === "strong",
                italic: style.italic || token.type === "em",
            };
            if (nested) runs.push(...inline(nested, next));
            else runs.push({ ...next, text: plain((token as Tokens.Text).text ?? "") });
        }
    }
    return runs;
}

/**
 * A file wraps its long lines, so one new line is usually only a space. Before bold words it stays a new line: that is how
 * "**Author:** ... / **Date:** ..." is written.
 */
function lines(runs: Run[]): Run[] {
    const out: Run[] = [];
    let ended = false;
    for (const run of runs) {
        const parts = run.text.split("\n");
        parts.forEach((part, index) => {
            const startsLine = (index === 0 && ended && !!run.bold) || (index === 0 && run.newLine);
            // A new line inside bold words, or inside plain ones, is a space.
            const text = index > 0 && part ? " " + part : part;
            if (text || startsLine) out.push({ ...run, text, newLine: !!startsLine });
        });
        if (run.text) ended = /\n[ \t]*$/.test(run.text);
    }
    return out;
}

const body = { size: 30, line: 42, above: 0, below: 12, indent: 0 };

function blocksOf(tokens: Token[], depth = 0): Block[] {
    const blocks: Block[] = [];
    const add = (runs: Run[], more: Partial<Block> = {}) => {
        if (runs.some((run) => run.text.trim())) blocks.push({ ...body, ...more, runs });
    };
    for (const token of tokens) {
        if (token.type === "heading") {
            const { depth: level, tokens: words } = token as Tokens.Heading;
            add(
                lines(inline(words, { bold: true })),
                level === 1
                    ? { size: 44, line: 54, above: 12, below: 8 }
                    : level === 2
                    ? { size: 34, line: 42, above: 12, below: 12 }
                    : { above: 8, below: 8 }
            );
        } else if (token.type === "paragraph" || token.type === "text") {
            const text = token as Tokens.Paragraph;
            add(lines(inline(text.tokens ?? [{ type: "text", raw: text.raw, text: text.text }])));
        } else if (token.type === "list") {
            const list = token as Tokens.List;
            list.items.forEach((item, index) => {
                const inner = blocksOf(item.tokens, depth + 1);
                const first = inner.find((block) => block.indent === 0);
                const indent = 32 * (depth + 1) + (list.ordered ? 10 : 0);
                if (first) {
                    first.marker = item.task
                        ? item.checked
                            ? "\u2611"
                            : "\u2610"
                        : list.ordered
                        ? `${Number(list.start || 1) + index}.`
                        : "•";
                }
                for (const block of inner) {
                    // A nested item already stands at its own depth.
                    if (block.indent === 0) block.indent = indent;
                    block.above = 0;
                    block.below = 0;
                }
                if (index === 0 && inner[0]) inner[0].above = 8;
                if (index === list.items.length - 1 && inner.length) inner[inner.length - 1].below = 12;
                blocks.push(...inner);
            });
        } else if (token.type === "code") {
            for (const [index, text] of (token as Tokens.Code).text.split("\n").slice(0, 12).entries()) {
                blocks.push({
                    ...body,
                    size: 26,
                    line: 36,
                    below: 0,
                    above: index ? 0 : 8,
                    code: true,
                    runs: [{ text, mono: true }],
                });
            }
        } else if (token.type === "blockquote") {
            for (const block of blocksOf((token as Tokens.Blockquote).tokens, depth)) {
                blocks.push({ ...block, quote: true, indent: block.indent + 24 });
            }
        } else if (token.type === "table") {
            const table = token as Tokens.Table;
            const row = (cells: Tokens.TableCell[], bold: boolean) =>
                cells.flatMap((cell, index) => [
                    ...(index ? [{ text: "  ·  " }] : []),
                    ...inline(cell.tokens, { bold }),
                ]);
            add(row(table.header, true), { below: 0, above: 8 });
            for (const cells of table.rows.slice(0, 12)) add(row(cells, false), { below: 0 });
        } else if (token.type === "hr") {
            blocks.push({ ...body, line: 2, above: 12, below: 12, rule: true, runs: [] });
        } else if (token.type === "html") {
            add([{ text: wordsOfHtml((token as Tokens.HTML).text) }]);
        }
    }
    return blocks;
}

/** The settings some files open with, between two "---" lines, are not part of the page. */
function withoutSettings(source: string): string {
    return source.replace(/^\uFEFF?---[ \t]*\r?\n(?=[\w-]+[ \t]*:)[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
}

interface Piece {
    text: string;
    font: string;
    width: number;
    gap: number;
}

/** Pieces that touch make one word, and a word is never split between two lines unless it is wider than the page. */
function wordsOf(block: Block, measure: Measure): { pieces: Piece[]; newLine: boolean }[] {
    const words: { pieces: Piece[]; newLine: boolean }[] = [];
    let open = false;
    let broken = false;
    for (const run of block.runs) {
        const font = `${run.italic ? "italic " : ""}${run.bold ? 700 : 400} ${block.size}px ${
            run.mono ? "monospace" : "sans-serif"
        }`;
        const space = measure(" ", font);
        if (run.newLine) {
            open = false;
            broken = true;
        }
        // Code keeps its spacing: the line is one piece.
        const parts = block.code ? [run.text] : run.text.split(/(\s+)/);
        for (const part of parts) {
            if (!part) continue;
            if (!block.code && /^\s+$/.test(part)) {
                open = false;
                continue;
            }
            const piece = { text: part, font, width: measure(part, font), gap: words.length ? space : 0 };
            if (open) words[words.length - 1].pieces.push({ ...piece, gap: 0 });
            else words.push({ pieces: [piece], newLine: broken });
            open = true;
            broken = false;
        }
    }
    return words;
}

/** A word wider than the page (a long address) goes on the next lines letter by letter. */
function cut(piece: Piece, room: number, measure: Measure): Piece[] {
    const parts: Piece[] = [];
    let text = "";
    for (const letter of piece.text) {
        if (text && measure(text + letter, piece.font) > room) {
            parts.push({ ...piece, text, width: measure(text, piece.font) });
            text = "";
        }
        text += letter;
    }
    if (text) parts.push({ ...piece, text, width: measure(text, piece.font) });
    return parts;
}

function linesOf(block: Block, room: number, measure: Measure): Piece[][] {
    const out: Piece[][] = [];
    let line: Piece[] = [];
    let used = 0;
    const end = () => {
        if (line.length) out.push(line);
        line = [];
        used = 0;
    };
    for (const word of wordsOf(block, measure)) {
        const width = word.pieces.reduce((total, piece) => total + piece.width, 0);
        if (word.newLine || (line.length && used + word.pieces[0].gap + width > room)) end();
        if (width > room) {
            for (const part of word.pieces.flatMap((piece) => cut(piece, room, measure))) {
                if (used + part.width > room) end();
                line.push(part);
                used += part.width;
            }
            continue;
        }
        used += (line.length ? word.pieces[0].gap : 0) + width;
        line.push(...word.pieces);
    }
    end();
    return out;
}

/**
 * One line from its starting side. Words of one style are drawn as one string, so the browser orders mixed Arabic and
 * English itself; a line with several styles is placed piece by piece, each run of the other language in its own order.
 */
function place(line: Piece[], rtl: boolean, start: number, y: number, color: string, measure: Measure): PageMark[] {
    if (line.every((piece) => piece.font === line[0].font)) {
        const text = line.map((piece, index) => (index && piece.gap ? " " : "") + piece.text).join("");
        const x = rtl ? start - measure(text, line[0].font) : start;
        return [{ kind: "words", text, font: line[0].font, x, y, rtl, color }];
    }
    const own = line.map((piece) =>
        /[\u0590-\u08ff]/.test(piece.text) ? true : /[a-zA-Z]/.test(piece.text) ? false : undefined
    );
    // Numbers and signs follow the page, unless both their neighbours read the other way.
    const ways = own.map((way, index) => {
        if (way !== undefined) return way;
        const before = own
            .slice(0, index)
            .reverse()
            .find((item) => item !== undefined);
        const after = own.slice(index + 1).find((item) => item !== undefined);
        return before === !rtl && after === !rtl ? !rtl : rtl;
    });
    const order: { piece: Piece; way: boolean; gap: number }[] = [];
    for (let from = 0; from < line.length; ) {
        let to = from + 1;
        while (to < line.length && ways[to] === ways[from]) to++;
        const group = line.slice(from, to).map((piece) => ({ piece, way: ways[from], gap: piece.gap }));
        if (ways[from] !== rtl) {
            group.reverse();
            // The space before the group stays before it; the spaces inside turn with their words.
            const gaps = [line[from].gap, ...group.slice(0, -1).map((item) => item.piece.gap)];
            group.forEach((item, index) => (item.gap = gaps[index]));
        }
        order.push(...group);
        from = to;
    }
    let at = start;
    return order.map(({ piece, way, gap }, index) => {
        const space = index ? gap : 0;
        const x = rtl ? at - space - piece.width : at + space;
        at = rtl ? x : x + piece.width;
        return { kind: "words", text: piece.text, font: piece.font, x, y, rtl: way, color };
    });
}

/** What to draw, top down, for as many whole lines as the page holds. Nothing to show gives an empty list. */
export function layoutMarkdown(source: string, measure: Measure): PageMark[] {
    const blocks = blocksOf(marked.lexer(withoutSettings(source).slice(0, READ)));
    const marks: PageMark[] = [];
    let y = TOP;
    let below = 0;
    // An Arabic file keeps its bullets and quotes on the right, also on a line that starts with an English name.
    const page = isRtl(blocks.map((block) => block.runs.map((run) => run.text).join("")).join(" "));
    for (const [index, block] of blocks.entries()) {
        if (index) y += Math.max(below, block.above);
        below = block.below;
        const text = block.runs.map((run) => run.text).join("");
        const rtl = block.code ? false : block.indent ? page : isRtl(text);
        if (block.rule) {
            if (y + 2 > HEIGHT) break;
            marks.push({ kind: "box", x: SIDE, y, width: WIDTH - SIDE * 2, height: 2, color: EDGE });
            y += 2;
            continue;
        }
        const inset = block.indent + (block.code ? 16 : 0);
        const room = WIDTH - SIDE * 2 - inset - (block.code ? 16 : 0);
        const start = rtl ? WIDTH - SIDE - inset : SIDE + inset;
        const rows = linesOf(block, room, measure);
        for (const [row, line] of (block.code && !rows.length ? [[] as Piece[]] : rows).entries()) {
            // A long line of code is cut at the edge of its box, not wrapped.
            if (block.code && row) break;
            if (y + block.line > HEIGHT) return marks;
            const baseline = y + Math.round(block.line / 2 + block.size * 0.35);
            if (block.code)
                marks.push({
                    kind: "box",
                    x: SIDE,
                    y,
                    width: WIDTH - SIDE * 2,
                    height: block.line,
                    color: CODE_PAPER,
                });
            if (block.quote)
                marks.push({
                    kind: "box",
                    x: rtl ? WIDTH - SIDE - 6 : SIDE,
                    y,
                    width: 6,
                    height: block.line,
                    color: EDGE,
                });
            if (row === 0 && block.marker) {
                // The mark stands 32 before the words, on their starting side.
                const edge = rtl ? start + 32 : start - 32;
                if (block.marker === "•") marks.push({ kind: "dot", x: rtl ? edge - 5 : edge + 5, y: baseline - 10 });
                else {
                    const font = `400 ${block.size}px sans-serif`;
                    const wide = measure(block.marker, font);
                    const x = rtl ? start + 8 : start - 8 - wide;
                    marks.push({ kind: "words", text: block.marker, font, x, y: baseline, rtl, color: INK });
                }
            }
            if (line.length)
                marks.push(
                    ...place(line, rtl, start, baseline, block.code ? CODE_INK : block.quote ? QUIET : INK, measure)
                );
            y += block.line;
        }
    }
    return marks;
}

export function markdownPage(source: string): string | undefined {
    const ctx = sheet(PAPER);
    const marks = layoutMarkdown(source, (text, font) => {
        ctx.font = font;
        return ctx.measureText(text).width;
    });
    if (!marks.length) return undefined;
    ctx.textAlign = "left";
    for (const mark of marks) {
        if (mark.kind === "box") {
            ctx.fillStyle = mark.color;
            ctx.fillRect(mark.x, mark.y, mark.width, mark.height);
        } else if (mark.kind === "dot") {
            ctx.fillStyle = INK;
            ctx.beginPath();
            ctx.arc(mark.x, mark.y, 5, 0, Math.PI * 2);
            ctx.fill();
        } else {
            ctx.fillStyle = mark.color;
            ctx.font = mark.font;
            ctx.direction = mark.rtl ? "rtl" : "ltr";
            // Code wider than its box stops at the box.
            ctx.fillText(mark.text, mark.x, mark.y);
        }
    }
    return imageOf(ctx.canvas);
}
