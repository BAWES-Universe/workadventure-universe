/**
 * Check a workbook by code (#2200 step 3): count its rows, tabs and link cells, or compare a tab with its source and list each
 * cell that differs. A model's reading of a file is never the count or the comparison.
 *
 * It runs in the parser process on the bytes it is given, the same way as copy, split and change (`SpreadsheetOps`): each file is
 * read twice (the library, and its own parts), and a tab the two read differently is said to be unchecked, never matched. Nothing
 * is written, no formula or macro is run, no link is followed, and a hidden tab is never read or counted.
 */
import type * as XLSXTypes from 'xlsx';
import { showsWebAddress } from '../../ai/MakeFileTool';
import { describeLink } from './LinkText';
import { ByteBudget, meterOfficeFile, oneLineName } from './ZipInspector';
import { READ_LIMITS } from './limits';
import { readRawWorkbook, type RawSheet } from './workbookParts';
import {
    LINK_FORMULA,
    PLAIN_LINK_FORMULA,
    address,
    bookOf,
    findColumn,
    findTab,
    fold,
    hasContent,
    loadBook,
    position,
    range,
    readsAgree,
    sameText,
    visibleNames,
    type Cell,
    type Source,
    type Tab,
} from './SpreadsheetOps';
import { ReadRefusal, type ReadJob, type ReadOutput } from './types';
import type { Difference, Problem, SheetCheckOp, SheetCheckResult, SheetComparison, TabCount } from './sheetOpTypes';

type XLSXModule = typeof XLSXTypes;
type Side = 'file' | 'source';

/** How many differences, unchecked cells and the like are listed; all of them are counted. The bound a preview puts on a tab's links. */
const listed = (): number => READ_LIMITS.sheet.maxLinksPerTab;
/** Days between the two ways a workbook counts dates (ECMA-376: the 1900 and 1904 date systems). */
const DATE_1904_OFFSET = 1462;

interface Loaded {
    source: Source;
    XLSX: XLSXModule;
}

async function load(XLSX: XLSXModule, bytes: Uint8Array, deadline: number): Promise<Loaded | Problem> {
    // The old binary format and a locked workbook are the same kind of container, and neither has parts that can be checked
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
        const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf16le');
        return { reason: text.includes('EncryptedPackage') ? 'locked' : 'old_format' };
    }
    if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new ReadRefusal('invalid', 'it is not a workbook');
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const limits = READ_LIMITS.office;
    await meterOfficeFile(data, { maxEntries: limits.maxEntries, maxEntryBytes: limits.maxEntryBytes, deadline }, new ByteBudget(limits.maxTotalBytes));
    const raw = await readRawWorkbook(data, deadline);
    const workbook = loadBook(XLSX, bytes);
    if (workbook.SheetNames.length !== raw.sheets.length) return { reason: 'unreliable_read' };
    return { XLSX, source: { raw, workbook, book: bookOf(workbook, raw) } };
}

const isProblem = (loaded: Loaded | Problem): loaded is Problem => 'reason' in loaded;

/** A tab and what its own parts say of it. */
interface Sheet {
    tab: Tab;
    raw: RawSheet;
    date1904: boolean;
    /** The library and the file's parts read it the same. */
    reliable: boolean;
    XLSX: XLSXModule;
}

function sheetAt(loaded: Loaded, index: number): Sheet {
    const tab = loaded.source.book.tabs[index];
    const raw = loaded.source.raw.sheets[index];
    return { tab, raw, date1904: loaded.source.book.date1904, reliable: readsAgree(raw, tab), XLSX: loaded.XLSX };
}

/** Visible tabs with something on them (or that could not be read, which is not the same as empty). */
function withData(loaded: Loaded): number[] {
    return loaded.source.book.tabs.flatMap((tab, index) => (!tab.hidden && ([...tab.cells.values()].some(hasContent) || !readsAgree(loaded.source.raw.sheets[index], tab)) ? [index] : []));
}

/** What one cell holds, in the terms two files can be compared in. */
interface Seen {
    kind: 'absent' | 's' | 'n' | 'b' | 'e';
    value?: string | number | boolean;
    date: boolean;
    /** The words a spreadsheet app shows for a number. */
    shown: string;
    link: string;
    /** A formula with no saved value, or a link a formula builds: what it holds or opens can't be known here. */
    unknown: boolean;
    formula: boolean;
}

