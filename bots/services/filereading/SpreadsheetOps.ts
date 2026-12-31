/**
 * Copy, split and change a workbook by code (#2200 steps 4 and 5). A Brick names the file and what to do; every cell is moved here,
 * never retyped by a model.
 *
 * One operation, one run of the parser process, on bytes that were fetched once:
 *
 *  1. the source is read twice (the library, and its own parts) and the two must agree on every cell and link;
 *  2. the result that is wanted is built from that and from the request, and frozen BEFORE anything is written;
 *  3. the new file is written, opened again both ways, and compared with the frozen result. Anything different, and nothing is made.
 *
 * A file is read and never run: no formula or macro is evaluated, no link is followed, and nothing in a cell is acted on.
 */
import { createHash } from 'node:crypto';
import type * as XLSXTypes from 'xlsx';
import { MAX_MADE_FILE_BYTES, MAX_MADE_FILE_CELLS, MAX_MADE_FILE_TABS, MAX_SHEET_CELL_CHARS, fileNameFor, isWebAddressText, receiptOfSheet, showsWebAddress } from '../../ai/MakeFileTool';
import { describeLink } from './LinkText';
import { ByteBudget, meterOfficeFile } from './ZipInspector';
import { READ_LIMITS } from './limits';
import { columnLetters, readRawWorkbook, type DefaultFont, type RawSheet, type RawWorkbook, type SheetFormat } from './workbookParts';
import { ReadRefusal, type ReadJob, type ReadOutput } from './types';
import type { CellChange, Loss, Problem, SheetFacts, SheetFile, SheetOp, SheetOpResult, TabFacts } from './sheetOpTypes';

type XLSXModule = typeof XLSXTypes;

/** A cell as this module holds it: what it says, how its number is shown, its link and its notes. */
export interface Cell {
    t: 's' | 'n' | 'b' | 'e' | 'z';
    v?: string | number | boolean;
    /** Number format, when it is not the ordinary one. */
    z?: string;
    /** The formula it had (the value is what is written). */
    f?: string;
    link?: { target: string; tip?: string };
    notes?: Array<{ a: string; t: string }>;
    /** The words a spreadsheet app shows for it. */
    w?: string;
}

export interface Tab {
    name: string;
    hidden: number;
    /** By address. */
    cells: Map<string, Cell>;
    merges: string[];
    rows: Map<number, { hidden?: boolean; height?: number }>;
    cols: Array<Record<string, unknown> | undefined>;
    filter?: string;
    /** The page margins, as they were. */
    margins?: Record<string, number>;
}

export interface Book {
    tabs: Tab[];
    date1904: boolean;
    rightToLeft: boolean;
}

/** The most columns and rows a sheet file has. */
const LAST_COLUMN = 16_384;
const LAST_ROW = 1_048_576;
/** Rows looked at for the column names a split is asked by. */
const HEADER_SEARCH_ROWS = 50;
/** The rows under the first one where a title's column names are looked for most closely. */
const TITLE_WINDOW = 10;
/** The most rows offered when asking which one has the column names. */
const MAX_ROW_CHOICES = 4;

export function address(row: number, column: number): string {
    return `${columnLetters(column)}${row + 1}`;
}

export function position(ref: string): { r: number; c: number } {
    const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref);
    if (!match) throw new ReadRefusal('invalid', 'a cell has no usable address');
    let c = 0;
    for (const letter of match[1]) c = c * 26 + (letter.charCodeAt(0) - 64);
    return { r: Number(match[2]) - 1, c: c - 1 };
}

/**
 * A cell as a person writes it ("b2", "$B$2") as "B2", or null when it is no place on a sheet. A "$" only before the column or the
 * row: one anywhere else is a slip, and dropping it would name another cell.
 */
export function cellRef(written: string): string | null {
    // Plain letters only, checked before upper-casing: "ß1" upper-cased is another cell, "SS1"
    const match = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})$/.exec(written.trim());
    if (!match) return null;
    const ref = `${match[1].toUpperCase()}${match[2]}`;
    const at = position(ref);
    return at.c < LAST_COLUMN && at.r < LAST_ROW ? ref : null;
}

export function range(ref: string): { s: { r: number; c: number }; e: { r: number; c: number } } {
    const [start, end] = ref.replace(/\$/g, '').split(':');
    const s = position(start);
    return { s, e: end ? position(end) : s };
}

const rangeText = (r: { s: { r: number; c: number }; e: { r: number; c: number } }): string => `${address(r.s.r, r.s.c)}:${address(r.e.r, r.e.c)}`;

/** Something a person would see in the cell. */
export function hasContent(cell: Cell): boolean {
    if (cell.link || cell.notes) return true;
    // A formula filled down a column with nothing to show yet is not data; one with no saved result may show something
    if (cell.f) return cell.v === undefined || String(cell.v).trim() !== '';
    if (cell.t === 'z') return false;
    return !(cell.t === 's' && String(cell.v ?? '').trim() === '');
}

/** The library's sheet as this module's tab. */
function tabOf(sheet: XLSXTypes.WorkSheet, name: string, hidden: number): Tab {
    const cells = new Map<string, Cell>();
    for (const key of Object.keys(sheet)) {
        if (key.startsWith('!')) continue;
        const source = sheet[key];
        const notes = Array.isArray(source.c) && source.c.length ? source.c.map((one: XLSXTypes.Comment) => ({ a: String(one.a ?? ''), t: String(one.t ?? '') })) : undefined;
        const target: string | undefined = typeof source.l?.Target === 'string' && source.l.Target ? source.l.Target : undefined;
        const formula: string | undefined = typeof source.f === 'string' && source.f ? source.f : undefined;
        const stub = source.t === 'z' || source.v === undefined || source.v === null;
        if (stub && !notes && !target && !formula) continue;
        const cell: Cell = stub ? { t: 'z' } : { t: source.t, v: source.v };
        if (typeof source.z === 'string' && source.z && source.z !== 'General' && !stub) cell.z = source.z;
        if (formula) cell.f = formula;
        if (target) cell.link = { target, ...(source.l.Tooltip ? { tip: String(source.l.Tooltip) } : {}) };
        if (notes) cell.notes = notes;
        if (typeof source.w === 'string') cell.w = source.w;
        cells.set(key, cell);
    }
    const rows = new Map<number, { hidden?: boolean; height?: number }>();
    (sheet['!rows'] ?? []).forEach((row, index) => {
        if (row && (row.hidden || row.hpt)) rows.set(index, { ...(row.hidden ? { hidden: true } : {}), ...(row.hpt ? { height: row.hpt } : {}) });
    });
    return {
        name,
        hidden,
        cells,
        merges: (sheet['!merges'] ?? []).map(rangeText),
        rows,
        cols: Array.from((sheet['!cols'] ?? []) as Array<Record<string, unknown> | undefined>, (col) => (col ? { ...col } : undefined)),
        ...(sheet['!autofilter']?.ref ? { filter: String(sheet['!autofilter'].ref) } : {}),
        ...(sheet['!margins'] ? { margins: { ...sheet['!margins'] } } : {}),
    };
}

export function loadBook(XLSX: XLSXModule, bytes: Uint8Array): XLSXTypes.WorkBook {
    return XLSX.read(bytes, { type: 'array', cellFormula: true, cellNF: true, cellStyles: true, sheetStubs: true, cellDates: false, cellText: true, cellHTML: false });
}

export function bookOf(workbook: XLSXTypes.WorkBook, raw: RawWorkbook): Book {
    const states = workbook.Workbook?.Sheets ?? [];
    return {
        tabs: workbook.SheetNames.map((name, index) => tabOf(workbook.Sheets[name], name, Number(states[index]?.Hidden ?? 0))),
        date1904: raw.date1904,
        rightToLeft: raw.sheets.some((sheet) => sheet.rightToLeft),
    };
}

export const sameText = (a: unknown, b: unknown): boolean => String(a).replace(/\r\n?/g, '\n') === String(b).replace(/\r\n?/g, '\n');

