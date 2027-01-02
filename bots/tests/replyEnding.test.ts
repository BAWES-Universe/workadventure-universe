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
    it.each(['{"content":"<div', '{"content":"a"', '{"content":"<style>a{b:c}', '{"media":[{"file":"m1"}', '{"content":"a\\'])('%s needed closing', (raw) => {
        expect(neededClosing(raw)).toBe(true);
    });

    it.each(['{"content":"a"}', '{"content":"a{[\\"b"}', '{"content":"two\nlines"}', '{"content":"a",}', '```json\n{"content":"a"}\n```', '', undefined, { content: 'a' }])(
        '%s is whole',
        (raw) => {
            expect(neededClosing(raw)).toBe(false);
        }
    );
});

describe('arguments with single-quoted text, which the repair reads too', () => {
    it.each(["{'content':'Use {'}", "{'name':'notes','list':['[', 'b']}", "{\"content\":\"it's {\"}"])('%s is whole', (raw) => {
        expect(neededClosing(raw)).toBe(false);
    });

    it.each(["{'content':'<div", "{'content':'a'", "{'content':'a}"])('%s needed closing', (raw) => {
        expect(neededClosing(raw)).toBe(true);
    });

    it('takes a quote left unescaped inside a text as part of it, not as its end', () => {
        expect(neededClosing('{"content":"Use a 6" ruler."}')).toBe(false);
        expect(neededClosing('{"content":"Use a 6" ruler.')).toBe(true);
        // A comma missed between two of them is still read to the right end
        expect(neededClosing('{"a":"x" "b":"y"}')).toBe(false);
    });

    it('reads a great many comments never closed without searching the rest again for each', () => {
        const raw = `{"a":1, ${'/*x'.repeat(200_000)}`;
        const started = Date.now();
        expect(neededClosing(raw)).toBe(true);
        expect(Date.now() - started).toBeLessThan(2000);
    });

    it('reads nothing into a whole comment, whatever it holds', () => {
        expect(neededClosing('{"a": 1 /* { [ " */ }')).toBe(false);
        expect(neededClosing('{"a": 1, // {\n "b": "/* not a comment"}')).toBe(false);
        expect(neededClosing('{"a": 1} // {')).toBe(false);
        expect(neededClosing('{"a": 1 /* } */')).toBe(true);
    });
});
