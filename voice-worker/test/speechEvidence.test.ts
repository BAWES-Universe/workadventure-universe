// Whether the speech detector heard a voice in one stretch or held clip: `heard`, `none` or `unknown`, written beside the
// words. It only records. The detector here is made up (a loud window is speech), so no model or runtime is needed.
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorRegistry } from '../src/connectors.ts';
import { Counters } from '../src/counters.ts';
import type { SpeechEvidence } from '../src/protocol.ts';
import { Recognition } from '../src/recognition.ts';
import { FakeEars } from '../src/recognizer.ts';
import { VoiceWorker, type WorkerOptions } from '../src/server.ts';
import type { OutgoingMessage } from '../src/session.ts';
import { type DetectorModel, SpeechObserver, type SpeechObserverSettings, STATE } from '../src/speechObserver.ts';
import { checkMessage } from '../src/validate.ts';
import { sleep } from './harness.ts';

/** Speech is whatever is louder than a hum. `stuck`: never answers. `broken`: every call fails. */
function detector(how: 'listens' | 'stuck' | 'broken' = 'listens'): DetectorModel {
    return {
        run: async (input, state) => {
            if (how === 'stuck') return new Promise(() => undefined);
            if (how === 'broken') throw new Error('detector failed');
            return { probability: input.some((v) => Math.abs(v) > 0.1) ? 0.9 : 0.05, state: state.length ? state : new Float32Array(STATE) };
        },
    };
}

const loud = (): Int16Array => new Int16Array(320).fill(8000);
const quiet = (): Int16Array => new Int16Array(320);
/** Loud enough to open a stretch (RMS over 300), too soft for this detector: a noise that is not a voice. */
const noise = (): Int16Array => new Int16Array(320).fill(1000);

const observers: SpeechObserver[] = [];
afterEach(async () => {
    for (const observer of observers.splice(0)) await observer.dispose();
});

async function observing(how: 'listens' | 'stuck' | 'broken' = 'listens', settings: Partial<SpeechObserverSettings> = {}) {
    const counters = new Counters();
    const observer = new SpeechObserver({ counters, load: async () => detector(how), maxAgeMs: 5000, maxQueuedMsPerStream: 5000, ...settings });
    observers.push(observer);
    await observer.ready();
    return { observer, counters };
}

/** A recognition with the observer beside it, wired as a session wires them. `without`: the observer is off. */
function listening(observer?: SpeechObserver, script: string[] = ['yes']) {
    const sent: OutgoingMessage[] = [];
    const ears = new FakeEars(script);
    const session = observer?.session('s');
    const recognition = new Recognition({
        factory: ears.factory,
        maxUtteranceMs: 60_000,
        pauseMs: 200,
        counters: new Counters(),
        send: (message) => {
            sent.push(message);
            expect(checkMessage('fromWorker', { ...message, sessionId: 's' })).toBeNull();
        },
        ...(session ? { speechEvidence: (...stretch: Parameters<typeof session.stretch>) => session.stretch(...stretch) } : {}),
    });
    const feed = async (pcm: () => Int16Array, ms: number, droppedMs = 0) => {
        for (let t = 0; t < ms; t += 20) {
            const frame = { participantId: 'p1', epoch: 1, pcm16k: pcm(), droppedMs: t === 0 ? droppedMs : 0 };
            recognition.sink(frame);
            session?.frame(frame);
            // The detector keeps up, as it does with real audio
            await new Promise((resolve) => setImmediate(resolve));
        }
    };
    const turns = () => sent.filter((m): m is Extract<OutgoingMessage, { type: 'user.turn' }> => m.type === 'user.turn');
    return { recognition, session, sent, turns, feed };
}

