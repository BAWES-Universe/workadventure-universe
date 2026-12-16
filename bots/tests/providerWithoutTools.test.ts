import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenAIProvider } from '../ai/providers/OpenAIProvider';
import { LMStudioProvider } from '../ai/providers/LMStudioProvider';
import type { AIProviderConfig, AIStreamChunk } from '../ai/types';

vi.mock('../ai/encryption', () => ({ decryptApiKey: () => 'fixture' }));
vi.mock('../ai/providers/inlineImages', () => ({ inlineImages: vi.fn() }));

const tool = { type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } };
const messages = [{ role: 'system', content: 'Guide' }, { role: 'user', content: 'Hello' }];
const usage = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 };
const answer = () => new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Hi' }, finish_reason: 'stop' }], usage }) + '\n\ndata: [DONE]\n\n');
const failed = (status: number, message: string) => new Response(JSON.stringify({ error: { message } }), { status });
const send = vi.fn();
const body = (index: number) => JSON.parse(send.mock.calls[index][1].body);
beforeEach(() => {
    send.mockReset().mockImplementation(answer);
    vi.stubGlobal('fetch', send);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe.each(['openai', 'lmstudio'] as const)('%s tool refusals (#1568)', type => {
    const config = (model: string): AIProviderConfig => ({
        providerId: 'desk', name: 'Desk', type, enabled: true, model,
        endpoint: type === 'openai' ? 'https://api.deepseek.com' : 'https://local.example/',
        temperature: 0.4, maxTokens: 700, supportsStreaming: true, apiKeyEncrypted: 'fixture',
    });
    const provider = () => type === 'openai' ? new OpenAIProvider() : new LMStudioProvider();
    async function stream(key: AIProviderConfig, tools = [tool]) {
        const chunks: AIStreamChunk[] = [];
        for await (const chunk of provider().generateStream('Guide', 'Hello', key, tools)) chunks.push(chunk);
        return chunks;
    }

    it('pins the original request on a working server', async () => {
        const key = config(type === 'openai' ? 'deepseek-v4-flash' : 'sample-local');
        await stream(key);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toBe(type === 'openai' ? 'https://api.deepseek.com/chat/completions' : 'https://local.example/v1/chat/completions');
        expect(send.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'application/json', ...(type === 'openai' ? { Authorization: 'Bearer fixture' } : {}) });
        expect(body(0)).toEqual({ model: key.model, messages, stream: true, stream_options: { include_usage: true },
            temperature: 0.4, max_tokens: 700, tools: [tool], tool_choice: 'auto' });
    });

    it.each([
        [400, 'sample does not support tools'],
        [404, 'No endpoints found that support tool use. See the routing guide.'],
        [422, 'Tool calling is not supported by this model.'],
    ] as const)('retries only without the tool fields and remembers this model (%s)', async (status, message) => {
        const key = config('plain-' + status);
        send.mockResolvedValueOnce(failed(status, message));
        const first = await stream(key);
        expect(first.map(c => c.content).join('')).toBe('Hi');
        expect(first[first.length - 1]?.metadata).toMatchObject({ error: false, promptTokens: 7, completionTokens: 3, tokensUsed: 10 });
        expect(send).toHaveBeenCalledTimes(2);
        expect(body(0).tools).toEqual([tool]);
        const plain = body(0);
        delete plain.tools;
        delete plain.tool_choice;
        expect(body(1)).toEqual(plain);
        await stream(key);
        expect(send).toHaveBeenCalledTimes(3);
        expect(body(2)).toEqual(plain);
        await stream({ ...key, model: 'other' });
        await stream({ ...key, endpoint: 'https://other.example' });
        await stream({ ...key, providerId: 'other-key' });
        for (const i of [3, 4, 5]) expect(body(i).tools).toEqual([tool]);
    });

    it('works on non-streaming requests and composes with stream_options refusals', async () => {
        const key = { ...config('one-shot'), endpoint: 'https://once.example' };
        send.mockResolvedValueOnce(failed(400, 'does not support tools'))
            .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: 'Hi' } }], usage })));
        expect(await provider().generate('Guide', 'Hello', key, [tool])).toMatchObject({ content: 'Hi', error: false, tokensUsed: 10 });
        expect(body(1)).not.toHaveProperty('tools');
        send.mockResolvedValueOnce(failed(400, 'unsupported stream_options'));
        await stream(key);
        expect(body(2)).not.toHaveProperty('tools');
        expect(body(3)).not.toHaveProperty('stream_options');
        expect(body(3)).not.toHaveProperty('tools');
    });

    it.each([
        [400, 'invalid tools[0].function.parameters schema'], [400, 'model does not support tools with streaming'],
        [400, 'tool_choice is not supported'], [400, 'function tools with reasoning_effort are not supported'],
        [401, 'does not support tools'], [403, 'does not support tools'], [404, 'model not found'],
        [429, 'does not support tools'], [503, 'does not support tools'],
    ] as const)('does not downgrade after %s %s', async (status, message) => {
        const key = config('not-a-tool-refusal');
        send.mockResolvedValueOnce(failed(status, message));
        expect((await stream(key)).at(-1)?.metadata).toMatchObject({ error: true, errorStatus: status });
        expect(send).toHaveBeenCalledTimes(1);
        await stream(key);
        expect(body(1).tools).toEqual([tool]);
    });

    it('does not pass a tool call through from a retry that offered none', async () => {
        const unexpected = { tool_calls: [{ id: 't', function: { name: 'lookup', arguments: '{}' } }] };
        send.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'sample does not support tools' }), { status: 400 }))
            .mockResolvedValueOnce(new Response('data: ' + JSON.stringify({ choices: [{ delta: unexpected }] }) + '\n\ndata: [DONE]\n\n'));
        expect((await stream(config('unsolicited'))).some(c => c.toolCalls)).toBe(false);
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('never retries a plain request or hides the failed second call', async () => {
        const key = config('failed-retry');
        send.mockResolvedValueOnce(failed(400, 'does not support tools'));
        await stream(key, []);
        expect(send).toHaveBeenCalledTimes(1);
        send.mockResolvedValueOnce(failed(400, 'does not support tools')).mockResolvedValueOnce(failed(401, 'key rejected'));
        expect((await stream(key)).at(-1)?.metadata).toMatchObject({ error: true, errorStatus: 401 });
        expect(send).toHaveBeenCalledTimes(3);
    });
});
