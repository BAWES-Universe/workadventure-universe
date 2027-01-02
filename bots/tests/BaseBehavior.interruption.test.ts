/**
 * Tests for BaseBehavior interruption routing — the mid-stream conversation
 * state machine (PR #352) and the review-fix invariants:
 *
 *  - cancel: aborts stream, clears queue + pending answers, acks the player
 *  - update: aborts stream, KEEPS acknowledged queued messages (fix), clears
 *    only pending one-shot answers, stores pendingUpdateMessage
 *  - answer: stores the one-shot answer, does not enqueue a duplicate
 *  - queue: enqueues FIFO, sends the LLM ack; nothing is dropped after three (#315)
 *  - finishGeneration: stale calls (generation advanced) are ignored
 *  - flushMessageQueue: does not drop a message when a generation is active
 *  - abortCurrentStream: finalizes the active bubble id, not a phantom one
 */
import { playerOfReply } from '../client/ReplyReaders';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { ALREADY_FINISHED_LINE, BaseBehavior, BUSY_LINE } from '../behaviors/BaseBehavior';
import type { BehaviorConfig } from '../behaviors/BaseBehavior';
import { ConversationMemory } from '../memory/ConversationMemory';

class TestableBehavior extends BaseBehavior {
    constructor() {
        super({} as BehaviorConfig);
    }
    update(_deltaTime: number): void {}
    onChatMessage(): Promise<void> { return Promise.resolve(); }
    getConversationMemory(_playerId: number): any { return null; }
    generateAIResponseStream(): Promise<void> { return Promise.resolve(); }

    testStartGeneration(senderId: number, spaceName: string): void {
        this.startGeneration(senderId, spaceName);
    }
    testHandleInterruption(
        senderId: number,
        originalMessage: string,
        augmentedMessage: string,
        place?: number
    ): Promise<'queued' | 'cancelled' | 'proceed'> {
        return this.handleInterruption(senderId, originalMessage, augmentedMessage, undefined, undefined, undefined, undefined, undefined, undefined, place);
    }
    testPlaceInLine(senderId: number): number | undefined {
        return this.placeInLine(senderId);
    }
    testLeaveLine(senderId: number, place: number | undefined): void {
        this.leaveLine(senderId, place);
    }
    testFinishGeneration(senderId: number, aborted: boolean, expectedGen?: number): void {
        this.finishGeneration(senderId, aborted, expectedGen);
    }
    testFlushMessageQueue(senderId: number): void {
        this.flushMessageQueue(senderId);
    }
    testAbortCurrentStream(senderId: number): string | undefined {
        return this.abortCurrentStream(senderId);
    }
    testTrackActiveResponseId(senderId: number, responseId: string): void {
        this.trackActiveResponseId(senderId, responseId);
    }
    testRegenerateOnRepetition(params: {
        botId: string;
        playerId: number;
        playerMessage: string;
        chatInstructions: string;
        aiProviderRef: string;
        spaceName: string;
        context: string;
        abortSignal?: AbortSignal;
        processed: any;
        processedMessage: string;
        fullMessage: string;
        responseTime?: number;
        tokenUsage?: { prompt: number; completion: number; total: number };
        responseId: string;
        debugLabel: string;
        channel?: 'world' | 'dm';
        toolTimeoutSeconds?: number | null;
    }): Promise<{ processed: any; processedMessage: string; responseId: string }> {
        return this.regenerateOnRepetition(params);
    }
    getState(senderId: number): any {
        return (this as any).activeConversations.get(senderId);
    }
}

function createBotMock() {
    return {
        sendStreamMessage: vi.fn(),
        sendWriting: vi.fn(),
        startTyping: vi.fn(),
        stopTyping: vi.fn(),
        getBotId: vi.fn(() => 'bot-1'),
        getFullConfig: vi.fn(() => ({
            aiProviderRef: 'provider-1',
            chatInstructions: 'You are a test bot.',
        })),
        // setBot() reads the bot's current position to seed movement tracking
        getState: vi.fn(() => ({ getPosition: () => ({ x: 0, y: 0 }) })),
    };
}

function createAiMock() {
    return {
        quickClassify: vi.fn(),
        quickGenerate: vi.fn(),
        generateBotResponseStream: vi.fn(),
        isRestingLine: vi.fn((_text: string) => false),
    };
}

