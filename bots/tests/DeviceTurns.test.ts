/**
 * A turn spoken on a linked device (device link contract v2.2, parts 6, 8, 9, 10, 13). Orbit, the hearing, the model and the
 * speech are stand-ins: nothing here costs money.
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeviceTurns, MAX_TURNS, maxBytesFor, type DeviceTurnsPorts, type RedeemedTurn, type TurnView } from '../devices/DeviceTurns';
import { createDeviceTurnRoutes } from '../devices/deviceRoutes';
import type { DmReply, DmReplyHooks } from '../server/DmReplyService';
import type { SpokenTurn } from '../voice/NoteTurns';

const BOT = 'bot-1';
const CHAT = '@sara:matrix.test';
const ROOM = '!sara-brick:matrix.test';
const SOUND = Buffer.from('OggS-not-real-sound');
const MP3 = Buffer.from('ID3-not-real-mp3');
const sha = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');

const redeemed = (over: Partial<RedeemedTurn> = {}): RedeemedTurn => ({
    person: { uuid: 'uuid-sara', name: 'Sara', matrixUserId: CHAT },
    botId: BOT,
    deviceId: 'd1',
    turnId: 'dev:d1:s1:aaaaaaaaaaaaaaaaaaaaaa',
    contentHash: sha(SOUND),
    seconds: 4,
    defaultVoice: null,
    ...over,
});

function harness(over: { transcript?: string; reply?: DmReply | null; heard?: SpokenTurn } = {}) {
    const tickets = new Map<string, RedeemedTurn>();
    const logs: string[] = [];
    const config = { botId: BOT, name: 'Guide', aiProviderRef: 'p' };
    const notes = {
        spokenNote: vi.fn(async (): Promise<SpokenTurn> => over.heard ?? { kind: 'heard', turnId: 'note-1', generation: 1, transcript: over.transcript ?? 'what is the time in Kuwait' }),
        answered: vi.fn(async () => undefined),
        answerFailed: vi.fn(async () => undefined),
        delivered: vi.fn(async () => undefined),
    };
    const reply = vi.fn(async (_bot: string, _person: unknown, _text: string, _hooks: DmReplyHooks): Promise<DmReply | null> =>
        over.reply === undefined ? { text: 'It is noon. Have a good day. Anything else?', media: [], keep: vi.fn() } : over.reply
    );
    const chat = {
        mayTalk: vi.fn(async (): Promise<boolean | null> => true),
        roomToSpeakIn: vi.fn(async () => ({ ok: true as const, roomId: ROOM })),
        spokenProgress: vi.fn((_bot: string, _room: string, _person: unknown, working: () => void) => ({ onInterimMessage: async () => working(), onSteps: async () => working() })),
        deliverSpokenReply: vi.fn(async () => undefined),
    };
    const approvals = { newRequest: vi.fn(), onPersonMessage: vi.fn(async () => undefined), shownSince: vi.fn(() => false) };
    const speak = vi.fn(async (): Promise<Buffer | null> => MP3);
    const ports: DeviceTurnsPorts = {
        redeem: vi.fn(async (ticket: string) => {
            const found = tickets.get(ticket) ?? null;
            tickets.delete(ticket);
            return found;
        }),
        botConfig: vi.fn(async () => config as never),
        notes,
        reply,
        chat,
        approvals,
        speak,
        log: (message) => logs.push(message),
    };
    const turns = new DeviceTurns(ports);
    let count = 0;
    const ticket = (over: Partial<RedeemedTurn> = {}) => {
        const value = `bdu_${++count}`;
        tickets.set(value, redeemed(over));
        return value;
    };
    return { turns, ports, notes, reply, chat, approvals, speak, ticket, logs, config };
}

const read = (bytes: Buffer = SOUND) => vi.fn(async (max: number) => (bytes.byteLength > max ? null : bytes));

/** Submits and waits until the turn has ended. */
async function run(h: ReturnType<typeof harness>, ticket = h.ticket()): Promise<TurnView> {
    expect(await h.turns.submit(ticket, read())).toEqual({ ok: true });
    return ended(h, ticket);
}

async function ended(h: ReturnType<typeof harness>, ticket: string): Promise<TurnView> {
    const turn = h.turns.find(ticket)!;
    let view = turn.view;
    while (view.state !== 'done' && view.state !== 'failed') view = await h.turns.wait(turn, view.rev, 1000);
    return view;
}

