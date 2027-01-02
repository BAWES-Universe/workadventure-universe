/**
 * Whether the worker heard a voice in a spoken line or a held clip is carried with that turn, for a later step to read.
 * The line is taken as before whatever it says: only a spoken yes to a question asked out loud depends on it (SpokenAsk).
 */
import { describe, expect, it, vi } from 'vitest';
import type { PrivateEventPusherToFront } from '@workadventure/messages';
import { hearAtWorker, type HeldAnswer } from '../voice/HeldTalk';
import { VoiceCalls, type GameSide, type LinkHandlers } from '../voice/VoiceCalls';
import type { FromWorker, ToWorker, VoiceDraft } from '../voice/protocol';
import type { VoiceSettings } from '../voice/VoiceSettings';

const SPACE = 'proximity-1';
const BOT = 'room_9';
const person = { spaceUserId: 'room_7', uuid: 'uuid-7', tags: [], name: 'p' };

const from = (event: object) => ({ spaceName: SPACE, receiverUserId: BOT, sender: person, spaceEvent: { event } } as unknown as PrivateEventPusherToFront);

function setup(settings?: VoiceSettings) {
    const sent: ToWorker[] = [];
    const drafts: VoiceDraft[] = [];
    let handlers!: LinkHandlers;
    const game: GameSide = {
        botSpaceUserId: () => BOT,
        sendSignal: vi.fn(),
        sendDisconnect: vi.fn(),
        sendStart: vi.fn(),
        sendDraft: (_space, _to, draft) => drafts.push(draft),
        sendStatus: vi.fn(),
    };
    const calls = new VoiceCalls('bot-1', game, (h) => ((handlers = h), { isUp: () => true, send: (m) => (sent.push(m), true), close: vi.fn() }), undefined, settings);
    calls.spaceUserJoined(SPACE, person as never);
    return { calls, sent, drafts, fromWorker: (m: object) => handlers.onMessage(m as FromWorker) };
}

describe('a line said in a call', () => {
    function talking() {
        const t = setup();
        t.calls.handlePrivateEvent(from({ $case: 'webRtcStartMessage', webRtcStartMessage: { userId: 'room_7', initiator: false } }));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        const turn = (turnId: string, extra: object = {}) => t.fromWorker({ type: 'user.turn', sessionId, participantId: 'room_7', epoch: 1, turnId, outcome: 'final', text: 'yes', audioMs: 500, ...extra });
        return { ...t, turn };
    }

    it.each(['heard', 'none', 'unknown'] as const)('carries `%s` with the turn, and is taken as before', (speech) => {
        const t = talking();
        t.turn('1-1', { speech });
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'yes')).toBe('new');
        expect(t.calls.speech.of('room_7', '1-1')).toBe(speech);
    });

    it('dates the start of a line from when the voice began, not from when the worker told of it', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(50_000);
            const t = talking();
            const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
            // Announced 1.2 s after the person began, as a quiet "yes" said over the question is
            t.fromWorker({ type: 'user.speech_started', sessionId, participantId: 'room_7', epoch: 1, turnId: '1-1', startedMsAgo: 1200 });
            expect(t.calls.startedAt(SPACE, 'room_7', '1-1')).toBe(48_800);
            // A stretch that was never announced on its own is dated by its end
            vi.setSystemTime(60_000);
            t.turn('1-2', { startedMsAgo: 2500 });
            expect(t.calls.startedAt(SPACE, 'room_7', '1-2')).toBe(57_500);
        } finally {
            vi.useRealTimers();
        }
    });

    it('knows no start from a worker that does not send one, so no spoken yes counts from its lines', () => {
        const t = talking();
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        t.fromWorker({ type: 'user.speech_started', sessionId, participantId: 'room_7', epoch: 1, turnId: '1-1' });
        t.turn('1-1');
        t.turn('1-2', { startedMsAgo: -5 });
        expect(t.calls.startedAt(SPACE, 'room_7', '1-1')).toBeUndefined();
        expect(t.calls.startedAt(SPACE, 'room_7', '1-2')).toBeUndefined();
    });

    it('tells the bot of words that come through only in part: while still speaking, and a turn that was lost', () => {
        const t = talking();
        const half = vi.fn();
        t.calls.onHalfHeard = half;
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        t.fromWorker({ type: 'user.partial', sessionId, participantId: 'room_7', epoch: 1, turnId: '1-1', text: 'no' });
        t.turn('1-1', { outcome: 'lost', reason: 'provider', text: 'no wait' });
        t.turn('1-2', { text: 'yes' });
        expect(half.mock.calls).toEqual([
            [SPACE, 'room_7', 'no'],
            [SPACE, 'room_7', 'no wait'],
        ]);
    });

    it('is `unknown` from an older worker that sends no field, or for anything else in it', () => {
        const t = talking();
        t.turn('1-1');
        t.turn('1-2', { speech: 'yes' });
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'yes')).toBe('new');
        expect(t.calls.speech.of('room_7', '1-1')).toBe('unknown');
        expect(t.calls.speech.of('room_7', '1-2')).toBe('unknown');
        expect(t.calls.speech.of('room_7', 'never')).toBe('unknown');
    });

    it('knows whether the worker says what it heard at all, which an older one never does', () => {
        const t = talking();
        t.turn('1-1');
        expect(t.calls.speech.heard('room_7', '1-1')).toEqual({ speech: 'unknown', speechReported: false });
        t.turn('1-2', { speech: 'unknown' });
        expect(t.calls.speech.heard('room_7', '1-2')).toEqual({ speech: 'unknown', speechReported: true });
        t.turn('1-3', { speech: 'heard' });
        expect(t.calls.speech.heard('room_7', '1-3')).toEqual({ speech: 'heard', speechReported: true });
        // Put back to an older worker: as before again
        t.turn('1-4');
        expect(t.calls.speech.heard('room_7', '1-4')).toEqual({ speech: 'unknown', speechReported: false });
    });

    it('is kept for that person and turn alone', () => {
        const t = talking();
        t.turn('1-1', { speech: 'heard' });
        expect(t.calls.speech.of('room_8', '1-1')).toBe('unknown');
        expect(t.calls.speech.of('room_7', '1-2')).toBe('unknown');
    });
});

