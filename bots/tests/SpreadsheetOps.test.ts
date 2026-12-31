import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { runSheetOp } from '../services/filereading/SpreadsheetOps';
import type { SheetOp, SheetOpResult } from '../services/filereading/sheetOpTypes';
import { patched, secondRead, signed, swap, workbook, type Rows } from './helpers/sheets';

/**
 * Copy, split and change by code (#2200 steps 4 and 5): the cells are moved by code, the file that would be sent is opened again
 * and compared with what was wanted, and anything else is refused. All data is made up.
 */

/** A fault planted in the writer: what it is given is changed on its way to the file, which the check must catch. */
const writerFault = vi.hoisted(() => ({ current: null as null | ((book: any) => void) }));
/** A fault planted in the library's reading of the SOURCE (its first read), which the second reader must catch. */
const readerFault = vi.hoisted(() => ({ current: null as null | ((book: any) => void) }));
vi.mock('xlsx', async (importOriginal) => {
    const actual = await importOriginal<typeof import('xlsx')>();
    return {
        ...actual,
        read: (data: any, options: any) => {
            const book = actual.read(data, options);
            readerFault.current?.(book);
            readerFault.current = null;
            return book;
        },
        write: (book: any, options: any) => {
            writerFault.current?.(book);
            return actual.write(book, options);
        },
    };
});

beforeEach(() => {
    writerFault.current = null;
    readerFault.current = null;
});

async function run(bytes: Uint8Array, op: Partial<SheetOp> & { op: string }): Promise<SheetOpResult> {
    const output = await runSheetOp(bytes, { kind: 'spreadsheet', mimeType: '', maxChars: 0, timeLimitMs: 20_000, op: { base: 'Orders', ...op } as SheetOp });
    return output.op as SheetOpResult;
}

function made(result: SheetOpResult) {
    expect(result.status).toBe('ok');
    return result as Extract<SheetOpResult, { status: 'ok' }>;
}
const bytesOf = (file: { base64: string }) => new Uint8Array(Buffer.from(file.base64, 'base64'));
const edit = (changes: Array<{ cell: string; type?: string; value?: string; tab?: string }>, valuesOnly = false) =>
    ({ op: 'edit', valuesOnly, changes: changes.map((change) => ({ type: 'text', ...change })) }) as never;

const HEADER = ['Project ID', 'Item', 'Qty', 'Address'];
const ORDERS: Rows = [
    HEADER,
    ['007', 'Desk', 2, signed(1)],
    ['07', 'Chair', 4, signed(2)],
    ['007', 'مصباح', 1, 'Open the drawing'],
    ['008', 'Shelf', 3, signed(4)],
    [null, null, null, null],
    ['07', 'Rug', 0, ''],
    [null, 'Loose screws', 12, ''],
    HEADER,
];
const ordersBook = (extra?: (sheet: XLSX.WorkSheet) => void) =>
    workbook(
        [
            {
                name: 'Orders',
                rows: ORDERS,
                with: (sheet) => {
                    // A link whose words are not its address
                    sheet.D4.l = { Target: 'https://drawings.example.test/a?v=3#page=2', Tooltip: 'Drawing' };
                    sheet.D2.l = { Target: signed(1) };
                    extra?.(sheet);
                },
            },
            { name: 'Empty', rows: [] },
            { name: 'Secret', rows: [['do not read']], hidden: true },
        ]
    );

/** The mapping the split must give, worked out here from the rows and not by the code under test. */
function independentParts(rows: Rows): Map<string, Rows> {
    const [header, ...data] = rows;
    const parts = new Map<string, Rows>();
    for (const row of data) {
        if (row.every((cell) => cell === null || cell === '') || JSON.stringify(row) === JSON.stringify(header)) continue;
        const key = row[0] === null ? 'no Project ID' : String(row[0]);
        parts.set(key, [...(parts.get(key) ?? []), row]);
    }
    return parts;
}

