import { describe, expect, it } from 'vitest';
import { runToolRound } from '../ai/ToolRound';

describe('the order of a Brick’s tool calls', () => {
    it('overlaps at most four reads, then drains every read before a write, then reads the new state', async () => {
        let active = 0;
        let peak = 0;
        let value = 0;
        const seen: number[] = [];
        const ids = Array.from({ length: 15 }, (_, id) => id);
        const answers = await runToolRound(ids, (id) => id === 12 ? 'ordered' : 'read', async (id) => {
            seen.push(id);
            if (id === 12) {
                expect(active).toBe(0);
                await Promise.resolve();
                value++;
            } else {
                peak = Math.max(peak, ++active);
                await Promise.resolve();
                if (id % 2 === 0) await Promise.resolve();
                active--;
            }
            return [id, value];
        }, (ordinary) => expect(ordinary).toHaveLength(15));
        expect(peak).toBe(4);
        expect(seen).toEqual(ids);
        expect(answers).toEqual(ids.map((id) => [id, id < 12 ? 0 : 1]));
    });

    it('settles the source of instructions first and records each result once before any report', async () => {
        const order: string[] = [];
        const inputs = ['report1', 'write', 'read', 'report2', 'skill', 'unknown', 'denied', 'failed'];
        const answers = await runToolRound(inputs, (name) => {
            if (name.startsWith('report')) return 'report';
            if (name === 'skill' || name === 'read') return name;
            return 'ordered';
        }, async (name) => {
            order.push(name);
            await Promise.resolve();
            return name === 'failed' || name === 'denied' ? { error: name } : { ok: name };
        }, (ordinary) => {
            expect(ordinary).toEqual([{ ok: 'write' }, { ok: 'read' }, { ok: 'skill' }, { ok: 'unknown' }, { error: 'denied' }, { error: 'failed' }]);
            order.push('recorded');
        });
        expect(order).toEqual(['skill', 'write', 'read', 'unknown', 'denied', 'failed', 'recorded', 'report1', 'report2']);
        expect(answers.map((item) => item.ok ?? item.error)).toEqual(inputs);
    });

    it('gives repeated calls separate positions and finishes report-only rounds', async () => {
        const call = { id: 'one' };
        let n = 0;
        const result = await runToolRound([call, call], () => 'report', async () => ++n, (ordinary) => {
            expect(ordinary).toEqual([]);
            expect(n).toBe(0);
        });
        expect(result).toEqual([1, 2]);
    });
});
