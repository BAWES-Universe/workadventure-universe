/**
 * A spreadsheet (.xlsx, .xlsm, legacy .xls) read into a preview that says exactly what it shows.
 *
 * The text starts with the workbook's tabs, every one by name in their order: empty ones, hidden ones and ones that could not be
 * read are listed as such, never left out. Each tab that has cells then shows its first rows with the row number of each and its
 * link addresses as plain text. A tab that goes on past the preview says so ("more rows may exist"), and the preview never
 * calls itself the whole sheet: what was found, what was extracted and what was cut stay three different things.
 *
 * The file is read, never run: a formula is shown as written, a link is shown and never opened, a hidden tab is named and not
 * read (the person sent the file; what they hid in it is not theirs to have the Brick share).
 */
import { describeLink } from './LinkText';
import { ByteBudget, meterOfficeFile, oneLineName } from './ZipInspector';
import { READ_LIMITS } from './limits';
import { ReadRefusal, type ReadJob, type ReadOutcome, type ReadOutput } from './types';

const LABEL = 'spreadsheet';

function refused(reason: string, summary: string, outcome: ReadOutcome): ReadOutput {
    return { type: 'document', text: `[Couldn't read this ${LABEL}: ${reason}]`, summary, outcome };
}

function isZip(bytes: Uint8Array): boolean {
    // Anything that starts with PK is checked as a ZIP: the libraries accept more kinds of start than a normal one
    return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function isOle(bytes: Uint8Array): boolean {
    return bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
}

type TabState = 'read' | 'empty' | 'hidden' | 'veryHidden' | 'unreadable' | 'noCellsInPreview' | 'beyondLimit';

interface Tab {
    n: number;
    name: string;
    state: TabState;
    /** The cells' range as the file states it, e.g. A1:H300. */
    range?: string;
    /** The last row of the range, 1-based, as the file states it. */
    lastRow?: number;
    /** More rows than the preview shows may exist. */
    more?: boolean;
    columnsCut?: boolean;
    links?: number;
    linksCut?: boolean;
    merged?: number;
    shownRows?: number;
    /** The last row looked at, when the text collected so far ended the preview before the row limit. */
    stoppedAtRow?: number;
    /** What the text limit did to it: nothing, cut part way, or never reached. */
    fate?: 'shown' | 'cut' | 'notReached';
    /** For a section that is cut: false once the cut leaves none of its rows' text (only the heading), which the index must not call "the first part of them shown". Only ever goes from unknown to false. */
    rowsShown?: boolean;
    lines?: string[];
}

/** A cell as the one line of text it reads as. Never throws. */
function cellText(cell: any): string {
    if (!cell || cell.t === 'z') return '';
    let text: string;
    if (cell.v === undefined || cell.v === null) {
        // A formula nobody has calculated: its text is shown, not run
        text = cell.f ? `=${String(cell.f)} (no stored result)` : '';
        if (!text) return '';
        text = text.replace(/\s*[\r\n]+\s*/g, ' / ').trim();
        return text.length > READ_LIMITS.sheet.maxCellChars ? `${text.slice(0, READ_LIMITS.sheet.maxCellChars - 1)}…` : text;
    }
    if (cell.v instanceof Date || cell.t === 'd') {
        const date = cell.v instanceof Date ? cell.v : new Date(cell.v);
        if (Number.isNaN(date.getTime())) return String(cell.w ?? '');
        const iso = date.toISOString();
        // The sheet's own clock is in the UTC fields; a date with no time of day is shown as a date
        text = iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
    } else if (cell.t === 'b') {
        text = cell.v ? 'TRUE' : 'FALSE';
    } else if (cell.t === 'e') {
        text = String(cell.w ?? cell.v);
    } else if (cell.t === 'n') {
        text = String(cell.w ?? cell.v);
    } else {
        text = String(cell.v);
    }
    text = text.replace(/\s*[\r\n]+\s*/g, ' / ').trim();
    const max = READ_LIMITS.sheet.maxCellChars;
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function letters(column: number): string {
    let n = column + 1;
    let out = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
    }
    return out;
}

function cellAt(sheet: any, row: number, column: number): any {
    const data = sheet['!data'];
    if (data) return data[row]?.[column];
    return sheet[`${letters(column)}${row + 1}`];
}

/** A link's target for a cell: its hyperlink, or the address in a HYPERLINK formula. */
function linkTargetOf(cell: any): string | undefined {
    const target = cell?.l?.Target;
    if (typeof target === 'string' && target) return target;
    const formula = typeof cell?.f === 'string' ? /^\s*HYPERLINK\(\s*"([^"]+)"/i.exec(cell.f) : null;
    return formula?.[1];
}

