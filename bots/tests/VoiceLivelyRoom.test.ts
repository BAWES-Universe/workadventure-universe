/**
 * The bot keeps its place when friends talk: what the bot server does with each line while it has the floor. It says of
 * each line whether the reply held for it stops or goes on, holds a ready answer for a quiet moment, and reads a few whole
 * lines by their words. Made-up lines, a bot called Nova, a worker that is a list of messages.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrivateEventPusherToFront } from '@workadventure/messages';
import { VoiceCalls, type GameSide, type LinkHandlers } from '../voice/VoiceCalls';
import { BotSpeech, type TurnDecision } from '../voice/BotSpeech';
import { spokenVersion } from '../voice/SpokenText';
import { isGoAhead, isKeepGoing, isSmallTalk, isStopLine } from '../voice/LineWords';
import { PlayedWords, KEEP_MS } from '../voice/PlayedWords';
import { DEFAULT_REPLY_LIMITS } from '../voice/settings';
import { PLAYBACK_VERDICT, SAY_ONLY_FOR, type FromWorker, type ToWorker, type VoiceDraft } from '../voice/protocol';
import type { VoiceLink } from '../voice/VoiceLink';
import type { AddressDecision } from '../voice/AddressedSpeech';

const SPACE = 'proximity-1';
const BOT = 'room_9';
const AMAL = 'room_7';
const SAMI = 'room_8';
const REPLY = 'The garden opens at nine. Bring your own gloves and a hat. The shed key is under the blue pot by the door.';
const id = (n: number) => `bot-b1-player-7-0000000${n}-aaaa-bbbb-cccc-dddddddddddd`;

const send: AddressDecision = { outcome: 'send', reason: 'addressed' };
const clear: AddressDecision = { outcome: 'clear', reason: 'not_addressed' };
const unsure: AddressDecision = { outcome: 'review', reason: 'uncertain' };

function room(options: { features?: string[]; decision?: AddressDecision | Promise<AddressDecision> } = {}) {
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
    calls.botName = 'Nova';
    calls.canPostSpeech = () => true;
    calls.sideTalkCheck = () => true;
    const decisions = { next: options.decision ?? clear };
    calls.checkAddressed = vi.fn(() => decisions.next);
    const facts = { askedQuestion: false };
    calls.replyFacts = () => ({ askedQuestion: facts.askedQuestion, secondsSinceReply: 3 });

    const speech = new BotSpeech(calls, DEFAULT_REPLY_LIMITS);
    calls.replyBusy = (space) => speech.busy(space);
    calls.onGoAhead = (space) => speech.goAhead(space);
    calls.onKeepGoing = (space, segmentId, rest) => speech.sayRest(space, segmentId, rest);
    calls.onAudience = (space) => speech.audience(space);
    calls.onUnplayed = (space, segmentId) => speech.unplayed(space, segmentId);
    calls.onHeard = (space, segmentId) => speech.heard(space, segmentId);
    calls.onPlayed = (_space, segmentId) => speech.played(segmentId);
    const given: string[] = [];
    calls.unspoken = (_space, turn) => void given.push(turn.turnId);

    const from = (sender: string, event: object) =>
        calls.handlePrivateEvent({
            spaceName: SPACE,
            receiverUserId: BOT,
            sender: { spaceUserId: sender, uuid: `uuid-${sender}`, tags: [], name: 'p' },
            spaceEvent: { event },
        } as unknown as PrivateEventPusherToFront);
    const fromWorker = (m: object) => handlers.onMessage(m as FromWorker);
    calls.spaceUsers(SPACE, [AMAL, SAMI].map((who) => ({ spaceUserId: who, uuid: `uuid-${who}`, tags: [], name: who }) as never));
    const epochs = new Map<string, number>();
    for (const who of [AMAL, SAMI]) from(who, { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: who, initiator: false } });
    const sessionId = (sent.find((m) => m.type === 'session.open') as { sessionId: string }).sessionId;
    fromWorker({ type: 'session.start', sessionId, bubbleId: SPACE, mode: 'talk', engine: { id: 'e', kind: 'ts' }, features: options.features ?? [SAY_ONLY_FOR, PLAYBACK_VERDICT] });
    for (const m of sent) {
        if (m.type !== 'lane.open') continue;
        epochs.set(m.participantId, m.epoch);
        fromWorker({ type: 'participant.join', sessionId, participantId: m.participantId, epoch: m.epoch });
    }

    let turn = 0;
    const base = (who: string) => ({ sessionId, participantId: who, epoch: epochs.get(who)! });
    const start = (who = AMAL) => {
        const turnId = `${epochs.get(who)}-${++turn}`;
        fromWorker({ ...base(who), type: 'user.speech_started', turnId });
        return turnId;
    };
    const end = (turnId: string, text: string, who = AMAL) =>
        fromWorker({ ...base(who), type: 'user.turn', turnId, ...(text ? { outcome: 'final', text } : { outcome: 'cleared' }), audioMs: 1000 });
    const say = async (text: string, who = AMAL) => {
        const turnId = start(who);
        end(turnId, text, who);
        await vi.advanceTimersByTimeAsync(0);
        return turnId;
    };
    const verdicts = (turnId?: string) =>
        sent.flatMap((m) => (m.type === 'playback.verdict' && (turnId === undefined || m.turnId === turnId) ? [m.verdict] : []));
    const says = () => sent.filter((m) => m.type === 'bot.say') as Extract<ToWorker, { type: 'bot.say' }>[];
    const report = (playedMs: number, finished: boolean, reason?: string, segmentId = says().at(-1)!.segmentId, totalMs = 7000) =>
        fromWorker({ type: 'playback.progress', sessionId, segmentId, playedMs, totalMs, finished, interrupted: finished && reason !== 'completed', ...(reason ? { reason } : {}) });
    /** A reply being heard, this far in. */
    const speaking = (playedMs = 1000, text = REPLY) => {
        speech.final(SPACE, id(1), text);
        report(playedMs, false);
    };
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    const posted = () => drafts.filter((d) => d.state === 'final' || d.state === 'confirmed').map((d) => d.text);
    return { calls, speech, sent, drafts, decisions, facts, given, start, end, say, verdicts, says, report, speaking, wait, posted, sessionId };
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    vi.setSystemTime(new Date('2027-01-01T10:00:00Z'));
});
afterEach(() => {
    vi.useRealTimers();
});

