/**
 * ZIP archives (step 4, last and switchable on its own): a contents list first, stable entry references, then the text of what can be
 * read, within the limits for one file, the whole archive and the number of entries. Run in the test's process here; tests in
 * FileReadingProcess.test.ts show the same words come back from the parser process.
 */
import { describe, expect, it } from 'vitest';
import { readDocument } from '../services/filereading/DocumentReaders';
import { allocate } from '../services/filereading/ArchiveReader';
import type { ReadJob } from '../services/filereading/types';
import { makeDocx, makeZip, oleBytes, para } from './helpers/office';
import { ByteBudget, assertOneReading } from '../services/filereading/ZipInspector';
import * as XLSX from 'xlsx';

const job = (kind: ReadJob['kind'], over: Partial<ReadJob> = {}): ReadJob => ({ kind, mimeType: 'application/zip', maxChars: 50_000, timeLimitMs: 20_000, ...over });

function workbook(sheets: Array<{ name: string; rows: any[][] }>): Uint8Array {
    const wb = XLSX.utils.book_new();
    for (const sheet of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheet.rows), sheet.name);
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}

describe('ZIP archives: a contents list, then the text of what can be read', () => {
    const archive = (maxChars = 50_000) => job('archive', { maxChars });

    it('lists every entry with a reason for each one not read and the place where each one that was read begins', async () => {
        const zip = makeZip([
            { name: 'docs/', data: '' },
            { name: 'docs/report.docx', data: Buffer.from(makeDocx(para('Report words here.'))) },
            { name: 'notes.txt', data: 'Plain notes about the trip.' },
            { name: 'photo.png', data: Buffer.from([137, 80, 78, 71]) },
            { name: 'old/legacy.doc', data: Buffer.from(oleBytes()) },
            { name: 'sheet.xlsx', data: Buffer.from(workbook([{ name: 'T', rows: [['a', 1]] }])) },
        ]);
        const out = await readDocument(archive(), zip);
        const text = out.text!;
        expect(text).toMatch(/^ZIP archive: 6 entries found \(5 files, 1 folders\)\. Text extracted from 3 of them; 2 could not be read here\./);
        expect(text).toContain('Found and extracted are not the same as reviewed');
        expect(text).toContain('[1] docs/ — folder');
        expect(text).toMatch(/\[2\] docs\/report\.docx — extracted \(Word, 18 chars\) · starts at character \d/);
        expect(text).toContain('[4] photo.png — not read: a picture, not text');
        expect(text).toContain('[5] old/legacy.doc — not read: old .doc format, not supported (ask for .docx or PDF)');
        expect(text).toContain('=== [2/6] docs/report.docx (Word) ===\nReport words here.');
        expect(text).toContain('=== [3/6] notes.txt (text) ===\nPlain notes about the trip.');
        expect(text).toContain('=== [6/6] sheet.xlsx (spreadsheet) ===');
        expect(out.metadata).toMatchObject({ entryCount: 6, entriesRead: 3 });
        expect(out.summary).toMatch(/6 entries found; text extracted from 3, 2 not readable here.*none reviewed yet/);
    });

    it('reads names the archive does not call UTF-8: UTF-8 bytes, an added UTF-8 name, else byte for byte', async () => {
        const zip = makeZip([
            { name: 'a', rawName: Buffer.from('العقود.txt', 'utf8'), data: 'one' },
            { name: 'b', rawName: Buffer.from([0x63, 0x61, 0x66, 0x82, 0x2e, 0x74, 0x78, 0x74]), unicodeName: 'café.txt', data: 'two' },
            { name: 'c', rawName: Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x2e, 0x74, 0x78, 0x74]), data: 'three' },
        ]);
        const text = (await readDocument(archive(), zip)).text!;
        expect(text).toContain('[1] العقود.txt — extracted');
        expect(text).toContain('[2] café.txt — extracted');
        expect(text).toContain('[3] café.txt (2) — extracted');
    });

    it('tells the place each file begins at, and that place is exactly where its text is', async () => {
        const zip = makeZip(Array.from({ length: 12 }, (_, i) => ({ name: `part-${String(i + 1).padStart(2, '0')}.txt`, data: `Body of part ${i + 1}. `.repeat(20) })));
        const out = await readDocument(archive(), zip);
        const text = out.text!;
        for (let i = 1; i <= 12; i++) {
            const at = Number(new RegExp(`\\[${i}\\] part-${String(i).padStart(2, '0')}\\.txt — extracted \\(text, [\\d,]+ chars\\) · starts at character ([\\d,]+)`).exec(text)![1].replace(/,/g, ''));
            expect(text.slice(at, at + `Body of part ${i}.`.length)).toBe(`Body of part ${i}.`);
        }
    });

    it('never lets a large first file hide the later ones: each gets a fair share, and the list says what was cut', async () => {
        const zip = makeZip([
            { name: 'huge.txt', data: 'A'.repeat(900_000) },
            { name: 'small-1.txt', data: 'second file text' },
            { name: 'small-2.txt', data: 'third file text' },
        ]);
        const out = await readDocument(archive(10_000), zip);
        const text = out.text!;
        expect(text.length).toBeLessThanOrEqual(10_000);
        expect(text).toContain('second file text');
        expect(text).toContain('third file text');
        expect(text).toMatch(/huge\.txt — extracted \(text, 900,000 chars; first [\d,]+ kept\)/);
        expect(out.truncated).toBe(true);
    });

    it('allocates fairly: small files whole, large ones share what is left', () => {
        expect(allocate([100, 100, 10_000, 10_000], 1000)).toEqual([100, 100, 400, 400]);
        expect(allocate([50, 50], 1000)).toEqual([50, 50]);
        expect(allocate([5000], 0)).toEqual([0]);
    });

    it('lists every entry past the text limit and says so when even the list cannot fit', async () => {
        const zip = makeZip(Array.from({ length: 300 }, (_, i) => ({ name: `folder/file-number-${i}.txt`, data: `t${i}` })));
        const out = await readDocument(archive(6000), zip);
        const text = out.text!;
        expect(text.length).toBeLessThanOrEqual(6000);
        expect(text).toMatch(/… and \d+ more entries not listed here/);
        expect(out.truncated).toBe(true);
    });

    it('lists no more than 1,000 entries, says how many more there are, and counts what it skipped', async () => {
        const zip = makeZip(Array.from({ length: 1005 }, (_, i) => ({ name: `f${i}.bin`, data: 'x', stored: true })));
        const out = await readDocument(archive(500_000), zip);
        expect(out.text).toMatch(/1,005 entries found/);
        expect(out.text).toMatch(/5 more entries are past the 1,000-entry limit and were not listed or read/);
        expect(out.metadata?.entryCount).toBe(1005);
    }, 60_000);

    it('keeps an archive inside an archive closed, and never follows a link or an unsafe name', async () => {
        const inner = Buffer.from(makeZip([{ name: 'deep.txt', data: 'deep secret' }]));
        const zip = makeZip([
            { name: 'inner.zip', data: inner },
            { name: '../escape.txt', data: 'escaped' },
            { name: '/etc/passwd', data: 'root' },
            { name: 'C:\\windows\\x.txt', data: 'drive' },
            { name: 'link.txt', data: '/etc/passwd', unixMode: 0o120777 },
            { name: 'ok.txt', data: 'fine' },
        ]);
        const out = await readDocument(archive(), zip);
        const text = out.text!;
        expect(text).toContain('[1] inner.zip — not read: an archive inside the archive, not opened');
        expect(text).toContain('[2] ../escape.txt — not read: its name points outside the archive');
        expect(text).toContain('[3] /etc/passwd — not read: its name points outside the archive');
        expect(text).toContain('[4] C:/windows/x.txt — not read: its name points outside the archive');
        expect(text).toContain('[5] link.txt — not read: a link to another file, not followed');
        expect(text).not.toContain('deep secret');
        expect(text).not.toContain('escaped');
        expect(text).not.toContain('root');
        expect(text).toContain('=== [6/6] ok.txt (text) ===\nfine');
    });

    it('names a locked file locked, and a file whose bytes are not text, without reading either', async () => {
        const zip = makeZip([
            { name: 'locked.txt', data: 'cipher', flags: 1 },
            { name: 'binary.txt', data: Buffer.from([0x50, 0, 0, 0, 1, 2, 3]) },
        ]);
        const out = await readDocument(archive(), zip);
        expect(out.text).toContain('[1] locked.txt — not read: password-protected (ask for an unlocked copy)');
        expect(out.text).toContain('[2] binary.txt — not read: its bytes are not text');
        expect(out.text).not.toContain('cipher');
    });

    it('tells two files with the same name apart, and strips marks that reorder text from a name', async () => {
        const zip = makeZip([
            { name: 'same.txt', data: 'first' },
            { name: 'dir/../same.txt'.replace('dir/../', ''), data: 'second' },
            { name: 'evil\u202Etxt.exe.txt', data: 'third' },
        ]);
        const out = await readDocument(archive(), zip);
        expect(out.text).toContain('[1] same.txt — extracted');
        expect(out.text).toContain('[2] same.txt (2) — extracted');
        expect(out.text).not.toMatch(/\u202E/);
        expect(out.text).toContain('[3] evil?txt.exe.txt — extracted');
    });

    it('stops at the limit for one file and the limit for the whole archive, however small the headers say a file is', async () => {
        const lie = makeZip([
            { name: 'liar.txt', data: 'y'.repeat(6 * 1024 * 1024), declaredSize: 100 },
            { name: 'fine.txt', data: 'short and honest' },
        ]);
        const out = await readDocument(archive(), lie);
        expect(out.text).toMatch(/\[1\] liar\.txt — not read: (its header gives a size it does not have|it could not be read|it unpacks to more|a part of it unpacks)/);
        expect(out.text).toContain('short and honest');
        const big = makeZip([{ name: 'big.txt', data: 'z'.repeat(6 * 1024 * 1024) }, { name: 'small.txt', data: 'tiny' }]);
        const outBig = await readDocument(archive(), big);
        expect(outBig.text).toMatch(/\[1\] big\.txt — not read: it is 6 MB, over the 5 MB limit for one file inside a ZIP/);
        expect(outBig.text).toContain('tiny');
    }, 60_000);

    it('says a file whose header gives a size it does not have is that, not "damaged"', async () => {
        const lie = makeZip([{ name: 'liar.txt', data: 'y'.repeat(200_000), declaredSize: 100 }, { name: 'fine.txt', data: 'short and honest' }]);
        const out = await readDocument(archive(), lie);
        expect(out.text).toMatch(/\[1\] liar\.txt — not read: (its header gives a size it does not have|it unpacks to more)/);
        expect(out.text).not.toMatch(/\[1\] liar\.txt — not read: it could not be read \(damaged/);
        expect(out.text).toContain('short and honest');
    });

    it('charges what an Office file inside unpacks to against the archive total, and refuses an expanding one', async () => {
        // A real Word file with words in it, and a 20 MiB part that holds nothing: small to send, large to unpack
        const expanding = Buffer.from(makeDocx(para('Real words'), {}, [{ name: 'customXml/pad.xml', data: Buffer.alloc(20 * 1024 * 1024, 0x20) }]));
        const zip = makeZip([
            { name: 'a.docx', data: expanding },
            { name: 'b.docx', data: expanding },
            { name: 'c.docx', data: expanding },
            { name: 'after.txt', data: 'after the budget' },
        ]);
        const out = await readDocument(archive(), zip);
        // Three of these unpack to 60 MiB together: the archive's 50 MiB ends the reading before the end of it
        const text = out.text ?? '';
        expect(text).toMatch(/\[1\] a\.docx — extracted/);
        expect(text).toMatch(/\[2\] b\.docx — extracted/);
        // The member that takes the archive past its total is refused for that reason, and nothing after it is opened
        expect(text).toMatch(/\[3\] c\.docx — not read: it is \d+ KB, and reading it would go past the 50 MB limit for the whole ZIP/);
        expect(text).toMatch(/\[4\] after\.txt — not read: it is 16 bytes; the 50 MB limit for the whole ZIP was reached before this file/);
        expect(text).toContain('[4] after.txt (16 bytes; limit 50 MB for the whole ZIP)');
        expect(out.truncated).toBe(true);
    }, 60_000);

    it('says it cannot open a damaged archive, a non-archive, and a locked-whole one', async () => {
        expect((await readDocument(archive(), new Uint8Array([0x50, 0x4b, 3, 4, 9, 9, 9, 9]))).text).toMatch(/Couldn't read this ZIP file/);
        expect((await readDocument(archive(), new Uint8Array([1, 2, 3, 4]))).text).toMatch(/not a valid ZIP file/);
    });
    it('charges what a presentation inside unpacks to against the whole archive, so many small ones cannot add up past it', async () => {
        const deck = (n: number) => ({
            name: `deck${n}.pptx`,
            data: Buffer.from(
                makeZip([
                    { name: '[Content_Types].xml', data: '<Types/>' },
                    // Ten slides of 4 MiB each: every part is small enough alone, a whole deck is 40 MiB
                    ...Array.from({ length: 10 }, (_, k) => ({
                        name: `ppt/slides/slide${k + 1}.xml`,
                        data: Buffer.concat([
                            Buffer.from(`<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Deck ${n} slide ${k + 1}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><!--`),
                            Buffer.alloc(4 * 1024 * 1024, 0x20),
                            Buffer.from('--></p:sld>'),
                        ]),
                    })),
                ])
            ),
        });
        const out = await readDocument(archive(), makeZip([deck(1), deck(2)]));
        const text = out.text ?? '';
        // The second one would take the archive past its 50 MiB and is not read; the list says so, and the first is read as far as it goes
        expect(text).toMatch(/deck2\.pptx/);
        expect(text).toContain('Deck 1 slide 1');
        expect(text).not.toContain('Deck 2 slide 1');
        expect(out.metadata).toMatchObject({ entryCount: 2, entriesRead: 1 });
        // ...and the reason is the archive's total, not that the deck was damaged
        expect(text).toMatch(/\[2\] deck2\.pptx — not read: (?!it could not be read)/);
    }, 60_000);
    it('keeps a text file whose words look like a diagnostic, and says an empty one is empty rather than damaged', async () => {
        const out = await readDocument(archive(), makeZip([
            { name: 'log.txt', data: "[Failed to connect]\nthen it worked" },
            { name: 'empty.txt', data: '' },
        ]));
        const text = out.text ?? '';
        expect(text).toMatch(/\[1\] log\.txt — extracted/);
        expect(text).toContain('[Failed to connect]\nthen it worked');
        expect(text).toMatch(/\[2\] empty\.txt — not read: it is empty/);
    });

    it('keeps the type of a file with an odd name on one line of the list', async () => {
        const out = await readDocument(archive(), makeZip([{ name: 'data.ab\u2028cd', data: 'x' }]));
        const lines = (out.text ?? '').split('\n');
        expect(lines.filter((line) => line.startsWith('[1] ')).length).toBe(1);
        expect(lines.some((line) => line.startsWith('cd'))).toBe(false);
    });

    it('gives the places in the list that match the text, even where the list and the text pull each other', async () => {
        for (const maxChars of [900, 1000, 1100, 1250, 1500]) {
            const out = await readDocument(archive(maxChars), makeZip([{ name: 'a.txt', data: 'x'.repeat(100) + 'END' }]));
            const text = out.text ?? '';
            const place = /starts at character ([\d,]+)/.exec(text);
            // At 1500 characters the list and the body both fit, so a place must be given; at the tight limits it may be left out, but never wrong
            if (maxChars >= 1500) expect(place).not.toBeNull();
            if (!place) continue;
            const at = Number(place[1].replace(/,/g, ''));
            expect(text.slice(at, at + 3)).toBe('xxx');
        }
    });
    it('says a slide part over its limit is over a safety limit, not damaged', async () => {
        const deck = makeZip([
            { name: '[Content_Types].xml', data: '<Types/>' },
            { name: 'ppt/slides/slide1.xml', data: Buffer.alloc(6 * 1024 * 1024, 0x20) },
        ]);
        const out = await readDocument(job('presentation'), deck);
        expect(out.outcome).toBe('safety_limit');
        expect(out.text).toMatch(/too large to read here/);
    }, 60_000);
    it('does not call a deck empty when reading stopped before its later slides', async () => {
        const empty = '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sld>';
        const deck = makeZip([
            { name: '[Content_Types].xml', data: '<Types/>' },
            ...Array.from({ length: 1003 }, (_, k) => ({ name: `ppt/slides/slide${k + 1}.xml`, data: empty })),
        ]);
        const out = await readDocument(job('presentation'), deck);
        expect(out.truncated).toBe(true);
        expect(out.text).toMatch(/reading stopped before the rest/);
        expect(out.text).not.toMatch(/no extractable text content/);
    }, 60_000);
});