function readTab(sheet: any, XLSX: any, n: number, name: string, charBudget: number): Tab {
    const limits = READ_LIMITS.sheet;
    const ref: string | undefined = sheet['!ref'];
    const fullRef: string | undefined = sheet['!fullref'] ?? ref;
    if (!fullRef) return { n, name, state: 'empty' };
    const full = XLSX.utils.decode_range(fullRef);
    const lastRow = full.e.r + 1;
    const more = lastRow > limits.previewRows;
    const range = fullRef;
    const merged = Array.isArray(sheet['!merges']) ? sheet['!merges'].length : 0;
    if (!ref) return { n, name, state: 'noCellsInPreview', range, lastRow, more: true, merged };
    const shown = XLSX.utils.decode_range(ref);
    const lines: string[] = [];
    const links: string[] = [];
    let linkCount = 0;
    let columnsCut = false;
    let shownRows = 0;
    let collected = 0;
    let stoppedAtRow: number | undefined;
    const lastShownRow = Math.min(shown.e.r, limits.previewRows - 1);
    const lastColumn = Math.min(shown.e.c, limits.maxColumns - 1);
    if (shown.e.c > lastColumn) columnsCut = true;
    for (let r = Math.max(0, shown.s.r); r <= lastShownRow; r++) {
        // Text beyond what could ever be shown is not collected: a small file can hold cells that repeat to a very large text
        if (collected > charBudget) {
            stoppedAtRow = r;
            break;
        }
        const cells: string[] = [];
        let last = -1;
        for (let c = Math.max(0, shown.s.c); c <= lastColumn; c++) {
            const cell = cellAt(sheet, r, c);
            const text = cellText(cell);
            cells.push(text);
            if (text) last = cells.length - 1;
            const target = cell ? linkTargetOf(cell) : undefined;
            if (target) {
                const link = describeLink(target);
                if (link && link.kind !== 'inside') {
                    linkCount += 1;
                    if (links.length < limits.maxLinksPerTab) {
                        const where = `${letters(c)}${r + 1}`;
                        const shownTarget = link.kind === 'unsafe' ? 'link not shown: not a web address' : link.kind === 'relative' ? `link to ${link.text}, not opened` : link.text;
                        links.push(`${where} → ${shownTarget}`);
                    }
                }
            }
        }
        if (last < 0) continue;
        shownRows += 1;
        // The columns start where the range does: a row's cells are in the order of the columns, empty ones kept as gaps
        const line = `R${r + 1}: ${cells.slice(0, last + 1).join(' | ')}`;
        collected += line.length + 1;
        lines.push(line);
    }
    if (lines.length === 0) {
        // Nothing in the rows shown: empty only when the file says its range stops there too
        return more || columnsCut
            ? { n, name, state: 'noCellsInPreview', range, lastRow, more: more || stoppedAtRow !== undefined, columnsCut, merged }
            : { n, name, state: 'empty', range, lastRow, merged };
    }
    if (links.length > 0) {
        lines.push(`Links in this tab: ${linkCount}${linkCount > links.length ? ` (the first ${links.length} listed)` : ''}`);
        for (const link of links) lines.push(`  ${link}`);
    }
    return {
        n,
        name,
        state: 'read',
        range,
        lastRow,
        more: more || stoppedAtRow !== undefined,
        stoppedAtRow,
        columnsCut,
        links: linkCount,
        linksCut: linkCount > links.length,
        merged,
        shownRows,
        lines,
    };
}

