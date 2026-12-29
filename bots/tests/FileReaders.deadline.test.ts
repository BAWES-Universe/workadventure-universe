/**
 * A read that finishes after its time is spent is a time-out, not a normal result (CodeRabbit on #2207). The clock is moved from inside the
 * library call, so the read is always on time when it starts and late when it ends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeDocx, makePdf, para } from './helpers/office';
import * as XLSXReal from 'xlsx';

const late = { on: false };
const jump = () => {
    if (late.on) vi.setSystemTime(Date.now() + 60_000);
};

vi.mock('mammoth', async (importOriginal) => {
    const real = await importOriginal<typeof import('mammoth')>();
    return {
        ...real,
        convertToHtml: async (...args: Parameters<typeof real.convertToHtml>) => {
            const result = await real.convertToHtml(...args);
            jump();
            return result;
        },
    };
});
vi.mock('xlsx', async (importOriginal) => {
    const real = await importOriginal<typeof import('xlsx')>();
    return { ...real, read: (...args: Parameters<typeof real.read>) => { const book = real.read(...args); jump(); return book; } };
});
vi.mock('pdf-parse', async (importOriginal) => {
    const real = await importOriginal<typeof import('pdf-parse')>();
    class SlowParse extends real.PDFParse {
        async getInfo(...args: Parameters<InstanceType<typeof real.PDFParse>['getInfo']>) {
            const info = await super.getInfo(...args);
            jump();
            return info;
        }
    }
    return { ...real, PDFParse: SlowParse };
});

import { readDocument } from '../services/filereading/DocumentReaders';
import type { ReadJob } from '../services/filereading/types';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const job = (kind: ReadJob['kind'], mimeType: string, over: Partial<ReadJob> = {}): ReadJob => ({ kind, mimeType, maxChars: 50_000, timeLimitMs: 20_000, ...over });

describe('a read that ends after its time is spent', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        late.on = false;
    });
    afterEach(() => {
        vi.useRealTimers();
        late.on = false;
    });

    it('Word: the text is not accepted when the conversion ended late; in time it is', async () => {
        const docx = makeDocx(para('Hello there'));
        const inTime = await readDocument(job('word', DOCX), docx);
        expect(inTime.text).toContain('Hello there');
        late.on = true;
        const slow = await readDocument(job('word', DOCX), docx);
        expect(slow.outcome).toBe('timeout');
        expect(slow.text).not.toContain('Hello there');
    });

    it('spreadsheet: a workbook parsed late is not given as a normal preview; in time it is', async () => {
        const wb = XLSXReal.utils.book_new();
        XLSXReal.utils.book_append_sheet(wb, XLSXReal.utils.aoa_to_sheet([['a', 1]]), 'Data');
        const bytes = new Uint8Array(XLSXReal.write(wb, { type: 'array', bookType: 'xlsx' }));
        const inTime = await readDocument(job('spreadsheet', XLSX_MIME), bytes);
        expect(inTime.text).toContain('Data');
        late.on = true;
        const slow = await readDocument(job('spreadsheet', XLSX_MIME), bytes);
        expect(slow.outcome).toBe('timeout');
    });

    it('PDF: a document that finished loading late is not read for its text; in time it is', async () => {
        const pdf = makePdf('Quarterly numbers');
        const inTime = await readDocument(job('pdf', 'application/pdf'), pdf);
        expect(inTime.text).toContain('Quarterly');
        late.on = true;
        const slow = await readDocument(job('pdf', 'application/pdf', { timeLimitMs: 50 }), pdf).catch((error: unknown) => error);
        const refused = slow instanceof Error ? slow.message : (slow as { outcome?: string }).outcome;
        expect(String(refused)).toMatch(/timeout|too long/);
    });

    it('PDF: no time left after the library is loaded refuses at once', async () => {
        const slow = await readDocument(job('pdf', 'application/pdf', { timeLimitMs: 0 }), makePdf('x')).catch((error: unknown) => error);
        const refused = slow instanceof Error ? slow.message : (slow as { outcome?: string }).outcome;
        expect(String(refused)).toMatch(/timeout|too long/);
    });
});