/** A number format that shows a day, month or year: quoted words and bracketed codes don't count. */
function showsDate(sheet: Sheet, format: string | undefined): boolean {
    if (!format || !(sheet.XLSX.SSF as unknown as { is_date: (z: string) => boolean }).is_date(format)) return false;
    return /[yd]|mmm/i.test(format.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));
}

function seen(sheet: Sheet, ref: string): Seen {
    const cell = sheet.tab.cells.get(ref);
    const raw = sheet.raw.cells.get(ref);
    const noValue = !!raw?.formula && raw.v === undefined;
    const none: Seen = { kind: 'absent', date: false, shown: '', link: '', unknown: noValue, formula: !!raw?.formula };
    if (!cell) return none;
    let link = cell.link?.target ?? '';
    let unknown = noValue;
    if (cell.f && LINK_FORMULA.test(cell.f)) {
        const plain = (cell.f.match(/HYPERLINK\s*\(/gi)?.length ?? 0) === 1 ? PLAIN_LINK_FORMULA.exec(cell.f) : null;
        if (!plain) unknown = true;
        else if (!link) link = plain[1].replace(/""/g, '"');
    }
    const formula = !!cell.f || !!raw?.formula;
    if (cell.t === 'z') return { ...none, link, unknown, formula };
    const date = cell.t === 'n' && showsDate(sheet, cell.z);
    // The same day is another number in a file that counts from 1904
    const value = date && sheet.date1904 ? Number(cell.v) + DATE_1904_OFFSET : cell.v;
    return { kind: cell.t, value, date, shown: cell.t === 'n' ? String(cell.w ?? cell.v) : '', link, unknown, formula };
}

const nothing = (one: Seen): boolean => one.kind === 'absent' && !one.link;
const emptyText = (one: Seen): boolean => one.kind === 's' && one.value === '' && !one.link;

/** How a cell of the file differs from the source's. */
function compareCell(file: Seen, source: Seen): { unknown: boolean; value?: boolean; added?: boolean; removed?: boolean; link?: boolean; shown?: boolean } {
    if (file.unknown || source.unknown) return { unknown: true };
    if (nothing(file) && nothing(source)) return { unknown: false };
    // Blank and an empty text are not the same cell, but neither is a cell that is only in one file
    if (nothing(source)) return emptyText(file) ? { unknown: false, value: true } : { unknown: false, added: true };
    if (nothing(file)) return emptyText(source) ? { unknown: false, value: true } : { unknown: false, removed: true };
    const value = file.kind !== source.kind || file.date !== source.date || (file.kind === 's' ? !sameText(file.value, source.value) : file.value !== source.value);
    const link = file.link !== source.link;
    return { unknown: false, ...(value ? { value } : {}), ...(link ? { link } : {}), ...(!value && file.kind === 'n' && file.shown !== source.shown ? { shown: true } : {}) };
}

/** A tab is only counted or compared when the two readings agree, so every formula in the file's parts is among these. */
const refsOf = (sheet: Sheet): string[] => [...sheet.tab.cells.keys()];

/** Row by row, then column by column. */
function inReadingOrder(refs: Iterable<string>): string[] {
    return [...new Set(refs)]
        .map((ref) => ({ ref, at: position(ref) }))
        .sort((a, b) => a.at.r - b.at.r || a.at.c - b.at.c)
        .map((one) => one.ref);
}

// ---------------------------------------------------------------------------------------------------------------- counting

/** A web address somewhere in a longer text. Such a cell is not one "with a web address" as they are counted, and is said apart. */
const ADDRESS_IN_TEXT = /(?:https?:\/\/[^\s/$.?#][^\s]*|\bwww\.[^\s/$.?#]+\.[^\s]+)/i;
/** The cell shows something itself: words, a number, or a formula whose result the file does not hold. */
function shows(sheet: Sheet, ref: string): boolean {
    const cell = sheet.tab.cells.get(ref);
    if (!!cell && cell.t !== 'z' && String(cell.v ?? '').trim() !== '') return true;
    const one = seen(sheet, ref);
    return one.formula && (one.unknown || !cell || cell.t === 'z');
}

/**
 * The cells a link over several cells only repeats on: the library puts the link on each, and it is one link. Every cell under it that shows
 * something of its own is counted; where none does, the first one is.
 */
function repeatedLinks(sheet: Sheet, refs: readonly string[]): Set<string> {
    const areas = sheet.raw.links.filter((link) => link.ref.includes(':')).map((link) => range(link.ref));
    const out = new Set<string>();
    if (areas.length === 0) return out;
    const under = new Map<number, string[]>();
    for (const ref of refs) {
        const at = position(ref);
        const within = areas.findIndex((area) => at.r >= area.s.r && at.r <= area.e.r && at.c >= area.s.c && at.c <= area.e.c);
        if (within < 0) continue;
        if (!under.has(within)) under.set(within, []);
        under.get(within)!.push(ref);
    }
    for (const cells of under.values()) {
        const own = cells.filter((ref) => shows(sheet, ref));
        const counted = new Set(own.length ? own : cells.slice(0, 1));
        for (const ref of cells) if (!counted.has(ref)) out.add(ref);
    }
    return out;
}

function countTab(sheet: Sheet): TabCount {
    const rows = new Set<number>();
    const addresses = new Set<string>();
    let addressCells = 0;
    let clickable = 0;
    let mentioned = 0;
    const uncounted: string[] = [];
    const refs = inReadingOrder(refsOf(sheet));
    const repeated = repeatedLinks(sheet, refs);
    for (const ref of refs) {
        const cell = sheet.tab.cells.get(ref);
        const one = seen(sheet, ref);
        const link = repeated.has(ref) ? '' : one.link;
        // A formula counts when its saved result shows something, or when the file saved none
        const content = !!link || shows(sheet, ref);
        if (content) rows.add(position(ref).r);
        if (one.unknown) uncounted.push(ref);
        const opens = describeLink(link)?.kind === 'web';
        const text = one.kind === 's' ? String(one.value).trim() : '';
        const typed = text && !repeated.has(ref) && showsWebAddress(text) ? text : '';
        if (!opens && !typed) {
            if (one.kind === 's' && ADDRESS_IN_TEXT.test(String(one.value))) mentioned += 1;
            continue;
        }
        addressCells += 1;
        if (opens) clickable += 1;
        addresses.add(opens ? link : typed);
    }
    return { name: oneLineName(sheet.tab.name), rows: rows.size, addressCells, clickable, destinations: addresses.size, mentioned, uncounted: uncounted.slice(0, listed()), uncountedCount: uncounted.length };
}

function count(loaded: Loaded, op: SheetCheckOp): SheetCheckResult {
    const tabs = loaded.source.book.tabs;
    let indexes: number[];
    if (op.tab?.trim()) {
        const found = findTab(loaded.source, op.tab);
        if (typeof found !== 'number') return { status: 'declined', problems: [found], tabs: visibleNames(loaded.source).map((name) => oneLineName(name)) };
        indexes = [found];
    } else indexes = tabs.flatMap((tab, index) => (tab.hidden ? [] : [index]));
    const sheets = indexes.slice(0, listed()).map((index) => sheetAt(loaded, index));
    return {
        status: 'counted',
        tabs: sheets.filter((sheet) => sheet.reliable).map((sheet) => countTab(sheet)),
        tabCount: indexes.length,
        hiddenTabs: op.tab?.trim() ? 0 : tabs.filter((tab) => tab.hidden).length,
        uncheckedTabs: sheets.filter((sheet) => !sheet.reliable).map((sheet) => oneLineName(sheet.tab.name)),
    };
}

// -------------------------------------------------------------------------------------------------------------- which tabs

interface Pairing {
    pairs: Array<[number, number]>;
    /** Tabs with something on them that only one of the two files has, when whole files are compared. */
    only: Difference[];
    /** Empty tabs only one file has: reported, and no reason to ask which tab is meant. */
    extras?: Difference[];
}

/** The tabs hidden in either file, a name both hide counted once. */
function hiddenNames(file: Loaded, source: Loaded): Set<string> {
    return new Set([...file.source.book.tabs, ...source.source.book.tabs].filter((tab) => tab.hidden).map((tab) => fold(tab.name)));
}

function pairTabs(file: Loaded, source: Loaded, op: SheetCheckOp): Pairing | SheetCheckResult {
    const same = file === source;
    const asked: Record<Side, string> = { file: op.tab?.trim() ?? '', source: op.against?.tab?.trim() ?? '' };
    const loaded: Record<Side, Loaded> = { file, source };
    const data: Record<Side, number[]> = { file: withData(file), source: withData(source) };
    const named = (side: Side, wanted: string): number | SheetCheckResult => {
        const found = findTab(loaded[side].source, wanted);
        return typeof found === 'number' ? found : { status: 'declined', problems: [found], tabs: visibleNames(loaded[side].source).map((name) => oneLineName(name)) };
    };
    const ask = (side: Side, not?: number): SheetCheckResult => {
        const options = data[side].filter((index) => index !== not).map((index) => oneLineName(loaded[side].source.book.tabs[index].name));
        return options.length ? { status: 'ask', about: 'tab', side, options } : { status: 'declined', problems: [{ reason: 'empty_tab' }] };
    };
    const hidden = hiddenNames(file, source);
    const one = (a: number, b: number): Pairing | SheetCheckResult =>
        same && a === b ? { status: 'declined', problems: [{ reason: 'no_such_tab' }], tabs: visibleNames(file.source).map((name) => oneLineName(name)) } : { pairs: [[a, b]], only: [] };

    if (asked.file || asked.source) {
        const first: Side = asked.file ? 'file' : 'source';
        const second: Side = asked.file ? 'source' : 'file';
        const a = named(first, asked[first]);
        if (typeof a !== 'number') return a;
        let b: number | SheetCheckResult;
        if (asked[second]) b = named(second, asked[second]);
        else {
            // The tab of the same name in the other file, else its only tab with anything on it
            const twin = same ? undefined : findTab(loaded[second].source, loaded[first].source.book.tabs[a].name);
            // Its namesake is hidden: said so, never swapped for another tab
            if (twin !== undefined && typeof twin !== 'number' && twin.reason === 'hidden_tab') {
                return { status: 'declined', problems: [{ reason: 'hidden_tab', tab: oneLineName(twin.tab ?? '') }] };
            }
            const others = data[second].filter((index) => !same || index !== a);
            b = typeof twin === 'number' ? twin : others.length === 1 ? others[0] : ask(second, same ? a : undefined);
        }
        if (typeof b !== 'number') return b;
        return first === 'file' ? one(a, b) : one(b, a);
    }

    if (same) return data.file.length === 2 ? one(data.file[0], data.file[1]) : ask('file');
    // Between two files, a tab with nothing on it that only one of them has is still a difference between them
    const bare = (from: Side, to: Side, kind: 'tab_added' | 'tab_removed'): Difference[] =>
        loaded[from].source.book.tabs.flatMap((tab, at) =>
            tab.hidden || hidden.has(fold(tab.name)) || data[from].includes(at) || typeof findTab(loaded[to].source, tab.name) === 'number' ? [] : [{ kind, tab: oneLineName(tab.name) }]
        );
    const extras = [...bare('file', 'source', 'tab_added'), ...bare('source', 'file', 'tab_removed')];
    if (data.file.length === 1 && data.source.length === 1) {
        // A tab hidden in the other file is not swapped for the one tab that shows there: that would be another tab's cells
        for (const [from, to] of [['file', 'source'], ['source', 'file']] as const) {
            const twin = findTab(loaded[to].source, loaded[from].source.book.tabs[data[from][0]].name);
            if (typeof twin !== 'number' && twin.reason === 'hidden_tab') return { status: 'declined', problems: [{ reason: 'hidden_tab', tab: oneLineName(twin.tab ?? '') }] };
        }
        const paired = one(data.file[0], data.source[0]);
        return 'status' in paired ? paired : { ...paired, extras };
    }

    // Whole files: tabs are paired by name. A tab with anything on it that has no partner is a difference
    const pairs: Array<[number, number]> = [];
    const only: Difference[] = [];
    const partners = new Set<number>();
    file.source.book.tabs.forEach((tab, at) => {
        if (hidden.has(fold(tab.name))) return;
        const twin = findTab(source.source, tab.name);
        if (typeof twin === 'number' && !partners.has(twin)) {
            partners.add(twin);
            if (data.file.includes(at) || data.source.includes(twin)) pairs.push([at, twin]);
        } else if (data.file.includes(at)) only.push({ kind: 'tab_added', tab: oneLineName(tab.name) });
    });
    for (const at of data.source) {
        const { name } = source.source.book.tabs[at];
        if (!partners.has(at) && !hidden.has(fold(name))) only.push({ kind: 'tab_removed', tab: oneLineName(name) });
    }
    if (!pairs.length) return data.source.length ? ask('source') : ask('file');
    return { pairs, only, extras };
}

// --------------------------------------------------------------------------------------------------------------- comparing

/** What a comparison has found so far. */
class Findings {
    total = 0;
    shown: Difference[] = [];
    uncheckedCount = 0;
    uncheckedCells: Array<{ tab: string; cell: string }> = [];
    uncheckedTabs: string[] = [];
    shownDifferently: Array<{ tab: string; cell: string }> = [];
    shownDifferentlyCount = 0;
    links = false;
    formulas = false;
    reordered = false;
    repeatedHeaders = 0;

    add(...differences: Difference[]): void {
        if (!differences.length) return;
        // One cell, counted once, however many ways it differs
        this.total += 1;
        for (const difference of differences) if (this.shown.length < listed()) this.shown.push(difference);
    }

    differentlyShown(tab: string, cell: string): void {
        this.shownDifferentlyCount += 1;
        if (this.shownDifferently.length < listed()) this.shownDifferently.push({ tab, cell });
    }

    unchecked(tab: string, cell: string): void {
        this.uncheckedCount += 1;
        if (this.uncheckedCells.length < listed()) this.uncheckedCells.push({ tab, cell });
    }

    notes(file: Seen, source: Seen): void {
        if (file.link || source.link) this.links = true;
        if (file.formula || source.formula) this.formulas = true;
    }
}

/** Every cell at these addresses, place by place. `expected` hears of each address that differed. */
function byPlace(file: Sheet, source: Sheet, refs: readonly string[], findings: Findings, differed?: Set<string>): void {
    const tab = oneLineName(file.tab.name);
    for (const ref of refs) {
        const a = seen(file, ref);
        const b = seen(source, ref);
        findings.notes(a, b);
        const result = compareCell(a, b);
        if (result.unknown) {
            findings.unchecked(tab, ref);
            differed?.add(ref);
            continue;
        }
        const kinds = (['added', 'removed', 'value', 'link'] as const).filter((kind) => result[kind]);
        findings.add(...kinds.map((kind) => ({ kind, tab, cell: ref })));
        if (kinds.length) differed?.add(ref);
        if (result.shown) findings.differentlyShown(tab, ref);
    }
}

type Rows = Map<number, Map<number, Cell>>;

interface Keyed {
    header: number;
    keyColumn: number;
    /** Each column by what it is called (or, unnamed, by its letter). */
    columns: Map<string, { at: number; name: string }>;
    /** Each row by its key, in the file's order. */
    rows: Map<string, { at: number; shown: string }>;
}

/** Something in the cell itself: a note on an empty one makes no row of data. */
const holdsData = (cell: Cell): boolean => hasContent({ ...cell, notes: undefined });

/** As `hasContent`, and a formula whose result the file does not hold: the library reads a text one as empty. */
const mayShow = (sheet: Sheet, ref: string, cell: Cell): boolean => hasContent(cell) || seen(sheet, ref).unknown;

/** A tab laid out by the column its rows are matched by, or why that can't be done. */
function keyed(sheet: Sheet, side: Side, wanted: string, headerRow?: number): Keyed | SheetCheckResult {
    const rows: Rows = new Map();
    const content = new Set<number>();
    for (const [ref, cell] of sheet.tab.cells) {
        const at = position(ref);
        if (!rows.has(at.r)) rows.set(at.r, new Map());
        rows.get(at.r)!.set(at.c, cell);
        if (holdsData(cell)) content.add(at.r);
    }
    const withContent: Rows = new Map([...rows].filter(([row]) => content.has(row)));
    const found = findColumn(withContent, wanted, headerRow);
    if ('badRow' in found) return { status: 'declined', problems: [{ reason: 'bad_header_row', tab: oneLineName(sheet.tab.name), row: found.badRow }] };
    if ('headers' in found) {
        const options = found.headers.map((one) => ({ row: one.row, names: one.names.map((name) => oneLineName(name)) }));
        return { status: 'ask', about: 'row', side, tab: oneLineName(sheet.tab.name), options, ...(found.none ? { none: true } : {}) };
    }
    if ('options' in found) {
        if (!found.options.length) return { status: 'declined', problems: [{ reason: 'empty_tab', tab: oneLineName(sheet.tab.name) }] };
        return { status: 'ask', about: 'column', side, tab: oneLineName(sheet.tab.name), options: found.options.map((one) => oneLineName(one)), ...(found.letters ? { letters: true } : {}) };
    }
    // No column names (`row` -1): every row is data and each column is called by its letter
    const headerCells = rows.get(found.row) ?? new Map<number, Cell>();
    const titles = [...headerCells].filter(([, cell]) => hasContent(cell)).sort(([a], [b]) => a - b);
    const text = (cell: Cell | undefined): string => String(cell?.w ?? cell?.v ?? '').trim();
    const tab = oneLineName(sheet.tab.name);
    const column = found.row < 0 ? address(0, found.column).replace(/1$/, '') : oneLineName(text(headerCells.get(found.column)));
    const cannot = (reason: 'duplicate_key' | 'blank_key' | 'duplicate_heading' | 'unclear_key', more: { value?: string; cell?: string; column?: string } = {}): SheetCheckResult => ({
        status: 'unsupported',
        reason,
        side,
        tab,
        column,
        ...more,
    });

    const columns: Keyed['columns'] = new Map();
    for (const [at, cell] of titles) {
        const name = text(cell);
        if (columns.has(fold(name))) return cannot('duplicate_heading', { column: oneLineName(name) });
        columns.set(fold(name), { at, name: oneLineName(name) });
    }
    const headed = new Set(titles.map(([at]) => at));
    const data = [...withContent.keys()].filter((row) => row > found.row).sort((a, b) => a - b);
    // A column with something under it and no name is matched by its letter
    for (const row of data) {
        for (const [at, cell] of rows.get(row)!) {
            if (!headed.has(at) && mayShow(sheet, address(row, at), cell)) columns.set(`\u0000${at}`, { at, name: address(0, at).replace(/1$/, '') });
        }
    }

    const byKey: Keyed['rows'] = new Map();
    for (const row of data) {
        const cells = rows.get(row)!;
        // The column names again further down (parts put together): not a row of data
        if ([...cells].filter(([, cell]) => hasContent(cell)).length === titles.length && titles.every(([at, cell]) => cells.get(at)?.t === cell.t && cells.get(at)?.v === cell.v)) continue;
        const ref = address(row, found.column);
        const one = seen(sheet, ref);
        if (one.unknown || one.kind === 'e') return cannot('unclear_key', { cell: ref });
        if (one.kind === 'absent' || String(one.value).trim() === '') return cannot('blank_key');
        const identity = String(one.value).trim();
        const shown = oneLineName(one.kind === 'b' ? (one.value ? 'TRUE' : 'FALSE') : text(cells.get(found.column)));
        if (byKey.has(identity)) return cannot('duplicate_key', { value: shown });
        byKey.set(identity, { at: row, shown });
    }
    return { header: found.row, keyColumn: found.column, columns, rows: byKey };
}

const isKeyed = (one: Keyed | SheetCheckResult): one is Keyed => !('status' in one);

/** How many rows under the headings are the headings again. */
function repeats(sheet: Sheet, table: Keyed): number {
    const filled = new Set<number>();
    for (const [ref, cell] of sheet.tab.cells) if (holdsData(cell) && position(ref).r > table.header) filled.add(position(ref).r);
    return filled.size - table.rows.size;
}

/** `sourceWanted`: the source's own column, when they named it apart from the file's. */
function byKey(
    file: Sheet,
    source: Sheet,
    wanted: string,
    sourceWanted: string | undefined,
    findings: Findings,
    headerRow: Partial<Record<Side, number>>
): SheetCheckResult | { column: string } {
    const a = keyed(file, 'file', wanted, headerRow.file);
    if (!isKeyed(a)) return a;
    const b = keyed(source, 'source', sourceWanted ?? wanted, headerRow.source);
    if (!isKeyed(b)) return b;
    const heading = (sheet: Sheet, table: Keyed): string => String(sheet.tab.cells.get(address(table.header, table.keyColumn))?.v ?? '').trim();
    const tab = oneLineName(file.tab.name);
    // One name asked of both found two different columns: the source's is asked for by itself, so an answer always settles it
    if (!sourceWanted && a.header >= 0 && b.header >= 0 && fold(heading(file, a)) !== fold(heading(source, b))) {
        return { status: 'ask', about: 'column', side: 'source', tab: oneLineName(source.tab.name), options: [...b.columns.values()].map((one) => one.name) };
    }
    findings.repeatedHeaders += repeats(file, a) + repeats(source, b);
    // What stands above the column names is compared place by place
    const above = [...refsOf(file).filter((ref) => position(ref).r < a.header), ...refsOf(source).filter((ref) => position(ref).r < b.header)];
    byPlace(file, source, inReadingOrder(above), findings);

    // Columns pair by name, or by letter when one of the two has no names. The two they are matched by always pair.
    const lettered = a.header < 0 || b.header < 0;
    const columnsBy = (table: Keyed) => {
        const all = new Map(table.columns);
        let matched: { at: number; name: string } | undefined;
        for (const [id, column] of all) {
            if (column.at !== table.keyColumn) continue;
            matched = column;
            all.delete(id);
        }
        const rest = lettered ? new Map([...all.values()].map((column) => [`\u0000${column.at}`, column])) : all;
        return { matched: matched!, rest };
    };
    const one = columnsBy(a);
    const other = columnsBy(b);
    const paired: Array<{ name: string; file: number; source: number }> = [{ name: one.matched.name, file: a.keyColumn, source: b.keyColumn }];
    for (const [id, column] of one.rest) {
        const twin = other.rest.get(id);
        if (!twin) findings.add({ kind: 'column_added', tab, column: column.name });
        else paired.push({ name: column.name, file: column.at, source: twin.at });
    }
    for (const [id, column] of other.rest) if (!one.rest.has(id)) findings.add({ kind: 'column_removed', tab, column: column.name });
    paired.sort((x, y) => x.file - y.file);

    const compare = (rowA: number, rowB: number, key: string | null) => {
        for (const column of paired) {
            const ref = address(rowA, column.file);
            const one = seen(file, ref);
            const other = seen(source, address(rowB, column.source));
            findings.notes(one, other);
            const result = compareCell(one, other);
            if (result.unknown) {
                findings.unchecked(tab, ref);
                continue;
            }
            // Among matched rows a cell that only one of them has is a different value
            const kinds: Array<'value' | 'link'> = [...(result.value || result.added || result.removed ? (['value'] as const) : []), ...(result.link ? (['link'] as const) : [])];
            findings.add(...kinds.map((kind) => (key === null ? { kind, tab, cell: ref } : { kind, tab, key, column: column.name })));
            if (result.shown) findings.differentlyShown(tab, ref);
        }
    };
    // The column names themselves. Names that only one of the two has are a difference of their own.
    if (!lettered) compare(a.header, b.header, null);
    else {
        for (const [sheet, table, kind] of [[file, a, 'added'], [source, b, 'removed']] as const) {
            if (table.header < 0) continue;
            for (const ref of inReadingOrder(refsOf(sheet).filter((one) => position(one).r === table.header))) findings.add({ kind, tab, cell: ref });
        }
    }
    for (const [identity, row] of a.rows) if (!b.rows.has(identity)) findings.add({ kind: 'row_added', tab, key: row.shown });
    for (const [identity, row] of b.rows) if (!a.rows.has(identity)) findings.add({ kind: 'row_removed', tab, key: row.shown });
    for (const [identity, row] of a.rows) {
        const twin = b.rows.get(identity);
        if (twin) compare(row.at, twin.at, row.shown);
    }
    const order = [...a.rows.keys()].filter((key) => b.rows.has(key));
    const sourceOrder = [...b.rows.keys()].filter((key) => a.rows.has(key));
    if (order.some((key, i) => key !== sourceOrder[i])) findings.reordered = true;
    return { column: one.matched.name };
}

function compare(file: Loaded, source: Loaded, op: SheetCheckOp, identical: boolean): SheetCheckResult {
    const pairing = pairTabs(file, source, op);
    if ('status' in pairing) return pairing;
    const { pairs, only } = pairing;
    // Rows by a column, and cells by address, are of one tab
    if ((op.key || op.expected?.length) && pairs.length + only.length > 1) {
        return { status: 'ask', about: 'tab', side: 'source', options: visibleNames(source.source).map((name) => oneLineName(name)) };
    }

    const expected: string[] = [];
    for (const one of op.expected ?? []) {
        const ref = one.replace(/\$/g, '').trim().toUpperCase();
        if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(ref)) return { status: 'declined', problems: [{ reason: 'bad_cell', cell: oneLineName(one) }] };
        expected.push(ref);
    }

    const findings = new Findings();
    for (const difference of [...only, ...(pairing.extras ?? [])]) findings.add(difference);
    const differed = new Set<string>();
    const names: SheetComparison['pairs'] = [];
    let keyColumn: string | undefined;
    for (const [a, b] of pairs) {
        const one = sheetAt(file, a);
        const other = sheetAt(source, b);
        names.push({ file: oneLineName(one.tab.name), source: oneLineName(other.tab.name) });
        if (!one.reliable || !other.reliable) {
            findings.uncheckedTabs.push(oneLineName(one.tab.name));
            continue;
        }
        if (op.key) {
            const result = byKey(one, other, op.key, op.againstKey, findings, { file: op.headerRow, source: op.againstHeaderRow });
            if ('status' in result) return result;
            keyColumn = result.column;
        } else byPlace(one, other, inReadingOrder([...refsOf(one), ...refsOf(other)]), findings, differed);
    }

    const unchecked = findings.uncheckedCount > 0 || findings.uncheckedTabs.length > 0;
    const tab = names[0]?.file ?? '';
    const expectedOnly = !unchecked && findings.total > 0 && findings.total === expected.filter((ref, i) => expected.indexOf(ref) === i && differed.has(ref)).length;
    return {
        status: 'compared',
        // The same bytes are the same whether or not every cell of them could be read
        verdict: identical ? 'matched' : unchecked ? 'incomplete' : findings.total === 0 ? 'matched' : expectedOnly ? 'expected_edits_only' : 'differences',
        identical,
        pairs: names,
        total: findings.total,
        shown: findings.shown,
        uncheckedTabs: findings.uncheckedTabs,
        uncheckedCells: findings.uncheckedCells,
        uncheckedCount: findings.uncheckedCount,
        shownDifferently: findings.shownDifferently,
        shownDifferentlyCount: findings.shownDifferentlyCount,
        links: findings.links,
        formulas: findings.formulas,
        // Said whenever they asked about the files and not about a tab: what is hidden was never looked at
        hiddenTabs: identical || op.tab || op.against?.tab ? 0 : hiddenNames(file, source).size,
        expectedSame: findings.uncheckedTabs.length ? [] : expected.filter((ref) => !differed.has(ref)).map((cell) => ({ tab, cell })),
        ...(keyColumn ? { keyColumn } : {}),
        ...(findings.reordered ? { reordered: true } : {}),
        ...(findings.repeatedHeaders ? { repeatedHeaders: findings.repeatedHeaders } : {}),
    };
}

export async function runSheetCheck(bytes: Uint8Array, job: ReadJob): Promise<ReadOutput> {
    const op = job.check as SheetCheckOp;
    const answer = (result: SheetCheckResult): ReadOutput => ({ type: 'document', summary: 'Spreadsheet check', check: result });
    const deadline = Date.now() + job.timeLimitMs;
    const spent = () => {
        if (Date.now() > deadline) throw new ReadRefusal('timeout', 'it took too long to read');
    };
    const two = op.secondAt !== undefined;
    const first = two ? bytes.subarray(0, op.secondAt) : bytes;
    const second = two ? bytes.subarray(op.secondAt) : undefined;
    const XLSX = await import('xlsx');
    const file = await load(XLSX, first, deadline);
    if (isProblem(file)) return answer({ status: 'declined', problems: [file] });
    spent();
    const source = second ? await load(XLSX, second, deadline) : file;
    if (isProblem(source)) return answer({ status: 'declined', problems: [source] });
    spent();
    // Byte for byte, and only when the whole file was asked about
    const identical = !!second && !op.tab && !op.against?.tab && !op.key && !op.expected?.length && Buffer.from(first).equals(Buffer.from(second));
    const result = op.against ? compare(file, source, op, identical) : count(file, op);
    spent();
    return answer(result);
}