/** Whether the library read every cell and link the file's own parts hold, and read them the same. */
export function readsAgree(raw: RawSheet, tab: Tab): boolean {
    for (const [ref, one] of raw.cells) {
        if (one.v === undefined && !one.formula) continue;
        const cell = tab.cells.get(ref);
        if (!cell) return false;
        if (one.v === undefined) continue;
        if (one.t === 's' || one.t === 'str' || one.t === 'inlineStr') {
            if (cell.t !== 's' || !sameText(cell.v, one.v)) return false;
        } else if (one.t === 'b') {
            if (cell.t !== 'b' || Boolean(cell.v) !== (one.v === '1' || one.v === 'true')) return false;
        } else if (one.t === 'e') {
            if (cell.t !== 'e') return false;
        } else if (one.t === 'n' && one.v !== '') {
            if (cell.t !== 'n' || cell.v !== Number(one.v)) return false;
        }
    }
    if (raw.links.length === 0) return true;
    // Cells with a value by row, so a link is compared with the cells it covers and not with every cell of the tab
    const byRow = new Map<number, Array<[number, string]>>();
    for (const [ref, one] of raw.cells) {
        if (one.v === undefined) continue;
        const at = position(ref);
        const row = byRow.get(at.r);
        if (row) row.push([at.c, ref]);
        else byRow.set(at.r, [[at.c, ref]]);
    }
    const covered = (ref: string, target: string) => tab.cells.get(ref)?.link?.target === target;
    for (const link of raw.links) {
        const area = range(link.ref);
        if (!covered(address(area.s.r, area.s.c), link.target)) return false;
        const rows = area.e.r - area.s.r < byRow.size ? Array.from({ length: area.e.r - area.s.r + 1 }, (_, i) => area.s.r + i) : [...byRow.keys()].filter((row) => row >= area.s.r && row <= area.e.r);
        for (const row of rows) {
            for (const [column, ref] of byRow.get(row) ?? []) {
                if (column >= area.s.c && column <= area.e.c && !covered(ref, link.target)) return false;
            }
        }
    }
    return true;
}

/** An empty cell a link lies on: nothing and an empty text read as the same thing, as the writer turns one into the other. */
export const linkedBlank = (cell: Cell): boolean => !!cell.link && (cell.t === 'z' || (cell.t === 's' && cell.v === ''));

/** One tab written as one comparable text: every cell's type, value, number format, link target and note, and what is merged or hidden. */
function canonical(tab: Tab): string {
    const cells = [...tab.cells]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([ref, cell]) => [ref, linkedBlank(cell) ? 'z' : cell.t, cell.t === 'z' || linkedBlank(cell) ? null : cell.v, cell.z ?? null, cell.link?.target ?? null, cell.link?.tip ?? null, cell.notes?.map((note) => [note.a, note.t]) ?? null]);
    const hiddenRows = [...tab.rows].filter(([, row]) => row.hidden).map(([index]) => index).sort((a, b) => a - b);
    const hiddenColumns = tab.cols.flatMap((col, index) => (col?.hidden ? [index] : []));
    return JSON.stringify([tab.name, tab.hidden, cells, [...tab.merges].sort(), hiddenRows, hiddenColumns, tab.filter ?? null]);
}

function sheetFor(tab: Tab): XLSXTypes.WorkSheet {
    const sheet: XLSXTypes.WorkSheet = {};
    let lastRow = -1;
    let lastColumn = -1;
    const reach = (r: number, c: number) => {
        lastRow = Math.max(lastRow, r);
        lastColumn = Math.max(lastColumn, c);
    };
    for (const [ref, cell] of tab.cells) {
        const at = position(ref);
        reach(at.r, at.c);
        sheet[ref] = {
            t: cell.t,
            ...(cell.t === 'z' ? {} : { v: cell.v }),
            ...(cell.z ? { z: cell.z } : {}),
            ...(cell.link ? { l: { Target: cell.link.target, ...(cell.link.tip ? { Tooltip: cell.link.tip } : {}) } } : {}),
            ...(cell.notes ? { c: cell.notes.map((note) => ({ ...note })) } : {}),
        };
    }
    for (const merge of tab.merges) reach(range(merge).e.r, range(merge).e.c);
    if (lastRow >= 0) sheet['!ref'] = rangeText({ s: { r: 0, c: 0 }, e: { r: lastRow, c: lastColumn } });
    if (tab.merges.length) sheet['!merges'] = tab.merges.map(range);
    if (tab.rows.size) {
        const rows: XLSXTypes.RowInfo[] = [];
        for (const [index, row] of tab.rows) rows[index] = { ...(row.hidden ? { hidden: true } : {}), ...(row.height ? { hpt: row.height } : {}) };
        sheet['!rows'] = rows;
    }
    if (tab.cols.length) sheet['!cols'] = tab.cols.map((col) => (col ? { ...col } : {}));
    if (tab.filter) sheet['!autofilter'] = { ref: tab.filter };
    if (tab.margins) sheet['!margins'] = { ...tab.margins };
    return sheet;
}

/**
 * The library writes a tab by visiting every place between A1 and its last one, empty places too, so that is what is counted and
 * bounded, as make_file does: two cells in far corners of the grid must not keep a parser busy until it is stopped. Each tab's used
 * area is first drawn tight round what it holds, whatever the source file declared.
 */
function tooSpread(XLSX: XLSXModule, workbook: XLSXTypes.WorkBook, maxCells: number): boolean {
    let places = 0;
    for (const name of workbook.SheetNames) {
        const sheet = workbook.Sheets[name];
        let lastRow = -1;
        let lastColumn = -1;
        for (const key of Object.keys(sheet)) {
            if (key.startsWith('!')) continue;
            const at = position(key);
            lastRow = Math.max(lastRow, at.r);
            lastColumn = Math.max(lastColumn, at.c);
        }
        for (const merge of sheet['!merges'] ?? []) {
            lastRow = Math.max(lastRow, merge.e.r);
            lastColumn = Math.max(lastColumn, merge.e.c);
        }
        if (lastRow < 0) continue;
        sheet['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: lastRow, c: lastColumn } });
        places += (lastRow + 1) * (lastColumn + 1);
    }
    return places > maxCells;
}

/** A new workbook holding these tabs and nothing else. */
function write(XLSX: XLSXModule, book: Book, maxCells: number, font: DefaultFont | undefined, formats: readonly (SheetFormat | undefined)[]): Buffer | null {
    const workbook = XLSX.utils.book_new();
    for (const tab of book.tabs) XLSX.utils.book_append_sheet(workbook, sheetFor(tab), tab.name);
    workbook.Workbook = {
        WBProps: { date1904: book.date1904 },
        Sheets: book.tabs.map((tab) => ({ Hidden: tab.hidden as XLSXTypes.SheetProps['Hidden'] })),
        ...(book.rightToLeft ? { Views: [{ RTL: true }] } : {}),
    };
    return tooSpread(XLSX, workbook, maxCells) ? null : writeBytes(XLSX, workbook, font, formats);
}

/**
 * The library leaves out a cell that holds nothing and has no number format, and its link with it (a linked title spread over empty
 * cells), so such a cell is written with an empty text. A cell it writes anyway is left as it is.
 */
function keepLinksOnEmptyCells(workbook: XLSXTypes.WorkBook): void {
    for (const name of workbook.SheetNames) {
        const sheet = workbook.Sheets[name];
        for (const key of Object.keys(sheet)) {
            const cell = key.startsWith('!') ? undefined : sheet[key];
            if (cell?.l && typeof cell.f !== 'string' && cell.z === undefined && (cell.t === 'z' || cell.v === undefined || cell.v === null)) Object.assign(cell, { t: 's', v: '' });
        }
    }
}

const xmlText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The library writes every workbook in its own default font, and drops each tab's default column width and row height. The
 * source's own are put back, so a file that was not styled looks as it did. `formats` follows the order of the workbook's tabs.
 */
function writeBytes(XLSX: XLSXModule, workbook: XLSXTypes.WorkBook, font: DefaultFont | undefined, formats: readonly (SheetFormat | undefined)[]): Buffer {
    keepLinksOnEmptyCells(workbook);
    const bytes = Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true, cellStyles: true }) as Uint8Array);
    // Its own font is the library's: nothing to put back
    const ownFont = font && !(font.name === 'Calibri' && font.size === '12') ? font : undefined;
    if (!ownFont && !formats.some(Boolean)) return bytes;
    const CFB = XLSX.CFB ?? (XLSX as XLSXModule & { default: XLSXModule }).default.CFB;
    const zip = CFB.read(bytes, { type: 'buffer' });
    let changed = false;
    const rewrite = (path: string, edit: (xml: string) => string) => {
        const part = CFB.find(zip, path);
        if (!part) return;
        const xml = Buffer.from(part.content).toString('utf8');
        const next = edit(xml);
        if (next === xml) return;
        part.content = Buffer.from(next, 'utf8');
        part.size = part.content.length;
        changed = true;
    };
    if (ownFont) {
        const own = `<font><sz val="${xmlText(ownFont.size)}"/><color theme="1"/><name val="${xmlText(ownFont.name)}"/><family val="2"/></font>`;
        rewrite('/xl/styles.xml', (styles) => styles.replace(/<font>[\s\S]*?<\/font>/, () => own));
    }
    formats.forEach((format, index) => {
        if (!format) return;
        const element = `<sheetFormatPr ${Object.entries(format).map(([name, value]) => `${name}="${xmlText(value)}"`).join(' ')}/>`;
        rewrite(`/xl/worksheets/sheet${index + 1}.xml`, (xml) => {
            const bare = xml.replace(/<sheetFormatPr\b[^>]*\/>/, '');
            // Its place is fixed: after the views, before the columns and the rows
            return bare.replace(/<cols>|<sheetData\b/, (next) => `${element}${next}`);
        });
    });
    return changed ? Buffer.from(CFB.write(zip, { fileType: 'zip', type: 'buffer', compression: true }) as Uint8Array) : bytes;
}

