/**
 * A reply that is written again because it repeated itself (#1993, Dev desk read M1). The first try was made for the
 * people who were there as it started; the new try is made for the people who are there as IT starts. When the first
 * try was for a group and the others have left by the new try, the new try is built with everything the bot and that
 * person share. Its pieces must then go to that person only, never to everyone the first try was for.
 */
import { describe, expect, it, vi } from 'vitest';
import { ReplyReaders } from '../client/ReplyReaders';
import { BaseBehavior } from '../behaviors/BaseBehavior';
import type { BehaviorConfig } from '../behaviors/BaseBehavior';

const SPACE = 'bubble-space';
const PLAYER = 7;
const REPLY = `bot-bot-1-player-${PLAYER}-first`;
const now = { alone: () => false, spaceUserIdOf: (playerId: number) => `room-1_${playerId}` };

describe('ReplyReaders: a reply written again', () => {
    it('is decided again from the newest turn: a group first try written again with the person alone goes to them only', () => {
        const readers = new ReplyReaders();
        readers.starts(SPACE, PLAYER, false);
        expect(readers.readerOf(SPACE, REPLY, now)).toBeUndefined();

        // The others left; the new try starts with the person alone, and is built with what only they share with the bot
        readers.starts(SPACE, PLAYER, true);
        readers.startsOver(REPLY);
        expect(readers.readerOf(SPACE, REPLY, now)).toBe('room-1_7');
        // And it stays theirs, whoever comes meanwhile
        readers.starts(SPACE, PLAYER, false);
        expect(readers.readerOf(SPACE, REPLY, now)).toBe('room-1_7');
    });

    it('never becomes wider: a first try for the person alone stays theirs when the new try starts with others there', () => {
        const readers = new ReplyReaders();
        readers.starts(SPACE, PLAYER, true);
        expect(readers.readerOf(SPACE, REPLY, now)).toBe('room-1_7');

        readers.starts(SPACE, PLAYER, false);
        readers.startsOver(REPLY);
        expect(readers.readerOf(SPACE, REPLY, now)).toBe('room-1_7');
    });

    it('keeps a group reply for everyone when the new try is for the group too', () => {
        const readers = new ReplyReaders();
        readers.starts(SPACE, PLAYER, false);
        expect(readers.readerOf(SPACE, REPLY, now)).toBeUndefined();
        readers.starts(SPACE, PLAYER, false);
        readers.startsOver(REPLY);
        expect(readers.readerOf(SPACE, REPLY, now)).toBeUndefined();
    });

    it('does nothing for a reply it does not know', () => {
        const readers = new ReplyReaders();
        readers.startsOver(REPLY);
        expect(readers.knownReaderOf(REPLY)).toBeNull();
    });
});

class TestableBehavior extends BaseBehavior {
    constructor() {
        super({} as BehaviorConfig);
    }
    update(): void {}
    onChatMessage(): Promise<void> {
        return Promise.resolve();
    }
    getConversationMemory(): null {
        return null;
    }
    generateAIResponseStream(): Promise<void> {
        return Promise.resolve();
    }
    regenerate(params: Parameters<BaseBehavior['regenerateOnRepetition']>[0]) {
        return this.regenerateOnRepetition(params);
    }
}

describe('regenerateOnRepetition: who reads the new try', () => {
    /** A bot whose replies are bound to their readers as the real one does it, recording who each piece went to. */
    function botWithReaders() {
        const readers = new ReplyReaders();
        const pieces: Array<{ responseId: string; token: string; isFinal: boolean; final?: string; reader: string | undefined | null }> = [];
        const bot = {
            sendStreamMessage: vi.fn((spaceName: string, responseId: string, token: string, isFinal: boolean, finalContent?: string) => {
                pieces.push({ responseId, token, isFinal, final: finalContent, reader: readers.readerOf(spaceName, responseId, now) });
            }),
            replyStarts: (spaceName: string, playerId: number, alone: boolean) => readers.starts(spaceName, playerId, alone),
            replyStartsOver: (responseId: string) => readers.startsOver(responseId),
            startTyping: vi.fn(),
            stopTyping: vi.fn(),
            getState: () => ({ getPosition: () => ({ x: 0, y: 0 }) }),
        };
        return { bot, pieces, readers };
    }

    it('sends a try made with the person alone to them only, though the first try on the same reply was for a group', async () => {
        const { bot, pieces, readers } = botWithReaders();
        // The first try: A and B are in the bubble, so it is made for both, and its first piece binds the reply to everyone
        readers.starts(SPACE, PLAYER, false);
        bot.sendStreamMessage(SPACE, REPLY, 'You asked that already.', false);
        expect(pieces[0].reader).toBeUndefined();

        // B walked away. The new try starts with A alone (the AI service says so as it starts), and what it writes
        // before any tool round holds what only A and the bot share
        const ai = {
            isRestingLine: () => false,
            generateBotResponseStream: vi.fn(async function* () {
                bot.replyStarts(SPACE, PLAYER, true);
                yield { content: 'Your private notes say ', done: false };
                yield { content: 'the offer is 1,200.', done: false };
                yield { content: '', done: true };
            }),
        };
        const processor = {
            processResponse: vi.fn(() => ({ cleaned: 'Your private notes say the offer is 1,200.', metrics: { repetitionScore: 0.1 } })),
            clearRecentResponses: vi.fn(),
        };
        const behavior = new TestableBehavior();
        behavior.setBot(bot as never);
        behavior.setServices(ai as never, {} as never, undefined, processor as never);

        const result = await behavior.regenerate({
            botId: 'bot-1',
            playerId: PLAYER,
            playerMessage: 'what was the offer?',
            chatInstructions: 'You are a test bot.',
            aiProviderRef: 'provider-1',
            spaceName: SPACE,
            context: '',
            processed: { cleaned: 'You asked that already.', metrics: { repetitionScore: 0.95 } } as never,
            processedMessage: 'You asked that already.',
            fullMessage: 'You asked that already.',
            responseId: REPLY,
            debugLabel: 'Test',
        });

        // The duplicate is blocked for everyone who had it
        const block = pieces.findIndex((p) => p.responseId === REPLY && p.token === '' && !p.isFinal);
        expect(block).toBeGreaterThan(0);
        expect(pieces[block].reader).toBeUndefined();
        // Every piece of the new try goes to A alone
        const newTry = pieces.slice(block + 1);
        expect(newTry.map((p) => p.token).join('')).toBe('Your private notes say the offer is 1,200.');
        expect(newTry.every((p) => p.reader === 'room-1_7')).toBe(true);
        // And so does the reply's last piece, which the caller sends on the id it is handed back
        bot.sendStreamMessage(SPACE, result.responseId, '', true, result.processedMessage);
        expect(pieces[pieces.length - 1]).toMatchObject({ isFinal: true, reader: 'room-1_7' });
    });
});
