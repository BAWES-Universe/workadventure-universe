/** A read of who is in a room, and the sending of an event, can be given a signal that stops the request (the picture work ends with its budget). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const http = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));
vi.mock('axios', () => ({ default: { create: () => http }, create: () => http }));

import { MatrixAppServiceClient } from '../matrix/MatrixAppServiceClient';

const client = new MatrixAppServiceClient({ homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 't', hsToken: 'h' });
const USER = '@bot_abc:matrix.test';
const ROOM = '!room:matrix.test';

describe('MatrixAppServiceClient with a signal', () => {
    beforeEach(() => {
        http.get.mockReset();
        http.put.mockReset();
    });

    it('hands the signal of a read of the room members to the request', async () => {
        http.get.mockResolvedValue({ data: { joined: { [USER]: {} } } });
        const stop = new AbortController();
        await client.getJoinedMembers(USER, ROOM, stop.signal);
        expect(http.get.mock.calls[0][1].signal).toBe(stop.signal);
    });

    it('sends no signal when none is given (every other read is as it was)', async () => {
        http.get.mockResolvedValue({ data: { joined: {} } });
        await client.getJoinedMembers(USER, ROOM);
        expect(http.get.mock.calls[0][1]).not.toHaveProperty('signal');
    });

    it('hands the signal of an event to the request, and keeps its own transaction id', async () => {
        http.put.mockResolvedValue({ data: { event_id: '$e' } });
        const stop = new AbortController();
        expect(await client.sendEvent(USER, ROOM, 'app.universe.card_pictures', { a: 1 }, 'txn-1', stop.signal)).toBe('$e');
        expect(http.put.mock.calls[0][0]).toContain('/send/app.universe.card_pictures/txn-1');
        expect(http.put.mock.calls[0][2].signal).toBe(stop.signal);
    });

    it('a message sent as before carries no signal', async () => {
        http.put.mockResolvedValue({ data: { event_id: '$e' } });
        await client.sendMessage(USER, ROOM, { msgtype: 'm.text', body: 'hi' });
        expect(http.put.mock.calls[0][2]).not.toHaveProperty('signal');
    });
});
