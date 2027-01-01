import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import axios from 'axios';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApiService } from '../server/AdminApiService';
import { BotAPI, type BotAPIOptions } from '../server/BotAPI';

const session = 'orb_sess_v2_' + 'a'.repeat(64);
const dm = { chatId: '@aria:example.test', roomId: '!own:example.test' };
const user = { uuid: 'owner', name: ' Aria ', isGuest: false };
const card = { id: 'fig', name: 'Fig', enabled: true, hello: null };
const save = vi.fn<NonNullable<BotAPIOptions['saveBrickHello']>>();
const admin = new AdminApiService('https://orbit.example.test/base/', 'unused');
const access = vi.spyOn(admin, 'checkDmAccess');
const validate = vi.spyOn(admin, 'validateSessionToken');
const get = vi.spyOn(axios, 'get');

let server: Server;
let url: string;
const post = (body: object = dm, token = session, lang = 'en-US') => fetch(url, {
    method: 'POST',
    headers: { 'Accept-Language': lang, 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
});

describe('Saving a Brick’s own first words', () => {
    beforeAll(async () => {
        const api = new BotAPI({} as never, admin, {} as never, [], { saveBrickHello: save });
        server = api.getApp().listen(0, '127.0.0.1');
        await once(server, 'listening');
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/bots/fig/brick-hello`;
    });
    afterAll(() => {
        server.close();
        vi.restoreAllMocks();
    });
    beforeEach(() => {
        vi.clearAllMocks();
        validate.mockResolvedValue({ userId: 'id', uuid: user.uuid, name: user.name, email: null, tags: [] });
        access.mockResolvedValue({ allowed: true, reason: null, user });
        get.mockResolvedValue({ status: 200, data: { bricks: [card] } });
        save.mockResolvedValue('saved');
    });

    it('uses the session’s own active cards and preserves a hello composed by another Brick', async () => {
        get.mockResolvedValueOnce({ status: 200, data: { bricks: [{ ...card, hello: ' Tap Start and I’ll begin. ', madeBy: { id: 'maker' } }] } });
        expect(await (await post()).json()).toEqual({ status: 'saved' });
        expect(get).toHaveBeenCalledWith('https://orbit.example.test/base/api/bricks', expect.objectContaining({
            headers: { Authorization: `Bearer ${session}`, 'Cache-Control': 'no-store' }, maxRedirects: 0,
        }));
        expect(save).toHaveBeenCalledWith('fig', dm.chatId, dm.roomId, 'Tap Start and I’ll begin.', user.uuid);
    });

    it('saves the Arabic default in the language used to open the chat', async () => {
        save.mockResolvedValueOnce('existing');
        await post(dm, session, 'ar-SA');
        expect(save).toHaveBeenLastCalledWith('fig', dm.chatId, dm.roomId, 'مرحبًا Aria، أنا Fig، مساعدك في Universe. اسألني عن أي شيء، أو كلّفني بمهمة، أو أعطني هدفًا وسأواصل العمل عليه في غيابك.', user.uuid);
    });

    it('uses verified names or the nameless greeting and passes through the bridge result', async () => {
        const line = ", I'm Fig, your own helper in Universe. Ask me anything, hand me a job, or give me a goal and I'll keep at it while you're away.";
        save.mockResolvedValueOnce('existing').mockResolvedValueOnce('wait');
        expect(await (await post()).json()).toEqual({ status: 'existing' });
        expect(save).toHaveBeenLastCalledWith('fig', dm.chatId, dm.roomId, 'Hi Aria' + line, user.uuid);
        access.mockResolvedValueOnce({ allowed: true, reason: null, user: { ...user, name: null } });
        expect(await (await post()).json()).toEqual({ status: 'wait' });
        expect(save).toHaveBeenLastCalledWith('fig', dm.chatId, dm.roomId, 'Hi' + line, user.uuid);
    });

    it('rejects invalid sessions, addresses, client words and a different chat owner before looking up Bricks', async () => {
        expect((await post(dm, 'game-token')).status).toBe(401);
        expect((await post({ ...dm, chatId: 'aria' })).status).toBe(400);
        expect((await post({ ...dm, roomId: 'map' })).status).toBe(400);
        expect((await post({ ...dm, hello: 'Replace it' })).status).toBe(400);
        access.mockResolvedValueOnce({ allowed: true, reason: null, user: { ...user, uuid: 'another' } });
        expect((await post()).status).toBe(403);
        access.mockResolvedValueOnce({ allowed: false, reason: 'admin_api_error', user: null });
        expect((await post()).status).toBe(503);
        expect(get).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('does not send for a missing, deleted or disabled Brick or when Orbit cannot answer', async () => {
        get.mockResolvedValueOnce({ status: 200, data: { bricks: [{ ...card, id: 'elsewhere' }], deleted: [card] } });
        expect((await post()).status).toBe(403);
        get.mockResolvedValueOnce({ status: 200, data: { bricks: [{ ...card, enabled: false }] } });
        expect((await post()).status).toBe(403);
        get.mockRejectedValueOnce(new Error('offline'));
        expect((await post()).status).toBe(503);
        expect(save).not.toHaveBeenCalled();
    });
});
