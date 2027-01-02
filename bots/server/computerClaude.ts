/**
 * Claude for a Brick's computer. The computer's agent speaks the OpenAI chat format to the relay (ComputerModelRelay) and Claude
 * speaks its Messages format, so this turns one call into the other and the answer back, as a `Response` the relay reads exactly
 * as it reads any other provider's: the same error reading, usage, time limit, cut detection and settlement.
 *
 * What is kept from call to call is nothing: the whole conversation arrives each time. Claude's thinking has no place in the
 * OpenAI format, so it is not sent back (leaving every thinking block out is accepted by the API). The repeated part of a job's
 * conversation is cached (`cache_control`), so a long job reads it back at a tenth of the price.
 */
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type { AIProviderConfig } from '../ai/types';
import {
    CACHE_CONTROL,
    claudeHeaders,
    claudeToolNames,
    claudeTools,
    EFFORT_MODEL,
    FIXED_TEMPERATURE_MODEL,
    MAX_DROPPED_TOOLS,
    promptTokensOf,
    STREAM_ERROR_STATUS,
    withoutRefusedTool,
    type ClaudeUsage,
} from '../ai/providers/AnthropicProvider';
import { statedOutputCeiling } from '../ai/providers/OpenAIProvider';
import { readBoundedWithFlag } from './boundedBody';

type Block = Record<string, any>;
interface Turn {
    role: 'user' | 'assistant';
    content: Block[];
}

const isRecord = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);

const textBlock = (text: string): Block => ({ type: 'text', text });

const safeId = (id: unknown): string => String(id ?? '').replace(/[^A-Za-z0-9_-]/g, '_') || 'call';

const DATA_URL = /^data:([a-z]+\/[a-z0-9.+-]+);base64,/i;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** One part of an OpenAI message as a Claude block. Null for an empty text (Claude refuses one). */
function partBlock(part: unknown): Block | null {
    if (!isRecord(part)) return null;
    if (part.type === 'text' || part.type === 'input_text') return typeof part.text === 'string' && part.text.trim() ? textBlock(part.text) : null;
    const link = part.type === 'image_url' ? (isRecord(part.image_url) ? part.image_url.url : part.image_url) : part.type === 'file' ? part.file?.file_data : undefined;
    if (typeof link === 'string') {
        const head = DATA_URL.exec(link);
        if (head) {
            const media = head[1].toLowerCase().replace('image/jpg', 'image/jpeg');
            const data = link.slice(head[0].length);
            if (IMAGE_TYPES.has(media)) return { type: 'image', source: { type: 'base64', media_type: media, data } };
            if (media === 'application/pdf') return { type: 'document', source: { type: 'base64', media_type: media, data } };
        } else if (/^https:\/\//i.test(link)) return { type: 'image', source: { type: 'url', url: link } };
    }
    return textBlock('[An attachment in a form this AI cannot read was here.]');
}

function contentBlocks(content: unknown): Block[] {
    if (typeof content === 'string') return content.trim() ? [textBlock(content)] : [];
    if (!Array.isArray(content)) return [];
    return content.map(partBlock).filter((block): block is Block => block !== null);
}

function argumentsOf(raw: unknown): Record<string, unknown> {
    if (isRecord(raw)) return raw;
    try {
        const parsed = JSON.parse(String(raw || '{}')) as unknown;
        return isRecord(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

/**
 * Claude wants turns that alternate, every tool call answered in the very next turn (results first), and no result without its
 * call. A long job's history can have been trimmed or interrupted, so what does not fit is made to fit, never refused: a call
 * with no result gets one that says so, and a result with no call is kept as ordinary text.
 */
function paired(turns: Turn[]): Turn[] {
    const merged: Turn[] = [];
    for (const turn of turns) {
        if (!turn.content.length) continue;
        const last = merged[merged.length - 1];
        if (last && last.role === turn.role) last.content.push(...turn.content);
        else merged.push({ role: turn.role, content: [...turn.content] });
    }
    const asText = (result: Block): Block[] => [
        textBlock('Result of an earlier tool call:'),
        ...(typeof result.content === 'string' ? [textBlock(result.content)] : (result.content as Block[])),
    ];
    const out: Turn[] = [];
    let open: string[] = [];
    const answer = (content: Block[]): Block[] => {
        const results: Block[] = [];
        const rest: Block[] = [];
        for (const block of content) {
            const at = block.type === 'tool_result' ? open.indexOf(block.tool_use_id) : -1;
            if (at >= 0) {
                open.splice(at, 1);
                results.push(block);
            } else if (block.type === 'tool_result') rest.push(...asText(block));
            else rest.push(block);
        }
        for (const id of open) results.push({ type: 'tool_result', tool_use_id: id, content: 'No result was kept for this call.', is_error: true });
        open = [];
        return [...results, ...rest];
    };
    for (const turn of merged) {
        if (turn.role === 'user') out.push({ role: 'user', content: answer(turn.content) });
        else {
            if (open.length) out.push({ role: 'user', content: answer([]) });
            out.push(turn);
            open = turn.content.filter((block) => block.type === 'tool_use').map((block) => block.id as string);
        }
    }
    if (open.length) out.push({ role: 'user', content: answer([]) });
    // A conversation starts and ends with the person's side (Claude's newer models take no unfinished answer of their own to continue)
    if (out[0]?.role === 'assistant') out.unshift({ role: 'user', content: [textBlock('Continue.')] });
    if (!out.length || out[out.length - 1].role === 'assistant') out.push({ role: 'user', content: [textBlock('Continue.')] });
    return out;
}

function conversation(messages: unknown[], names: Map<string, string>): { system: Block[]; turns: Turn[] } {
    const system: Block[] = [];
    const turns: Turn[] = [];
    for (const message of messages) {
        if (!isRecord(message)) continue;
        if (message.role === 'system' || message.role === 'developer') {
            // What comes first is the instructions; a later one stays where it was said, so what is before it stays cached
            if (!turns.length) system.push(...contentBlocks(message.content));
            else turns.push({ role: 'user', content: contentBlocks(message.content) });
        } else if (message.role === 'assistant') {
            const content = contentBlocks(message.content).filter((block) => block.type === 'text');
            for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
                if (!isRecord(call) || !isRecord(call.function)) continue;
                const name = String(call.function.name ?? '');
                content.push({ type: 'tool_use', id: safeId(call.id), name: names.get(name) ?? (name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'tool'), input: argumentsOf(call.function.arguments) });
            }
            turns.push({ role: 'assistant', content });
        } else if (message.role === 'tool') {
            const blocks = contentBlocks(message.content);
            const plain = typeof message.content === 'string' ? message.content : null;
            turns.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: safeId(message.tool_call_id), content: plain?.trim() ? plain : blocks.length ? blocks : '(no output)' }] });
        } else turns.push({ role: 'user', content: contentBlocks(message.content) });
    }
    return { system, turns: paired(turns) };
}

