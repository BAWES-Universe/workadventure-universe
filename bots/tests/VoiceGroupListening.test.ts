/**
 * Listening in a group: with two or more people in the bubble the bot listens for its name, with no tap, for every person whose mode takes
 * a microphone. A person can stop it for this visit (Stop listening) and ask it to keep listening again. The worker confirms each change,
 * and the person is told only what is confirmed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrivateEventPusherToFront } from '@workadventure/messages';
import { LISTEN_CONFIRM_MS, VoiceCalls, type GameSide, type LinkHandlers } from '../voice/VoiceCalls';
import type { FromWorker, ListenInfo, ToWorker, VoiceStatus } from '../voice/protocol';
import { BotAttention, DEFAULT_FOLLOW_UP_SECONDS } from '../client/BotAttention';
import type { VoiceLink } from '../voice/VoiceLink';
import type { ListeningBudget } from '../voice/VoiceListening';

const SPACE = 'proximity-1';
const BOT = 'room_9';

type ModeSet = Extract<ToWorker, { type: 'mode.set' }>;

function setup(gate = true, budget?: Pick<ListeningBudget, 'isSpent' | 'add' | 'check'>) {
    const sent: ToWorker[] = [];
    const told: { to: string; status: VoiceStatus; listen?: ListenInfo }[] = [];
    let handlers!: LinkHandlers;
    const link: VoiceLink = { isUp: () => true, send: (m) => (sent.push(m), true), close: vi.fn() };
    const game: GameSide = {
        botSpaceUserId: (space) => (space === SPACE ? BOT : undefined),
        sendSignal: () => undefined,
        sendDisconnect: () => undefined,
        sendStart: () => undefined,
        sendDraft: () => undefined,
        sendStatus: (_space, to, status, _left, listen) => told.push({ to, status, listen }),
    };
    const calls = new VoiceCalls('bot-1', game, (h) => ((handlers = h), link), undefined, undefined, undefined, budget as ListeningBudget | undefined);
    calls.canPostSpeech = () => true;
    calls.checkAddressed = () => ({ outcome: 'send', reason: 'addressed' });
    calls.sideTalkCheck = () => true;
    calls.groupGate = gate;
    // The check that a line is for the bot is always set where the group rule is on (BotClient sets both)
    calls.hears = () => false;
    const granted: [string, string][] = [];
    calls.onListenGranted = (space, person) => granted.push([space, person]);
    const person = (id: string) => ({ spaceUserId: id, uuid: `uuid-${id}`, tags: [], name: id }) as never;
    const fromPerson = (who: string, event: object): PrivateEventPusherToFront =>
        ({ spaceName: SPACE, receiverUserId: BOT, sender: { spaceUserId: who, uuid: `uuid-${who}`, tags: [], name: who }, spaceEvent: { event } }) as never;
    const start = (who: string) => calls.handlePrivateEvent(fromPerson(who, { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: who, initiator: false } }));
    const choose = (who: string, mode: string, listen = '') => calls.handlePrivateEvent(fromPerson(who, { $case: 'voiceModeChoice', voiceModeChoice: { mode, listen } }));
    const lane = (who: string) => [...sent].reverse().find((m) => m.type === 'lane.open' && m.participantId === who) as Extract<ToWorker, { type: 'lane.open' }>;
    const connected = (who: string) => {
        const l = lane(who);
        handlers.onMessage({ type: 'participant.join', sessionId: l.sessionId, participantId: who, epoch: l.epoch });
    };
    const modeSets = (who?: string) => (sent.filter((m) => m.type === 'mode.set') as ModeSet[]).filter((m) => !who || m.participantId === who);
    const lastRequest = (who: string) => modeSets(who).filter((m) => m.requestId).pop()!;
    const ack = (who: string, overrides: Partial<Extract<FromWorker, { type: 'mode.ack' }>> = {}) => {
        const request = lastRequest(who);
        const l = lane(who);
        handlers.onMessage({ type: 'mode.ack', sessionId: request.sessionId, participantId: who, requestId: request.requestId!, mode: request.mode, path: 'lane', epoch: l.epoch, ...overrides });
    };
    const listenOf = (who: string) => [...told].reverse().find((t) => t.to === who)?.listen ?? { state: '', reason: '' };
    /** Asks the bot to stop listening to this person, and the worker confirms. */
    const stopListening = (who: string) => {
        calls.handlePrivateEvent(fromPerson(who, { $case: 'voiceModeChoice', voiceModeChoice: { mode: 'talk', listen: 'stop' } }));
        ack(who);
    };
    /** Alice alone with the bot and heard hands-free, then Bob joins. */
    const aliceThenBob = () => {
        calls.spaceUsers(SPACE, [person('alice')]);
        start('alice');
        connected('alice');
        calls.spaceUserJoined(SPACE, person('bob'));
        start('bob');
        connected('bob');
    };
    const stopSpeaking = (who: string, responseId: string, mode = 'talk') =>
        calls.handlePrivateEvent(fromPerson(who, { $case: 'voiceModeChoice', voiceModeChoice: { mode, listen: '', stopSpeaking: responseId } }));
    return { calls, sent, told, granted, person, start, choose, stopListening, stopSpeaking, connected, modeSets, lastRequest, ack, listenOf, aliceThenBob, onMessage: (m: FromWorker) => handlers.onMessage(m) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('listening in a group: the group rule', () => {
    it('hears someone alone hands-free, as before, and says nothing about listening', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('alice')]);
        t.start('alice');
        t.connected('alice');
        expect(t.sent.find((m) => m.type === 'lane.open')).toMatchObject({ mode: 'talk' });
        expect(t.modeSets()).toEqual([]);
        expect(t.listenOf('alice')).toEqual({ state: '', reason: '' });
    });

    it('keeps listening for its name when a friend joins, with no tap, and shows that it does', () => {
        const t = setup();
        t.aliceThenBob();
        // Nobody's microphone is taken away or asked for: no mode is changed, Bob's connection opens as he chose
        expect(t.modeSets('alice')).toEqual([]);
        expect(t.sent.find((m) => m.type === 'lane.open' && m.participantId === 'bob')).toMatchObject({ mode: 'talk' });
        // Both are told, and the row that says so (with Stop listening) is shown to each of them
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: '' });
        expect(t.listenOf('bob')).toEqual({ state: 'on', reason: '' });
    });

    it('never takes a microphone in a group when nothing checks that a line is for the bot', () => {
        const t = setup();
        t.calls.hears = undefined;
        t.aliceThenBob();
        expect(t.sent.find((m) => m.type === 'lane.open' && m.participantId === 'bob')).toMatchObject({ mode: 'type_and_listen' });
    });

    it('takes nobody’s microphone where it can never answer (a meeting room), alone or with others, and says nothing about listening', () => {
        const t = setup();
        t.calls.canAnswerIn = () => false;
        t.aliceThenBob();
        t.choose('bob', 'talk', 'keep');
        const lanes = t.sent.filter((m) => m.type === 'lane.open') as { mode: string }[];
        expect(lanes.map((lane) => lane.mode)).toEqual(['type_and_listen', 'type_and_listen']);
        expect(t.modeSets().map((m) => m.mode)).not.toContain('talk');
        expect(t.listenOf('alice')).toEqual({ state: '', reason: '' });
        expect(t.listenOf('bob')).toEqual({ state: '', reason: '' });
    });

    it('keeps speaking and reading in a group as chosen, and leaves typing modes alone', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('alice'), t.person('bob')]);
        t.choose('alice', 'speak_and_read');
        t.choose('bob', 'type_and_listen');
        t.start('alice');
        t.start('bob');
        t.connected('bob');
        expect(t.sent.find((m) => m.type === 'lane.open' && m.participantId === 'alice')).toMatchObject({ mode: 'speak_and_read' });
        expect(t.sent.find((m) => m.type === 'lane.open' && m.participantId === 'bob')).toMatchObject({ mode: 'type_and_listen' });
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: '' });
        expect(t.listenOf('bob')).toEqual({ state: '', reason: '' });
    });

    it('changes nothing without the group rule turned on', () => {
        const t = setup(false);
        t.aliceThenBob();
        expect(t.modeSets()).toEqual([]);
        expect(t.told.every((m) => m.listen === undefined)).toBe(true);
    });

    it('hears someone hands-free again the moment they are alone, and says nothing more about listening', () => {
        const t = setup();
        t.aliceThenBob();
        t.calls.spaceUserLeft(SPACE, 'bob');
        expect(t.modeSets('alice')).toEqual([]);
        expect(t.listenOf('alice')).toEqual({ state: '', reason: '' });
    });

    it('stops taking someone\'s microphone when they ask it to stop listening, until they ask it to keep listening', () => {
        const t = setup();
        t.aliceThenBob();
        t.stopListening('alice');
        expect(t.modeSets('alice').pop()).toMatchObject({ mode: 'type_and_listen' });
        expect(t.listenOf('alice')).toEqual({ state: 'off', reason: '' });
        // Bob is not affected by Alice stopping it
        expect(t.listenOf('bob')).toEqual({ state: 'on', reason: '' });
        // A friend joining does not undo it
        t.calls.spaceUserJoined(SPACE, t.person('carol'));
        expect(t.listenOf('alice').state).toBe('off');
        t.choose('alice', 'talk', 'keep');
        t.ack('alice');
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: '' });
        expect(t.granted).toEqual([[SPACE, 'alice']]);
    });
});

