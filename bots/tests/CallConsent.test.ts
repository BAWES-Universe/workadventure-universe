/**
 * A call is the person's chat out loud (game #2004), but speech is misheard and overheard: nothing said in a call starts or carries on
 * paid work, or acts for them, on the words alone. A start asks on the "Start a new job?" card, an App's action on its approval card,
 * and what has no card waits for a typed line. A tap or a typed reply does what it did before.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { askBeforeNewJob, blockedComputerCall, computerRequest, rememberComputerOffer, settleCarryOn, SPOKEN_CONSENT_NOTE, unavailableForRequest } from '../ai/ComputerRequest';
import { SPOKEN_NOT_RUN_NOTE, waitsForTyping } from '../ai/SpokenTurn';
import { MCPConnector } from '../mcp/MCPConnector';
import { ToolGate } from '../mcp/ToolGate';
import { newControlState, startControlTurn } from '../ai/ComputerControlTools';
import { AIService } from '../ai/AIService';
import { DmReplyService } from '../server/DmReplyService';
import type { BotPlayerMemory } from '../memory/ConversationMemory';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

afterEach(() => vi.restoreAllMocks());

const AT = Date.parse('2026-12-01T12:00:00Z');

/** A chat where the Brick has just offered a computer job and the person answered. */
function offered(answer: string, spoken: boolean, eventId = 'e1') {
    const line = { sender: 'bot' as const, message: 'Do you want me to start a new job to book the hotel?', timestamp: AT + 1 };
    rememberComputerOffer(line as never, 'dm', AT + 1);
    const said = (message: string) => ({ sender: 'person' as const, message, timestamp: AT + 2 });
    const memory = {
        dmRoomId: 'dm',
        dmEventId: eventId,
        dmEventTs: AT + 3,
        dmSpoken: spoken,
        conversationHistory: [line, said(answer)],
    };
    return {
        memory: memory as unknown as BotPlayerMemory,
        /** The person answers again, another way. */
        again(message: string, typed: boolean) {
            memory.conversationHistory = [line, said(message)];
            memory.dmSpoken = !typed;
            memory.dmEventId = `${eventId}-next`;
        },
    };
}

const start = { job: 'Book the hotel' };

