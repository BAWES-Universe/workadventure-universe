/**
 * A turn said by holding a bot's button is private to the holder and the bot, whatever happens while it is answered: the
 * holder stepping out, someone walking in, a typed line meanwhile, a card picked later, the end of a walk.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdleBehavior } from '../behaviors/IdleBehavior';
import { BotClient } from '../client/BotClient';
import { inTurn, privateTurn } from '../client/PrivateTurn';
import { NearbyAsks } from '../mcp/NearbyAsks';
import { QuestionCards } from '../mcp/QuestionCards';
import { ConversationStorage } from '../memory/ConversationStorage';

const SPACE = 'bubble-space';
const ME = 'room-1_12';
const KHALID = { spaceUserId: 'room-1_7', uuid: 'uuid-khalid', name: 'Khalid', tags: [] };
const SARA = { spaceUserId: 'room-1_9', uuid: 'uuid-sara', name: 'Sara', tags: [] };

type Piece = { responseId: string; token: string; finalContent?: string; errorMessage?: string; onlyFor?: string };
type Internals = {
    spaces: Map<string, string>;
    userId: number;
    speech: unknown;
    behavior: unknown;
    handleSubMessage(message: unknown): Promise<void>;
    takeHeldTurn(spaceName: string, playerId: number, text: string): void;
};

const settled = () => new Promise((resolve) => setTimeout(resolve, 10));

/** A real bot client and behaviour; the model is a stand-in that writes its answer when the test lets it. */
async function setup() {
    const bot = new BotClient({
        botId: 'bot-test',
        name: 'Nora',
        roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
        pusherUrl: 'http://play.example.test',
        position: { x: 100, y: 100 },
        viewport: { top: 0, bottom: 600, left: 0, right: 800 },
        characterTextureIds: [],
    });
    bot.setFullConfig({ botId: 'bot-test', aiProviderRef: 'provider-1', chatInstructions: 'x' } as never);
    const send = vi.fn();
    Object.assign(bot as unknown as { send: unknown }, { send });
    const inner = bot as unknown as Internals;
    inner.spaces.set(SPACE, ME);
    inner.userId = 12;
    const speech = { begin: vi.fn(), final: vi.fn(), arrived: vi.fn(), wantsAll: () => false, isSpeakingTo: () => false, spaceLeft: vi.fn(), endFor: vi.fn() };
    inner.speech = speech;

    /** `judging`: holds the reply back before it is judged who it is for. */
    const model: { write?: () => void; fail?: () => void; judging?: Promise<void>; during: unknown[]; heldDuring: boolean[] } = { during: [], heldDuring: [] };
    const ai = {
        quickClassify: vi.fn(async () => ({ action: 'cancel', message: '' })),
        isRestingLine: () => false,
        generateBotResponseStream: async function* () {
            await model.judging;
            // As AIService does when a turn starts: a held one, or one with nobody else there, is for its person alone
            bot.replyStarts(SPACE, 7, bot.answersHeld(7) || bot.othersWith(SPACE, 7)?.length === 0);
            await new Promise<void>((resolve, reject) => {
                model.write = resolve;
                model.fail = () => reject(new Error('the model failed'));
            });
            model.heldDuring.push(bot.answersHeld(7));
            yield { content: 'Your code is 4411.', done: false };
            yield { content: '', done: true };
        },
    };
    const behavior = new IdleBehavior({ type: 'idle' } as never);
    behavior.setBot(bot);
    behavior.setServices(ai as never, {} as never);
    inner.behavior = behavior;

    const receive = (message: unknown) => inner.handleSubMessage(message);
    await receive({ $case: 'initSpaceUsersMessage', initSpaceUsersMessage: { spaceName: SPACE, users: [KHALID, SARA] } });
    const leave = (user: { spaceUserId: string }) => receive({ $case: 'removeSpaceUserMessage', removeSpaceUserMessage: { spaceName: SPACE, spaceUserId: user.spaceUserId } });
    const events = () => send.mock.calls.map(([message]) => message?.message).filter(Boolean);
    /** What went into the space as part of a reply, wordless closing pieces aside. */
    const said = (): Piece[] =>
        events()
            .map((m) => m.publicEvent?.spaceEvent?.event?.spaceStreamMessage as Piece | undefined)
            .filter((piece): piece is Piece => !!piece && !!(piece.token || piece.finalContent || piece.errorMessage));
    const hold = async (text = 'what is my code') => {
        inner.takeHeldTurn(SPACE, 7, text);
        await settled();
    };
    return { bot, inner, behavior, ai, speech, model, send, events, said, leave, receive, hold };
}

beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('a held turn whose holder is still there', () => {
    it('is answered to them alone, text and voice', async () => {
        const t = await setup();
        await t.hold();
        t.model.write!();
        await settled();
        expect(t.said().length).toBeGreaterThan(0);
        expect(new Set(t.said().map((piece) => piece.onlyFor))).toEqual(new Set([KHALID.spaceUserId]));
        expect(t.speech.final.mock.calls.map((call) => call[3])).toEqual([KHALID.spaceUserId]);
    });
});

describe('a held turn and the typing dots', () => {
    const publicDots = (t: Awaited<ReturnType<typeof setup>>) => t.events().filter((m) => m.publicEvent?.spaceEvent?.event?.spaceIsTyping);
    const ownDots = (t: Awaited<ReturnType<typeof setup>>) =>
        t
            .events()
            .map((m) => m.privateEvent)
            .filter((event) => event?.spaceEvent?.event?.spaceIsTyping)
            .map((event) => [event.receiverUserId, event.spaceEvent.event.spaceIsTyping.isTyping]);

    it('shows them to the holder alone, on while the bot thinks and off after', async () => {
        const t = await setup();
        t.send.mockClear();
        await t.hold();
        expect(ownDots(t)).toEqual([[KHALID.spaceUserId, true]]);
        t.model.write!();
        await settled();
        expect(ownDots(t).at(-1)).toEqual([KHALID.spaceUserId, false]);
        expect(publicDots(t)).toEqual([]);
    });

    it('shows them to nobody once the holder is gone', async () => {
        const t = await setup();
        await t.hold();
        await t.leave(KHALID);
        t.send.mockClear();
        t.model.write!();
        await settled();
        expect([...ownDots(t), ...publicDots(t)]).toEqual([]);
    });

    it('still shows them to everyone for what is said to everyone', async () => {
        const t = await setup();
        t.send.mockClear();
        t.bot.startTyping(SPACE);
        expect(publicDots(t)).toHaveLength(1);
        expect(ownDots(t)).toEqual([]);
    });
});

describe('a typed line answered while its person was alone with the bot', () => {
    /** Khalid alone with the bot types; the reply is not written yet. */
    async function typedAlone() {
        const t = await setup();
        await t.leave(SARA);
        void t.behavior.onChatMessage(SPACE, 'what is my code', 7);
        await settled();
        const sara = () => t.receive({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: SARA } });
        return { ...t, sara };
    }

    it('reaches nobody else when they leave before the first words: no reply, nothing spoken', async () => {
        const t = await typedAlone();
        await t.sara();
        await t.leave(KHALID);
        t.send.mockClear();
        t.model.write!();
        await settled();
        expect(t.said()).toEqual([]);
        expect(t.speech.final).not.toHaveBeenCalled();
    });

    it('sends no error line to anyone else either', async () => {
        const t = await typedAlone();
        await t.sara();
        await t.leave(KHALID);
        t.model.fail!();
        await settled();
        expect(t.said()).toEqual([]);
    });

    it('is theirs alone while they stay, and counts as a typed line in every other way', async () => {
        const t = await typedAlone();
        await t.sara();
        t.model.write!();
        await settled();
        expect(t.said().length).toBeGreaterThan(0);
        expect(new Set(t.said().map((piece) => piece.onlyFor))).toEqual(new Set([KHALID.spaceUserId]));
        expect(t.model.heldDuring).toEqual([false]);
    });

    it('is over with its reply: what the bot says next is for everyone there', async () => {
        const t = await typedAlone();
        t.model.write!();
        await settled();
        await t.sara();
        t.send.mockClear();
        t.bot.sayToBubble(SPACE, 'Lunch is ready');
        expect(t.said().map((piece) => piece.onlyFor)).toEqual([undefined, undefined]);
    });

    it('leaves a line typed with others there for everyone', async () => {
        const t = await setup();
        void t.behavior.onChatMessage(SPACE, 'when is the demo?', 7);
        await settled();
        await t.leave(KHALID);
        t.send.mockClear();
        t.model.write!();
        await settled();
        expect(t.said().length).toBeGreaterThan(0);
        expect(t.said().every((piece) => piece.onlyFor === undefined)).toBe(true);
    });
});

