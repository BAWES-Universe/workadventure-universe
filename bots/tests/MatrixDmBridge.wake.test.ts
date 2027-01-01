/** "An App can wake your Brick", asked for in chat: the card under the answer, and what "Start watching" on it does. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import { WAKE_OFFER_FIELD, WAKE_START_EVENT, parseWakeStart, wakeStartContent, type WakeOffer } from '../../libs/shared-utils/src/WakeOffer';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';

const config = { homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as-secret', hsToken: 'hs-secret' };
const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const BOT_USER = `@bot_${BOT}:matrix.test`;
const ALICE = '@alice:matrix.test';
const BOB = '@bob:matrix.test';
const ROOM = '!dm:matrix.test';

function makeClient(): any {
    const markers = new Map<string, object>();
    return {
        getAccountData: vi.fn(async (user: string, key: string) => markers.get(user + key)),
        setAccountData: vi.fn(async (user: string, key: string, content: object) => { markers.set(user + key, content); }),
        ensureRegistered: vi.fn(async () => undefined),
        setDisplayName: vi.fn(async () => undefined),
        getDisplayName: vi.fn(async (): Promise<string | null> => 'Nora'),
        joinRoom: vi.fn(async () => undefined),
        leaveRoom: vi.fn(async () => undefined),
        sendText: vi.fn(async () => '$evt'),
        sendMessage: vi.fn(async () => '$evt'),
        setTyping: vi.fn(async () => undefined),
        getJoinedMembers: vi.fn(async () => [ALICE, BOT_USER]),
        getRecentMessages: vi.fn(async (): Promise<MatrixEvent[]> => []),
    };
}

function makeStores() {
    const rooms = new Map<string, string>();
    const roomsOf = new Map<string, string>();
    const deps: any = {
        getBotConfig: vi.fn(async () => ({ botId: BOT, name: 'Nora', enabled: true, aiProviderRef: 'p' }) as never),
        checkAccess: vi.fn(async (): Promise<any> => ({ allowed: true, reason: null, user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false } })),
        reply: vi.fn(async (): Promise<any> => ({ text: 'Hello Alice!', media: [] })),
        appConnected: vi.fn(async () => true),
        // Orbit's own names for Apps (the name in a person's event is never used)
        appName: vi.fn(async (_botId: string, _uuid: string, app: string) => ({ notion: 'Notion', gmail: 'Gmail' } as Record<string, string>)[app] ?? null),
        rooms: {
            rememberDmRoom: vi.fn(async (r: string, b: string) => void rooms.set(r, b)),
            getDmRoomBot: vi.fn(async (r: string) => rooms.get(r) ?? null),
            forgetDmRoom: vi.fn(async (r: string) => void rooms.delete(r)),
            rememberDmRoomOf: vi.fn(async (b: string, u: string, r: string) => void roomsOf.set(`${b}|${u}`, r)),
            getDmRoomOf: vi.fn(async (b: string, u: string) => roomsOf.get(`${b}|${u}`) ?? null),
            forgetDmRoomOf: vi.fn(async (b: string, u: string, r?: string) => void (r === undefined || roomsOf.get(`${b}|${u}`) === r ? roomsOf.delete(`${b}|${u}`) : undefined)),
        },
    };
    return { rooms, roomsOf, deps };
}

const invite = (): MatrixEvent => ({ type: 'm.room.member', room_id: ROOM, sender: ALICE, event_id: `$i${Math.random()}`, state_key: BOT_USER, content: { membership: 'invite', is_direct: true } });
const message = (body: string): MatrixEvent => ({ type: 'm.room.message', room_id: ROOM, sender: ALICE, event_id: `$m${Math.random()}`, content: { msgtype: 'm.text', body } });

const offer: WakeOffer = { v: 1, serverId: 's1', event: 'mail.new', app: 'Gmail', logo: null, words: 'Refund emails: draft a reply', title: 'Refund emails', does: 'Writes a reply', when: 'A refund email lands in your Gmail', then: 'Nora reads it and writes a reply', state: 'offered' };
const tap = (sender = ALICE, id = `$t${Math.random()}`): MatrixEvent => ({ type: WAKE_START_EVENT, room_id: ROOM, sender, event_id: id, content: wakeStartContent({ cardEventId: '$card', timeZone: 'Asia/Kuwait', maxPerDay: 3 }) as never });
const card = (extra: Partial<MatrixEvent> = {}): MatrixEvent => ({ type: 'm.room.message', room_id: ROOM, sender: BOT_USER, event_id: '$card', content: { msgtype: 'm.notice', body: offer.when, [WAKE_OFFER_FIELD]: offer }, ...extra });

describe('the card of what would wake a Brick', () => {
    let client: any;
    let stores: ReturnType<typeof makeStores>;
    let bridge: MatrixDmBridge;
    const sent = () => client.sendMessage.mock.calls.map((call: any[]) => call[2]).filter((content: any) => content[WAKE_OFFER_FIELD] || content['m.new_content']);

    beforeEach(async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        client = makeClient();
        client.getEvent = vi.fn(async () => card());
        stores = makeStores();
        stores.deps.startWake = vi.fn(async () => 'watching');
        bridge = new MatrixDmBridge(config, client as never, stores.deps);
        await bridge.onEvent(invite());
        client.getRecentMessages.mockImplementation(async () => [card()]);
    });
    afterEach(() => vi.restoreAllMocks());

    const settled = async () => {
        await new Promise((resolve) => setImmediate(resolve));
        await Promise.all(bridge.wakeStarts);
    };

    it('goes after the answer', async () => {
        stores.deps.reply.mockResolvedValue({ text: 'I can watch your Gmail for that.', media: [], bricks: [{ kind: 'wake', offer }] });
        await bridge.onEvent(message('when a refund email comes, draft a reply'));
        expect(sent()).toHaveLength(1);
        expect(sent()[0]).toMatchObject({ msgtype: 'm.notice', body: 'Refund emails?', [WAKE_OFFER_FIELD]: offer });
        expect(stores.deps.startWake).not.toHaveBeenCalled();
    });

    it('starts from the card the bot itself wrote, with the person\'s own limit, and says so on it', async () => {
        await bridge.onEvent(tap());
        await settled();
        expect(client.getEvent).toHaveBeenCalledWith(BOT_USER, ROOM, '$card');
        expect(stores.deps.startWake).toHaveBeenCalledWith(BOT, 'uuid-alice', offer, { cardEventId: '$card', timeZone: 'Asia/Kuwait', maxPerDay: 3 });
        expect(sent()[0]['m.relates_to']).toEqual({ rel_type: 'm.replace', event_id: '$card' });
        expect(sent()[0]['m.new_content'][WAKE_OFFER_FIELD]).toMatchObject({ state: 'watching' });
    });

    const preview = (): MatrixEvent => ({ ...tap(), content: wakeStartContent({ cardEventId: '$card', timeZone: 'Asia/Kuwait', preview: true }) });
    const pick: NonNullable<WakeOffer['pick']> = { pace: 120, paces: [{ pace: 120, use: 'quarter' }], lastWeek: null, more: false };

    it('previews an older card without starting, even when a maximum, time or pace is also sent', async () => {
        stores.deps.previewWake = vi.fn(async () => pick);
        for (const field of [{ pace: 120 }, { max_per_day: 2 }, { time: '09:10' }]) {
            expect(parseWakeStart({ ...preview().content, ...field })).toBeUndefined();
        }
        await bridge.onEvent(preview());
        await settled();
        expect(stores.deps.previewWake).toHaveBeenCalledWith(BOT, 'uuid-alice', offer);
        expect(stores.deps.startWake).not.toHaveBeenCalled();
        const updated = sent()[0]['m.new_content'];
        expect(updated[WAKE_OFFER_FIELD]).toEqual({ ...offer, pick });
        client.getEvent.mockResolvedValue(card({ unsigned: { 'm.relations': { 'm.replace': { content: { 'm.new_content': updated } } } } }));
        await bridge.onEvent(preview());
        await settled();
        expect(stores.deps.startWake).not.toHaveBeenCalled();
        const start = { cardEventId: '$card', timeZone: 'Asia/Kuwait', pace: 120 as const };
        await bridge.onEvent({ ...tap(), content: wakeStartContent(start) });
        await settled();
        expect(stores.deps.startWake).toHaveBeenCalledWith(BOT, 'uuid-alice', { ...offer, pick }, start);
    });

    it('does not restore an offer replaced during its preview', async () => {
        stores.deps.previewWake = vi.fn(async () => {
            client.getEvent.mockResolvedValue(card({ content: { ...card().content, [WAKE_OFFER_FIELD]: { ...offer, state: 'replaced' } } }));
            return pick;
        });
        await bridge.onEvent(preview());
        await settled();
        expect(stores.deps.previewWake).toHaveBeenCalledTimes(1);
        expect(stores.deps.startWake).not.toHaveBeenCalled();
        expect(sent()).toHaveLength(0);
    });

    it('does nothing for a card someone else wrote, one already watching, or a person who may not chat', async () => {
        client.getEvent.mockResolvedValueOnce(card({ sender: ALICE }));
        await bridge.onEvent(tap());
        client.getEvent.mockResolvedValueOnce(card({ unsigned: { 'm.relations': { 'm.replace': { content: { 'm.new_content': { [WAKE_OFFER_FIELD]: { ...offer, state: 'watching' } } } } } } }));
        await bridge.onEvent(tap());
        client.getEvent.mockResolvedValueOnce(null);
        await bridge.onEvent(tap());
        stores.deps.checkAccess.mockResolvedValue({ allowed: false, reason: 'no', user: null });
        await new MatrixDmBridge(config, client as never, stores.deps).onEvent(tap(BOB));
        await settled();
        expect(stores.deps.startWake).not.toHaveBeenCalled();
        expect(sent()).toHaveLength(0);
    });

    it('does not hold the chat while the watch is set up', async () => {
        stores.deps.startWake.mockReturnValue(new Promise(() => undefined));
        await bridge.onEvent(tap());
        await bridge.onEvent(message('hello'));
        expect(stores.deps.reply).toHaveBeenCalled();
    });

    it('after restarts accepts only the newest card per App, even with different events and a missed edit', async () => {
        const cards = new Map<string, MatrixEvent>();
        client.sendMessage.mockImplementation(async (_user: string, _room: string, content: MatrixEvent['content']) => {
            if (!content[WAKE_OFFER_FIELD]) return '$edit';
            const event_id = '$card' + cards.size;
            cards.set(event_id, card({ event_id, content }));
            return event_id;
        });
        client.getEvent.mockImplementation(async (_user: string, _room: string, id: string) => cards.get(id));
        const post = async (change: Partial<WakeOffer>) => {
            stores.deps.reply.mockResolvedValueOnce({ text: 'Check this.', media: [], bricks: [{ kind: 'wake', offer: { ...offer, ...change } }] });
            await bridge.onEvent(message('watch my email'));
            bridge = new MatrixDmBridge(config, client as never, stores.deps);
        };
        await post({ pick });
        await post({ event: 'mail.other', pick });
        await post({ serverId: 's2' });
        expect(cards.size).toBe(3);
        // The old client still sees all the originals. The edit that hides the button never arrived.
        const accept = async (cardEventId: string, legacy = false) => {
            await bridge.onEvent({ ...tap(), content: wakeStartContent({ cardEventId, timeZone: 'Asia/Kuwait', ...(legacy ? { maxPerDay: 3 } : { pace: 120 }) }) });
            await settled();
        };
        await accept('$card0');
        await accept('$card0', true);
        expect(stores.deps.startWake).not.toHaveBeenCalled();
        await accept('$card1');
        await accept('$card2', true);
        expect(stores.deps.startWake.mock.calls.map((args: any[]) => args[3].cardEventId)).toEqual(['$card1', '$card2']);
    });

    it('checks older cards against the latest original for that App, ignoring edits and other Apps', async () => {
        const original = card();
        const newer = card({ event_id: '$new' });
        const other = card({ event_id: '$other', content: { ...original.content, [WAKE_OFFER_FIELD]: { ...offer, serverId: 's2' } } });
        const edit = card({ event_id: '$edit', content: { ...original.content, 'm.relates_to': { rel_type: 'm.replace', event_id: '$card' } } });
        client.getRecentMessages.mockResolvedValueOnce([original, newer, other, edit]);
        await bridge.onEvent(tap());
        await settled();
        expect(stores.deps.startWake).not.toHaveBeenCalled();
        client.getRecentMessages.mockResolvedValueOnce([original, other, edit]);
        await bridge.onEvent(tap());
        await settled();
        expect(stores.deps.startWake).toHaveBeenCalledTimes(1);
    });

    it('checks the stored marker again when an older preview finishes after a replacement', async () => {
        stores.deps.previewWake = vi.fn(async () => {
            client.getAccountData.mockResolvedValue({ txnId: 'newer' });
            return pick;
        });
        await bridge.onEvent(preview());
        await settled();
        expect(stores.deps.previewWake).toHaveBeenCalledTimes(1);
        expect(stores.deps.startWake).not.toHaveBeenCalled();
        expect(sent()).toHaveLength(0);
    });

    it('leaves a watch alone if the newest card cannot be established', async () => {
        client.getAccountData.mockRejectedValueOnce(new Error('offline'));
        await bridge.onEvent(tap());
        client.getRecentMessages.mockRejectedValueOnce(new Error('offline'));
        await bridge.onEvent(tap());
        client.getRecentMessages.mockResolvedValueOnce([]);
        await bridge.onEvent(tap());
        await settled();
        expect(stores.deps.startWake).not.toHaveBeenCalled();
        client.setAccountData.mockRejectedValueOnce(new Error('offline'));
        stores.deps.reply.mockResolvedValueOnce({ text: 'Check this.', media: [], bricks: [{ kind: 'wake', offer }] });
        await bridge.onEvent(message('watch my email'));
        expect(sent()).toHaveLength(0);
    });

    it('takes the button off an earlier card for the same thing, and leaves one already watching', async () => {
        const offering = () => stores.deps.reply.mockResolvedValueOnce({ text: 'Check this.', media: [], bricks: [{ kind: 'wake', offer }] });
        client.sendMessage.mockImplementation(async (_user: string, _room: string, content: Record<string, unknown>) => (content[WAKE_OFFER_FIELD] ? '$card' : '$evt'));
        offering();
        await bridge.onEvent(message('watch my email'));
        offering();
        await bridge.onEvent(message('only refunds'));
        const replaced = sent().filter((content: any) => content['m.new_content']?.[WAKE_OFFER_FIELD]?.state === 'replaced');
        expect(replaced).toHaveLength(1);
        expect(replaced[0]['m.relates_to']).toEqual({ rel_type: 'm.replace', event_id: '$card' });

        client.getEvent.mockResolvedValue(card({ content: { msgtype: 'm.notice', body: 'Refund emails?', [WAKE_OFFER_FIELD]: { ...offer, state: 'watching' } } }));
        offering();
        await bridge.onEvent(message('and again'));
        expect(sent().filter((content: any) => content['m.new_content']?.[WAKE_OFFER_FIELD]?.state === 'replaced')).toHaveLength(1);
    });

});