describe('a turn spoken on a linked device', () => {
    it('is heard, answered like a direct message, put in the owner chat and said back in its first sentences', async () => {
        const h = harness();
        const view = await run(h);
        expect(view).toMatchObject({ state: 'done', answer: { caption: 'It is noon. Have a good day.', more: true }, sound: { bytes: MP3.byteLength, sha256: sha(MP3) } });
        expect(view.answer).not.toHaveProperty('made');
        expect(view.answer).not.toHaveProperty('needsOk');
        expect(h.notes.spokenNote).toHaveBeenCalledWith(expect.objectContaining({ botId: BOT, userId: 'uuid-sara', deviceId: 'd1', contentHash: sha(SOUND) }));
        const [bot, person, text, hooks] = h.reply.mock.calls[0];
        expect([bot, text]).toEqual([BOT, 'what is the time in Kuwait']);
        expect(person).toEqual({ matrixUserId: CHAT, uuid: 'uuid-sara', name: 'Sara', isGuest: false });
        expect(hooks).toMatchObject({ spoken: true, roomId: ROOM, eventId: redeemed().turnId });
        // No event time: nothing said aloud accepts a paid job offered in the chat
        expect(hooks.eventTs).toBeUndefined();
        expect(h.chat.deliverSpokenReply).toHaveBeenCalledTimes(1);
        expect(h.approvals.onPersonMessage).toHaveBeenCalledTimes(1);
        expect(h.notes.answered).toHaveBeenCalledExactlyOnceWith('note-1', 1, 'It is noon. Have a good day. Anything else?');
        expect(h.speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'It is noon. Have a good day.', userId: 'uuid-sara' }));
        expect(h.logs.join('\n')).not.toContain('Kuwait');
    });

    it.each(['كم الساعة في الكويت؟', 'what time is it in Kuwait?', 'قولي لي the time in Kuwait'])('passes "%s" to the reply unchanged', async (words) => {
        const h = harness({ transcript: words });
        await run(h);
        expect(h.reply.mock.calls[0][2]).toBe(words);
    });

    it('says a page was made when one is asked for, without its title', async () => {
        const h = harness({ transcript: 'make a quiz about space', reply: { text: 'Here is your space quiz.', media: [], artifacts: [{ title: 'Space quiz' } as never] } });
        const view = await run(h);
        expect(view.answer).toEqual({ caption: 'Here is your space quiz.', more: false, made: 'page' });
        expect(JSON.stringify(view)).not.toContain('Space quiz"');
    });

    it('says nothing was made when the answer could not be put in the chat', async () => {
        const h = harness({ reply: { text: 'Here you go.', media: [], artifacts: [{} as never] } });
        h.chat.deliverSpokenReply.mockRejectedValue(new Error('chat down'));
        const view = await run(h);
        expect(view.state).toBe('done');
        expect(view.answer).not.toHaveProperty('made');
    });

    it('puts nothing in a chat that is no longer theirs alone when the answer is ready', async () => {
        const keep = vi.fn();
        const h = harness({ reply: { text: 'Here you go.', media: [], artifacts: [{} as never], keep } });
        h.chat.roomToSpeakIn.mockResolvedValueOnce({ ok: true, roomId: ROOM }).mockResolvedValue({ ok: false, reason: 'unsure' } as never);
        const view = await run(h);
        expect(view).toMatchObject({ state: 'done', answer: { caption: 'Here you go.' } });
        expect(view.answer).not.toHaveProperty('made');
        expect(h.chat.deliverSpokenReply).not.toHaveBeenCalled();
        expect(keep).toHaveBeenCalledTimes(1);
    });

    it('still answers an account with no chat, and claims nothing was put there', async () => {
        const keep = vi.fn();
        const h = harness({ reply: { text: 'Here you go.', media: [], artifacts: [{} as never], keep } });
        const view = await run(h, h.ticket({ person: { uuid: 'uuid-sara', name: 'Sara', matrixUserId: null } }));
        expect(view).toMatchObject({ state: 'done', answer: { caption: 'Here you go.' } });
        expect(view.answer).not.toHaveProperty('made');
        expect(h.chat.deliverSpokenReply).not.toHaveBeenCalled();
        expect(keep).toHaveBeenCalledTimes(1);
    });

    it('says something waits for an OK, with none of the card', async () => {
        const h = harness();
        h.approvals.shownSince.mockReturnValue(true);
        expect((await run(h)).answer).toMatchObject({ needsOk: true });
    });

    it('never gives a key said aloud to the model', async () => {
        // Made up, and put together here so that no scanner takes it for a real one
        const h = harness({ transcript: ['my key is sk-', 'proj-abcdefghijklmnopqrstuvwxyz0123456789ABCD'].join('') });
        const view = await run(h);
        expect(view.state).toBe('done');
        expect(h.reply).not.toHaveBeenCalled();
        expect(view.answer!.caption).not.toContain('sk-proj');
    });

    it('runs one turn once, however often it is sent, and keeps the answer for a board that dropped', async () => {
        const h = harness();
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        h.reply.mockImplementation(async () => {
            await held;
            return { text: 'Done.', media: [] };
        });
        const first = h.ticket();
        const second = h.ticket();
        expect(await h.turns.submit(first, read())).toEqual({ ok: true });
        // Dropped after receipt, and again during work: the same turn is taken up, not started
        expect(await h.turns.submit(second, read())).toEqual({ ok: true });
        release();
        expect(await ended(h, second)).toMatchObject({ state: 'done' });
        // Dropped with the answer ready
        const third = h.ticket();
        expect(await h.turns.submit(third, read())).toEqual({ ok: true });
        expect(await ended(h, third)).toMatchObject({ state: 'done', answer: { caption: 'Done.' } });
        expect(h.notes.spokenNote).toHaveBeenCalledTimes(1);
        expect(h.reply).toHaveBeenCalledTimes(1);
        expect(h.speak).toHaveBeenCalledTimes(1);
        expect(h.chat.deliverSpokenReply).toHaveBeenCalledTimes(1);
    });

    it('says a kept answer again without running or sending anything', async () => {
        const h = harness({ heard: { kind: 'answered', turnId: 'note-1', transcript: 'hi', answer: 'Hello Sara.' } });
        expect(await run(h)).toMatchObject({ state: 'done', answer: { caption: 'Hello Sara.' } });
        expect(h.reply).not.toHaveBeenCalled();
        expect(h.chat.deliverSpokenReply).not.toHaveBeenCalled();
    });

    it('refuses a ticket used before, late or unknown, without reading a byte', async () => {
        const h = harness();
        const ticket = h.ticket();
        await run(h, ticket);
        const bytes = read();
        expect(await h.turns.submit(ticket, bytes)).toEqual({ ok: false, status: 404, reason: 'unknown' });
        expect(await h.turns.submit('bdu_never', bytes)).toEqual({ ok: false, status: 404, reason: 'unknown' });
        expect(bytes).not.toHaveBeenCalled();
    });

    it('refuses other bytes than the ticket was made for, more than the ticket allows, and another sound for a turn it holds', async () => {
        const h = harness();
        expect(await h.turns.submit(h.ticket(), read(Buffer.from('other')))).toMatchObject({ status: 400 });
        expect(await h.turns.submit(h.ticket(), read(Buffer.alloc(maxBytesFor(4) + 1)))).toMatchObject({ status: 413, reason: 'too-long' });
        expect(h.notes.spokenNote).not.toHaveBeenCalled();
        await run(h);
        const other = Buffer.from('another recording');
        expect(await h.turns.submit(h.ticket({ contentHash: sha(other) }), read(other))).toMatchObject({ status: 409 });
    });

    it('answers busy past the turns it holds', async () => {
        const h = harness();
        h.notes.spokenNote.mockImplementation(() => new Promise<SpokenTurn>(() => undefined));
        for (let i = 0; i < MAX_TURNS; i++) expect(await h.turns.submit(h.ticket({ turnId: `dev:d1:s1:${i}` }), read())).toEqual({ ok: true });
        expect(await h.turns.submit(h.ticket({ turnId: 'dev:d1:s1:over' }), read())).toEqual({ ok: false, status: 429, reason: 'busy' });
    });

    it('makes nothing for a board that stopped, and still finishes the work', async () => {
        const h = harness();
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        h.reply.mockImplementation(async () => {
            await held;
            return { text: 'Done.', media: [] };
        });
        const ticket = h.ticket();
        await h.turns.submit(ticket, read());
        h.turns.stop(h.turns.find(ticket)!);
        release();
        const view = await ended(h, ticket);
        expect(view.sound).toBeUndefined();
        expect(h.speak).not.toHaveBeenCalled();
        expect(h.chat.deliverSpokenReply).toHaveBeenCalledTimes(1);
    });

    it('lets Orbit and itself let go once the board has the answer', async () => {
        const h = harness();
        const ticket = h.ticket();
        await run(h, ticket);
        const turn = h.turns.find(ticket)!;
        await h.turns.delivered(turn);
        expect(turn.sound).toBeUndefined();
        expect(h.notes.delivered).toHaveBeenCalledWith('note-1');
    });

    it.each<[string, SpokenTurn, Partial<TurnView>]>([
        ['sound that is not sound, cut off or silent', { kind: 'refused', why: 'failed' }, { reason: 'failed' }],
        ['too long', { kind: 'refused', why: 'too-long' }, { reason: 'too-long' }],
        ['no hearing', { kind: 'refused', why: 'no-hearing' }, { reason: 'no-hearing' }],
        ['used up', { kind: 'refused', why: 'limit', resetsAt: '2027-01-01T00:00:00Z' }, { reason: 'limit', resetsAt: '2027-01-01T00:00:00Z' }],
        ['an answer no longer kept', { kind: 'expired' }, { reason: 'unknown' }],
    ])('ends a turn that is %s without asking the model', async (_name, heard, want) => {
        const h = harness({ heard });
        expect(await run(h)).toMatchObject({ state: 'failed', ...want });
        expect(h.reply).not.toHaveBeenCalled();
    });

    it('fails a turn with no words in it, and gives the try back', async () => {
        const h = harness({ transcript: '   ' });
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'failed' });
        expect(h.notes.answerFailed).toHaveBeenCalledWith('note-1', 1);
        expect(h.reply).not.toHaveBeenCalled();
    });

    it('puts the usual limit card in the chat when replies are used up', async () => {
        const replyLimit = { limit: 'universe-ai' as const, resetsAt: '2027-01-01T00:00:00Z', who: 'member' as const };
        const h = harness({ reply: { text: '', media: [], replyLimit } });
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'limit', resetsAt: replyLimit.resetsAt });
        expect(h.chat.deliverSpokenReply).toHaveBeenCalledTimes(1);
        expect(h.speak).not.toHaveBeenCalled();
    });

    it('lets a turn whose answer failed be sent again', async () => {
        const h = harness({ reply: { text: '', media: [], failed: true } });
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'failed' });
        h.reply.mockResolvedValue({ text: 'Here.', media: [] });
        expect(await run(h)).toMatchObject({ state: 'done' });
    });

    it.each(['deleted', 'off', 'not theirs'])('hears nothing for a Brick that is %s', async (which) => {
        const h = harness();
        if (which === 'not theirs') h.chat.mayTalk.mockResolvedValue(false);
        else Object.assign(h.config, which === 'deleted' ? { brick: { deleted: true } } : { enabled: false });
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'no-brick' });
        expect(h.notes.spokenNote).not.toHaveBeenCalled();
    });
});

