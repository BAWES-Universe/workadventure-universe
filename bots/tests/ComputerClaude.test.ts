/**
 * A Brick's computer on Claude: the agent speaks the OpenAI format to the relay and the relay speaks Claude's, with a fake Claude
 * (the Messages API's shapes) behind it. Before this every call of such a job was refused with a 501 and the job ended.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { createRefusalNotes, type CallRow } from '../server/ComputerRefusals';
import { createComputerModelRelay, estimateCallMicros, type RelayOrbit, type RelayRoute, type SettleInput } from '../server/ComputerModelRelay';
import { toClaudeRequest } from '../server/computerClaude';
import type { AIProviderConfig } from '../ai/types';

vi.mock('../ai/encryption', () => ({ decryptApiKey: (value: string | null | undefined) => (value ? `plain-${value}` : null) }));

const TOKEN = `cjt_${'a'.repeat(43)}`;
// In the price list, so a call is priced
const MODEL = 'claude-sonnet-5-5';
const ANTHROPIC = 'https://api.anthropic.com/v1';

const config = (over: Partial<AIProviderConfig> = {}): AIProviderConfig => ({
    providerId: 'p1',
    name: 'Claude',
    type: 'anthropic',
    enabled: true,
    endpoint: '',
    apiKeyEncrypted: 'secret',
    model: MODEL,
    temperature: 0.5,
    maxTokens: 8000,
    supportsStreaming: true,
    ...over,
});

let upstream: Server;
let asked: string[];
let requests: Array<{ headers: Record<string, any>; body: Record<string, any> }>;
let claude: (req: express.Request, res: express.Response) => void;
let relay: Server;
let relayBase: string;
let route: RelayRoute;
let orbit: RelayOrbit & { identify: ReturnType<typeof vi.fn>; authorize: ReturnType<typeof vi.fn>; settle: ReturnType<typeof vi.fn> };
const sunk: CallRow[] = [];
const notes = createRefusalNotes(Date.now, {
    runsHere: () => true,
    sink: async (_botId, _jobId, rows) => {
        sunk.push(...rows);
        return true;
    },
    retryMs: [0],
});

const listen = (app: express.Express) => new Promise<Server>((resolve) => { const s = app.listen(0, () => resolve(s)); });
const urlOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const TOOL = { type: 'function', function: { name: 'browser.click', description: 'Click', parameters: { type: 'object', properties: { x: { type: 'number' } } } } };
const messages = [
    { role: 'system', content: 'You run a computer.' },
    { role: 'user', content: 'Make the reel.' },
];
const usage = { input_tokens: 40, cache_creation_input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 30 };

const ask = (body: unknown) => fetch(`${relayBase}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) });
const askAndSettle = async (body: unknown) => {
    const answer = await ask(body);
    const text = await answer.text().catch(() => '');
    await vi.waitFor(() => expect(orbit.settle).toHaveBeenCalled(), { timeout: 3000 });
    return { answer, text, settled: orbit.settle.mock.calls[0][0] as SettleInput };
};
/** The calls' own rows at Orbit (not the neutral "the relay was reached" one). */
const rows = async () => {
    await vi.waitFor(() => expect(sunk.some((row) => row.reason !== 'relay_reached')).toBe(true), { timeout: 3000 });
    return sunk.filter((row) => row.reason !== 'relay_reached');
};

const sse = (res: express.Response, events: Array<Record<string, unknown>>) => {
    res.setHeader('Content-Type', 'text/event-stream');
    for (const event of events) res.write(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
};
const answerEvents = [
    { type: 'message_start', message: { id: 'msg_1', usage: { ...usage, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'ping' },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Clicking.' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'browser_click', input: {} } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"x":' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '4}' } },
    { type: 'content_block_stop', index: 2 },
    { type: 'content_block_start', index: 3, content_block: { type: 'tool_use', id: 'toolu_2', name: 'browser_click', input: {} } },
    { type: 'content_block_stop', index: 3 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 30 } },
    { type: 'message_stop' },
];
/** The data lines of an OpenAI stream, read. */
const chunksOf = (text: string) => text.split('\n').filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]').map((line) => JSON.parse(line.slice(6)) as Record<string, any>);

