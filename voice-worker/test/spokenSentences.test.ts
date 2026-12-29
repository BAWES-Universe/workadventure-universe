import { describe, expect, it, vi } from 'vitest';
import { FRAME_MS, TTS_FRAME_SAMPLES } from '../src/audioFormat.ts';
import { ConnectorRegistry, type SpeechConnector } from '../src/connectors.ts';
import { Counters } from '../src/counters.ts';
import type { Lane } from '../src/lane.ts';
import { FakeEars } from '../src/recognizer.ts';
import { Session, type OutgoingMessage } from '../src/session.ts';
import { checkMessage } from '../src/validate.ts';
import type { OutputFrame } from '../src/transport.ts';

const reader = 'Cobalt_8';
const other = 'Cobalt_7';

function audio(maxReplyMs = 60_000, speech?: SpeechConnector) {
    const frames: number[] = [];
    const leak = vi.fn();
    const reports: OutgoingMessage[] = [];
    const generated: string[] = [];
    const playing = new Set<AbortSignal>();
    const session = new Session('demo', 'Cobalt', 'Quartz', {
        engineId: 'demo', ice: {}, counters: new Counters(), maxLanes: 2, laneCount: () => 2,
        input: () => undefined, recognizer: new FakeEars(['Wait']).factory, maxUtteranceMs: 10000,
        connectors: speech ? new ConnectorRegistry().registerSpeech('fixture', speech) : new ConnectorRegistry(),
        maxReplyMs, speechTimeoutMs: 1000,
        send: (message) => reports.push(message),
        defaultSpeech: speech ?? {
            async *speak({ text, signal }) {
                generated.push(text);
                playing.add(signal);
                yield new Int16Array(TTS_FRAME_SAMPLES).fill(generated.length);
            },
        },
    }, 'talk', speech ? { speech: { adapter: 'fixture', model: 'test', voiceId: 'test' } } : {});
    const fixture = {
        session, frames, reports, generated, playing, leak,
        frame: (_n: number) => {},
        finished: () => reports.filter((m) => m.type === 'playback.progress' && m.finished),
        submit: (index: number, who = reader) => session.say('s1:' + index + ':5', 'Part ' + index, 1000, 'en', who),
        all: () => { for (let n = 0; n < 5; ++n) fixture.submit(n); },
    };
    for (const participantId of [reader, other]) {
        session.lanes.set(participantId, {
            participantId, epoch: 1, mode: 'talk', healthy: () => true,
            reach: (id: string) => id === participantId ? 'alone' : 'elsewhere',
            plays: (onlyFor?: string) => !onlyFor || onlyFor === participantId,
            sendFrame: (frame: OutputFrame) => {
                if (participantId === other) return leak();
                frames.push(frame.pcm24k[0]);
                fixture.frame(frames.length);
            },
            stop: async () => {},
        } as unknown as Lane);
    }
    return fixture;
}

describe('one playback for ordered committed sentences', () => {
    it('accepts the segmented id and a retraction of the whole reply on the existing wire', () => {
        expect(checkMessage('fromBot', { type: 'bot.say', sessionId: 'demo', segmentId: 's1:0:5',
            text: 'Open the box.', committed: true, onlyFor: reader, maxMs: 1000 })).toBeNull();
        expect(checkMessage('fromBot', { type: 'bot.retract', sessionId: 'demo', segmentId: 's1' })).toBeNull();
    });

    it('preserves prepare and release on the voice chosen for the session', async () => {
        class Connector implements SpeechConnector {
            calls: string[] = [];
            prepare() { this.calls.push('prepare'); }
            release() { this.calls.push('release'); }
            async *speak() { yield new Int16Array(TTS_FRAME_SAMPLES); }
        }
        const connector = new Connector();
        const t = audio(1000, connector);
        t.session['speaker'].prepare();
        await t.session.close();
        expect(connector.calls).toEqual(['prepare', 'release']);
    });

    it('cleans up a refused first part and never queues a continuation by itself', async () => {
        const t = audio();
        try {
            t.session.stopVoice();
            t.all();
            expect(t.finished()).toHaveLength(1);
            expect(t.finished()[0]).toMatchObject({ segmentId: 's1', reason: 'rejected', playedMs: 0 });
            expect(t.session['replies'].size).toBe(0);
            expect(t.generated).toEqual([]);
        } finally { await t.session.close(); }
    });

    it('plays the first without waiting for the others, privately and in order', async () => {
        const t = audio();
        try {
            t.submit(0);
            await vi.waitFor(() => expect(t.frames).toEqual([1]));
            for (let i = 1; i < 5; i++) t.submit(i);
            await vi.waitFor(() => expect(t.finished()).toHaveLength(1));
            expect(t.frames).toEqual([1, 2, 3, 4, 5]);
            expect(t.generated).toEqual(['Part 0', 'Part 1', 'Part 2', 'Part 3', 'Part 4']);
            expect(t.playing.size).toBe(1);
            expect(t.leak).not.toHaveBeenCalled();
            expect(t.finished()[0]).toMatchObject({ segmentId: 's1', reason: 'completed', playedMs: 5 * FRAME_MS });
        } finally { await t.session.close(); }
    });

    it.each(['barge_in', 'retract', 'voice_stop'])('drops sentences three through five on %s during sentence two', async (reason) => {
        const t = audio();
        try {
            t.frame = (n) => {
                if (n !== 2) return;
                if (reason === 'retract') t.session.retract('s1');
                else if (reason === 'voice_stop') t.session.stopVoice();
                else t.session['input']({ participantId: reader, epoch: 1, pcm16k: new Int16Array(1600).fill(3000), droppedMs: 0 });
            };
            t.all();
            await vi.waitFor(() => expect(t.finished()).toHaveLength(1));
            expect(t.frames).toEqual([1, 2]);
            expect(t.finished()[0]).toMatchObject({ reason, segmentId: 's1', playedMs: 2 * FRAME_MS });
            expect([...t.playing].every((s) => s.aborted)).toBe(true);
            expect(t.leak).not.toHaveBeenCalled();
        } finally { await t.session.close(); }
    });

    it('uses one worker time limit across all parts', async () => {
        const t = audio(2 * FRAME_MS);
        try {
            t.all();
            await vi.waitFor(() => expect(t.finished()).toHaveLength(1));
            expect(t.generated).toHaveLength(2);
            expect(t.frames).toEqual([1, 2]);
            expect(t.finished()[0]).toMatchObject({ reason: 'limit', playedMs: 2 * FRAME_MS });
        } finally { await t.session.close(); }
    });

    it.each(['order', 'reader'])('retracts a mismatched continuation (%s) without playing a later part', async (error) => {
        const t = audio();
        try {
            t.submit(0);
            await vi.waitFor(() => expect(t.frames).toEqual([1]));
            t.submit(error === 'order' ? 2 : 1, error === 'reader' ? other : reader);
            t.submit(4);
            await vi.waitFor(() => expect(t.finished()).toHaveLength(1));
            expect(t.finished()[0]).toMatchObject({ reason: 'retract', segmentId: 's1' });
            expect(t.generated).toHaveLength(1);
            expect(t.leak).not.toHaveBeenCalled();
        } finally { await t.session.close(); }
    });

    it('closes a dropped connection during a reply and never starts the rest', async () => {
        const t = audio();
        t.submit(0);
        await vi.waitFor(() => expect(t.frames).toEqual([1]));
        await t.session.close();
        expect(t.frames).toEqual([1]);
        expect([...t.playing].every((s) => s.aborted)).toBe(true);
        expect(t.session['replies'].size).toBe(0);
    });
});
