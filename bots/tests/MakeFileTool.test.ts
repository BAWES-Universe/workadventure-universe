import { randomBytes } from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { artifactToolDefinitions, formatArtifactResult } from '../ai/ArtifactTools';
import { BRICK_WORK_RULES } from '../ai/brickRules';
import {
    FILE_WORDS,
    MAKE_FILE_TOOL,
    MAX_MADE_FILE_BYTES,
    MAX_MADE_FILE_CELLS,
    MAX_MADE_FILE_TABS,
    MAX_SHEET_COLUMNS,
    MAX_SHEET_CELL_CHARS,
    buildFile,
    cleanTabName,
    fileNameFor,
    formatMakeFileResult,
    makeFileToolDefinition,
    receiptLine,
    receiptOfSheet,
    runMakeFile,
    tabNames,
    type BuiltFile,
} from '../ai/MakeFileTool';

/**
 * The Brick file tool (27 Nov): "send me markdown" or "give me a sheet" makes a real .md, .csv or .xlsx file and sends it as the chat's file
 * card; "make me an app" still makes an app. Cells are plain text, tab names are valid, and a file too big or a failure says so plainly.
 */

const built = async (args: Record<string, unknown>): Promise<BuiltFile> => {
    const result = await buildFile(args);
    if ('error' in result) throw new Error(`not built: ${result.error.message}`);
    return result.file;
};

const failed = async (args: Record<string, unknown>) => {
    const result = await buildFile(args);
    if (!('error' in result)) throw new Error('built, but should not have');
    return result.error;
};

const readBook = (file: BuiltFile) => XLSX.read(file.bytes, { type: 'buffer', cellFormula: true });

describe('the file name', () => {
    it('gets the right extension once, whatever the model wrote', () => {
        expect(fileNameFor('Calendar notes', 'xlsx')).toBe('Calendar notes.xlsx');
        expect(fileNameFor('Calendar notes.md', 'md')).toBe('Calendar notes.md');
        expect(fileNameFor('notes.csv', 'xlsx')).toBe('notes.xlsx');
        expect(fileNameFor('Report.XLSX', 'xlsx')).toBe('Report.xlsx');
    });

    it('holds no folder, no character a system refuses and no control character, and is never empty', () => {
        expect(fileNameFor('../../etc/passwd', 'md')).toBe('etc passwd.md');
        expect(fileNameFor('a:b*c?"d"<e>|f', 'csv')).toBe('a b c d e f.csv');
        expect(fileNameFor('line\none\u0000', 'md')).toBe('line one.md');
        expect(fileNameFor('', 'md')).toBe('File.md');
        expect(fileNameFor(undefined, 'csv')).toBe('File.csv');
        expect(fileNameFor('...', 'md')).toBe('File.md');
        expect(fileNameFor('CON', 'md')).toBe('CON_.md');
    });

    it('is cut at 80 characters without leaving half an emoji', () => {
        const name = fileNameFor('x'.repeat(79) + '😀' + 'tail', 'md');
        expect(name).toBe(`${'x'.repeat(79)}.md`);
    });
});

