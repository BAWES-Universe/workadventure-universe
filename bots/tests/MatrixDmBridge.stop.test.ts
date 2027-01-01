/**
 * Stop (#2346): the person's tap reaches the reply being made for them as the event arrives, never anyone else's, and a
 * stopped reply says nothing more and is not asked again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { MatrixDmBridge, STOP_EVENT, cardNotShownLine } from '../matrix/MatrixDmBridge';
import { createMemoryReplyRecords, type ReplyRecords } from '../server/ReplyRecords';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';

const BRICK = '0b7c1d2e-1111-4222-8333-944455556666';
const BRICK_USER = `@bot_${BRICK}:matrix.test`;
const ALICE = '@alice:matrix.test';
const BOB = '@bob:matrix.test';
const ROOM = '!dm:matrix.test';

function makeBridge(reply: (...args: any[]) => Promise<any>, replies: ReplyRecords = createMemoryReplyRecords()) {
    const rooms = new Map<string, string>();
    const client: any = {
        ensureRegistered: vi.fn(async () => undefined),
        setDisplayName: vi.fn(async () => undefined),
        getDisplayName: vi.fn(async () => 'Brick'),
        joinRoom: vi.fn(async () => undefined),
        leaveRoom: vi.fn(async () => undefined),
        sendText: vi.fn(async () => '$evt'),
        sendMessage: vi.fn(async () => '$evt'),
        setTyping: vi.fn(async () => undefined),
        getJoinedMembers: vi.fn(async () => [ALICE, BRICK_USER]),
        getRecentMessages: vi.fn(async () => []),
    };
    const deps: any = {
        getBotConfig: vi.fn(async () => ({ botId: BRICK, name: 'Brick', enabled: true, aiProviderRef: 'universe-ai', roomUrl: '' })),
        checkAccess: vi.fn(async () => ({ allowed: true, reason: null, user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false } })),
        reply: vi.fn(reply),
        replies,
        rooms: {
            rememberDmRoom: vi.fn(async (r: string, b: string) => void rooms.set(r, b)),
            getDmRoomBot: vi.fn(async (r: string) => rooms.get(r) ?? null),
            forgetDmRoom: vi.fn(async () => undefined),
            rememberDmRoomOf: vi.fn(async () => undefined),
            getDmRoomOf: vi.fn(async () => null),
            forgetDmRoomOf: vi.fn(async () => undefined),
        },
    };
    const bridge = new MatrixDmBridge({ homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as', hsToken: 'hs' }, client, deps);
    return { bridge, client, deps };
}

const invite: MatrixEvent = { type: 'm.room.member', room_id: ROOM, sender: ALICE, event_id: '$i', state_key: BRICK_USER, content: { membership: 'invite', is_direct: true } };
const ask: MatrixEvent = { type: 'm.room.message', room_id: ROOM, sender: ALICE, event_id: '$m', content: { msgtype: 'm.text', body: 'make me a game' } };
const stop = (sender: string, reply: string | undefined, id = '$s'): MatrixEvent => ({ type: STOP_EVENT, room_id: ROOM, sender, event_id: id, content: reply ? { reply } : {} });

describe('Stop in a chat with a Brick', () => {
    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
    });

    const started = async (replies: ReplyRecords = createMemoryReplyRecords()) => {
        let signal!: AbortSignal;
        let replyId!: string;
        let hooks!: any;
        let release!: (value: unknown) => void;
        const made = makeBridge(async (_b, _p, _t, _a, given: any) => {
            hooks = given;
            signal = given.signal;
            replyId = given.replyId;
            return new Promise((resolve) => (release = resolve));
        }, replies);
        await made.bridge.onEvent(invite);
        made.client.sendText.mockClear();
        const done = made.bridge.onEvent(ask);
        await vi.waitFor(() => expect(made.deps.reply).toHaveBeenCalled());
        return { ...made, done, signal: () => signal, replyId: () => replyId, hooks: () => hooks, release: (value: unknown) => release(value) };
    };

    it('stops the asker\'s reply at once, and sends nothing for it', async () => {
        const run = await started();

        run.bridge.seen(stop(BOB, run.replyId()));
        expect(run.signal().aborted).toBe(false);
        run.bridge.seen(stop(ALICE, run.replyId()));
        expect(run.signal().aborted).toBe(true);

        run.release({ text: '', media: [], stopped: true });
        await run.done;
        expect(run.client.sendText).not.toHaveBeenCalled();
        expect(run.client.sendMessage).not.toHaveBeenCalled();

        // in its turn the event itself is nothing: not a message, not asked of the Brick
        await run.bridge.onEvent(stop(ALICE, run.replyId(), '$s2'));
        expect(run.deps.reply).toHaveBeenCalledTimes(1);
    });

    it('leaves a reply alone for a Stop that names another one, or none', async () => {
        const run = await started();
        run.bridge.seen(stop(ALICE, undefined));
        run.bridge.seen(stop(ALICE, 'an-earlier-reply'));
        expect(run.signal().aborted).toBe(false);
        run.release({ text: 'Done.', media: [] });
        await run.done;
    });

    it('a late Stop for one reply never stops the next', async () => {
        const run = await started();
        const first = run.replyId();
        run.release({ text: 'Done.', media: [] });
        await run.done;

        const second = run.bridge.onEvent({ ...ask, event_id: '$m2' });
        await vi.waitFor(() => expect(run.deps.reply).toHaveBeenCalledTimes(2));
        expect(run.replyId()).not.toBe(first);
        run.bridge.seen(stop(ALICE, first));
        expect(run.signal().aborted).toBe(false);
        run.release({ text: 'Done again.', media: [] });
        await second;
    });

    it('reaches the reply at once when the Stop arrives at another bot server', async () => {
        const replies = createMemoryReplyRecords();
        const run = await started(replies);
        const other = makeBridge(async () => ({ text: '', media: [] }), replies);
        (other.deps as any).rooms.tellReplyStopped = vi.fn(async (replyId: string) => run.bridge.stoppedElsewhere(replyId));

        other.bridge.seen(stop(ALICE, run.replyId()));
        await vi.waitFor(() => expect(run.signal().aborted).toBe(true));
        run.release({ text: '', media: [], stopped: true });
        await run.done;
    });

    it('still reaches it when the signal between servers is lost: the writer looks before it does anything new, and when its words end', async () => {
        const replies = createMemoryReplyRecords();
        const run = await started(replies);
        const other = makeBridge(async () => ({ text: '', media: [] }), replies);

        other.bridge.seen(stop(ALICE, run.replyId()));
        await run.hooks().lookForStop();
        expect(run.signal().aborted).toBe(true);
        await expect(run.hooks().stoppedFirst()).resolves.toBe(true);
        run.release({ text: '', media: [], stopped: true });
        await run.done;
    });

    it('looks by itself within a second', async () => {
        const replies = createMemoryReplyRecords();
        const run = await started(replies);
        await replies.stop(run.replyId(), ALICE);
        await vi.waitFor(() => expect(run.signal().aborted).toBe(true), { timeout: 3000 });
        run.release({ text: '', media: [], stopped: true });
        await run.done;
    });

    it('says the reply had finished to a Stop that lost the race with the last word', async () => {
        const replies = createMemoryReplyRecords();
        const run = await started(replies);
        await expect(run.hooks().stoppedFirst()).resolves.toBe(false);
        await expect(replies.stop(run.replyId(), ALICE)).resolves.toBe('already-finished');
        run.release({ text: 'Done.', media: [] });
        await run.done;
    });

    it('does nothing once the reply is over', async () => {
        const run = await started();
        run.release({ text: 'Done.', media: [] });
        await run.done;
        run.bridge.seen(stop(ALICE, run.replyId()));
        expect(run.signal().aborted).toBe(false);
    });
});

describe('a card that cannot be posted in the chat', () => {
    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
    });

    const card = { id: 'a1', title: 'Snake game', kind: 'app', version: 1 };
    const run = async (body: string, failures: number, arrived = false) => {
        const made = makeBridge(async () => ({ text: 'Here it is.', media: [], artifacts: [card] }));
        if (arrived) made.client.getRecentMessages = vi.fn(async (botUserId: string) => sent.map(({ content }) => ({ sender: botUserId, event_id: '$card', content })));
        await made.bridge.onEvent(invite);
        let left = failures;
        const sent: Array<{ txn: unknown; content: unknown }> = [];
        made.client.sendMessage.mockImplementation(async (...args: any[]) => {
            if (!args[2]?.['universe.artifact']) return '$evt';
            sent.push({ txn: args[3], content: args[2] });
            if (left-- > 0) throw new Error('refused');
            return '$card';
        });
        made.client.sendText.mockClear();
        await made.bridge.onEvent({ ...ask, content: { msgtype: 'm.text', body } });
        return { sent, said: made.client.sendText.mock.calls.map((call: unknown[]) => call[2]) };
    };

    it('is tried once more on its own, under the same id', async () => {
        const out = await run('make me a game', 1);
        expect(out.sent).toHaveLength(2);
        expect(out.sent[1].txn).toBe(out.sent[0].txn);
        expect(out.said).not.toContain(cardNotShownLine('Snake game', false));
    });

    it('is not sent again once someone else may have joined a chat it was private to', async () => {
        const made = makeBridge(async () => ({ text: 'Here it is.', media: [], artifacts: [card], usedReviewNotes: true }));
        let theirs = true;
        vi.spyOn(made.bridge as any, 'stillTheirs').mockImplementation(() => theirs);
        await made.bridge.onEvent(invite);
        let sends = 0;
        made.client.sendMessage.mockImplementation(async (...args: any[]) => {
            if (!args[2]?.['universe.artifact']) return '$evt';
            sends++;
            theirs = false;
            throw new Error('refused');
        });
        await made.bridge.onEvent({ ...ask, content: { msgtype: 'm.text', body: 'make me a game' } });
        expect(sends).toBe(1);
    });

    it('is not called missing when it is in the chat and only the answers were lost', async () => {
        const out = await run('make me a game', 2, true);
        expect(out.said).not.toContain(cardNotShownLine('Snake game', false));
    });

    it('is said to be missing when it still cannot, in the person\'s language', async () => {
        expect((await run('make me a game', 2)).said).toContain(cardNotShownLine('Snake game', false));
        expect((await run('اعمل لي لعبة', 2)).said).toContain(cardNotShownLine('Snake game', true));
    });
});
