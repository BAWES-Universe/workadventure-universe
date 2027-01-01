/**
 * A call with a bot is the person's direct chat with it, out loud (game #2004): a line their game sends into that chat is
 * answered in the call only when the call's own voice heard them say it.
 */
import { describe, expect, it, vi } from 'vitest';
import { newJobCard, rememberNewJobCard } from '../ai/ComputerRequest';
import { BotClient } from '../client/BotClient';
import { BotManager } from '../server/BotManager';
import { AvailabilityStatus } from '@workadventure/messages';
import { CALL_ASK_KEY, rememberingAsks, SAID_WAIT_MS, sayingCallReplies } from '../server/CallReplies';
import { DmReplyService, type DmPerson, type DmReply } from '../server/DmReplyService';
import { callSpaceName, callSpokenOf } from '../../libs/shared-utils/src/Space/callSpaceName';

const person: DmPerson = { matrixUserId: '@sam:example.test', uuid: 'uuid-1', name: 'Sam', isGuest: false };

function setup(heard = true) {
    const say = vi.fn().mockResolvedValue(true);
    const moreWords = vi.fn();
    const done = vi.fn();
    const client = { heardInCall: vi.fn().mockReturnValue(heard), startCallReply: vi.fn(() => ({ say, moreWords, done })) };
    let live: { client: typeof client; spaceName: string } | undefined = { client, spaceName: 'space-1' };
    const calls = {
        callOf: vi.fn((_botId: string, account: string) => (account === 'uuid-1' ? live : undefined)),
        noteCallRoom: vi.fn(),
        hangUpCall: vi.fn(async () => undefined),
    };
    const answer: DmReply = { text: 'It is 3 pm.', media: [], mood: '🙂' };
    const reply = vi.fn().mockResolvedValue(answer);
    const run = sayingCallReplies(calls as never, reply);
    return { run, reply, client, calls, say, moreWords, done, answer, hangUp: () => (live = undefined) };
}

const spoken = { turnId: 't1', words: 'what time is it' };

