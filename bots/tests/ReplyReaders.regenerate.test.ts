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
            replyBelongsTo: (spaceName: string, responseId: string, alone: boolean) => readers.belongsTo(spaceName, responseId, alone, now),
            replyReaderOf: (responseId: string) => readers.knownReaderOf(responseId),
            othersWith: vi.fn((): string[] | undefined => []),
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
            replyTurnOf: () => undefined,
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

/** A stream as the AI service makes it: it says who its reply is for as it starts, before its first chunk (see AIService.replyTurnOf). */
function turnStreams() {
    const turns = new WeakMap<object, { alone?: boolean }>();
    const make = (decide: () => boolean, body: () => AsyncGenerator<{ content: string; done: boolean; reset?: boolean }>, onStart?: (alone: boolean) => void) => {
        const turn: { alone?: boolean } = {};
        const stream = (async function* () {
            turn.alone = decide();
            onStart?.(turn.alone);
            yield* body();
        })();
        turns.set(stream, turn);
        return stream;
    };
    return { make, replyTurnOf: (stream: object) => turns.get(stream) };
}

class LoopBehavior extends TestableBehavior {
    /** The loop every behaviour runs over its stream: a new reply id after a tool round, each piece into the id in use. */
    async run(stream: AsyncIterable<{ content: string; done: boolean; reset?: boolean }>, firstId: string) {
        let responseId = firstId;
        let n = 0;
        for await (const chunk of this.withToolSteps(stream as never, SPACE, 'bot-1', PLAYER, undefined, () => responseId)) {
            if (chunk.reset) {
                responseId = `bot-bot-1-player-${PLAYER}-rotated-${++n}`;
                continue;
            }
            if (chunk.content) this.bot?.sendStreamMessage(SPACE, responseId, chunk.content, false);
            if (chunk.done) {
                this.bot?.sendStreamMessage(SPACE, responseId, '', true, 'final');
                break;
            }
        }
    }
}

