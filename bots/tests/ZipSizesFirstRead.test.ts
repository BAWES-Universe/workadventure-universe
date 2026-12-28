/**
 * Orbit's two ZIP sizes hold from a bot's very first message: they are asked for before the ZIP is read, not left to the
 * reply that comes after it. Direct messages and nearby chat both read through formatParsedAttachment.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ startSpanManual: vi.fn(), startInactiveSpan: vi.fn(), getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })), getActiveSpan: vi.fn(() => null), setConversationId: vi.fn(), captureException: vi.fn() }));
vi.mock('@sentry/core', () => ({ _INTERNAL_setSpanForScope: vi.fn() }));
vi.mock('../ai/PostHogClient', () => ({ captureAiGeneration: vi.fn(), captureAiTrace: vi.fn(), flushPostHog: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

import { AIService } from '../ai/AIService';
import { BaseBehavior, type BehaviorConfig } from '../behaviors/BaseBehavior';
import { FileParser } from '../services/FileParser';
import { setZipSizeLimits } from '../services/filereading/limits';
import { makeZip } from './helpers/office';

const MiB = 1024 * 1024;
const URL_OF_ZIP = 'https://cdn.test/papers.zip';

class Reader extends BaseBehavior {
    constructor(service: AIService) {
        super({} as BehaviorConfig);
        this.aiService = service;
    }
    update(): void {}
    onChatMessage(): Promise<void> { return Promise.resolve(); }
    getConversationMemory(): null { return null; }
    generateAIResponseStream(): Promise<void> { return Promise.resolve(); }
    read(): Promise<string> {
        return this.formatParsedAttachment('here', URL_OF_ZIP, 'application/zip', 'file', undefined, 'brick-1');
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
    const reader = () => new Reader(new AIService({ setHistoryWindow: vi.fn() } as never, { isConfigured: () => true, getBotAiCredentials } as never, 'http://admin.local'));
    const read = (behavior: Reader) => FileParser.withLoadedFiles(new Map([[URL_OF_ZIP, { bytes, type: 'application/zip' }]]), () => behavior.read());

    afterEach(() => {
        getBotAiCredentials.mockReset();
        setZipSizeLimits({});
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
        // An Orbit so old that it has no such route answers "not found"
        getBotAiCredentials.mockResolvedValueOnce(null);
        expect(await read(reader())).not.toContain('not read');

        getBotAiCredentials.mockResolvedValueOnce(answer(small)).mockRejectedValueOnce(new Error('down'));
        await read(behavior);
        expect(await read(behavior)).toContain('[1] minutes.txt — not read');
    }, 30_000);
});
