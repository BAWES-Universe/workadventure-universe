/**
 * A Brick that walks you there (game #2406): a visiting Brick guides only its owner and offers the room's own Brick to
 * anyone else; "Go with" is checked and good once; and its owner ends a visit by talking.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GuideTripState } from '@workadventure/messages';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { AIService } from '../ai/AIService';
import { BotClient } from '../client/BotClient';
import { resolveGuideTarget, runVisitTool, staysWithOwner, visitTools, whereFrom } from '../ai/VisitTools';
import { BotManager } from '../server/BotManager';
import { GUIDE_OFFER_MS, GuideOffers, type BrickPort } from '../server/BrickGuides';
import { ConversationMemory } from '../memory/ConversationMemory';

const KHALID = 'uuid-khalid';
const NOURA = 'uuid-noura';
const ROOM = 'https://play.test/_/acme/souk.tmj';
const AT = { x: 500, y: 500 };
const SHOP = { type: 'area' as const, name: 'Spice shop', position: { x: 900, y: 100 } };

/** A bot on the map, as the manager and a tool see it. */
function fakeClient(options: { name?: string; userId?: number; position?: { x: number; y: number }; taken?: boolean; mayChat?: boolean; way?: boolean; owner?: { uuid: string; name: string } } = {}) {
    const behavior = {
        isTaken: vi.fn(() => options.taken ?? false),
        visitingOwner: () => (options.owner ? { ...options.owner, visiting: true } : undefined),
        getPersonForAccess: () => ({ signedIn: true, identifier: NOURA }),
    };
    return {
        behavior,
        getBehavior: () => behavior,
        getRoomUrl: () => ROOM,
        getUserId: () => options.userId ?? 50,
        getState: () => ({ getPosition: () => options.position ?? { x: 400, y: 500 } }),
        getFullConfig: () => ({ name: options.name }),
        mayChatWith: vi.fn(async () => options.mayChat ?? true),
        canReach: vi.fn(async () => options.way ?? true),
        getPlayerInfo: vi.fn((): unknown => ({ userId: 7, uuid: NOURA, name: 'Noura', position: AT })),
        getAllPeople: vi.fn((): unknown[] => []),
        personUuid: vi.fn((userId: number) => (userId === 7 ? NOURA : userId === 8 ? KHALID : undefined)),
        leadPersonToTarget: vi.fn(async () => undefined),
        sendGuideTrip: vi.fn(),
        queueGuideOffer: vi.fn(),
    };
}

function manager() {
    const admin = { isConfigured: () => true, leaveVisit: vi.fn() };
    const botManager = new BotManager(admin as never, {} as never);
    const internals = botManager as unknown as {
        bots: Map<string, unknown>;
        visitors: Map<string, { botId: string; roomUrl: string }>;
    };
    const put = (botId: string, client: ReturnType<typeof fakeClient>, config: Record<string, unknown> = {}) =>
        internals.bots.set(botId, { botId, client, status: 'connected', config: { botId, name: client.getFullConfig().name ?? botId, roomUrl: ROOM, ...config }, lastHeartbeat: 0 });
    const despawn = vi.spyOn(botManager, 'despawnBot').mockImplementation(async (botId: string) => void internals.bots.delete(botId));
    const visiting = (client: ReturnType<typeof fakeClient>) => {
        put('brick-moss', client, { brick: { ownerId: 'user-khalid', visiting: { ownerUuid: KHALID, ownerName: 'Khalid' } } });
        internals.visitors.set(KHALID, { botId: 'brick-moss', roomUrl: ROOM });
    };
    return { botManager, admin, internals, put, despawn, visiting };
}

const seeker = { userId: 7, uuid: NOURA, position: AT, person: { signedIn: true, identifier: NOURA } };