describe('a typed line whose person was alone with the bot when it arrived, and left before it was judged', () => {
    /** A typed line as the game delivers it to the bot. */
    const line = (text: string) => ({
        $case: 'publicEvent',
        publicEvent: {
            spaceName: SPACE,
            senderUserId: KHALID.spaceUserId,
            spaceEvent: { event: { $case: 'spaceMessage', spaceMessage: { message: text, name: KHALID.name } } },
        },
    });
    /** Sara comes and Khalid goes. */
    async function swap(t: Awaited<ReturnType<typeof setup>>) {
        await t.receive({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: SARA } });
        await t.leave(KHALID);
    }
    async function alone() {
        const t = await setup();
        await t.leave(SARA);
        return t;
    }

    it('reaches nobody else when they leave while the line is still on its way to the model', async () => {
        const t = await alone();
        await t.receive(line('what is my code'));
        // The reply has not started: the model was not asked yet, or has not said who the reply is for
        await swap(t);
        await settled();
        t.model.write!();
        await settled();
        expect(t.said()).toEqual([]);
        expect(t.speech.final).not.toHaveBeenCalled();
    });

    it('reaches nobody else when it waited in line behind another answer', async () => {
        const t = await alone();
        await t.receive(line('what is my code'));
        await settled();
        t.ai.quickClassify.mockResolvedValueOnce({ action: 'queue', message: '' });
        await t.receive(line('and my password?'));
        await settled();
        await swap(t);
        t.send.mockClear();
        t.model.write!();
        await settled();
        // The queued line is being answered now
        t.model.write!();
        await settled();
        expect(t.model.heldDuring).toEqual([false, false]);
        expect(t.said()).toEqual([]);
        expect(t.speech.final).not.toHaveBeenCalled();
    });

    it('keeps a quick answer to it from others too', async () => {
        const t = await alone();
        await t.receive(line('what is my code'));
        await settled();
        t.ai.quickClassify.mockResolvedValueOnce({ action: 'answer', message: 'It ends in 11.' });
        await t.receive(line('how does it end?'));
        await settled();
        await swap(t);
        t.send.mockClear();
        t.model.write!();
        await settled();
        expect(t.said()).toEqual([]);
    });

    it('answers a line queued with others there to everyone, apart from the one queued while alone', async () => {
        const t = await alone();
        await t.receive(line('what is my code'));
        await settled();
        t.ai.quickClassify.mockResolvedValue({ action: 'queue', message: '' });
        await t.receive(line('and my password?'));
        await settled();
        await t.receive({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: SARA } });
        await t.receive(line('@Nora when is the demo?'));
        await settled();
        t.model.write!();
        await settled();
        t.send.mockClear();
        t.model.write!();
        await settled();
        expect(new Set(t.said().map((piece) => piece.onlyFor))).toEqual(new Set([KHALID.spaceUserId]));
        t.send.mockClear();
        t.model.write!();
        await settled();
        expect(t.said().length).toBeGreaterThan(0);
        expect(t.said().every((piece) => piece.onlyFor === undefined)).toBe(true);
    });
});

