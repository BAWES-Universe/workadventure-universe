import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AIProviderConfig, AIStreamChunk } from '../ai/types';
import { priceMetadata, UsageLedger } from '../ai/pricing/ledger';
import { StepRoom, stepOf, type ReplySteps } from '../ai/replySteps';
import { failReasonOf } from '../ai/keyRefusal';
import { keyRefusedContent, BOT_STATUS_KEY } from '../matrix/BotStatusNotes';
import { LMStudioProvider } from '../ai/providers/LMStudioProvider';
import { OpenAIProvider } from '../ai/providers/OpenAIProvider';

vi.mock('../ai/ownComputerFetch', () => ({ ownComputerFetch: (...args: unknown[]) => send(...args) }));
vi.mock('../ai/encryption', () => ({ decryptApiKey: () => 'fixture' }));
const send = vi.fn();
beforeEach(() => {
    send.mockReset();
    vi.stubGlobal('fetch', send);
});
afterEach(() => { vi.unstubAllGlobals(); });

const root = 'https://api.openai.com/v1';
const tools = [{ type: 'function', function: { name: 'lookup', description: 'Look up a place', parameters: { type: 'object', properties: { area: { type: 'string' } } } } }];
const config = (model: string): AIProviderConfig => ({
    providerId: 'sample-key', name: 'Sample', endpoint: root, model, type: 'openai', enabled: true, ownKey: { addressTyped: false },
    apiKeyEncrypted: 'sealed', supportsStreaming: true, temperature: 0.3, maxTokens: 555, settings: { reasoning_effort: 'low' },
});
const body = (i: number) => JSON.parse(send.mock.calls[i][1].body);
const urls = () => send.mock.calls.map(([url]) => url);
const refuse = (status: number, message: string, extra = {}) => new Response(JSON.stringify({ error: { message, ...extra } }), { status });
const redirect = (status = 400) => refuse(status, "Function tools with reasoning_effort are not supported for sample in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.");
const usage = { input_tokens: 18, output_tokens: 11, total_tokens: 29, input_tokens_details: { cached_tokens: 7 }, output_tokens_details: { reasoning_tokens: 4 } };
const expected = { promptTokens: 18, completionTokens: 11, cachedPromptTokens: 7, reasoningTokens: 4 };
const completed = (output: unknown[] = []) => ({ type: 'response.completed', response: { status: 'completed', output, usage } });
const message = (text: string) => ({ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] });
const done = (output_index: number, item: unknown) => ({ type: 'response.output_item.done', output_index, item });
const delta = (text: string) => ({ type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: text });
function stream(...events: { type: string; [key: string]: unknown }[]) {
    const bytes = new TextEncoder().encode(events.map(e => 'event: ' + e.type + '\r\ndata: ' + JSON.stringify(e) + '\r\n\r\n').join(''));
    return new Response(new ReadableStream({
        start(controller) {
            // Split fields, JSON and multi-byte characters at transport boundaries.
            for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
            controller.close();
        },
    }));
}
const chat = () => new Response('data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
async function run(key: AIProviderConfig, opts: { steps?: ReplySteps; plain?: boolean; images?: string[]; signal?: AbortSignal } = {}) {
    const chunks: AIStreamChunk[] = [];
    for await (const c of new OpenAIProvider().generateStream('Guide', 'Where?', key, opts.plain ? undefined : tools, opts.signal, opts.images, opts.steps)) chunks.push(c);
    expect(chunks.filter(c => c.done)).toHaveLength(1);
    return { chunks, text: chunks.map(c => c.content).join(''), calls: chunks.flatMap(c => c.toolCalls ?? []), last: chunks[chunks.length - 1] };
}

describe('stateless Responses for Brick tools (#1568)', () => {
    it('learns the specific refusal and replays ordered reasoning, commentary and parallel calls before their results', async () => {
        const key = { ...config('sample-round'), __promptCacheKey: 'brick-sample', supportsVision: true };
        const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' };
        const second = { ...reasoning, id: 'rs_2', encrypted_content: 'next-opaque' };
        const note = { ...message('Checking.'), id: 'msg_1', phase: 'commentary' };
        const a = { type: 'function_call', id: 'fc_1', call_id: 'call_a', name: 'lookup', arguments: '{"area":"park"}', status: 'completed' };
        const b = { ...a, id: 'fc_2', call_id: 'call_b', arguments: '{}' };
        const output = [reasoning, note, a, second, b];
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(
            { type: 'response.created' },
            { type: 'response.output_item.added', output_index: 0, item: { ...reasoning, encrypted_content: 'unfinished' } },
            done(0, reasoning), { ...delta('Checking.'), output_index: 1 }, done(1, note),
            { type: 'response.output_item.added', output_index: 2, item: { ...a, arguments: '' } },
            { type: 'response.function_call_arguments.delta', output_index: 2, item_id: 'fc_1', delta: '{"area":' },
            { type: 'response.function_call_arguments.delta', output_index: 2, item_id: 'fc_1', delta: '"park"}' },
            { type: 'response.function_call_arguments.done', output_index: 2, item_id: 'fc_1', arguments: a.arguments },
            done(2, a), done(3, second), done(4, b), completed([{ ...reasoning, encrypted_content: undefined }, note, a, second, b])
        )).mockResolvedValueOnce(stream(delta('أهلاً'), delta('!'), completed([message('أهلاً!')])));
        const result = await run(key, { images: ['https://sample.example/park.jpg'] });
        expect(urls()).toEqual([root + '/chat/completions', root + '/responses']);
        expect(body(1)).toEqual({
            model: key.model, stream: true, store: false, include: ['reasoning.encrypted_content'], prompt_cache_key: 'brick-sample',
            reasoning: { effort: 'low' }, max_output_tokens: 555, tools: [{ type: 'function', ...tools[0].function, strict: false }], tool_choice: 'auto',
            input: [{ role: 'system', content: 'Guide' }, { role: 'user', content: [
                { type: 'input_text', text: 'Where?' }, { type: 'input_image', image_url: 'https://sample.example/park.jpg', detail: 'auto' },
            ] }],
        });
        expect(result.text).toBe('Checking.');
        expect(result.calls).toEqual([{ id: 'call_a', name: 'lookup', arguments: a.arguments }, { id: 'call_b', name: 'lookup', arguments: '{}' }]);
        expect(result.last.metadata).toMatchObject({ ...expected, error: false, finishReason: 'tool_calls', tokensUsed: 29 });
        const step = stepOf(1, result.text, result.calls, [
            { id: 'call_b', name: 'lookup', text: 'South' }, { id: 'call_a', name: 'lookup', text: 'North' },
        ], result.last.reasoning);
        const final = await run(key, { steps: { steps: [step], after: 'Finish' } });
        expect(urls()[2]).toBe(root + '/responses');
        expect(body(2).input.slice(2)).toEqual([...output,
            { type: 'function_call_output', call_id: 'call_a', output: 'North' },
            { type: 'function_call_output', call_id: 'call_b', output: 'South' },
            { role: 'user', content: 'Finish' },
        ]);
        expect(body(2).store).toBe(false);
        expect(body(2).previous_response_id).toBeUndefined();
        expect(final.text).toBe('أهلاً!');
        expect(final.chunks.map(c => c.content)).toEqual(['أهلاً', '!', '']);
        expect(final.chunks.filter(c => c.metadata)).toHaveLength(1);
        expect(final.last.metadata).toMatchObject({ ...expected, error: false, finishReason: 'stop', tokensUsed: 29 });
    });

    it('prices two calls exactly as Chat would and never counts cached or reasoning tokens twice', async () => {
        const key = config('gpt-5-mini');
        const same = new Response('data: ' + JSON.stringify({ choices: [], usage: {
            prompt_tokens: 18, completion_tokens: 11, prompt_tokens_details: { cached_tokens: 7 }, completion_tokens_details: { reasoning_tokens: 4 },
        } }) + '\n\ndata: [DONE]\n\n');
        send.mockResolvedValueOnce(same).mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(completed([message('Hi')])));
        const chat = await run(key);
        const responses = await run(key);
        const at = new Date('2026-12-16T00:00:00Z');
        const ledger = new UsageLedger();
        for (const result of [chat, responses]) ledger.add(priceMetadata(key, result.last.metadata, at));
        expect(priceMetadata(key, responses.last.metadata, at)).toEqual(priceMetadata(key, chat.last.metadata, at));
        expect(ledger.summary()?.basis).toBe('priced');
        expect(ledger.summary()?.micros).toBeGreaterThan(0);
        expect(ledger.summary()?.usage).toEqual({ inputTokens: 22, cachedTokens: 14, cacheWriteTokens: 0, outputTokens: 14, reasoningTokens: 8 });
    });

    it.each([
        { name: 'absent', detail: {}, count: undefined },
        { name: 'explicit zero', detail: { output_tokens_details: { reasoning_tokens: 0 }, reasoning_tokens: 9 }, count: 0 },
        { name: 'compatible flat count', detail: { reasoning_tokens: 6 }, count: 6 },
        { name: 'negative', detail: { output_tokens_details: { reasoning_tokens: -1 } }, count: undefined },
        { name: 'over total', detail: { output_tokens_details: { reasoning_tokens: 12 } }, count: 11 },
    ])('keeps reasoning within output on both paths ($name)', async ({ name, detail, count }) => {
        const key = config('usage-' + name);
        const response = { status: 'completed', output: [message('Hi')], usage: { input_tokens: 18, output_tokens: 11, ...detail } };
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream({ type: 'response.completed', response }))
            .mockResolvedValueOnce(new Response(JSON.stringify(response)));
        const live = await run(key);
        const once = await new OpenAIProvider().generate('Guide', 'Where?', key, tools);
        for (const meta of [live.last.metadata, once.usage]) {
            expect(meta).toMatchObject({ promptTokens: 18, completionTokens: 11 });
            expect(meta?.reasoningTokens).toBe(count);
            if (count === undefined) expect(meta).not.toHaveProperty('reasoningTokens');
            expect(meta).not.toHaveProperty('cachedPromptTokens');
        }
        expect(live.last.metadata?.tokensUsed).toBe(29);
        expect(once.tokensUsed).toBe(29);
    });

    it('counts a truncated response that spent the entire output on reasoning exactly once', async () => {
        const key = config('reasoning-only');
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream({
            type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' },
                usage: { ...usage, output_tokens_details: { reasoning_tokens: 11 } } },
        }));
        const result = await run(key);
        expect(result.text).toBe('');
        expect(result.chunks).toHaveLength(1);
        expect(result.last.metadata).toMatchObject({ ...expected, reasoningTokens: 11, tokensUsed: 29, truncated: true });
        expect(priceMetadata(key, result.last.metadata, new Date()).usage).toMatchObject({ reasoningTokens: 11, outputTokens: 0 });
    });

    it('keeps tool history on Responses for a final round with no new tools and uses the current shortened arguments', async () => {
        const key = config('shortened');
        const call = { type: 'function_call', call_id: 'c', name: 'lookup', arguments: '{"area":"park"}' };
        const reasoning = { type: 'reasoning', id: 'rs', summary: [], encrypted_content: 'sealed' };
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(done(1, call), done(0, reasoning), completed()))
            .mockResolvedValueOnce(stream(completed([message('Hi')])));
        const answer = await run(key);
        // Keep only one copy of the arguments. The step can shorten them before the next call.
        expect(answer.last.reasoning).not.toContain('park');
        const step = stepOf(1, '', answer.calls, [{ id: 'c', name: 'lookup', text: 'North' }], answer.last.reasoning);
        step.calls[0].arguments = '{}';
        await run(key, { plain: true, steps: { steps: [step] } });
        expect(urls()[2]).toBe(root + '/responses');
        expect(body(2)).not.toHaveProperty('tools');
        expect(body(2).input.slice(2)).toEqual([reasoning, { ...call, arguments: '{}' }, { type: 'function_call_output', call_id: 'c', output: 'North' }]);
    });

    it('counts encrypted replay against room for tool results and keeps the reasoning intact', async () => {
        const key = config('replay-room');
        const reasoning = { type: 'reasoning', id: 'rs', summary: [], encrypted_content: 'sealed'.repeat(200) };
        const call = { type: 'function_call', call_id: 'c', name: 'lookup', arguments: '{}' };
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(completed([reasoning, call])))
            .mockResolvedValueOnce(stream(completed([message('Hi')])));
        const answer = await run(key);
        const result = { id: 'c', name: 'lookup', text: 'north'.repeat(200) };
        const room = new StepRoom(result.text.length + call.name.length + call.arguments.length);
        room.add(stepOf(1, '', answer.calls, [result], answer.last.reasoning));
        const kept = room.steps[0];
        expect(kept.results[0].content.length).toBeLessThan(result.text.length);
        expect(kept.reasoning).toBe(answer.last.reasoning);
        expect(room.size()).toBeGreaterThan(result.text.length + call.name.length + call.arguments.length);
        await run(key, { steps: { steps: room.steps } });
        expect(body(2).input.slice(2)).toEqual([reasoning, call,
            { type: 'function_call_output', call_id: 'c', output: kept.results[0].content }]);
    });

    it('keeps the original hosted chat request and isolates the learned route from other models, keys, hosts and plain messages', async () => {
        const key = config('isolated');
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(completed([message('Hi')]))).mockImplementation(chat);
        expect((await run(key)).text).toBe('Hi');
        expect(body(0)).toEqual({ model: key.model, stream: true, temperature: 0.3, max_tokens: 555, stream_options: { include_usage: true },
            tools, tool_choice: 'auto', messages: [{ role: 'system', content: 'Guide' }, { role: 'user', content: 'Where?' }] });
        await run(key, { plain: true });
        await run({ ...key, model: 'another' });
        await run({ ...key, providerId: 'different' });
        await run({ ...key, endpoint: 'https://proxy.example/v1' });
        expect(urls().slice(2)).toEqual([root + '/chat/completions', root + '/chat/completions', root + '/chat/completions', 'https://proxy.example/v1/chat/completions']);
        expect(body(2)).not.toHaveProperty('tools');
    });

    it('preserves model defaults, usage and zero cache on one-shot requests', async () => {
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(new Response(JSON.stringify({
            status: 'completed', output: [message('Hello')], usage: { ...usage, input_tokens_details: { cached_tokens: 0 } },
        })));
        const answer = await new OpenAIProvider().generate('Guide', 'Where?', { ...config('once'), settings: {} }, tools);
        expect(answer).toMatchObject({ error: false, content: 'Hello', tokensUsed: 29, usage: { ...expected, cachedPromptTokens: 0 } });
        expect(body(1)).toMatchObject({ store: false, stream: false });
        expect(body(1)).not.toHaveProperty('reasoning');
    });

    it('composes with learned token, temperature and stream option refusals without spending the redirect on them', async () => {
        const key = { ...config('combined'), endpoint: root + '/' };
        send.mockResolvedValueOnce(refuse(400, 'use max_completion_tokens', { code: 'unsupported_parameter', param: 'max_tokens' }))
            .mockResolvedValueOnce(refuse(400, 'temperature is unsupported'))
            .mockResolvedValueOnce(refuse(400, 'stream_options unsupported'))
            .mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(completed([message('Hi')])));
        expect((await run(key)).text).toBe('Hi');
        expect(body(1).max_completion_tokens).toBe(555);
        expect(body(2)).not.toHaveProperty('temperature');
        expect(body(3)).not.toHaveProperty('stream_options');
        expect(urls()[4]).toBe(root + '/responses');
        expect(body(4).max_output_tokens).toBe(555);
    });

    it('never applies a Chat temperature retry to a Responses error or remembers it for Chat', async () => {
        const key = config('responses-temperature');
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(refuse(400, 'temperature is unsupported'))
            .mockResolvedValueOnce(chat());
        const result = await run(key);
        expect(urls()).toEqual([root + '/chat/completions', root + '/responses']);
        expect(body(0).temperature).toBe(key.temperature);
        expect(body(1)).not.toHaveProperty('temperature');
        expect(result.last.metadata).toMatchObject({ error: true, errorStatus: 400 });
        // A separate, unrelated Chat request must still send the configured temperature.
        await run(key, { plain: true });
        expect(urls()[2]).toBe(root + '/chat/completions');
        expect(body(2).temperature).toBe(key.temperature);
    });

    it('never treats an unrelated refusal or a failed redirect as a reason to retry without tools', async () => {
        const key = config('refusal');
        send.mockResolvedValueOnce(refuse(400, 'Invalid function tools: check schema or /v1/responses'))
            .mockResolvedValueOnce(redirect()).mockResolvedValueOnce(refuse(429, 'insufficient_quota'));
        expect((await run(key)).last.metadata).toMatchObject({ error: true, errorStatus: 400 });
        expect((await run(key)).last.metadata).toMatchObject({ error: true, errorStatus: 402 });
        expect(urls()).toEqual([root + '/chat/completions', root + '/chat/completions', root + '/responses']);
    });

    it.each([
        { provider: new OpenAIProvider(), type: 'openai', status: 404, message: 'No endpoints found that support tool use.' },
        { provider: new OpenAIProvider(), type: 'openai', status: 400, message: 'This model does not support function calling.' },
        { provider: new LMStudioProvider(), type: 'lmstudio', status: 400, message: 'registry.example/private-model does not support tools' },
        { provider: new LMStudioProvider(), type: 'lmstudio', status: 422, message: 'Tool use is not supported by this model.' },
    ])('asks the owner to switch on $type $status and never retries without tools', async ({ provider, type, status, message }) => {
        send.mockResolvedValueOnce(refuse(status, message));
        const key = { ...config('old-pick'), type, endpoint: 'https://sample.example' } as AIProviderConfig;
        const chunks: AIStreamChunk[] = [];
        for await (const chunk of provider.generateStream('Guide', 'Where?', key, tools)) chunks.push(chunk);
        expect(send).toHaveBeenCalledTimes(1);
        expect(body(0).tools).toEqual(tools);
        expect(chunks).toHaveLength(1);
        expect(chunks[0]).toMatchObject({ done: true, content: '', metadata: { error: true, errorStatus: status } });
        const meta = chunks[0].metadata!;
        const reason = failReasonOf(meta.errorStatus, meta.refusal);
        expect(reason).toBe('model_no_tools');
        const card = keyRefusedContent({ kind: 'reply', reason: reason!, model: 'old-pick', provider: 'Sample' });
        const words = "This model can't use tools. Pick another model.";
        expect(card[BOT_STATUS_KEY]).toMatchObject({ state: 'trouble', text: words });
        expect(card.body).toBe(`Couldn't answer. ${words}`);
        expect(JSON.stringify(card)).not.toContain(message);
    });

    it('recognizes an explicit refusal within the Responses stream without a plain retry', async () => {
        const error = { code: 'invalid_request_error', message: 'This model does not support tools.' };
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream({ type: 'response.failed', response: { error } }));
        const result = await run(config('stream-refusal'));
        const meta = result.last.metadata!;
        expect(meta.error).toBe(true);
        expect(failReasonOf(meta.errorStatus, meta.refusal)).toBe('model_no_tools');
        expect(urls()).toEqual([root + '/chat/completions', root + '/responses']);
        expect(body(0).tools).toEqual(tools);
        expect(body(1).tools[0].name).toEqual('lookup');
        expect(result.text).toBe('');
    });

    it('uses the final arguments event only once if the stream omits the output snapshot', async () => {
        const item = { type: 'function_call', id: 'fc', call_id: 'call', name: 'lookup', status: 'in_progress', arguments: '' };
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(
            { type: 'response.output_item.added', item, output_index: 0 },
            { type: 'response.function_call_arguments.delta', item_id: 'fc', output_index: 0, delta: '{' },
            { type: 'response.function_call_arguments.done', item_id: 'fc', output_index: 0, arguments: '{}' },
            completed()
        ));
        expect((await run(config('final-args'))).calls).toEqual([{ id: 'call', name: 'lookup', arguments: '{}' }]);
    });

    it('replaces nonempty initial arguments with the complete done value after split deltas', async () => {
        const item = { type: 'function_call', id: 'fc', call_id: 'call', name: 'lookup', status: 'in_progress', arguments: '{"area":' };
        const part = { type: 'response.function_call_arguments.delta', item_id: 'fc', output_index: 0 };
        const args = '{"area":"park"}';
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(
            { type: 'response.output_item.added', item, output_index: 0 },
            { ...part, delta: '"pa' }, { ...part, delta: 'rk"}' },
            { type: 'response.function_call_arguments.done', item_id: 'fc', output_index: 0, arguments: args },
            // No later output snapshot can hide accidental concatenation.
            completed()
        ));
        const result = await run(config('prefilled-args'));
        expect(result.calls).toEqual([{ id: 'call', name: 'lookup', arguments: args }]);
        expect(result.last.metadata).toMatchObject({ error: false, finishReason: 'tool_calls' });
    });

    it.each(['invalid', 'unoffered', 'duplicate'])('does not hand a bad batch to the executor (%s)', async kind => {
        const a = { type: 'function_call', call_id: 'a', name: 'lookup', arguments: '{}' };
        const b = { ...a, call_id: kind === 'duplicate' ? 'a' : 'b', name: kind === 'unoffered' ? 'other' : 'lookup', arguments: kind === 'invalid' ? '{' : '{}' };
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(completed([a, b])));
        const result = await run(config(kind));
        expect(result.calls).toEqual([]);
        expect(result.last.metadata).toMatchObject({ error: true, ...expected });
    });

    it.each(['{"area":', '[{}]', 'null', '"string"', '1', 'false', '', undefined])('rejects non-object or broken arguments (%s)', async args => {
        const key = config('malformed-' + args);
        const item = { type: 'function_call', id: 'fc', call_id: 'a', name: 'lookup', arguments: args };
        const response = completed([message('Do not run'), item]);
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(response))
            .mockResolvedValueOnce(new Response(JSON.stringify(response.response)));
        const result = await run(key);
        expect(result.calls).toEqual([]);
        expect(result.last.reasoning).toBeUndefined();
        expect(result.last.metadata).toMatchObject({ error: true, finishReason: 'error', ...expected });
        const once = await new OpenAIProvider().generate('Guide', 'Where?', key, tools);
        expect(once).toMatchObject({ error: true, content: '', usage: expected });
    });

    it.each(['arguments', 'item', 'terminal', 'wrong-id', 'unfinished'])('fails the whole batch on a bad final snapshot (%s)', async kind => {
        const a = { type: 'function_call', id: 'fc1', call_id: 'a', name: 'lookup', arguments: '{}' };
        const b = { ...a, id: 'fc2', call_id: 'b' };
        const broken = { ...b, arguments: '{"area":' };
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(
            done(0, a),
            { type: 'response.output_item.added', output_index: 1, item: { ...b, arguments: '', status: 'in_progress' } },
            { type: 'response.function_call_arguments.done', output_index: 1, item_id: kind === 'wrong-id' ? 'fc1' : 'fc2',
                arguments: kind === 'arguments' ? broken.arguments : b.arguments },
            done(1, kind === 'item' ? broken : b),
            completed([a, kind === 'terminal' ? broken : kind === 'unfinished' ? { ...b, status: 'in_progress' } : b])
        ));
        const result = await run(config('bad-' + kind));
        expect(result.calls).toEqual([]);
        expect(result.last.reasoning).toBeUndefined();
        expect(result.last.metadata).toMatchObject({ error: true, finishReason: 'error', ...expected });
    });

    it('accepts a completed-only call with its call id and no earlier item or argument events', async () => {
        const call = { type: 'function_call', id: 'fc', call_id: 'c', name: 'lookup', arguments: '{"area":"north"}' };
        send.mockResolvedValueOnce(redirect(422)).mockResolvedValueOnce(stream(completed([call])));
        const result = await run(config('only-terminal'));
        expect(urls()).toEqual([root + '/chat/completions', root + '/responses']);
        expect(result.calls).toEqual([{ id: 'c', name: 'lookup', arguments: call.arguments }]);
        expect(result.last.metadata?.finishReason).toBe('tool_calls');
    });

    it.each(['typed', 'plain', 'outage', 'repeat', 'host'])('does not follow an ineligible redirect (%s)', async kind => {
        // 'host': a hosted provider that speaks the Chat format but is not OpenAI is never sent a derived /responses address
        const base = kind === 'host' ? 'https://compatible.example/v1' : root;
        const key = { ...config('guard-' + kind), endpoint: base, ownKey: { addressTyped: kind === 'typed' } };
        send.mockResolvedValueOnce(redirect(kind === 'outage' ? 503 : 400)).mockResolvedValueOnce(redirect());
        const result = await run(key, { plain: kind === 'plain' });
        expect(result.last.metadata?.error).toBe(true);
        expect(urls()).toEqual(kind === 'repeat' ? [root + '/chat/completions', root + '/responses'] : [base + '/chat/completions']);
        if (kind === 'repeat') expect(body(1).tools[0].name).toBe('lookup');
    });

    it.each(['https://eu.api.openai.com/v1', 'https://api.openai.com.evil.example/v1', 'https://openai.com/v1', 'https://notapi.openai.com/v1'])(
        'follows the redirect only on api.openai.com itself, never on %s', async base => {
            const key = { ...config('exact-host-' + base.length), endpoint: base };
            send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(redirect());
            const result = await run(key);
            expect(result.last.metadata?.error).toBe(true);
            expect(urls()).toEqual([base + '/chat/completions']);
        }
    );

    it.each(['blank', 'unfinished'])('rejects an incomplete call alongside a good one (%s)', async kind => {
        const a = { type: 'function_call', id: 'fc1', call_id: 'a', name: 'lookup', arguments: '{}' };
        const item = { ...a, id: 'fc2', call_id: kind === 'blank' ? '   ' : 'b' };
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(done(0, a),
            { type: kind === 'blank' ? 'response.output_item.done' : 'response.output_item.added', output_index: 1, item },
            completed()
        ));
        const result = await run(config('partial-' + kind));
        expect(result.last.metadata).toMatchObject({ ...expected, error: true, finishReason: 'error' });
        expect(result.calls).toEqual([]);
    });

    it('preserves an explicit strict schema and nested reasoning effort on the new path', async () => {
        const key = { ...config('explicit'), settings: { reasoning: { effort: 'high' } } };
        const tool = { ...tools[0], function: { ...tools[0].function, strict: true } };
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(new Response(JSON.stringify(completed([message('Hi')]).response)));
        const result = await new OpenAIProvider().generate('Guide', 'Where?', key, [tool]);
        expect(result.content).toBe('Hi');
        expect(body(1).tools).toEqual([{ type: 'function', ...tool.function }]);
        expect(body(1).reasoning).toEqual({ effort: 'high' });
    });

    it('reports cancellation without treating it as a provider failure', async () => {
        const controller = new AbortController();
        send.mockResolvedValueOnce(redirect()).mockImplementationOnce((_url, init) => {
            controller.abort();
            init.signal.throwIfAborted();
        });
        const result = await run(config('cancel'), { signal: controller.signal });
        expect(result.last.metadata).toMatchObject({ error: false, cancelled: true });
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('preserves a quota failure inside a successful HTTP stream without exposing its message', async () => {
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream({ type: 'error', code: 'insufficient_quota', message: 'private text' }));
        const answer = await run(config('quota'));
        expect(answer.last.metadata).toMatchObject({ error: true, errorStatus: 402 });
        expect(JSON.stringify(answer)).not.toContain('private text');
    });

    it('keeps the attempt timeout armed while an error body is read, so a body that never ends is cut off', async () => {
        send.mockImplementationOnce((_url: string, init: RequestInit) => new Response(new ReadableStream({
            start(controller) {
                init.signal!.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
            },
        }), { status: 500 }));
        const answer = await run({ ...config('stalled-error-body'), settings: { timeout: 40 } }, { plain: true });
        expect(answer.last.metadata).toMatchObject({ error: true });
        expect(send).toHaveBeenCalledTimes(1);
    }, 3000);

    it('rejects a call identity that changes between the stored entries before either is replaced', async () => {
        const a = { type: 'function_call', id: 'fc_a', call_id: 'call_a', name: 'lookup', arguments: '{}', status: 'completed' };
        const b = { ...a, id: 'fc_b', call_id: 'call_b' };
        const added = (item: unknown) => ({ type: 'response.output_item.added', output_index: 0, item });
        // done(A), added(B), completed(A): B must not vanish silently when completed(A) replaces A
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(done(0, a), added(b), completed([a])));
        const first = await run(config('conflict-done-added'));
        expect(first.calls).toEqual([]);
        expect(first.last.metadata).toMatchObject({ error: true, finishReason: 'error', ...expected });
        // added(A), added(B) at one place: the second announcement replaces nothing
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(added({ ...a, status: 'in_progress', arguments: '' }), added(b), done(0, a), completed([a])));
        const second = await run(config('conflict-added-added'));
        expect(second.calls).toEqual([]);
        expect(second.last.metadata).toMatchObject({ error: true, finishReason: 'error' });
    });

    it.each([
        ['only the call name', { name: 'other_tool' }],
        ['only the item id', { id: 'fc_other' }],
        ['only the call id', { call_id: 'call_other' }],
    ])('rejects a batch whose announced call differs from the finished one in %s', async (_what, change) => {
        const a = { type: 'function_call', id: 'fc_a', call_id: 'call_a', name: 'lookup', arguments: '{}', status: 'completed' };
        const added = { type: 'response.output_item.added', output_index: 0, item: { ...a, ...change, status: 'in_progress', arguments: '' } };
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(done(0, a), added, completed([a])));
        const result = await run(config('identity-' + Object.keys(change)[0]));
        expect(result.calls).toEqual([]);
        expect(result.last.metadata).toMatchObject({ error: true, finishReason: 'error' });
    });

    it('lets a batch with one consistent identity through, announced again or not', async () => {
        const a = { type: 'function_call', id: 'fc_a', call_id: 'call_a', name: 'lookup', arguments: '{}', status: 'completed' };
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(
            done(0, a), { type: 'response.output_item.added', output_index: 0, item: a }, completed([a])
        ));
        expect((await run(config('again-announced'))).calls).toEqual([{ id: 'call_a', name: 'lookup', arguments: '{}' }]);
    });

    it.each(['response.failed', 'error', 'eof', 'response.incomplete'])('does not dispatch a call on %s', async type => {
        const call = { type: 'function_call', call_id: 'call', name: 'lookup', arguments: '{}' };
        const event = { type, response: { usage, incomplete_details: { reason: 'max_output_tokens' } } };
        send.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(stream(done(0, call), ...(type === 'eof' ? [] : [event])));
        const answer = await run(config(type));
        expect(urls()[1]).toBe(root + '/responses');
        expect(answer.calls).toEqual([]);
        if (type === 'response.incomplete') {
            expect(answer.last.metadata).toMatchObject({ ...expected, error: false, truncated: true, finishReason: 'length' });
        } else {
            expect(answer.last.metadata?.error).toBe(true);
            if (type === 'response.failed') expect(answer.last.metadata).toMatchObject(expected);
        }
    });
});
