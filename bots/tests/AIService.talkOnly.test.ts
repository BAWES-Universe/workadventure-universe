/** The one model call a turn spoken on a linked device makes: words in, words out. The provider and Orbit are stand-ins. */
import { describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import type { AIProviderConfig, AIStreamChunk } from '../ai/types';

const CONFIG = { providerId: 'key-1', model: 'm' } as AIProviderConfig;

function harness(over: { source?: 'provider' | 'own-key'; resting?: string; allowance?: unknown; chunks?: AIStreamChunk[]; config?: AIProviderConfig } = {}) {
    const asked: unknown[][] = [];
    const stream = vi.fn(async function* (...args: unknown[]) {
        asked.push(args);
        yield* over.chunks ?? [{ content: 'It is ', done: false }, { content: 'noon.', done: true, metadata: { tokensUsed: 12, promptTokens: 9, completionTokens: 3 } }];
    });
    const admin = {
        checkReplyAllowance: vi.fn(async () => over.allowance ?? { allowed: true }),
        reportAiHealth: vi.fn(async (_botId: string, _report: unknown) => undefined),
    };
    const trackUsage = vi.fn(async (..._args: unknown[]) => undefined);
    const service = Object.create(AIService.prototype) as AIService;
    const taken = {};
    const places = { hold: vi.fn(() => taken), giveBack: vi.fn() };
    Object.assign(service, {
        replyPlaces: places,
        providerRegistry: { generateStream: stream },
        adminApiService: admin,
        trackUsage,
        brickAsk: () => undefined,
        resolveProvider: async () => (over.resting ? { resting: true, line: over.resting } : { resting: false, config: over.config ?? CONFIG, source: over.source ?? 'provider' }),
    });
    const stop = new AbortController();
    const talk = (more: { stillOn?: () => Promise<boolean>; replyId?: string } = {}) =>
        service.talkOnly({ botId: 'b', providerId: 'p', instructions: 'Be brief.', words: 'what time is it', userId: 'u', signal: stop.signal, ...more });
    return { talk, stop, asked, stream, admin, trackUsage, places, taken };
}

describe('talk alone', () => {
    it('gives the model the instructions and the words, and no tool', async () => {
        const h = harness();
        expect(await h.talk()).toEqual({ text: 'It is noon.' });
        const [providerId, instructions, words, config, tools, , images] = h.asked[0];
        expect([providerId, instructions, words]).toEqual(['p', 'Be brief.', 'what time is it']);
        // Every metered call with a stop also asks the provider for its usage so far, for a reply cut off part-way
        expect(config).toEqual({ ...CONFIG, onUsageSoFar: expect.any(Function) });
        expect(tools).toBeUndefined();
        expect(images).toBeUndefined();
        expect(h.trackUsage).toHaveBeenCalledTimes(1);
        expect(h.admin.reportAiHealth).not.toHaveBeenCalled();
    });

    it('asks no model when replies are used up, or the Brick is resting', async () => {
        const used = harness({ allowance: { limit: 'universe-ai', resetsAt: '2027-01-01T00:00:00Z', who: 'member' } });
        expect(await used.talk()).toEqual({ replyLimit: { limit: 'universe-ai', resetsAt: '2027-01-01T00:00:00Z', who: 'member' } });
        const resting = harness({ resting: 'I am resting.' });
        expect(await resting.talk()).toEqual({ text: 'I am resting.' });
        expect(used.stream).not.toHaveBeenCalled();
        expect(resting.stream).not.toHaveBeenCalled();
    });

    it('holds the reply’s place under its id until its usage is reported, and gives it back when no model is asked', async () => {
        const asked = harness();
        await asked.talk({ replyId: 'dev:1:2' });
        expect(asked.admin.checkReplyAllowance).toHaveBeenCalledWith('b', { userId: 'u', isGuest: false, source: 'provider', replyId: 'dev:1:2' });
        expect(asked.places.hold).toHaveBeenCalledWith('b', 'dev:1:2', asked.admin);
        expect(asked.places.giveBack).not.toHaveBeenCalled();
        expect(asked.trackUsage.mock.calls[0][4]).toMatchObject({ replyId: 'dev:1:2' });

        const over = harness();
        await over.talk({ replyId: 'dev:1:3', stillOn: async () => false });
        expect(over.places.giveBack).toHaveBeenCalledWith('b', 'dev:1:3', over.taken);
    });

    it('takes no place once stopped while the limits were asked', async () => {
        const h = harness();
        h.admin.checkReplyAllowance.mockImplementation(async () => {
            h.stop.abort();
            return { allowed: true };
        });
        expect(await h.talk({ replyId: 'dev:1:4' })).toEqual({ failed: true, unasked: true });
        expect(h.places.hold).not.toHaveBeenCalled();
        expect(h.places.giveBack).not.toHaveBeenCalled();
        expect(h.stream).not.toHaveBeenCalled();
    });

    it('asks no model after a stop', async () => {
        const h = harness();
        h.stop.abort();
        expect(await h.talk()).toEqual({ failed: true, unasked: true });
        expect(h.stream).not.toHaveBeenCalled();
        expect(h.trackUsage).not.toHaveBeenCalled();
    });

    it('asks no model once the turn is over, asked after the setting up', async () => {
        const h = harness();
        const stillOn = vi.fn(async () => false);
        expect(await h.talk({ stillOn })).toEqual({ failed: true, unasked: true });
        expect(stillOn).toHaveBeenCalledTimes(1);
        expect(h.stream).not.toHaveBeenCalled();
        expect(h.trackUsage).not.toHaveBeenCalled();
    });

    it('still counts a reply a stop cut into, at a cost that is not known', async () => {
        const h = harness();
        h.stream.mockImplementation(async function* () {
            yield { content: 'It is ', done: false };
            h.stop.abort();
            yield { content: 'noon.', done: true };
        });
        expect(await h.talk()).toEqual({ failed: true });
        expect(h.trackUsage).toHaveBeenCalledTimes(1);
        expect(h.trackUsage.mock.calls[0][3]).toMatchObject({ basis: 'unknown', micros: null });
    });

    it('gives the place back after a call that failed', async () => {
        const h = harness();
        h.stream.mockImplementation(async function* () {
            yield { content: '', done: true, metadata: { error: true } };
        });
        expect(await h.talk({ replyId: 'dev:1:9' })).toEqual({ failed: true });
        expect(h.places.giveBack).toHaveBeenCalledWith('b', 'dev:1:9', h.taken);
    });

    it("tells Orbit how the person's own key did", async () => {
        const fine = harness({ source: 'own-key' });
        await fine.talk();
        expect(fine.admin.reportAiHealth).toHaveBeenCalledExactlyOnceWith('b', { ok: true, providerId: 'key-1', sentModel: 'm' });
        const refused = harness({ source: 'own-key', chunks: [{ content: '', done: true, metadata: { error: true, errorStatus: 401 } as never }] });
        expect(await refused.talk()).toEqual({ failed: true });
        expect(refused.admin.reportAiHealth).toHaveBeenCalledExactlyOnceWith('b', { ok: false, rejected: true, status: 401, providerId: 'key-1', sentModel: 'm' });
    });

    it("names the Brick's choice and the version of the key it went out on", async () => {
        const chosen = harness({ source: 'own-key', config: { ...CONFIG, ownKey: { addressTyped: true, assignment: 4, keyVersion: 'v7' } } });
        await chosen.talk();
        expect(chosen.admin.reportAiHealth).toHaveBeenCalledExactlyOnceWith('b', { ok: true, providerId: 'key-1', model: 'm', assignment: 4, sentModel: 'm', keyVersion: 'v7' });
    });
});
