import { describe, expect, it, vi } from 'vitest';
import { answerPause, pauseChoice, pauseField, type PauseApi } from '../server/GoalPause';
import { BrickRunner, type BrickRunnerApi, type HeldNotice } from '../server/BrickRunner';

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
    it('reuses the held transaction and acknowledges an answer only after sending it', async () => {
        const keepGoalReply = vi.fn(),
            keepHeldTold = vi.fn();
        const api = {
            claimDue: async () => ({ runs: [], held: [wait] }),
            keepHeldTold,
            pauseAccess: async () => held,
            goalReplies: async () => [{ id: 'question', body: 'Team reply', botId: 'brick', matrixUserId: wait.matrixUserId }],
            keepGoalReply,
        } as unknown as BrickRunnerApi;
        const say = vi
            .fn()
            .mockResolvedValue({ eventId: 'sent' })
            .mockResolvedValueOnce({ eventId: 'held' })
            .mockResolvedValueOnce({ ok: false, reason: 'unsure' });
        const runner = new BrickRunner(api, { say });
        await runner.tick();
        expect(say).toHaveBeenCalledWith('brick', wait.matrixUserId, expect.not.stringContaining(wait.words), 'brick-held:item:' + wait.waitId, {
            pause,
        });
        expect(keepHeldTold).toHaveBeenCalledWith('item', wait.waitId);
        expect(keepGoalReply).not.toHaveBeenCalled();
        await runner.tick();
        expect(say).toHaveBeenLastCalledWith('brick', wait.matrixUserId, 'Team reply', 'goal-answer:question');
        expect(keepGoalReply).toHaveBeenCalledWith('question');
    });
});
