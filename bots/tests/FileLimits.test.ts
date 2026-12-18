/** A10. Every file, receipt, response and URL in this suite is local and made up. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import * as XLSX from 'xlsx';
import { buildFile } from '../ai/MakeFileTool';
import { inlineImage } from '../ai/providers/inlineImages';
import { startFileJob } from '../ai/ComputerFileJob';
import { FileParser } from '../services/FileParser';
import { GuestBrickService } from '../server/GuestBrickService';
import { BOT_FILE_DEFAULTS, botFileLimits } from '../services/FileLimits';
import { watchFileLimits } from '../server/watchFileLimits';
import { DEFAULT_VOICE_ORBIT_SETTINGS } from '../voice/settings';
import { makeZip } from './helpers/office';

const MiB = 1024 * 1024;
const base = 'https://settings.test/tenant/';
const link = 'https://files.test/book';
const settings = (over: Record<string, unknown>) => ({ data: { values: { ...BOT_FILE_DEFAULTS, ...over } } });
let stop: (() => void) | undefined;

async function saved(over: Record<string, unknown>) {
    const get = vi.spyOn(axios, 'get').mockResolvedValue(settings(over));
    stop = await watchFileLimits(base);
    return get;
}

afterEach(() => {
    stop?.();
    stop = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

function parse(bytes: ArrayBuffer, type: string) {
    return FileParser.withLoadedFiles(new Map([[link, { bytes, type }]]), () => FileParser.parseFile(link, type));
}

describe('file limits in Orbit', () => {
    it('reads before startup, retries a lost refresh without widening and stops without a live timer', async () => {
        vi.useFakeTimers();
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const get = await saved({ brickReadMb: 2, brickMakeMb: 9, personFileMb: 20 });
        expect(get).toHaveBeenCalledWith(base + 'api/file-limits', expect.objectContaining({ headers: { 'Cache-Control': 'no-store' } }));
        const first = botFileLimits();
        expect(first).toMatchObject({ brickReadMb: 2, brickMakeMb: 9, brickFileMb: 10 });
        expect(first).not.toHaveProperty('personFileMb');
        get.mockRejectedValueOnce(new Error('private test string')).mockResolvedValueOnce(settings({ brickReadMb: 4 }));
        const interval = DEFAULT_VOICE_ORBIT_SETTINGS.limitsCacheMs;
        await vi.advanceTimersByTimeAsync(interval);
        expect(botFileLimits()).toMatchObject({ brickReadMb: 2, brickMakeMb: 8 });
        expect(warning.mock.calls).toEqual([['file_limits_unavailable']]);
        await vi.advanceTimersByTimeAsync(interval);
        expect(botFileLimits().brickReadMb).toBe(4);
        expect(first.brickReadMb).toBe(2);
        stop?.();
        await vi.advanceTimersByTimeAsync(interval);
        expect(get).toHaveBeenCalledTimes(3);
    });

    it('defaults on cold failure, rejects malformed values and enforces the worker and transport ceilings', async () => {
        vi.useFakeTimers();
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const get = vi.spyOn(axios, 'get').mockRejectedValueOnce(new Error('unavailable'));
        stop = await watchFileLimits(base);
        expect(botFileLimits()).toEqual(BOT_FILE_DEFAULTS);
        get.mockResolvedValueOnce(settings({ brickReadMb: 26, brickMakeMb: 11, brickMakeCells: 250001, brickSendMb: 51, brickSheetRows: 0, guestFiles: '1', computerInputMb: 1.5 }));
        await vi.advanceTimersByTimeAsync(DEFAULT_VOICE_ORBIT_SETTINGS.limitsCacheMs);
        expect(botFileLimits()).toMatchObject({ brickReadMb: 25, brickMakeMb: 10, brickMakeCells: 250000, brickSendMb: 50, brickSheetRows: 200, guestFiles: 10, computerInputMb: 25 });
        expect(warning.mock.calls).toEqual([['file_limits_unavailable'], ['file_limits_invalid']]);
    });

    it('checks actual bytes below, at and over a smaller read limit, independently of person sends', async () => {
        await saved({ brickReadMb: 1, personFileMb: 20 });
        for (const size of [MiB - 1, MiB]) {
            expect((await parse(new ArrayBuffer(size), 'text/plain')).summary).toContain('Text file');
        }
        expect((await parse(new ArrayBuffer(MiB + 1), 'text/plain')).text).toContain('over 1MB');
    });

    it('keeps Markdown bytes, CSV cells and workbook tabs independent', async () => {
        await saved({ brickMakeMb: 1, brickMakeCells: 2, brickMakeTabs: 1 });
        const md = (n: number) => buildFile({ name: 'sample', format: 'md', content: 'x'.repeat(n) });
        for (const n of [MiB - 1, MiB]) expect(await md(n)).toHaveProperty('file');
        expect('error' in (await md(MiB + 1))).toBe(true);
        expect(await buildFile({ name: 'sample', format: 'csv', rows: [[1, 2]] })).toHaveProperty('file');
        expect(await buildFile({ name: 'sample', format: 'csv', rows: [[1, 2, 3]] })).toMatchObject({ error: { reason: 'too_big' } });
        const sheets = ['A', 'B'].map((name) => ({ name, rows: [[name]] }));
        expect(await buildFile({ name: 'sample', format: 'xlsx', sheets })).toMatchObject({ error: { reason: 'too_big' } });
    });

    it('applies the same preview snapshot to a workbook and a workbook in a ZIP', async () => {
        await saved({ brickSheetRows: 1, brickSheetColumns: 2, brickSheetLinks: 1, brickSheetCellChars: 4, brickSheetTabs: 1 });
        const book = XLSX.utils.book_new();
        const sheet = XLSX.utils.aoa_to_sheet([['sample', 'ok', 'end'], ['late']]);
        sheet.A1.l = { Target: 'https://one.test/' };
        sheet.B1.l = { Target: 'https://two.test/' };
        XLSX.utils.book_append_sheet(book, sheet, 'One');
        XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([]), 'Two');
        const bytes = XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
        const zip = makeZip([{ name: 'book.xlsx', data: Buffer.from(bytes) }]);
        for (const result of [await parse(bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), await parse(Uint8Array.from(zip).buffer, 'application/zip')]) {
            expect(result.text).toContain('R1: sam… | ok');
            expect(result.text).toContain('https://one.test/');
            expect(result.text).not.toMatch(/late|\| end|two\.test|2\. Two/);
            expect(result.truncated).toBe(true);
        }
    });

    it('checks an inline image stream even if the declared size is absent', async () => {
        await saved({ brickImageMb: 1 });
        vi.spyOn(FileParser, 'validateUrl').mockResolvedValue(undefined);
        vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(MiB + 1), { headers: { 'content-type': 'image/png' } })));
        expect((await inlineImage(link)) === link).toBe(true);
    });

    it('refuses a new guest batch, file or combined size before claiming a reply', async () => {
        await saved({ guestFiles: 2, guestFileMb: 1, guestTurnMb: 1 });
        const readUpload = vi.fn(async (_guest: string, size: number) => ({ ok: true, bytes: new Uint8Array(size) }));
        const admin = { getGuestBrick: vi.fn(), claimGuestBrickReply: vi.fn(async () => ({ allowed: false })) };
        const service = new GuestBrickService(admin as never, {} as never, undefined, { readUpload } as never);
        const ask = (files: number[]) => service.reply({ guestId: 'guest', turnId: 'turn', message: '', roomUrl: 'https://room.test/', history: [], saidNeedsAccount: false, files });
        expect(await ask([1, 1, 1])).toEqual({ kind: 'upload', why: 'refused' });
        expect(readUpload).not.toHaveBeenCalled();
        expect(await ask([MiB + 1])).toEqual({ kind: 'upload', why: 'too-big' });
        expect(await ask([MiB, 1])).toEqual({ kind: 'upload', why: 'too-big' });
        expect(admin.claimGuestBrickReply).not.toHaveBeenCalled();
        await ask([MiB - 1, 1]);
        expect(admin.claimGuestBrickReply).toHaveBeenCalledOnce();
    });

    it('checks an old computer card against the limit now in force before a new start', async () => {
        await saved({ computerInputMb: 1 });
        const startComputerJob = vi.fn();
        const card = { file: 'f12', name: 'sample.zip', bytes: MiB + 1, job: 'Read', details: 'Read the sample', writes: false, room: '!dm:matrix.test', archive: true };
        const result = await startFileJob({ startComputerJob }, 'b1', 'person', card, 'tap');
        expect(startComputerJob).not.toHaveBeenCalled();
        expect(result).toMatchObject({ error: expect.stringContaining('1 MB'), outcome: 'not_sent' });
    });
});
