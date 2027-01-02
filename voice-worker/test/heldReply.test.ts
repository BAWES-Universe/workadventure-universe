// A reply held while a line is judged (heldReply.ts): speech over a bot whose bot server judges lines only holds its
// voice, which stops only for a line that was for the bot and otherwise goes on from the start of its phrase. First the
// holding on its own, then the speaker's going back to a phrase, then both ends together over a person's own connection.
// Made-up lines, no provider, no network beyond loopback.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Counters } from '../src/counters.ts';
import { TTS_FRAME_SAMPLES } from '../src/audioFormat.ts';
import { HeldReply } from '../src/heldReply.ts';
import type { PlaybackProgress } from '../src/protocol.ts';
import { type DetectorModel, STATE } from '../src/speechObserver.ts';
import { FakeEars } from '../src/recognizer.ts';
import { Speaker } from '../src/speaker.ts';
import type { OutputFrame, OutputTarget, Reach } from '../src/transport.ts';
import { PLAYBACK_VERDICT } from '../../bots/voice/protocol.ts';
import type { AddressDecision } from '../../bots/voice/AddressedSpeech.ts';
import { FakeHuman, type Rig, privateEvent, sleep, startRig, waitFor } from './harness.ts';

describe('the holding, on its own', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    function held(options: { maxHeldMs?: number } = {}) {
        const calls: string[] = [];
        const state = { playing: 'r1' as string | undefined, quiet: Infinity, deciding: false };
        const counters = new Counters();
        const control = new HeldReply({
            counters,
            speaker: {
                get playingId() {
                    return state.playing;
                },
                hold: () => (state.playing === undefined ? undefined : (calls.push('hold'), state.playing)),
                resume: (id, fromPhrase) => (calls.push(`resume ${id} ${fromPhrase}`), true),
            },
            quietMs: () => state.quiet,
            deciding: () => state.deciding,
            stop: () => calls.push('stop'),
            ...options,
        });
        const wait = (ms = 100) => vi.advanceTimersByTimeAsync(ms);
        const resumes = () => calls.filter((c) => c.startsWith('resume')).length;
        return { control, calls, state, counters, wait, resumes };
    }

    it('goes on, from the phrase, once the line is settled and everyone has been quiet for 0.7 s', async () => {
        const t = held();
        t.state.quiet = 0;
        t.control.speech('p1', 't1');
        await t.wait(1000);
        t.control.verdict('t1', false);
        t.state.quiet = 699;
        await t.wait();
        expect(t.calls).toEqual(['hold']);
        t.state.quiet = 700;
        await t.wait();
        expect(t.calls).toEqual(['hold', 'resume r1 true']);
        expect(t.control.holding).toBe(false);
    });

    it('stops for a line that was for the bot, also one settled before', async () => {
        const t = held();
        t.control.speech('p1', 't1');
        t.control.verdict('t1', true);
        expect(t.calls).toEqual(['hold', 'stop']);

        const yes = held();
        yes.control.speech('p1', 't1');
        yes.control.verdict('t1', false);
        await yes.wait();
        yes.control.verdict('t1', true);
        expect(yes.calls).toEqual(['hold', 'resume r1 true', 'stop']);
    });

    it('two people: goes on only when every line it was held for is settled', async () => {
        const t = held();
        t.control.speech('p1', 't1');
        t.control.speech('p2', 't2');
        t.control.verdict('t1', false);
        await t.wait(1000);
        expect(t.resumes()).toBe(0);
        t.control.settle('t2');
        await t.wait();
        expect(t.resumes()).toBe(1);
    });

    it('asks for 1.5 s of quiet once a reply has been paused twice', async () => {
        const t = held();
        t.state.quiet = 1000;
        for (const id of ['t1', 't2']) {
            t.control.speech('p1', id);
            t.control.settle(id);
            await t.wait();
        }
        expect(t.resumes()).toBe(2);
        t.control.speech('p1', 't3');
        t.control.settle('t3');
        await t.wait(1000);
        expect(t.resumes()).toBe(2);
        t.state.quiet = 1500;
        await t.wait();
        expect(t.resumes()).toBe(3);
    });

    it('a verdict that never comes: stops after 20 s held, not before', async () => {
        const t = held();
        t.control.speech('p1', 't1');
        await t.wait(19_900);
        expect(t.calls).toEqual(['hold']);
        await t.wait(200);
        expect(t.calls).toEqual(['hold', 'stop']);
        expect(t.counters.get('held_too_long')).toBe(1);
    });

    it('a person who is no longer heard leaves nothing to wait for', async () => {
        const t = held();
        t.control.speech('p1', 't1');
        t.control.gone('p1');
        await t.wait();
        expect(t.resumes()).toBe(1);
    });

    it('waits while a sound is still being judged as speech or not', async () => {
        const t = held();
        t.control.take();
        t.state.deciding = true;
        await t.wait(1000);
        expect(t.resumes()).toBe(0);
        t.state.deciding = false;
        await t.wait();
        expect(t.resumes()).toBe(1);
    });

    it('a verdict for an old reply, or a stretch it was not held for, does nothing', async () => {
        const t = held();
        t.control.speech('p1', 't1');
        t.control.verdict('t9', true);
        t.state.playing = 'r2';
        t.control.verdict('t1', true);
        await t.wait(30_000);
        expect(t.calls).toEqual(['hold']);
        expect(t.control.holding).toBe(false);
    });
});

