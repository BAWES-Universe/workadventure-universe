import { describe, expect, it, vi } from 'vitest';
import type { BrickNote } from '../ai/BrickTools';
import { CONTROL_WORDS } from '../ai/ComputerControlWords';
import { InstantOffers, newInstantTask, runInstantTool } from '../ai/InstantTools';
import { jobLine } from '../ai/JobStatusLine';
import { ownerCardFields } from '../matrix/OwnerCardFields';
import {
    ASK_FOR_MORE_TOOL, OFFER_OWN_SEARCH_TOOL, OWN_SEARCH_NOTE, SHOW_USAGE_TOOL, USAGE_LINE, USAGE_LINK, USAGE_RETRY, USAGE_SHOWN, askForReport, finishUsageReply, instantCreditUsedUp, observeResearch,
    readAsk, readFacts, runUsageTool, usageReportLine, usageToolDefinitions, type AskAnswer, type CostFacts,
} from '../ai/UsageTools';
import type { ComputerReport } from '../server/ComputerReports';

const owner = 'sample-owner';
const botId = 'sample-brick';
const when = '2026-12-17T09:14:00Z';
const asked = { status: 'asked', created: true, askedAt: when } as const;
const facts = { status: 'ok', starting: false, extra: false, billing: false, purchase: false } as const;
const waiting = jobLine({ state: 'queued', queuedFor: 'allowance' });
const paused = CONTROL_WORDS.stillPausedAllowance.titled('“Travel form”');
function service() {
    return {
        askForUsage: vi.fn(async (): Promise<AskAnswer> => asked),
        usageCostFacts: vi.fn(async (): Promise<CostFacts> => facts),
        checkDmAccess: vi.fn(async () => ({ allowed: true, user: { uuid: owner, name: null, isGuest: false }, reason: null })),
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
    it('offers both operations only to a positively identified owner', () => {
        const tools = usageToolDefinitions(owner, { signedIn: true, identifier: owner });
        expect(tools.map(t => t.function.name)).toEqual(['show_usage', 'offer_own_search', 'ask_for_more']);
        expect(tools[0].function.description).toContain('Never state figures');
        expect(tools[1].function.description).toContain('Never name an App');
        expect(tools[2].function.parameters.properties).toMatchObject({ category: { enum: ['apps', 'computer'] } });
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
        for (const name of [SHOW_USAGE_TOOL, ASK_FOR_MORE_TOOL, OFFER_OWN_SEARCH_TOOL]) expect(await runUsageTool(name, { cost: true, category: 'apps' }, context)).toEqual({ error: USAGE_LINK });
        expect(admin.askForUsage).not.toHaveBeenCalled();
        expect(admin.usageCostFacts).not.toHaveBeenCalled();
        expect(notes).toHaveLength(0);
    });

    it('strips a stale card when the room or owner changed and sends only the exact Usage link', async () => {
        for (const patch of [{ roomId: '' }, { person: { uuid: owner, isGuest: true } }, { brick: { ownerUuid: 'other' } }, { brick: { ownerUuid: owner, deleted: true } }]) {
            const { input, notes, admin } = turn();
            notes.push({ kind: 'usage', at: Date.now() }, { kind: 'asked', category: 'apps', at: Date.now() }, { kind: 'search', at: Date.now() });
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

    it('offers the choice of their own search account once, as a marker only, never with a figure or an App name, and never to anyone but the owner', async () => {
        const { context, admin, notes } = turn();
        for (const _ of [1, 2]) {
            const result = await runUsageTool(OFFER_OWN_SEARCH_TOOL, { remaining: 78193, app: 'Exa' }, context);
            expect(result).toEqual({ shown: true, note: OWN_SEARCH_NOTE });
        }
        expect(notes).toEqual([{ kind: 'search', at: expect.any(Number) }]);
        expect(OWN_SEARCH_NOTE).toMatch(/Never name an App, never list the choices, never promise more credit, never write a price/);
        expect(OWN_SEARCH_NOTE).not.toMatch(/Exa|Tavily|\d/);
        // It asks nobody for anything: the card's own button does that, from the person's own tap
        expect(admin.askForUsage).not.toHaveBeenCalled();
        expect(ownerCardFields(notes)).toEqual({ 'universe.brick_search': { at: notes[0].at } });
    });

    it('strips unexpected fields and rejects incomplete, malformed and unconfirmed responses', () => {
        expect(readAsk({ ...asked, amount: 78193 })).toEqual(asked);
        expect(readFacts({ ...facts, total: 78193 })).toEqual(facts);
        for (const raw of [undefined, null, { status: 'asked' }, { ...asked, created: 'yes' }, { ...asked, askedAt: 'invalid' }]) expect(readAsk(raw)).toEqual({ status: 'unreadable' });
        for (const field of ['starting', 'extra', 'billing', 'purchase']) expect(readFacts({ ...facts, [field]: 'yes' })).toEqual({ status: 'unreadable' });
        expect(readFacts({ ...facts, status: 'bad' })).toEqual({ status: 'unreadable' });
        expect(readAsk({ ...asked, status: 'bad' })).toEqual({ status: 'unreadable' });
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
        expect(words).toContain('computer time or Instant Apps credit runs out in this chat');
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
});

describe('only a confirmed request reaches the chat', () => {
    it.each([waiting, paused, CONTROL_WORDS.stillPausedAllowance.plain, jobLine({ state: 'queued', queuedFor: 'allowance', title: 'Other task' })])('checks a fixed allowance line: %s', async line => {
        const { input, admin, notes } = turn();
        const result = await finishUsageReply({ ...input, lines: [line] });
        expect(admin.askForUsage).toHaveBeenCalledExactlyOnceWith(botId, owner, 'computer');
        expect(result.words).toBe('The model response.');
        expect(result.lines[0]).toMatch(/used up, so I asked the Universe team for more\./);
        // Only a job that has not started is said to carry on by itself: a paused one may need the person's word first
        if (/waiting/.test(line)) expect(result.lines[0]).toContain('Your job carries on when they add some.');
        else expect(result.lines[0]).not.toMatch(/carries on|resume/);
        expect(notes).toEqual([{ kind: 'asked', category: 'computer', at: expect.any(Number) }]);
    });

    it('coalesces simultaneous requests, both computer paths and an explicit ask', async () => {
        const { input, admin, context, notes } = turn();
        const ask = () => runUsageTool(ASK_FOR_MORE_TOOL, { category: 'computer', personId: 'someone else' }, context);
        const outcomes = await Promise.all([ask(), ask()]);
        await ask();
        expect(outcomes[0].status).toBe('asked');
        expect(JSON.stringify(outcomes)).not.toContain(when);
        const posted = notes.splice(0);
        const result = await finishUsageReply({ ...input, lines: [waiting, paused], bricks: posted });
        expect(admin.askForUsage).toHaveBeenCalledExactlyOnceWith(botId, owner, 'computer');
        expect(result.lines.join(' ').match(/I asked/g)).toHaveLength(1);
        expect(posted).toHaveLength(1);
    });

    it('deduplicates across simultaneous turns and does not attribute an existing request to this Brick', async () => {
        const admin = service();
        admin.askForUsage.mockResolvedValue({ ...asked, created: false });
        await Promise.all([turn(admin), turn(admin)].map(async ({ input }) => {
            const reply = await finishUsageReply({ ...input, lines: [waiting] });
            expect(reply.lines[0]).toContain('already has your request');
            expect(reply.lines[0]).not.toContain('I asked');
        }));
        expect(admin.askForUsage).toHaveBeenCalledTimes(1);
    });

    it('never calls the service for the AI bar, an invented category, a rule or prose that resembles a status', async () => {
        const { context, admin, input } = turn();
        for (const category of ['ai', true, 'chat', 'credits', undefined]) {
            expect(await runUsageTool(ASK_FOR_MORE_TOOL, { category }, context)).toHaveProperty('error');
        }
        await finishUsageReply({ ...input, question: waiting, words: waiting, lines: [CONTROL_WORDS.stillPausedRule.plain, 'The form ' + waiting] });
        expect(admin.askForUsage).not.toHaveBeenCalled();
    });

    it.each(['not_owner', 'not_used_up', 'unreadable'] as const)('does not claim success on %s, even when the model does', async status => {
        const { input, context, admin, notes } = turn();
        admin.askForUsage.mockResolvedValue({ status });
        await runUsageTool(ASK_FOR_MORE_TOOL, { category: 'apps' }, context);
        const reply = await finishUsageReply({ ...input, words: 'I asked the Universe team for more.' });
        expect(admin.askForUsage).toHaveBeenCalledExactlyOnceWith(botId, owner, 'apps');
        expect(reply.words).toBe(status === 'not_owner' ? USAGE_LINK : status === 'unreadable' ? USAGE_RETRY : "You haven't used it all yet. [Usage](#usage)");
        expect(notes).toEqual([]);
    });

    it('an unreachable route retries on the next turn of the same owner and Brick, says it once and clears on confirmation', async () => {
        const admin = service();
        admin.askForUsage.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ status: 'unreadable' });
        const first = turn(admin);
        const retry = await finishUsageReply({ ...first.input, lines: [waiting] });
        expect(retry.words).toBe(`The model response. ${USAGE_RETRY}`);
        expect(USAGE_RETRY).toContain('when we next chat');
        expect(first.notes).toHaveLength(0);
        await finishUsageReply({ ...turn(admin).input, botId: 'different' });
        await finishUsageReply({ ...turn(admin).input, person: { uuid: 'other', isGuest: false }, brick: { ownerUuid: 'other' } });
        expect(admin.askForUsage).toHaveBeenCalledTimes(1);
        const second = await finishUsageReply(turn(admin).input);
        expect(second.words).toBe('The model response.');
        expect(admin.askForUsage).toHaveBeenCalledTimes(2);
        const third = await finishUsageReply(turn(admin).input);
        expect(third.words).toContain('I asked');
        await finishUsageReply(turn(admin).input);
        expect(admin.askForUsage).toHaveBeenCalledTimes(3);
    });

    it.each(['credit_used_up', 'rule', 'not_available'])('checks the exact Instant Apps refusal %s for this task, once', async reason => {
        const { input, admin } = turn();
        const task = newInstantTask();
        const run = await runInstantTool({
            admin: { instantRun: vi.fn().mockResolvedValue({ status: 'refused', reason, message: 'No. 871349' }) },
            botId, who: { requesterKey: owner }, taskKey: task.key, arguments: {},
            tool: { name: 'search', toolkit: 'sample', description: null, inputSchema: {}, fromMicros: 0 },
        });
        await finishUsageReply({ ...input, instant: { tasks: [newInstantTask()] } });
        expect(admin.askForUsage).not.toHaveBeenCalled();
        const reply = await finishUsageReply({ ...input, instant: { tasks: [task] } });
        await finishUsageReply({ ...turn(admin).input, instant: { tasks: [task] } });
        if (reason === 'credit_used_up') {
            expect(admin.askForUsage).toHaveBeenCalledExactlyOnceWith(botId, owner, 'apps');
            expect(JSON.stringify(run.result)).not.toMatch(/871349/);
            expect(reply.words).toContain('I asked the Universe team for more Instant Apps credit.');
        } else expect(admin.askForUsage).not.toHaveBeenCalled();
    });

    it.each(['used_up', 'not_given', 'unavailable'])('research without tools acts only for the confirmed used_up standing, got %s', async state => {
        const admin = {
            ...service(), appsOfferableFor: vi.fn().mockResolvedValue([]),
            instantTools: vi.fn().mockResolvedValue({ ready: state !== 'unavailable', tools: [], research: { state: state === 'unavailable' ? 'used_up' : state } }),
        };
        await new InstantOffers().listingFor(admin, botId, owner);
        const { words } = await finishUsageReply(turn(admin).input);
        await finishUsageReply(turn(admin).input);
        if (state === 'used_up') {
            expect(admin.askForUsage).toHaveBeenCalledExactlyOnceWith(botId, owner, 'apps');
            expect(words).toContain('The model response. I asked');
        } else expect(admin.askForUsage).not.toHaveBeenCalled();
    });

    it('keeps the model’s answer to another question when a job line or an Instant refusal is added', async () => {
        const answer = 'Paris is the capital of France.';
        const { input, admin } = turn();
        const computer = await finishUsageReply({ ...input, words: answer, question: 'What is the capital of France?', lines: [waiting] });
        expect(computer.words).toBe(answer);
        expect(computer.lines[0]).toContain('so I asked the Universe team for more.');
        admin.askForUsage.mockResolvedValue({ status: 'not_used_up' });
        const unused = turn(admin);
        const quiet = await finishUsageReply({ ...unused.input, words: answer, lines: [waiting] });
        expect(quiet).toEqual({ words: answer, lines: [waiting] });
        const refusal = turn();
        const task = newInstantTask();
        instantCreditUsedUp(task.key);
        const instant = await finishUsageReply({ ...refusal.input, words: answer, instant: { tasks: [task] } });
        expect(instant.words).toBe(`${answer} Your Instant Apps credit doesn't cover this. The action that ran out of credit did not run. I asked the Universe team for more Instant Apps credit.`);
    });

    it('clears the model’s words only when the model called ask_for_more itself', async () => {
        const { input, context } = turn();
        await runUsageTool(ASK_FOR_MORE_TOOL, { category: 'computer' }, context);
        const reply = await finishUsageReply({ ...input, words: 'Sure, I asked them and they agreed.', lines: [] });
        expect(reply.words).toBe('I asked the Universe team for more computer time.');
    });

    it.each(['not_used_up', 'not_owner'] as const)('adds no %s line on the automatic computer and Instant Apps paths', async status => {
        const admin = service();
        admin.askForUsage.mockResolvedValue({ status });
        const computer = await finishUsageReply({ ...turn(admin).input, lines: [waiting] });
        expect(computer).toEqual({ words: 'The model response.', lines: [waiting] });
        const task = newInstantTask();
        instantCreditUsedUp(task.key);
        const instant = await finishUsageReply({ ...turn(admin).input, instant: { tasks: [task] } });
        expect(instant.words).toBe("The model response. Your Instant Apps credit doesn't cover this. The action that ran out of credit did not run.");
        expect(admin.askForUsage).toHaveBeenCalledTimes(2);
    });

    it('tells the model the Usage link, not the result, when the ask tool finds another owner', async () => {
        const { context, admin } = turn();
        admin.askForUsage.mockResolvedValue({ status: 'not_owner' });
        expect(await runUsageTool(ASK_FOR_MORE_TOOL, { category: 'computer' }, context)).toEqual({ error: USAGE_LINK });
        admin.askForUsage.mockResolvedValue({ status: 'not_used_up' });
        expect(await runUsageTool(ASK_FOR_MORE_TOOL, { category: 'apps' }, context)).toMatchObject({ status: 'not_used_up' });
    });

    it('stays quiet when a research standing finds the request already made, unless the owner asked', async () => {
        const admin = {
            ...service(), appsOfferableFor: vi.fn().mockResolvedValue([]),
            instantTools: vi.fn().mockResolvedValue({ ready: true, tools: [], research: { state: 'used_up' } }),
        };
        admin.askForUsage.mockResolvedValue({ ...asked, created: false });
        await new InstantOffers().listingFor(admin, botId, owner);
        const quiet = turn(admin);
        expect(await finishUsageReply(quiet.input)).toEqual({ words: 'The model response.', lines: [] });
        expect(quiet.notes).toEqual([]);
        await new InstantOffers().listingFor(admin, botId, owner);
        const asking = turn(admin);
        await runUsageTool(ASK_FOR_MORE_TOOL, { category: 'apps' }, asking.context);
        const said = await finishUsageReply(asking.input);
        expect(said.words).toBe('The Universe team already has your request.');
        expect(asking.notes).toEqual([{ kind: 'asked', category: 'apps', at: expect.any(Number) }]);
    });

    it('keeps the verified cost answer when the owner also asks for more, and adds the result after it', async () => {
        const { input, context, admin } = turn();
        admin.usageCostFacts.mockResolvedValue({ ...facts, purchase: true });
        await runUsageTool(SHOW_USAGE_TOOL, { cost: true }, context);
        await runUsageTool(ASK_FOR_MORE_TOOL, { category: 'computer' }, context);
        const reply = await finishUsageReply({ ...input, words: 'Yes, they said yes.', question: 'What did I pay? Ask for more computer time.', bricks: input.bricks });
        expect(reply.words).toContain('You have purchased credit on record.');
        expect(reply.words).toContain('I asked the Universe team for more computer time.');
        expect(reply.words).not.toContain('Yes, they said yes.');
    });

    it('gives the history a neutral line for a payments answer, never the facts, and still keeps what was asked', async () => {
        const { input, context, admin } = turn();
        admin.usageCostFacts.mockResolvedValue({ ...facts, purchase: true, billing: true, starting: true, extra: true });
        await runUsageTool(SHOW_USAGE_TOOL, { cost: true }, context);
        await runUsageTool(ASK_FOR_MORE_TOOL, { category: 'apps' }, context);
        const reply = await finishUsageReply({ ...input, question: 'What does this cost?' });
        expect(reply.words).toContain('purchased credit');
        expect(reply.kept).toBe(`${USAGE_SHOWN} I asked the Universe team for more Instant Apps credit.`);
        const plain = await finishUsageReply({ ...turn(admin).input, question: 'What does this cost?' });
        expect(plain.kept).toBe(USAGE_SHOWN);
        const unreadable = turn();
        unreadable.admin.usageCostFacts.mockRejectedValue(new Error('offline'));
        expect((await finishUsageReply({ ...unreadable.input, question: 'What does this cost?' })).kept).toBeUndefined();
        expect((await finishUsageReply({ ...turn().input, question: 'How much have I used?' })).kept).toBeUndefined();
    });

    it('says a research request is already made when it is the retry of one that did not get through', async () => {
        const admin = service();
        admin.askForUsage.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ ...asked, created: false });
        observeResearch(admin, botId, owner, true);
        const first = await finishUsageReply(turn(admin).input);
        expect(first.words).toBe(`The model response. ${USAGE_RETRY}`);
        observeResearch(admin, botId, owner, true);
        const second = turn(admin);
        expect((await finishUsageReply(second.input)).words).toBe('The model response. The Universe team already has your request.');
        expect(second.notes).toEqual([{ kind: 'asked', category: 'apps', at: expect.any(Number) }]);
        // Once confirmed, a fresh research signal that finds it open is quiet again
        observeResearch(admin, botId, owner, true);
        expect((await finishUsageReply(turn(admin).input)).words).toBe('The model response.');
    });

    it('checks the real recipient on asynchronous reports, never a spending rule, visitor or guest', async () => {
        const admin = service();
        const report = { kind: 'month', matrixUserId: '@sample:chat.test', botId } as ComputerReport;
        await askForReport(admin, { ...report, kind: 'paused', pausedWhy: 'rule' });
        await askForReport(admin, { ...report, matrixUserId: null });
        expect(admin.checkDmAccess).not.toHaveBeenCalled();
        for (const access of [{ allowed: false, isGuest: false }, { allowed: true, isGuest: true }]) {
            admin.checkDmAccess.mockResolvedValueOnce({ ...access, user: { uuid: owner, isGuest: access.isGuest, name: null }, reason: null });
            await askForReport(admin, report);
        }
        expect(admin.askForUsage).not.toHaveBeenCalled();
        await askForReport(admin, report);
        expect(admin.checkDmAccess).toHaveBeenCalledWith(botId, report.matrixUserId);
        expect(admin.askForUsage).toHaveBeenCalledExactlyOnceWith(botId, owner, 'computer');
        expect(usageReportLine(report)).toContain('I asked');
        expect(usageReportLine({ ...report })).toBe('');
    });

    it('waits a round for the report when the recipient cannot be checked just now, and never when access is refused', async () => {
        const report = { kind: 'paused', pausedWhy: 'allowance', matrixUserId: '@sample:chat.test', botId } as ComputerReport;
        const admin = service();
        admin.checkDmAccess.mockResolvedValueOnce({ allowed: false, reason: 'admin_api_error', user: null });
        expect(await askForReport(admin, report)).toBe('later');
        admin.checkDmAccess.mockRejectedValueOnce(new Error('offline'));
        expect(await askForReport(admin, report)).toBe('later');
        expect(admin.askForUsage).not.toHaveBeenCalled();
        admin.checkDmAccess.mockResolvedValueOnce({ allowed: false, reason: 'not_allowed', user: null });
        expect(await askForReport(admin, report)).toBe('done');
        expect(admin.askForUsage).not.toHaveBeenCalled();
        expect(await askForReport(admin, report)).toBe('done');
        expect(admin.askForUsage).toHaveBeenCalledExactlyOnceWith(botId, owner, 'computer');
        expect(await askForReport(admin, { ...report, kind: 'done' } as ComputerReport)).toBe('done');
    });

    it.each(['not_owner', 'not_used_up'] as const)('adds nothing to an asynchronous report when the answer is %s', async status => {
        const admin = service();
        admin.askForUsage.mockResolvedValue({ status });
        const report = { kind: 'month', matrixUserId: '@sample:chat.test', botId } as ComputerReport;
        await askForReport(admin, report);
        expect(admin.askForUsage).toHaveBeenCalledExactlyOnceWith(botId, owner, 'computer');
        expect(usageReportLine(report)).toBe('');
    });
});
