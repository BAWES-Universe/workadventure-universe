import type { AIStreamChunk, AIUsageDetail, ToolCall } from '../types';
import { refusalReason } from '../replyProblem';
import { tooLongOf } from '../replySteps';
import { endedWhole } from '../replyEnding';

// Inputs and outputs of the Responses wire adapter. AIService still sees its ordinary stream and ReplySteps.
type Wire = Record<string, any>;
const REPLAY = 'responses-output:';

export function requiresResponses(status: number, words: string): boolean {
    return (status === 400 || status === 422) &&
        /function tools with reasoning_effort are not supported [^\n]*\/chat\/completions\.\s+to use function tools, use \/v1\/responses\b/i.test(words);
}

/**
 * Carry the model's ordered output with this round alone, through ReplyStep.reasoning. Never cache it by model,
 * conversation or call id. Omit argument copies: StepRoom can shorten them and the current step always wins.
 */
function replayOf(output: Wire[]): string {
    const items = output.filter(item => ['reasoning', 'message', 'function_call'].includes(item.type));
    return REPLAY + JSON.stringify(items.map(item => item.type === 'function_call' ? { ...item, arguments: undefined } : item));
}

function inputOf(message: Wire): Wire[] {
    if (message.role === 'tool') {
        return [{ type: 'function_call_output', call_id: message.tool_call_id, output: message.content }];
    }
    if (message.role === 'assistant' && message.tool_calls) {
        const calls = new Map<string, Wire>(message.tool_calls.map((call: Wire) => [call.id, {
            type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments,
        }]));
        const items: Wire[] = [];
        if (message.reasoning_content?.startsWith(REPLAY)) {
            const previous: Wire[] = JSON.parse(message.reasoning_content.slice(REPLAY.length));
            for (const item of previous) {
                if (item.type === 'reasoning' || (item.type === 'message' && item.role === 'assistant')) items.push(item);
                if (item.type === 'function_call' && calls.has(item.call_id)) {
                    items.push({ ...item, ...calls.get(item.call_id) });
                    calls.delete(item.call_id);
                }
            }
        } else if (message.content) {
            items.push({ role: 'assistant', content: message.content });
        }
        return [...items, ...calls.values()];
    }
    const content = Array.isArray(message.content) ? message.content.map(part => part.type === 'image_url'
        ? { type: 'input_image', image_url: part.image_url.url, detail: part.image_url.detail ?? 'auto' }
        : { type: 'input_text', text: part.text }) : message.content;
    return [{ role: message.role, content }];
}

export function responsesBody(chat: Wire, settings?: Wire): Wire {
    const effort = chat.reasoning_effort ?? settings?.reasoning_effort ?? settings?.reasoning?.effort;
    return {
        model: chat.model,
        input: chat.messages.flatMap(inputOf),
        stream: chat.stream,
        store: false,
        include: ['reasoning.encrypted_content'],
        max_output_tokens: chat.max_completion_tokens ?? chat.max_tokens,
        prompt_cache_key: chat.prompt_cache_key,
        ...(typeof effort === 'string' && effort ? { reasoning: { effort } } : {}),
        // Chat defaults to non-strict. Keep optional fields optional when flattening the tool definitions.
        tools: chat.tools?.map((tool: Wire) => ({ type: 'function', ...tool.function, strict: tool.function.strict ?? false })),
        tool_choice: chat.tool_choice,
    };
}

function textOf(output: Wire[]): string {
    return output.filter(item => item.type === 'message').flatMap(item => item.content ?? [])
        .map(part => part.type === 'output_text' ? part.text : part.type === 'refusal' ? part.refusal : '').join('');
}

// The same totals and subsets for both stream and one-shot requests. No usage on text or tool deltas.
function chatUsage(usage: Wire = {}) {
    const input = usage.input_tokens ?? 0;
    const output = usage.output_tokens ?? 0;
    // Reasoning is part of output, even if it consumed the entire reply. Keep a reported zero distinct
    // from an absent count. Prefer the Responses detail to a compatible server's flat figure.
    const reasoning = usage.output_tokens_details?.reasoning_tokens ?? usage.reasoning_tokens;
    return {
        prompt_tokens: input,
        completion_tokens: output,
        total_tokens: input + output,
        prompt_tokens_details: usage.input_tokens_details,
        completion_tokens_details: Number.isSafeInteger(reasoning) && reasoning >= 0
            ? { reasoning_tokens: Math.min(reasoning, output) } : undefined,
        cost: usage.cost,
    };
}