describe('the words read as a whole line', () => {
    it.each(['stop', 'Stop!', 'Nova, stop', 'stop Nova', 'hey Nova stop', 'wait', 'بس', 'كفاية', 'Nova بس', 'يا Nova كفاية', 'وقف', 'okay stop'])('a stop: %s', (line) => {
        expect(isStopLine('Nova', line)).toBe(true);
    });
    it.each(['Wait, what about dinner?', 'stop the music tonight', 'بس أنا جاي', 'Nova', 'the bus stop', 'كفاية علينا اليوم'])('not a stop: %s', (line) => {
        expect(isStopLine('Nova', line)).toBe(false);
    });
    it('go ahead and keep going, with or without the name', () => {
        for (const line of ['go ahead', 'Go ahead, Nova.', 'تفضل', 'Nova تفضل']) expect(isGoAhead('Nova', line), line).toBe(true);
        for (const line of ['keep going', 'Nova, go on', 'continue', 'كمل', 'كمل يا Nova']) expect(isKeepGoing('Nova', line), line).toBe(true);
        for (const line of ['go ahead and book it', 'we should keep going home', 'كمل الأكل']) expect(isGoAhead('Nova', line) || isKeepGoing('Nova', line), line).toBe(false);
    });
    it('small words and laughter', () => {
        for (const line of ['yeah', 'Mm.', 'mhm', 'uh-huh', 'okay ok', 'right', 'إي', 'إيه', 'أوكي', 'تمام', 'زين', 'صح', 'والله', 'haha', 'ههههه'])
            expect(isSmallTalk(line), line).toBe(true);
        for (const line of ['yes', 'right?', 'yeah book it', 'no', 'تمام احجز', '']) expect(isSmallTalk(line), line).toBe(false);
    });
});