function tabIndexLine(tab: Tab): string {
    const head = `${tab.n}. ${tab.name}`;
    const merged = tab.merged ? ` · ${tab.merged} merged ${tab.merged === 1 ? 'range' : 'ranges'}` : '';
    switch (tab.state) {
        case 'empty':
            return `${head} — empty`;
        case 'hidden':
            return `${head} — hidden tab, not read`;
        case 'veryHidden':
            return `${head} — hidden tab (can't be unhidden in Excel's menu), not read`;
        case 'unreadable':
            return `${head} — could not be read`;
        case 'beyondLimit':
            return `${head} — not read: the text limit was already reached by the tabs before it`;
        case 'noCellsInPreview':
            if (tab.columnsCut && !tab.more) return `${head} — no cells in the first ${READ_LIMITS.sheet.maxColumns} columns, but the file's range is ${tab.range}: data may sit in the columns after them`;
            return `${head} — no cells in rows 1–${READ_LIMITS.sheet.previewRows}, but the file's range goes to row ${tab.lastRow} (${tab.range}): more rows may exist, not read`;
        default: {
            const cut = tab.fate === 'cut' ? ' · cut at the text limit' : tab.fate === 'notReached' ? ' · not shown: text limit reached' : '';
            const rows = tab.more
                ? `first ${tab.stoppedAtRow !== undefined ? tab.stoppedAtRow : READ_LIMITS.sheet.previewRows} rows only, more rows may exist (the file's range goes to row ${tab.lastRow})`
                : tab.fate === 'cut'
                  ? tab.rowsShown === false
                      ? `all ${tab.shownRows} rows with data read, none of their cell text fits in the text limit`
                      : `all ${tab.shownRows} rows with data read, only the first part of them shown`
                  : tab.fate === 'notReached'
                    ? `all ${tab.shownRows} rows with data read, none of them shown`
                    : `all ${tab.shownRows} rows with data shown`;
            const cols = tab.columnsCut ? ` · only the first ${READ_LIMITS.sheet.maxColumns} columns` : '';
            const links = tab.links ? ` · ${tab.links} ${tab.links === 1 ? 'link' : 'links'}` : '';
            return `${head} — ${tab.range} · ${rows}${cols}${links}${merged}${cut}`;
        }
    }
}

function summaryLine(tabs: Tab[]): { head: string; counts: { read: number; empty: number; hidden: number; other: number } } {
    const counts = { read: 0, empty: 0, hidden: 0, other: 0 };
    for (const tab of tabs) {
        if (tab.state === 'read' && tab.fate !== 'notReached') counts.read += 1;
        else if (tab.state === 'empty') counts.empty += 1;
        else if (tab.state === 'hidden' || tab.state === 'veryHidden') counts.hidden += 1;
        else counts.other += 1;
    }
    const parts = [`${counts.read} with data shown`];
    if (counts.empty) parts.push(`${counts.empty} empty`);
    if (counts.hidden) parts.push(`${counts.hidden} hidden, not read`);
    if (counts.other) parts.push(`${counts.other} not fully read`);
    return {
        head: `Workbook: ${tabs.length} ${tabs.length === 1 ? 'tab' : 'tabs'} found (${parts.join(', ')}). Each tab with data shows its first ${READ_LIMITS.sheet.previewRows} rows, marked R<row number>; a tab that goes on says so. This is a preview: what is shown below is what was extracted, not a claim that it was all reviewed.`,
        counts,
    };
}

/** Lay out the text for the fates the tabs have now; returns it with where each tab's section starts. */
function layout(tabs: Tab[], maxChars: number, indexBudgetOverride?: number): { text: string; starts: Map<number, number>; listed: number } {
    // Every tab is named while the list fits in its share of the text (the rest is said, with how many); a fixed number of names
    // would drop a tab that fits and keep one that does not
    const indexBudget = indexBudgetOverride ?? Math.max(2000, Math.floor(maxChars * 0.4));
    const index: string[] = [];
    let used = 0;
    let listedCount = 0;
    for (const tab of tabs.slice(0, READ_LIMITS.sheet.maxTabsListed)) {
        const line = tabIndexLine(tab);
        if (used + line.length + 1 > indexBudget && listedCount > 0) break;
        index.push(line);
        used += line.length + 1;
        listedCount += 1;
    }
    if (tabs.length > listedCount) index.push(`… and ${tabs.length - listedCount} more tabs not listed here (the list is limited to its share of the text)`);
    const top = `${summaryLine(tabs).head}\n\nTabs:\n${index.join('\n')}`;
    const parts: string[] = [top];
    const starts = new Map<number, number>();
    let length = top.length;
    for (const tab of tabs) {
        if (tab.state !== 'read' || tab.fate === 'notReached') continue;
        const section = `=== Sheet: ${tab.name} ===\n${(tab.lines ?? []).join('\n')}`;
        length += 2;
        starts.set(tab.n, length);
        length += section.length;
        parts.push(section);
    }
    return { text: parts.join('\n\n'), starts, listed: listedCount };
}