function finishReason(response: Wire, output: Wire[]): string {
    if (response.status === 'incomplete') {
        if (response.incomplete_details?.reason === 'max_output_tokens') return 'length';
        if (response.incomplete_details?.reason === 'content_filter') return 'content_filter';
        return 'error';
    }
    if (response.status !== 'completed' || response.error) return 'error';
    return output.some(item => item.type === 'function_call') ? 'tool_calls' : 'stop';
}

export function asChatResponse(response: Wire, tools: Wire[] | undefined) {
    const output = response.output ?? [];
    let reason = finishReason(response, output);
    if (reason === 'tool_calls' && !callsOf(output, tools)) reason = 'error';
    return {
        model: response.model,
        choices: [{ message: { content: reason === 'error' ? '' : textOf(output) }, finish_reason: reason }],
        usage: chatUsage(response.usage ?? {}),
    };
}

/** Only complete calls from a successful terminal event can run. A fragment, truncated response or failed
 * stream must never reach the tool accumulator. The item id (fc_...) is different from the call id. */
function callsOf(output: Wire[], tools: Wire[] | undefined): ToolCall[] | undefined {
    const calls: ToolCall[] = [];
    const ids = new Set<string>();
    for (const item of output) {
        if (item.type !== 'function_call') continue;
        if ((item.status !== undefined && item.status !== 'completed') || typeof item.call_id !== 'string' || !item.call_id.trim() ||
            ids.has(item.call_id) || !tools?.some(tool => tool.function.name === item.name) || typeof item.arguments !== 'string') return;
        try {
            const args = JSON.parse(item.arguments);
            if (!args || typeof args !== 'object' || Array.isArray(args)) return;
        } catch {
            return;
        }
        ids.add(item.call_id);
        calls.push({ id: item.call_id, name: item.name, arguments: item.arguments });
    }
    return calls;
}

async function* events(reader: ReadableStreamDefaultReader<Uint8Array>, onBytes: () => void): AsyncGenerator<Wire> {
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
        const { done, value } = await reader.read();
        if (!done) onBytes();
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split('\n');
        buffer = done ? '' : lines.pop()!;
        for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') return;
            if (!data) continue;
            let event: Wire;
            try {
                event = JSON.parse(data);
            } catch {
                // A JSON parser error can quote stream data, including part of a tool's arguments.
                throw new Error('Invalid Responses event');
            }
            yield event;
        }
        if (done) return;
    }
}

// An SSE error arrives over HTTP 200. Give known failures the same classification as the equivalent HTTP error.
function responseFailure(error: Wire) {
    const status = error.code === 'insufficient_quota' ? 402 : error.code === 'rate_limit_exceeded' ? 429
        : error.code === 'invalid_api_key' ? 401 : undefined;
    const { code, message, type, param } = error;
    return { errorStatus: status, ...tooLongOf(message), refusal: refusalReason(JSON.stringify({ error: { code, message, type, param } })) };
}

