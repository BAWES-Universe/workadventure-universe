/**
 * A PDF inside a ZIP is under the ZIP's size limit like the files beside it: what it unpacks to is counted in the archive's
 * total, the files left out for size are named, and the sizes are the ones Orbit's Limits page sends.
 */
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readBotLimits } from '../ai/types';
import { readDocument } from '../services/filereading/DocumentReaders';
import { setZipSizeLimits, zipSizeLimits } from '../services/filereading/limits';
import { meterPdf } from '../services/filereading/PdfSize';
import { ByteBudget } from '../services/filereading/ZipInspector';
import type { ReadJob, ZipSizeLimits } from '../services/filereading/types';
import { makeZip } from './helpers/office';

const MiB = 1024 * 1024;

const job = (zip?: ZipSizeLimits): ReadJob => ({ kind: 'archive', mimeType: 'application/zip', maxChars: 50_000, timeLimitMs: 30_000, zip });

type Wrap = 'flate' | 'ascii85';

function ascii85(data: Buffer): Buffer {
    let out = '';
    for (let i = 0; i < data.length; i += 4) {
        const group = Buffer.alloc(4);
        const taken = data.copy(group, 0, i, i + 4);
        let value = group.readUInt32BE(0);
        const digits = new Array<string>(5);
        for (let d = 4; d >= 0; d--) {
            digits[d] = String.fromCharCode((value % 85) + 0x21);
            value = Math.floor(value / 85);
        }
        out += digits.join('').slice(0, taken + 1);
    }
    return Buffer.from(`${out}~>`, 'latin1');
}

/**
 * A one-page PDF with the given line of text, its page content packed and padded to `unpacked` bytes, and optionally a picture
 * object that unpacks to `picture` bytes.
 */
function packedPdf(text: string, unpacked: number, options: { wrap?: Wrap; picture?: number } = {}): Buffer {
    const line = `BT /F1 18 Tf 20 100 Td (${text}) Tj ET`;
    const content = Buffer.alloc(Math.max(unpacked, line.length), 0x20);
    content.write(line, 0, 'latin1');
    const packed = deflateSync(content);
    const body = options.wrap === 'ascii85' ? ascii85(packed) : packed;
    const filter = options.wrap === 'ascii85' ? '[ /ASCII85Decode /FlateDecode ]' : '/FlateDecode';
    const objects: (string | Buffer)[][] = [
        ['<< /Type /Catalog /Pages 2 0 R >>'],
        ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        ['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'],
        [`<< /Filter ${filter} /Length ${body.length} >>\nstream\n`, body, '\nendstream'],
        ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    ];
    if (options.picture) {
        const pixels = deflateSync(Buffer.alloc(options.picture));
        objects.push([`<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /Filter /FlateDecode /Length ${pixels.length} >>\nstream\n`, pixels, '\nendstream']);
    }
    const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
    let length = parts[0].length;
    const offsets: number[] = [];
    const push = (piece: string | Buffer) => {
        const bytes = typeof piece === 'string' ? Buffer.from(piece, 'latin1') : piece;
        parts.push(bytes);
        length += bytes.length;
    };
    objects.forEach((pieces, i) => {
        offsets.push(length);
        push(`${i + 1} 0 obj\n`);
        pieces.forEach(push);
        push('\nendobj\n');
    });
    const xref = length;
    push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
    return Buffer.concat(parts);
}

/** How much the meter charges for a PDF. */
async function metered(pdf: Buffer): Promise<number> {
    let total = 0;
    const budget = new ByteBudget(1024 * MiB);
    const charge = budget.charge.bind(budget);
    budget.charge = (bytes: number) => {
        total += bytes;
        charge(bytes);
    };
    await meterPdf(pdf, budget, new ByteBudget(1024 * MiB), Date.now() + 30_000);
    return total;
}

const read = async (entries: Parameters<typeof makeZip>[0], zip?: ZipSizeLimits) => readDocument(job(zip), makeZip(entries));

