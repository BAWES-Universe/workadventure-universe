/**
 * The relay between the game and the voice worker: who may open an audio connection with a voice bot, how late
 * messages are told apart from current ones, and what happens when the worker is not there.
 */
import { describe, expect, it, vi } from 'vitest';
import type { PrivateEventPusherToFront } from '@workadventure/messages';
import { RECONNECT_DELAYS_MS, REVIEW_TTL_MS, VoiceCalls, parseSignal, type GameSide, type LinkHandlers } from '../voice/VoiceCalls';
import type { FromWorker, ToWorker, VoiceDraft, VoiceStatus } from '../voice/protocol';
import type { VoiceLink } from '../voice/VoiceLink';
import { BotAttention } from '../client/BotAttention';
import { BotVoiceSettings, type VoiceActiveAnswer, type VoiceOrbit } from '../voice/VoiceSettings';

const SPACE = 'proximity-1';
const BOT = 'room_9';
const OFFER = JSON.stringify({ type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\n' });
const CANDIDATE = JSON.stringify({ type: 'candidate', candidate: { candidate: 'candidate:1 1 udp 1 10.0.0.1 5000 typ host', sdpMLineIndex: 0, sdpMid: '0' } });

function setup(options: { up?: boolean } = {}) {
    const sent: ToWorker[] = [];
    const game = { signals: [] as [string, string][], disconnects: [] as string[], starts: [] as string[], drafts: [] as [string, VoiceDraft][], statuses: [] as [string, VoiceStatus][] };
    let up = options.up ?? true;
    let handlers!: LinkHandlers;
    const link: VoiceLink = {
        isUp: () => up,
        send: (message) => {
            if (!up) return false;
            sent.push(message);
            return true;
        },
        close: vi.fn(),
    };
    const gameSide: GameSide = {
        botSpaceUserId: (space) => (space === SPACE ? BOT : undefined),
        sendSignal: (_space, to, signal) => game.signals.push([to, signal]),
        sendDisconnect: (_space, to) => game.disconnects.push(to),
        sendStart: (_space, to) => game.starts.push(to),
        sendDraft: (_space, to, draft) => game.drafts.push([to, draft]),
        sendStatus: (_space, to, status) => game.statuses.push([to, status]),
    };
    const calls = new VoiceCalls('bot-1', gameSide, (h) => ((handlers = h), link));
    calls.canPostSpeech = () => true;
    calls.checkAddressed = () => ({ outcome: 'send', reason: 'addressed' });
    calls.sideTalkCheck = () => true;
    const livekit = (kind: 'invite' | 'leave', extra: { sender?: string; receiver?: string; token?: string; serverUrl?: string; space?: string } = {}): PrivateEventPusherToFront => {
        const inner =
            kind === 'invite'
                ? { $case: 'livekitInvitationMessage', livekitInvitationMessage: { token: extra.token ?? 'jwt', serverUrl: extra.serverUrl ?? 'wss://livekit.example' } }
                : { $case: 'livekitDisconnectMessage', livekitDisconnectMessage: {} };
        return {
            spaceName: extra.space ?? SPACE,
            receiverUserId: extra.receiver ?? BOT,
            sender: { spaceUserId: extra.sender ?? BOT, uuid: 'bot-1', tags: ['bot'], name: 'bot' },
            spaceEvent: { event: inner },
        } as unknown as PrivateEventPusherToFront;
    };
    const mode = (mode: string, sender = 'room_7', extra: { languages?: string[]; sender?: object; receiver?: string; space?: string } = {}): PrivateEventPusherToFront =>
        ({
            spaceName: extra.space ?? SPACE,
            receiverUserId: extra.receiver ?? BOT,
            sender: { spaceUserId: sender, uuid: `uuid-${sender}`, tags: [], name: 'p', ...extra.sender },
            spaceEvent: { event: { $case: 'voiceModeChoice', voiceModeChoice: { mode, languages: extra.languages } } },
        } as unknown as PrivateEventPusherToFront);
    const person = (id: string, extra: object = {}) => ({ spaceUserId: id, uuid: `uuid-${id}`, tags: [], name: id, ...extra } as never);
    const event = (kind: 'start' | 'signal' | 'disconnect', sender = 'room_7', extra: { signal?: string; sender?: object; receiver?: string; space?: string; startUserId?: string } = {}): PrivateEventPusherToFront => {
        const inner =
            kind === 'start'
                ? { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: extra.startUserId ?? sender, initiator: false } }
                : kind === 'signal'
                ? { $case: 'webRtcSignal', webRtcSignal: { signal: extra.signal ?? OFFER } }
                : { $case: 'webRtcDisconnectMessage', webRtcDisconnectMessage: { userId: sender } };
        return {
            spaceName: extra.space ?? SPACE,
            receiverUserId: extra.receiver ?? BOT,
            sender: { spaceUserId: sender, uuid: `uuid-${sender}`, tags: [], name: 'p', ...extra.sender },
            spaceEvent: { event: inner },
        } as unknown as PrivateEventPusherToFront;
    };
    return {
        calls, sent, game, event, livekit, person, mode,
        fromWorker: (m: object) => handlers.onMessage(m as FromWorker),
        workerDown: () => { up = false; handlers.onDown(); },
        workerUp: () => { up = true; handlers.onUp(); },
        setUp: (v: boolean) => { up = v; },
    };
}

const lanes = (sent: ToWorker[]) => sent.filter((m) => m.type === 'lane.open') as Extract<ToWorker, { type: 'lane.open' }>[];

describe('recognition language hints', () => {
    it('learns both languages in a mixed typed line without adding an assumed pair to other speakers', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), t.person('room_8')]);
        t.calls.typedLineFor(SPACE, 'room_7')!('مرحبا hello there');
        t.calls.typedLineFor(SPACE, 'room_8')!('مرحبا');
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        t.calls.handlePrivateEvent(t.event('start', 'room_8'));
        expect(lanes(t.sent).map((lane) => lane.languages)).toEqual([['ar', 'en'], ['ar']]);
    });

    it('drops hints and late typed inferences when the roster replaces a speaker', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7')]);
        const learn = t.calls.typedLineFor(SPACE, 'room_7')!;
        learn('Bonjour merci');
        t.calls.handlePrivateEvent(t.event('start'));
        expect(lanes(t.sent)[0].languages).toEqual(['fr']);
        t.calls.spaceUsers(SPACE, [t.person('room_7', { uuid: 'new' })]);
        learn('Bitte danke');
        expect(lanes(t.sent).at(-1)).not.toHaveProperty('languages');
        expect(t.sent.filter((m) => m.type === 'recognition.languages')).toEqual([]);
        t.calls.handlePrivateEvent(t.mode('talk', 'room_7', { languages: ['it'] }));
        expect(t.sent.filter((m) => m.type === 'recognition.languages')).toEqual([]);
    });

    it('sends only this person’s game, browser and typed languages on both paths, and forgets them on departure', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), t.person('room_8')]);
        t.calls.handlePrivateEvent(t.mode('talk', 'room_7', { languages: ['ar-SA', 'AR', 'en_US', '???'] }));
        t.calls.typedLineFor(SPACE, 'room_7')!('Bonjour merci');
        t.calls.typedLineFor(SPACE, 'room_8')!('Bitte danke');
        t.calls.typedLineFor(SPACE, 'room_8')!('12345');
        t.calls.typedLineFor(SPACE, 'room_8')!('https://example.org/hello');
        t.calls.typedLineFor(SPACE, 'room_8')!('Zorb');
        t.calls.handlePrivateEvent(t.event('start'));
        expect(lanes(t.sent)[0].languages).toEqual(['ar', 'en', 'fr']);
        t.calls.typedLineFor(SPACE, 'room_7')!('Gracias por favor');
        expect(t.sent.at(-1)).toMatchObject({ type: 'recognition.languages', participantId: 'room_7', epoch: 1, languages: ['ar', 'en', 'es', 'fr'] });
        t.calls.handlePrivateEvent(t.livekit('invite'));
        const roster = () => t.sent.filter((m) => m.type === 'room.people').at(-1);
        expect(roster()).toMatchObject({ people: [
            { participantId: 'room_7', languages: ['ar', 'en', 'es', 'fr'] },
            { participantId: 'room_8', languages: ['de'] },
        ] });
        expect(JSON.stringify(t.sent)).not.toContain('Bonjour');
        t.calls.spaceUserLeft(SPACE, 'room_7');
        t.calls.spaceUserJoined(SPACE, t.person('room_7'));
        expect(roster()?.people.find((person) => person.participantId === 'room_7')).not.toHaveProperty('languages');
    });
});

describe('VoiceCalls: who may open a connection', () => {
    it('opens a bubble and a connection for a person who starts one', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start'));
        expect(t.sent[0]).toMatchObject({ type: 'session.open', botId: 'bot-1', bubbleId: SPACE });
        expect(t.sent[1]).toMatchObject({ type: 'lane.open', participantId: 'room_7', epoch: 1, mode: 'talk' });
        expect(t.calls.hasCall(SPACE, 'room_7')).toBe(true);
    });

    it('never opens one for a bot, whatever its tag or uuid says', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start', 'room_3', { sender: { tags: ['bot'] } }));
        t.calls.handlePrivateEvent(t.event('start', 'room_4', { sender: { uuid: 'bot-abc' } }));
        t.calls.handlePrivateEvent(t.event('start', 'room_5', { sender: { tags: ['bot', 'voice-bot'], uuid: 'bot-xyz' } }));
        expect(t.sent).toEqual([]);
        expect(t.calls.stats.rejectedFromGame).toBe(3);
    });

    it('ignores events addressed to someone else, from the bot itself, or in a space the bot is not in', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start', 'room_7', { receiver: 'room_8' }));
        t.calls.handlePrivateEvent(t.event('start', BOT));
        t.calls.handlePrivateEvent(t.event('start', 'room_7', { space: 'somewhere-else' }));
        expect(t.sent).toEqual([]);
    });

    it('ignores a start whose user is not the person it came from', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start', 'room_7', { startUserId: 'room_8' }));
        expect(t.sent).toEqual([]);
    });

    it('ignores screen-sharing signals and events with no content', () => {
        const t = setup();
        t.calls.handlePrivateEvent({ ...t.event('start'), spaceEvent: { event: { $case: 'webRtcScreenSharingSignal', webRtcScreenSharingSignal: { signal: OFFER } } } } as never);
        t.calls.handlePrivateEvent({ ...t.event('start'), spaceEvent: undefined } as never);
        expect(t.sent).toEqual([]);
    });
});