export async function* responsesStream(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    onBytes: () => void,
    start: number,
    tools: Wire[] | undefined,
    readDetail: (usage: Wire) => AIUsageDetail
): AsyncGenerator<AIStreamChunk> {
    const items = new Map<number, Wire>();
    const started = new Map<number, Wire>();
    const streamed = new Set<number>();
    // A complete call can arrive in three places. An earlier valid item must never hide broken final
    // arguments (or vice versa). Wait for the terminal event even on conflict so usage is still recorded.
    let conflict = false;
    // The same call has the same type, call id, name and (when both say it) item id wherever it appears.
    const sameCall = (a: Wire, b: Wire): boolean =>
        a.type === b.type && a.call_id === b.call_id && a.name === b.name && !(a.id && b.id && a.id !== b.id);
    const isCall = (item: Wire | undefined): item is Wire => item?.type === 'function_call';
    function record(index: number, item: Wire): void {
        const prior = items.get(index);
        // Some terminal summaries omit the encrypted value already supplied by output_item.done.
        if (prior?.type === 'reasoning' && prior.encrypted_content && item.type === 'reasoning' && !item.encrypted_content) return;
        const pending = started.get(index);
        // What is stored (a finished item and one only announced) and what arrives must all name one call. Check both before either is replaced or dropped:
        // done(A), added(B), completed(A) must not end with B silently deleted.
        if ((isCall(prior) || isCall(pending)) && prior && pending && !sameCall(prior, pending)) conflict = true;
        for (const call of [prior, pending]) {
            if (call && (isCall(call) || isCall(item)) && !sameCall(call, item)) conflict = true;
        }
        if (prior && (isCall(prior) || isCall(item)) && (prior.arguments !== item.arguments || (prior.status !== undefined && prior.status !== 'completed'))) {
            conflict = true;
        }
        items.set(index, item);
        started.delete(index);
    }
    for await (const event of events(reader, onBytes)) {
        const index = event.output_index ?? 0;
        switch (event.type) {
            case 'response.output_text.delta':
            case 'response.refusal.delta':
                if (event.delta) {
                    streamed.add(index);
                    yield { content: event.delta, done: false };
                }
                break;
            case 'response.output_item.added':
                // The chat shows that the model is thinking, never what it thinks (#2346)
                if (event.item?.type === 'reasoning') yield { content: '', done: false, thinking: true };
                if (isCall(event.item)) {
                    // A second announcement of another call at the same place is a conflict. Keep what is stored: nothing is replaced.
                    if ([items.get(index), started.get(index)].some(earlier => earlier && !sameCall(earlier, event.item))) conflict = true;
                    else started.set(index, event.item);
                }
                break;
            case 'response.function_call_arguments.done': {
                // The done event carries the complete arguments. Never concatenate deltas a second time.
                const call = started.get(index);
                if (!call || call.id !== event.item_id) conflict = true;
                else record(index, { ...call, arguments: event.arguments, status: 'completed' });
                break;
            }
            case 'response.output_item.done':
                // In particular, the encrypted value on output_item.added can still be partial.
                record(index, event.item);
                break;
            case 'error':
            case 'response.failed':
            case 'response.incomplete':
            case 'response.completed': {
                const response = event.response ?? {};
                const status = event.type === 'response.completed' ? response.status ?? 'completed'
                    : event.type === 'response.incomplete' ? 'incomplete' : 'failed';
                for (const [i, item] of (response.output ?? []).entries()) record(i, item);
                if (response.output?.length && items.size !== response.output.length) conflict = true;
                const ordered = [...items].sort(([a], [b]) => a - b);
                const output = ordered.map(([, item]) => item);
                let reason = finishReason({ ...response, status }, output);
                const calls = reason === 'tool_calls' ? callsOf(output, tools) : [];
                if (!calls || (status === 'completed' && (conflict || started.size))) reason = 'error';
                if (reason !== 'error') {
                    for (const [i, item] of ordered) {
                        const text = !streamed.has(i) && textOf([item]);
                        if (text) yield { content: text, done: false };
                    }
                    if (calls?.length) yield { content: '', done: false, toolCalls: calls };
                }
                const usage = chatUsage(response.usage ?? {});
                const problem = response.error ?? event.error ?? event;
                const failure = reason === 'error' ? responseFailure(problem) : {};
                yield {
                    content: '', done: true,
                    ...(reason === 'tool_calls' ? { reasoning: replayOf(output) } : {}),
                    metadata: {
                        tokensUsed: usage.total_tokens, promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens,
                        ...readDetail(usage), latency: Date.now() - start, finishReason: reason, error: reason === 'error', truncated: reason === 'length', whole: endedWhole(reason),
                        ...failure,
                    },
                };
                return;
            }
        }
    }
    throw new Error('Responses stream closed before a terminal event');
}
