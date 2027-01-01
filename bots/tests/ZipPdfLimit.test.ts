/**
 * A PDF inside a ZIP is under the ZIP's size limit like the files beside it: what it unpacks to is counted in the archive's
 * total, the files left out for size are named, and the sizes are the ones Orbit's Limits page sends.
 */
import { deflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { readBotLimits } from '../ai/types';
import { readDocument } from '../services/filereading/DocumentReaders';
import { setZipSizeLimits, zipSizeLimits } from '../services/filereading/limits';
import { readPdf } from '../services/filereading/PdfReader';
import { meterPdf } from '../services/filereading/PdfSize';
import { ByteBudget } from '../services/filereading/ZipInspector';
import type { ReadJob, ZipSizeLimits } from '../services/filereading/types';
import { makeZip, oneBlock } from './helpers/office';

const MiB = 1024 * 1024;

const job = (zip?: ZipSizeLimits): ReadJob => ({
    kind: 'archive',
    mimeType: 'application/zip',
    maxChars: 50_000,
    timeLimitMs: 30_000,
    zip,
});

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
        [
            '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        ],
        [`<< /Filter ${filter} /Length ${body.length} >>\nstream\n`, body, '\nendstream'],
        ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
    ];
    if (options.picture) {
        const pixels = deflateSync(Buffer.alloc(options.picture));
        objects.push([
            `<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /Filter /FlateDecode /Length ${pixels.length} >>\nstream\n`,
            pixels,
            '\nendstream',
        ]);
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
    push(
        `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
            .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
            .join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
    );
    return Buffer.concat(parts);
}

const readOne = (pdf: Buffer) => () =>
    readPdf(pdf, {
        kind: 'pdf',
        mimeType: 'application/pdf',
        maxChars: 50_000,
        timeLimitMs: 30_000,
    });

/** How much the meter charges for reading a PDF. */
async function metered(pdf: Buffer): Promise<number> {
    const budget = new ByteBudget(1024 * MiB);
    await meterPdf(budget, readOne(pdf));
    return budget.spent;
}

const read = async (entries: Parameters<typeof makeZip>[0], zip?: ZipSizeLimits) =>
    readDocument(job(zip), makeZip(entries));

describe('what a PDF unpacks to', () => {
    it('counts its packed page content, also behind ASCII85', async () => {
        expect(await metered(packedPdf('hello', 3 * MiB))).toBe(3 * MiB);
        // The ASCII85 layer is unpacked too, to the few kilobytes the Flate layer is
        const wrapped = await metered(packedPdf('hello', 3 * MiB, { wrap: 'ascii85' }));
        expect(wrapped).toBeGreaterThanOrEqual(3 * MiB);
        expect(wrapped).toBeLessThan(3.1 * MiB);
    });

    it('does not count pictures, which reading text never unpacks', async () => {
        expect(await metered(packedPdf('hello', MiB, { picture: 20 * MiB }))).toBe(MiB);
    });

    it('counts nothing for a plain or damaged PDF, and does not fail on it', async () => {
        expect(
            await metered(Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 2 >>\nstream\nhi\nendstream\nendobj', 'latin1'))
        ).toBe(0);
        expect(
            await metered(
                Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n\x78\x9c\xff\xff\xff\xff', 'latin1')
            )
        ).toBe(0);
    });
});

describe("a PDF inside a ZIP is under the ZIP's size limit", () => {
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
        expect(out.text).toMatch(
            /\[2\] huge\.pdf — not read: it is \d+ KB, and reading it would go past the 4 MB limit for the whole ZIP/
        );
        expect(out.text).toContain('still read');
        expect(out.text).toMatch(
            /Skipped because of the ZIP size limit: \[2\] huge\.pdf \(\d+ KB; limit 4 MB for the whole ZIP\)\. These files are in the ZIP, only too large to read here: tell the person the name, size and limit/
        );
    }, 30_000);

    it('takes nothing for the file of a PDF left out for what it unpacks to', async () => {
        // 3 MiB as it sits in the ZIP, 8 MiB once unpacked: neither comes out of the 4 MiB
        const heavy = Buffer.concat([packedPdf('never read', 8 * MiB), Buffer.alloc(3 * MiB, 0x20)]);
        const out = await read(
            [
                { name: 'heavy.pdf', data: heavy },
                { name: 'after.txt', data: `still read ${'x'.repeat(2 * MiB)}` },
            ],
            limits
        );
        expect(out.text).toContain('still read');
        expect(out.text).toContain(
            'Skipped because of the ZIP size limit: [1] heavy.pdf (3.1 MB; limit 4 MB for the whole ZIP).'
        );
    }, 30_000);

    it('leaves out alone a PDF whose file is past what is left', async () => {
        const out = await read(
            [
                { name: 'first.txt', data: 'x'.repeat(3 * MiB) },
                { name: 'wide.pdf', data: Buffer.concat([packedPdf('never read', MiB), Buffer.alloc(2 * MiB, 0x20)]) },
                { name: 'after.txt', data: 'still read' },
            ],
            limits
        );
        expect(out.text).toContain('still read');
        expect(out.text).toContain(
            'Skipped because of the ZIP size limit: [2] wide.pdf (2.1 MB; limit 4 MB for the whole ZIP).'
        );
    }, 30_000);

    it('still counts what was read of a damaged PDF', async () => {
        const out = await read(
            [
                { name: 'broken.pdf', data: padded(3 * MiB, '%PDF-1.4') },
                { name: 'after.txt', data: 'x'.repeat(2 * MiB) },
            ],
            limits
        );
        expect(out.text).toContain('[1] broken.pdf — not read: it could not be read');
        expect(out.text).toContain(
            'Skipped because of the ZIP size limit: [2] after.txt (2 MB; limit 4 MB for the whole ZIP).'
        );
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
        expect(out.text).toContain('Skipped because of the ZIP size limit: [2] two.pdf (');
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
        const out = await read(
            [
                { name: 'big.txt', data: 'x'.repeat(2 * MiB) },
                { name: 'ok.txt', data: 'fine' },
            ],
            { maxMemberBytes: MiB }
        );
        expect(out.text).toContain('[1] big.txt — not read: it is 2 MB, over the 1 MB limit for one file inside a ZIP');
        expect(out.text).toContain(
            'Skipped because of the ZIP size limit: [1] big.txt (2 MB; limit 1 MB for one file).'
        );
    });
});

/** A PDF of the given objects (numbered from 1), with no cross-reference table: pdf.js rebuilds one. */
function pdfOf(...objects: (string | [string, Buffer])[]): Buffer {
    const trailer = Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1');
    return Buffer.concat([
        Buffer.from('%PDF-1.5\n', 'latin1'),
        ...objects.map((object, i) => written(i + 1, object)),
        trailer,
    ]);
}

function written(number: number, object: string | [string, Buffer]): Buffer {
    if (typeof object === 'string') return Buffer.from(`${number} 0 obj\n${object}\nendobj\n`, 'latin1');
    const head = `${number} 0 obj\n<< ${object[0]} /Length ${object[1].length} >>\nstream\n`;
    return Buffer.concat([Buffer.from(head, 'latin1'), object[1], Buffer.from('\nendstream\nendobj\n', 'latin1')]);
}

/**
 * A PDF whose objects `inside` are kept in an object stream (with the given words in its dictionary), found through a
 * cross-reference stream. `outer` are written as they are, under the numbers given.
 */
function withObjectStream(
    outer: [number, string | [string, Buffer]][],
    inside: [number, string][],
    words: string
): Buffer {
    let offset = 0;
    const header = inside.map(([number, body]) => {
        const entry = `${number} ${offset}`;
        offset += body.length + 1;
        return entry;
    });
    const first = `${header.join(' ')} `;
    const holder = Math.max(...outer.map(([n]) => n), ...inside.map(([n]) => n)) + 1;
    const packed = deflateSync(Buffer.from(first + inside.map(([, body]) => body).join(' '), 'latin1'));
    const all: [number, string | [string, Buffer]][] = [
        ...outer,
        [holder, [`${words} /N ${inside.length} /First ${first.length} /Filter /FlateDecode`, packed]],
    ];

    const size = holder + 2;
    const table = Buffer.alloc(size * 7);
    const entry = (number: number, type: number, second: number, third: number) => {
        table.writeUInt8(type, number * 7);
        table.writeUInt32BE(second, number * 7 + 1);
        table.writeUInt16BE(third, number * 7 + 5);
    };
    const parts = [Buffer.from('%PDF-1.5\n', 'latin1')];
    let at = parts[0].length;
    for (const [number, object] of all) {
        entry(number, 1, at, 0);
        const bytes = written(number, object);
        parts.push(bytes);
        at += bytes.length;
    }
    inside.forEach(([number], index) => entry(number, 2, holder, index));
    entry(holder + 1, 1, at, 0);
    parts.push(written(holder + 1, [`/Type /XRef /Size ${size} /W [1 4 2] /Root 1 0 R`, table]));
    parts.push(Buffer.from(`startxref\n${at}\n%%EOF`, 'latin1'));
    return Buffer.concat(parts);
}

/** A text of `size` bytes: the given one, then spaces. */
function padded(size: number, text: string): Buffer {
    const data = Buffer.alloc(size, 0x20);
    data.write(text, 0, 'latin1');
    return data;
}

const showing = (words: string) => `BT /F1 18 Tf 20 100 Td (${words}) Tj ET`;

/** Page text that unpacks to `size` bytes, packed `layers` times. */
function pageText(size: number, layers = 1, words = 'hidden words'): Buffer {
    let data = padded(size, showing(words));
    for (let i = 0; i < layers; i++) data = deflateSync(data);
    return data;
}

const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const PAGES = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
const FONTS = `/Font << /F1 ${FONT} >>`;
const page = (contents: string, resources = FONTS) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${contents} /Resources << ${resources} >> >>`;

/** A page that draws object 5, `times` over, with what is given as object 5. */
function drawing(object: [string, Buffer], times = 1): Buffer {
    return pdfOf(
        CATALOG,
        PAGES,
        page('4 0 R', `/XObject << /D 5 0 R >> ${FONTS}`),
        ['', Buffer.from('/D Do '.repeat(times), 'latin1')],
        object
    );
}
const FORM = `/Type /XObject /BBox [0 0 300 200] /Resources << ${FONTS} >> /Filter /FlateDecode`;

describe('the ways around the count', () => {
    const limits = { maxTotalBytes: 10 * MiB };
    const both = async (pdf: Buffer) =>
        read(
            [
                { name: 'odd.pdf', data: pdf },
                { name: 'z.txt', data: 'the file after' },
            ],
            limits
        );
    const refused = async (pdf: Buffer) => {
        const out = await both(pdf);
        expect(out.text).toMatch(
            /\[1\] odd\.pdf — not read: it is [\d.]+ (bytes|KB|MB), and reading it would go past the/
        );
        expect(out.text).toContain('the file after');
    };
    const content = (dictionary: string, data: Buffer, contents = '4 0 R') =>
        pdfOf(CATALOG, PAGES, page(contents), [dictionary, data]);

    it.each([
        ['labelled as a picture', '/Subtype /Image /Filter /FlateDecode', 1],
        ['labelled as an attached file', '/Type /EmbeddedFile /Filter /FlateDecode', 1],
        ['labelled with another object number inside', '/X (99 0 obj) /Subtype /Image /Filter /FlateDecode', 1],
        ['packed twice', '/Filter [ /FlateDecode /FlateDecode ]', 2],
    ])(
        'page text %s still counts',
        async (_, dictionary, layers) => {
            await refused(content(dictionary, pageText(30 * MiB, layers)));
        },
        30_000
    );

    it.each([
        ['a comment before the reference', '%x\n4 0 R'],
        ['a comment holding a bracket', '[ %]\n4 0 R ]'],
        ['a name beside the reference', '[ /x 4 0 R ]'],
    ])(
        'counts page text listed with %s',
        async (_, contents) => {
            await refused(content('/Subtype /Image /Filter /FlateDecode', pageText(30 * MiB), contents));
        },
        30_000
    );

    it.each([
        ['as an attached file', '/Type /EmbeddedFile /Subtype /Form'],
        ['as a picture and then a drawing', '/Subtype /Image /Subtype /Form'],
        ['as a picture further in', '/X << /Subtype /Image >> /Subtype /Form'],
    ])(
        'counts a drawing with text in it, labelled %s',
        async (_, words) => {
            await refused(drawing([`${words} ${FORM}`, pageText(30 * MiB)]));
        },
        30_000
    );

    it('counts a drawing each time it is used', async () => {
        const once = await metered(drawing([`/Subtype /Form ${FORM}`, pageText(MiB)]));
        const often = await metered(drawing([`/Subtype /Form ${FORM}`, pageText(MiB)], 15));
        expect(once).toBeGreaterThanOrEqual(MiB);
        expect(often).toBeGreaterThanOrEqual(15 * MiB);
    }, 30_000);

    it('counts what a font carries, whatever it is labelled', async () => {
        const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 5 0 R >>';
        // (the library stops unpacking where the table ends, so the padding goes before the end)
        const cmap = Buffer.concat([
            padded(30 * MiB, '/CIDInit /ProcSet findresource begin 12 dict begin begincmap'),
            Buffer.from(' 1 beginbfchar <41> <0041> endbfchar endcmap end end', 'latin1'),
        ]);
        await refused(
            pdfOf(
                CATALOG,
                PAGES,
                page('4 0 R', `/Font << /F1 ${font} >>`),
                ['', Buffer.from(showing('A'), 'latin1')],
                ['/Type /EmbeddedFile /Filter /FlateDecode', deflateSync(cmap)]
            )
        );
    }, 30_000);

    it.each([
        ['named an object stream', '/Type /ObjStm'],
        ['not named one', ''],
    ])(
        'counts page text behind a page kept in a stream %s',
        async (_, words) => {
            const pdf = withObjectStream(
                [[4, ['/Subtype /Image /Filter /FlateDecode', pageText(30 * MiB)]]],
                [
                    [1, CATALOG],
                    [2, PAGES],
                    [3, page('5 0 R')],
                    [5, '[ 4 0 R ]'],
                ],
                words
            );
            await refused(pdf);
        },
        30_000
    );

    it('counts a stream once for each time a page lists it', async () => {
        const pdf = content('/Filter /FlateDecode', pageText(MiB), `[ ${'4 0 R '.repeat(15)}]`);
        expect(await metered(pdf)).toBe(15 * MiB);
    }, 30_000);

    it.each([
        ['plain', (hex: string) => hex],
        ['behind a long run of spaces', (hex: string) => `${' '.repeat(80)}${hex}`],
        ['with a stray letter in it', (hex: string) => `${hex.slice(0, 40)}z${hex.slice(40)}`],
    ])(
        'counts page text in ASCIIHex %s',
        async (_, shape) => {
            const hex = Buffer.from(shape(`${pageText(30 * MiB).toString('hex')}>`), 'latin1');
            await refused(content('/Filter [ /ASCIIHexDecode /FlateDecode ]', hex));
        },
        30_000
    );

    it('reads filter names written with escapes', async () => {
        await refused(content('/Filter [ /#41SCII85Decode /FlateDecode ]', ascii85(pageText(30 * MiB))));
    }, 30_000);

    it('counts nothing for pictures, however large and many: reading text never unpacks them', async () => {
        const picture: [string, Buffer] = [
            '/Type /XObject /Subtype /Image /Width 4096 /Height 5120 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode',
            deflateSync(Buffer.alloc(20 * MiB)),
        ];
        const names = Array.from({ length: 16 }, (_, i) => `/I${i} ${5 + i} 0 R`).join(' ');
        const draws = Array.from({ length: 16 }, (_, i) => `/I${i} Do`).join(' ');
        const pdf = pdfOf(
            CATALOG,
            PAGES,
            page('4 0 R', `/XObject << ${names} >> ${FONTS}`),
            ['', Buffer.from(`${draws} ${showing('a slide')}`, 'latin1')],
            ...Array.from({ length: 16 }, () => picture)
        );
        const out = await both(pdf);
        expect(out.text).toContain('a slide');
        expect(out.text).not.toContain('Skipped because of the ZIP size limit');
        expect(await metered(pdf)).toBeLessThan(MiB);
    }, 30_000);

    it('does not count an attached file, so a PDF that carries one is read with what follows it', async () => {
        const pdf = pdfOf(
            CATALOG,
            PAGES,
            page('4 0 R'),
            ['/Filter /FlateDecode', pageText(100, 1, 'an invoice')],
            ['/Type /EmbeddedFile /Filter /FlateDecode', deflateSync(Buffer.alloc(12 * MiB))]
        );
        const out = await both(pdf);
        expect(out.text).toContain('an invoice');
        expect(out.text).toContain('the file after');
        expect(out.text).not.toContain('Skipped because of the ZIP size limit');
    }, 30_000);

    it('counts only the page as last saved, not the old copies a PDF keeps', async () => {
        const saves = Array.from({ length: 12 }, (_, i) =>
            Buffer.concat([
                written(3, page(`${5 + i} 0 R`)),
                written(5 + i, ['/Filter /FlateDecode', pageText(MiB, 1, `save ${i}`)]),
            ])
        );
        const pdf = Buffer.concat([content('/Filter /FlateDecode', pageText(MiB)), ...saves]);
        expect(await metered(pdf)).toBe(MiB);
        expect((await both(pdf)).text).toContain('save 11');
    }, 30_000);

    /** Page text written with a PNG predictor whose rows are `columns` long: the input holds one short row. */
    function predicted(
        columns: number,
        rows = Buffer.concat([Buffer.from([0]), Buffer.from(showing('hidden words'))])
    ) {
        return [`/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns ${columns} >>`, deflateSync(rows)] as [
            string,
            Buffer
        ];
    }

    it('counts the whole rows a predictor writes, however little it is given', async () => {
        await refused(content(...predicted(30 * MiB)));
        await refused(content(...predicted(30 * MiB), `[ ${'4 0 R '.repeat(10)}]`));
    }, 30_000);

    it('reads page text behind a predictor, counting it once, when it fits', async () => {
        const columns = 1023;
        const row = Buffer.concat([Buffer.from([0]), padded(columns, '')]);
        const rows = Buffer.concat(Array.from({ length: 6 * 1024 }, () => row));
        rows.write(showing('six megabytes'), 1, 'latin1');
        const pdf = content(...predicted(columns, rows));
        expect((await both(pdf)).text).toContain('six megabytes');
        // The rows as unpacked (with their filter bytes); what the predictor writes from them is not counted again
        expect(await metered(pdf)).toBe(rows.length);
    }, 30_000);

    it('reads a page in several parts that fit, without counting the joined copy', async () => {
        const pdf = pdfOf(
            CATALOG,
            PAGES,
            page('[ 4 0 R 5 0 R ]'),
            ['/Filter /FlateDecode', pageText(4 * MiB, 1, 'part one')],
            ['/Filter /FlateDecode', pageText(4 * MiB, 1, 'part two')]
        );
        const out = await both(pdf);
        expect(out.text).toContain('part two');
        expect(out.text).not.toContain('Skipped because of the ZIP size limit');
    }, 30_000);

    it('stops at once when a refused PDF goes on to its other streams, and reads what follows', async () => {
        const started = Date.now();
        await refused(content('/Filter /FlateDecode', pageText(8 * MiB), `[ ${'4 0 R '.repeat(3000)}]`));
        expect(Date.now() - started).toBeLessThan(10_000);
    }, 30_000);

    it('refuses one very large block before it is unpacked, and counts one that ends in an error', async () => {
        await refused(content('/Filter /FlateDecode', oneBlock(400 * MiB)));
        await refused(content('/Filter /FlateDecode', oneBlock(30 * MiB, false), `[ ${'4 0 R '.repeat(20)}]`));
    }, 30_000);

    it('counts a part stored as it is when a page names it again and again', async () => {
        const stored: [string, Buffer] = ['', padded(MiB, showing('again'))];
        await refused(content(...stored, `[ ${'4 0 R '.repeat(60)}]`));
    }, 30_000);

    it('reads a page in several parts stored as they are, without counting them', async () => {
        const pdf = pdfOf(
            CATALOG,
            PAGES,
            page('[ 4 0 R 5 0 R ]'),
            ['', padded(MiB, showing('part one'))],
            ['', padded(MiB, showing('part two'))]
        );
        expect((await both(pdf)).text).toContain('part two');
        expect(await metered(pdf)).toBe(0);
    }, 30_000);

    it('does not decode a JPEG passed off as page text', async () => {
        // A 64 by 64 grey JPEG
        const jpeg = Buffer.from(
            '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCABAAEABAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/ACiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiv/Z',
            'base64'
        );
        const pdf = pdfOf(
            CATALOG,
            PAGES,
            page('[ 4 0 R 5 0 R ]'),
            ['/Filter /DCTDecode', jpeg],
            ['', Buffer.from(showing('the words'), 'latin1')]
        );
        // The decoder's first step is to take a table of 16-bit numbers for the whole picture
        const real = globalThis.Int16Array;
        let tables = 0;
        globalThis.Int16Array = class extends real {
            constructor(length: number) {
                super(length);
                if (length >= 64 * 64) tables++;
            }
        } as Int16ArrayConstructor;
        try {
            expect((await both(pdf)).text).toContain('the words');
            expect(tables).toBe(0);
        } finally {
            globalThis.Int16Array = real;
        }
    }, 30_000);

    it('unpacks no picture, not even for a font that draws its letters with them', async () => {
        const font =
            '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 10 10] /FontMatrix [0.1 0 0 0.1 0 0] /CharProcs << /a 5 0 R >> ' +
            '/Encoding << /Differences [97 /a] >> /FirstChar 97 /LastChar 97 /Widths [10] /Resources << /XObject << /P 6 0 R >> >> >>';
        const pdf = pdfOf(
            CATALOG,
            PAGES,
            page('4 0 R', `/Font << /F1 ${font} >>`),
            ['', Buffer.from(showing('a'), 'latin1')],
            ['', Buffer.from('10 0 d0 /P Do', 'latin1')],
            [
                '/Type /XObject /Subtype /Image /Width 2048 /Height 2048 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode',
                deflateSync(Buffer.alloc(4 * MiB)),
            ]
        );
        const real = globalThis.DecompressionStream;
        let used = 0;
        globalThis.DecompressionStream = class extends real {
            constructor(format: ConstructorParameters<typeof real>[0]) {
                super(format);
                used++;
            }
        };
        try {
            expect((await both(pdf)).text).toContain('=== [1/2] odd.pdf (PDF) ===\na');
            await new Promise((resolve) => setTimeout(resolve, 200));
            expect(used).toBe(0);
        } finally {
            globalThis.DecompressionStream = real;
        }
    }, 30_000);

    it('counts one PDF at a time', async () => {
        const pdf = content('/Filter /FlateDecode', pageText(MiB));
        const first = meterPdf(new ByteBudget(4 * MiB), readOne(pdf));
        await expect(meterPdf(new ByteBudget(4 * MiB), readOne(pdf))).rejects.toThrow('one PDF is counted at a time');
        await first;
    }, 30_000);

    it('says the reader failed, and does not count nothing, when the library was started without the count', async () => {
        await metered(content('/Filter /FlateDecode', pageText(MiB)));
        vi.resetModules();
        const fresh = await import('../services/filereading/PdfSize');
        await expect(
            fresh.meterPdf(new ByteBudget(4 * MiB), readOne(content('', Buffer.from(''))))
        ).rejects.toMatchObject({ outcome: 'crashed' });
    }, 30_000);

    it('takes nothing from the total for a PDF that does not fit', async () => {
        const total = new ByteBudget(4 * MiB);
        await expect(
            meterPdf(total, readOne(content('/Filter /FlateDecode', pageText(8 * MiB))))
        ).rejects.toMatchObject({ outcome: 'safety_limit' });
        expect(total.spent).toBe(0);
    }, 30_000);
});

describe('the sizes from Orbit', () => {
    it('are taken only when Orbit sends them', () => {
        expect(readBotLimits({ replyTokens: 100 }).zipTotalBytes).toBeUndefined();
        expect(readBotLimits({ zipTotalBytes: 100 * MiB, zipFileBytes: 'a lot' })).toMatchObject({
            zipTotalBytes: 100 * MiB,
        });
        expect(readBotLimits({ zipFileBytes: 'a lot' }).zipFileBytes).toBeUndefined();
    });

    it("goes back to the server's own when a size is no longer sent, or is outside what it can take", () => {
        setZipSizeLimits({ zipTotalBytes: 100 * MiB, zipFileBytes: 10 * MiB });
        setZipSizeLimits({ zipTotalBytes: 80 * MiB });
        expect(zipSizeLimits()).toEqual({ maxTotalBytes: 80 * MiB });
        setZipSizeLimits({ zipTotalBytes: 4096 * MiB, zipFileBytes: 0 });
        expect(zipSizeLimits()).toEqual({});
    });
});