describe('a yes said in a call starts no computer job', () => {
    it.each(['Yes.', 'ok', 'Sure', 'Yes, please.', 'Yeah go ahead', 'Go ahead.', 'Sounds good', "Let's do it", 'نعم', 'تمام'])('"%s" accepts no offer: a start it leads to asks on the card', (words) => {
        const chat = offered(words, true);
        const request = computerRequest(chat.memory);
        settleCarryOn(request, { on: true, read: true, jobs: { live: [], ended: [] } });
        expect(request.offer).toBeUndefined();
        // Offered to the model still, so that the card can be asked
        expect(unavailableForRequest(request, 'use_computer')).toBe(false);
        expect(askBeforeNewJob(request, 'use_computer', start)).toMatchObject({ title: 'Book the hotel' });
        // And with no card to show (no title), nothing starts
        expect(askBeforeNewJob(request, 'use_computer', {})).toBeUndefined();
        expect(blockedComputerCall(request, 'use_computer', {}, chat.memory)).toBe(SPOKEN_CONSENT_NOTE);
    });

    it('leaves the offer for a typed yes, which accepts it as before', () => {
        const chat = offered('Yes.', true);
        computerRequest(chat.memory);
        chat.again('yes', true);
        const request = computerRequest(chat.memory);
        expect(request.offer).toBe('book the hotel');
        expect(blockedComputerCall(request, 'use_computer', start, chat.memory)).toBeUndefined();
    });

    it('neither retries, picks nor answers a job with it, and carries on or reorders as a typed yes does', () => {
        const retry = computerRequest(offered('Try again', true).memory);
        expect(blockedComputerCall(retry, 'use_computer', { ...start, try_again: true }, undefined)).toBe(SPOKEN_CONSENT_NOTE);
        const yes = computerRequest(offered('yes', true).memory);
        expect(blockedComputerCall(yes, 'tell_computer_job', {}, undefined)).toBe(SPOKEN_CONSENT_NOTE);
        for (const control of ['resume_computer_job', 'computer_job_first']) expect(blockedComputerCall(yes, control, {}, undefined)).toBeUndefined();
        expect(askBeforeNewJob(retry, 'use_computer', { ...start, try_again: true })).toBeUndefined();
        const typed = computerRequest(offered('Try again', false).memory);
        expect(blockedComputerCall(typed, 'use_computer', { ...start, try_again: true }, undefined)).toBeUndefined();
    });

    it('asks on the card for an ordinary spoken request too, with no job on record, and passes no spoken words to a job', () => {
        const memory = { dmSpoken: true, dmRoomId: 'dm', conversationHistory: [{ sender: 'person', message: 'Ok find me flights to Dubai', timestamp: AT }] } as unknown as BotPlayerMemory;
        const request = computerRequest(memory);
        // Also when the person's jobs were never read for this turn
        expect(askBeforeNewJob(request, 'use_computer', { job: 'Flights' })).toMatchObject({ title: 'Flights' });
        expect(blockedComputerCall(request, 'tell_computer_job', {}, memory)).toBe(SPOKEN_CONSENT_NOTE);
        // Stopping spends nothing: a spoken stop, pause or cancel goes to the controls as a typed one does
        const stop = computerRequest({ ...memory, conversationHistory: [{ sender: 'person', message: 'Pause it', timestamp: AT }] } as unknown as BotPlayerMemory);
        expect(blockedComputerCall(stop, 'pause_computer_job', {}, memory)).toBeUndefined();
    });

    it('carries no failed job on from a spoken "try again" or "yes"', async () => {
        const run = async (words: string, dmSpoken: boolean) => {
            const memory = { userUuid: 'u', dmSpoken, dmEventTs: AT + 3, conversationHistory: [{ sender: 'person', message: words, timestamp: AT + 2 }] } as Record<string, unknown>;
            const retry = { id: 'old', title: 'Preview', how: 'error', toldAt: AT };
            const ai = Object.assign(Object.create(AIService.prototype), {
                conversationMemory: { getMemory: () => memory },
                computerOnCache: new Map(),
                adminApiService: { computerState: vi.fn().mockResolvedValue({ on: true, retry }) },
            }) as { tryAgainNoteFor(bot: string, player: number): Promise<string> };
            await ai.tryAgainNoteFor('brick', 1);
            return memory.computerRetry;
        };
        expect(await run('try again', false)).toEqual({ id: 'old', title: 'Preview' });
        expect(await run('try again', true)).toBeUndefined();
        expect(await run('yes', true)).toBeUndefined();
    });

    it('ends no job: the question stays for a typed yes', () => {
        const state = newControlState();
        state.asks.set('cancel:1', { kind: 'cancel', jobIds: ['1'], titles: ['Visa'], told: true, answerable: false });
        startControlTurn(state, 'Yes.', true);
        expect(state.asks.get('cancel:1')?.answerable).toBe(false);
        startControlTurn(state, 'yes');
        expect(state.asks.get('cancel:1')?.answerable).toBe(true);
    });

    it('ends the question on anything else said, as on anything else typed', () => {
        const state = newControlState();
        state.asks.set('cancel:1', { kind: 'cancel', jobIds: ['1'], titles: ['Visa'], told: true, answerable: false });
        startControlTurn(state, 'No, keep it', true);
        expect(state.asks.size).toBe(0);
    });
});

describe('the spoken mark stays with the message', () => {
    /** The batching of `reply`, with the model's part replaced: what each reply was asked with. */
    function replies() {
        const asked: Array<{ text: string; outLoud?: boolean }> = [];
        let release!: () => void;
        const first = new Promise<void>((resolve) => (release = resolve));
        const dm = Object.assign(Object.create(DmReplyService.prototype), {
            queues: new Map(),
            waiting: new Map(),
            replyNow: vi.fn(async (_bot: string, _person: unknown, text: string, _files: unknown, hooks: { outLoud?: boolean }) => {
                asked.push({ text, outLoud: hooks.outLoud });
                if (asked.length === 1) await first;
                return { text: 'ok', media: [] };
            }),
        }) as DmReplyService;
        return { dm, asked, release: () => release() };
    }

    it('marks an answer to several lines as spoken when any of them was', async () => {
        const { dm, asked, release } = replies();
        const person = { uuid: 'u', name: 'Sara', matrixUserId: '@sara:x', isGuest: false };
        const one = dm.reply('b', person, 'hello');
        const two = dm.reply('b', person, 'and the hotel', [], {});
        const three = dm.reply('b', person, 'yes', [], { outLoud: true });
        release();
        await Promise.all([one, two, three]);
        expect(asked).toEqual([{ text: 'hello', outLoud: undefined }, { text: 'and the hotel\nyes', outLoud: true }]);
    });
});

/**
 * The whole way from the model's call: what reaches the computer, an App or a charge when the turn was said out loud.
 */