describe('answers said in a live call', () => {
    it('says the answer to a line the call heard, marks it, and hears of words answered with it', async () => {
        const { run, reply, client, say, moreWords } = setup();
        const answer = await run('b1', person, 'what time is it', [], { spoken });
        expect(client.heardInCall).toHaveBeenCalledWith('space-1', 't1', 'what time is it');
        expect(say).toHaveBeenCalledWith('It is 3 pm.', '🙂');
        expect(answer?.spokenInCall).toBe(true);
        reply.mock.calls[0][4].onMoreWords();
        expect(moreWords).toHaveBeenCalled();
    });

    it('says nothing for a typed line, for words the call never heard, or for someone without a call', async () => {
        const typed = setup();
        expect((await typed.run('b1', person, 'hello', [], {}))?.spokenInCall).toBeUndefined();
        expect(typed.say).not.toHaveBeenCalled();
        const unheard = setup(false);
        expect((await unheard.run('b1', person, 'hello', [], { spoken }))?.spokenInCall).toBeUndefined();
        expect(unheard.say).not.toHaveBeenCalled();
        const other = setup();
        await other.run('b1', { ...person, uuid: 'uuid-2' }, 'what time is it', [], { spoken });
        expect(other.client.heardInCall).not.toHaveBeenCalled();
        expect(other.say).not.toHaveBeenCalled();
    });

    it('says how something they allowed ended, while they are on the call', async () => {
        const { run, say } = setup();
        await run('b1', person, '[The person approved "Send" on the card.]', [], { note: true });
        expect(say).toHaveBeenCalledTimes(1);
    });

    it('says nothing when the person hung up while it was being written, or the answer failed', async () => {
        const gone = setup();
        gone.reply.mockImplementation(async () => {
            gone.hangUp();
            return gone.answer;
        });
        await gone.run('b1', person, 'what time is it', [], { spoken });
        expect(gone.say).not.toHaveBeenCalled();
        const failed = setup();
        failed.reply.mockResolvedValue({ text: '', media: [], failed: true });
        await failed.run('b1', person, 'what time is it', [], { spoken });
        expect(failed.say).not.toHaveBeenCalled();
    });

    it('marks an answer as said only when the voice said it', async () => {
        const { run, say, done } = setup();
        say.mockResolvedValue(false);
        const answer = await run('b1', person, 'what time is it', [], { spoken, roomId: '!a' });
        expect(answer?.spokenInCall).toBeUndefined();
        expect(done).toHaveBeenCalledTimes(1);
    });

    it('does not hold the words back while the voice still waits for the caller\'s audio', async () => {
        vi.useFakeTimers();
        try {
            const { run, say, done } = setup();
            say.mockReturnValue(new Promise<boolean>(() => undefined));
            let answer: DmReply | null | undefined;
            void run('b1', person, 'what time is it', [], { spoken }).then((given) => (answer = given));
            await vi.advanceTimersByTimeAsync(SAID_WAIT_MS - 1);
            expect(answer).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1);
            expect(answer?.text).toBe('It is 3 pm.');
            // Not known to have been said, so it carries no mic mark
            expect(answer?.spokenInCall).toBeUndefined();
            expect(done).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('names what waits for the OK even when the voice is too slow to confirm, or does not say it', async () => {
        vi.useFakeTimers();
        try {
            const { reply, client, say, calls } = setup();
            const run = sayingCallReplies(calls as never, reply, () => 'Gmail: Send Email');
            expect(client).toBeDefined();
            say.mockReturnValueOnce(new Promise<boolean>(() => undefined));
            const late = run('b1', person, 'send it', [], { spoken, roomId: '!a' });
            await vi.advanceTimersByTimeAsync(SAID_WAIT_MS);
            expect(await late).toMatchObject({ callAsk: 'Gmail: Send Email' });
            expect((await late)?.spokenInCall).toBeUndefined();
            reply.mockResolvedValueOnce({ text: 'It needs your OK.', media: [] });
            say.mockResolvedValueOnce(false);
            const unsaid = await run('b1', person, 'send it', [], { spoken, roomId: '!a' });
            expect(unsaid).toMatchObject({ callAsk: 'Gmail: Send Email' });
            expect(unsaid?.spokenInCall).toBeUndefined();
        } finally {
            vi.useRealTimers();
        }
    });

    it('ends the call when the person has reached their reply limit', async () => {
        const { run, reply, calls, say } = setup();
        reply.mockResolvedValue({ text: '', media: [], replyLimit: { limit: 'bot', resetsAt: '2026-10-28T09:05:00.000Z', who: 'member' } });
        await run('b1', person, 'what time is it', [], { spoken });
        expect(calls.hangUpCall).toHaveBeenCalledWith('b1', 'uuid-1');
        expect(say).not.toHaveBeenCalled();
    });

    it('says the answer to a spoken line that waited behind a typed one and was answered with it', async () => {
        const { say, calls } = setup();
        const dm = Object.assign(Object.create(DmReplyService.prototype), {
            queues: new Map(),
            waiting: new Map(),
            replyNow: vi.fn(async (_bot: string, _person: unknown, text: string) => ({ text: `Answer to ${text}`, media: [] })),
        }) as DmReplyService;
        const inCall = sayingCallReplies(calls as never, (...args) => dm.reply(...args));
        const first = dm.reply('b1', person, 'hello');
        const typed = dm.reply('b1', person, 'and the hotel');
        const joined = inCall('b1', person, 'what time is it', [], { spoken });
        const [, together, spokenOne] = await Promise.all([first, typed, joined]);
        expect(say).toHaveBeenCalledTimes(1);
        expect(say).toHaveBeenCalledWith('Answer to and the hotel\nwhat time is it', undefined);
        expect(together?.spokenInCall).toBe(true);
        expect(spokenOne?.answeredTogether).toBe(true);
    });

    it('never answers a line said into a device together with another: each is stopped and said back on its own', async () => {
        const asked: string[] = [];
        const dm = Object.assign(Object.create(DmReplyService.prototype), {
            queues: new Map(),
            waiting: new Map(),
            replyNow: vi.fn(async (_bot: string, _person: unknown, text: string) => {
                asked.push(text);
                return { text: `Answer to ${text}`, media: [] };
            }),
        }) as DmReplyService;
        const device = { via: 'd1:1', device: { heard: {} } };
        const answers = await Promise.all([
            dm.reply('b1', person, 'hello'),
            dm.reply('b1', person, 'delete the old list', [], { ...device }),
            dm.reply('b1', person, 'what time is it', [], { ...device }),
            dm.reply('b1', person, 'and typed after'),
        ]);
        expect(asked).toEqual(['hello', 'delete the old list', 'what time is it', 'and typed after']);
        expect(answers.map((answer) => answer?.answeredTogether)).toEqual([undefined, undefined, undefined, undefined]);
    });
});

describe('the call client', () => {
    const SPACE = callSpaceName({ botId: 'b1', callerUuid: 'uuid-1', callId: 'c1' });

    function callClient() {
        const bot = new BotClient({
            botId: 'b1',
            name: 'Nora',
            roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
            pusherUrl: 'http://play.example.test',
            position: { x: 100, y: 100 },
            viewport: { top: 0, bottom: 600, left: 0, right: 800 },
            characterTextureIds: [],
            callOnly: true,
        });
        const acceptSpoken = vi.fn().mockReturnValue('new');
        const takesMicFrom = vi.fn().mockReturnValue(true);
        const speech = { begin: vi.fn(), restart: vi.fn(), final: vi.fn(), outcome: vi.fn(async () => true), settleUnsent: vi.fn(), isSpeakingTo: vi.fn().mockReturnValue(false) };
        const send = vi.fn();
        const internals = bot as unknown as { spaces: Map<string, string>; callerIds: Map<string, string> };
        Object.assign(bot as unknown as object, { voice: { acceptSpoken, takesMicFrom }, speech, send });
        internals.spaces.set(SPACE, 'call_abc');
        internals.callerIds.set(SPACE, 'room_7');
        return { bot, acceptSpoken, takesMicFrom, speech, send, internals };
    }

    it('takes a stretch of speech once, as the caller said it', () => {
        const { bot, acceptSpoken } = callClient();
        expect(bot.heardInCall(SPACE, 't1', 'hello')).toBe(true);
        expect(acceptSpoken).toHaveBeenCalledWith(SPACE, 'room_7', 't1', 'hello');
        acceptSpoken.mockReturnValue('duplicate');
        expect(bot.heardInCall(SPACE, 't1', 'hello')).toBe(false);
        acceptSpoken.mockReturnValue('unknown');
        expect(bot.heardInCall(SPACE, 't2', 'hello')).toBe(false);
        expect(bot.heardInCall('another', 't1', 'hello')).toBe(false);
    });

    it('says a reply to the caller: the words and mood go into the call, and the voice says them', async () => {
        const { bot, speech, send, internals } = callClient();
        const turn = bot.startCallReply(SPACE)!;
        const responseId = speech.begin.mock.calls[0][0] as string;
        // The number the voice knows them by: a caller from another room has one of this connection's own, not their room's 7
        const number = (bot as unknown as { personNumber(spaceUserId: string): number }).personNumber('room_7');
        expect(number).toBeGreaterThan(1_500_000_000);
        expect(responseId.startsWith(`bot-b1-player-${number}-call-`)).toBe(true);
        turn.moreWords();
        expect(speech.restart).toHaveBeenCalledWith(responseId);
        await expect(turn.say('Hello Sam', '🙂')).resolves.toBe(true);
        expect(send.mock.calls[0][0].message.publicEvent.spaceEvent.event.spaceStreamMessage).toMatchObject({ responseId, finalContent: 'Hello Sam', mood: '🙂', isFinal: true });
        expect(speech.final.mock.calls[0].slice(0, 3)).toEqual([SPACE, responseId, 'Hello Sam']);
        // The call is over: nothing more is said in it
        internals.spaces.delete(SPACE);
        await expect(turn.say('Bye')).resolves.toBe(false);
    });

    it('knows a caller in the bot’s own room by their player number', () => {
        const { bot, speech, internals } = callClient();
        internals.callerIds.set(SPACE, 'http://play.example.test/_/global/maps.example.test/lobby.tmj_7');
        bot.startCallReply(SPACE);
        expect(speech.begin.mock.calls[0][0]).toMatch(/^bot-b1-player-7-call-/);
    });

    it('books what a call used for a caller from another room, also in the last report after the call ended', () => {
        const { bot, speech, internals } = callClient();
        Object.assign(speech, { shutdown: vi.fn() });
        Object.assign((bot as unknown as { voice: object }).voice, { shutdown: vi.fn() });
        const inside = bot as unknown as {
            personNumber(spaceUserId: string): number;
            noteVoiceWho(user: { spaceUserId: string; uuid: string; isLogged: boolean }): void;
            talkerInOwnRoom(player: number): { userId: string; isGuest: boolean } | null;
        };
        inside.noteVoiceWho({ spaceUserId: 'room_7', uuid: 'uuid-1', isLogged: true });
        internals.callerIds.set(SPACE, 'room_7');
        const number = inside.personNumber('room_7');
        expect(inside.talkerInOwnRoom(number)).toEqual({ userId: 'uuid-1', isGuest: false });
        bot.disconnect();
        expect(inside.personNumber('room_7')).toBe(number);
    });

    it('keeps a reply that arrives on hold, and says it after Resume', async () => {
        const { bot, takesMicFrom, speech, send } = callClient();
        takesMicFrom.mockReturnValue(false);
        await expect(bot.startCallReply(SPACE)!.say('It is 3 pm.', '🙂')).resolves.toBe(false);
        expect(send).not.toHaveBeenCalled();
        const inside = bot as unknown as { sayHeldReply(space: string, person: string): void };
        inside.sayHeldReply(SPACE, 'room_7');
        expect(send).not.toHaveBeenCalled();
        takesMicFrom.mockReturnValue(true);
        inside.sayHeldReply(SPACE, 'room_7');
        inside.sayHeldReply(SPACE, 'room_7');
        expect(send).toHaveBeenCalledTimes(1);
        expect(speech.final.mock.calls[0][2]).toBe('It is 3 pm.');
    });

    it('keeps "read it all" with a reply held by a hold, and asks the voice for it after Resume', async () => {
        const { bot, takesMicFrom, speech } = callClient();
        const readItAll = vi.fn();
        Object.assign(speech, { readItAll });
        takesMicFrom.mockReturnValue(false);
        await bot.startCallReply(SPACE)!.say('Here it is.', undefined, true);
        takesMicFrom.mockReturnValue(true);
        (bot as unknown as { sayHeldReply(space: string, person: string): void }).sayHeldReply(SPACE, 'room_7');
        // The number the voice knows the caller by, as in the reply's own id: not their room's 7
        const number = (bot as unknown as { personNumber(spaceUserId: string): number }).personNumber('room_7');
        expect(readItAll).toHaveBeenCalledWith(SPACE, number);
    });

    it('counts the quiet of a call only while nothing is under way and the caller is not on hold', () => {
        vi.useFakeTimers();
        try {
            const { bot, takesMicFrom, speech, internals } = callClient();
            expect(bot.callQuietFor(SPACE)).toBe(0);
            (bot as unknown as { noteCallerIn(space: string, users: unknown[]): void }).noteCallerIn(SPACE, [{ spaceUserId: 'room_7' }]);
            vi.advanceTimersByTime(60_000);
            expect(bot.callQuietFor(SPACE)).toBe(60_000);
            const turn = bot.startCallReply(SPACE)!;
            vi.advanceTimersByTime(600_000);
            expect(bot.callQuietFor(SPACE)).toBe(0);
            turn.done();
            turn.done();
            vi.advanceTimersByTime(1_000);
            expect(bot.callQuietFor(SPACE)).toBe(1_000);
            speech.isSpeakingTo.mockReturnValue(true);
            vi.advanceTimersByTime(600_000);
            expect(bot.callQuietFor(SPACE)).toBe(0);
            speech.isSpeakingTo.mockReturnValue(false);
            takesMicFrom.mockReturnValue(false);
            vi.advanceTimersByTime(600_000);
            expect(bot.callQuietFor(SPACE)).toBe(0);
            takesMicFrom.mockReturnValue(true);
            vi.advanceTimersByTime(2_000);
            expect(bot.callQuietFor(SPACE)).toBe(2_000);
            expect(internals.callerIds.size).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('has no reply to say with nobody on the line', () => {
        const { bot, internals } = callClient();
        internals.callerIds.clear();
        expect(bot.startCallReply(SPACE)).toBeUndefined();
    });
});

describe('the mark on a line of a call', () => {
    it('is read only from the field a call writes', () => {
        expect(callSpokenOf({ v: 1, turnId: 't1' })).toEqual({ turnId: 't1' });
        expect(callSpokenOf({ v: 1 })).toEqual({});
        expect(callSpokenOf({ turnId: 't1' })).toBeUndefined();
        expect(callSpokenOf('t1')).toBeUndefined();
    });
});

describe('an answer that waits for the person\'s OK', () => {
    const ask = { kind: 'approval', title: 'Gmail: Send Email', lines: [{ label: 'to', text: 'Fahad' }, { text: 'Running 15 minutes late' }] };
    const surface = () => ({ send: vi.fn().mockResolvedValue('$card'), say: vi.fn() });

    it('keeps what a new approval card asks, and not a change to it or a question', async () => {
        const cards = surface();
        const asks = rememberingAsks(cards, () => 100);
        await asks.cards.send('b1', '!a', { msgtype: 'm.notice', 'universe.ask': ask });
        await asks.cards.send('b1', '!b', { 'universe.ask': ask, 'm.relates_to': { rel_type: 'm.replace' } });
        await asks.cards.send('b1', '!c', { 'universe.ask': { ...ask, kind: 'question' } });
        expect(asks.since('!a', 100)).toBe('Gmail: Send Email · to Fahad, Running 15 minutes late');
        expect(asks.since('!a', 101)).toBeUndefined();
        expect(asks.since('!b', 0)).toBeUndefined();
        expect(asks.since('!c', 0)).toBeUndefined();
        expect(cards.send).toHaveBeenCalledTimes(3);
    });

    it('copies no more of a card than the notification of a locked phone shows', async () => {
        const asks = rememberingAsks(surface(), () => 100);
        await asks.cards.send('b1', '!a', { 'universe.ask': { ...ask, lines: [{ label: 'body', text: 'x'.repeat(2000) }] } });
        expect(asks.since('!a', 0)).toHaveLength(120);
    });

    it('puts it on the answer said in the call, for the card of this turn only', async () => {
        const { reply, client, answer } = setup();
        const asks = rememberingAsks(surface());
        const calls = { callOf: () => ({ client, spaceName: 'space-1' }), noteCallRoom: vi.fn() };
        const run = sayingCallReplies(calls as never, reply, asks.since);
        reply.mockImplementationOnce(async () => {
            await asks.cards.send('b1', '!a', { 'universe.ask': ask });
            return answer;
        });
        expect((await run('b1', person, 'send it', [], { spoken, roomId: '!a' }))?.callAsk).toContain('Gmail: Send Email');
        reply.mockResolvedValueOnce({ text: 'Sure.', media: [] });
        await new Promise((resolve) => setTimeout(resolve, 2));
        expect((await run('b1', person, 'thanks', [], { spoken, roomId: '!a' }))?.callAsk).toBeUndefined();
        expect(CALL_ASK_KEY).toBe('net.bawes.universe.call_ask');
    });
});

describe('a question asked out loud before an action', () => {
    const question = 'I\'ll do this: Send Email. To: ali@example.com. Shall I go ahead?';

    function asking(verdict: unknown, whole = true) {
        const t = setup();
        const heardWhole = vi.fn().mockResolvedValue(whole);
        t.client.startCallReply.mockReturnValue({ say: t.say, moreWords: t.moreWords, done: t.done, heardWhole } as never);
        Object.assign(t.client, { spokenStartInCall: vi.fn().mockReturnValue(1234) });
        const asks = { spokenAnswer: vi.fn().mockResolvedValue(verdict), spokenQuestion: vi.fn().mockReturnValue(question), questionHeard: vi.fn() };
        t.reply.mockResolvedValue({ text: question, media: [] });
        const run = sayingCallReplies(t.calls as never, t.reply, undefined, asks);
        const speak = (hooks: object = { spoken, roomId: '!a' }) => run('b1', person, spoken.words, [], hooks);
        return { ...t, asks, heardWhole, speak };
    }

    it('counts as asked only once the voice played it whole', async () => {
        const whole = asking('none');
        await whole.speak();
        await Promise.resolve();
        expect(whole.heardWhole).toHaveBeenCalledWith(question);
        expect(whole.asks.questionHeard).toHaveBeenCalledWith('b1', '!a', person, question);
        const cut = asking('none', false);
        await cut.speak();
        await Promise.resolve();
        expect(cut.asks.questionHeard).not.toHaveBeenCalled();
    });

    it('takes the line for the question with when it began, and keeps a yes from the model', async () => {
        const t = asking('yes');
        expect(await t.speak()).toEqual({ text: '', media: [], answeredTogether: true });
        expect(t.asks.spokenAnswer).toHaveBeenCalledWith('b1', '!a', person, spoken.words, { startedAt: 1234 });
        expect(t.reply).not.toHaveBeenCalled();
        expect(t.say).not.toHaveBeenCalled();
    });

    it('passes on what the worker heard of the line', async () => {
        const t = asking('yes');
        const spokenSpeechInCall = vi.fn().mockReturnValue({ speech: 'none', speechReported: true });
        Object.assign(t.client, { spokenSpeechInCall });
        await t.speak();
        expect(spokenSpeechInCall).toHaveBeenCalledWith('space-1', 't1');
        expect(t.asks.spokenAnswer).toHaveBeenCalledWith('b1', '!a', person, spoken.words, { startedAt: 1234, speech: 'none', speechReported: true });
    });

    it('sends the new job card after a question asked again', async () => {
        const newJob = { title: 'Find flights', ask: true, sayYes: true };
        const t = asking({ again: question, newJob });
        expect(await t.speak()).toMatchObject({ text: question, newJob });
        expect(t.reply).not.toHaveBeenCalled();
    });

    it('sends the new job card left to a tap after the answer to their line, under the key of the first card', async () => {
        const offer = { title: 'Find flights', ask: true };
        rememberNewJobCard('!a', offer.title);
        newJobCard('!a', offer.title)!.key = 'first-key';
        const t = asking({ newJobAgain: offer });
        const answer = await t.speak();
        expect(t.reply.mock.calls[0][4]).toMatchObject({ cardAfter: true });
        expect(answer).toMatchObject({ text: question, newJob: offer });
        expect(answer?.newJobSending).toBeUndefined();
        expect(newJobCard('!a', offer.title)).toEqual({ key: 'first-key' });
    });

    it.each([
        ['the same job keeps its key', 'Find flights', 0],
        ['another job is a card of its own', 'Find hotels', 1],
    ])('takes the card the answer itself brings: %s', async (_what, title, sent) => {
        const t = asking({ newJobAgain: { title: 'Find flights', ask: true } });
        const newJobSending = vi.fn();
        t.reply.mockResolvedValue({ text: 'Here.', media: [], newJob: { title, ask: true, sayYes: true }, newJobSending });
        const answer = await t.speak();
        expect(answer?.newJob).toEqual({ title, ask: true, sayYes: true });
        answer?.newJobSending?.();
        expect(newJobSending).toHaveBeenCalledTimes(sent);
    });

    it('does not answer the line that card follows together with others', async () => {
        const { calls } = setup();
        const dm = Object.assign(Object.create(DmReplyService.prototype), {
            queues: new Map(),
            waiting: new Map(),
            replyNow: vi.fn(async (_bot: string, _person: unknown, text: string) => ({ text: `Answer to ${text}`, media: [] })),
        }) as DmReplyService;
        const asks = { spokenAnswer: vi.fn().mockResolvedValue({ newJobAgain: { title: 'Find flights' } }), spokenQuestion: vi.fn(), questionHeard: vi.fn() };
        const inCall = sayingCallReplies(calls as never, (...args) => dm.reply(...args), undefined, asks);
        const first = dm.reply('b1', person, 'hello');
        const typed = dm.reply('b1', person, 'and the hotel');
        const after = inCall('b1', person, 'what time is it', [], { spoken, roomId: '!a' });
        const [, , answer] = await Promise.all([first, typed, after]);
        expect(answer).toMatchObject({ text: 'Answer to what time is it', newJob: { title: 'Find flights' } });
    });

    it('never takes a typed line or a note from the server as an answer', async () => {
        const t = asking('yes');
        await t.speak({ roomId: '!a' });
        await t.speak({ roomId: '!a', note: true });
        expect(t.asks.spokenAnswer).not.toHaveBeenCalled();
        expect(t.reply).toHaveBeenCalledTimes(2);
    });
});

describe('a caller someone walked up to', () => {
    const bot = (userIds: number[], availabilityStatus: AvailabilityStatus = AvailabilityStatus.ONLINE, connected = true) => {
        const client = Object.create(BotClient.prototype) as BotClient;
        Object.assign(client, { connected, config: { roomUrl: 'room-company' }, players: new Map([[7, { userId: 7, uuid: 'uuid-1', availabilityStatus }]]), bubbles: new Map([[1, userIds]]) });
        return client;
    };
    const manager = (...clients: BotClient[]) => {
        const bots = Object.create(BotManager.prototype) as BotManager;
        Object.assign(bots, { bots: new Map(clients.map((client, at) => [`b${at}`, { client }])) });
        return bots;
    };

    it('counts as in company where no bot can see them', () => {
        expect(manager().callerInCompany('uuid-1')).toBe(true);
        expect(manager(bot([8, 9])).callerInCompany('uuid-2')).toBe(true);
        // A bot that lost its connection holds what it saw before, which says nothing of now
        expect(manager(bot([], AvailabilityStatus.ONLINE, false)).callerInCompany('uuid-1')).toBe(true);
    });

    it('is alone only where a bot sees them with nobody', () => {
        expect(manager(bot([])).callerInCompany('uuid-1')).toBe(false);
        expect(manager(bot([8, 9])).callerInCompany('uuid-1')).toBe(false);
        expect(manager(bot([]), bot([7, 8])).callerInCompany('uuid-1')).toBe(true);
    });

    it.each([AvailabilityStatus.JITSI, AvailabilityStatus.BBB, AvailabilityStatus.LIVEKIT, AvailabilityStatus.SPEAKER, AvailabilityStatus.LISTENER])('counts a meeting or a stage as company (%s)', (status) => {
        expect(manager(bot([], status)).callerInCompany('uuid-1')).toBe(true);
    });

    it('is seen in company only when another person is in their bubble', () => {
        expect(bot([7, 8]).seesInCompany('uuid-1')).toBe(true);
        expect(bot([7]).seesInCompany('uuid-1')).toBe(false);
        expect(bot([8, 9]).seesInCompany('uuid-1')).toBe(false);
        expect(bot([7, 8]).seesInCompany('uuid-2')).toBe(false);
    });

    it.each([true, false])('tells the question asked aloud so (%s)', async (company) => {
        const t = setup();
        const asks = { spokenAnswer: vi.fn().mockResolvedValue('none'), spokenQuestion: vi.fn(), questionHeard: vi.fn() };
        const run = sayingCallReplies({ ...t.calls, callerInCompany: () => company } as never, t.reply, undefined, asks as never);
        await run('b1', person, 'yes', [], { spoken: { turnId: 't1', words: 'yes' }, roomId: '!a' });
        expect(asks.spokenAnswer.mock.calls[0][4].company).toBe(company ? true : undefined);
    });
});