beforeAll(async () => {
    const up = express();
    up.use(express.json({ limit: '5mb' }));
    up.post('/v1/messages', (req, res) => {
        requests.push({ headers: req.headers, body: req.body });
        claude(req, res);
    });
    upstream = await listen(up);
    // Claude's own address, answered by the fake one: what the relay asks for is kept
    const toFake = () =>
        ((url: string, init?: RequestInit) => {
            asked.push(url);
            return fetch(url.replace('https://api.anthropic.com', urlOf(upstream)), init);
        }) as unknown as typeof fetch;
    orbit = { identify: vi.fn(), authorize: vi.fn(), settle: vi.fn() } as never;
    const app = express();
    app.use(createComputerModelRelay({ orbit, routeFor: async () => route, fetchFor: toFake, settleDelaysMs: [1], refusals: notes }));
    relay = await listen(app);
    relayBase = urlOf(relay);
});

afterAll(async () => {
    await Promise.all([upstream, relay].map((server) => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); })));
});

beforeEach(() => {
    requests = [];
    asked = [];
    sunk.length = 0;
    claude = (_req, res) => res.json({ id: 'msg_1', type: 'message', content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn', usage });
    orbit.identify.mockReset().mockResolvedValue({ ok: true, jobId: 'job-1', botId: 'brick-1' });
    orbit.authorize.mockReset().mockResolvedValue({ ok: true });
    orbit.settle.mockReset().mockResolvedValue({ ok: true });
    route = { config: config({ endpoint: ANTHROPIC }), source: 'own-key', keyOwnerId: 'person-1' };
});

describe('a computer on Claude', () => {
    it('asks Claude in its own shape with the Brick’s key, and answers in the shape the computer reads', async () => {
        const { answer, text, settled } = await askAndSettle({ model: 'universe-ai', messages, tools: [TOOL], max_tokens: 2000, temperature: 0.2 });
        expect(answer.status).toBe(200);
        const [sent] = requests;
        expect(asked).toEqual([`${ANTHROPIC}/messages`]);
        expect(sent.headers['x-api-key']).toBe('plain-secret');
        expect(sent.headers.authorization).toBeUndefined();
        expect(sent.headers['anthropic-version']).toBe('2023-06-01');
        expect(sent.body).toMatchObject({ model: MODEL, max_tokens: 2000, stream: false, tool_choice: { type: 'auto' } });
        expect(sent.body.system).toEqual([{ type: 'text', text: 'You run a computer.', cache_control: { type: 'ephemeral' } }]);
        expect(sent.body.tools[0]).toMatchObject({ name: 'browser_click', input_schema: { type: 'object' }, cache_control: { type: 'ephemeral' } });
        expect(sent.body.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'Make the reel.', cache_control: { type: 'ephemeral' } }] }]);
        // This model takes no temperature
        expect(sent.body).not.toHaveProperty('temperature');
        expect(JSON.parse(text)).toMatchObject({
            object: 'chat.completion',
            choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1040, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 900, cache_write_tokens: 100 } },
        });
        // 40 fresh at $2, 900 read from the cache at $0.10, 100 written at $2.50, 30 written out at $10, per million
        expect(settled).toMatchObject({ sent: true, basis: 'measured', costMicros: 720, payerPersonId: 'person-1', route: 'own-key', tokens: { input: 40, output: 30, cached: 900 } });
    });

    it('streams words and tool calls as OpenAI chunks, with what the call used', async () => {
        claude = (_req, res) => sse(res, answerEvents);
        const { answer, text, settled } = await askAndSettle({ messages, tools: [TOOL], stream: true });
        expect(answer.status).toBe(200);
        expect(text.endsWith('data: [DONE]\n\n')).toBe(true);
        expect(text).toContain(': ping');
        const chunks = chunksOf(text);
        const deltas = chunks.flatMap((chunk) => chunk.choices).map((choice) => choice.delta);
        expect(deltas.map((delta) => delta.content ?? '').join('')).toBe('Clicking.');
        const calls: Array<{ id: string; name: string; arguments: string }> = [];
        for (const call of deltas.flatMap((delta) => delta.tool_calls ?? [])) {
            calls[call.index] ??= { id: call.id, name: call.function.name, arguments: '' };
            calls[call.index].arguments += call.function.arguments;
        }
        // The names the computer knows, not the ones Claude was given; a call with no arguments has an empty object
        expect(calls).toEqual([{ id: 'toolu_1', name: 'browser.click', arguments: '{"x":4}' }, { id: 'toolu_2', name: 'browser.click', arguments: '{}' }]);
        expect(chunks.flatMap((chunk) => chunk.choices).map((choice) => choice.finish_reason).filter(Boolean)).toEqual(['tool_calls']);
        expect(chunks.at(-1)!.usage).toMatchObject({ prompt_tokens: 1040, completion_tokens: 30 });
        expect(settled).toMatchObject({ sent: true, basis: 'measured', costMicros: 720 });
        expect(settled.cutShort).toBeUndefined();
    });

    it('counts a stream that ends before Claude says it is done as cut', async () => {
        claude = (_req, res) => sse(res, answerEvents.slice(0, 7));
        const { settled } = await askAndSettle({ messages, stream: true });
        expect(settled).toMatchObject({ sent: true, cutShort: true });
    });

    it('passes on an error Claude puts in its stream, and notes it for the job', async () => {
        claude = (_req, res) => sse(res, [answerEvents[0], { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]);
        const { text } = await askAndSettle({ messages, tools: [TOOL], stream: true });
        expect(chunksOf(text).at(-1)).toEqual({ error: { type: 'overloaded_error', message: 'Overloaded', code: 529 } });
        expect((await rows())[0]).toMatchObject({ kind: 'uncertain', reason: 'provider_5xx' });
    });

    it('reads a key out of credit as the key’s refusal, not the job’s', async () => {
        claude = (_req, res) => res.status(400).json({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } });
        const { answer } = await askAndSettle({ messages, tools: [TOOL] });
        expect(answer.status).toBe(502);
        expect((await rows())[0]).toMatchObject({ kind: 'not_ours', reason: 'own_provider' });
    });

    it('says what Claude said of a conversation that is too long, so the computer can shorten it', async () => {
        claude = (_req, res) => res.status(400).json({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 1200000 tokens > 1000000 maximum' } });
        const { answer, text } = await askAndSettle({ messages, tools: [TOOL] });
        expect(answer.status).toBe(400);
        expect(JSON.parse(text).error.message).toContain('prompt is too long');
        expect((await rows())[0]).toMatchObject({ kind: 'not_ours' });
    });

    it('reads a model Claude does not have as a missing model', async () => {
        route = { config: config({ endpoint: ANTHROPIC }), source: 'universe-ai', keyOwnerId: null };
        claude = (_req, res) => res.status(404).json({ type: 'error', error: { type: 'not_found_error', message: `model: ${MODEL}` } });
        const { text } = await askAndSettle({ messages, tools: [TOOL] });
        expect(JSON.parse(text).error.message).toBe(`The model ${MODEL} does not exist.`);
        expect((await rows())[0]).toMatchObject({ kind: 'fault', reason: 'provider_key_ours' });
    });

    it('asks again within the model’s cap, and without a setting it refuses', async () => {
        route = { config: config({ endpoint: ANTHROPIC, model: 'claude-sonnet-4-6' }), source: 'universe-ai', keyOwnerId: null };
        claude = (req, res) => {
            const refuse = (message: string) => res.status(400).json({ type: 'error', error: { type: 'invalid_request_error', message } });
            if (req.body.max_tokens > 4000) return refuse('max_tokens: 8000 > 4000, which is the maximum allowed number of output tokens');
            if ('temperature' in req.body) return refuse('temperature is not supported for this model');
            res.json({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage });
        };
        const { answer } = await askAndSettle({ messages, max_tokens: 8000, temperature: 0.3 });
        expect(answer.status).toBe(200);
        expect(requests.map((request) => [request.body.max_tokens, request.body.temperature])).toEqual([[8000, 0.3], [4000, 0.3], [4000, undefined]]);
    });

    it('holds room for the job’s input at the price of writing it to the cache', () => {
        const at = new Date('2026-12-31T12:00:00Z');
        const body = { messages: [{ role: 'user', content: 'x'.repeat(300_000) }] };
        const priced = config({ endpoint: ANTHROPIC });
        const asInput = estimateCallMicros(body, { ...priced, type: 'openai' }, 100, at);
        expect(estimateCallMicros(body, priced, 100, at)).toBeGreaterThan(asInput);
    });
});

