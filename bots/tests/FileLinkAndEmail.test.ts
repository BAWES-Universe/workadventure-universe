/**
 * A file an App hands over is a link signed for reading only: asking its type first (HEAD) is refused, and the refusal's own
 * type must never be taken for the file's. And a saved email is read with the files attached to it. Every name, number and
 * address here is made up.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deflateSync } from 'zlib';
import * as XLSX from 'xlsx';

vi.mock('dns/promises', () => ({ resolve4: vi.fn().mockResolvedValue(['1.2.3.4']), resolve6: vi.fn().mockResolvedValue([]) }));

import { readWebPageForTool } from '../ai/AIService';
import { FileParser } from '../services/FileParser';
import { fileTypeOf } from '../services/filereading/fileType';
import { READ_LIMITS } from '../services/filereading/limits';
import { readEmail } from '../services/filereading/EmailReader';
import { processExecutor } from '../services/filereading/ParserPool';
import { makeDocx, para } from './helpers/office';

/** A one-page PDF with its text packed, as invoice makers write them: none of the words are in the bytes as they are. */
function pdf(text: string): Buffer {
    const stream = deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td (${text}) Tj ET`, 'latin1'));
    const objects: Buffer[] = [
        Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
        Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
        Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'),
        Buffer.concat([Buffer.from(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`), stream, Buffer.from('\nendstream')]),
        Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
    ];
    const parts = [Buffer.from('%PDF-1.4\n')];
    const offsets: number[] = [];
    let length = parts[0].length;
    objects.forEach((object, i) => {
        offsets.push(length);
        const whole = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from('\nendobj\n')]);
        parts.push(whole);
        length += whole.length;
    });
    const table = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
    parts.push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${table}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${length}\n%%EOF`));
    return Buffer.concat(parts);
}

interface Attached {
    name: string;
    type: string;
    data: Buffer;
    inline?: boolean;
}

function eml(subject: string, body: string, attached: Attached[] = [], bodyType = 'text/plain'): Buffer {
    const boundary = `b${subject.replace(/\W/g, '')}`;
    const parts = [`Content-Type: ${bodyType}; charset=utf-8\r\n\r\n${body}`].concat(
        attached.map(
            (file) =>
                `Content-Type: ${file.type}; name="${file.name}"\r\nContent-Disposition: ${file.inline ? 'inline' : 'attachment'}; filename="${file.name}"\r\n` +
                `${file.inline ? 'Content-ID: <logo@example.com>\r\n' : ''}Content-Transfer-Encoding: base64\r\n\r\n${file.data.toString('base64').replace(/.{76}/g, '$&\r\n')}`
        )
    );
    return Buffer.from(
        `MIME-Version: 1.0\r\nFrom: Sam Sender <sam@example.com>\r\nTo: team@example.com\r\nDate: Mon, 2 Nov 2026 10:00:00 +0000\r\nSubject: ${subject}\r\n` +
            `Content-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n${parts.map((part) => `--${boundary}\r\n${part}\r\n`).join('')}--${boundary}--\r\n`
    );
}

/** A link signed for GET: HEAD is refused with the storage's own error type; GET gives the file, with or without a range. */
function signedLink(file: Buffer, served: string) {
    const asked: string[] = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
            const method = init?.method ?? 'GET';
            const range = (init?.headers as Record<string, string> | undefined)?.Range;
            asked.push(range ? `${method} ${range}` : method);
            if (method === 'HEAD') return new Response(null, { status: 403, headers: { 'content-type': 'application/xml' } });
            return new Response(new Uint8Array(range ? file.subarray(0, 4096) : file), { status: range ? 206 : 200, headers: { 'content-type': served } });
        })
    );
    return asked;
}

let links = 0;
const link = (name: string) => `https://files.example.com/signed/${++links}/${name}?X-Amz-Signature=abc`;

afterEach(() => vi.unstubAllGlobals());

describe('a file at a link signed for reading only', () => {
    for (const served of ['application/pdf', 'application/octet-stream', '']) {
        it(`reads the PDF's words when it is served as "${served}"`, async () => {
            const asked = signedLink(pdf('Invoice 0001 total 123 units'), served);
            const out = await readWebPageForTool(link('response'));
            expect(out.content).toContain('Invoice 0001 total 123 units');
            expect(out.content).not.toContain('%PDF');
            expect(asked.slice(0, 2)).toEqual(['HEAD', 'GET bytes=0-4095']);
        });
    }

    it('never takes a refusal for the file: nothing is known when the file cannot be fetched either', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('<Error/>', { status: 403, headers: { 'content-type': 'application/xml' } })));
        expect(await FileParser.sniffContentType(link('gone'))).toBeNull();
    });

    it('lets go of an error page it does not read', async () => {
        const cancel = vi.fn();
        vi.stubGlobal(
            'fetch',
            vi.fn(async (_url: string, init?: RequestInit) =>
                init?.method === 'HEAD'
                    ? new Response(null, { status: 403 })
                    : new Response(new ReadableStream({ cancel }), { status: 403 })
            )
        );
        expect(await FileParser.sniffContentType(link('expired'))).toBeNull();
        expect(cancel).toHaveBeenCalledTimes(1);
    });

    it('keeps the type a server does give, with one request', async () => {
        const fetch = vi.fn(async () => new Response(null, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }));
        vi.stubGlobal('fetch', fetch);
        expect(await FileParser.sniffContentType(link('page'))).toBe('text/html');
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('reads a saved email from such a link, with the PDFs attached to it', async () => {
        const mail = eml('Made-up mail', 'Please find the invoices.', [{ name: 'inv-1.pdf', type: 'application/pdf', data: pdf('First made-up invoice') }]);
        signedLink(mail, 'application/octet-stream');
        const out = await readWebPageForTool(link('response'));
        expect(out.content).toContain('Subject: Made-up mail');
        expect(out.content).toContain('First made-up invoice');
        expect(out.content).not.toContain('base64');
    });
});

