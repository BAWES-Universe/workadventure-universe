import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import * as words from '../ai/SpreadsheetWords';
import { runSheetCheck } from '../services/filereading/SpreadsheetChecks';
import { runSheetOp } from '../services/filereading/SpreadsheetOps';
import type { SheetCheckOp, SheetCheckResult, SheetComparison, SheetOp } from '../services/filereading/sheetOpTypes';
import { patched, signed, swap, workbook, type Rows } from './helpers/sheets';

/**
 * Check by code (#2200 step 3): what is counted, what is found different, and that nothing is ever called a match unless every
 * part of what was named was compared and nothing differed. All data is made up.
 */

/** A fault planted in the library's reading of a file, which the second reader of its parts must catch. */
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
    };
});

beforeEach(() => {
    readerFault.current = null;
});

/** Runs a check as the parser process does: the source, when there is one, follows the file in one run of bytes. */
async function check(op: SheetCheckOp, file: Uint8Array, source?: Uint8Array): Promise<SheetCheckResult> {
    const bytes = source ? new Uint8Array(Buffer.concat([file, source])) : file;
    const output = await runSheetCheck(bytes, { kind: 'spreadsheet', mimeType: '', maxChars: 0, timeLimitMs: 20_000, check: { ...op, ...(source ? { secondAt: file.byteLength } : {}) } });
    return output.check as SheetCheckResult;
}

async function counts(file: Uint8Array, of?: 'links' | 'rows', tab?: string) {
    const result = await check(tab ? { tab } : {}, file);
    expect(result.status).toBe('counted');
    const counted = result as Extract<SheetCheckResult, { status: 'counted' }>;
    return { result: counted, say: words.counted(counted, of) };
}

const NAMES = { file: 'Copy.xlsx', source: 'Orders.xlsx' };
async function against(file: Uint8Array, source: Uint8Array, op: Partial<SheetCheckOp> = {}) {
    const result = await check({ ...op, against: { otherFile: true, ...op.against } }, file, source);
    expect(result.status).toBe('compared');
    const compared = result as SheetComparison;
    return { result: compared, say: words.compared(compared, NAMES) };
}

/** A comparison that found something, or could not look, must never read as a match. */
function notAMatch(result: SheetComparison, say: words.Line) {
    expect(result.verdict).not.toBe('matched');
    expect(say.en).not.toMatch(/All values|has the same|identical|Everything else matches/);
    expect(say.ar).not.toMatch(/متطابقة|متطابقان|وكل ما عدا ذلك/);
}

const HEADER = ['Project ID', 'Item', 'Qty', 'Link'];
const ORDERS: Rows = [HEADER, ['007', 'Desk', 2, signed(1)], ['008', 'Chair', 4, signed(2)], ['009', 'مصباح', 1, 'Open the drawing']];
/** The orders, with `change` run on the sheet. D2 is a link showing its own address, D4 a link under other words. */
const orders = (change?: (sheet: XLSX.WorkSheet) => void, rows: Rows = ORDERS, name = 'Orders') =>
    workbook([
        {
            name,
            rows,
            with: (sheet) => {
                sheet.D2.l = { Target: signed(1) };
                if (sheet.D4) sheet.D4.l = { Target: 'https://drawings.example.test/a?v=3#page=2' };
                change?.(sheet);
            },
        },
    ]);

describe('counting', () => {
    it('says the agreed sentence for how many links are in it', async () => {
        const rows: Rows = [['Link'], ...Array.from({ length: 54 }, (_, i) => [signed(i + 1)])];
        const file = workbook([{ name: 'Orders', rows, with: (s) => Array.from({ length: 38 }, (_, i) => (s[`A${i + 2}`].l = { Target: signed(i + 1) })) }]);
        const { say } = await counts(file, 'links');
        expect(say.en).toBe('Orders has 54 cells with web addresses. 38 of them are clickable.');
        expect(say.ar).toContain('54 خلية فيها عناوين ويب');
        expect(say.ar).toContain('38 منها قابلة للنقر');
    });

    it('counts a cell once, a link under other words as a web address, and a link formula as clickable', async () => {
        const file = orders((s) => (s.B2 = { t: 's', v: 'open', f: 'HYPERLINK("https://shop.example.test/x","open")' }));
        const { result, say } = await counts(file);
        // D2 (typed and linked), D3 (typed only), D4 (linked under words), B2 (by formula)
        expect(result.tabs[0]).toMatchObject({ rows: 4, addressCells: 4, clickable: 3, destinations: 4 });
        expect(say.en).toBe('Orders has 4 rows with data, headings included. Orders has 4 cells with web addresses. 3 of them are clickable.');
    });

    it('says how many different addresses there are when some repeat, and nothing clickable for mail or places in the file', async () => {
        const file = workbook([
            {
                name: 'S',
                rows: [[signed(1)], [signed(1)], ['write to us'], ['go there']],
                with: (s) => {
                    s.A3.l = { Target: 'mailto:sample@example.test' };
                    s.A4.l = { Target: '#S!A1' };
                },
            },
        ]);
        expect((await counts(file, 'links')).say.en).toBe('S has 2 cells with web addresses. None of them is clickable. They hold 1 different address.');
    });

    it('lists the tabs, says an empty one is empty, and never looks into a hidden one', async () => {
        const file = workbook([
            { name: 'Orders', rows: ORDERS },
            { name: 'Notes', rows: [] },
            { name: 'Secret', rows: [[signed(9)]], hidden: true },
        ]);
        const { say } = await counts(file);
        expect(say.en).toBe(
            'It has 2 tabs: Orders and Notes. Orders has 4 rows with data, headings included. Orders has 2 cells with web addresses. None of them is clickable. ' +
                'Notes is empty. I didn’t check 1 hidden tab.'
        );
        expect((await counts(file, 'rows', 'Notes')).say.en).toBe('Notes is empty.');
        expect(await check({ tab: 'Secret' }, file)).toMatchObject({ status: 'declined', problems: [{ reason: 'hidden_tab' }] });
        expect(await check({ tab: 'Q3' }, file)).toMatchObject({ status: 'declined', problems: [{ reason: 'no_such_tab' }], tabs: ['Orders', 'Notes'] });
    });

    it('says "at least" and names the cells when a formula has no saved value', async () => {
        const file = await patched(orders(), (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /<c r="B3"[^>]*>.*?<\/c>/, '<c r="B3"><f>A3&amp;A4</f></c>'));
        const { say } = await counts(file, 'links');
        expect(say.en).toBe(
            'Orders has at least 3 cells with web addresses. At least 2 of them are clickable. I couldn’t work out B3 on Orders: a formula there has no saved value, or builds its link itself.'
        );
    });

    it('does not count a tab the library reads differently from the file itself', async () => {
        readerFault.current = (book) => delete book.Sheets.Orders.B2;
        const { result, say } = await counts(orders());
        expect(result.tabs).toEqual([]);
        expect(say.en).toBe('I couldn’t check Orders.');
    });

    it('refuses the old format and a file that is not a workbook', async () => {
        const old = new Uint8Array(XLSX.write(XLSX.utils.book_new(Object.assign(XLSX.utils.aoa_to_sheet([['a']]), {}), 'S'), { type: 'buffer', bookType: 'biff8' }) as Buffer);
        expect(await check({}, old)).toMatchObject({ status: 'declined', problems: [{ reason: 'old_format' }] });
        await expect(check({}, new Uint8Array(Buffer.from('a,b\n1,2')))).rejects.toMatchObject({ outcome: 'invalid' });
    });
});

