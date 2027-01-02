import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { AdminApiService } from '../server/AdminApiService';

vi.mock('axios', () => ({ default: { post: vi.fn(), isAxiosError: () => false } }));

const post = axios.post as unknown as ReturnType<typeof vi.fn>;

describe('the report of what a model call used', () => {
    beforeEach(() => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'bot-token');
        post.mockReset();
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it('is sent with a time limit, so one that never comes back cannot hold what waits on it', async () => {
        post.mockResolvedValue({ status: 200, data: {} });
        await new AdminApiService('http://orbit.test', 'admin-token').trackAIUsage({ botId: 'brick-1', providerId: 'deepseek-flash', tokensUsed: 10 });
        expect(post).toHaveBeenCalledTimes(1);
        const [url, , options] = post.mock.calls[0];
        expect(url).toBe('http://orbit.test/api/bots/ai-usage');
        expect(options.timeout).toBeGreaterThan(0);
    });

    it.each([
        ['a gateway page', '<html>gateway</html>', false],
        ['an empty answer', '', false],
        ['another service’s JSON', { ok: true }, false],
        ['Orbit’s own word', { status: 'tracked' }, true],
    ])('is counted only when Orbit says so: %s', async (_case, data, counted) => {
        post.mockResolvedValue({ status: 200, data });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await expect(new AdminApiService('http://orbit.test', 'admin-token').trackAIUsage({ botId: 'brick-1', providerId: 'deepseek-flash' })).resolves.toBe(counted);
    });

    it('carries the report’s own id, so Orbit knows it when it is sent again', async () => {
        post.mockResolvedValue({ status: 200, data: { status: 'tracked' } });
        await new AdminApiService('http://orbit.test', 'admin-token').trackAIUsage({ botId: 'brick-1', providerId: 'deepseek-flash', reportId: '0f0e0d0c-1111-4222-8333-444455556666' });
        expect(post.mock.calls[0][1]).toMatchObject({ reportId: '0f0e0d0c-1111-4222-8333-444455556666' });
    });

    it('says why a try failed without writing down what was sent', async () => {
        const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        post.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { config: { headers: { Authorization: 'Bearer bot-token' }, data: '{"userId":"uuid-sara"}' } }));
        await new AdminApiService('http://orbit.test', 'admin-token').trackAIUsage({ botId: 'brick-1', providerId: 'deepseek-flash', userId: 'uuid-sara' });
        const written = said.mock.calls.map((call) => inspect(call, { depth: 5 })).join('\n');
        expect(written).toContain('ECONNREFUSED');
        expect(written).not.toContain('uuid-sara');
        expect(written).not.toContain('Bearer');
    });

    it.each([
        ['Orbit refusing the report', 400, { error: 'botId and providerId are required' }, 'refused'],
        ['Orbit not knowing the provider', 404, { error: 'Provider not found' }, 'refused'],
        ['Orbit turning a work report down', 400, { error: 'Invalid work report' }, 'refused'],
        ['a proxy with no Orbit behind it', 404, '404 page not found', false],
        ['something in between answering in its own words', 404, { error: 'upstream route unavailable' }, false],
        ['a token turned down', 401, { error: 'Unauthorized' }, false],
        ['Orbit not having saved it', 503, { error: 'Could not save usage' }, false],
    ])('says whether sending again could help: %s', async (_case, status, data, answer) => {
        post.mockRejectedValue(Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data } }));
        await expect(new AdminApiService('http://orbit.test', 'admin-token').trackAIUsage({ botId: 'brick-1', providerId: 'deepseek-flash' })).resolves.toBe(answer);
    });

    it('does not throw when the time runs out', async () => {
        post.mockRejectedValue(Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' }));
        await expect(new AdminApiService('http://orbit.test', 'admin-token').trackAIUsage({ botId: 'brick-1', providerId: 'deepseek-flash' })).resolves.toBe(false);
    });
});
