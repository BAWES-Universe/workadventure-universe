import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MCPConnector, REQUEST_TIMEOUT } from '../mcp/MCPConnector';

vi.mock('axios');

/** How long a call through Orbit is waited for: an App that may take minutes says so, and only it waits longer than Orbit's minute. */
describe('the wait for a call through Orbit', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.mocked(axios.post).mockReset();
    });

    const run = async (serverId: string, timeoutMs: number | undefined, takesWait: boolean) => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service-token');
        const sent: Array<{ method?: string; waitMs?: number; timeout?: number }> = [];
        vi.mocked(axios.post).mockImplementation((async (_url: string, payload: { message: { method?: string; id?: string }; waitMs?: number }, config: { timeout?: number }) => {
            const { method, id } = payload.message;
            sent.push({ method, waitMs: payload.waitMs, timeout: config.timeout });
            const result = method === 'initialize' ? { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'app', version: '1' } } : { content: [{ type: 'text', text: 'ok' }] };
            return { data: { status: method === 'notifications/initialized' ? 202 : 200, contentType: 'application/json', sessionId: null, body: JSON.stringify({ jsonrpc: '2.0', id, result }) } };
        }) as never);
        await MCPConnector.executeToolCall(serverId, '', 'maker_make_song', {}, 'none', undefined, undefined, undefined, undefined, timeoutMs, {
            orbitUrl: 'http://orbit.test',
            botId: 'bot-1',
            serverId,
            callId: `call-${serverId}`,
            ...(takesWait ? { takesWait: true } : {}),
        });
        return { call: sent.find((one) => one.method === 'tools/call')!, others: sent.filter((one) => one.method !== 'tools/call') };
    };

    it('waits the bot’s Patience for an App that takes minutes, and tells Orbit how long', async () => {
        const { call, others } = await run('slow-1', 300_000, true);
        expect(call.waitMs).toBeGreaterThan(295_000);
        expect(call.waitMs).toBeLessThanOrEqual(300_000);
        expect(call.timeout).toBe(call.waitMs);
        // Opening the session is not the slow part, and is never told a wait
        expect(others.every((one) => one.waitMs === undefined && one.timeout! <= 60_000)).toBe(true);
    });

    it('waits as long as for any other tool when the bot has no Patience of its own', async () => {
        const { call } = await run('slow-2', undefined, true);
        expect(call.waitMs).toBeGreaterThan(REQUEST_TIMEOUT - 5_000);
        expect(call.waitMs).toBeLessThanOrEqual(REQUEST_TIMEOUT);
    });

    it('changes nothing for any other App', async () => {
        const { call } = await run('quick-1', 300_000, false);
        expect(call.waitMs).toBeUndefined();
        expect(call.timeout).toBe(60_000);
    });
});