/** Read a workbook; `budget` is shared when it sits inside an archive. */
export async function readSpreadsheet(bytes: Uint8Array, job: ReadJob, budget?: ByteBudget): Promise<ReadOutput> {
    const maxChars = job.maxChars;
    try {
        if (bytes.length === 0) return refused('the file is empty', 'Spreadsheet (empty)', 'invalid');
        const zipBased = isZip(bytes);
        const deadline = Date.now() + job.timeLimitMs;
        const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (zipBased) {
            // What a workbook unpacks to is counted as it unpacks, before the library that unpacks it for itself is given it
            const limits = READ_LIMITS.office;
            await meterOfficeFile(data, { maxEntries: limits.maxEntries, maxEntryBytes: limits.maxEntryBytes, deadline }, budget ?? new ByteBudget(limits.maxTotalBytes));
        }

        // The time may be spent by now: nothing is parsed then, and a parse or preview that ends after it is not a normal result
        const spent = () => {
            if (Date.now() > deadline) throw new ReadRefusal('timeout', 'it took too long to read');
        };
        spent();
        const XLSX = await import('xlsx');
        spent();
        const workbook = XLSX.read(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
            type: 'array',
            cellDates: true,
            // Only the rows shown, and one more to know that the tab goes on
            sheetRows: READ_LIMITS.sheet.previewRows + 1,
            dense: true,
            cellStyles: false,
            cellHTML: false,
        } as any);

        const hiddenOf = (index: number): number => Number((workbook as any).Workbook?.Sheets?.[index]?.Hidden ?? 0);
        // Never more text is gathered than twice what may be shown (and not less than a floor), whatever the cells expand to
        const collectCap = Math.max(maxChars * 2, 100_000);
        let collected = 0;
        const tabs: Tab[] = workbook.SheetNames.map((rawName: string, index: number) => {
            const n = index + 1;
            // A tab's name is the file's own words: one line, no marks that reorder text, so it can't pose as a heading of its own
            const name = oneLineName(rawName, 200);
            const hidden = hiddenOf(index);
            if (hidden === 1) return { n, name, state: 'hidden' as const };
            if (hidden === 2) return { n, name, state: 'veryHidden' as const };
            // What the tabs before it already gave is more than could ever be shown: this one is listed, not read
            if (collected > collectCap) return { n, name, state: 'beyondLimit' as const };
            // (the preview of each tab stops when the time is spent)
            spent();
            try {
                const tab = readTab(workbook.Sheets[rawName], XLSX, n, name, collectCap);
                collected += (tab.lines ?? []).reduce((sum, line) => sum + line.length + 1, 0);
                return tab;
            } catch {
                return { n, name, state: 'unreadable' as const };
            }
        });

        spent();
        // The text limit decides what is shown: fix each section's fate until the index and the text agree
        let text = layout(tabs, maxChars).text;
        // How many tab names the last layout lists (a list that leaves names out is a cut of its own)
        let listed = tabs.length;
        let lastStarts = new Map<number, number>();
        const rank = { shown: 0, cut: 1, notReached: 2 } as const;
        // A fate only ever gets worse (shown, then cut, then not reached), so this ends; each round lays the text out again until the
        // index and the text agree
        for (let round = 0; round < tabs.length * 3 + 4; round++) {
            const { text: laid, starts, listed: namesListed } = layout(tabs, maxChars);
            text = laid;
            lastStarts = starts;
            listed = namesListed;
            let changed = false;
            let cutAt = Number.POSITIVE_INFINITY;
            for (const tab of tabs) {
                if (tab.state !== 'read') continue;
                const start = starts.get(tab.n);
                const section = `=== Sheet: ${tab.name} ===\n${(tab.lines ?? []).join('\n')}`;
                let fate: Tab['fate'] = 'shown';
                if (start === undefined || start >= maxChars) fate = 'notReached';
                else if (start + section.length > maxChars) fate = 'cut';
                // Once one section is cut, later ones are not reached
                if (cutAt !== Number.POSITIVE_INFINITY && fate === 'shown') fate = 'notReached';
                if (fate !== 'shown' && cutAt === Number.POSITIVE_INFINITY) cutAt = start ?? 0;
                if (tab.fate === undefined) {
                    tab.fate = fate;
                    if (fate !== 'shown') changed = true;
                }
                if (rank[fate ?? 'shown'] > rank[tab.fate ?? 'shown']) {
                    tab.fate = fate;
                    changed = true;
                }
                // A cut that falls in or right after the heading shows none of the rows: the index says so (and only ever worsens, so the rounds end)
                // (the row's label `R1: ` is no text of the row either: what shows must reach its first cell)
                if (tab.fate === 'cut' && start !== undefined && tab.rowsShown !== false && start + `=== Sheet: ${tab.name} ===\n`.length + (/^R\d+: ?/.exec((tab.lines ?? [])[0] ?? '')?.[0].length ?? 0) >= maxChars) {
                    tab.rowsShown = false;
                    changed = true;
                }
            }
            if (!changed) break;
        }

        const dataTabs = tabs.filter((tab) => tab.state === 'read').length;
        const { counts } = summaryLine(tabs);
        const truncated =
            text.length > maxChars ||
            listed < tabs.length ||
            tabs.some((tab) => tab.state === 'noCellsInPreview' || tab.state === 'beyondLimit' || (tab.state === 'read' && (tab.more || tab.columnsCut || tab.linksCut || tab.fate !== 'shown')));
        if (dataTabs === 0 && counts.hidden === 0 && counts.other === 0) {
            // The tabs are still named, so the Brick can tell a workbook of empty tabs from a file with nothing in it
            const heading = '[Spreadsheet — no extractable data]\n\n';
            // With no tab to show, the names are all there is: they get what the text limit leaves after the heading, the summary and the line
            // that says how many were left out, so that line is never what is cut
            const room = maxChars - heading.length - summaryLine(tabs).head.length - 'Tabs:\n'.length - 160;
            const emptyLayout = layout(tabs, maxChars, Math.max(0, room));
            const emptyText = `${heading}${emptyLayout.text}`;
            return {
                type: 'document',
                text: emptyText.slice(0, maxChars),
                truncated: emptyText.length > maxChars || emptyLayout.listed < tabs.length || tabs.some((tab) => tab.fate !== undefined && tab.fate !== 'shown'),
                summary: `Spreadsheet (${tabs.length} ${tabs.length === 1 ? 'tab' : 'tabs'}, no data)`,
                metadata: { sheetCount: tabs.length, rowCount: 0 },
                noText: true,
            };
        }
        const rowCount = tabs.reduce((sum, tab) => sum + (tab.lastRow ?? 0), 0);
        // A cut tab the index says shows none of its rows shows none: the flag only ever worsens, so a later layout can move the section up (a longer index entry gone) until its first cell would fit, and the
        // text is then cut where the heading ends, so what the index says is what the text shows
        let limit = maxChars;
        for (const tab of tabs) {
            const start = lastStarts.get(tab.n);
            if (tab.state === 'read' && tab.fate === 'cut' && tab.rowsShown === false && start !== undefined) limit = Math.min(limit, start + `=== Sheet: ${tab.name} ===\n`.length);
        }
        const shownText = text.length > limit ? text.slice(0, limit) : text;
        const notes = [
            `${tabs.length} ${tabs.length === 1 ? 'tab' : 'tabs'} found`,
            `${counts.read} extracted (first ${READ_LIMITS.sheet.previewRows} rows each)`,
            ...(counts.empty ? [`${counts.empty} empty`] : []),
            ...(counts.hidden ? [`${counts.hidden} hidden, not read`] : []),
            ...(counts.other ? [`${counts.other} not fully read`] : []),
        ];
        return {
            type: 'document',
            text: shownText,
            summary: `Spreadsheet (${notes.join(', ')}; ${shownText.length} chars${truncated ? ', preview cut' : ''})`,
            truncated,
            metadata: { sheetCount: tabs.length, rowCount },
        };
    } catch (error: any) {
        if (error instanceof ReadRefusal) return refused(error.message, 'Spreadsheet could not be read safely', error.outcome);
        const message = String(error?.message || 'Unknown error');
        if (/password|encrypt/i.test(message)) {
            return refused('it is password-protected. Ask them for an unprotected copy', 'Password-protected spreadsheet — not readable', 'unsupported');
        }
        return refused(message, 'Failed to parse spreadsheet', 'invalid');
    }
}

/** What an OLE container (an old .xls, or a locked .xlsx) is. Exposed for the archive reader's labels. */
export function looksLikeOle(bytes: Uint8Array): boolean {
    return isOle(bytes);
}
