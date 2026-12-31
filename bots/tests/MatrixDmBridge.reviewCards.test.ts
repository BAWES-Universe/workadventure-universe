/**
 * The cards of a long review in the direct chat: sent once and updated in place, the finished card and the notes file after the Brick's words,
 * and "Stop" acted on as it arrives, even while the reply that runs the review is still going.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatrixDmBridge, type MatrixDmBridgeDeps } from '../matrix/MatrixDmBridge';
import type { DmReplyHooks } from '../server/DmReplyService';
import type { MatrixAppServiceClient } from '../matrix/MatrixAppServiceClient';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';
import { ReplyReviews, clearReviewStops, reviewMoment, reviewStopped } from '../ai/ReviewCards';
import type { ReviewView } from '../ai/FileReviewTypes';
import { REVIEW_STOP_EVENT, reviewStopContent, type ReviewCard } from '../../libs/shared-utils/src/ReviewCard';

const config = { homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as-secret', hsToken: 'hs-secret' };
const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const BOT_USER = `@bot_${BOT}:matrix.test`;
const ALICE = '@alice:matrix.test';
const BOB = '@bob:matrix.test';
const ROOM = '!dm:matrix.test';

const view = (over: Partial<ReviewView> = {}): ReviewView => ({
    id: 'rev-1',
    title: 'Review pack.zip',
    file: { ref: 'f12', name: 'pack.zip', bytes: 100 },
    status: 'running',
    stopReason: null,
    found: 2,
    readHere: 2,
    reviewed: 1,
    notYet: ['b.pdf'],
    cantRead: [],
    findings: 0,
    items: [{ name: 'a.pdf', state: 'reviewed', reason: null, note: 'Checked', findings: 0, problems: [] }],
    ...over,
});

type ReviewMessage = { 'universe.review'?: ReviewCard; 'universe.review.notes'?: boolean };

function makeClient(members: string[] = [ALICE, BOT_USER]) {
    let sent = 0;
    return {
        ensureRegistered: vi.fn(async () => undefined),
        setDisplayName: vi.fn(async () => undefined),
        getDisplayName: vi.fn(async () => 'Guide'),
        joinRoom: vi.fn(async () => undefined),
        leaveRoom: vi.fn(async () => undefined),
        sendText: vi.fn(async () => `$text${++sent}`),
        sendMessage: vi.fn<(from: string, room: string, content: ReviewMessage) => Promise<string>>(async () => `$msg${++sent}`),
        sendEvent: vi.fn(async () => '$sent'),
        setTyping: vi.fn(async () => undefined),
        getJoinedMembers: vi.fn(async () => members),
        getRecentMessages: vi.fn(async () => []),
        getMessagesPage: vi.fn(async () => ({ events: [], end: undefined })),
        redactEvent: vi.fn(async () => undefined),
        forgetRoom: vi.fn(async () => undefined),
        uploadMedia: vi.fn(async () => 'mxc://matrix.test/notes'),
        downloadMedia: vi.fn(async () => ({ data: Buffer.from('hi'), contentType: 'text/plain' })),
    };
}

function makeDeps(): MatrixDmBridgeDeps {
    const rooms = new Map<string, string>([[ROOM, BOT]]);
    return {
        getBotConfig: vi.fn(async () => ({ botId: BOT, name: 'Guide', enabled: true, aiProviderRef: 'p' })),
        checkAccess: vi.fn(async () => ({ allowed: true, reason: null, user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false } })),
        reply: vi.fn(async () => ({ text: 'Hello', media: [] })),
        restingLine: vi.fn(async () => ''),
        stopReview: vi.fn(async () => view({ status: 'stopped', stopReason: 'you_stopped' })),
        rooms: {
            rememberDmRoom: vi.fn(async (r: string, b: string) => void rooms.set(r, b)),
            getDmRoomBot: vi.fn(async (r: string) => rooms.get(r) ?? null),
            forgetDmRoom: vi.fn(async (r: string) => void rooms.delete(r)),
        },
    } as unknown as MatrixDmBridgeDeps;
}

const message = (body: string): MatrixEvent => ({ type: 'm.room.message', room_id: ROOM, sender: ALICE, event_id: `$in${Math.random()}`, content: { msgtype: 'm.text', body }, origin_server_ts: Date.now() });
const stopTap = (sender = ALICE, cardEventId = '$msg1'): MatrixEvent => ({ type: REVIEW_STOP_EVENT, room_id: ROOM, sender, event_id: `$stop${Math.random()}`, content: { ...reviewStopContent('rev-1', cardEventId) } });
const contents = (client: ReturnType<typeof makeClient>) => client.sendMessage.mock.calls.map((call) => call[2]);

function makeBridge(client: ReturnType<typeof makeClient>, deps: MatrixDmBridgeDeps) {
    return new MatrixDmBridge(config, client as unknown as MatrixAppServiceClient, deps);
}

function spyOnWaiting(bridge: MatrixDmBridge) {
    const internal = bridge as unknown as { rememberWaiting: MatrixDmBridge['rememberWaiting'] };
    return vi.spyOn(internal, 'rememberWaiting').mockResolvedValue(undefined);
}

/** A reply that works on a review as the real one does: cards while it runs, the finished card held for after the words. */
const reviewing = (finish: boolean) => async (_bot: string, _person: unknown, _text: string, _files: unknown, hooks: DmReplyHooks) => {
    const reviews = new ReplyReviews();
    for (const update of reviews.heard({ kind: 'note', review: view() })) await hooks.onReviewCard(update);
    if (finish) reviews.heard({ kind: 'end', review: view({ status: 'finished', reviewed: 2, notYet: [] }) });
    const ended = reviews.end();
    for (const update of ended.updates) await hooks.onReviewCard(update);
    return { text: 'Done reviewing.', media: [], ...(ended.done ? { reviewDone: ended.done } : {}) };
};