/** A path that keeps the first sample of every frame it was handed. */
class Heard implements OutputTarget {
    readonly epoch = 1;
    readonly participantId = 'p1';
    readonly frames: number[] = [];
    plays(): boolean {
        return true;
    }
    reach(): Reach {
        return 'alone';
    }
    sendFrame(frame: OutputFrame): void {
        this.frames.push(frame.pcm24k[0]);
    }
}

describe('the speaker, going on from the phrase it was in', () => {
    /** Frames numbered from 1, each its own loudness; `gaps`: those that are silent. */
    function speaking(count: number, gaps: number[] = [], options: { speechTimeoutMs?: number; chunkMs?: number } = {}) {
        const audio = new Int16Array(count * TTS_FRAME_SAMPLES);
        for (let f = 0; f < count; f++) if (!gaps.includes(f + 1)) audio.fill(1000 + f + 1, f * TTS_FRAME_SAMPLES, (f + 1) * TTS_FRAME_SAMPLES);
        const path = new Heard();
        const progress: Omit<PlaybackProgress, 'type' | 'sessionId' | 'ts'>[] = [];
        const speaker = new Speaker({
            counters: new Counters(),
            voice: {
                speak: async function* () {
                    const step = options.chunkMs ? 10 * TTS_FRAME_SAMPLES : audio.length;
                    for (let at = 0; at < audio.length; at += step) {
                        if (options.chunkMs) await sleep(options.chunkMs);
                        yield audio.subarray(at, at + step);
                    }
                },
            },
            maxReplyMs: 60_000,
            speechTimeoutMs: options.speechTimeoutMs ?? 5000,
            targets: () => [path],
            active: () => true,
            progress: (m) => progress.push(m),
        });
        const sent = () => path.frames.map((v) => (v === 0 ? 0 : v - 1000));
        const end = async () => {
            await waitFor('the end', () => progress.some((p) => p.finished), 8000);
            await speaker.shutdown();
            return progress.find((p) => p.finished)!;
        };
        const holdAt = async (frames: number, ms = 60) => {
            await waitFor('the frames', () => path.frames.length >= frames);
            speaker.hold();
            await sleep(ms);
            return path.frames.length;
        };
        speaker.enqueue('s1', 'made up');
        return { speaker, path, sent, end, holdAt };
    }

    const gap = (from: number) => Array.from({ length: 6 }, (_, i) => from + i);

    it('goes back to just after the last short gap, and counts the repeated audio once', async () => {
        const t = speaking(60, gap(20));
        const at = await t.holdAt(40);
        t.speaker.resume('s1', true);
        const done = await t.end();
        expect(t.sent()[at]).toBe(26);
        expect(t.sent().at(-1)).toBe(60);
        expect(done).toMatchObject({ reason: 'completed', playedMs: 60 * 20, totalMs: 60 * 20 });
    });

    it('goes on from the exact frame with no gap, with a gap more than 3 s back, and when not asked to go back', async () => {
        for (const [count, gaps, fromPhrase, hold] of [
            [60, [], true, 30],
            [220, gap(5), true, 180],
            [60, gap(20), false, 40],
        ] as const) {
            const t = speaking(count, [...gaps]);
            const at = await t.holdAt(hold);
            t.speaker.resume('s1', fromPhrase);
            await t.end();
            expect(t.sent().length).toBe(count);
            expect(t.sent()[at]).toBe(at + 1);
        }
    }, 30_000);

    it('everything that ends a reply today ends a held one too', async () => {
        for (const [end, reason] of [
            [(speaker: Speaker) => speaker.retract('s1'), 'retract'],
            [(speaker: Speaker) => speaker.stopAll('voice_stop'), 'voice_stop'],
        ] as const) {
            const t = speaking(60, gap(20));
            const at = await t.holdAt(30);
            end(t.speaker);
            expect(await t.end()).toMatchObject({ interrupted: true, reason });
            expect(t.path.frames.length).toBe(at);
        }
    });

    it("the speech company's stream still works after a hold longer than its timeout", async () => {
        const t = speaking(60, [], { speechTimeoutMs: 300, chunkMs: 100 });
        await t.holdAt(5, 900);
        t.speaker.resume('s1', true);
        expect(await t.end()).toMatchObject({ reason: 'completed', playedMs: 60 * 20 });
    });
});

