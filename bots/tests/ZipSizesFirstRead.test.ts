/**
 * Orbit's two ZIP sizes hold from a bot's very first message: they are asked for before the ZIP is read, not left to the
 * reply that comes after it. Direct messages and nearby chat both read through formatParsedAttachment.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ startSpanManual: vi.fn(), startInactiveSpan: vi.fn(), getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })), getActiveSpan: vi.fn(() => null), setConversationId: vi.fn(), captureException: vi.fn() }));
vi.mock('@sentry/core', () => ({ _INTERNAL_setSpanForScope: vi.fn() }));
vi.mock('../ai/PostHogClient', () => ({ captureAiGeneration: vi.fn(), captureAiTrace: vi.fn(), flushPostHog: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

import { AIService, readWebPageForTool } from '../ai/AIService';
import { BaseBehavior, type BehaviorConfig } from '../behaviors/BaseBehavior';
import { FileParser } from '../services/FileParser';
import { resetZipSizes, setZipSizeLimits, zipSizeLimits } from '../services/filereading/limits';
import { makeZip } from './helpers/office';

const MiB = 1024 * 1024;
const URL_OF_ZIP = 'https://cdn.test/papers.zip';
const URL_OF_ANOTHER = 'https://cdn.test/more.zip';

class Reader extends BaseBehavior {
    constructor(service: AIService) {
        super({} as BehaviorConfig);
        this.aiService = service;
    }
    update(): void {}
    onChatMessage(): Promise<void> { return Promise.resolve(); }
    getConversationMemory(): null { return null; }
    generateAIResponseStream(): Promise<void> { return Promise.resolve(); }
    read(more?: string[]): Promise<string> {
        return this.formatParsedAttachment('here', URL_OF_ZIP, 'application/zip', 'file', more, 'brick-1');
    }
}

// One file over the one-file size, then three that each fit and are past the total together
const zip = makeZip([
    { name: 'minutes.txt', data: `long minutes ${'x'.repeat(1.2 * MiB)}` },
    { name: 'one.txt', data: `first ${'x'.repeat(0.9 * MiB)}` },
    { name: 'two.txt', data: `second ${'x'.repeat(0.9 * MiB)}` },
    { name: 'three.txt', data: `third ${'x'.repeat(0.9 * MiB)}` },
]);
const bytes = zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer;

const answer = (limits: Record<string, number> | undefined) => ({ source: 'universe-ai', ...(limits ? { limits } : {}) });
const small = { zipTotalBytes: 2 * MiB, zipFileBytes: MiB };

describe("a ZIP is read under Orbit's sizes from the first message", () => {
    const getBotAiCredentials = vi.fn();
    const service = () => new AIService({ setHistoryWindow: vi.fn() } as never, { isConfigured: () => true, getBotAiCredentials } as never, 'http://admin.local');
    const reader = () => new Reader(service());
    const file = { bytes, type: 'application/zip' };
    const read = (behavior: Reader, more?: string[]) => FileParser.withLoadedFiles(new Map([[URL_OF_ZIP, file], [URL_OF_ANOTHER, file]]), () => behavior.read(more));

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        getBotAiCredentials.mockReset();
        resetZipSizes();
    });

    it('holds both sizes on a fresh server, and the newest ones once it is warm', async () => {
        const behavior = reader();
        getBotAiCredentials.mockResolvedValue(answer(small));
        const first = await read(behavior);
        expect(first).toContain('[1] minutes.txt — not read: it is 1.3 MB, over the 1 MB limit for one file inside a ZIP');
        expect(first).toContain('[4] three.txt — not read: it is');
        expect(first).toContain('2 MB limit for the whole ZIP');

        getBotAiCredentials.mockResolvedValue(answer({ zipTotalBytes: 10 * MiB, zipFileBytes: 2 * MiB }));
        expect(await read(behavior)).not.toContain('not read');

        getBotAiCredentials.mockResolvedValue(answer(small));
        expect(await read(behavior)).toContain('[1] minutes.txt — not read');
    }, 30_000);

    it('does not open a ZIP while Orbit has never answered and cannot be asked', async () => {
        const behavior = reader();
        getBotAiCredentials.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(answer(small));
        const unread = await read(behavior);
        expect(unread).toContain('(Summary: ZIP file not read: it could not be read just now)');
        expect(unread).not.toContain('first ');
        expect(unread).not.toContain('BEGIN DOCUMENT CONTENT');
        expect(await read(behavior)).toContain('[1] minutes.txt — not read');
    }, 30_000);

    it("uses this server's own for an older Orbit, and the last sizes when Orbit cannot be asked", async () => {
        const behavior = reader();
        getBotAiCredentials.mockResolvedValueOnce(answer(undefined));
        expect(await read(behavior)).not.toContain('not read');

        getBotAiCredentials.mockResolvedValueOnce(answer(small)).mockRejectedValueOnce(new Error('down'));
        await read(behavior);
        expect(await read(behavior)).toContain('[1] minutes.txt — not read');
    }, 30_000);

    it('asks Orbit once for a message with several ZIPs, and not at all while ZIP reading is off', async () => {
        getBotAiCredentials.mockResolvedValue(answer(small));
        const both = await read(reader(), [URL_OF_ANOTHER]);
        expect(both.match(/\[1\] minutes\.txt — not read/g)).toHaveLength(2);
        expect(getBotAiCredentials).toHaveBeenCalledTimes(1);

        getBotAiCredentials.mockReset().mockRejectedValue(new Error('down'));
        vi.stubEnv('BOT_ZIP_READING', 'off');
        expect(await read(reader())).toContain('reading is switched off');
        expect(getBotAiCredentials).not.toHaveBeenCalled();
    }, 30_000);

    it('waits only briefly for a slow Orbit once there are sizes, and takes its answer when it lands', async () => {
        vi.useFakeTimers();
        const warm = service();
        getBotAiCredentials.mockResolvedValueOnce(answer(small));
        await warm.loadZipSizeLimits('brick-1');

        let land!: (value: unknown) => void;
        getBotAiCredentials.mockReturnValueOnce(new Promise((resolve) => { land = resolve; }));
        const slow = warm.loadZipSizeLimits('brick-1');
        await vi.advanceTimersByTimeAsync(2000);
        expect(await slow).toBe(true);
        expect(zipSizeLimits().maxTotalBytes).toBe(2 * MiB);

        land(answer({ zipTotalBytes: 10 * MiB, zipFileBytes: 2 * MiB }));
        await vi.advanceTimersByTimeAsync(0);
        expect(zipSizeLimits().maxTotalBytes).toBe(10 * MiB);
    });

    it('waits for a slow Orbit on a fresh server, and does not open the ZIP if it never answers', async () => {
        vi.useFakeTimers();
        let fail!: (error: Error) => void;
        getBotAiCredentials.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
        let opened: boolean | undefined;
        const cold = service().loadZipSizeLimits('brick-1').then((value) => { opened = value; });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(opened).toBeUndefined();
        fail(new Error('timeout'));
        await cold;
        expect(opened).toBe(false);
    });

    const readPage = () => FileParser.withLoadedFiles(new Map([[URL_OF_ZIP, file]]), () => readWebPageForTool(URL_OF_ZIP, 50_000, 'brick-1'));

    it('asks before the web page tool opens a ZIP', async () => {
        service();
        getBotAiCredentials.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(answer(small));
        expect(await readPage()).toEqual({ url: URL_OF_ZIP, summary: 'ZIP file not read: it could not be read just now' });
        const page = String((await readPage()).content);
        expect(page).toContain('[1] minutes.txt — not read: it is 1.3 MB, over the 1 MB limit for one file inside a ZIP');
        expect(page).toContain('2 MB limit for the whole ZIP');
        expect(getBotAiCredentials).toHaveBeenLastCalledWith('brick-1');
    }, 30_000);

    it('keeps the newest ask’s sizes when another bot’s older answer lands late', async () => {
        const shared = service();
        let land!: (value: unknown) => void;
        getBotAiCredentials.mockReturnValueOnce(new Promise((resolve) => { land = resolve; })).mockResolvedValueOnce(answer(small));
        const older = shared.loadZipSizeLimits('brick-2');
        await shared.loadZipSizeLimits('brick-3');
        land(answer({ zipTotalBytes: 10 * MiB, zipFileBytes: 2 * MiB }));
        await older;
        getBotAiCredentials.mockRejectedValue(new Error('down'));
        expect(await read(new Reader(shared))).toContain('[1] minutes.txt — not read');
    }, 30_000);

    it('reads under the sizes it was let in with, whatever lands while the file downloads', async () => {
        const behavior = reader();
        getBotAiCredentials.mockResolvedValue(answer(small));
        vi.spyOn(FileParser as unknown as { fetchBuffer(): Promise<ArrayBuffer> }, 'fetchBuffer').mockImplementation(async () => {
            setZipSizeLimits({ zipTotalBytes: 10 * MiB, zipFileBytes: 2 * MiB });
            return bytes.slice(0);
        });
        expect(await read(behavior)).toContain('[1] minutes.txt — not read');
    }, 30_000);

    it('learns nothing about the sizes from one bot Orbit does not find', async () => {
        const shared = service();
        getBotAiCredentials.mockResolvedValueOnce(null);
        expect(await shared.loadZipSizeLimits('brick-a')).toBe(false);
        getBotAiCredentials.mockRejectedValueOnce(new Error('down'));
        expect(await read(new Reader(shared))).toContain('(Summary: ZIP file not read: it could not be read just now)');

        // Slow for the next bot: it waits for the answer and reads under it
        let land!: (value: unknown) => void;
        getBotAiCredentials.mockReturnValueOnce(new Promise((resolve) => { land = resolve; }));
        vi.useFakeTimers();
        let opened: boolean | undefined;
        const slow = shared.loadZipSizeLimits('brick-b').then((value) => { opened = value; });
        await vi.advanceTimersByTimeAsync(3200);
        expect(opened).toBeUndefined();
        land(answer(small));
        await slow;
        expect(opened).toBe(true);
        expect(zipSizeLimits()).toEqual({ maxTotalBytes: 2 * MiB, maxMemberBytes: MiB });
    }, 30_000);

    it("uses this server's own when there is no Orbit to ask", async () => {
        const alone = new AIService({ setHistoryWindow: vi.fn() } as never, { isConfigured: () => false, getBotAiCredentials } as never, '');
        expect(await read(new Reader(alone))).not.toContain('not read');
        expect(getBotAiCredentials).not.toHaveBeenCalled();
    }, 30_000);
});