describe('a stretch of speech in a call', () => {
    it('is `heard` when the detector heard a voice in it, and says so at once', async () => {
        const { observer } = await observing();
        const t = listening(observer);
        await t.feed(loud, 300);
        await t.feed(quiet, 200);
        await sleep(20);
        expect(t.turns()).toEqual([expect.objectContaining({ outcome: 'final', text: 'yes', speech: 'heard' })]);
    });

    it('is `none` when the detector had all of its audio and heard no voice', async () => {
        const { observer } = await observing();
        const t = listening(observer);
        await t.feed(noise, 300);
        await t.feed(quiet, 200);
        await sleep(20);
        expect(t.turns()).toEqual([expect.objectContaining({ outcome: 'final', speech: 'none' })]);
    });

    it('is `unknown`, not `none`, when some of its audio was lost on the way', async () => {
        const { observer } = await observing();
        const t = listening(observer);
        await t.feed(noise, 100);
        await t.feed(noise, 100, 60);
        await t.feed(quiet, 200);
        await sleep(20);
        expect(t.turns()).toEqual([expect.objectContaining({ speech: 'unknown' })]);
    });

    it.each(['off', 'broken'] as const)('is `unknown` when the detector is %s, and nothing else changes', async (how) => {
        const observer = how === 'off' ? undefined : (await observing(how)).observer;
        const t = listening(observer);
        await t.feed(loud, 300);
        await t.feed(quiet, 200);
        await sleep(20);
        expect(t.sent.map((m) => m.type)).toEqual(['user.speech_started', 'user.partial', 'user.turn']);
        expect(t.turns()).toEqual([expect.objectContaining({ outcome: 'final', text: 'yes', speech: 'unknown' })]);
    });

    it('is `unknown` when the detector does not answer within the time limit', async () => {
        const { observer } = await observing('stuck', { stretchTimeoutMs: 80, inferenceTimeoutMs: 5000, disposeTimeoutMs: 10 });
        const t = listening(observer);
        await t.feed(loud, 300);
        await t.feed(quiet, 200);
        expect(t.turns()).toEqual([]);
        await sleep(150);
        expect(t.turns()).toEqual([expect.objectContaining({ outcome: 'final', text: 'yes', speech: 'unknown' })]);
    });

    it('still waiting, goes out before anything more is said about that person', async () => {
        const { observer } = await observing('stuck', { stretchTimeoutMs: 5000, inferenceTimeoutMs: 5000, disposeTimeoutMs: 10 });
        const t = listening(observer, ['yes', 'and more']);
        await t.feed(loud, 200);
        await t.feed(quiet, 200);
        expect(t.turns()).toEqual([]);
        await t.feed(loud, 200);
        expect(t.sent.map((m) => `${m.type}:${'turnId' in m ? m.turnId : ''}`).slice(0, 4)).toEqual(['user.speech_started:1-1', 'user.partial:1-1', 'user.turn:1-1', 'user.speech_started:1-2']);
        expect(t.turns()[0]).toMatchObject({ speech: 'unknown' });
    });

    it.each(['the person stops being heard', 'the session ends'])('still waiting, goes out at once when %s, and only once', async (how) => {
        const { observer } = await observing('stuck', { stretchTimeoutMs: 50, inferenceTimeoutMs: 5000, disposeTimeoutMs: 10 });
        const t = listening(observer);
        await t.feed(loud, 200);
        await t.feed(quiet, 200);
        if (how === 'the session ends') t.recognition.dispose();
        else t.recognition.forget(() => false);
        expect(t.turns()).toEqual([expect.objectContaining({ outcome: 'final', text: 'yes', speech: 'unknown' })]);
        await sleep(80);
        expect(t.turns()).toHaveLength(1);
    });

    it('asked about a time the detector never had audio for, or another path, answers `unknown`', async () => {
        const { observer } = await observing();
        const session = observer.session('s');
        const start = performance.now();
        for (let i = 0; i < 10; i++) session.frame({ participantId: 'p1', epoch: 1, pcm16k: loud(), droppedMs: 0 });
        await sleep(10);
        const ask = (who: string, epoch: number, from: number, to: number) => new Promise<SpeechEvidence>((resolve) => session.stretch(who, epoch, from, to, resolve));
        expect(await ask('p1', 1, start, performance.now())).toBe('heard');
        expect(await ask('p1', 2, start, performance.now())).toBe('unknown');
        expect(await ask('p2', 1, start, performance.now())).toBe('unknown');
        expect(await ask('p1', 1, start - 5000, start - 4000)).toBe('unknown');
        session.drop(() => true);
        expect(await ask('p1', 1, start, performance.now())).toBe('unknown');
    });
});