describe('split by a column', () => {
    it('puts every row in exactly one file under its value, IDs kept as text, links whole, by a mapping computed apart', async () => {
        const result = made(await run(ordersBook(), { op: 'split', column: 'project id' }));
        const expected = independentParts(ORDERS);
        expect(result.files.map((file) => file.name)).toEqual(['Orders - 007.xlsx', 'Orders - 07.xlsx', 'Orders - 008.xlsx', 'Orders - no Project ID.xlsx']);
        for (const file of result.files) {
            const key = file.name.slice('Orders - '.length, -'.xlsx'.length);
            const [tab, ...more] = await secondRead(bytesOf(file));
            expect(more).toEqual([]);
            expect(tab.name).toBe('Orders');
            const rows = [HEADER, ...expected.get(key)!];
            const wanted: Record<string, string> = {};
            rows.forEach((row, r) => row.forEach((cell, c) => cell !== null && (wanted[`${'ABCD'[c]}${r + 1}`] = String(cell))));
            expect(tab.values).toEqual(wanted);
        }
        const [first] = await secondRead(bytesOf(result.files[0]));
        expect(first.links).toEqual({ D2: signed(1), D3: 'https://drawings.example.test/a?v=3#page=2' });
        expect(result.facts).toMatchObject({ column: 'Project ID', rows: 6, blankRows: 1, repeatedHeaders: 1, links: 2, blankPart: { rows: 1, name: 'Orders - no Project ID.xlsx' } });
        expect(result.files[0].tabs).toEqual([{ name: 'Orders', rowsWithData: 3, hyperlinkCells: 2, webAddressTextCells: 1, addressCells: 2 }]);
    });

    it('asks which column when two could be the key, or none was named, and never guesses', async () => {
        const book = workbook([{ name: 'Jobs', rows: [['Project ID', 'Client ID', 'Note'], ['P1', 'C1', 'x']] }]);
        expect(await run(book, { op: 'split' })).toEqual({ status: 'ask', about: 'column', options: ['Project ID', 'Client ID'] });
        expect(await run(book, { op: 'split', column: 'ID' })).toEqual({ status: 'ask', about: 'column', options: ['Project ID', 'Client ID'] });
        expect(made(await run(book, { op: 'split', column: 'client' })).files.map((file) => file.name)).toEqual(['Orders - C1.xlsx']);
    });

    it('asks which tab when more than one has data, and never splits a hidden one', async () => {
        const book = workbook([
            { name: 'A', rows: [['ID'], ['1']] },
            { name: 'B', rows: [['ID'], ['2']] },
            { name: 'H', rows: [['ID'], ['3']], hidden: true },
        ]);
        expect(await run(book, { op: 'split', column: 'ID' })).toEqual({ status: 'ask', about: 'tab', options: ['A', 'B'] });
        expect(await run(book, { op: 'split', column: 'ID', tab: 'H' })).toMatchObject({ status: 'declined', problems: [{ reason: 'hidden_tab', tab: 'H' }] });
    });

    it('finds the column names under a title row, repeats the rows above them, and tells look-alike values apart', async () => {
        const book = workbook([{ name: 'S', rows: [['Made-up report'], [], ['ID', 'What'], ['p-1', 'a'], ['P-1 ', 'b']] }]);
        const result = made(await run(book, { op: 'split', column: 'ID' }));
        expect(result.facts.lookAlikes).toEqual([['p-1', 'P-1 ']]);
        const [part] = await secondRead(bytesOf(result.files[1]));
        expect(part.values).toEqual({ A1: 'Made-up report', A3: 'ID', B3: 'What', A4: 'P-1 ', B4: 'b' });
    });

    it('carries hidden rows, hidden columns, notes, column filter and right-to-left layout with their rows', async () => {
        const book = workbook(
            [
                {
                    name: 'طلبات',
                    rows: [['رقم المشروع', 'البند'], ['أ', 'كرسي'], ['ب', 'طاولة'], ['أ', 'مصباح']],
                    with: (sheet) => {
                        sheet['!rows'] = [undefined as never, undefined as never, undefined as never, { hidden: true }];
                        sheet['!cols'] = [{ wch: 20 }, { wch: 10, hidden: true }];
                        sheet['!autofilter'] = { ref: 'A1:B4' };
                        sheet.B4.c = [{ a: 'me', t: 'check this' }];
                    },
                },
            ],
            { rightToLeft: true }
        );
        const result = made(await run(book, { op: 'split', column: 'رقم المشروع' }));
        const [part] = await secondRead(bytesOf(result.files[0]));
        expect(part.xml).toContain('rightToLeft="1"');
        expect(part.xml).toMatch(/<row r="3" hidden="1"/);
        expect(part.xml).toMatch(/<col min="2" max="2"[^>]*hidden="(1|true)"/);
        expect(part.xml).toContain('<autoFilter ref="A1:B3"');
        const reread = XLSX.read(bytesOf(result.files[0]));
        expect(reread.Sheets['طلبات'].B3.c?.[0].t).toBe('check this');
    });

    it('refuses rows tied together by a merged block, a set of more than 50 files, and an error where the value should be', async () => {
        const merged = workbook([{ name: 'S', rows: [['ID'], ['a'], ['b']], with: (s) => (s['!merges'] = [XLSX.utils.decode_range('A2:A3')]) }]);
        expect(await run(merged, { op: 'split', column: 'ID' })).toMatchObject({ status: 'declined', problems: [{ reason: 'merged_rows' }] });
        const many = workbook([{ name: 'S', rows: [['ID'], ...Array.from({ length: 51 }, (_, i) => [`k${i}`])] }]);
        expect(await run(many, { op: 'split', column: 'ID' })).toMatchObject({ status: 'declined', problems: [{ reason: 'too_many_parts' }] });
        const error = workbook([{ name: 'S', rows: [['ID', 'n'], ['a', 1]], with: (s) => (s.A2 = { t: 'e', v: 42 }) }]);
        expect(await run(error, { op: 'split', column: 'ID' })).toMatchObject({ status: 'declined', problems: [{ reason: 'unclear_key', cell: 'A2' }] });
    });
});

