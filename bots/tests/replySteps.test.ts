import { describe, expect, it } from 'vitest';
import { charsToFree, contextNumbersOf, StepRoom, saysTooLong, stepMessages, stepOf, stepsAsText, tooLongOf, withStepsAsText, type ReplyStep } from '../ai/replySteps';

/**
 * A reply keeps its own steps (#1508): each round of tool calls goes back to the model as chat messages, within
 * "Room for tool results in one reply", and a model that turns them down for length gets them smaller.
 */

const step = (round: number, text: string, reasoning?: string): ReplyStep =>
    stepOf(round, `round ${round}`, [{ id: `call_${round}`, name: 'read_web_page', arguments: '{"url":"x"}' }], [{ id: `call_${round}`, name: 'read_web_page', text }], reasoning);

describe('a step', () => {
    it('pairs each call that ran with what it gave back, and gives an id to a call without one', () => {
        const made = stepOf(
            2,
            'Let me look.',
            [
                { id: '', name: 'get_bot_position', arguments: '' },
                { id: 'x', name: '', arguments: '{}' },
                { id: 'call_b', name: 'get_areas_on_map', arguments: '{}' },
            ],
            [
                { id: '', name: 'get_bot_position', text: 'get_bot_position: x: 1, y: 2' },
                { id: 'call_b', name: 'get_areas_on_map', text: 'get_areas_on_map: Library' },
            ]
        );
        expect(made.calls).toEqual([
            { id: 'call_2_0', name: 'get_bot_position', arguments: '{}' },
            { id: 'call_b', name: 'get_areas_on_map', arguments: '{}' },
        ]);
        expect(made.results.map((result) => result.id)).toEqual(['call_2_0', 'call_b']);
        expect(made).not.toHaveProperty('reasoning');
    });

    it('goes to the model as what it said and called, then each result, then how to carry on', () => {
        const steps = { steps: [step(1, 'page one', 'I should read it')], after: 'Carry on.' };
        expect(stepMessages(steps)).toEqual([
            { role: 'assistant', content: 'round 1', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_web_page', arguments: '{"url":"x"}' } }] },
            { role: 'tool', tool_call_id: 'call_1', content: 'page one' },
            { role: 'user', content: 'Carry on.' },
        ]);
        // A thinking model gets its reasoning back, only when its provider sent it
        expect(stepMessages(steps, { reasoning: true })[0]).toMatchObject({ reasoning_content: 'I should read it' });
        expect(stepMessages({ steps: [step(1, 'page one')] }, { reasoning: true })[0]).not.toHaveProperty('reasoning_content');
        expect(stepMessages(undefined)).toEqual([]);
    });

    it('gives Gemini its thought signature back, and no other endpoint a field it does not know', () => {
        const extra = { google: { thought_signature: 'sig-a' } };
        const steps = { steps: [stepOf(1, '', [{ id: 'c', name: 'read_web_page', arguments: '{}', extra }], [{ id: 'c', name: 'read_web_page', text: 'ok' }])], after: '' };
        expect((stepMessages(steps, { extra: true })[0] as any).tool_calls[0].extra_content).toEqual(extra);
        expect((stepMessages(steps)[0] as any).tool_calls[0]).not.toHaveProperty('extra_content');
    });

    it('sends back only arguments a provider takes: repaired when the stream cut them, else an empty object', () => {
        const callWith = (args: string) => stepOf(1, '', [{ id: 'c', name: 'make_artifact', arguments: args }], [{ id: 'c', name: 'make_artifact', text: 'saved' }]).calls[0]!.arguments;
        expect(callWith('{"title":"Plan","html":"<p>hi')).toBe(JSON.stringify({ title: 'Plan', html: '<p>hi' }));
        expect(callWith('{"title":"Plan"}')).toBe('{"title":"Plan"}');
        expect(callWith('not json at all')).toBe('{}');
        expect(callWith('[1, 2]')).toBe('{}');
        expect(callWith('')).toBe('{}');
    });

    it('can be read as text by a call that takes one message', () => {
        const steps = [step(1, 'page one'), step(2, 'page two')];
        expect(stepsAsText(steps)).toBe('=== Step 1 ===\npage one\n\n=== Step 2 ===\npage two');
        expect(withStepsAsText('hello', { steps, after: 'Carry on.' })).toBe('hello\n\n=== Step 1 ===\npage one\n\n=== Step 2 ===\npage two\n\nCarry on.');
        expect(withStepsAsText('hello', undefined)).toBe('hello');
    });
});

describe('a call turned down for length', () => {
    it('is told apart from other errors', () => {
        expect(saysTooLong("OpenAI API error: 400 This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens.")).toBe(true);
        expect(saysTooLong('LMStudio API error: 400 The number of tokens to keep from the initial prompt is greater than the context length.')).toBe(true);
        expect(saysTooLong('OpenAI API error: 400 {"error":{"code":"context_length_exceeded"}}')).toBe(true);
        expect(saysTooLong('OpenAI API error: 401 Invalid API key')).toBe(false);
        expect(saysTooLong('OpenAI API error: 429 Rate limit reached')).toBe(false);
    });

    it('says how far over it went when the error gives the numbers', () => {
        expect(contextNumbersOf("This model's maximum context length is 131072 tokens. However, you requested 140,000 tokens (108000 in the messages, 32000 in the completion).")).toEqual({ limit: 131072, asked: 140000 });
        expect(contextNumbersOf("maximum context length is 8192 tokens. However, your messages resulted in 9100 tokens.")).toEqual({ limit: 8192, asked: 9100 });
        expect(contextNumbersOf('Trying to keep the first 9000 tokens when context the overflows. However, the model is loaded with context length of only 8192 tokens')).toEqual({ limit: 8192, asked: 9000 });
        expect(contextNumbersOf('prompt is too long: 210000 tokens > 200000 maximum')).toEqual({ limit: 200000, asked: 210000 });
        expect(contextNumbersOf('The number of tokens to keep from the initial prompt is greater than the context length.')).toBeUndefined();
        expect(tooLongOf('401 Invalid API key')).toEqual({});
        expect(tooLongOf('prompt is too long: 210000 tokens > 200000 maximum')).toEqual({ tooLong: true, context: { limit: 200000, asked: 210000 } });
        // 10% over, at 4 characters a token, with a fifth more for the guess
        expect(charsToFree({ limit: 9000, asked: 10000 }, 40000)).toBe(4800);
        expect(charsToFree(undefined, 40000)).toBeUndefined();
    });
});

describe("a reply's room for tool results", () => {
    it('keeps every step whole while they fit', () => {
        const room = new StepRoom(100);
        room.add(step(1, 'a'.repeat(40)));
        room.add(step(2, 'b'.repeat(40)));
        expect(room.steps.map((s) => s.results[0]!.content)).toEqual(['a'.repeat(40), 'b'.repeat(40)]);
    });

    it('sets the older results aside, once, when a step would pass it, and keeps adding', () => {
        const room = new StepRoom(300);
        room.add(step(1, 'a'.repeat(200)));
        room.add(step(2, 'b'.repeat(200)));
        expect(room.steps[0]!.results[0]!.content).toBe('[read_web_page: 200 characters, set aside to make room. Call it again if you need it.]');
        expect(room.steps[1]!.results[0]!.content).toBe('b'.repeat(200));
        room.add(step(3, 'c'.repeat(200)));
        // Set aside once: the first line stays as it was
        expect(room.steps[0]!.results[0]!.content).toBe('[read_web_page: 200 characters, set aside to make room. Call it again if you need it.]');
        expect(room.steps[1]!.results[0]!.content).toContain('200 characters, set aside');
        expect(room.steps).toHaveLength(3);
    });

    it('leaves a result shorter than its set-aside line as it is, and stops when nothing gets smaller', () => {
        const room = new StepRoom(100_000);
        room.add(step(1, 'short'));
        room.add(step(2, 'tiny'));
        // Cutting these would only add a note: nothing gets smaller, so the model is not asked again
        expect(room.makeRoom()).toBe(false);
        expect(room.makeRoom(50)).toBe(false);
        expect(room.steps.map((s) => s.results[0]!.content)).toEqual(['short', 'tiny']);
    });

    it('counts the note a cut adds, so a small overage still frees what was asked in one go', () => {
        const room = new StepRoom(100_000);
        room.add(step(1, 'b'.repeat(4000)));
        const before = room.size();
        expect(room.makeRoom(50)).toBe(true);
        expect(room.size()).toBeLessThanOrEqual(before - 50);
    });

    it('for a run, keeps all the steps together within the room: a step that fits alone is cut to what the kept ones leave', () => {
        // A chat reply keeps its reading (only a single step past the room is cut); a run's rounds share the room
        const chat = new StepRoom(1000);
        const run = new StepRoom(1000, true);
        for (const room of [chat, run]) {
            // What the model said in round one cannot be set aside, so it stays and takes room
            room.add({ ...step(1, 'a'.repeat(400)), content: 'x'.repeat(500) });
            room.add(step(2, 'b'.repeat(800)));
        }
        expect(chat.steps[1]!.results[0]!.content).toBe('b'.repeat(800));
        expect(chat.size()).toBeGreaterThan(1000);
        expect(run.steps[1]!.results[0]!.content).toContain('Only the first');
        // The note a cut adds is counted too: the kept steps and the newest one, notes and all, are within the room
        expect(run.size()).toBeLessThanOrEqual(1000);
        expect(run.steps[1]!.results[0]!.content.length).toBeGreaterThan(100);
    });

    it('for a run, leaves a step that fits beside the kept ones as it is', () => {
        const room = new StepRoom(1000, true);
        room.add(step(1, 'a'.repeat(200)));
        room.add(step(2, 'b'.repeat(200)));
        expect(room.steps[1]!.results[0]!.content).toBe('b'.repeat(200));
    });

    it('for a run, keeps the total within the room across several results even when nothing is left for their text (only the notes)', () => {
        const room = new StepRoom(1000, true);
        const results = [9, 9, 9, 9, 1000].map((length, n) => ({ id: `c${n}`, name: 's', content: 'r'.repeat(length) }));
        const note = (whole: number) => `\n[Only the first 0 of ${whole.toLocaleString('en-US')} characters fit in this reply's room for tool results ("Room for tool results in one reply").]`.length;
        // What the model said takes what the room has left once the five notes are counted: no text of any result fits
        const calls = results.map((result) => ({ id: result.id, name: 's', arguments: '{}' }));
        const said = 1000 - calls.length * 3 - results.reduce((total, result) => total + note(result.content.length), 0);
        room.add({ content: 'x'.repeat(said), calls, results });
        expect(room.size()).toBeLessThanOrEqual(1000);
        for (const result of room.steps[0]!.results) expect(result.content.startsWith('\n[Only the first 0 of')).toBe(true);
    });

    it('for a run, cuts a result that came with its own cut note at its text, and says how long it was before the first cut', () => {
        const first = `${'t'.repeat(600)}\n[Only the first 600 of 5,000 characters fit in this reply's room for tool results ("Room for tool results in one reply").]`;
        const room = new StepRoom(500, true);
        room.add({ ...step(1, first), content: 'x'.repeat(100) });
        const [result] = room.steps[0]!.results;
        expect(room.size()).toBeLessThanOrEqual(500);
        // The note is the one note, at the end, about the whole text; the first note is not cut into
        expect(result!.content.match(/Only the first/g)).toHaveLength(1);
        expect(result!.content).toMatch(/^t+\n\[Only the first \d+ of 5,000 characters fit/);
        expect(result!.content).not.toContain('600 of');
    });

    it('for a run, leaves out the oldest steps whole when what the model said in them leaves no room, never a call apart from its result', () => {
        const room = new StepRoom(1000, true);
        const said = (round: number) => ({ ...step(round, 'r'.repeat(100)), content: String(round).repeat(350) });
        room.add(said(1));
        room.add(said(2));
        room.add(said(3));
        // Each step is about 500 characters with what it said, so only the last two can be kept beside each other with their answers set aside
        expect(room.size()).toBeLessThanOrEqual(1000);
        expect(room.steps.map((one) => one.content[0])).toEqual(['2', '3']);
        for (const kept of room.steps) expect(kept.calls.map((call) => call.id)).toEqual(kept.results.map((result) => result.id));
        // Nothing of the newest step is cut when only what it says is left of the room
        const full = new StepRoom(500, true);
        full.add({ ...step(1, 'a'.repeat(50)), content: 'x'.repeat(300) });
        full.add({ ...step(2, 'b'.repeat(300)), content: 'y'.repeat(300) });
        expect(full.steps).toHaveLength(1);
        expect(full.steps[0]!.content).toBe('y'.repeat(300));
        expect(full.steps[0]!.results[0]!.content).toMatch(/^b+\n\[Only the first \d+ of 300 characters fit/);
    });

    it('keeps as much of one step larger than the room as fits, and says so', () => {
        // What it said and called takes 31 of the room
        const room = new StepRoom(1031);
        room.add(step(1, 'a'.repeat(1500)));
        expect(room.steps[0]!.results[0]!.content).toBe(
            `${'a'.repeat(1000)}\n[Only the first 1,000 of 1,500 characters fit in this reply's room for tool results ("Room for tool results in one reply").]`
        );
    });

    it('makes room when the model turns the steps down: older results first, then half of the newest, until nothing is left to cut', () => {
        const room = new StepRoom(100_000);
        room.add(step(1, 'a'.repeat(400)));
        room.add(step(2, 'b'.repeat(400)));
        expect(room.makeRoom()).toBe(true);
        expect(room.steps[0]!.results[0]!.content).toContain('400 characters, set aside');
        expect(room.steps[1]!.results[0]!.content).toBe('b'.repeat(400));
        expect(room.makeRoom()).toBe(true);
        expect(room.steps[1]!.results[0]!.content).toMatch(/^b{200}\n\[Only the first 200 of 400 characters fit/);
        // Cutting again cuts the text, never its note, and ends
        let rounds = 0;
        while (room.makeRoom()) rounds++;
        expect(rounds).toBeLessThan(10);
        expect(room.steps[1]!.results[0]!.content).toMatch(/^b{1,9}\n\[Only the first \d of 400 characters fit/);
    });

    it('cuts by how far over it went when the error said, settling in one go', () => {
        const room = new StepRoom(100_000);
        room.add(step(1, 'a'.repeat(400)));
        room.add(step(2, 'b'.repeat(4000)));
        // Setting the older one aside frees too little, so the newest gives up the rest
        expect(room.makeRoom(1000)).toBe(true);
        expect(room.steps[0]!.results[0]!.content).toContain('400 characters, set aside');
        expect(room.steps[1]!.results[0]!.content).toMatch(/^b+\n\[Only the first 3,\d{3} of 4,000 characters fit/);
        expect(room.size()).toBeLessThan(4400 - 1000 + 300);
        // More than the steps hold: as small as they go, once, then nothing is left to cut
        expect(room.makeRoom(1_000_000)).toBe(true);
        expect(room.steps[1]!.results[0]!.content).toMatch(/^b\n\[Only the first 1 of 4,000/);
        expect(room.makeRoom(1_000_000)).toBe(false);
    });

    it('gives the room a short result leaves to the longer ones in the same step', () => {
        const room = new StepRoom(1000);
        room.add(
            stepOf(
                1,
                '',
                [
                    { id: 'a', name: 'get_bot_position', arguments: '{}' },
                    { id: 'b', name: 'read_web_page', arguments: '{}' },
                ],
                [
                    { id: 'a', name: 'get_bot_position', text: 'x: 1, y: 2' },
                    { id: 'b', name: 'read_web_page', text: 'b'.repeat(3000) },
                ]
            )
        );
        const [short, long] = room.steps[0]!.results;
        expect(short!.content).toBe('x: 1, y: 2');
        // Not half of the room: all but what the short one kept, and the 33 its calls take
        expect(long!.content).toMatch(/^b{957}\n\[Only the first 957 of 3,000 characters fit/);
    });

    it('never cuts half an emoji', () => {
        const room = new StepRoom(34);
        room.add(step(1, 'ab😀cd'));
        expect(room.steps[0]!.results[0]!.content.startsWith('ab\n[Only the first 2 of 6')).toBe(true);
    });
});

describe('what a call was made with', () => {
    const made = (round: number, html: string, result = 'Saved the artifact "Plan".'): ReplyStep =>
        stepOf(round, '', [{ id: `c${round}`, name: 'make_artifact', arguments: JSON.stringify({ title: 'Plan', html }) }], [{ id: `c${round}`, name: 'make_artifact', text: result }]);

    it('counts in the room, and an older page is set aside to a line while the call still says what it did', () => {
        const room = new StepRoom(5000);
        room.add(made(1, 'x'.repeat(4000)));
        expect(room.size()).toBeGreaterThan(4000);
        room.add(made(2, 'y'.repeat(2000)));
        const older = JSON.parse(room.steps[0]!.calls[0]!.arguments);
        expect(older).toEqual({ title: 'Plan', html: '[4,000 characters, set aside to make room]' });
        // What it gave back is short, so it stays
        expect(room.steps[0]!.results[0]!.content).toBe('Saved the artifact "Plan".');
        expect(room.size()).toBeLessThan(5000);
    });

    it('keeps what a call was made on, a link or a search, so the model can call it again', () => {
        const room = new StepRoom(5000);
        const url = `https://example.com/reports/2026/q3/summary?ref=${'x'.repeat(80)}`;
        room.add(stepOf(1, '', [{ id: 'r', name: 'read_web_page', arguments: JSON.stringify({ url }) }], [{ id: 'r', name: 'read_web_page', text: 'p'.repeat(3000) }]));
        room.add(made(2, 'y'.repeat(2000)));
        expect(room.steps[0]!.results[0]!.content).toContain('set aside to make room. Call it again');
        expect(JSON.parse(room.steps[0]!.calls[0]!.arguments)).toEqual({ url });
    });

    it('fits one step larger than the room with its page set aside first, and gives its results what the rest leaves', () => {
        const room = new StepRoom(2000);
        room.add(made(1, 'x'.repeat(5000), 'r'.repeat(1500)));
        expect(JSON.parse(room.steps[0]!.calls[0]!.arguments).html).toBe('[5,000 characters, set aside to make room]');
        expect(room.steps[0]!.results[0]!.content).toBe('r'.repeat(1500));

        const thinking = new StepRoom(1000);
        thinking.add(step(1, 'p'.repeat(1500), 'w'.repeat(600)));
        const kept = thinking.steps[0]!.results[0]!.content.match(/^p+/)![0].length;
        expect(kept + 600 + 'round 1'.length + 'read_web_page'.length + '{"url":"x"}'.length).toBeLessThanOrEqual(1000);
    });

    it('sets the newest page aside before its results when the model turns the steps down for length', () => {
        const room = new StepRoom(100_000);
        room.add(made(1, 'z'.repeat(20_000), 'r'.repeat(3000)));
        const before = room.size();
        expect(room.makeRoom(5000)).toBe(true);
        expect(room.size()).toBeLessThanOrEqual(before - 5000);
        expect(JSON.parse(room.steps[0]!.calls[0]!.arguments).html).toBe('[20,000 characters, set aside to make room]');
        // Its results, which it still needs, are whole
        expect(room.steps[0]!.results[0]!.content).toBe('r'.repeat(3000));
    });
});
