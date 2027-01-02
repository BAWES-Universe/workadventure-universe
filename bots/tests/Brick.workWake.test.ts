/** #2277, V5. Feasibility probe before the implementation. No connected chats,
 * chat memory, live provider, or timer. The due card and provider are stand-ins.
 * The existing task model, AIService loop and final-answer parser are real. */
import { expect, it, vi } from 'vitest';
vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));
import { AIService } from '../ai/AIService';
import { ModelTaskRunner } from '../server/BrickTaskModel';

it('wakes the named responder on a claimed card when neither chat is open', async () => {
    const card = { id: 'job-fig', owner: 'owner-fig', from: 'mock', to: 'build', ask: 'Check Settings only.', state: 'due' };
    const claim = () => {
        if (card.state !== 'due') return null;
        card.state = 'claimed';
        return card;
    };
    const claimed = claim()!;
    expect(claim()).toBeNull();
    const ai = Object.create(AIService.prototype) as AIService;
    const trackUsage = vi.fn();
    const resolveProvider = vi.fn(async () => ({ resting: false, config: { providerId: 'build-route' } }));
    const prompts: string[] = [];
    Object.assign(ai, {
        trackUsage,
        resolveProvider,
        meteredStream: async function* (_ledger: unknown, provider: string, system: string) {
            prompts.push(provider, system);
            yield {
                content: '',
                done: false,
                toolCalls: [{ id: 'done', name: 'finish_check', arguments: JSON.stringify({ result: 'tell_them', message: 'Settings checked.' }) }],
            };
            yield { content: '', done: true, metadata: { tokensUsed: 1 } };
        },
    });
    const model = new ModelTaskRunner({
        ai,
        brick: async (id) => (id === 'build' ? { name: 'Build', instructions: 'Review a single page.', providerId: 'build-route', deleted: false } : null),
        readPage: async () => {
            throw Error('unexpected page read');
        },
    });
    // This synthetic briefing exercises the existing system-job entry point only.
    // A real work card must not create an item or enable briefing tools.
    const result = await model.run(
        {
            runId: claimed.id,
            itemId: claimed.id,
            userId: claimed.owner,
            matrixUserId: null,
            brickId: claimed.to,
            kind: 'schedule',
            words: claimed.ask,
            attempt: 1,
            condition: null,
            outcome: null,
            steps: [],
            statusLine: null,
            timeZone: 'UTC',
            dueAt: '2026-12-16T00:00:00Z',
            late: false,
            fresh: false,
            deliveredEventId: null,
            deliveredReport: null,
        },
        async () => card.state === 'claimed'
    );
    expect(resolveProvider).toHaveBeenCalledWith('build-route', 'build', { asker: 'owner-fig' });
    expect(prompts).toEqual(['build-route', expect.stringContaining('Check Settings only.')]);
    expect(result).toMatchObject({ kind: 'result', result: { kind: 'tell', message: 'Settings checked.' } });
    expect(trackUsage).toHaveBeenCalledTimes(1);
    expect(trackUsage.mock.calls[0].at(-1)).toMatchObject({ channel: 'task', runId: card.id, userId: card.owner });
});

