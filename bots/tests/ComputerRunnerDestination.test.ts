import { describe, expect, it } from 'vitest';
import { createComputerRunner, type RunnableJob, type RunnerEvent, type RunnerOrbit } from '../server/ComputerRunner';
import { PLAIN_STEP } from '../server/redactSecrets';

const preview: RunnableJob = {
    botId: 'brick',
    jobId: 'attempt-b',
    title: 'Show the finished frame',
    brief: 'Show the actual frame in the Studio tab.',
    hasTurn: false,
    writes: true,
};

// Real runner with synthetic provider events. The provider supplies no DOM or tab readback in
// this stream. These tests check the instructions it receives and what can go back to Orbit.
async function run(job: RunnableJob, output: string, label: string, resumed = false) {
    const actions: Record<string, unknown>[] = [];
    const inputs: string[] = [];
    async function* events(): AsyncGenerator<RunnerEvent> {
        yield { type: 'tool', tool: 'browser', state: 'started', label };
        yield { type: 'tool', tool: 'browser', state: 'completed' };
        yield { type: 'completed', outputText: output, usage: null };
    }
    const orbit: RunnerOrbit = {
        running: async () => [job],
        job: async () => ({ status: 'running', control: 'brick', resumed }),
        prepare: async () => ({ ok: true }),
        action: async (_botId, _jobId, body) => {
            actions.push(body);
            return { ok: true };
        },
        turn: async (_jobId, input) => {
            inputs.push(input);
            return { ok: true, events: events() };
        },
        stream: async () => { throw new Error('unexpected reconnect'); },
        cancel: async () => { throw new Error('unexpected cancellation'); },
    };
    const runner = createComputerRunner({ orbit, relayUrl: 'https://relay.example.test' });
    await runner.tick();
    await runner.idle();
    expect(inputs).toHaveLength(1);
    const ends = actions.filter((action) => action.action === 'finish');
    expect(ends).toHaveLength(1);
    return { input: inputs[0], end: ends[0], progress: actions.filter((action) => action.action === 'progress') };
}

describe('the requested result and destination on a Brick computer', () => {
    it.each([
        ['first attempt', preview, false],
        ['explicit retry', { ...preview, continuesJobId: 'attempt-a' }, false],
        ['resume', preview, true],
        ['look only', { ...preview, writes: false }, false],
    ] as const)('keeps the requested destination and requires a check in that tab on %s', async (_, job, resumed) => {
        const { input, end, progress } = await run(job, 'The Studio tab was unavailable. [[failed]]', 'Checking the Studio tab', resumed);
        expect(input).toContain(preview.brief);
        expect(input).toContain('verify the requested result in that same tab');
        expect(input).toContain('A queued command');
        expect(input).toContain('never substitute');
        if (!job.writes) {
            expect(input).toContain('only to look');
            expect(input).not.toContain('open a progress page you made');
        }
        expect(end).toMatchObject({ outcome: 'failed', cause: 'agent', why: 'The Studio tab was unavailable.' });
        expect(progress.at(-1)?.label).toBe('Checking the Studio tab');
    });

    it.each([
        'Failed to show /home/demo/renders/output.png',
        'Loading file:///tmp/frames/result.html',
        'Could not find ~/renders/movie.mp4',
        'Could not open Outputs/attempt-b/frame.png',
        'Could not read C:\\temp\\frames\\result.png',
        'python3 render.py',
    ])('keeps process details out of progress and the failure report: %s', async (detail) => {
        const { end, progress } = await run(preview, detail + ' [[failed]]', detail);
        expect(end).toMatchObject({ outcome: 'failed', cause: 'agent' });
        expect(end).not.toHaveProperty('why');
        expect(progress.length).toBeGreaterThan(0);
        for (const action of progress) expect(action.label).toBe(PLAIN_STEP);
    });

    it('omits a path before cutting a long explanation to size', async () => {
        const { end } = await run(preview, 'Could not load /tmp/' + 'folder/'.repeat(60) + 'frame.png [[failed]]', 'Checking the Studio tab');
        expect(end).not.toHaveProperty('why');
    });

    it('keeps a useful filename and an ordinary site label', async () => {
        const { end, progress } = await run(preview, 'The site rejected frame.png. [[failed]]', 'Opening https://example.test/studio');
        expect(end.why).toBe('The site rejected frame.png.');
        expect(progress.at(-1)?.label).toBe('Opening https://example.test/studio');
    });
});