describe('VoiceCalls: signals and epochs', () => {
    it('passes a person\'s offer and candidates to the worker with the epoch of their connection', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start'));
        t.calls.handlePrivateEvent(t.event('signal', 'room_7', { signal: OFFER }));
        t.calls.handlePrivateEvent(t.event('signal', 'room_7', { signal: CANDIDATE }));
        const signals = t.sent.filter((m) => m.type === 'lane.signal') as Extract<ToWorker, { type: 'lane.signal' }>[];
        expect(signals.map((s) => [s.signal.type, s.epoch])).toEqual([['offer', 1], ['candidate', 1]]);
    });

    it('rejects a signal that comes before any start, or after the connection ended', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('signal'));
        expect(t.sent).toEqual([]);
        t.calls.handlePrivateEvent(t.event('start'));
        t.calls.handlePrivateEvent(t.event('disconnect'));
        const before = t.sent.length;
        t.calls.handlePrivateEvent(t.event('signal'));
        expect(t.sent.length).toBe(before);
        expect(t.calls.stats.rejectedFromGame).toBe(2);
    });

    it('numbers a new connection with the same person higher, and uses it from then on', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start'));
        t.calls.handlePrivateEvent(t.event('start'));
        expect(lanes(t.sent).map((l) => l.epoch)).toEqual([1, 2]);
        t.calls.handlePrivateEvent(t.event('signal'));
        expect((t.sent.at(-1) as { epoch: number }).epoch).toBe(2);
    });

    it('drops what the worker says about an older epoch, and about a person it does not know', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start'));
        t.calls.handlePrivateEvent(t.event('start'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        const answer = { type: 'answer', sdp: 'x' };
        t.fromWorker({ type: 'lane.signal', sessionId, participantId: 'room_7', epoch: 1, signal: answer });
        t.fromWorker({ type: 'lane.signal', sessionId, participantId: 'room_99', epoch: 1, signal: answer });
        t.fromWorker({ type: 'lane.signal', sessionId: 'other', participantId: 'room_7', epoch: 2, signal: answer });
        expect(t.game.signals).toEqual([]);
        expect(t.calls.stats.staleFromWorker).toBe(3);
        t.fromWorker({ type: 'lane.signal', sessionId, participantId: 'room_7', epoch: 2, signal: answer });
        expect(t.game.signals).toEqual([['room_7', JSON.stringify(answer)]]);
    });

    it('passes the worker\'s request for an audio line on to the person as it is', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        const request = { type: 'transceiverRequest', transceiverRequest: { kind: 'audio', init: { direction: 'recvonly' } } };
        t.fromWorker({ type: 'lane.signal', sessionId, participantId: 'room_7', epoch: 1, signal: request });
        expect(t.game.signals).toEqual([['room_7', JSON.stringify(request)]]);
    });

    it('does not pass on anything but an offer or an ICE candidate', () => {
        expect(parseSignal(OFFER)).toMatchObject({ type: 'offer' });
        expect(parseSignal(CANDIDATE)).toMatchObject({ type: 'candidate' });
        expect(parseSignal(JSON.stringify({ type: 'answer', sdp: 'x' }))).toBeNull();
        expect(parseSignal(JSON.stringify({ type: 'renegotiate', renegotiate: true }))).toBeNull();
        expect(parseSignal(JSON.stringify({ type: 'offer', sdp: '' }))).toBeNull();
        expect(parseSignal(JSON.stringify({ type: 'offer', sdp: 'x'.repeat(70000) }))).toBeNull();
        expect(parseSignal('not json')).toBeNull();
        expect(parseSignal('null')).toBeNull();
    });
});

describe('VoiceCalls: ending and failing closed', () => {
    it('closes the worker\'s connection when the person disconnects, and the bubble when the bot leaves the space', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start'));
        t.calls.handlePrivateEvent(t.event('disconnect'));
        expect(t.sent.at(-1)).toMatchObject({ type: 'lane.close', participantId: 'room_7', epoch: 1 });
        expect(t.calls.hasCall(SPACE, 'room_7')).toBe(false);
        t.calls.handlePrivateEvent(t.event('start'));
        t.calls.spaceLeft(SPACE);
        expect(t.sent.slice(-2).map((m) => m.type)).toEqual(['lane.close', 'session.end']);
    });

    it('tells the person to disconnect and stays text-only when the worker is not there', () => {
        const t = setup({ up: false });
        t.calls.handlePrivateEvent(t.event('start'));
        expect(t.sent).toEqual([]);
        expect(t.game.disconnects).toEqual(['room_7']);
        expect(t.calls.stats.refusedStart).toBe(1);
    });

    it('tells everyone to disconnect when the worker goes away mid-call, and starts again when it is back', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        t.calls.handlePrivateEvent(t.event('start', 'room_8'));
        t.workerDown();
        expect(t.game.disconnects.sort()).toEqual(['room_7', 'room_8']);
        expect(t.calls.hasCall(SPACE, 'room_7')).toBe(false);
        t.setUp(true);
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        // The worker forgot the bubble: it is opened again
        expect(t.sent.filter((m) => m.type === 'session.open')).toHaveLength(2);
        expect(t.calls.hasCall(SPACE, 'room_7')).toBe(true);
    });

    it('lets go of a connection the worker has no room for', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        t.fromWorker({ type: 'error', sessionId, code: 'at_capacity', message: 'full', participantId: 'room_7', epoch: 1 });
        expect(t.game.disconnects).toEqual(['room_7']);
        expect(t.calls.hasCall(SPACE, 'room_7')).toBe(false);
    });

    it('counts a connection, the room audio or a bubble the worker turned away for being full, and nothing else (#1751)', () => {
        const t = setup();
        const turned: [string, string][] = [];
        t.calls.onTurnedAway = (space, what) => turned.push([space, what]);
        t.calls.handlePrivateEvent(t.event('start'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        t.fromWorker({ type: 'error', sessionId, code: 'stale_epoch', message: 'old', participantId: 'room_7', epoch: 1 });
        t.fromWorker({ type: 'error', sessionId, code: 'at_capacity', message: 'full', participantId: 'room_7', epoch: 1 });
        // The same refusal again is about a call already gone: not counted twice
        t.fromWorker({ type: 'error', sessionId, code: 'at_capacity', message: 'full', participantId: 'room_7', epoch: 1 });
        t.fromWorker({ type: 'error', sessionId, code: 'no_session', message: 'gone' });
        t.calls.handlePrivateEvent(t.event('start', 'room_8'));
        const second = (t.sent.filter((m) => m.type === 'session.open').at(-1) as { sessionId: string }).sessionId;
        t.fromWorker({ type: 'error', sessionId: second, code: 'at_capacity', message: 'full' });
        expect(turned).toEqual([
            [SPACE, 'connection'],
            [SPACE, 'bubble'],
        ]);
    });

    it('shuts everything down when the bot goes', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start'));
        t.calls.shutdown();
        expect(t.game.disconnects).toEqual(['room_7']);
        expect(t.sent.at(-1)).toMatchObject({ type: 'session.end' });
    });
});

describe('VoiceCalls: errors about a whole bubble', () => {
    it.each(['at_capacity', 'no_session'])('forgets a bubble the worker answered with %s and tells whoever waited to disconnect', (code) => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        t.calls.handlePrivateEvent(t.event('start', 'room_8'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        t.fromWorker({ type: 'error', sessionId, code, message: 'no' });
        expect(t.game.disconnects.sort()).toEqual(['room_7', 'room_8']);
        expect(t.calls.hasCall(SPACE, 'room_7')).toBe(false);
        expect(t.calls.hasCall(SPACE, 'room_8')).toBe(false);
        // A later start opens a new session instead of reusing the dead one
        t.calls.handlePrivateEvent(t.event('start', 'room_6'));
        const opens = t.sent.filter((m) => m.type === 'session.open') as { sessionId: string }[];
        expect(opens).toHaveLength(2);
        expect(opens[1].sessionId).not.toBe(sessionId);
        expect(lanes(t.sent).at(-1)).toMatchObject({ participantId: 'room_6', sessionId: opens[1].sessionId });
    });

    it('leaves the bubble alone for an error that is only about a message', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        t.fromWorker({ type: 'error', sessionId, code: 'invalid_message', message: 'bad' });
        expect(t.game.disconnects).toEqual([]);
        expect(t.calls.hasCall(SPACE, 'room_7')).toBe(true);
    });
});

