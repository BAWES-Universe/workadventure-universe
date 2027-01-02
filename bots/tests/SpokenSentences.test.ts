import { describe, expect, it, vi } from 'vitest';
import type { PrivateEventPusherToFront } from '@workadventure/messages';
import { BotSpeech } from '../voice/BotSpeech';
import { VoiceCalls, type LinkHandlers } from '../voice/VoiceCalls';
import { SAY_ONLY_FOR, SAY_SENTENCES, type ToWorker } from '../voice/protocol';

const space = 'Cobalt';
const reader = 'Cobalt_8';
const reply = 'bot-Quartz-player-8-shore';
const words = 'First, open the box. Then pick a jar.';

function call(features: string[] = [SAY_ONLY_FOR, SAY_SENTENCES]) {
    const sent: ToWorker[] = [];
    let handlers!: LinkHandlers;
    const calls = new VoiceCalls('Quartz', {
        botSpaceUserId: () => 'Cobalt_9',
        sendSignal: vi.fn(), sendDisconnect: vi.fn(), sendStart: vi.fn(), sendDraft: vi.fn(), sendStatus: vi.fn(),
    }, (h) => {
        handlers = h;
        return { isUp: () => true, send: (m) => { sent.push(m); return true; }, close: vi.fn() };
    });
    const speech = new BotSpeech(calls);
    calls.onHeard = (s, id) => speech.heard(s, id);
    calls.onPlayed = (_, id) => speech.played(id);
    calls.onUnplayed = (s, id) => speech.unplayed(s, id);
    calls.onSessionEnded = (s) => speech.sessionEnded(s);
    calls.onCrowded = (s) => speech.crowded(s);
    const giveBack = vi.spyOn(calls, 'unspoken');
    const start = (id: string) => {
        const sender = { spaceUserId: id, uuid: id, name: 'Zim', tags: [] };
        calls.handlePrivateEvent({
            sender, spaceName: space, receiverUserId: 'Cobalt_9',
            spaceEvent: { event: { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: id, initiator: false } } },
        } as unknown as PrivateEventPusherToFront);
        const lane = sent.filter((m) => m.type === 'lane.open').at(-1)!;
        handlers.onMessage({ type: 'session.start', sessionId: lane.sessionId, bubbleId: space, mode: 'talk', features });
        handlers.onMessage({ type: 'participant.join', sessionId: lane.sessionId, participantId: id, epoch: lane.epoch });
        return lane.sessionId;
    };
    const sessionId = start(reader);
    const played = (playedMs: number, finished = true) => handlers.onMessage({
        type: 'playback.progress', sessionId, segmentId: 's1', playedMs, finished, interrupted: false, reason: 'completed',
    });
    const says = () => sent.filter((m): m is Extract<ToWorker, {type: 'bot.say'}> => m.type === 'bot.say');
    return { start, calls, speech, says, sent, giveBack, played, drop: () => handlers.onDown() };
}

describe('one checked turn sent as sentences', () => {
    it('checks one allowance and one combined duration for one reader, with one final progress report', async () => {
        const t = call();
        t.start('Cobalt_7');
        const check = vi.fn(async () => ({ action: 'speak' as const, limits: { maxSeconds: 4 } }));
        Object.assign(t.calls, { beforeSpeaking: check });
        const over = t.speech.onOver = vi.fn();
        expect(t.speech.final(space, reply, words, reader)).toBe('checking');
        await Promise.resolve();
        expect(t.speech.final(space, reply, words, reader)).toBe('again');
        expect(t.says().map((m) => m.text)).toEqual(['First, open the box.', 'Then pick a jar.']);
        expect(t.says().map((m) => m.segmentId)).toEqual(['s1:0:2', 's1:1:2']);
        for (const frame of t.says()) {
            expect(frame.onlyFor).toBe(reader);
            expect(frame.maxMs).toBe(4000);
        }
        expect(check).toHaveBeenCalledTimes(1);
        expect(check).toHaveBeenCalledWith(space, { turnId: reply, playerId: 8 });
        expect(t.calls.stats.spoken).toBe(1);
        t.played(900);
        expect(over).toHaveBeenCalledTimes(1);
        expect(t.giveBack).not.toHaveBeenCalled();
    });

    it('holds a tool acknowledgement and a false save and speaks only the checked correction', () => {
        const t = call();
        t.speech.begin(reply);
        t.speech.hold(space, 8);
        expect(t.speech.final(space, reply, 'Working. I saved it.', reader)).toBe('held');
        expect(t.says()).toEqual([]);
        t.speech.release(space, 8);
        t.speech.final(space, reply + '-checked', 'I saved it. Here you are.\n\nNo new version was saved.', reader);
        expect(t.says().map((m) => m.text)).toEqual(['No new version was saved.']);
    });

    it('retracts all remaining audio on Stop and never refunds a heard reply', () => {
        const t = call();
        t.speech.final(space, reply, words, reader);
        t.played(500, false);
        expect(t.speech.stopReply(space, reply)).toBe(true);
        expect(t.sent.at(-1)).toMatchObject({ type: 'bot.retract', segmentId: 's1' });
        t.drop();
        expect(t.giveBack).not.toHaveBeenCalled();
    });

    it.each([false, true])('discards a disconnected turn without replay, heard = %s', (heard) => {
        const t = call();
        t.speech.final(space, reply, words, reader);
        if (heard) t.played(200, false);
        t.drop();
        t.start(reader);
        expect(t.speech.final(space, reply, words, reader)).toBe('again');
        expect(t.giveBack).toHaveBeenCalledTimes(heard ? 0 : 1);
        expect(t.says()).toHaveLength(2);
    });

    it('keeps a single checked segment against an older worker', () => {
        const t = call([SAY_ONLY_FOR]);
        t.speech.final(space, reply, words, reader);
        expect(t.says()).toHaveLength(1);
        expect(t.says()[0]).toMatchObject({ segmentId: 's1', text: words, onlyFor: reader });
    });
});
