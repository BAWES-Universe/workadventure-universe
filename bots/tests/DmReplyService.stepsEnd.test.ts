import { describe, expect, it, vi } from 'vitest';
import type { StepsField } from '../ai/ToolSteps';

/**
 * However a direct-message reply ends, its steps line is left done or stopped, never "working" (game #2131): a line left
 * working counts a clock for ever. Covers the line that starts with "Connected {App}" too.
 */

const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const person = { matrixUserId: '@alice:matrix.test', uuid: 'uuid-alice', name: 'Alice', isGuest: false };

type Chunk = Record<string, unknown>;

async function service(stream: () => AsyncGenerator<Chunk>, extra: Record<string, unknown> = {}) {
    const { DmReplyService } = await import('../server/DmReplyService');
    const { ConversationMemory } = await import('../memory/ConversationMemory');
    const dm = Object.create(DmReplyService.prototype) as InstanceType<typeof DmReplyService>;
    Object.assign(dm, {
        playerIds: new Map(),
        nextPlayerId: -1,
        loadedBots: new Set([BOT]),
        botManager: { getBot: () => null },
        getBotConfig: async () => ({ botId: BOT, name: 'Guide', aiProviderRef: 'p' }),
        shouldShowToolCalls: async () => true,
        aiService: { generateBotResponseStream: vi.fn(stream), botLimitsFor: () => ({ fileTextChars: 2_000_000 }), readCharsFor: () => 50_000 },
        conversationMemory: new ConversationMemory(),
        conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
        collectImageUrls: async () => [],
        ...extra,
    });
    return dm;
}

const start = { id: 'c1', doing: 'Using Fetch emails', done: 'Used Fetch emails', group: 'tool:x' };
const answer = { content: 'Here you go.', done: true };

/** The line as the person last saw it. */
async function lastLine(dm: unknown, hooks: Record<string, unknown> = {}): Promise<{ field: StepsField; thrown?: unknown }> {
    const fields: StepsField[] = [];
    let thrown: unknown;
    await (dm as any)
        .replyNow(BOT, person, 'hello', [], { roomId: '!room', onSteps: async (field: StepsField) => void fields.push(JSON.parse(JSON.stringify(field))), ...hooks })
        .catch((error: unknown) => (thrown = error));
    return { field: fields.at(-1) as StepsField, thrown };
}

const ended = (field: StepsField) => {
    expect(['done', 'stopped']).toContain(field.state);
    expect(field.steps.filter((step) => step.state === 'running')).toEqual([]);
};

describe.each([
    ['a tool run', undefined],
    ['the App they just connected, then a tool run', { app: 'gmail', name: 'Gmail' }],
])('the steps line after %s', (_label, connectedApp) => {
    const hooks = connectedApp ? { connectedApp } : {};
    const tool = async function* (): AsyncGenerator<Chunk> {
        yield { content: '', done: false, reset: true, toolSteps: [start] };
    };

    it('is done once the answer comes', async () => {
        const dm = await service(async function* () {
            yield* tool();
            yield { content: '', done: false, toolStepResults: [{ id: 'c1', ok: true }] };
            yield answer;
        });
        const { field } = await lastLine(dm, hooks);
        ended(field);
        expect(field.state).toBe('done');
    });

    it('is stopped when the person has reached a reply limit', async () => {
        const dm = await service(async function* () {
            yield* tool();
            yield { content: '', done: false, replyLimit: { kind: 'bot' } };
        });
        const { field } = await lastLine(dm, hooks);
        ended(field);
        expect(field.state).toBe('stopped');
    });

    it('is stopped when the reply fails while it streams', async () => {
        const dm = await service(async function* () {
            yield* tool();
            throw new Error('provider down');
        });
        const { field } = await lastLine(dm, hooks);
        ended(field);
        expect(field.state).toBe('stopped');
    });

    it('is stopped when the provider fails part-way', async () => {
        const dm = await service(async function* () {
            yield* tool();
            yield { content: 'Here is', done: true, metadata: { error: 'cut off' } };
        });
        const { field } = await lastLine(dm, hooks);
        ended(field);
        expect(field.state).toBe('stopped');
    });

    it('is stopped when something fails after the stream', async () => {
        const dm = await service(
            async function* () {
                yield* tool();
                yield answer;
            },
            { responseProcessor: { processResponse: () => { throw new Error('boom'); } } }
        );
        const { field, thrown } = await lastLine(dm, hooks);
        ended(field);
        expect(field.state).toBe('stopped');
        expect(thrown).toBeInstanceOf(Error);
    });
});

