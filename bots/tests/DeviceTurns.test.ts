/**
 * A turn spoken on a linked device (device link contract v2.2, parts 6, 8, 9, 10, 13). Orbit, the hearing, the model and the
 * speech are stand-ins: nothing here costs money.
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LIMITS, DeviceTurns, maxBytesFor, type DeviceTurnsLimits, type DeviceTurnsPorts, type RedeemedTurn, type TurnView } from '../devices/DeviceTurns';
import { PassThrough } from 'node:stream';
import type { TalkAnswer } from '../ai/AIService';
import { createDeviceTurnRoutes, readUpTo } from '../devices/deviceRoutes';
import type { SpokenTurn } from '../voice/NoteTurns';

const BOT = 'bot-1';
const CHAT = '@sara:matrix.test';
const ROOM = '!sara-brick:matrix.test';
const SOUND = Buffer.from('OggS-not-real-sound');
const MP3 = Buffer.from('ID3-not-real-mp3');
const ANSWER = 'It is noon. Have a good day. Anything else?';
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

const made: DeviceTurns[] = [];
afterEach(() => {
    for (const turns of made.splice(0)) turns.close();
});

function harness(over: { transcript?: string; answer?: TalkAnswer; heard?: SpokenTurn; limits?: Partial<DeviceTurnsLimits>; now?: () => number } = {}) {
    const tickets = new Map<string, RedeemedTurn>();
    const logs: string[] = [];
    const config = { botId: BOT, name: 'Guide', aiProviderRef: 'p' };
    const notes = {
        spokenNote: vi.fn(async (): Promise<SpokenTurn> => over.heard ?? { kind: 'heard', turnId: 'note-1', generation: 1, transcript: over.transcript ?? 'what is the time in Kuwait' }),
        answered: vi.fn(async () => undefined),
        answerFailed: vi.fn(async () => undefined),
        delivered: vi.fn(async () => undefined),
    };
    const talk = vi.fn(async (_input: Parameters<DeviceTurnsPorts['talk']>[0]): Promise<TalkAnswer> => over.answer ?? { text: ANSWER });
    const chat = {
        mayTalk: vi.fn(async (): Promise<boolean | null> => true),
        roomToSpeakIn: vi.fn(async () => ({ ok: true as const, roomId: ROOM })),
        deliverSpokenReply: vi.fn(async () => undefined),
        deliverSpokenWords: vi.fn(async () => undefined),
    };
    const speak = vi.fn(async (): Promise<Buffer | null> => MP3);
    const live = vi.fn(async (): Promise<boolean | null> => true);
    const replySource = vi.fn(async (): Promise<'universe-ai' | 'provider' | 'own-key' | null> => 'universe-ai');
    const ports: DeviceTurnsPorts = {
        replySource,
        redeem: vi.fn(async (ticket: string) => {
            const found = tickets.get(ticket) ?? null;
            tickets.delete(ticket);
            return found;
        }),
        live,
        botConfig: vi.fn(async () => config as never),
        notes,
        talk,
        chat,
        speak,
        now: over.now,
        log: (message) => logs.push(message),
    };
    const turns = new DeviceTurns(ports, { ...DEFAULT_LIMITS, ...over.limits });
    made.push(turns);
    let count = 0;
    const ticket = (over: Partial<RedeemedTurn> = {}) => {
        const value = `bdu_${++count}`;
        tickets.set(value, redeemed(over));
        return value;
    };
    return { turns, ports, notes, talk, chat, speak, live, replySource, ticket, logs, config };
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
    // The last steps of the run are over too
    await vi.waitFor(() => expect(turn.running).toBe(false));
    return view;
}

/** A call that answers when the test says so. */
function gate<T>() {
    let release!: (value: T) => void;
    const promise = new Promise<T>((resolve) => (release = resolve));
    return { promise, release };
}

