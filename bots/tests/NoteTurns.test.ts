/**
 * Every bot hears voice notes (plan v3): a note is measured for free, reserved at Orbit before anything is paid, heard once under
 * the hearing stage's lease, and what the provider still holds goes to the cleanup jobs. Orbit and the provider are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HearingError, type ClipHearer } from '../voice/NoteHearing';
import { NoteTurns, clientTurnIdOf } from '../voice/NoteTurns';
import type { Lease, NoteHearingAnswer, Reservation, TurnEvent, VoiceNoteOrbit } from '../voice/VoiceNoteOrbit';

vi.mock('../ai/encryption', () => ({ decryptApiKey: (value: string) => (value ? `key-of-${value}` : null) }));

const UNIVERSE_AI: NoteHearingAnswer = {
    v: 1,
    route: 'universe-ai',
    reason: null,
    payer: 'universe-ai',
    provider: { id: 'ua-soniox', adapter: 'soniox', name: 'Soniox', endpoint: null, region: null, apiKeyEncrypted: 'enc' },
    model: 'stt-rt-v3',
    language: null,
};
const OWNER: NoteHearingAnswer = { ...UNIVERSE_AI, route: 'owner-key', payer: 'owner', provider: { ...UNIVERSE_AI.provider!, id: 'key-1', apiKeyEncrypted: 'own' } };
const CAPS = { v: 1, hearing: true, reservations: true, turns: true, receipts: false, carry: false };
const reserved = (state = 'reserved'): Reservation => ({ ok: true, replay: state !== 'reserved', turn: { id: 'turn-1', state: state as never, payer: 'universe-ai', seconds: 4 } });

let orbit: { [K in keyof VoiceNoteOrbit]: ReturnType<typeof vi.fn> };
let events: TurnEvent[];
let hearer: ClipHearer & { hear: ReturnType<typeof vi.fn>; reconcile: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };
let measure: ReturnType<typeof vi.fn>;
let report: ReturnType<typeof vi.fn>;

const turns = (over: Partial<ConstructorParameters<typeof NoteTurns>[0]> = {}) =>
    new NoteTurns({
        orbit: orbit as unknown as VoiceNoteOrbit,
        hearers: { soniox: hearer },
        length: { measure },
        fetchClip: async () => new Uint8Array([1, 2, 3]),
        longestSeconds: async () => 300,
        maxBytes: 1000,
        report,
        ...over,
    });
const SENDER = { userId: 'uuid-sara', isGuest: false, source: 'universe-ai' as const };

beforeEach(() => {
    events = [];
    orbit = {
        voiceNoteCapabilities: vi.fn(async () => CAPS),
        noteHearing: vi.fn(async () => UNIVERSE_AI),
        guestBrickHearing: vi.fn(async () => UNIVERSE_AI),
        reserveVoiceNote: vi.fn(async () => reserved()),
        leaseVoiceNote: vi.fn(async (): Promise<Lease> => ({ granted: true, generation: 1, leaseUntil: 'later', hearing: UNIVERSE_AI })),
        recordVoiceNote: vi.fn(async (_id: string, event: TurnEvent) => void events.push(event)),
        addVoiceNoteCleanup: vi.fn(async () => undefined),
        claimVoiceNoteCleanups: vi.fn(async () => []),
        settleVoiceNoteCleanup: vi.fn(async () => undefined),
    };
    hearer = {
        hear: vi.fn(async (_settings, _clip, hooks) => {
            await hooks?.onSubmitted?.({ file: 'f-1', transcription: 't-1' });
            await hooks?.cleanup?.({ file: 'f-1', transcription: 't-1' });
            return { text: 'where is the coffee', seconds: 3.9, uploadMs: 10, waitMs: 20 };
        }),
        reconcile: vi.fn(async () => ({ text: 'found again', seconds: 3.9, uploadMs: 0, waitMs: 5 })),
        remove: vi.fn(async () => 204),
    };
    measure = vi.fn(async () => ({ ok: true, seconds: 3.9, bytes: new Uint8Array([9]), filename: 'note.ogg' }));
    report = vi.fn();
});

const WAITING: Reservation = { ok: false, reason: 'reply-limit', allowance: { allowed: false, limit: 'universe-ai', resetsAt: 'soon', who: 'member', waiting: true } };
const CARD = { ok: false, reason: 'reply-limit', allowance: { limit: 'universe-ai', resetsAt: 'soon', who: 'member' } };
const clip = () => ({ bytes: new Uint8Array([1, 2, 3]) });

describe('a note while only replies being made are in the way', () => {
    afterEach(() => vi.useRealTimers());

    it('asks for the same reservation again, and is heard once when there is room', async () => {
        vi.useFakeTimers();
        let full = 2;
        orbit.reserveVoiceNote.mockImplementation(async (input: { clientTurnId: string }) => (input.clientTurnId === 'event-1' && full-- > 0 ? WAITING : reserved()));
        const t = turns({ measureAtOnce: 1 });
        const first = t.hear('bot-1', 'event-1', clip(), SENDER);
        await vi.advanceTimersByTimeAsync(1_000);
        // No place to measure notes is held while it waits: another note is taken
        const other = await t.hear('bot-1', 'event-2', clip(), SENDER);
        expect(other).toMatchObject({ ok: true });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await first).toMatchObject({ ok: true, text: 'where is the coffee' });
        const asked = orbit.reserveVoiceNote.mock.calls.map((call) => call[0]).filter((input) => input.clientTurnId === 'event-1');
        expect(asked).toHaveLength(3);
        expect(new Set(asked.map((input) => JSON.stringify(input))).size).toBe(1);
        expect(hearer.hear).toHaveBeenCalledTimes(2);
    });

    it('shows the card once it has waited as long as the bot waits, and at once when nothing is on its way', async () => {
        vi.useFakeTimers();
        const from = Date.now();
        const askedAt: number[] = [];
        orbit.reserveVoiceNote.mockImplementation(async () => {
            askedAt.push(Date.now() - from);
            return WAITING;
        });
        const waited = turns().hear('bot-1', 'event-1', clip(), { ...SENDER, waitSeconds: 10 });
        await vi.advanceTimersByTimeAsync(20_000);
        expect(await waited).toEqual(CARD);
        // The last question is put as the wait ends, never after it
        expect(askedAt).toEqual([0, 3_000, 6_000, 9_000, 10_000]);
        expect(hearer.hear).not.toHaveBeenCalled();

        orbit.reserveVoiceNote.mockClear().mockResolvedValue({ ok: false, reason: 'reply-limit', allowance: { allowed: false, limit: 'universe-ai', resetsAt: 'soon', who: 'member' } });
        expect(await turns().hear('bot-1', 'event-2', clip(), SENDER)).toEqual(CARD);
        expect(orbit.reserveVoiceNote).toHaveBeenCalledTimes(1);
    });

    it('asks nothing more once the chat is no longer theirs while it waited', async () => {
        vi.useFakeTimers();
        orbit.reserveVoiceNote.mockImplementationOnce(async () => WAITING).mockImplementation(async () => reserved());
        let theirs = true;
        const heard = turns().hear('bot-1', 'event-1', clip(), { ...SENDER, stillTheirs: () => theirs });
        await vi.advanceTimersByTimeAsync(1_000);
        theirs = false;
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await heard).toMatchObject({ ok: false });
        expect(orbit.reserveVoiceNote).toHaveBeenCalledTimes(1);
        expect(hearer.hear).not.toHaveBeenCalled();
    });

    it('hears nothing, and counts nothing, when the chat stopped being theirs as room was found', async () => {
        let theirs = true;
        orbit.reserveVoiceNote.mockImplementation(async () => {
            theirs = false;
            return reserved();
        });
        const onStart = vi.fn();
        expect(await turns().hear('bot-1', 'event-1', clip(), { ...SENDER, stillTheirs: () => theirs }, onStart)).toMatchObject({ ok: false });
        expect(hearer.hear).not.toHaveBeenCalled();
        expect(onStart).not.toHaveBeenCalled();
        expect(events).toContainEqual(expect.objectContaining({ event: 'hearing-failed', charged: 'no' }));
    });

    it('never holds back a turn spoken on a device: its card comes at once', async () => {
        orbit.reserveVoiceNote.mockResolvedValue(WAITING);
        const spoken = await turns().spokenNote({ botId: 'bot-1', userId: 'uuid-sara', turnId: 'dev:1', deviceId: 'd1', bytes: new Uint8Array([1]), contentHash: 'x', source: 'universe-ai' });
        expect(spoken).toMatchObject({ kind: 'refused', why: 'limit' });
        expect(orbit.reserveVoiceNote).toHaveBeenCalledTimes(1);
    });
});

describe('a note for a bot', () => {
    it('is measured, reserved, heard once with the key Orbit gave at the lease, and its ids and words are kept at Orbit', async () => {
        const onStart = vi.fn();
        const heard = await turns().hear('bot-1', 'event-1', { bytes: new Uint8Array([1, 2, 3]) }, SENDER, onStart);
        expect(heard).toMatchObject({ ok: true, text: 'where is the coffee', provider: 'soniox' });
        expect(orbit.reserveVoiceNote).toHaveBeenCalledWith(
            expect.objectContaining({ scope: 'bot', botId: 'bot-1', userId: 'uuid-sara', isGuest: false, clientTurnId: 'event-1', seconds: 4, adapters: ['soniox'], source: 'universe-ai' }),
            expect.any(Number)
        );
        // The provider got the normalized copy, with the key decrypted from the lease
        expect(hearer.hear).toHaveBeenCalledWith(expect.objectContaining({ adapter: 'soniox', model: 'stt-rt-v3', key: 'key-of-enc' }), { bytes: new Uint8Array([9]), filename: 'note.ogg' }, expect.anything());
        expect(onStart).toHaveBeenCalledTimes(1);
        expect(events).toEqual([
            { event: 'submitted', generation: 1, refs: { file: 'f-1', transcription: 't-1' } },
            { event: 'heard', generation: 1, transcript: 'where is the coffee', seconds: 4 },
        ]);
        expect(orbit.addVoiceNoteCleanup).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'ua-soniox', kind: 'transcription', objectId: 't-1' }), expect.any(Number));
        expect(orbit.addVoiceNoteCleanup).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'ua-soniox', kind: 'file', objectId: 'f-1' }), expect.any(Number));
    });

    it('answers the copies Orbit could not keep as cleanup jobs, so the hearing deletes those itself', async () => {
        orbit.addVoiceNoteCleanup.mockImplementation(async (job: { kind: string }) => {
            if (job.kind === 'file') throw new Error('orbit down');
        });
        const unkept = await turns().cleanUp('ua-soniox', null, { file: 'f-1', transcription: 't-1' });
        expect(unkept).toEqual({ file: 'f-1' });
        orbit.addVoiceNoteCleanup.mockImplementation(async () => undefined);
        await expect(turns().cleanUp('ua-soniox', null, { file: 'f-1', transcription: 't-1' })).resolves.toEqual({});
    });

    it('says when Orbit did not keep a guest note\'s answer, while other events are only logged', async () => {
        orbit.recordVoiceNote.mockRejectedValue(new Error('orbit down'));
        const t = turns();
        await expect(t.answered('turn-1', 1, 'the answer')).rejects.toThrow('orbit down');
        await expect(t.answerFailed('turn-1', 1)).resolves.toBeUndefined();
    });

    it('lets go of what the provider holds only once the words are kept at Orbit, and still lets go when the hearing fails', async () => {
        const order: string[] = [];
        orbit.recordVoiceNote.mockImplementation(async (_id: string, event: TurnEvent) => void order.push(event.event));
        orbit.addVoiceNoteCleanup.mockImplementation(async (job: { kind: string }) => void order.push(`cleanup ${job.kind}`));
        await turns().hear('bot-1', 'event-1', { bytes: new Uint8Array([1]) }, SENDER);
        expect(order).toEqual(['submitted', 'heard', 'cleanup transcription', 'cleanup file']);

        order.length = 0;
        hearer.hear.mockImplementationOnce(async (_settings, _clip, hooks) => {
            await hooks?.onSubmitted?.({ file: 'f-2', transcription: 't-2' });
            await hooks?.cleanup?.({ file: 'f-2', transcription: 't-2' });
            throw new HearingError('soniox could not read the note', 422);
        });
        await turns().hear('bot-1', 'event-2', { bytes: new Uint8Array([1]) }, SENDER);
        expect(order).toEqual(['submitted', 'hearing-failed', 'cleanup transcription', 'cleanup file']);
    });

    it('tries keeping the words at Orbit again when it fails for a moment, before letting go of what the provider holds', async () => {
        const order: string[] = [];
        const waits: number[] = [];
        let failures = 2;
        orbit.recordVoiceNote.mockImplementation(async (_id: string, event: TurnEvent) => {
            order.push(event.event);
            if (event.event === 'heard' && failures-- > 0) throw Object.assign(new Error('bad gateway'), { response: { status: 502 } });
        });
        orbit.addVoiceNoteCleanup.mockImplementation(async (job: { kind: string }) => void order.push(`cleanup ${job.kind}`));
        const sleep = async (ms: number) => void waits.push(ms);
        expect(await turns({ sleep }).hear('bot-1', 'event-1', { bytes: new Uint8Array([1]) }, SENDER)).toMatchObject({ ok: true });
        expect(order).toEqual(['submitted', 'heard', 'heard', 'heard', 'cleanup transcription', 'cleanup file']);
        expect(waits).toHaveLength(2);
    });

    it('lets go of what the provider holds after the last try, and never tries again when Orbit refuses', async () => {
        const order: string[] = [];
        const sleep = async () => undefined;
        orbit.recordVoiceNote.mockImplementation(async (_id: string, event: TurnEvent) => {
            order.push(event.event);
            if (event.event === 'heard') throw new Error('orbit down');
        });
        orbit.addVoiceNoteCleanup.mockImplementation(async (job: { kind: string }) => void order.push(`cleanup ${job.kind}`));
        await turns({ sleep }).hear('bot-1', 'event-1', { bytes: new Uint8Array([1]) }, SENDER);
        expect(order).toEqual(['submitted', 'heard', 'heard', 'heard', 'cleanup transcription', 'cleanup file']);

        order.length = 0;
        orbit.recordVoiceNote.mockImplementation(async (_id: string, event: TurnEvent) => {
            order.push(event.event);
            if (event.event === 'heard') throw Object.assign(new Error('taken over'), { response: { status: 409 } });
        });
        await turns({ sleep }).hear('bot-1', 'event-2', { bytes: new Uint8Array([1]) }, SENDER);
        expect(order).toEqual(['submitted', 'heard', 'cleanup transcription', 'cleanup file']);
    });

    it('deletes at once, through the provider, what Orbit could not keep as a cleanup job', async () => {
        orbit.addVoiceNoteCleanup.mockImplementation(async (job: { kind: string }) => {
            if (job.kind === 'file') throw new Error('orbit down');
        });
        await turns().hear('bot-1', 'event-1', { bytes: new Uint8Array([1]) }, SENDER);
        expect(hearer.remove).toHaveBeenCalledTimes(1);
        expect(hearer.remove).toHaveBeenCalledWith(expect.objectContaining({ key: 'key-of-enc' }), 'file', 'f-1');
    });

    it('keeps what neither Orbit nor the provider took, and offers it to Orbit as a cleanup job again until Orbit takes it', async () => {
        orbit.addVoiceNoteCleanup.mockImplementation(async (job: { kind: string }) => {
            if (job.kind === 'file') throw new Error('orbit down');
        });
        hearer.remove.mockRejectedValue(new Error('provider down'));
        const t = turns();
        await t.hear('bot-1', 'event-1', { bytes: new Uint8Array([1]) }, SENDER);
        expect(hearer.remove).toHaveBeenCalledWith(expect.anything(), 'file', 'f-1');
        orbit.addVoiceNoteCleanup.mockClear();
        // Orbit is still down: the file waits, and nothing is dropped
        await t.cleanNow();
        expect(orbit.addVoiceNoteCleanup).toHaveBeenCalledWith(expect.objectContaining({ kind: 'file', objectId: 'f-1' }), expect.any(Number));
        orbit.addVoiceNoteCleanup.mockClear();
        // Orbit is back: it takes the job once, and it is not offered again
        orbit.addVoiceNoteCleanup.mockImplementation(async () => undefined);
        await t.cleanNow();
        expect(orbit.addVoiceNoteCleanup).toHaveBeenCalledTimes(1);
        orbit.addVoiceNoteCleanup.mockClear();
        await t.cleanNow();
        expect(orbit.addVoiceNoteCleanup).not.toHaveBeenCalled();
    });

    it('treats a delete that the provider answered with "gone" or success as confirmed, and keeps one it refused', async () => {
        orbit.addVoiceNoteCleanup.mockRejectedValue(new Error('orbit down'));
        for (const [status, kept] of [[204, false], [404, false], [500, true]] as const) {
            hearer.remove.mockResolvedValue(status);
            const t = turns();
            await t.hear('bot-1', `event-${status}`, { bytes: new Uint8Array([1]) }, SENDER);
            expect((t as unknown as { unconfirmed: Map<string, unknown> }).unconfirmed.size > 0).toBe(kept);
        }
    });

    it('measures only as many notes at once as the server takes, and says busy for one more instead of queueing it', async () => {
        const finish: Array<() => void> = [];
        measure.mockImplementation(
            () =>
                new Promise((resolve) => {
                    finish.push(() => resolve({ ok: true, seconds: 3.9, bytes: new Uint8Array([9]), filename: 'note.ogg' }));
                })
        );
        const t = turns({ measureAtOnce: 2 });
        const first = t.hear('bot-1', 'event-1', { bytes: new Uint8Array([1]) }, SENDER);
        const second = t.hear('bot-1', 'event-2', { bytes: new Uint8Array([2]) }, SENDER);
        await vi.waitFor(() => expect(measure).toHaveBeenCalledTimes(2));
        await expect(t.hear('bot-1', 'event-3', { bytes: new Uint8Array([3]) }, SENDER)).resolves.toEqual({ ok: false, reason: 'busy' });
        await expect(t.guestNote({ guestId: 'g', roomUrl: '/@/a/b/c', turnId: 'gt-1', bytes: new Uint8Array([4]), contentHash: 'h' })).resolves.toEqual({ kind: 'refused', why: 'busy' });
        expect(measure).toHaveBeenCalledTimes(2);
        finish.forEach((done) => done());
        await first;
        await second;
        // A place is free again once a note is measured
        measure.mockResolvedValue({ ok: true, seconds: 3.9, bytes: new Uint8Array([9]), filename: 'note.ogg' });
        await expect(t.hear('bot-1', 'event-3', { bytes: new Uint8Array([3]) }, SENDER)).resolves.toMatchObject({ ok: true });
    });

    it('is the same answer when asked again on this server, never heard twice', async () => {
        const t = turns();
        await t.hear('bot-1', 'event-1', { bytes: new Uint8Array([1]) }, SENDER);
        await t.hear('bot-1', 'event-1', { bytes: new Uint8Array([1]) }, SENDER);
        expect(hearer.hear).toHaveBeenCalledTimes(1);
        expect(orbit.reserveVoiceNote).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['the person\'s replies are used up', { ok: false, reason: 'reply-limit', allowance: { allowed: false, limit: 'universe-ai', resetsAt: 'soon', who: 'member' } }, { ok: false, reason: 'reply-limit' }],
        ['the person\'s note minutes are used up', { ok: false, reason: 'note-minutes', limit: 'person', resetsAt: 'tomorrow' }, { ok: false, reason: 'allowance' }],
        ['the bot\'s day is used up', { ok: false, reason: 'note-minutes', limit: 'bot', resetsAt: 'tomorrow' }, { ok: false, reason: 'allowance' }],
        ['too many notes are being heard', { ok: false, reason: 'busy' }, { ok: false, reason: 'busy' }],
        ['it is longer than the longest note', { ok: false, reason: 'too-long', longestSeconds: 60 }, { ok: false, reason: 'too-long' }],
        ['nothing can hear it', { ok: false, reason: 'no-hearing' }, { ok: false, reason: 'none' }],
    ])('is never sent to a provider when %s, and "Listening…" never shows', async (_name, answer, expected) => {
        orbit.reserveVoiceNote.mockResolvedValue(answer);
        const onStart = vi.fn();
        expect(await turns().hear('bot-1', 'event-1', { bytes: new Uint8Array([1]) }, SENDER, onStart)).toMatchObject(expected);
        expect(hearer.hear).not.toHaveBeenCalled();
        expect(orbit.leaseVoiceNote).not.toHaveBeenCalled();
        expect(onStart).not.toHaveBeenCalled();
    });

    it('is measured before anything is asked: too long or broken audio never reaches Orbit or a provider', async () => {
        measure.mockResolvedValueOnce({ ok: false, reason: 'too-long' });
        expect(await turns().hear('bot-1', 'e-1', { bytes: new Uint8Array([1]) }, SENDER)).toEqual({ ok: false, reason: 'too-long' });
        measure.mockResolvedValueOnce({ ok: false, reason: 'broken' });
        expect(await turns().hear('bot-1', 'e-2', { bytes: new Uint8Array([1]) }, SENDER)).toEqual({ ok: false, reason: 'failed' });
        expect(orbit.reserveVoiceNote).not.toHaveBeenCalled();
        expect(measure).toHaveBeenCalledWith(new Uint8Array([1]), 300);
    });

    it('takes the words another server already heard, through the answer stage, and gives the stage straight back', async () => {
        orbit.reserveVoiceNote.mockResolvedValue(reserved('heard'));
        orbit.leaseVoiceNote.mockResolvedValue({ granted: true, generation: 2, leaseUntil: 'later', transcript: 'heard before' });
        expect(await turns().hear('bot-1', 'e-1', { bytes: new Uint8Array([1]) }, SENDER)).toMatchObject({ ok: true, text: 'heard before' });
        expect(orbit.leaseVoiceNote).toHaveBeenCalledWith('turn-1', { stage: 'answer' }, expect.any(Number));
        expect(events).toEqual([{ event: 'answer-failed', generation: 2 }]);
        expect(hearer.hear).not.toHaveBeenCalled();
    });

    it('never keeps words it was too unsure of as heard: the hearing is closed, counted, and let go', async () => {
        const order: string[] = [];
        orbit.recordVoiceNote.mockImplementation(async (_id: string, event: TurnEvent) => void (events.push(event), order.push(event.event)));
        orbit.addVoiceNoteCleanup.mockImplementation(async (job: { kind: string }) => void order.push(`cleanup ${job.kind}`));
        hearer.hear.mockImplementationOnce(async (_settings, clip, hooks) => {
            expect((clip as { expect?: string[] }).expect).toEqual(['ar']);
            await hooks?.onSubmitted?.({ file: 'f-3', transcription: 't-3' });
            await hooks?.cleanup?.({ file: 'f-3', transcription: 't-3' });
            return { text: 'bore da', seconds: 3, uploadMs: 1, waitMs: 1, confidence: 0.2, tokens: 2, language: 'cy' };
        });
        const lines: string[] = [];
        const heard = await turns({ unclearBelow: 0.5, log: (line) => void lines.push(line) }).hear('bot-1', 'event-u', { bytes: new Uint8Array([1]), expect: ['ar'] }, SENDER);
        expect(lines).toEqual(['voice note: hearing unclear: median confidence 0.200, 2 tokens, cut-off 0.5']);
        expect(heard).toEqual({ ok: false, reason: 'unclear', language: 'cy' });
        expect(order).toEqual(['submitted', 'hearing-failed', 'cleanup transcription', 'cleanup file']);
        expect(events.at(-1)).toMatchObject({ event: 'hearing-failed', charged: 'yes' });
        expect(JSON.stringify(events)).not.toContain('bore da');
    });

    it('looks a lost hearing up by its provider ids instead of sending the note again', async () => {
        orbit.leaseVoiceNote.mockResolvedValue({ granted: true, generation: 2, leaseUntil: 'later', hearing: UNIVERSE_AI, reconcile: { transcription: 't-9' } });
        expect(await turns().hear('bot-1', 'e-1', { bytes: new Uint8Array([1]) }, SENDER)).toMatchObject({ ok: true, text: 'found again' });
        expect(hearer.reconcile).toHaveBeenCalledWith(expect.objectContaining({ key: 'key-of-enc' }), { transcription: 't-9' }, expect.anything());
        expect(hearer.hear).not.toHaveBeenCalled();
    });

    it('is not heard while another server holds it, nor when its key is gone at the lease', async () => {
        orbit.leaseVoiceNote.mockResolvedValueOnce({ granted: false, reason: 'held' });
        expect(await turns().hear('bot-1', 'e-1', { bytes: new Uint8Array([1]) }, SENDER)).toEqual({ ok: false, reason: 'busy' });
        orbit.leaseVoiceNote.mockResolvedValueOnce({ granted: false, reason: 'no-hearing' });
        expect(await turns().hear('bot-1', 'e-2', { bytes: new Uint8Array([1]) }, SENDER)).toEqual({ ok: false, reason: 'none' });
        expect(hearer.hear).not.toHaveBeenCalled();
    });

    it('says whether a failed hearing may have been charged: refused before the provider took it, after, or cut off by the clock', async () => {
        hearer.hear.mockRejectedValueOnce(new HearingError('no', 401));
        expect(await turns().hear('bot-1', 'e-1', { bytes: new Uint8Array([1]) }, SENDER)).toMatchObject({ ok: false, reason: 'rejected' });
        hearer.hear.mockImplementationOnce(async (_s, _c, hooks) => {
            await hooks?.onSubmitted?.({ transcription: 't-2' });
            throw new HearingError('could not read', 422);
        });
        expect(await turns().hear('bot-1', 'e-2', { bytes: new Uint8Array([1]) }, SENDER)).toMatchObject({ ok: false, reason: 'failed' });
        hearer.hear.mockRejectedValueOnce(new HearingError('slow', 504));
        await turns().hear('bot-1', 'e-3', { bytes: new Uint8Array([1]) }, SENDER);
        // Taken by the provider and then lost: it may have been charged, and nothing says that it was
        hearer.hear.mockImplementationOnce(async (_s, _c, hooks) => {
            await hooks?.onSubmitted?.({ transcription: 't-4' });
            throw new Error('connection reset');
        });
        await expect(turns().hear('bot-1', 'e-4', { bytes: new Uint8Array([1]) }, SENDER)).resolves.toMatchObject({ ok: false });
        expect(events.filter((event) => event.event === 'hearing-failed')).toEqual([
            { event: 'hearing-failed', generation: 1, charged: 'no' },
            { event: 'hearing-failed', generation: 1, charged: 'unknown' },
            { event: 'hearing-failed', generation: 1, charged: 'unknown' },
            { event: 'hearing-failed', generation: 1, charged: 'unknown' },
        ]);
    });

    it('reports how a maker\'s own key did, and never Universe AI\'s', async () => {
        orbit.leaseVoiceNote.mockResolvedValue({ granted: true, generation: 1, leaseUntil: 'later', hearing: OWNER });
        await turns().hear('bot-1', 'e-1', { bytes: new Uint8Array([1]) }, SENDER);
        expect(report).toHaveBeenCalledWith('bot-1', 'key-1', { ok: true });
        report.mockClear();
        orbit.leaseVoiceNote.mockResolvedValue({ granted: true, generation: 1, leaseUntil: 'later', hearing: UNIVERSE_AI });
        await turns().hear('bot-1', 'e-2', { bytes: new Uint8Array([1]) }, SENDER);
        expect(report).not.toHaveBeenCalled();
    });

    it('keeps a long turn id the same, in what Orbit takes', () => {
        const long = `space|${'x'.repeat(300)}`;
        expect(clientTurnIdOf(long)).toBe(clientTurnIdOf(long));
        expect(clientTurnIdOf(long).length).toBeLessThanOrEqual(255);
        expect(clientTurnIdOf('event-1')).toBe('event-1');
    });
});

describe('a turn spoken on a linked device that is over', () => {
    const spoken = (stillOn: () => Promise<boolean>) =>
        turns().spokenNote({ botId: 'bot-1', userId: 'uuid-sara', turnId: 'dev:d:s:t', deviceId: 'd', bytes: new Uint8Array([1, 2, 3]), contentHash: 'h', source: 'own-key', stillOn });

    it('holds nothing when it ended while the sound was measured', async () => {
        expect(await spoken(async () => false)).toEqual({ kind: 'refused', why: 'failed' });
        expect(orbit.reserveVoiceNote).not.toHaveBeenCalled();
        expect(hearer.hear).not.toHaveBeenCalled();
    });

    it('pays for no hearing when it ended while the turn was reserved, and says nothing was charged', async () => {
        const stillOn = vi.fn(async () => false).mockResolvedValueOnce(true);
        expect(await spoken(stillOn)).toEqual({ kind: 'refused', why: 'failed' });
        expect(orbit.reserveVoiceNote).toHaveBeenCalledWith(expect.objectContaining({ source: 'own-key' }), expect.anything());
        expect(hearer.hear).not.toHaveBeenCalled();
        expect(events).toEqual([{ event: 'hearing-failed', generation: 1, charged: 'no' }]);
    });

    it('goes on telling Orbit that nothing was heard until it takes it', async () => {
        orbit.recordVoiceNote.mockRejectedValueOnce(new Error('away'));
        const stillOn = vi.fn(async () => false).mockResolvedValueOnce(true);
        await turns({ sleep: async () => undefined }).spokenNote({ botId: 'bot-1', userId: 'uuid-sara', turnId: 'dev:d:s:t', deviceId: 'd', bytes: new Uint8Array([1]), contentHash: 'h', source: 'own-key', stillOn });
        expect(orbit.recordVoiceNote).toHaveBeenCalledTimes(2);
        expect(events).toEqual([{ event: 'hearing-failed', generation: 1, charged: 'no' }]);
    });

    it('has what a lost hearing left at the provider deleted all the same', async () => {
        orbit.leaseVoiceNote.mockResolvedValue({ granted: true, generation: 2, leaseUntil: 'later', hearing: UNIVERSE_AI, reconcile: { file: 'f-9', transcription: 't-9' } });
        const stillOn = vi.fn(async () => false).mockResolvedValueOnce(true);
        expect(await spoken(stillOn)).toEqual({ kind: 'refused', why: 'failed' });
        expect(hearer.reconcile).not.toHaveBeenCalled();
        expect(orbit.addVoiceNoteCleanup.mock.calls.map((call) => (call[0] as { objectId: string }).objectId).sort()).toEqual(['f-9', 't-9']);
        expect(events).toEqual([{ event: 'hearing-failed', generation: 2, charged: 'unknown' }]);
    });

    it('leaves a lost hearing where it can still be read while Orbit cannot be told it is over', async () => {
        orbit.leaseVoiceNote.mockResolvedValue({ granted: true, generation: 2, leaseUntil: 'later', hearing: UNIVERSE_AI, reconcile: { file: 'f-9', transcription: 't-9' } });
        orbit.recordVoiceNote.mockRejectedValue(new Error('away'));
        const stillOn = vi.fn(async () => false).mockResolvedValueOnce(true);
        await turns({ sleep: async () => undefined }).spokenNote({ botId: 'bot-1', userId: 'uuid-sara', turnId: 'dev:d:s:t', deviceId: 'd', bytes: new Uint8Array([1]), contentHash: 'h', source: 'own-key', stillOn });
        expect(orbit.addVoiceNoteCleanup).not.toHaveBeenCalled();
        expect(hearer.remove).not.toHaveBeenCalled();
    });

    it('counts nothing when it ended while the sound was on its way to the provider', async () => {
        hearer.hear.mockImplementation(async (_settings, _clip, hooks) => {
            const on = await hooks.stillOn();
            await hooks.cleanup?.({ file: 'f-1' });
            if (!on) throw new HearingError('called off');
            return { text: 'never', seconds: 1, uploadMs: 1, waitMs: 1 };
        });
        const stillOn = vi.fn(async () => false).mockResolvedValueOnce(true).mockResolvedValueOnce(true);
        expect(await spoken(stillOn)).toEqual({ kind: 'refused', why: 'failed' });
        expect(events).toEqual([{ event: 'hearing-failed', generation: 1, charged: 'no' }]);
        expect(orbit.addVoiceNoteCleanup).toHaveBeenCalledTimes(1);
        expect(report).not.toHaveBeenCalled();
    });
});

describe('whether a bot hears, for the mic', () => {
    it('follows Orbit\'s hearing answer, whatever the bot\'s Voice switch says, kept for a minute', async () => {
        const t = turns();
        expect(await t.canHear('bot-1')).toBe(true);
        expect(await t.canHear('bot-1')).toBe(true);
        expect(orbit.noteHearing).toHaveBeenCalledTimes(1);
        orbit.noteHearing.mockResolvedValue({ ...UNIVERSE_AI, route: 'none', provider: null });
        expect(await turns().canHear('bot-2')).toBe(false);
        orbit.noteHearing.mockRejectedValue(new Error('down'));
        expect(await turns().canHear('bot-3')).toBe(false);
    });
});

describe('what the provider still holds', () => {
    it('is deleted until the provider confirms, and Orbit is told each answer', async () => {
        orbit.claimVoiceNoteCleanups.mockResolvedValue([
            { id: 'c-1', kind: 'transcription', objectId: 't-1', lease: '2026-11-13T20:00:00.000Z', provider: UNIVERSE_AI.provider },
            { id: 'c-2', kind: 'file', objectId: 'f-1', lease: '2026-11-13T20:00:01.000Z', provider: UNIVERSE_AI.provider },
        ]);
        hearer.remove.mockResolvedValueOnce(409).mockRejectedValueOnce(new Error('network'));
        expect(await turns().cleanNow()).toBe(2);
        expect(hearer.remove).toHaveBeenCalledWith({ key: 'key-of-enc' }, 'transcription', 't-1');
        expect(orbit.settleVoiceNoteCleanup).toHaveBeenCalledWith('c-1', { status: 409, lease: '2026-11-13T20:00:00.000Z' }, expect.any(Number));
        expect(orbit.settleVoiceNoteCleanup).toHaveBeenCalledWith('c-2', { failed: true, lease: '2026-11-13T20:00:01.000Z' }, expect.any(Number));
    });

    it('is left alone by an Orbit from before, which has no cleanup jobs', async () => {
        orbit.voiceNoteCapabilities.mockResolvedValue(null);
        expect(await turns().cleanNow()).toBe(0);
        expect(orbit.claimVoiceNoteCleanups).not.toHaveBeenCalled();
    });
});

describe("a guest's note to the Brick for guests", () => {
    const NOTE = { guestId: 'guest-1', roomUrl: 'https://play.test/@/u/w/lobby', turnId: 'turn-g', bytes: new Uint8Array([1, 2]), contentHash: 'hash-1' };
    const answerLease = (): Lease => ({ granted: true, generation: 2, leaseUntil: 'later', transcript: 'where is the coffee' });

    it('is reserved on the guest Brick, heard once, and its answer stage is held for the model', async () => {
        orbit.leaseVoiceNote.mockImplementation(async (_id: string, input: { stage: string }) => (input.stage === 'answer' ? answerLease() : { granted: true, generation: 1, leaseUntil: 'later', hearing: UNIVERSE_AI }));
        const t = turns();
        const heard = await t.guestNote(NOTE);
        expect(heard).toEqual({ kind: 'heard', turnId: 'turn-1', generation: 2, transcript: 'where is the coffee' });
        expect(orbit.reserveVoiceNote).toHaveBeenCalledWith(
            { scope: 'guest-brick', roomUrl: NOTE.roomUrl, userId: 'guest-1', isGuest: true, clientTurnId: 'turn-g', contentHash: 'hash-1', seconds: 4, adapters: ['soniox'] },
            expect.any(Number)
        );
        expect(hearer.hear).toHaveBeenCalledTimes(1);
        await t.answered('turn-1', 2, 'Second row.');
        await t.delivered('turn-1');
        expect(events.slice(-2)).toEqual([{ event: 'answered', generation: 2, answer: 'Second row.' }, { event: 'delivered' }]);
    });

    it('gives back a kept answer without hearing or running anything again', async () => {
        orbit.reserveVoiceNote.mockResolvedValueOnce({ ...reserved('answered'), answer: { transcript: 'where is the coffee', answer: 'Second row.' } });
        expect(await turns().guestNote(NOTE)).toEqual({ kind: 'answered', turnId: 'turn-1', transcript: 'where is the coffee', answer: 'Second row.' });
        expect(hearer.hear).not.toHaveBeenCalled();
        expect(orbit.leaseVoiceNote).not.toHaveBeenCalled();
    });

    it('answers words heard before (an answer that failed) without hearing the note again', async () => {
        orbit.reserveVoiceNote.mockResolvedValueOnce(reserved('heard'));
        orbit.leaseVoiceNote.mockResolvedValueOnce(answerLease());
        expect(await turns().guestNote(NOTE)).toMatchObject({ kind: 'heard', transcript: 'where is the coffee' });
        expect(hearer.hear).not.toHaveBeenCalled();
    });

    it('says when the note is too long, the answer is gone, or a try may have finished elsewhere, and never runs those again', async () => {
        measure.mockResolvedValueOnce({ ok: false, reason: 'too-long' });
        expect(await turns().guestNote(NOTE)).toEqual({ kind: 'refused', why: 'too-long' });
        orbit.reserveVoiceNote.mockResolvedValueOnce({ ok: false, reason: 'too-long', longestSeconds: 120 });
        expect(await turns().guestNote(NOTE)).toEqual({ kind: 'refused', why: 'too-long', longestSeconds: 120 });
        orbit.reserveVoiceNote.mockResolvedValueOnce({ ok: false, reason: 'expired' });
        expect(await turns().guestNote(NOTE)).toEqual({ kind: 'expired' });
        orbit.reserveVoiceNote.mockResolvedValueOnce(reserved('uncertain'));
        expect(await turns().guestNote(NOTE)).toEqual({ kind: 'uncertain' });
        orbit.reserveVoiceNote.mockResolvedValueOnce(reserved('answering'));
        expect(await turns().guestNote(NOTE)).toEqual({ kind: 'refused', why: 'busy' });
        orbit.reserveVoiceNote.mockResolvedValueOnce({ ok: false, reason: 'note-minutes', limit: 'person', resetsAt: 'tomorrow' });
        expect(await turns().guestNote(NOTE)).toEqual({ kind: 'refused', why: 'failed' });
        expect(hearer.hear).not.toHaveBeenCalled();
    });

    it('says a note heard too poorly to act on was unclear, not just failed', async () => {
        hearer.hear.mockResolvedValueOnce({ text: 'bore da', seconds: 3, uploadMs: 1, waitMs: 1, confidence: 0.2, tokens: 2, language: 'cy' } as never);
        expect(await turns({ unclearBelow: 0.5, log: () => {} }).guestNote(NOTE)).toEqual({ kind: 'refused', why: 'unclear' });
    });

    it('hears nothing with an Orbit that does not have every part, and the mic shows only when Universe AI hears', async () => {
        orbit.voiceNoteCapabilities.mockResolvedValue(null);
        expect(await turns().guestNote(NOTE)).toEqual({ kind: 'refused', why: 'failed' });
        expect(await turns().canHearGuest()).toBe(false);
        expect(orbit.reserveVoiceNote).not.toHaveBeenCalled();
        orbit.voiceNoteCapabilities.mockResolvedValue(CAPS);
        expect(await turns().canHearGuest()).toBe(true);
        orbit.guestBrickHearing.mockResolvedValue({ ...UNIVERSE_AI, route: 'none', provider: null, payer: null });
        expect(await turns().canHearGuest()).toBe(false);
    });
});
