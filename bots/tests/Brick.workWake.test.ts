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
    expect(resolveProvider).toHaveBeenCalledWith('build-route', 'build');
    expect(prompts).toEqual(['build-route', expect.stringContaining('Check Settings only.')]);
    expect(result).toMatchObject({ kind: 'result', result: { kind: 'tell', message: 'Settings checked.' } });
    expect(trackUsage).toHaveBeenCalledTimes(1);
    expect(trackUsage.mock.calls[0].at(-1)).toMatchObject({ channel: 'task', runId: card.id, userId: card.owner });
});
