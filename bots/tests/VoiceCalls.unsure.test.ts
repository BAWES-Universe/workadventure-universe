/**
 * A spoken line the check was not sure was for the bot (approved 31 December 2026): it waits on a private card, "name, yes"
 * sends it with no tap, and the bot asks "Was that for me?" only when nobody else would hear it and no card is in sight.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrivateEventPusherToFront } from '@workadventure/messages';
import { ANSWER_MS, REVIEW_TTL_MS, VOICE_SIGN_MS, VoiceCalls, type GameSide, type LinkHandlers } from '../voice/VoiceCalls';
import { SAY_ONLY_FOR, type FromWorker, type ToWorker, type VoiceDraft } from '../voice/protocol';
import { namedAnswer, plainAnswer } from '../voice/UnsureAnswer';
import type { VoiceLink } from '../voice/VoiceLink';
import type { AddressDecision } from '../voice/AddressedSpeech';

const SPACE = 'proximity-1';
const BOT = 'room_9';
const KHALID = 'room_7';
const LINE = 'can you open the door';

const unsure: AddressDecision = { outcome: 'review', reason: 'uncertain' };
const yes: AddressDecision = { outcome: 'send', reason: 'addressed' };
const no: AddressDecision = { outcome: 'clear', reason: 'not_addressed' };

function room(options: { people?: string[]; decision?: AddressDecision; cardInView?: boolean | 'unsaid' } = {}) {
    const sent: ToWorker[] = [];
    const drafts: VoiceDraft[] = [];
    let handlers!: LinkHandlers;
    const link: VoiceLink = { isUp: () => true, send: (message) => (sent.push(message), true), close: vi.fn() };
    const gameSide: GameSide = {
        botSpaceUserId: () => BOT,
        sendSignal: () => undefined,
        sendDisconnect: () => undefined,
        sendStart: () => undefined,
        sendDraft: (_space, _to, draft) => drafts.push(draft),
        sendStatus: () => undefined,
    };
    const calls = new VoiceCalls('bot-1', gameSide, (h) => ((handlers = h), link));
    calls.botName = 'Nora';
    calls.canPostSpeech = () => true;
    calls.sideTalkCheck = () => true;
    const decisions = { next: options.decision ?? unsure };
    calls.checkAddressed = vi.fn(() => decisions.next);
    const why: string[] = [];
    calls.onAddressDecision = (reason) => why.push(reason);

    const from = (sender: string, event: object) =>
        calls.handlePrivateEvent({
            spaceName: SPACE,
            receiverUserId: BOT,
            sender: { spaceUserId: sender, uuid: `uuid-${sender}`, tags: [], name: 'p' },
            spaceEvent: { event },
        } as unknown as PrivateEventPusherToFront);
    const fromWorker = (m: object) => handlers.onMessage(m as FromWorker);
    const people = options.people ?? [KHALID];
    calls.spaceUsers(SPACE, people.map((id) => ({ spaceUserId: id, uuid: `uuid-${id}`, tags: [], name: id }) as never));
    from(KHALID, { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: KHALID, initiator: false } });
    const sessionId = (sent.find((m) => m.type === 'session.open') as { sessionId: string }).sessionId;
    fromWorker({ type: 'session.start', sessionId, bubbleId: SPACE, mode: 'talk', engine: { id: 'e', kind: 'ts' }, features: [SAY_ONLY_FOR] });
    const epoch = (sent.find((m) => m.type === 'lane.open') as { epoch: number }).epoch;
    fromWorker({ type: 'participant.join', sessionId, participantId: KHALID, epoch });

    let turn = 0;
    const base = { sessionId, participantId: KHALID, epoch };
    const start = () => {
        const turnId = `${epoch}-${++turn}`;
        fromWorker({ ...base, type: 'user.speech_started', turnId });
        return turnId;
    };
    const end = (turnId: string, text: string) => fromWorker({ ...base, type: 'user.turn', turnId, outcome: 'final', text, audioMs: 1000 });
    const say = (text: string) => {
        const turnId = start();
        end(turnId, text);
        return turnId;
    };
    const inView = options.cardInView ?? false;
    /** A line the check is not sure of, with their game saying whether its card can be seen. */
    const wait = (text = LINE) => {
        const turnId = say(text);
        if (inView !== 'unsaid') from(KHALID, { $case: 'voiceModeChoice', voiceModeChoice: { cardSeenTurn: turnId, cardInView: inView } });
        return turnId;
    };
    // A confirmed line goes from the words their own card shows, so the message carries none: they are the review's
    const sentLines = () => drafts.filter((d) => d.state === 'final' || d.state === 'confirmed')
        .map((d) => [d.state, d.text || drafts.find((r) => r.state === 'review' && r.turnId === d.turnId)?.text]);
    const asks = () => sent.filter((m) => m.type === 'bot.say') as Extract<ToWorker, { type: 'bot.say' }>[];
    /** The question was heard to its end. */
    const askHeard = async (playedMs = 900) => {
        await vi.advanceTimersByTimeAsync(0);
        const segmentId = asks().at(-1)!.segmentId;
        fromWorker({ type: 'playback.progress', sessionId, segmentId, playedMs, totalMs: 900, finished: true, interrupted: false });
    };
    const of = (turnId: string) => drafts.filter((d) => d.turnId === turnId).map((d) => d.state);
    return { calls, drafts, sent, why, decisions, from, fromWorker, start, end, say, wait, sentLines, asks, askHeard, of, sessionId };
}