describe('copy', () => {
    it('copies every visible tab in order, keeps the empty one, leaves the hidden one out and never counts it', async () => {
        const result = made(await run(ordersBook(), { op: 'copy' }));
        const tabs = await secondRead(bytesOf(result.files[0]));
        expect(tabs.map((tab) => [tab.name, tab.state])).toEqual([['Orders', 'visible'], ['Empty', 'visible']]);
        expect(result.facts.hiddenTabsLeftOut).toBe(1);
        expect(result.files[0].tabs.map((tab) => tab.name)).toEqual(['Orders', 'Empty']);
        const reread = XLSX.read(bytesOf(result.files[0]));
        expect(reread.Sheets.Orders.A2).toMatchObject({ t: 's', v: '007' });
        expect(reread.Sheets.Orders.D6).toBeUndefined();
    });

    it('copies the tabs asked for in the source order; a wrong or hidden name is refused with the names that exist', async () => {
        const book = workbook([{ name: 'One', rows: [['1']] }, { name: 'Two', rows: [['2']] }]);
        expect((await secondRead(bytesOf(made(await run(book, { op: 'copy', tabs: ['two', 'One'] })).files[0]))).map((tab) => tab.name)).toEqual(['One', 'Two']);
        expect(await run(book, { op: 'copy', tabs: ['Three'] })).toMatchObject({ status: 'declined', problems: [{ reason: 'no_such_tab', tab: 'Three' }], tabs: ['One', 'Two'] });
        expect(await run(ordersBook(), { op: 'copy', tabs: ['Secret'] })).toMatchObject({ status: 'declined', problems: [{ reason: 'hidden_tab' }] });
    });

    it('keeps both date systems and number formats, so a date stays the same date', async () => {
        for (const date1904 of [false, true]) {
            const book = workbook([{ name: 'D', rows: [[45000, 0.25]], with: (s) => ((s.A1.z = 'yyyy-mm-dd'), (s.B1.z = '0.00%')) }], { date1904 });
            const source = XLSX.read(book, { cellNF: true });
            const reread = XLSX.read(bytesOf(made(await run(book, { op: 'copy' })).files[0]), { cellNF: true });
            expect(reread.Sheets.D.A1.w).toBe(source.Sheets.D.A1.w);
            expect(reread.Sheets.D.B1.w).toBe('25.00%');
            expect((reread as any).Workbook.WBProps.date1904).toBe(date1904);
        }
    });

    it('writes a formula as its saved value and says so; a link formula with its address becomes a link', async () => {
        const book = workbook([
            {
                name: 'F',
                rows: [[1, 2]],
                with: (s) => {
                    s.C1 = { t: 'n', v: 3, f: 'A1+B1' };
                    s.D1 = { t: 's', v: 'Open', f: 'HYPERLINK("https://a.example.test/x?y=1","Open")' };
                    s['!ref'] = 'A1:D1';
                },
            },
        ]);
        const result = made(await run(book, { op: 'copy' }));
        const [tab] = await secondRead(bytesOf(result.files[0]));
        expect(tab.xml).not.toContain('<f>');
        expect(tab.values.C1).toBe('3');
        expect(tab.links).toEqual({ D1: 'https://a.example.test/x?y=1' });
        expect(result.facts).toMatchObject({ savedFormulas: 2, links: 1 });
    });

    it('never shows a formula with no saved value as blank or 0: it refuses that tab, names the cell, and offers the others', async () => {
        const book = workbook([{ name: 'Good', rows: [['a']] }, { name: 'Sums', rows: [[1]], with: (s) => ((s.B1 = { t: 'n', f: 'A1*2' } as never), (s['!ref'] = 'A1:B1')) }]);
        expect(await run(book, { op: 'copy' })).toEqual({ status: 'declined', problems: [{ reason: 'formula_without_value', tab: 'Sums', cell: 'B1' }], otherTabs: ['Good'] });
        const computed = workbook([{ name: 'L', rows: [['u']], with: (s) => ((s.B1 = { t: 's', v: 'go', f: 'HYPERLINK(A1&"x","go")' }), (s['!ref'] = 'A1:B1')) }]);
        expect(await run(computed, { op: 'copy' })).toMatchObject({ status: 'declined', problems: [{ reason: 'link_formula', cell: 'B1' }] });
    });

    it('says what a copy does not keep: colours, dropdowns, frozen rows and named ranges', async () => {
        const styled = await styledBook();
        const result = made(await run(styled, { op: 'copy' }));
        expect([...result.facts.notCarried].sort()).toEqual(['colours', 'dropdowns', 'frozenRows', 'namedRanges']);
    });

    it('refuses a copy when the library reads a cell or a link differently from the file itself', async () => {
        const faults: Array<(sheet: any) => void> = [(s) => delete s.B2, (s) => (s.B2.v = 'Desk '), (s) => delete s.D2.l, (s) => (s.D4.l.Target = 'https://drawings.example.test/a')];
        for (const fault of faults) {
            readerFault.current = (book) => fault(book.Sheets.Orders);
            expect(await run(ordersBook(), { op: 'copy' })).toMatchObject({ status: 'declined', problems: [{ reason: 'unreliable_read' }] });
            readerFault.current = (book) => fault(book.Sheets.Orders);
            expect(await run(ordersBook(), edit([{ tab: 'Orders', cell: 'B3', value: 'Stool' }]))).toMatchObject({ status: 'declined', problems: [{ reason: 'unreliable_read' }] });
        }
    });

    it('keeps a link that sits on an empty cell', async () => {
        const book = await patched(workbook([{ name: 'S', rows: [['a']] }]), (parts) =>
            swap(parts, 'xl/worksheets/sheet1.xml', '</sheetData>', '</sheetData><hyperlinks><hyperlink ref="C9" location="S!A1"/></hyperlinks>')
        );
        const result = made(await run(book, { op: 'copy' }));
        expect(XLSX.read(bytesOf(result.files[0]), { type: 'array', sheetStubs: true }).Sheets.S.C9?.l?.Target).toBe('#S!A1');
    });

    it('refuses the old format and a file that is not a workbook', async () => {
        const old = new Uint8Array(XLSX.write(XLSX.read(workbook([{ name: 'S', rows: [['a']] }])), { type: 'buffer', bookType: 'biff8' }) as Buffer);
        expect(await run(old, { op: 'copy' })).toMatchObject({ status: 'declined', problems: [{ reason: 'old_format' }] });
        await expect(run(new Uint8Array(Buffer.from('not a workbook')), { op: 'copy' })).rejects.toThrow(/not a workbook/);
    });
});

