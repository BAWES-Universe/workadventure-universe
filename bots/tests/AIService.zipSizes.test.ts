/**
 * The ZIP sizes that come with Orbit's answer for a bot stand for all reads, and an answer without them puts this server's own
 * back; when Orbit cannot be reached, the last answer's stay.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ startSpanManual: vi.fn(), startInactiveSpan: vi.fn(), getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })), getActiveSpan: vi.fn(() => null), setConversationId: vi.fn(), captureException: vi.fn() }));
vi.mock('@sentry/core', () => ({ _INTERNAL_setSpanForScope: vi.fn() }));
vi.mock('../ai/PostHogClient', () => ({ captureAiGeneration: vi.fn(), captureAiTrace: vi.fn(), flushPostHog: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../ai/encryption', () => ({ decryptApiKey: vi.fn(() => 'decrypted-key') }));
vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

import { AIService } from '../ai/AIService';
import { setZipSizeLimits, zipSizeLimits } from '../services/filereading/limits';

const MiB = 1024 * 1024;
const answer = (limits?: Record<string, unknown>) => ({
    providerId: 'deepseek-flash', name: 'DeepSeek', type: 'openai', enabled: true, endpoint: 'https://api.deepseek.com', apiKeyEncrypted: 'iv:tag:data', model: 'm',
    temperature: 0.7, maxTokens: 1000, supportsStreaming: true, supportsVision: null, visionModel: null, defaultVision: false, settings: {}, source: 'universe-ai',
    ...(limits ? { limits } : {}),
});

describe('the ZIP sizes that come with a bot’s answer', () => {
    const getBotAiCredentials = vi.fn();
    const admin: any = { isConfigured: () => true, getBotAiCredentials };
    const ask = (service: AIService, bot: string) => service['resolveProvider']('universe-ai', bot);
    afterEach(() => {
        getBotAiCredentials.mockReset();
        setZipSizeLimits({});
        vi.useRealTimers();
    });

    it.each([
        ['limits without them', { messages: 7 }],
        ['no limits at all', undefined],
    ])("go back to the server's own on an answer with %s", async (_name, limits) => {
        const service = new AIService({ setHistoryWindow: vi.fn() } as never, admin, 'http://admin.local');
        getBotAiCredentials.mockResolvedValueOnce(answer({ zipTotalBytes: 100 * MiB, zipFileBytes: 10 * MiB })).mockResolvedValueOnce(answer(limits));
        await ask(service, 'brick-1');
        expect(zipSizeLimits()).toEqual({ maxTotalBytes: 100 * MiB, maxMemberBytes: 10 * MiB });
        await ask(service, 'brick-2');
        expect(zipSizeLimits()).toEqual({});
    });

    it('ignore a reply’s answer that lands after the answer to a newer ask', async () => {
        const service = new AIService({ setHistoryWindow: vi.fn() } as never, admin, 'http://admin.local');
        let land!: (value: unknown) => void;
        getBotAiCredentials.mockReturnValueOnce(new Promise((resolve) => { land = resolve; })).mockResolvedValueOnce(answer({ zipTotalBytes: 2 * MiB }));
        const older = ask(service, 'brick-1');
        await service.loadZipSizeLimits('brick-2');
        land(answer({ zipTotalBytes: 100 * MiB }));
        await older;
        expect(zipSizeLimits()).toEqual({ maxTotalBytes: 2 * MiB });
    });

    it('stay while Orbit cannot be reached', async () => {
        vi.useFakeTimers();
        const service = new AIService({ setHistoryWindow: vi.fn() } as never, admin, 'http://admin.local');
        getBotAiCredentials.mockResolvedValueOnce(answer({ zipTotalBytes: 100 * MiB })).mockRejectedValueOnce(new Error('down'));
        await ask(service, 'brick-1');
        vi.advanceTimersByTime(service['BOT_CREDENTIAL_TTL'] + 1);
        await ask(service, 'brick-1');
        expect(getBotAiCredentials).toHaveBeenCalledTimes(2);
        expect(zipSizeLimits()).toEqual({ maxTotalBytes: 100 * MiB });
    });
});