describe("the room's own Brick a visiting Brick offers", () => {
    it('is the nearest free one this person may chat with and that has a way, never a visiting one or itself', async () => {
        const { botManager, put } = manager();
        const moss = fakeClient({ name: 'Moss', position: AT });
        put('moss', moss, { brick: { visiting: { ownerUuid: KHALID } } });
        put('other-visitor', fakeClient({ name: 'Rio', position: AT }), { brick: { visiting: { ownerUuid: 'uuid-x' } } });
        put('closed', fakeClient({ name: 'Closed', position: { x: 501, y: 500 }, mayChat: false }));
        put('walled', fakeClient({ name: 'Walled', position: { x: 502, y: 500 }, way: false }));
        put('far', fakeClient({ name: 'Far', userId: 61, position: { x: 100, y: 100 } }));
        put('nora', fakeClient({ name: 'Nora', userId: 60, position: { x: 450, y: 500 } }));

        expect(await botManager.bricks.findRoomGuide(moss as never, seeker, SHOP)).toEqual({ kind: 'free', botId: 'nora', userId: 60, name: 'Nora' });
    });

    it('is said to be busy only when none is free, and is none when there is none', async () => {
        const { botManager, put } = manager();
        const moss = fakeClient();
        expect(await botManager.bricks.findRoomGuide(moss as never, seeker, SHOP)).toBeUndefined();
        put('nora', fakeClient({ name: 'Nora', userId: 60, taken: true }));
        expect(await botManager.bricks.findRoomGuide(moss as never, seeker, SHOP)).toMatchObject({ kind: 'busy', name: 'Nora' });
        put('sami', fakeClient({ name: 'Sami', userId: 62, position: { x: 100, y: 100 } }));
        expect(await botManager.bricks.findRoomGuide(moss as never, seeker, SHOP)).toMatchObject({ kind: 'free', name: 'Sami' });
    });
});

describe('"Go with"', () => {
    function offered(guideOptions: Parameters<typeof fakeClient>[0] = {}) {
        const made = manager();
        const moss = fakeClient();
        const nora = fakeClient({ name: 'Nora', userId: 60, ...guideOptions });
        made.put('nora', nora);
        const offerId = made.botManager.bricks.offerGuide(moss as never, seeker, { kind: 'free', botId: 'nora', userId: 60, name: 'Nora' }, SHOP, false);
        return { ...made, nora, offerId };
    }

    it('starts the trip from where the person is, once for two taps', async () => {
        const { botManager, nora, offerId } = offered();
        await botManager.bricks.guideCome(nora as never, 7, offerId);
        await botManager.bricks.guideCome(nora as never, 7, offerId);

        expect(nora.leadPersonToTarget).toHaveBeenCalledTimes(1);
        expect(nora.leadPersonToTarget).toHaveBeenCalledWith({ userId: 7, arabic: false, at: AT, tripId: offerId }, SHOP);
        expect(nora.sendGuideTrip).not.toHaveBeenCalled();
    });

    it.each([
        ['it is no longer free', { taken: true }, 7],
        ['there is no way', { way: false }, 7],
        ['someone else taps it', {}, 9],
    ])('says it cannot come when %s', async (_why, options, userId) => {
        const { botManager, nora, offerId } = offered(options);
        nora.getPlayerInfo.mockImplementation(() => ({ userId, uuid: userId === 7 ? NOURA : 'uuid-stranger', position: AT }));
        await botManager.bricks.guideCome(nora as never, userId, offerId);

        expect(nora.leadPersonToTarget).not.toHaveBeenCalled();
        expect(nora.sendGuideTrip).toHaveBeenCalledWith(expect.objectContaining({ person: userId, tripId: offerId, state: GuideTripState.GUIDE_LEFT }));
    });

    it('ends after some minutes, and when the guide leaves the map', () => {
        vi.useFakeTimers();
        const offers = new GuideOffers();
        const offer = { botId: 'nora', roomUrl: ROOM, userId: 7, uuid: NOURA, target: SHOP, arabic: false, at: AT };
        const by = { botId: 'nora', roomUrl: ROOM, userId: 7, uuid: NOURA };
        const late = offers.add(offer);
        vi.advanceTimersByTime(GUIDE_OFFER_MS + 1);
        expect(offers.take(late, by)).toBe('gone');
        const left = offers.add(offer);
        offers.forget('nora');
        expect(offers.take(left, by)).toBe('gone');
        vi.useRealTimers();
    });
});