describe('a turn spoken on a linked device', () => {
    it('is heard, answered by talk alone, put in the owner chat and said back in its first sentences', async () => {
        const h = harness();
        const view = await run(h);
        expect(view).toMatchObject({ state: 'done', answer: { caption: 'It is noon. Have a good day.', more: true }, sound: { bytes: MP3.byteLength, sha256: sha(MP3) } });
        expect(view.answer).not.toHaveProperty('made');
        expect(view.answer).not.toHaveProperty('needsOk');
        expect(h.notes.spokenNote).toHaveBeenCalledWith(expect.objectContaining({ botId: BOT, userId: 'uuid-sara', deviceId: 'd1', contentHash: sha(SOUND) }));
        expect(h.talk).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ botId: BOT, providerId: 'p', words: 'what is the time in Kuwait', userId: 'uuid-sara' }));
        expect(h.talk.mock.calls[0][0].instructions).toContain('Here you can only talk');
        expect(h.chat.deliverSpokenReply).toHaveBeenCalledExactlyOnceWith(BOT, ROOM, CHAT, h.config, { text: ANSWER }, expect.any(Function));
        expect(h.notes.answered).toHaveBeenCalledExactlyOnceWith('note-1', 1, ANSWER);
        expect(h.speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'It is noon. Have a good day.', userId: 'uuid-sara' }));
        expect(h.logs.join('\n')).not.toContain('Kuwait');
    });

    it.each(['كم الساعة في الكويت؟', 'what time is it in Kuwait?', 'قولي لي the time in Kuwait'])('passes "%s" to the model unchanged', async (words) => {
        const h = harness({ transcript: words });
        await run(h);
        expect(h.talk.mock.calls[0][0].words).toBe(words);
    });

    it('puts nothing in a chat that is no longer theirs alone when the answer is ready', async () => {
        const h = harness();
        h.chat.roomToSpeakIn
            .mockResolvedValueOnce({ ok: true, roomId: ROOM })
            .mockResolvedValueOnce({ ok: true, roomId: ROOM })
            .mockResolvedValue({ ok: false, reason: 'unsure' } as never);
        expect(await run(h)).toMatchObject({ state: 'done' });
        expect(h.chat.deliverSpokenReply).not.toHaveBeenCalled();
    });

    // `no-brick` sends them to their phone, where it gets fixed; `failed` says to try again, which only helps when it could not tell
    it.each([
        ['no_chat', 'no-brick'],
        ['not_allowed', 'no-brick'],
        ['unsure', 'failed'],
    ])('does not talk where it cannot be written in their own chat (%s: %s)', async (why, reason) => {
        const h = harness();
        h.chat.roomToSpeakIn.mockResolvedValue({ ok: false, reason: why } as never);
        expect(await run(h)).toMatchObject({ state: 'failed', reason });
        // Nothing paid for: not heard, not answered
        expect(h.notes.spokenNote).not.toHaveBeenCalled();
        expect(h.talk).not.toHaveBeenCalled();
    });

    it('does not talk for an account with no chat', async () => {
        const h = harness();
        expect(await run(h, h.ticket({ person: { uuid: 'uuid-sara', name: 'Sara', matrixUserId: null } }))).toMatchObject({ state: 'failed', reason: 'no-brick' });
        expect(h.notes.spokenNote).not.toHaveBeenCalled();
    });

    it('asks no model when the chat stopped being theirs alone while the turn was heard', async () => {
        const h = harness();
        h.chat.roomToSpeakIn.mockResolvedValueOnce({ ok: true, roomId: ROOM }).mockResolvedValue({ ok: false, reason: 'unsure' } as never);
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'failed' });
        expect(h.talk).not.toHaveBeenCalled();
        expect(h.notes.answerFailed).toHaveBeenCalledWith('note-1', 1);
    });

    it('never gives a key said aloud to the model, and never writes it in the chat', async () => {
        // Made up, and put together here so that no scanner takes it for a real one
        const h = harness({ transcript: ['my key is sk-', 'proj-abcdefghijklmnopqrstuvwxyz0123456789ABCD'].join('') });
        const view = await run(h);
        expect(view.state).toBe('done');
        expect(h.talk).not.toHaveBeenCalled();
        expect(view.answer!.caption).not.toContain('sk-proj');
        expect(h.chat.deliverSpokenWords).not.toHaveBeenCalled();
    });

    it('runs one turn once, however often it is sent, and keeps the answer for a board that dropped', async () => {
        const h = harness();
        const held = gate<TalkAnswer>();
        h.talk.mockImplementation(() => held.promise);
        const first = h.ticket();
        const second = h.ticket();
        expect(await h.turns.submit(first, read())).toEqual({ ok: true });
        // Dropped after receipt, and again during work: the same turn is taken up, not started
        expect(await h.turns.submit(second, read())).toEqual({ ok: true });
        held.release({ text: 'Done.' });
        expect(await ended(h, second)).toMatchObject({ state: 'done' });
        // Dropped with the answer ready
        const third = h.ticket();
        expect(await h.turns.submit(third, read())).toEqual({ ok: true });
        expect(await ended(h, third)).toMatchObject({ state: 'done', answer: { caption: 'Done.' } });
        expect(h.notes.spokenNote).toHaveBeenCalledTimes(1);
        expect(h.talk).toHaveBeenCalledTimes(1);
        expect(h.speak).toHaveBeenCalledTimes(1);
        expect(h.chat.deliverSpokenReply).toHaveBeenCalledTimes(1);
    });

    it('says a kept answer again without running or sending anything, and stays stopped when none was kept', async () => {
        const kept = harness({ heard: { kind: 'answered', turnId: 'note-1', transcript: '', answer: 'Hello Sara.' } });
        expect(await run(kept)).toMatchObject({ state: 'done', answer: { caption: 'Hello Sara.' } });
        expect(kept.talk).not.toHaveBeenCalled();
        expect(kept.chat.deliverSpokenReply).not.toHaveBeenCalled();
        const stopped = harness({ heard: { kind: 'answered', turnId: 'note-1', transcript: '', answer: '' } });
        expect(await run(stopped)).toMatchObject({ state: 'failed', reason: 'unknown' });
        expect(stopped.speak).not.toHaveBeenCalled();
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

    it('reads no more recordings than it has places for, those still arriving included', async () => {
        const h = harness({ limits: { atOnce: 1 } });
        const arriving = gate<Buffer>();
        const first = h.turns.submit(h.ticket({ turnId: 'dev:d1:s1:one' }), () => arriving.promise);
        await vi.waitFor(async () => expect(await h.turns.submit(h.ticket({ turnId: 'dev:d1:s1:two' }), read())).toMatchObject({ status: 429, reason: 'busy' }));
        const unread = read();
        expect(await h.turns.submit(h.ticket({ turnId: 'dev:d1:s1:three' }), unread)).toMatchObject({ status: 429 });
        expect(unread).not.toHaveBeenCalled();
        arriving.release(SOUND);
        expect(await first).toEqual({ ok: true });
    });

    it('lets the oldest finished turn go when it holds as many as it may', async () => {
        const h = harness({ limits: { held: 1 } });
        const first = h.ticket({ turnId: 'dev:d1:s1:one' });
        await run(h, first);
        await run(h, h.ticket({ turnId: 'dev:d1:s1:two' }));
        expect(h.turns.find(first)).toBeUndefined();
    });

    it("holds no more sound than it may, and lets the oldest answer keep its caption alone", async () => {
        const h = harness({ limits: { soundBytes: MP3.byteLength } });
        const first = h.ticket({ turnId: 'dev:d1:s1:one' });
        await run(h, first);
        const second = h.ticket({ turnId: 'dev:d1:s1:two' });
        await run(h, second);
        expect(h.turns.find(first)!.sound).toBeUndefined();
        expect(h.turns.find(second)!.sound).toEqual(MP3);
    });

    it('lets an answer go when its time is over', async () => {
        let now = 0;
        const h = harness({ now: () => now });
        const ticket = h.ticket();
        await run(h, ticket);
        now = 15 * 60_000 + 1;
        h.turns.sweep();
        expect(h.turns.find(ticket)).toBeUndefined();
    });

    it('is over at its deadline, and gives up its place', async () => {
        const h = harness({ limits: { atOnce: 1, deadlineMs: 30 } });
        h.talk.mockImplementationOnce(() => new Promise<TalkAnswer>(() => undefined));
        const ticket = h.ticket({ turnId: 'dev:d1:s1:one' });
        expect(await run(h, ticket)).toMatchObject({ state: 'failed', reason: 'failed' });
        expect(h.talk.mock.calls[0][0].signal.aborted).toBe(true);
        expect(await run(h, h.ticket({ turnId: 'dev:d1:s1:two' }))).toMatchObject({ state: 'done' });
    });

    it.each<[string, TalkAnswer]>([
        ['gave up', { failed: true }],
        ['answered all the same', { text: 'Done.' }],
    ])('posts, says and keeps nothing after a stop while the model was thinking and %s', async (_name, answer) => {
        const h = harness();
        const held = gate<TalkAnswer>();
        h.talk.mockImplementation(() => held.promise);
        const ticket = h.ticket();
        await h.turns.submit(ticket, read());
        await vi.waitFor(() => expect(h.talk).toHaveBeenCalled());
        h.turns.stop(h.turns.find(ticket)!);
        expect(h.talk.mock.calls[0][0].signal.aborted).toBe(true);
        held.release(answer);
        expect(await ended(h, ticket)).toMatchObject({ state: 'failed', reason: 'unknown' });
        expect(h.chat.deliverSpokenReply).not.toHaveBeenCalled();
        expect(h.speak).not.toHaveBeenCalled();
        // The reply was asked for, so it is never asked for again, and none of its words are kept
        await vi.waitFor(() => expect(h.notes.answered).toHaveBeenCalledExactlyOnceWith('note-1', 1, ''));
    });

    it('asks no model after a stop while it was hearing', async () => {
        const h = harness();
        const held = gate<SpokenTurn>();
        h.notes.spokenNote.mockImplementation(() => held.promise);
        const ticket = h.ticket();
        await h.turns.submit(ticket, read());
        await vi.waitFor(() => expect(h.notes.spokenNote).toHaveBeenCalled());
        h.turns.stop(h.turns.find(ticket)!);
        held.release({ kind: 'heard', turnId: 'note-1', generation: 1, transcript: 'hi' });
        await ended(h, ticket);
        await vi.waitFor(() => expect(h.notes.answerFailed).toHaveBeenCalledWith('note-1', 1));
        expect(h.talk).not.toHaveBeenCalled();
    });

    it('keeps no sound after a stop while it was being made', async () => {
        const h = harness();
        const held = gate<Buffer | null>();
        h.speak.mockImplementation(() => held.promise);
        const ticket = h.ticket();
        await h.turns.submit(ticket, read());
        await vi.waitFor(() => expect(h.speak).toHaveBeenCalled());
        h.turns.stop(h.turns.find(ticket)!);
        held.release(MP3);
        await ended(h, ticket);
        expect(h.turns.find(ticket)!.sound).toBeUndefined();
    });

    it('writes what was said in the owner chat, ahead of the answer', async () => {
        const h = harness();
        expect(await run(h)).toMatchObject({ state: 'done' });
        expect(h.chat.deliverSpokenWords).toHaveBeenCalledExactlyOnceWith(BOT, ROOM, CHAT, 'note-1', 'what is the time in Kuwait', expect.any(Function));
        expect(h.chat.deliverSpokenWords.mock.invocationCallOrder[0]).toBeLessThan(h.chat.deliverSpokenReply.mock.invocationCallOrder[0]);
    });

    it('posts the answer only once the words are in the chat', async () => {
        const h = harness();
        const held = gate<undefined>();
        h.chat.deliverSpokenWords.mockImplementation(() => held.promise);
        const ticket = h.ticket();
        await h.turns.submit(ticket, read());
        await vi.waitFor(() => expect(h.talk).toHaveBeenCalled());
        await new Promise((resolve) => setImmediate(resolve));
        expect(h.chat.deliverSpokenReply).not.toHaveBeenCalled();
        held.release(undefined);
        expect(await ended(h, ticket)).toMatchObject({ state: 'done' });
        expect(h.chat.deliverSpokenReply).toHaveBeenCalledTimes(1);
    });

    it('still answers when the words cannot be written, and logs no words', async () => {
        const h = harness();
        h.chat.deliverSpokenWords.mockRejectedValue(new Error('what is the time in Kuwait'));
        expect(await run(h)).toMatchObject({ state: 'done' });
        expect(h.chat.deliverSpokenReply).toHaveBeenCalledTimes(1);
        expect(h.logs.join('\n')).toContain('could not put the spoken words in the chat');
        expect(h.logs.join('\n')).not.toContain('Kuwait');
    });

    // Asked before hearing, before the model, before the words and the answer go to the chat, and before the speech
    it.each<[string, number, { heard: number; asked: number; written: number; posted: number; spoken: number }]>([
        ['hearing', 0, { heard: 0, asked: 0, written: 0, posted: 0, spoken: 0 }],
        ['the model', 1, { heard: 1, asked: 0, written: 0, posted: 0, spoken: 0 }],
        ['the words', 2, { heard: 1, asked: 1, written: 0, posted: 0, spoken: 0 }],
        ['the answer', 3, { heard: 1, asked: 1, written: 1, posted: 0, spoken: 0 }],
        ['the speech', 4, { heard: 1, asked: 1, written: 1, posted: 1, spoken: 0 }],
    ])('does nothing more when the device was disconnected before %s', async (_step, fine, did) => {
        const h = harness();
        for (let i = 0; i < fine; i++) h.live.mockResolvedValueOnce(true);
        h.live.mockResolvedValue(false);
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'unknown' });
        expect(h.notes.spokenNote).toHaveBeenCalledTimes(did.heard);
        expect(h.talk).toHaveBeenCalledTimes(did.asked);
        expect(h.chat.deliverSpokenWords).toHaveBeenCalledTimes(did.written);
        expect(h.chat.deliverSpokenReply).toHaveBeenCalledTimes(did.posted);
        expect(h.speak).toHaveBeenCalledTimes(did.spoken);
    });

    it.each(['own-key', 'provider'] as const)('counts the reply against what it really runs on (%s), never Universe AI in its place', async (source) => {
        const h = harness();
        h.replySource.mockResolvedValue(source);
        expect(await run(h)).toMatchObject({ state: 'done' });
        expect(h.replySource).toHaveBeenCalledWith('p', BOT, 'uuid-sara');
        expect(h.notes.spokenNote).toHaveBeenCalledWith(expect.objectContaining({ source }));
    });

    it('reserves and hears nothing when who would pay cannot be told, and lets the turn be sent again', async () => {
        const h = harness();
        h.replySource.mockResolvedValueOnce(null);
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'failed' });
        expect(h.notes.spokenNote).not.toHaveBeenCalled();
        expect(await run(h)).toMatchObject({ state: 'done' });
    });

    // Each step that waits is handed the same question, to ask right before it pays for or says something
    it('gives the hearing a way to ask again, which turns no after a disconnect', async () => {
        const h = harness();
        const asked: boolean[] = [];
        h.notes.spokenNote.mockImplementation(async (...args: unknown[]) => {
            h.live.mockResolvedValue(false);
            asked.push(await (args[0] as { stillOn: () => Promise<boolean> }).stillOn());
            return { kind: 'refused', why: 'failed' };
        });
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'unknown' });
        expect(asked).toEqual([false]);
        expect(h.talk).not.toHaveBeenCalled();
    });

    it('records no bought answer when the model was never asked', async () => {
        const h = harness();
        h.talk.mockImplementation(async (input) => {
            h.live.mockResolvedValue(false);
            expect(await input.stillOn()).toBe(false);
            return { failed: true, unasked: true };
        });
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'unknown' });
        expect(h.notes.answerFailed).toHaveBeenCalledWith('note-1', 1);
        expect(h.notes.answered).not.toHaveBeenCalled();
        expect(h.chat.deliverSpokenReply).not.toHaveBeenCalled();
        expect(h.speak).not.toHaveBeenCalled();
    });

    it('does nothing when Orbit cannot say the link is still there, and lets the turn be sent again', async () => {
        const h = harness({ limits: { askAgainMs: [1, 1] } });
        h.live.mockResolvedValue(null);
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'failed' });
        expect(h.live).toHaveBeenCalledTimes(3);
        expect(h.notes.spokenNote).not.toHaveBeenCalled();
        h.live.mockResolvedValue(true);
        expect(await run(h)).toMatchObject({ state: 'done' });
    });

    it('gives the answer stage back when asking for the answer throws, so the turn can be sent again', async () => {
        const h = harness();
        h.talk.mockRejectedValueOnce(new Error('no key to be had'));
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'failed' });
        expect(h.notes.answerFailed).toHaveBeenCalledExactlyOnceWith('note-1', 1);
        expect(h.notes.answered).not.toHaveBeenCalled();
        expect(await run(h)).toMatchObject({ state: 'done' });
    });

    it('keeps a paid answer when one ask goes unanswered', async () => {
        const h = harness({ limits: { askAgainMs: [1, 1] } });
        h.talk.mockImplementation(async () => {
            h.live.mockResolvedValueOnce(null);
            return { text: ANSWER };
        });
        expect(await run(h)).toMatchObject({ state: 'done' });
        expect(h.chat.deliverSpokenReply).toHaveBeenCalledTimes(1);
        expect(h.speak).toHaveBeenCalledTimes(1);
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
        expect(h.talk).not.toHaveBeenCalled();
    });

    it('fails a turn with no words in it, and gives the try back', async () => {
        const h = harness({ transcript: '   ' });
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'failed' });
        expect(h.notes.answerFailed).toHaveBeenCalledWith('note-1', 1);
        expect(h.talk).not.toHaveBeenCalled();
    });

    it('puts the usual limit card in the chat when replies are used up', async () => {
        const replyLimit = { limit: 'universe-ai' as const, resetsAt: '2027-01-01T00:00:00Z', who: 'member' as const };
        const h = harness({ answer: { replyLimit } });
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'limit', resetsAt: replyLimit.resetsAt });
        expect(h.chat.deliverSpokenReply).toHaveBeenCalledExactlyOnceWith(BOT, ROOM, CHAT, h.config, { text: '', replyLimit }, expect.any(Function));
        expect(h.speak).not.toHaveBeenCalled();
    });

    it('lets a turn whose answer failed be sent again', async () => {
        const h = harness();
        h.talk.mockResolvedValueOnce({ failed: true });
        expect(await run(h)).toMatchObject({ state: 'failed', reason: 'failed' });
        expect(h.notes.answerFailed).toHaveBeenCalledWith('note-1', 1);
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

describe('a spoken answer whose sound is let go', () => {
    it('stops saying there is sound when a newer answer needs the room, and keeps the caption', async () => {
        const h = harness({ limits: { soundBytes: MP3.byteLength } });
        const first = h.ticket();
        const before = await run(h, first);
        expect(before.sound).toBeDefined();
        await run(h, h.ticket({ turnId: 'dev:d1:s1:bbbbbbbbbbbbbbbbbbbbbb' }));
        const after = h.turns.find(first)!.view;
        expect(after).not.toHaveProperty('sound');
        expect(after.answer).toEqual(before.answer);
        expect(after.rev).toBeGreaterThan(before.rev);
    });

    it.each(['delivered', 'stop'] as const)('says the same after %s', async (how) => {
        const h = harness();
        const ticket = h.ticket();
        await run(h, ticket);
        const turn = h.turns.find(ticket)!;
        await h.turns[how](turn);
        expect(turn.view).toMatchObject({ state: 'done' });
        expect(turn.view).not.toHaveProperty('sound');
    });
});

describe('a spoken turn when the server is going', () => {
    it('takes no new turn and waits for the one under way', async () => {
        const h = harness();
        const talking = gate<TalkAnswer>();
        h.talk.mockReturnValue(talking.promise);
        const ticket = h.ticket();
        await h.turns.submit(ticket, read());
        await vi.waitFor(() => expect(h.talk).toHaveBeenCalled());
        let over: boolean | undefined;
        const going = h.turns.shutDown(5000).then((all) => (over = all));
        expect(await h.turns.submit(h.ticket({ turnId: 'dev:d1:s1:cccccccccccccccccccccc' }), read())).toEqual({ ok: false, status: 429, reason: 'busy' });
        expect(over).toBeUndefined();
        talking.release({ text: ANSWER });
        await going;
        expect(over).toBe(true);
        expect(h.turns.find(ticket)!.view.state).toBe('done');
        expect(h.chat.deliverSpokenReply).toHaveBeenCalledTimes(1);
    });

    it('stops a turn that outlives the time, and waits for it to count what it bought', async () => {
        const h = harness();
        let counted = false;
        h.speak.mockImplementation(
            ((input: { signal: AbortSignal }) =>
                new Promise<null>((resolve) =>
                    input.signal.addEventListener('abort', () =>
                        setTimeout(() => {
                            counted = true;
                            resolve(null);
                        }, 20)
                    )
                )) as never
        );
        const ticket = h.ticket();
        await h.turns.submit(ticket, read());
        await vi.waitFor(() => expect(h.speak).toHaveBeenCalled());
        expect(await h.turns.shutDown(1100, 1000)).toBe(true);
        expect(counted).toBe(true);
        expect(h.turns.find(ticket)!.view).toMatchObject({ state: 'failed', reason: 'failed' });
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

    it('passes on how long ago the hold began, and that the voice played whole only when the gateway says it did', async () => {
        const h = harness();
        const submit = vi.spyOn(h.turns, 'submit');
        const delivered = vi.spyOn(h.turns, 'delivered');
        const url = await listen(h);
        const post = async (query: string) => {
            const auth = { Authorization: `Bearer ${h.ticket()}` };
            await fetch(`${url}${query}`, { method: 'POST', headers: auth, body: SOUND });
            return auth;
        };
        const auth = await post('?held=4200');
        for (const query of ['', '?held=soon', '?held=-1']) await post(query);
        expect(submit.mock.calls.map((call) => call[2])).toEqual([4200, undefined, undefined, undefined]);
        for (const query of ['', '?whole=yes', '?whole=1']) await fetch(`${url}/done${query}`, { method: 'POST', headers: auth });
        expect(delivered.mock.calls.map((call) => call[1])).toEqual([false, false, true]);
    });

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

    it('ends the work when the board says stop', async () => {
        const h = harness();
        let signal!: AbortSignal;
        h.talk.mockImplementation(
            (input) =>
                new Promise<TalkAnswer>((resolve) => {
                    signal = input.signal;
                    input.signal.addEventListener('abort', () => resolve({ failed: true }));
                })
        );
        const url = await listen(h);
        const auth = { Authorization: `Bearer ${h.ticket()}` };
        expect((await fetch(url, { method: 'POST', headers: auth, body: SOUND })).status).toBe(202);
        await vi.waitFor(() => expect(h.talk).toHaveBeenCalled());
        expect((await fetch(`${url}/stop`, { method: 'POST', headers: auth })).status).toBe(200);
        expect(signal.aborted).toBe(true);
        expect(await (await fetch(url, { headers: auth })).json()).toMatchObject({ state: 'failed', reason: 'unknown' });
        expect(h.chat.deliverSpokenReply).not.toHaveBeenCalled();
        expect(h.speak).not.toHaveBeenCalled();
    });

    it('gives up on a recording that does not arrive, and holds only what the ticket allows of one that does', async () => {
        const slow = Object.assign(new PassThrough(), { headers: {} });
        slow.write(Buffer.from('Ogg'));
        const before = ['data', 'end', 'aborted'].map((event) => slow.listenerCount(event));
        await expect(readUpTo(slow as never, 100, 20)).rejects.toThrow('too slow');
        // The request is still open, and nothing left on it holds the buffer
        expect(['data', 'end', 'aborted'].map((event) => slow.listenerCount(event))).toEqual(before);
        expect(() => slow.emit('error', new Error('later'))).not.toThrow();
        const pieces = Object.assign(new PassThrough(), { headers: {} });
        const read = readUpTo(pieces as never, 8);
        for (const byte of 'OggSOggS') pieces.write(byte);
        pieces.end();
        expect((await read)!.toString()).toBe('OggSOggS');
        const over = Object.assign(new PassThrough(), { headers: {} });
        const refused = readUpTo(over as never, 4);
        over.end(Buffer.from('OggSOggS'));
        expect(await refused).toBeNull();
    });

    it('refuses more sound than the ticket allows', async () => {
        const h = harness();
        const url = await listen(h);
        const answer = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${h.ticket()}` }, body: Buffer.alloc(maxBytesFor(4) + 1) });
        expect(answer.status).toBe(413);
        expect(await answer.json()).toEqual({ reason: 'too-long' });
    });
});
