/**
 * A message sent to a Brick while it is replying, through the private chat's real entry point (the router, which runs one event of a
 * chat at a time). Every message is weighed by the interruption classifier (#315) with only the current task and the new words, and
 * each of its four outcomes does what it was designed to do. The classifier here is scripted: these tests prove what is asked of it and
 * what is done with its answer, not how a model reads a sentence.
 */
import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { FORWARDED_KEY } from '../matrix/Forwarded';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import { createMatrixAppServiceRouter, type MatrixEvent } from '../matrix/MatrixAppServiceRouter';
import { createMemoryReplyRecords, type ReplyRecords } from '../server/ReplyRecords';
import { ALREADY_FINISHED_LINE, alreadyFinishedLine, type MidReplyAction } from '../server/SharedTurn';
import { liveWords, type LiveAnswer } from '../server/LiveWords';

const BRICK = '0b7c1d2e-1111-4222-8333-944455556666';
const BRICK_USER = `@bot_${BRICK}:matrix.test`;
const ALICE = '@alice:matrix.test';
const ROOM = '!dm:matrix.test';
const TASK = 'make me a game';
const config = { homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as', hsToken: 'hs-secret' };

type Said = { action: MidReplyAction; message: string };
interface Writing {
    text: string;
    signal: AbortSignal;
    replyId: string;
    live?: LiveAnswer;
    finish(words?: string): void;
}

const servers: Server[] = [];
let seq = 0;

async function chat(classify: (words: string) => Promise<Said> | Said, replies: ReplyRecords = createMemoryReplyRecords()) {
    const writing: Writing[] = [];
    const sent: string[] = [];
    const rooms = new Map<string, string>([[ROOM, BRICK]]);
    const client: any = {
        ensureRegistered: vi.fn(async () => undefined),
        setDisplayName: vi.fn(async () => undefined),
        getDisplayName: vi.fn(async () => 'Brick'),
        joinRoom: vi.fn(async () => undefined),
        leaveRoom: vi.fn(async () => undefined),
        sendText: vi.fn(async (_u: string, _r: string, text: string) => (sent.push(text), '$sent')),
        sendMessage: vi.fn(async (_u: string, _r: string, content: any) => (sent.push(String(content.body)), '$sent')),
        setTyping: vi.fn(async () => undefined),
        getJoinedMembers: vi.fn(async () => [ALICE, BRICK_USER]),
        getRecentMessages: vi.fn(async () => []),
    };
    const classified = vi.fn(async (_botId: string, _person: unknown, _task: string, words: string) => classify(words));
    const noted = vi.fn(async () => undefined);
    const tell = vi.fn(async (_replyId: string) => undefined);
    const deps: any = {
        getBotConfig: vi.fn(async () => ({ botId: BRICK, name: 'Brick', enabled: true, aiProviderRef: 'universe-ai', roomUrl: '' })),
        checkAccess: vi.fn(async () => ({ allowed: true, reason: null, user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false } })),
        classify: classified,
        noteExchange: noted,
        replies,
        reply: vi.fn((_b: string, _p: unknown, text: string, _a: unknown, hooks: any) =>
            new Promise((resolve) => {
                writing.push({
                    text,
                    signal: hooks.signal,
                    replyId: hooks.replyId,
                    live: hooks.live,
                    // As DmReplyService ends it: a stopped reply keeps the words that were shown
                    finish: (words = `reply to ${text}`) =>
                        resolve(hooks.signal.aborted ? { text: hooks.live?.words ?? '', media: [], stopped: true } : { text: words, media: [] }),
                });
            })
        ),
        rooms: {
            rememberDmRoom: vi.fn(async () => undefined),
            getDmRoomBot: vi.fn(async (r: string) => rooms.get(r) ?? null),
            forgetDmRoom: vi.fn(async () => undefined),
            rememberDmRoomOf: vi.fn(async () => undefined),
            getDmRoomOf: vi.fn(async () => null),
            forgetDmRoomOf: vi.fn(async () => undefined),
            tellReplyStopped: tell,
        },
    };
    const bridge = new MatrixDmBridge(config, client, deps);
    const app = express();
    app.use(createMatrixAppServiceRouter(config, bridge));
    const server = await new Promise<Server>((resolve) => {
        const s = app.listen(0, () => resolve(s));
    });
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const put = async (event: MatrixEvent) => {
        const answer = await fetch(`${base}/_matrix/app/v1/transactions/t${++seq}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer hs-secret' },
            body: JSON.stringify({ events: [event] }),
        });
        expect(answer.status).toBe(200);
    };
    const say = async (body: string, extra: Record<string, unknown> = {}) => {
        const event: MatrixEvent = { type: 'm.room.message', room_id: ROOM, sender: ALICE, event_id: `$e${++seq}`, content: { msgtype: 'm.text', body, ...extra } };
        await put(event);
        return event.event_id!;
    };
    const started = (count: number) => vi.waitFor(() => expect(writing).toHaveLength(count));
    const lines = (line: string) => vi.waitFor(() => expect(sent).toContain(line));
    /** Long enough for anything that would be answered or said to have been. */
    const quiet = () => new Promise((resolve) => setTimeout(resolve, 60));
    /** A reply is under way for TASK. */
    const begin = async () => {
        await say(TASK);
        await started(1);
        return writing[0];
    };
    return { bridge, client, deps, classified, noted, tell, writing, sent, put, say, started, lines, quiet, begin };
}

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve)))));
});

describe.each([
    ['cancel', ['forget the whole thing', 'I changed my mind, leave it', 'خلاص لا تكمل', 'ما أبي الحين، وقف']],
    ['update', ['Stop using emojis', 'make it about cats instead', 'بالعربي لو سمحت', 'وقف الإيموجي']],
    ['answer', ['how long will this take?', 'are you using my notes?', 'كم باقي؟', 'على أي موقع تشتغل؟']],
    ['queue', ['also, book a table for two', 'what is the weather tomorrow?', 'وبعدين سوّ لي قائمة', 'ذكرني بكرة']],
] as const)('a message the classifier reads as %s', (action, wordings) => {
    it.each(wordings)('"%s"', async (words) => {
        const line = `(${action})`;
        const c = await chat(() => ({ action, message: line }));
        const first = await c.begin();

        await c.say(words);
        await vi.waitFor(() => expect(c.classified).toHaveBeenCalledTimes(1));
        // Only the task and the new words go to it: no history, nothing else
        expect(c.classified.mock.calls[0]).toEqual([BRICK, expect.objectContaining({ uuid: 'uuid-alice' }), TASK, words]);
        const stops = action === 'cancel' || action === 'update';
        await vi.waitFor(() => expect(first.signal.aborted).toBe(stops));
        // Only the acknowledgement of something new is said while the reply is still being written
        await c.quiet();
        expect(c.sent).toEqual(action === 'queue' ? [line] : []);
        first.finish();

        if (action === 'update' || action === 'queue') {
            await c.started(2);
            expect(c.writing[1].text).toBe(words);
            c.writing[1].finish('second');
            await c.lines('second');
        } else {
            await c.quiet();
            expect(c.writing).toHaveLength(1);
        }
        expect(c.sent).toEqual(
            {
                cancel: [line],
                update: [line, 'second'],
                answer: [`reply to ${TASK}`, line],
                queue: [line, `reply to ${TASK}`, 'second'],
            }[action]
        );
    });
});

describe('the exact word, with nothing else, needs no call', () => {
    it.each(['stop', 'Stop.', 'cancel', 'CANCEL!', 'never mind', 'Nevermind', '  stop  '])('"%s" stops at once', async (word) => {
        const c = await chat(() => ({ action: 'queue', message: 'not asked' }));
        const first = await c.begin();
        await c.say(word);
        await vi.waitFor(() => expect(first.signal.aborted).toBe(true));
        first.finish();
        await c.quiet();
        expect(c.classified).not.toHaveBeenCalled();
        expect(c.writing).toHaveLength(1);
        expect(c.sent).toEqual([]);
    });

    it.each(['Stop using emojis', "don't stop", 'stop and answer in French', 'can you cancel my order?', 'never mind the colours, make it faster', 'توقف', 'إلغاء'])(
        '"%s" is read by the classifier',
        async (words) => {
            const c = await chat(() => ({ action: 'queue', message: '' }));
            const first = await c.begin();
            await c.say(words);
            await vi.waitFor(() => expect(c.classified).toHaveBeenCalledTimes(1));
            expect(first.signal.aborted).toBe(false);
            first.finish();
            await c.started(2);
            c.writing[1].finish();
        }
    );
});

describe('messages that wait', () => {
    const script: Record<string, Said> = {
        'also add music': { action: 'queue', message: "I'll come to that." },
        'and a score': { action: 'queue', message: '' },
        'and a title': { action: 'queue', message: '' },
        'and a menu': { action: 'queue', message: 'fourth' },
        'in Arabic please': { action: 'update', message: 'Switching to Arabic.' },
        'how long?': { action: 'answer', message: 'About a minute.' },
        'enough': { action: 'cancel', message: 'Stopped.' },
    };
    const scripted = () => chat((words) => script[words] ?? { action: 'queue', message: '' });

    it('are answered together, once, and none is dropped past three', async () => {
        const c = await scripted();
        const first = await c.begin();
        for (const words of ['also add music', 'and a score', 'and a title', 'and a menu']) await c.say(words);
        await vi.waitFor(() => expect(c.classified).toHaveBeenCalledTimes(4));
        await c.quiet();
        // Past three that wait, no more acknowledgements
        expect(c.sent).toEqual(["I'll come to that."]);
        first.finish();
        await c.started(2);
        expect(c.writing[1].text).toBe('also add music\nand a score\nand a title\nand a menu');
        c.writing[1].finish('all done');
        await c.lines('all done');
        await c.quiet();
        expect(c.writing).toHaveLength(2);
    });

    it('go with the reply when it is cancelled, and so does a quick answer not yet said', async () => {
        const c = await scripted();
        const first = await c.begin();
        for (const words of ['also add music', 'how long?', 'enough']) await c.say(words);
        await vi.waitFor(() => expect(first.signal.aborted).toBe(true));
        first.finish();
        await c.lines('Stopped.');
        await c.quiet();
        expect(c.writing).toHaveLength(1);
        expect(c.sent).toEqual(["I'll come to that.", 'Stopped.']);

        // What comes after is answered as usual
        await c.say('hello again');
        await c.started(2);
        c.writing[1].finish();
    });

    it('go with the reply when the Stop button ends it', async () => {
        const c = await scripted();
        const first = await c.begin();
        await c.say('also add music');
        await vi.waitFor(() => expect(c.classified).toHaveBeenCalledTimes(1));
        await c.put({ type: 'universe.stop', room_id: ROOM, sender: ALICE, event_id: '$stop', content: { reply: first.replyId } });
        await vi.waitFor(() => expect(first.signal.aborted).toBe(true));
        first.finish();
        await c.quiet();
        expect(c.writing).toHaveLength(1);
    });

    it('stay when the reply is updated, and are answered with the change', async () => {
        const c = await scripted();
        const first = await c.begin();
        await c.say('also add music');
        await c.say('in Arabic please');
        await vi.waitFor(() => expect(first.signal.aborted).toBe(true));
        first.finish();
        await c.started(2);
        expect(c.writing[1].text).toBe('also add music\nin Arabic please');
        expect(c.sent).toContain('Switching to Arabic.');
        c.writing[1].finish();
    });

    it('do not close the card their one answer made, when their own turns come', async () => {
        const t = await scripted();
        const onPersonMessage = vi.fn(async () => undefined);
        const newRequest = vi.fn();
        t.deps.approvals = { onPersonMessage, newRequest };
        const first = await t.begin();
        for (const words of ['also add music', 'and a score', 'how long?']) await t.say(words);
        await vi.waitFor(() => expect(t.classified).toHaveBeenCalledTimes(3));
        onPersonMessage.mockClear();
        newRequest.mockClear();
        first.finish();
        await t.started(2);
        t.writing[1].finish('all done');
        await t.lines('all done');
        await t.quiet();
        expect(t.writing).toHaveLength(2);
        // One request: the turn that answered them both. The grouped one and the one answered at once close nothing
        expect(newRequest).toHaveBeenCalledTimes(1);
        expect(onPersonMessage).toHaveBeenCalledTimes(1);
    });

    it('are each answered when their one answer never reached the chat', async () => {
        const t = await scripted();
        const first = await t.begin();
        for (const words of ['and a score', 'and a title']) await t.say(words);
        await vi.waitFor(() => expect(t.classified).toHaveBeenCalledTimes(2));
        first.finish();
        await t.started(2);
        t.client.sendText.mockImplementationOnce(async () => undefined);
        t.writing[1].finish('lost answer');
        await t.started(3);
        expect(t.writing[2].text).toBe('and a title');
        t.writing[2].finish();
    });

    it('ignore an edit from someone else or from another chat', async () => {
        const t = await chat(() => ({ action: 'queue', message: '' }));
        const first = await t.begin();
        const waiting = await t.say('also, book a table');
        const edit = (sender: string, room: string) =>
            t.put({
                type: 'm.room.message',
                room_id: room,
                sender,
                event_id: `$e${++seq}`,
                content: { msgtype: 'm.text', body: '* pay the bill', 'm.new_content': { msgtype: 'm.text', body: 'pay the bill' }, 'm.relates_to': { rel_type: 'm.replace', event_id: waiting } },
            });
        await edit('@mallory:matrix.test', ROOM);
        await edit(ALICE, '!other:matrix.test');
        await t.quiet();
        first.finish();
        await t.started(2);
        expect(t.writing[1].text).toBe('also, book a table');
        t.writing[1].finish();
    });

    it('are answered as edited, and not at all when deleted', async () => {
        const c = await scripted();
        const first = await c.begin();
        const edited = await c.say('also add music');
        const deleted = await c.say('and a score');
        await vi.waitFor(() => expect(c.classified).toHaveBeenCalledTimes(2));
        await c.say('* also add drums', { 'm.new_content': { msgtype: 'm.text', body: 'also add drums' }, 'm.relates_to': { rel_type: 'm.replace', event_id: edited } });
        await c.put({ type: 'm.room.redaction', room_id: ROOM, sender: ALICE, event_id: '$gone', content: { redacts: deleted } });
        first.finish();
        await c.started(2);
        expect(c.writing[1].text).toBe('also add drums');
        c.writing[1].finish();
        await c.quiet();
        expect(c.writing).toHaveLength(2);
        // Neither an edit nor a deletion is weighed
        expect(c.classified).toHaveBeenCalledTimes(2);
    });
});

describe('what waits behind a reply', () => {
    const edit = (id: string, body: string) => ({ 'm.new_content': { msgtype: 'm.text', body }, 'm.relates_to': { rel_type: 'm.replace', event_id: id } });

    it('a quick answer not yet said is dropped when its question is edited or deleted: the edit is answered, the deleted one is not', async () => {
        const c = await chat(() => ({ action: 'answer', message: 'Four.' }));
        const first = await c.begin();
        const edited = await c.say('what is 2+2?');
        const deleted = await c.say('and 3+1?');
        await vi.waitFor(() => expect(c.classified).toHaveBeenCalledTimes(2));
        await c.say('* what is 3+3?', edit(edited, 'what is 3+3?'));
        await c.put({ type: 'm.room.redaction', room_id: ROOM, sender: ALICE, event_id: '$gone', content: { redacts: deleted } });
        first.finish();
        await c.started(2);
        expect(c.writing[1].text).toBe('what is 3+3?');
        c.writing[1].finish('Six.');
        await c.lines('Six.');
        await c.quiet();
        expect(c.sent).not.toContain('Four.');
        expect(c.writing).toHaveLength(2);
    });

    it('answers a reply to a message on its own, and says when several messages were joined into one request', async () => {
        const c = await chat(() => ({ action: 'queue', message: '' }));
        const first = await c.begin();
        await c.say('and a score');
        await c.say('and a title');
        await c.say('make this one shorter', { 'm.relates_to': { 'm.in_reply_to': { event_id: '$card' } } });
        await vi.waitFor(() => expect(c.classified).toHaveBeenCalledTimes(3));
        first.finish();
        await c.started(2);
        expect(c.writing[1].text).toBe('and a score\nand a title');
        expect(c.deps.reply.mock.calls[1][4].joined).toBe(true);
        c.writing[1].finish();
        await c.started(3);
        expect(c.writing[2].text).toBe('make this one shorter');
        expect(c.deps.reply.mock.calls[2][4].joined).toBeUndefined();
        c.writing[2].finish();
    });
});

describe('many messages during one reply', () => {
    it('are each read by the classifier, and "stop" still stops', async () => {
        const t = await chat(() => ({ action: 'answer', message: 'yes' }));
        const first = await t.begin();
        for (let i = 0; i < 25; i++) await t.say(`more ${i}`);
        await t.quiet();
        expect(t.classified).toHaveBeenCalledTimes(25);
        await t.say('stop');
        await vi.waitFor(() => expect(first.signal.aborted).toBe(true));
        first.finish();
    });
});

describe('a message weighed as the reply ends', () => {
    const late = async (said: Said) => {
        let answer!: (value: Said) => void;
        const c = await chat(() => new Promise<Said>((resolve) => (answer = resolve)));
        const first = await c.begin();
        await c.say('hold on');
        await vi.waitFor(() => expect(c.classified).toHaveBeenCalled());
        first.finish();
        await c.lines(`reply to ${TASK}`);
        answer(said);
        return c;
    };

    it('cancel: says that one had already finished', async () => {
        const c = await late({ action: 'cancel', message: 'Stopped.' });
        await c.lines(ALREADY_FINISHED_LINE);
        await c.quiet();
        expect(c.sent).not.toContain('Stopped.');
        expect(c.writing).toHaveLength(1);
    });

    it('answer: says the answer and asks for no other reply', async () => {
        const c = await late({ action: 'answer', message: 'Nearly done.' });
        await c.lines('Nearly done.');
        await c.quiet();
        expect(c.writing).toHaveLength(1);
        expect(c.noted).toHaveBeenCalledWith(BRICK, expect.anything(), 'hold on', 'Nearly done.');
    });

    it('update: answers it, with no line about switching', async () => {
        const c = await late({ action: 'update', message: 'Switching.' });
        await c.started(2);
        expect(c.sent).not.toContain('Switching.');
        c.writing[1].finish();
    });
});

describe('words being written when the reply is stopped', () => {
    it('stay in the chat as the one saved reply, marked Stopped', async () => {
        const packets: Array<{ state: string; body: string; replyId: string }> = [];
        const unlisten = liveWords.listen('uuid-alice', ROOM, BRICK, (packet) => !!packets.push(packet));
        try {
            const c = await chat(() => ({ action: 'cancel', message: '' }));
            const first = await c.begin();
            // The reply offers Stop before its first word, under the id the Stop names
            expect(packets).toEqual([{ replyId: first.replyId, state: 'writing', body: '' }]);
            first.live!.append('Here is the first part ', () => false);
            await vi.waitFor(() => expect(packets.at(-1)!.body).toBe('Here is the first part'));

            await c.put({ type: 'universe.stop', room_id: ROOM, sender: ALICE, event_id: '$stop', content: { reply: first.replyId } });
            await vi.waitFor(() => expect(first.signal.aborted).toBe(true));
            first.finish('Here is the first part');
            await c.lines('Here is the first part');
            expect(c.client.sendMessage.mock.calls.at(-1)![2]).toEqual({
                msgtype: 'm.text',
                body: 'Here is the first part',
                'universe.live_reply': first.replyId,
                'universe.stopped': true,
            });
            expect(packets.at(-1)).toEqual({ replyId: first.replyId, state: 'stopped', body: 'Here is the first part' });
        } finally {
            unlisten();
        }
    });
});

it('tells a late Arabic "stop" in Arabic that the reply had finished', async () => {
    let answer!: (value: Said) => void;
    const c = await chat(() => new Promise<Said>((resolve) => (answer = resolve)));
    const first = await c.begin();
    await c.say('خلاص وقف');
    await vi.waitFor(() => expect(c.classified).toHaveBeenCalled());
    first.finish();
    await c.lines(`reply to ${TASK}`);
    answer({ action: 'cancel', message: '' });
    await c.lines(alreadyFinishedLine('خلاص وقف'));
    expect(alreadyFinishedLine('خلاص وقف')).not.toBe(ALREADY_FINISHED_LINE);
});

describe('what is never weighed', () => {
    const scripted = () => chat(() => ({ action: 'cancel', message: 'Stopped.' }));

    it('forwarded words are not taken as the person asking to stop', async () => {
        const c = await scripted();
        const first = await c.begin();
        await c.say('Forwarded:\n> stop', { [FORWARDED_KEY]: { v: 1, note: '', words: 'stop' } });
        await c.quiet();
        expect(first.signal.aborted).toBe(false);
        expect(c.classified).not.toHaveBeenCalled();
        first.finish();
        await c.started(2);
        c.writing[1].finish();
    });

    it('of something forwarded, only the note the person added is weighed', async () => {
        const c = await chat(() => ({ action: 'queue', message: '' }));
        const first = await c.begin();
        await c.say('Forwarded:\n> stop\n\nwhat is this?', { [FORWARDED_KEY]: { v: 1, note: 'what is this?', words: 'stop' } });
        await vi.waitFor(() => expect(c.classified).toHaveBeenCalledTimes(1));
        expect(c.classified.mock.calls[0][3]).toBe('what is this?');
        first.finish();
        await c.started(2);
        c.writing[1].finish();
    });

    it('lines quoted from another message are left out of what is weighed', async () => {
        const c = await scripted();
        const first = await c.begin();
        await c.say(`> <${BRICK_USER}> stop\n\nwhat does that mean?`, { 'm.relates_to': { 'm.in_reply_to': { event_id: '$old' } } });
        await vi.waitFor(() => expect(c.classified).toHaveBeenCalledTimes(1));
        expect(c.classified.mock.calls[0][3]).toBe('what does that mean?');
        first.finish();
    });

    it('a pasted key is refused and never reaches a model', async () => {
        const c = await scripted();
        const first = await c.begin();
        await c.say('use sk-proj-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMN');
        await c.quiet();
        expect(c.classified).not.toHaveBeenCalled();
        expect(first.signal.aborted).toBe(false);
        first.finish();
        await c.quiet();
        expect(c.writing).toHaveLength(1);
    });

    it('a message with no reply being written is an ordinary one', async () => {
        const c = await scripted();
        await c.say('stop');
        await c.started(1);
        expect(c.writing[0].text).toBe('stop');
        expect(c.classified).not.toHaveBeenCalled();
        c.writing[0].finish();
    });
});

it('a message sent once the words are final is an ordinary one', async () => {
    const c = await chat(() => ({ action: 'answer', message: 'short' }));
    const first = await c.begin();
    let delivered!: () => void;
    c.client.sendText.mockImplementationOnce(() => new Promise<string>((resolve) => (delivered = () => resolve('$sent'))));
    first.finish();
    await vi.waitFor(() => expect(c.client.sendText).toHaveBeenCalled());
    await c.say('can you explain more?');
    await c.quiet();
    delivered();
    await c.started(2);
    expect(c.classified).not.toHaveBeenCalled();
    c.writing[1].finish();
});

describe('when the message reaches another bot server', () => {
    it('that server weighs it against the reply being written, and stops it there', async () => {
        const replies = createMemoryReplyRecords();
        const writer = await chat(() => ({ action: 'queue', message: '' }), replies);
        const other = await chat(() => ({ action: 'cancel', message: 'Stopped.' }), replies);
        const first = await writer.begin();
        other.tell.mockImplementation(async (id: string) => writer.bridge.stoppedElsewhere(id));

        await other.say('leave it');
        await vi.waitFor(() => expect(first.signal.aborted).toBe(true));
        expect(other.classified.mock.calls[0]).toEqual([BRICK, expect.anything(), TASK, 'leave it']);
        await other.lines('Stopped.');
        first.finish();
        await other.quiet();
        expect(other.writing).toHaveLength(0);
    });

    it("claims neither a stop nor a finish when the store doesn't answer the Stop: the message gets its turn", async () => {
        const records = createMemoryReplyRecords();
        const writer = await chat(() => ({ action: 'queue', message: '' }), records);
        const silent: ReplyRecords = { ...records, stop: () => new Promise<never>(() => undefined) };
        const other = await chat(() => ({ action: 'cancel', message: 'Stopped.' }), silent);
        const first = await writer.begin();

        await other.say('leave it');
        await vi.waitFor(() => expect(other.writing).toHaveLength(1), { timeout: 4_000 });
        expect(other.writing[0].text).toBe('leave it');
        expect(other.sent).toEqual([]);
        expect(first.signal.aborted).toBe(false);
        other.writing[0].finish();
        first.finish();
    });
});
