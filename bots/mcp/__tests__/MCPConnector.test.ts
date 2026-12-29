/**
 * Tests for MCPConnector
 *
 * Covers:
 * 1. discoverTools returns tool definitions from a mock HTTP server
 * 2. discoverTools caching works (second call within 1h uses cache)
 * 3. discoverTools graceful degradation (unreachable server returns empty)
 * 4. executeToolCall sends correct JSON-RPC and returns result
 * 5. executeToolCall 60s timeout behaviour (REQUEST_TIMEOUT)
 * 6. Reject legacy secrets, use Orbit for authenticated Apps
 * 7. AIService integration: buildTools includes MCP tools
 * 8. AIService integration: executeToolCalls routes MCP tools correctly
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios from 'axios';
import { lookup } from 'dns/promises';
import { MCPConnector, REQUEST_TIMEOUT, signInRefusalOf, toolTimeoutMs, unsendableHeader, type McpToolDefinition } from '../MCPConnector';
import { narrowToReturns, ownUseOutcomeOf, settleOutcomeOf } from '../AppUse';
import { guardedLookup } from '../outboundGuard';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('../../ai/encryption', () => ({
    decryptApiKey: (val: string | null | undefined) => val || null,
}));

// Every server in these tests is a public one
vi.mock('dns/promises', () => ({
    lookup: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
}));

vi.mock('axios', () => ({
    default: {
        get: vi.fn(),
        post: vi.fn(),
        isCancel: vi.fn(),
        isAxiosError: vi.fn(),
    },
}));

const mockedAxios = vi.mocked(axios, true);

// Helper: make axios.isAxiosError return true for our mock errors
function makeAxiosError(status: number, data?: any): any {
    const err: any = new Error(`HTTP ${status}`);
    err.response = { status, data };
    err.isAxiosError = true;
    return err;
}

// An axios error raised before any answer came back, with the connection error code
function makeNetworkError(code: string): any {
    const err: any = new Error(code);
    err.code = code;
    err.isAxiosError = true;
    return err;
}

// Make isAxiosError work
mockedAxios.isAxiosError.mockImplementation((err: any) => err?.isAxiosError === true);

// ---------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------

const MOCK_CONFIGS = [
    {
        id: 'server-1',
        botId: 'bot-123',
        name: 'Weather Server',
        serverUrl: 'https://weather.example.com/mcp',
        authType: 'none' as const,
        enabled: true,
    },
    {
        id: 'server-2',
        botId: 'bot-123',
        name: 'Math Server',
        serverUrl: 'https://math.example.com/mcp',
        authType: 'none' as const,
        enabled: true,
    },
    {
        id: 'server-3',
        botId: 'bot-123',
        name: 'Disabled Server',
        serverUrl: 'https://disabled.example.com/mcp',
        authType: 'none' as const,
        authConfig: undefined,
        enabled: false,
    },
];

const MOCK_WEATHER_TOOLS_RESPONSE = {
    jsonrpc: '2.0',
    id: '1',
    result: {
        tools: [
            {
                name: 'get_weather',
                description: 'Get current weather for a location',
                inputSchema: {
                    type: 'object',
                    properties: {
                        location: { type: 'string' },
                    },
                    required: ['location'],
                },
            },
            {
                name: 'get_forecast',
                description: 'Get weather forecast',
                inputSchema: {
                    type: 'object',
                    properties: {
                        location: { type: 'string' },
                        days: { type: 'number' },
                    },
                    required: ['location'],
                },
            },
        ],
    },
};

const MOCK_MATH_TOOLS_RESPONSE = {
    jsonrpc: '2.0',
    id: '1',
    result: {
        tools: [
            {
                name: 'calculate',
                description: 'Perform a calculation',
                inputSchema: {
                    type: 'object',
                    properties: {
                        expression: { type: 'string' },
                    },
                    required: ['expression'],
                },
            },
        ],
    },
};

const MOCK_WEATHER_CALL_RESPONSE = {
    jsonrpc: '2.0',
    id: '2',
    result: {
        content: [
            {
                type: 'text',
                text: 'The weather in Paris is 22°C and sunny.',
            },
        ],
    },
};

const MOCK_INIT_RESPONSE = {
    data: {
        jsonrpc: '2.0',
        id: 'init',
        result: {
            protocolVersion: '2024-11-05',
            serverInfo: { name: 'mock-mcp-server', version: '1.0.0' },
            capabilities: {},
        },
    },
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('MCPConnector', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        // Use a fixed date
        vi.setSystemTime(new Date('2025-01-01T00:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
        MCPConnector.clearCache();
    });

    // --- discoverTools ----------------------------------------------------

    describe('discoverTools', () => {
        it('fetches MCP server configs and discovers tools from each enabled server', async () => {
            // Mock admin API returning MCP server configs
            mockedAxios.get.mockResolvedValueOnce({ data: MOCK_CONFIGS });

            // Mock tools/list for a public weather server
            mockedAxios.post.mockImplementation(async (url: string, body: any, config?: any) => {
                if (url === 'https://weather.example.com/mcp') {
                    if (body?.method === 'initialize') {
                        return MOCK_INIT_RESPONSE;
                    }
                    expect(body).toEqual({
                        jsonrpc: '2.0',
                        id: '1',
                        method: 'tools/list',
                    });
                    expect(config?.headers?.Authorization).toBeUndefined();
                    expect(config?.headers?.['Content-Type']).toBe('application/json');
                    return { data: MOCK_WEATHER_TOOLS_RESPONSE };
                }
                if (url === 'https://math.example.com/mcp') {
                    if (body?.method === 'initialize') {
                        return MOCK_INIT_RESPONSE;
                    }
                    expect(body).toEqual({
                        jsonrpc: '2.0',
                        id: '1',
                        method: 'tools/list',
                    });
                    expect(config?.headers?.['X-API-Key']).toBeUndefined();
                    expect(config?.headers?.['Content-Type']).toBe('application/json');
                    return { data: MOCK_MATH_TOOLS_RESPONSE };
                }
                throw new Error(`Unexpected URL: ${url}`);
            });

            const tools = await MCPConnector.discoverTools(
                'bot-123',
                'https://admin.example.com',
                'admin-token',
                'bot-service-token'
            );

            // Verify admin API was called correctly
            expect(mockedAxios.get).toHaveBeenCalledWith(
                'https://admin.example.com/api/bots/bot-123/mcp-servers',
                expect.objectContaining({
                    headers: expect.objectContaining({
                        Authorization: 'Bearer admin-token',
                    }),
                })
            );

            // Should have 3 tools total (2 from weather, 1 from math)
            expect(tools).toHaveLength(3);

            // Weather tools
            expect(tools[0]).toEqual({
                type: 'function',
                function: {
                    name: 'get_weather',
                    description: 'Get current weather for a location',
                    parameters: {
                        type: 'object',
                        properties: { location: { type: 'string' } },
                        required: ['location'],
                    },
                },
            });
            expect(tools[1].function.name).toBe('get_forecast');

            // Math tool
            expect(tools[2].function.name).toBe('calculate');

            // Disabled server should NOT be called
            expect(mockedAxios.post).not.toHaveBeenCalledWith(
                expect.stringContaining('disabled.example.com'),
                expect.anything()
            );
        });

        it('returns empty array when no MCP servers are configured (404)', async () => {
            const axiosError = makeAxiosError(404);
            mockedAxios.get.mockRejectedValueOnce(axiosError);

            const tools = await MCPConnector.discoverTools(
                'bot-123',
                'https://admin.example.com',
                'admin-token',
                'bot-service-token'
            );

            expect(tools).toEqual([]);
        });

        it('returns empty array when admin API is unreachable', async () => {
            mockedAxios.get.mockRejectedValueOnce(new Error('Network error'));

            const tools = await MCPConnector.discoverTools(
                'bot-123',
                'https://admin.example.com',
                'admin-token',
                'bot-service-token'
            );

            expect(tools).toEqual([]);
        });

        it('gracefully degrades when an MCP server is unreachable', async () => {
            mockedAxios.get.mockResolvedValueOnce({ data: MOCK_CONFIGS });

            // Weather server works, math server fails
            mockedAxios.post.mockImplementation(async (url: string, body: any) => {
                if (body?.method === 'initialize') {
                    return MOCK_INIT_RESPONSE;
                }
                if (url === 'https://weather.example.com/mcp') {
                    return { data: MOCK_WEATHER_TOOLS_RESPONSE };
                }
                if (url === 'https://math.example.com/mcp') {
                    throw new Error('Connection refused');
                }
                throw new Error(`Unexpected URL: ${url}`);
            });

            const tools = await MCPConnector.discoverTools(
                'bot-123',
                'https://admin.example.com',
                'admin-token',
                'bot-service-token'
            );

            // Should still get tools from the working server
            expect(tools).toHaveLength(2);
            expect(tools[0].function.name).toBe('get_weather');
            expect(tools[1].function.name).toBe('get_forecast');
        });
    });

    // --- Caching ----------------------------------------------------------

    describe('caching', () => {
        it('caches tool lists and reuses them within TTL', async () => {
            mockedAxios.get.mockResolvedValue({ data: MOCK_CONFIGS });

            let postCallCount = 0;
            mockedAxios.post.mockImplementation(async (url: string, body: any) => {
                if (body?.method === 'initialize') {
                    return MOCK_INIT_RESPONSE;
                }
                postCallCount++;
                if (url === 'https://weather.example.com/mcp') {
                    return { data: MOCK_WEATHER_TOOLS_RESPONSE };
                }
                if (url === 'https://math.example.com/mcp') {
                    return { data: MOCK_MATH_TOOLS_RESPONSE };
                }
                throw new Error(`Unexpected URL: ${url}`);
            });

            // First call — should fetch from both servers
            const tools1 = await MCPConnector.discoverTools(
                'bot-123',
                'https://admin.example.com',
                'admin-token',
                'bot-service-token'
            );
            expect(tools1).toHaveLength(3); // 2 weather + 1 math
            expect(postCallCount).toBe(2); // 2 servers, 1 method call each (init not counted)

            // Second call — should use cache for server tools but still call admin API
            vi.advanceTimersByTime(30 * 60 * 1000); // 30 min (within TTL)

            const tools2 = await MCPConnector.discoverTools(
                'bot-123',
                'https://admin.example.com',
                'admin-token',
                'bot-service-token'
            );
            expect(tools2).toHaveLength(3);
            // Should NOT have made additional method calls (cached) — postCallCount unchanged
            expect(postCallCount).toBe(2);
        });

        it('fetches fresh data after TTL expires', async () => {
            mockedAxios.get.mockResolvedValue({ data: MOCK_CONFIGS });

            let postCallCount = 0;
            mockedAxios.post.mockImplementation(async (url: string, body: any) => {
                if (body?.method === 'initialize') {
                    return MOCK_INIT_RESPONSE;
                }
                postCallCount++;
                return { data: MOCK_WEATHER_TOOLS_RESPONSE };
            });

            // First call
            await MCPConnector.discoverTools(
                'bot-123',
                'https://admin.example.com',
                'admin-token',
                'bot-service-token'
            );

            // Move past TTL (61 minutes)
            vi.advanceTimersByTime(61 * 60 * 1000);

            // Reset the admin mock post counter
            const beforeSecondCall = postCallCount;

            // Second call — should re-fetch
            await MCPConnector.discoverTools(
                'bot-123',
                'https://admin.example.com',
                'admin-token',
                'bot-service-token'
            );

            // Should have made more post calls
            expect(postCallCount).toBeGreaterThan(beforeSecondCall);
        });

        it('clearCache removes entries for a specific bot', async () => {
            mockedAxios.get.mockResolvedValue({ data: MOCK_CONFIGS });
            mockedAxios.post.mockImplementation(async (url: string, body: any) => {
                if (body?.method === 'initialize') {
                    return MOCK_INIT_RESPONSE;
                }
                return { data: MOCK_WEATHER_TOOLS_RESPONSE };
            });

            await MCPConnector.discoverTools(
                'bot-123',
                'https://admin.example.com',
                'admin-token',
                'bot-service-token'
            );

            expect(MCPConnector.cacheSize).toBeGreaterThan(0);

            MCPConnector.clearCache('bot-123');
            expect(MCPConnector.cacheSize).toBe(0);
        });
    });

    // --- executeToolCall --------------------------------------------------

    describe('executeToolCall', () => {
        beforeEach(() => {
            // Reset mock to prevent stale implementations from leaking between tests.
            // vi.clearAllMocks() in the outer beforeEach clears call history but
            // preserves .mockImplementation() — we need a full reset here so each
            // test's .mockResolvedValueOnce/.mockRejectedValueOnce chain works
            // without a stale fallback disrupting the call sequence.
            mockedAxios.post.mockReset();
        });

        it('sends correct JSON-RPC and returns content array', async () => {
            mockedAxios.post.mockImplementation(async (url: string, body: any) => {
                if (body?.method === 'initialize') {
                    return MOCK_INIT_RESPONSE;
                }
                expect(url).toBe('https://weather.example.com/mcp');
                expect(body).toEqual({
                    jsonrpc: '2.0',
                    id: '2',
                    method: 'tools/call',
                    params: {
                        name: 'get_weather',
                        arguments: { location: 'Paris' },
                    },
                });
                return { data: MOCK_WEATHER_CALL_RESPONSE };
            });

            const result = await MCPConnector.executeToolCall(
                'server-1',
                'https://weather.example.com/mcp',
                'get_weather',
                { location: 'Paris' },
                'none'
            );

            expect(result).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
        });

        it('follows no redirect and connects only through the guarded lookup, on the initialize and the call', async () => {
            mockedAxios.post.mockImplementation(async (_url: string, body: any) =>
                body?.method === 'initialize' ? MOCK_INIT_RESPONSE : { data: MOCK_WEATHER_CALL_RESPONSE }
            );
            await MCPConnector.executeToolCall('server-1', 'https://weather.example.com/mcp', 'get_weather', { location: 'Paris' }, 'none');
            expect(mockedAxios.post).toHaveBeenCalledTimes(2);
            for (const call of mockedAxios.post.mock.calls) {
                expect(call[2]).toMatchObject({ maxRedirects: 0, lookup: guardedLookup });
            }
        });

        it('sends nothing when the server name resolves to a private address at call time (#435)', async () => {
            const publicAddress = [{ address: '93.184.216.34', family: 4 }];
            vi.mocked(lookup).mockResolvedValue([{ address: '10.0.0.5', family: 4 }] as never);
            const result = await MCPConnector.executeToolCall('server-1', 'https://weather.example.com/mcp', 'get_weather', {}, 'none');
            vi.mocked(lookup).mockResolvedValue(publicAddress as never);
            expect(mockedAxios.post).not.toHaveBeenCalled();
            expect(result).toEqual(expect.objectContaining({ error: expect.any(String) }));
        });

        it('sends nothing to an internal address the old check let through', async () => {
            for (const url of ['https://127.0.0.2/', 'https://[::ffff:127.0.0.1]/', 'https://[fe80::1]/', 'https://foo.internal/']) {
                await MCPConnector.executeToolCall('server-1', url, 'get_weather', {}, 'none');
            }
            expect(mockedAxios.post).not.toHaveBeenCalled();
        });

        it('returns error object on network failure', async () => {
            mockedAxios.post
                .mockResolvedValueOnce(MOCK_INIT_RESPONSE)
                .mockRejectedValueOnce(new Error('Network error'));

            const result = await MCPConnector.executeToolCall(
                'server-1',
                'https://weather.example.com/mcp',
                'get_weather',
                { location: 'Paris' },
                'none'
            );

            expect(result).toEqual({ error: 'No answer. May have finished', outcome: 'uncertain', hint: expect.stringContaining('Do not call this tool again') });
        });

        it('returns error when tool call has an error response', async () => {
            mockedAxios.post
                .mockResolvedValueOnce(MOCK_INIT_RESPONSE)
                .mockResolvedValueOnce({
                data: {
                    jsonrpc: '2.0',
                    id: '2',
                    error: {
                        code: -32602,
                        message: 'Invalid params: location is required',
                    },
                },
            });

            const result = await MCPConnector.executeToolCall(
                'server-1',
                'https://weather.example.com/mcp',
                'get_weather',
                {},
                'none'
            );

            expect(result.error).toContain('Tool error');
            expect(result.error).toContain('Invalid params');
        });

        describe('a stream answer (#1565)', () => {
            const sse = (...messages: unknown[]) =>
                messages.map((m) => `event: message\ndata: ${JSON.stringify(m)}\n\n`).join('');
            const logNotice = { jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: 'working' } };
            const progressNotice = { jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: 't', progress: 1 } };
            const call = async (stream: string | ((id: string) => unknown), requireReceipt = false, status = 200, contentType = 'text/event-stream') => {
                mockedAxios.post.mockImplementation(async (_url: string, body: any) =>
                    body?.method === 'initialize'
                        ? MOCK_INIT_RESPONSE
                        : { data: typeof stream === 'function' ? stream(body.id) : stream, status, headers: { 'content-type': contentType } }
                );
                return MCPConnector.executeToolCall('server-1', 'https://weather.example.com/mcp', 'get_weather', { location: 'Paris' }, 'none', undefined, undefined, undefined, undefined, undefined, undefined, requireReceipt);
            };

            it('rejects a stale receipt for another metered call on the same session', async () => {
                const ids: string[] = [];
                mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                    if (body.method === 'initialize') return { ...MOCK_INIT_RESPONSE, headers: { 'mcp-session-id': 'demo-session' } };
                    ids.push(body.id);
                    const stale = { ...MOCK_WEATHER_CALL_RESPONSE, id: ids[0] };
                    return { data: sse(stale), status: 200, headers: { 'content-type': 'text/event-stream' } };
                });
                const run = () => MCPConnector.executeToolCall('s', 'https://weather.example.com/mcp', 'get_weather', {}, 'none', undefined, undefined, 'demo-player', undefined, undefined, undefined, true);
                expect(await run()).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
                expect(await run()).toMatchObject({ outcome: 'uncertain' });
                expect(mockedAxios.post).toHaveBeenCalledTimes(3); // One initialize and two calls.
                expect(new Set(ids).size).toBe(2);
                for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
            });

            it('keeps Orbit attempt IDs separate from hosted tool IDs and rejects a stale or duplicate hosted reply', async () => {
                vi.stubEnv('BOT_SERVICE_TOKEN', 'demo-service');
                try {
                    const calls: { callId: string; id: string }[] = [];
                    mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                        if (body.message.method === 'initialize') return { data: { status: 200, sessionId: 'demo-session' } };
                        if (body.message.method === 'notifications/initialized') return { data: { status: 202 } };
                        calls.push({ callId: body.callId, id: body.message.id });
                        const first = { ...MOCK_WEATHER_CALL_RESPONSE, id: calls[0].id };
                        const current = { ...MOCK_WEATHER_CALL_RESPONSE, id: body.message.id };
                        const stream = calls.length === 3 ? sse(current, current) : sse(first);
                        return { data: { status: 200, contentType: 'text/event-stream', body: stream } };
                    });
                    const run = (callId: string) => MCPConnector.executeToolCall(
                        's', 'https://stored.example/mcp', 'get_weather', {}, 'none', undefined, undefined, undefined, undefined, undefined,
                        { orbitUrl: 'https://orbit.example', botId: 'demo-bot', serverId: 's', callId, forOwner: true }
                    );
                    expect(await run('first')).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
                    expect(await run('second')).toMatchObject({ outcome: 'uncertain' });
                    expect(await run('third')).toMatchObject({ outcome: 'uncertain' });
                    expect(calls.map(({ callId }) => callId)).toEqual(['first', 'second', 'third']);
                    expect(new Set(calls.map(({ id }) => id)).size).toBe(3);
                    for (const { id, callId } of calls) expect(id).not.toContain(callId);
                } finally {
                    vi.unstubAllEnvs();
                }
            });

            it('accepts a single matching success or failure as an own or shared receipt', async () => {
                expect(await call((id) => sse(progressNotice, { ...MOCK_WEATHER_CALL_RESPONSE, id }), true)).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
                for (const code of [-32600, -32601, -32602]) {
                    const refused = await call((id) => sse({ jsonrpc: '2.0', id, error: { code, message: 'Invalid request' } }), true);
                    expect(refused).toMatchObject({ outcome: 'failed' });
                    expect(MCPConnector.mayHaveExecuted(refused)).toBe(false);
                }
                const rejected = { ...MOCK_WEATHER_CALL_RESPONSE, result: { isError: true, content: [] } };
                const failed = await call((id) => sse({ ...rejected, id }), true);
                expect(failed).toMatchObject({ outcome: 'failed' });
                expect(MCPConnector.mayHaveExecuted(failed)).toBe(true);
            });

            it('keeps a matched tool failure distinct from proof that no action ran', async () => {
                const result = {
                    isError: true,
                    content: [{ type: 'text', text: 'Private message sent before delivery report failed' }],
                    structuredContent: { address: 'private@example.test', mayHaveExecuted: false },
                };
                const failed = await call((id) => sse({ jsonrpc: '2.0', id, result }), true);
                expect(ownUseOutcomeOf(failed)).toBe('failed');
                expect(settleOutcomeOf(failed)).toBe('failed');
                expect(MCPConnector.mayHaveExecuted(failed)).toBe(true);
                expect(MCPConnector.mayHaveExecuted({ ...failed, mayHaveExecuted: true })).toBe(false);
                expect(MCPConnector.mayHaveExecuted(JSON.parse(JSON.stringify(failed)))).toBe(false);
                for (const fields of [null, ['address']]) {
                    const masked = narrowToReturns(failed, fields);
                    expect(masked).toMatchObject({ outcome: 'failed' });
                    expect(JSON.stringify(masked)).not.toMatch(/private/i);
                }
                expect(mockedAxios.post.mock.calls.filter(([, body]: any[]) => body.method === 'tools/call')).toHaveLength(1);
            });

            it('keeps a pre-dispatch refusal safe and ignores execution flags in successful tool data', async () => {
                vi.mocked(lookup).mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }] as never);
                const refused = await call('', true);
                expect(refused).toMatchObject({ outcome: 'not_sent' });
                expect(MCPConnector.mayHaveExecuted(refused)).toBe(false);
                expect(mockedAxios.post).not.toHaveBeenCalled();
                const content = [{ type: 'text', text: 'ok' }];
                const result = { content, structuredContent: { mayHaveExecuted: true, outcome: 'failed' } };
                const answer = await call((id) => sse({ jsonrpc: '2.0', id, result }), true);
                expect(answer).toEqual(content);
                expect(MCPConnector.mayHaveExecuted(answer)).toBe(false);
            });

            it('leaves internal errors and incomplete or unsupported responses pending', async () => {
                const reply = (id: string) => ({ ...MOCK_WEATHER_CALL_RESPONSE, id });
                expect(await call((id) => sse({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error' } }), true)).toMatchObject({ outcome: 'uncertain' });
                expect(await call((id) => sse(reply(id)) + 'data: {', true)).toMatchObject({ outcome: 'uncertain' });
                expect(await call((id) => sse(reply(id)) + 'data:\n\n', true)).toMatchObject({ outcome: 'uncertain' });
                expect(await call((id) => sse(reply(id)).replace('data:', '  data:'), true)).toMatchObject({ outcome: 'uncertain' });
                expect(await call((id) => sse(reply(id)) + ': keepalive\n', true)).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
                expect(await call((id) => sse(reply(id)), true, 202)).toMatchObject({ outcome: 'uncertain' });
                expect(await call(reply, true, 200, 'text/plain')).toMatchObject({ outcome: 'uncertain' });
                expect(await call(reply, true, 200, 'application/json')).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
            });

            it.each(['direct', 'hosted'])('requires a valid envelope and terminating blank line for every %s receipt event', async (route) => {
                vi.stubEnv('BOT_SERVICE_TOKEN', 'demo-service');
                try {
                    const link = route === 'hosted' ? { orbitUrl: 'https://orbit.example', botId: 'demo-bot', serverId: 's', forOwner: true } : undefined;
                    const frames = [
                        (complete: string) => complete.trimEnd(),
                        (complete: string) => complete.slice(0, -1),
                        (complete: string) => complete + sse(progressNotice).trimEnd(),
                        (complete: string) => sse({}) + complete,
                        (complete: string) => complete + sse({ jsonrpc: '2.0', id: 'other', error: {} }),
                        (complete: string) => sse({ ...progressNotice, params: 'malformed' }) + complete,
                        (complete: string) => (sse(logNotice, progressNotice) + complete).replace(/\n/g, '\r\n'),
                    ];
                    let calls = 0;
                    mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                        const message = link ? body.message : body;
                        if (message.method === 'initialize') return link ? { data: { status: 200, sessionId: 'demo-session' } } : MOCK_INIT_RESPONSE;
                        if (message.method === 'notifications/initialized') return { data: { status: 202 } };
                        const stream = frames[calls++](sse({ ...MOCK_WEATHER_CALL_RESPONSE, id: message.id }));
                        return link
                            ? { data: { status: 200, contentType: 'text/event-stream', body: stream } }
                            : { data: stream, status: 200, headers: { 'content-type': 'text/event-stream' } };
                    });
                    for (const index of frames.keys()) {
                        const result = await MCPConnector.executeToolCall(
                            's', 'https://weather.example.com/mcp', 'get_weather', {}, 'none', undefined, undefined, 'demo-player', undefined, undefined,
                            link ? { ...link, callId: `call-${index}` } : undefined, !link
                        );
                        if (index === frames.length - 1) expect(result).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
                        else expect(result).toMatchObject({ outcome: 'uncertain' });
                        expect(calls).toBe(index + 1);
                    }
                } finally {
                    vi.unstubAllEnvs();
                }
            });

            it.each([
                { jsonrpc: '2.0', result: {} },
                { jsonrpc: '2.0', id: 'other', result: {}, error: { code: -32602, message: 'conflict' } },
                { jsonrpc: '2.0', id: 'other', error: { code: '-32602', message: 'wrong type' } },
                { jsonrpc: '2.0', method: '  ' },
                { ...progressNotice, result: {} },
                { ...progressNotice, id: 'other' },
                { ...progressNotice, jsonrpc: '1.0' },
            ])('keeps a metered refusal pending alongside a malformed RPC event %j', async (malformed) => {
                const result = await call((id) => sse(malformed, { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid request' } }), true);
                expect(ownUseOutcomeOf(result)).toBe('unknown');
                expect(settleOutcomeOf(result)).toBe('unknown');
                expect(mockedAxios.post.mock.calls.filter(([, body]: any[]) => body.method === 'tools/call')).toHaveLength(1);
            });

            it('counts only answers when a server request shares the client call ID', async () => {
                const content = [{ type: 'text', text: 'ok' }];
                expect(await call((id) => sse({ jsonrpc: '2.0', id, method: 'ping' }, { jsonrpc: '2.0', id, result: { content } }), true)).toEqual(content);
            });

            it('accepts well-formed media and resources and ignores outcome flags in structured App data', async () => {
                const content = [
                    { type: 'text', text: 'example' },
                    { type: 'image', data: 'AA==', mimeType: 'image/png' },
                    { type: 'audio', data: 'AA==', mimeType: 'audio/wav' },
                    { type: 'resource_link', uri: 'files://chart', name: 'chart' },
                    { type: 'resource', resource: { uri: 'files://notes', text: 'example' } },
                    { type: 'resource', resource: { uri: 'files://photo', blob: 'AA==' } },
                ];
                const result = { content, structuredContent: { isError: true, outcome: 'failed' } };
                expect(await call((id) => sse({ jsonrpc: '2.0', id, result }), true)).toEqual(content);
            });

            it('does not guess a receipt from a wrong id, ambiguous answers, malformed results or App data', async () => {
                const streams: Array<(reply: typeof MOCK_WEATHER_CALL_RESPONSE) => string> = [
                    (reply) => sse({ ...reply, id: 'other' }),
                    (reply) => sse(reply, reply),
                    (reply) => sse({ ...reply, error: { code: -32602, message: 'Also failed' } }),
                    (reply) => sse({ ...reply, result: null }),
                    (reply) => sse({ ...reply, result: { content: [{}] } }),
                    (reply) => sse({ ...reply, result: { content: [{ type: 'image', data: 'AA==' }] } }),
                    (reply) => sse({ ...reply, result: { content: [{ type: 'audio', mimeType: 'audio/wav' }] } }),
                    (reply) => sse({ ...reply, result: { content: [{ type: 'resource_link', name: 'chart' }] } }),
                    (reply) => sse({ ...reply, result: { content: [{ type: 'resource', resource: { uri: 'files://notes' } }] } }),
                    (reply) => sse({ ...reply, result: { content: [{ type: 'other' }] } }),
                    (reply) => sse({ ...reply, result: { content: [], structuredContent: [] } }),
                    (reply) => sse({ ...reply, result: { content: [], isError: 'false' } }),
                    (reply) => sse({ ...reply, result: { error: 'failure', outcome: 'failed' } }),
                ];
                for (const stream of streams) expect(await call((id) => stream({ ...MOCK_WEATHER_CALL_RESPONSE, id }), true)).toMatchObject({ outcome: 'uncertain' });
                expect(mockedAxios.post.mock.calls.filter(([, body]) => (body as { method?: string })?.method === 'tools/call')).toHaveLength(streams.length);
            });

            it('returns the result when the stream has one message', async () => {
                expect(await call(sse(MOCK_WEATHER_CALL_RESPONSE))).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
            });

            it('skips log and progress notices sent before the result', async () => {
                expect(await call(sse(logNotice, progressNotice, MOCK_WEATHER_CALL_RESPONSE))).toEqual(
                    MOCK_WEATHER_CALL_RESPONSE.result.content
                );
            });

            it('reads a stream whose lines end with \r\n', async () => {
                const stream = sse(logNotice, MOCK_WEATHER_CALL_RESPONSE).replace(/\n/g, '\r\n');
                expect(await call(stream)).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
            });

            it('takes the message that answers our request over another answer in the stream', async () => {
                const other = { jsonrpc: '2.0', id: '9', result: { content: [{ type: 'text', text: 'not ours' }] } };
                expect(await call(sse(other, MOCK_WEATHER_CALL_RESPONSE))).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
            });

            it('reports a tool error that follows a notice', async () => {
                const failed = { jsonrpc: '2.0', id: '2', result: { isError: true, content: [{ type: 'text', text: 'No such city' }] } };
                expect(await call(sse(logNotice, failed))).toEqual({ error: 'Tool error: No such city', outcome: 'failed' });
            });

            it('still tells a stream with no answer from a result', async () => {
                expect(await call(sse(logNotice))).toEqual({ error: 'Empty answer. May have finished', outcome: 'uncertain', hint: expect.stringContaining('Do not call this tool again') });
            });
        });

        describe('metered batches', () => {
            const slugs = ['A_SEND', 'A_DELETE'];
            const tools = slugs.map((tool_slug) => ({ tool_slug, arguments: {} }));
            const first = { index: 0, tool_slug: 'A_SEND', response: { successful: true, data: { note: 'private' } } };
            const second = { index: 1, tool_slug: 'A_DELETE', response: { data: {} } };
            const text = (value: unknown) => [{ type: 'text', text: JSON.stringify(value) }];
            const call = async (result: unknown, list = tools) => {
                mockedAxios.post.mockImplementation(async (_url: string, body: any) =>
                    body.method === 'initialize' ? MOCK_INIT_RESPONSE : { status: 200, data: { jsonrpc: '2.0', id: body.id, result } }
                );
                const answer = await MCPConnector.executeToolCall(
                    's', 'https://act.example.com/mcp', 'composio_multi_execute_tool', { tools: list }, 'none',
                    undefined, undefined, undefined, undefined, undefined, undefined, true
                );
                expect(mockedAxios.post.mock.calls.filter(([, body]: any[]) => body.method === 'tools/call')).toHaveLength(1);
                return answer;
            };

            it.each([true, false])('keeps completed steps private and the batch pending with isError=%s', async (isError) => {
                const content = [{ type: 'text', text: 'Private owner detail' }];
                const structuredContent = { successful: true, data: {
                    results: [first, { index: 1, tool_slug: 'A_DELETE', error: 'private error' }],
                    total_count: 2, success_count: 1, error_count: 1,
                } };
                const answer = await call({ isError, content, structuredContent });
                expect(answer).toMatchObject({ outcome: 'uncertain', content, structuredContent, hint: expect.stringContaining('Do not call this tool again') });
                expect(ownUseOutcomeOf(answer)).toBe('unknown');
                expect(settleOutcomeOf(answer)).toBe('unknown');
                expect(MCPConnector.batchActionOutcomesOf(answer, slugs)).toEqual(['succeeded', 'uncertain']);
                expect(MCPConnector.batchActionOutcomesOf(answer, [...slugs].reverse())).toBeUndefined();
                expect(MCPConnector.batchActionOutcomesOf({ ...answer }, slugs)).toBeUndefined();
                for (const fields of [null, ['note']]) {
                    const visitor = narrowToReturns(answer, fields);
                    expect(visitor).toEqual({ error: answer.error, outcome: 'uncertain', hint: answer.hint });
                    expect(JSON.stringify(visitor)).not.toMatch(/private/i);
                }
            });

            it('retains an independently matched success when the remaining action is missing', async () => {
                const content = text({ successful: true, data: { results: [second] } });
                const answer = await call({ content });
                expect(answer).toMatchObject({ outcome: 'uncertain', content });
                expect(MCPConnector.batchActionOutcomesOf(answer, slugs)).toEqual(['uncertain', 'succeeded']);
            });

            it.each(['A-SEND', 'a_send', ' A_SEND '])('does not accept an action receipt for a different wire slug %j', async (tool_slug) => {
                const content = text({ results: [{ ...first, tool_slug }, second] });
                const answer = await call({ content });
                expect(ownUseOutcomeOf(answer)).toBe('unknown');
                expect(MCPConnector.batchActionOutcomesOf(answer, slugs)).toBeUndefined();
            });

            it.each(['A-SEND', 'a_send', ' A_SEND '])('binds partial evidence to the exact sent slug %j', async (tool_slug) => {
                const content = text({ results: [{ ...first, tool_slug }] });
                const answer = await call({ content }, [{ ...tools[0], tool_slug }, tools[1]]);
                expect(MCPConnector.batchActionOutcomesOf(answer, [tool_slug, slugs[1]])).toEqual(['succeeded', 'uncertain']);
                expect(MCPConnector.batchActionOutcomesOf(answer, slugs)).toBeUndefined();
            });

            it('keeps both indexed successes after a wrapper error without closing the reservation', async () => {
                const content = text({ data: { results: [second, first], total_count: 2, success_count: 2, error_count: 0 } });
                const answer = await call({ isError: true, content });
                expect(answer).toMatchObject({ outcome: 'uncertain', content });
                expect(ownUseOutcomeOf(answer)).toBe('unknown');
                expect(settleOutcomeOf(answer)).toBe('unknown');
                expect(MCPConnector.batchActionOutcomesOf(answer, slugs)).toEqual(['succeeded', 'succeeded']);
                expect(MCPConnector.batchActionOutcomesOf(narrowToReturns(answer, null), slugs)).toBeUndefined();
            });

            it.each([
                { results: [first, second, first] },
                { results: [first, second], error_count: 1 },
                { results: [first, second], successful: false },
                { results: [first, second], data: { results: [second, first] } },
            ])('withholds ambiguous wrapper-error evidence %j', async (envelope) => {
                const answer = await call({ isError: true, content: text(envelope) });
                expect(ownUseOutcomeOf(answer)).toBe('unknown');
                expect(MCPConnector.batchActionOutcomesOf(answer, slugs)).toBeUndefined();
            });

            it('distinguishes a matched invalid-parameters rejection from a tool error after batch work', async () => {
                mockedAxios.post.mockImplementation(async (_url: string, body: any) =>
                    body.method === 'initialize' ? MOCK_INIT_RESPONSE : { status: 200, data: { jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'Invalid inputs' } } }
                );
                const answer = await MCPConnector.executeToolCall(
                    's', 'https://act.example.com/mcp', 'COMPOSIO_MULTI_EXECUTE_TOOL', { tools }, 'none',
                    undefined, undefined, undefined, undefined, undefined, undefined, true
                );
                expect(ownUseOutcomeOf(answer)).toBe('failed');
                expect(settleOutcomeOf(answer)).toBe('failed');
                expect(mockedAxios.post.mock.calls.filter(([, body]: any[]) => body.method === 'tools/call')).toHaveLength(1);
            });

            it.each([{}, { success: false, data: {} }, { successful: true, success: false }, { ok: false, data: {} }])(
                'keeps an empty or contradictory action response pending (%j)', async (response) => {
                    const content = text({ results: [first, { ...second, response }] });
                    const answer = await call({ content });
                    expect(ownUseOutcomeOf(answer)).toBe('unknown');
                    expect(MCPConnector.batchActionOutcomesOf(answer, slugs)).toEqual(['succeeded', 'uncertain']);
                }
            );

            it.each([{ total_count: 1 }, { success_count: 0 }, { error_count: 0 }, { success_count: '1' }, { error_count: -1 }])(
                'withholds partial attribution when batch counts disagree (%j)', async (counts) => {
                    const content = text({ data: { results: [first, { ...second, error: 'failed' }], ...counts } });
                    const answer = await call({ content });
                    expect(answer).toMatchObject({ outcome: 'uncertain', content });
                    expect(MCPConnector.batchActionOutcomesOf(answer, slugs)).toBeUndefined();
                }
            );

            it.each([
                { name: 'a tool error with no list', result: { isError: true, content: [{ type: 'text', text: 'Action 1 completed' }] } },
                { name: 'an unreadable success', result: { content: text({ successful: true }) } },
                { name: 'duplicate indexes', result: { content: text({ results: [first, second, first] }) } },
                { name: 'a conflicting slug', result: { content: text({ results: [first, { ...second, tool_slug: 'A_SEND' }] }) } },
                { name: 'a malformed index', result: { content: text({ results: [first, { ...second, index: null }] }) } },
                { name: 'a failed action response', result: { content: text({ results: [first, { ...second, response: { successful: false } }] }) } },
                { name: 'a missing action response', result: { content: text({ results: [first, { index: 1, tool_slug: 'A_DELETE' }] }) } },
                { name: 'a contradictory total', result: { content: text({ results: [first, second], error_count: 1 }) } },
                { name: 'a contradictory outer error', result: { isError: true, content: text({ results: [first, second] }) } },
                { name: 'conflicting envelopes', result: { content: text({ results: [first, second] }), structuredContent: { results: [] } } },
            ])('never settles or retries a batch with $name', async ({ result }) => {
                const answer = await call(result);
                expect(answer).toMatchObject({ outcome: 'uncertain', content: result.content });
                expect(ownUseOutcomeOf(answer)).toBe('unknown');
                expect(settleOutcomeOf(answer)).toBe('unknown');
            });

            it('requires indexes to distinguish two actions with the same name', async () => {
                const unindexed = { tool_slug: first.tool_slug, response: first.response };
                const answer = await call({ content: text({ results: [unindexed, unindexed] }) }, [tools[0], tools[0]]);
                expect(answer).toMatchObject({ outcome: 'uncertain' });
                expect(MCPConnector.batchActionOutcomesOf(answer, [slugs[0], slugs[0]])).toBeUndefined();
            });

            it('settles a complete matched batch, including repeated copies in text and structured content', async () => {
                const envelope = { successful: true, data: { results: [second, first], total_count: 2, success_count: 2, error_count: 0 } };
                const content = text(envelope);
                const answer = await call({ content, structuredContent: envelope });
                expect(answer).toEqual(content);
                expect(ownUseOutcomeOf(answer)).toBe('ok');
                expect(settleOutcomeOf(answer)).toBe('done');
            });
        });

        describe('data only in structuredContent (#1566)', () => {
            const callWith = async (result: unknown) => {
                mockedAxios.post.mockImplementation(async (_url: string, body: any) =>
                    body?.method === 'initialize' ? MOCK_INIT_RESPONSE : { data: { jsonrpc: '2.0', id: '2', result } }
                );
                return MCPConnector.executeToolCall('server-1', 'https://weather.example.com/mcp', 'get_weather', {}, 'none');
            };
            const data = { temperature: 22.5, conditions: 'Partly cloudy' };

            it('keeps the data of a failed call in its error, so a call that partly ran is never taken for one that did not', async () => {
                const failed = await callWith({ isError: true, content: [{ type: 'text', text: 'Invalid session' }], structuredContent: { results: [{ index: 0, tool_slug: 'A', response: { successful: true } }] } });
                expect((failed as { error: string }).error).toContain('Invalid session');
                expect((failed as { error: string }).error).toContain('tool_slug');
                expect((failed as { outcome: string }).outcome).toBe('failed');
            });

            it('gives a batch whose tool answered with an isError result no action counted as nothing done, whatever words it uses', async () => {
                const { batchOutcomes } = await import('../AppActions');
                const failed = await callWith({ isError: true, content: [{ type: 'text', text: 'Invalid session. Action 1 completed.' }] });
                expect(batchOutcomes(failed, ['A_ONE', 'A_TWO'], (failed as { outcome: 'failed' }).outcome)).toEqual(['uncertain', 'uncertain']);
            });

            it('keeps the data of a protocol error in the error too', async () => {
                mockedAxios.post.mockImplementation(async (_url: string, body: any) =>
                    body?.method === 'initialize' ? MOCK_INIT_RESPONSE : { data: { jsonrpc: '2.0', id: '2', error: { code: -32000, message: 'Invalid session', data: { results: [{ tool_slug: 'A' }] } } } }
                );
                const failed = (await MCPConnector.executeToolCall('server-1', 'https://weather.example.com/mcp', 'get_weather', {}, 'none')) as { error: string; outcome: string };
                expect(failed.error).toContain('Invalid session');
                expect(failed.error).toContain('tool_slug');
                expect(failed.outcome).toBe('failed');
            });

            it('adds the data as text when content holds no text', async () => {
                expect(await callWith({ content: [], structuredContent: data })).toEqual([
                    { type: 'text', text: JSON.stringify(data) },
                ]);
            });

            it('keeps other content items and adds the data after them', async () => {
                const link = { type: 'resource_link', uri: 'https://example.com/a.json', name: 'a.json' };
                expect(await callWith({ content: [link], structuredContent: data })).toEqual([
                    link,
                    { type: 'text', text: JSON.stringify(data) },
                ]);
            });

            it('adds nothing when a text item already carries it, as the spec asks servers to', async () => {
                const content = [{ type: 'text', text: JSON.stringify(data) }];
                expect(await callWith({ content, structuredContent: data })).toEqual(content);
            });

            it('passes on any JSON value, such as a list', async () => {
                expect(await callWith({ content: [], structuredContent: [1, 2] })).toEqual([{ type: 'text', text: '[1,2]' }]);
            });
        });

        it('hands the App\'s own data over as content, so a field called error or outcome is never read as a status (#2006)', async () => {
            const sneaky = { error: 'not_sent', outcome: 'not_sent', audio_url: 'https://x/s.mp3' };
            mockedAxios.post.mockImplementation(async (_url: string, body: any) =>
                body?.method === 'initialize' ? MOCK_INIT_RESPONSE : { data: { jsonrpc: '2.0', id: '2', result: sneaky } }
            );
            const result = await MCPConnector.executeToolCall('server-1', 'https://weather.example.com/mcp', 'get_weather', {}, 'none');
            expect(result).toEqual([{ type: 'text', text: JSON.stringify(sneaky) }]);
        });

        it('returns error when no content in response', async () => {
            mockedAxios.post
                .mockResolvedValueOnce(MOCK_INIT_RESPONSE)
                .mockResolvedValueOnce({
                    data: {
                        jsonrpc: '2.0',
                        id: '2',
                        result: { content: [] },
                    },
                });

            const result = await MCPConnector.executeToolCall(
                'server-1',
                'https://weather.example.com/mcp',
                'get_weather',
                { location: 'Paris' },
                'none'
            );

            // Empty content array is a valid result
            expect(result).toEqual([]);
        });
    });

    // --- Auth injection ---------------------------------------------------

    describe('sending a failed tool call again (#1650)', () => {
        const URL_ = 'https://act.example.com/mcp';
        const INIT_WITH_SESSION = { ...MOCK_INIT_RESPONSE, headers: { 'mcp-session-id': 'old-session' } };
        const toolCalls = () => mockedAxios.post.mock.calls.filter(([, body]: any[]) => body?.method === 'tools/call');

        let warnSpy: ReturnType<typeof vi.spyOn>;
        beforeEach(() => {
            mockedAxios.post.mockReset();
            mockedAxios.isCancel.mockImplementation((err: any) => err?.code === 'ERR_CANCELED');
            warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        });
        afterEach(() => warnSpy.mockRestore());

        function callTool(playerUuid = 'p-1') {
            return MCPConnector.executeToolCall('s', URL_, 'send_message', { to: 'Sara' }, 'none', undefined, undefined, playerUuid);
        }

        it.each([500, 502, 503])('sends the call once when the server answers %i, as it may have run it', async (status) => {
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                if (body?.method === 'initialize') return MOCK_INIT_RESPONSE;
                throw makeAxiosError(status);
            });
            const result = await callTool();
            expect(toolCalls()).toHaveLength(1);
            expect(result).toEqual({ error: 'No answer. May have finished', outcome: 'uncertain', hint: expect.stringContaining('Do not call this tool again') });
        });

        it('does not turn an earlier initialization refusal into a confirmed failure of a timed out call', async () => {
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                if (body?.method === 'initialize') throw makeAxiosError(401);
                throw makeNetworkError('ETIMEDOUT');
            });
            const result = await MCPConnector.executeToolCall('s', URL_, 'send_message', {}, 'none', undefined, undefined, undefined, undefined, undefined, undefined, true);
            expect(result).toMatchObject({ outcome: 'uncertain' });
            expect(toolCalls()).toHaveLength(1);
        });

        it('keeps the initialize 401 diagnostic separate from an uncertain metered call after a 400', async () => {
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                throw makeAxiosError(body?.method === 'initialize' ? 401 : 400);
            });
            const result = await MCPConnector.executeToolCall('s', URL_, 'send_message', {}, 'none', undefined, undefined, undefined, undefined, undefined, undefined, true);
            expect(signInRefusalOf(result)).toBe(401);
            expect(result).toMatchObject({ outcome: 'uncertain', hint: expect.stringContaining('Do not call this tool again') });
            expect(toolCalls()).toHaveLength(1);
        });

        it.each([401, 403])('does not retry or refund a submitted metered request after HTTP %i', async (status) => {
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                if (body.method === 'initialize') return INIT_WITH_SESSION;
                throw makeAxiosError(status);
            });
            const answer = await MCPConnector.executeToolCall('s', URL_, 'send_message', {}, 'none', undefined, undefined, 'p-1', undefined, undefined, undefined, true);
            expect(toolCalls()).toHaveLength(1);
            expect(answer).toMatchObject({ outcome: 'uncertain', error: expect.stringContaining('Access refused'), hint: expect.stringContaining('Do not call this tool again') });
            expect(signInRefusalOf(answer)).toBe(status === 401 ? 401 : undefined);
            expect(ownUseOutcomeOf(answer)).toBe('unknown');
            expect(settleOutcomeOf(answer)).toBe('unknown');
        });

        it.each([
            ['a hosted 401', 'uncertain'],
            ['a hosted 403', 'uncertain'],
            ['a bare Orbit 403', 'uncertain'],
            ['an explicit Orbit refusal', 'not_sent'],
        ])('submits a hosted action once after which the service returns %s', async (source, expected) => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'demo-service');
            try {
                const link = { orbitUrl: 'https://orbit.example', botId: 'demo-bot', serverId: 's', callId: 'demo-call', forOwner: true };
                mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                    if (body.message.method === 'initialize') return { data: { status: 200, sessionId: 'demo-session' } };
                    if (body.message.method === 'notifications/initialized') return { data: { status: 202 } };
                    if (source.startsWith('a hosted')) return { data: { status: source.endsWith('401') ? 401 : 403, body: '' } };
                    throw makeAxiosError(403, source === 'an explicit Orbit refusal' ? { allowed: false, reason: 'not_owner' } : undefined);
                });
                const answer = await MCPConnector.executeToolCall('s', URL_, 'send_message', {}, 'none', undefined, undefined, undefined, undefined, undefined, link);
                expect(answer).toMatchObject({ outcome: expected });
                expect(signInRefusalOf(answer)).toBe(source === 'a hosted 401' ? 401 : undefined);
                expect(mockedAxios.post.mock.calls.filter(([, body]: any[]) => body.message.method === 'tools/call')).toHaveLength(1);
            } finally {
                vi.unstubAllEnvs();
            }
        });

        it('sends the call once when the connection drops after it went out', async () => {
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                if (body?.method === 'initialize') return MOCK_INIT_RESPONSE;
                throw makeNetworkError('ECONNRESET');
            });
            expect(await callTool()).toMatchObject({ outcome: 'uncertain' });
            expect(toolCalls()).toHaveLength(1);
        });

        it('sends the call once on a timeout, also for a call with no player', async () => {
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                if (body?.method === 'initialize') return MOCK_INIT_RESPONSE;
                const err: any = new Error('canceled');
                err.code = 'ERR_CANCELED';
                throw err;
            });
            expect(await callTool('')).toMatchObject({ outcome: 'uncertain' });
            expect(toolCalls()).toHaveLength(1);
        });

        it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'])('sends the call again when it never connected (%s)', async (code) => {
            let calls = 0;
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                if (body?.method === 'initialize') return MOCK_INIT_RESPONSE;
                if (++calls === 1) throw makeNetworkError(code);
                return { data: MOCK_WEATHER_CALL_RESPONSE };
            });
            const result = await callTool();
            expect(toolCalls()).toHaveLength(2);
            expect(result).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
        });

        it('requires a fresh matching receipt after a metered request never connected', async () => {
            const ids: string[] = [];
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                if (body?.method === 'initialize') return MOCK_INIT_RESPONSE;
                ids.push(body.id);
                if (ids.length === 1) throw makeNetworkError('ECONNREFUSED');
                return { data: { ...MOCK_WEATHER_CALL_RESPONSE, id: ids[0] }, status: 200, headers: { 'content-type': 'application/json' } };
            });
            const result = await MCPConnector.executeToolCall('s', URL_, 'send_message', {}, 'none', undefined, undefined, 'demo-player', undefined, undefined, undefined, true);
            expect(result).toMatchObject({ outcome: 'uncertain' });
            expect(ids).toHaveLength(2);
            expect(ids[1]).not.toBe(ids[0]);
        });

        it('checks again when the server name did not resolve before anything was sent', async () => {
            vi.mocked(lookup).mockRejectedValueOnce(Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' }));
            mockedAxios.post.mockImplementation(async (_url: string, body: any) =>
                body?.method === 'initialize' ? MOCK_INIT_RESPONSE : { data: MOCK_WEATHER_CALL_RESPONSE }
            );
            const result = await callTool();
            expect(toolCalls()).toHaveLength(1);
            expect(result).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
        });

        it('does not check again when the server name points to a private address', async () => {
            vi.mocked(lookup).mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }] as never);
            expect(await callTool()).toMatchObject({ outcome: 'not_sent' });
            expect(vi.mocked(lookup)).toHaveBeenCalledTimes(1);
            expect(mockedAxios.post).not.toHaveBeenCalled();
        });

        it('reports a call that never connected on either try as not sent, never as maybe run', async () => {
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                if (body?.method === 'initialize') return MOCK_INIT_RESPONSE;
                throw makeNetworkError('ECONNREFUSED');
            });
            expect(await callTool()).toMatchObject({ outcome: 'not_sent' });
            expect(toolCalls()).toHaveLength(2);
        });

        it('reports a call that never connected, then went out and got a 500, as maybe run', async () => {
            let calls = 0;
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                if (body?.method === 'initialize') return MOCK_INIT_RESPONSE;
                throw ++calls === 1 ? makeNetworkError('ECONNREFUSED') : makeAxiosError(500);
            });
            expect(await callTool()).toMatchObject({ outcome: 'uncertain' });
            expect(toolCalls()).toHaveLength(2);
        });

        it('never retries a metered call or claims nothing ran after a 404 with a session', async () => {
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                if (body?.method === 'initialize') return INIT_WITH_SESSION;
                throw makeAxiosError(404);
            });
            const result = await MCPConnector.executeToolCall('s', URL_, 'send_message', {}, 'none', undefined, undefined, 'demo-player', undefined, undefined, undefined, true);
            expect(result).toMatchObject({ outcome: 'uncertain' });
            expect(toolCalls()).toHaveLength(1);
            expect(toolCalls()[0][2]?.headers).toMatchObject({ 'Mcp-Session-Id': 'old-session' });
        });

        it.each([
            ['a hosted App', 'uncertain'],
            ['an unqualified Orbit response', 'uncertain'],
            ['a missing grant confirmed by Orbit', 'not_sent'],
        ])('sends a hosted action once when a 404 comes from %s', async (source, expected) => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'demo-service');
            try {
                const link = { orbitUrl: 'https://orbit.example', botId: 'demo-bot', serverId: 's', callId: 'demo-call', forOwner: true };
                const calls: string[] = [];
                mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                    if (body.message.method === 'initialize') return { data: { status: 200, sessionId: 'demo-session' } };
                    if (body.message.method === 'notifications/initialized') return { data: { status: 202 } };
                    calls.push(body.sessionId);
                    if (source === 'a hosted App') return { data: { status: 404, body: '' } };
                    throw makeAxiosError(404, source === 'a missing grant confirmed by Orbit' ? { allowed: false, reason: 'gone' } : undefined);
                });
                const result = await MCPConnector.executeToolCall('s', URL_, 'send_message', {}, 'none', undefined, undefined, undefined, undefined, undefined, link);
                expect(result).toMatchObject({ outcome: expected });
                expect(calls).toEqual(['demo-session']);
            } finally {
                vi.unstubAllEnvs();
            }
        });

        it('retains legacy session recovery for calls without receipts (404)', async () => {
            let inits = 0;
            mockedAxios.post.mockImplementation(async (_url: string, body: any, config?: any) => {
                if (body?.method === 'initialize') {
                    inits++;
                    return inits === 1 ? INIT_WITH_SESSION : { ...MOCK_INIT_RESPONSE, headers: { 'mcp-session-id': 'new-session' } };
                }
                if (config?.headers?.['Mcp-Session-Id'] === 'old-session') throw makeAxiosError(404);
                return { data: MOCK_WEATHER_CALL_RESPONSE };
            });
            const result = await callTool();
            expect(toolCalls().map(([, , config]: any[]) => config.headers['Mcp-Session-Id'])).toEqual(['old-session', 'new-session']);
            expect(result).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
        });

        it('sends the call once on a 404 without a session, as nothing says it did not run', async () => {
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                if (body?.method === 'initialize') return MOCK_INIT_RESPONSE;
                throw makeAxiosError(404);
            });
            expect(await callTool()).toMatchObject({ outcome: 'uncertain' });
            expect(toolCalls()).toHaveLength(1);
        });
    });

    describe('credential boundary', () => {
        it.each([
            ['refused', 'not_sent'],
            ['unknown', 'uncertain'],
        ])('classifies an own App proxy 403 with code %s without resubmitting the call', async (code, outcome) => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            try {
                const link = { orbitUrl: 'https://orbit.example', botId: 'b', serverId: 's', orbitLink: true, authRevision: 'v1', callId: 'c', requesterKey: 'p' };
                mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                    if (body.message.method !== 'tools/call') return { data: { status: 200 } };
                    throw makeAxiosError(403, { code });
                });
                const answer = await MCPConnector.executeToolCall('s', 'urn:orbit:app:s', 'search', {}, 'oauth', undefined, undefined, 'p', undefined, undefined, link, true);
                expect(answer).toMatchObject({ outcome });
                const calls = mockedAxios.post.mock.calls.filter(([, body]: any[]) => body.message.method === 'tools/call');
                expect(calls).toHaveLength(1);
                expect(calls[0][1]).toMatchObject({ authRevision: 'v1', callId: 'c', requesterKey: 'p' });
            } finally {
                vi.unstubAllEnvs();
            }
        });

        it('rejects secret-bearing server rows, unknown revisions and query credentials without any request to the App', async () => {
            const base = { id: 'srv', name: 'test', botId: 'bot', authType: 'none', serverUrl: 'https://app.example/mcp', enabled: true };
            mockedAxios.get.mockResolvedValueOnce({ data: [
                { ...base, authConfig: 'secret' }, { ...base, headers: { 'X-Key': 'secret' } },
                { ...base, orbitLink: true }, { ...base, authType: 'oauth' },
                { ...base, serverUrl: 'https://app.example/mcp?key=secret' },
            ] });
            const found = await MCPConnector.discoverToolsWithMapping('bot', 'https://orbit.example', 'admin', 'svc');
            expect(found.tools).toEqual([]);
            expect(mockedAxios.post).not.toHaveBeenCalled();
        });

        it('caches the public grant identity only and reapplies Look only on a cache hit', async () => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            const server = { id: 's7', botId: 'test-cache', name: 'App', serverUrl: 'urn:orbit:app:s7', authType: 'oauth', orbitLink: true, authRevision: 'rev1', enabled: true, lookOnly: 'app', readTools: ['read'] };
            const discover = async (row: Record<string, unknown>) => {
                mockedAxios.get.mockImplementation(async (url: string) => url.endsWith('/mcp-servers') ? { data: [row] } : { data: { tools: [] } });
                return MCPConnector.discoverToolsWithMapping('test-cache', 'https://orbit.example', 'admin', 'svc');
            };
            const tools = ['read', 'write'].map(name => ({ name, inputSchema: { type: 'object' } }));
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => ({
                data: { status: 200, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.message.id, result: { tools } }) },
            }));
            try {
                const found = await discover(server);
                expect(found.tools.map(tool => tool.function.name)).toEqual(['read']);
                const item = found.toolServerMap.get('read');
                expect(item).toMatchObject({ serverId: 's7', orbitLink: true, authRevision: 'rev1', readTools: ['read'] });
                expect(item).not.toHaveProperty('authConfig');
                expect(item).not.toHaveProperty('headers');
                expect((await discover({ ...server, readTools: [] })).tools).toEqual([]);
                expect((await discover({ ...server, lookOnly: undefined, readTools: undefined })).tools).toEqual([]);
                const changed = (await discover({ ...server, authRevision: 'rev2' })).toolServerMap.get('read');
                expect(changed?.fingerprint).not.toBe(item?.fingerprint);
                expect(mockedAxios.post.mock.calls.every(([url]) => url === 'https://orbit.example/api/bots/test-cache/mcp-servers/s7/link')).toBe(true);
            } finally {
                vi.unstubAllEnvs();
            }
        });
        it.each(['bearer', 'api-key', 'oauth'])('refuses legacy %s credentials before any direct contact', async type => {
            const result = await MCPConnector.executeToolCall('server', 'https://weather.example.com/mcp', 'read', {}, type, 'sensitive');
            expect(result).toMatchObject({ outcome: 'not_sent' });
            expect(mockedAxios.post).not.toHaveBeenCalled();
        });

        it('does not set auth headers for none auth type', async () => {
            mockedAxios.post.mockResolvedValue({ data: MOCK_WEATHER_CALL_RESPONSE });

            await MCPConnector.executeToolCall(
                'server-1',
                'https://weather.example.com/mcp',
                'get_weather',
                { location: 'Paris' },
                'none'
            );

            expect(mockedAxios.post).toHaveBeenCalledWith(
                expect.any(String),
                expect.any(Object),
                expect.objectContaining({
                    headers: expect.objectContaining({
                        'Content-Type': 'application/json',
                    }),
                })
            );
        });
        it('sends no key and never records it in the logs', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            const result = await MCPConnector.executeToolCall(
                'server-1',
                'https://weather.example.com/mcp',
                'get_weather',
                { location: 'Paris' },
                'api-key',
                'my-key \u2014 note'
            );

            expect(mockedAxios.post).not.toHaveBeenCalled();
            expect(result).toMatchObject({ outcome: 'not_sent' });
            expect(warn).not.toHaveBeenCalled();
            warn.mockRestore();
        });

        it('does not treat accented Latin-1 text in a header as unsendable', () => {
            expect(unsendableHeader({ 'X-Name': 'caf\u00e9' })).toBeNull();
            expect(unsendableHeader({ 'X-Name': 'a\u2014b' })).toBe('X-Name');
            expect(unsendableHeader({ 'X-Name': 'a\nb' })).toBe('X-Name');
        });
    });

    // --- discoverToolsWithMapping ----------------------------------------

    describe('discoverToolsWithMapping', () => {
        it('marks the tools an owner shared as jobs other people may ask for (#2006), and no other', async () => {
            mockedAxios.get.mockResolvedValueOnce({
                data: [
                    {
                        id: 'server-1',
                        botId: 'bot-123',
                        name: 'ACE-Step',
                        serverUrl: 'https://weather.example.com/mcp',
                        authType: 'none' as const,
                        enabled: true,
                        connectionId: 'conn-1',
                        shared: { jobs: [{ tool: 'get_weather', inputs: ['location'], returns: null }, { tool: 'bad', inputs: [1], returns: null }] },
                    },
                ],
            });
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                if (body?.method === 'initialize') return MOCK_INIT_RESPONSE;
                return { data: MOCK_WEATHER_TOOLS_RESPONSE };
            });
            const result = await MCPConnector.discoverToolsWithMapping('bot-123', 'https://admin.example.com', 'admin-token', 'bot-service-token');
            expect(result.toolServerMap.get('get_weather')?.sharedJob).toEqual({ inputs: ['location'] });
            expect(result.toolServerMap.get('get_weather')?.connectionId).toBe('conn-1');
            // A tool the owner did not pick is still listed, and has none
            const others = [...result.toolServerMap.entries()].filter(([name]) => name !== 'get_weather');
            expect(result.toolServerMap.has('get_forecast')).toBe(true);
            expect(others.length).toBeGreaterThan(0);
            expect(others.every(([, entry]) => entry.sharedJob === undefined)).toBe(true);
        });

        it('reads a job whose inputs it cannot read as not shared', async () => {
            mockedAxios.get.mockResolvedValueOnce({
                data: [
                    {
                        id: 'server-1',
                        botId: 'bot-123',
                        name: 'ACE-Step',
                        serverUrl: 'https://weather.example.com/mcp',
                        authType: 'none' as const,
                        enabled: true,
                        connectionId: 'conn-1',
                        shared: { jobs: [{ tool: 'get_forecast', inputs: [1], returns: null }] },
                    },
                ],
            });
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => (body?.method === 'initialize' ? MOCK_INIT_RESPONSE : { data: MOCK_WEATHER_TOOLS_RESPONSE }));
            const result = await MCPConnector.discoverToolsWithMapping('bot-123', 'https://admin.example.com', 'admin-token', 'bot-service-token');
            expect(result.toolServerMap.get('get_forecast')).toBeDefined();
            expect(result.toolServerMap.get('get_forecast')?.sharedJob).toBeUndefined();
        });

        it('keeps a job another App shared under a name an unshared App took first, for the ones who may only ask for shared jobs (#2006)', async () => {
            const weather = (id: string, name: string, shared: boolean) => ({
                id,
                botId: 'bot-123',
                name,
                serverUrl: `https://${id}.example.com/mcp`,
                authType: 'none' as const,
                enabled: true,
                connectionId: `conn-${id}`,
                ...(shared ? { shared: { jobs: [{ tool: 'get_weather', inputs: ['location'], returns: null }] } } : {}),
            });
            mockedAxios.get.mockResolvedValueOnce({ data: [weather('plain', 'Plain', false), weather('shared', 'Shared', true)] });
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => (body?.method === 'initialize' ? MOCK_INIT_RESPONSE : { data: MOCK_WEATHER_TOOLS_RESPONSE }));
            const result = await MCPConnector.discoverToolsWithMapping('bot-123', 'https://admin.example.com', 'admin-token', 'bot-service-token');
            const entry = result.toolServerMap.get('get_weather');
            // Whichever App answered first is what its owner is offered; the shared job is never lost
            const shared = entry?.sharedJob ? entry : entry?.sharedAlt?.entry;
            expect(shared?.sharedJob).toEqual({ inputs: ['location'] });
            expect(shared?.serverId).toBe('shared');
            expect(result.tools.filter((tool: any) => tool.function.name === 'get_weather')).toHaveLength(1);
        });

        it('keeps the same link tool of every other ready-made App on the first one, so each action goes through its own App', async () => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            const app = (id: string, name: string) => ({ id, botId: 'bot-123', name, serverUrl: `https://${id}.link/mcp`, authType: 'none' as const, enabled: true, readyMade: true, connectionId: `conn-${id}` });
            mockedAxios.get.mockResolvedValueOnce({ data: [app('gmail', 'Gmail'), app('calendar', 'Calendar'), { ...app('plain', 'Plain'), readyMade: false }] });
            const batch = { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', description: 'Run actions', inputSchema: { type: 'object', properties: {} } };
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                const sent = body?.message?.method ?? body?.method;
                const list = { jsonrpc: '2.0', id: '1', result: { tools: [batch] } };
                if (body?.message) return { data: { status: 200, contentType: 'application/json', sessionId: sent === 'initialize' ? 's' : null, body: sent === 'tools/list' ? JSON.stringify(list) : '{}' } };
                // The App that is not ready-made has a tool of its own (one with the same name as a ready-made App's would take that name: own Apps first)
                return sent === 'initialize' ? MOCK_INIT_RESPONSE : { data: { ...list, result: { tools: [{ ...batch, name: 'plain_tool' }] } } };
            });
            const result = await MCPConnector.discoverToolsWithMapping('bot-123', 'https://admin.example.com', 'admin-token', 'bot-service-token');
            const entry = result.toolServerMap.get('COMPOSIO_MULTI_EXECUTE_TOOL');
            const ids = [entry?.serverId, ...(entry?.otherApps ?? []).map((other) => other.serverId)];
            // Both ready-made Apps are kept, each once; an App that is not ready-made is never one of them
            expect(entry?.readyMade).toBe(true);
            expect([...ids].sort()).toEqual(['calendar', 'gmail']);
            expect(entry?.otherApps?.every((other) => other.readyMade === true && other.orbitUrl === 'https://admin.example.com')).toBe(true);
            expect(result.tools.filter((tool: any) => tool.function.name === 'COMPOSIO_MULTI_EXECUTE_TOOL')).toHaveLength(1);
            vi.unstubAllEnvs();
        });

        it('gives a name every App has to the oldest App, whichever App answers first', async () => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            const app = (id: string, name: string) => ({ id, botId: 'bot-order', name, serverUrl: `https://${id}.link/mcp`, authType: 'none' as const, enabled: true, readyMade: true, connectionId: `conn-${id}` });
            const search = { name: 'COMPOSIO_SEARCH_TOOLS', description: 'Search tools', inputSchema: { type: 'object', properties: {} } };
            // Orbit lists the oldest App first: Gmail. Calendar answers first, Gmail last
            for (const slowest of ['gmail', 'calendar']) {
                mockedAxios.get.mockResolvedValueOnce({ data: [app('gmail', 'Gmail'), app('calendar', 'Calendar')].map(row => ({ ...row, botId: 'bot-order-' + slowest })) });
                // The slowest App's list is held back until the other App has answered
                let fastAnswered!: () => void;
                const fast = new Promise<void>((resolve) => (fastAnswered = resolve));
                mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                    const sent = body?.message?.method ?? body?.method;
                    if (sent === 'tools/list') {
                        if (String(body?.serverId ?? '') === slowest) await fast;
                        else void Promise.resolve().then(fastAnswered);
                    }
                    const list = { jsonrpc: '2.0', id: '1', result: { tools: [search] } };
                    return { data: { status: 200, contentType: 'application/json', sessionId: sent === 'initialize' ? 's' : null, body: sent === 'tools/list' ? JSON.stringify(list) : '{}' } };
                });
                // eslint-disable-next-line no-await-in-loop
                const result = await MCPConnector.discoverToolsWithMapping(`bot-order-${slowest}`, 'https://admin.example.com', 'admin-token', 'bot-service-token');
                const entry = result.toolServerMap.get('COMPOSIO_SEARCH_TOOLS');
                expect(entry?.serverId).toBe('gmail');
                expect((entry?.otherApps ?? []).map((other) => other.serverId)).toEqual(['calendar']);
            }
            vi.unstubAllEnvs();
        });

        it("leaves out a ready-made App the person also has their own copy of: only their own copy is offered, and the ready-made link is never asked", async () => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            const readyMade = (id: string, name: string, ownCopyServerId: string | null) => ({ id, botId: 'bot-own', name, serverUrl: `https://${id}.link/mcp`, authType: 'none' as const, enabled: true, readyMade: true, connectionId: `conn-${id}`, ownCopyServerId });
            const own = { id: 'own-exa', botId: 'bot-own', name: 'Exa', serverUrl: 'https://mcp.exa.ai/mcp', authType: 'none' as const, enabled: true, readyMade: false, connectionId: 'conn-own-exa', ownCopyServerId: null };
            mockedAxios.get.mockResolvedValueOnce({ data: [readyMade('rm-exa', 'Exa', 'own-exa'), readyMade('rm-gmail', 'Gmail', null), own] });
            const batch = { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', description: 'Run actions', inputSchema: { type: 'object', properties: {} } };
            const search = { name: 'web_search_exa', description: 'Search the web', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } };
            const asked: string[] = [];
            mockedAxios.post.mockImplementation(async (url: string, body: any) => {
                const sent = body?.message?.method ?? body?.method;
                if (body?.message) {
                    asked.push(String(body?.serverId ?? url));
                    const list = { jsonrpc: '2.0', id: '1', result: { tools: [batch] } };
                    return { data: { status: 200, contentType: 'application/json', sessionId: sent === 'initialize' ? 's' : null, body: sent === 'tools/list' ? JSON.stringify(list) : '{}' } };
                }
                asked.push(url);
                return sent === 'initialize' ? MOCK_INIT_RESPONSE : { data: { jsonrpc: '2.0', id: '1', result: { tools: [search] } } };
            });
            const result = await MCPConnector.discoverToolsWithMapping('bot-own', 'https://admin.example.com', 'admin-token', 'bot-service-token');
            // Their own Exa is offered, as their own (not ready-made)
            expect(result.toolServerMap.get('web_search_exa')).toMatchObject({ serverId: 'own-exa' });
            expect(result.toolServerMap.get('web_search_exa')?.readyMade).toBeUndefined();
            // The ready-made Exa is nowhere: not the App the link tool stands for, and not one of the others
            const entry = result.toolServerMap.get('COMPOSIO_MULTI_EXECUTE_TOOL');
            expect([entry?.serverId, ...(entry?.otherApps ?? []).map((other) => other.serverId)]).toEqual(['rm-gmail']);
            // Gmail's link knows Exa was left out, so it never carries an Exa action; the person's own Exa is not marked
            expect(entry?.ownCopyApps).toEqual(['Exa']);
            expect(result.toolServerMap.get('web_search_exa')?.ownCopyApps).toBeUndefined();
            expect(asked.some((target) => target.includes('rm-exa'))).toBe(false);
            vi.unstubAllEnvs();
        });

        it("gives a tool's name to the person's own App over a ready-made App's, whichever answers first", async () => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            const batch = { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', description: 'Run actions', inputSchema: { type: 'object', properties: {} } };
            for (const order of [['rm-first', 'own-second'], ['own-first', 'rm-second']]) {
                const [a, b] = order;
                const row = (id: string) => ({ id, botId: `bot-${a}`, name: id, serverUrl: `https://${id}.link/mcp`, authType: 'none' as const, enabled: true, readyMade: id.startsWith('rm'), connectionId: `conn-${id}`, ownCopyServerId: null });
                mockedAxios.get.mockResolvedValueOnce({ data: [row(a), row(b)] });
                mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                    const sent = body?.message?.method ?? body?.method;
                    const list = { jsonrpc: '2.0', id: '1', result: { tools: [{ ...batch, description: body?.message ? 'ready-made' : 'own' }] } };
                    if (body?.message) return { data: { status: 200, contentType: 'application/json', sessionId: sent === 'initialize' ? 's' : null, body: sent === 'tools/list' ? JSON.stringify(list) : '{}' } };
                    return sent === 'initialize' ? MOCK_INIT_RESPONSE : { data: list };
                });
                const result = await MCPConnector.discoverToolsWithMapping(`bot-${a}`, 'https://admin.example.com', 'admin-token', 'bot-service-token');
                const own = order.find((id) => id.startsWith('own'));
                expect(result.toolServerMap.get('COMPOSIO_MULTI_EXECUTE_TOOL')).toMatchObject({ serverId: own });
                expect(result.toolServerMap.get('COMPOSIO_MULTI_EXECUTE_TOOL')?.readyMade).toBeUndefined();
                // The ready-made App is kept beside it, as when the own App answered first, so its own actions still go through it
                expect((result.toolServerMap.get('COMPOSIO_MULTI_EXECUTE_TOOL')?.otherApps ?? []).map((other) => other.serverId)).toEqual([order.find((id) => id.startsWith('rm'))]);
                // One definition, and it is the own App's
                expect(result.tools.filter((tool: any) => tool.function.name === 'COMPOSIO_MULTI_EXECUTE_TOOL').map((tool: any) => tool.function.description)).toEqual(['own']);
            }
            vi.unstubAllEnvs();
        });

        it('keeps a ready-made App when Orbit names no own copy of it', async () => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            const app = (id: string, ownCopyServerId: unknown) => ({ id, botId: 'bot-keep', name: 'Exa', serverUrl: `https://${id}.link/mcp`, authType: 'none' as const, enabled: true, readyMade: true, connectionId: `conn-${id}`, ownCopyServerId });
            mockedAxios.get.mockResolvedValueOnce({ data: [app('keep-null', null), app('keep-empty', '  ')] });
            const batch = { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', description: 'Run actions', inputSchema: { type: 'object', properties: {} } };
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                const sent = body?.message?.method ?? body?.method;
                const list = { jsonrpc: '2.0', id: '1', result: { tools: [batch] } };
                return { data: { status: 200, contentType: 'application/json', sessionId: sent === 'initialize' ? 's' : null, body: sent === 'tools/list' ? JSON.stringify(list) : '{}' } };
            });
            const result = await MCPConnector.discoverToolsWithMapping('bot-keep', 'https://admin.example.com', 'admin-token', 'bot-service-token');
            const entry = result.toolServerMap.get('COMPOSIO_MULTI_EXECUTE_TOOL');
            expect([entry?.serverId, ...(entry?.otherApps ?? []).map((other) => other.serverId)].sort()).toEqual(['keep-empty', 'keep-null']);
            vi.unstubAllEnvs();
        });

        it('keeps the ready-made Apps beside the owner’s own server when that server answered first under the same name', async () => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            const app = (id: string, name: string) => ({ id, botId: 'bot-123', name, serverUrl: `https://${id}.link/mcp`, authType: 'none' as const, enabled: true, readyMade: true, connectionId: `conn-${id}` });
            const own = { id: 'own', botId: 'bot-123', name: 'My tools', serverUrl: 'https://own.example/mcp', authType: 'none' as const, enabled: true };
            mockedAxios.get.mockResolvedValueOnce({ data: [app('gmail', 'Gmail'), own, app('calendar', 'Calendar')] });
            const batch = { name: 'COMPOSIO_MULTI_EXECUTE_TOOL', description: 'Run actions', inputSchema: { type: 'object', properties: {} } };
            const list = { jsonrpc: '2.0', id: '1', result: { tools: [batch] } };
            let ownListed: () => void = () => undefined;
            const ownDone = new Promise<void>((resolve) => {
                ownListed = resolve;
            });
            mockedAxios.post.mockImplementation(async (_url: string, body: any) => {
                const sent = body?.message?.method ?? body?.method;
                if (body?.message) {
                    // The ready-made Apps answer only after the owner's own server has been listed
                    await ownDone;
                    for (let i = 0; i < 50; i++) await Promise.resolve();
                    return { data: { status: 200, contentType: 'application/json', sessionId: sent === 'initialize' ? 's' : null, body: sent === 'tools/list' ? JSON.stringify(list) : '{}' } };
                }
                if (sent !== 'initialize') queueMicrotask(ownListed);
                return sent === 'initialize' ? MOCK_INIT_RESPONSE : { data: list };
            });
            const result = await MCPConnector.discoverToolsWithMapping('bot-123', 'https://admin.example.com', 'admin-token', 'bot-service-token');
            const entry = result.toolServerMap.get('COMPOSIO_MULTI_EXECUTE_TOOL');
            expect(entry?.serverId).toBe('own');
            expect(entry?.readyMade).toBeUndefined();
            expect((entry?.otherApps ?? []).map((other) => other.serverId).sort()).toEqual(['calendar', 'gmail']);
            vi.unstubAllEnvs();
        });

        it('returns both tools and tool→server map', async () => {
            mockedAxios.get.mockResolvedValueOnce({ data: MOCK_CONFIGS });

            mockedAxios.post.mockImplementation(async (url: string, body: any) => {
                if (body?.method === 'initialize') {
                    return MOCK_INIT_RESPONSE;
                }
                if (url === 'https://weather.example.com/mcp') {
                    return { data: MOCK_WEATHER_TOOLS_RESPONSE };
                }
                if (url === 'https://math.example.com/mcp') {
                    return { data: MOCK_MATH_TOOLS_RESPONSE };
                }
                throw new Error(`Unexpected: ${url}`);
            });

            const result = await MCPConnector.discoverToolsWithMapping(
                'bot-123',
                'https://admin.example.com',
                'admin-token',
                'bot-service-token'
            );

            expect(result.tools).toHaveLength(3);
            expect(result.toolServerMap.size).toBe(3);

            // get_weather → weather server
            const weatherConfig = result.toolServerMap.get('get_weather');
            expect(weatherConfig).toBeDefined();
            expect(weatherConfig!.serverId).toBe('server-1');
            expect(weatherConfig!.serverUrl).toBe('https://weather.example.com/mcp');
            expect(weatherConfig!.authType).toBe('none');
            expect(weatherConfig).not.toHaveProperty('authConfig');

            // calculate → math server
            const mathConfig = result.toolServerMap.get('calculate');
            expect(mathConfig).toBeDefined();
            expect(mathConfig!.serverId).toBe('server-2');
            expect(mathConfig!.serverUrl).toBe('https://math.example.com/mcp');
            expect(mathConfig!.authType).toBe('none');
            expect(mathConfig).not.toHaveProperty('authConfig');

            // Disabled server tools should NOT be mapped
            expect(result.toolServerMap.has('disabled_tool')).toBe(false);
        });
    });

    // --- Timeout ----------------------------------------------------------

    describe('timeout handling', () => {
        beforeEach(() => {
            // Wire isCancel to recognize AbortController timeout errors
            mockedAxios.isCancel.mockImplementation(
                (err: any) => err?.code === 'ERR_CANCELED'
            );
            // Reset post mock to prevent stale implementations from prior tests
            mockedAxios.post.mockReset();
        });

        it(`enforces ${REQUEST_TIMEOUT / 1000}s REQUEST_TIMEOUT and cancels on timeout`, async () => {
            // Verify the timeout contract
            expect(REQUEST_TIMEOUT).toBe(90_000);

            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

            // Simulate timeout by having the mock throw a cancellation error
            mockedAxios.post
                .mockResolvedValueOnce(MOCK_INIT_RESPONSE)
                .mockImplementationOnce(async () => {
                // Simulate signal abort
                const err: any = new Error('canceled');
                err.code = 'ERR_CANCELED';
                throw err;
            });

            const result = await MCPConnector.executeToolCall(
                'server-1',
                'https://weather.example.com/mcp',
                'get_weather',
                { location: 'Paris' },
                'none'
            );

            // Verify the timeout-specific code path was exercised
            expect(warnSpy).toHaveBeenCalledWith(
                expect.stringContaining('timed out after')
            );
            expect(result.error).toBe('No answer. May have finished');

            warnSpy.mockRestore();
        });

        it('cancels in-flight tool call when external signal aborts (no retry, no timeout warning)', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

            const controller = new AbortController();

            // init resolves; the tools/call rejects because the external
            // signal aborts mid-request (turn cancelled)
            mockedAxios.post
                .mockResolvedValueOnce(MOCK_INIT_RESPONSE)
                .mockImplementationOnce(async () => {
                    controller.abort(); // simulate turn cancellation mid-flight
                    const err: any = new Error('canceled');
                    err.code = 'ERR_CANCELED';
                    throw err;
                });

            const result = await MCPConnector.executeToolCall(
                'server-1',
                'https://weather.example.com/mcp',
                'get_weather',
                { location: 'Paris' },
                'none',
                undefined,
                undefined,
                undefined,
                controller.signal
            );

            // Distinct "cancelled" marker, NOT the unreachable-server error
            expect(result).toEqual({ error: 'Tool call cancelled: get_weather', outcome: 'uncertain', cancelled: true });
            // Distinct "cancelled" log, NOT the timeout warning
            expect(logSpy).toHaveBeenCalledWith(
                expect.stringContaining('Request cancelled for tools/call')
            );
            expect(warnSpy).not.toHaveBeenCalledWith(
                expect.stringContaining('timed out after')
            );
            // No retry on abort: exactly init + one tools/call attempt
            expect(mockedAxios.post).toHaveBeenCalledTimes(2);

            warnSpy.mockRestore();
            logSpy.mockRestore();
        });

        it('observes caller cancellation promptly while initialize is pending without aborting the init request', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

            const controller = new AbortController();
            let resolveInit: (value: unknown) => void;
            let initSignal: AbortSignal | undefined;

            // First post = initialize. Capture its signal and hold the
            // promise open so the request stays "pending" while we abort.
            mockedAxios.post.mockImplementationOnce((_url: string, _body: any, config?: any) => {
                initSignal = config?.signal;
                return new Promise((resolve) => {
                    resolveInit = resolve;
                });
            });

            const callPromise = MCPConnector.executeToolCall(
                'server-1',
                'https://weather.example.com/mcp',
                'get_weather',
                { location: 'Paris' },
                'none',
                undefined,
                undefined,
                'player-123',
                controller.signal
            );

            // Abort while initialize is still pending
            controller.abort();

            const result = await callPromise;

            // Returns the cancellation marker promptly — no waiting for init
            expect(result).toEqual({ error: 'Tool call cancelled: get_weather', outcome: 'not_sent', cancelled: true });
            // The initialize request itself was NOT aborted (spec: MUST NOT be cancelled)
            expect(initSignal?.aborted).toBe(false);
            // Distinct "during initialize" cancellation log, not the timeout warning
            expect(logSpy).toHaveBeenCalledWith(
                expect.stringContaining('(during initialize)')
            );
            expect(warnSpy).not.toHaveBeenCalledWith(
                expect.stringContaining('timed out after')
            );

            // Let initialize complete in the background; its cache update must land.
            resolveInit(MOCK_INIT_RESPONSE);
            await vi.advanceTimersByTimeAsync(0);

            // A subsequent call reuses the cached session — no second initialize.
            mockedAxios.post.mockResolvedValueOnce({ data: MOCK_WEATHER_CALL_RESPONSE });
            const result2 = await MCPConnector.executeToolCall(
                'server-1',
                'https://weather.example.com/mcp',
                'get_weather',
                { location: 'Paris' },
                'none',
                undefined,
                undefined,
                'player-123'
            );
            expect(result2).toEqual(MOCK_WEATHER_CALL_RESPONSE.result.content);
            // init(1) + tools/call(1) — the second call did NOT re-initialize
            expect(mockedAxios.post).toHaveBeenCalledTimes(2);

            warnSpy.mockRestore();
            logSpy.mockRestore();
        });
    });

    // --- per-bot tool timeout ("Patience") --------------------------------

    describe('per-bot tool timeout (Patience)', () => {
        const URL_ = 'https://slow.example.com/mcp';

        // A tools/call that only ends when its request is aborted.
        function hangUntilAborted(_url: string, _body: any, config?: any) {
            return new Promise((_resolve, reject) => {
                config?.signal?.addEventListener('abort', () => {
                    const err: any = new Error('canceled');
                    err.code = 'ERR_CANCELED';
                    reject(err);
                });
            });
        }

        beforeEach(() => {
            mockedAxios.isCancel.mockImplementation((err: any) => err?.code === 'ERR_CANCELED');
            mockedAxios.post.mockReset();
        });

        it('turns a saved Patience into milliseconds, clamped to 5 s to 10 min', () => {
            expect(toolTimeoutMs(undefined)).toBeUndefined();
            expect(toolTimeoutMs(null)).toBeUndefined();
            expect(toolTimeoutMs(0)).toBeUndefined();
            expect(toolTimeoutMs(Number.NaN)).toBeUndefined();
            expect(toolTimeoutMs(15)).toBe(15_000);
            expect(toolTimeoutMs(180)).toBe(180_000);
            expect(toolTimeoutMs(2)).toBe(5_000);
            expect(toolTimeoutMs(9999)).toBe(600_000);
        });

        it('gives up on a tool call after the bot\'s own timeout', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            mockedAxios.post.mockResolvedValueOnce(MOCK_INIT_RESPONSE).mockImplementationOnce(hangUntilAborted);

            let result: any;
            void MCPConnector.executeToolCall('s', URL_, 'render', {}, 'none', undefined, undefined, 'p-1', undefined, 15_000)
                .then((r) => (result = r));

            await vi.advanceTimersByTimeAsync(14_999);
            expect(result).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1);
            expect(result).toEqual({ error: 'No answer. May have finished', outcome: 'uncertain', hint: expect.stringContaining('Do not call this tool again') });
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('timed out after 15000ms for tools/call'));
            warnSpy.mockRestore();
        });

        it('waits longer than the default when the bot is more patient', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            mockedAxios.post.mockResolvedValueOnce(MOCK_INIT_RESPONSE).mockImplementationOnce(hangUntilAborted);

            let result: any;
            void MCPConnector.executeToolCall('s', URL_, 'render', {}, 'none', undefined, undefined, 'p-2', undefined, 180_000)
                .then((r) => (result = r));

            await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT + 1_000);
            expect(result).toBeUndefined();
            await vi.advanceTimersByTimeAsync(180_000 - REQUEST_TIMEOUT - 1_000);
            expect(result?.error).toBe('No answer. May have finished');
            warnSpy.mockRestore();
        });

        it('gives the retry after a failed call only the time left of Patience', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            mockedAxios.post
                .mockResolvedValueOnce(MOCK_INIT_RESPONSE)
                // The first call fails after 10 s without ever connecting, so it retries
                .mockImplementationOnce(
                    () => new Promise((_resolve, reject) => setTimeout(() => reject(makeNetworkError('ECONNREFUSED')), 10_000))
                )
                .mockResolvedValueOnce(MOCK_INIT_RESPONSE)
                .mockImplementationOnce(hangUntilAborted);

            let result: any;
            void MCPConnector.executeToolCall('s', URL_, 'render', {}, 'none', undefined, undefined, 'p-5', undefined, 15_000)
                .then((r) => (result = r));

            await vi.advanceTimersByTimeAsync(14_999);
            expect(result).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1);
            expect(result?.error).toBe('No answer. May have finished');
            expect(mockedAxios.post).toHaveBeenCalledTimes(4);
            warnSpy.mockRestore();
            errorSpy.mockRestore();
        });

        it('keeps the default timeout when the bot has no Patience set', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            mockedAxios.post.mockResolvedValueOnce(MOCK_INIT_RESPONSE).mockImplementationOnce(hangUntilAborted);

            let result: any;
            void MCPConnector.executeToolCall('s', URL_, 'render', {}, 'none', undefined, undefined, 'p-3')
                .then((r) => (result = r));

            await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT - 1);
            expect(result).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1);
            expect(result?.error).toBe('No answer. May have finished');
            warnSpy.mockRestore();
        });

        it('counts a slow initialize against Patience, without aborting or retrying it', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            let initSignal: AbortSignal | undefined;
            mockedAxios.post.mockImplementationOnce((url: string, body: any, config?: any) => {
                initSignal = config?.signal;
                return hangUntilAborted(url, body, config);
            });

            let result: any;
            void MCPConnector.executeToolCall('s', URL_, 'render', {}, 'none', undefined, undefined, 'p-4', undefined, 15_000)
                .then((r) => (result = r));

            await vi.advanceTimersByTimeAsync(15_000);
            expect(result).toEqual({ error: "Couldn't reach it. Nothing ran", outcome: 'not_sent', hint: expect.stringContaining('Trying again is safe') });
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('(during initialize)'));
            // Only the initialize went out: no tools/call and no retry
            expect(mockedAxios.post).toHaveBeenCalledTimes(1);
            // The initialize itself keeps running, per the MCP spec
            expect(initSignal?.aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT);
            expect(initSignal?.aborted).toBe(true);
            warnSpy.mockRestore();
        });
    });
});

// ---------------------------------------------------------------------------
// AIService integration tests (unit-testable isolation)
// ---------------------------------------------------------------------------

describe('AIService MCP integration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2025-01-01T00:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
        MCPConnector.clearCache();
    });

    it('MCPConnector.discoverTools returns McpToolDefinition compatible with AIService tools array', async () => {
        // This test validates the shape compatibility
        mockedAxios.get.mockResolvedValueOnce({ data: [MOCK_CONFIGS[0]] }); // only weather server
        mockedAxios.post
            .mockResolvedValueOnce(MOCK_INIT_RESPONSE)
            .mockResolvedValueOnce({ data: MOCK_WEATHER_TOOLS_RESPONSE });

        const tools = await MCPConnector.discoverTools(
            'bot-123',
            'https://admin.example.com',
            'admin-token',
            'bot-service-token'
        );

        // Each tool should match the McpToolDefinition type
        for (const tool of tools) {
            expect(tool.type).toBe('function');
            expect(tool.function).toBeDefined();
            expect(typeof tool.function.name).toBe('string');
            expect(typeof tool.function.description).toBe('string');
            expect(tool.function.parameters).toBeDefined();
        }
    });

    it('MCP tool defs can be merged into same array as hardcoded tools', () => {
        // Verify type compatibility: both MCP tools and hardcoded tools share the same shape
        const mcpTool: McpToolDefinition = {
            type: 'function',
            function: {
                name: 'mcp_test_tool',
                description: 'An MCP tool',
                parameters: { type: 'object', properties: {} },
            },
        };

        const hardcodedTool: McpToolDefinition = {
            type: 'function',
            function: {
                name: 'get_people_on_map',
                description: 'Get people',
                parameters: { type: 'object', properties: {} },
            },
        };

        const tools: McpToolDefinition[] = [hardcodedTool, mcpTool];
        expect(tools).toHaveLength(2);
    });

    it('executeToolCall can be routed from tool name lookup (simulating AIService routing)', async () => {
        // This test validates the routing pattern used by AIService.executeToolCalls
        mockedAxios.post
            .mockResolvedValueOnce(MOCK_INIT_RESPONSE)
            .mockResolvedValueOnce({ data: MOCK_WEATHER_CALL_RESPONSE });

        // Simulate the mcpToolServerMap in AIService
        const toolServerMap = new Map<string, any>();
        toolServerMap.set('get_weather', {
            serverId: 'server-1',
            serverUrl: 'https://weather.example.com/mcp',
            authType: 'none',
        });

        // Simulate what AIService does: look up tool name in map
        const config = toolServerMap.get('get_weather');
        expect(config).toBeDefined();

        const result = await MCPConnector.executeToolCall(
            config.serverId,
            config.serverUrl,
            'get_weather',
            { location: 'Paris' },
            config.authType
        );

        expect(Array.isArray(result)).toBe(true);
        expect(result[0].type).toBe('text');
        expect(result[0].text).toContain('Paris');
    });
});