describe('a line typed with others there, while the answer under way is private', () => {
    const WORDED = 'WORDED: about your code';
    const sara = (t: Awaited<ReturnType<typeof setup>>) => t.receive({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: SARA } });
    const line = (text: string) => ({
        $case: 'publicEvent',
        publicEvent: {
            spaceName: SPACE,
            senderUserId: KHALID.spaceUserId,
            spaceEvent: { event: { $case: 'spaceMessage', spaceMessage: { message: text, name: KHALID.name } } },
        },
    });
    /** The last argument of the classifier: whether it was told to write no words. */
    const wordless = (t: Awaited<ReturnType<typeof setup>>) => (t.ai.quickClassify.mock.calls as unknown[][]).map((call) => call[5]);

    /** The answer under way is private to Khalid; Sara is there when he types again. */
    async function privateRunning(how: 'alone as it arrived' | 'judged alone later') {
        const t = await setup();
        let judge = () => {};
        if (how === 'judged alone later') t.model.judging = new Promise<void>((resolve) => (judge = resolve));
        else await t.leave(SARA);
        await t.receive(line('@Nora what is my code'));
        await settled();
        // Judged later: Sara was there as he typed, and has left by the time the reply starts
        if (how === 'judged alone later') await t.leave(SARA);
        judge();
        await settled();
        await sara(t);
        t.send.mockClear();
        return t;
    }

    for (const how of ['alone as it arrived', 'judged alone later'] as const) {
        it.each(['queue', 'answer', 'update'])(`${how}: a "%s" queues silently, and no words are asked for`, async (action) => {
            const t = await privateRunning(how);
            t.ai.quickClassify.mockResolvedValueOnce({ action, message: WORDED });
            await t.receive(line('@Nora when is the demo?'));
            await settled();
            expect(wordless(t)).toEqual([true]);
            expect(t.said()).toEqual([]);
            // The private answer goes on, to him alone; the new line is answered after it, to everyone
            t.model.write!();
            await settled();
            expect(new Set(t.said().map((piece) => piece.onlyFor))).toEqual(new Set([KHALID.spaceUserId]));
            t.send.mockClear();
            t.model.write!();
            await settled();
            expect(t.said().length).toBeGreaterThan(0);
            expect(t.said().every((piece) => piece.onlyFor === undefined)).toBe(true);
            expect(JSON.stringify(t.events())).not.toContain('WORDED');
        });

        it(`${how}: "stop" still stops, without a worded line`, async () => {
            const t = await privateRunning(how);
            t.ai.quickClassify.mockResolvedValueOnce({ action: 'cancel', message: WORDED });
            await t.receive(line('@Nora stop'));
            await settled();
            expect(wordless(t)).toEqual([true]);
            const conversations = (t.behavior as unknown as { activeConversations: Map<number, { isGenerating: boolean; messageQueue: unknown[] }> }).activeConversations;
            expect(conversations.get(7)).toMatchObject({ isGenerating: false, messageQueue: [] });
            expect(JSON.stringify(t.events())).not.toContain('WORDED');
        });
    }

    it('says nothing either when the answer is judged private while the new line is being classified', async () => {
        const t = await setup();
        let judge = () => {};
        t.model.judging = new Promise<void>((resolve) => (judge = resolve));
        await t.receive(line('@Nora what is my code'));
        await settled();
        let classified: (value: { action: string; message: string }) => void = () => {};
        t.ai.quickClassify.mockReturnValueOnce(new Promise((resolve) => (classified = resolve)));
        await t.receive(line('@Nora and my password?'));
        await settled();
        await t.leave(SARA);
        judge();
        await settled();
        await sara(t);
        classified({ action: 'queue', message: WORDED });
        await settled();
        expect(JSON.stringify(t.events())).not.toContain('WORDED');
    });

    it('still words it for him when he is alone as he types again', async () => {
        const t = await setup();
        await t.leave(SARA);
        await t.receive(line('what is my code'));
        await settled();
        t.send.mockClear();
        t.ai.quickClassify.mockResolvedValueOnce({ action: 'queue', message: WORDED });
        await t.receive(line('and my password?'));
        await settled();
        expect(wordless(t)).toEqual([false]);
        expect(t.said().map((piece) => [piece.finalContent, piece.onlyFor])).toEqual([[WORDED, KHALID.spaceUserId]]);
    });
});

describe('a line typed while the answer ends before the line is classified', () => {
    const line = (text: string) => ({
        $case: 'publicEvent',
        publicEvent: {
            spaceName: SPACE,
            senderUserId: KHALID.spaceUserId,
            spaceEvent: { event: { $case: 'spaceMessage', spaceMessage: { message: text, name: KHALID.name } } },
        },
    });
    const queue = (t: Awaited<ReturnType<typeof setup>>) =>
        (t.behavior as unknown as { activeConversations: Map<number, { messageQueue: unknown[] }> }).activeConversations.get(7)?.messageQueue ?? [];

    it.each(['queue', 'answer', 'update', 'fails'].flatMap((action) => [[action, 'public'], [action, 'private']]))('is answered now instead of waiting in a queue nobody empties ("%s", %s answer)', async (action, answer) => {
        const t = await setup();
        if (answer === 'private') await t.leave(SARA);
        await t.receive(line('@Nora what is my code'));
        await settled();
        if (answer === 'private') await t.receive({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: SARA } });
        let classified: () => void = () => {};
        t.ai.quickClassify.mockReturnValueOnce(
            new Promise((resolve, reject) => (classified = () => (action === 'fails' ? reject(new Error('down')) : resolve({ action, message: 'later' }))))
        );
        await t.receive(line('@Nora when is the demo?'));
        await settled();
        t.model.write!();
        await settled();
        t.send.mockClear();
        classified();
        await settled();
        expect(queue(t)).toEqual([]);
        t.model.write!();
        await settled();
        expect(t.said().length).toBeGreaterThan(0);
    });
});

