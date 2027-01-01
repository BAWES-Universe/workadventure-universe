/**
 * The file readers themselves (services/filereading): Word with link targets, spreadsheets with a tab index and honest preview
 * labels, and ZIP archives with a contents list. They run in the test's process here; tests/ParserPool.test.ts and
 * tests/FileReadingProcess.test.ts show them running in the parser process. Every file is made up in the test.
 */
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { readDocument } from '../services/filereading/DocumentReaders';
import { readWord } from '../services/filereading/WordReader';
import { ByteBudget, meterOfficeFile } from '../services/filereading/ZipInspector';
import { wordHtmlToText } from '../services/filereading/WordReader';
import type { ReadJob } from '../services/filereading/types';
import { linkPara, lockedWorkbook, makeDocx, makeZip, oleBytes, para } from './helpers/office';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const job = (kind: ReadJob['kind'], over: Partial<ReadJob> = {}): ReadJob => ({ kind, mimeType: kind === 'word' ? DOCX : kind === 'spreadsheet' ? XLSX_MIME : 'application/zip', maxChars: 50_000, timeLimitMs: 20_000, ...over });

function workbook(sheets: Array<{ name: string; rows: any[][]; hidden?: 0 | 1 | 2; extra?: (ws: XLSX.WorkSheet) => void }>, type: 'xlsx' | 'xls' = 'xlsx'): Uint8Array {
    const wb = XLSX.utils.book_new();
    for (const sheet of sheets) {
        const ws = XLSX.utils.aoa_to_sheet(sheet.rows, { cellDates: true });
        sheet.extra?.(ws);
        XLSX.utils.book_append_sheet(wb, ws, sheet.name);
    }
    wb.Workbook = { Sheets: sheets.map((sheet) => ({ Hidden: sheet.hidden ?? 0 })) } as any;
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: type, cellDates: true }));
}