describe('BaseBehavior interruption routing', () => {
    let behavior: TestableBehavior;
    let bot: ReturnType<typeof createBotMock>;
    let ai: ReturnType<typeof createAiMock>;
    const SENDER = 42;
    const SPACE = 'test-space';

    beforeEach(() => {
        vi.clearAllMocks();
        behavior = new TestableBehavior();
        bot = createBotMock();
        ai = createAiMock();
        behavior.setBot(bot as any);
        behavior.setServices(ai as any, {} as any);
    });

    it('cancel: aborts the stream, clears queue/answers, and acks the player', async () => {
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify.mockResolvedValueOnce({ action: 'cancel', message: 'stopping now' });

        const action = await behavior.testHandleInterruption(SENDER, 'leave it', 'leave it');

        expect(action).toBe('cancelled');
        const state = behavior.getState(SENDER);
        // finishGeneration on cancel nulls the controller — generation is done
        expect(state.abortController).toBeUndefined();
        expect(state.isGenerating).toBe(false);
        expect(state.messageQueue).toHaveLength(0);
        expect(state.pendingAnswers).toHaveLength(0);
        // abort finalize + cancel ack both go through sendStreamMessage
        const streamCalls = bot.sendStreamMessage.mock.calls;
        const ackCall = streamCalls.find((c: any[]) => c[4] === 'stopping now');
        expect(ackCall).toBeTruthy();
    });

    it('update: keeps acknowledged queued messages, drops only pending answers', async () => {
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify
            .mockResolvedValueOnce({ action: 'queue', message: 'got it' })   // msg1 -> queue
            .mockResolvedValueOnce({ action: 'queue', message: 'got it' })   // msg2 -> queue
            .mockResolvedValueOnce({ action: 'update', message: 'changing' }); // correction

        await behavior.testHandleInterruption(SENDER, 'msg1', 'msg1');
        await behavior.testHandleInterruption(SENDER, 'msg2', 'msg2');
        const action = await behavior.testHandleInterruption(SENDER, 'wait make it a poem', 'wait make it a poem');

        expect(action).toBe('proceed');
        const state = behavior.getState(SENDER);
        // The two acknowledged messages are NOT discarded by the update (fix C3)
        expect(state.messageQueue).toHaveLength(2);
        expect(state.messageQueue[0].originalMessage).toBe('msg1');
        expect(state.messageQueue[1].originalMessage).toBe('msg2');
        expect(state.pendingAnswers).toHaveLength(0);
        expect(state.pendingUpdateMessage).toBe('changing');
    });

    describe('lines whose checks finish in another order than they were sent', () => {
        /** Each check is answered by hand; `answered` is what replies were made for, in order. */
        function slowChecks() {
            const checks: Array<(said: { action: string; message: string }) => void> = [];
            ai.quickClassify.mockImplementation(() => new Promise((resolve) => checks.push(resolve)));
            const answered: string[] = [];
            vi.spyOn(behavior, 'generateAIResponseStream').mockImplementation((async (_space: string, _id: number, words: string) => {
                answered.push(words);
            }) as never);
            behavior.testStartGeneration(SENDER, SPACE);
            return { checks, answered, queue: { action: 'queue', message: '' } };
        }
        const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

        it('wait in the order they were sent', async () => {
            const { checks, queue } = slowChecks();
            const first = behavior.testHandleInterruption(SENDER, 'first', 'first');
            const second = behavior.testHandleInterruption(SENDER, 'second', 'second');
            checks[1](queue);
            checks[0](queue);
            await Promise.all([first, second]);
            expect(behavior.getState(SENDER).messageQueue.map((item: { originalMessage: string }) => item.originalMessage)).toEqual(['first', 'second']);
        });

        it('are answered in the order sent when the reply ends before the first is checked', async () => {
            const { checks, answered, queue } = slowChecks();
            const first = behavior.testHandleInterruption(SENDER, 'first', 'first');
            const second = behavior.testHandleInterruption(SENDER, 'second', 'second');
            checks[1](queue);
            await second;
            behavior.testFinishGeneration(SENDER, false);
            // The second is held: the first is still being checked
            expect(answered).toEqual([]);
            expect(behavior.getState(SENDER).messageQueue).toHaveLength(1);
            checks[0](queue);
            // The first starts its own reply (nothing is being written), and the second follows it
            await expect(first).resolves.toBe('proceed');
            expect(answered).toEqual([]);
            behavior.testStartGeneration(SENDER, SPACE);
            behavior.testFinishGeneration(SENDER, false);
            await settle();
            expect(answered).toEqual(['second']);
        });

        it('a later one whose check ends after the reply waits behind the earlier one', async () => {
            const { checks, answered, queue } = slowChecks();
            const first = behavior.testHandleInterruption(SENDER, 'first', 'first');
            const second = behavior.testHandleInterruption(SENDER, 'second', 'second');
            behavior.testFinishGeneration(SENDER, false);
            checks[1](queue);
            await expect(second).resolves.toBe('queued');
            expect(answered).toEqual([]);
            // Sent after both, with nothing being written: it waits too, and is not asked about
            await expect(behavior.testHandleInterruption(SENDER, 'third', 'third')).resolves.toBe('queued');
            expect(checks).toHaveLength(2);
            checks[0]({ action: 'answer', message: 'the quick answer' });
            await expect(first).resolves.toBe('queued');
            await settle();
            expect(answered).toEqual(['second\nthird']);
        });

        it('a check that fails moves the line on', async () => {
            const { answered } = slowChecks();
            let fail!: (error: Error) => void;
            let succeed!: (said: { action: string; message: string }) => void;
            ai.quickClassify
                .mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)))
                .mockImplementationOnce(() => new Promise((resolve) => (succeed = resolve)));
            const first = behavior.testHandleInterruption(SENDER, 'first', 'first');
            const second = behavior.testHandleInterruption(SENDER, 'second', 'second');
            succeed({ action: 'answer', message: '' });
            await second;
            fail(new Error('down'));
            await first;
            behavior.testFinishGeneration(SENDER, false);
            await settle();
            expect(answered).toEqual(['first\nsecond']);
        });

        it('a line whose file was still being read is answered before what was sent after it', async () => {
            const { checks, answered, queue } = slowChecks();
            const place = behavior.testPlaceInLine(SENDER);
            const second = behavior.testHandleInterruption(SENDER, 'second', 'second');
            checks[0](queue);
            await second;
            behavior.testFinishGeneration(SENDER, false);
            // The file is read now: its line starts its own reply, and the second follows it, each once
            await expect(behavior.testHandleInterruption(SENDER, 'first', 'first', place)).resolves.toBe('proceed');
            expect(answered).toEqual([]);
            behavior.testStartGeneration(SENDER, SPACE);
            behavior.testFinishGeneration(SENDER, false);
            await settle();
            expect(answered).toEqual(['second']);
            expect(behavior.getState(SENDER).messageQueue).toHaveLength(0);
        });

        it('a line being read holds what was sent after it, and lets go when it comes to nothing', async () => {
            const { checks, answered, queue } = slowChecks();
            const place = behavior.testPlaceInLine(SENDER);
            const second = behavior.testHandleInterruption(SENDER, 'second', 'second');
            checks[0](queue);
            await second;
            behavior.testFinishGeneration(SENDER, false);
            expect(answered).toEqual([]);
            behavior.testLeaveLine(SENDER, place);
            await settle();
            expect(answered).toEqual(['second']);
        });
    });

    it('answer: stores the one-shot answer instead of enqueueing a duplicate', async () => {
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify.mockResolvedValueOnce({ action: 'answer', message: 'the quick answer' });

        const action = await behavior.testHandleInterruption(SENDER, 'is it raining?', 'is it raining?');

        expect(action).toBe('queued');
        const state = behavior.getState(SENDER);
        expect(state.pendingAnswers).toEqual([{ words: 'the quick answer', arrived: 1 }]);
        expect(state.messageQueue).toHaveLength(0);
    });

    it('queue: enqueues FIFO and sends the LLM acknowledgment', async () => {
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify
            .mockResolvedValueOnce({ action: 'queue', message: 'one moment' })
            .mockResolvedValueOnce({ action: 'queue', message: 'one moment' });

        await behavior.testHandleInterruption(SENDER, 'first', 'first');
        await behavior.testHandleInterruption(SENDER, 'second', 'second');

        const state = behavior.getState(SENDER);
        expect(state.messageQueue.map((m: any) => m.originalMessage)).toEqual(['first', 'second']);
        const ackCalls = bot.sendStreamMessage.mock.calls.filter((c: any[]) => c[4] === 'one moment');
        expect(ackCalls).toHaveLength(2);
    });

    it('a fourth message still waits, and the fixed busy line is said once, with no AI call (#315, #1159)', async () => {
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify.mockResolvedValue({ action: 'queue', message: 'one moment' });

        for (let i = 0; i < 6; i++) {
            await behavior.testHandleInterruption(SENDER, `msg-${i}`, `msg-${i}`);
        }

        const state = behavior.getState(SENDER);
        expect(state.messageQueue.map((m: any) => m.originalMessage)).toEqual(['msg-0', 'msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5']);
        expect(bot.sendStreamMessage.mock.calls.filter((c: any[]) => c[4] === BUSY_LINE)).toHaveLength(1);
        expect(ai.quickGenerate).not.toHaveBeenCalled();
    });

    it('all the words that waited are answered, the fourth and after included', async () => {
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify.mockResolvedValue({ action: 'queue', message: 'one moment' });
        for (let i = 0; i < 5; i++) await behavior.testHandleInterruption(SENDER, `msg-${i}`, `msg-${i}`);
        const answer = vi.spyOn(behavior as any, 'safeGenerateResponse').mockResolvedValue(undefined);

        behavior.testFinishGeneration(SENDER, false);

        expect(answer).toHaveBeenCalledTimes(1);
        expect(answer.mock.calls[0][2]).toBe('msg-0\nmsg-1\nmsg-2\nmsg-3\nmsg-4');
    });

    it('every message waits, however many are sent while one reply is written', async () => {
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify.mockResolvedValue({ action: 'queue', message: '' });
        for (let i = 0; i < 120; i++) await behavior.testHandleInterruption(SENDER, `msg-${i}`, `msg-${i}`);

        expect(ai.quickClassify).toHaveBeenCalledTimes(120);
        expect(behavior.getState(SENDER).messageQueue).toHaveLength(120);
    });

    describe('the reply ends while the new message is being weighed', () => {
        const finishDuringCheck = (result: { action: string; message: string } | Error) => {
            behavior.testStartGeneration(SENDER, SPACE);
            behavior.testTrackActiveResponseId(SENDER, 'resp-done');
            ai.quickClassify.mockImplementationOnce(async () => {
                behavior.testFinishGeneration(SENDER, false);
                if (result instanceof Error) throw result;
                return result;
            });
            return behavior.testHandleInterruption(SENDER, 'new words', 'new words');
        };
        const sent = () => bot.sendStreamMessage.mock.calls.map((c: any[]) => c[4]);

        it.each([
            ['queue', { action: 'queue', message: 'one moment' }],
            ['update', { action: 'update', message: 'changing it' }],
            ['a check that failed', new Error('down')],
        ])('%s: it is answered now, not left in line for a reply that is over', async (_name, result) => {
            expect(await finishDuringCheck(result as any)).toBe('proceed');
            expect(behavior.getState(SENDER).messageQueue).toHaveLength(0);
            expect(sent()).toEqual([]);
        });

        it('answer: the quick answer is said now', async () => {
            expect(await finishDuringCheck({ action: 'answer', message: 'about a minute' })).toBe('queued');
            expect(sent()).toEqual(['about a minute']);
        });

        it('cancel: it says the reply had finished, and the finished words are not blanked', async () => {
            expect(await finishDuringCheck({ action: 'cancel', message: 'stopping now' })).toBe('cancelled');
            expect(sent()).toEqual([ALREADY_FINISHED_LINE]);
            expect(bot.sendStreamMessage.mock.calls.some((c: any[]) => c[1] === 'resp-done')).toBe(false);
        });
    });

    describe('a Stop still being weighed when another reply is already being written', () => {
        /** The first check is held until let; returns how to let it answer. */
        const held = () => {
            let answer!: (result: { action: string; message: string }) => void;
            ai.quickClassify.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
            const checked = behavior.testHandleInterruption(SENDER, 'stop that', 'stop that');
            return { answer, checked };
        };

        it('says the one it meant had finished, and leaves the next one and its line alone', async () => {
            behavior.testStartGeneration(SENDER, SPACE);
            const { answer, checked } = held();
            behavior.testFinishGeneration(SENDER, false);
            behavior.testStartGeneration(SENDER, SPACE);
            const state = behavior.getState(SENDER);
            const next = state.abortController;

            answer({ action: 'cancel', message: 'stopping now' });

            expect(await checked).toBe('cancelled');
            expect(next.signal.aborted).toBe(false);
            expect(state.isGenerating).toBe(true);
            expect(state.messageQueue).toHaveLength(0);
            expect(bot.sendStreamMessage.mock.calls.map((c: any[]) => c[4])).toEqual([ALREADY_FINISHED_LINE]);
        });

        it('the same for a Stop whose file was still being read when the next one began', async () => {
            behavior.testStartGeneration(SENDER, SPACE);
            const place = behavior.testPlaceInLine(SENDER);
            behavior.testFinishGeneration(SENDER, false);
            behavior.testStartGeneration(SENDER, SPACE);
            const state = behavior.getState(SENDER);
            const next = state.abortController;
            ai.quickClassify.mockResolvedValueOnce({ action: 'cancel', message: '' });

            expect(await behavior.testHandleInterruption(SENDER, 'stop that', 'stop that', place)).toBe('cancelled');

            expect(next.signal.aborted).toBe(false);
            expect(state.isGenerating).toBe(true);
            expect(state.messageQueue).toHaveLength(0);
            expect(bot.sendStreamMessage.mock.calls.map((c: any[]) => c[4])).toEqual([ALREADY_FINISHED_LINE]);
        });

        it('still stops a reply that was only changed meanwhile', async () => {
            behavior.testStartGeneration(SENDER, SPACE);
            const { answer, checked } = held();
            ai.quickClassify.mockResolvedValueOnce({ action: 'update', message: '' });
            await behavior.testHandleInterruption(SENDER, 'make it a poem', 'make it a poem');
            behavior.testStartGeneration(SENDER, SPACE);
            const state = behavior.getState(SENDER);
            const changed = state.abortController;

            answer({ action: 'cancel', message: '' });

            expect(await checked).toBe('cancelled');
            expect(changed.signal.aborted).toBe(true);
            expect(state.isGenerating).toBe(false);
            expect(state.messageQueue).toHaveLength(0);
        });
    });

    it('a reply stopped while its pictures are looked at never starts', async () => {
        let looked!: (urls: string[]) => void;
        const looking = vi.spyOn(behavior as any, 'collectImageUrls').mockReturnValueOnce(new Promise((resolve) => (looked = resolve)));
        const generator = vi.fn(async () => {});
        const first = (behavior as any).safeGenerateResponse(SPACE, SENDER, 'what is this?', 'what is this?', 'bot', generator, 'https://files.test/a.png');
        await vi.waitFor(() => expect(looking).toHaveBeenCalled());
        ai.quickClassify.mockResolvedValueOnce({ action: 'cancel', message: '' });
        await behavior.testHandleInterruption(SENDER, 'stop that', 'stop that');
        looked([]);

        expect(await first).toBe('cancelled');
        expect(generator).not.toHaveBeenCalled();
    });

    it('finishGeneration: stale call from an aborted stream is ignored', () => {
        behavior.testStartGeneration(SENDER, SPACE); // generation = 1
        const state = behavior.getState(SENDER);
        state.generation = 2; // generation advanced (cancel/update path)

        behavior.testFinishGeneration(SENDER, false, 1); // stale .finally() with capturedGen=1

        // No-op: the stale call must not flip isGenerating back on
        expect(state.isGenerating).toBe(true);
        expect(state.abortController).toBeDefined();
    });

    it('flushMessageQueue: does not drop a queued message while generating (fix C2)', async () => {
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify.mockResolvedValue({ action: 'queue', message: 'one moment' });
        // Enqueue one message via the interruption path — await completion so
        // the queue state is settled before asserting on it.
        await behavior.testHandleInterruption(SENDER, 'queued-msg', 'queued-msg');
        const state = behavior.getState(SENDER);
        expect(state.messageQueue).toHaveLength(1);

        behavior.testFlushMessageQueue(SENDER); // isGenerating still true

        // The message must still be there — the guard runs BEFORE shift
        expect(state.messageQueue).toHaveLength(1);
        expect(state.messageQueue[0].originalMessage).toBe('queued-msg');
    });

    it('flushMessageQueue: the words that waited get one answer together, a file its own (#1159)', () => {
        behavior.testStartGeneration(SENDER, SPACE);
        const state = behavior.getState(SENDER);
        state.isGenerating = false;
        const at = Date.now();
        state.messageQueue.push(
            { originalMessage: 'and', message: 'and', timestamp: at },
            { originalMessage: 'also', message: 'also', timestamp: at },
            { originalMessage: 'look', message: 'look', url: 'https://x/a.png', mediaType: 'image', timestamp: at },
            { originalMessage: 'after', message: 'after', timestamp: at }
        );
        const answer = vi.spyOn(behavior as any, 'safeGenerateResponse').mockResolvedValue(undefined);

        behavior.testFlushMessageQueue(SENDER);
        expect(answer).toHaveBeenCalledTimes(1);
        expect(answer.mock.calls[0].slice(2, 4)).toEqual(['and\nalso', 'and\nalso']);
        expect(state.messageQueue.map((m: any) => m.originalMessage)).toEqual(['look', 'after']);

        behavior.testFlushMessageQueue(SENDER);
        expect(answer.mock.calls[1][2]).toBe('look');
        expect(state.messageQueue.map((m: any) => m.originalMessage)).toEqual(['after']);
    });

    it('a line that waits in line is answered with who heard it when it came, not who hears the newest line (#1993)', async () => {
        const alone = { place: 'nearby', with: [] };
        const withSara = { place: 'nearby', with: ['uuid-sara'] };
        const last: { heard: unknown } = { heard: alone };
        const turnAnswers = vi.fn();
        (behavior as any).conversationMemory = { lastPersonLine: () => last, turnAnswers };
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify.mockResolvedValue({ action: 'queue', message: 'one moment' });
        const state = behavior.getState(SENDER);

        // Said alone with a file, then two lines in front of Sara: all three wait for the answer being written
        await (behavior as any).safeGenerateResponse(SPACE, SENDER, 'look', 'look', 'bot-1', async () => {}, 'https://x/a.png', 'image');
        last.heard = withSara;
        await (behavior as any).safeGenerateResponse(SPACE, SENDER, 'and', 'and', 'bot-1', async () => {});
        await (behavior as any).safeGenerateResponse(SPACE, SENDER, 'also', 'also', 'bot-1', async () => {});
        expect(state.messageQueue.map((m: any) => m.heard)).toEqual([[alone], [withSara], [withSara]]);
        expect(turnAnswers).not.toHaveBeenCalled();

        // The file is answered on its own, as heard by nobody else, though the newest line was heard by Sara
        state.isGenerating = false;
        behavior.testFlushMessageQueue(SENDER);
        // The two words that waited are then answered as one
        await vi.waitFor(() => expect(turnAnswers).toHaveBeenCalledTimes(2));
        expect(turnAnswers.mock.calls[0]).toEqual(['bot-1', SENDER, [alone]]);
        expect(turnAnswers.mock.calls[1]).toEqual(['bot-1', SENDER, [withSara, withSara]]);
    });

    it('abortCurrentStream: finalizes the active bubble id, not a phantom (fix C1)', () => {
        behavior.testStartGeneration(SENDER, SPACE);
        behavior.testTrackActiveResponseId(SENDER, 'resp-123');

        behavior.testAbortCurrentStream(SENDER);

        const state = behavior.getState(SENDER);
        expect(state.abortController.signal.aborted).toBe(true);
        const finalizeCall = bot.sendStreamMessage.mock.calls.find(
            (c: any[]) => c[0] === SPACE && c[1] === 'resp-123' && c[3] === true
        );
        expect(finalizeCall).toBeTruthy();
        // No phantom bubble with an 'abort-' prefixed id
        const phantom = bot.sendStreamMessage.mock.calls.find((c: any[]) => typeof c[1] === 'string' && c[1].includes('-abort-'));
        expect(phantom).toBeFalsy();
    });

    it('the exact word on its own stops with no call; any other wording is read by the classifier (#315)', async () => {
        for (const word of ['stop', 'Stop.', 'cancel', 'never mind']) {
            behavior.testStartGeneration(SENDER, SPACE);
            expect(await behavior.testHandleInterruption(SENDER, word, word)).toBe('cancelled');
        }
        expect(ai.quickClassify).not.toHaveBeenCalled();
        for (const words of ['Stop using emojis', 'خلاص وقف', "don't stop"]) {
            behavior.testStartGeneration(SENDER, SPACE);
            ai.quickClassify.mockResolvedValueOnce({ action: 'queue', message: '' });
            expect(await behavior.testHandleInterruption(SENDER, words, words)).toBe('queued');
        }
        expect(ai.quickClassify).toHaveBeenCalledTimes(3);
    });

    it.each(['cancel', 'update'] as const)('%s: the words already shown stay, marked stopped, and are remembered as said (#315)', async (action) => {
        const memory = { addMessage: vi.fn(), lastPersonLine: vi.fn() };
        (behavior as any).conversationMemory = memory;
        bot.sendStreamMessage.mockImplementation((...args: any[]) => (args[10] ? 'Half of the answer' : undefined));
        behavior.testStartGeneration(SENDER, SPACE);
        behavior.testTrackActiveResponseId(SENDER, 'resp-1');
        ai.quickClassify.mockResolvedValueOnce({ action, message: '' });

        await behavior.testHandleInterruption(SENDER, 'hmm', 'hmm');

        expect(bot.sendStreamMessage.mock.calls[0]).toEqual([SPACE, 'resp-1', '', true, undefined, false, undefined, false, undefined, undefined, true]);
        expect(memory.addMessage).toHaveBeenCalledWith('bot-1', SENDER, 'Half of the answer', 'bot', SPACE);
    });

    it('says when a reply to someone begins and ends, for the Stop in their message box', () => {
        behavior.testStartGeneration(SENDER, SPACE);
        const { replyId } = behavior.getState(SENDER);
        expect(bot.sendWriting).toHaveBeenLastCalledWith(SPACE, replyId, SENDER);
        behavior.testFinishGeneration(SENDER, false);
        expect(bot.sendWriting).toHaveBeenLastCalledWith(SPACE, replyId);
    });

    it('abortCurrentStream: sends nothing before the reply has a bubble, and never touches the last one', () => {
        behavior.testStartGeneration(SENDER, SPACE);
        behavior.testTrackActiveResponseId(SENDER, 'resp-1');
        behavior.testStartGeneration(SENDER, SPACE);
        bot.sendStreamMessage.mockClear();

        behavior.testAbortCurrentStream(SENDER);

        expect(bot.sendStreamMessage).not.toHaveBeenCalled();
    });

    it('a line about the reply being written carries the person it is for, so it goes to those the reply goes to (#1993)', async () => {
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify.mockResolvedValueOnce({ action: 'cancel', message: 'Okay, stopped.' });
        await behavior.testHandleInterruption(SENDER, 'stop that', 'stop that');

        const said = bot.sendStreamMessage.mock.calls.find((c: any[]) => c[4] === 'Okay, stopped.');
        expect(playerOfReply(said[1])).toBe(SENDER);
    });

    it.each(['stopped', 'left'])('a message still being checked when the person has %s starts no new reply', async (how) => {
        behavior.testStartGeneration(SENDER, SPACE);
        let checked!: (result: { action: string; message: string }) => void;
        ai.quickClassify.mockReturnValueOnce(new Promise((resolve) => (checked = resolve)));

        const first = behavior.testHandleInterruption(SENDER, 'and the weather?', 'and the weather?');
        await vi.waitFor(() => expect(ai.quickClassify).toHaveBeenCalled());
        if (how === 'stopped') {
            ai.quickClassify.mockResolvedValueOnce({ action: 'cancel', message: '' });
            await behavior.testHandleInterruption(SENDER, 'stop', 'stop');
        } else {
            behavior.getState(SENDER).left = true;
        }
        checked({ action: 'queue', message: '' });

        expect(await first).toBe('cancelled');
        expect(behavior.getState(SENDER).messageQueue).toHaveLength(0);
    });

    it.each([
        ['before', 'queue', ''],
        ['before', 'answer', 'Sunny.'],
        ['after', 'queue', ''],
        ['after', 'answer', 'Sunny.'],
    ])('a message sent after a stop and checked %s the stop is still answered (%s)', async (order, action, words) => {
        const flush = vi.spyOn(behavior as any, 'safeGenerateResponse').mockResolvedValue('generated');
        behavior.testStartGeneration(SENDER, SPACE);
        const land: Array<(result: { action: string; message: string }) => void> = [];
        ai.quickClassify.mockImplementation(() => new Promise((resolve) => land.push(resolve)));

        const stop = behavior.testHandleInterruption(SENDER, 'please stop that', 'please stop that');
        const next = behavior.testHandleInterruption(SENDER, "what's the weather?", "what's the weather?");
        await vi.waitFor(() => expect(land).toHaveLength(2));
        if (order === 'before') {
            land[1]({ action, message: words });
            await next;
            land[0]({ action: 'cancel', message: '' });
        } else {
            land[0]({ action: 'cancel', message: '' });
            await stop;
            land[1]({ action, message: words });
        }
        expect(await stop).toBe('cancelled');

        // Checked after the stop, there is no reply running: it gets a reply of its own, or the quick answer at once
        if (order === 'after') expect(await next).toBe(action === 'answer' ? 'queued' : 'proceed');
        const said = bot.sendStreamMessage.mock.calls.map((call: any[]) => call[4]);
        if (action === 'answer') expect(said).toContain(words);
        else if (order === 'before') expect(flush.mock.calls[0]).toContain("what's the weather?");
    });

    it('classify failure: falls back to queue instead of dropping the message', async () => {
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify.mockRejectedValueOnce(new Error('provider down'));

        const action = await behavior.testHandleInterruption(SENDER, 'hello?', 'hello?');

        expect(action).toBe('queued');
        const state = behavior.getState(SENDER);
        expect(state.messageQueue).toHaveLength(1);
        expect(state.messageQueue[0].originalMessage).toBe('hello?');
    });

    it('regenerateOnRepetition: finalizes the ack as its own bubble on a tool-call reset (fix empty-bubble churn)', async () => {
        // Repetition score high enough to trigger the regeneration loop.
        const processed = {
            cleaned: 'repeated answer',
            metrics: { repetitionScore: 0.95 },
        };
        // Regenerated stream: ack text → tool-call reset → follow-up content → done.
        // The reset chunk previously sent a BLANK reset that wiped the ack on the
        // frontend. The fix finalizes the ack (isFinal=true) and rotates responseId.
        async function* regenStream() {
            yield { content: 'You are right to nudge me — let me dig in.', done: false };
            yield { content: '', done: false, reset: true, toolNames: ['list_issues'] };
            yield { content: 'Here is the real answer.', done: false };
            yield { content: '', done: true, metadata: { tokensUsed: 10, latency: 5, error: false } };
        }
        ai.generateBotResponseStream.mockImplementation(() => regenStream());
        // The regeneration re-checks repetition on the new content — return a low
        // score so the loop exits after one attempt.
        const mockResponseProcessor = {
            processResponse: vi.fn().mockReturnValue({
                cleaned: 'Here is the real answer.',
                metrics: { repetitionScore: 0.1 },
            }),
            clearRecentResponses: vi.fn(),
        };
        behavior.setServices(ai as any, {} as any, undefined, mockResponseProcessor as any);

        const result = await behavior.testRegenerateOnRepetition({
            botId: 'bot-1',
            playerId: SENDER,
            playerMessage: 'say it differently',
            chatInstructions: 'You are a test bot.',
            aiProviderRef: 'provider-1',
            spaceName: SPACE,
            context: '',
            processed,
            processedMessage: 'repeated answer',
            fullMessage: 'repeated answer',
            responseTime: 100,
            tokenUsage: { prompt: 10, completion: 10, total: 20 },
            responseId: 'resp-orig',
            debugLabel: 'TestBehavior',
        });

        const streamCalls = bot.sendStreamMessage.mock.calls;
        // 1) The ack is FINALIZED on the original responseId (isFinal=true, initialContent=ack)
        const finalizeCall = streamCalls.find(
            (c: any[]) => c[1] === 'resp-orig' && c[3] === true && (c[4] as string).includes('nudge me')
        );
        expect(finalizeCall).toBeTruthy();
        // 2) The ack is NOT wiped: no blank reset is sent AFTER the ack content
        //    streams. (The blank reset at the loop top — before regeneration —
        //    is the intentional duplicate-block; a reset AFTER the ack would be
        //    the old bug that cleared the just-streamed ack on the frontend.)
        const ackStreamIdx = streamCalls.findIndex(
            (c: any[]) => c[1] === 'resp-orig' && c[3] === false && (c[2] as string).includes('nudge me')
        );
        expect(ackStreamIdx).toBeGreaterThanOrEqual(0);
        const blankResetAfterAck = streamCalls.some(
            (c: any[], i: number) => i > ackStreamIdx && c[1] === 'resp-orig' && c[3] === false && c[7] === true
        );
        expect(blankResetAfterAck).toBe(false);
        // 3) The responseId rotated after the reset — follow-up content landed in a fresh bubble
        expect(result.responseId).not.toBe('resp-orig');
    });

    it("regenerateOnRepetition: passes the bot's Patience on, for a direct message with no bot client", async () => {
        async function* regenStream() {
            yield { content: 'Something new.', done: true, metadata: { tokensUsed: 1, latency: 1, error: false } };
        }
        ai.generateBotResponseStream.mockImplementation(() => regenStream());
        const mockResponseProcessor = {
            processResponse: vi.fn().mockReturnValue({ cleaned: 'Something new.', metrics: { repetitionScore: 0.1 } }),
            clearRecentResponses: vi.fn(),
        };
        behavior.setServices(ai as any, {} as any, undefined, mockResponseProcessor as any);
        await behavior.testRegenerateOnRepetition({
            botId: 'bot-1',
            playerId: SENDER,
            playerMessage: 'again?',
            chatInstructions: 'You are a test bot.',
            aiProviderRef: 'provider-1',
            spaceName: SPACE,
            context: '',
            processed: { cleaned: 'same', metrics: { repetitionScore: 0.95 } },
            processedMessage: 'same',
            fullMessage: 'same',
            responseId: 'resp-dm',
            debugLabel: 'TestBehavior',
            channel: 'dm',
            toolTimeoutSeconds: 300,
        });
        const call = ai.generateBotResponseStream.mock.calls[0];
        expect(call[11]).toBe('dm');
        expect(call[12]).toBe(300);
    });

    it('regenerateOnRepetition: leaves a resting bot’s fixed line alone, so the second message still gets its reply', async () => {
        const line = 'I’m resting right now. Try me again later.';
        ai.isRestingLine.mockImplementation((text: string) => text === line);
        behavior.setServices(ai as any, {} as any);
        const processed = { cleaned: line, metrics: { repetitionScore: 1 } };
        const result = await behavior.testRegenerateOnRepetition({
            botId: 'bot-1',
            playerId: SENDER,
            playerMessage: 'hello again',
            chatInstructions: 'You are a test bot.',
            aiProviderRef: 'key-abc',
            spaceName: SPACE,
            context: '',
            processed,
            processedMessage: line,
            fullMessage: line,
            responseId: 'resp-orig',
            debugLabel: 'TestBehavior',
        });
        expect(result).toEqual({ processed, processedMessage: line, responseId: 'resp-orig' });
        expect(ai.generateBotResponseStream).not.toHaveBeenCalled();
        expect(ai.quickGenerate).not.toHaveBeenCalled();
        expect(bot.sendStreamMessage).not.toHaveBeenCalled();
    });

    it('regenerateOnRepetition: generates the exhausted-attempts fallback via LLM (no hardcoded strings)', async () => {
        // Repetition stays high across ALL regeneration attempts → fallback path.
        const processed = {
            cleaned: 'repeated answer',
            metrics: { repetitionScore: 0.95 },
        };
        // Every regenerated response re-scores as repetitive → loop exhausts attempts.
        async function* stillRepetitiveStream() {
            yield { content: 'still repeating the same thing', done: false };
            yield { content: '', done: true, metadata: { tokensUsed: 10, latency: 5, error: false } };
        }
        ai.generateBotResponseStream.mockImplementation(() => stillRepetitiveStream());
        // quickGenerate supplies the LLM-generated fallback in the bot's voice.
        ai.quickGenerate.mockResolvedValue('Let me look at this from a completely different angle.');

        const mockResponseProcessor = {
            processResponse: vi.fn().mockReturnValue({
                cleaned: 'still repeating the same thing',
                metrics: { repetitionScore: 0.95 }, // stays repetitive
            }),
            clearRecentResponses: vi.fn(),
        };
        behavior.setServices(ai as any, {} as any, undefined, mockResponseProcessor as any);

        const result = await behavior.testRegenerateOnRepetition({
            botId: 'bot-1',
            playerId: SENDER,
            playerMessage: 'say it differently',
            chatInstructions: 'You are a test bot.',
            aiProviderRef: 'provider-1',
            spaceName: SPACE,
            context: '',
            processed,
            processedMessage: 'repeated answer',
            fullMessage: 'repeated answer',
            responseTime: 100,
            tokenUsage: { prompt: 10, completion: 10, total: 20 },
            responseId: 'resp-orig',
            debugLabel: 'TestBehavior',
        });

        // The LLM-generated fallback was used — NOT one of the old hardcoded phrases.
        expect(result.processedMessage).toBe('Let me look at this from a completely different angle.');
        // The repetition cycle was cleared so the next turn starts fresh.
        expect(mockResponseProcessor.clearRecentResponses).toHaveBeenCalledWith('bot-1', SENDER);
        // quickGenerate received the persona chat instructions as its system prompt, and the bot id so Orbit can say whose AI runs it (#374).
        expect(ai.quickGenerate).toHaveBeenCalledWith('provider-1', 'You are a test bot.', expect.any(String), 'bot-1', undefined, 'unknown');
    });

    it('regenerateOnRepetition: stays silent (empty message) when the LLM fallback also fails', async () => {
        const processed = {
            cleaned: 'repeated answer',
            metrics: { repetitionScore: 0.95 },
        };
        async function* stillRepetitiveStream() {
            yield { content: 'still repeating the same thing', done: false };
            yield { content: '', done: true, metadata: { tokensUsed: 10, latency: 5, error: false } };
        }
        ai.generateBotResponseStream.mockImplementation(() => stillRepetitiveStream());
        // Provider unavailable → quickGenerate returns '' (runBoundedProviderCall contract).
        ai.quickGenerate.mockResolvedValue('');

        const mockResponseProcessor = {
            processResponse: vi.fn().mockReturnValue({
                cleaned: 'still repeating the same thing',
                metrics: { repetitionScore: 0.95 },
            }),
            clearRecentResponses: vi.fn(),
        };
        behavior.setServices(ai as any, {} as any, undefined, mockResponseProcessor as any);

        const result = await behavior.testRegenerateOnRepetition({
            botId: 'bot-1',
            playerId: SENDER,
            playerMessage: 'say it differently',
            chatInstructions: 'You are a test bot.',
            aiProviderRef: 'provider-1',
            spaceName: SPACE,
            context: '',
            processed,
            processedMessage: 'repeated answer',
            fullMessage: 'repeated answer',
            responseTime: 100,
            tokenUsage: { prompt: 10, completion: 10, total: 20 },
            responseId: 'resp-orig',
            debugLabel: 'TestBehavior',
        });

        // Empty message → the caller's empty-final guard drops the bubble; the
        // stale repeated text is NOT sent.
        expect(result.processedMessage).toBe('');
    });
});