describe('a held turn whose holder stepped out while the bot was thinking', () => {
    it('sends nothing: no answer to the bubble, nothing spoken', async () => {
        const t = await setup();
        await t.hold();
        await t.leave(KHALID);
        t.model.write!();
        await settled();
        expect(t.said()).toEqual([]);
        expect(t.speech.final).not.toHaveBeenCalled();
    });

    it('sends no error line either', async () => {
        const t = await setup();
        await t.hold();
        await t.leave(KHALID);
        t.model.fail!();
        await settled();
        expect(t.said()).toEqual([]);
    });

    it('sends no card, picture or file, and remembers nothing of it as heard by others', async () => {
        const t = await setup();
        const turn = t.bot.privateTurnFor(SPACE, 7);
        await t.leave(KHALID);
        t.send.mockClear();
        inTurn(turn, () => {
            expect(t.bot.sendAskEvent(SPACE, 7, { kind: 'reply', id: 'r', revision: 0, body: 'Your code' })).toBe(false);
            t.bot.sendReplyLimitCard(SPACE, 7, { limit: '5', resetsAt: 'x', who: 'you' });
            expect(t.bot.sendMediaMessage(SPACE, 'http://x.test/a.png', 'image', 'image/png', 'Your code')).toBe(false);
            t.bot.sendChatMessage(SPACE, 'Your code is 4411');
            t.bot.sayToBubble(SPACE, 'Your code is 4411');
            expect(t.bot.heardIn(SPACE, 7)).toEqual({ place: 'nearby', with: [] });
        });
        expect(t.events()).toEqual([]);
    });

    it('reaches nobody given their number after them', async () => {
        const t = await setup();
        await t.hold();
        await t.leave(KHALID);
        await t.receive({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user: { ...SARA, spaceUserId: KHALID.spaceUserId } } });
        t.send.mockClear();
        t.model.write!();
        await settled();
        expect(t.said()).toEqual([]);
    });
});

describe('a held turn while other things happen', () => {
    it('keeps another person alone from being sent anything of it', async () => {
        const t = await setup();
        inTurn(t.bot.privateTurnFor(SPACE, 7), () => {
            expect(t.bot.sendAskEvent(SPACE, 9, { kind: 'reply', id: 'r', revision: 0, body: 'x' })).toBe(false);
            t.bot.sendStreamMessage(SPACE, 'bot-bot-test-player-9-greeting', 'Hello', false);
        });
        expect(t.said()).toEqual([]);
    });

    it('stays a held turn when a typed "stop" arrives while it is busy with a tool', async () => {
        const t = await setup();
        await t.hold('send Fahad the date');
        const write = t.model.write!;
        await t.behavior.onChatMessage(SPACE, 'stop', 7);
        write();
        await settled();
        // What the held turn still does (a card it asks for) is still asked as held and said out loud
        expect(t.model.heldDuring).toEqual([true]);
        expect(t.bot.answersHeld(7)).toBe(false);
    });
});

describe('a card picked later', () => {
    const lastPiece = (t: Awaited<ReturnType<typeof setup>>) => t.said().at(-1)!;

    it('asked in a held turn, brings an answer for its person alone, whatever they said last', async () => {
        const t = await setup();
        vi.spyOn(t.bot, 'inBubble').mockReturnValue(true);
        expect(await t.bot.answerFromCard(SPACE, 7, 'The second one', true)).toBe(true);
        await settled();
        t.model.write!();
        await settled();
        expect(lastPiece(t).onlyFor).toBe(KHALID.spaceUserId);
    });

    it('asked in front of everyone, is answered to everyone though their last line was held', async () => {
        const t = await setup();
        vi.spyOn(t.bot, 'inBubble').mockReturnValue(true);
        await t.hold();
        t.model.write!();
        await settled();
        await t.bot.answerFromCard(SPACE, 7, 'The second one');
        await settled();
        t.model.write!();
        await settled();
        expect(lastPiece(t).onlyFor).toBeUndefined();
    });

    it('carries that it was asked in a held turn from the question to the pick', async () => {
        const picked = vi.fn(async () => true);
        const cards = new QuestionCards({
            cards: { send: async () => '$', say: async () => undefined },
            nearby: { card: async () => undefined, reply: async () => undefined, say: async () => undefined, write: async () => null },
            waitMinutes: async () => 10,
            picked,
        });
        const person = { uuid: KHALID.uuid, name: 'Khalid', playerId: 7 };
        const asked = { before: 'the trip', question: 'Which day?', choices: [{ id: 'a', label: 'Sunday' }, { id: 'b', label: 'Monday' }], multiple: false };
        const shown: string[] = [];
        Object.assign((cards as unknown as { deps: { nearby: object } }).deps.nearby, {
            card: async (_bot: string, _room: string, _person: unknown, field: { id: string }) => void shown.push(field.id),
        });
        await inTurn({ playerId: 7, spaceName: SPACE }, () => cards.ask({ botId: 'bot-test', roomId: SPACE, person, asked: asked as never }));
        // The tap comes from outside any turn
        expect(privateTurn()).toBeUndefined();
        await cards.handleTap('bot-test', SPACE, person, { ask: shown[0], revision: 1, tap: { action: 'pick', choices: ['b'] } as never });
        await settled();
        expect(picked).toHaveBeenCalledWith(expect.objectContaining({ alone: true }));
    });
});