describe('a held clip (hold to talk)', () => {
    const workers: VoiceWorker[] = [];
    afterEach(async () => {
        for (const worker of workers.splice(0)) await worker.close();
    });

    /** The words come back at once; the clip is `seconds` of one mu-law byte (0xff is silence, 0x80 the loudest). */
    async function held(byte: number, speechObserver?: SpeechObserverSettings, seconds = 1) {
        const connectors = new ConnectorRegistry();
        connectors.registerRecognition('test', { listen: (_settings, events) => ({ push: () => undefined, finish: () => events.final('yes'), close: () => undefined }) });
        const options: WorkerOptions = { port: 0, host: '127.0.0.1', maxLanes: 1, maxSessionsPerConnection: 1, ice: { iceServers: [] }, heldPace: 100, connectors, speechObserver };
        const worker = new VoiceWorker(options);
        workers.push(worker);
        const port = await worker.listen();
        await sleep(20);
        const answer = await fetch(`http://127.0.0.1:${port}/hear`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ recognition: { adapter: 'test', model: 'm' }, audio: Buffer.alloc(seconds * 16_000, byte).toString('base64') }),
        });
        return (await answer.json()) as { text: string; speech: SpeechEvidence };
    }

    it('is `heard` or `none` by the same detector', async () => {
        expect(await held(0x80, { load: async () => detector() })).toMatchObject({ text: 'yes', speech: 'heard' });
        expect(await held(0xff, { load: async () => detector() })).toMatchObject({ text: 'yes', speech: 'none' });
    });

    it('is judged alone through /speech, with no words asked of any provider', async () => {
        let listened = 0;
        const connectors = new ConnectorRegistry();
        connectors.registerRecognition('test', { listen: () => { listened++; return { push: () => undefined, finish: () => undefined, close: () => undefined }; } });
        const worker = new VoiceWorker({ port: 0, host: '127.0.0.1', maxLanes: 1, maxSessionsPerConnection: 1, ice: { iceServers: [] }, secret: 's3cret', connectors, speechObserver: { load: async () => detector() } });
        workers.push(worker);
        const port = await worker.listen();
        await sleep(20);
        const speech = (byte: number, headers: Record<string, string>) =>
            fetch(`http://127.0.0.1:${port}/speech`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ audio: Buffer.alloc(16_000, byte).toString('base64') }) });
        const mine = { authorization: 'Bearer s3cret' };
        expect((await speech(0x80, {})).status).toBe(401);
        expect(await (await speech(0x80, mine)).json()).toEqual({ speech: 'heard' });
        expect(await (await speech(0xff, mine)).json()).toEqual({ speech: 'none' });
        expect(listened).toBe(0);
    });

    it('is `unknown` with the observer off, failing, or too slow, and the words come back all the same', async () => {
        expect(await held(0x80)).toMatchObject({ text: 'yes', speech: 'unknown' });
        expect(await held(0x80, { load: async () => detector('broken') })).toMatchObject({ text: 'yes', speech: 'unknown' });
        expect(await held(0x80, { load: async () => detector('stuck'), stretchTimeoutMs: 80, inferenceTimeoutMs: 5000, disposeTimeoutMs: 10 })).toMatchObject({ text: 'yes', speech: 'unknown' });
    });
});