describe('the line that only says "Connected {App}"', () => {
    const hooks = { connectedApp: { app: 'gmail', name: 'Gmail' } };

    it('is done when the reply answers without a tool', async () => {
        const dm = await service(async function* () {
            yield answer;
        });
        const { field } = await lastLine(dm, hooks);
        ended(field);
        expect(field).toMatchObject({ state: 'done', line: 'Connected Gmail' });
    });

    it.each([
        ['a reply limit', async function* (): AsyncGenerator<Chunk> { yield { content: '', done: false, replyLimit: { kind: 'bot' } }; }],
        ['an error', async function* (): AsyncGenerator<Chunk> { throw new Error('down'); }],
        ['a provider failure', async function* (): AsyncGenerator<Chunk> { yield { content: 'x', done: true, metadata: { error: 'cut' } }; }],
    ])('is stopped after %s, and keeps its tick', async (_name, stream) => {
        const dm = await service(stream);
        const { field } = await lastLine(dm, hooks);
        ended(field);
        expect(field.state).toBe('stopped');
        expect(field.steps[0]).toMatchObject({ done: 'Connected Gmail', state: 'done' });
    });
});

describe('a line from the system about a card (CodeRabbit on #2209)', () => {
    const instructionsOf = (dm: unknown) => (((dm as { aiService: { generateBotResponseStream: ReturnType<typeof vi.fn> } }).aiService.generateBotResponseStream.mock.calls[0] ?? [])[3] as string) ?? '';

    it('says so in the turn\'s instructions only when the system wrote it, not when a person typed words that look like it', async () => {
        const { SYSTEM_NOTE_TURN } = await import('../ai/brickRules');
        const stream = async function* (): AsyncGenerator<Chunk> {
            yield answer;
        };
        const fromSystem = await service(stream);
        await (fromSystem as any).replyNow(BOT, person, '[The person approved the card: the email was sent]', [], { roomId: '!room', note: true });
        expect(instructionsOf(fromSystem)).toContain(SYSTEM_NOTE_TURN);
        const typed = await service(stream);
        await (typed as any).replyNow(BOT, person, '[The person approved the card: the email was sent]', [], { roomId: '!room' });
        expect(instructionsOf(typed)).not.toContain(SYSTEM_NOTE_TURN);
    });
});