/** Long enough that nothing has been heard for a while, so the bot may ask. */
const quiet = () => vi.advanceTimersByTimeAsync(2_000);
/** A line is sent only after its access is looked at again. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2027-01-01T10:00:00Z'));
});
afterEach(() => {
    vi.useRealTimers();
});

describe('"name, yes" sends the waiting line', () => {
    it.each(['Nora, yes', 'Yes Nora.', 'Nora, that was for you', 'yeah Nora', 'نعم يا Nora'])('%s sends it once, as it was said', async (answer) => {
        const t = room();
        const turnId = t.wait();
        expect(t.drafts.at(-1)).toEqual({ turnId, state: 'review', text: LINE, reason: 'uncertain', byVoice: true });
        // The same words arrive twice, before and after the line has gone
        t.say(answer);
        t.say(answer);
        await settle();
        expect(t.sentLines()).toEqual([['confirmed', LINE]]);
        expect(t.drafts.find((d) => d.state === 'confirmed')).toMatchObject({ turnId, reason: 'voice' });
        expect(t.calls.acceptSpoken(SPACE, KHALID, turnId, LINE)).toBe('reviewed');
        // The yes is not a line of its own, and the check never reads it
        expect(t.calls.checkAddressed).toHaveBeenCalledTimes(1);
        t.say(answer);
        await settle();
        expect(t.sentLines()).toEqual([['confirmed', LINE]]);
    });

    it.each(['yes', 'Nora, yes?', 'Nora open it', 'Nora, stop', 'ok', 'Yes, Nora is great', 'Nora, I was wondering about lunch'])('%s is not that answer', (text) => {
        const t = room();
        t.wait();
        t.decisions.next = no;
        t.say(text);
        expect(t.sentLines()).toEqual([]);
    });

    it('sends what followed the yes as a line of its own, after the one that waited', async () => {
        const t = room();
        t.wait();
        t.decisions.next = yes;
        t.say('Nora yes, and close the window');
        await vi.advanceTimersByTimeAsync(0);
        expect(t.sentLines()).toEqual([['confirmed', LINE], ['final', 'and close the window']]);
    });

    it('leaves the line for a tap once the bot has asked something of its own: the yes is that question\'s', async () => {
        const t = room();
        t.calls.playerIdOf = () => 7;
        const turnId = t.wait();
        t.calls.botReplied(SPACE, 7, true);
        expect(t.drafts.filter((d) => d.turnId === turnId).at(-1)).toMatchObject({ state: 'review', byVoice: false });
        t.decisions.next = yes;
        t.say('Nora, yes');
        await settle();
        expect(t.sentLines()).toEqual([['final', 'Nora, yes']]);
        expect(t.of(turnId).at(-1)).toBe('review');
    });

    it('takes a yes for it again when the bot has since said something that asks nothing', async () => {
        const t = room();
        t.calls.playerIdOf = () => 7;
        t.wait();
        t.calls.botReplied(SPACE, 7, true);
        t.calls.botReplied(SPACE, 7, false);
        t.say('Nora, yes');
        await settle();
        expect(t.sentLines()).toEqual([['confirmed', LINE]]);
    });

    it('"name, no" clears it and sends nothing', () => {
        const t = room();
        const turnId = t.wait();
        t.say('Nora, no');
        expect(t.of(turnId).at(-1)).toBe('cleared');
        expect(t.sentLines()).toEqual([]);
        t.say('Nora, yes');
        expect(t.sentLines()).toEqual([]);
    });

    it('works for twenty seconds while the card cannot be seen, and as long as it shows', async () => {
        const hidden = room();
        hidden.wait();
        vi.advanceTimersByTime(VOICE_SIGN_MS + 1);
        hidden.decisions.next = no;
        hidden.say('Nora, yes');
        expect(hidden.sentLines()).toEqual([]);

        const shown = room({ cardInView: true });
        shown.wait();
        vi.advanceTimersByTime(REVIEW_TTL_MS - 1);
        shown.say('Nora, yes');
        await settle();
        expect(shown.sentLines()).toEqual([['confirmed', LINE]]);
    });

    it('never guesses between two waiting lines', () => {
        const t = room();
        const first = t.wait('open the door');
        const second = t.wait('close the window');
        expect(t.drafts.filter((d) => d.state === 'review').map((d) => [d.turnId, d.byVoice])).toContainEqual([first, false]);
        expect(t.drafts.filter((d) => d.turnId === second).at(-1)).toMatchObject({ byVoice: false });
        t.decisions.next = no;
        t.say('Nora, yes');
        t.say('Nora, no');
        expect(t.sentLines()).toEqual([]);
        expect([t.of(first).at(-1), t.of(second).at(-1)]).toEqual(['review', 'review']);
    });

    it.each(['timeout', 'unavailable', 'invalid_result'] as const)(
        'while the check is %s, a newer line that opens with the name is the one a yes sends',
        async (reason) => {
            const t = room({ decision: { outcome: 'review', reason } });
            const older = t.wait('open the door');
            const named = t.wait('Nora close the window');
            t.say('Nora, yes');
            await settle();
            expect(t.sentLines()).toEqual([['confirmed', 'Nora close the window']]);
            expect(t.of(named)).toContain('confirmed');
            // The other stays on the card, and is now the one a yes sends
            expect(t.drafts.filter((d) => d.turnId === older).at(-1)).toMatchObject({ state: 'review', byVoice: true });
        }
    );

    it.each(['leaving', 'muting', 'changing Brick'])('%s drops the line', (how) => {
        const t = room();
        const turnId = t.wait();
        if (how === 'leaving') t.calls.spaceUserLeft(SPACE, KHALID);
        if (how === 'muting') t.calls.micStopped(SPACE, KHALID);
        if (how === 'changing Brick') t.calls.spaceLeft(SPACE);
        // A Brick that has gone has nobody left to tell
        if (how !== 'changing Brick') expect(t.of(turnId).at(-1)).toBe('cleared');
        t.say('Nora, yes');
        expect(t.sentLines()).toEqual([]);
        expect(t.calls.acceptSpoken(SPACE, KHALID, turnId, LINE)).toBe('unknown');
    });

    it('takes no yes while a card that approves something waits, so one is never taken for the other', () => {
        const t = room();
        t.wait();
        t.calls.actionAskStands = () => true;
        t.decisions.next = yes;
        t.say('Nora, yes');
        // The yes goes on as any line, for that card to read; the waiting line stays
        expect(t.sentLines()).toEqual([['final', 'Nora, yes']]);
    });
});

describe('"Was that for me?"', () => {
    const named = 'Nora open the door';

    it('asks them alone, after two quiet seconds, without the words heard', async () => {
        const t = room();
        t.wait(named);
        await vi.advanceTimersByTimeAsync(1_999);
        expect(t.asks()).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(t.asks()).toEqual([expect.objectContaining({ text: 'Was that for me?', onlyFor: KHALID })]);
        expect(t.why).toContain('asked_aloud');
    });

    it('asks in Arabic about an Arabic line', async () => {
        const t = room();
        t.wait('Nora افتح الباب');
        await quiet();
        expect(t.asks()[0]?.text).toBe('الكلام لي؟');
    });

    it.each([
        ['other players are here', { people: [KHALID, 'room_8'] }, named],
        ['the card is in view', { cardInView: true }, named],
        ['their game has not said whether it is', { cardInView: 'unsaid' as const }, named],
        ['the check is late', { decision: { outcome: 'review', reason: 'timeout' } as const }, named],
        ['the check is down', { decision: { outcome: 'review', reason: 'unavailable' } as const }, named],
        ['the check answered badly', { decision: { outcome: 'review', reason: 'invalid_result' } as const }, named],
        ['the line had no name and no answer was just given', {}, LINE],
    ])('never asks when %s', async (_, options, line) => {
        const t = room(options);
        t.wait(line);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(t.asks()).toEqual([]);
    });

    it('never asks while a reply is being said to them, or a card that approves something waits', async () => {
        for (const hook of ['speakingTo', 'actionAskStands'] as const) {
            const t = room();
            t.calls[hook] = () => true;
            t.wait(named);
            await vi.advanceTimersByTimeAsync(10_000);
            expect(t.asks()).toEqual([]);
        }
    });

    it('does not ask twice in a minute, and not about a line that is no longer fresh', async () => {
        const t = room();
        t.wait(named);
        await quiet();
        await t.askHeard();
        await vi.advanceTimersByTimeAsync(ANSWER_MS);
        t.wait(named);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(t.asks()).toHaveLength(1);
        // Past the minute, and past the life of the line that was never asked about
        await vi.advanceTimersByTimeAsync(REVIEW_TTL_MS);
        t.wait(named);
        await quiet();
        expect(t.asks()).toHaveLength(2);
    });

    it('waits for quiet, and gives up when the talk goes on', async () => {
        const t = room();
        t.wait(named);
        const still = t.start();
        await vi.advanceTimersByTimeAsync(9_000);
        t.end(still, 'so what did you think of the game');
        await vi.advanceTimersByTimeAsync(9_000);
        expect(t.asks()).toEqual([]);
    });

    it.each(['yes', 'yeah', 'إيه', 'نعم', 'أكيد', 'إي أقصدك'])('takes a plain "%s" within six seconds of its end', async (answer) => {
        const t = room();
        t.wait(named);
        await quiet();
        await vi.advanceTimersByTimeAsync(1_000);
        await t.askHeard();
        await vi.advanceTimersByTimeAsync(ANSWER_MS - 100);
        t.say(answer);
        await settle();
        expect(t.sentLines()).toEqual([['confirmed', named]]);
    });

    it('drops the line on "no", and on silence, and never asks a second time', async () => {
        for (const answer of ['no', undefined]) {
            const t = room();
            const turnId = t.wait(named);
            await quiet();
            await t.askHeard();
            if (answer) t.say(answer);
            await vi.advanceTimersByTimeAsync(ANSWER_MS);
            expect(t.of(turnId).at(-1)).toBe('cleared');
            expect(t.sentLines()).toEqual([]);
            expect(t.asks()).toHaveLength(1);
        }
    });

    it('lets a cough pass, and never takes its own question for an answer', async () => {
        const t = room();
        t.wait(named);
        await quiet();
        t.say('Was that for me?');
        await t.askHeard();
        t.say('mm');
        t.say('yes');
        await settle();
        expect(t.sentLines()).toEqual([['confirmed', named]]);
    });

    it('only shows the sign, and asks nothing, when friends were just talking', async () => {
        const t = room();
        t.decisions.next = no;
        t.say('dinner is ready');
        t.decisions.next = unsure;
        const turnId = t.wait(named);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(t.asks()).toEqual([]);
        expect(t.of(turnId).at(-1)).toBe('review');
    });

    it('needs the name for a yes when something else was said since it asked', async () => {
        const t = room();
        const turnId = t.wait(named);
        await quiet();
        await t.askHeard();
        t.decisions.next = no;
        t.say('dinner is ready');
        t.say('yes');
        expect(t.sentLines()).toEqual([]);
        expect(t.of(turnId).at(-1)).toBe('review');
        t.say('Nora, yes');
        await settle();
        expect(t.sentLines()).toEqual([['confirmed', named]]);
    });

    it('gives the question back when nobody heard it', async () => {
        const t = room();
        const turnId = t.wait(named);
        await quiet();
        await t.askHeard(0);
        await vi.advanceTimersByTimeAsync(ANSWER_MS);
        expect(t.of(turnId).at(-1)).toBe('review');
        t.decisions.next = no;
        t.say('yes');
        expect(t.sentLines()).toEqual([]);
    });
});

describe('the words that answer', () => {
    it.each([
        ['Sam, yes', 'yes', ''],
        ['yes, Sam', 'yes', ''],
        ['Sam that was for you', 'yes', ''],
        ['hey Sam, yeah and open it', 'yes', 'and open it'],
        ['Sam, no', 'no', ''],
        ['Sam, yes please', 'yes', ''],
        ['Sam, sure', 'yes', ''],
        ['Sam, yes it was', 'yes', ''],
        ["Sam, no it wasn't", 'no', ''],
        ['طبعا يا Sam', 'yes', ''],
        ['لا يا Sam', 'no', ''],
    ])('%s', (text, answer, rest) => {
        expect(namedAnswer('Sam', text)).toEqual({ answer, rest });
    });

    it('hears a name written in the other script', () => {
        expect(namedAnswer('Brick', 'نعم يا بريك')).toEqual({ answer: 'yes', rest: '' });
        expect(namedAnswer('Brick', 'بريك، نعم')).toEqual({ answer: 'yes', rest: '' });
        expect(namedAnswer('Brick', 'نعم يا برق')).toBeUndefined();
    });

    it.each(['yes', 'Sam', 'Sam, yes?', 'Sam, no more music', 'Sandy yes', 'say yes to Sam please', 'Yes, Sam is great', 'Sam, sure thing let us go'])('%s is not one', (text) => {
        expect(namedAnswer('Sam', text)).toBeUndefined();
    });

    it('reads a whole plain answer only', () => {
        expect(['Yes.', 'no thanks', 'um', 'yes I think the door is open'].map(plainAnswer)).toEqual(['yes', 'no', 'filler', undefined]);
    });
});

describe('a finished line still being judged when the audio path changes', () => {
    const offered = (turnId: string) => ({ turnId, state: 'lost', text: LINE, reason: 'path' });
    const never = () => new Promise<never>(() => undefined);
    const paths: [string, (t: ReturnType<typeof room>) => void][] = [
        ['the bubble moves to a LiveKit room', (t) => t.from(BOT, { $case: 'livekitInvitationMessage', livekitInvitationMessage: { serverUrl: 'wss://x.test', token: 't' } })],
        ['their connection is opened again', (t) => t.from(KHALID, { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: KHALID, initiator: false } })],
        ['the worker forgets the bubble', (t) => t.fromWorker({ type: 'error', sessionId: t.sessionId, code: 'no_session' })],
        ['the worker is lost', (t) => t.calls.linkDown()],
    ];

    it.each(paths)('is offered back when %s, while access is asked', async (_name, change) => {
        const t = room();
        t.calls.canPostSpeech = never;
        const turnId = t.say(LINE);
        change(t);
        await settle();
        expect(t.drafts.filter((d) => d.turnId === turnId).at(-1)).toEqual(offered(turnId));
        expect(t.sentLines()).toEqual([]);
    });

    it.each(paths)('is offered back when %s, while who it is for is decided, and a late answer sends nothing', async (_name, change) => {
        const t = room();
        let answer!: (decision: AddressDecision) => void;
        t.calls.checkAddressed = () => new Promise<AddressDecision>((resolve) => (answer = resolve));
        const turnId = t.say(LINE);
        await settle();
        change(t);
        answer(yes);
        await settle();
        expect(t.drafts.filter((d) => d.turnId === turnId).at(-1)).toEqual(offered(turnId));
        expect(t.sentLines()).toEqual([]);
        expect(t.calls.acceptSpoken(SPACE, KHALID, turnId, LINE)).toBe('new');
    });

    it.each(paths)('is offered back when %s, after a tap on Send while access is asked again', async (_name, change) => {
        const t = room();
        const turnId = t.wait();
        let allow!: (allowed: boolean) => void;
        t.calls.canPostSpeech = () => new Promise<boolean>((resolve) => (allow = resolve));
        t.from(KHALID, { $case: 'voiceModeChoice', voiceModeChoice: { confirmVoiceTurn: turnId } });
        change(t);
        allow(true);
        await settle();
        expect(t.drafts.filter((d) => d.turnId === turnId).at(-1)).toEqual(offered(turnId));
        expect(t.sentLines()).toEqual([]);
        expect(t.calls.acceptSpoken(SPACE, KHALID, turnId, LINE)).toBe('reviewed');
    });

    it('is not given to someone else who has their place by then', async () => {
        const t = room();
        t.calls.canPostSpeech = never;
        const turnId = t.say(LINE);
        t.calls.spaceUsers(SPACE, [{ spaceUserId: KHALID, uuid: 'uuid-other', tags: [], name: 'o' } as never]);
        t.calls.linkDown();
        await settle();
        expect(t.drafts.filter((d) => d.turnId === turnId && d.state === 'lost')).toEqual([]);
    });

    it('still goes when they turn their microphone off', async () => {
        const t = room();
        t.calls.canPostSpeech = never;
        const turnId = t.say(LINE);
        t.from(KHALID, { $case: 'voiceModeChoice', voiceModeChoice: { mode: 'off' } });
        await settle();
        expect(t.of(turnId).at(-1)).toBe('cleared');
    });
});

describe('a line they chose to send, as it would have expired', () => {
    const sentNearExpiry = async () => {
        const t = room();
        const turnId = t.wait();
        await vi.advanceTimersByTimeAsync(REVIEW_TTL_MS - 1);
        let allow!: (allowed: boolean) => void;
        let fail!: (error: Error) => void;
        t.calls.canPostSpeech = () => new Promise<boolean>((resolve, reject) => ((allow = resolve), (fail = reject)));
        t.from(KHALID, { $case: 'voiceModeChoice', voiceModeChoice: { confirmVoiceTurn: turnId } });
        await vi.advanceTimersByTimeAsync(5_000);
        return { t, turnId, allow: (allowed: boolean) => allow(allowed), fail: () => fail(new Error('down')) };
    };

    it('still goes while access is asked', async () => {
        const { t, allow } = await sentNearExpiry();
        allow(true);
        await settle();
        expect(t.sentLines()).toEqual([['confirmed', LINE]]);
    });

    it.each(['refused', 'failed'])('is dropped when access is %s', async (how) => {
        const { t, turnId, allow, fail } = await sentNearExpiry();
        if (how === 'refused') allow(false);
        else fail();
        await settle();
        expect(t.of(turnId).at(-1)).toBe('cleared');
        t.calls.canPostSpeech = () => true;
        t.from(KHALID, { $case: 'voiceModeChoice', voiceModeChoice: { confirmVoiceTurn: turnId } });
        await settle();
        expect(t.sentLines()).toEqual([]);
    });
});

describe('"Was that for me?" when the audio session ends', () => {
    const asked = async () => {
        const t = room();
        const unspoken = vi.spyOn(t.calls, 'unspoken');
        t.wait('Nora, can you open the door');
        await quiet();
        expect(t.asks()).toHaveLength(1);
        return { t, unspoken, segmentId: t.asks()[0].segmentId };
    };

    it('is not counted when none of it was heard', async () => {
        const { t, unspoken, segmentId } = await asked();
        t.calls.linkDown();
        expect(unspoken).toHaveBeenCalledTimes(1);
        expect(unspoken).toHaveBeenCalledWith(SPACE, expect.objectContaining({ turnId: segmentId }));
    });

    it('stays counted once some of it was heard', async () => {
        const { t, unspoken, segmentId } = await asked();
        t.fromWorker({ type: 'playback.progress', sessionId: t.sessionId, segmentId, playedMs: 300, totalMs: 900, finished: false, interrupted: false });
        t.calls.linkDown();
        expect(unspoken).not.toHaveBeenCalled();
    });
});