describe('VoiceCalls: a bubble on LiveKit', () => {
    const rooms = (sent: ToWorker[]) => sent.filter((m) => m.type === 'room.join') as Extract<ToWorker, { type: 'room.join' }>[];

    it('joins the room with the bot\'s own token and names the people whose microphone it may take, never a bot', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), t.person('room_8'), t.person(BOT, { tags: ['bot'] }), t.person('room_5', { tags: ['bot'] }), t.person('bot-user', { uuid: 'bot-x' })]);
        t.calls.handlePrivateEvent(t.livekit('invite', { token: 'tok-1' }));
        expect(rooms(t.sent)).toHaveLength(1);
        expect(rooms(t.sent)[0]).toMatchObject({ epoch: 1, serverUrl: 'wss://livekit.example', token: 'tok-1' });
        const people = t.sent.find((m) => m.type === 'room.people') as Extract<ToWorker, { type: 'room.people' }>;
        expect(people.epoch).toBe(1);
        expect(people.people.map((p) => p.participantId).sort()).toEqual(['room_7', 'room_8']);
    });

    it('follows people joining and leaving, and ignores a bot that joins', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.livekit('invite'));
        t.calls.spaceUserJoined(SPACE, t.person('room_7'));
        t.calls.spaceUserJoined(SPACE, t.person('room_6', { tags: ['bot'] }));
        t.calls.spaceUserLeft(SPACE, 'room_7');
        const lists = t.sent.filter((m) => m.type === 'room.people') as Extract<ToWorker, { type: 'room.people' }>[];
        expect(lists.map((l) => l.people.map((p) => p.participantId))).toEqual([[], ['room_7'], []]);
    });

    it('only believes an invitation or a disconnect the bot sent to itself', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.livekit('invite', { sender: 'room_7' }));
        t.calls.handlePrivateEvent(t.livekit('invite', { receiver: 'room_8' }));
        t.calls.handlePrivateEvent(t.livekit('invite', { space: 'elsewhere' }));
        expect(rooms(t.sent)).toHaveLength(0);
        expect(t.calls.stats.rejectedFromGame).toBe(3);
        t.calls.handlePrivateEvent(t.livekit('invite'));
        t.calls.handlePrivateEvent(t.livekit('leave', { sender: 'room_7' }));
        expect(t.sent.some((m) => m.type === 'room.leave')).toBe(false);
    });

    it('has a room audience for one person only while that person is in the bubble (#1993)', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), t.person('room_8')]);
        t.calls.handlePrivateEvent(t.livekit('invite'));
        const room = rooms(t.sent)[0];
        expect(t.calls.hasAudience(SPACE)).toBe(false);
        t.fromWorker({ type: 'room.state', sessionId: room.sessionId, epoch: room.epoch, state: 'connected' });
        expect(t.calls.hasAudience(SPACE)).toBe(true);
        expect(t.calls.hasAudience(SPACE, 'room_7')).toBe(true);
        // They left: the room is still connected for the others, and carries nothing to them
        t.calls.spaceUserLeft(SPACE, 'room_7');
        expect(t.calls.hasAudience(SPACE)).toBe(true);
        expect(t.calls.hasAudience(SPACE, 'room_7')).toBe(false);
        expect(t.calls.hasAudience(SPACE, 'room_8')).toBe(true);
    });

    it('refuses an invitation that is not a LiveKit address and token', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.livekit('invite', { serverUrl: 'http://evil.example' }));
        t.calls.handlePrivateEvent(t.livekit('invite', { token: '' }));
        t.calls.handlePrivateEvent(t.livekit('invite', { token: 'x'.repeat(9000) }));
        expect(rooms(t.sent)).toHaveLength(0);
    });

    it('moves from peer-to-peer to LiveKit and back with one path at a time, each with a newer epoch', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        expect(lanes(t.sent)[0].epoch).toBe(1);
        t.calls.handlePrivateEvent(t.livekit('invite'));
        const room = rooms(t.sent)[0];
        expect(room.epoch).toBe(2);
        // The call is gone on this side too: a late signal for it is not passed on
        expect(t.calls.hasCall(SPACE, 'room_7')).toBe(false);
        const before = t.sent.length;
        t.calls.handlePrivateEvent(t.event('signal', 'room_7', { signal: CANDIDATE }));
        expect(t.sent).toHaveLength(before);
        // Back on peer-to-peer: a newer lane, and the room is forgotten
        t.calls.handlePrivateEvent(t.livekit('leave'));
        expect(t.sent.at(-1)).toMatchObject({ type: 'room.leave', epoch: 2 });
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        expect(lanes(t.sent).at(-1)?.epoch).toBe(3);
        // The worker's late word about the old room is stale
        t.fromWorker({ type: 'room.state', sessionId: room.sessionId, epoch: 2, state: 'closed' });
        expect(t.calls.stats.staleFromWorker).toBe(1);
    });

    it('drops the room when a person starts a peer-to-peer connection instead (the newer path wins)', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.livekit('invite'));
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        const room = rooms(t.sent)[0];
        t.fromWorker({ type: 'room.state', sessionId: room.sessionId, epoch: room.epoch, state: 'closed' });
        expect(t.calls.stats.staleFromWorker).toBe(1);
        expect(t.calls.hasCall(SPACE, 'room_7')).toBe(true);
        // No room is re-joined for the next person list
        t.calls.spaceUserJoined(SPACE, t.person('room_8'));
        expect(t.sent.filter((m) => m.type === 'room.people')).toHaveLength(1);
    });

    it('counts a connected room and gives up on one that failed, staying text-only', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.livekit('invite'));
        const room = rooms(t.sent)[0];
        t.fromWorker({ type: 'room.state', sessionId: room.sessionId, epoch: room.epoch, state: 'connected' });
        expect(t.calls.stats.roomsConnected).toBe(1);
        t.fromWorker({ type: 'room.state', sessionId: room.sessionId, epoch: room.epoch, state: 'failed' });
        t.calls.spaceUserJoined(SPACE, t.person('room_8'));
        expect(t.sent.filter((m) => m.type === 'room.people')).toHaveLength(1);
        expect(t.game.disconnects).toEqual([]);
    });

    it('gives up on a room the worker has no room for', () => {
        const t = setup();
        const turned: [string, string][] = [];
        t.calls.onTurnedAway = (space, what) => turned.push([space, what]);
        t.calls.handlePrivateEvent(t.livekit('invite'));
        const room = rooms(t.sent)[0];
        t.fromWorker({ type: 'error', sessionId: room.sessionId, code: 'at_capacity', message: 'full', epoch: room.epoch });
        t.calls.spaceUserJoined(SPACE, t.person('room_8'));
        expect(t.sent.filter((m) => m.type === 'room.people')).toHaveLength(1);
        expect(turned).toEqual([[SPACE, 'room']]);
    });
});

describe('VoiceCalls: the worker comes back', () => {
    it('asks the people who were connected for a new offer, and only those still in the bubble', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), t.person('room_8')]);
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        t.calls.handlePrivateEvent(t.event('start', 'room_8'));
        t.workerDown();
        t.calls.spaceUserLeft(SPACE, 'room_8');
        t.sent.length = 0;
        t.workerUp();
        expect(t.game.starts).toEqual(['room_7']);
        expect(t.sent.map((m) => m.type)).toEqual(['session.open', 'lane.open']);
        expect(lanes(t.sent)[0]).toMatchObject({ participantId: 'room_7' });
        expect(t.calls.hasCall(SPACE, 'room_7')).toBe(true);
        // Its offer is accepted like any other
        t.calls.handlePrivateEvent(t.event('signal', 'room_7'));
        expect(t.sent.at(-1)).toMatchObject({ type: 'lane.signal', participantId: 'room_7' });
    });

    it('does nothing the first time the worker is reached, and nothing for a person who has since left the bot', () => {
        const t = setup({ up: false });
        t.calls.spaceUsers(SPACE, [t.person('room_7')]);
        t.workerUp();
        expect(t.sent).toEqual([]);
        expect(t.game.starts).toEqual([]);
    });

    it('puts the bot back in the room of a bubble that is on LiveKit', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7')]);
        t.calls.handlePrivateEvent(t.livekit('invite', { token: 'tok-1' }));
        t.workerDown();
        expect(t.game.disconnects).toEqual([]);
        t.sent.length = 0;
        t.workerUp();
        expect(t.sent.map((m) => m.type)).toEqual(['session.open', 'room.join', 'room.people']);
        expect(t.sent[1]).toMatchObject({ token: 'tok-1', epoch: 2 });
        expect(t.game.starts).toEqual([]);
    });

    it('does not put the bot back in a room the game has since closed', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.livekit('invite'));
        t.workerDown();
        t.calls.handlePrivateEvent(t.livekit('leave'));
        t.sent.length = 0;
        t.workerUp();
        expect(t.sent).toEqual([]);
    });
});