describe('what office apps write on their own', () => {
    const sheet = 'xl/worksheets/sheet1.xml';
    const LO_HEADERS = '<headerFooter><oddHeader>&amp;C&amp;&quot;Times New Roman,Regular&quot;&amp;12&amp;A</oddHeader><oddFooter>&amp;C&amp;&quot;Times New Roman,Regular&quot;&amp;12Page &amp;P</oddFooter></headerFooter>';

    it('takes a file LibreOffice saved (made-up data) as it is: a change and a copy lose nothing, and margins stay', async () => {
        const saved = new Uint8Array(readFileSync(join(__dirname, 'fixtures/spreadsheets/libreoffice-from-csv.xlsx')));
        const changed = made(await run(saved, edit([{ cell: 'B2', value: 'Sofa' }])));
        const copied = made(await run(saved, { op: 'copy' }));
        const split = made(await run(saved, { op: 'split', column: 'Project ID' }));
        expect([copied.facts.notCarried, split.facts.notCarried]).toEqual([[], []]);
        for (const file of [changed.files[0], copied.files[0], split.files[0]]) {
            const [tab] = await secondRead(bytesOf(file));
            expect(tab.xml).toContain('<pageMargins left="0.7875"');
        }
    });

    it('does not count empty protection, default print settings, "locked" cells, or an empty properties part', async () => {
        const book = await patched(workbook([{ name: 'S', rows: [['a']] }]), (parts) => {
            swap(parts, 'xl/workbook.xml', '<sheets>', '<workbookProtection/><sheets>');
            swap(parts, sheet, '</worksheet>', '<printOptions headings="false" gridLines="false"/><pageSetup paperSize="9" scale="100" fitToWidth="1" fitToHeight="1" orientation="portrait"/><headerFooter><oddHeader></oddHeader></headerFooter><rowBreaks count="0"/></worksheet>');
            swap(parts, 'xl/styles.xml', /<cellXfs count="\d+"><xf ([^>]*?)\/>/, '<cellXfs count="1"><xf $1><alignment horizontal="general" vertical="bottom" wrapText="false" shrinkToFit="false"/><protection locked="true" hidden="false"/></xf>');
            parts.set('docProps/custom.xml', '<Properties></Properties>');
            parts.set('xl/printerSettings/printerSettings1.bin', 'x');
        });
        const result = made(await run(book, edit([{ cell: 'A1', value: 'b' }])));
        expect(result.facts.notCarried).toEqual([]);
        const converted = await patched(workbook([{ name: 'S', rows: [['a']] }]), (parts) => swap(parts, sheet, '</worksheet>', `${LO_HEADERS}</worksheet>`));
        expect((await run(converted, edit([{ cell: 'A1', value: 'b' }]))).status).toBe('ok');
    });

    it('does not count a drawing with nothing drawn in it, and does count one with something', async () => {
        const drawing = (inside: string) => async () =>
            patched(workbook([{ name: 'S', rows: [['a']] }]), (parts) => {
                parts.set('xl/drawings/drawing1.xml', `<xdr:wsDr xmlns:xdr="x">${inside}</xdr:wsDr>`);
                parts.set('xl/worksheets/_rels/sheet1.xml.rels', '<Relationships><Relationship Id="rId9" Type="http://x/drawing" Target="../drawings/drawing1.xml"/></Relationships>');
                swap(parts, sheet, '</worksheet>', '<drawing r:id="rId9"/></worksheet>');
            });
        expect((await run(await drawing('')(), edit([{ cell: 'A1', value: 'b' }]))).status).toBe('ok');
        expect(await run(await drawing('<xdr:twoCellAnchor/>')(), edit([{ cell: 'A1', value: 'b' }]))).toMatchObject({ status: 'unsafe', losses: ['pictures'] });
    });

    it('still counts each of them once a person has set something', async () => {
        const cases: Array<[string, string, (parts: Map<string, string>) => void]> = [
            ['protection', 'a locked workbook', (parts) => swap(parts, 'xl/workbook.xml', '<sheets>', '<workbookProtection lockStructure="1"/><sheets>')],
            ['printSettings', 'their own header', (parts) => swap(parts, sheet, '</worksheet>', '<headerFooter><oddHeader>Draft</oddHeader></headerFooter></worksheet>')],
            ['printSettings', 'gridlines printed', (parts) => swap(parts, sheet, '</worksheet>', '<printOptions gridLines="1"/></worksheet>')],
            ['printSettings', 'fit to page', (parts) => swap(parts, sheet, /<worksheet([^>]*)>/, '<worksheet$1><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>')],
            ['formatting', 'an unlocked cell', (parts) => swap(parts, 'xl/styles.xml', /<cellXfs[\s\S]*<\/cellXfs>/, '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><protection locked="0"/></xf></cellXfs>')],
            ['otherSettings', 'a custom property', (parts) => parts.set('docProps/custom.xml', '<Properties><property name="Team"/></Properties>')],
        ];
        for (const [loss, what, patch] of cases) {
            const book = await patched(workbook([{ name: 'S', rows: [['a']] }]), (parts) => {
                // The one cell uses the first style, whatever the library numbered it
                parts.set(sheet, parts.get(sheet)!.replace(/ s="\d+"/g, ''));
                patch(parts);
            });
            expect(await run(book, edit([{ cell: 'A1', value: 'b' }])), what).toEqual({ status: 'unsafe', losses: [loss], valuesCopyPossible: true });
        }
    });
});