/** The end of the tools, of the instructions and of the conversation so far are marked, so the next call of the job reads them from the cache. */
function markCache(body: Block): void {
    const marked = (block: Block): Block => ({ ...block, cache_control: CACHE_CONTROL });
    for (const list of [body.tools, body.system, body.messages[body.messages.length - 1]?.content] as Array<Block[] | undefined>) {
        if (list?.length) list[list.length - 1] = marked(list[list.length - 1]);
    }
}

/** The relay's OpenAI-shaped request as a Claude Messages request. Exported for its tests. */
export function toClaudeRequest(payload: Block, model: string): { body: Block; originalNames: Map<string, string> } {
    const tools = Array.isArray(payload.tools) ? payload.tools : [];
    const names = claudeToolNames(tools);
    const { system, turns } = conversation(Array.isArray(payload.messages) ? payload.messages : [], names);
    const body: Block = {
        model,
        // The relay's own cap (the room held is for no more than this)
        max_tokens: payload.max_completion_tokens ?? payload.max_tokens,
        messages: turns,
        stream: payload.stream === true,
    };
    if (system.length) body.system = system;
    const converted = tools.length ? claudeTools(tools) : [];
    if (converted.length) {
        body.tools = converted;
        // Claude's newer models refuse a forced tool, so anything but "none" is left to the model
        body.tool_choice = { type: payload.tool_choice === 'none' ? 'none' : 'auto', ...(payload.parallel_tool_calls === false && payload.tool_choice !== 'none' ? { disable_parallel_tool_use: true } : {}) };
    } else {
        // Claude refuses a history with tool calls when no tool is declared (a side call, such as a summary, sends none): they are
        // declared by name only, and none may be called
        const used = new Set(turns.flatMap((turn) => turn.content.filter((block) => block.type === 'tool_use').map((block) => block.name as string)));
        if (used.size) {
            body.tools = [...used].map((name) => ({ name, description: 'Used earlier in this conversation.', input_schema: { type: 'object', properties: {} } }));
            body.tool_choice = { type: 'none' };
        }
    }
    if (!FIXED_TEMPERATURE_MODEL.test(model) && typeof payload.temperature === 'number') body.temperature = Math.min(1, Math.max(0, payload.temperature));
    const stops = (Array.isArray(payload.stop) ? payload.stop : [payload.stop]).filter((stop): stop is string => typeof stop === 'string' && stop.trim().length > 0);
    if (stops.length) body.stop_sequences = stops;
    const effort = payload.reasoning_effort ?? payload.reasoning?.effort;
    if (EFFORT_MODEL.test(model) && ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) body.output_config = { effort: effort === 'minimal' ? 'low' : effort };
    markCache(body);
    const originalNames = new Map<string, string>();
    for (const [original, safe] of names) originalNames.set(safe, original);
    return { body, originalNames };
}