describe('VoiceCalls: what a person says to the bot', () => {
    /** A person in a bubble with a connection: the session id and the epoch the worker will name them by. */
    function talking(options: { room?: boolean } = {}) {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), t.person('room_8')]);
        if (options.room) t.calls.handlePrivateEvent(t.livekit('invite'));
        else t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        const epoch = options.room ? 1 : 1;
        const say = (m: object) => t.fromWorker({ sessionId, participantId: 'room_7', epoch, turnId: '1-1', ...m });
        return { ...t, sessionId, epoch, say };
    }

    const final = { type: 'user.turn', outcome: 'final', text: 'Nora has a new bag', audioMs: 1000 };
    const yes = { outcome: 'send', reason: 'addressed' } as const;
    const no = { outcome: 'clear', reason: 'not_addressed' } as const;
    const uncertain = { outcome: 'review', reason: 'uncertain' } as const;

    it.each(['stop', 'Okay, please wait!', 'hold on', 'لو سمحت وقف', 'لحظة واحدة'])('skips the model only for eligible standalone %s', (text) => {
        const t = talking();
        t.calls.checkAddressed = vi.fn(() => no);
        t.calls.canPostSpeech = vi.fn(() => true);
        t.say({ ...final, text });
        expect(t.calls.canPostSpeech).toHaveBeenCalledTimes(1);
        expect(t.calls.checkAddressed).not.toHaveBeenCalled();
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', text)).toBe('new');
    });

    it.each(['wait for my brother', 'وقف السيارة', 'stop 3', 'Nora stop', 'Nora has a new bag', 'please um hey stop'])('still checks %s', (text) => {
        const t = talking();
        t.calls.checkAddressed = vi.fn(() => no);
        t.say({ ...final, text });
        expect(t.calls.checkAddressed).toHaveBeenCalledTimes(1);
        expect(t.game.drafts.at(-1)?.[1]).toEqual({ turnId: '1-1', state: 'cleared', text: '' });
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', text)).toBe('unknown');
    });

    it.each(['uncertain', 'invalid_result', 'route_changed'] as const)('offers %s privately with no receipt', (reason) => {
        const t = talking();
        t.calls.checkAddressed = () => ({ outcome: 'review', reason });
        t.say(final);
        t.say(final);
        expect(t.game.drafts).toEqual([['room_7', {
            turnId: '1-1', state: 'review', text: final.text, reason: reason === 'uncertain' ? 'uncertain' : 'unavailable', byVoice: true,
        }]]);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('unknown');
    });

    it.each(['no_live_route', 'uncalibrated'] as const)('sends the line as before when there is no check in use (%s), and still reports why', (reason) => {
        const t = talking();
        t.calls.onAddressDecision = vi.fn();
        t.calls.checkAddressed = () => ({ outcome: 'review', reason });
        t.say(final);
        expect(t.game.drafts).toEqual([['room_7', { turnId: '1-1', state: 'final', text: final.text }]]);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('new');
        expect(t.calls.onAddressDecision).toHaveBeenCalledWith(reason);
    });

    it.each(['timeout', 'unavailable'] as const)('asks the speaker when the check is late or down (%s), and never sends by itself', (reason) => {
        const t = talking();
        t.calls.checkAddressed = () => ({ outcome: 'review', reason });
        t.say(final);
        expect(t.game.drafts).toEqual([['room_7', { turnId: '1-1', state: 'review', text: final.text, reason: 'unavailable', byVoice: true }]]);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('unknown');
    });

    /** A group call where whether this bot checks is read for real, from an Orbit that answers as `orbit` does. */
    function reading(orbit: () => Promise<VoiceActiveAnswer>) {
        const t = talking();
        const settings = new BotVoiceSettings('bot-1', { getVoiceActive: orbit } as unknown as VoiceOrbit, { timeoutMs: 1000, activeCacheMs: 0, limitsCacheMs: 0 });
        Object.assign(t.calls, { settings });
        t.calls.sideTalkCheck = () => (t.calls as unknown as { readSideTalkCheck(): Promise<boolean> }).readSideTalkCheck();
        const states = () => t.game.drafts.map(([, draft]) => (draft as { state: string }).state);
        return { ...t, settings, states };
    }

    it('takes a first read that fails for a check that is down: the line waits for the speaker', async () => {
        const t = reading(() => Promise.reject(new Error('down')));
        t.calls.checkAddressed = vi.fn(() => ({ outcome: 'review', reason: 'unavailable' } as const));
        t.say(final);
        await vi.waitFor(() => expect(t.states()).toContain('review'));
        expect(t.states()).not.toContain('final');
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('unknown');
    });

    it('sends after a first read that fails when the check says none is in use', async () => {
        const t = reading(() => Promise.reject(new Error('down')));
        t.calls.checkAddressed = vi.fn(() => ({ outcome: 'review', reason: 'no_live_route' } as const));
        t.say(final);
        await vi.waitFor(() => expect(t.states()).toContain('final'));
    });

    it('keeps a bot known to have no check as it is when Orbit stops answering', async () => {
        let up = true;
        const t = reading(() => (up ? Promise.resolve({ speaks: false, reason: 'off', sideTalkCheck: false } as VoiceActiveAnswer) : Promise.reject(new Error('down'))));
        t.calls.checkAddressed = vi.fn(() => no);
        await t.settings.sideTalkCheck();
        up = false;
        t.say(final);
        await vi.waitFor(() => expect(t.states()).toContain('final'));
        expect(t.calls.checkAddressed).not.toHaveBeenCalled();
    });

    it('a bot that does not check who a line is for sends it as before, and the words go to nobody', () => {
        const t = talking();
        t.calls.sideTalkCheck = () => false;
        t.calls.checkAddressed = vi.fn(() => no);
        t.calls.onAddressDecision = vi.fn();
        t.say(final);
        expect(t.calls.checkAddressed).not.toHaveBeenCalled();
        expect(t.game.drafts).toEqual([['room_7', { turnId: '1-1', state: 'final', text: final.text }]]);
        expect(t.calls.onAddressDecision).toHaveBeenCalledWith('not_checked');
    });

    it('waits for Orbit to say whether this bot checks, without claiming it is checking', async () => {
        const t = talking();
        let answer!: (on: boolean) => void;
        t.calls.sideTalkCheck = () => new Promise<boolean>((resolve) => { answer = resolve; });
        t.calls.checkAddressed = vi.fn(() => no);
        t.say(final);
        expect(t.game.drafts.map(([, draft]) => (draft as { state: string }).state)).not.toContain('checking');
        answer(false);
        await vi.waitFor(() => expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('new'));
        expect(t.calls.checkAddressed).not.toHaveBeenCalled();
    });

    it('does not drop a line that is only waiting to hear whether to check when the speaker starts another', async () => {
        const t = talking();
        let answer!: (on: boolean) => void;
        t.calls.sideTalkCheck = () => new Promise<boolean>((resolve) => { answer = resolve; });
        t.say(final);
        t.say({ type: 'user.speech_started', turnId: '1-2' });
        answer(false);
        await vi.waitFor(() => expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('new'));
    });

    it('asks again whether the speaker may still post after waiting to hear whether this bot checks', async () => {
        const t = talking();
        let answer!: (on: boolean) => void;
        t.calls.sideTalkCheck = () => new Promise<boolean>((resolve) => { answer = resolve; });
        let allowed = true;
        t.calls.canPostSpeech = () => allowed;
        t.say(final);
        allowed = false;
        answer(false);
        await vi.waitFor(() => expect(t.game.drafts.at(-1)?.[1]).toEqual({ turnId: '1-1', state: 'cleared', text: '' }));
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('unknown');
    });

    it('offers a finished line back when the worker is lost while the line is being judged', () => {
        const t = talking();
        t.calls.checkAddressed = () => new Promise<typeof yes>(() => undefined);
        t.say(final);
        t.calls.linkDown();
        expect(t.game.drafts.at(-1)?.[1]).toEqual({ turnId: '1-1', state: 'lost', text: final.text, reason: 'path' });
    });

    // The only player may have friends or family beside them who are not in the game: their line is checked as a group's is
    it.each([
        ['for the bot', { outcome: 'send', reason: 'addressed' } as const, 'final', 'new'],
        ['for someone else', { outcome: 'clear', reason: 'not_addressed' } as const, 'cleared', 'unknown'],
        ['unsure', { outcome: 'review', reason: 'uncertain' } as const, 'review', 'unknown'],
        ['late', { outcome: 'review', reason: 'timeout' } as const, 'review', 'unknown'],
        ['not checked (no check set up)', { outcome: 'review', reason: 'no_live_route' } as const, 'final', 'new'],
    ])('checks a line from the only player: %s', (_, decision, state, receipt) => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7')]);
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        t.calls.checkAddressed = vi.fn(() => decision);
        t.fromWorker({ sessionId, participantId: 'room_7', epoch: 1, turnId: '1-1', ...final });
        expect(t.calls.checkAddressed).toHaveBeenCalledWith(expect.objectContaining({ line: final.text, people: 1 }), expect.any(AbortSignal));
        expect(t.game.drafts.at(-1)?.[1]).toMatchObject({ state });
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe(receipt);
    });

    // M3: the preview stays in front of the person while the decision waits, and no words leave early
    it('keeps a shown preview as a checking card while the decision waits, then sends it', async () => {
        const t = talking();
        let answer!: (value: typeof yes) => void;
        t.calls.checkAddressed = () => new Promise<typeof yes>((resolve) => { answer = resolve; });
        t.say({ type: 'user.partial', text: final.text });
        t.say(final);
        expect(t.game.drafts).toEqual([
            ['room_7', { turnId: '1-1', state: 'live', text: final.text }],
            ['room_7', { turnId: '1-1', state: 'checking', text: '' }],
        ]);
        answer(yes);
        await vi.waitFor(() => expect(t.game.drafts.at(-1)?.[1]).toEqual({ turnId: '1-1', state: 'final', text: final.text }));
    });

    it('only holds the turn open (no words) when no preview was shown before the decision', () => {
        const t = talking();
        t.calls.checkAddressed = () => new Promise<typeof yes>(() => undefined);
        t.say(final);
        expect(t.game.drafts).toEqual([['room_7', { turnId: '1-1', state: 'retracted', text: '' }]]);
    });

    // L1: an unanswered private review does not keep the person's words in memory for the whole visit
    it('takes an unanswered review out of memory after a while, clears the card, and then ignores a late Send', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const t = talking();
            t.calls.checkAddressed = () => uncertain;
            t.say(final);
            expect(t.game.drafts.at(-1)?.[1]).toMatchObject({ state: 'review' });
            vi.advanceTimersByTime(REVIEW_TTL_MS - 1);
            expect(t.game.drafts.at(-1)?.[1]).toMatchObject({ state: 'review' });
            vi.advanceTimersByTime(1);
            expect(t.game.drafts.at(-1)?.[1]).toEqual({ turnId: '1-1', state: 'cleared', text: '' });
            const before = t.game.drafts.length;
            t.calls.handlePrivateEvent({
                spaceName: SPACE, receiverUserId: BOT, sender: t.person('room_7'),
                spaceEvent: { event: { $case: 'voiceModeChoice', voiceModeChoice: { confirmVoiceTurn: '1-1' } } },
            } as never);
            expect(t.game.drafts.slice(before).map(([, d]) => d.state)).toEqual(['cleared']);
            expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('unknown');
        } finally {
            vi.useRealTimers();
        }
    });

    it('reports fixed codes on an exception that quotes the spoken text', async () => {
        const t = talking();
        const marker = 'NEVER_LOG_THIS_165';
        t.calls.onAddressDecision = vi.fn();
        t.calls.checkAddressed = async () => { throw new Error(marker); };
        t.say({ ...final, text: marker });
        await Promise.resolve();
        expect(t.calls.onAddressDecision).toHaveBeenCalledWith('unavailable');
        // The check failed, so the line does not send by itself: the speaker is asked
        expect(t.game.drafts.at(-1)?.[1]).toMatchObject({ state: 'review', reason: 'unavailable' });
    });

    it('checks access before building any input, even on stop, and again before sending', async () => {
        const t = talking();
        t.calls.replyFacts = vi.fn();
        t.calls.canPostSpeech = () => false;
        t.calls.checkAddressed = vi.fn(async () => yes);
        t.say(final);
        t.say({ ...final, turnId: '1-2', text: 'stop' });
        expect(t.calls.replyFacts).not.toHaveBeenCalled();
        expect(t.calls.checkAddressed).not.toHaveBeenCalled();
        t.calls.canPostSpeech = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
        t.say({ ...final, turnId: '1-3' });
        await Promise.resolve();
        expect(t.calls.checkAddressed).toHaveBeenCalledTimes(1);
        expect(t.game.drafts.map(([, draft]) => draft.state)).toEqual(['cleared', 'cleared', 'retracted', 'cleared']);
    });

    it.each(['stop', 'leave', 'epoch', 'worker down'])('aborts on %s and ignores the late result and duplicate', async (cause) => {
        const t = talking();
        let finish!: (decision: typeof yes) => void;
        let signal!: AbortSignal;
        t.calls.checkAddressed = vi.fn((_input, abort) => {
            signal = abort;
            return new Promise<typeof yes>((resolve) => { finish = resolve; });
        });
        t.say(final);
        t.say(final);
        expect(t.calls.checkAddressed).toHaveBeenCalledTimes(1);
        if (cause === 'stop') t.calls.handlePrivateEvent(t.mode('off'));
        if (cause === 'leave') t.calls.spaceUserLeft(SPACE, 'room_7');
        if (cause === 'epoch') t.calls.handlePrivateEvent(t.event('start'));
        if (cause === 'worker down') t.workerDown();
        expect(signal.aborted).toBe(true);
        finish(yes);
        await Promise.resolve();
        // A lost worker or a connection opened again offers the finished words back for the speaker to send; the other causes take them away
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe(cause === 'worker down' || cause === 'epoch' ? 'new' : 'unknown');
        const sends = t.game.drafts.filter(([, d]) => d.state === 'final').map(([, d]) => d.text);
        expect(sends).toEqual([]);
    });

    const finals = (t: ReturnType<typeof talking>) => t.game.drafts.filter(([, d]) => d.state === 'final').map(([, d]) => d.text);

    it.each(['a group that checks', 'a group that does not check', 'alone'])('keeps both lines, in the order said, when someone goes on talking (%s)', async (who) => {
        const t = talking();
        if (who === 'alone') t.calls.spaceUsers(SPACE, [t.person('room_7')]);
        let allow!: (value: boolean) => void;
        const answers: ((decision: typeof yes) => void)[] = [];
        t.calls.canPostSpeech = vi.fn(() => true).mockImplementationOnce(() => new Promise<boolean>((resolve) => { allow = resolve; }) as never);
        t.calls.sideTalkCheck = () => who === 'a group that checks';
        t.calls.checkAddressed = () => new Promise<typeof yes>((resolve) => { answers.push(resolve); });
        t.say(final);
        t.say({ type: 'user.speech_started', turnId: '1-2' });
        t.say({ ...final, turnId: '1-2', text: 'second' });
        // The second is decided first and still waits for the first
        answers.shift()?.(yes);
        await new Promise((resolve) => setImmediate(resolve));
        expect(finals(t)).toEqual([]);
        allow(true);
        await new Promise((resolve) => setImmediate(resolve));
        answers.shift()?.(yes);
        await vi.waitFor(() => expect(finals(t)).toEqual([final.text, 'second']));
    });

    it('sends a later line when the earlier one is cancelled, refused or left to the speaker', async () => {
        const t = talking();
        let answer!: (decision: typeof uncertain) => void;
        t.calls.checkAddressed = vi.fn()
            .mockImplementationOnce(() => new Promise<typeof uncertain>((resolve) => { answer = resolve; }))
            .mockImplementation(() => yes);
        t.say(final);
        t.say({ ...final, turnId: '1-2', text: 'second' });
        expect(finals(t)).toEqual([]);
        answer(uncertain);
        await vi.waitFor(() => expect(finals(t)).toEqual(['second']));
        expect(t.game.drafts.map(([, d]) => d.state)).toContain('review');
    });

    it('sends an earlier turn that finishes after the next one has only begun', () => {
        const t = talking();
        t.calls.checkAddressed = vi.fn(() => yes);
        t.say({ type: 'user.speech_started' });
        t.say({ type: 'user.speech_started', turnId: '1-2' });
        t.say({ type: 'user.partial', turnId: '1-2', text: 'Nora and then' });
        t.say({ type: 'user.partial', text: 'late words of the first' });
        t.say(final);
        t.say({ ...final, turnId: '1-2', text: 'second' });
        expect(finals(t)).toEqual([final.text, 'second']);
        expect(t.game.drafts.map(([, d]) => d.text)).not.toContain('late words of the first');
    });

    function replaceOccupant(t: ReturnType<typeof talking>, source: string) {
        const replacement = t.person('room_7', { uuid: 'new-occupant' });
        if (source === 'roster') t.calls.spaceUsers(SPACE, [replacement, t.person('room_8')]);
        else if (source === 'join') t.calls.spaceUserJoined(SPACE, replacement);
        else {
            t.calls.spaceUserLeft(SPACE, 'room_7');
            t.calls.spaceUserJoined(SPACE, replacement);
        }
    }

    it('keeps other room streams intact while fencing stale results from a returning speaker', () => {
        const t = talking({ room: true });
        t.calls.spaceUserLeft(SPACE, 'room_7');
        t.calls.spaceUserJoined(SPACE, t.person('room_7'));
        expect(t.sent.filter((m) => m.type === 'room.join')).toHaveLength(1);
        const request = t.sent.find((m) => m.type === 'mode.set' && m.participantId === 'room_7' && m.requestId) as Extract<ToWorker, { type: 'mode.set' }>;
        expect(request.requestId).toBeTruthy();
        const ack = {
            type: 'mode.ack', participantId: 'room_7', requestId: request.requestId, mode: request.mode,
            sessionId: t.sessionId, path: 'room', epoch: t.epoch,
        };
        t.fromWorker({ ...ack, path: 'lane' });
        t.fromWorker({ ...ack, epoch: t.epoch + 1 });
        t.fromWorker({ ...ack, requestId: 'unrelated' });
        t.say(final);
        t.say({ ...final, participantId: 'room_8', text: 'still here' });
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('unknown');
        expect(t.calls.acceptSpoken(SPACE, 'room_8', '1-1', 'still here')).toBe('new');
        t.fromWorker(ack);
        t.say({ ...final, turnId: '1-2', text: 'back again' });
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-2', 'back again')).toBe('new');
    });

    it.each(['roster', 'join', 'leave and return'])('never offers an earlier occupant’s live words after %s', (source) => {
        const t = talking();
        t.say({ type: 'user.partial', text: 'private preview' });
        replaceOccupant(t, source);
        t.workerDown();
        expect(t.game.drafts.slice(1).every(([, d]) => d.state === 'cleared' && !d.text)).toBe(true);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'private preview')).toBe('unknown');
    });

    it.each(['roster', 'join'])('retires the old speaker and ignores stale private choices after %s', (source) => {
        const t = talking();
        t.calls.onSpeakerRetired = vi.fn();
        t.say(final);
        t.calls.checkAddressed = () => uncertain;
        t.say({ ...final, turnId: '1-2', text: 'private review' });
        replaceOccupant(t, source);
        expect(t.calls.onSpeakerRetired).toHaveBeenCalledWith(SPACE, 'room_7');
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('unknown');
        const starts = lanes(t.sent).length;
        t.calls.handlePrivateEvent(t.event('start'));
        expect(lanes(t.sent)).toHaveLength(starts);
        for (const uuid of ['uuid-room_7', 'new-occupant']) {
            t.calls.handlePrivateEvent({
                spaceName: SPACE, receiverUserId: BOT, sender: t.person('room_7', { uuid }),
                spaceEvent: { event: { $case: 'voiceModeChoice', voiceModeChoice: { confirmVoiceTurn: '1-2' } } },
            } as never);
        }
        expect(t.game.drafts.some(([, d]) => d.state === 'confirmed')).toBe(false);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-2', 'private review')).toBe('unknown');
    });

    it.each([
        { source: 'join', room: true }, { source: 'roster', room: true },
        { source: 'join', room: false }, { source: 'roster', room: false },
    ])('requires a fresh epoch after reassignment via $source (shared room = $room)', async ({ source, room }) => {
        const t = talking({ room });
        let signal!: AbortSignal;
        t.calls.checkAddressed = vi.fn(async (_input, abort) => {
            signal = abort;
            return yes;
        });
        t.say(final);
        replaceOccupant(t, source);
        await Promise.resolve();
        expect(signal.aborted).toBe(true);
        const after = t.game.drafts.length;
        t.say({ type: 'user.partial', turnId: '1-2', text: 'old words' });
        t.say({ ...final, turnId: '1-2', text: 'old words' });
        t.say({ ...final, turnId: '1-3', text: 'old preview', outcome: 'lost', reason: 'path' });
        expect(t.calls.checkAddressed).toHaveBeenCalledTimes(1);
        expect(t.game.drafts).toHaveLength(after);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('unknown');
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-2', 'old words')).toBe('unknown');
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-3', 'old preview')).toBe('unknown');
        const path = t.sent.filter((m) => m.type === 'room.join' || m.type === 'lane.open').at(-1)!;
        expect(path.epoch).toBeGreaterThan(t.epoch);
        t.calls.checkAddressed = () => yes;
        t.say({ ...final, epoch: path.epoch, turnId: '2-1', text: 'new input' });
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '2-1', 'new input')).toBe('new');
    });

    it('offers back, and never sends by itself, a turn that ends after a later one already ended', () => {
        const t = talking();
        t.calls.checkAddressed = vi.fn(() => yes);
        t.say({ type: 'user.speech_started' });
        t.say({ ...final, turnId: '1-2', text: 'second' });
        t.say(final);
        expect(t.calls.checkAddressed).toHaveBeenCalledTimes(1);
        expect(t.game.drafts.at(-1)?.[1]).toEqual({ turnId: '1-1', state: 'lost', text: final.text, reason: 'path' });
        expect(finals(t)).toEqual(['second']);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-2', 'second')).toBe('new');
    });

    it('does not recover a stopped preview on disconnection or accept its delayed final', () => {
        const t = talking();
        t.say({ type: 'user.partial', text: final.text });
        t.calls.handlePrivateEvent(t.mode('off'));
        t.calls.handlePrivateEvent(t.mode('talk'));
        t.say(final);
        t.workerDown();
        expect(t.game.drafts.map(([, draft]) => draft.state)).toEqual(['live', 'cleared']);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('unknown');
    });

    it('purges rejected partials before a worker disconnect can recover them', () => {
        const t = talking();
        t.say({ type: 'user.partial', text: 'Nora' });
        t.say({ type: 'user.retracted' });
        t.workerDown();
        expect(t.game.drafts.at(-1)?.[1]).toEqual({ turnId: '1-1', state: 'retracted', text: '' });
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'Nora')).toBe('unknown');
    });

    it('does not send if attention expires during the decision', async () => {
        const t = talking();
        t.calls.hears = () => true;
        t.calls.checkAddressed = async () => yes;
        t.say(final);
        t.calls.hears = () => false;
        await Promise.resolve();
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe('unknown');
        expect(t.game.drafts.at(-1)?.[1].state).toBe('cleared');
    });

    it.each([false, true])('sends a follow-up without the name although someone else starts speaking while it waits, checked=%s', async (checks) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const t = talking();
            const attention = new BotAttention('Nora', 30);
            attention.personJoined(SPACE, 7);
            attention.personJoined(SPACE, 8);
            attention.answered(SPACE, 7);
            vi.advanceTimersByTime(1000);
            t.calls.hears = (space, _person, text, asOf) => attention.attention(space, 7, text, true, asOf) !== 'ignored';
            let allow!: (value: boolean) => void;
            t.calls.canPostSpeech = vi.fn(() => true).mockImplementationOnce(() => new Promise<boolean>((resolve) => { allow = resolve; }) as never);
            t.calls.sideTalkCheck = () => checks;
            t.calls.checkAddressed = async () => yes;
            t.say({ ...final, text: 'and what about tomorrow' });
            vi.advanceTimersByTime(10);
            attention.spoke(SPACE, 8);
            const arrived = Date.now() - 10;
            allow(true);
            await vi.waitFor(() => expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'and what about tomorrow')).toBe('new'));
            // The second check of the posted line, in the bot's chat handling, is judged as of then too
            expect(t.calls.spokenHeardAt(SPACE, 'room_7', '1-1')).toBe(arrived);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['confirm', 'discard', 'denied'])('binds a review to the same person and text on %s', async (choice) => {
        const t = talking();
        const respond = (who: string, discard = false) => t.calls.handlePrivateEvent({
            spaceName: SPACE, receiverUserId: BOT, sender: t.person(who),
            spaceEvent: { event: { $case: 'voiceModeChoice', voiceModeChoice: discard ? { discardVoiceTurn: '1-1' } : { confirmVoiceTurn: '1-1' } } },
        } as never);
        t.calls.checkAddressed = () => uncertain;
        t.say(final);
        t.calls.hears = () => false;
        t.calls.canPostSpeech = vi.fn(async () => choice !== 'denied');
        respond('room_8');
        expect(t.calls.canPostSpeech).not.toHaveBeenCalled();
        respond('room_7');
        respond('room_7', choice === 'discard');
        await Promise.resolve();
        expect(t.calls.canPostSpeech).toHaveBeenCalledTimes(1);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'different')).toBe('unknown');
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', final.text)).toBe(choice === 'confirm' ? 'reviewed' : 'unknown');
        expect(t.game.drafts.filter(([, d]) => d.state === 'confirmed')).toHaveLength(choice === 'confirm' ? 1 : 0);
    });

    it('shows each person their own words as they come, to them only', () => {
        const t = talking();
        t.say({ type: 'user.speech_started' });
        t.say({ type: 'user.partial', text: 'Actually which' });
        t.say({ type: 'user.partial', text: 'Actually which of them' });
        expect(t.game.drafts).toEqual([
            ['room_7', { turnId: '1-1', state: 'live', text: 'Actually which' }],
            ['room_7', { turnId: '1-1', state: 'live', text: 'Actually which of them' }],
        ]);
    });

    it('hands a finished stretch of speech back to the person to send as their own line, and takes it once', () => {
        const t = talking();
        t.say({ type: 'user.turn', outcome: 'final', text: 'Actually which of them replied this week', audioMs: 1800 });
        expect(t.game.drafts).toEqual([['room_7', { turnId: '1-1', state: 'final', text: 'Actually which of them replied this week' }]]);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'Actually which of them replied this week')).toBe('new');
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'Actually which of them replied this week')).toBe('duplicate');
    });

    it('takes a line as spoken only when the bot heard those words from that person', () => {
        const t = talking();
        t.say({ type: 'user.turn', outcome: 'final', text: 'hello there', audioMs: 900 });
        // Another person, another turn, other words: an ordinary line
        expect(t.calls.acceptSpoken(SPACE, 'room_8', '1-1', 'hello there')).toBe('unknown');
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-2', 'hello there')).toBe('unknown');
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'something else')).toBe('unknown');
        expect(t.calls.acceptSpoken('elsewhere', 'room_7', '1-1', 'hello there')).toBe('unknown');
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', ' hello there ')).toBe('new');
    });

    it('with several people in the bubble, drops a finished turn that was not said to the bot: not kept, not sent, not taken as a line', () => {
        const t = talking();
        const heard: [string, string, string][] = [];
        t.calls.hears = (space, person, text) => {
            heard.push([space, person, text]);
            return /^nora\b/i.test(text);
        };
        t.say({ type: 'user.turn', outcome: 'final', text: 'Sara, lunch at one?', audioMs: 900 });
        expect(heard).toEqual([[SPACE, 'room_7', 'Sara, lunch at one?']]);
        expect(t.game.drafts).toEqual([['room_7', { turnId: '1-1', state: 'cleared', text: '' }]]);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'Sara, lunch at one?')).toBe('unknown');
        expect(t.calls.stats.unaddressed).toBe(1);

        // Said to the bot: sent as their line like before
        t.say({ type: 'user.turn', turnId: '1-2', outcome: 'final', text: 'Nora, what do you think?', audioMs: 900 });
        expect(t.game.drafts[1]).toEqual(['room_7', { turnId: '1-2', state: 'final', text: 'Nora, what do you think?' }]);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-2', 'Nora, what do you think?')).toBe('new');
    });

    it('with several people in the bubble, shows no live words until they are for the bot', () => {
        const t = talking();
        t.calls.hears = (_space, _person, text) => /^nora\b/i.test(text);
        t.say({ type: 'user.speech_started' });
        t.say({ type: 'user.partial', text: 'Sara, lunch' });
        t.say({ type: 'user.partial', text: 'Sara, lunch at one' });
        expect(t.game.drafts).toEqual([]);
        t.say({ type: 'user.turn', outcome: 'final', text: 'Sara, lunch at one?', audioMs: 900 });
        expect(t.game.drafts).toEqual([['room_7', { turnId: '1-1', state: 'cleared', text: '' }]]);
        // Said to the bot: shown as they come, as before
        t.say({ type: 'user.partial', turnId: '1-2', text: 'Nora, what' });
        expect(t.game.drafts[1]).toEqual(['room_7', { turnId: '1-2', state: 'live', text: 'Nora, what' }]);
    });

    it('with several people in the bubble, never offers back words that did not all come through when they were not said to the bot (#1858)', () => {
        const t = talking();
        t.calls.hears = (_space, _person, text) => /^nora\b/i.test(text);
        t.say({ type: 'user.turn', outcome: 'lost', reason: 'provider', text: 'Sara, lunch at', audioMs: 900 });
        expect(t.game.drafts).toEqual([['room_7', { turnId: '1-1', state: 'cleared', text: '' }]]);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'Sara, lunch at')).toBe('unknown');
        expect(t.calls.stats.unaddressed).toBe(1);
        // Said to the bot: offered back like before
        t.say({ type: 'user.turn', turnId: '1-2', outcome: 'lost', reason: 'provider', text: 'Nora, what is', audioMs: 900 });
        expect(t.game.drafts[1]).toEqual(['room_7', { turnId: '1-2', state: 'lost', text: 'Nora, what is', reason: 'provider' }]);
    });

    it('offers back words that did not all come through, and never as a line to send by itself', () => {
        const t = talking();
        t.say({ type: 'user.turn', outcome: 'lost', reason: 'cap', text: 'one two three', audioMs: 180000 });
        expect(t.game.drafts).toEqual([['room_7', { turnId: '1-1', state: 'lost', text: 'one two three', reason: 'cap' }]]);
        // Their own Send of these words is still their line, and still taken once
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'one two three')).toBe('new');
    });

    it('clears what was on screen when there is nothing to keep', () => {
        const t = talking();
        t.say({ type: 'user.turn', outcome: 'cleared', audioMs: 300 });
        expect(t.game.drafts).toEqual([['room_7', { turnId: '1-1', state: 'cleared', text: '' }]]);
    });

    it('does not send a finished stretch from a path the bot has since replaced: its words are only offered back', () => {
        const t = talking();
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        t.say({ type: 'user.turn', outcome: 'final', text: 'late words', audioMs: 900 });
        expect(t.game.drafts).toEqual([['room_7', { turnId: '1-1', state: 'lost', text: 'late words', reason: 'path' }]]);
        // Late partials of the old path are dropped
        t.say({ type: 'user.partial', text: 'late' });
        expect(t.game.drafts).toHaveLength(1);
    });

    it('drops what it is told about a person who is not in the bubble, or about a session it does not know', () => {
        const t = talking();
        t.fromWorker({ type: 'user.partial', sessionId: t.sessionId, participantId: 'room_99', epoch: 1, turnId: '1-1', text: 'hi' });
        t.fromWorker({ type: 'user.partial', sessionId: 'other', participantId: 'room_7', epoch: 1, turnId: '1-1', text: 'hi' });
        t.calls.spaceUserLeft(SPACE, 'room_7');
        t.say({ type: 'user.partial', text: 'hi' });
        expect(t.game.drafts).toEqual([]);
    });

    it('keeps the room for a known returning speaker and waits for their own ordered acknowledgement', () => {
        const t = talking({ room: true });
        t.calls.typedLineFor(SPACE, 'room_7')!('bonjour merci');
        t.say({ type: 'user.partial', text: 'old words' });
        t.calls.spaceUserLeft(SPACE, 'room_7');
        t.calls.spaceUserJoined(SPACE, t.person('room_7'));
        expect(t.sent.filter((m) => m.type === 'room.join')).toHaveLength(1);
        const people = t.sent.filter((m) => m.type === 'room.people').at(-1)?.people;
        expect(people?.find((p) => p.participantId === 'room_7')).not.toHaveProperty('languages');
        const request = t.sent.filter((m) => m.type === 'mode.set').filter((m) => m.participantId === 'room_7').at(-1)!;
        expect(request.requestId).toBeTruthy();
        const ack = { ...request, type: 'mode.ack', path: 'room', epoch: t.epoch };
        t.game.drafts.length = 0;
        t.fromWorker({ ...ack, requestId: 'other' });
        t.fromWorker({ ...ack, epoch: t.epoch + 1 });
        t.say({ type: 'user.turn', outcome: 'final', text: 'old words', audioMs: 400 });
        expect(t.game.drafts).toEqual([]);
        t.say({ type: 'user.partial', participantId: 'room_8', turnId: '1-2', text: 'uninterrupted' });
        t.fromWorker(ack);
        t.say({ type: 'user.turn', outcome: 'final', turnId: '1-3', text: 'fresh words', audioMs: 400 });
        expect(t.game.drafts.map(([id, d]) => [id, d.text])).toEqual([['room_8', 'uninterrupted'], ['room_7', 'fresh words']]);
    });

    it('ignores an acknowledgement from an earlier return to the same room', () => {
        const t = talking({ room: true });
        const rejoin = () => {
            t.calls.spaceUsers(SPACE, [t.person('room_8')]);
            t.calls.spaceUsers(SPACE, [t.person('room_8'), t.person('room_7')]);
            const request = t.sent.filter((m) => m.type === 'mode.set').at(-1)!;
            return { ...request, type: 'mode.ack', path: 'room', epoch: t.epoch };
        };
        const before = rejoin();
        const now = rejoin();
        t.fromWorker(before);
        t.say({ type: 'user.partial', text: 'too early' });
        t.fromWorker(now);
        t.say({ type: 'user.partial', turnId: '1-2', text: 'current' });
        expect(t.game.drafts.map(([, d]) => d.text)).toEqual(['current']);
    });

    it('renews the room when a returning id has no known UUID', () => {
        const t = setup();
        const guest = t.person('room_7', { uuid: '' });
        t.calls.spaceUsers(SPACE, [guest, t.person('room_8')]);
        t.calls.handlePrivateEvent(t.livekit('invite'));
        t.calls.spaceUserLeft(SPACE, 'room_7');
        t.calls.spaceUserJoined(SPACE, guest);
        expect(t.sent.filter((m) => m.type === 'room.join')).toHaveLength(2);
    });

    it('shows words heard through the LiveKit room the same way', () => {
        const t = talking({ room: true });
        t.say({ type: 'user.partial', text: 'in the meeting' });
        t.say({ type: 'user.turn', outcome: 'final', text: 'in the meeting room', audioMs: 900 });
        expect(t.game.drafts.map(([to, d]) => [to, d.state])).toEqual([['room_7', 'live'], ['room_7', 'final']]);
    });

    it.each([false, true])('never offers retracted words on worker disconnect, room=%s', (room) => {
        const t = talking({ room });
        t.say({ type: 'user.partial', text: 'mistake' });
        t.say({ type: 'user.retracted' });
        t.workerDown();
        expect(t.game.drafts.at(-1)).toEqual(['room_7', { turnId: '1-1', state: 'retracted', text: '' }]);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'mistake')).toBe('unknown');
    });

    it('withdraws an earlier preview if the revised partial no longer addresses the bot', () => {
        const t = talking();
        t.calls.hears = (_space, _person, text) => text.startsWith('Nora');
        t.say({ type: 'user.partial', text: 'Nora' });
        t.say({ type: 'user.partial', text: 'Laura' });
        t.workerDown();
        expect(t.game.drafts.at(-1)).toEqual(['room_7', { turnId: '1-1', state: 'retracted', text: '' }]);
    });

    it('lets a corrected final through after a retraction', () => {
        const t = talking();
        t.say({ type: 'user.retracted' });
        t.say({ type: 'user.turn', outcome: 'final', text: 'corrected', audioMs: 400 });
        expect(t.game.drafts.at(-1)).toEqual(['room_7', { turnId: '1-1', state: 'final', text: 'corrected' }]);
    });

    it.each([
        { change: 'roster', room: false },
        { change: 'join', room: false },
        { change: 'return', room: false },
        { change: 'roster', room: true },
        { change: 'join', room: true },
        { change: 'return', room: true },
    ])('keeps speech separate when a participant id is reused through $change, room=$room', ({ change, room }) => {
        const t = talking({ room });
        t.calls.typedLineFor(SPACE, 'room_7')!('bonjour merci');
        t.say({ type: 'user.turn', outcome: 'final', text: 'private receipt', audioMs: 400 });
        t.say({ type: 'user.partial', turnId: '1-2', text: 'private preview' });
        const next = t.person('room_7', { uuid: 'another-person' });
        if (change === 'roster') t.calls.spaceUsers(SPACE, [next, t.person('room_8')]);
        else {
            if (change === 'return') t.calls.spaceUserLeft(SPACE, 'room_7');
            t.calls.spaceUserJoined(SPACE, next);
            if (change === 'return' && !room) t.calls.handlePrivateEvent(t.event('start', 'room_7', { sender: { uuid: 'another-person' } }));
        }

        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'private receipt')).toBe('unknown');
        const path = (room ? t.sent.filter((m) => m.type === 'room.join') : lanes(t.sent)).at(-1)!;
        expect(path.epoch).toBeGreaterThan(t.epoch);
        expect(path).not.toHaveProperty('languages');
        t.game.drafts.length = 0;
        t.say({ type: 'user.turn', turnId: '1-2', outcome: 'final', text: 'old final', audioMs: 400 });
        t.say({ type: 'user.turn', turnId: '1-3', outcome: 'lost', text: 'old lost', audioMs: 400 });
        t.say({ type: 'user.turn', epoch: path.epoch, turnId: '2-1', outcome: 'final', text: 'new speech', audioMs: 400 });
        t.workerDown();
        expect(t.game.drafts.map(([, draft]) => draft.text)).toEqual(['new speech']);
    });

    it('gives words back to whoever was mid-sentence when the worker goes away', () => {
        const t = talking();
        t.say({ type: 'user.partial', text: 'Actually which of them' });
        t.workerDown();
        expect(t.game.drafts.at(-1)).toEqual(['room_7', { turnId: '1-1', state: 'lost', text: 'Actually which of them', reason: 'path' }]);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'Actually which of them')).toBe('new');
    });

    it('does not offer back a finished sentence when the worker goes away afterwards', () => {
        const t = talking();
        t.say({ type: 'user.partial', text: 'Actually' });
        t.say({ type: 'user.turn', outcome: 'final', text: 'Actually', audioMs: 400 });
        const shown = t.game.drafts.length;
        t.workerDown();
        expect(t.game.drafts).toHaveLength(shown);
    });

    it('forgets what it heard when the bot leaves the space', () => {
        const t = talking();
        t.say({ type: 'user.turn', outcome: 'final', text: 'hello', audioMs: 400 });
        t.calls.spaceLeft(SPACE);
        expect(t.calls.acceptSpoken(SPACE, 'room_7', '1-1', 'hello')).toBe('unknown');
    });
});