const linkedCells = (tab: Tab) => [...tab.cells].flatMap(([ref, cell]) => (cell.link ? [{ ref, target: cell.link.target, shows: !!cell.f || (cell.t !== 'z' && String(cell.v ?? '').trim() !== '') }] : []));

/**
 * Linked cells that show nothing and only repeat a link counted beside them: a link over several cells (a linked, merged title) is one
 * link, and a made copy holds it on each of them. Cells touching each other with the same link are one such block: where none of a
 * block shows anything, its first cell is counted.
 */
export function blankRepeats(linked: ReadonlyArray<{ ref: string; target: string; shows: boolean }>): Set<string> {
    const left = new Map(linked.map((one) => [one.ref, one]));
    const out = new Set<string>();
    for (const first of linked) {
        if (!left.delete(first.ref)) continue;
        const block = [first];
        for (let i = 0; i < block.length; i++) {
            const { r, c } = position(block[i].ref);
            for (const beside of [r > 0 && address(r - 1, c), address(r + 1, c), c > 0 && address(r, c - 1), address(r, c + 1)]) {
                const one = beside ? left.get(beside) : undefined;
                if (one && one.target === first.target) {
                    left.delete(one.ref);
                    block.push(one);
                }
            }
        }
        const blank = block.filter((one) => !one.shows);
        for (const one of blank.length === block.length ? blank.slice(1) : blank) out.add(one.ref);
    }
    return out;
}

function addressCells(tab: Tab): number {
    const repeated = blankRepeats(linkedCells(tab));
    let count = 0;
    for (const [ref, cell] of tab.cells) {
        if (repeated.has(ref)) continue;
        if (describeLink(cell.link?.target)?.kind === 'web' || (cell.t === 's' && showsWebAddress(String(cell.v)))) count += 1;
    }
    return count;
}

/**
 * Open the bytes that would be sent and compare them with what was wanted: every tab by the library, and the library by the file's
 * own parts. When anything differs, the answer is the mismatch, naming the tab it is in.
 */
async function reopen(XLSX: XLSXModule, bytes: Buffer, names: readonly string[], wanted: readonly string[], rightToLeft: boolean, deadline: number): Promise<TabFacts[] | Problem> {
    const raw = await readRawWorkbook(bytes, deadline);
    const workbook = loadBook(XLSX, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const book = bookOf(workbook, raw);
    if (book.tabs.length !== wanted.length || raw.sheets.length !== wanted.length) return { reason: 'mismatch' };
    for (let i = 0; i < wanted.length; i++) {
        if (canonical(book.tabs[i]) !== wanted[i] || !readsAgree(raw.sheets[i], book.tabs[i]) || raw.sheets[i].rightToLeft !== rightToLeft) return { reason: 'mismatch', tab: names[i] };
    }
    return book.tabs
        .filter((tab) => !tab.hidden)
        .map((tab) => {
            // The receipt's rows and clickable cells are counted without the cells that only repeat a link
            const repeated = blankRepeats(linkedCells(tab));
            const sheet = Object.fromEntries(Object.entries(workbook.Sheets[tab.name]).filter(([ref]) => !repeated.has(ref)));
            return { ...receiptOfSheet(XLSX, tab.name, sheet), addressCells: addressCells(tab) };
        });
}

/** Makes one file of these tabs, or says why not. */
async function makeFile(
    XLSX: XLSXModule,
    limits: WriteLimits,
    name: string,
    book: Book,
    font: DefaultFont | undefined,
    formats: readonly (SheetFormat | undefined)[],
    deadline: number
): Promise<SheetFile | Problem> {
    if (book.tabs.some((tab) => [...tab.cells.values()].some((cell) => typeof cell.v === 'string' && cell.v.length > MAX_SHEET_CELL_CHARS))) return { reason: 'too_big' };
    // Frozen before the writer is given anything: what is compared with the new file never comes from the writer
    const wanted = book.tabs.map(canonical);
    const bytes = write(XLSX, book, limits.maxCells, font, formats);
    if (!bytes) return { reason: 'too_many_cells' };
    if (bytes.length > limits.maxBytes) return { reason: 'too_big' };
    const tabs = await reopen(XLSX, bytes, book.tabs.map((tab) => tab.name), wanted, book.rightToLeft, deadline);
    if (!Array.isArray(tabs)) return tabs;
    return { name, base64: bytes.toString('base64'), tabs };
}

const isProblem = (made: SheetFile | Problem): made is Problem => 'reason' in made;

export const LINK_FORMULA = /HYPERLINK\s*\(/i;
export const PLAIN_LINK_FORMULA = /^\s*HYPERLINK\(\s*"((?:[^"]|"")*)"\s*(?:,[\s\S]*)?\)\s*$/i;

