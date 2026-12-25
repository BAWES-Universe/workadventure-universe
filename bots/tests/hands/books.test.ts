/** Where each call of a Brick's own loop is counted: the computer's or chat, by what it did, each call once. */
import { describe, expect, it, vi } from 'vitest';
import { ComputerCallsRefused, type HandsJobRef } from '../../ai/hands/books';
import { brickModel, type HandsAi } from '../../ai/hands/model';

const ask = { botId: 'b', providerId: 'p', asker: 'sara' };
const job = { jobId: 'job-1', epoch: 2 };

/** A model whose next call answers with words, or with a call of `tool`. */
function rig(room: { ok: true } | { ok: false; reason: string } = { ok: true }) {
    const booked: string[] = [];
    let tool: string | undefined;
    let current: HandsJobRef | undefined;
    let sent = 0;
    const ai: HandsAi = {
        handsSees: () => Promise.resolve(true),
        streamHandsCall: async function* (_ask, use, _system, _turns, _tools, _signal, before) {
            use.route = { config: { providerId: 'p' } as never, source: 'universe-ai', ownKey: false, forOthers: false };
            try {
                await before?.(500);
            } catch (error) {
                use.route = undefined;
                throw error;
            }
            sent++;
            use.add({ tokensUsed: 10 });
            if (tool) yield { content: '', done: false, toolCalls: [{ id: 'c', name: tool, arguments: '{}' }] };
            yield { content: 'ok', done: true };
        },
        authorizeHandsCall: vi.fn(async (on: HandsJobRef) => (booked.push(`room ${on.jobId}`), room)),
        settleHandsCall: vi.fn(async (_ask, on: HandsJobRef) => void booked.push(`computer ${on.jobId}`)),
        releaseHandsCall: vi.fn(async () => void booked.push('released')),
        recordHandsChat: vi.fn(async () => void booked.push('chat')),
        recordHandsHealth: vi.fn(async () => void booked.push('health')),
    };
    const open = async () => {
        const model = await brickModel(ai, ask, () => current);
        const call = async (purpose: string, uses?: string) => {
            tool = uses;
            for await (const _ of model.stream('s', [], [], new AbortController().signal, purpose)) void _;
            await quiet();
        };
        const over = async () => {
            model.settle!();
            await quiet();
        };
        return { call, over };
    };
    return { open, booked, sent: () => sent, job: (next?: HandsJobRef) => (current = next) };
}
const quiet = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('where a call of the loop is counted', () => {
    it('is chat for a message answered without the computer, and for a first call that ends without computer work', async () => {
        const { open, booked } = rig();
        const { call, over } = await open();
        await call('start');
        await over();
        expect(booked).toEqual(['chat', 'health']);
    });

    it('takes room before a call that carries work on, also one without a tool', async () => {
        const { open, booked, job: on } = rig();
        const { call } = await open();
        on(job);
        await call('continue');
        expect(booked).toEqual(['room job-1', 'computer job-1']);
    });

    it('is chat for a side question while the work runs, and the computer’s when the new message uses it', async () => {
        const { open, booked, job: on } = rig();
        const { call } = await open();
        on(job);
        await call('after a new message');
        await call('after a new message', 'run');
        expect(booked).toEqual(['chat', 'room job-1', 'computer job-1']);
    });

    it('waits for the job the first computer step makes, then books the call that asked for it', async () => {
        const { open, booked, job: on } = rig();
        const { call } = await open();
        await call('start', 'run');
        expect(booked).toEqual([]);
        on(job);
        await call('continue');
        expect(booked).toEqual(['room job-1', 'room job-1', 'computer job-1', 'computer job-1']);
    });

    it('is chat after all when no job was ever made', async () => {
        const { open, booked } = rig();
        const { call, over } = await open();
        await call('start', 'browser');
        await over();
        expect(booked).toEqual(['chat', 'health']);
    });

    it('sends nothing when there is no room, so the work can pause where it is', async () => {
        const { open, booked, sent, job: on } = rig({ ok: false, reason: 'allowance' });
        const { call } = await open();
        on(job);
        await expect(call('continue')).rejects.toBeInstanceOf(ComputerCallsRefused);
        await quiet();
        expect(sent()).toBe(0);
        expect(booked).toEqual(['room job-1']);
    });

    it('is chat when the job can no longer take a call (paused by its person)', async () => {
        const { open, booked, sent, job: on } = rig({ ok: false, reason: 'refused' });
        const { call } = await open();
        on(job);
        await call('continue');
        expect(sent()).toBe(1);
        expect(booked).toEqual(['room job-1', 'chat']);
    });
});

describe('a call refused for our capacity', () => {
    it('is not a pause of theirs: it fails as a model that is down does, and nothing is sent', async () => {
        const { open, sent, job: on } = rig({ ok: false, reason: 'pool' });
        const { call } = await open();
        on(job);
        await expect(call('continue')).rejects.toThrow('503');
        expect(sent()).toBe(0);
    });
});