describe('VoiceCalls: how a person chooses to talk with bots (#1666)', () => {
    const modes = (sent: ToWorker[]) => sent.filter((m) => m.type === 'mode.set') as Extract<ToWorker, { type: 'mode.set' }>[];

    it('sets the mode of that person alone, for each of the four modes', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        for (const choice of ['speak_and_read', 'type_and_listen', 'off', 'talk']) t.calls.handlePrivateEvent(t.mode(choice));
        expect(modes(t.sent)).toEqual(
            ['speak_and_read', 'type_and_listen', 'off', 'talk'].map((mode) => ({ type: 'mode.set', sessionId, mode, participantId: 'room_7' }))
        );
    });

    it('takes a choice only from a person talking to this bot in a space it is in', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        t.calls.handlePrivateEvent(t.mode('off', 'room_3', { sender: { tags: ['bot'] } }));
        t.calls.handlePrivateEvent(t.mode('off', 'room_4', { sender: { uuid: 'bot-abc' } }));
        t.calls.handlePrivateEvent(t.mode('off', BOT));
        t.calls.handlePrivateEvent(t.mode('off', 'room_7', { receiver: 'room_8' }));
        t.calls.handlePrivateEvent(t.mode('off', 'room_7', { space: 'somewhere-else' }));
        expect(modes(t.sent)).toEqual([]);
        expect(t.calls.stats.rejectedFromGame).toBe(5);
    });

    it('refuses a mode that is not one of the four, such as one that only the bot may use', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        for (const choice of ['listen_only', 'loud', '', 'TALK']) t.calls.handlePrivateEvent(t.mode(choice));
        expect(modes(t.sent)).toEqual([]);
        expect(t.calls.stats.rejectedFromGame).toBe(4);
    });

    it('keeps a choice made before the connection opens, and uses it for the connection', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.mode('type_and_listen'));
        expect(modes(t.sent)).toEqual([]);
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        expect(lanes(t.sent)[0]).toMatchObject({ participantId: 'room_7', mode: 'type_and_listen' });
    });

    it('gives each person their own mode, and the default to someone who chose none', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.mode('off', 'room_7'));
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        t.calls.handlePrivateEvent(t.event('start', 'room_8'));
        expect(lanes(t.sent).map((l) => [l.participantId, l.mode])).toEqual([['room_7', 'off'], ['room_8', 'talk']]);
    });

    it('names each person\'s mode to the worker in a LiveKit room, and keeps it as people come and go', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), t.person('room_8')]);
        t.calls.handlePrivateEvent(t.livekit('invite'));
        t.calls.handlePrivateEvent(t.mode('type_and_listen', 'room_7'));
        t.calls.spaceUserJoined(SPACE, t.person('room_6'));
        const last = t.sent.filter((m) => m.type === 'room.people').at(-1) as Extract<ToWorker, { type: 'room.people' }>;
        expect(Object.fromEntries(last.people.map((p) => [p.participantId, p.mode]))).toEqual({ room_7: 'type_and_listen', room_8: 'talk', room_6: 'talk' });
    });

    it('forgets a person\'s choice when they leave', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7')]);
        t.calls.handlePrivateEvent(t.mode('off', 'room_7'));
        t.calls.spaceUserLeft(SPACE, 'room_7');
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        expect(lanes(t.sent)[0].mode).toBe('talk');
    });
});