describe('each reply id is bound to its own turn (#1993, Opus read of #2217: R1, R2)', () => {
    function setup() {
        const readers = new ReplyReaders();
        let alone = true;
        const pieces: Array<{ responseId: string; token: string; isFinal: boolean; reader: string | undefined | null }> = [];
        const bot = {
            sendStreamMessage: vi.fn((spaceName: string, responseId: string, token: string, isFinal: boolean) => {
                pieces.push({ responseId, token, isFinal, reader: readers.readerOf(spaceName, responseId, { alone: () => alone, spaceUserIdOf: now.spaceUserIdOf }) });
            }),
            replyBelongsTo: (spaceName: string, responseId: string, isAlone: boolean) => readers.belongsTo(spaceName, responseId, isAlone, now),
            getState: () => ({ getPosition: () => ({ x: 0, y: 0 }) }),
        };
        const streams = turnStreams();
        const behavior = new LoopBehavior();
        behavior.setBot(bot as never);
        behavior.setServices({ replyTurnOf: streams.replyTurnOf } as never, {} as never);
        return { readers, pieces, streams, behavior, setAlone: (value: boolean) => (alone = value) };
    }

    it('R1: the asker leaves during a tool round and someone else is there: the rest of their private reply reaches nobody else', async () => {
        const t = setup();
        let leave!: () => void;
        const left = new Promise<void>((resolve) => (leave = resolve));
        const stream = t.streams.make(
            () => true,
            async function* () {
                yield { content: 'Let me read your page.', done: false };
                yield { content: '', done: false, reset: true };
                // The tool round: A walks out and B walks in meanwhile
                await left;
                yield { content: 'Your Salary plan says 1,200.', done: false };
                yield { content: '', done: true };
            },
            (alone) => t.readers.starts(SPACE, PLAYER, alone)
        );
        const run = t.behavior.run(stream, `bot-bot-1-player-${PLAYER}-first`);
        await Promise.resolve();
        t.readers.personLeft(SPACE, PLAYER);
        t.setAlone(false);
        leave();
        await run;

        const after = t.pieces.filter((p) => p.responseId.includes('rotated'));
        expect(after.map((p) => p.token).join('')).toBe('Your Salary plan says 1,200.');
        expect(after.every((p) => p.reader === 'room-1_7')).toBe(true);
    });

    it('R2: a greeting made with the person alone stays theirs when their own chat message starts a group turn before its first word', async () => {
        const t = setup();
        let speak!: () => void;
        const firstWord = new Promise<void>((resolve) => (speak = resolve));
        const greeting = t.streams.make(
            () => true,
            async function* () {
                await firstWord;
                yield { content: 'Welcome back! Did the salary talk go well?', done: false };
                yield { content: '', done: true };
            },
            (alone) => t.readers.starts(SPACE, PLAYER, alone)
        );
        const run = t.behavior.run(greeting, `bot-bot-1-greeting-player-${PLAYER}-hello`);
        await Promise.resolve();
        // B steps in and A types "hi": A's chat turn starts for the group, overwriting the person's mark
        t.setAlone(false);
        t.readers.starts(SPACE, PLAYER, false);
        speak();
        await run;

        expect(t.pieces.length).toBeGreaterThan(0);
        expect(t.pieces.every((p) => p.reader === 'room-1_7')).toBe(true);
    });

    it('P1: never binds an id the reply moved on from with nothing written, so a tool-first reply leaves nothing behind', async () => {
        const t = setup();
        const stream = t.streams.make(
            () => true,
            async function* () {
                // Two tool rounds before any text
                yield { content: '', done: false, reset: true };
                yield { content: '', done: false, reset: true };
                yield { content: 'Here you go.', done: false };
                yield { content: '', done: true };
            },
            (alone) => t.readers.starts(SPACE, PLAYER, alone)
        );
        await t.behavior.run(stream, `bot-bot-1-player-${PLAYER}-first`);
        // Neither the first id nor the one after the first round was written: neither is kept
        expect(t.readers.knownReaderOf(`bot-bot-1-player-${PLAYER}-first`)).toBeNull();
        expect(t.readers.knownReaderOf(`bot-bot-1-player-${PLAYER}-rotated-1`)).toBeNull();
        // The one that was written is bound to its reader, and its last piece went out
        expect(t.readers.knownReaderOf(`bot-bot-1-player-${PLAYER}-rotated-2`)).toBe('room-1_7');
        expect(t.pieces.every((p) => p.reader === 'room-1_7')).toBe(true);
        expect(t.pieces.at(-1)).toMatchObject({ isFinal: true });
    });

    it('P1: thousands of tool-first replies in a space the bot stays in never stop it answering', async () => {
        const t = setup();
        for (let i = 0; i < 3100; i++) {
            const stream = t.streams.make(
                () => true,
                async function* () {
                    yield { content: '', done: false, reset: true };
                    yield { content: '', done: true };
                }
            );
            await t.behavior.run(stream, `bot-bot-1-player-${PLAYER}-tool-first-${i}`);
        }
        t.readers.starts(SPACE, 9, false);
        expect(t.readers.readerOf(SPACE, 'bot-bot-1-player-9-public', now)).toBeUndefined();
    });

    it('binds the steps line of a private reply to the same answer, so a newer group turn cannot send it to everyone (Opus L2)', async () => {
        const t = setup();
        let go!: () => void;
        const later = new Promise<void>((resolve) => (go = resolve));
        const song = { id: 'a', doing: 'Read your page', done: 'Read your page', group: 'tool:read' };
        const stream = t.streams.make(
            () => true,
            async function* () {
                await later;
                yield { content: '', done: false, reset: true, toolNames: ['read'], toolSteps: [song] } as never;
                yield { content: '', done: false, toolStepResults: [{ id: 'a', ok: true }] } as never;
                yield { content: 'Done.', done: false };
                yield { content: '', done: true };
            },
            (alone) => t.readers.starts(SPACE, PLAYER, alone)
        );
        const run = t.behavior.run(stream, `bot-bot-1-player-${PLAYER}-first`);
        await Promise.resolve();
        // Someone walks up and the person's own next message starts a group turn: the steps line is still part of the private reply
        t.setAlone(false);
        t.readers.starts(SPACE, PLAYER, false);
        go();
        await run;
        const lines = t.pieces.filter((p) => p.responseId.includes('-steps-'));
        expect(lines.length).toBeGreaterThan(0);
        expect(lines.every((p) => p.reader === 'room-1_7')).toBe(true);
    });

    it('binds a group turn\'s replies to everyone there, whatever a newer turn for the same person says', async () => {
        const t = setup();
        t.setAlone(false);
        let go!: () => void;
        const later = new Promise<void>((resolve) => (go = resolve));
        const stream = t.streams.make(
            () => false,
            async function* () {
                await later;
                yield { content: 'Hello both of you.', done: false };
                yield { content: '', done: true };
            },
            (alone) => t.readers.starts(SPACE, PLAYER, alone)
        );
        const run = t.behavior.run(stream, `bot-bot-1-player-${PLAYER}-group`);
        await Promise.resolve();
        t.readers.starts(SPACE, PLAYER, true);
        go();
        await run;
        expect(t.pieces.every((p) => p.reader === undefined)).toBe(true);
    });
});