describe('each line gets a verdict', () => {
    it.each([
        ['side talk', clear, 'did you see the match', 'go_on'],
        ['side talk in Arabic', clear, 'شفت المباراة أمس', 'go_on'],
        ['a line that waits for a yes', unsure, 'can you open the door', 'go_on'],
        ['a check that is down', { outcome: 'review', reason: 'unavailable' } as const, 'can you open the door', 'go_on'],
        ['a line for the bot', send, 'what about dinner', 'stop'],
        ['a line for the bot in Arabic', send, 'وش رايك بالعشا', 'stop'],
        ['a stop, whatever the check says', clear, 'Nova, stop', 'stop'],
        ['a stop in Arabic', clear, 'بس', 'stop'],
    ])('%s', async (_name, decision, line, verdict) => {
        const t = room({ decision });
        t.speaking();
        const turnId = await t.say(line);
        expect(t.verdicts(turnId)[0]).toBe(verdict);
    });

    it('a lost or empty line goes on, and a line nothing checks is for the bot', async () => {
        const t = room();
        t.speaking();
        expect(t.verdicts(await t.say(''))).toEqual(['go_on']);
        t.calls.sideTalkCheck = () => false;
        expect(t.verdicts(await t.say('the weather is nice'))).toEqual(['stop']);
    });

    it('a slow check gives no verdict until it answers', async () => {
        let answer!: (decision: AddressDecision) => void;
        const t = room({ decision: new Promise<AddressDecision>((resolve) => (answer = resolve)) });
        t.speaking();
        const turnId = await t.say('did you see the match');
        await t.wait(10_000);
        expect(t.verdicts(turnId)).toEqual([]);
        answer(clear);
        await t.wait(0);
        expect(t.verdicts(turnId)).toEqual(['go_on']);
    });

    it('an unsure line later sent by a yes stops the reply then', async () => {
        const t = room({ decision: unsure });
        t.speaking();
        const line = await t.say('can you open the door');
        const yes = await t.say('Nova, yes');
        expect(t.verdicts(line)).toEqual(['go_on', 'stop']);
        expect(t.verdicts(yes)).toEqual(['stop']);
    });

    it('a worker from before is told no verdict', async () => {
        const t = room({ features: [SAY_ONLY_FOR], decision: send });
        expect(t.sent.find((m) => m.type === 'session.open')).toMatchObject({ judges: true });
        t.speaking();
        await t.say('what about dinner');
        expect(t.verdicts()).toEqual([]);
    });
});

describe('a ready answer waits for a quiet moment', () => {
    it('is said after 0.7 s of quiet from everyone, once', async () => {
        const t = room();
        const amal = t.start(AMAL);
        expect(t.speech.final(SPACE, id(1), 'The garden opens at nine.')).toBe('waiting');
        const sami = t.start(SAMI);
        t.end(amal, 'did you see the match');
        await t.wait(2000);
        expect(t.says()).toEqual([]);
        t.end(sami, 'شفت المباراة أمس', SAMI);
        await t.wait(600);
        expect(t.says()).toEqual([]);
        await t.wait(200);
        expect(t.says()).toHaveLength(1);
        expect(t.speech.final(SPACE, id(1), 'The garden opens at nine.')).toBe('again');
        expect(t.given).toEqual([]);
    });

    it.each(['what about dinner', 'وش رايك بالعشا'])('is dropped by a new line that goes to the bot: %s', async (line) => {
        const t = room({ decision: send });
        const first = t.start();
        t.speech.final(SPACE, id(1), 'The garden opens at nine.');
        await t.wait(100);
        t.end(first, line);
        await t.wait(2000);
        expect(t.says()).toEqual([]);
        expect(t.given).toEqual([id(1)]);
    });

    it('stays in the chat after 20 s, and what was counted is given back once', async () => {
        const t = room();
        t.start();
        t.speech.final(SPACE, id(1), 'The garden opens at nine.');
        await t.wait(19_900);
        expect(t.given).toEqual([]);
        await t.wait(30_000);
        expect(t.says()).toEqual([]);
        expect(t.given).toEqual([id(1)]);
    });

    it.each(['go ahead', 'Nova, go ahead', 'تفضل'])('is said at once for "%s"', async (line) => {
        const t = room();
        t.start(SAMI);
        t.speech.final(SPACE, id(1), 'The garden opens at nine.');
        await t.say(line);
        expect(t.says()).toHaveLength(1);
        expect(t.posted()).toEqual([]);
    });

    it('is not said after the person is done talking, or a second voice bot arrives', () => {
        for (const ending of [(t: ReturnType<typeof room>) => t.speech.endFor(SPACE, 7), (t: ReturnType<typeof room>) => t.speech.crowded(SPACE), (t: ReturnType<typeof room>) => t.speech.spaceLeft(SPACE)]) {
            const t = room();
            t.start();
            t.speech.final(SPACE, id(1), 'The garden opens at nine.');
            ending(t);
            expect(t.given).toEqual([id(1)]);
            expect(t.speech.busy(SPACE)).toBe(false);
        }
    });
});