/** Why a tab's formulas can't be copied as values, or null. A link written by a formula with its address in it becomes a real link. */
function formulasToValues(tab: Tab, raw: RawSheet): Problem | null {
    for (const [ref, one] of raw.cells) {
        if (one.formula && one.v === undefined) return { reason: 'formula_without_value', tab: tab.name, cell: ref };
    }
    for (const [ref, cell] of tab.cells) {
        if (!cell.f || !LINK_FORMULA.test(cell.f)) continue;
        const plain = (cell.f.match(/HYPERLINK\s*\(/gi)?.length ?? 0) === 1 ? PLAIN_LINK_FORMULA.exec(cell.f) : null;
        if (!plain) return { reason: 'link_formula', tab: tab.name, cell: ref };
        if (!cell.link) cell.link = { target: plain[1].replace(/""/g, '"') };
    }
    return null;
}

const linkCount = (tabs: readonly Tab[]): number => tabs.reduce((sum, tab) => sum + linkedCells(tab).length - blankRepeats(linkedCells(tab)).size, 0);
const formulaCount = (tabs: readonly Tab[]): number => tabs.reduce((sum, tab) => sum + [...tab.cells.values()].filter((cell) => cell.f).length, 0);

function lossesOf(raw: RawWorkbook, sheets: readonly RawSheet[]): Loss[] {
    const all = new Set<Loss>(raw.losses);
    for (const sheet of sheets) for (const loss of sheet.losses) all.add(loss);
    return [...all];
}

type WriteLimits = NonNullable<ReadJob['make']>;
type WritingSource = Source & { limits: WriteLimits };

export interface Source {
    raw: RawWorkbook;
    workbook: XLSXTypes.WorkBook;
    book: Book;
}

/** The tab a person named, among those that are not hidden; a problem when there is no one such tab. */
export function findTab(source: Source, wanted: string): number | Problem {
    const names = source.book.tabs.map((tab) => tab.name);
    let at = names.indexOf(wanted);
    if (at < 0) {
        const folded = names.flatMap((name, index) => (fold(name) === fold(wanted) ? [index] : []));
        if (folded.length !== 1) return { reason: 'no_such_tab', tab: wanted };
        at = folded[0];
    }
    // A hidden tab is named, never read or copied
    return source.book.tabs[at].hidden ? { reason: 'hidden_tab', tab: names[at] } : at;
}

export const visibleNames = (source: Source): string[] => source.book.tabs.filter((tab) => !tab.hidden).map((tab) => tab.name);

function declined(problems: Problem[], otherTabs: string[] = [], tabs?: string[]): SheetOpResult {
    return { status: 'declined', problems, otherTabs, ...(tabs ? { tabs } : {}) };
}

/** What stands in the way of copying these tabs. */
function copyProblems(source: Source, indexes: readonly number[]): Problem[] {
    const problems: Problem[] = [];
    for (const index of indexes) {
        const tab = source.book.tabs[index];
        const problem = !readsAgree(source.raw.sheets[index], tab) ? ({ reason: 'unreliable_read', tab: tab.name } as Problem) : formulasToValues(tab, source.raw.sheets[index]);
        if (problem) problems.push(problem);
    }
    return problems;
}

/** How many links in these tabs point to a tab of the source that the new file does not have. */
function linksToLeftOut(source: Source, tabs: readonly Tab[]): number {
    const kept = new Set(tabs.map((tab) => tab.name.toLowerCase()));
    const gone = new Set(source.book.tabs.map((tab) => tab.name.toLowerCase()).filter((name) => !kept.has(name)));
    let count = 0;
    for (const tab of tabs) {
        for (const cell of tab.cells.values()) {
            const place = /^#(?:'((?:[^']|'')+)'|([^'!]+))!/.exec(cell.link?.target ?? '');
            if (place && gone.has((place[1]?.replace(/''/g, "'") ?? place[2]).toLowerCase())) count += 1;
        }
    }
    return count;
}

function factsOf(source: Source, indexes: readonly number[], tabs: readonly Tab[]): SheetFacts {
    return {
        links: linkCount(tabs),
        savedFormulas: formulaCount(tabs),
        notCarried: lossesOf(source.raw, indexes.map((index) => source.raw.sheets[index])),
        hiddenTabsLeftOut: 0,
    };
}

async function copyTabs(
    XLSX: XLSXModule,
    source: WritingSource,
    indexes: readonly number[],
    name: string,
    digest: string,
    deadline: number
): Promise<SheetOpResult> {
    const tabs = indexes.map((index) => source.book.tabs[index]);
    const rightToLeft = indexes.some((index) => source.raw.sheets[index].rightToLeft);
    const mixed = new Set(indexes.map((index) => source.raw.sheets[index].rightToLeft)).size > 1;
    const made = await makeFile(XLSX, source.limits, fileNameFor(plain(name), 'xlsx'), { tabs, date1904: source.book.date1904, rightToLeft }, source.raw.defaultFont, indexes.map((index) => source.raw.sheets[index].format), deadline);
    // Which other tabs can still be offered on their own, when one of several did not check out
    if (isProblem(made)) return declined([made], made.tab ? tabs.map((tab) => tab.name).filter((one) => one !== made.tab) : []);
    const facts = factsOf(source, indexes, tabs);
    const leftOut = linksToLeftOut(source, tabs);
    if (leftOut) facts.linksToLeftOut = leftOut;
    if (mixed && !facts.notCarried.includes('direction')) facts.notCarried.push('direction');
    return { status: 'ok', digest, files: [made], facts };
}

async function copy(XLSX: XLSXModule, source: WritingSource, op: Extract<SheetOp, { op: 'copy' }>, digest: string, deadline: number): Promise<SheetOpResult> {
    let indexes: number[];
    if (op.tabs?.length) {
        const found = op.tabs.map((name) => findTab(source, name));
        const missing = found.filter((one): one is Problem => typeof one !== 'number');
        if (missing.length) return declined(missing, [], visibleNames(source));
        // In the source's own order, each tab once
        indexes = [...new Set(found as number[])].sort((a, b) => a - b);
    } else indexes = source.book.tabs.flatMap((tab, index) => (tab.hidden ? [] : [index]));
    if (indexes.length === 0) return declined([{ reason: 'empty_tab' }]);
    if (indexes.length > source.limits.maxTabs) return declined([{ reason: 'too_many_tabs', limit: source.limits.maxTabs }]);
    const problems = copyProblems(source, indexes);
    if (problems.length) {
        const bad = new Set(problems.map((problem) => problem.tab));
        return declined(problems, indexes.map((index) => source.book.tabs[index].name).filter((name) => !bad.has(name)));
    }
    if (indexes.reduce((sum, index) => sum + source.book.tabs[index].cells.size, 0) > source.limits.maxCells) return declined([{ reason: 'too_many_cells' }]);
    const result = await copyTabs(XLSX, source, indexes, op.name?.trim() || `${op.base} (2)`, digest, deadline);
    if (result.status === 'ok') result.facts.hiddenTabsLeftOut = op.tabs?.length ? 0 : source.book.tabs.filter((tab) => tab.hidden).length;
    return result;
}

/** A name compared as a person would type it back from what was said: case, spaces, kind of quote and invisible marks aside. */
export const fold = (text: unknown): string =>
    plain(String(text ?? ''))
        .replace(/["“”„‟«»＂`]/g, "'")
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/…$/, '')
        .toLowerCase();
/** Headers that name what a row belongs to. */
const ID_LIKE = /(^|[^a-z])(id|code|ref|key|no|number)([^a-z]|$)|#|رقم|معر|رمز|كود/i;

interface Header {
    row: number;
    column: number;
}

/** A row that could hold the column names, as it is offered: its number in the sheet and what it says. */
export interface HeaderChoice {
    row: number;
    names: string[];
}

type RowsOf = Map<number, Map<number, Cell>>;

/** A cell short enough to be a column name, and not a note that happens to hold the word asked for. */
const readsLikeHeading = (text: string): boolean => {
    const words = text.split(' ').length;
    return words <= 4 && !(words >= 3 && /\d/.test(text));
};
const startsAWord = (text: string, part: string): boolean => new RegExp(`(^|[^\\p{L}\\p{N}])${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(text);
/** What stands in a cell for "nothing here": it says nothing about what kind of column it is in. */
const PLACEHOLDER = /^(n\/?a|-+|–|—|\?+|tbd|tbc|none|nil|null)$/i;
/** Words a title is made of, which a column name seldom is. */
const TITLE_WORD = /(^|\s)(report|summary|list|sheet|statement|export|register|overview|tracker|dashboard|log)(\s|$)|تقرير|كشف|قائمة|ملخص/i;
const isYear = (cell: Cell): boolean => cell.t === 'n' && Number.isInteger(cell.v) && (cell.v as number) >= 1900 && (cell.v as number) <= 2100;
/** A number or date (a date is a number here) that isn't a year: what rows of data hold, and column names almost never do. */
const isFigure = (cell: Cell): boolean => cell.t === 'n' && !isYear(cell);
const isPlaceholder = (cell: Cell): boolean => cell.t === 's' && PLACEHOLDER.test(String(cell.v).trim());

/**
 * Where the column names are and which one to split by, or what to ask. A row taken wrongly copies real rows into every file
 * and makes "every row appears once" untrue, so only the first row of the table is ever taken without asking, and only when
 * nothing further down could be the column names instead. Otherwise the person says which row (`headerRow`, counted from 1 as
 * a spreadsheet app numbers it), and a row they give is always used or refused: the same question is never asked twice.
 * A first row that reads like the rows under it may be data: then they may also say there are no column names (`headerRow` 0),
 * the column is named by its letter, and every row is data (`row` -1).
 */
export function findColumn(
    rows: RowsOf,
    wanted: string | undefined,
    headerRow?: number
): Header | { options: string[]; letters?: true } | { headers: HeaderChoice[]; none?: true } | { badRow: number } {
    const all = [...rows].sort(([a], [b]) => a - b);
    const titles = (cells: Map<number, Cell>) => [...cells].sort(([a], [b]) => a - b).filter(([, cell]) => hasContent(cell));
    const known = new Map<number, Array<[number, Cell]>>();
    const filled = (row: number): Array<[number, Cell]> => {
        let cells = known.get(row);
        if (!cells) known.set(row, (cells = titles(rows.get(row) ?? new Map<number, Cell>())));
        return cells;
    };
    const width = (row: number): number => filled(row).length;
    const shown = (cell: Cell | undefined): string => String(cell?.w ?? cell?.v ?? '').trim();
    const names = (row: number): string[] => filled(row).map(([, cell]) => shown(cell));
    const labelled = (row: number, columns: number[]): string[] => {
        const every = names(row);
        return columns.map((column) => {
            const text = shown(rows.get(row)?.get(column));
            return every.filter((name) => fold(name) === fold(text)).length > 1 ? `${text} (column ${columnLetters(column)})` : text;
        });
    };
    const columnsOf = (row: number): { options: string[] } => {
        const columns = filled(row).map(([column]) => column);
        const likely = columns.filter((column) => ID_LIKE.test(String(rows.get(row)?.get(column)?.v ?? '')));
        return { options: labelled(row, likely.length >= 2 ? likely : columns) };
    };
    const askedFor = fold(wanted);
    // Folding every cell of a large tab is slow: a cell of plain letters without the longest word asked for can't match
    const word = (askedFor.match(/[\p{L}\p{N}]+/gu) ?? []).sort((a, b) => b.length - a.length)[0] ?? '';
    const mayHold = (raw: string): boolean => !word || raw.toLowerCase().includes(word) || /[^\x20-\x7E\u0600-\u061B\u061D-\u06FF]/.test(raw);
    const matching = (row: number, fits: (text: string, asked: string) => boolean): number[] =>
        filled(row)
            .filter(([, cell]) => {
                const raw = String(cell.w ?? cell.v ?? '');
                return mayHold(raw) && fits(fold(raw), askedFor);
            })
            .map(([column]) => column);
    const exactly = (row: number) => matching(row, (text, asked) => text === asked);
    const partly = (row: number) => matching(row, (text, asked) => text.includes(asked));
    const found = (row: number, columns: number[]): Header | { options: string[] } => (columns.length === 1 ? { row, column: columns[0] } : { options: labelled(row, columns) });
    const asked = wanted?.trim() ?? '';
    /**
     * One bare letter, or letters said with the word "column", means the column of that letter and never a part of a heading's
     * words ("b" is in "Number"). Two or three bare letters may well be such words ("Qty"), so they are looked for as words first.
     */
    const meansLetter = /^(?:[A-Z]|column\s+[A-Z]{1,3})$/i.test(asked);
    const letterColumn = (): number | null => {
        const letters = /^(?:.*\(column\s+|column\s+)?([A-Z]{1,3})\)?$/i.exec(asked);
        if (!letters) return null;
        let column = 0;
        for (const letter of letters[1].toUpperCase()) column = column * 26 + (letter.charCodeAt(0) - 64);
        return column - 1;
    };
    const byLetter = (row: number): Header | null => {
        const column = letterColumn();
        const cell = column === null ? undefined : rows.get(row)?.get(column);
        return column !== null && cell && hasContent(cell) ? { row, column } : null;
    };
    /** The columns of this row the asked words point to: a heading that is exactly those words always wins. */
    const askedIn = (row: number): number[] => {
        const exact = exactly(row);
        if (exact.length) return exact;
        if (!meansLetter) return partly(row);
        const at = byLetter(row);
        return at ? [at.column] : [];
    };
    /** The column asked for, in the one row that holds the column names. */
    const inRow = (row: number): Header | { options: string[] } => {
        if (!asked) return columnsOf(row);
        const columns = askedIn(row);
        return columns.length ? found(row, columns) : byLetter(row) ?? columnsOf(row);
    };

    // They said there are no column names: the column is a letter, and every row is data
    if (headerRow === 0) {
        const used = [...new Set(all.flatMap(([row]) => filled(row).map(([column]) => column)))].sort((a, b) => a - b);
        const column = letterColumn();
        return column !== null && used.includes(column) ? { row: -1, column } : { options: used.map((one) => columnLetters(one)), letters: true };
    }

    // The row they said holds the names: used, or refused when there is nothing under it to split
    if (headerRow !== undefined) {
        const row = headerRow - 1;
        return width(row) && all.some(([other]) => other > row && width(other)) ? inRow(row) : { badRow: headerRow };
    }

    const searched = all.slice(0, HEADER_SEARCH_ROWS).map(([row]) => row).filter((row) => width(row) > 0);
    if (!searched.length) return { options: [] };
    const first = searched.find((row) => width(row) >= 2) ?? searched[0];
    const single = !searched.some((row) => width(row) >= 2);
    const after = searched.filter((row) => row > first);
    const same = (row: number): boolean => width(row) === width(first) && filled(first).every(([column, cell]) => rows.get(row)?.get(column)?.t === cell.t && rows.get(row)?.get(column)?.v === cell.v);

    // The columns with something in them under each of the rows looked at
    const under = new Map<number, Set<number>>();
    const seen = new Set<number>();
    for (let i = all.length - 1; i >= 0; i--) {
        const [row] = all[i];
        if (i < HEADER_SEARCH_ROWS) under.set(row, new Set(seen));
        // Not `filled`: putting every row of a large tab in order takes longer than the rest of this
        for (const [column, cell] of all[i][1]) if (hasContent(cell)) seen.add(column);
    }
    /** Every column with something under this row has a name in it. */
    const covers = (row: number): boolean => {
        const named = new Set(filled(row).map(([column]) => column));
        return [...(under.get(row) ?? [])].every((column) => named.has(column));
    };
    /** Everything under this row in the column is a number, a date or yes and no. */
    const typed = new Map<string, boolean>();
    const typedBelow = (row: number, column: number): boolean => {
        const key = `${row}:${column}`;
        let answer = typed.get(key);
        if (answer === undefined) {
            let some = false;
            let text = false;
            for (const [other, cells] of all) {
                const cell = cells.get(column);
                if (other <= row || !cell || !hasContent(cell) || isPlaceholder(cell)) continue;
                if (cell.t === 's') {
                    text = true;
                    break;
                }
                some = true;
            }
            typed.set(key, (answer = some && !text));
        }
        return answer;
    };
    const hasFigure = (row: number): boolean => filled(row).some(([, cell]) => isFigure(cell));
    /** A cell of this row names an ID, a code and the like. With a digit in it, it is one ("Ref 12") and names nothing. */
    const idName = (row: number): boolean => filled(row).some(([, cell]) => cell.t === 's' && ID_LIKE.test(shown(cell)) && !/\d/.test(shown(cell)));
    /**
     * This row reads like the rows under it: no word of it names a column of numbers, and it holds a figure above a column of
     * figures, or a word that comes again further down its own column.
     */
    const readsAsData = (row: number): boolean => {
        const cells = filled(row);
        if (cells.some(([column, cell]) => cell.t === 's' && !isPlaceholder(cell) && typedBelow(row, column))) return false;
        if (cells.some(([column, cell]) => isFigure(cell) && typedBelow(row, column))) return true;
        return cells.length >= 2 && cells.some(([column, cell]) => cell.t === 's' && !isPlaceholder(cell) && comesAgain(row, column, cell));
    };
    /** The same words stand again further down this column, outside a repeat of the first row. */
    const comesAgain = (row: number, column: number, cell: Cell): boolean =>
        // The value is looked at first: most rows differ there, and a whole row is dearer to read
        all.some(([other, line]) => other > row && line.get(column)?.t === 's' && line.get(column)?.v === cell.v && !same(other));

    // Signs in the table's shape that the first row may be a title above the column names
    const shape: number[] = [];
    const second = after[0];
    if (second !== undefined && !covers(first)) {
        // A heading row's extra columns have data under them (a stray note's don't), and it doesn't read like data itself
        const named = new Set(filled(first).map(([column]) => column));
        const heads = (row: number): boolean => filled(row).every(([column]) => named.has(column) || (under.get(row)?.has(column) ?? false));
        const wider = after.find((row) => width(row) > width(first) && covers(row) && heads(row) && !readsAsData(row));
        if (wider !== undefined) shape.push(wider);
    }
    if (width(first) <= 2) {
        // A blank line under a few narrow rows
        let previous = first;
        for (const row of after.slice(0, TITLE_WINDOW)) {
            if (width(row) > 2) break;
            if (row !== previous + 1) {
                shape.push(row);
                break;
            }
            previous = row;
        }
    }
    if (second !== undefined && width(second) >= 2 && !same(second) && !hasFigure(second)) {
        const namesAColumnOfNumbers = filled(second).some(([column, cell]) => cell.t === 's' && !isPlaceholder(cell) && typedBelow(second, column));
        if (namesAColumnOfNumbers || (idName(second) && !idName(first))) shape.push(second);
    }

    const ask = (others: number[]): { headers: HeaderChoice[] } => ({
        headers: [first, ...[...new Set(others)].filter((row) => row !== first).slice(0, MAX_ROW_CHOICES - 1)]
            .sort((a, b) => a - b)
            .map((row) => ({ row: row + 1, names: names(row) })),
    });

    /**
     * A bare letter is also a common value (a grade, a block): a row holding it could be the column names only when none of its
     * words stands anywhere else in its column, above or below, other than in a repeat of that row.
     */
    const mayBeNames = (row: number): boolean => {
        if (!meansLetter) return true;
        const cells = filled(row);
        const repeats = (other: number): boolean => width(other) === cells.length && cells.every(([column, cell]) => rows.get(other)?.get(column)?.v === cell.v);
        return !hasFigure(row) && !cells.some(([column, cell]) => cell.t === 's' && !isPlaceholder(cell) && all.some(([other, line]) => other !== row && line.get(column)?.v === cell.v && !repeats(other)));
    };

    // The first row may be data itself: they say whether it holds the column names, or that nothing does. A letter names no
    // heading, so unless row 1 shows that it is column names, a column asked by letter is such a case
    const namesShow = idName(first) || filled(first).some(([column, cell]) => cell.t === 's' && typedBelow(first, column));
    const byLetterOnly = !namesShow && !exactly(first).length && (meansLetter || (/^[A-Z]{2,3}$/i.test(asked) && !partly(first).length));
    if (searched.length > 1 && !single && (readsAsData(first) || byLetterOnly)) {
        const others = [...shape, ...(asked ? after.filter((row) => exactly(row).length > 0 && !hasFigure(row) && mayBeNames(row)) : [])];
        return { ...ask(others), none: true };
    }

    if (!asked) {
        // A lone column may sit under a one-line title
        if (single && searched.length >= 3 && !same(second)) return ask([second]);
        return shape.length ? ask(shape) : columnsOf(first);
    }

    const exact = exactly(first);
    const mine = askedIn(first);
    // A wide first row that names a column of numbers is the headings: a row holding such a number is data, whatever words it has
    const firstIsSure = width(first) >= 3 && covers(first) && filled(first).some(([column]) => typedBelow(first, column));
    const isData = (row: number): boolean => firstIsSure && filled(row).some(([column, cell]) => cell.t !== 's' && !isYear(cell) && typedBelow(first, column));
    const others = after.filter((row) => !same(row) && (single || width(row) >= 2) && !isData(row));
    const named = others.filter((row) => exactly(row).length > 0 && mayBeNames(row));
    // The word inside a longer name further down. When the first row has the exact name, only near the top or after a blank line
    const holding = (row: number) => matching(row, (text, asked) => startsAWord(text, asked) && readsLikeHeading(text));
    // A letter is no word to look for inside longer names
    const holders = new Map((meansLetter ? [] : others).map((row) => [row, holding(row)] as const).filter(([, columns]) => columns.length > 0));
    // A lone column asked by letter may sit under a one-line title, as when no column is named
    if (meansLetter && !exact.length && single && searched.length >= 3 && !same(second) && !hasFigure(second)) shape.push(second);
    // Nor is there a name to find under a narrow title, so an ID name just under it is asked about even when row 1 has one too
    if (meansLetter && !exact.length && width(first) <= 2) {
        const below = after.slice(0, TITLE_WINDOW).find((row) => width(row) >= 2 && !same(row) && idName(row) && mayBeNames(row));
        if (below !== undefined) shape.push(below);
    }
    const times = new Map<number, number>();
    for (const columns of holders.values()) for (const column of columns) times.set(column, (times.get(column) ?? 0) + 1);
    const headingish = (row: number): boolean => filled(row).every(([, cell]) => isYear(cell) || (cell.t === 's' && readsLikeHeading(shown(cell)) && !/\d/.test(shown(cell))));
    const titled = mine.length > 0 && !exact.length && mine.some((column) => TITLE_WORD.test(shown(rows.get(first)?.get(column))));
    if (titled && second !== undefined && width(second) >= 2 && !same(second) && !hasFigure(second)) shape.push(second);
    const near = others.filter((row, at) => {
        const columns = holders.get(row);
        if (!columns) return false;
        if (exact.length && at >= TITLE_WINDOW && rows.has(row - 1)) return false;
        // The first row holds the name and is as wide: the word again in the rows under it is their values ("Team A" under
        // "Team"), unless it is there once in its column, near the top, in a row that reads like column names and not values
        if (!mine.length || width(row) > width(first)) return true;
        // A column name is not one of the values under it
        if (at >= TITLE_WINDOW || !headingish(row) || filled(row).some(([column, cell]) => cell.t === 's' && !isPlaceholder(cell) && comesAgain(row, column, cell))) return false;
        const once = columns.filter((column) => times.get(column) === 1);
        if (!exact.length) return once.length > 0;
        return width(first) <= 2 && once.length > 0;
    });
    const over = mine.length ? [] : searched.filter((row) => row < first && exactly(row).length > 0);
    const rivals = [...over, ...named, ...near, ...shape];
    if (rivals.length) return ask(rivals);
    return mine.length ? found(first, mine) : byLetter(first) ?? columnsOf(first);
}

/** A name taken from a file, without the invisible marks that would let it read as something else. */
const plain = (name: string): string => name.replace(/[\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '');

/** A part's name: the key as it is shown, made unique without regard to case. */
function uniqueName(wanted: string, taken: Set<string>): string {
    let name = fileNameFor(plain(wanted), 'xlsx');
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${fileNameFor(plain(wanted), 'xlsx').slice(0, -'.xlsx'.length)} (${n}).xlsx`;
    taken.add(name.toLowerCase());
    return name;
}

async function split(XLSX: XLSXModule, source: WritingSource, op: Extract<SheetOp, { op: 'split' }>, digest: string, deadline: number): Promise<SheetOpResult> {
    let index: number;
    if (op.tab?.trim()) {
        const found = findTab(source, op.tab);
        if (typeof found !== 'number') return declined([found], [], visibleNames(source));
        index = found;
    } else {
        const withData = source.book.tabs.flatMap((tab, at) => (!tab.hidden && [...tab.cells.values()].some(hasContent) ? [at] : []));
        if (withData.length === 0) return declined([{ reason: 'empty_tab' }]);
        if (withData.length > 1) return { status: 'ask', about: 'tab', options: withData.map((at) => source.book.tabs[at].name) };
        index = withData[0];
    }
    const tab = source.book.tabs[index];
    const problems = copyProblems(source, [index]);
    if (problems.length) return declined(problems);
    if (tab.cells.size > source.limits.maxCells) return declined([{ reason: 'too_many_cells', tab: tab.name }]);

    const rows: RowsOf = new Map();
    for (const [ref, cell] of tab.cells) {
        const at = position(ref);
        if (!rows.has(at.r)) rows.set(at.r, new Map());
        rows.get(at.r)!.set(at.c, cell);
    }
    const withContent: RowsOf = new Map([...rows].filter(([, cells]) => [...cells.values()].some(hasContent)));
    if (withContent.size === 0) return declined([{ reason: 'empty_tab', tab: tab.name }]);
    const header = findColumn(withContent, op.column, op.headerRow);
    if ('badRow' in header) return declined([{ reason: 'bad_header_row', tab: tab.name, row: header.badRow }]);
    if ('headers' in header) return { status: 'ask', about: 'row', options: header.headers, ...(header.none ? { none: true } : {}) };
    if ('options' in header) return { status: 'ask', about: 'column', options: header.options, ...(header.letters ? { letters: true } : {}) };

    // With no column names the column is called by its letter, and every row is data
    const headerCells = rows.get(header.row) ?? new Map<number, Cell>();
    const columnName = header.row < 0 ? columnLetters(header.column) : String(headerCells.get(header.column)?.w ?? headerCells.get(header.column)?.v ?? '').trim();
    const titles = [...headerCells].filter(([, cell]) => hasContent(cell));
    const dataRows = [...withContent.keys()].filter((row) => row > header.row).sort((a, b) => a - b);
    const groups = new Map<string, { shown: string; rows: number[] }>();
    const blank: number[] = [];
    let repeated = 0;
    for (const row of dataRows) {
        const cells = rows.get(row)!;
        const isHeader =
            [...cells].filter(([, cell]) => hasContent(cell)).length === titles.length && titles.every(([column, cell]) => cells.get(column)?.t === cell.t && cells.get(column)?.v === cell.v);
        if (isHeader) {
            repeated += 1;
            continue;
        }
        const key = cells.get(header.column);
        if (!key || key.t === 'z' || String(key.v).trim() === '') {
            blank.push(row);
            continue;
        }
        if (key.t === 'e') return declined([{ reason: 'unclear_key', tab: tab.name, cell: address(row, header.column) }]);
        const identity = `${key.t}\u0000${String(key.v)}`;
        const shown = key.t === 'n' ? key.w ?? String(key.v) : key.t === 'b' ? (key.v ? 'TRUE' : 'FALSE') : String(key.v);
        if (!groups.has(identity)) groups.set(identity, { shown, rows: [] });
        groups.get(identity)!.rows.push(row);
    }

    const merges = tab.merges.map(range);
    // A block over several rows of data ties rows together: they can't be given to different files as they are
    if (merges.some((merge) => merge.e.r > header.row && merge.s.r !== merge.e.r)) return declined([{ reason: 'merged_rows', tab: tab.name }]);
    const parts: Array<{ shown: string | null; rows: number[] }> = [...groups.values(), ...(blank.length ? [{ shown: null, rows: blank }] : [])];
    if (parts.length === 0) return declined([{ reason: 'empty_tab', tab: tab.name }]);
    if (parts.length > source.limits.maxTabs) return declined([{ reason: 'too_many_parts', limit: source.limits.maxTabs, tab: tab.name }]);

    const taken = new Set<string>();
    const files: SheetFile[] = [];
    let blankPart: SheetFacts['blankPart'];
    let links = 0;
    let formulas = 0;
    let total = 0;
    for (const part of parts) {
        if (Date.now() > deadline) throw new ReadRefusal('timeout', 'it took too long to read');
        // Every row above the column names, and the names, stay where they are; this part's rows follow them in their order
        const newRow = new Map<number, number>();
        for (const row of rows.keys()) if (row <= header.row) newRow.set(row, row);
        for (const row of tab.rows.keys()) if (row <= header.row) newRow.set(row, row);
        part.rows.forEach((row, i) => newRow.set(row, header.row + 1 + i));
        const cells = new Map<string, Cell>();
        for (const [row, at] of newRow) for (const [column, cell] of rows.get(row) ?? []) cells.set(address(at, column), cell);
        const heights = new Map<number, { hidden?: boolean; height?: number }>();
        for (const [row, info] of tab.rows) if (newRow.has(row)) heights.set(newRow.get(row)!, info);
        const lastRow = header.row + part.rows.length;
        const filter = tab.filter ? range(tab.filter) : null;
        const own: Tab = {
            name: tab.name,
            hidden: 0,
            cells,
            merges: merges.filter((merge) => newRow.has(merge.s.r) && newRow.has(merge.e.r)).map((merge) => rangeText({ s: { r: newRow.get(merge.s.r)!, c: merge.s.c }, e: { r: newRow.get(merge.e.r)!, c: merge.e.c } })),
            rows: heights,
            cols: tab.cols,
            ...(tab.margins ? { margins: tab.margins } : {}),
            ...(filter ? { filter: rangeText({ s: filter.s, e: { r: lastRow, c: filter.e.c } }) } : {}),
        };
        const label = part.shown ?? `${/[\u0600-\u06FF]/.test(columnName) ? 'بدون' : 'no'} ${columnName}`;
        const made = await makeFile(XLSX, source.limits, uniqueName(`${op.base} - ${label}`, taken), { tabs: [own], date1904: source.book.date1904, rightToLeft: source.raw.sheets[index].rightToLeft }, source.raw.defaultFont, [source.raw.sheets[index].format], deadline);
        if (isProblem(made)) return declined([{ ...made, tab: tab.name }]);
        files.push(made);
        total += made.base64.length;
        if (total > READ_LIMITS.maxOutputBytes - source.limits.maxBytes) return declined([{ reason: 'too_big', tab: tab.name }]);
        links += linkCount([own]);
        formulas += formulaCount([own]);
        if (part.shown === null) blankPart = { name: made.name, rows: part.rows.length };
    }

    // Each row of data is in exactly one part
    const placed = parts.flatMap((part) => part.rows);
    if (placed.length !== dataRows.length - repeated || new Set(placed).size !== placed.length) return declined([{ reason: 'mismatch', tab: tab.name }]);

    const seen = new Map<string, string>();
    const lookAlikes: Array<[string, string]> = [];
    for (const group of groups.values()) {
        const like = fold(group.shown);
        const other = seen.get(like);
        if (other !== undefined) lookAlikes.push([other, group.shown]);
        else seen.set(like, group.shown);
    }
    const last = dataRows.length ? dataRows[dataRows.length - 1] : header.row;
    const titleRows = [...withContent.keys()].filter((row) => row < header.row).length;
    const hiddenColumns = tab.cols.some((col) => col?.hidden);
    const hiddenRows = dataRows.some((row) => tab.rows.get(row)?.hidden);
    const leftOut = linksToLeftOut(source, [tab]);
    return {
        status: 'ok',
        digest,
        files,
        facts: {
            links,
            savedFormulas: formulas,
            notCarried: lossesOf(source.raw, [source.raw.sheets[index]]),
            hiddenTabsLeftOut: 0,
            column: columnName,
            ...(header.row < 0 ? { noHeadings: true } : {}),
            splitOf: `${tab.name}\u0000${columnLetters(header.column)}\u0000${header.row}`,
            ...(titleRows ? { titleRows } : {}),
            ...(hiddenColumns ? { hiddenColumns } : {}),
            ...(hiddenRows ? { hiddenRows } : {}),
            ...(leftOut ? { linksToLeftOut: leftOut } : {}),
            rows: placed.length,
            blankRows: last - header.row - dataRows.length,
            repeatedHeaders: repeated,
            ...(blankPart ? { blankPart } : {}),
            ...(lookAlikes.length ? { lookAlikes } : {}),
        },
    };
}

interface Edit {
    tab: number;
    ref: string;
    /** The cell's new value, or null to clear it. */
    value: { t: 's' | 'n' | 'b'; v: string | number | boolean; z?: string } | null;
}

/**
 * A number only as it was written: a leading zero ("00456") or plus ("+965"), a whole number of more than the 15 digits a spreadsheet
 * keeps (a long ID), or one too small to keep would be changed by writing it as a number. A worked-out decimal that reads back the same
 * is kept. Null when it is no number at all.
 */
function numberOf(written: string): number | 'would_change' | null {
    const text = written.trim();
    const value = Number(text);
    if (text === '' || !Number.isFinite(value)) return null;
    const parts = /^[+-]?(\d*)(?:\.(\d*))?(?:e[+-]?\d+)?$/i.exec(text);
    if (!parts || /^0\d/.test(parts[1]) || text.startsWith('+')) return 'would_change';
    const digits = `${parts[1]}${parts[2] ?? ''}`.replace(/^0+/, '').replace(/0+$/, '');
    if (value === 0 && digits !== '') return 'would_change';
    return digits.length > 15 && (Number.isInteger(value) || String(value) !== text) ? 'would_change' : value;
}

/** Whether a number format shows a date: it has a day or a year in it, outside its quoted words and marks. */
const showsDate = (format: string): boolean => /[dy]/i.test(format.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));

/** "2026-03-09" (or with " 14:30") as the number a spreadsheet keeps for it, shown as the cell showed dates or else as it was written. */
function dateOf(written: string, before: Cell | undefined, date1904: boolean): Edit['value'] | undefined {
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/.exec(written.trim());
    if (!match) return undefined;
    const [year, month, day, hour, minute] = match.slice(1).map((part) => Number(part ?? 0));
    const at = Date.UTC(year, month - 1, day);
    // The 30th of February is no date; before March 1900 the two calendars a spreadsheet uses disagree
    // Date.UTC reads the years 0 to 99 as 1900 to 1999
    if (new Date(at).getUTCFullYear() !== year || new Date(at).getUTCDate() !== day || month < 1 || month > 12 || hour > 23 || minute > 59) return undefined;
    if (at < (date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1900, 2, 1))) return undefined;
    const days = (at - (date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30))) / 86_400_000;
    const timed = match[4] !== undefined;
    const kept = before?.t === 'n' && before.z && showsDate(before.z) && (!timed || /h/i.test(before.z)) ? before.z : undefined;
    return { t: 'n', v: days + (hour * 60 + minute) / 1440, z: kept ?? (timed ? 'yyyy-mm-dd hh:mm' : 'yyyy-mm-dd') };
}