/** A workbook as a spreadsheet app leaves it: a filled header, a dropdown, a frozen row and a named range. */
async function styledBook(): Promise<Uint8Array> {
    return patched(workbook([{ name: 'Orders', rows: [['Item', 'State'], ['Desk', 'open']] }]), (parts) => {
        swap(parts, 'xl/styles.xml', /<fills count="\d+">/, '$&<fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill>');
        swap(parts, 'xl/styles.xml', /<cellXfs count="\d+">(<xf [^>]*\/>)/, '$&<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>');
        // (the library numbers cell styles from a table that earlier reads add to, so the fixture sets them itself)
        parts.set('xl/worksheets/sheet1.xml', parts.get('xl/worksheets/sheet1.xml')!.replace(/ s="\d+"/g, ''));
        swap(parts, 'xl/worksheets/sheet1.xml', '<c r="A1"', '<c r="A1" s="1"');
        swap(parts, 'xl/worksheets/sheet1.xml', /<sheetView ([^>]*?)\/>/, '<sheetView $1><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView>');
        swap(parts, 'xl/worksheets/sheet1.xml', '</sheetData>', '</sheetData><dataValidations count="1"><dataValidation type="list" sqref="B2"><formula1>"open,done"</formula1></dataValidation></dataValidations>');
        swap(parts, 'xl/workbook.xml', '</sheets>', '</sheets><definedNames><definedName name="Items">Orders!$A$2:$A$9</definedName></definedNames>');
    });
}