// The real AIService.runBrickTask, not a stand-in for it: the route the worker records is the one the model loop resolved
// for this run. A route that can't be named in full (here, whose key) fails closed: no model call, no spend.
async function realCall(keyOwnerKnown: boolean, report: () => Promise<boolean | undefined> = async () => undefined) {
    const { BrickWorkRunner } = await import('../server/BrickWorkRunner');
    const peer = {
        id: 'work-fig', claim: 'run-fig', attempt: 1, toId: 'build', fromId: 'mock', userId: 'fig', matrixUserId: '@fig:test',
        roomId: '!owner:test', ask: 'Check Settings only.', files: [], effects: [],
    };
    const route = { provider: 'build-route', account: 'fig', model: 'glaze', source: 'own-key' as const };
    const ai = Object.create(AIService.prototype) as AIService;
    const streamed = vi.fn();
    const trackUsage = vi.fn(report);
    Object.assign(ai, {
        trackUsage,
        resolveProvider: vi.fn(async () => ({ resting: false, source: 'own-key', ...(keyOwnerKnown ? { keyOwnerId: 'fig' } : {}), config: { providerId: 'build-route', model: 'glaze' } })),
        meteredStream: async function* () {
            streamed();
            yield { content: '', done: false, toolCalls: [{ id: 'a', name: 'answer_work', arguments: JSON.stringify({ answer: 'Settings checked.' }) }] };
            yield { content: '', done: true, metadata: { tokensUsed: 1 } };
        },
    });
    const commands: Record<string, unknown>[] = [];
    const fault = vi.fn();
    const runner = new BrickWorkRunner({
        api: { command: async (c) => { commands.push(c as never); return c.op === 'claim' ? { ok: true, run: peer, notice: null } : { ok: true }; } },
        task: (input) => ai.runBrickTask({ ...input, permit: (_paidBy, route) => input.permit(route) }),
        brick: async () => ({ name: 'Build', instructions: 'Review.', providerId: 'build-route', deleted: false }),
        apps: { open: async () => null },
        say: vi.fn(),
        describeEnd: vi.fn(),
        keep: vi.fn(),
        forgets: () => ({ happened: () => false, done: vi.fn() }),
        fault,
    });
    await runner.tick();
    await runner.idle();
    return { commands, fault, streamed, trackUsage, route };
}

it('fails closed through the real model loop when the route cannot be named: no model call, no usage, the job ends', async () => {
    const { commands, fault, streamed, trackUsage } = await realCall(false);
    expect(streamed).not.toHaveBeenCalled();
    expect(trackUsage).not.toHaveBeenCalled();
    expect(fault).toHaveBeenCalledWith('missing_route');
    expect(commands.filter((c) => c.op === 'end')).toEqual([expect.objectContaining({ reason: 'dead_run' })]);
    expect(commands.some((c) => c.action === 'model')).toBe(false);
});

it('runs one real model round and finishes with the route the model loop resolved', async () => {
    const { commands, streamed, trackUsage, route } = await realCall(true);
    expect(streamed).toHaveBeenCalledTimes(1);
    expect(trackUsage).toHaveBeenCalledTimes(1);
    expect((trackUsage.mock.calls[0] as unknown[]).at(-1)).toMatchObject({ channel: 'task', runId: 'work:work-fig', eventId: '1.1', userId: 'fig' });
    expect(commands.find((c) => c.action === 'model')).toMatchObject({ route });
    expect(commands.filter((c) => c.op === 'finish')).toEqual([expect.objectContaining({ answer: 'Settings checked.', route })]);
});

/** Runs the clock forward until the work is done, so the waits between reports take no real time. */
async function onFakeClock<T>(work: () => Promise<T>): Promise<T> {
    let done = false;
    const running = work().finally(() => (done = true));
    for (let i = 0; i < 200 && !done; i++) await vi.advanceTimersByTimeAsync(500);
    return running;
}

it('sends a usage report again before it goes on, so one lost report does not leave a call uncounted', async () => {
    vi.useFakeTimers();
    try {
        const reports = [false, true];
        const { commands, trackUsage } = await onFakeClock(() => realCall(true, async () => reports.shift()));
        expect(trackUsage).toHaveBeenCalledTimes(2);
        // The same call both times: Orbit keeps it as one
        expect(trackUsage.mock.calls[1]).toEqual(trackUsage.mock.calls[0]);
        expect(commands.filter((c) => c.op === 'finish')).toHaveLength(1);
    } finally {
        vi.useRealTimers();
    }
});

it('keeps the answer of a call that cannot be counted, never runs the job again, and keeps sending the report', async () => {
    vi.useFakeTimers();
    try {
        const reports = [false, false, false, false, true];
        const { commands, streamed, trackUsage } = await onFakeClock(() => realCall(true, async () => reports.shift()));
        expect(streamed).toHaveBeenCalledTimes(1);
        expect(commands.filter((c) => c.op === 'finish')).toEqual([expect.objectContaining({ answer: 'Settings checked.' })]);
        expect(commands.filter((c) => c.op === 'retry')).toEqual([]);
        expect(trackUsage).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(30_000 + 120_000);
        expect(trackUsage).toHaveBeenCalledTimes(5);
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(trackUsage).toHaveBeenCalledTimes(5);
    } finally {
        vi.useRealTimers();
    }
});