describe('listening in a group: keep talking', () => {
    it('takes the microphone once the worker confirms, then opens one fresh follow-up', () => {
        const t = setup();
        t.aliceThenBob();
        t.choose('alice', 'talk', 'keep');
        const request = t.lastRequest('alice');
        expect(request).toMatchObject({ mode: 'talk', participantId: 'alice' });
        expect(t.listenOf('alice')).toEqual({ state: 'pending', reason: '' });
        expect(t.granted).toEqual([]);
        t.ack('alice');
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: '' });
        expect(t.granted).toEqual([[SPACE, 'alice']]);
        // The same confirmation again opens nothing more
        t.ack('alice');
        expect(t.granted).toHaveLength(1);
    });

    it('ignores a confirmation of an older ask, or of a path that has been replaced', () => {
        const t = setup();
        t.aliceThenBob();
        t.choose('alice', 'talk', 'keep');
        const first = t.lastRequest('alice');
        t.choose('alice', 'talk', 'keep');
        t.ack('alice', { requestId: first.requestId });
        expect(t.listenOf('alice').state).toBe('pending');
        t.ack('alice', { epoch: 999 });
        expect(t.listenOf('alice').state).toBe('pending');
        expect(t.calls.stats.staleFromWorker).toBe(2);
        t.ack('alice');
        expect(t.listenOf('alice').state).toBe('on');
    });

    it('keeps the ask for the whole visit: another arrival changes nothing', () => {
        const t = setup();
        t.aliceThenBob();
        t.choose('alice', 'talk', 'keep');
        t.ack('alice');
        const before = t.modeSets('alice').length;
        t.calls.spaceUserJoined(SPACE, t.person('carol'));
        expect(t.modeSets('alice')).toHaveLength(before);
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: '' });
    });

    it('does not keep an ask the worker never confirms, and says it could not start', async () => {
        const t = setup();
        t.aliceThenBob();
        t.choose('alice', 'talk', 'keep');
        await vi.advanceTimersByTimeAsync(LISTEN_CONFIRM_MS);
        expect(t.listenOf('alice')).toEqual({ state: 'off', reason: 'failed' });
        // The microphone is put back to untaken, in case the worker took it late
        expect(t.modeSets('alice').pop()).toMatchObject({ mode: 'type_and_listen' });
        expect(t.granted).toEqual([]);
        // A confirmation after that opens nothing
        t.ack('alice');
        expect(t.granted).toEqual([]);
    });

    it('ends a stop with the visit: leaving and coming back listens for its name again', () => {
        const t = setup();
        t.aliceThenBob();
        t.stopListening('alice');
        t.calls.spaceUserLeft(SPACE, 'alice');
        t.calls.spaceUserJoined(SPACE, t.person('alice'));
        t.start('alice');
        expect(t.sent.filter((m) => m.type === 'lane.open' && m.participantId === 'alice').pop()).toMatchObject({ mode: 'talk' });
    });

    it('closes live input when the person chooses a mode without the microphone, and listens for its name again when they choose talk', () => {
        const t = setup();
        t.aliceThenBob();
        t.choose('alice', 'type_and_listen');
        expect(t.modeSets('alice').pop()).toMatchObject({ mode: 'type_and_listen' });
        expect(t.listenOf('alice')).toEqual({ state: '', reason: '' });
        t.choose('alice', 'talk');
        expect(t.modeSets('alice').pop()).toMatchObject({ mode: 'talk' });
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: '' });
        // Stopping it, then moving to a mode without the microphone and back, is a new choice of talk
        t.stopListening('alice');
        t.choose('alice', 'type_and_listen');
        t.choose('alice', 'talk');
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: '' });
    });

    it('keeps the ask between talk and speak and read', () => {
        const t = setup();
        t.aliceThenBob();
        t.choose('alice', 'talk', 'keep');
        t.ack('alice');
        t.choose('alice', 'speak_and_read');
        expect(t.modeSets('alice').pop()).toMatchObject({ mode: 'speak_and_read' });
        expect(t.listenOf('alice').state).toBe('on');
    });

    it('does nothing for someone alone: the bot already hears them', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('alice')]);
        t.start('alice');
        t.connected('alice');
        t.choose('alice', 'talk', 'keep');
        expect(t.modeSets().filter((m) => m.requestId)).toEqual([]);
        expect(t.granted).toEqual([]);
    });

    it('still sends the chosen mode when a keep-listening ask comes after the group broke up', () => {
        const t = setup();
        t.aliceThenBob();
        t.calls.spaceUserLeft(SPACE, 'bob');
        // Alice's chat still showed the group: her ask carries a new mode
        t.choose('alice', 'speak_and_read', 'keep');
        const last = t.modeSets('alice').pop()!;
        expect(last).toMatchObject({ mode: 'speak_and_read' });
        expect(last.requestId).toBeUndefined();
        expect(t.granted).toEqual([]);
    });

    it('still sends the chosen mode when a keep-listening ask comes with a mode that takes no microphone', () => {
        const t = setup();
        t.aliceThenBob();
        t.choose('alice', 'type_and_listen', 'keep');
        const last = t.modeSets('alice').pop()!;
        expect(last).toMatchObject({ mode: 'type_and_listen' });
        expect(last.requestId).toBeUndefined();
        expect(t.granted).toEqual([]);
    });

    it('still sends the chosen mode with a listening ask when the group rule is off', () => {
        const t = setup(false);
        t.aliceThenBob();
        t.choose('alice', 'speak_and_read', 'keep');
        expect(t.modeSets('alice').pop()).toMatchObject({ mode: 'speak_and_read' });
        expect(t.granted).toEqual([]);
    });

    it('refuses an ask it does not know', () => {
        const t = setup();
        t.aliceThenBob();
        t.choose('alice', 'talk', 'always');
        expect(t.calls.stats.rejectedFromGame).toBe(1);
        expect(t.listenOf('alice').state).toBe('on');
    });
});