describe('what a PDF unpacks to', () => {
    it('counts its packed page content, also behind ASCII85', async () => {
        expect(await metered(packedPdf('hello', 3 * MiB))).toBe(3 * MiB);
        expect(await metered(packedPdf('hello', 3 * MiB, { wrap: 'ascii85' }))).toBe(3 * MiB);
    });

    it('does not count pictures, which reading text never unpacks', async () => {
        expect(await metered(packedPdf('hello', MiB, { picture: 20 * MiB }))).toBe(MiB);
    });

    it('counts nothing for a plain or damaged PDF, and does not fail on it', async () => {
        expect(await metered(Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 2 >>\nstream\nhi\nendstream\nendobj', 'latin1'))).toBe(0);
        expect(await metered(Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n\x78\x9c\xff\xff\xff\xff', 'latin1'))).toBe(0);
    });
});

describe('a PDF inside a ZIP is under the ZIP\'s size limit', () => {
    const limits = { maxTotalBytes: 4 * MiB, maxMemberBytes: 5 * MiB };

    it('reads a packed PDF that fits', async () => {
        const out = await read([{ name: 'fits.pdf', data: packedPdf('a short report', 2 * MiB) }], limits);
        expect(out.text).toContain('a short report');
        expect(out.text).not.toContain('Skipped because of the ZIP size limit');
    }, 30_000);

    it('skips one that unpacks past the total and names it; the files around it are still read', async () => {
        const out = await read(
            [
                { name: 'first.txt', data: 'kept words' },
                { name: 'huge.pdf', data: packedPdf('never read', 8 * MiB) },
                { name: 'after.txt', data: 'still read' },
            ],
            limits
        );
        expect(out.text).toContain('kept words');
        expect(out.text).not.toContain('never read');
        expect(out.text).toContain('[2] huge.pdf — not read: it unpacks to more than the limit for this archive');
        expect(out.text).toContain('still read');
        expect(out.text).toContain('Skipped because of the ZIP size limit: [2] huge.pdf. Tell the person which files were not read.');
    }, 30_000);

    it('adds PDFs up: two that each fit are past the total together', async () => {
        const out = await read(
            [
                { name: 'one.pdf', data: packedPdf('the first one', 3 * MiB) },
                { name: 'two.pdf', data: packedPdf('the second one', 3 * MiB) },
            ],
            limits
        );
        expect(out.text).toContain('the first one');
        expect(out.text).not.toContain('the second one');
        expect(out.text).toContain('Skipped because of the ZIP size limit: [2] two.pdf.');
    }, 30_000);

    it('uses the size it is given: the same files are all read when the limit is raised', async () => {
        const out = await read(
            [
                { name: 'one.pdf', data: packedPdf('the first one', 3 * MiB) },
                { name: 'two.pdf', data: packedPdf('the second one', 3 * MiB) },
            ],
            { maxTotalBytes: 10 * MiB }
        );
        expect(out.text).toContain('the second one');
    }, 30_000);

    it('names a file over the one-file size too', async () => {
        const out = await read([{ name: 'big.txt', data: 'x'.repeat(2 * MiB) }, { name: 'ok.txt', data: 'fine' }], { maxMemberBytes: MiB });
        expect(out.text).toContain('not read: over the 1 MiB limit for one file inside an archive');
        expect(out.text).toContain('Skipped because of the ZIP size limit: [1] big.txt.');
    });
});

/** A PDF of the given objects (numbered from 1), with no cross-reference table: enough to measure, and pdf.js rebuilds one. */
function pdfOf(...objects: (string | [string, Buffer])[]): Buffer {
    return Buffer.concat([
        Buffer.from('%PDF-1.5\n', 'latin1'),
        ...objects.flatMap((object, i) =>
            typeof object === 'string'
                ? [Buffer.from(`${i + 1} 0 obj\n${object}\nendobj\n`, 'latin1')]
                : [Buffer.from(`${i + 1} 0 obj\n<< ${object[0]} /Length ${object[1].length} >>\nstream\n`, 'latin1'), object[1], Buffer.from('\nendstream\nendobj\n', 'latin1')]
        ),
    ]);
}

/** Page text that unpacks to `size` bytes, packed `layers` times. */
function pageText(size: number, layers = 1, words = 'hidden words'): Buffer {
    let data = Buffer.alloc(size, 0x20);
    data.write(`BT /F1 18 Tf 20 100 Td (${words}) Tj ET`, 0, 'latin1');
    for (let i = 0; i < layers; i++) data = deflateSync(data);
    return data;
}

const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const PAGES = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
const page = (contents: string) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${contents} >>`;

describe('the ways around the count', () => {
    const limits = { maxTotalBytes: 10 * MiB };
    const both = async (pdf: Buffer) => read([{ name: 'odd.pdf', data: pdf }, { name: 'z.txt', data: 'the file after' }], limits);
    const refused = async (pdf: Buffer) => {
        const out = await both(pdf);
        expect(out.text).toContain('[1] odd.pdf — not read: it unpacks to more than the limit for this archive');
        expect(out.text).toContain('the file after');
    };

    it.each([
        ['labelled as a picture', '/Subtype /Image /Filter /FlateDecode', 1],
        ['labelled only in a comment', '/Filter /FlateDecode % /Subtype /Image\n', 1],
        ['labelled as an attached file', '/Type /EmbeddedFile /Filter /FlateDecode', 1],
        ['packed twice', '/Filter [ /FlateDecode /FlateDecode ]', 2],
        ['packed twice and labelled', '/Subtype /Image /Filter [ /FlateDecode /FlateDecode ]', 2],
    ])('page text %s still counts', async (_, dictionary, layers) => {
        await refused(pdfOf(CATALOG, PAGES, page('4 0 R'), [dictionary, pageText(60 * MiB, layers)]));
    }, 30_000);

    it('follows a page\'s contents through an array object, and through an object stream', async () => {
        const picture: [string, Buffer] = ['/Subtype /Image /Filter /FlateDecode', pageText(60 * MiB)];
        await refused(pdfOf(CATALOG, PAGES, page('5 0 R'), picture, '[ 4 0 R ]'));
        const inside = [page('5 0 R'), '[4 0 R]'];
        const header = `3 0 6 ${inside[0].length + 1} `;
        const stored = deflateSync(Buffer.from(`${header}${inside[0]} ${inside[1]}`.replace('/Contents 5 0 R', '/Contents 6 0 R'), 'latin1'));
        await refused(pdfOf(CATALOG, PAGES, 'null', picture, [`/Type /ObjStm /N 2 /First ${header.length} /Filter /FlateDecode`, stored]));
    }, 30_000);

    it('counts a stream once for each time a page lists it', async () => {
        const pdf = pdfOf(CATALOG, PAGES, page(`[ ${'4 0 R '.repeat(15)}]`), ['/Filter /FlateDecode', pageText(MiB)]);
        expect(await metered(pdf)).toBe(15 * MiB);
    });

    it('sees through ASCIIHex, and through filter names written with escapes', async () => {
        const hex = Buffer.from(`${pageText(2 * MiB).toString('hex')}>`, 'latin1');
        expect(await metered(pdfOf(['/Filter [ /ASCIIHexDecode /FlateDecode ]', hex]))).toBe(2 * MiB);
        expect(await metered(pdfOf(['/Filter [ /#41SCII85Decode /FlateDecode ]', ascii85(pageText(2 * MiB))]))).toBe(2 * MiB);
    });

    it('does not count an attached file in the total, so a PDF that carries one is read with what follows it', async () => {
        const pdf = pdfOf(CATALOG, PAGES, page('4 0 R'), ['/Filter /FlateDecode', pageText(100, 1, 'an invoice')], ['/Type /EmbeddedFile /Filter /FlateDecode', deflateSync(Buffer.alloc(12 * MiB))]);
        const out = await both(pdf);
        expect(out.text).toContain('the file after');
        expect(out.text).not.toContain('Skipped because of the ZIP size limit');
        expect(await metered(pdf)).toBeLessThan(MiB);
    }, 30_000);

    it('bounds pictures and attached files by a total of their own, and charges neither when one does not fit', async () => {
        const pdf = pdfOf(['/Filter /FlateDecode', pageText(MiB)], ['/Subtype /Image /Filter /FlateDecode', deflateSync(Buffer.alloc(8 * MiB))]);
        const total = new ByteBudget(100 * MiB);
        const unread = new ByteBudget(4 * MiB);
        await expect(meterPdf(pdf, total, unread, Date.now() + 30_000)).rejects.toMatchObject({ outcome: 'safety_limit' });
        expect([total.spent, unread.spent]).toEqual([0, 0]);
    });
});

describe('the sizes from Orbit', () => {
    it('are taken only when Orbit sends them', () => {
        expect(readBotLimits({ replyTokens: 100 }).zipTotalBytes).toBeUndefined();
        expect(readBotLimits({ zipTotalBytes: 100 * MiB, zipFileBytes: 'a lot' })).toMatchObject({ zipTotalBytes: 100 * MiB });
        expect(readBotLimits({ zipFileBytes: 'a lot' }).zipFileBytes).toBeUndefined();
    });

    it('keeps the last good size, and ignores one outside what the server can take', () => {
        setZipSizeLimits({ zipTotalBytes: 100 * MiB, zipFileBytes: 10 * MiB });
        setZipSizeLimits({});
        setZipSizeLimits({ zipTotalBytes: 4096 * MiB, zipFileBytes: 0 });
        expect(zipSizeLimits()).toEqual({ maxTotalBytes: 100 * MiB, maxMemberBytes: 10 * MiB });
    });
});
