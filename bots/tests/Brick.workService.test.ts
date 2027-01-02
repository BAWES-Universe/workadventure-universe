/** #2277. The worker as the server builds it: the real service, runner, card client and model loop. Orbit and the model are stand-ins. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@sentry/node', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));
vi.mock('axios', () => ({ default: { post: vi.fn(), get: vi.fn(), isAxiosError: () => false } }));
import axios from 'axios';
import { AIService } from '../ai/AIService';
import { createBrickWorkService } from '../server/BrickWorkService';

const run = {
    id: 'work-fig', claim: 'run-fig', attempt: 1, toId: 'build', fromId: 'mock', userId: 'fig', matrixUserId: '@fig:test',
    roomId: '!owner:test', ask: 'Check Settings only.', files: [], effects: [],
};
const route = { provider: 'build-route', account: 'fig', model: 'glaze', source: 'own-key' as const };
const post = axios.post as unknown as ReturnType<typeof vi.fn>;

/** The service with one job waiting. `counted` says whether Orbit takes each usage report. */
function service(counted = true) {
    const commands: Record<string, unknown>[] = [];
    post.mockImplementation(async (_url: string, command: Record<string, unknown>) => {
        commands.push(command);
        return { status: 200, data: command.op === 'claim' ? { ok: true, run, notice: null } : { ok: true } };
    });
    const trackAIUsage = vi.fn(async () => counted);
    const streamed = vi.fn();
    const ai = Object.create(AIService.prototype) as AIService;
    Object.defineProperty(ai, 'gate', { value: { decide: vi.fn() } });
    Object.assign(ai, {
        adminApiService: { trackAIUsage },
        resolveProvider: vi.fn(async () => ({ resting: false, source: 'own-key', keyOwnerId: 'fig', config: { providerId: 'build-route', model: 'glaze' } })),
        meteredStream: async function* () {
            streamed();
            yield { content: '', done: false, toolCalls: [{ id: 'a', name: 'answer_work', arguments: JSON.stringify({ answer: 'Settings checked.' }) }] };
            yield { content: '', done: true, metadata: { tokensUsed: 1 } };
        },
        appToolsOf: vi.fn(async () => ({ tools: [], servers: new Map() })),
    });
    let chatCleared: ((botId: string, roomId: string) => void) | undefined;
    const { runner } = createBrickWorkService(
        'https://orbit.test',
        ai,
        { getBotConfig: async () => ({ botId: 'build', name: 'Build', brick: {}, aiProviderRef: 'build-route' }) as never, keepSaid: vi.fn(), watchForgets: () => ({ happened: () => false, done: vi.fn() }) },
        { roomToSpeakIn: vi.fn(), speakInDirectChat: vi.fn(), onChatCleared: (listener) => void (chatCleared = listener) },
        {} as never
    );
    return { runner, commands, streamed, trackAIUsage, clear: (botId: string, roomId: string) => chatCleared!(botId, roomId) };
}

beforeEach(() => vi.stubEnv('BOT_SERVICE_TOKEN', 'bot-token'));
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    post.mockReset();
    vi.restoreAllMocks();
});

describe('the work service', () => {
    it('hands the route the model loop resolved to Orbit before the call, and finishes on it', async () => {
        const { runner, commands, streamed } = service();
        await runner.tick();
        await runner.idle();
        expect(streamed).toHaveBeenCalledTimes(1);
        expect(commands.find((c) => c.action === 'model')).toMatchObject({ op: 'check', route });
        expect(commands.filter((c) => c.op === 'finish')).toEqual([expect.objectContaining({ answer: 'Settings checked.', route })]);
    });

    it('delivers the answer of a call Orbit would not count, and never queues the job again', async () => {
        vi.useFakeTimers();
        const { runner, commands, trackAIUsage } = service(false);
        await runner.tick();
        await vi.advanceTimersByTimeAsync(3_000);
        await runner.idle();
        expect(trackAIUsage).toHaveBeenCalledTimes(3);
        expect(commands.filter((c) => c.op === 'finish')).toEqual([expect.objectContaining({ answer: 'Settings checked.' })]);
        expect(commands.filter((c) => c.op === 'retry')).toEqual([]);
    });

    it('calls off a chat’s work when the chat bridge says it was cleared', async () => {
        const { commands, clear } = service();
        clear('mock', '!owner:test');
        await vi.waitFor(() => expect(commands).toContainEqual({ op: 'cleared', fromId: 'mock', roomId: '!owner:test' }));
    });
});
