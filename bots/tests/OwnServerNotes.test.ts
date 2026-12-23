/**
 * Voice notes heard on the Brick owner's own speech server: decoded here, sent through the voice worker's /hear in pieces the
 * worker takes whole, and booked as any voice note is. The worker and Orbit are stand-ins.
 */
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminApiService } from '../server/AdminApiService';
import { HearingError } from '../voice/NoteHearing';
import { buildNoteHearing } from '../voice/NoteHearingWiring';
import { NoteLength } from '../voice/NoteLength';
import { cutAtPauses, OwnServerNotes, pieceSeconds } from '../voice/OwnServerNotes';

const SECOND = 16_000;
/** Loud mu-law, with a quiet stretch (0xff) from `quietAt` for half a second. */
function speech(seconds: number, ...quietAt: number[]): Uint8Array {
    const audio = new Uint8Array(seconds * SECOND).fill(0x00);
    for (const at of quietAt) audio.fill(0xff, at * SECOND, (at + 0.5) * SECOND);
    return audio;
}
const SETTINGS = { adapter: 'openai-compatible', model: 'whisper', endpoint: 'https://speech.example.com/v1', language: 'ar-KW' };

type Sent = { recognition: Record<string, unknown>; audio: string };
function worker(...answers: Array<[number, object] | Error>) {
    const sent: Sent[] = [];
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)) as Sent);
        const answer = answers[Math.min(sent.length, answers.length) - 1];
        if (answer instanceof Error) throw answer;
        return new Response(JSON.stringify(answer[1]), { status: answer[0] });
    });
    return { sent, fetcher: fetcher as unknown as typeof fetch };
}
const notes = (audio: Uint8Array | null, fetcher: typeof fetch) =>
    new OwnServerNotes({ hearUrl: 'http://worker/hear', secret: 's', length: { muLaw: async () => audio }, fetcher });
const clip = { bytes: new Uint8Array([1]), filename: 'note.ogg' };

describe('a note on an own speech server', () => {
    it('is sent in pieces the worker takes whole, cut where it is quiet, and its words joined', async () => {
        const t = worker([200, { text: 'one' }], [200, { text: 'two' }], [200, { text: ' three ' }]);
        const heard = await notes(speech(150, 55, 108), t.fetcher).hear(SETTINGS, clip);
        expect(heard).toMatchObject({ text: 'one two three', seconds: 150 });
        const lengths = t.sent.map((body) => Buffer.from(body.audio, 'base64').length / SECOND);
        expect(lengths.reduce((a, b) => a + b)).toBeCloseTo(150);
        expect(lengths[0]).toBeGreaterThanOrEqual(55);
        expect(lengths[0]).toBeLessThanOrEqual(55.5);
        expect(Math.max(...lengths)).toBeLessThanOrEqual(60);
        // The settings go as Orbit gave them; a server with no key is sent none
        expect(t.sent[0].recognition).toEqual(SETTINGS);
    });

    it('takes a piece length of its own, never past what one upload holds', () => {
        expect(pieceSeconds({})).toBe(60);
        expect(pieceSeconds({ VOICE_NOTE_PIECE_SECONDS: '30' } as NodeJS.ProcessEnv)).toBe(30);
        expect(pieceSeconds({ VOICE_NOTE_PIECE_SECONDS: '900' } as NodeJS.ProcessEnv)).toBe(120);
        expect(cutAtPauses(speech(5), 2 * SECOND).map((piece) => piece.length <= 2 * SECOND)).toEqual([true, true, true]);
    });

    const failed = async (fetcher: typeof fetch, audio: Uint8Array = speech(1)) => {
        const error = (await notes(audio, fetcher).hear(SETTINGS, clip).catch((caught: unknown) => caught)) as HearingError;
        expect(error).toBeInstanceOf(HearingError);
        return { status: error.status, ...error.told };
    };

    it('says what a failure cost and whose it was', async () => {
        // The speech server's own refusal is the key's, as with any provider
        expect(await failed(worker([502, { error: 'provider', status: 401, rejected: true }]).fetcher)).toEqual({ status: 401 });
        // The worker never took it: nothing was paid, and the key is not blamed
        for (const status of [401, 429, 413, 400]) {
            expect(await failed(worker([status, { error: 'x' }]).fetcher)).toEqual({ status: undefined, charged: 'no', notTheKey: true });
        }
        expect(await failed(worker(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })).fetcher)).toMatchObject({ charged: 'no' });
        // It may have been heard
        expect(await failed(worker(new DOMException('slow', 'TimeoutError')).fetcher)).toMatchObject({ charged: 'unknown', notTheKey: true });
        // An earlier piece was heard
        expect(await failed(worker([200, { text: 'one' }], [429, { error: 'busy' }]).fetcher, speech(90))).toMatchObject({ charged: 'yes' });
        expect(await failed(worker([200, { text: 'one' }], [502, { error: 'provider', status: 500 }]).fetcher, speech(90))).toEqual({ status: 500, charged: 'yes' });
    });

    it('is decoded up to the longest note as it is now, not as the server was started with', async () => {
        const args: string[][] = [];
        const run = async (_command: string, given: string[]) => {
            args.push(given);
            return { code: 0, stdout: new Uint8Array(20 * SECOND), stderr: '' };
        };
        const length = new NoteLength({ maxSeconds: 10, maxBytes: 1_000_000, run, prlimitPath: null });
        const t = worker([200, { text: 'all of it' }]);
        const hearer = new OwnServerNotes({ hearUrl: 'http://worker/hear', secret: 's', length, longestSeconds: async () => 600, fetcher: t.fetcher });
        expect(await hearer.hear(SETTINGS, clip)).toMatchObject({ text: 'all of it', seconds: 20 });
        expect(args[0][args[0].indexOf('-t') + 1]).toBe('602');
    });

    it('is never passed off as heard whole when it runs past the longest note', async () => {
        const run = async () => ({ code: 0, stdout: new Uint8Array(12 * SECOND), stderr: '' });
        const length = new NoteLength({ maxSeconds: 10, maxBytes: 1_000_000, run, prlimitPath: null });
        expect(await length.muLaw(clip.bytes)).toBeNull();
        expect((await length.muLaw(clip.bytes, 60))?.length).toBe(12 * SECOND);
    });

    it('ends inside the two minutes Orbit holds its hearing for, saying it was not heard', async () => {
        const waits: number[] = [];
        vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
            waits.push(ms);
            return new AbortController().signal;
        });
        let now = 0;
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const fetcher = vi.fn(async () => {
            now += 50_000;
            return new Response(JSON.stringify({ text: 'x' }), { status: 200 });
        });
        const error = (await notes(speech(200), fetcher as unknown as typeof fetch).hear(SETTINGS, clip).catch((caught: unknown) => caught)) as HearingError;
        // Each piece is waited for only as long as is left, and no piece is sent once nothing is
        expect(waits).toEqual([expect.any(Number), 60_000, 10_000]);
        expect(fetcher).toHaveBeenCalledTimes(3);
        expect(error.told).toMatchObject({ charged: 'yes', notTheKey: true });
        vi.restoreAllMocks();
    });

    it.runIf(existsSync('/usr/bin/ffmpeg'))('is decoded to what the worker takes: 16 kHz mu-law, one byte a sample', async () => {
        const wav = Buffer.alloc(44 + 2 * 8000);
        wav.write('RIFF', 0);
        wav.writeUInt32LE(36 + 2 * 8000, 4);
        wav.write('WAVEfmt ', 8);
        wav.writeUInt32LE(16, 16);
        wav.writeUInt16LE(1, 20);
        wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(8000, 24);
        wav.writeUInt32LE(16000, 28);
        wav.writeUInt16LE(2, 32);
        wav.writeUInt16LE(16, 34);
        wav.write('data', 36);
        wav.writeUInt32LE(2 * 8000, 40);
        const length = new NoteLength({ maxSeconds: 300, maxBytes: 1_000_000 });
        const audio = await length.muLaw(new Uint8Array(wav));
        expect(Math.abs((audio?.length ?? 0) - SECOND)).toBeLessThan(200);
        expect(await length.muLaw(new Uint8Array([1, 2, 3]))).toBeNull();
    });
});