describe('listening in a group: stop listening', () => {
    it('stops at once, and says it is off only when the worker confirms', () => {
        const t = setup();
        t.aliceThenBob();
        t.choose('alice', 'talk', 'keep');
        t.ack('alice');
        t.choose('alice', 'talk', 'stop');
        expect(t.lastRequest('alice')).toMatchObject({ mode: 'type_and_listen' });
        expect(t.listenOf('alice')).toEqual({ state: 'stopping', reason: '' });
        t.ack('alice');
        expect(t.listenOf('alice')).toEqual({ state: 'off', reason: '' });
        expect(t.granted).toHaveLength(1);
    });

    it('says it may still hear them when the stop is not confirmed in time, and asks the worker again', async () => {
        const t = setup();
        t.aliceThenBob();
        t.choose('alice', 'talk', 'keep');
        t.ack('alice');
        t.choose('alice', 'talk', 'stop');
        const asked = t.modeSets('alice').length;
        await vi.advanceTimersByTimeAsync(LISTEN_CONFIRM_MS);
        expect(t.listenOf('alice')).toEqual({ state: 'checking', reason: '' });
        expect(t.modeSets('alice')).toHaveLength(asked + 1);
        t.ack('alice');
        expect(t.listenOf('alice')).toEqual({ state: 'off', reason: '' });
    });

    it('leaves nobody "checking" or "turning on" when the worker goes away before it confirms', async () => {
        const t = setup();
        t.aliceThenBob();
        t.choose('alice', 'talk', 'keep');
        t.ack('alice');
        t.choose('alice', 'talk', 'stop');
        await vi.advanceTimersByTimeAsync(LISTEN_CONFIRM_MS);
        expect(t.listenOf('alice')).toEqual({ state: 'checking', reason: '' });
        t.choose('bob', 'talk', 'keep');
        t.calls.linkDown();
        // The stop needs no confirming now; the keep was never confirmed, so it is not kept
        expect(t.listenOf('alice')).toEqual({ state: 'off', reason: '' });
        expect(t.listenOf('bob')).toEqual({ state: 'off', reason: 'failed' });
        const asked = t.modeSets().length;
        await vi.advanceTimersByTimeAsync(LISTEN_CONFIRM_MS * 3);
        expect(t.modeSets()).toHaveLength(asked);
        expect(t.granted).toEqual([[SPACE, 'alice']]);
    });

    it('cancels while turning on', () => {
        const t = setup();
        t.aliceThenBob();
        t.choose('alice', 'talk', 'keep');
        t.choose('alice', 'talk', 'stop');
        t.ack('alice');
        expect(t.listenOf('alice')).toEqual({ state: 'off', reason: '' });
        expect(t.granted).toEqual([]);
    });
});