/** The changes asked for, each checked against the workbook; all of them or none. */
function editsOf(source: Source, changes: readonly CellChange[]): Edit[] | Problem[] {
    const edits: Edit[] = [];
    const problems: Problem[] = [];
    const seen = new Set<string>();
    const withData = source.book.tabs.flatMap((tab, at) => (!tab.hidden && [...tab.cells.values()].some(hasContent) ? [at] : []));
    for (const change of changes) {
        const written = String(change.cell ?? '').trim();
        const ref = cellRef(written);
        const found = change.tab?.trim() ? findTab(source, change.tab) : withData.length === 1 ? withData[0] : ({ reason: 'no_such_tab' } as Problem);
        if (typeof found !== 'number') {
            problems.push(found);
            continue;
        }
        const tab = source.book.tabs[found];
        if (ref === null) {
            problems.push({ reason: 'bad_cell', tab: tab.name, cell: written });
            continue;
        }
        const at = position(ref);
        if (seen.has(`${found}!${ref}`)) {
            problems.push({ reason: 'duplicate_cell', tab: tab.name, cell: ref });
            continue;
        }
        seen.add(`${found}!${ref}`);
        // Inside a merged block only its first cell is shown: a value written elsewhere in it would not be seen
        if (tab.merges.map(range).some((merge) => at.r >= merge.s.r && at.r <= merge.e.r && at.c >= merge.s.c && at.c <= merge.e.c && (at.r !== merge.s.r || at.c !== merge.s.c))) {
            problems.push({ reason: 'merged_cell', tab: tab.name, cell: ref });
            continue;
        }
        let value: Edit['value'] | undefined;
        const text = change.value;
        if (change.type === 'clear') value = null;
        else if (change.type === 'text' && typeof text === 'string' && text.length <= MAX_SHEET_CELL_CHARS) value = { t: 's', v: text };
        else if (change.type === 'number' && typeof text === 'string') {
            const number = numberOf(text);
            if (number === 'would_change') {
                problems.push({ reason: 'number_would_change', tab: tab.name, cell: ref });
                continue;
            }
            if (number !== null) value = { t: 'n', v: number };
        } else if (change.type === 'date' && typeof text === 'string') value = dateOf(text, tab.cells.get(ref), source.book.date1904);
        else if (change.type === 'yes_no' && /^\s*(true|false|yes|no)\s*$/i.test(text ?? '')) value = { t: 'b', v: /^\s*(true|yes)\s*$/i.test(text as string) };
        if (value === undefined) problems.push({ reason: 'bad_value', tab: tab.name, cell: ref });
        else edits.push({ tab: found, ref, value });
    }
    return problems.length ? problems : edits;
}