const FINISH: Record<string, string> = { tool_use: 'tool_calls', max_tokens: 'length', model_context_window_exceeded: 'length', refusal: 'content_filter' };
const finishOf = (stop: unknown): string => FINISH[String(stop)] ?? 'stop';

/** Claude's counts as OpenAI's: the input includes what was written to and read from the cache, each also said apart so it is priced apart. */
function usageOf(usage: ClaudeUsage): Block | undefined {
    const prompt = promptTokensOf(usage);
    if (prompt === undefined) return undefined;
    const completion = usage.output_tokens ?? 0;
    return {
        prompt_tokens: prompt,
        completion_tokens: completion,
        total_tokens: prompt + completion,
        prompt_tokens_details: { cached_tokens: usage.cache_read_input_tokens ?? 0, cache_write_tokens: usage.cache_creation_input_tokens ?? 0 },
    };
}

function completionOf(message: Block, model: string, names: Map<string, string>): Block {
    const blocks: Block[] = Array.isArray(message.content) ? message.content : [];
    const text = blocks.filter((block) => block.type === 'text').map((block) => block.text).join('');
    const calls = blocks
        .filter((block) => block.type === 'tool_use')
        .map((block) => ({ id: block.id, type: 'function', function: { name: names.get(block.name) ?? block.name, arguments: JSON.stringify(block.input ?? {}) } }));
    const usage = usageOf(message.usage ?? {});
    return {
        id: message.id ?? `chatcmpl-${randomUUID()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: finishOf(message.stop_reason) }],
        ...(usage ? { usage } : {}),
    };
}

/** Claude's event stream as an OpenAI chunk stream. A stream that ends before Claude says it is done fails, so the relay counts it as cut. */
function chunkStream(upstream: ReadableStream<Uint8Array>, model: string, names: Map<string, string>): ReadableStream<Uint8Array> {
    const reader = upstream.getReader();
    const decoder = new StringDecoder('utf8');
    const encoder = new TextEncoder();
    const id = `chatcmpl-${randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    const usage: ClaudeUsage = {};
    // Claude's block number to the OpenAI tool call number, and whether any of its arguments has been written
    const calls = new Map<number, { at: number; written: boolean }>();
    let pending = '';
    let stopReason: unknown;
    let finished = false;
    let out = '';

    const emit = (data: Block) => {
        out += `data: ${JSON.stringify(data)}\n\n`;
    };
    const chunk = (delta: Block, finish: string | null = null) => emit({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish }] });
    const take = (next: unknown) => {
        if (!isRecord(next)) return;
        for (const key of ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'] as const) {
            if (typeof next[key] === 'number') usage[key] = next[key];
        }
    };
    const handle = (event: Block) => {
        switch (event.type) {
            case 'message_start':
                take(event.message?.usage);
                chunk({ role: 'assistant', content: '' });
                break;
            case 'content_block_start': {
                const block = event.content_block;
                if (block?.type === 'tool_use') {
                    const at = calls.size;
                    calls.set(event.index, { at, written: false });
                    chunk({ tool_calls: [{ index: at, id: block.id, type: 'function', function: { name: names.get(block.name) ?? block.name, arguments: '' } }] });
                } else if (block?.type === 'text' && block.text) chunk({ content: block.text });
                break;
            }
            case 'content_block_delta': {
                const delta = event.delta;
                if (delta?.type === 'text_delta' && delta.text) chunk({ content: delta.text });
                else if (delta?.type === 'input_json_delta' && delta.partial_json) {
                    const call = calls.get(event.index);
                    if (call) {
                        call.written = true;
                        chunk({ tool_calls: [{ index: call.at, function: { arguments: delta.partial_json } }] });
                    }
                }
                break;
            }
            case 'content_block_stop': {
                const call = calls.get(event.index);
                if (call && !call.written) chunk({ tool_calls: [{ index: call.at, function: { arguments: '{}' } }] });
                break;
            }
            case 'message_delta':
                if (event.delta?.stop_reason) stopReason = event.delta.stop_reason;
                take(event.usage);
                break;
            case 'message_stop': {
                chunk({}, finishOf(stopReason));
                const counted = usageOf(usage);
                if (counted) emit({ id, object: 'chat.completion.chunk', created, model, choices: [], usage: counted });
                out += 'data: [DONE]\n\n';
                finished = true;
                break;
            }
            case 'error':
                emit({ error: { type: event.error?.type, message: event.error?.message ?? '', code: STREAM_ERROR_STATUS[event.error?.type] ?? 500 } });
                finished = true;
                break;
            case 'ping':
                // A comment line: it keeps the connection to the computer alive while Claude thinks
                out += ': ping\n\n';
                break;
            default:
                break;
        }
    };

    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            while (!out && !finished) {
                const { done, value } = await reader.read();
                pending += done ? `${decoder.end()}\n` : decoder.write(Buffer.from(value));
                const lines = pending.split('\n');
                pending = lines.pop() ?? '';
                for (const line of lines) {
                    if (finished || !line.startsWith('data:')) continue;
                    try {
                        handle(JSON.parse(line.slice(5).trim()) as Block);
                    } catch {
                        /* a line that is not JSON says nothing of use */
                    }
                }
                if (done && !finished) {
                    if (out) controller.enqueue(encoder.encode(out));
                    out = '';
                    controller.error(new Error('Claude’s stream ended before it finished'));
                    return;
                }
            }
            if (out) controller.enqueue(encoder.encode(out));
            out = '';
            if (finished) {
                controller.close();
                void reader.cancel().catch(() => undefined);
            }
        },
        cancel(reason) {
            return reader.cancel(reason).catch(() => undefined);
        },
    });
}

