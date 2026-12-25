/** The loop breaking, Stop in the pause after it, a chat that refuses words and a question left open. */
import { describe, expect, it } from 'vitest';
import { BrickHands } from '../../ai/hands/BrickHands';
import { MemoryRecord } from '../../ai/hands/types';
import { FakeComputer } from './FakeComputer';
import { sleep } from './orbitHarness';

function make(chat: any, breaks = 0) {
    const seen: any[] = [];
    const script: any[] = [];
    const record = new MemoryRecord();
    const add = record.add.bind(record);
    let left = breaks;
    record.add = (kind, data) => {
        if (kind === 'model_call' && left-- > 0) throw new Error('loop broke');
        return add(kind, data);
    };
    const model = {
        stream: async function* (_s: string, turns: any) {
            seen.push(JSON.parse(JSON.stringify(turns)));
            const r = script.shift()?.() ?? { content: 'done' };
            await Promise.resolve();
            if (r.content) yield { content: r.content, done: false };
            if (r.calls)
                yield {
                    content: '',
                    done: false,
                    toolCalls: r.calls.map(([name, a]: any, i: number) => ({ id: `c${seen.length}_${i}`, name, arguments: JSON.stringify(a) })),
                };
            yield { content: '', done: true };
        },
    };
    const computer = new FakeComputer();
    const brick = new BrickHands({ model: model as any, computer, record, chat, timing: { retryMs: 30 } });
    return { brick, record, seen, script, computer };
}
describe('the loop when something goes wrong', () => {
    it('S1 the loop breaks three times: the person is told something', async () => {
        const sent: string[] = [];
        const s = make({ say: (t: string) => void sent.push(t) }, 99);
        s.brick.say('do it');
        await sleep(600);
        expect(sent.length).toBeGreaterThan(0);
    });
    it('S2 Stop during the pause after an error: nothing starts afterwards', async () => {
        const sent: string[] = [];
        const s = make({ say: (t: string) => void sent.push(t) }, 1);
        s.brick.say('do it');
        await sleep(10);
        s.brick.stop();
        await sleep(500);
        // The one call is the one made before it broke
        expect(s.seen.length).toBe(1);
    });
    it('S3 words the chat refused come before later words', async () => {
        const sent: string[] = [];
        let fail = 4;
        const s = make({
            say: (t: string) => {
                if (fail-- > 0) throw new Error('503');
                sent.push(t);
            },
        });
        s.script.push(() => ({ content: 'FIRST', calls: [['send', { text: 'SECOND', last: true }]] }));
        s.brick.say('q');
        await sleep(2500);
        expect(sent).toEqual(['FIRST', 'SECOND']);
    });
    it('S4 a question nobody answers', async () => {
        const s = make({ say: () => {}, approve: () => new Promise(() => {}) });
        s.script.push(() => ({ calls: [['browser', { action: 'click', selector: '#pay', does: 'pays' }]] }));
        s.brick.say('order it');
        await sleep(1500);
        expect(s.brick.working).toBe(true);
        s.brick.stop();
        await s.brick.idle();
        expect(s.computer.paid).toBe(0);
    });
});
