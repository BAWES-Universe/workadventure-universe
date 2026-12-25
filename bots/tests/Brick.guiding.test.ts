/**
 * A Brick that walks you there (game #2406): a visiting Brick guides only its owner and offers the room's own Brick to
 * anyone else; "Go with" is checked and good once; and a visit ends by talking or when a host asks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GuideTripState } from '@workadventure/messages';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { AIService } from '../ai/AIService';
import { BotClient } from '../client/BotClient';
import { runVisitTool, staysWithOwner, visitTools, whereFrom } from '../ai/VisitTools';
import { BotManager } from '../server/BotManager';
import { GUIDE_OFFER_MS, GuideOffers, type BrickPort } from '../server/BrickGuides';
import { backWhen, brickLeftWords } from '../server/BrickLeftWords';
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
    const admin = { isConfigured: () => true, leaveVisit: vi.fn(), noticeBrickLeft: vi.fn(async () => undefined) };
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

describe('a visit ended by talking or by a host', () => {
    const left = (by: 'owner' | 'host') => ({
        left: true,
        by,
        place: 'Lantern Souk',
        owner: { uuid: KHALID, name: 'Khalid', matrixUserId: '@khalid:matrix.test', language: 'en' },
        host: { name: 'Noura' },
    });

    it('keeps the Brick on the map until its answer is out', async () => {
        const { botManager, admin, visiting, despawn } = manager();
        visiting(fakeClient({ name: 'Moss' }));
        admin.leaveVisit.mockResolvedValue(left('owner'));

        await botManager.leaveVisit('brick-moss', KHALID, ROOM, 8);
        expect(despawn).not.toHaveBeenCalled();
        botManager.bricks.replied('brick-moss', 7);
        botManager.bricks.replied('brick-moss', 8);
        await vi.waitFor(() => expect(despawn).toHaveBeenCalledWith('brick-moss'));
    });

    it('still answers the host, tells the owner and keeps the wait when taking the Brick off the map fails', async () => {
        const { botManager, admin, visiting, despawn } = manager();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        visiting(fakeClient({ name: 'Moss' }));
        const answer = { ...left('host'), backAt: '2026-12-26T10:00:00.000Z' };
        admin.leaveVisit.mockResolvedValue(answer);
        despawn.mockRejectedValueOnce(new Error('registry down'));
        const teller = vi.fn(async () => true);
        botManager.setLeftTeller(teller);

        expect(await botManager.leaveVisit('brick-moss', NOURA, ROOM)).toEqual(answer);
        await vi.waitFor(() => expect(teller).toHaveBeenCalledTimes(1));
        expect((botManager as unknown as { waits: Map<string, unknown> }).waits.get('brick-moss')).toMatchObject({ backAt: answer.backAt });
    });

    it('tells the owner in the Brick\'s own chat when a host sent it home', async () => {
        const { botManager, admin, visiting, despawn } = manager();
        visiting(fakeClient({ name: 'Moss' }));
        admin.leaveVisit.mockResolvedValue(left('host'));
        const teller = vi.fn(async () => true);
        botManager.setLeftTeller(teller);

        await botManager.leaveVisit('brick-moss', NOURA, ROOM);

        expect(despawn).toHaveBeenCalledWith('brick-moss');
        await vi.waitFor(() =>
            expect(teller).toHaveBeenCalledWith('brick-moss', '@khalid:matrix.test', 'A host of Lantern Souk asked me to leave, so I went home. We can still talk here any time.', {
                did: 'left',
                brickId: 'brick-moss',
                place: 'Lantern Souk',
            })
        );
        expect(admin.noticeBrickLeft).not.toHaveBeenCalled();
    });

    it('tells the owner when it can go back, on their clock, and keeps that to say again', async () => {
        const { botManager, admin, visiting } = manager();
        visiting(fakeClient({ name: 'Moss' }));
        const backAt = new Date(Date.now() + 24 * 3_600_000).toISOString();
        admin.leaveVisit.mockResolvedValue({ ...left('host'), owner: { ...left('host').owner, timeZone: 'Asia/Kuwait' }, backAt });
        const teller = vi.fn(async (..._args: unknown[]) => true);
        botManager.setLeftTeller(teller);

        await botManager.leaveVisit('brick-moss', NOURA, ROOM);

        await vi.waitFor(() => expect(teller).toHaveBeenCalled());
        expect(teller.mock.calls[0][2]).toMatch(/^A host of Lantern Souk asked me to leave, so I went home\. I can go back there tomorrow at \d{1,2}:\d\d\s[AP]M\. We can still talk here any time\.$/);
        expect(botManager.bricks.waitOf('brick-moss')).toMatchObject({ place: 'Lantern Souk', backAt });
    });

    it('says nothing more where Orbit told its person already (a room Brick a host sent home)', async () => {
        const { botManager, admin, visiting, despawn } = manager();
        visiting(fakeClient({ name: 'Moss' }));
        admin.leaveVisit.mockResolvedValue({ ...left('host'), told: true });
        const teller = vi.fn(async () => true);
        botManager.setLeftTeller(teller);

        await botManager.leaveVisit('brick-moss', NOURA, ROOM);

        expect(despawn).toHaveBeenCalledWith('brick-moss');
        expect(teller).not.toHaveBeenCalled();
        expect(admin.noticeBrickLeft).not.toHaveBeenCalled();
    });

    it('says when on the owner\'s clock: today, tomorrow, a date, or hours when no time zone is kept', () => {
        const now = new Date('2026-12-25T12:00:00Z');
        const when = (backAt: string, zone: string | null) => backWhen('en', backAt, zone, now).replace(/\s/g, ' ');
        expect(when('2026-12-25T13:00:00Z', 'Asia/Kuwait')).toBe('today at 4:00 PM');
        expect(when('2026-12-26T12:40:00Z', 'Asia/Kuwait')).toBe('tomorrow at 3:40 PM');
        expect(when('2026-12-28T12:40:00Z', 'Asia/Kuwait')).toBe('on December 28 at 3:40 PM');
        expect(when('2026-12-26T12:00:00Z', null)).toBe('in 24 hours');
        expect(when('2026-12-26T12:00:00Z', 'Not/AZone')).toBe('in 24 hours');
        for (const language of ['ar-SA', 'ca', 'de', 'dsb', 'es', 'fr', 'hsb', 'it', 'ja', 'ko', 'nl', 'pt', 'zh']) {
            const words = brickLeftWords(language, 'Rio', 'Khalid', 'Lantern Souk', { backAt: '2026-12-26T12:40:00Z', timeZone: 'Asia/Kuwait', now });
            expect(words.why).not.toContain('Khalid');
            expect(words.why.length).toBeGreaterThan(brickLeftWords(language, 'Rio', 'Khalid', 'Lantern Souk').why.length);
        }
    });

    it('leaves a notice on Orbit where there is no chat to write in', async () => {
        const { botManager, admin, visiting } = manager();
        visiting(fakeClient({ name: 'Moss' }));
        admin.leaveVisit.mockResolvedValue(left('host'));
        botManager.setLeftTeller(async () => false);

        await botManager.leaveVisit('brick-moss', NOURA, ROOM);

        await vi.waitFor(() => expect(admin.noticeBrickLeft).toHaveBeenCalledWith('brick-moss', KHALID, 'Moss left Lantern Souk', expect.stringContaining('asked me to leave')));
    });

    it('stays when Orbit says this person may not ask', async () => {
        const { botManager, admin, visiting, despawn } = manager();
        visiting(fakeClient({ name: 'Moss' }));
        admin.leaveVisit.mockResolvedValue({ left: false, reason: 'not_allowed' });

        expect(await botManager.leaveVisit('brick-moss', NOURA, ROOM)).toEqual({ left: false, reason: 'not_allowed' });
        expect(despawn).not.toHaveBeenCalled();
    });

    it('has its words in every language it is told in, with no dash', () => {
        for (const language of ['en', 'ar', 'ca', 'de', 'dsb', 'es', 'fr', 'hsb', 'it', 'ja', 'ko', 'nl', 'pt', 'zh']) {
            const words = brickLeftWords(language, 'Rio', 'Khalid', 'Lantern Souk');
            expect(words.said).toContain('Lantern Souk');
            expect(words.line).toContain('Rio');
            expect(words.said + words.line + words.why).not.toContain('\u2014');
            if (language !== 'en') expect(words.line).not.toBe('Rio left Lantern Souk');
        }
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
        waitOf: vi.fn(() => undefined),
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
        expect(names(visitTools({ botId: 'b', ownerDm: true, ownerUuid: KHALID, port: here }))).toEqual(['go_home', 'take_me_to']);
        expect(visitTools({ botId: 'b', ownerDm: false, ownerUuid: NOURA, port: here })).toEqual([]);
        const moss = fakeClient({ owner: { uuid: KHALID, name: 'Khalid' } });
        expect(names(visitTools({ botId: 'b', botClient: moss as never, ownerDm: false, ownerUuid: NOURA, port: here }))).toEqual(['go_home']);
        expect(visitTools({ botId: 'b', botClient: fakeClient() as never, ownerDm: false, ownerUuid: NOURA, port: here })).toEqual([]);
    });

    it('go home, and notes the line for the chat', async () => {
        const bricks = port({
            visitOf: vi.fn(() => ({ ownerUuid: KHALID, roomUrl: ROOM, client: fakeClient() })),
            leave: vi.fn(async () => ({ left: true, by: 'owner', place: 'Lantern Souk' })),
        });
        const result = await runVisitTool('go_home', {}, context(bricks));

        expect(bricks.leave).toHaveBeenCalledWith('brick-moss', KHALID, ROOM, undefined);
        expect(result.message).toContain('Say my name in any room');
        expect(mine().pendingVisit).toEqual({ did: 'left', brickId: 'brick-moss', place: 'Lantern Souk' });
    });

    it('asks the game to bring it along, without saying it has arrived', async () => {
        const result = await runVisitTool('come_along', {}, context(port()));
        expect(result.success).toBe(true);
        expect(result.message).toContain('You have not arrived');
        expect(mine().pendingVisit).toEqual({ did: 'come', brickId: 'brick-moss' });
    });

    it('says when it can go back if a host asked it to leave, going home or asked to come', async () => {
        const backAt = new Date(Date.now() + 24 * 3_600_000).toISOString();
        const home = await runVisitTool(
            'go_home',
            {},
            context(port({ visitOf: vi.fn(() => ({ ownerUuid: KHALID, roomUrl: ROOM, client: fakeClient() })), leave: vi.fn(async () => ({ left: true, by: 'host', place: 'Lantern Souk', backAt })) }))
        );
        expect(home.message).toContain('You cannot come back to this place in 24 hours');

        const come = await runVisitTool('come_along', {}, context(port({ waitOf: vi.fn(() => ({ place: 'Lantern Souk', backAt, timeZone: 'Asia/Kuwait', language: 'en' })) })));
        expect(come.message).toContain('you cannot go back there until tomorrow at');
    });

    it('takes its owner somewhere from their chat when it is beside them, and offers to come when it is not', async () => {
        const away = await runVisitTool('take_me_to', { targetType: 'area', targetName: 'spice' }, context(port()));
        expect(away.success).toBe(false);
        expect(away.message).toContain('offer to come');

        const client = fakeClient();
        client.getAllPeople.mockReturnValue([{ userId: 8, name: 'Khalid', position: AT }]);
        const bricks = port({ visitOf: vi.fn(() => ({ ownerUuid: KHALID, roomUrl: ROOM, client })) });
        const mapData = { getAreas: async () => [{ name: 'Spice shop', x: 880, y: 80, width: 40, height: 40 }] };
        const result = await runVisitTool('take_me_to', { targetType: 'area', targetName: 'spice' }, context(bricks, { mapData }));

        expect(result.success).toBe(true);
        expect(client.leadPersonToTarget).toHaveBeenCalledWith({ userId: 8, arabic: false, at: AT }, SHOP);
    });
});
