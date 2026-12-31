/**
 * Copy, split and change in a real parser process, as the bot server runs them (#2200): a large sheet, a sheet whose used range is
 * the whole grid, a broken file, a process that is stopped, and another read going on at the same time.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockResolve4, mockResolve6 } = vi.hoisted(() => ({
    mockResolve4: vi.fn().mockResolvedValue(['1.2.3.4']),
    mockResolve6: vi.fn().mockResolvedValue(['2001:db8::1']),
}));
vi.mock('dns/promises', () => ({ resolve4: mockResolve4, resolve6: mockResolve6 }));

import { FileParser } from '../services/FileParser';
import { applyFileLimits, botFileLimits } from '../services/FileLimits';
import { readDocument } from '../services/filereading/DocumentReaders';
import { inlineExecutor, ParserPool, PoolRefusal, processExecutor, type PoolConfig } from '../services/filereading/ParserPool';
import { patched, secondRead, signed, swap, workbook } from './helpers/sheets';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const url = 'https://files.example.test/orders.xlsx';
const config = (): PoolConfig => ({ ...ParserPool.configFromEnvironment(), executor: processExecutor() });

/** The bytes the next downloads give. */
function serve(bytes: Uint8Array) {
    globalThis.fetch = vi.fn(async () => {
        let done = false;
        return {
            ok: true,
            status: 200,
            headers: new Map(),
            body: { getReader: () => ({ read: async () => (done ? { done: true, value: undefined } : ((done = true), { done: false, value: bytes })), cancel: async () => undefined }) },
        };
    }) as never;
}

const small = () => workbook([{ name: 'Orders', rows: [['ID', 'Link'], ['007', signed(1)], ['008', signed(2)]], with: (s) => (s.B2.l = { Target: signed(1) }) }]);
const realFetch = globalThis.fetch;

describe('spreadsheet operations in a parser process', () => {
    beforeAll(() => ParserPool.useForTests(new ParserPool(config())));
    afterAll(() => {
        globalThis.fetch = realFetch;
        ParserPool.useForTests(new ParserPool({ ...ParserPool.configFromEnvironment(), executor: inlineExecutor(readDocument) }));
    });
    beforeEach(() => serve(small()));

    it('keeps the file creation settings from the start of each operation in the child', async () => {
        const original = botFileLimits();
        try {
            applyFileLimits({ ...original, brickMakeCells: 2 });
            const copy = FileParser.runSheetOp(url, { op: 'copy', base: 'Orders' });
            applyFileLimits({ ...original, brickMakeTabs: 1 });
            expect(await copy).toMatchObject({ status: 'declined', problems: [{ reason: 'too_many_cells' }] });
            serve(small());
            const split = await FileParser.runSheetOp(url, { op: 'split', column: 'ID', base: 'Orders' });
            expect(split).toMatchObject({ status: 'declined', problems: [{ reason: 'too_many_parts', limit: 1 }] });
        } finally {
            applyFileLimits(original);
        }
    }, 20_000);

    it('splits and changes a file there, while another file is being read', async () => {
        const [split, edit, read] = await Promise.all([
            FileParser.runSheetOp(url, { op: 'split', column: 'ID', base: 'Orders' }, { owner: 'a' }),
            FileParser.runSheetOp(url, { op: 'edit', changes: [{ cell: 'A3', type: 'text', value: '009' }], valuesOnly: false, base: 'Orders' }, { owner: 'b' }),
            FileParser.parseFile(url, XLSX_MIME, 5000, { owner: 'c' }),
        ]);
        expect(split.status).toBe('ok');
        expect(edit.status).toBe('ok');
        expect(read.text).toContain('007');
        if (split.status !== 'ok') return;
        const [part] = await secondRead(Buffer.from(split.files[0].base64, 'base64'));
        expect(part.links).toEqual({ B2: signed(1) });
    }, 20_000);

    it('declines a sheet whose cells are at opposite corners of the grid, without walking the grid', async () => {
        const far = await patched(small(), (parts) => swap(parts, 'xl/worksheets/sheet1.xml', '</sheetData>', '<row r="1048576"><c r="XFD1048576" t="str"><v>z</v></c></row></sheetData>'));
        for (const op of [{ op: 'copy' as const }, { op: 'edit' as const, changes: [{ cell: 'A3', type: 'text' as const, value: '9' }], valuesOnly: false }]) {
            serve(far);
            expect(await FileParser.runSheetOp(url, { ...op, base: 'Far' })).toMatchObject({ status: 'declined', problems: [{ reason: 'too_many_cells' }] });
        }
    }, 20_000);

    it('copies and changes a file that declares the whole grid as used but holds three rows', async () => {
        const declared = await patched(small(), (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /<dimension ref="[^"]*"\/>/, '<dimension ref="A1:XFD1048576"/>'));
        for (const op of [{ op: 'copy' as const }, { op: 'edit' as const, changes: [{ cell: 'A3', type: 'text' as const, value: '9' }], valuesOnly: false }]) {
            serve(declared);
            expect((await FileParser.runSheetOp(url, { ...op, base: 'Far' })).status).toBe('ok');
        }
    }, 20_000);

    it('splits 20,000 rows, every row landing once', async () => {
        serve(workbook([{ name: 'Big', rows: [['Key', 'N'], ...Array.from({ length: 20_000 }, (_, i) => [`k${i % 7}`, i])] }]));
        const result = await FileParser.runSheetOp(url, { op: 'split', column: 'Key', base: 'Big' });
        expect(result.status).toBe('ok');
        if (result.status !== 'ok') return;
        expect(result.files.map((file) => file.tabs[0].rowsWithData! - 1).reduce((a, b) => a + b)).toBe(20_000);
    }, 30_000);

    it('refuses a broken file plainly', async () => {
        const broken = await patched(small(), (parts) => swap(parts, 'xl/worksheets/sheet1.xml', /<sheetData>[\s\S]*<\/sheetData>/, '<sheetData><row r="1"><c r="A1" t="s"><v>999</v></c></row></sheetData>'));
        for (const bytes of [broken, small().slice(0, 300), new Uint8Array(Buffer.from('PK\u0003\u0004 nothing'))]) {
            serve(bytes);
            await expect(FileParser.runSheetOp(url, { op: 'copy', base: 'x' })).rejects.toBeInstanceOf(PoolRefusal);
        }
    }, 20_000);

    it('gives back no file when the process is stopped for taking too long, and works again after', async () => {
        ParserPool.useForTests(new ParserPool({ ...config(), executor: processExecutor({ timeoutMs: 1 }) }));
        await expect(FileParser.runSheetOp(url, { op: 'copy', base: 'x' })).rejects.toMatchObject({ outcome: 'timeout' });
        ParserPool.useForTests(new ParserPool(config()));
        expect((await FileParser.runSheetOp(url, { op: 'copy', base: 'x' })).status).toBe('ok');
    }, 20_000);
});