describe('change cells in a copy', () => {
    it('changes exactly the listed cells; every other cell, link, tab and tab order stays, and the source bytes are untouched', async () => {
        const source = ordersBook();
        const before = Buffer.from(source).toString('base64');
        const result = made(await run(source, edit([{ tab: 'Orders', cell: 'B2', value: 'Standing desk' }, { tab: 'Orders', cell: '$C$3', type: 'number', value: '9' }])));
        expect(Buffer.from(source).toString('base64')).toBe(before);
        const [old, now] = [await secondRead(source), await secondRead(bytesOf(result.files[0]))];
        expect(now.map((tab) => [tab.name, tab.state])).toEqual(old.map((tab) => [tab.name, tab.state]));
        expect(now[0].values).toEqual({ ...old[0].values, B2: 'Standing desk', C3: '9' });
        expect(now[0].links).toEqual(old[0].links);
        expect(now[2].values).toEqual(old[2].values);
        expect(result.files[0].name).toBe('Orders (2).xlsx');
        expect(result.facts.changed).toEqual([{ tab: 'Orders', cell: 'B2' }, { tab: 'Orders', cell: 'C3' }]);
        expect(result.files[0].tabs.map((tab) => tab.name)).toEqual(['Orders', 'Empty']);
    });

    it('changes a cell far past the 200-row preview', async () => {
        const book = workbook([{ name: 'Long', rows: Array.from({ length: 900 }, (_, i) => [i]) }]);
        const result = made(await run(book, edit([{ cell: 'A877', type: 'number', value: '-1' }])));
        const [tab] = await secondRead(bytesOf(result.files[0]));
        expect(tab.values.A877).toBe('-1');
        expect(Object.values(tab.values).filter((value) => value === '-1')).toHaveLength(1);
    });

    it('tells clearing, an empty text and leaving alone apart, and reports cells that already held the value', async () => {
        const book = workbook([{ name: 'S', rows: [['a', 'b', 'c', 5]] }]);
        const result = made(await run(book, edit([{ cell: 'A1', type: 'clear' }, { cell: 'B1', value: '' }, { cell: 'D1', type: 'number', value: '5' }])));
        const [tab] = await secondRead(bytesOf(result.files[0]));
        expect(tab.values).toEqual({ B1: '', C1: 'c', D1: '5' });
        expect(result.facts.already).toEqual([{ tab: 'S', cell: 'D1' }]);
        expect(await run(book, edit([{ cell: 'C1', value: 'c' }]))).toEqual({ status: 'unchanged', already: [{ tab: 'S', cell: 'C1' }] });
    });

    it('never writes a formula: text that looks like one stays text', async () => {
        const result = made(await run(workbook([{ name: 'S', rows: [['a']] }]), edit([{ cell: 'A1', value: '=1+1' }])));
        const [tab] = await secondRead(bytesOf(result.files[0]));
        expect(tab.xml).not.toContain('<f>');
        expect(tab.values.A1).toBe('=1+1');
    });

    it('keeps a link under other words, moves a link that showed its own address, and drops it when the address goes', async () => {
        const book = workbook([{ name: 'S', rows: [[signed(1), 'Open', signed(3)]], with: (s) => ((s.A1.l = { Target: signed(1) }), (s.B1.l = { Target: signed(2) }), (s.C1.l = { Target: signed(3) })) }]);
        const result = made(await run(book, edit([{ cell: 'A1', value: signed(9) }, { cell: 'B1', value: 'Closed' }, { cell: 'C1', value: 'gone' }])));
        const [tab] = await secondRead(bytesOf(result.files[0]));
        expect(tab.links).toEqual({ A1: signed(9), B1: signed(2) });
        expect(result.facts).toMatchObject({ linksKept: ['B1'], linksRemoved: ['C1'] });
    });

    it('writes a date as a date, keeping how the cell showed dates', async () => {
        const book = workbook([{ name: 'S', rows: [['a', 45000, 'b']], with: (s) => (s['B1'] = { t: 'n', v: 45000, z: 'dd/mm/yyyy' }) }]);
        const result = made(await run(book, edit([{ cell: 'A1', type: 'date', value: '2026-03-09' }, { cell: 'B1', type: 'date', value: '2026-03-10' }, { cell: 'C1', type: 'date', value: '2026-03-09 14:30' }])));
        const sheet = XLSX.read(bytesOf(result.files[0]), { type: 'array', cellNF: true }).Sheets.S;
        expect([sheet.A1.t, sheet.A1.v, sheet.A1.z]).toEqual(['n', 46090, 'yyyy-mm-dd']);
        expect([sheet.B1.v, sheet.B1.z]).toEqual([46091, 'dd/mm/yyyy']);
        expect(sheet.C1.v).toBeCloseTo(46090 + 14.5 / 24, 8);
    });

    it('refuses a number that would not be kept as written, and a date that is no date', async () => {
        const book = workbook([{ name: 'S', rows: [['a', 'b']] }]);
        for (const [type, value, reason] of [
            ['number', '00456', 'number_would_change'],
            ['number', '1234567890123456789', 'number_would_change'],
            ['number', '0x1F', 'number_would_change'],
            ['number', '+96551234567', 'number_would_change'],
            ['number', '1e-400', 'number_would_change'],
            ['date', '0026-03-09', 'bad_value'],
            ['date', '2026-02-30', 'bad_value'],
            ['date', 'next Friday', 'bad_value'],
        ] as const) {
            const result = await run(book, edit([{ cell: 'A1', type, value }]));
            expect(result, value).toMatchObject({ status: 'declined', problems: [{ reason }] });
        }
        for (const value of ['0', '0.50', '-1', '1000000000000000000', '3.14', '1e3', '33.333333333333336', '0.30000000000000004', '0.000']) expect((await run(book, edit([{ cell: 'A1', type: 'number', value }]))).status, value).toBe('ok');
    });

    it('edits a file whose linked title lies over empty cells, keeping the link on each', async () => {
        const made_ = workbook([{ name: 'S', rows: [['Title'], ['Desk', 2]], with: (s) => (s.A1.l = { Target: 'https://a.example.test/' }) }]);
        const book = await patched(made_, (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /(<hyperlink[^>]*ref=")A1(")/, '$1A1:C1$2'));
        const result = made(await run(book, edit([{ cell: 'B2', type: 'number', value: '3' }])));
        const sheet = XLSX.read(bytesOf(result.files[0]), { type: 'array', sheetStubs: true }).Sheets.S;
        expect(['A1', 'B1', 'C1'].map((ref) => sheet[ref]?.l?.Target)).toEqual(Array(3).fill('https://a.example.test/'));
        expect([sheet.B1.v, sheet.B2.v]).toEqual(['', 3]);
        // One link over the title is one cell with a web address, on a copy as on the edit
        expect(result.files[0].tabs[0].addressCells).toBe(1);
        const copied = made(await run(book, { op: 'copy' }));
        expect(copied.files[0].tabs[0].addressCells).toBe(1);
        expect([result.facts.links, copied.facts.links]).toEqual([1, 1]);
        for (const tab of [result.files[0].tabs[0], copied.files[0].tabs[0]]) expect(tab).toMatchObject({ rowsWithData: 2, hyperlinkCells: 1 });
    });

    it('leaves an empty cell with its own number format as it is under a link', async () => {
        const made_ = workbook([{ name: 'S', rows: [['Title', ''], ['Desk', 2]], with: (s) => { s.A1.l = { Target: 'https://a.example.test/' }; s.B1 = { t: 'z', z: '0.00' }; } }]);
        const book = await patched(made_, (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /(<hyperlink[^>]*ref=")A1(")/, '$1A1:B1$2'));
        const result = made(await run(book, edit([{ cell: 'B2', type: 'number', value: '3' }])));
        const sheet = XLSX.read(bytesOf(result.files[0]), { type: 'array', sheetStubs: true }).Sheets.S;
        expect([sheet.B1.t, sheet.B1.l?.Target]).toEqual(['z', 'https://a.example.test/']);
        expect(made(await run(book, { op: 'copy' })).files[0].tabs[0]).toMatchObject({ addressCells: 1, hyperlinkCells: 1 });
    });

    it('copies a linked formula whose saved result shows nothing', async () => {
        const made_ = workbook([{ name: 'S', rows: [['a', '']], with: (s) => (s.B1 = { t: 's', v: '', f: 'IF(A1="","",A1)', l: { Target: 'https://a.example.test/' } }) }]);
        const book = await patched(made_, (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /<c r="B1"[^>]*?(\/>|>.*?<\/c>)/, '<c r="B1" t="str"><f>IF(A1="","",A1)</f><v></v></c>'));
        for (const op of [{ op: 'copy' } as const, edit([{ cell: 'A1', type: 'text', value: 'b' }], true)]) expect(await run(book, op)).toMatchObject({ status: 'ok' });
    });

    it('counts two separate links to one address on empty cells as two', async () => {
        const link = { Target: 'https://a.example.test/' };
        const book = workbook([{ name: 'S', rows: [['a']], with: (s) => { s.A3 = { t: 's', v: '', l: link }; s.C5 = { t: 's', v: '', l: link }; s['!ref'] = 'A1:C5'; } }]);
        expect(made(await run(book, { op: 'copy' })).files[0].tabs[0]).toMatchObject({ addressCells: 2, hyperlinkCells: 2, rowsWithData: 3 });
    });

    it('makes all the changes or none: a duplicate, a wrong tab, an address that is none, or a bad value refuses the lot', async () => {
        const book = workbook([{ name: 'S', rows: [['a', 'b']], with: (s) => (s['!merges'] = [XLSX.utils.decode_range('A2:B2')]) }]);
        for (const [change, reason] of [
            [{ cell: 'a1' }, 'duplicate_cell'],
            [{ cell: 'B1', tab: 'Nope' }, 'no_such_tab'],
            [{ cell: 'XFE1' }, 'bad_cell'],
            [{ cell: 'B1', type: 'number', value: 'many' }, 'bad_value'],
            [{ cell: 'B2' }, 'merged_cell'],
        ] as const) {
            const result = await run(book, edit([{ cell: 'A1', value: 'z' }, { value: 'y', ...change }]));
            expect(result, reason).toMatchObject({ status: 'declined', problems: [{ reason }] });
        }
    });

    it('takes a "$" only before the column or the row, and refuses the lot for one anywhere else', async () => {
        const book = workbook([{ name: 'S', rows: [['a', 'b']] }]);
        for (const cell of ['A1$2', 'A$$12', 'A12$', '$$A1', 'ß1', 'ı1']) {
            const result = await run(book, edit([{ cell: 'B1', value: 'y' }, { cell, type: 'clear' }]));
            expect(result, cell).toMatchObject({ status: 'declined', problems: [{ reason: 'bad_cell', cell }] });
        }
        const sheet = XLSX.read(bytesOf(made(await run(book, edit([{ cell: ' $b$1 ', value: 'y' }]))).files[0]), { type: 'array' }).Sheets.S;
        expect(sheet.B1.v).toBe('y');
    });

    it('refuses every feature a rewrite would lose BEFORE anything is written, and offers a values-only copy', async () => {
        const plain = () => workbook([{ name: 'Orders', rows: [['Item', 'n'], ['Desk', 2]] }]);
        const sheet = 'xl/worksheets/sheet1.xml';
        const cases: Array<[string, (parts: Map<string, string>) => void]> = [
            ['formulas', (parts) => swap(parts, sheet, /<c r="B2"([^>]*)>/, '<c r="B2"$1><f>1+1</f>')],
            ['conditionalColours', (parts) => swap(parts, sheet, '</sheetData>', '</sheetData><conditionalFormatting sqref="B2"><cfRule type="cellIs" operator="equal" priority="1"><formula>2</formula></cfRule></conditionalFormatting>')],
            ['charts', (parts) => parts.set('xl/charts/chart1.xml', '<c:chartSpace/>')],
            ['pictures', (parts) => parts.set('xl/media/image1.png', 'x')],
            ['macros', (parts) => parts.set('xl/vbaProject.bin', 'x')],
            ['outsideLinks', (parts) => parts.set('xl/externalLinks/externalLink1.xml', '<externalLink/>')],
            ['pivotTables', (parts) => parts.set('xl/pivotTables/pivotTable1.xml', '<pivotTableDefinition/>')],
            ['tableStyles', (parts) => parts.set('xl/tables/table1.xml', '<table/>')],
            ['protection', (parts) => swap(parts, sheet, '</sheetData>', '</sheetData><sheetProtection sheet="1"/>')],
            ['printSettings', (parts) => swap(parts, sheet, '</worksheet>', '<pageSetup orientation="landscape"/></worksheet>')],
            ['otherSettings', (parts) => parts.set('customXml/item1.xml', '<a/>')],
            ['otherSettings', (parts) => swap(parts, sheet, '</worksheet>', '<extLst><ext uri="x"/></extLst></worksheet>')],
        ];
        for (const [loss, patch] of cases) {
            const book = await patched(plain(), patch);
            let written = 0;
            writerFault.current = () => (written += 1);
            const result = await run(book, edit([{ cell: 'A2', value: 'Table' }]));
            writerFault.current = null;
            expect(result, loss).toEqual({ status: 'unsafe', losses: [loss], valuesCopyPossible: true });
            expect(written, loss).toBe(0);
        }
        const styled = await run(await styledBook(), edit([{ cell: 'A2', value: 'Table' }]));
        expect(styled).toMatchObject({ status: 'unsafe' });
        expect([...(styled as { losses: string[] }).losses].sort()).toEqual(['colours', 'dropdowns', 'frozenRows', 'namedRanges']);
    });

    it('offers no values-only copy when a formula has no saved value, and makes one with the change when asked', async () => {
        const noValue = workbook([{ name: 'S', rows: [[1]], with: (s) => ((s.B1 = { t: 'n', f: 'A1*2' } as never), (s['!ref'] = 'A1:B1')) }]);
        expect(await run(noValue, edit([{ cell: 'A1', type: 'number', value: '2' }]))).toMatchObject({ status: 'unsafe', valuesCopyPossible: false });
        const result = made(await run(await styledBook(), edit([{ cell: 'A2', value: 'Table' }], true)));
        const [tab] = await secondRead(bytesOf(result.files[0]));
        expect(tab.values).toEqual({ A1: 'Item', B1: 'State', A2: 'Table', B2: 'open' });
        expect(tab.xml).not.toContain('dataValidation');
        expect(result.facts.notCarried).toContain('dropdowns');
    });
});