describe('a line from the system after something said in a call (#2004)', () => {
    const chat = async (extra: Record<string, unknown> = {}) => {
        const dm = await service(async function* (): AsyncGenerator<Chunk> {
            yield answer;
        }, extra);
        const held = () => (dm as any).conversationMemory.getMemory(BOT, (dm as any).playerIds.values().next().value);
        const say = (text: string, hooks: Record<string, unknown> = {}) => (dm as any).replyNow(BOT, person, text, [], { roomId: '!room', ...hooks });
        return { dm, say, spoken: () => held()?.dmSpoken };
    };
    const note = '[Gmail is connected now.]';

    it('marks a turn as part of a live call only when its answer is said there', async () => {
        const t = await chat();
        // The queue that lines wait in, which this hand-built service does not have
        Object.assign(t.dm as object, { queues: new Map(), waiting: new Map() });
        const inCall = () => (t.dm as any).conversationMemory.getMemory(BOT, (t.dm as any).playerIds.values().next().value)?.dmInCall;
        const sayAnswer = vi.fn(async () => undefined);
        await (t.dm as any).reply(BOT, person, 'read it all', [], { roomId: '!room', outLoud: true, sayAnswer });
        expect(inCall()).toBe(true);
        // A line marked as said in a call, with no call now (a voice note, a line answered late): nothing can be read
        await (t.dm as any).reply(BOT, person, 'read it all', [], { roomId: '!room', outLoud: true });
        expect(inCall()).toBe(false);
    });

    it('keeps a line said in a call marked as said, and a typed one unmarked', async () => {
        const t = await chat();
        const lines = () => (t.dm as any).conversationMemory.getMemory(BOT, (t.dm as any).playerIds.values().next().value).conversationHistory;
        await t.say('book me a hotel', { outLoud: true });
        await t.say('hello');
        const said = lines().filter((line: any) => line.sender === 'person');
        expect(said.map((line: any) => [line.message, line.spoken === true])).toEqual([
            ['book me a hotel', true],
            ['hello', false],
        ]);
    });

    it('takes the mark kept with what raised it, not what was said or typed since', async () => {
        const t = await chat();
        await t.say('book me a hotel', { outLoud: true });
        expect(t.spoken()).toBe(true);
        await t.say('hello');
        expect(t.spoken()).toBe(false);
        // Raised for what was said, however long ago and whatever was typed since
        await t.say(note, { note: true, noteSpoken: true });
        expect(t.spoken()).toBe(true);
        await t.say('go on');
        expect(t.spoken()).toBe(false);
    });

    it('stays not spoken while the chat was only typed since the request', async () => {
        const t = await chat();
        await t.say('what time is it', { outLoud: true });
        await new Promise((resolve) => setTimeout(resolve, 5));
        const noteAskedAt = Date.now();
        await t.say('hello');
        await t.say(note, { note: true, noteSpoken: false, noteAskedAt });
        expect(t.spoken()).toBe(false);
    });

    it('is spoken when something was said after the typed request, whatever was typed since', async () => {
        const t = await chat();
        const noteAskedAt = Date.now();
        await t.say('pay the invoice', { outLoud: true });
        await t.say('hello');
        await t.say(note, { note: true, noteSpoken: false, noteAskedAt });
        expect(t.spoken()).toBe(true);
    });

    it('is spoken for a request from before this process began, or with no time kept', async () => {
        const t = await chat();
        await t.say(note, { note: true, noteSpoken: false, noteAskedAt: Date.now() - 60_000 });
        expect(t.spoken()).toBe(true);
        await t.say(note, { note: true, noteSpoken: false });
        expect(t.spoken()).toBe(true);
    });

    it('still knows something was said after the chat’s memory was dropped', async () => {
        const t = await chat();
        const noteAskedAt = Date.now();
        await t.say('pay the invoice', { outLoud: true });
        (t.dm as any).conversationMemory = new (await import('../memory/ConversationMemory')).ConversationMemory();
        await t.say(note, { note: true, noteSpoken: false, noteAskedAt });
        expect(t.spoken()).toBe(true);
    });

    it('does not let a line of unknown origin make a newly typed request count as spoken', async () => {
        const t = await chat();
        const noteAskedAt = Date.now();
        await t.say(note, { note: true });
        await t.say(note, { note: true, noteSpoken: false, noteAskedAt });
        expect(t.spoken()).toBe(false);
    });

    it('is spoken when nothing knows (a restart, an older card)', async () => {
        const t = await chat();
        await t.say(note, { note: true });
        expect(t.spoken()).toBe(true);
    });

    it('answers typed system lines together, and never with one that carries on something said', async () => {
        const t = await chat({ queues: new Map(), waiting: new Map() });
        const note = (text: string, noteSpoken: boolean, noteAskedAt: number) => (t.dm as any).reply(BOT, person, text, [], { roomId: '!room', note: true, noteSpoken, noteAskedAt });
        const at = Date.now();
        const asked = () => ((t.dm as any).aiService.generateBotResponseStream as ReturnType<typeof vi.fn>).mock.calls.length;
        await Promise.all([note('first ran', false, at), note('second ran', false, at), note('third ran', false, at)]);
        expect(asked()).toBe(2);
        expect(t.spoken()).toBe(false);
        await Promise.all([note('fourth ran', false, at), note('fifth ran', false, at), note('sixth ran', true, at)]);
        expect(asked()).toBe(5);
        expect(t.spoken()).toBe(true);
    });

    it('keeps the line for a request typed after something said apart from the line for one typed before it', async () => {
        const t = await chat({ queues: new Map(), waiting: new Map() });
        const note = (text: string, noteAskedAt: number) => (t.dm as any).reply(BOT, person, text, [], { roomId: '!room', note: true, noteSpoken: false, noteAskedAt });
        const before = Date.now();
        await t.say('pay the invoice', { outLoud: true });
        await new Promise((resolve) => setTimeout(resolve, 5));
        const after = Date.now();
        const running = note('first ran', after);
        const older = note('the older card ran', before);
        const newer = note('the newer card ran', after);
        await Promise.all([running, older, newer]);
        expect(t.spoken()).toBe(false);
        const asked = (t.dm as any).aiService.generateBotResponseStream as ReturnType<typeof vi.fn>;
        expect(asked).toHaveBeenCalledTimes(4);
    });

    it.each([
        ['See what I can do', { starter: 'ideas' }],
        ['Make it', { makeOffered: { name: 'Chef', topic: 'cooking' } }],
    ])('is cleared by a tap on "%s", which answers without a model', async (words, hooks) => {
        const t = await chat({ getBotConfig: async () => ({ botId: BOT, name: 'Guide', aiProviderRef: 'p', brick: { isDefault: true, ownerId: 'uuid-alice' } }) });
        await t.say('book me a hotel', { outLoud: true });
        expect(t.spoken()).toBe(true);
        const reply = await t.say(words, hooks);
        expect(reply.text).toBeTruthy();
        expect(t.spoken()).toBe(false);
    });
});