describe('VoiceCalls: telling a person where their audio stands (#1666)', () => {
    it('says connecting when a connection starts, on when it is up, and nothing twice', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        t.fromWorker({ type: 'participant.join', sessionId, participantId: 'room_7', epoch: 1 });
        t.fromWorker({ type: 'participant.join', sessionId, participantId: 'room_7', epoch: 1 });
        expect(t.game.statuses).toEqual([['room_7', 'connecting'], ['room_7', 'on']]);
    });

    it('says paused when the worker is not there, or lets go of the connection', () => {
        const t = setup({ up: false });
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        expect(t.game.statuses).toEqual([['room_7', 'paused']]);
        t.setUp(true);
        t.calls.handlePrivateEvent(t.event('start', 'room_8'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        t.fromWorker({ type: 'participant.leave', sessionId, participantId: 'room_8', epoch: 1, reason: 'failed' });
        expect(t.game.statuses.slice(1)).toEqual([['room_8', 'connecting'], ['room_8', 'paused']]);
    });

    it('tries again by itself when the worker loses a connection while the person is still here (prod 10 Nov: paused until they walked out)', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const t = setup();
            t.calls.spaceUsers(SPACE, [t.person('room_7')]);
            t.calls.handlePrivateEvent(t.event('start', 'room_7'));
            const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
            t.fromWorker({ type: 'participant.leave', sessionId, participantId: 'room_7', epoch: 1, reason: 'timeout' });
            // Their browser lets go of the dead connection, and they are told it is on its way, not paused
            expect(t.game.disconnects).toEqual(['room_7']);
            expect(t.game.statuses).toEqual([['room_7', 'connecting']]);
            expect(t.calls.hasCall(SPACE, 'room_7')).toBe(false);
            expect(t.game.starts).toEqual([]);
            vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
            // A new connection with a newer epoch, and their browser is asked for a new offer
            expect(lanes(t.sent).map((l) => l.epoch)).toEqual([1, 2]);
            expect(t.game.starts).toEqual(['room_7']);
            t.fromWorker({ type: 'participant.join', sessionId, participantId: 'room_7', epoch: 2 });
            expect(t.game.statuses.at(-1)).toEqual(['room_7', 'on']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('stops trying after a few losses in one visit, and a new visit gets its tries again', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const t = setup();
            t.calls.spaceUsers(SPACE, [t.person('room_7')]);
            t.calls.handlePrivateEvent(t.event('start', 'room_7'));
            const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
            for (const wait of RECONNECT_DELAYS_MS) {
                const epoch = lanes(t.sent).at(-1)!.epoch;
                t.fromWorker({ type: 'participant.leave', sessionId, participantId: 'room_7', epoch, reason: 'failed' });
                vi.advanceTimersByTime(wait);
            }
            expect(t.game.starts).toHaveLength(RECONNECT_DELAYS_MS.length);
            const epoch = lanes(t.sent).at(-1)!.epoch;
            t.fromWorker({ type: 'participant.leave', sessionId, participantId: 'room_7', epoch, reason: 'failed' });
            vi.advanceTimersByTime(60_000);
            expect(t.game.statuses.at(-1)).toEqual(['room_7', 'paused']);
            expect(t.game.starts).toHaveLength(RECONNECT_DELAYS_MS.length);
            // They walk out and back in: the game starts a new connection, and a loss is tried again
            t.calls.spaceUserLeft(SPACE, 'room_7');
            t.calls.spaceUserJoined(SPACE, t.person('room_7'));
            t.calls.handlePrivateEvent(t.event('start', 'room_7'));
            t.fromWorker({ type: 'participant.leave', sessionId, participantId: 'room_7', epoch: lanes(t.sent).at(-1)!.epoch, reason: 'timeout' });
            expect(t.game.statuses.at(-1)).toEqual(['room_7', 'connecting']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not try again for someone who left meanwhile, or a connection the person closed', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const t = setup();
            t.calls.spaceUsers(SPACE, [t.person('room_7'), t.person('room_8')]);
            t.calls.handlePrivateEvent(t.event('start', 'room_7'));
            t.calls.handlePrivateEvent(t.event('start', 'room_8'));
            const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
            t.fromWorker({ type: 'participant.leave', sessionId, participantId: 'room_7', epoch: 1, reason: 'timeout' });
            t.calls.spaceUserLeft(SPACE, 'room_7');
            t.fromWorker({ type: 'participant.leave', sessionId, participantId: 'room_8', epoch: 2, reason: 'closed' });
            vi.advanceTimersByTime(60_000);
            expect(t.game.starts).toEqual([]);
            expect(lanes(t.sent)).toHaveLength(2);
            expect(t.game.statuses.at(-1)).toEqual(['room_8', 'paused']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('leaves a lost connection to the worker coming back when the worker is away at the time of the try', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const t = setup();
            t.calls.spaceUsers(SPACE, [t.person('room_7')]);
            t.calls.handlePrivateEvent(t.event('start', 'room_7'));
            const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
            t.fromWorker({ type: 'participant.leave', sessionId, participantId: 'room_7', epoch: 1, reason: 'timeout' });
            t.workerDown();
            vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
            expect(t.game.starts).toEqual([]);
            t.workerUp();
            expect(t.game.starts).toEqual(['room_7']);
            vi.advanceTimersByTime(60_000);
            expect(t.game.starts).toEqual(['room_7']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('says paused to everyone when the worker goes away, and connecting again when it is back', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7')]);
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        t.workerDown();
        t.workerUp();
        expect(t.game.statuses.map(([, s]) => s)).toEqual(['connecting', 'paused', 'connecting']);
    });

    it('does not tell a person who ended the connection themselves', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        t.calls.handlePrivateEvent(t.event('disconnect', 'room_7'));
        expect(t.game.statuses).toEqual([['room_7', 'connecting']]);
    });

    it('tells everyone about a LiveKit room: connecting, on when joined, paused when it ends, and a late arrival where it stands', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), t.person('room_8')]);
        t.calls.handlePrivateEvent(t.livekit('invite'));
        const room = t.sent.find((m) => m.type === 'room.join') as Extract<ToWorker, { type: 'room.join' }>;
        expect(t.game.statuses).toEqual([['room_7', 'connecting'], ['room_8', 'connecting']]);
        t.fromWorker({ type: 'room.state', sessionId: room.sessionId, epoch: room.epoch, state: 'connected' });
        t.calls.spaceUserJoined(SPACE, t.person('room_6'));
        t.fromWorker({ type: 'room.state', sessionId: room.sessionId, epoch: room.epoch, state: 'failed' });
        expect(t.game.statuses.slice(2)).toEqual([
            ['room_7', 'on'], ['room_8', 'on'],
            ['room_6', 'on'],
            ['room_7', 'paused'], ['room_8', 'paused'], ['room_6', 'paused'],
        ]);
    });

    it('does not tell a bot', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_5', { tags: ['bot'] })]);
        t.calls.handlePrivateEvent(t.livekit('invite'));
        expect(t.game.statuses).toEqual([]);
    });
});

describe('VoiceCalls: two voice bots in one bubble (#1670)', () => {
    const voiceBot = (id: string) => ({ spaceUserId: id, uuid: `bot-${id}`, tags: ['bot', 'voice-bot'], name: id }) as never;
    const textBot = (id: string) => ({ spaceUserId: id, uuid: `bot-${id}`, tags: ['bot'], name: id }) as never;

    it('tells everyone the voice is paused while another voice bot is here, and what is true when it leaves', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), t.person('room_8')]);
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        t.fromWorker({ type: 'participant.join', sessionId, participantId: 'room_7', epoch: 1 });
        t.game.statuses.length = 0;
        t.calls.spaceUserJoined(SPACE, voiceBot('room_5'));
        expect(t.calls.crowded(SPACE)).toBe(true);
        expect(t.game.statuses).toEqual([['room_7', 'paused'], ['room_8', 'paused']]);
        t.game.statuses.length = 0;
        t.calls.spaceUserLeft(SPACE, 'room_5');
        expect(t.calls.crowded(SPACE)).toBe(false);
        expect(t.game.statuses).toEqual([['room_7', 'on'], ['room_8', 'connecting']]);
    });

    it('keeps saying paused to a connection that comes up while it is crowded, and says on when it is not any more', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), voiceBot('room_5')]);
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        t.fromWorker({ type: 'participant.join', sessionId, participantId: 'room_7', epoch: 1 });
        expect(t.game.statuses).toEqual([['room_7', 'paused']]);
        t.calls.spaceUserLeft(SPACE, 'room_5');
        expect(t.game.statuses).toEqual([['room_7', 'paused'], ['room_7', 'on']]);
    });

    it('says nothing out loud while crowded, and counts only other voice bots (not text bots, people, or itself)', () => {
        const t = setup();
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        t.calls.spaceUsers(SPACE, [t.person('room_7'), textBot('room_4'), voiceBot(BOT)]);
        expect(t.calls.crowded(SPACE)).toBe(false);
        expect(t.calls.say(SPACE, 's1', 'Hello', 1000)).toBe(true);
        t.calls.spaceUserJoined(SPACE, voiceBot('room_5'));
        expect(t.calls.say(SPACE, 's2', 'Hello', 1000)).toBe(false);
        expect(t.sent.filter((m) => m.type === 'bot.say')).toHaveLength(1);
    });

    it('ignores a person who only carries the voice bot tag, and a bot that is not tagged', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), t.person('room_6', { tags: ['voice-bot'] }), textBot('room_4')]);
        expect(t.calls.crowded(SPACE)).toBe(false);
    });

    it('knows about a second voice bot that was already there when it arrived, and stays crowded until both others are gone', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), voiceBot('room_5'), voiceBot('room_6')]);
        expect(t.calls.crowded(SPACE)).toBe(true);
        t.calls.spaceUserLeft(SPACE, 'room_5');
        expect(t.calls.crowded(SPACE)).toBe(true);
        t.calls.spaceUserLeft(SPACE, 'room_6');
        expect(t.calls.crowded(SPACE)).toBe(false);
    });

    it('tells the speech when a second voice bot arrives, once, and lets it take back a reply', () => {
        const t = setup();
        const crowded = vi.fn();
        t.calls.onCrowded = crowded;
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        t.calls.spaceUserJoined(SPACE, voiceBot('room_5'));
        t.calls.spaceUserJoined(SPACE, voiceBot('room_6'));
        expect(crowded).toHaveBeenCalledTimes(1);
        t.calls.retract(SPACE, 's1');
        expect(t.sent.find((m) => m.type === 'bot.retract')).toMatchObject({ segmentId: 's1' });
    });

    it('tells the speech when a reply\'s audio is over', () => {
        const t = setup();
        const played = vi.fn();
        t.calls.onPlayed = played;
        t.calls.handlePrivateEvent(t.event('start', 'room_7'));
        const sessionId = (t.sent[0] as { sessionId: string }).sessionId;
        t.fromWorker({ type: 'playback.progress', sessionId, segmentId: 's1', playedMs: 500, totalMs: 500, finished: false, interrupted: false });
        t.fromWorker({ type: 'playback.progress', sessionId, segmentId: 's1', playedMs: 500, totalMs: 500, finished: true, interrupted: false });
        expect(played).toHaveBeenCalledTimes(1);
        expect(played).toHaveBeenCalledWith(SPACE, 's1');
    });

    it('forgets the other voice bots when it leaves the space', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('room_7'), voiceBot('room_5')]);
        t.calls.spaceLeft(SPACE);
        expect(t.calls.crowded(SPACE)).toBe(false);
    });
});