describe('the check of the made file', () => {
    /** Each planted fault stands for one way a copy can be wrong. None of them may ever give a file. */
    const faults: Array<[string, (sheet: any, book: any) => void]> = [
        ['a changed value', (s) => (s.B2.v = 'Desk.')],
        ['two swapped IDs, the row count the same', (s) => ([s.A2.v, s.A5.v] = [s.A5.v, s.A2.v])],
        ['an ID turned into a number', (s) => (s.A2 = { t: 'n', v: 7 })],
        ['a shortened link', (s) => (s.D2.l = { Target: signed(1).split('?')[0] })],
        ['a lost fragment', (s) => (s.D4.l = { ...s.D4.l, Target: 'https://drawings.example.test/a?v=3' })],
        ['a lost link', (s) => delete s.D2.l],
        ['a dropped cell', (s) => delete s.C5],
        ['an added cell', (s) => ((s.E2 = { t: 's', v: 'exact' }), (s['!ref'] = 'A1:E9'))],
        ['a changed number format', (s) => (s.C2.z = '0.00')],
        ['a lost hidden row', (s) => (s['!rows'] = [])],
        ['a renamed tab', (_, book) => (book.SheetNames[0] = 'Order')],
    ];
    const source = () => ordersBook((s) => (s['!rows'] = [undefined as never, undefined as never, { hidden: true }]));

    for (const [what, fault] of faults) {
        it(`refuses ${what}, in a copy and in a change`, async () => {
            const bytes = source();
            const planted = (book: any) => {
                const name = book.SheetNames[0];
                const sheet = book.Sheets[name];
                fault(sheet, book);
                if (book.SheetNames[0] !== name) {
                    book.Sheets[book.SheetNames[0]] = sheet;
                    delete book.Sheets[name];
                }
            };
            writerFault.current = planted;
            expect(await run(bytes, { op: 'copy' })).toMatchObject({ status: 'declined', problems: [{ reason: 'mismatch' }] });
            writerFault.current = planted;
            expect(await run(bytes, edit([{ tab: 'Orders', cell: 'B3', value: 'Stool' }]))).toMatchObject({ status: 'declined', problems: [{ reason: 'mismatch' }] });
        });
    }

    it('refuses a right-to-left sheet that came out left-to-right', async () => {
        const book = workbook([{ name: 'S', rows: [['a']] }], { rightToLeft: true });
        expect((await run(book, { op: 'copy' })).status).toBe('ok');
        writerFault.current = (made) => delete made.Workbook.Views;
        expect(await run(book, { op: 'copy' })).toMatchObject({ status: 'declined', problems: [{ reason: 'mismatch' }] });
    });

    it('names the tab that did not check out and offers the others, never for a change', async () => {
        const fault = (book: any) => (book.Sheets.Orders.B2.v = 'Desk.');
        const source = ordersBook();
        writerFault.current = fault;
        expect(await run(source, { op: 'copy' })).toEqual({ status: 'declined', problems: [{ reason: 'mismatch', tab: 'Orders' }], otherTabs: ['Empty'] });
        writerFault.current = fault;
        expect(await run(source, edit([{ tab: 'Orders', cell: 'B3', value: 'Stool' }], true))).toMatchObject({ status: 'declined', otherTabs: [] });
    });

    it('sends no part of a split when one part is wrong', async () => {
        let written = 0;
        writerFault.current = (book) => {
            if ((written += 1) === 3) delete book.Sheets[book.SheetNames[0]].B2;
        };
        expect(await run(ordersBook(), { op: 'split', column: 'Project ID' })).toEqual({ status: 'declined', problems: [{ reason: 'mismatch', tab: 'Orders' }], otherTabs: [] });
    });
});