describe('a saved email', () => {
    const job = { kind: 'email' as const, mimeType: 'message/rfc822', maxChars: 50_000, timeLimitMs: 30_000 };

    it('reads the attached files of every kind, and an email attached to it', async () => {
        const inner = eml('Forwarded', 'See inside.', [{ name: 'inner.pdf', type: 'application/octet-stream', data: pdf('Words from the inner invoice') }]);
        const out = await readEmail(
            eml('Outer', '<p>Hello <b>there</b></p>', [
                { name: 'one.pdf', type: 'application/pdf', data: pdf('Words from the first invoice') },
                { name: 'note.docx', type: 'application/octet-stream', data: Buffer.from(makeDocx(para('Words from the Word note'))) },
                { name: 'list.csv', type: 'text/csv', data: Buffer.from('item,amount\nwidget,7\n') },
                { name: 'logo.png', type: 'image/png', data: Buffer.from('89504e470d0a1a0a', 'hex'), inline: true },
                { name: 'photo.png', type: 'image/png', data: Buffer.from('89504e470d0a1a0a', 'hex') },
                { name: 'broken.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4 nothing here') },
                { name: 'forwarded.eml', type: 'message/rfc822', data: inner },
            ], 'text/html'),
            job
        );
        expect(out.text).toContain('Hello **there**');
        expect(out.text).toContain('Words from the first invoice');
        expect(out.text).toContain('Words from the Word note');
        expect(out.text).toContain('widget,7');
        expect(out.text).toContain('Words from the inner invoice');
        expect(out.text).toContain('forwarded.eml › inner.pdf — read (PDF)');
        expect(out.text).toContain('photo.png — not read: a picture, not text');
        expect(out.text).toContain('broken.pdf — not read:');
        // A picture shown inside the message is not a file someone attached
        expect(out.text).not.toContain('logo.png');
    });

    it('uses the requested spreadsheet preview limits even inside a forwarded email', async () => {
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['sample', 'ok', 'end'], ['late']]), 'One');
        const bytes = XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
        const forwarded = eml('Forwarded', 'Attached.', [{ name: 'book.xlsx', type: 'application/octet-stream', data: Buffer.from(bytes) }]);
        const out = await readEmail(
            eml('Outer', 'See inside.', [{ name: 'forwarded.eml', type: 'message/rfc822', data: forwarded }]),
            { ...job, sheet: { ...READ_LIMITS.sheet, previewRows: 1, maxColumns: 2, maxCellChars: 4 } }
        );
        expect(out.text).toContain('R1: sam… | ok');
        expect(out.truncated).toBe(true);
        expect(out.text).not.toMatch(/late|\| end/);
    });

    it('gives every attached file a part of the text limit', async () => {
        const files = [1, 2, 3, 4, 5].map((n) => ({ name: `long-${n}.txt`, type: 'text/plain', data: Buffer.from(`start-of-${n} ${'word '.repeat(2000)}`) }));
        const out = await readEmail(eml('Long', 'Five files.', files), { ...job, maxChars: 3000 });
        for (const n of [1, 2, 3, 4, 5]) expect(out.text).toContain(`start-of-${n}`);
        expect(out.text!.length).toBeLessThanOrEqual(3000);
        expect(out.truncated).toBe(true);
    });

    it('says so for bytes that are not an email', async () => {
        const out = await readEmail(Buffer.from('just some words'), job);
        expect(out.outcome).toBe('invalid');
    });

    it('is read by the parser process the server runs', async () => {
        const out = await processExecutor()(job, eml('Process', 'Hi.', [{ name: 'p.pdf', type: 'application/pdf', data: pdf('Read in its own process') }]), {});
        expect(out.text).toContain('Read in its own process');
    }, 60_000);
});

describe('the kind of a file, by its first bytes and name', () => {
    const kind = (head: string, declared: string | null, name: string) => fileTypeOf(Buffer.from(head, 'latin1'), declared, name);

    it('knows a PDF whatever it was called', () => expect(kind('%PDF-1.7', 'text/plain', 'x.txt')).toBe('application/pdf'));
    it('keeps a type that names a kind', () => expect(kind('a,b', 'text/csv', 'x.pdf')).toBe('text/csv'));
    it('tells an Office file from a ZIP', () => {
        expect(kind('PK\x03\x04....word/document.xml', null, 'response')).toContain('wordprocessingml');
        expect(kind('PK\x03\x04....', 'application/octet-stream', 'a.xlsx')).toContain('spreadsheetml');
        expect(kind('PK\x03\x04....photos/', null, 'response')).toBe('application/zip');
    });
    it('knows a saved email, not a text that only starts like one', () => {
        expect(kind('Delivered-To: a@example.com\r\nMIME-Version: 1.0\r\nSubject: x\r\n', 'application/octet-stream', 'response')).toBe('message/rfc822');
        expect(kind('From: the desk of nobody\nDear all,', null, 'response')).toBeNull();
    });
});