describe('listening in a group: LiveKit', () => {
    it('names the person with their mode in the room, and takes a room confirmation', () => {
        const t = setup();
        t.calls.spaceUsers(SPACE, [t.person('alice'), t.person('bob')]);
        t.calls.handlePrivateEvent({
            spaceName: SPACE,
            receiverUserId: BOT,
            sender: { spaceUserId: BOT, uuid: 'bot-1', tags: ['bot'], name: 'bot' },
            spaceEvent: { event: { $case: 'livekitInvitationMessage', livekitInvitationMessage: { token: 'jwt', serverUrl: 'wss://livekit.example' } } },
        } as never);
        const join = t.sent.find((m) => m.type === 'room.join') as Extract<ToWorker, { type: 'room.join' }>;
        t.onMessage({ type: 'room.state', sessionId: join.sessionId, epoch: join.epoch, state: 'connected' });
        const peopleBefore = t.sent.filter((m) => m.type === 'room.people').pop() as Extract<ToWorker, { type: 'room.people' }>;
        expect(peopleBefore.people.map((p) => p.mode)).toEqual(['talk', 'talk']);
        t.choose('alice', 'talk', 'stop');
        t.choose('alice', 'talk', 'keep');
        const people = t.sent.filter((m) => m.type === 'room.people').pop() as Extract<ToWorker, { type: 'room.people' }>;
        expect(people.people.find((p) => p.participantId === 'alice')).toMatchObject({ mode: 'talk' });
        const request = t.lastRequest('alice');
        // A lane confirmation is not this room's
        t.onMessage({ type: 'mode.ack', sessionId: request.sessionId, participantId: 'alice', requestId: request.requestId!, mode: 'talk', path: 'lane', epoch: join.epoch });
        expect(t.listenOf('alice').state).toBe('pending');
        t.onMessage({ type: 'mode.ack', sessionId: request.sessionId, participantId: 'alice', requestId: request.requestId!, mode: 'talk', path: 'room', epoch: join.epoch });
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: '' });
        expect(t.granted).toEqual([[SPACE, 'alice']]);
    });
});

