import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import { MCPConnector } from '../mcp/MCPConnector';

vi.mock('axios');

/** An App Universe pays for per use: the price a card showed goes with the call, so Orbit never charges more than it. */
describe('the price of a paid App', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        vi.mocked(axios.get).mockReset();
        vi.mocked(axios.post).mockReset();
        vi.mocked(axios.put).mockReset();
    });

    const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`;

    /** Orbit: its list of the bot's Apps, and each App's own list, priced as `orbit.price` says now. */
    function fakeOrbit(serverId: string) {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service-token');
        const orbit = { price: 400_000, policyRevision: 1, listReads: 0, calls: [] as Array<Record<string, unknown>> };
        vi.mocked(axios.get).mockImplementation((async (url: string) =>
            url.endsWith('/tools')
                ? { data: { tools: [] } }
                : { data: [{ id: serverId, name: 'Music maker', serverUrl: 'https://never.invalid/mcp', authType: 'none', enabled: true, readyMade: true, takesWait: true, connectionId: 'conn-1', policyRevision: orbit.policyRevision }] }) as never);
        vi.mocked(axios.put).mockResolvedValue({ data: {} } as never);
        vi.mocked(axios.post).mockImplementation((async (url: string, payload: { message?: { method?: string; id?: string } }) => {
            if (!url.endsWith('/api/ready-made/link')) return { data: {} };
            const { method, id } = payload.message!;
            if (method === 'tools/list') orbit.listReads++;
            if (method === 'tools/call') orbit.calls.push(payload as Record<string, unknown>);
            const result =
                method === 'initialize'
                    ? { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'music', version: '1' } }
                    : method === 'tools/list'
                      ? { tools: [{ name: 'maker_make_song', title: `Make a song · ${dollars(orbit.price)} a use`, inputSchema: { type: 'object' }, _meta: { priceMicros: orbit.price } }] }
                      : { content: [{ type: 'text', text: 'ok' }] };
            return { data: { status: method === 'notifications/initialized' ? 202 : 200, contentType: 'application/json', sessionId: null, body: JSON.stringify({ jsonrpc: '2.0', id, result }) } };
        }) as never);
        return orbit;
    }

    const entryOf = async (botId: string) => (await MCPConnector.discoverToolsWithMapping(botId, 'http://orbit.test', 'admin', 'service-token')).toolServerMap.get('maker_make_song')!;

    it('is on the tool as listed, and a change of Orbit’s policy reads the list again', async () => {
        const orbit = fakeOrbit('paid-1');
        const first = await entryOf('bot-price-1');
        expect(first).toMatchObject({ takesWait: true, priceMicros: 400_000 });
        const reads = orbit.listReads;

        // The kept list stands while the policy does
        orbit.price = 900_000;
        expect(await entryOf('bot-price-1')).toMatchObject({ priceMicros: 400_000, fingerprint: first.fingerprint });
        expect(orbit.listReads).toBe(reads);

        orbit.policyRevision = 2;
        const raised = await entryOf('bot-price-1');
        expect(orbit.listReads).toBe(reads + 1);
        expect(raised).toMatchObject({ priceMicros: 900_000, title: 'Make a song · $0.90 a use' });
        // A card saved at the old price no longer matches the tool
        expect(raised.fingerprint).not.toBe(first.fingerprint);
    });

    it('goes with an approved call, with the task it was asked in', async () => {
        const orbit = fakeOrbit('paid-2');
        const entry = await entryOf('bot-price-2');
        const service = new AIService(null!, null!, 'http://orbit.test');
        service.useAppUse(async () => ({ allowed: true }));
        // The price moved after the card was made: what was on the card is still what is sent, and Orbit refuses it
        orbit.price = 900_000;
        await service.runApprovedTool('bot-price-2', entry, 'maker_make_song', {}, 'u-sara', 120, { heading: 'makesNew', callId: 'attempt-1', taskKey: 'instant-turn-1' });
        expect(orbit.calls).toHaveLength(1);
        expect(orbit.calls[0]).toMatchObject({ callId: 'attempt-1', priceMicros: 400_000, taskKey: 'instant-turn-1' });
    });

    const link = (priceMicros: number) => ({ orbitUrl: 'http://orbit.test', botId: 'bot-ack', serverId: 'paid-ack', callId: 'call-1', takesWait: true, priceMicros });
    const call = (priceMicros: number, signal?: AbortSignal) =>
        MCPConnector.executeToolCall('paid-ack', 'https://never.invalid/mcp', 'maker_make_song', {}, 'none', undefined, undefined, undefined, signal, 30_000, link(priceMicros));
    const posted = () => vi.mocked(axios.post).mock.calls.map(([, payload]) => payload as { message: { method: string }; callId?: string });
    const received = () => posted().filter((payload) => payload.message.method === 'universe/received');

    it('tells Orbit the paid answer is here, under the same call id, once', async () => {
        fakeOrbit('paid-ack');
        await call(400_000);
        expect(received()).toEqual([expect.objectContaining({ botId: 'bot-ack', serverId: 'paid-ack', callId: 'call-1' })]);
        expect(posted().at(-1)!.message.method).toBe('universe/received');
    });

    it('says nothing for a free call, or when the task was stopped while the answer was on its way', async () => {
        fakeOrbit('paid-ack');
        await call(0);
        expect(received()).toHaveLength(0);
        const stop = new AbortController();
        const orbit = vi.mocked(axios.post).getMockImplementation()!;
        vi.mocked(axios.post).mockImplementation((async (url: string, payload: { message: { method: string } }) => {
            const answer = await orbit(url, payload);
            if (payload.message.method === 'tools/call') stop.abort();
            return answer;
        }) as never);
        await call(400_000, stop.signal);
        expect(received()).toHaveLength(0);
    });

    const whole = JSON.stringify({ jsonrpc: '2.0', id: '2', result: { content: [{ type: 'text', text: 'ok' }] } });
    /** The paid call is answered 200 with this body in place of the usual one. */
    function answerWith(body: string, contentType: string) {
        fakeOrbit('paid-ack');
        const orbit = vi.mocked(axios.post).getMockImplementation()!;
        vi.mocked(axios.post).mockImplementation((async (url: string, payload: { message: { method: string } }) =>
            payload.message.method === 'tools/call' ? { data: { status: 200, contentType, sessionId: null, body } } : orbit(url, payload)) as never);
    }

    it.each([
        ['cut off', whole.slice(0, 40), 'application/json'],
        ['not JSON', '<html>Bad gateway</html>', 'application/json'],
        ['empty', '', 'application/json'],
        ['a stream cut off', `event: message\ndata: ${whole.slice(0, 40)}`, 'text/event-stream'],
        ['a stream that ends before the answer', 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n', 'text/event-stream'],
    ])('says nothing, so nothing is charged, for an answer that is %s', async (_what, body, contentType) => {
        answerWith(body, contentType);
        await call(400_000);
        expect(received()).toHaveLength(0);
    });

    it('tells Orbit about a whole answer that came as a stream', async () => {
        answerWith(`event: message\ndata: ${whole}\n\n`, 'text/event-stream');
        await call(400_000);
        expect(received()).toHaveLength(1);
    });

    it('tries again when Orbit does not take the word, and never loses the answer over it', async () => {
        fakeOrbit('paid-ack');
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const orbit = vi.mocked(axios.post).getMockImplementation()!;
        vi.mocked(axios.post).mockImplementation((async (url: string, payload: { message: { method: string } }) => {
            if (payload.message.method === 'universe/received') throw new Error('down');
            return orbit(url, payload);
        }) as never);
        const result = await call(400_000);
        expect(received()).toHaveLength(3);
        expect(JSON.stringify(result)).toContain('ok');
    }, 15_000);
});