describe('the card under a reply', () => {
    function client() {
        const bot = Object.create(BotClient.prototype) as BotClient;
        const send = vi.fn();
        Object.assign(bot, { guideOffers: new Map(), config: { name: 'Moss' }, send, spaceUserIdOf: (_space: string, userId: number) => `room_${userId}` });
        return { bot, send };
    }
    const offer = { offerId: 'o-1', guideUserId: 60, guideName: 'Nora' };

    it('goes once, to the person who asked and nobody else', () => {
        const { bot, send } = client();
        bot.queueGuideOffer('space', 7, offer);
        bot.flushGuideOffer('space', 8);
        expect(send).not.toHaveBeenCalled();
        bot.flushGuideOffer('space', 7);
        bot.flushGuideOffer('space', 7);

        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0].message.publicEvent.spaceEvent.event.spaceMessage).toMatchObject({ onlyFor: 'room_7', guideOffer: offer });
    });

    it('is dropped with a reply that was stopped', () => {
        const { bot, send } = client();
        bot.queueGuideOffer('space', 7, offer);
        bot.flushGuideOffer('space', 7, true);
        bot.flushGuideOffer('space', 7);
        expect(send).not.toHaveBeenCalled();
    });
});

describe('a visit ended by talking', () => {
    const left = { left: true, place: 'Lantern Souk' };

    it('keeps the Brick on the map until its answer is out', async () => {
        const { botManager, admin, visiting, despawn } = manager();
        visiting(fakeClient({ name: 'Moss' }));
        admin.leaveVisit.mockResolvedValue(left);

        await botManager.leaveVisit('brick-moss', KHALID, 8);
        expect(admin.leaveVisit).toHaveBeenCalledWith('brick-moss', KHALID);
        expect(despawn).not.toHaveBeenCalled();
        botManager.bricks.replied('brick-moss', 7);
        botManager.bricks.replied('brick-moss', 8);
        await vi.waitFor(() => expect(despawn).toHaveBeenCalledWith('brick-moss'));
    });

    it('takes it off the map at once when told in its chat, and still answers when that fails', async () => {
        const { botManager, admin, visiting, despawn } = manager();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        visiting(fakeClient({ name: 'Moss' }));
        admin.leaveVisit.mockResolvedValue(left);
        despawn.mockRejectedValueOnce(new Error('registry down'));

        expect(await botManager.leaveVisit('brick-moss', KHALID)).toEqual(left);
        expect(despawn).toHaveBeenCalledWith('brick-moss');
    });

    it('stays when Orbit says this person may not ask', async () => {
        const { botManager, admin, visiting, despawn } = manager();
        visiting(fakeClient({ name: 'Moss' }));
        admin.leaveVisit.mockResolvedValue({ left: false, reason: 'not_allowed' });

        expect(await botManager.leaveVisit('brick-moss', NOURA)).toEqual({ left: false, reason: 'not_allowed' });
        expect(despawn).not.toHaveBeenCalled();
    });
});

function port(over: Partial<Record<keyof BrickPort, unknown>> = {}) {
    return {
        findRoomGuide: vi.fn(async () => undefined),
        offerGuide: vi.fn(() => 'offer-1'),
        guideCome: vi.fn(),
        visitOf: vi.fn(() => undefined),
        leave: vi.fn(),
        replied: vi.fn(),
        ...over,
    } as unknown as BrickPort & Record<keyof BrickPort, ReturnType<typeof vi.fn>>;
}