const holds = (cell: Cell | undefined, value: Edit['value']): boolean =>
    value === null ? !cell || (cell.t === 'z' && !cell.link) : !!cell && !cell.f && cell.t === value.t && cell.v === value.v && (!value.z || cell.z === value.z);

/**
 * What becomes of a cell's link when its value changes: a cell that showed its own address follows the new address, or loses the
 * link when the new value is no address; a link under other words stays.
 */
function linkAfter(before: Cell | undefined, value: Edit['value']): { link?: Cell['link']; kept?: boolean; removed?: boolean } {
    if (!before?.link) return {};
    if (value === null) return { removed: true };
    if (before.t === 's' && String(before.v).trim() === before.link.target) {
        return value.t === 's' && isWebAddressText(String(value.v)) ? { link: { ...before.link, target: String(value.v).trim() } } : { removed: true };
    }
    return { link: before.link, kept: true };
}

function cellAfter(before: Cell | undefined, value: Edit['value']): Cell | undefined {
    const { link } = linkAfter(before, value);
    const notes = before?.notes;
    if (value === null) return notes ? { t: 'z', notes } : undefined;
    const z = value.z ?? (value.t === 'n' && before?.t === 'n' ? before.z : undefined);
    return { t: value.t, v: value.v, ...(z ? { z } : {}), ...(link ? { link } : {}), ...(notes ? { notes } : {}) };
}