describe('a line from the system about a card, when the reply is a repeat and is written again (CodeRabbit on #2209, pass 2)', () => {
    const retryInstructions = (dm: unknown) => ((dm as { regenerateOnRepetition: ReturnType<typeof vi.fn> }).regenerateOnRepetition.mock.calls[0] ?? [])[0]?.chatInstructions as string;

    const withRetry = async () => {
        const dm = await service(
            async function* () {
                yield answer;
            },
            { responseProcessor: { processResponse: () => ({ cleaned: 'Here you go.', metrics: { repetitionScore: 0.95 } }) } }
        );
        (dm as any).regenerateOnRepetition = vi.fn(async () => ({ processedMessage: 'A fresh answer.' }));
        return dm;
    };

    it('writes it again under the same turn line, so the retry still knows the line came from the system', async () => {
        const { SYSTEM_NOTE_TURN } = await import('../ai/brickRules');
        const dm = await withRetry();
        await (dm as any).replyNow(BOT, person, '[The person approved the card: the email was sent]', [], { roomId: '!room', note: true });
        expect(retryInstructions(dm)).toContain(SYSTEM_NOTE_TURN);
    });

    it('adds no such line to the retry of something a person typed', async () => {
        const { SYSTEM_NOTE_TURN } = await import('../ai/brickRules');
        const dm = await withRetry();
        await (dm as any).replyNow(BOT, person, '[The person approved the card: the email was sent]', [], { roomId: '!room' });
        expect(retryInstructions(dm)).not.toContain(SYSTEM_NOTE_TURN);
    });
});