describe('comparing by place', () => {
    it('says matched, naming what was compared, only when nothing differs', async () => {
        const { result, say } = await against(orders((s) => (s['!cols'] = [{ wch: 40 }])), orders());
        expect(result).toMatchObject({ verdict: 'matched', total: 0, identical: false });
        expect(say.en).toBe('I compared Orders in Copy.xlsx with Orders in Orders.xlsx cell by cell. All values and link addresses match.');
        const plain = workbook([{ name: 'S', rows: [['a', 1]] }]);
        expect((await against(plain, workbook([{ name: 'S', rows: [['a', 1]], with: (s) => (s['!cols'] = [{ wch: 9 }]) }]))).say.en).toContain('All values match.');
    });

    it('says identical only for the same bytes', async () => {
        const file = orders();
        const { result, say } = await against(file, file.slice());
        expect(result.identical).toBe(true);
        expect(say.en).toBe('Copy.xlsx and Orders.xlsx are identical, byte for byte.');
        // Asked about one tab: the answer is about that tab, not about the files' bytes
        expect((await against(file, file.slice(), { tab: 'Orders' })).say.en).not.toContain('identical');
    });

    const planted: Array<[string, (sheet: XLSX.WorkSheet) => void, string]> = [
        ['two IDs swapped, the row counts unchanged', (s) => ([s.A2.v, s.A3.v] = [s.A3.v, s.A2.v]), 'I found 2 differences. Different: A2 and A3 on Orders.'],
        ['a shortened address', (s) => (s.D3.v = signed(2).split('?')[0]), 'I found 1 difference. Different: D3 on Orders.'],
        ['a link that opens another address under the same words', (s) => (s.D4.l = { Target: 'https://drawings.example.test/a?v=3' }), 'Different link address: D4 on Orders.'],
        ['a number turned into text', (s) => (s.C2 = { t: 's', v: '2' }), 'Different: C2 on Orders.'],
        ['a leading zero lost', (s) => (s.A2 = { t: 'n', v: 7 }), 'Different: A2 on Orders.'],
        ['a cell left out', (s) => delete s.B3, 'Only in Orders.xlsx: B3 on Orders.'],
        ['a cell added', (s) => ((s.E2 = { t: 's', v: 'exact' }), (s['!ref'] = 'A1:E4')), 'Only in Copy.xlsx: E2 on Orders.'],
        ['an empty text where the source is blank is not a match', (s) => ((s.E2 = { t: 's', v: '' }), (s['!ref'] = 'A1:E4')), 'Different: E2 on Orders.'],
    ];
    it.each(planted)('finds %s', async (_what, change, said) => {
        const { result, say } = await against(orders(change), orders());
        expect(result.verdict).toBe('differences');
        expect(say.en).toContain(said);
        notAMatch(result, say);
    });

    it('finds a change far below what a preview shows', async () => {
        const rows: Rows = [['n'], ...Array.from({ length: 900 }, (_, i) => [i])];
        const changed = rows.map((row, i) => (i === 850 ? [-1] : row));
        const { say } = await against(workbook([{ name: 'S', rows: changed }]), workbook([{ name: 'S', rows }]));
        expect(say.en).toContain('Different: A851 on S.');
    });

    it('counts every difference and lists the first of them', async () => {
        const rows: Rows = Array.from({ length: 150 }, (_, i) => [i]);
        const { result, say } = await against(workbook([{ name: 'S', rows: rows.map(([n]) => [(n as number) + 1]) }]), workbook([{ name: 'S', rows }]));
        expect(result.total).toBe(150);
        expect(result.shown).toHaveLength(100);
        expect(say.en).toContain('I found 150 differences.');
        expect(say.en).toContain('I listed only the first 100.');
    });

    it('reads the same day in a file that counts from 1904 as the same day, and a day as another thing than its number', async () => {
        const dated = (serial: number, date1904: boolean, z = 'yyyy-mm-dd') => workbook([{ name: 'S', rows: [['d']], with: (s) => ((s.B1 = { t: 'n', v: serial, z }), (s['!ref'] = 'A1:B1')) }], { date1904 });
        expect((await against(dated(45_000 - 1462, true), dated(45_000, false))).result.verdict).toBe('matched');
        expect((await against(dated(45_000, true), dated(45_000, false))).result.verdict).toBe('differences');
        expect((await against(dated(45_000, false, 'General'), dated(45_000, false))).result.verdict).toBe('differences');
    });

    it('names a number that shows differently without calling it a different value', async () => {
        const padded = (z: string) => workbook([{ name: 'S', rows: [[7]], with: (s) => (s.A1.z = z) }]);
        const { result, say } = await against(padded('000'), padded('0'));
        expect(result.verdict).toBe('matched');
        expect(say.en).toContain('Same number, shown differently: A1 on S.');
    });

    it('never says matched where a formula has no saved value', async () => {
        const unsaved = await patched(orders(), (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /<c r="C2"[^>]*>.*?<\/c>/, '<c r="C2"><f>1+1</f></c>'));
        for (const [file, source] of [[unsaved, orders()], [orders(), unsaved]]) {
            const { result, say } = await against(file, source);
            expect(result).toMatchObject({ verdict: 'incomplete', uncheckedCount: 1 });
            expect(say.en).toContain('I couldn’t check everything. I found no difference in what I could check.');
            expect(say.en).toContain('I couldn’t check C2 on Orders');
            notAMatch(result, say);
        }
    });

    it('compares a formula by its saved value and says so', async () => {
        const formula = orders((s) => (s.C2.f = '1+1'));
        const { say } = await against(formula, orders());
        expect(say.en).toContain('Formulas were compared by their saved values, not recalculated.');
    });

    it('never says matched for a tab the library reads differently from the file', async () => {
        readerFault.current = (book) => (book.Sheets.Orders.B2.v = 'Desk ');
        // (not the same bytes as the source: those would be identical whatever a reader made of them)
        const { result, say } = await against(orders((s) => (s['!cols'] = [{ wch: 40 }])), orders());
        expect(result.verdict).toBe('incomplete');
        expect(say.en).toBe('I couldn’t check Orders. So I can’t say whether it matches.');
        notAMatch(result, say);
    });

    it('says when only the cells that were meant to change are different', async () => {
        const changed = orders((s) => (s.C2.v = 3));
        const only = await against(changed, orders(), { expected: ['$c$2', 'B3'] });
        expect(only.result.verdict).toBe('expected_edits_only');
        expect(only.say.en).toContain('Only cells you named are different: C2 on Orders. Everything else matches. No difference in B3 on Orders.');
        const more = await against(orders((s) => ((s.C2.v = 3), (s.B4.v = 'x'))), orders(), { expected: ['C2'] });
        expect(more.result.verdict).toBe('differences');
        notAMatch(more.result, more.say);
        expect((await against(orders(), orders(), { expected: ['C2'] })).say.en).toContain('No difference in C2 on Orders.');
        expect(await check({ against: { otherFile: true }, expected: ['C'] }, orders(), orders())).toMatchObject({ status: 'declined', problems: [{ reason: 'bad_cell' }] });
    });

    it('compares whole files tab by tab, and counts a tab only one of them has', async () => {
        const two = (second: string, value: number) =>
            workbook([
                { name: 'Jan', rows: [['a', 1]] },
                { name: second, rows: [['b', value]] },
                { name: 'Secret', rows: [[value]], hidden: true },
            ]);
        const same = await against(two('Feb', 2), two('Feb', 2), { against: { otherFile: true } });
        expect(same.say.en).toBe('Copy.xlsx and Orders.xlsx are identical, byte for byte.');
        const differs = await against(two('Feb', 3), two('Mar', 2));
        expect(differs.say.en).toBe(
            'I compared Jan in Copy.xlsx with Jan in Orders.xlsx cell by cell. I found 2 differences. Only in Copy.xlsx: the tab Feb. Only in Orders.xlsx: the tab Mar. I didn’t check 1 hidden tab.'
        );
        // The hidden tabs differ and are never compared
        expect(differs.say.en).not.toContain('Secret');
    });

    it('never compares a tab that is hidden in either file, and never calls it missing', async () => {
        const book = (hidden: boolean) =>
            workbook([
                { name: 'Data', rows: [['a']], hidden },
                { name: 'Other', rows: [['b']] },
                { name: 'More', rows: [['c']] },
            ]);
        for (const [file, source] of [[book(true), book(false)], [book(false), book(true)]]) {
            const { say } = await against(file, source);
            expect(say.en).not.toContain('Only in');
            expect(say.en).toContain('I didn’t check 1 hidden tab.');
        }
        // Named on the side where it shows: said to be hidden, not swapped for the only other tab
        const two = (hidden: boolean) => workbook([{ name: 'Data', rows: [['a']], hidden }, { name: 'Other', rows: [['a']] }]);
        expect(await check({ tab: 'Data', against: { otherFile: true } }, two(false), two(true))).toMatchObject({ status: 'declined', problems: [{ reason: 'hidden_tab', tab: 'Data' }] });
    });

    it('asks for a tab before matching named cells across several', async () => {
        const two = workbook(['A', 'B'].map((name) => ({ name, rows: [[name]] })));
        expect(await check({ against: { otherFile: true }, expected: ['A1'] }, two, two)).toMatchObject({ status: 'ask', about: 'tab' });
    });

    it('words an empty workbook as something to check, never as something to copy', async () => {
        const empty = workbook([{ name: 'S', rows: [] }]);
        const result = await check({ against: { otherFile: true } }, empty, empty);
        expect(result).toMatchObject({ status: 'declined', problems: [{ reason: 'empty_tab' }] });
        if (result.status !== 'declined') return;
        expect(words.checkDeclined(result.problems, []).en).toBe('There’s nothing I can check in it.');
        expect(words.checkDeclined([{ reason: 'unreliable_read' }], []).en).toBe('I couldn’t check it.');
    });

    it('never pairs the only tabs with data when their names are in both files', async () => {
        const both = (orders: Rows, notes: Rows) => workbook([{ name: 'Orders', rows: orders }, { name: 'Notes', rows: notes }]);
        const moved = await against(both([], [['Desk']]), both([['Desk']], []));
        expect(moved.result.total).toBe(2);
        notAMatch(moved.result, moved.say);
        expect(moved.result.pairs).toEqual([{ file: 'Orders', source: 'Orders' }, { file: 'Notes', source: 'Notes' }]);
    });

    it('takes no expected cell that is not a place on a sheet', async () => {
        for (const cell of ['A1$2', 'XFE1', 'A1048577', 'ß1']) {
            expect(await check({ against: { otherFile: true }, expected: [cell] }, orders(), orders()), cell).toMatchObject({ status: 'declined', problems: [{ reason: 'bad_cell' }] });
        }
    });

    it('compares two tabs of one file, and asks which when it can’t tell', async () => {
        const months = workbook([
            { name: 'March', rows: [['a', 1]] },
            { name: 'April', rows: [['a', 2]] },
        ]);
        const result = (await check({ against: { otherFile: false } }, months)) as SheetComparison;
        expect(words.compared(result, { file: 'Sales.xlsx' }).en).toBe('I compared March with April cell by cell. I found 1 difference. Different: B1 on March.');
        const three = workbook(['A', 'B', 'C'].map((name) => ({ name, rows: [[name]] })));
        expect(await check({ against: { otherFile: false } }, three)).toMatchObject({ status: 'ask', about: 'tab', options: ['A', 'B', 'C'] });
        expect(await check({ tab: 'A', against: { otherFile: false, tab: 'A' } }, three)).toMatchObject({ status: 'declined' });
    });

    it('asks which of the source’s tabs when none has the file’s name', async () => {
        const source = workbook(['Orders', 'Sales'].map((name) => ({ name, rows: [[name]] })));
        expect(await check({ against: { otherFile: true } }, workbook([{ name: 'Part', rows: [['Orders']] }]), source)).toMatchObject({
            status: 'ask',
            side: 'source',
            options: ['Orders', 'Sales'],
        });
        // Told which, the tab is compared
        expect((await against(workbook([{ name: 'Part', rows: [['Orders']] }]), source, { against: { otherFile: true, tab: 'Orders' } })).result.verdict).toBe('matched');
    });
});