describe('a Brick whose owner listens through their own server, with no key', () => {
    const OWN = {
        v: 1,
        route: 'owner-key',
        reason: null,
        payer: 'owner',
        provider: { id: 'own', adapter: 'openai-compatible', name: 'Mine', endpoint: 'https://speech.example.com/v1', region: null, apiKeyEncrypted: null, keyless: true },
        model: 'whisper',
        language: null,
    };
    let admin: Record<string, ReturnType<typeof vi.fn>>;

    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        admin = {
            isConfigured: vi.fn(() => true),
            voiceNoteCapabilities: vi.fn(async () => ({ v: 1, hearing: true, reservations: true, turns: true, receipts: false, carry: false })),
            noteHearing: vi.fn(async () => OWN),
            getVoiceLimits: vi.fn(async () => ({ longestNoteSeconds: 300 })),
            reserveVoiceNote: vi.fn(async () => ({ ok: true, replay: false, turn: { id: 'turn-1', state: 'reserved', payer: 'owner', seconds: 1 } })),
            leaseVoiceNote: vi.fn(async () => ({ granted: true, generation: 1, leaseUntil: 'later', hearing: OWN })),
            recordVoiceNote: vi.fn(async () => undefined),
            claimVoiceNoteCleanups: vi.fn(async () => []),
        };
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('hears their voice notes through it, booked as any note is', async () => {
        vi.spyOn(NoteLength.prototype, 'measure').mockResolvedValue({ ok: true, seconds: 1, bytes: new Uint8Array([9]), filename: 'note.ogg' });
        vi.spyOn(NoteLength.prototype, 'muLaw').mockResolvedValue(speech(1));
        const t = worker([200, { text: 'where is the coffee' }]);
        vi.stubGlobal('fetch', t.fetcher);
        const hearing = buildNoteHearing(admin as unknown as AdminApiService, { BOT_SERVICE_TOKEN: 'secret' } as NodeJS.ProcessEnv)!;

        expect(await hearing.canHear('bot-1')).toBe(true);
        const heard = await hearing.hear('bot-1', 'e-1', { bytes: new Uint8Array([1]), filename: 'a.m4a' }, { userId: 'u' });

        expect(heard).toMatchObject({ ok: true, text: 'where is the coffee', provider: 'openai-compatible' });
        expect(t.sent[0].recognition).toEqual({ adapter: 'openai-compatible', model: 'whisper', endpoint: 'https://speech.example.com/v1' });
        expect(admin.noteHearing.mock.calls[0][1]).toContain('openai-compatible');
        expect(admin.recordVoiceNote).toHaveBeenCalledWith('turn-1', { event: 'heard', generation: 1, transcript: 'where is the coffee', seconds: 1 }, expect.anything());
    });
});
