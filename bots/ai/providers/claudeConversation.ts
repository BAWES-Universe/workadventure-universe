/**
 * A conversation kept in the chat shape (ai/hands: what was said, the calls made and what each gave back) as Claude's
 * messages: calls are `tool_use` blocks, their results `tool_result` blocks at the start of the next user turn, and
 * pictures image blocks. Turns of one role are one message, as Claude wants them. No thinking is sent back: the
 * conversation can outlive the model that wrote it, and adaptive thinking takes earlier turns without any.
 */
type Block = Record<string, unknown>;
export interface ClaudeMessage {
    role: 'user' | 'assistant';
    content: Block[];
}

const DATA_URL = /^data:([^;,]+);base64,(.*)$/s;

function contentBlocks(content: unknown): Block[] {
    // Claude refuses a text block of white space only
    if (typeof content === 'string') return content.trim() ? [{ type: 'text', text: content }] : [];
    if (!Array.isArray(content)) return [];
    return content.flatMap((part: any): Block[] => {
        if (part?.type === 'text') return part.text?.trim() ? [{ type: 'text', text: part.text }] : [];
        const url: string | undefined = part?.type === 'image_url' ? part.image_url?.url : undefined;
        if (!url) return [];
        const data = DATA_URL.exec(url);
        return [{ type: 'image', source: data ? { type: 'base64', media_type: data[1], data: data[2] } : { type: 'url', url } }];
    });
}

/** Claude takes only these characters in a call's id. */
const safeId = (id: unknown): string =>
    String(id ?? '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 64) || 'call';

function inputOf(args: unknown): Record<string, unknown> {
    try {
        const parsed = JSON.parse(typeof args === 'string' && args ? args : '{}');
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

export function claudeMessages(conversation: readonly Record<string, unknown>[], safeName: (name: string) => string): ClaudeMessage[] {
    const messages: ClaudeMessage[] = [];
    const add = (role: ClaudeMessage['role'], blocks: Block[]) => {
        if (blocks.length === 0) return;
        const last = messages.at(-1);
        if (last?.role === role) last.content.push(...blocks);
        else messages.push({ role, content: blocks });
    };
    for (const turn of conversation) {
        if (turn.role === 'tool') {
            add('user', [{ type: 'tool_result', tool_use_id: safeId(turn.tool_call_id), content: String(turn.content ?? '') }]);
        } else if (turn.role === 'assistant') {
            const calls = (turn.tool_calls as { id: string; function: { name: string; arguments: string } }[] | undefined) ?? [];
            add('assistant', [
                ...contentBlocks(turn.content),
                ...calls.map((call) => ({
                    type: 'tool_use',
                    id: safeId(call.id),
                    name: safeName(call.function.name),
                    input: inputOf(call.function.arguments),
                })),
            ]);
        } else add('user', contentBlocks(turn.content));
    }
    // Claude's first message is the person's side
    if (messages[0]?.role === 'assistant') messages.unshift({ role: 'user', content: [{ type: 'text', text: '(from the system) The conversation so far:' }] });
    return messages;
}