describe('a held clip', () => {
    const settings = {
        active: vi.fn(async () => ({ speaks: true, signature: 's', providers: { recognition: { providerId: 'ears', owner: false }, speech: { providerId: 'voice', owner: false } }, profile: {} })),
        sessionSettings: vi.fn(async () => ({ recognition: { adapter: 'a', model: 'm' }, speech: { adapter: 'x', model: 't', voiceId: 'v' }, expression: 'natural' })),
        report: vi.fn(),
    } as unknown as VoiceSettings;

    it.each([
        ['heard', 'heard'],
        ['none', 'none'],
        [undefined, 'unknown'],
    ] as const)('carries what the worker said (%s) with its turn', async (speech, expected) => {
        const t = setup(settings);
        t.calls.hearClip = vi.fn(async (): Promise<HeldAnswer> => ({ ok: true, text: 'yes', ...(speech ? { speech } : {}) }));
        t.calls.handlePrivateEvent(from({ $case: 'voiceHeld', voiceHeld: { audio: new Uint8Array(16_000).fill(1) } }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(t.drafts).toEqual([expect.objectContaining({ state: 'final', text: 'yes' })]);
        expect(t.calls.speech.of('room_7', t.drafts[0].turnId)).toBe(expected);
    });

    const hold = async (t: ReturnType<typeof setup>) => {
        t.calls.handlePrivateEvent(from({ $case: 'voiceHeld', voiceHeld: { audio: new Uint8Array(16_000).fill(1), startAgeMs: 1_100 } }));
        await new Promise((resolve) => setTimeout(resolve, 10));
    };

    it.each([
        ['none', { speech: 'none', speechReported: true }],
        [undefined, { speech: 'unknown', speechReported: false }],
    ] as const)('hands the bot what the worker said (%s) with the held turn', async (speech, expected) => {
        const t = setup(settings);
        const taken = vi.fn();
        t.calls.onHeldTurn = taken;
        t.calls.hearClip = vi.fn(async (): Promise<HeldAnswer> => ({ ok: true, text: 'yes', ...(speech ? { speech } : {}) }));
        await hold(t);
        expect(taken).toHaveBeenCalledWith(SPACE, 'room_7', 'yes', { startedAt: expect.any(Number), latestAt: expect.any(Number), ...expected });
    });

    it('does not take words whose hearing failed for an older worker’s, once the worker has said what it heard', async () => {
        const t = setup(settings);
        const taken = vi.fn();
        t.calls.onHeldTurn = taken;
        t.calls.hearClip = vi.fn<() => Promise<HeldAnswer>>().mockResolvedValueOnce({ ok: true, text: 'hello', speech: 'heard' }).mockResolvedValue({ ok: false, text: 'yes', provider: true });
        await hold(t);
        await hold(t);
        const lost = t.drafts.find((draft) => draft.state === 'lost')!;
        t.calls.handlePrivateEvent(from({ $case: 'voiceHeld', voiceHeld: { turnId: lost.turnId, audio: new Uint8Array() } }));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(taken).toHaveBeenLastCalledWith(SPACE, 'room_7', 'yes', expect.objectContaining({ speech: 'unknown', speechReported: true }));
    });

    it.each([
        [{ text: 'yes', speech: 'none' }, { ok: true, text: 'yes', speech: 'none' }],
        [{ text: 'yes' }, { ok: true, text: 'yes' }],
        [{ text: 'yes', speech: 'loud' }, { ok: true, text: 'yes' }],
    ])('reads the field of the worker\'s answer %j', async (body, answer) => {
        const fetcher = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
        expect(await hearAtWorker('http://worker/hear', undefined, { recognition: { adapter: 'a', model: 'm' }, audio: new Uint8Array(16) }, fetcher as never)).toEqual(answer);
    });
});