describe('a visiting Brick asked for the way by someone else', () => {
    const moss = () => fakeClient({ name: 'Moss', owner: { uuid: KHALID, name: 'Khalid' } });
    const ask = (client: ReturnType<typeof fakeClient>, bricks: BrickPort, playerId = 7) =>
        staysWithOwner({ client: client as never, port: bricks, playerId, position: AT, spaceName: 'space', target: SHOP, message: 'take me' });

    it("stays, and offers the room's Brick with a card for the asker", async () => {
        const client = moss();
        const bricks = port({ findRoomGuide: vi.fn(async () => ({ kind: 'free', botId: 'nora', userId: 60, name: 'Nora' })) });
        const said = await ask(client, bricks);

        expect(said?.message).toContain('You stay with Khalid');
        expect(said?.message).toContain('Nora looks after this room and can take them now');
        expect(client.queueGuideOffer).toHaveBeenCalledWith('space', 7, { offerId: 'offer-1', guideUserId: 60, guideName: 'Nora' });
    });

    it('says only that a busy one can later, and where the place is when there is none', async () => {
        const client = moss();
        const busy = await ask(client, port({ findRoomGuide: vi.fn(async () => ({ kind: 'busy', botId: 'nora', userId: 60, name: 'Nora' })) }));
        expect(busy?.message).toContain('once free');
        const none = await ask(client, port());
        expect(none?.message).toContain('Spice shop is up and to the right from here');
        expect(client.queueGuideOffer).not.toHaveBeenCalled();
    });

    it('walks its owner itself', async () => {
        expect(await ask(moss(), port(), 8)).toBeUndefined();
        expect(whereFrom(AT, { x: 100, y: 500 })).toBe('to the left');
    });

    it('starts no trip when the model calls navigate_to for them', async () => {
        const client = moss();
        const ai = new AIService(null!, null!, '', { getAreas: async () => [{ name: 'Spice shop', x: 880, y: 80, width: 40, height: 40 }] } as never);
        ai.useBricks(port());

        const [result] = await ai['executeToolCalls'](
            [{ id: 't', name: 'navigate_to', arguments: JSON.stringify({ targetType: 'area', targetName: 'spice' }) }],
            client as never,
            undefined,
            new Map(),
            undefined,
            'space',
            'brick-moss',
            7
        );

        expect(result.result).toMatchObject({ success: false, stays: true });
        expect(client.leadPersonToTarget).not.toHaveBeenCalled();
    });

    it('sends the card after the reply is out, and lets a Brick that was told to go leave then', async () => {
        const ai = new AIService(null!, null!, '');
        const bricks = port();
        ai.useBricks(bricks);
        const order: string[] = [];
        vi.spyOn(ai, 'streamBotResponse').mockImplementation(async function* () {
            yield { content: 'hi', done: true };
            order.push('said');
        });
        const client = { flushGuideOffer: vi.fn(() => order.push('card')) };
        for await (const chunk of ai.generateBotResponseStream('brick-moss', 7, 'hi', '', 'p', 'space', '', client as never)) void chunk;

        expect(order).toEqual(['said', 'card']);
        expect(client.flushGuideOffer).toHaveBeenCalledWith('space', 7, undefined);
        expect(bricks.replied).toHaveBeenCalledWith('brick-moss', 7);
    });
});

describe('where a trip goes', () => {
    const area = (name: string, x: number) => ({ name, x, y: 0, width: 10, height: 10 });
    const to = (type: string, name: string, all: string[]) => {
        const client = fakeClient();
        client.getAllPeople.mockReturnValue(all.map((one, i) => ({ userId: i, name: one, position: { x: i, y: 0 } })));
        const mapData = { getAreas: async () => all.map((one, i) => area(one, i * 100)) };
        return resolveGuideTarget(client as never, mapData as never, () => false, type, name);
    };

    it('is the place or person with that very name, whatever comes before it in the list', async () => {
        expect(await to('area', ' meeting  ROOM', ['Meeting room 2', 'Meeting room'])).toMatchObject({ name: 'Meeting room', position: { x: 105 } });
        expect(await to('person', 'sara', ['Sara K', 'Sara'])).toMatchObject({ name: 'Sara', userId: 1 });
    });

    it('is the only one that holds a part of a name, and asks which when several do', async () => {
        expect(await to('area', 'spice', ['Meeting room', 'Spice shop'])).toMatchObject({ name: 'Spice shop' });
        expect(await to('area', 'meeting', ['Meeting room 2', 'Meeting room'])).toEqual({ error: 'Several names match "meeting": Meeting room 2, Meeting room. Ask which one they mean' });
        expect(await to('person', 'sara', ['Sara K', 'Sara M'])).toMatchObject({ error: expect.stringContaining('Sara K, Sara M') });
        expect(await to('area', ' ', ['Meeting room'])).toEqual({ error: 'Could not find area named " "' });
    });
});