describe('GitHub saying no while a repeated reply is written again (permission card, CodeRabbit on #2221)', () => {
    const CARD = { repo: 'BAWES-Universe/universe-ux', account: 'BAWES-Universe', accountType: 'Organization', case: 'not_let_in', yours: false, partly: true };
    const repeatThenFresh = () => {
        let calls = 0;
        return {
            processResponse: vi.fn((_bot: string, _player: number, text: string) => ({ cleaned: text, metrics: { repetitionScore: calls++ === 0 ? 0.95 : 0.1 } })),
        };
    };

    it("carries the retry's card on the reply, without running anything again for it", async () => {
        let round = 0;
        const dm = await service(
            async function* () {
                round += 1;
                if (round === 1) {
                    yield answer;
                    return;
                }
                yield { content: '', done: false, githubAccess: CARD };
                yield { content: 'A fresh answer.', done: true };
            },
            { responseProcessor: repeatThenFresh() }
        );
        (dm as any).aiService.isRestingLine = () => false;
        const reply = await (dm as any).replyNow(BOT, person, 'commit it', [], { roomId: '!room' });
        expect(reply.text).toContain('A fresh answer.');
        expect(reply.githubAccess).toEqual(CARD);
        // One first try and one retry: the card did not make anything run again
        expect((dm as any).aiService.generateBotResponseStream).toHaveBeenCalledTimes(2);
    });

    it('drops the first try\'s card when the retry ran its tools again without GitHub saying no', async () => {
        let round = 0;
        const dm = await service(
            async function* () {
                round += 1;
                if (round === 1) {
                    yield { content: '', done: false, githubAccess: CARD };
                    yield answer;
                    return;
                }
                yield { content: '', done: false, reset: true, toolNames: ['github_write_files'] };
                // The round asked GitHub and ran (AIService says so for a retry once such a round ran)
                yield { content: '', done: false, gitHubRan: true };
                yield { content: 'Done, it went in.', done: true };
            },
            { responseProcessor: repeatThenFresh() }
        );
        (dm as any).aiService.isRestingLine = () => false;
        // The retry's tool round starts a new bubble: nothing to track for a direct message here
        (dm as any).trackActiveResponseId = () => undefined;
        const reply = await (dm as any).replyNow(BOT, person, 'commit it', [], { roomId: '!room' });
        expect(reply.text).toContain('Done, it went in.');
        expect(reply.githubAccess).toBeUndefined();
    });

    it('a reply whose review notes were read only by the retry carries the flag, and the first try\'s flag is kept when only it read them', async () => {
        for (const [firstTry, retry, expected] of [[false, true, true], [true, false, true], [false, false, false]] as const) {
            let round = 0;
            const dm = await service(
                async function* () {
                    round += 1;
                    if (round === 1) {
                        if (firstTry) yield { content: '', done: false, usedReviewNotes: true };
                        yield answer;
                        return;
                    }
                    if (retry) yield { content: '', done: false, usedReviewNotes: true };
                    yield { content: 'A fresh answer.', done: true };
                },
                { responseProcessor: repeatThenFresh() }
            );
            (dm as any).aiService.isRestingLine = () => false;
            const reply = await (dm as any).replyNow(BOT, person, 'how is the review', [], { roomId: '!room' });
            expect(reply.text).toContain('A fresh answer.');
            expect(reply.usedReviewNotes === true).toBe(expected);
        }
    });

    it("keeps the retry's own card through its later tool rounds (a follow-up read after GitHub said no)", async () => {
        let round = 0;
        const dm = await service(
            async function* () {
                round += 1;
                if (round === 1) {
                    yield answer;
                    return;
                }
                yield { content: '', done: false, reset: true, toolNames: ['github_write_files'] };
                yield { content: '', done: false, githubAccess: CARD };
                yield { content: '', done: false, gitHubRan: true };
                // The model then reads something else: a new bubble, a round that ran, no refusal
                yield { content: '', done: false, reset: true, toolNames: ['github_list_files'] };
                yield { content: '', done: false, gitHubRan: true };
                yield { content: 'GitHub would not let me in.', done: true };
            },
            { responseProcessor: repeatThenFresh() }
        );
        (dm as any).aiService.isRestingLine = () => false;
        (dm as any).trackActiveResponseId = () => undefined;
        const reply = await (dm as any).replyNow(BOT, person, 'commit it', [], { roomId: '!room' });
        expect(reply.githubAccess).toEqual(CARD);
    });

    it("keeps the first try's card when the retry's round ran only other tools (GitHub was not asked again)", async () => {
        let round = 0;
        const dm = await service(
            async function* () {
                round += 1;
                if (round === 1) {
                    yield { content: '', done: false, githubAccess: CARD };
                    yield answer;
                    return;
                }
                // A web read ran: AIService sends no gitHubRan for a round that asked GitHub nothing
                yield { content: '', done: false, reset: true, toolNames: ['read_web_page'] };
                yield { content: '', done: false, toolStepResults: [{ id: 'r1', ok: true }] };
                yield { content: 'A fresh answer.', done: true };
            },
            { responseProcessor: repeatThenFresh() }
        );
        (dm as any).aiService.isRestingLine = () => false;
        (dm as any).trackActiveResponseId = () => undefined;
        const reply = await (dm as any).replyNow(BOT, person, 'commit it', [], { roomId: '!room' });
        expect(reply.githubAccess).toEqual(CARD);
    });

    it("keeps the first try's card when the retry only asked for tools the step limit then dropped (a reset alone ran nothing)", async () => {
        let round = 0;
        const dm = await service(
            async function* () {
                round += 1;
                if (round === 1) {
                    yield { content: '', done: false, githubAccess: CARD };
                    yield answer;
                    return;
                }
                yield { content: '', done: false, reset: true, toolNames: ['github_write_files'] };
                yield { content: '', done: false, toolStepResults: [{ id: 'c1', ok: false, note: 'Not run: the bot reached its step limit' }] };
                yield { content: 'A fresh answer.', done: true };
            },
            { responseProcessor: repeatThenFresh() }
        );
        (dm as any).aiService.isRestingLine = () => false;
        (dm as any).trackActiveResponseId = () => undefined;
        const reply = await (dm as any).replyNow(BOT, person, 'commit it', [], { roomId: '!room' });
        expect(reply.githubAccess).toEqual(CARD);
    });

    it("keeps the first try's card when the retry has none, and the retry's when both have one (the newest wins)", async () => {
        const older = { ...CARD, case: 'read_only' };
        for (const [retryCard, expected] of [[undefined, older], [CARD, CARD]] as const) {
            let round = 0;
            const dm = await service(
                async function* () {
                    round += 1;
                    if (round === 1) {
                        yield { content: '', done: false, githubAccess: older };
                        yield answer;
                        return;
                    }
                    if (retryCard) yield { content: '', done: false, githubAccess: retryCard };
                    yield { content: 'A fresh answer.', done: true };
                },
                { responseProcessor: repeatThenFresh() }
            );
            (dm as any).aiService.isRestingLine = () => false;
            const reply = await (dm as any).replyNow(BOT, person, 'commit it', [], { roomId: '!room' });
            expect(reply.githubAccess).toEqual(expected);
        }
    });
});

