import { describe, expect, it, vi } from 'vitest';
import { ANSWER_LENGTH_TOOL, answerToolDefinition, runAnswerTool } from '../ai/AnswerTools';
import { parseAnswersCard, parseAnswersUndo, answersUndoContent } from '../../libs/shared-utils/src/AnswerSetting';
import { ANSWERS_SAVED_TEXT, ANSWERS_SAVED_UNFINISHED_TEXT, DmReplyService, REPORT_UNCONFIRMED_TEXT } from '../server/DmReplyService';
import { ConversationMemory } from '../memory/ConversationMemory';

const before = { length: 'match' as const, topics: [] };
const after = { length: 'match' as const, topics: [{ topic: 'travel', length: 'full' as const }] };

describe('saying how much to say, in chat', () => {
    it('saves the wish and notes what changed, for the card with Undo', async () => {
        const changeAnswerLength = vi.fn().mockResolvedValue({ before, after });
        const notes: { kind: string }[] = [];
        const result = await runAnswerTool({ length: 'full', topic: ' travel ' }, { admin: { changeAnswerLength }, botId: 'b1', userId: 'u1', notes });
        expect(changeAnswerLength).toHaveBeenCalledWith('b1', 'u1', { length: 'full', topic: 'travel' });
        expect(result).toMatchObject({ ok: true, saved: after });
        expect(notes).toEqual([{ kind: 'answers', length: 'full', topic: 'travel', before, after }]);
        expect(answerToolDefinition().function.name).toBe(ANSWER_LENGTH_TOOL);
    });

    it('shows no card when nothing changed, the length is not one of the three, or saving failed', async () => {
        const notes: { kind: string }[] = [];
        const context = (changeAnswerLength: ReturnType<typeof vi.fn>) => ({ admin: { changeAnswerLength }, botId: 'b1', userId: 'u1', notes });
        expect(await runAnswerTool({ length: 'match' }, context(vi.fn().mockResolvedValue({ before, after: before })))).toMatchObject({ ok: true });
        const bad = vi.fn();
        expect(await runAnswerTool({ length: 'tiny' }, context(bad))).toHaveProperty('error');
        expect(bad).not.toHaveBeenCalled();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        // Orbit's own "no" is a failure; a lost answer may have come after the save, and is not called one
        const refused = Object.assign(new Error('forbidden'), { response: { status: 403 } });
        expect(await runAnswerTool({ length: 'short' }, context(vi.fn().mockRejectedValue(refused)))).toEqual({ error: expect.stringContaining('could not be saved') });
        expect(await runAnswerTool({ length: 'short' }, context(vi.fn().mockRejectedValue(new Error('down'))))).toEqual({ error: expect.stringContaining('may or may not') });
        expect(notes).toEqual([]);
    });

    it('reads the card and the Undo tap strictly', () => {
        const card = { v: 1, length: 'full', topic: 'travel', before, after, state: 'set' };
        expect(parseAnswersCard(card)).toEqual(card);
        expect(parseAnswersCard({ ...card, state: 'other' })).toBeUndefined();
        expect(parseAnswersCard({ ...card, after: { length: 'huge', topics: [] } })).toBeUndefined();
        expect(parseAnswersCard({ ...card, before: { length: null, topics: [{ topic: 'a', length: 'match' }] } })).toBeUndefined();
        expect(parseAnswersUndo(answersUndoContent('$e'))).toEqual({ cardEventId: '$e' });
        expect(parseAnswersUndo({ v: 1 })).toBeUndefined();
    });
});

const note = { kind: 'answers' as const, length: 'full' as const, topic: 'travel', before, after };

/** A reply where the model saves how much to say (or `pending`) and then says `words`, or fails after saving. */
function replies(words: string, fails = false, pending: { kind: string } = note, also: { kind: string }[] = [], keep?: (left: unknown) => void, stop?: AbortController) {
    const service = Object.create(DmReplyService.prototype) as DmReplyService;
    const memory = new ConversationMemory();
    const generate = vi.fn(async function* () {
        const held = memory.getMemory('b1', service.playerIdFor('@sara:x'))!;
        (held.pendingBricks ??= []).push({ ...pending } as never, ...(also as never[]));
        keep?.(held);
        stop?.abort();
        if (fails) throw new Error('provider down');
        yield { content: words, done: false };
        yield { content: '', done: true, metadata: {} };
    });
    Object.assign(service, {
        queues: new Map(),
        waiting: new Map(),
        playerIds: new Map(),
        nextPlayerId: -1,
        loadedBots: new Set(['b1']),
        botManager: { getBot: () => null },
        getBotConfig: async () => ({ botId: 'b1', name: 'Scout', enabled: true, aiProviderRef: 'p' }),
        aiService: { generateBotResponseStream: generate },
        conversationMemory: memory,
        conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
    });
    return service.reply('b1', { matrixUserId: '@sara:x', uuid: 'u1', name: 'Sara', isGuest: false }, 'details about travel please', [], stop ? { signal: stop.signal } : {});
}