describe('the computer’s conversation as Claude takes it', () => {
    const call = (id: string, args = '{"x":1}') => ({ id, type: 'function', function: { name: 'browser.click', arguments: args } });

    it('puts every result in the turn after its call, pictures included', () => {
        const picture = `data:image/png;base64,${'A'.repeat(40)}`;
        const { body } = toClaudeRequest(
            {
                max_tokens: 100,
                tools: [TOOL],
                messages: [
                    ...messages,
                    { role: 'assistant', content: null, tool_calls: [call('call:1'), call('call:2', 'not json')] },
                    { role: 'tool', tool_call_id: 'call:1', content: 'clicked' },
                    { role: 'tool', tool_call_id: 'call:2', content: [{ type: 'image_url', image_url: { url: picture } }] },
                    { role: 'user', content: [{ type: 'text', text: 'And the song?' }] },
                ],
            },
            MODEL
        );
        expect(body.messages.map((turn: any) => turn.role)).toEqual(['user', 'assistant', 'user']);
        expect(body.messages[1].content).toEqual([
            { type: 'tool_use', id: 'call_1', name: 'browser_click', input: { x: 1 } },
            { type: 'tool_use', id: 'call_2', name: 'browser_click', input: {} },
        ]);
        expect(body.messages[2].content).toMatchObject([
            { type: 'tool_result', tool_use_id: 'call_1', content: 'clicked' },
            { type: 'tool_result', tool_use_id: 'call_2', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png' } }] },
            { type: 'text', text: 'And the song?' },
        ]);
    });

    it('answers a call whose result was lost, keeps a result whose call was trimmed, and never ends on its own turn', () => {
        const { body } = toClaudeRequest(
            {
                max_tokens: 100,
                messages: [
                    { role: 'system', content: 'Rules.' },
                    { role: 'tool', tool_call_id: 'gone', content: 'the page loaded' },
                    { role: 'assistant', content: 'Trying.', tool_calls: [call('call_9')] },
                    { role: 'assistant', content: 'Done.' },
                ],
            },
            MODEL
        );
        expect(body.messages.map((turn: any) => turn.role)).toEqual(['user', 'assistant', 'user']);
        expect(body.messages[0].content.map((block: any) => block.text)).toEqual(['Result of an earlier tool call:', 'the page loaded']);
        expect(body.messages[1].content.map((block: any) => block.type)).toEqual(['text', 'tool_use', 'text']);
        expect(body.messages[2].content).toMatchObject([{ type: 'tool_result', tool_use_id: 'call_9', is_error: true }]);
    });

    it('declares the tools a history used when a side call sends none, and lets it call none', () => {
        const { body } = toClaudeRequest({ max_tokens: 100, messages: [...messages, { role: 'assistant', content: null, tool_calls: [call('c1')] }, { role: 'tool', tool_call_id: 'c1', content: 'ok' }] }, MODEL);
        expect(body.tools).toMatchObject([{ name: 'browser_click', input_schema: { type: 'object' } }]);
        expect(body.tool_choice).toEqual({ type: 'none' });
    });

    it('keeps a later instruction where it was said, and leaves thinking to the model', () => {
        const { body } = toClaudeRequest({ max_tokens: 100, reasoning_effort: 'high', stop: ['END', ' '], messages: [...messages, { role: 'system', content: 'Time is short.' }] }, MODEL);
        expect(body.system).toHaveLength(1);
        expect(body.messages).toHaveLength(1);
        expect(body.messages[0].content.map((block: any) => block.text)).toEqual(['Make the reel.', 'Time is short.']);
        expect(body.output_config).toEqual({ effort: 'high' });
        expect(body.stop_sequences).toEqual(['END']);
        expect(body).not.toHaveProperty('thinking');
    });
});