describe('where the gateway hands over a spoken turn', () => {
    let server: Server | undefined;
    afterEach(() => void server?.close());

    async function listen(h: ReturnType<typeof harness>): Promise<string> {
        const app = express();
        app.use(createDeviceTurnRoutes(h.turns, { waitMs: 200 }));
        server = createServer(app);
        await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
        return `http://127.0.0.1:${(server!.address() as { port: number }).port}/api/devices/turns`;
    }

    it('takes the sound with its ticket, and gives that ticket alone the answer and its sound', async () => {
        const h = harness();
        const url = await listen(h);
        const ticket = h.ticket();
        const auth = { Authorization: `Bearer ${ticket}` };
        expect((await fetch(url, { method: 'POST', headers: auth, body: SOUND })).status).toBe(202);
        let view = { rev: 0 } as TurnView;
        while (view.state !== 'done') view = (await (await fetch(`${url}?after=${view.rev}`, { headers: auth })).json()) as TurnView;
        const sound = await fetch(`${url}/sound`, { headers: auth });
        expect(sound.headers.get('content-type')).toBe('audio/mpeg');
        expect(Buffer.from(await sound.arrayBuffer())).toEqual(MP3);
        expect((await fetch(`${url}/done`, { method: 'POST', headers: auth })).status).toBe(200);
        expect((await fetch(`${url}/sound`, { headers: auth })).status).toBe(404);
    });

    it('opens nothing without a ticket it knows', async () => {
        const h = harness();
        const url = await listen(h);
        const headers: Record<string, string>[] = [{}, { Authorization: 'Bearer bdu_unknown' }, { Authorization: 'Bearer something-else' }];
        for (const header of headers) {
            expect((await fetch(url, { headers: header })).status).toBe(404);
            expect((await fetch(url, { method: 'POST', headers: header, body: SOUND })).status).toBe(404);
            expect((await fetch(`${url}/sound`, { headers: header })).status).toBe(404);
            expect((await fetch(`${url}/stop`, { method: 'POST', headers: header })).status).toBe(404);
        }
        expect(h.notes.spokenNote).not.toHaveBeenCalled();
    });

    it('refuses more sound than the ticket allows', async () => {
        const h = harness();
        const url = await listen(h);
        const answer = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${h.ticket()}` }, body: Buffer.alloc(maxBytesFor(4) + 1) });
        expect(answer.status).toBe(413);
        expect(await answer.json()).toEqual({ reason: 'too-long' });
    });
});