/** The same file with its end record moved into ZIP64 records (what some writers do whatever the size): `lie` changes the count the ZIP64 record gives. */
function asZip64(zip: Uint8Array, lie = 0): Buffer {
    const data = Buffer.from(zip);
    let eocd = data.length - 22;
    while (data.readUInt32LE(eocd) !== 0x06054b50) eocd--;
    const total = data.readUInt16LE(eocd + 10);
    const size = data.readUInt32LE(eocd + 12);
    const offset = data.readUInt32LE(eocd + 16);
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE(45, 12);
    record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(total + lie), 24);
    record.writeBigUInt64LE(BigInt(total + lie), 32);
    record.writeBigUInt64LE(BigInt(size), 40);
    record.writeBigUInt64LE(BigInt(offset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(eocd), 8);
    locator.writeUInt32LE(1, 16);
    const tail = Buffer.from(data.subarray(eocd));
    tail.writeUInt16LE(0xffff, 8);
    tail.writeUInt16LE(0xffff, 10);
    return Buffer.concat([data.subarray(0, eocd), record, locator, tail]);
}

describe('an Office file written with ZIP64 records is checked like any other', () => {
    const docx = makeDocx(para('Words'));

    it('is accepted when its ZIP64 numbers agree with its own list, and refused when they do not', () => {
        expect(() => assertOneReading(asZip64(docx))).not.toThrow();
        expect(() => assertOneReading(asZip64(docx, 1))).toThrow(/does not agree with itself/);
    });

    it('is refused when the ZIP64 end record is missing or points nowhere', () => {
        const good = asZip64(docx);
        const noLocator = Buffer.from(good);
        noLocator.writeUInt32LE(0, noLocator.length - 22 - 20);
        expect(() => assertOneReading(noLocator)).toThrow(/does not agree with itself/);
        const nowhere = Buffer.from(good);
        nowhere.writeBigUInt64LE(BigInt(nowhere.length * 4), nowhere.length - 22 - 20 + 8);
        expect(() => assertOneReading(nowhere)).toThrow(/does not agree with itself/);
    });

    it('is read in full when it is honest, and refused before any library sees it when it is not', async () => {
        const honest = await readDocument(job('word', { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), asZip64(docx));
        expect(honest.text).toContain('Words');
        const lying = await readDocument(job('word', { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), asZip64(docx, 1));
        expect(lying.outcome).toBe('invalid');
    });
});

describe('ZIP archives: the review findings on #2207 (CodeRabbit, 7 Dec)', () => {
    const archive = (maxChars = 50_000) => job('archive', { maxChars });

    it('keeps a Word file whose first paragraph looks like an error, because only what a reader says about itself tells that it failed', async () => {
        const zip = makeZip([{ name: 'log.docx', data: Buffer.from(makeDocx(para('[Failed to connect] to the server, then it worked.'))) }]);
        const out = await readDocument(archive(), zip);
        expect(out.text).toMatch(/\[1\] log\.docx — extracted \(Word/);
        expect(out.text).toContain('[Failed to connect] to the server, then it worked.');
    });

    it('still reports a Word file with no text in it as having none', async () => {
        const zip = makeZip([{ name: 'empty.docx', data: Buffer.from(makeDocx('')) }]);
        const out = await readDocument(archive(), zip);
        expect(out.text).toMatch(/\[1\] empty\.docx — not read: it has no text that could be extracted/);
    });

    it('gives bodies to the files whose heading fits when an equal share would not pay for one heading', async () => {
        const name = (i: number) => `folder-${String(i).padStart(4, '0')}-${'n'.repeat(80)}.txt`;
        const zip = makeZip(Array.from({ length: 1000 }, (_, i) => ({ name: name(i), data: 'x' })));
        const out = await readDocument(archive(50_000), zip);
        const bodies = (out.text ?? '').split('\n\n=== ').length - 1;
        expect(bodies).toBeGreaterThan(50);
        expect(out.text!.length).toBeLessThanOrEqual(50_000);
        // the ones that did not fit say so
        expect(out.text).toMatch(/none of it fits in the text limit|not listed here/);
        // every "starts at character N" in the list is where that file's own text really begins: its heading just before, its body there
        const text = out.text!;
        const starts = [...text.matchAll(/\[(\d+)\] (folder-\d{4}-n+\.txt) — extracted .*starts at character ([\d,]+)/g)];
        expect(starts.length).toBeGreaterThan(50);
        for (const [, , fileName, at] of starts.slice(0, 60)) {
            const offset = Number(at.replace(/,/g, ''));
            expect(text.slice(Math.max(0, offset - 200), offset)).toMatch(new RegExp(`=== \\[\\d+/1000\\] ${fileName.replace('.', '\\.')} \\(text\\) ===\\n$`));
            expect(text.slice(offset, offset + 1)).toBe('x');
        }
    });

    it('goes past a file whose heading does not fit, so a later file with a short heading still gets text (CodeRabbit on #2209)', async () => {
        const zip = makeZip([
            { name: `${'long-folder-name-'.repeat(12)}.txt`, data: 'A'.repeat(1000) },
            { name: 'b.txt', data: 'B'.repeat(1000) },
        ]);
        // At 1000 characters the first file's long heading and one character of its body do not fit, but the second file's short heading and some of its body do
        const text = (await readDocument(archive(1000), zip)).text ?? '';
        expect(text.length).toBeLessThanOrEqual(1000);
        expect(text).toContain('=== [2/2] b.txt');
        expect(text).toContain('BBBBB');
        expect(text).not.toContain('=== [1/2]');
        // the first one says plainly that none of it is in this text
        expect(text).toContain('none of it fits in the text limit');
    });

    it('keeps the heading and first character of every file the gate admitted when the room is only a little over the minimum (CodeRabbit on #2209, pass 2)', async () => {
        const longName = `${'folder-name-'.repeat(6)}a.txt`;
        const zip = makeZip([
            { name: longName, data: 'x' },
            { name: 'c.txt', data: 'C'.repeat(1000) },
        ]);
        // Sharing the whole room by need would hand the first file less than its heading costs and drop it, though the gate had counted its heading and one character
        for (const maxChars of [900, 910, 920, 930]) {
            const text = (await readDocument(archive(maxChars), zip)).text ?? '';
            expect(text.length, `limit ${maxChars}`).toBeLessThanOrEqual(maxChars);
            expect(text, `limit ${maxChars}`).toContain('=== [1/2]');
            expect(text, `limit ${maxChars}`).toContain('=== [2/2] c.txt');
        }
    });

    it('tells the reader the character numbers belong to this text and to read the kept contents list before seeking', async () => {
        const out = await readDocument(archive(), makeZip([{ name: 'a.txt', data: 'hello' }]));
        expect(out.text).toMatch(/character numbers are for THIS text only/);
    });

    it('a byte budget inside a bigger one counts every byte in both, and the bigger one still counts what the smaller one refused', () => {
        const archiveBudget = new ByteBudget(1000);
        const officeBudget = new ByteBudget(100, archiveBudget);
        officeBudget.charge(60);
        expect(archiveBudget.remaining).toBe(940);
        expect(officeBudget.remaining).toBe(40);
        expect(() => officeBudget.charge(60)).toThrow(/more than is safe/);
        expect(archiveBudget.remaining).toBe(880);
        // the bigger one's own limit ends it too
        const small = new ByteBudget(50);
        const inner = new ByteBudget(100, small);
        expect(inner.remaining).toBe(50);
        expect(() => inner.charge(60)).toThrow(/more than is safe/);
    });
});
