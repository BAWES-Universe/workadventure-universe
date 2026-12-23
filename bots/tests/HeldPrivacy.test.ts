/**
 * A turn said by holding a bot's button is private to the holder and the bot, whatever happens while it is answered: the
 * holder stepping out, someone walking in, a typed line meanwhile, a card picked later, the end of a walk.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdleBehavior } from '../behaviors/IdleBehavior';
import { BotClient } from '../client/BotClient';
import { inTurn, privateTurn } from '../client/PrivateTurn';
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
    const speech = { begin: vi.fn(), final: vi.fn(), arrived: vi.fn(), wantsAll: () => false, spaceLeft: vi.fn(), endFor: vi.fn() };
    inner.speech = speech;

    const model: { write?: () => void; fail?: () => void; during: unknown[]; heldDuring: boolean[] } = { during: [], heldDuring: [] };
    const ai = {
        quickClassify: vi.fn(async () => ({ action: 'cancel', message: '' })),
        isRestingLine: () => false,
        generateBotResponseStream: async function* () {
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
    const typing = (t: Awaited<ReturnType<typeof setup>>) =>
        t.events().filter((m) => m.publicEvent?.spaceEvent?.event?.spaceIsTyping?.isTyping === true);

    it('shows none, because everyone in the space would see them', async () => {
        const t = await setup();
        t.send.mockClear();
        await t.hold();
        t.model.write!();
        await settled();
        expect(typing(t)).toEqual([]);
    });

    it('still shows them for what is said to everyone', async () => {
        const t = await setup();
        t.send.mockClear();
        t.bot.startTyping(SPACE);
        expect(typing(t)).toHaveLength(1);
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

describe('a walk asked for in a held turn', () => {
    async function arrive(followers: number[]) {
        const t = await setup();
        const position = t.bot.getState().getPosition();
        inTurn(t.bot.privateTurnFor(SPACE, 7), () => t.behavior.startLeading('uuid-khalid', { type: 'area', name: 'Kitchen', position: { ...position } }));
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
});

describe('the log of conversations others can read', () => {
    it('gets nothing of a held turn', async () => {
        const storage = new ConversationStorage({ isConfigured: () => false } as never);
        const save = vi.spyOn(storage as unknown as { saveToAdminAPI(): Promise<void> }, 'saveToAdminAPI').mockResolvedValue(undefined);
        await inTurn({ playerId: 7 }, () => storage.addMessage('bot-test', KHALID.uuid, 'what is my code', 'person'));
        expect(save).not.toHaveBeenCalled();
        await storage.addMessage('bot-test', KHALID.uuid, 'when is the demo?', 'person');
        expect(save).toHaveBeenCalledTimes(1);
    });
});