describe('BaseBehavior: a line whose player number is let go', () => {
    function setup() {
        const behavior = new TestableBehavior();
        const ai = createAiMock();
        behavior.setBot(createBotMock() as any);
        behavior.setServices(ai as any, {} as any);
        const memory = new ConversationMemory();
        behavior.setConversationMemory(memory);
        const generate = vi.spyOn(behavior, 'generateAIResponseStream');
        behavior.testStartGeneration(1, 'space');
        return { behavior, ai, memory, generate };
    }

    it('is not put in line when the connection ended while it was weighed', async () => {
        const { behavior, ai } = setup();
        ai.quickClassify.mockImplementationOnce(async () => {
            behavior.leaveMemory([1]);
            return { action: 'queue', message: '' };
        });
        const action = await behavior.turnOf(1)!(() => behavior.testHandleInterruption(1, 'hello', 'hello'));
        expect(action).toBe('cancelled');
        expect(behavior.getState(1).messageQueue).toHaveLength(0);
    });

    it('is not answered once the number is somebody else\'s', async () => {
        const { behavior, ai, memory, generate } = setup();
        ai.quickClassify.mockResolvedValueOnce({ action: 'queue', message: '' });
        await behavior.turnOf(1)!(() => behavior.testHandleInterruption(1, 'hello', 'hello'));
        expect(behavior.getState(1).messageQueue).toHaveLength(1);
        memory.release('bot-1', 1);
        behavior.testFinishGeneration(1, false);
        expect(generate).not.toHaveBeenCalled();
        expect(behavior.getState(1).messageQueue).toHaveLength(0);
    });

    it('is answered in the turn it arrived in', async () => {
        const { behavior, ai, memory } = setup();
        const heldIn: (ConversationMemory | undefined)[] = [];
        vi.spyOn(behavior, 'generateAIResponseStream').mockImplementation(async () => {
            heldIn.push(ConversationMemory.ofTurn('bot-1', 1));
        });
        ai.quickClassify.mockResolvedValueOnce({ action: 'queue', message: '' });
        await behavior.turnOf(1)!(() => behavior.testHandleInterruption(1, 'hello', 'hello'));
        behavior.testFinishGeneration(1, false);
        await vi.waitFor(() => expect(heldIn).toEqual([memory]));
    });
});

