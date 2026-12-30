import { describe, expect, it, vi } from 'vitest';
import type { PrivateEventPusherToFront } from '@workadventure/messages';
import { BotSpeech } from '../voice/BotSpeech';
import { VoiceCalls, type LinkHandlers } from '../voice/VoiceCalls';
import { SAY_EXPRESSION, SAY_ONLY_FOR, SAY_SENTENCES, type ToWorker } from '../voice/protocol';

const space = 'cove';
const reader = 'cove_6';
const answer = 'bot-reef-player-6-shell';

function voice(features: string[]) {
    const frames: ToWorker[] = [];
    let worker!: LinkHandlers;
    const calls = new VoiceCalls('reef', {
        botSpaceUserId: () => 'cove_8', sendSignal: vi.fn(), sendDisconnect: vi.fn(),
        sendStart: vi.fn(), sendDraft: vi.fn(), sendStatus: vi.fn(),
    }, handlers => {
        worker = handlers;
        return { isUp: () => true, send: message => { frames.push(message); return true; }, close: vi.fn() };
    });
    calls.handlePrivateEvent({
        sender: { uuid: 'shell', spaceUserId: reader, name: 'Pebble', tags: [] },
        spaceName: space, receiverUserId: 'cove_8',
        spaceEvent: { event: { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: reader, initiator: false } } },
    } as unknown as PrivateEventPusherToFront);
    const lane = frames.find(frame => frame.type === 'lane.open')!;
    worker.onMessage({ type: 'session.start', sessionId: lane.sessionId, bubbleId: space, mode: 'talk', features });
    worker.onMessage({ type: 'participant.join', sessionId: lane.sessionId, participantId: reader, epoch: lane.epoch });
    const says = () => frames.filter((frame): frame is Extract<ToWorker, { type: 'bot.say' }> => frame.type === 'bot.say');
    return { speech: new BotSpeech(calls), calls, says };
}

describe('speech cue lifetime', () => {
    it('snapshots the checked answer before a delayed permission check, and never sends the marker', async () => {
        const { speech, calls, says } = voice([SAY_SENTENCES, SAY_ONLY_FOR, SAY_EXPRESSION]);
        const check = vi.fn(async () => ({ action: 'speak' as const }));
        Object.assign(calls, { beforeSpeaking: check });
        const first = speech.prepareDelivery(space, 6, 'What happened?');
        const text = first.cue.read('␜The event was cancelled. We can try another day.');
        expect(speech.final(space, answer, text, reader)).toBe('checking');
        first.end();
        const second = speech.prepareDelivery(space, 6, 'Any news?');
        second.cue.read('␝We won!');
        second.end();
        await Promise.resolve();
        expect(check).toHaveBeenCalledTimes(1);
        expect(says().map(m => m.expression)).toEqual(['restrained', 'restrained']);
        expect(says().every(m => m.onlyFor === reader)).toBe(true);
        expect(says().map(m => m.text).join(' ')).toBe('The event was cancelled. We can try another day.');
    });

    it('rejects stale cues and never uses another reader’s cue', () => {
        const { speech, says } = voice([SAY_ONLY_FOR, SAY_EXPRESSION]);
        const other = speech.prepareDelivery(space, 7, 'Any news?');
        other.cue.read('␝We won!');
        const old = speech.prepareDelivery(space, 6, 'Any news?');
        old.cue.read('␜The event was cancelled.');
        old.end();
        speech.final(space, answer, 'The river is quiet.', reader);
        expect(says()).toHaveLength(1);
        expect(says()[0]).not.toHaveProperty('expression');
        other.end();
    });

    it('a worker without this feature receives only the ordinary private checked message', () => {
        const { speech, says } = voice([SAY_ONLY_FOR]);
        const turn = speech.prepareDelivery(space, 6, 'Any news?');
        speech.final(space, answer, turn.cue.read('␝We won!'), reader);
        turn.end();
        expect(says()).toHaveLength(1);
        expect(says()[0]).toMatchObject({ onlyFor: reader, text: 'We won!' });
        expect(says()[0]).not.toHaveProperty('expression');
    });
});
