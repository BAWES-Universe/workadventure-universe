import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AIProviderConfig } from '../ai/types';
import { OpenAIProvider } from '../ai/providers/OpenAIProvider';
import { openRouterSystem } from '../ai/providers/openRouterPrompt';

vi.mock('../ai/encryption', () => ({ decryptApiKey: () => 'fixture' }));
vi.mock('@sentry/node', () => ({
    startSpan: (_options: unknown, f: (span: unknown) => unknown) => f({ setAttribute: vi.fn(), setStatus: vi.fn() }),
}));

const fixed = 'Fixed instructions. '.repeat(260);
const room = '\nRoom description';
const variable = '\nCurrent conversation 🧱';
const prompt = fixed + room + variable;
const config: AIProviderConfig = {
    providerId: 'fixture', name: 'Router', type: 'openai', enabled: true,
    endpoint: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4.6',
    apiKeyEncrypted: 'test', temperature: 0.5, maxTokens: 200, supportsStreaming: true,
    promptCacheEnds: [fixed.length, fixed.length + room.length],
};
const prefix = { type: 'text', text: fixed, cache_control: { type: 'ephemeral' } };
const blocks = [prefix, { type: 'text', text: room + variable }];
afterEach(() => vi.unstubAllGlobals());

describe('OpenRouter explicit system prefix', () => {
    it.each([
        'anthropic/claude-sonnet-4.6', 'anthropic/claude-opus-5.6', 'anthropic/claude-3.5-haiku',
        'qwen/qwen3-max', 'qwen/qwen-plus', 'qwen/qwen3.6-plus', 'qwen/qwen3-coder-plus',
        'qwen/qwen3-coder-flash', 'deepseek/deepseek-v3.2',
    ])('marks only the reusable prefix for %s', (model) => {
        const system = model === 'anthropic/claude-3.5-haiku' ? fixed + prompt : prompt;
        const offset = system.length - room.length - variable.length;
        const result = openRouterSystem(system, { ...config, model, promptCacheEnds: [offset, offset + room.length] });
        expect(result).toEqual([{ ...prefix, text: system.slice(0, offset) }, blocks[1]]);
    });

    it.each([
        'openai/gpt-5.6', 'google/gemini-2.5-pro', 'deepseek/deepseek-v4-flash', 'moonshotai/kimi-k2',
        'anthropic/claude-future', 'anthropic/claude-sonnet-4.6:free', 'qwen/qwen3.5-plus-02-15',
        'qwen/qwen3.5-flash-02-23', 'qwen/qwen3-32b', 'openrouter/auto', 'unknown',
    ])('keeps the original string for %s', (model) => {
        expect(openRouterSystem(prompt, { ...config, model })).toBe(prompt);
    });

    it.each(['https://api.openai.com/v1', 'https://openrouter.ai.example/api/v1', 'https://openrouter.ai/other',
        'http://openrouter.ai/api/v1', 'https://api.deepseek.com/v1', ''])('leaves endpoint %s unchanged', (endpoint) => {
        expect(openRouterSystem(prompt, { ...config, endpoint })).toBe(prompt);
    });

    it('keeps a custom address, missing boundaries, a short prefix and broken offsets as plain strings', () => {
        expect(openRouterSystem(prompt, { ...config, ownKey: { addressTyped: true } })).toBe(prompt);
        for (const promptCacheEnds of [undefined, [], [7], [-1], [0], [5000.5], [NaN], [5000, 4940], [prompt.length + 1], [prompt.length - 1]]) {
            expect(openRouterSystem(prompt, { ...config, promptCacheEnds })).toBe(prompt);
        }
        expect(openRouterSystem(prompt, { ...config, model: 'anthropic/claude-opus-4.6' })).toBe(prompt);
    });

    it('accepts a final slash, uses a longer stable boundary if necessary and never appends an empty block', () => {
        expect(openRouterSystem(fixed, { ...config, endpoint: config.endpoint + '/', promptCacheEnds: [15, fixed.length] })).toEqual([prefix]);
    });

    it.each([true, false])('preserves user images, tools and usage (stream=%s)', async (stream) => {
        const requests: any[] = [];
        const usage = { prompt_tokens: 1700, completion_tokens: 7, total_tokens: 1707,
            prompt_tokens_details: { cached_tokens: 1100, cache_write_tokens: 300 } };
        vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
            requests.push(JSON.parse(String(init.body)));
            const data = { choices: [{ message: { content: 'ok' }, delta: { content: 'ok' }, finish_reason: 'stop' }], usage };
            return new Response(stream ? 'data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n' : JSON.stringify(data));
        }));
        const tools = [{ type: 'function', function: { name: 'example', parameters: { type: 'object', properties: {} } } }];
        const images = ['https://images.example/test.png'];
        const provider = new OpenAIProvider();
        const send = async (options: AIProviderConfig) => {
            if (!stream) return (await provider.generate(prompt, 'question', options, tools, undefined, images)).usage;
            let usage;
            for await (const chunk of provider.generateStream(prompt, 'question', options, tools, undefined, images)) {
                if (chunk.metadata) usage = chunk.metadata;
            }
            return usage;
        };
        const options = { ...config, supportsVision: true };
        const result = await send(options);
        await send({ ...options, promptCacheEnds: undefined });
        expect(requests).toHaveLength(2);
        expect(result).toMatchObject({ promptTokens: 1700, completionTokens: 7, cachedPromptTokens: 1100, cacheWriteTokens: 300 });
        expect(requests[0].messages[0].content).toEqual(blocks);
        expect(requests[0].messages[1].content[1].image_url.url).toBe(images[0]);
        expect(requests[0].tools[0].function.name).toBe('example');
        requests[0].messages[0].content = prompt;
        expect(requests[0]).toEqual(requests[1]);
        const unsupported = { ...options, model: 'openrouter/auto' };
        await send(unsupported);
        await send({ ...unsupported, promptCacheEnds: undefined });
        expect(requests[2]).toEqual(requests[3]);
    });
});
