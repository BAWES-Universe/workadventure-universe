/**
 * A call is the person's chat out loud (game #2004), but speech is misheard and overheard: a line said in a call never agrees to
 * anything that pays, neither as a "yes" nor as a "try again". A tap or a typed reply does, as before.
 */
import { describe, expect, it, vi } from 'vitest';
import { blockedComputerCall, computerRequest, rememberComputerOffer, SPOKEN_CONSENT_NOTE, unavailableForRequest } from '../ai/ComputerRequest';
import { newControlState, startControlTurn } from '../ai/ComputerControlTools';
import { AIService } from '../ai/AIService';
import { DmReplyService } from '../server/DmReplyService';
import type { BotPlayerMemory } from '../memory/ConversationMemory';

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
    it.each(['Yes.', 'ok', 'Sure', 'Yes, please.', 'Yeah go ahead', 'Go ahead.', 'Sounds good', 'نعم', 'تمام'])('"%s" accepts no offer, and the model cannot start one with it', (words) => {
        const chat = offered(words, true);
        const request = computerRequest(chat.memory);
        expect(request.offer).toBeUndefined();
        expect(request.assent).toBe(true);
        expect(unavailableForRequest(request, 'use_computer')).toBe(true);
        expect(blockedComputerCall(request, 'use_computer', start, chat.memory)).toBe(SPOKEN_CONSENT_NOTE);
    });

    it('leaves the offer for a typed yes, which accepts it as before', () => {
        const chat = offered('Yes.', true);
        computerRequest(chat.memory);
        chat.again('yes', true);
        const request = computerRequest(chat.memory);
        expect(request.offer).toBe('book the hotel');
        expect(blockedComputerCall(request, 'use_computer', start, chat.memory)).toBeUndefined();
    });

    it('neither retries, picks, carries a paused job on nor answers a job with it', () => {
        const retry = computerRequest(offered('Try again', true).memory);
        expect(blockedComputerCall(retry, 'use_computer', { ...start, try_again: true }, undefined)).toBe(SPOKEN_CONSENT_NOTE);
        const yes = computerRequest(offered('yes', true).memory);
        expect(blockedComputerCall(yes, 'resume_computer_job', {}, undefined)).toBe(SPOKEN_CONSENT_NOTE);
        expect(blockedComputerCall(yes, 'tell_computer_job', {}, undefined)).toBe(SPOKEN_CONSENT_NOTE);
        const typed = computerRequest(offered('Try again', false).memory);
        expect(blockedComputerCall(typed, 'use_computer', { ...start, try_again: true }, undefined)).toBeUndefined();
    });

    it('still takes an ordinary spoken request, and a spoken answer to a job that is no plain yes', () => {
        const memory = { dmSpoken: true, dmRoomId: 'dm', conversationHistory: [{ sender: 'person', message: 'Ok find me flights to Dubai', timestamp: AT }] } as unknown as BotPlayerMemory;
        const request = computerRequest(memory);
        expect(request.assent).toBe(false);
        expect(blockedComputerCall(request, 'use_computer', { job: 'Flights' }, memory)).toBeUndefined();
        expect(blockedComputerCall(request, 'tell_computer_job', {}, memory)).toBeUndefined();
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
