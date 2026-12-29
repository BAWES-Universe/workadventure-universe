/**
 * Files read the way the bot server reads them: through FileParser, the parser pool and a real parser process (not in the test's own
 * process). Shows that what a person's Brick is told is the same whether a file is read inline or in the process, that the protective
 * outcomes reach the Brick as plain words, and that ZIP reading can be switched off on its own.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { join } from 'node:path';
import * as XLSX from 'xlsx';

const { mockResolve4, mockResolve6 } = vi.hoisted(() => ({
    mockResolve4: vi.fn().mockResolvedValue(['1.2.3.4']),
    mockResolve6: vi.fn().mockResolvedValue(['2001:db8::1']),
}));
vi.mock('dns/promises', () => ({ resolve4: mockResolve4, resolve6: mockResolve6 }));

import { FileParser } from '../services/FileParser';
import { readDocument } from '../services/filereading/DocumentReaders';
import { childEnvironment, inlineExecutor, ParserPool, processExecutor, type PoolConfig } from '../services/filereading/ParserPool';
import { READ_LIMITS, setZipSizeLimits } from '../services/filereading/limits';
import { installPdfMeter } from '../services/filereading/PdfSize';
import { linkPara, makeDocx, makePdf, makeZip, oleBytes, oneBlock, para } from './helpers/office';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

function serve(bytes: Uint8Array) {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
        let done = false;
        return {
            ok: true,
            status: 200,
            headers: new Map(),
            body: {
                getReader: () => ({
                    read: async () => (done ? { done: true, value: undefined } : ((done = true), { done: false, value: bytes })),
                    cancel: async () => undefined,
                }),
            },
        };
    });
}

function sheet(): Uint8Array {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Name', 'Score'], ['Ada', 91]]), 'Scores');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Empty');
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}

const fixture = (name: string) => join(__dirname, 'fixtures', 'parser', name);
const base = (): PoolConfig => ({ ...ParserPool.configFromEnvironment(), executor: processExecutor() });

describe('files read in a parser process', () => {
    beforeAll(() => {
        ParserPool.useForTests(new ParserPool(base()));
        // Some tests read the same file here too, plain PDF first: the PDF size count has to be in before any PDF is read
        installPdfMeter();
    });
    afterAll(() => {
        // The other tests read in their own process
        ParserPool.useForTests(new ParserPool({ ...ParserPool.configFromEnvironment(), executor: inlineExecutor(readDocument) }));
    });
    beforeEach(() => {
        globalThis.fetch = vi.fn();
        delete process.env.BOT_ZIP_READING;
    });

    const files: Array<[string, string, () => Uint8Array]> = [
        ['a Word file with a link', DOCX, () => makeDocx(para('Intro') + linkPara('See ', 'the plan', 'rId1'), { rId1: 'https://example.com/plan' })],
        ['a workbook', XLSX_MIME, sheet],
        ['a PDF', 'application/pdf', () => makePdf('Hello from a PDF page')],
        ['a legacy Word file', 'application/msword', () => oleBytes()],
        [
            'a ZIP of a Word file, a workbook, a PDF and text',
            'application/zip',
            () =>
                makeZip([
                    { name: 'a.docx', data: Buffer.from(makeDocx(para('Inside the zip'))) },
                    { name: 'b.xlsx', data: Buffer.from(sheet()) },
                    { name: 'c.pdf', data: Buffer.from(makePdf('Page text in the zip')) },
                    { name: 'd.txt', data: 'notes' },
                ]),
        ],
    ];

    it.each(files)('gives the same words in the parser process as in the test process: %s', async (_name, mime, make) => {
        const bytes = make();
        serve(bytes);
        const viaProcess = await FileParser.parseFile('https://cdn.example.com/f', mime, 50_000);
        const inline = await readDocument(
            { kind: mime === DOCX || mime === 'application/msword' ? 'word' : mime === XLSX_MIME ? 'spreadsheet' : mime === 'application/pdf' ? 'pdf' : 'archive', mimeType: mime, maxChars: 50_000, timeLimitMs: 36_000 },
            bytes
        );
        expect(viaProcess.text).toBe(inline.text);
        expect(viaProcess.summary).toBe(inline.summary);
        expect(viaProcess.truncated).toBe(inline.truncated);
        expect(viaProcess.type).toBe('document');
        expect(viaProcess.text).not.toBe(undefined);
    }, 30_000);

    it('reads every file inside a ZIP, a PDF among them, in the parser process', async () => {
        serve(files[4][2]());
        const out = await FileParser.parseFile('https://cdn.example.com/f.zip', 'application/zip', 50_000);
        expect(out.text).toContain('=== [1/4] a.docx (Word) ===\nInside the zip');
        expect(out.text).toContain('Ada | 91');
        expect(out.text).toMatch(/Page text in the zip/);
        expect(out.metadata).toMatchObject({ entryCount: 4, entriesRead: 4 });
    }, 30_000);

    it('holds what a PDF inside a ZIP unpacks to to the ZIP size, in the parser process', async () => {
        // A page whose packed content unpacks to 8 MiB
        const content = Buffer.alloc(8 * 1024 * 1024, 0x20);
        content.write('BT ET', 0, 'latin1');
        const packed = deflateSync(content);
        const big = Buffer.concat([
            Buffer.from(
                `%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`,
                'latin1'
            ),
            packed,
            Buffer.from('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF', 'latin1'),
        ]);
        setZipSizeLimits({ zipTotalBytes: 4 * 1024 * 1024 });
        try {
            serve(
                makeZip([
                    { name: 'big.pdf', data: big },
                    { name: 'small.pdf', data: Buffer.from(makePdf('A small page')) },
                ])
            );
            const out = await FileParser.parseFile('https://cdn.example.com/f.zip', 'application/zip', 50_000);
            expect(out.text).toMatch(/\[1\] big\.pdf — not read: it is \d+ KB, and reading it would go past the 4 MB limit for the whole ZIP/);
            expect(out.text).toContain('A small page');
        } finally {
            setZipSizeLimits({ zipTotalBytes: READ_LIMITS.zip.maxTotalBytes });
        }
    }, 30_000);

    it('names a PDF with one enormous block for its size, though the process runs out of room first', async () => {
        const packed = oneBlock(700 * 1024 * 1024);
        const pdf = Buffer.concat([
            Buffer.from(
                `%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`,
                'latin1'
            ),
            packed,
            Buffer.from('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF', 'latin1'),
        ]);
        serve(makeZip([{ name: 'vast.pdf', data: pdf }]));
        const out = await FileParser.parseFile('https://cdn.example.com/f.zip', 'application/zip', 50_000);
        expect(out.text).toMatch(/\[1\] vast\.pdf — not read: it is [\d.]+ (KB|MB), and reading it would go past the 50 MB limit for the whole ZIP/);
    }, 60_000);

    it.runIf(existsSync('/proc/self/status'))('keeps the parser process its memory: the PDF library does not take a gigabyte of it by loading', () => {
        // The process's own start, then the library as a read loads it, then how much of the memory limit is taken (kB)
        const script = join(__dirname, '..', 'services', 'filereading', 'parserChild.cjs');
        const taken = execFileSync(
            process.execPath,
            ['-e', `require(${JSON.stringify(script)}); require('pdf-parse'); process.stdout.write(require('fs').readFileSync('/proc/self/status', 'utf8').match(/VmData:\\s+(\\d+)/)[1]); process.exit(0)`],
            { cwd: join(__dirname, '..'), env: childEnvironment() }
        );
        expect(Number(taken.toString())).toBeLessThan(600 * 1024);
    }, 30_000);

    it('reads ten small files of one message, none told "busy" on an idle server', async () => {
        for (let i = 0; i < 10; i++) serve(makeDocx(para(`file number ${i}`)));
        const outs = await Promise.all(
            Array.from({ length: 10 }, (_, i) => FileParser.parseFile(`https://cdn.example.com/${i}.docx`, DOCX, 1000, { owner: 'one-bot', priority: 'interactive' }))
        );
        expect(outs.map((out) => out.outcome)).toEqual(Array(10).fill(undefined));
        expect(outs.every((out) => /^file number \d$/.test(out.text ?? ''))).toBe(true);
    }, 60_000);

    it('reads a presentation in the process too (unchanged readers)', async () => {
        const deck = makeZip([
            { name: '[Content_Types].xml', data: '<Types/>' },
            {
                name: 'ppt/slides/slide1.xml',
                data: '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Bullet text</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
            },
        ]);
        serve(deck);
        const out = await FileParser.parseFile('https://cdn.example.com/f.pptx', PPTX, 50_000);
        expect(out.text).toContain('Slide 1');
        expect(out.text).toContain('Bullet text');
    }, 30_000);

    it('switches ZIP reading off on its own, with a plain line, and leaves the other files alone', async () => {
        process.env.BOT_ZIP_READING = 'off';
        const zipped = await FileParser.parseFile('https://cdn.example.com/f.zip', 'application/zip', 50_000);
        expect(zipped.outcome).toBe('unsupported');
        expect(zipped.text).toMatch(/reading ZIP files is switched off for now/);
        expect(globalThis.fetch).not.toHaveBeenCalled();
        serve(makeDocx(para('still read')));
        expect((await FileParser.parseFile('https://cdn.example.com/f.docx', DOCX, 50_000)).text).toBe('still read');
    }, 30_000);

    describe('what the Brick is told when the reader protects the server', () => {
        const withExecutor = (script: string, over: Record<string, number> = {}) =>
            ParserPool.useForTests(new ParserPool({ ...base(), executor: processExecutor({ script: fixture(script), timeoutMs: 800, memoryBytes: 256 * 1024 * 1024, watchEveryMs: 25, ...over }) }));
        afterAll(() => ParserPool.useForTests(new ParserPool(base())));

        it('a read that ran out of time says so, and does not say the file is too big', async () => {
            withExecutor('spin.cjs');
            serve(makeDocx(para('x')));
            const out = await FileParser.parseFile('https://cdn.example.com/f.docx', DOCX, 1000);
            expect(out.outcome).toBe('timeout');
            expect(out.text).toMatch(/took longer than the time allowed. That is not a sign the file is too big/);
        }, 20_000);

        it.skipIf(!['/usr/bin/prlimit', '/bin/prlimit'].some((path) => existsSync(path)) && !existsSync('/proc/self/statm'))('a read that hit the memory limit says it needs more memory than is safe', async () => {
            withExecutor('hog.cjs', { timeoutMs: 15_000 });
            serve(makeDocx(para('x')));
            const out = await FileParser.parseFile('https://cdn.example.com/f.docx', DOCX, 1000);
            expect(out.outcome).toBe('safety_limit');
            expect(out.text).toMatch(/more memory than is safe/);
        }, 30_000);

        it('a full pool says busy, before the file is downloaded, and the file is never read on this thread', async () => {
            ParserPool.useForTests(new ParserPool({ ...base(), maxTickets: 1, executor: processExecutor({ script: fixture('slow.cjs') }) }));
            serve(makeDocx(para('first')));
            const first = FileParser.parseFile('https://cdn.example.com/a.docx', DOCX, 1000);
            // The first read holds the only ticket once its download has started: wait for that, not for a guessed time
            await vi.waitFor(() => expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1), { timeout: 5000 });
            const second = await FileParser.parseFile('https://cdn.example.com/b.docx', DOCX, 1000);
            expect(second.outcome).toBe('busy');
            expect(second.text).toMatch(/busy just now.*try again in a moment/);
            // Only the first was downloaded
            expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
            expect((await first).text).toBe('slow done');
        }, 20_000);

        it('a reader that stops without an answer is told as a crash, not a bad file', async () => {
            withExecutor('crash.cjs');
            serve(makeDocx(para('x')));
            const out = await FileParser.parseFile('https://cdn.example.com/f.docx', DOCX, 1000);
            expect(out.outcome).toBe('crashed');
            expect(out.text).not.toMatch(/damaged|not a valid/);
        }, 20_000);
    });
});