describe('regenerateOnRepetition: what the new try is told it just said (#1993, Opus read of #2217: R3)', () => {
    function regenerateWith(others: string[] | undefined, firstReader: 'alone' | 'group') {
        const readers = new ReplyReaders();
        readers.starts(SPACE, PLAYER, firstReader === 'alone');
        readers.readerOf(SPACE, REPLY, now);
        const bot = {
            sendStreamMessage: vi.fn((spaceName: string, responseId: string) => void readers.readerOf(spaceName, responseId, now)),
            replyStartsOver: (responseId: string) => readers.startsOver(responseId),
            replyReaderOf: (responseId: string) => readers.knownReaderOf(responseId),
            othersWith: () => others,
            startTyping: vi.fn(),
            stopTyping: vi.fn(),
            getState: () => ({ getPosition: () => ({ x: 0, y: 0 }) }),
        };
        const ai = {
            isRestingLine: () => false,
            replyTurnOf: () => undefined,
            // Every try repeats itself again, so the fallback line is asked for too
            generateBotResponseStream: vi.fn(async function* () {
                yield { content: 'Your Salary plan says 1,200.', done: false };
                yield { content: '', done: true };
            }),
            quickGenerate: vi.fn(async (..._args: unknown[]) => 'Something new.'),
        };
        const processor = {
            processResponse: vi.fn(() => ({ cleaned: 'Your Salary plan says 1,200.', metrics: { repetitionScore: 0.95 } })),
            clearRecentResponses: vi.fn(),
        };
        const behavior = new TestableBehavior();
        behavior.setBot(bot as never);
        behavior.setServices(ai as never, {} as never, undefined, processor as never);
        return {
            ai,
            run: () =>
                behavior.regenerate({
                    botId: 'bot-1',
                    playerId: PLAYER,
                    playerMessage: 'what was the offer?',
                    chatInstructions: 'You are a test bot.',
                    aiProviderRef: 'provider-1',
                    spaceName: SPACE,
                    context: '',
                    processed: { cleaned: 'Your Salary plan says 1,200.', metrics: { repetitionScore: 0.95 } } as never,
                    processedMessage: 'Your Salary plan says 1,200.',
                    fullMessage: 'Your Salary plan says 1,200.',
                    responseId: REPLY,
                    debugLabel: 'Test',
                }),
        };
    }
    const prompts = (ai: { generateBotResponseStream: ReturnType<typeof vi.fn> }) => ai.generateBotResponseStream.mock.calls.map((call) => String(call[3]));

    it('never quotes a private first try to a new try made with someone else here', async () => {
        const t = regenerateWith(['room-1_9'], 'alone');
        await t.run();
        expect(prompts(t.ai).length).toBeGreaterThan(0);
        for (const prompt of prompts(t.ai)) expect(prompt).not.toContain('1,200');
        expect(prompts(t.ai)[0]).toContain('DO NOT repeat');
    });

    it('does not quote it when nobody can tell who is here', async () => {
        const t = regenerateWith(undefined, 'alone');
        await t.run();
        for (const prompt of prompts(t.ai)) expect(prompt).not.toContain('1,200');
    });

    it('still quotes it when the person is alone with the bot, and to the last line of a reply for them alone', async () => {
        const t = regenerateWith([], 'alone');
        await t.run();
        // The quote goes along as the version the stream uses once it knows nobody else reads the reply (Opus L1: the stream decides it)
        expect(prompts(t.ai)[0]).not.toContain('1,200');
        expect(String((t.ai.generateBotResponseStream.mock.calls[0] as unknown[])[19])).toContain('You just said "Your Salary plan says 1,200."');
        expect(String((t.ai.generateBotResponseStream.mock.calls[0] as unknown[])[19])).toContain('DO NOT repeat');
        expect(String(t.ai.quickGenerate.mock.calls[0][2])).toContain('1,200');
    });

    it('never quotes it into the last line of a reply that goes to everyone', async () => {
        const t = regenerateWith([], 'group');
        await t.run();
        expect(t.ai.quickGenerate).toHaveBeenCalled();
        expect(String(t.ai.quickGenerate.mock.calls[0][2])).not.toContain('1,200');
    });
});

describe('ReplyReaders.belongsTo (Opus L2 on #2217)', () => {
    it('keeps the reader a reply was bound to when a later turn says everyone', () => {
        const readers = new ReplyReaders();
        readers.belongsTo(SPACE, REPLY, true, now);
        expect(readers.knownReaderOf(REPLY)).toBe('room-1_7');
        readers.belongsTo(SPACE, REPLY, false, now);
        expect(readers.knownReaderOf(REPLY)).toBe('room-1_7');
    });

    it('keeps a reply private that was decided for one person whose id in the space was not known yet', () => {
        const readers = new ReplyReaders();
        let known: string | undefined;
        const later = { spaceUserIdOf: () => known };
        // For the person alone, but they cannot be named yet: nothing is bound, and it is held as private
        readers.belongsTo(SPACE, REPLY, true, later);
        expect(readers.knownReaderOf(REPLY)).toBeNull();
        // A newer turn says everyone: it is still private, and once the person can be named it is theirs
        readers.belongsTo(SPACE, REPLY, false, later);
        expect(readers.knownReaderOf(REPLY)).toBeNull();
        known = 'room-1_7';
        readers.belongsTo(SPACE, REPLY, false, later);
        expect(readers.knownReaderOf(REPLY)).toBe('room-1_7');
    });
});