/** Claude says a key that is out of credit, or at its own limit, with a plain 400: read as 402, so it is the key's refusal and not the job's. */
const OUT_OF_CREDIT = /credit balance is too low|reached your (specified )?(api )?usage limits/i;

/** Claude names a model it does not have only as "model: <name>": said in words, so it is read as a missing model (and the computer can say it). */
function sayModelMissing(text: string): string {
    try {
        const data = JSON.parse(text) as Block;
        const name = data.error?.type === 'not_found_error' ? /^model: (\S+)$/.exec(String(data.error.message))?.[1] : undefined;
        if (name) return JSON.stringify({ ...data, error: { ...data.error, message: `The model ${name} does not exist.` } });
    } catch {
        /* not JSON: as it came */
    }
    return text;
}

export interface ClaudeChatCall {
    fetch: typeof fetch;
    url: string;
    key: string;
    payload: Record<string, unknown>;
    config: AIProviderConfig;
    signal: AbortSignal;
    maxErrorBytes: number;
    maxReplyBytes: number;
}

/** One call of the computer's agent, made to Claude; the answer comes back in the OpenAI shape the relay reads. */
export async function claudeChat(call: ClaudeChatCall): Promise<Response> {
    const translated = toClaudeRequest(call.payload, call.config.model);
    let body = translated.body;
    let droppedTools = 0;
    for (let attempt = 0; ; ) {
        const response = await call.fetch(call.url, { method: 'POST', headers: claudeHeaders(call.key), body: JSON.stringify(body), signal: call.signal });
        if (response.ok) {
            if (body.stream) {
                if (!response.body) return response;
                return new Response(chunkStream(response.body, call.config.model, translated.originalNames), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
            }
            const { text, tooLong } = await readBoundedWithFlag(response, call.maxReplyBytes);
            let message: unknown;
            try {
                message = tooLong ? null : (JSON.parse(text) as unknown);
            } catch {
                message = null;
            }
            // Unreadable stays unreadable, for the relay to say so
            const answer = isRecord(message) ? JSON.stringify(completionOf(message, call.config.model, translated.originalNames)) : 'unreadable';
            return new Response(answer, { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        // One byte past the relay's bound, so it can still tell an answer that was cut
        const { text } = await readBoundedWithFlag(response, call.maxErrorBytes + 1).catch(() => ({ text: '' }));
        if (response.status === 400) {
            // A setting this model does not take, or more room than it gives: asked again without it, as a reply is
            if (attempt < 3) {
                const retry: Block = { ...body };
                const ceiling = statedOutputCeiling(400, text, retry.max_tokens);
                if (ceiling) retry.max_tokens = ceiling.tokens;
                if ('temperature' in retry && /temperature/i.test(text)) delete retry.temperature;
                if ('output_config' in retry && /output_config|effort/i.test(text)) delete retry.output_config;
                if (JSON.stringify(retry) !== JSON.stringify(body)) {
                    body = retry;
                    attempt++;
                    continue;
                }
            }
            const without = droppedTools < MAX_DROPPED_TOOLS ? withoutRefusedTool(body, text) : undefined;
            if (without) {
                console.warn('[ComputerRelay] Claude refused one tool: asking again without it');
                body = without.body;
                droppedTools++;
                continue;
            }
        }
        const status = response.status === 400 && OUT_OF_CREDIT.test(text) ? 402 : response.status;
        return new Response(status === 404 ? sayModelMissing(text) : text, { status, headers: { 'Content-Type': 'application/json' } });
    }
}