describe('Stop speaking (round 8)', () => {
    it('passes the reply on, and changes neither the mode nor who the bot listens to', () => {
        const t = setup();
        const stops: [string, string][] = [];
        t.calls.onStopSpeaking = (space, responseId) => void stops.push([space, responseId]);
        t.aliceThenBob();
        const modesBefore = t.modeSets().length;
        const listenBefore = t.listenOf('alice');
        t.stopSpeaking('bob', 'bot-b1-player-3-reply');
        expect(stops).toEqual([[SPACE, 'bot-b1-player-3-reply']]);
        expect(t.modeSets()).toHaveLength(modesBefore);
        expect(t.listenOf('alice')).toEqual(listenBefore);
    });

    it('refuses an ask with a mode that is not one of the four, or a reply id that is too long', () => {
        const t = setup();
        const stops: string[] = [];
        t.calls.onStopSpeaking = (_space, responseId) => void stops.push(responseId);
        t.aliceThenBob();
        t.stopSpeaking('bob', 'r1', 'shout');
        t.stopSpeaking('bob', 'r'.repeat(201));
        expect(stops).toEqual([]);
    });
});

describe('group voice feedback', () => {
    it('answers a named line with no Keep tap, and drops a delayed turn during a change or after Stop even if the name matches', () => {
        const added: number[] = [];
        const t = setup(true, { isSpent: () => false, add: (ms: number) => void added.push(ms), check: async () => undefined });
        const drop = vi.fn();
        t.calls.onGroupDrop = drop;
        t.calls.hears = vi.fn(() => true);
        t.aliceThenBob();
        const lane = t.sent.find((m) => m.type === 'lane.open') as Extract<ToWorker, { type: 'lane.open' }>;
        const turn = { sessionId: lane.sessionId, epoch: lane.epoch, participantId: 'alice', text: 'Salma', audioMs: 700, outcome: 'final' } as const;
        const finish = (turnId: string) => {
            t.onMessage({ ...turn, type: 'user.turn', turnId });
            return t.calls.acceptSpoken(SPACE, 'alice', turnId, turn.text);
        };
        // No Keep talking tap anywhere: the named line is taken
        expect(t.modeSets('alice')).toEqual([]);
        expect(finish('a')).toBe('new');
        // A stop that the worker has not confirmed yet, and one it has: both drop the line
        t.choose('alice', 'talk', 'stop');
        expect(finish('b')).toBe('unknown');
        t.ack('alice');
        expect(finish('c')).toBe('unknown');
        // A keep that the worker has not confirmed is not treated as confirmed
        t.choose('alice', 'talk', 'keep');
        expect(finish('d')).toBe('unknown');
        t.ack('alice');
        expect(finish('e')).toBe('new');
        expect(t.calls.hears).toHaveBeenCalledTimes(2);
        expect(drop.mock.calls.filter(([reason]) => reason === 'mic_not_taken')).toHaveLength(3);
        // Lines dropped because of a change in flight are not counted against the day: only lines not addressed to the bot are
        expect(added).toEqual([]);
    });

    it('tells the bot when someone begins to speak in a group, and not for someone who stopped it, or alone', () => {
        const t = setup();
        const spoke: [string, string][] = [];
        t.calls.onSpoke = (space, who) => spoke.push([space, who]);
        t.calls.spaceUsers(SPACE, [t.person('alice')]);
        t.start('alice');
        t.connected('alice');
        const lane = t.sent.find((m) => m.type === 'lane.open') as Extract<ToWorker, { type: 'lane.open' }>;
        const started = (who: string) => t.onMessage({ type: 'user.speech_started', sessionId: lane.sessionId, epoch: lane.epoch, participantId: who, turnId: 't' } as FromWorker);
        started('alice');
        expect(spoke).toEqual([]);
        t.calls.spaceUserJoined(SPACE, t.person('bob'));
        t.start('bob');
        t.connected('bob');
        started('alice');
        expect(spoke).toEqual([[SPACE, 'alice']]);
        t.stopListening('alice');
        started('alice');
        expect(spoke).toHaveLength(1);
    });

    it('answers only the line that opens with its name: others in the bubble are dropped unread and counted against the day', () => {
        const added: number[] = [];
        const t = setup(true, { isSpent: () => false, add: (ms: number) => void added.push(ms), check: async () => undefined });
        const drop = vi.fn();
        t.calls.onGroupDrop = drop;
        const attention = new BotAttention('Salma', DEFAULT_FOLLOW_UP_SECONDS);
        attention.personJoined(SPACE, 1);
        attention.personJoined(SPACE, 2);
        t.calls.hears = (space, who, text) => attention.hears(space, who === 'alice' ? 1 : 2, text, true);
        t.aliceThenBob();
        const lane = t.sent.find((m) => m.type === 'lane.open') as Extract<ToWorker, { type: 'lane.open' }>;
        const base = { sessionId: lane.sessionId, epoch: lane.epoch, participantId: 'alice' };
        // Said to Bob: not shown, not kept, not sent, and its audio is counted
        t.onMessage({ ...base, type: 'user.turn', turnId: 'x', text: 'did you see the match', outcome: 'final', audioMs: 2500 });
        expect(t.calls.acceptSpoken(SPACE, 'alice', 'x', 'did you see the match')).toBe('unknown');
        expect(added).toEqual([2500]);
        expect(drop.mock.calls).toEqual([['not_addressed']]);
        // Said to the bot by name: taken, with no tap before it
        t.onMessage({ ...base, type: 'user.turn', turnId: 'y', text: 'Salma what is the weather', outcome: 'final', audioMs: 1500 });
        expect(t.calls.acceptSpoken(SPACE, 'alice', 'y', 'Salma what is the weather')).toBe('new');
        expect(added).toEqual([2500]);
    });

    it('stops listening in a group once the day\'s listening is used, says so, and listens again when it starts over', () => {
        let spent = false;
        const t = setup(true, { isSpent: () => spent, add: () => undefined, check: async () => undefined });
        t.aliceThenBob();
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: '' });
        spent = true;
        t.calls.listeningChanged();
        expect(t.modeSets('alice').pop()).toMatchObject({ mode: 'type_and_listen' });
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: 'limit' });
        spent = false;
        t.calls.listeningChanged();
        expect(t.modeSets('alice').pop()).toMatchObject({ mode: 'talk' });
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: '' });
    });

    it('targets only the speaker after a missed address and clears the reason on the next named final', () => {
        const t = setup();
        const drop = vi.fn();
        t.calls.onGroupDrop = drop;
        const attention = new BotAttention('Salma', DEFAULT_FOLLOW_UP_SECONDS);
        attention.personJoined(SPACE, 1);
        attention.personJoined(SPACE, 2);
        t.calls.hears = (space, who, text) => attention.hears(space, who === 'alice' ? 1 : 2, text, true);
        t.calls.onListenGranted = (space) => attention.listenGranted(space, 1);
        t.aliceThenBob();
        const lane = t.sent.find((m) => m.type === 'lane.open') as Extract<ToWorker, { type: 'lane.open' }>;
        const base = { sessionId: lane.sessionId, epoch: lane.epoch, participantId: 'alice', turnId: 'e', text: 'hello' };
        t.onMessage({ ...base, type: 'user.partial' });
        expect(drop).not.toHaveBeenCalled();
        t.onMessage({ ...base, type: 'user.turn', outcome: 'final', audioMs: 1 });
        expect(drop.mock.calls).toEqual([['not_addressed']]);
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: 'not_addressed' });
        expect(t.listenOf('bob')).toEqual({ state: 'on', reason: '' });
        expect(t.calls.acceptSpoken(SPACE, 'alice', 'e', 'hello')).toBe('unknown');
        t.onMessage({ ...base, type: 'user.turn', turnId: 'f', text: 'طيب يا سلمى', outcome: 'final', audioMs: 1 });
        expect(t.calls.acceptSpoken(SPACE, 'alice', 'f', 'طيب يا سلمى')).toBe('new');
        expect(t.listenOf('alice')).toEqual({ state: 'on', reason: '' });
    });
});