describe('small words while the bot has the floor', () => {
    it.each(['yeah', 'mm', 'uh huh', 'okay', 'إي', 'تمام', 'والله', 'hahaha', 'هههه'])('"%s" neither stops it nor is sent', async (line) => {
        const t = room({ decision: send });
        t.speaking();
        const turnId = await t.say(line);
        expect(t.verdicts(turnId)).toEqual(['go_on']);
        expect(t.posted()).toEqual([]);
    });

    it('is handled as before once the bot is not speaking', async () => {
        const t = room({ decision: send });
        await t.say('yeah');
        expect(t.posted()).toEqual(['yeah']);
    });

    it.each(['The shed is open. Shall I book it?', 'تبي أحجز لك؟'])('is handled as before after the bot asked: %s', async (question) => {
        const t = room({ decision: send });
        t.speaking(1000, question);
        expect(t.verdicts(await t.say('تمام'))).toEqual(['stop']);
        expect(t.posted()).toEqual(['تمام']);
    });

    it('is handled as before while something waits for approval', async () => {
        const t = room({ decision: send });
        t.calls.actionAskStands = () => true;
        t.speaking();
        await t.say('okay');
        expect(t.posted()).toEqual(['okay']);
    });
});

describe("the bot's own voice heard back", () => {
    it.each([
        [REPLY, 'bring your own gloves and a hat'],
        [REPLY, 'bring you own gloves and a hat'],
        ['تفتح الحديقة الساعة تسعة. جيب معك قفازات وقبعة من البيت.', 'جيب معك قفازات وقبعة'],
    ])('is dropped and never a stop (%#)', async (reply, heard) => {
        const t = room({ decision: send });
        t.speaking(4000, reply);
        const turnId = await t.say(heard);
        expect(t.verdicts(turnId)).toEqual(['go_on']);
        expect(t.posted()).toEqual([]);
    });

    it.each(['your own gloves', 'should I bring gloves or a coat', 'gloves your bring hat own and'])('a shorter or looser match is judged like any line: %s', async (line) => {
        const t = room({ decision: send });
        t.speaking(4000);
        expect(t.verdicts(await t.say(line))).toEqual(['stop']);
    });

    it('only what was played just now counts', () => {
        const played = new PlayedWords(() => 0);
        played.said(SPACE, 's1', `${REPLY} ${'Then we water the beans and rest. '.repeat(6)}`);
        played.progress('s1', 20_000, 22_000, false);
        expect(played.echo(SPACE, 'the garden opens at nine', 0)).toBe(false);
        expect(played.echo(SPACE, 'we water the beans and rest', 0)).toBe(true);
        // With no known start it is not taken as an echo
        expect(played.echo(SPACE, 'we water the beans and rest', undefined)).toBe(false);
    });

    const CHOICES = [
        ['Do you want the hotel by the sea or the one downtown?', 'the hotel by the sea'],
        ['تبي الفندق اللي على البحر ولا اللي في وسط البلد؟', 'الفندق اللي على البحر'],
    ];
    const STATEMENTS = [
        ['I booked the hotel by the sea for you.', 'the hotel by the sea'],
        ['حجزت لك الفندق اللي على البحر.', 'الفندق اللي على البحر'],
    ];

    it.each(CHOICES)('an answer in the words of the question goes through, said after it (%#)', async (question, answer) => {
        const t = room({ decision: send });
        t.speaking(3000, question);
        t.report(7000, true, 'completed');
        await t.wait(100);
        await t.say(answer);
        expect(t.posted()).toEqual([answer]);
    });

    it.each(CHOICES)('and said over its end (%#)', async (question, answer) => {
        const t = room({ decision: send });
        t.speaking(6500, question);
        const turnId = t.start();
        await t.wait(300);
        t.report(7000, true, 'completed');
        await t.wait(1000);
        t.end(turnId, answer);
        await t.wait(0);
        expect(t.verdicts(turnId)).toEqual(['stop']);
        expect(t.posted()).toEqual([answer]);
    });

    it.each(STATEMENTS)('a line begun a second after a statement ended goes through (%#)', async (statement, line) => {
        const t = room({ decision: send });
        t.speaking(3000, statement);
        t.report(7000, true, 'completed');
        await t.wait(1000);
        await t.say(line);
        expect(t.posted()).toEqual([line]);
    });

    it.each(STATEMENTS)('an echo begun during a statement but finished after it is still dropped (%#)', async (statement, line) => {
        const t = room({ decision: send });
        t.speaking(6500, statement);
        const turnId = t.start();
        await t.wait(300);
        t.report(7000, true, 'completed');
        await t.wait(6000);
        t.end(turnId, line);
        await t.wait(0);
        expect(t.posted()).toEqual([]);
    });
});