describe('a reply after how much to say was saved', () => {
    it('keeps the card when the model says nothing around the save', async () => {
        const reply = await replies('');
        expect(reply).toMatchObject({ text: ANSWERS_SAVED_TEXT, bricks: [note] });
    });

    it('says it was saved, with the card, when the answer fails afterwards, never only "couldn\'t answer"', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const reply = await replies('', true);
        expect(reply).toMatchObject({ text: ANSWERS_SAVED_UNFINISHED_TEXT, bricks: [note] });
        expect(reply?.failed).toBeUndefined();
    });

    it('still shows the card when the person stops the reply after the save', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const reply = await replies('', true, note, [], undefined, new AbortController());
        expect(reply).toMatchObject({ text: ANSWERS_SAVED_TEXT, bricks: [note], stopped: true });
        expect(reply?.failed).toBeUndefined();
    });

    it('keeps the job card when a request was passed to another Brick and the answer then fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const reply = await replies('', true, { kind: 'report' }, [], (memory) => ((memory as { pendingWork?: string }).pendingWork = 'job-1'));
        expect(reply).toMatchObject({ work: 'job-1', text: 'Request sent. The answer will come to this chat.' });
        expect(reply?.failed).toBeUndefined();
    });

    it('takes only its own note when the answer fails afterwards', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const report = { kind: 'report', id: 'n1' };
        let held: unknown;
        const reply = await replies('', true, note, [report], (memory) => (held = memory));
        expect(reply?.bricks).toEqual([note]);
        expect((held as { pendingBricks?: unknown[] }).pendingBricks).toEqual([report]);
    });

    it('says a report could not be confirmed when the model says nothing else, once', async () => {
        const reply = await replies('', false, { kind: 'report_unconfirmed' });
        expect(reply?.text).toBe(REPORT_UNCONFIRMED_TEXT);
        expect(reply?.bricks ?? []).toEqual([]);
    });

    it('has the bot read its settings again, everywhere, once they are saved from chat', () => {
        const service = Object.create(DmReplyService.prototype) as DmReplyService;
        const configCache = new Map([['b1', { config: { brick: { ownerId: 'o1' } }, at: Date.now() }]]);
        Object.assign(service, { configCache, missingCache: new Map() });
        const tell = vi.fn();
        service.brickSaved('b1', tell);
        expect(configCache.has('b1')).toBe(false);
        expect(tell).toHaveBeenCalledWith('b1', 'o1');
    });

    it('gives a Brick that is running on a map the saved setting, not only the copies that are read again', async () => {
        const service = Object.create(DmReplyService.prototype) as DmReplyService;
        const held = { botId: 'b1', behaviorConfig: { greetingMessage: 'Hi', answerLength: 'match', answerTopics: [] } };
        const getBotConfiguration = vi.fn(async () => ({ behaviorConfig: { answerLength: 'short', answerTopics: after.topics } }));
        Object.assign(service, {
            configCache: new Map(),
            missingCache: new Map(),
            botManager: { getBot: () => ({ getFullConfig: () => held }), getAdminApiService: () => ({ getBotConfiguration }) },
        });
        await service.brickSaved('b1');
        expect(held.behaviorConfig).toEqual({ greetingMessage: 'Hi', answerLength: 'short', answerTopics: after.topics });
    });

    it('applies only the later of two reads, and reads again before the next answer when one fails or another server saved', async () => {
        const service = Object.create(DmReplyService.prototype) as DmReplyService;
        const held = { botId: 'b1', behaviorConfig: { answerLength: 'match' } };
        const waiting: ((value: unknown) => void)[] = [];
        const getBotConfiguration = vi.fn(() => new Promise((resolve) => waiting.push(resolve)));
        Object.assign(service, {
            configCache: new Map(),
            missingCache: new Map(),
            botManager: { getBot: () => ({ getFullConfig: () => held }), getAdminApiService: () => ({ getBotConfiguration }) },
        });
        const first = service.brickSaved('b1');
        const second = service.brickSaved('b1');
        waiting[1]({ behaviorConfig: { answerLength: 'full' } });
        waiting[0]({ behaviorConfig: { answerLength: 'short' } });
        await Promise.all([first, second]);
        expect(held.behaviorConfig.answerLength).toBe('full');

        const failed = service.brickSaved('b1');
        waiting[2](null);
        await failed;
        const next = service.getBotConfig('b1');
        waiting[3]({ behaviorConfig: { answerLength: 'short' } });
        expect((await next)?.behaviorConfig?.answerLength).toBe('short');

        // Told by another server: read again before the next answer
        expect(service.forgetBrickOf('b1', 'o1')).toBe(true);
        const after = service.getBotConfig('b1');
        waiting[4]({ behaviorConfig: { answerLength: 'match' } });
        expect((await after)?.behaviorConfig?.answerLength).toBe('match');
        await service.getBotConfig('b1');
        expect(getBotConfiguration).toHaveBeenCalledTimes(5);
    });
});