describe('tab names', () => {
    it('cleans what a sheet refuses and cuts to 31 characters', () => {
        expect(cleanTabName('Q1: Plan/Do [draft]?')).toBe('Q1 Plan Do draft');
        expect(cleanTabName('x'.repeat(40))).toBe('x'.repeat(31));
        expect(cleanTabName('  spaced   out  ')).toBe('spaced out');
    });

    it('has no apostrophe at either end, also after the cut at 31', () => {
        expect(cleanTabName("'quoted'")).toBe('quoted');
        const cutAtQuote = `${'a'.repeat(30)}'tail`;
        expect(cutAtQuote.slice(0, 31).endsWith("'")).toBe(true);
        expect(cleanTabName(cutAtQuote)).toBe('a'.repeat(30));
        // A space left at the end by the cut goes too
        expect(cleanTabName(`${'b'.repeat(30)} tail`)).toBe('b'.repeat(30));
        expect(cleanTabName("'' ' mixed ' ''")).toBe('mixed');
    });

    it('renames "History", whatever the case, and makes every name unique without regard to case', () => {
        expect(tabNames(['History'])).toEqual(['History 1']);
        expect(tabNames(['history', 'HISTORY', 'History 1'])).toEqual(['history 1', 'HISTORY 2', 'History 1 2']);
        expect(tabNames(['Task', 'task', 'TASK'])).toEqual(['Task', 'task 2', 'TASK 3']);
    });

    it('gives a blank name its place, and keeps a numbered name within 31 characters', () => {
        expect(tabNames(['', 'Real', '  '])).toEqual(['Sheet 1', 'Real', 'Sheet 3']);
        const long = 'z'.repeat(40);
        const names = tabNames([long, long, long]);
        expect(names).toEqual(['z'.repeat(31), `${'z'.repeat(29)} 2`, `${'z'.repeat(29)} 3`]);
        expect(names.every((name) => name.length <= 31)).toBe(true);
    });

    it('never ends a cut name with a quote left before its number', () => {
        const base = `${'c'.repeat(28)}'x`;
        const names = tabNames([base, base]);
        expect(names[1]).not.toMatch(/'\s\d+$/);
        expect(names.every((name) => !name.startsWith("'") && !name.endsWith("'"))).toBe(true);
    });
});

describe('a Markdown file', () => {
    it('is the text as it was written, with its name and type', async () => {
        const file = await built({ name: 'Calendar notes', format: 'md', content: '# Notes\n\n- one\n- **two**\n\nمرحبا' });
        expect(file).toMatchObject({ name: 'Calendar notes.md', format: 'md', mimeType: 'text/markdown' });
        expect(file.bytes.toString('utf8')).toBe('# Notes\n\n- one\n- **two**\n\nمرحبا');
    });

    it('needs text', async () => {
        expect((await failed({ name: 'x', format: 'md' })).reason).toBe('invalid');
        expect((await failed({ name: 'x', format: 'md', content: '   \n' })).reason).toBe('invalid');
    });

    it('is too big over the size of a chat file', async () => {
        const error = await failed({ name: 'big', format: 'md', content: 'a'.repeat(MAX_MADE_FILE_BYTES + 1) });
        expect(error.reason).toBe('too_big');
        expect((await built({ name: 'edge', format: 'md', content: 'a'.repeat(MAX_MADE_FILE_BYTES) })).bytes.length).toBe(MAX_MADE_FILE_BYTES);
    });
});

describe('a CSV file', () => {
    const text = (file: BuiltFile) => file.bytes.toString('utf8');

    it('starts with the byte order mark, so a sheet app reads Arabic and accents right, and ends rows with CRLF', async () => {
        const file = await built({ name: 'People', format: 'csv', rows: [['Name', 'City'], ['خالد', 'الكويت'], ['José', 'São Paulo']] });
        expect(file).toMatchObject({ name: 'People.csv', mimeType: 'text/csv' });
        expect(text(file)).toBe('﻿Name,City\r\nخالد,الكويت\r\nJosé,São Paulo\r\n');
        expect(file.bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    });

    it('quotes a cell with a comma, a quote or a line break', async () => {
        const file = await built({ name: 'q', format: 'csv', rows: [['a,b', 'say "hi"', 'two\nlines', 'plain']] });
        expect(text(file)).toBe('﻿"a,b","say ""hi""","two\nlines",plain\r\n');
    });

    it('keeps a cell that starts like a formula from running in a sheet app, and leaves a plain number alone', async () => {
        const file = await built({ name: 'f', format: 'csv', rows: [['=SUM(A1:A2)', '+1 555 0100', '-cmd|calc', '@here', '-12.5', '42', '\t=x']] });
        expect(text(file)).toBe("﻿'=SUM(A1:A2),'+1 555 0100,'-cmd|calc,'@here,-12.5,42,'\t=x\r\n");
    });

    it('writes missing cells empty and numbers as numbers', async () => {
        const file = await built({ name: 'n', format: 'csv', rows: [['a', null, 3, true], ['b']] });
        expect(text(file)).toBe('﻿a,,3,true\r\nb\r\n');
    });

    it('needs rows, each a list, and is one table', async () => {
        expect((await failed({ name: 'x', format: 'csv' })).reason).toBe('invalid');
        expect((await failed({ name: 'x', format: 'csv', rows: [] })).reason).toBe('invalid');
        expect((await failed({ name: 'x', format: 'csv', rows: ['a', 'b'] })).message).toMatch(/list of cells/);
        expect((await failed({ name: 'x', format: 'csv', sheets: [{ name: 'a', rows: [['1']] }] })).message).toMatch(/spreadsheet file/);
    });

    it('is too big over the cell limit', async () => {
        const row = Array.from({ length: 1000 }, () => 'x');
        const rows = Array.from({ length: MAX_MADE_FILE_CELLS / 1000 + 1 }, () => row);
        expect((await failed({ name: 'x', format: 'csv', rows })).reason).toBe('too_big');
    });
});

describe('a spreadsheet file', () => {
    it('is a real .xlsx with the rows in its one tab, named after the file', async () => {
        const file = await built({ name: 'Calendar notes.xlsx', format: 'xlsx', rows: [['#', 'Date', 'Note'], ['1', '2026-10-28', 'Nudge the handover']] });
        expect(file).toMatchObject({ name: 'Calendar notes.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', tabs: 1 });
        expect(file.bytes.subarray(0, 2).toString()).toBe('PK');
        const book = readBook(file);
        expect(book.SheetNames).toEqual(['Calendar notes']);
        expect(XLSX.utils.sheet_to_json(book.Sheets['Calendar notes'], { header: 1 })).toEqual([['#', 'Date', 'Note'], ['1', '2026-10-28', 'Nudge the handover']]);
    });

    it('makes one tab for each sheet, with valid, unique names', async () => {
        const file = await built({
            name: 'By bucket',
            format: 'xlsx',
            sheets: [
                { name: 'Task', rows: [['a']] },
                { name: 'task', rows: [['b']] },
                { name: 'History', rows: [['c']] },
                { name: "'Vision'", rows: [['d']] },
                { name: 'Build: 1/2', rows: [['e']] },
                { name: '', rows: [['f']] },
                { name: `${'n'.repeat(30)}'x`, rows: [['g']] },
            ],
        });
        expect(file.tabs).toBe(7);
        expect(readBook(file).SheetNames).toEqual(['Task', 'task 2', 'History 1', 'Vision', 'Build 1 2', 'Sheet 6', 'n'.repeat(30)]);
    });

    it('writes every cell as plain text: "=SUM(A1)" is text, never a formula', async () => {
        const file = await built({ name: 'f', format: 'xlsx', rows: [['=SUM(A1:A2)', '+1', '-2', '@x', '007', '1/2', 'TRUE']] });
        const sheet = readBook(file).Sheets.f;
        for (const address of ['A1', 'B1', 'C1', 'D1', 'E1', 'F1', 'G1']) {
            expect(sheet[address].t, address).toBe('s');
            expect(sheet[address].f, address).toBeUndefined();
        }
        expect(sheet.A1.v).toBe('=SUM(A1:A2)');
        // A leading zero is not lost to a number
        expect(sheet.E1.v).toBe('007');
    });

    it('keeps Arabic text, line breaks and emoji, and strips a character a sheet file cannot hold', async () => {
        const file = await built({ name: 'u', format: 'xlsx', rows: [['خالد', 'two\nlines', '😀 ok', 'bad\u0001char']] });
        const sheet = readBook(file).Sheets.u;
        expect(sheet.A1.v).toBe('خالد');
        expect(sheet.B1.v).toBe('two\nlines');
        expect(sheet.C1.v).toBe('😀 ok');
        expect(sheet.D1.v).toBe('badchar');
    });

    it('takes uneven rows and empty cells', async () => {
        const file = await built({ name: 'u', format: 'xlsx', rows: [['a', '', 'c'], ['d'], []] });
        const sheet = readBook(file).Sheets.u;
        expect(sheet['!ref']).toBe('A1:C3');
        expect(sheet.B1).toBeUndefined();
        expect(sheet.A2.v).toBe('d');
    });

    it('needs rows or sheets, not both, and each tab needs rows', async () => {
        expect((await failed({ name: 'x', format: 'xlsx' })).reason).toBe('invalid');
        expect((await failed({ name: 'x', format: 'xlsx', rows: [['a']], sheets: [{ name: 'a', rows: [['1']] }] })).message).toMatch(/not both/);
        expect((await failed({ name: 'x', format: 'xlsx', sheets: [] })).reason).toBe('invalid');
        expect((await failed({ name: 'x', format: 'xlsx', sheets: ['a'] })).reason).toBe('invalid');
        expect((await failed({ name: 'x', format: 'xlsx', sheets: [{ name: 'a' }] })).message).toMatch(/needs rows/);
    });

    it('is too big over the tab, cell and cell-length limits, and over the size of a chat file', async () => {
        const tab = (i: number) => ({ name: `t${i}`, rows: [['a']] });
        expect((await failed({ name: 'x', format: 'xlsx', sheets: Array.from({ length: MAX_MADE_FILE_TABS + 1 }, (_, i) => tab(i)) })).reason).toBe('too_big');
        expect((await built({ name: 'x', format: 'xlsx', sheets: Array.from({ length: MAX_MADE_FILE_TABS }, (_, i) => tab(i)) })).tabs).toBe(MAX_MADE_FILE_TABS);
        const row = Array.from({ length: 1000 }, () => 'x');
        expect((await failed({ name: 'x', format: 'xlsx', rows: Array.from({ length: MAX_MADE_FILE_CELLS / 1000 + 1 }, () => row) })).reason).toBe('too_big');
        expect((await failed({ name: 'x', format: 'xlsx', rows: [['y'.repeat(MAX_SHEET_CELL_CHARS + 1)]] })).reason).toBe('too_big');
        expect((await built({ name: 'x', format: 'xlsx', rows: [['y'.repeat(MAX_SHEET_CELL_CHARS)]] })).format).toBe('xlsx');
    });

    it('is too big when the file made is over the size of a chat file', async () => {
        // Random text does not shrink when the file is zipped
        const noise = () => randomBytes(7_500).toString('base64');
        const rows = Array.from({ length: 600 }, () => [noise(), noise(), noise()]);
        expect(rows.length * 3).toBeLessThan(MAX_MADE_FILE_CELLS);
        expect((await failed({ name: 'x', format: 'xlsx', rows })).reason).toBe('too_big');
    }, 60_000);

    it('takes a row of 16,384 columns (A to XFD) and turns away a wider one before building anything', async () => {
        const row = (width: number) => Array.from({ length: width }, () => 'x');
        const ok = await built({ name: 'wide', format: 'xlsx', rows: [row(MAX_SHEET_COLUMNS)] });
        expect(readBook(ok).Sheets.wide['!ref']).toBe('A1:XFD1');
        const wide = await failed({ name: 'wide', format: 'xlsx', rows: [row(MAX_SHEET_COLUMNS + 1)] });
        expect(wide.reason).toBe('invalid');
        expect(wide.message).toMatch(/at most 16384 columns[\s\S]*has 16385/);
        // A CSV has no such column limit
        expect((await built({ name: 'wide', format: 'csv', rows: [row(MAX_SHEET_COLUMNS + 1)] })).format).toBe('csv');
        // Over the limit in a later tab
        expect((await failed({ name: 'x', format: 'xlsx', sheets: [{ name: 'a', rows: [['1']] }, { name: 'b', rows: [row(MAX_SHEET_COLUMNS + 1)] }] })).message).toContain('"b"');
    });

    it('turns away a sparse table, one long row and many short ones, at once, without writing a sheet the size of the rectangle', async () => {
        const rows = [Array.from({ length: 16_000 }, () => 'x'), ...Array.from({ length: 15_999 }, () => ['y'])];
        const started = Date.now();
        const error = await failed({ name: 'sparse', format: 'xlsx', rows });
        expect(Date.now() - started).toBeLessThan(2000);
        expect(error.reason).toBe('invalid');
        expect(error.message).toMatch(/16000 rows by 16000 columns \(256000000 places, empty ones too\)[\s\S]*about the same width/);
        // The same in a tab of several
        expect((await failed({ name: 'x', format: 'xlsx', sheets: [{ name: 'ok', rows: [['1']] }, { name: 'sparse', rows }] })).message).toContain('"sparse"');
        // A table that is dense is still just too big, as before; one whose rectangle is within the limit is made
        expect((await built({ name: 'ok', format: 'xlsx', rows: [Array.from({ length: 400 }, () => 'x'), ...Array.from({ length: 599 }, () => ['y'])] })).tabs).toBe(1);
    });

    it('counts the rectangle of every tab together against the limit', async () => {
        const tab = (name: string) => ({ name, rows: Array.from({ length: 300 }, () => Array.from({ length: 500 }, () => 'x')) });
        expect((await failed({ name: 'x', format: 'xlsx', sheets: [tab('a'), tab('b')] })).reason).toBe('too_big');
        expect((await built({ name: 'x', format: 'xlsx', sheets: [tab('a')] })).tabs).toBe(1);
    });

    it('takes a null for what it does not need as not sent, as a model often writes it', async () => {
        const one = await built({ name: 'n', format: 'xlsx', rows: [['a']], sheets: null, content: null });
        expect(readBook(one).SheetNames).toEqual(['n']);
        const many = await built({ name: 'n', format: 'xlsx', rows: null, sheets: [{ name: 'T', rows: [['a']] }] });
        expect(readBook(many).SheetNames).toEqual(['T']);
        expect((await built({ name: 'n', format: 'csv', rows: [['a']], sheets: null })).format).toBe('csv');
        expect((await built({ name: 'n', format: 'md', content: '# x', rows: null, sheets: null })).format).toBe('md');
        expect((await failed({ name: 'n', format: 'xlsx', rows: null, sheets: null })).message).toMatch(/needs rows/);
        expect((await failed({ name: 'n', format: 'csv', rows: null, sheets: [{ name: 'a', rows: [['1']] }] })).message).toMatch(/spreadsheet file/);
    });

    it('is told its format', async () => {
        expect((await failed({ name: 'x', format: 'docx', content: 'a' })).message).toMatch(/md, csv or xlsx/);
        expect((await failed({ name: 'x', content: 'a' })).reason).toBe('invalid');
    });
});

/**
 * The internal receipt (#2200 step 1): after make_file the Brick is told each tab's final name, its rows with data and its link cells, counted
 * from the sheets the writer was given. A second reader reopens the bytes, and the raw package is read as well, so a count the writer and the
 * reader could both get wrong the same way still shows.
 */
describe('the file receipt', () => {
    /** The raw parts of the file, read without the cell reader: the sheet XML of the nth tab and its hyperlink relationships. */
    const rawTab = (file: BuiltFile, n: number) => {
        const book = XLSX.read(file.bytes, { type: 'buffer', bookFiles: true }) as unknown as { files: Record<string, { content: Uint8Array | string }> };
        const text = (path: string) => {
            const part = book.files[path];
            return part ? (typeof part.content === 'string' ? part.content : Buffer.from(part.content).toString('utf8')) : '';
        };
        const xml = text(`xl/worksheets/sheet${n}.xml`);
        return {
            // Rows the package holds a non-empty value in (a row with only an empty string in it is written, but holds nothing)
            rows: (xml.match(/<row[ >][\s\S]*?<\/row>/g) ?? []).filter((row) => /<v>[^<]/.test(row)).length,
            hyperlinks: (xml.match(/<hyperlink[ >]/g) ?? []).length,
            rels: text(`xl/worksheets/_rels/sheet${n}.xml.rels`),
        };
    };
    /** Rows with data as a second reader sees them: blank rows left out. */
    const readRows = (file: BuiltFile, tab: string) => (XLSX.utils.sheet_to_json(readBook(file).Sheets[tab], { header: 1, blankrows: false, raw: true }) as unknown[][]).filter((row) => row.some((c) => c !== '' && c !== undefined && c !== null));

    it('is in the result next to every field it had, with the final tab names', async () => {
        const file = await built({
            name: 'Projects',
            format: 'xlsx',
            sheets: [
                { name: 'Orders', rows: [['id', 'client'], ['1', 'A']] },
                { name: 'orders', rows: [['x']] },
                { name: 'History', rows: [['y']] },
                { name: '  [Q1/Q2]: totals?  ', rows: [['z']] },
                { name: '', rows: [['w']] },
            ],
        });
        const names = readBook(file).SheetNames;
        expect(file.receipt).toEqual({ source: 'writer', tabs: names.map((name) => expect.objectContaining({ name })) });
        expect(file.receipt?.tabs.map((tab) => tab.name)).toEqual(['Orders', 'orders 2', 'History 1', 'Q1 Q2 totals', 'Sheet 5']);
        expect(file.tabs).toBe(5);
        const result = await runMakeFile({ name: 'Projects', format: 'xlsx', sheets: [{ name: 'Orders', rows: [['a']] }] }, { upload: async () => 'https://files.example/x', send: async () => null });
        expect(result).toMatchObject({ success: true, name: 'Projects.xlsx', kind: 'Spreadsheet file (.xlsx)', sizeBytes: expect.any(Number), tabs: 1 });
    });

    it('counts a web address typed as text apart from a real link, and the file has no link at all', async () => {
        const file = await built({
            name: 'Links',
            format: 'xlsx',
            rows: [
                ['name', 'page'],
                ['A', 'https://a.example/path?token=abc&x=1#frag'],
                ['B', 'HTTP://B.EXAMPLE'],
                ['C', 'see https://c.example for more'],
                ['D', 'www.d.example'],
                ['E', 'https://e.example two'],
                ['F', 'ftp://f.example'],
            ],
        });
        expect(file.receipt?.tabs).toEqual([{ name: 'Links', rowsWithData: 7, hyperlinkCells: 0, webAddressTextCells: 2 }]);
        // The reopened file agrees: the cells are text, none carries a link, and the package has no hyperlink part
        const sheet = readBook(file).Sheets.Links;
        expect(sheet.B2.v).toBe('https://a.example/path?token=abc&x=1#frag');
        expect(Object.values(sheet).some((cell) => !!(cell as XLSX.CellObject | undefined)?.l)).toBe(false);
        const raw = rawTab(file, 1);
        expect(raw.hyperlinks).toBe(0);
        expect(raw.rels).not.toMatch(/hyperlink/);
        expect(raw.rows).toBe(7);
    });

    it('does not count an http(s) prefix with no host as a web address, and still counts one with a query and a fragment', async () => {
        const file = await built({
            name: 'Odd',
            format: 'xlsx',
            rows: [['https://?'], ['http://'], ['https://#x'], ['https://:80'], ['https://ok.example/a?b=1&c=2#d'], ['http://localhost:3000/x']],
        });
        // The cells and the rows stay; only two of them are an address
        expect(file.receipt?.tabs[0]).toEqual({ name: 'Odd', rowsWithData: 6, hyperlinkCells: 0, webAddressTextCells: 2 });
        expect(readBook(file).Sheets.Odd.A1.v).toBe('https://?');
    });

    it('counts a real hyperlink cell, from the sheet handed to the writer, and the second reader and the raw package agree', async () => {
        // The tool never makes one today, so the counter is shown a sheet that has them, the way a later step will write them
        const book = XLSX.utils.book_new();
        const sheet: XLSX.WorkSheet = {
            A1: { t: 's', v: 'Open' },
            B1: { t: 's', v: 'Open', l: { Target: 'https://a.example/p?q=1&r=2#frag' } },
            B2: { t: 's', v: 'https://b.example', l: { Target: 'https://b.example' } },
            B3: { t: 's', v: 'https://c.example' },
            B4: { t: 's', v: 'label only', l: { Target: '' } },
            '!ref': 'A1:B4',
        };
        XLSX.utils.book_append_sheet(book, sheet, 'Links');
        const receipt = receiptOfSheet(XLSX, 'Links', sheet);
        expect(receipt).toEqual({ name: 'Links', rowsWithData: 4, hyperlinkCells: 2, webAddressTextCells: 2 });
        const file = { bytes: Buffer.from(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Uint8Array) } as BuiltFile;
        const reopened = readBook(file).Sheets.Links;
        const links = Object.keys(reopened).filter((key) => !key.startsWith('!') && !!(reopened[key] as XLSX.CellObject).l);
        expect(links.sort()).toEqual(['B1', 'B2']);
        expect(links.length).toBe(receipt.hyperlinkCells);
        expect(rawTab(file, 1).hyperlinks).toBe(receipt.hyperlinkCells);
        expect((reopened.B1 as XLSX.CellObject).l?.Target).toBe('https://a.example/p?q=1&r=2#frag');
    });

    it('keeps an identifier with leading zeros as text, and counts a 0 as data', async () => {
        const file = await built({ name: 'Ids', format: 'xlsx', rows: [['id', 'qty'], ['00123', 0], ['0042', 7]] });
        expect(file.receipt?.tabs[0]).toMatchObject({ rowsWithData: 3 });
        const sheet = readBook(file).Sheets.Ids;
        expect([sheet.A2.v, sheet.A3.v]).toEqual(['00123', '0042']);
        expect(sheet.A2.t).toBe('s');
        expect(sheet.B2.v).toBe(0);
        expect(readRows(file, 'Ids')).toHaveLength(3);
        expect(rawTab(file, 1).rows).toBe(3);
    });

    it('counts an empty tab as empty, and rows with only empty cells, or cells the file cannot hold, as no data', async () => {
        const file = await built({
            name: 'Gaps',
            format: 'xlsx',
            sheets: [
                { name: 'Empty', rows: [[]] },
                { name: 'Blanks', rows: [['', ''], ['']] },
                { name: 'Mixed', rows: [['a'], [], ['', ''], ['\u0001'], ['b', '', 'c']] },
            ],
        });
        expect(file.receipt?.tabs).toEqual([
            { name: 'Empty', rowsWithData: 0, hyperlinkCells: 0, webAddressTextCells: 0 },
            { name: 'Blanks', rowsWithData: 0, hyperlinkCells: 0, webAddressTextCells: 0 },
            { name: 'Mixed', rowsWithData: 2, hyperlinkCells: 0, webAddressTextCells: 0 },
        ]);
        // Reopened, a second reader finds the same rows, and the tabs are all still there
        expect(readBook(file).SheetNames).toEqual(['Empty', 'Blanks', 'Mixed']);
        expect(readRows(file, 'Empty')).toHaveLength(0);
        expect(readRows(file, 'Blanks')).toHaveLength(0);
        expect(readRows(file, 'Mixed')).toHaveLength(2);
        expect(rawTab(file, 3).rows).toBe(2);
    });

    it('counts Arabic and English rows and tab names as they are in the file', async () => {
        const file = await built({
            name: 'تقرير',
            format: 'xlsx',
            sheets: [
                { name: 'الطلبات', rows: [['الرقم', 'العميل', 'الرابط'], ['٠٠١', 'شركة النور', 'https://nour.example/ar/طلب?id=١']] },
                { name: 'Orders', rows: [['id', 'client'], ['001', 'Acme'], ['002', 'مكتب Acme']] },
            ],
        });
        expect(file.receipt?.tabs).toEqual([
            { name: 'الطلبات', rowsWithData: 2, hyperlinkCells: 0, webAddressTextCells: 1 },
            { name: 'Orders', rowsWithData: 3, hyperlinkCells: 0, webAddressTextCells: 0 },
        ]);
        expect(readBook(file).SheetNames).toEqual(['الطلبات', 'Orders']);
        expect(readRows(file, 'الطلبات')).toHaveLength(2);
        expect(readRows(file, 'Orders')).toHaveLength(3);
        expect(readBook(file).Sheets['الطلبات'].C2.v).toBe('https://nour.example/ar/طلب?id=١');
    });

    it('names a tab as it is in the file when the name was cut at 31 characters', async () => {
        const file = await built({ name: 'x', format: 'xlsx', sheets: [{ name: 'A'.repeat(40), rows: [['a']] }] });
        expect(file.receipt?.tabs[0].name).toBe('A'.repeat(31));
        expect(readBook(file).SheetNames).toEqual(['A'.repeat(31)]);
    });

    it('is for a spreadsheet only: a Markdown or CSV file has none', async () => {
        expect((await built({ name: 'n', format: 'md', content: 'hi' })).receipt).toBeUndefined();
        expect((await built({ name: 'n', format: 'csv', rows: [['a']] })).receipt).toBeUndefined();
        expect(formatMakeFileResult({ success: true, name: 'n.md', kind: FILE_WORDS.md, sizeBytes: 3 })).not.toMatch(/receipt/i);
    });

    it('leaves a count out when it cannot be established, and never invents one', () => {
        const hostile = new Proxy({} as XLSX.WorkSheet, {
            ownKeys: () => {
                throw new Error('unreadable');
            },
        });
        expect(receiptOfSheet(XLSX, 'Broken', hostile)).toEqual({ name: 'Broken' });
        expect(receiptLine({ source: 'writer', tabs: [{ name: 'Broken' }] })).toContain('"Broken": no counts');
        expect(receiptLine(undefined)).toBe('');
        expect(receiptLine({ source: 'writer', tabs: [] })).toBe('');
    });

    it('tells the model each tab by its name, whose counts they are, and keeps links and typed addresses apart', async () => {
        const result = await runMakeFile(
            { name: 'R', format: 'xlsx', sheets: [{ name: 'Orders', rows: [['a', 'https://a.example'], ['b']] }, { name: 'Empty', rows: [[]] }] },
            { upload: async () => 'https://files.example/x?sig=1', send: async () => null }
        );
        const line = formatMakeFileResult(result);
        expect(line).toMatch(/File receipt \(the file writer's counts of what it wrote, not a check against any original/);
        expect(line).toContain('"Orders": 2 rows with data, 0 clickable link cells, 1 cell that is only a web address typed as text');
        expect(line).toContain('"Empty": empty, 0 clickable link cells, 0 cells that are only a web address typed as text');
        // What people read is unchanged: the same one-line instruction, and no address of the file or of a cell
        expect(line).toContain('Say in one short line what you made');
        expect(line).toContain('do not add it to your one-line answer');
        expect(line).not.toMatch(/files\.example|a\.example/);
        expect(JSON.stringify(result)).not.toMatch(/https?:/);
    });
});

describe('running the tool', () => {
    const file = { name: 'Calendar notes', format: 'xlsx', rows: [['a', 'b']] };

    it('uploads, sends, and answers with what was made, never an address', async () => {
        const upload = vi.fn(async () => 'https://files.example/chat-file/bot-gens/0b5c1a6e-3f2d-4c8b-9a71-2e4f6d8c0a1b.xlsx?X-Amz-Signature=abc');
        const send = vi.fn(async () => null);
        const result = await runMakeFile({ ...file, sheets: undefined }, { upload, send });
        expect(upload).toHaveBeenCalledWith(expect.objectContaining({ name: 'Calendar notes.xlsx', format: 'xlsx' }));
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ name: 'Calendar notes.xlsx' }), expect.stringContaining('files.example'));
        // Every field it had is still there; the receipt is added
        expect(result).toEqual({
            success: true,
            name: 'Calendar notes.xlsx',
            kind: 'Spreadsheet file (.xlsx)',
            sizeBytes: expect.any(Number),
            tabs: 1,
            receipt: { source: 'writer', tabs: [{ name: 'Calendar notes', rowsWithData: 1, hyperlinkCells: 0, webAddressTextCells: 0 }] },
        });
        expect(JSON.stringify(result)).not.toMatch(/https?:/);
    });

    it('sends nothing for a file that was asked for wrongly, or is too big, and says which', async () => {
        const upload = vi.fn(async () => 'https://x');
        const send = vi.fn(async () => null);
        const wrong = await runMakeFile({ name: 'x', format: 'md' }, { upload, send });
        expect(wrong).toMatchObject({ reason: 'invalid', error: expect.stringContaining('Nothing was sent') });
        const big = await runMakeFile({ name: 'x', format: 'md', content: 'a'.repeat(MAX_MADE_FILE_BYTES + 1) }, { upload, send });
        expect(big).toMatchObject({ reason: 'too_big', error: expect.stringMatching(/too big for a chat file[\s\S]*split it into smaller files[\s\S]*Do not make an app/) });
        expect(upload).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    });

    it('says nothing was sent when the upload fails, throws or has nowhere to go', async () => {
        const send = vi.fn(async () => null);
        for (const upload of [vi.fn(async () => null), vi.fn(async () => { throw new Error('upload 500'); })]) {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            const result = await runMakeFile(file, { upload, send });
            expect(result).toMatchObject({ reason: 'failed', error: expect.stringMatching(/could not be made just now\. Nothing was sent/) });
            warn.mockRestore();
        }
        expect(send).not.toHaveBeenCalled();
    });

    it('passes on why it could not be sent, and never reports a file as made then', async () => {
        const result = await runMakeFile(file, { upload: async () => 'https://x', send: async () => 'The conversation ended before it could be sent.' });
        expect(result).toEqual({ error: 'The conversation ended before it could be sent.', reason: 'not_sent' });
        const thrown = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const boom = await runMakeFile(file, {
            upload: async () => 'https://x',
            send: async () => {
                throw new Error('socket closed');
            },
        });
        thrown.mockRestore();
        expect(boom).toMatchObject({ reason: 'failed' });
    });
});

describe('the words the Brick uses', () => {
    it('the result tells the model to name a file by its type and never to call it a Doc or an app', () => {
        const line = formatMakeFileResult({ success: true, name: 'Calendar notes.xlsx', kind: FILE_WORDS.xlsx, tabs: 6, sizeBytes: 18_000 });
        expect(line).toContain('"Calendar notes.xlsx", a spreadsheet file (.xlsx) with 6 tabs');
        expect(line).toMatch(/a spreadsheet file \(\.xlsx\)/);
        expect(line).toMatch(/a Markdown file \(\.md\)/);
        expect(line).toMatch(/not a Doc, an app or an artifact/);
        expect(line).not.toMatch(/https?:/);
        expect(formatMakeFileResult({ success: true, name: 'n.md', kind: FILE_WORDS.md, sizeBytes: 3 })).toContain('a markdown file (.md)'.replace('markdown', 'Markdown'));
        expect(formatMakeFileResult({ error: 'The file could not be made just now.' })).toBe('make_file: The file could not be made just now.');
    });

    it('never says Excel in a word people read: the kind of file is a "Spreadsheet file (.xlsx)"', () => {
        expect(FILE_WORDS).toEqual({ md: 'Markdown file (.md)', csv: 'CSV file (.csv)', xlsx: 'Spreadsheet file (.xlsx)' });
        const everything = JSON.stringify(makeFileToolDefinition()) + Object.values(FILE_WORDS).join(' ') + BRICK_WORK_RULES;
        expect(everything).not.toMatch(/excel/i);
    });

    it('asks for each paragraph of a Markdown file on one line, never wrapped by hand', () => {
        const content = (makeFileToolDefinition().function.parameters as { properties: { content: { description: string } } }).properties.content;
        expect(content.description).toContain('write each paragraph on one line and never wrap lines by hand'.replace('write', 'Write'));
        expect(content.description).toContain('a list with one item per line, or with two spaces at the end of each line');
    });

    it('the file tool is for files, and says an artifact is not one', () => {
        const tool = makeFileToolDefinition();
        expect(tool.function.name).toBe(MAKE_FILE_TOOL);
        expect(tool.function.description).toMatch(/send, give, save, export or download/);
        expect(tool.function.description).toMatch(/NOT an artifact/);
        expect(tool.function.parameters).toMatchObject({ required: ['name', 'format'], properties: { format: { enum: ['md', 'csv', 'xlsx'] } } });
    });

    it('make_artifact points a request for a file at make_file when it is offered, and keeps making apps', () => {
        const description = (fileWith: boolean) => artifactToolDefinitions({ fileWith }).find((tool) => tool.function.name === 'make_artifact')!.function.description;
        expect(description(true)).toMatch(/It is NOT a file\. When they ask you to send or give them a file, a markdown, a \.md, a CSV, a sheet or a spreadsheet[\s\S]*use make_file instead/);
        expect(description(true)).toMatch(/Only an app, a page, a Doc or a drawing they asked you to build or make is made here/);
        expect(description(true)).toMatch(/whenever someone asks|Use it when someone asks you to build, make, create or design/);
        expect(description(true)).toMatch(/Say plainly what you made: "a mini app", "a page", "a Doc in this chat", "a drawing"/);
        // Not offered: it never points at a tool the bot does not have
        expect(description(false)).not.toContain('make_file');
        expect(description(false)).toMatch(/Use it when someone asks you to build, make, create or design/);
        const kind = (artifactToolDefinitions({}).find((tool) => tool.function.name === 'make_artifact')!.function.parameters as { properties: { kind: { description: string } } }).properties.kind.description;
        expect(kind).toContain('a Doc shown in the chat window (not a file to download)');
    });

    it('a Doc made in the chat is told as a Doc in this chat, never a markdown file', () => {
        const line = formatArtifactResult('make_artifact', { success: true, id: 'a1', title: 'Notes', kind: 'markdown', version: 1 });
        expect(line).toContain('a Doc in this chat (not a file to download)');
        expect(line).not.toMatch(/markdown file/i);
        expect(formatArtifactResult('make_artifact', { success: true, id: 'a2', title: 'Board', kind: 'app', version: 1 })).toContain('It is a mini app in the chat');
        expect(formatArtifactResult('make_artifact', { success: true, id: 'a3', title: 'Pic', kind: 'svg', version: 1 })).toContain('a drawing');
    });

    it("the Brick's rules say a file request gets a file, an app request an app, and to say plainly which", () => {
        expect(BRICK_WORK_RULES).toContain('make a real file and send it. Never answer that with an app, a page or a Doc.');
        expect(BRICK_WORK_RULES).toContain('When they ask you to build, make or design an app, a page or a drawing, make that instead.');
        expect(BRICK_WORK_RULES).toContain('"a Doc in this chat" for a Doc, "a Markdown file (.md) you can download" or "a spreadsheet file (.xlsx) you can download" for a file');
        expect(BRICK_WORK_RULES).toContain('Never call a Doc a markdown file, and never call a file an app.');
        expect(BRICK_WORK_RULES).toContain('too big for one chat file');
        expect(BRICK_WORK_RULES).toContain('nothing was sent');
        // A tool's name is still never said to the person
        expect(BRICK_WORK_RULES).not.toContain('make_file');
    });
});
