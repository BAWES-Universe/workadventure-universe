/**
 * Which reply endings, and which tool arguments, are whole enough to write a file from (#2346).
 */
import { describe, expect, it } from 'vitest';
import { endedWhole, neededClosing } from '../ai/replyEnding';

describe('how a reply ended', () => {
    it.each(['stop', 'tool_calls', 'function_call', 'end_turn', 'tool_use', 'STOP'])('%s is a finish', (reason) => {
        expect(endedWhole(reason)).toBe(true);
    });

    it.each([undefined, null, '', 'length', 'error', 'content_filter', 'insufficient_system_resource', 'other'])('%s is not', (reason) => {
        expect(endedWhole(reason)).toBe(false);
    });
});

describe('arguments that stop before their end', () => {
    it.each(['{"content":"<div', '{"content":"a"', '{"content":"<style>a{b:c}', '{"media":[{"file":"m1"}', '{"content":"a\\', "{'content':'half"])('%s needed closing', (raw) => {
        expect(neededClosing(raw)).toBe(true);
    });

    it.each(['{"content":"a"}', '{"content":"a{[\\"b"}', '{"content":"two\nlines"}', '{"content":"a",}', '```json\n{"content":"a"}\n```', '', undefined, { content: 'a' }, "{'name':'notes','format':'md','content':'Use {'}"])(
        '%s is whole',
        (raw) => {
            expect(neededClosing(raw)).toBe(false);
        }
    );
});