describe('BaseBehavior: when an answer is finished (#1220)', () => {
    function setup() {
        const behavior = new TestableBehavior();
        behavior.setBot(createBotMock() as any);
        behavior.setServices(createAiMock() as any, {} as any);
        const finished: [number, string][] = [];
        behavior.onAnswerFinished = (userId, spaceName) => finished.push([userId, spaceName]);
        return { behavior, finished };
    }

    it('tells who was answered and where they are now, not where the conversation began', () => {
        const { behavior, finished } = setup();
        behavior.testStartGeneration(7, 'old-bubble');
        behavior.testFinishGeneration(7, false);
        behavior.testStartGeneration(7, 'new-bubble');
        behavior.testFinishGeneration(7, false);
        expect(finished).toEqual([[7, 'old-bubble'], [7, 'new-bubble']]);
    });

    it('does not count a cancelled answer, and is busy with a person until the answer is finished', () => {
        const { behavior, finished } = setup();
        expect(behavior.isBusyWith(7)).toBe(false);
        behavior.testStartGeneration(7, 'bubble');
        expect(behavior.isBusyWith(7)).toBe(true);
        expect(behavior.isBusyWith(8)).toBe(false);
        behavior.testFinishGeneration(7, true);
        expect(finished).toEqual([]);
        expect(behavior.isBusyWith(7)).toBe(false);
    });
});
