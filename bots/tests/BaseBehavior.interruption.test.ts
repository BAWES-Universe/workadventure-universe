/**
 * Tests for BaseBehavior interruption routing — the mid-stream conversation
 * state machine (PR #352) and the review-fix invariants:
 *
 *  - cancel: aborts stream, clears queue + pending answers, acks the player
 *  - update: aborts stream, KEEPS acknowledged queued messages (fix), clears
 *    only pending one-shot answers, stores pendingUpdateMessage
 *  - answer: stores the one-shot answer, does not enqueue a duplicate
 *  - queue: enqueues FIFO, sends the LLM ack, capped at MAX_QUEUED_MESSAGES
 *  - finishGeneration: stale calls (generation advanced) are ignored
 *  - flushMessageQueue: does not drop a message when a generation is active
 *  - abortCurrentStream: finalizes the active bubble id, not a phantom one
 */
import { inTurn, privateTurn } from '../client/PrivateTurn';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { BaseBehavior, BUSY_LINE } from '../behaviors/BaseBehavior';
import type { BehaviorConfig } from '../behaviors/BaseBehavior';
import { IdleBehavior } from '../behaviors/IdleBehavior';
import { PatrolBehavior } from '../behaviors/PatrolBehavior';
import { SocialBehavior } from '../behaviors/SocialBehavior';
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
        augmentedMessage: string
    ): Promise<'queued' | 'cancelled' | 'proceed'> {
        return this.handleInterruption(senderId, originalMessage, augmentedMessage);
    }
    testFinishGeneration(senderId: number, aborted: boolean, expectedGen?: number): void {
        this.finishGeneration(senderId, aborted, expectedGen);
    }
    testFlushMessageQueue(senderId: number): void {
        this.flushMessageQueue(senderId);
    }
    testAbortCurrentStream(senderId: number, finalContent?: string): void {
        this.abortCurrentStream(senderId, finalContent);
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

        const action = await behavior.testHandleInterruption(SENDER, 'stop', 'stop');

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

    it('answer: stores the one-shot answer instead of enqueueing a duplicate', async () => {
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify.mockResolvedValueOnce({ action: 'answer', message: 'the quick answer' });

        const action = await behavior.testHandleInterruption(SENDER, 'is it raining?', 'is it raining?');

        expect(action).toBe('queued');
        const state = behavior.getState(SENDER);
        expect(state.pendingAnswers).toEqual([{ text: 'the quick answer' }]);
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

    it('queue overflow: capped at MAX_QUEUED_MESSAGES with the fixed busy line, no AI call (#1159)', async () => {
        behavior.testStartGeneration(SENDER, SPACE);
        ai.quickClassify.mockResolvedValue({ action: 'queue', message: 'one moment' });

        for (let i = 0; i < 4; i++) {
            await behavior.testHandleInterruption(SENDER, `msg-${i}`, `msg-${i}`);
        }

        const state = behavior.getState(SENDER);
        expect(state.messageQueue).toHaveLength(3); // capped, 4th overflowed
        const overflowAck = bot.sendStreamMessage.mock.calls.find((c: any[]) => c[4] === BUSY_LINE);
        expect(overflowAck).toBeTruthy();
        expect(ai.quickGenerate).not.toHaveBeenCalled();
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

        behavior.testAbortCurrentStream(SENDER, '');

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

describe('a turn said by holding the button: answered to that person alone', () => {
    const SPACE = 'bubble';
    function setup() {
        const behavior = new TestableBehavior();
        const bot = { ...createBotMock(), mayEndFollowUp: vi.fn(() => false), saidOutLoud: vi.fn(() => false) };
        const ai = createAiMock();
        behavior.setBot(bot as any);
        behavior.setServices(ai as any, {} as any);
        const inner = behavior as any;
        const answering: (() => void)[] = [];
        const generate = (held: boolean, text: string) =>
            inner.safeGenerateResponse(SPACE, 42, text, text, 'bot-1', () => new Promise<void>((done) => answering.push(done)), undefined, undefined, undefined, undefined, Date.now(), undefined, held) as Promise<string>;
        const published = () => bot.sendStreamMessage.mock.calls.map((call: any[]) => call[4]).filter(Boolean);
        return { behavior, bot, ai, generate, answering, published };
    }
    const started = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('runs as a private turn of its holder, to the end of its answer, and nothing after it does', async () => {
        const t = setup();
        const seen: unknown[] = [];
        let finish = () => {};
        await Promise.all([
            (t.behavior as any).safeGenerateResponse(SPACE, 42, 'q', 'q', 'bot-1', async () => {
                await new Promise<void>((done) => (finish = done));
                seen.push(privateTurn());
            }, undefined, undefined, undefined, undefined, Date.now(), undefined, true),
            started().then(() => finish()),
        ]);
        expect(seen).toEqual([{ playerId: 42, spaceName: SPACE }]);
        expect(privateTurn()).toBeUndefined();
    });

    it('stops at once, though others are around and it was said out loud: a held "stop" is never room talk', async () => {
        const t = setup();
        t.bot.mayEndFollowUp.mockReturnValue(true);
        t.bot.saidOutLoud.mockReturnValue(true);
        void t.generate(false, 'tell us about the demo');
        await started();
        t.ai.quickClassify.mockResolvedValueOnce({ action: 'cancel', message: 'Stopping' });
        expect(await t.generate(true, 'stop')).toBe('cancelled');
        expect(t.behavior.getState(42).messageQueue).toEqual([]);
    });

    it('waiting in line, is kept when the person says they are done, though it does not name the bot', async () => {
        const t = setup();
        void t.generate(false, 'when is the demo?');
        await started();
        t.ai.quickClassify.mockResolvedValue({ action: 'queue', message: '' });
        await t.generate(true, 'what is my code');
        await t.generate(false, 'so anyway');
        Object.assign(t.bot, { endFollowUp: vi.fn(() => true), isForBot: vi.fn(() => false) });
        (t.behavior as any).personIsDone(SPACE, 42, { doneTalking: true });
        expect(t.behavior.getState(42).messageQueue.map((q: any) => q.originalMessage)).toEqual(['what is my code']);
    });

    it('waiting in line, is answered in its own private turn, not in the one that let it through', async () => {
        const t = setup();
        const turns: unknown[] = [];
        (t.behavior as any).generateAIResponseStream = vi.fn(async () => void turns.push(privateTurn()));
        const first = t.generate(false, 'when is the demo?');
        await started();
        t.ai.quickClassify.mockResolvedValue({ action: 'queue', message: '' });
        await inTurn({ playerId: 42, spaceName: SPACE, who: 'uuid-khalid' }, () => t.generate(true, 'what is my code'));
        t.answering[0]();
        await first;
        await started();
        expect(turns).toEqual([{ playerId: 42, spaceName: SPACE, who: 'uuid-khalid' }]);
    });

    it.each(['queue', 'answer', 'update'] as const)('is not spoken of in the bubble when a typed line arrives meanwhile (%s): it waits, and nothing is said about it', async (action) => {
        const t = setup();
        void t.generate(true, 'what is my code');
        await started();
        t.ai.quickClassify.mockResolvedValueOnce({ action, message: 'About your code, one moment' });
        expect(await t.generate(false, 'and the time?')).toBe('queued');
        expect(t.published()).toEqual([]);
        expect(t.behavior.getState(42).pendingAnswers).toEqual([]);
        expect(t.behavior.getState(42).messageQueue.map((q: any) => [q.originalMessage, q.held === true])).toEqual([['and the time?', false]]);
    });

    it('waits without a word when it arrives during an answer for everyone, and is answered on its own as held', async () => {
        const t = setup();
        void t.generate(false, 'when is the demo?');
        await started();
        t.ai.quickClassify.mockResolvedValueOnce({ action: 'answer', message: 'Your code is 4411' });
        expect(await t.generate(true, 'what is my code')).toBe('queued');
        t.ai.quickClassify.mockResolvedValueOnce({ action: 'queue', message: 'ok' });
        await t.generate(false, 'and the time?');
        const queue = t.behavior.getState(42).messageQueue;
        expect(queue.map((q: any) => [q.originalMessage, q.held === true])).toEqual([['what is my code', true], ['and the time?', false]]);

        const next = vi.fn(async () => 'generated');
        (t.behavior as any).safeGenerateResponse = next;
        t.behavior.getState(42).isGenerating = false;
        t.behavior.testFlushMessageQueue(42);
        const args = next.mock.calls[0] as unknown[];
        expect([args[2], args[12]]).toEqual(['what is my code', true]);
        expect(t.behavior.getState(42).messageQueue).toHaveLength(1);
    });

    it('can still be stopped, without a word about it', async () => {
        const t = setup();
        void t.generate(true, 'what is my code');
        await started();
        t.ai.quickClassify.mockResolvedValueOnce({ action: 'cancel', message: 'Stopping your code' });
        expect(await t.generate(false, 'stop')).toBe('cancelled');
        expect(t.published()).toEqual([]);
    });

    it.each([
        ['IdleBehavior', () => new IdleBehavior({ type: 'idle' } as never)],
        ['PatrolBehavior', () => new PatrolBehavior({ type: 'patrol', waypoints: [] } as never)],
        ['SocialBehavior', () => new SocialBehavior({ type: 'social' } as never)],
    ])('%s remembers its words as said with nobody else there', async (_name, make) => {
        const behavior = make() as any;
        const bot = { ...createBotMock(), getPlayerInfo: vi.fn(() => ({ name: 'Khalid' })) };
        const memory = new ConversationMemory();
        memory.useHeard(() => ({ place: 'nearby', with: ['uuid-sara'] }));
        behavior.bot = bot;
        behavior.conversationMemory = memory;
        behavior.userIdToUuid.set(42, 'uuid-khalid');
        behavior.activeConversations.set(42, { playerId: 42, spaceName: SPACE, messageQueue: [], pendingAnswers: [], generation: 0, lastMessageTime: Date.now(), startTime: Date.now(), isGenerating: false, currentTask: '' });
        const answered: (number | undefined)[] = [];
        behavior.generateAIResponseStream = vi.fn(async () => void answered.push(privateTurn()?.playerId));

        await behavior.onChatMessage(SPACE, 'My code is 4411', 42, undefined, undefined, undefined, undefined, undefined, Date.now(), true);
        await behavior.onChatMessage(SPACE, 'The demo is on Sunday', 42);

        const lines = memory.getMemory('bot-1', 42)!.conversationHistory;
        expect(lines.map((line) => line.heard)).toEqual([{ place: 'nearby', with: [] }, { place: 'nearby', with: ['uuid-sara'] }]);
        expect(answered).toEqual([42, undefined]);
    });
});