afterEach(() => clearReviewStops(BOT, 'uuid-alice'));

describe('the review cards in a direct chat', () => {
    it('sends the progress card once and updates it in place, then the finished card and the notes file after the words', async () => {
        const client = makeClient();
        const deps = makeDeps();
        deps.reply = vi.fn(reviewing(true));
        await makeBridge(client, deps).onEvent(message('check all of these'));
        const [first, update, done, notes] = contents(client);
        expect(first).toMatchObject({ msgtype: 'm.notice', 'universe.review': { card: 'progress', state: 'running' } });
        expect(update).toMatchObject({ 'm.relates_to': { rel_type: 'm.replace', event_id: '$msg1' }, 'm.new_content': { 'universe.review': { card: 'progress', state: 'finished' } } });
        expect(done).toMatchObject({ msgtype: 'm.notice', 'universe.review': { card: 'finished' } });
        expect(notes).toMatchObject({ msgtype: 'm.file', 'universe.review.notes': true, body: 'review-notes.md', url: 'mxc://matrix.test/notes', info: { mimetype: 'text/markdown' } });
        expect(client.uploadMedia).toHaveBeenCalledWith(BOT_USER, expect.any(Buffer), 'text/markdown', 'review-notes.md');
        // The words go first
        expect(client.sendText.mock.invocationCallOrder[0]).toBeLessThan(client.sendMessage.mock.invocationCallOrder[2]);
    });

    it('still sends the finished card and the notes when the words cannot be sent', async () => {
        const client = makeClient();
        client.sendText.mockRejectedValueOnce(new Error('refused'));
        const deps = makeDeps();
        deps.reply = vi.fn(reviewing(true));
        await makeBridge(client, deps).onEvent(message('check all of these'));
        const sent = contents(client);
        expect(sent.filter((content) => content['universe.review']?.card === 'finished')).toHaveLength(1);
        expect(sent.filter((content) => content['universe.review.notes'])).toHaveLength(1);
    });

    it('marks the finished card to be told about when the Brick said no words with it, and not otherwise', async () => {
        for (const words of ['', 'Done reviewing.']) {
            const client = makeClient();
            const deps = makeDeps();
            deps.reply = vi.fn(async (...args: Parameters<MatrixDmBridgeDeps['reply']>) => ({ ...(await reviewing(true)(...args)), text: words }));
            await makeBridge(client, deps).onEvent(message('check all of these'));
            const done = contents(client).find((content) => content['universe.review']?.card === 'finished');
            expect(done['universe.review'].alone).toBe(words ? undefined : true);
        }
    });

    it('with no words and only one card, tells the person once, and a reply of only cards is proved answered', async () => {
        const finishedOnly = (await (async () => {
            const reviews = new ReplyReviews();
            reviews.heard({ kind: 'end', review: view({ status: 'finished', reviewed: 2, notYet: [] }) });
            return reviews.end().done;
        })())!;
        const whole = (await (async () => {
            const reviews = new ReplyReviews();
            reviews.heard({ kind: 'note', review: view() });
            reviews.heard({ kind: 'end', review: view({ status: 'finished', reviewed: 2, notYet: [] }) });
            return reviews.end().done;
        })())!;
        for (const reviewDone of [finishedOnly, whole]) {
            const client = makeClient();
            const deps = makeDeps();
            deps.reply = vi.fn(async () => ({ text: '', media: [], reviewDone }));
            const bridge = makeBridge(client, deps);
            const answered = vi.fn(async () => undefined);
            await bridge.onEvent(message('check all of these'), { answered, paid: async () => undefined });
            const told = contents(client).filter((content) => content['universe.review']?.alone);
            expect(told.map((content) => content['universe.review'].card)).toEqual([reviewDone.cards.at(-1)!.card.card]);
            expect(answered).toHaveBeenCalledTimes(1);
        }
    });

    it('does not try a waiting message again once its finished review is in the chat', async () => {
        for (const finish of [true, false]) {
            const client = makeClient();
            client.sendText.mockRejectedValue(new Error('refused'));
            const deps = makeDeps();
            deps.reply = vi.fn(reviewing(finish));
            const bridge = makeBridge(client, deps);
            const again = spyOnWaiting(bridge);
            await bridge['handleMessage'](message('check all of these'), true);
            const done = contents(client).filter((content) => content['universe.review']?.card === 'finished');
            expect(done).toHaveLength(finish ? 1 : 0);
            if (finish) expect(done[0]['universe.review'].alone).toBe(true);
            expect(again).toHaveBeenCalledTimes(finish ? 0 : 1);
        }
    });

    it('does not try a waiting message again when the reply failed after its finished card went out', async () => {
        for (const catchUp of [true, false]) {
            const client = makeClient();
            const deps = makeDeps();
            // As the reply service does when the provider fails after every file was read: the finished card is handed over, then the reply reads as failed
            deps.reply = vi.fn(async (_bot: string, _person: unknown, _text: string, _files: unknown, hooks: DmReplyHooks) => {
                const reviews = new ReplyReviews();
                reviews.heard({ kind: 'end', review: view({ status: 'finished', reviewed: 2, notYet: [] }) });
                for (const update of reviews.end(true).done!.cards) await hooks.onReviewCard(update);
                return { text: '', media: [], failed: true };
            });
            const bridge = makeBridge(client, deps);
            const again = spyOnWaiting(bridge);
            await bridge['handleMessage'](message('check all of these'), catchUp);
            const done = contents(client).filter((content) => content['universe.review']?.card === 'finished');
            expect(done).toHaveLength(1);
            expect(done[0]['universe.review'].alone).toBe(catchUp ? true : undefined);
            expect(again).not.toHaveBeenCalled();
            // A live message is still told its words did not come
            expect(client.sendText.mock.calls.length + contents(client).length).toBeGreaterThan(catchUp ? 0 : 1);
        }
    });

    it('still sends the finished card and the notes when the words after an approved action cannot be sent', async () => {
        const client = makeClient();
        client.sendText.mockRejectedValue(new Error('refused'));
        const deps = makeDeps();
        deps.reply = vi.fn(reviewing(true));
        const bridge = makeBridge(client, deps);
        await bridge['botForRoom'](ROOM, true);
        bridge['roomMembers'].set(ROOM, new Set([ALICE, BOT_USER]));
        await bridge.sayHowItEnded({ botId: BOT, roomId: ROOM, title: 'Create issue', state: 'done', person: { uuid: 'uuid-alice', matrixUserId: ALICE } });
        const done = contents(client).filter((content) => content['universe.review']?.card === 'finished');
        expect(done).toHaveLength(1);
        expect(done[0]['universe.review'].alone).toBe(true);
        expect(contents(client).filter((content) => content['universe.review.notes'])).toHaveLength(1);
    });

    it('shows the cards of a review carried on while saying how an approved action ended', async () => {
        for (const words of ['Created it. Here is the review.', '']) {
            const client = makeClient();
            const deps = makeDeps();
            deps.reply = vi.fn(async (...args: Parameters<MatrixDmBridgeDeps['reply']>) => ({ ...(await reviewing(true)(...args)), text: words }));
            const bridge = makeBridge(client, deps);
            await bridge['botForRoom'](ROOM, true);
            bridge['roomMembers'].set(ROOM, new Set([ALICE, BOT_USER]));
            await bridge.sayHowItEnded({ botId: BOT, roomId: ROOM, title: 'Create issue', state: 'done', person: { uuid: 'uuid-alice', matrixUserId: ALICE } });
            const sent = contents(client);
            const done = sent.filter((content) => content['universe.review']?.card === 'finished');
            expect(done).toHaveLength(1);
            expect(done[0]['universe.review'].alone).toBe(words ? undefined : true);
            expect(sent.filter((content) => content['universe.review.notes'])).toHaveLength(1);
        }
    });

    it('shows no card and no notes once someone else is in the chat', async () => {
        const client = makeClient([ALICE, BOT_USER, BOB]);
        const deps = makeDeps();
        deps.reply = vi.fn(reviewing(true));
        await makeBridge(client, deps).onEvent(message('check all of these'));
        expect(JSON.stringify(contents(client))).not.toContain('universe.review');
        expect(client.uploadMedia).not.toHaveBeenCalled();
    });

    it('Stop ends the review and shows the card stopped, with the two choices when nothing is running', async () => {
        const client = makeClient();
        const deps = makeDeps();
        const bridge = makeBridge(client, deps);
        const tap = stopTap(ALICE, '$card');
        bridge.seen(tap);
        await bridge.onEvent(tap);
        expect(deps.stopReview).toHaveBeenCalledTimes(1);
        expect(deps.stopReview).toHaveBeenCalledWith(BOT, 'uuid-alice', 'rev-1', ROOM);
        expect(contents(client)[0]).toMatchObject({ 'm.relates_to': { rel_type: 'm.replace', event_id: '$card' }, 'm.new_content': { 'universe.review': { state: 'stopped', stopReason: 'you_stopped', ask: true } } });
        // The tap holds for what came in before it only: "Continue review", tapped after, works
        expect(reviewStopped(BOT, 'uuid-alice', 'rev-1', reviewMoment())).toBe(false);
    });

    it('Stop is acted on while the reply that runs the review is still going', async () => {
        const client = makeClient();
        const deps = makeDeps();
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        let started!: () => void;
        const running = new Promise<void>((resolve) => (started = resolve));
        deps.reply = vi.fn(async (_bot: string, _person: unknown, _text: string, _files: unknown, hooks: DmReplyHooks) => {
            const reviews = new ReplyReviews();
            for (const update of reviews.heard({ kind: 'note', review: view() })) await hooks.onReviewCard(update);
            started();
            await held;
            return { text: 'Stopped.', media: [] };
        });
        const bridge = makeBridge(client, deps);
        const answering = bridge.onEvent(message('check all of these'));
        await running;
        const tap = stopTap();
        bridge.seen(tap);
        await vi.waitFor(() => expect(contents(client)).toHaveLength(2));
        expect(deps.stopReview).toHaveBeenCalledTimes(1);
        expect(reviewStopped(BOT, 'uuid-alice', 'f12')).toBe(true);
        // The running reply offers the choices itself when it ends: the tap's edit does not
        expect(contents(client)[1]['m.new_content']['universe.review']).toMatchObject({ state: 'stopped' });
        expect(contents(client)[1]['m.new_content']['universe.review'].ask).toBeUndefined();
        release();
        await answering;
        await bridge.onEvent(tap);
        expect(deps.stopReview).toHaveBeenCalledTimes(1);
        expect(reviewStopped(BOT, 'uuid-alice', 'f12', reviewMoment())).toBe(false);
    });

    it('keeps Stop for a reply started by a pick on a card, which runs beside the room\'s queue', async () => {
        const client = makeClient();
        const deps = makeDeps();
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        let started!: () => void;
        const running = new Promise<void>((resolve) => (started = resolve));
        let asked = 0;
        deps.reply = vi.fn(async (_bot: string, _person: unknown, _text: string, _files: unknown, hooks: DmReplyHooks) => {
            asked = hooks.askedAt;
            started();
            await held;
            return { text: 'Stopped.', media: [] };
        });
        const bridge = makeBridge(client, deps);
        const answering = bridge.carryOnWith(ROOM, { uuid: 'uuid-alice', name: 'Alice', matrixUserId: ALICE, isGuest: false }, 'Continue review');
        await running;
        const tap = stopTap();
        bridge.seen(tap);
        // The tap gets its turn at once: the pick's reply is not in the room's queue
        await bridge.onEvent(tap);
        expect(reviewStopped(BOT, 'uuid-alice', 'f12', asked)).toBe(true);
        release();
        await answering;
    });

    it('after a restart, puts no stopped card into a chat a third person is in, and none when one joins while Orbit is asked', async () => {
        const three = makeClient([ALICE, BOT_USER, BOB]);
        const deps = makeDeps();
        await makeBridge(three, deps).onEvent(stopTap(ALICE, '$card'));
        expect(deps.stopReview).toHaveBeenCalledTimes(1);
        expect(contents(three)).toEqual([]);

        const client = makeClient();
        const later = makeDeps();
        const bridge = makeBridge(client, later);
        later.stopReview = vi.fn(async () => {
            bridge.seen({ type: 'm.room.member', room_id: ROOM, sender: BOB, state_key: BOB, event_id: '$join', content: { membership: 'join' } });
            return view({ status: 'stopped', stopReason: 'you_stopped' });
        });
        await bridge.onEvent(message('hello'));
        client.sendMessage.mockClear();
        await bridge.onEvent(stopTap(ALICE, '$card'));
        expect(later.stopReview).toHaveBeenCalledTimes(1);
        expect(contents(client)).toEqual([]);
    });

    it('ignores a tap from a bot, from someone not in the chat, or from someone who may not chat with the Brick', async () => {
        const client = makeClient();
        const deps = makeDeps();
        const bridge = makeBridge(client, deps);
        await bridge.onEvent(message('hello'));
        await bridge.onEvent(stopTap(BOT_USER));
        await bridge.onEvent(stopTap(BOB));
        deps.checkAccess = vi.fn(async () => ({ allowed: false, reason: 'not_allowed', user: null }));
        const other = makeBridge(client, deps);
        await other.onEvent(stopTap());
        expect(deps.stopReview).not.toHaveBeenCalled();
    });
});