describe('matching rows by a column', () => {
    const SOURCE: Rows = [HEADER, ...Array.from({ length: 15 }, (_, i) => [`P-${100 + i}`, `Item ${i}`, i, signed(i)])];
    const tab = (rows: Rows) => workbook([{ name: 'Orders', rows }]);

    it('checks a part of a split file against its source, against a mapping worked out here', async () => {
        const source = tab(SOURCE);
        const made = await runSheetOp(source, { kind: 'spreadsheet', mimeType: '', maxChars: 0, timeLimitMs: 20_000, op: { op: 'split', column: 'Item', base: 'Orders' } as SheetOp });
        expect(made.op?.status).toBe('ok');
        if (made.op?.status !== 'ok') return;
        const part = new Uint8Array(Buffer.from(made.op.files[3].base64, 'base64'));
        const { result, say } = await against(part, source, { key: 'Project ID' });
        // The part is one row of the source: every other row of the source is only there, and nothing in the part's row differs
        expect(result.shown.every((one) => one.kind === 'row_removed')).toBe(true);
        expect(result.total).toBe(14);
        expect(say.en).toContain('matching rows by Project ID. I found 14 differences. Only in Orders.xlsx: the rows for P-100, P-101, P-102, P-104');
    });

    it('matches rows that moved, and says they are in another order', async () => {
        const [header, ...rows] = SOURCE;
        const { result, say } = await against(tab([header, ...rows.reverse()]), tab(SOURCE), { key: 'project id' });
        expect(result.verdict).toBe('matched');
        expect(say.en).toBe('I compared Orders in Copy.xlsx with Orders in Orders.xlsx, matching rows by Project ID. Every row has the same values. The rows are in a different order.');
    });

    it('finds rows attached to the wrong IDs, cell by cell, and a column only one has', async () => {
        const wrong = SOURCE.map((row) => [...row]);
        [wrong[2][1], wrong[3][1]] = [wrong[3][1], wrong[2][1]];
        const { result, say } = await against(tab(wrong.map((row, i) => [...row, i ? 'exact' : 'Match'])), tab(SOURCE), { key: 'Project ID' });
        expect(say.en).toContain('I found 3 differences. Only in Copy.xlsx: the column Match. Different: Item for P-101 and Item for P-102.');
        notAMatch(result, say);
    });

    it.each([
        ['an ID that is there twice', [HEADER, ['A', 'x', 1, ''], ['A', 'y', 2, '']], 'duplicate_key', 'A is under Project ID more than once on Orders in Copy.xlsx'],
        ['a row with no ID', [HEADER, ['A', 'x', 1, ''], [null, 'y', 2, '']], 'blank_key', 'Orders in Copy.xlsx has rows with no Project ID'],
        ['two columns of one name', [['Project ID', 'Qty', 'Qty'], ['A', 1, 2]], 'duplicate_heading', 'Two columns on Orders in Copy.xlsx are both called Qty'],
    ])('can’t match by a column with %s, and says so', async (_what, rows, reason, said) => {
        const result = await check({ key: 'Project ID', against: { otherFile: true } }, tab(rows as Rows), tab(SOURCE));
        expect(result).toMatchObject({ status: 'unsupported', reason, side: 'file' });
        if (result.status !== 'unsupported') return;
        expect(words.cannotMatchRows(result, NAMES).en).toContain(said);
        expect(words.cannotMatchRows(result, NAMES).en).toContain('I can compare them cell by cell instead.');
    });

    it('takes a note under the data as no row at all', async () => {
        const noted = workbook([{ name: 'Orders', rows: SOURCE, with: (s) => ((s.A20 = { t: 's', v: '', c: [{ a: 'x', t: 'check' }] }), (s['!ref'] = 'A1:D20')) }]);
        expect((await against(noted, tab(SOURCE), { key: 'Project ID' })).result.verdict).toBe('matched');
    });

    it('asks which column when the named one is not there', async () => {
        const result = await check({ key: 'Invoice', against: { otherFile: true } }, tab(SOURCE), tab(SOURCE));
        expect(result).toMatchObject({ status: 'ask', about: 'column' });
    });
});

