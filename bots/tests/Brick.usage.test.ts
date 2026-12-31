import { describe, expect, it, vi } from 'vitest';
import type { BrickNote } from '../ai/BrickTools';
import { jobLine } from '../ai/JobStatusLine';
import { SHOW_USAGE_TOOL, USAGE_LINE, USAGE_LINK, USAGE_SHOWN, finishUsageReply, readFacts, runUsageTool, usageToolDefinitions, type CostFacts } from '../ai/UsageTools';

const owner = 'sample-owner';
const botId = 'sample-brick';
const facts = { status: 'ok', starting: false, extra: false, billing: false, purchase: false } as const;
const waiting = jobLine({ state: 'queued', queuedFor: 'allowance' });
function service() {
    return {
        askForUsage: vi.fn(),
        usageCostFacts: vi.fn(async (): Promise<CostFacts> => facts),
    };
}
function turn(admin = service()) {
    const notes: BrickNote[] = [];
    const memory = { userUuid: owner, isGuest: false, dmRoomId: '!room', pendingBricks: notes };
    const context = { admin, ownerUuid: owner, botId, memory, direct: true };
    const input = {
        admin, botId, brick: { ownerUuid: owner }, person: { uuid: owner, isGuest: false }, roomId: '!room',
        bricks: notes, turn: notes, words: 'The model response.', question: 'hello', lines: [] as string[],
    };
    return { context, input, memory, admin, notes };
}