describe('Word files: words in order, links as plain text', () => {
    it('keeps paragraphs and writes each link target after its words', async () => {
        const docx = makeDocx(
            para('Quarterly notes') + linkPara('See the ', 'budget sheet', 'rId1', ' for figures.') + linkPara('Write to ', 'a@example.com', 'rId2') + para('The end.'),
            { rId1: 'https://example.com/budget?id=7&amp;v=2', rId2: 'mailto:a@example.com' }
        );
        const out = await readDocument(job('word'), docx);
        expect(out.text).toBe('Quarterly notes\n\nSee the budget sheet (https://example.com/budget?id=7&v=2) for figures.\n\nWrite to a@example.com\n\nThe end.');
        expect(out.truncated).toBe(false);
    });

    it('shows a link whose words are its address once, and says plainly when a target is not a web address', async () => {
        const docx = makeDocx(
            linkPara('', 'https://example.com/x', 'rId1') + linkPara('Run ', 'this', 'rId2') + linkPara('Open ', 'that', 'rId3') + linkPara('Go ', 'there', 'rId4'),
            { rId1: 'https://example.com/x', rId2: 'javascript:alert(1)', rId3: 'file:///etc/passwd', rId4: 'data:text/html;base64,AAAA' }
        );
        const out = await readDocument(job('word'), docx);
        expect(out.text).toContain('https://example.com/x');
        expect(out.text).not.toContain('(https://example.com/x)');
        expect(out.text).toContain('this (link not shown: not a web address)');
        expect(out.text).toContain('that (link not shown: not a web address)');
        expect(out.text).toContain('there (link not shown: not a web address)');
        expect(out.text).not.toMatch(/javascript:|file:\/\/|data:text/);
    });

    it('never gives HTML to the chat, and keeps lists and tables readable', () => {
        const text = wordHtmlToText(
            '<h1>Plan</h1><p>One &amp; <strong>two</strong> &lt;b&gt;</p><ul><li>first</li><li>second<ol><li>inner</li></ol></li></ul>' +
                '<table><tr><td>A</td><td>B</td></tr><tr><td>1</td><td><a href="https://x.example/y">y</a></td></tr></table><p><img src="" alt="chart"/></p>'
        );
        expect(text).toBe('Plan\n\nOne & two <b>\n\n- first\n- second\n  1. inner\n\nA | B\n1 | y (https://x.example/y)\n\n[image: chart]');
        expect(text).not.toMatch(/<(p|strong|ul|table|a)\b/);
    });

    it('a table inside a table cell keeps the outer row\'s cell separators (CodeRabbit on #2207)', () => {
        const text = wordHtmlToText('<table><tr><td>A</td><td><table><tr><td>x</td><td>y</td></tr></table></td><td>C</td><td>D</td></tr><tr><td>1</td><td>2</td></tr></table>');
        // every cell of the outer row is still apart from the one before it, after the inner table's row closed
        expect(text).toMatch(/\bC \| D\b/);
        expect(text).toContain('A | ');
        expect(text).toContain('x | y');
        expect(text).toMatch(/1 \| 2$/);
    });

    it('says an old .doc cannot be read, and what to send instead; it does not call a locked .docx an old one', async () => {
        const legacy = await readDocument(job('word', { mimeType: 'application/msword' }), oleBytes());
        expect(legacy.outcome).toBe('unsupported');
        expect(legacy.text).toMatch(/old \.doc format is not supported.*\.docx or PDF/);
        const locked = await readDocument(job('word'), oleBytes());
        expect(locked.text).toMatch(/password-protected/);
        const junk = await readDocument(job('word'), new Uint8Array([1, 2, 3, 4, 5]));
        expect(junk.text).toMatch(/not a valid Word file/);
    });

    it('reads a .docx sent with the old .doc type (the type is the sender\'s guess; the bytes decide)', async () => {
        const out = await readDocument(job('word', { mimeType: 'application/msword' }), makeDocx(para('Hello')));
        expect(out.text).toBe('Hello');
    });

    it('counts a readable Word file\'s parts before the library is given it: over a small limit it is refused for the limit, under it the same file is read (CodeRabbit on #2207)', async () => {
        const padded = makeDocx(para('Readable words'), {}, [{ name: 'customXml/pad.xml', data: Buffer.alloc(2 * 1024 * 1024, 0x20) }]);
        const refused = await readWord(padded, job('word'), new ByteBudget(1024 * 1024));
        expect(refused.outcome).toBe('safety_limit');
        expect(refused.text).not.toContain('Readable words');
        const control = await readWord(padded, job('word'), new ByteBudget(8 * 1024 * 1024));
        expect(control.outcome).toBeUndefined();
        expect(control.text).toBe('Readable words');
    });

    it('refuses a Word file that unpacks to more than is safe before the library that unpacks it is given it', async () => {
        const bomb = makeZip([
            { name: '[Content_Types].xml', data: '<Types/>' },
            { name: 'word/document.xml', data: Buffer.alloc(200 * 1024 * 1024, 0x20), declaredSize: 10 },
        ]);
        const out = await readDocument(job('word'), bomb);
        expect(out.outcome).toMatch(/safety_limit|invalid/);
        expect(out.text).toMatch(/Couldn't read this Word file/);
    }, 60_000);
});

describe('Spreadsheets: every tab named, row numbers kept, previews that say what they are', () => {
    it('lists every tab first, the empty ones and the hidden ones too, with the count', async () => {
        const xlsx = workbook([
            { name: 'Summary', rows: [['Item', 'Total'], ['Tea', 12]] },
            { name: 'Notes', rows: [] },
            { name: 'Lookup', rows: [['secret', 'data']], hidden: 1 },
            { name: 'Archive', rows: [['Old', 1]] },
        ]);
        const out = await readDocument(job('spreadsheet'), xlsx);
        const text = out.text!;
        expect(text).toMatch(/^Workbook: 4 tabs found \(2 with data shown, 1 empty, 1 hidden, not read\)/);
        expect(text).toContain('1. Summary — A1:B2');
        expect(text).toContain('2. Notes — empty');
        expect(text).toContain('3. Lookup — hidden tab, not read');
        expect(text).toContain('4. Archive — A1:B1');
        // A hidden tab's cells are never read into the text
        expect(text).not.toContain('secret');
        expect(text).toContain('=== Sheet: Summary ===\nR1: Item | Total\nR2: Tea | 12');
        expect(out.metadata?.sheetCount).toBe(4);
    });

    it('keeps the row number of each row and the gaps between rows', async () => {
        const rows: any[][] = [];
        rows[0] = ['Header'];
        rows[4] = ['Fifth row'];
        const out = await readDocument(job('spreadsheet'), workbook([{ name: 'Gaps', rows }]));
        expect(out.text).toContain('R1: Header\nR5: Fifth row');
    });

    it('says a tab goes on past the 200 rows it shows, and never says how many rows it did not read', async () => {
        const rows = Array.from({ length: 450 }, (_, i) => [`row ${i + 1}`, i + 1]);
        const out = await readDocument(job('spreadsheet'), workbook([{ name: 'Big', rows }]));
        const text = out.text!;
        expect(text).toContain('first 200 rows only, more rows may exist (the file\'s range goes to row 450)');
        expect(text).toContain('R200: row 200 | 200');
        expect(text).not.toContain('R201:');
        expect(text).not.toMatch(/\d+ more rows truncated/);
        expect(out.truncated).toBe(true);
        expect(out.summary).toMatch(/preview cut/);
    });

    it('does not call a tab empty when its first rows are blank but the file says it goes on', async () => {
        const out = await readDocument(
            job('spreadsheet'),
            workbook([{ name: 'Late', rows: [], extra: (ws) => { ws['A250'] = { t: 's', v: 'far below' }; ws['!ref'] = 'A1:A250'; } }])
        );
        expect(out.text).toContain('Late — no cells in rows 1–200, but the file\'s range goes to row 250');
        expect(out.text).toContain('more rows may exist, not read');
        expect(out.text).not.toContain('Late — empty');
    });

    it('writes link targets as plain text and names unsafe ones; shows a formula nobody calculated as written', async () => {
        const out = await readDocument(
            job('spreadsheet'),
            workbook([
                {
                    name: 'Links',
                    rows: [['Docs', 'Bad', 'Total', 'Plain']],
                    extra: (ws) => {
                        ws['A1'].l = { Target: 'https://example.com/docs' };
                        ws['B1'].l = { Target: 'javascript:alert(1)' };
                        ws['C1'] = { t: 'n', f: 'SUM(A2:A9)' } as any;
                        ws['D1'] = { t: 's', v: 'Open', f: 'HYPERLINK("https://z.example/page","Open")' };
                    },
                },
            ])
        );
        const text = out.text!;
        expect(text).toContain('A1 → https://example.com/docs');
        expect(text).toContain('B1 → link not shown: not a web address');
        expect(text).toContain('D1 → https://z.example/page');
        expect(text).toContain('=SUM(A2:A9) (no stored result)');
        expect(text).not.toContain('javascript:');
        expect(text).toMatch(/Links in this tab: 3/);
    });

    it('shows dates as dates and booleans as TRUE/FALSE, whatever the time zone', async () => {
        const out = await readDocument(job('spreadsheet'), workbook([{ name: 'Types', rows: [[new Date(Date.UTC(2024, 4, 17)), true, 0.5]] }]));
        expect(out.text).toMatch(/R1: 2024-05-17 \| TRUE \| 0\.5/);
    });

    it('shows a date stored in the file as the same calendar day in any time zone (CodeRabbit on #2207)', async () => {
        // The day is fixed in the workbook bytes (serial 45429 is 17 May 2024, formatted as a date), not made from a clock
        const wb = XLSX.utils.book_new();
        const ws: XLSX.WorkSheet = { '!ref': 'A1:C1', A1: { t: 'n', v: 45429, z: 'yyyy-mm-dd' }, B1: { t: 'b', v: true }, C1: { t: 'n', v: 0.5 } };
        XLSX.utils.book_append_sheet(wb, ws, 'Types');
        const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', cellDates: true }));
        const zone = process.env.TZ;
        try {
            for (const tz of ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/Los_Angeles']) {
                process.env.TZ = tz;
                const out = await readDocument(job('spreadsheet'), bytes);
                expect([tz, out.text]).toEqual([tz, expect.stringMatching(/R1: 2024-05-17 \| TRUE \| 0\.5/)]);
            }
        } finally {
            if (zone === undefined) delete process.env.TZ;
            else process.env.TZ = zone;
        }
    });

    it('lists merged ranges and does not lose the tab', async () => {
        const out = await readDocument(
            job('spreadsheet'),
            workbook([{ name: 'Merged', rows: [['Title', '', ''], ['a', 'b', 'c']], extra: (ws) => { ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }]; } }])
        );
        expect(out.text).toContain('1 merged range');
        expect(out.text).toContain('R2: a | b | c');
    });

    it('reads the old .xls format too, tab list included', async () => {
        const out = await readDocument(job('spreadsheet', { mimeType: 'application/vnd.ms-excel' }), workbook([{ name: 'Old', rows: [['x', 1]] }, { name: 'Blank', rows: [] }], 'xls'));
        expect(out.text).toContain('Workbook: 2 tabs found');
        expect(out.text).toContain('2. Blank — empty');
        expect(out.text).toContain('R1: x | 1');
    });

    it('says what the text limit cut, in the list and in the summary, and still lists every tab', async () => {
        const rows = Array.from({ length: 150 }, (_, i) => [`line ${i} ${'padding '.repeat(10)}`]);
        const out = await readDocument(job('spreadsheet', { maxChars: 3000 }), workbook([{ name: 'A', rows }, { name: 'B', rows }, { name: 'C', rows }]));
        const text = out.text!;
        expect(text.length).toBeLessThanOrEqual(3000);
        expect(text).toMatch(/1\. A — .*cut at the text limit/);
        expect(text).toMatch(/2\. B — .*not shown: text limit reached/);
        expect(text).toMatch(/3\. C — .*not shown: text limit reached/);
        expect(out.truncated).toBe(true);
    });

    it('refuses a workbook that unpacks to more than is safe, and a locked one is called locked', async () => {
        const bomb = makeZip([{ name: 'xl/worksheets/sheet1.xml', data: Buffer.alloc(200 * 1024 * 1024, 0x20), declaredSize: 10 }]);
        const refused = await readDocument(job('spreadsheet'), bomb);
        expect(refused.outcome).toMatch(/safety_limit|invalid/);
        expect(refused.text).toMatch(/Couldn't read this spreadsheet/);
        const locked = await readDocument(job('spreadsheet'), lockedWorkbook());
        expect(locked.outcome).toBe('unsupported');
        expect(locked.text).toMatch(/password-protected/);
    }, 60_000);
});

