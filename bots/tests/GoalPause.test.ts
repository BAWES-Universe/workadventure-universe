import { describe, expect, it, vi } from 'vitest';
import { answerPause, everyText, pauseChoice, pauseField, type PauseApi } from '../server/GoalPause';
import { AdminApiService } from '../server/AdminApiService';
import { BrickRunner, RETRY_AFTER_MS, type BrickRunnerApi, type HeldNotice } from '../server/BrickRunner';

const wait: HeldNotice = {
    itemId: 'item',
    brickId: 'brick',
    userId: 'owner',
    matrixUserId: '@person:chat',
    words: 'Private inbox search',
    kind: 'watch',
    resumesAt: '2026-12-19T14:49:00Z',
    timeZone: 'Asia/Kuwait',
    waitId: '2026-12-19T10:00:00Z',
};
const pause = pauseField(wait, false);
const held = { status: 'held', canRaiseGoalsShare: false, asked: false, created: false };
function setup() {
    const item = {
        id: 'item',
        heldSince: wait.waitId,
        state: 'on',
        kind: 'watch',
        timeZone: wait.timeZone,
        nextDueAt: wait.resumesAt,
        cadence: { type: 'every', minutes: 480 },
    };
    const api = {
        listBrickItems: vi.fn().mockResolvedValue({ ok: true, items: [item] }),
        goalPauseAccess: vi.fn().mockResolvedValue(held),
        changeBrickItem: vi
            .fn()
            .mockResolvedValue({ ok: true, item: { ...item, cadence: { type: 'every', minutes: 720 }, nextDueAt: '2026-12-20T12:15:00Z' } }),
    } satisfies PauseApi;
    const reply = (choice: string | number, field: unknown = pause) => answerPause(api, 'brick', 'owner', field, choice);
    return { api, reply };
}
describe('the paused check in its own conversation', () => {
    it('recognises the drawn choices and question without treating normal chat as a command', () => {
        expect(
            [
                'Why did you stop?',
                'Use my own AI key',
                'Check less often',
                'Ask for more',
                'Raise the goals share',
                'Every 8 hours',
                'Twice a day',
                'Once a day',
                'مرّتين في اليوم',
                'every 16 hours',
                'ask for more cake',
            ].map(pauseChoice)
        ).toEqual(['why', 'key', 'less', 'ask', 'owner', 480, 720, 1440, 720, 960, undefined]);
        expect(JSON.stringify(pause)).not.toContain(wait.words);
    });
    it('returns the existing restart time in the check’s own zone', async () => {
        const { reply, api } = setup();
        expect((await reply('why'))?.text).toContain('5:49 PM');
        expect((await reply('key'))?.pause?.stage).toBe('key');
        expect(api.changeBrickItem).not.toHaveBeenCalled();
    });
    it('sends only a slower schedule for that check and confirms the time Orbit saved', async () => {
        const { reply, api } = setup();
        const card = await reply('less');
        expect(card?.pause?.intervals).toEqual([720, 1440]);
        expect(await reply(720)).toBeUndefined();
        await reply(480, card?.pause);
        expect(api.changeBrickItem).not.toHaveBeenCalled();
        const saved = await reply(720, card?.pause);
        expect(api.changeBrickItem).toHaveBeenCalledWith('brick', 'item', {
            userId: 'owner',
            action: 'change',
            change: { cadence: { type: 'every', minutes: 720 } },
        });
        expect(saved?.text).toContain('3:15 PM');
        api.changeBrickItem.mockResolvedValue({ ok: false });
        expect((await reply(720, card?.pause))?.pause).toBeUndefined();
    });
    it('rejects a different wait and cannot raise a share by forging a card', async () => {
        const { reply, api } = setup();
        await reply('ask', pauseField({ ...wait, waitId: 'other' }, true));
        expect(api.goalPauseAccess).not.toHaveBeenCalled();
        expect((await reply('owner', { ...pause, canRaise: true }))?.pause).toBeUndefined();
        api.goalPauseAccess.mockResolvedValue({ status: 'not_owner' });
        await reply(720, { ...pause, stage: 'less' });
        expect(api.changeBrickItem).not.toHaveBeenCalled();
    });
    it('shows the request receipt only after Orbit confirms it, routing a real administrator to limits', async () => {
        const { reply, api } = setup();
        expect((await reply('ask'))?.pause).toBeUndefined();
        api.goalPauseAccess.mockResolvedValue({ ...held, asked: true, created: true });
        expect((await reply('ask'))?.pause?.stage).toBe('requested');
        expect(api.goalPauseAccess).toHaveBeenCalledWith('brick', 'owner', 'item', wait.waitId, 'ask');
        api.goalPauseAccess.mockResolvedValue({ ...held, canRaiseGoalsShare: true });
        expect((await reply('ask'))?.pause?.stage).toBe('owner');
        expect(api.changeBrickItem).not.toHaveBeenCalled();
    });
    function replyRunner(opts: { check?: boolean; keep?: boolean } = {}) {
        const claimed = {
            id: 'question',
            body: 'Team reply',
            botId: 'brick',
            ownerId: 'owner',
            matrixUserId: wait.matrixUserId,
            lease: '2026-12-19T10:00:00.000Z',
        };
        const order: string[] = [];
        const goalReplyCheck = vi.fn(async () => (order.push('check'), opts.check ?? true));
        const keepGoalReply = vi.fn(async () => (order.push('keep'), opts.keep ?? true));
        const api = {
            claimDue: async () => ({ runs: [], held: [] }),
            keepHeldTold: vi.fn(),
            pauseAccess: async () => held,
            goalReplies: async () => [claimed],
            goalReplyCheck,
            keepGoalReply,
        } as unknown as BrickRunnerApi;
        const say = vi.fn().mockImplementation(async () => (order.push('say'), { eventId: '$sent' }));
        const warn = vi.fn();
        return { runner: new BrickRunner(api, { say }, { warn }), claimed, order, say, goalReplyCheck, keepGoalReply, warn };
    }
    it('reuses the held transaction and acknowledges an answer only after sending it', async () => {
        const keepGoalReply = vi.fn().mockResolvedValue(true),
            keepHeldTold = vi.fn();
        const claimed = { id: 'question', body: 'Team reply', botId: 'brick', ownerId: 'owner', matrixUserId: wait.matrixUserId, lease: '2026-12-19T10:00:00.000Z' };
        const api = {
            claimDue: async () => ({ runs: [], held: [wait] }),
            keepHeldTold,
            pauseAccess: async () => held,
            goalReplies: async () => [claimed],
            goalReplyCheck: async () => true,
            keepGoalReply,
        } as unknown as BrickRunnerApi;
        const say = vi
            .fn()
            .mockResolvedValue({ eventId: '$sent' })
            .mockResolvedValueOnce({ eventId: 'held' })
            .mockResolvedValueOnce({ ok: false, reason: 'unsure' });
        const runner = new BrickRunner(api, { say });
        await runner.tick();
        expect(say).toHaveBeenCalledWith('brick', wait.matrixUserId, expect.not.stringContaining(wait.words), 'brick-held:item:' + wait.waitId, {
            pause,
        });
        expect(keepHeldTold).toHaveBeenCalledWith('item', wait.waitId);
        expect(keepGoalReply).not.toHaveBeenCalled();
        // The answer that could not be sent is left alone for a while, then tried again
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(Date.now() + RETRY_AFTER_MS + 1);
            await runner.tick();
        } finally {
            vi.useRealTimers();
        }
        expect(say).toHaveBeenLastCalledWith('brick', wait.matrixUserId, 'Team reply', 'goal-answer:question', { answerOf: 'question' });
        expect(keepGoalReply).toHaveBeenCalledWith(claimed, '$sent');
    });
    it('checks the claim right before sending, sends to the claimed link only, then confirms with the whole claim', async () => {
        const { runner, claimed, order, say, goalReplyCheck, keepGoalReply } = replyRunner();
        await runner.tick();
        expect(order).toEqual(['check', 'say', 'keep']);
        expect(goalReplyCheck).toHaveBeenCalledWith(claimed);
        expect(say).toHaveBeenCalledWith('brick', claimed.matrixUserId, 'Team reply', 'goal-answer:question', { answerOf: 'question' });
        expect(keepGoalReply).toHaveBeenCalledWith(claimed, '$sent');
    });
    it('sends nothing and confirms nothing when Orbit says the claim is no longer the owner’s', async () => {
        const { runner, say, keepGoalReply, goalReplyCheck } = replyRunner({ check: false });
        await runner.tick();
        expect(goalReplyCheck).toHaveBeenCalledTimes(1);
        expect(say).not.toHaveBeenCalled();
        expect(keepGoalReply).not.toHaveBeenCalled();
    });
    it('does not treat a refused confirmation as told and never logs the words', async () => {
        const { runner, keepGoalReply, warn } = replyRunner({ keep: false });
        await runner.tick();
        expect(keepGoalReply).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(warn.mock.calls)).not.toContain('Team reply');
    });
    it('does not deliver replies at all when this Orbit client cannot check the claim', async () => {
        const { runner, say } = replyRunner();
        (runner as unknown as { api: Record<string, unknown> }).api.goalReplyCheck = undefined;
        await runner.tick();
        expect(say).not.toHaveBeenCalled();
    });
    it('sends the owner, link and lease with the check and the confirmation, and reads only the answer back', async () => {
        const claimed = { id: '11111111-1111-4111-8111-111111111111', body: 'Team reply', botId: 'brick', ownerId: 'owner', matrixUserId: '@person:chat', lease: '2026-12-19T10:00:00.000Z' };
        const orbit = new AdminApiService('http://orbit.test', 'admin-token');
        const call = vi.fn().mockResolvedValue({ data: { ok: true } });
        (orbit as unknown as { brickCall: typeof call }).brickCall = call;
        expect(await orbit.goalReplyCheck(claimed)).toBe(true);
        expect(call).toHaveBeenLastCalledWith('post', 'api/bricks/items/goal-replies', {
            check: claimed.id,
            ownerId: 'owner',
            matrixUserId: '@person:chat',
            lease: claimed.lease,
        });
        expect(await orbit.keepGoalReply(claimed, '$event')).toBe(true);
        expect(call).toHaveBeenLastCalledWith('post', 'api/bricks/items/goal-replies', {
            told: claimed.id,
            ownerId: 'owner',
            matrixUserId: '@person:chat',
            lease: claimed.lease,
            eventId: '$event',
        });
        call.mockResolvedValue({ data: { ok: false } });
        expect(await orbit.goalReplyCheck(claimed)).toBe(false);
        expect(await orbit.keepGoalReply(claimed, '$event')).toBe(false);
        call.mockResolvedValue({ data: {} });
        expect(await orbit.goalReplyCheck(claimed)).toBe(false);
    });

    function heldRunner(access: unknown) {
        const keepHeldTold = vi.fn();
        const pauseAccess = vi.fn(async () => access);
        const api = { claimDue: async () => ({ runs: [], held: [wait] }), keepHeldTold, pauseAccess } as unknown as BrickRunnerApi;
        const say = vi.fn().mockResolvedValue({ eventId: '$held' });
        return { runner: new BrickRunner(api, { say }, { warn: vi.fn() }), keepHeldTold, pauseAccess, say };
    }
    it('still tells a person who is no longer the Brick’s owner that their check waits, in plain words without the card', async () => {
        const { runner, say, keepHeldTold } = heldRunner({ status: 'not_owner' });
        await runner.tick();
        expect(say).toHaveBeenCalledTimes(1);
        expect(say.mock.calls[0][2]).toContain('I’ve paused this check');
        expect(say.mock.calls[0][4]).toBeUndefined();
        expect(keepHeldTold).toHaveBeenCalledWith('item', wait.waitId);
    });
    it('says nothing, and does not mark it told, when the wait is no longer held', async () => {
        const { runner, say, keepHeldTold } = heldRunner({ status: 'not_held' });
        await runner.tick();
        expect(say).not.toHaveBeenCalled();
        expect(keepHeldTold).not.toHaveBeenCalled();
    });
    it('asks Orbit again for a notice it could not read only after a pause, never on every tick', async () => {
        vi.useFakeTimers();
        try {
            const { runner, say, keepHeldTold, pauseAccess } = heldRunner({ status: 'unreadable' });
            await runner.tick();
            await runner.tick();
            expect(pauseAccess).toHaveBeenCalledTimes(1);
            expect(say).not.toHaveBeenCalled();
            expect(keepHeldTold).not.toHaveBeenCalled();
            vi.advanceTimersByTime(RETRY_AFTER_MS + 1);
            await runner.tick();
            expect(pauseAccess).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });
    it('waits the same while when the call to Orbit fails, never asking on every tick', async () => {
        vi.useFakeTimers();
        try {
            const { runner, say, keepHeldTold, pauseAccess } = heldRunner(held);
            pauseAccess.mockRejectedValue(new Error('timeout of 10000ms exceeded'));
            await runner.tick();
            await runner.tick();
            expect(pauseAccess).toHaveBeenCalledTimes(1);
            expect(say).not.toHaveBeenCalled();
            expect(keepHeldTold).not.toHaveBeenCalled();
            vi.advanceTimersByTime(RETRY_AFTER_MS + 1);
            await runner.tick();
            expect(pauseAccess).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });
    it('leaves a goal answer alone for a while after it could not be sent, not trying it on every tick', async () => {
        vi.useFakeTimers();
        try {
            const { runner, say, goalReplyCheck } = replyRunner();
            say.mockResolvedValue({ ok: false, reason: 'unsure' });
            await runner.tick();
            await runner.tick();
            expect(goalReplyCheck).toHaveBeenCalledTimes(1);
            expect(say).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(RETRY_AFTER_MS + 1);
            await runner.tick();
            expect(goalReplyCheck).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });
    it('says how often a check runs without “1 hours” or decimals', async () => {
        expect(everyText(60)).toBe('every hour');
        expect(everyText(480)).toBe('every 8 hours');
        expect(everyText(1440)).toBe('every 24 hours');
        expect(everyText(90)).toBe('every 90 minutes');
        const { reply } = setup();
        expect((await reply(720, { ...pause, stage: 'less' }))?.text).toContain('I’ll check every 12 hours.');
    });
});
