/**
 * A call with a bot is the person's direct chat with it, out loud (game #2004): a line their game sends into that chat is
 * answered in the call only when the call's own voice heard them say it.
 */
import { describe, expect, it, vi } from 'vitest';
import { BotClient } from '../client/BotClient';
import { sayingCallReplies } from '../server/CallReplies';
import type { DmPerson, DmReply } from '../server/DmReplyService';
import { callSpaceName, callSpokenOf } from '../../libs/shared-utils/src/Space/callSpaceName';

const person: DmPerson = { matrixUserId: '@sam:example.test', uuid: 'uuid-1', name: 'Sam', isGuest: false };

function setup(heard = true) {
    const say = vi.fn().mockReturnValue(true);
    const moreWords = vi.fn();
    const client = { heardInCall: vi.fn().mockReturnValue(heard), startCallReply: vi.fn(() => ({ say, moreWords })) };
    let live: { client: typeof client; spaceName: string } | undefined = { client, spaceName: 'space-1' };
    const calls = { callOf: vi.fn((_botId: string, account: string) => (account === 'uuid-1' ? live : undefined)) };
    const answer: DmReply = { text: 'It is 3 pm.', media: [], mood: '🙂' };
    const reply = vi.fn().mockResolvedValue(answer);
    const run = sayingCallReplies(calls as never, reply);
    return { run, reply, client, say, moreWords, answer, hangUp: () => (live = undefined) };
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
        const speech = { begin: vi.fn(), restart: vi.fn(), final: vi.fn() };
        const send = vi.fn();
        const internals = bot as unknown as { spaces: Map<string, string>; callerIds: Map<string, string> };
        Object.assign(bot as unknown as object, { voice: { acceptSpoken }, speech, send });
        internals.spaces.set(SPACE, 'call_abc');
        internals.callerIds.set(SPACE, 'room_7');
        return { bot, acceptSpoken, speech, send, internals };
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

    it('says a reply to the caller: the words and mood go into the call, and the voice says them', () => {
        const { bot, speech, send, internals } = callClient();
        const turn = bot.startCallReply(SPACE)!;
        const responseId = speech.begin.mock.calls[0][0] as string;
        expect(responseId).toMatch(/^bot-b1-player-7-call-/);
        turn.moreWords();
        expect(speech.restart).toHaveBeenCalledWith(responseId);
        expect(turn.say('Hello Sam', '🙂')).toBe(true);
        expect(send.mock.calls[0][0].message.publicEvent.spaceEvent.event.spaceStreamMessage).toMatchObject({ responseId, finalContent: 'Hello Sam', mood: '🙂', isFinal: true });
        expect(speech.final.mock.calls[0].slice(0, 3)).toEqual([SPACE, responseId, 'Hello Sam']);
        // The call is over: nothing more is said in it
        internals.spaces.delete(SPACE);
        expect(turn.say('Bye')).toBe(false);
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