describe('a private, figure-free handoff', () => {
    it('offers only the live Usage card and only to a positively identified owner', () => {
        const tools = usageToolDefinitions(owner, { signedIn: true, identifier: owner });
        expect(tools.map(t => t.function.name)).toEqual(['show_usage']);
        expect(tools[0].function.description).toContain('Never state figures');
        expect(usageToolDefinitions(owner, { signedIn: false, identifier: owner })).toEqual([]);
        expect(usageToolDefinitions(owner, { signedIn: true, identifier: 'visitor' })).toEqual([]);
        expect(usageToolDefinitions(undefined, { signedIn: true })).toEqual([]);
        expect(usageToolDefinitions('temp-user', { signedIn: true, identifier: 'temp-user' })).toEqual([]);
    });

    it.each(['visitor', 'guest', 'no room', 'group', 'unknown', 'missing Brick'] as const)('checks again when a %s invokes an unoffered tool', async which => {
        const { context, admin, memory, notes } = turn();
        if (which === 'visitor') memory.userUuid = 'different';
        if (which === 'guest') memory.isGuest = true;
        if (which === 'no room') memory.dmRoomId = '';
        if (which === 'group') context.direct = false;
        if (which === 'unknown') context.ownerUuid = '';
        if (which === 'missing Brick') context.botId = '';
        expect(await runUsageTool(SHOW_USAGE_TOOL, { cost: true }, context)).toEqual({ error: USAGE_LINK });
        expect(admin.askForUsage).not.toHaveBeenCalled();
        expect(admin.usageCostFacts).not.toHaveBeenCalled();
        expect(notes).toHaveLength(0);
    });

    it('strips a stale card when the room or owner changed and sends only the exact Usage link', async () => {
        for (const patch of [{ roomId: '' }, { person: { uuid: owner, isGuest: true } }, { brick: { ownerUuid: 'other' } }, { brick: { ownerUuid: owner, deleted: true } }]) {
            const { input, notes, admin } = turn();
            notes.push({ kind: 'usage', at: Date.now() });
            expect(await finishUsageReply({ ...input, ...patch, lines: [waiting] })).toMatchObject({ words: USAGE_LINK });
            expect(notes).toEqual([]);
            expect(admin.askForUsage).not.toHaveBeenCalled();
        }
        const { input } = turn();
        expect((await finishUsageReply({ ...input, question: 'How much do I have left?', person: { uuid: 'visitor', isGuest: false } })).words).toBe(USAGE_LINK);
    });

    it('renders a timestamp only, even on repeated tool calls and an invented model answer', async () => {
        const { context, input, admin, notes } = turn();
        for (const _ of [true, false]) {
            const result = await runUsageTool(SHOW_USAGE_TOOL, { remaining: 78193 }, context);
            expect(result.note).toContain(USAGE_LINE);
            expect(JSON.stringify(result)).not.toMatch(/\d/);
        }
        expect(notes).toEqual([{ kind: 'usage', at: expect.any(Number) }]);
        const reply = await finishUsageReply({ ...input, words: 'You have 78193 left.', bricks: notes.splice(0) });
        expect(reply.words).toBe(USAGE_LINE);
        expect(admin.usageCostFacts).not.toHaveBeenCalled();
        expect(admin.askForUsage).not.toHaveBeenCalled();
        expect(notes).toEqual([]);
        expect(input.turn).toBe(notes);
        const second = turn();
        await finishUsageReply({ ...second.input, question: 'How much have I used?' });
        expect(second.notes).toEqual([{ kind: 'usage', at: expect.any(Number) }]);
    });

    it('strips unexpected fields and rejects incomplete, malformed and unconfirmed responses', () => {
        expect(readFacts({ ...facts, total: 78193 })).toEqual(facts);
        for (const field of ['starting', 'extra', 'billing', 'purchase']) expect(readFacts({ ...facts, [field]: 'yes' })).toEqual({ status: 'unreadable' });
        expect(readFacts({ ...facts, status: 'bad' })).toEqual({ status: 'unreadable' });
    });

    it.each([
        ['starting', 'starting credit'], ['extra', 'extra usage'], ['billing', "can't confirm"], ['purchase', 'purchased credit'],
    ])('uses the verified %s fact without inventing a payment or echoing personal facts to the model', async (field, expected) => {
        const { context, input, admin, notes } = turn();
        admin.usageCostFacts.mockResolvedValue({ ...facts, [field]: true });
        const result = await runUsageTool(SHOW_USAGE_TOOL, { cost: true }, context);
        expect(admin.usageCostFacts).toHaveBeenCalledExactlyOnceWith(botId, owner);
        expect(JSON.stringify(result)).not.toMatch(/purchase|billing|extra usage|starting credit|\d/);
        const { words } = await finishUsageReply({ ...input, question: "What does this cost? I didn't pay anything.", bricks: notes.splice(0) });
        expect(admin.usageCostFacts).toHaveBeenCalledExactlyOnceWith(botId, owner);
        expect(words).toContain(expected);
        expect(words).toContain('your own AI key');
        expect(words).not.toMatch(/ask the Universe team|request more/);
        expect(words).not.toMatch(/\d|haven't paid|paid nothing/);
        if (field !== 'purchase') expect(words).not.toContain('purchased credit');
    });

    it('never assumes free access when the cost route is absent and refuses a stale owner', async () => {
        const { input, admin, notes } = turn();
        admin.usageCostFacts.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ status: 'not_owner' });
        const ask = { ...input, question: 'What does this cost?' };
        expect((await finishUsageReply(ask)).words).toContain("couldn't check");
        expect(notes).toHaveLength(1);
        const other = turn(admin);
        expect((await finishUsageReply({ ...other.input, question: ask.question })).words).toBe(USAGE_LINK);
        expect(other.notes).toHaveLength(0);
        expect((await finishUsageReply({ ...turn().input, question: ask.question })).words).toContain("don't see a purchase");
    });

    it('does not send a request or change a queued job when the owner asks for more', async () => {
        const { context, input, admin, notes } = turn();
        expect(await runUsageTool('ask_for_more', { category: 'computer' }, context)).toEqual({ error: USAGE_LINK });
        const reply = await finishUsageReply({ ...input, lines: [waiting], question: 'Ask for more computer time' });
        expect(reply).toEqual({ words: input.words, lines: [waiting] });
        expect(notes).toEqual([]);
        expect(admin.askForUsage).not.toHaveBeenCalled();
        expect(admin.usageCostFacts).not.toHaveBeenCalled();
    });

    it('reports verified facts in Arabic and keeps just the neutral line in history', async () => {
        const { input, admin } = turn();
        admin.usageCostFacts.mockResolvedValue({ ...facts, starting: true });
        const reply = await finishUsageReply({ ...input, question: 'كم يكلفني هذا؟' });
        expect(reply.words).toContain('رصيد بداية');
        expect(reply.kept).toBe(USAGE_SHOWN);
        expect(admin.askForUsage).not.toHaveBeenCalled();
    });
});