describe('checking what the other tools made, and a file a spreadsheet app made', () => {
    const run = async (file: Uint8Array, op: Partial<SheetOp> & { op: string }) => {
        const output = await runSheetOp(file, { kind: 'spreadsheet', mimeType: '', maxChars: 0, timeLimitMs: 20_000, op: { base: 'Orders', ...op } as SheetOp });
        expect(output.op?.status).toBe('ok');
        return new Uint8Array(Buffer.from((output.op as { files: Array<{ base64: string }> }).files[0].base64, 'base64'));
    };

    it('finds a copy matched, and a changed copy different only where asked', async () => {
        const source = orders();
        expect((await against(await run(source, { op: 'copy' }), source)).result.verdict).toBe('matched');
        const changed = await run(source, { op: 'edit', valuesOnly: false, changes: [{ cell: 'B2', type: 'text', value: 'Sofa' }] } as never);
        expect((await against(changed, source, { expected: ['B2'] })).result).toMatchObject({ verdict: 'expected_edits_only', total: 1, uncheckedCount: 0 });
    });

    it('counts and compares a file made by LibreOffice', async () => {
        const file = new Uint8Array(readFileSync(join(__dirname, 'fixtures/spreadsheets/libreoffice-from-csv.xlsx')));
        const { result } = await counts(file);
        expect(result.uncheckedTabs).toEqual([]);
        expect(result.tabs[0].rows).toBeGreaterThan(0);
        expect((await against(await run(file, { op: 'copy' }), file)).result.verdict).toBe('matched');
    });
});