describe('keep going', () => {
    it.each(['keep going', 'Nova, go on', 'continue', 'كمل'])('"%s" says the rest from the last phrase, not counted again', async (line) => {
        const t = room();
        t.speaking(3000);
        t.report(3000, true, 'barge_in');
        const turnId = await t.say(line);
        expect(t.says().at(-1)!.text).toBe('Bring your own gloves and a hat. The shed key is under the blue pot by the door.');
        expect(t.verdicts(turnId)).toEqual(['go_on']);
        expect(t.posted()).toEqual([]);
        // The rest never heard gives nothing back: the reply was heard in part
        t.report(0, true, 'lane_loss');
        expect(t.given).toEqual([]);
    });

    it('also after a stop said out loud, which asks nothing of the bot', async () => {
        const t = room({ decision: send });
        t.speaking(3000);
        await t.say('Nova, stop');
        t.report(3000, true, 'barge_in');
        await t.say('keep going');
        expect(t.says()).toHaveLength(2);
    });

    it('not after something else was sent to the bot, nor two minutes on', async () => {
        const asked = room({ decision: send });
        asked.speaking(3000);
        await asked.wait(1);
        await asked.say('what about dinner');
        asked.report(3000, true, 'barge_in');
        await asked.say('keep going');
        expect(asked.says()).toHaveLength(1);

        const late = room();
        late.speaking(3000);
        late.report(3000, true, 'barge_in');
        await late.wait(KEEP_MS + 1);
        await late.say('keep going');
        expect(late.says()).toHaveLength(1);
    });

    it('while the reply is only held, "go on" lets it go on', async () => {
        const t = room({ decision: send });
        t.speaking();
        expect(t.verdicts(await t.say('go on'))).toEqual(['go_on']);
        expect(t.posted()).toEqual([]);
    });
});

