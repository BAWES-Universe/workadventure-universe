import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { AdminApiService, COMPUTER_CLOCK_AHEAD_HEADER } from '../server/AdminApiService';

vi.mock('axios', () => ({ default: { request: vi.fn(), isAxiosError: () => false } }));

const request = axios.request as unknown as ReturnType<typeof vi.fn>;
const NOW = Date.parse('2026-12-31T12:00:00Z');

/** An answer of Orbit's, stamped `before` milliseconds before this server read it (the way here, plus how far this server's clock is ahead). */
const answered = (before: number | null) => ({
    status: 200,
    data: { ok: true, review: false, job: { id: 'job-1', status: 'running', queuedFor: null } },
    headers: before === null ? {} : { date: new Date(NOW - before).toUTCString() },
});

describe('how far the chat clock can be ahead of Orbit’s, sent with a computer start', () => {
    let admin: AdminApiService;

    beforeEach(() => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'bot-token');
        vi.spyOn(Date, 'now').mockReturnValue(NOW);
        request.mockReset();
        admin = new AdminApiService('http://orbit.test', 'admin-token');
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    const sentWithStart = async (): Promise<string | undefined> => {
        request.mockResolvedValueOnce(answered(null));
        await admin.startComputerJob('brick-1', 'user-1', { title: 'Open the page' });
        const [{ headers }] = request.mock.calls.at(-1) as [{ headers: Record<string, string> }];
        return headers[COMPUTER_CLOCK_AHEAD_HEADER];
    };

    it('is the least seen in Orbit’s answers: an answer that was slow on the way only loosens it', async () => {
        for (const before of [9000, 3000, 20_000]) {
            request.mockResolvedValueOnce(answered(before));
            await admin.reviewAppSteps('brick-1', 'user-1', 'Notion', 3);
        }
        expect(await sentWithStart()).toBe('3000');
    });

    it('is not sent before Orbit has answered with a time', async () => {
        expect(await sentWithStart()).toBeUndefined();
    });
});