const LONG = 'This is a long answer that goes on for quite a while so there is plenty of time to talk over it before it ends.';

/** A stand-in detector: anything loud and low is speech, a high hum is not. */
const detector: DetectorModel = {
    run: async (input) => {
        let crossings = 0;
        let energy = 0;
        for (let i = 64; i < input.length; i++) {
            energy += input[i] * input[i];
            if (i > 64 && input[i - 1] < 0 !== input[i] < 0) crossings++;
        }
        const loud = Math.sqrt(energy / (input.length - 64)) >= 0.02;
        return { probability: loud && crossings < 40 ? 0.95 : 0.05, state: new Float32Array(STATE) };
    },
    release: async () => undefined,
};

describe('both ends together, the bot speaking', () => {
    const rigs: Rig[] = [];
    const humans: FakeHuman[] = [];
    afterEach(async () => {
        for (const h of humans.splice(0)) await h.close().catch(() => undefined);
        for (const r of rigs.splice(0)) {
            r.calls.shutdown();
            await r.worker.close().catch(() => undefined);
        }
    });

    type Progress = Extract<Rig['fromWorker'][number], { type: 'playback.progress' }>;

    async function bubble(line: string, decision: () => AddressDecision | Promise<AddressDecision>, options: { judges?: boolean; oldWorker?: boolean; detected?: boolean } = {}) {
        const r = await startRig({
            recognizer: new FakeEars([{ text: line, wordMs: 60 }]).factory,
            speechObserver: options.detected ? { load: async () => detector } : false,
            ...(options.detected ? { yieldBots: { policy: 'hold' as const } } : {}),
            judges: options.judges,
        });
        rigs.push(r);
        r.calls.botName = 'Nova';
        r.calls.canPostSpeech = () => true;
        r.calls.sideTalkCheck = () => true;
        r.calls.checkAddressed = decision;
        if (options.oldWorker) {
            // A worker from before: it does not know `judges`, and names no verdict feature
            const handle = r.calls.handleWorkerMessage.bind(r.calls);
            r.calls.handleWorkerMessage = (m) => handle(m.type === 'session.start' ? { ...m, features: m.features?.filter((f) => f !== PLAYBACK_VERDICT) } : m);
        }
        r.calls.spaceUsers(r.game.spaceName, [{ spaceUserId: 'alice', uuid: 'uuid-alice', tags: [], name: 'alice' } as never]);
        const alice = new FakeHuman('alice');
        humans.push(alice);
        r.game.humans.set('alice', alice);
        r.calls.handlePrivateEvent(privateEvent(r.game, 'alice', { $case: 'webRtcStartMessage', webRtcStartMessage: { userId: 'alice', initiator: false } }));
        for (const signal of await alice.offer()) r.calls.handlePrivateEvent(privateEvent(r.game, 'alice', { $case: 'webRtcSignal', webRtcSignal: { signal } }));
        await waitFor('the audio connection', () => r.fromWorker.some((m) => m.type === 'participant.join'));
        const finished = () => r.fromWorker.find((m): m is Progress => m.type === 'playback.progress' && m.segmentId === 'seg-1' && m.finished);
        const verdicts = () => r.toWorker.flatMap((m) => (m.type === 'playback.verdict' ? [m.verdict] : []));
        /** The bot speaks, and Alice says her line over it. */
        const talkOver = async () => {
            r.calls.say(r.game.spaceName, 'seg-1', LONG);
            await waitFor('the bot to be heard', () => alice.loudFrames >= 25);
            alice.startMic(200);
            await sleep(500);
            alice.stopMic();
        };
        return { r, alice, finished, verdicts, talkOver };
    }

    const clear: AddressDecision = { outcome: 'clear', reason: 'not_addressed' };
    const send: AddressDecision = { outcome: 'send', reason: 'addressed' };
    const goesOn = async (t: Awaited<ReturnType<typeof bubble>>) => {
        await waitFor('the bot to go on', () => t.r.worker.counters.get('held_resumes') === 1, 5000);
        await waitFor('the end of the reply', () => t.finished() !== undefined, 15_000);
        expect(t.finished()).toMatchObject({ interrupted: false, reason: 'completed' });
        expect(t.finished()!.playedMs).toBe(t.finished()!.totalMs);
        expect(t.r.worker.counters.get('barge_ins')).toBe(0);
        expect(t.r.violations).toEqual([]);
    };

    it.each(['did you see the match', 'شفت المباراة أمس'])('side talk only pauses it: %s', async (line) => {
        const t = await bubble(line, () => clear);
        await t.talkOver();
        expect(t.r.worker.counters.get('held_pauses')).toBe(1);
        expect(t.finished()).toBeUndefined();
        await goesOn(t);
        expect(t.verdicts()).toEqual(['go_on']);
    }, 30_000);

    it('with the speech detector on, speech it confirms holds the voice and does not stop it', async () => {
        const t = await bubble('did you see the match', () => clear, { detected: true });
        await waitFor('the detector to hear her', () => t.r.worker.counters.get('observer_windows_accepted') > 10, 5000).catch(() => undefined);
        t.r.calls.say(t.r.game.spaceName, 'seg-1', LONG);
        await waitFor('the bot to be heard', () => t.alice.loudFrames >= 25);
        t.alice.startMic(0);
        await sleep(600);
        t.alice.stopMic();
        t.alice.startMic(200);
        await waitFor('the pause', () => t.r.worker.counters.get('yield_holds') === 1, 2000);
        await sleep(700);
        t.alice.stopMic();
        expect(t.finished()).toBeUndefined();
        await goesOn(t);
        expect(t.r.worker.counters.get('yield_stops')).toBe(1);
        expect(t.verdicts()).toEqual(['go_on']);
    }, 30_000);

    it.each(['what about dinner', 'وش رايك بالعشا'])('a line for the bot stops it: %s', async (line) => {
        const t = await bubble(line, () => send);
        await t.talkOver();
        await waitFor('the voice to stop', () => t.finished() !== undefined, 5000);
        expect(t.finished()).toMatchObject({ interrupted: true, reason: 'barge_in' });
        expect(t.verdicts()).toEqual(['stop']);
        expect(t.r.violations).toEqual([]);
    }, 30_000);

    it.each(['Nova, stop', 'بس'])('a stop said as the whole line stops it, whatever the check says: %s', async (line) => {
        const t = await bubble(line, () => clear);
        await t.talkOver();
        await waitFor('the voice to stop', () => t.finished() !== undefined, 5000);
        expect(t.finished()).toMatchObject({ interrupted: true, reason: 'barge_in' });
    }, 30_000);

    it('a sound with no words: it goes on', async () => {
        const t = await bubble('', () => send);
        await t.talkOver();
        await goesOn(t);
    }, 30_000);

    it('a slow check: held until it answers', async () => {
        const t = await bubble('did you see the match', () => new Promise((resolve) => setTimeout(() => resolve(clear), 2500)));
        await t.talkOver();
        await sleep(2000);
        expect(t.r.worker.counters.get('held_resumes')).toBe(0);
        await goesOn(t);
    }, 30_000);

    it.each([
        ['an old worker with a new bot server', { oldWorker: true, judges: false }],
        ['a new worker with an old bot server', { judges: false }],
    ])('%s: it stops as today, and the old worker is sent no verdict', async (_name, options) => {
        const t = await bubble('did you see the match', () => clear, options);
        await t.talkOver();
        await waitFor('the voice to stop', () => t.finished() !== undefined, 5000);
        expect(t.finished()).toMatchObject({ interrupted: true, reason: 'barge_in' });
        expect(t.r.worker.counters.get('held_pauses')).toBe(0);
        if ('oldWorker' in options) expect(t.verdicts()).toEqual([]);
    }, 30_000);
});