describe('the steps line and a review\'s notes (CodeRabbit round 11)', () => {
    it('is told whether the reply so far was made from a review\'s notes, line by line', async () => {
        const dm = await service(async function* () {
            yield { content: '', done: false, reset: true, toolSteps: [start] };
            yield { content: '', done: false, usedReviewNotes: true };
            yield { content: '', done: false, reset: true, toolSteps: [{ id: 'c2', doing: 'Making Payroll discrepancies', done: 'Made Payroll discrepancies', group: 'tool:y' }] };
            yield { content: '', done: false, toolStepResults: [{ id: 'c1', ok: true }, { id: 'c2', ok: true }] };
            yield answer;
        });
        const seen: Array<boolean | undefined> = [];
        await (dm as any).replyNow(BOT, person, 'hello', [], { roomId: '!room', onSteps: async (_field: StepsField, _text: string, fromReview?: boolean) => void seen.push(fromReview) });
        expect(seen[0]).toBe(false);
        expect(seen.slice(1).every((flag) => flag === true)).toBe(true);
        expect(seen.length).toBeGreaterThan(1);
    });

    it('a reply to a line about the person\'s own file is held to the room check, even when no review tool ran (CodeRabbit on #2234)', async () => {
        const dm = await service(async function* () {
            yield answer;
        });
        const plain = await (dm as any).replyNow(BOT, person, 'a note', [], { roomId: '!room', note: true });
        expect(plain.usedReviewNotes === true).toBe(false);
        const marked = await (dm as any).replyNow(BOT, person, 'a note', [], { roomId: '!room', note: true, namesFile: true });
        expect(marked.usedReviewNotes).toBe(true);
    });

    it('the saved line about the person\'s file is marked, so the next reply is room-checked even if the answer to it was never kept (Opus L1 on #2234)', async () => {
        const dm = await service(async function* () {
            yield answer;
        });
        const memory = (dm as any).conversationMemory;
        const holds = () => [...(dm as any).playerIds.values()].some((id: number) => memory.holdsReviewWords(BOT, id));
        // The answer is not kept (the bridge withheld it): only the incoming line is in the history
        await (dm as any).replyNow(BOT, person, 'a note about a plain thing', [], { roomId: '!room', note: true });
        expect(holds()).toBe(false);
        const dm2 = await service(async function* () {
            throw new Error('the reply was never made');
        });
        const memory2 = (dm2 as any).conversationMemory;
        await (dm2 as any).replyNow(BOT, person, 'The person approved "Use budget.xlsx on the computer"', [], { roomId: '!room', note: true, namesFile: true }).catch(() => undefined);
        expect([...(dm2 as any).playerIds.values()].some((id: number) => memory2.holdsReviewWords(BOT, id))).toBe(true);
    });
});