describe('the visit tools', () => {
    let memory: ConversationMemory;
    const mine = () => {
        memory.startConversation?.('brick-moss', -1);
        const kept = memory.getMemory('brick-moss', -1)!;
        kept.userUuid = KHALID;
        return kept;
    };
    beforeEach(() => {
        memory = new ConversationMemory();
    });
    afterEach(() => vi.restoreAllMocks());

    const names = (tools: Array<{ function: { name: string } }>) => tools.map((tool) => tool.function.name);
    const context = (bricks: BrickPort, over: Record<string, unknown> = {}) => ({ botId: 'brick-moss', playerId: -1, port: bricks, memory: mine(), mapData: undefined, isBot: () => false, message: 'x', ...over }) as never;

    it('are offered only where they can work', () => {
        const away = port();
        const visit = { ownerUuid: KHALID, roomUrl: ROOM, client: fakeClient() };
        const here = port({ visitOf: vi.fn(() => visit) });
        expect(names(visitTools({ botId: 'b', ownerDm: true, ownerUuid: KHALID, port: away }))).toEqual(['come_along', 'take_me_to']);
        expect(names(visitTools({ botId: 'b', ownerDm: true, ownerUuid: KHALID, port: here }))).toEqual(['end_visit', 'take_me_to']);
        expect(visitTools({ botId: 'b', ownerDm: false, ownerUuid: NOURA, port: here })).toEqual([]);
        const moss = fakeClient({ owner: { uuid: KHALID, name: 'Khalid' } });
        expect(names(visitTools({ botId: 'b', botClient: moss as never, ownerDm: false, ownerUuid: NOURA, port: here }))).toEqual(['end_visit']);
        expect(visitTools({ botId: 'b', botClient: fakeClient() as never, ownerDm: false, ownerUuid: NOURA, port: here })).toEqual([]);
    });

    it('ends its visit when the person says "go home", and notes the line for the chat', async () => {
        const bricks = port({
            visitOf: vi.fn(() => ({ ownerUuid: KHALID, roomUrl: ROOM, client: fakeClient() })),
            leave: vi.fn(async () => ({ left: true, place: 'Lantern Souk' })),
        });
        const result = await runVisitTool('end_visit', {}, context(bricks, { message: 'go home' }));

        expect(bricks.leave).toHaveBeenCalledWith('brick-moss', KHALID, undefined);
        expect(result.message).toContain('Your visit is over');
        expect(mine().pendingVisit).toEqual({ did: 'left', brickId: 'brick-moss', place: 'Lantern Souk' });
    });

    it('asks the game to bring it along, without saying it has arrived', async () => {
        const result = await runVisitTool('come_along', {}, context(port()));
        expect(result.success).toBe(true);
        expect(result.message).toContain('You have not arrived');
        expect(mine().pendingVisit).toEqual({ did: 'come', brickId: 'brick-moss' });
    });

    it('tells anyone else nearby that only the person it came with can end its visit', async () => {
        const moss = fakeClient({ owner: { uuid: KHALID, name: 'Khalid' } });
        const bricks = port({ leave: vi.fn(async () => ({ left: false, reason: 'not_allowed' })) });
        const result = await runVisitTool('end_visit', {}, context(bricks, { client: moss, playerId: 7 }));

        expect(bricks.leave).toHaveBeenCalledWith('brick-moss', NOURA, 7);
        expect(result).toEqual({ success: false, message: 'Only the person you came with can end your visit. Say so in one short sentence, and stay.' });
    });

    it.each([
        { message: 'Take me to the spice shop', arabic: false },
        { message: 'خذني إلى محل التوابل', arabic: true },
    ])('guides the owner in their language when nearby and offers to come when away ($message)', async ({ message, arabic }) => {
        const away = await runVisitTool('take_me_to', { targetType: 'area', targetName: 'spice' }, context(port()));
        expect(away.success).toBe(false);
        expect(away.message).toContain('offer to come');

        const client = fakeClient();
        client.getAllPeople.mockReturnValue([{ userId: 8, name: 'Khalid', position: AT }]);
        const bricks = port({ visitOf: vi.fn(() => ({ ownerUuid: KHALID, roomUrl: ROOM, client })) });
        const mapData = { getAreas: async () => [{ name: 'Spice shop', x: 880, y: 80, width: 40, height: 40 }] };
        const result = await runVisitTool('take_me_to', { targetType: 'area', targetName: 'spice' }, context(bricks, { mapData, message }));

        expect(result.success).toBe(true);
        expect(client.leadPersonToTarget).toHaveBeenCalledWith({ userId: 8, arabic, at: AT }, SHOP);
    });
});