describe('a tool the model calls on words said out loud', () => {
    const MEMORY = (words: string, dmSpoken: boolean) => ({
        userUuid: 'uuid-sara',
        dmRoomId: '!dm:matrix.test',
        dmEventId: '$e1',
        dmEventTs: AT + 3,
        dmSpoken,
        playerName: 'Sara',
        conversationHistory: [{ sender: 'person', message: words, timestamp: AT + 2 }],
    });
    type Job = { id: string; title: string; status: string };

    function turn(words: string, live: Job[] | null, dmSpoken = true) {
        const memory = MEMORY(words, dmSpoken) as Record<string, unknown>;
        const service = new AIService({ getMemory: () => memory } as never, null!, '');
        Object.assign(service, {
            ownBricks: new Set(['b1']),
            computerOnCache: new Map([['b1|uuid-sara', live ? { on: true, read: true, retry: null, jobs: { live, ended: [] }, at: Date.now() } : { on: true, read: false, at: Date.now() }]]),
        });
        const computer = vi.fn(async () => ({ success: true }));
        const control = vi.fn(async () => ({ done: true }));
        const instant = vi.fn(async () => ({ success: true }));
        const task = vi.fn(async () => ({ done: true }));
        const key = vi.fn(async () => ({ done: true }));
        Object.assign(service, { runComputerToolCall: computer, runComputerControlCall: control, runInstantToolCall: instant, runTaskToolCall: task, runKeyToolCall: key, taskToolsOn: () => true, appToolsOn: () => true });
        const call = async (name: string, args: Record<string, unknown> = {}) =>
            (await service['executeToolCalls']([{ id: 'c1', name, arguments: JSON.stringify(args) }], undefined, undefined, new Map() as never, undefined, undefined, 'b1', 7, undefined, undefined, false, undefined, undefined, undefined, true))[0].result as Record<string, unknown>;
        return { memory, call, computer, control, instant, task, key };
    }

    const WAITING: Job[] = [{ id: 'j1', title: 'Book the hotel', status: 'waiting' }];

    it.each(["Let's do it", 'Yes, book it', 'Sounds good', 'تمام احجزه', 'Yes, pay it', 'Yes, resume it'])('"%s" starts no job, and nothing that names no job is passed on to one', async (words) => {
        for (const live of [[], WAITING, null]) {
            const t = turn(words, live);
            // Words for a job are passed on only when its jobs could be read and they need no yes (OwnActions); here they cannot be read
            for (const name of ['use_computer', 'tell_computer_job']) {
                const result = await t.call(name, { job: 'Book the hotel', message: words });
                expect(result.success).toBe(false);
            }
            await t.call('use_computer', { job: 'Book the hotel', try_again: true });
            expect(t.computer).not.toHaveBeenCalled();
            expect(t.control).not.toHaveBeenCalled();
        }
    });

    it.each(["Let's do it", 'Yes, book it', 'Sounds good', 'تمام احجزه', 'Yes, pay it', 'Find me a hotel in Dubai'])('"%s" with no job on record gets the "Start a new job?" card', async (words) => {
        const t = turn(words, []);
        const result = await t.call('use_computer', { job: 'Book the hotel' });
        expect(result).toMatchObject({ success: false, outcome: 'not_sent' });
        expect(t.memory.pendingNewJob).toEqual({ title: 'Book the hotel', ask: true });
        expect(t.computer).not.toHaveBeenCalled();
    });

    it('leaves a typed line as it was: it starts, and reaches a waiting job', async () => {
        const fresh = turn('Find me a hotel in Dubai', [], false);
        await fresh.call('use_computer', { job: 'Find a hotel' });
        expect(fresh.computer).toHaveBeenCalledTimes(1);
        const waiting = turn('Use the sea view one', WAITING, false);
        await waiting.call('tell_computer_job', { message: 'sea view' });
        expect(waiting.control).toHaveBeenCalledTimes(1);
    });

    it('runs no Instant App, takes no payment setup and deletes nothing without a card, but does what can be taken back', async () => {
        const t = turn('Yes, do it', []);
        for (const [name, args] of [
            ['instant_app_exa_search', { query: 'hotels' }],
            ['take_payments_on_page', { artifact: 'a', app: 'x', amount: '1', currency: 'KWD' }],
            // Deleting what is remembered has no card and cannot be undone
            ['forget_memory', { about: 'my birthday' }],
            // How much the Brick says is saved at once, its Undo only afterwards
            ['set_how_much_to_say', { length: 'short' }],
        ] as const) {
            expect(await t.call(name, args)).toEqual({ success: false, outcome: 'not_sent', note: SPOKEN_NOT_RUN_NOTE });
        }
        expect(t.instant).not.toHaveBeenCalled();
        expect(t.key).not.toHaveBeenCalled();
        expect(t.task).not.toHaveBeenCalled();
        // Each of these can be stopped or taken back
        for (const [name, args] of [
            ['set_reminder', { text: 'Call Ali', in_minutes: 20 }],
            ['set_watch', { text: 'x' }],
            ['set_briefing', { text: 'x' }],
            ['set_goal', { text: 'x' }],
            ['change_task', { id: '1', action: 'run_now' }],
            ['change_task', { id: '1', action: 'resume' }],
            ['change_task', { id: '1', action: 'pause' }],
        ] as const) {
            await t.call(name, args);
        }
        expect(t.task).toHaveBeenCalledTimes(7);
        // No card could be shown here, so cancelling is not run
        expect(await t.call('change_task', { id: '1', action: 'cancel' })).toEqual({ success: false, outcome: 'not_sent', note: SPOKEN_NOT_RUN_NOTE });
        expect(t.task).toHaveBeenCalledTimes(7);
        const typed = turn('search hotels', [], false);
        await typed.call('instant_app_exa_search', { query: 'hotels' });
        expect(typed.instant).toHaveBeenCalledTimes(1);
        expect(waitsForTyping('ask_for_key', {})).toBe(false);
        // Handing a job to another Brick waits for a typed line; looking at it or stopping it does not
        expect(waitsForTyping('brick_work_ask', { name: 'Scout', ask: 'search for flights' })).toBe(true);
        expect(waitsForTyping('brick_work_list', {})).toBe(false);
        expect(waitsForTyping('brick_work_stop', { id: 'w1' })).toBe(false);
        const spoken = turn('Ask Scout to search for flights', []);
        expect(await spoken.call('brick_work_ask', { name: 'Scout', ask: 'search for flights' })).toEqual({ success: false, outcome: 'not_sent', note: SPOKEN_NOT_RUN_NOTE });
    });

    const SERVERS = new Map([
        ['send', { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp', title: 'Send' }],
        ['look', { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp', title: 'Look' }],
    ]);

    /** A real gate over a server whose "send" is set to run right away, and a card surface that records what it was asked. */
    function app(dmSpoken: boolean, checked = true) {
        const memory = MEMORY('Yes, send it', dmSpoken);
        const service = new AIService({ getMemory: () => memory } as never, null!, '');
        const tool = (heading: string) => ({ confirmed: true, heading, fingerprint: 'fp', setting: null });
        const policy = checked
            ? { kind: 'tools', state: 'checked', policyRevision: 4, settings: { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' }, tools: new Map([['send', tool('deletesOrSends')], ['look', tool('looksUp')]]) }
            : { kind: 'tools', state: 'notCheckedYet', tools: new Map() };
        service['toolGate'] = new ToolGate({ read: async () => policy } as never, { check: async () => ({ kind: 'allowed' }) } as never, { canManageBotTools: async () => true });
        const propose = vi.fn(async () => ({ kind: 'waiting', result: { status: 'waiting_for_ok' } }));
        const remembered = vi.fn(async () => true);
        service.useApprovals({ propose, remembered } as never);
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue('done' as never);
        const call = async (name: string) =>
            (await service['executeToolCalls']([{ id: 'c1', name, arguments: '{"to":"ali"}' }], undefined, undefined, SERVERS as never, undefined, undefined, 'b1', 7))[0].result;
        return { call, propose, execute };
    }

    it("asks on its card for an App's action that would run by itself, over any remembered approval", async () => {
        const spoken = app(true);
        await spoken.call('send');
        expect(spoken.execute).not.toHaveBeenCalled();
        expect(spoken.propose).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'send', cardOnly: true, spoken: true, decision: expect.objectContaining({ kind: 'ask', heading: 'deletesOrSends', policyRevision: 4 }) }));
        expect(await spoken.call('look')).toBe('done');
        expect(spoken.propose).toHaveBeenCalledTimes(1);
    });

    it('runs the same action by itself when it was typed', async () => {
        const typed = app(false);
        expect(await typed.call('send')).toBe('done');
        expect(typed.propose).not.toHaveBeenCalled();
    });

    it('uses no App that was never checked, as a voice bot does not', async () => {
        const spoken = app(true, false);
        expect(JSON.stringify(await spoken.call('send'))).toContain("can't be used by voice");
        expect(spoken.execute).not.toHaveBeenCalled();
        expect(await app(false, false).call('send')).toBe('done');
    });
});
