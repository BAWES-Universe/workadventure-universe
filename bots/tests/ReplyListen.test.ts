/**
 * The Listen button's speaking: who pays for it, that it is counted once for each time it is really spoken, and that tapping
 * again never pays twice while the audio is kept. And the route: only the person whose chat it is, and never their words.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

vi.mock('../server/BotManager', () => ({ BotManager: class {} }));
vi.mock('../server/BotRegistry', () => ({ BotRegistry: class {} }));
vi.mock('../mcp/MCPConnector', () => ({ MCPConnector: { clearCache: vi.fn() } }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { BotAPI } from '../server/BotAPI';
import { ReplyListen, type ReplyListenPorts } from '../voice/ReplyListen';
import { HelloCache, type HelloPreviewAnswer, type HelloPreviewRequest } from '../voice/VoiceHello';
import type { SpeakingNow, VoiceSettings } from '../voice/VoiceSettings';

function setup(options: { owner?: boolean; verdict?: unknown; answer?: HelloPreviewAnswer; off?: boolean; maxChars?: number; cache?: HelloCache } = {}) {
    const active: SpeakingNow = {
        speaks: true,
        signature: 's',
        providers: { recognition: { providerId: 'ears', owner: false }, speech: { providerId: 'voice', owner: options.owner ?? false } },
        profile: { recognitionModel: 'm', speechModel: 't', voiceId: 'v', expression: 'natural', language: 'ar' },
        ...(options.maxChars ? { replyLimits: { maxChars: options.maxChars, maxSeconds: 30 } } : {}),
    };
    const settings = {
        active: vi.fn(async () => (options.off ? { speaks: false as const, reason: 'voice_off' } : active)),
        sessionSettings: vi.fn(async () => ({ recognition: { adapter: 'a', model: 'm' }, speech: { adapter: 'x', model: 't', voiceId: 'v', key: 'sk' }, expression: 'natural' as const })),
        report: vi.fn(),
    } satisfies VoiceSettings;
    const allowance = {
        checkVoiceAllowance: vi.fn(async (_bot: string, _input: { userId: string; isGuest: boolean; turnId: string }) => (options.verdict === undefined ? { allowed: true as const } : (options.verdict as never))),
        releaseVoiceReply: vi.fn(async () => true),
    };
    const preview = vi.fn(async (_request: HelloPreviewRequest, _timeoutMs: number): Promise<HelloPreviewAnswer> => options.answer ?? { ok: true, wav: Buffer.from('RIFF'), ms: 1500 });
    const meter = { add: vi.fn() };
    let id = 0;
    const ports: ReplyListenPorts = {
        voice: () => settings,
        allowance,
        preview,
        meter: () => meter,
        limits: { maxChars: 600, maxSeconds: 60 },
        cache: options.cache ?? new HelloCache({ ttlMs: 60_000, maxBytes: 1024 }),
        newId: () => String(++id),
    };
    return { listen: new ReplyListen(ports), settings, allowance, preview, meter };
}

const ask = { botId: 'b1', personId: 'uuid-1', replyId: '!r:x $e', text: 'Sure. **Here** is the answer.' };

describe('listening to a reply', () => {
    it('on Universe AI counts one voice reply of the listener for the one time it is spoken, however often it is tapped', async () => {
        const s = setup();
        const [first, second] = await Promise.all([s.listen.listen(ask), s.listen.listen(ask)]);
        const third = await s.listen.listen(ask);
        for (const result of [first, second, third]) expect(result).toMatchObject({ ok: true, ms: 1500 });
        expect(s.preview).toHaveBeenCalledTimes(1);
        expect(s.allowance.checkVoiceAllowance).toHaveBeenCalledTimes(1);
        expect(s.allowance.checkVoiceAllowance).toHaveBeenCalledWith('b1', { userId: 'uuid-1', isGuest: false, turnId: 'listen-1' });
        expect(s.allowance.releaseVoiceReply).not.toHaveBeenCalled();
        expect(s.meter.add).toHaveBeenCalledTimes(1);
        expect(s.meter.add).toHaveBeenCalledWith({ part: 'speaking', key: 'listen-1', ms: 1500, who: { userId: 'uuid-1', isGuest: false }, owner: false });
        // The words as a bubble would say them, with the reply limit's length
        expect(s.preview.mock.calls[0][0]).toMatchObject({ text: 'Sure. Here is the answer.', maxSeconds: 60, reply: true, lang: 'ar' });
    });

    it('on a lent key spends that key and nobody\'s allowance', async () => {
        const s = setup({ owner: true });
        expect(await s.listen.listen(ask)).toMatchObject({ ok: true });
        expect(s.allowance.checkVoiceAllowance).not.toHaveBeenCalled();
        expect(s.settings.report).toHaveBeenCalledWith('voice', 'speech', { ok: true });
        expect(s.meter.add).toHaveBeenCalledWith(expect.objectContaining({ owner: true }));
    });

    it('says nothing when the person\'s voice replies are used up, or Orbit cannot say', async () => {
        const used = setup({ verdict: { allowed: false, resetsAt: '2026-12-24T00:00:00.000Z' } });
        expect(await used.listen.listen(ask)).toEqual({ ok: false, status: 429, error: 'used_up', resetsAt: '2026-12-24T00:00:00.000Z' });
        const unknown = setup({ verdict: null });
        expect(await unknown.listen.listen(ask)).toMatchObject({ ok: false, status: 503 });
        expect(used.preview).not.toHaveBeenCalled();
        expect(unknown.preview).not.toHaveBeenCalled();
    });

    it('gives the counted reply back when no audio came of it, and books nothing', async () => {
        const s = setup({ answer: { ok: false, kind: 'down' } });
        expect(await s.listen.listen(ask)).toMatchObject({ ok: false, status: 503 });
        expect(s.allowance.releaseVoiceReply).toHaveBeenCalledWith('b1', { turnId: 'listen-1' });
        expect(s.meter.add).not.toHaveBeenCalled();
    });

    it('says nothing for a bot whose voice is off, and keeps to the bot\'s own reply length', async () => {
        const off = setup({ off: true });
        expect(await off.listen.listen(ask)).toEqual({ ok: false, status: 409, error: 'voice_off' });
        expect(await off.listen.canSpeak('b1')).toBe(false);
        const short = setup({ maxChars: 40 });
        await short.listen.listen({ ...ask, text: 'One short sentence. And then a much longer one that goes past the limit.' });
        expect(short.preview.mock.calls[0][0]).toMatchObject({ maxSeconds: 30 });
        expect(short.preview.mock.calls[0][0].text.length).toBeLessThanOrEqual(60);
        expect(short.preview.mock.calls[0][0].text).toContain("I've put the rest in the chat.");
    });
});

describe('the audio kept for two Bricks with one voice', () => {
    it.each([
        [5, 30],
        [30, 5],
    ])('is not shared between a %i and a %i second reply limit', async (first, second) => {
        const cache = new HelloCache({ ttlMs: 60_000, maxBytes: 1024 });
        const bricks = [first, second].map((maxSeconds) => {
            const s = setup({ cache, owner: true });
            const original = s.settings.active;
            s.settings.active = vi.fn(async () => ({ ...((await original()) as SpeakingNow), replyLimits: { maxChars: 600, maxSeconds } }));
            return s;
        });
        for (const s of bricks) expect(await s.listen.listen(ask)).toMatchObject({ ok: true });
        expect(bricks.map((s) => s.preview.mock.calls[0]?.[0].maxSeconds)).toEqual([first, second]);
    });
});

describe('the listen route', () => {
    const SESSION = `orb_sess_v2_${'a'.repeat(64)}`;
    const admin = { validateSessionToken: vi.fn(), checkDmAccess: vi.fn() };
    const listenableReply = vi.fn();
    const replyListen = { listen: vi.fn() };
    let server: Server;
    let base: string;

    beforeAll(async () => {
        const api = new BotAPI({} as never, admin as never, {} as never, [], { listenableReply, replyListen });
        const app = (api as unknown as { app: { listen(port: number, done: () => void): Server } }).app;
        server = await new Promise<Server>((resolve) => {
            const s = app.listen(0, () => resolve(s));
        });
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
    beforeEach(() => {
        vi.clearAllMocks();
        admin.validateSessionToken.mockResolvedValue({ userId: 'u1', uuid: 'uuid-1', email: 'a@b.c' });
        admin.checkDmAccess.mockResolvedValue({ allowed: true, user: { uuid: 'uuid-1' } });
        listenableReply.mockResolvedValue('The stored words.');
        replyListen.listen.mockResolvedValue({ ok: true, wav: Buffer.from('RIFFaudio'), ms: 10 });
    });

    const body = { chatId: '@a:matrix.test', roomId: '!r:matrix.test', eventId: '$e', text: 'Say something else entirely' };
    const post = (payload: unknown, session = SESSION) =>
        fetch(`${base}/api/bots/b1/listen`, { method: 'POST', headers: { 'content-type': 'application/json', ...(session ? { authorization: `Bearer ${session}` } : {}) }, body: JSON.stringify(payload) });

    it('speaks the words the server read from the chat, never words the device sent', async () => {
        const response = await post(body);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('audio/wav');
        expect(Buffer.from(await response.arrayBuffer()).toString()).toBe('RIFFaudio');
        expect(listenableReply).toHaveBeenCalledWith('b1', '@a:matrix.test', '!r:matrix.test', '$e');
        expect(replyListen.listen).toHaveBeenCalledWith({ botId: 'b1', personId: 'uuid-1', replyId: '!r:matrix.test $e', text: 'The stored words.' });
    });

    it('refuses no session, someone else\'s chat address, and a message without the button', async () => {
        expect((await post(body, '')).status).toBe(401);
        admin.checkDmAccess.mockResolvedValue({ allowed: true, user: { uuid: 'uuid-2' } });
        expect((await post(body)).status).toBe(403);
        admin.checkDmAccess.mockResolvedValue({ allowed: true, user: { uuid: 'uuid-1' } });
        listenableReply.mockResolvedValue(null);
        expect((await post(body)).status).toBe(404);
        expect((await post({ ...body, eventId: 'nope' })).status).toBe(400);
        expect(replyListen.listen).not.toHaveBeenCalled();
    });

    it('passes on why nothing was said', async () => {
        replyListen.listen.mockResolvedValue({ ok: false, status: 429, error: 'used_up', resetsAt: 'then' });
        const response = await post(body);
        expect(response.status).toBe(429);
        expect(await response.json()).toEqual({ error: 'used_up', resetsAt: 'then' });
    });
});