describe('what a second read found', () => {
    /** A formula nobody has worked out, as openpyxl saves one: an empty value beside it. */
    const unworked = (formula: string) =>
        patched(workbook([{ name: 'Orders', rows: [['Project ID', 'Qty', 'Total'], ['P1', 2, 4]], with: (s) => (s.C2 = { t: 'n', v: 4, f: 'B2*2' }) }]), (parts) =>
            swap(parts, 'xl/worksheets/sheet1.xml', /<c r="C2"[^>]*>[\s\S]*?<\/c>/, `<c r="C2"><f>${formula}</f><v></v></c>`)
        );

    it('never says formulas saved with an empty value match, by place or by column', async () => {
        const [a, b] = [await unworked('B2*2'), await unworked('B2*999')];
        for (const op of [{ against: { otherFile: true } }, { against: { otherFile: true }, key: 'Project ID' }]) {
            const result = (await check(op, a, b)) as SheetComparison;
            expect(result.verdict).toBe('incomplete');
            expect(words.compared(result, NAMES).en).not.toMatch(/All values|same values/);
        }
        const blank = workbook([{ name: 'Orders', rows: [['Project ID', 'Qty', 'Total'], ['P1', 2]] }]);
        expect(((await check({ against: { otherFile: true } }, a, blank)) as SheetComparison).verdict).toBe('incomplete');
    });

    const rows: Rows = [['Project ID', 'Qty'], ['P1', 2]];
    const withHidden = (other: number, visible = 'Orders') => workbook([{ name: visible, rows }, { name: 'Lookup', rows: [['a'], [other]], hidden: true }]);

    it('says it didn’t check hidden tabs when each file has one tab to show', async () => {
        const result = (await check({ against: { otherFile: true } }, withHidden(1), withHidden(2))) as SheetComparison;
        expect(result.hiddenTabs).toBe(1);
        expect(words.compared(result, NAMES).en).toContain('I didn’t check 1 hidden tab.');
    });

    it('does not swap a hidden tab for the one that shows', async () => {
        const source = workbook([{ name: 'Orders', rows, hidden: true }, { name: 'Old', rows }]);
        const result = await check({ against: { otherFile: true } }, workbook([{ name: 'Orders', rows }]), source);
        expect(result).toMatchObject({ status: 'declined', problems: [{ reason: 'hidden_tab', tab: 'Orders' }] });
    });

    it('does not say a tab has no web addresses when its text mentions one', async () => {
        const { result, say } = await counts(workbook([{ name: 'Orders', rows: [['Note'], ['See https://example.com/a for it']] }]), 'links');
        expect(result.tabs[0]).toMatchObject({ addressCells: 0, mentioned: 1 });
        expect(say.en).not.toContain('has no cells with web addresses');
        expect(say.en).toContain('1 cell on Orders mentions a web address among other words');
        const both = await counts(workbook([{ name: 'Orders', rows: [['Note'], ['https://example.com/b'], ['See www.example.com for it']] }]), 'links');
        expect(both.say.en).toContain('1 more cell on Orders mentions');
        expect(both.say.ar).toContain('ضمن نص آخر');
    });

    it('says how many more are shown differently than it lists', async () => {
        const table = (format: string) =>
            workbook([{ name: 'Orders', rows: Array.from({ length: 300 }, () => [0.5]), with: (s) => { for (let r = 1; r <= 300; r++) s[`A${r}`].z = format; } }]);
        const result = (await check({ against: { otherFile: true } }, table('0%'), table('0.00'))) as SheetComparison;
        expect(result.shownDifferentlyCount).toBe(300);
        expect(words.compared(result, NAMES).en).toContain(`and ${300 - result.shownDifferently.length} more.`);
    });

    it('asks which row names the columns before matching rows by one', async () => {
        const titled = workbook([{ name: 'Orders', rows: [['Report', 'Q3'], ['Project ID', 'Qty'], ['P1', 2]] }]);
        const asked = await check({ against: { otherFile: true }, key: 'Project ID' }, titled, titled.slice());
        expect(asked).toMatchObject({ status: 'ask', about: 'row', options: [{ row: 1 }, { row: 2 }] });
        // Each file's row is its own: the answer for one is never used for the other
        const half = await check({ against: { otherFile: true }, key: 'Project ID', headerRow: 2 }, titled, titled.slice());
        expect(half).toMatchObject({ status: 'ask', about: 'row', side: 'source', tab: 'Orders' });
        const told = (await check({ against: { otherFile: true }, key: 'Project ID', headerRow: 2, againstHeaderRow: 2 }, titled, titled.slice())) as SheetComparison;
        expect(told.verdict).toBe('matched');
    });

    it('matches rows when only one of the two files has title lines', async () => {
        const plain = workbook([{ name: 'Orders', rows: [['Project ID', 'Qty'], ['P1', 2], ['P2', 3]] }]);
        const titled = workbook([{ name: 'Orders', rows: [['Report', 'Q3'], [null, null], ['Project ID', 'Qty'], ['P1', 2], ['P2', 3]] }]);
        const asked = await check({ against: { otherFile: true }, key: 'Project ID' }, plain, titled);
        expect(asked).toMatchObject({ status: 'ask', about: 'row', side: 'source', options: [{ row: 1 }, { row: 3 }] });
        const told = (await check({ against: { otherFile: true }, key: 'Project ID', againstHeaderRow: 3 }, plain, titled)) as SheetComparison;
        // What differs is the title above the column names, and no row of data
        expect(told.status).toBe('compared');
        expect(told.shown.every((one) => one.kind !== 'row_added' && one.kind !== 'row_removed')).toBe(true);
        expect(await check({ against: { otherFile: true }, key: 'Project ID', againstHeaderRow: 9 }, plain, titled)).toMatchObject({
            status: 'declined',
            problems: [{ reason: 'bad_header_row', row: 9 }],
        });
        const said = words.askHeaderRow([{ row: 1, names: ['Report', 'Q3'] }, { row: 3, names: ['Project ID', 'Qty'] }], { tab: 'Orders', file: 'Orders.xlsx' });
        expect(said.en).toBe('On Orders in Orders.xlsx, which row has the column names: row 1 (Report, Q3) or row 3 (Project ID, Qty)?');
    });

    it('asks for each file’s own column when the two call the ID differently, and never the same question again', async () => {
        const file = workbook([{ name: 'Orders', rows: [['Project ID', 'Qty'], ['P1', 2], ['P2', 3]] }]);
        const source = workbook([{ name: 'Orders', rows: [['Job No', 'Qty'], ['P2', 3], ['P1', 2]] }]);
        const asked = await check({ against: { otherFile: true }, key: 'Project ID' }, file, source);
        expect(asked).toMatchObject({ status: 'ask', about: 'column', side: 'source', tab: 'Orders', options: ['Job No', 'Qty'] });
        const told = (await check({ against: { otherFile: true }, key: 'Project ID', againstKey: 'Job No' }, file, source)) as SheetComparison;
        expect(told.status).toBe('compared');
        // The rows match; only the column's name differs
        expect(told.shown).toEqual([expect.objectContaining({ kind: 'value', cell: 'A1' })]);
        expect(told.total).toBe(1);
        // The file's own column asked for by itself
        expect(await check({ against: { otherFile: true }, key: 'Job No', againstKey: 'Job No' }, file, source)).toMatchObject({ status: 'ask', about: 'column', side: 'file', options: ['Project ID', 'Qty'] });
        expect(words.askMatchColumn(['Job No', 'Qty'], { tab: 'Orders', file: 'Orders.xlsx' }).en).toBe('On Orders in Orders.xlsx, should I match the rows by Job No or Qty?');
    });

    it('asks whether a file has column names at all, and matches by letter when it has none', async () => {
        const bare = workbook([{ name: 'Orders', rows: [['P1', 2], ['P2', 3]] }]);
        const asked = await check({ against: { otherFile: true }, key: 'A' }, bare, bare.slice());
        expect(asked).toMatchObject({ status: 'ask', about: 'row', side: 'file', none: true });
        const half = await check({ against: { otherFile: true }, key: 'A', headerRow: 0 }, bare, bare.slice());
        expect(half).toMatchObject({ status: 'ask', about: 'row', side: 'source', none: true });
        const told = (await check({ against: { otherFile: true }, key: 'A', headerRow: 0, againstHeaderRow: 0 }, bare, bare.slice())) as SheetComparison;
        expect(told.verdict).toBe('matched');
        expect(await check({ against: { otherFile: true }, key: 'P1', headerRow: 0, againstHeaderRow: 0 }, bare, bare.slice())).toMatchObject({ status: 'ask', about: 'column', side: 'file', letters: true, options: ['A', 'B'] });
        // One file with names and one without: the first row is compared, not lost, and it is no match
        const headed = workbook([{ name: 'Orders', rows: [['Project ID', 'Qty'], ['P1', 2], ['P2', 3]] }]);
        const { result, say } = await against(headed, bare, { key: 'Project ID', againstKey: 'A', againstHeaderRow: 0 });
        notAMatch(result, say);
        expect(result.shown.map((one) => one.kind)).toEqual(['added', 'added']);
    });

    it.each<[string, Rows, string, string]>([
        ['B beside a heading with a b in it', [['Number', 'City', 'Qty'], [1, 'Kuwait', 5], [2, 'Dubai', 6]], 'B', 'City'],
        ['column B', [['Number', 'City', 'Qty'], [1, 'Kuwait', 5], [2, 'Dubai', 6]], 'column B', 'City'],
        ['A beside headings with an a in them', [['Order', 'Date', 'Client', 'Amount'], ['O1', 'May', 'Acme', 5], ['O2', 'June', 'Beta', 6]], 'A', 'Order'],
        ['a heading that is exactly the letter', [['Code', 'City', 'B'], ['x', 'Kuwait', 'u'], ['y', 'Dubai', 'v']], 'B', 'B'],
    ])('matches by the column a letter means: %s', async (_name, rows, key, column) => {
        const book = workbook([{ name: 'Orders', rows }]);
        const { result, say } = await against(book, book.slice(), { key });
        expect(result.verdict).toBe('matched');
        expect(say.en).toContain(`matching rows by ${column}`);
    });

    const towns: Rows = [['Dubai', 'Sara'], ['Kuwait', 'Ann'], ['Cairo', 'Lee'], ['Kuwait', 'Tom']];
    const contacts: Rows = [['Sara Ali', 'sara@example.test', 'Kuwait'], ['Ann Lee', 'ann@example.test', 'Dubai'], ['Tom Cole', 'tom@example.test', 'Cairo']];
    it.each<[string, Rows, string]>([
        ['B', towns, 'B'],
        ['column B', towns, 'column B'],
        ['C on contacts', contacts, 'C'],
        ['column C on contacts', contacts, 'column C'],
    ])('asks whether row 1 holds column names, asked for %s, and then matches', async (_name, rows, key) => {
        const book = workbook([{ name: 'Orders', rows }]);
        const op = { against: { otherFile: true }, key };
        expect(await check(op, book, book.slice())).toMatchObject({ status: 'ask', about: 'row', side: 'file', none: true, options: [expect.objectContaining({ row: 1 })] });
        expect(await check({ ...op, headerRow: 0 }, book, book.slice())).toMatchObject({ status: 'ask', about: 'row', side: 'source', none: true });
        expect(await check({ ...op, headerRow: 0, againstHeaderRow: 0 }, book, book.slice())).toMatchObject({ status: 'compared', verdict: 'matched' });
    });

    it('moves on from the question for a letter whose values come twice', async () => {
        const book = workbook([{ name: 'Orders', rows: towns }]);
        const op = { against: { otherFile: true }, key: 'A' };
        expect(await check(op, book, book.slice())).toMatchObject({ status: 'ask', about: 'row', none: true });
        expect(await check({ ...op, headerRow: 0, againstHeaderRow: 0 }, book, book.slice())).toMatchObject({ status: 'unsupported', reason: 'duplicate_key', column: 'A', value: 'Kuwait' });
    });

    it('mentions an empty tab that only one of the two files has', async () => {
        const one = { name: 'Orders', rows: [['Project ID'], ['P1']] };
        const { result, say } = await against(workbook([one, { name: 'Notes', rows: [] }]), workbook([one]));
        notAMatch(result, say);
        expect(result.shown).toEqual([{ kind: 'tab_added', tab: 'Notes' }]);
    });

    it('never denies an address on a host with no dot', async () => {
        for (const address of ['see https://intranet/x', 'open http://localhost:3000']) {
            const { result } = await counts(workbook([{ name: 'Orders', rows: [['Note'], [address]] }]), 'links');
            expect(result.tabs[0].mentioned).toBe(1);
        }
    });
});