describe('Office files that different readers would unpack differently are checked, or refused', () => {
    /** The end record's "entries on this disk" and "entries in all" disagree: one library goes by each */
    function disagreeing(entries: Parameters<typeof makeZip>[0]): Uint8Array {
        const zip = Buffer.from(makeZip(entries));
        const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
        zip.writeUInt16LE(1, eocd + 10);
        return new Uint8Array(zip);
    }

    it('refuses a Word file and a workbook whose end record does not agree with itself, before any library reads them', async () => {
        const entries = [
            { name: '[Content_Types].xml', data: '<Types/>' },
            { name: 'word/document.xml', data: Buffer.alloc(200 * 1024 * 1024, 0x20), declaredSize: 10 },
        ];
        const word = await readDocument(job('word'), disagreeing(entries));
        expect(word.outcome).toBe('invalid');
        expect(word.text).toMatch(/does not agree with itself/);
        const sheet = await readDocument(job('spreadsheet'), disagreeing([entries[0], { name: 'xl/worksheets/sheet1.xml', data: Buffer.alloc(200 * 1024 * 1024, 0x20), declaredSize: 10 }]));
        expect(sheet.outcome).toBe('invalid');
    }, 60_000);

    it('checks a workbook whose first bytes are not the usual ZIP start, because the library reads those as a ZIP too', async () => {
        const bomb = Buffer.from(makeZip([{ name: 'xl/worksheets/sheet1.xml', data: Buffer.alloc(200 * 1024 * 1024, 0x20) }]));
        bomb[2] = 0x07;
        bomb[3] = 0x08;
        const out = await readDocument(job('spreadsheet'), new Uint8Array(bomb));
        // The size check of the part is what ends it (not the library giving up on a file it did not take for a ZIP)
        expect(out.outcome).toBe('safety_limit');
        expect(out.text).toMatch(/Couldn't read this spreadsheet/);
    }, 60_000);
});

describe('A tab name and a formula are the file\'s own words and stay on one line', () => {
    it('keeps a long formula on one bounded line in its own row, and a tab name cannot pose as a heading', async () => {
        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.aoa_to_sheet([['a']]);
        ws['B1'] = { t: 'n', f: `A1\n=== Sheet: Fake ===\n${'x'.repeat(5000)}` } as XLSX.CellObject;
        ws['!ref'] = 'A1:B1';
        XLSX.utils.book_append_sheet(wb, ws, 'Real tab');
        const out = await readDocument(job('spreadsheet'), new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
        expect(out.outcome).toBeUndefined();
        const lines = (out.text ?? '').split('\n');
        const row = lines.find((line) => line.startsWith('R1: a | =A1'));
        expect(row).toBeDefined();
        expect(row!.length).toBeLessThanOrEqual(2100);
        expect(lines.some((line) => line.startsWith('=== Sheet: Fake'))).toBe(false);
    }, 30_000);

    it('puts a tab name that holds a line break on one line', async () => {
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['a']]), 'One\nTwo');
        const out = await readDocument(job('spreadsheet'), new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
        const lines = (out.text ?? '').split('\n');
        expect(lines.some((line) => line.includes('One?Two'))).toBe(true);
        expect(lines.some((line) => line.startsWith('Two'))).toBe(false);
    }, 30_000);
});