/** The source's tabs with the changes made: what the new file must be. */
function withEdits(tabs: readonly Tab[], edits: readonly Edit[]): Tab[] {
    const out = tabs.map((tab) => ({ ...tab, cells: new Map(tab.cells) }));
    for (const edit of edits) {
        const after = cellAfter(out[edit.tab].cells.get(edit.ref), edit.value);
        if (after) out[edit.tab].cells.set(edit.ref, after);
        else out[edit.tab].cells.delete(edit.ref);
    }
    return out;
}

/** The same changes made in the loaded workbook, so that what the library keeps of it is kept. */
function changeWorkbook(XLSX: XLSXModule, workbook: XLSXTypes.WorkBook, source: Source, edits: readonly Edit[]): void {
    for (const edit of edits) {
        const sheet = workbook.Sheets[source.book.tabs[edit.tab].name];
        const after = cellAfter(source.book.tabs[edit.tab].cells.get(edit.ref), edit.value);
        if (!after) {
            delete sheet[edit.ref];
            continue;
        }
        const old = sheet[edit.ref];
        sheet[edit.ref] = {
            t: after.t,
            ...(after.t === 'z' ? {} : { v: after.v }),
            ...(after.z ? { z: after.z } : {}),
            ...(after.link ? { l: { Target: after.link.target, ...(after.link.tip ? { Tooltip: after.link.tip } : {}) } } : {}),
            ...(old?.c ? { c: old.c } : {}),
        };
    }
}