describe('addressed check and group listening', () => {
    it.each(['stop', 'daily limit'])('cannot revive an in-flight result by restoring permission after %s', async (why) => {
        let spent = false;
        const add = vi.fn();
        const t = setup(true, { isSpent: () => spent, add, check: async () => undefined });
        t.aliceThenBob();
        const lane = t.sent.find((m) => m.type === 'lane.open') as Extract<ToWorker, { type: 'lane.open' }>;
        let signal!: AbortSignal;
        t.calls.hears = () => true;
        t.calls.checkAddressed = async (_, abort) => {
            signal = abort;
            return { outcome: 'send', reason: 'addressed' };
        };
        t.onMessage({
            type: 'user.turn', sessionId: lane.sessionId, epoch: lane.epoch, participantId: 'alice',
            turnId: '1-1', text: 'Nora', audioMs: 700, outcome: 'final',
        });
        if (why === 'stop') {
            t.choose('alice', 'talk', 'stop');
            t.ack('alice');
            t.choose('alice', 'talk', 'keep');
            t.ack('alice');
        } else {
            spent = true;
            t.calls.listeningChanged();
            spent = false;
            t.calls.listeningChanged();
        }
        await Promise.resolve();
        expect(signal.aborted).toBe(true);
        expect(add).not.toHaveBeenCalled();
        expect(t.calls.acceptSpoken(SPACE, 'alice', '1-1', 'Nora')).toBe('unknown');
    });

    it('charges rejected group audio once, skips ignored context and never charges stopped or solo audio', () => {
        const add = vi.fn();
        const t = setup(true, { isSpent: () => false, add, check: async () => undefined });
        t.aliceThenBob();
        const lane = t.sent.find((m) => m.type === 'lane.open') as Extract<ToWorker, { type: 'lane.open' }>;
        const say = (turnId: string, text: string) => t.onMessage({
            type: 'user.turn', sessionId: lane.sessionId, epoch: lane.epoch, participantId: 'alice', turnId, text, audioMs: 700, outcome: 'final',
        });
        const decision = vi.fn(() => ({ outcome: 'clear', reason: 'not_addressed' } as const));
        t.calls.checkAddressed = decision;
        t.calls.replyFacts = vi.fn(() => ({ askedQuestion: true, secondsSinceReply: 8 }));
        t.calls.botName = 'Nora';
        say('ignored', 'earlier private words');
        expect(t.calls.replyFacts).not.toHaveBeenCalled();
        expect(decision).not.toHaveBeenCalled();
        t.calls.hears = () => true;
        say('named', 'Nora has a new bag.');
        say('named', 'Nora has a new bag.');
        expect(decision).toHaveBeenCalledTimes(1);
        expect(decision).toHaveBeenCalledWith({
            line: 'Nora has a new bag.', brickName: 'Nora', people: 2, askedQuestion: true, secondsSinceReply: 8,
        }, expect.any(AbortSignal));
        expect(add.mock.calls).toEqual([[700], [700]]);
        t.choose('alice', 'talk', 'stop');
        say('stopped', 'Nora');
        expect(decision).toHaveBeenCalledTimes(1);
        t.ack('alice');
        t.calls.spaceUserLeft(SPACE, 'bob');
        say('alone', 'Nora');
        // Alone with the bot the line is still checked (others may be beside them), and it is not charged
        expect(decision).toHaveBeenCalledTimes(2);
        expect(decision).toHaveBeenLastCalledWith(expect.objectContaining({ people: 1 }), expect.any(AbortSignal));
        expect(add.mock.calls).toEqual([[700], [700]]);
    });
});