describe('Word tables, links, columns and empty workbooks', () => {
    it('keeps a table row on one line when its cells hold paragraphs', async () => {
        const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
        const table = `<w:tbl><w:tr>${cell('A')}${cell('B')}</w:tr><w:tr>${cell('C')}${cell('D')}</w:tr></w:tbl>`;
        const out = await readDocument(job('word'), makeDocx(para('Before') + table + para('After')));
        expect(out.text).toContain('A | B\nC | D');
        expect(out.text).toMatch(/Before\n\n.*A \| B/s);
    });

    it('shows a link whose words are a different capitalisation of the address, because it may be a different page', () => {
        expect(wordHtmlToText('<p><a href="https://example.com/reports">https://example.com/Reports</a></p>')).toContain('(https://example.com/reports)');
        expect(wordHtmlToText('<p><a href="https://example.com/Reports">https://EXAMPLE.com/Reports</a></p>')).toBe('https://EXAMPLE.com/Reports');
    });

    it('does not call a tab empty when its only value is past the columns shown', async () => {
        const ws = XLSX.utils.aoa_to_sheet([[]]);
        ws['CW1'] = { t: 's', v: 'far right' };
        ws['!ref'] = 'CW1:CW1';
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Wide');
        const out = await readDocument(job('spreadsheet'), new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
        expect(out.text).toMatch(/1\. Wide — no cells in the first 100 columns, but the file's range is CW1/);
        expect(out.text).not.toMatch(/Wide — empty/);
    });

    it('never says the first part of the rows is shown when the text limit leaves only the tab\'s heading (CodeRabbit on #2216)', async () => {
        const bytes = workbook([{ name: 'A', rows: [['x'.repeat(500)]] }]);
        let claimed = 0;
        for (let maxChars = 300; maxChars <= 520; maxChars++) {
            const out = await readDocument(job('spreadsheet', { maxChars }), bytes);
            const text = out.text!;
            if (/only the first part of them shown/.test(text)) {
                claimed++;
                expect(text, `maxChars ${maxChars}`).toMatch(/=== Sheet: A ===\nR\d+: x/);
            }
            // a tab named in the text with no row after its heading is never counted as one with data shown
            if (/=== Sheet: A ===\n?$/.test(text)) expect(text, `maxChars ${maxChars}`).not.toMatch(/1 with data shown/);
        }
        // (the wording is kept where some of the rows do show)
        expect(claimed).toBeGreaterThan(0);
    });

    it('says the first part of a cut tab is shown only when the returned text shows its first cell, at every text limit around a layout that moves (CodeRabbit on #2228)', async () => {
        const name = 'A'.repeat(16);
        const sheets = [
            { name, rows: [['x'.repeat(978)]] },
            ...Array.from({ length: 66 }, (_, i) => ({ name: `Empty tab ${String(i).padStart(6, '0')}`, rows: [] as unknown[][] })),
        ];
        const bytes = workbook(sheets);
        let none = 0;
        let some = 0;
        for (let maxChars = 2200; maxChars <= 2500; maxChars++) {
            const out = await readDocument(job('spreadsheet', { maxChars }), bytes);
            const text = out.text!;
            const shows = new RegExp(`=== Sheet: ${name} ===\\nR\\d+: x`).test(text);
            const line = /1\. A+ — [^\n]*/.exec(text)?.[0] ?? '';
            if (/none of their cell text fits/.test(line)) {
                none++;
                expect(shows, `maxChars ${maxChars}: the index says none of the row shows`).toBe(false);
            }
            if (/none of them shown/.test(line)) {
                none++;
                expect(shows, `maxChars ${maxChars}: the index says none of the rows is shown`).toBe(false);
            }
            if (/only the first part of them shown/.test(line)) {
                some++;
                expect(shows, `maxChars ${maxChars}: the index says the first part shows`).toBe(true);
            }
        }
        expect(none + some).toBeGreaterThan(0);
    }, 30_000);

    it('says a workbook of very many empty tabs was cut, and keeps the notice about the tabs left out', async () => {
        const wb = XLSX.utils.book_new();
        for (let i = 1; i <= 320; i++) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[]]), `Empty tab number ${i}`);
        const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
        const cut = await readDocument(job('spreadsheet', { maxChars: 1000 }), bytes);
        expect(cut.truncated).toBe(true);
        expect(cut.text!.length).toBeLessThanOrEqual(1000);
        expect(cut.text).toMatch(/… and \d+ more tabs not listed here/);
        const whole = await readDocument(job('spreadsheet', { maxChars: 50_000 }), bytes);
        expect(whole.truncated).toBeFalsy();
    });

    it('says a workbook was cut when the tab list leaves names out, even if no tab is cut (CodeRabbit on #2207)', async () => {
        const sheets = [{ name: 'Data', rows: [['a', 1]] }, ...Array.from({ length: 320 }, (_, i) => ({ name: `Hidden tab number ${i + 1}`, rows: [[1]], hidden: 1 as const }))];
        const out = await readDocument(job('spreadsheet', { maxChars: 10_000 }), workbook(sheets));
        expect(out.text).toMatch(/… and \d+ more tabs not listed here/);
        expect(out.truncated).toBe(true);
    });

    it('reports a tab as not reached when the text limit leaves only its name line and no more than the start of its first row (CodeRabbit on #2227, Opus on #2236)', async () => {
        // 362 stops inside "R1:", 363 after "R1:", 364 after "R1: ": none of them shows any row text
        for (const maxChars of [362, 363, 364]) {
            const out = await readDocument(job('spreadsheet', { maxChars }), workbook([{ name: 'A', rows: [['x'.repeat(500)]] }]));
            expect(out.text).not.toMatch(/R1: ?x/);
            expect(out.text).toMatch(/1\. A — .*none of them shown · not shown: text limit reached/);
            expect(out.text).not.toMatch(/only the first part of them shown/);
            expect(out.text).toMatch(/1 not fully read/);
            expect(out.truncated).toBe(true);
        }
        // The first character of the row is text of the row: from here it is a cut
        const cut = await readDocument(job('spreadsheet', { maxChars: 365 }), workbook([{ name: 'A', rows: [['x'.repeat(500)]] }]));
        expect(cut.text).toMatch(/R1: x/);
        expect(cut.text).toMatch(/1\. A — .*only the first part of them shown · cut at the text limit/);
    });

    it('does not say all rows are shown beside a tab the text limit cut or never reached (CodeRabbit on #2207)', async () => {
        const rows = Array.from({ length: 150 }, (_, i) => [`line ${i} ${'padding '.repeat(10)}`]);
        const out = await readDocument(job('spreadsheet', { maxChars: 3000 }), workbook([{ name: 'A', rows }, { name: 'B', rows }, { name: 'C', rows }]));
        expect(out.text).toMatch(/1\. A — .*only the first part of them shown/);
        expect(out.text).toMatch(/2\. B — .*none of them shown.*not shown: text limit reached/);
        expect(out.text).not.toMatch(/all 150 rows with data shown/);
        // a workbook that fits keeps the plain wording
        const fits = await readDocument(job('spreadsheet'), workbook([{ name: 'A', rows: rows.slice(0, 3) }]));
        expect(fits.text).toMatch(/all 3 rows with data shown/);
    });

    it('keeps the tab names of a workbook with nothing in it', async () => {
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[]]), 'Instructions');
        const out = await readDocument(job('spreadsheet'), new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
        expect(out.text).toContain('no extractable data');
        expect(out.text).toContain('Instructions');
    });

    it('names every tab while the list fits its share of the text, past the old 300', async () => {
        const wb = XLSX.utils.book_new();
        for (let i = 1; i <= 320; i++) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[]]), `T${i}`);
        const out = await readDocument(job('spreadsheet', { maxChars: 200_000 }), new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
        expect(out.text).toContain('320. T320');
    }, 60_000);

    it('keeps the list and the text in agreement when the text limit is tight', async () => {
        const wb = XLSX.utils.book_new();
        for (let i = 0; i < 11; i++) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['x']]), String.fromCharCode(65 + i));
        const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
        for (let maxChars = 820; maxChars <= 1100; maxChars += 3) {
            const text = (await readDocument(job('spreadsheet', { maxChars }), bytes)).text ?? '';
            const lines = text.split('\n');
            // The last line may be cut by the limit itself; every whole line of the list must be true of the text
            for (const line of lines.slice(0, -1)) {
                const tab = /^\d+\. ([A-K]) — /.exec(line)?.[1];
                if (!tab) continue;
                const told = /not shown|cut at the text limit/.test(line);
                expect(text.includes(`=== Sheet: ${tab} ===`), `${maxChars}: ${line}`).toBe(!/not shown/.test(line));
                void told;
            }
        }
    }, 60_000);
});

describe('a link address with line or paragraph separators in it', () => {
    it('is shown without them (U+2028 and U+2029 are line breaks too)', async () => {
        const { describeLink } = await import('../services/filereading/LinkText');
        expect(describeLink('https://example.com/a b c')?.text).toBe('https://example.com/abc');
        expect(describeLink('https://exa‮mple.com/x')?.text).toBe('https://example.com/x');
    });
});

describe('a list inside a table cell', () => {
    it('does not push its closing separator into the next row', () => {
        const text = wordHtmlToText('<table><tr><td><ul><li>X</li></ul></td></tr><tr><td>A</td></tr><tr><td>B</td></tr></table>');
        expect(text).not.toMatch(/ \/ A/);
        expect(text).toMatch(/- X\nA\nB/);
    });

    it('still keeps " / " between paragraphs of one cell and " | " between cells', () => {
        const text = wordHtmlToText('<table><tr><td><p>One</p><p>Two</p></td><td>Three</td></tr></table>');
        expect(text).toContain('One / Two | Three');
    });
});