describe('the rest of a reply, asked about again', () => {
    const REST = 'Bring your own gloves and a hat. The shed key is under the blue pot by the door.';
    /** A reply stopped part-way; from here on the bot is asked before it speaks. */
    const stopped = () => {
        const t = room();
        t.speaking(3000);
        t.report(3000, true, 'barge_in');
        const answers: ((decision: TurnDecision) => void)[] = [];
        Object.assign(t.calls, { beforeSpeaking: () => new Promise<TurnDecision>((resolve) => answers.push(resolve)) });
        const answer = async (decision: TurnDecision) => {
            answers.shift()!(decision);
            await t.wait(0);
        };
        return { ...t, answer };
    };
    /** The rest waits for the bubble's audio to be set up again. */
    const parked = async () => {
        const t = stopped();
        await t.say('keep going');
        await t.answer({ action: 'wait' });
        return t;
    };

    it('is dropped when a line went to the bot meanwhile', async () => {
        const t = stopped();
        await t.say('keep going');
        t.decisions.next = send;
        await t.wait(10);
        await t.say('what about dinner');
        await t.answer({ action: 'speak' });
        expect(t.says()).toHaveLength(1);
    });

    it('is said with the limits of the decision', async () => {
        const t = stopped();
        await t.say('keep going');
        await t.answer({ action: 'speak', limits: { maxSeconds: 5, maxChars: 40 } });
        expect(t.says()[1].maxMs).toBe(5000);
        expect(t.says()[1].text).toBe(spokenVersion(REST, 40));
    });

    it('on "wait", only the rest is said when the audio is back, once', async () => {
        const t = await parked();
        expect(t.says()).toHaveLength(1);
        t.speech.audience(SPACE);
        await t.answer({ action: 'speak' });
        t.speech.audience(SPACE);
        expect(t.says().slice(1).map((s) => s.text)).toEqual([REST]);
        expect(t.given).toEqual([]);
    });

    it('asked for again while it waits, it is said once', async () => {
        const t = await parked();
        await t.say('keep going');
        await t.answer({ action: 'speak' });
        t.speech.audience(SPACE);
        expect(t.says()).toHaveLength(2);
    });

    it.each<[string, (t: Awaited<ReturnType<typeof parked>>) => unknown]>([
        ['another bot arrives', (t) => t.speech.crowded(SPACE)],
        ['their person is done', (t) => t.speech.endFor(SPACE, 7)],
        ['the bot leaves', (t) => t.speech.spaceLeft(SPACE)],
        ['nobody comes', (t) => t.wait(DEFAULT_REPLY_LIMITS.greetingWaitSeconds * 1000)],
    ])('a waiting rest is let go when %s, and nothing is given back', async (_name, end) => {
        const t = await parked();
        await end(t);
        t.speech.audience(SPACE);
        expect(t.says()).toHaveLength(1);
        expect(t.given).toEqual([]);
    });
});

describe('keep going, once the rest has been said', () => {
    const REST = 'Bring your own gloves and a hat. The shed key is under the blue pot by the door.';
    const stopped = (options?: Parameters<typeof room>[0]) => {
        const t = room(options);
        t.speaking(3000);
        t.report(3000, true, 'barge_in');
        return t;
    };

    it('still says it after a stop that the bot answered with a short line of its own', async () => {
        const t = room({ decision: send });
        t.speaking(3000);
        await t.say('Nova, stop');
        t.report(3000, true, 'barge_in');
        await t.wait(1000);
        t.speech.final(SPACE, id(2), 'Okay.');
        t.report(500, true, 'completed', undefined, 500);
        await t.say('keep going');
        expect(t.says().map((s) => s.text)).toEqual([REPLY, 'Okay.', REST]);
    });

    it('is not said again once heard to its end, and the line is then a line like any', async () => {
        const t = stopped();
        await t.say('keep going');
        t.report(5000, true, 'completed', undefined, 5000);
        t.decisions.next = send;
        await t.say('keep going');
        expect(t.says()).toHaveLength(2);
        expect(t.posted()).toEqual(['keep going']);
    });

    it('goes on with the rest when that is stopped too', async () => {
        const t = stopped();
        await t.say('keep going');
        t.report(4000, true, 'barge_in', undefined, 5000);
        await t.say('keep going');
        expect(t.says().at(-1)!.text).toBe('The shed key is under the blue pot by the door.');
    });

    it('can be asked for again when it was never heard', async () => {
        const t = stopped();
        await t.say('keep going');
        t.report(0, true, 'lane_loss');
        await t.say('keep going');
        expect(t.says().map((s) => s.text)).toEqual([REPLY, REST, REST]);
    });
});