async function edit(
    XLSX: XLSXModule,
    source: WritingSource,
    op: Extract<SheetOp, { op: 'edit' }>,
    digest: string,
    deadline: number
): Promise<SheetOpResult> {
    const tabs = source.book.tabs;
    const asked = editsOf(source, op.changes);
    if (asked.length && 'reason' in asked[0]) return declined(asked as Problem[], [], visibleNames(source));
    const edits = (asked as Edit[]).filter((one) => !holds(tabs[one.tab].cells.get(one.ref), one.value));
    const where = (one: Edit) => ({ tab: tabs[one.tab].name, cell: one.ref });
    const already = (asked as Edit[]).filter((one) => !edits.includes(one)).map(where);
    if (edits.length === 0) return { status: 'unchanged', already };
    for (let i = 0; i < tabs.length; i++) if (!readsAgree(source.raw.sheets[i], tabs[i])) return declined([{ reason: 'unreliable_read', tab: tabs[i].name }]);

    const linksKept = edits.filter((one) => linkAfter(tabs[one.tab].cells.get(one.ref), one.value).kept).map((one) => one.ref);
    const linksRemoved = edits.filter((one) => linkAfter(tabs[one.tab].cells.get(one.ref), one.value).removed).map((one) => one.ref);
    const extra = { changed: edits.map(where), ...(already.length ? { already } : {}), ...(linksKept.length ? { linksKept } : {}), ...(linksRemoved.length ? { linksRemoved } : {}) };
    const name = fileNameFor(plain(`${op.base} (2)`), 'xlsx');
    const after = withEdits(tabs, edits);
    if (after.reduce((sum, tab) => sum + tab.cells.size, 0) > source.limits.maxCells) return declined([{ reason: 'too_many_cells' }]);

    if (op.valuesOnly) {
        const indexes = tabs.flatMap((tab, index) => (tab.hidden ? [] : [index]));
        if (indexes.length > source.limits.maxTabs) return declined([{ reason: 'too_many_tabs', limit: source.limits.maxTabs }]);
        const values: WritingSource = { ...source, book: { ...source.book, tabs: after } };
        const problems = indexes.flatMap((index) => {
            const problem = formulasToValues(after[index], source.raw.sheets[index]);
            return problem ? [problem] : [];
        });
        if (problems.length) return declined(problems);
        const result = await copyTabs(XLSX, values, indexes, name, digest, deadline);
        // A change is all of it or none: no part of it is offered on its own
        if (result.status === 'declined') result.otherTabs = [];
        if (result.status === 'ok') result.facts = { ...result.facts, ...extra, hiddenTabsLeftOut: tabs.length - indexes.length };
        return result;
    }

    if (tabs.length > source.limits.maxTabs) return declined([{ reason: 'too_many_tabs', limit: source.limits.maxTabs }]);
    const wanted = after.map(canonical);
    changeWorkbook(XLSX, source.workbook, source, edits);
    if (tooSpread(XLSX, source.workbook, source.limits.maxCells)) return declined([{ reason: 'too_many_cells' }]);
    const bytes = writeBytes(XLSX, source.workbook, source.raw.defaultFont, source.raw.sheets.map((sheet) => sheet.format));
    if (bytes.length > source.limits.maxBytes) return declined([{ reason: 'too_big' }]);
    // Every cell, link, tab and tab order is as before, apart from the cells that were asked for
    const facts = await reopen(XLSX, bytes, after.map((tab) => tab.name), wanted, source.book.rightToLeft, deadline);
    if (!Array.isArray(facts)) return declined([facts]);
    return {
        status: 'ok',
        digest,
        files: [{ name, base64: bytes.toString('base64'), tabs: facts }],
        facts: { links: linkCount(after), savedFormulas: 0, notCarried: [], hiddenTabsLeftOut: 0, ...extra },
    };
}

async function operate(data: Buffer, bytes: Uint8Array, op: SheetOp, deadline: number, limits: WriteLimits): Promise<SheetOpResult> {
    const spent = () => {
        if (Date.now() > deadline) throw new ReadRefusal('timeout', 'it took too long to read');
    };
    const office = READ_LIMITS.office;
    await meterOfficeFile(data, { maxEntries: office.maxEntries, maxEntryBytes: office.maxEntryBytes, deadline }, new ByteBudget(office.maxTotalBytes));
    // The parts are looked at before the library is given the file: what a rewrite would lose is known without loading it
    const raw = await readRawWorkbook(data, deadline);
    const digest = createHash('sha256').update(data).digest('hex');
    if (op.op === 'edit' && !op.valuesOnly) {
        const losses = lossesOf(raw, raw.sheets);
        if (losses.length) {
            const valuesCopyPossible = raw.sheets.every((sheet) => sheet.state !== 'visible' || [...sheet.cells.values()].every((cell) => !cell.formula || cell.v !== undefined));
            return { status: 'unsafe', losses, valuesCopyPossible };
        }
    }
    spent();
    const XLSX = await import('xlsx');
    const workbook = loadBook(XLSX, bytes);
    spent();
    if (workbook.SheetNames.length !== raw.sheets.length) return declined([{ reason: 'unreliable_read' }]);
    const source: WritingSource = { limits, raw, workbook, book: bookOf(workbook, raw) };
    const result = op.op === 'copy' ? await copy(XLSX, source, op, digest, deadline) : op.op === 'split' ? await split(XLSX, source, op, digest, deadline) : await edit(XLSX, source, op, digest, deadline);
    spent();
    return result;
}

export async function runSheetOp(bytes: Uint8Array, job: ReadJob): Promise<ReadOutput> {
    const op = job.op as SheetOp;
    const answer = (result: SheetOpResult): ReadOutput => ({ type: 'document', summary: 'Spreadsheet operation', op: result });
    // The old binary format and a locked workbook are the same kind of container, and neither has parts that can be checked
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
        const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf16le');
        return answer(declined([{ reason: text.includes('EncryptedPackage') ? 'locked' : 'old_format' }]));
    }
    if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new ReadRefusal('invalid', 'it is not a workbook');
    const deadline = Date.now() + job.timeLimitMs;
    const limits = job.make ?? { maxBytes: MAX_MADE_FILE_BYTES, maxCells: MAX_MADE_FILE_CELLS, maxTabs: MAX_MADE_FILE_TABS };
    return answer(await operate(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), bytes, op, deadline, limits));
}
