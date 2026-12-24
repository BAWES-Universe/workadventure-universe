/**
 * Whether the worker heard a voice in a spoken line or a held clip is carried with that turn, for a later step to read.
 * Nothing decides on it: the line is taken as before whatever it says.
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

    it('is `unknown` from an older worker that sends no field, or for anything else in it', () => {
        const t = talking();
        t.turn('1-1');
        t.turn('1-2', { speech: 'yes' });
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'yes')).toBe('new');
        expect(t.calls.speech.of('room_7', '1-1')).toBe('unknown');
        expect(t.calls.speech.of('room_7', '1-2')).toBe('unknown');
        expect(t.calls.speech.of('room_7', 'never')).toBe('unknown');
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

    it.each([
        [{ text: 'yes', speech: 'none' }, { ok: true, text: 'yes', speech: 'none' }],
        [{ text: 'yes' }, { ok: true, text: 'yes' }],
        [{ text: 'yes', speech: 'loud' }, { ok: true, text: 'yes' }],
    ])('reads the field of the worker\'s answer %j', async (body, answer) => {
        const fetcher = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
        expect(await hearAtWorker('http://worker/hear', undefined, { recognition: { adapter: 'a', model: 'm' }, audio: new Uint8Array(16) }, fetcher as never)).toEqual(answer);
    });
});