describe('a question card asked by a line typed while alone', () => {
    const asked = { before: 'the trip', question: 'Which day?', choices: [{ id: 'a', label: 'Sunday' }, { id: 'b', label: 'Monday' }], multiple: false };
    const person = { uuid: KHALID.uuid, name: 'Khalid', playerId: 7 };
    const typedAlone = { playerId: 7, spaceName: SPACE, typed: true as const };

    /** The cards as the server wires them: a pick goes back to the bot with the mark the card kept. */
    async function cardsFor() {
        const t = await setup();
        vi.spyOn(t.bot, 'inBubble').mockReturnValue(true);
        const shown: string[] = [];
        const picks: unknown[] = [];
        const cards = new QuestionCards({
            cards: { send: async () => '$', say: async () => undefined },
            nearby: { card: async (_bot: string, _room: string, _person: unknown, field: { id: string }) => void shown.push(field.id), reply: async () => undefined, say: async () => undefined, write: async () => null } as never,
            waitMinutes: async () => 10,
            picked: async (picked) => {
                picks.push(picked.alone);
                return t.bot.answerFromCard(picked.roomId, picked.person.playerId!, picked.text, picked.alone);
            },
        });
        const ask = () => cards.ask({ botId: 'bot-test', roomId: SPACE, person, asked: asked as never });
        const pick = () => cards.handleTap('bot-test', SPACE, person, { ask: shown[0], revision: 1, tap: { action: 'pick', choices: ['b'] } as never });
        return { ...t, ask, pick, picks };
    }

    async function pickedWithSaraThere(t: Awaited<ReturnType<typeof cardsFor>>) {
        t.send.mockClear();
        await t.pick();
        await settled();
        t.model.write!();
        await settled();
        expect(t.picks).toEqual(['typed']);
        expect(t.said().length).toBeGreaterThan(0);
        expect(new Set(t.said().map((piece) => piece.onlyFor))).toEqual(new Set([KHALID.spaceUserId]));
        // As a typed line, not a held one: logged, remembered and counted like any other
        expect(t.model.heldDuring).toEqual([false]);
    }

    it('brings the pick back to them alone, though others are there at the tap', async () => {
        const t = await cardsFor();
        await inTurn(typedAlone, t.ask);
        await pickedWithSaraThere(t);
    });

    it('does so too when the card was already open and is asked for again while alone', async () => {
        const t = await cardsFor();
        await t.ask();
        await inTurn(typedAlone, t.ask);
        await pickedWithSaraThere(t);
    });
});