/** The reply is the question a yes answers, so what else the turn did is said before it (the voice rule of 24 Dec 2026). */
describe('a reply that became a question asked out loud', () => {
    const question = "I'll do this: Send email in Gmail. To: ali@example.com. Shall I go ahead?";
    const steps = [
        { id: 'r1', doing: 'Setting a reminder', done: 'Set a reminder', group: 'set_reminder', kind: 'write' },
        { id: 'r2', doing: 'Using Fetch emails', done: 'Used Fetch emails', group: 'tool:x', kind: 'read' },
        { id: 'r3', doing: 'Using Send email', done: 'Used Send email', group: 'tool:y', kind: 'write' },
    ];
    async function replied(ask: string, privately = false) {
        const { ConversationMemory } = await import('../memory/ConversationMemory');
        const memory = new ConversationMemory();
        let playerId = 0;
        const dm = await service(
            async function* () {
                yield { content: '', done: false, reset: true, toolSteps: steps };
                yield { content: '', done: false, toolStepResults: [{ id: 'r1', ok: true }, { id: 'r2', ok: true }, { id: 'r3', ok: false, waiting: true }] };
                const held = memory.getMemory(BOT, playerId)!;
                held.askedAloud = ask;
                if (privately) held.askedPrivate = ask;
                yield { content: 'Done, anything else?', done: true };
            },
            { conversationMemory: memory, shouldShowToolCalls: async () => false }
        );
        const get = (dm as any).playerIdFor.bind(dm);
        (dm as any).playerIdFor = (id: string) => (playerId = get(id));
        const reply = await (dm as any).replyNow(BOT, person, 'remind me, and email Ali', [], { roomId: '!room', outLoud: true });
        reply.keep?.('$sent');
        return { reply, history: memory.getMemory(BOT, playerId)!.conversationHistory.map((line) => line.message) };
    }

    it('says what was done first, then the question', async () => {
        const { reply } = await replied(question);
        expect(reply.text).toBe(`Done already: Set a reminder. ${question}`);
    });

    it('says it in Arabic before a question asked in Arabic', async () => {
        const { reply } = await replied('سأنفّذ هذا: Send email. هل أتابع؟');
        expect(reply.text).toBe('تم قبل ذلك: Set a reminder. سأنفّذ هذا: Send email. هل أتابع؟');
    });

    it('keeps a question about forgetting out of what the Brick remembers of the chat', async () => {
        const { history } = await replied("I'll forget this for good: that you like tea. Shall I go ahead?", true);
        expect(history.join('\n')).not.toContain('that you like tea');
        expect(history.at(-1)).toBe('Done already: Set a reminder.');
    });
});
