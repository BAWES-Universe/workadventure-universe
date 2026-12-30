/** The kept conversation as each provider takes it. Where each call of the loop is counted is in books.test.ts. */
import { describe, expect, it } from 'vitest';
import { claudeMessages } from '../../ai/providers/claudeConversation';
import { messagesAfterSystem } from '../../ai/replySteps';

const conversation = [
    { role: 'user', content: 'build it' },
    {
        role: 'assistant',
        content: null,
        reasoning_content: 'thinking',
        tool_calls: [
            { id: 'call.1', type: 'function', function: { name: 'run', arguments: '{"command":"ls"}' } },
            { id: 'call.2', type: 'function', function: { name: 'look', arguments: 'not json' } },
        ],
    },
    { role: 'tool', tool_call_id: 'call.1', content: 'a.txt' },
    { role: 'tool', tool_call_id: 'call.2', content: 'seen' },
    {
        role: 'user',
        content: [
            { type: 'text', text: 'the picture' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
        ],
    },
    { role: 'assistant', content: 'Built.' },
];

describe('a kept conversation', () => {
    it('is Claude’s calls and results, with the results first in the person’s turn after them', () => {
        const messages = claudeMessages(conversation, (name) => name);
        expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
        expect(messages[1].content).toEqual([
            { type: 'tool_use', id: 'call_1', name: 'run', input: { command: 'ls' } },
            { type: 'tool_use', id: 'call_2', name: 'look', input: {} },
        ]);
        expect(messages[2].content.map((b) => b.type)).toEqual(['tool_result', 'tool_result', 'text', 'image']);
        expect(messages[2].content[0]).toMatchObject({ tool_use_id: 'call_1', content: 'a.txt' });
        expect(messages[2].content[3]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } });
    });

    it('starts with the person’s side, as Claude wants', () => {
        expect(claudeMessages([{ role: 'assistant', content: 'Hello.' }], (n) => n).map((m) => m.role)).toEqual(['user', 'assistant']);
    });

    it('leaves out a turn of line breaks only beside a call, which Claude would refuse', () => {
        const [, reply] = claudeMessages(
            [
                { role: 'user', content: 'go' },
                { role: 'assistant', content: '\n\n', tool_calls: [{ id: 'a', type: 'function', function: { name: 'run', arguments: '{}' } }] },
            ],
            (n) => n,
        );
        expect(reply.content.map((block: any) => block.type)).toEqual(['tool_use']);
    });

    it('takes the place of the message and the steps, with the reasoning only where it is wanted', () => {
        const steps = { steps: [], conversation };
        expect(messagesAfterSystem('ignored', steps, { reasoning: true })).toBe(conversation);
        expect(JSON.stringify(messagesAfterSystem('ignored', steps))).not.toContain('reasoning_content');
        expect(messagesAfterSystem('hi', undefined)).toEqual([{ role: 'user', content: 'hi' }]);
    });
});
