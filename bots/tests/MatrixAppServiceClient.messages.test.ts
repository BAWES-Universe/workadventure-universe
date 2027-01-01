/** Reading the latest messages of a room follows the homeserver's pages (an empty page with an `end` token does not mean there is nothing more). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const http = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));
vi.mock('axios', () => ({ default: { create: () => http }, create: () => http }));

import { readOpening } from '../matrix/BrickOpening';
import { MatrixAppServiceClient } from '../matrix/MatrixAppServiceClient';

const client = new MatrixAppServiceClient({ homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 't', hsToken: 'h' });
const USER = '@bot_abc:matrix.test';
const ROOM = '!room:matrix.test';
const message = (id: string) => ({ event_id: id, type: 'm.room.message', sender: USER, room_id: ROOM, content: { msgtype: 'm.notice', body: id }, origin_server_ts: 1 });

describe('MatrixAppServiceClient.getRecentMessages', () => {
    beforeEach(() => {
        http.get.mockReset();
    });

    it('reads one page when it holds enough, newest last, and asks for no other', async () => {
        http.get.mockResolvedValueOnce({ data: { chunk: [message('$3'), message('$2'), message('$1')], end: 'tok1' } });
        const got = await client.getRecentMessages(USER, ROOM, 3);
        expect(got.map((one) => one.event_id)).toEqual(['$1', '$2', '$3']);
        expect(http.get).toHaveBeenCalledTimes(1);
    });

    it('follows `end` past an empty page: a message on a later page is found', async () => {
        http.get
            .mockResolvedValueOnce({ data: { chunk: [], end: 'tok1' } })
            .mockResolvedValueOnce({ data: { chunk: [], end: 'tok2' } })
            .mockResolvedValueOnce({ data: { chunk: [message('$old')], end: 'tok3' } })
            .mockResolvedValueOnce({ data: { chunk: [] } });
        const got = await client.getRecentMessages(USER, ROOM, 50, { types: ['m.room.message'], senders: [USER] });
        expect(got.map((one) => one.event_id)).toEqual(['$old']);
        expect(http.get.mock.calls[1][1].params.from).toBe('tok1');
        expect(http.get.mock.calls[2][1].params.from).toBe('tok2');
        expect(http.get.mock.calls[3][1].params.from).toBe('tok3');
    });

    it('stops at the limit, joining pages newest first, and returns them oldest first', async () => {
        http.get
            .mockResolvedValueOnce({ data: { chunk: [message('$5'), message('$4')], end: 'tok1' } })
            .mockResolvedValueOnce({ data: { chunk: [message('$3'), message('$2'), message('$1')], end: 'tok2' } });
        const got = await client.getRecentMessages(USER, ROOM, 4);
        expect(got.map((one) => one.event_id)).toEqual(['$2', '$3', '$4', '$5']);
        expect(http.get).toHaveBeenCalledTimes(2);
    });

    it('ends when the history ends: no `end` token', async () => {
        http.get.mockResolvedValueOnce({ data: { chunk: [message('$1')] } });
        expect((await client.getRecentMessages(USER, ROOM, 50)).map((one) => one.event_id)).toEqual(['$1']);
        expect(http.get).toHaveBeenCalledTimes(1);
    });

    it('throws when the history could not be read to its end, never "none"', async () => {
        let n = 0;
        http.get.mockImplementation(async () => ({ data: { chunk: [], end: `tok${++n}` } }));
        await expect(client.getRecentMessages(USER, ROOM, 50)).rejects.toThrow(/not read to its end/);
        expect(http.get.mock.calls.length).toBeLessThanOrEqual(40);
    });

    it('a failed page fails the read', async () => {
        http.get.mockImplementation(async () => {
            throw new Error('502');
        });
        let failure: unknown;
        try {
            await client.getRecentMessages(USER, ROOM, 50);
        } catch (error) {
            failure = error;
        }
        expect((failure as Error).message).toBe('502');
    });
});

describe('MatrixAppServiceClient.getOldestMessages', () => {
    beforeEach(() => {
        http.get.mockReset();
    });

    it('reads back to the beginning and returns the oldest ones first, however many pages there are', async () => {
        http.get
            .mockResolvedValueOnce({ data: { chunk: [message('$6'), message('$5'), message('$4')], end: 'tok1' } })
            .mockResolvedValueOnce({ data: { chunk: [message('$3'), message('$2'), message('$1')], end: 'tok2' } })
            .mockResolvedValueOnce({ data: { chunk: [] } });
        const got = await client.getOldestMessages(USER, ROOM, 2);
        expect(got.map((one) => one.event_id)).toEqual(['$1', '$2']);
        expect(http.get.mock.calls.every(([, config]) => config.params.dir === 'b')).toBe(true);
        expect(http.get.mock.calls[1][1].params.from).toBe('tok1');
    });

    it('follows `end` past an empty page, and sends the filter along', async () => {
        http.get
            .mockResolvedValueOnce({ data: { chunk: [], end: 'tok1' } })
            .mockResolvedValueOnce({ data: { chunk: [message('$old')] } });
        const got = await client.getOldestMessages(USER, ROOM, 1, { types: ['m.room.message'], not_senders: [USER] });
        expect(got.map((one) => one.event_id)).toEqual(['$old']);
        expect(JSON.parse(http.get.mock.calls[0][1].params.filter)).toEqual({ types: ['m.room.message'], not_senders: [USER] });
    });

    it('throws when the beginning of the history was not reached, never "none"', async () => {
        let n = 0;
        http.get.mockImplementation(async () => ({ data: { chunk: [], end: `tok${++n}` } }));
        await expect(client.getOldestMessages(USER, ROOM, 1)).rejects.toThrow(/not read to its beginning/);
        expect(http.get.mock.calls.length).toBeLessThanOrEqual(40);
    });

    it('reads no more pages than the caller allows', async () => {
        let n = 0;
        http.get.mockImplementation(async () => ({ data: { chunk: [], end: `tok${++n}` } }));
        await expect(client.getOldestMessages(USER, ROOM, 1, undefined, 3)).rejects.toMatchObject({ name: 'HistoryTooLong' });
        expect(http.get).toHaveBeenCalledTimes(3);
    });
});

describe('the greeting read-back of a long history', () => {
    beforeEach(() => {
        http.get.mockReset();
    });

    it('goes further back each turn until it finds the greeting behind pages of edits and notices', async () => {
        const greeting = { ...message('$hello'), content: { msgtype: 'm.text', body: 'Hi, I am your Brick.', 'universe.brick_hello': true } };
        // Page 0 is the newest; page 6 holds the room's first message
        http.get.mockImplementation(async (_url: string, config: { params: { from?: string } }) => {
            const page = Number(config.params.from ?? 0);
            return { data: page < 6 ? { chunk: [message(`$notice${page}`)], end: String(page + 1) } : { chunk: [greeting] } };
        });
        const room = { bot: USER, roomId: ROOM, alone: () => true };
        expect(await readOpening(client, room)).toEqual({ failed: true });
        expect(await readOpening(client, room)).toEqual({ failed: true });
        expect(await readOpening(client, room)).toEqual({ words: 'Hi, I am your Brick.' });
        expect(http.get.mock.calls.map(([, config]) => config.params.from)).toEqual([undefined, '1', '2', '3', '4', '5', '6']);
    });
});

describe('MatrixAppServiceClient.sendMessage hides credentials', () => {
    beforeEach(() => {
        http.put.mockReset();
        http.put.mockResolvedValue({ data: { event_id: '$sent' } });
    });

    it('no part of a key, token or login code leaves in what a bot says (mock "tell once", frame 1)', async () => {
        await client.sendMessage(USER, ROOM, { msgtype: 'm.text', body: 'Postline: a key starting pl_7Hq2Xk9… was revoked. Login code 482913.', 'universe.own_initiative': true }, 'txn1');
        const sent = http.put.mock.calls[0][1] as Record<string, unknown>;
        expect(sent.body).toBe('Postline: a key starting [hidden] was revoked. Login code [hidden].');
        // The rest of the content, and the transaction, are as given
        expect(sent['universe.own_initiative']).toBe(true);
        expect(http.put.mock.calls[0][0]).toContain('/send/m.room.message/txn1');
    });

    it('a notice and sendText are cleaned the same way; a message with nothing to hide goes unchanged', async () => {
        await client.sendMessage(USER, ROOM, { msgtype: 'm.notice', body: 'Used the key re_XWcA8Yvo1234' });
        expect((http.put.mock.calls[0][1] as { body: string }).body).toBe('Used the key [hidden]');
        await client.sendText(USER, ROOM, 'password: hunter2x');
        expect((http.put.mock.calls[1][1] as { body: string }).body).toBe('password: [hidden]');
        const plain = { msgtype: 'm.text', body: 'Design review at 1:00 PM.' };
        await client.sendMessage(USER, ROOM, plain);
        expect(http.put.mock.calls[2][1]).toBe(plain);
    });
});

describe('a computer report outside a chat turn', () => {
    it.each([
        ['computer-told:j:paused:2', 'm.text', true, true],
        ['computer-told:j:done', 'm.text', true, true],
        ['computer-told:j:done:steps', 'm.notice', true, false],
        ['computer-told:j:done:file', 'm.file', true, false],
        ['computer-told:j:done', 'm.text', false, false],
        ['reminder:computer-told:j:done', 'm.text', true, false],
    ] as const)('projects only private job words for %s %s %s', async (key, msgtype, alone, card) => {
        const content = { msgtype, body: 'Job status', 'net.bawes.universe.alone': alone };
        http.put.mockResolvedValueOnce({ data: { event_id: '$accepted' } });
        expect(await client.sendMessage(USER, ROOM, content, key)).toBe('$accepted');
        expect(http.put.mock.calls[http.put.mock.calls.length - 1]?.[1]).toEqual(card ? { ...content, 'universe.brick_jobs': { at: expect.any(Number) } } : content);
        expect(content).not.toHaveProperty('universe.brick_jobs');
    });
});