describe('a walk asked for in a held turn', () => {
    async function arrive(followers: number[], typed?: true) {
        const t = await setup();
        const position = t.bot.getState().getPosition();
        inTurn({ ...t.bot.privateTurnFor(SPACE, 7), ...(typed ? { typed } : {}) }, () => t.behavior.startLeading('uuid-khalid', { type: 'area', name: 'Kitchen', position: { ...position } }));
        vi.spyOn(t.bot, 'getNearbyPlayers').mockReturnValue(followers.map((userId) => ({ userId, position: { ...position } })) as never);
        vi.spyOn(t.bot, 'getIsFollowingPath').mockReturnValue(false);
        const told: Array<[number[], number | undefined]> = [];
        vi.spyOn(t.behavior as unknown as { sendAreaArrivalMessage(area: string, list: Array<{ userId: number }>): Promise<void> }, 'sendAreaArrivalMessage').mockImplementation(async (_area, list) => {
            told.push([list.map((one) => one.userId), privateTurn()?.playerId]);
        });
        t.behavior.update(16);
        await settled();
        return told;
    }

    it('ends with a line for its holder alone, about them alone', async () => {
        expect(await arrive([9, 7])).toEqual([[[7], 7]]);
    });

    it('ends with no line for anyone when the holder did not come', async () => {
        expect(await arrive([9])).toEqual([[[], 7]]);
    });

    it('asked by a line typed while alone, ends the same way', async () => {
        expect(await arrive([9, 7], true)).toEqual([[[7], 7]]);
    });
});

describe('the log of conversations others can read', () => {
    it('gets nothing of a held turn', async () => {
        const storage = new ConversationStorage({ isConfigured: () => false } as never);
        const save = vi.spyOn(storage as unknown as { saveToAdminAPI(): Promise<void> }, 'saveToAdminAPI').mockResolvedValue(undefined);
        await inTurn({ playerId: 7 }, () => storage.addMessage('bot-test', KHALID.uuid, 'what is my code', 'person'));
        expect(save).not.toHaveBeenCalled();
        // A typed line stays in it, also when it was answered to its person alone
        await inTurn({ playerId: 7, typed: true }, () => storage.addMessage('bot-test', KHALID.uuid, 'where is the report?', 'person'));
        expect(save).toHaveBeenCalledTimes(1);
        save.mockClear();
        await storage.addMessage('bot-test', KHALID.uuid, 'when is the demo?', 'person');
        expect(save).toHaveBeenCalledTimes(1);
    });
});

describe('a question card nobody answers, asked in a held turn', () => {
    const asked = { before: 'the trip', question: 'Which day?', choices: [{ id: 'a', label: 'Sunday' }, { id: 'b', label: 'Monday' }], multiple: false };
    const person = { uuid: KHALID.uuid, name: 'Khalid', playerId: 7 };

    /** The cards and their way into the bubble as the server wires them, with the clock in the test's hand. */
    async function expiring() {
        const t = await setup();
        vi.spyOn(t.bot, 'inBubble').mockReturnValue(true);
        // The game takes what is sent
        t.send.mockReturnValue(true);
        const nearby = new NearbyAsks({ bot: () => t.bot, quick: async () => '', approvals: () => undefined });
        // Before the cards are made: they keep the clock they were made with
        vi.useFakeTimers();
        const cards = new QuestionCards({ cards: { send: async () => '$', say: async () => undefined }, nearby, waitMinutes: async () => 10, picked: async () => undefined });
        await inTurn({ playerId: 7, spaceName: SPACE, who: KHALID.uuid }, () => cards.ask({ botId: 'bot-test', roomId: SPACE, person, asked: asked as never }));
        const sent = () =>
            t.events().flatMap((m) => (m.privateEvent?.spaceEvent.event.$case === 'botAsk' ? [[m.privateEvent.receiverUserId, /expired/.test(m.privateEvent.spaceEvent.event.botAsk.body)]] : []));
        t.send.mockClear();
        const runOut = () => vi.advanceTimersByTimeAsync(11 * 60_000);
        const join = (user: typeof KHALID) => t.receive({ $case: 'addSpaceUserMessage', addSpaceUserMessage: { spaceName: SPACE, user } });
        return { ...t, sent, runOut, join };
    }

    afterEach(() => vi.useRealTimers());

    it('is ended on the screen of its person, under the number they have after a reload, and nobody else', async () => {
        const t = await expiring();
        await t.leave(KHALID);
        // Someone else is given their old number, and they come back with a new one
        await t.join({ ...SARA, spaceUserId: KHALID.spaceUserId, uuid: 'uuid-omar' });
        await t.join({ ...KHALID, spaceUserId: 'room-1_21' });
        await t.runOut();
        expect(t.sent()).toEqual([['room-1_21', true]]);
    });

    it('is sent to nobody while its person is away, not even to whoever has their old number', async () => {
        const t = await expiring();
        await t.leave(KHALID);
        await t.join({ ...SARA, spaceUserId: KHALID.spaceUserId, uuid: 'uuid-omar' });
        await t.runOut();
        expect(t.sent()).toEqual([]);
    });
});