describe('what counts as data, and as one link', () => {
    it('leaves out a formula filled down with nothing to show, and counts a bare www. address as an address', async () => {
        const book = workbook([{ name: 'S', rows: [['Name', 'Total', 'Site'], ['Desk', 2, 'www.example.test']], with: (s) => {
            s.B3 = { t: 's', v: '', f: 'IF(A3="","",1)' };
            s.B4 = { t: 's', v: '', f: 'IF(A4="","",1)' };
            s['!ref'] = 'A1:C4';
        } }]);
        const [tab] = (await counts(book)).result.tabs;
        expect([tab.rows, tab.addressCells, tab.clickable, tab.destinations, tab.mentioned]).toEqual([2, 1, 0, 1, 0]);
    });

    it('counts a link laid over several cells once', async () => {
        const made = workbook([{ name: 'S', rows: [['Open', '', ''], ['Desk']], with: (s) => (s.A1.l = { Target: 'https://a.example.test/' }) }]);
        const book = await patched(made, (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /(<hyperlink[^>]*ref=")A1(")/, '$1A1:C1$2'));
        const [tab] = (await counts(book)).result.tabs;
        expect([tab.addressCells, tab.clickable, tab.destinations]).toEqual([1, 1, 1]);
    });

    it('counts every filled cell under one link, as one destination', async () => {
        const address = 'https://a.example.test/';
        const made = workbook([{ name: 'S', rows: [[address, address, address, address]], with: (s) => (s.A1.l = { Target: address }) }]);
        const book = await patched(made, (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /(<hyperlink[^>]*ref=")A1(")/, '$1A1:D1$2'));
        const [tab] = (await counts(book)).result.tabs;
        expect([tab.addressCells, tab.clickable, tab.destinations, tab.mentioned]).toEqual([4, 4, 1, 0]);
    });

    it('does not count a cell of spaces under a shared link, on the original or on a copy', async () => {
        const made = workbook([{ name: 'S', rows: [['Open', '   ', 'Open']], with: (s) => (s.A1.l = { Target: 'https://a.example.test/' }) }]);
        const book = await patched(made, (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /(<hyperlink[^>]*ref=")A1(")/, '$1A1:C1$2'));
        // The same file as a copy holds it: a link of its own on each cell
        const apart = workbook([{ name: 'S', rows: [['Open', '   ', 'Open']], with: (s) => ['A1', 'B1', 'C1'].forEach((ref) => (s[ref].l = { Target: 'https://a.example.test/' })) }]);
        for (const file of [book, apart]) {
            const [tab] = (await counts(file)).result.tabs;
            expect([tab.addressCells, tab.clickable, tab.destinations]).toEqual([2, 2, 1]);
        }
    });

    it('finds no difference between a linked title over empty cells and the copy that holds them as empty text', async () => {
        const made = workbook([{ name: 'S', rows: [['Title'], ['Desk', 2]], with: (s) => (s.A1.l = { Target: 'https://a.example.test/' }) }]);
        const source = await patched(made, (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /(<hyperlink[^>]*ref=")A1(")/, '$1A1:C1$2'));
        const copy = workbook([{ name: 'S', rows: [['Title', '', ''], ['Desk', 2]], with: (s) => ['A1', 'B1', 'C1'].forEach((ref) => (s[ref].l = { Target: 'https://a.example.test/' })) }]);
        const { result } = await against(copy, source);
        expect(result.verdict).toBe('matched');
        const [tab] = (await counts(copy)).result.tabs;
        expect([tab.rows, tab.addressCells, tab.clickable]).toEqual([2, 1, 1]);
    });

    it('finds no difference in a copy of a linked formula that shows nothing, its link on the cell or in the formula', async () => {
        for (const [formula, link] of [['IF(A1="","",A1)', true], ['HYPERLINK("https://a.example.test/","")', false]] as const) {
            const target = { Target: 'https://a.example.test/' };
            const made = workbook([{ name: 'S', rows: [['a', '']], with: (s) => (s.B1 = { t: 's', v: '', ...(link ? { l: target } : {}) }) }]);
            const source = await patched(made, (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /<c r="B1"[^>]*?(\/>|>.*?<\/c>)/, `<c r="B1" t="str"><f>${formula.replace(/"/g, '&quot;')}</f><v></v></c>`));
            const copy = workbook([{ name: 'S', rows: [['a', '']], with: (s) => (s.B1 = { t: 's', v: '', l: target }) }]);
            expect((await against(copy, source)).result.verdict).toBe('matched');
        }
    });

    it('matches rows by a column without leaving out an unnamed formula whose result was not saved', async () => {
        const source = workbook([{ name: 'S', rows: [['Id'], ['1'], ['2']] }]);
        const made = workbook([{ name: 'S', rows: [['Id'], ['1', 'x'], ['2']] }]);
        const file = await patched(made, (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /<c r="B2"[^>]*>.*?<\/c>/, '<c r="B2" t="str"><f>CONCAT("a","b")</f></c>'));
        const { result } = await against(file, source, { key: 'Id' });
        expect(result.verdict).not.toBe('matched');
    });
});
