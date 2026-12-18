import { setTimeout as delay } from 'node:timers/promises';
import { Counters } from '../src/counters.ts';
import { DEFAULT_PAUSE_MS, Recognition } from '../src/recognition.ts';
import type { RecognizerFactory } from '../src/recognizer.ts';
import type { Label, Token, Variant } from './corpus.ts';
import { requestFor } from './replay.ts';

type Revision = { text: string; tokens?: Token[] };
type Capture = { previews: Revision[]; final: Revision; failure?: boolean; pauseMs?: number };
type Connect = (request: ReturnType<typeof requestFor>) => RecognizerFactory;

/**
 * Private collection hook. Only an approved runner can supply the connector and cancellation.
 * The connector sees the hearing settings and PCM only. No chat, reference labels or default
 * network client. Observations stay in memory for independent labeling before offline scoring.
 */
export async function capture(
    pcm: Int16Array, label: Label, variant: Variant, connect: Connect, signal: AbortSignal,
): Promise<Capture> {
    const observation: Capture = { previews: [], final: { text: '' } };
    const snapshot = (text: string, tokens?: readonly Token[]): Revision =>
        tokens ? { text, tokens: tokens.map(({ text, language, confidence }) => ({ text, language, confidence })) } : { text };
    const counters = new Counters();
    let settle!: () => void;
    const completed = new Promise<void>(resolve => { settle = resolve; });
    let pause = DEFAULT_PAUSE_MS;
    let ended = false;
    let active = true;
    let adapterFailed = false;
    // A provider can throw from a timer-driven finish or close, outside the frame loop's catch.
    // Never surface those errors or count a partially captured stream as a valid observation.
    function guarded(action: () => void) {
        try { action(); }
        catch {
            adapterFailed = true;
            active = false;
            settle();
        }
    }
    const worker = new Recognition({
        counters,
        maxUtteranceMs: 180_000, // server.ts DEFAULT_MAX_UTTERANCE_SECONDS
        factory: events => {
            if (counters.get('speech_turns')) throw new Error('multiple_turns');
            const factory = connect(requestFor(label, variant));
            const stream = factory({
                partial(text: string, tokens?: readonly Token[]) {
                    if (!active || ended) return;
                    observation.previews.push(snapshot(text, tokens));
                    events.partial(text);
                },
                final(text: string, tokens?: readonly Token[]) {
                    if (!active || ended) return;
                    observation.final = snapshot(text, tokens);
                    events.final(text);
                },
                failed(text: string, status, tokens?: readonly Token[]) {
                    if (!active || ended) return;
                    observation.failure = true;
                    observation.final = snapshot(text, tokens);
                    events.failed(text, status);
                },
                endpoint: () => { if (active && !ended) events.endpoint?.(); },
            });
            pause = stream.pauseMs ?? DEFAULT_PAUSE_MS;
            observation.pauseMs = pause;
            return {
                pauseMs: stream.pauseMs,
                push: samples => stream.push(samples),
                finish: () => guarded(() => stream.finish()),
                close: () => guarded(() => stream.close()),
            };
        },
        send(message) {
            if (message.type !== 'user.turn') return;
            ended = true;
            if (message.outcome === 'lost' && !observation.failure) observation.failure = true;
            settle();
        },
    });
    signal.addEventListener('abort', settle, { once: true });
    try {
        signal.throwIfAborted();
        const start = performance.now();
        for (let offset = 0; offset < pcm.length + pause * 16; offset += 320) {
            if (adapterFailed) throw new Error('capture_failed');
            const wait = start + offset / 16 - performance.now();
            if (wait > 0) await delay(wait, undefined, { signal });
            signal.throwIfAborted();
            const pcm16k = offset < pcm.length ? pcm.slice(offset, offset + 320) : new Int16Array(320);
            worker.sink({ participantId: 'speaker', epoch: 1, droppedMs: 0, pcm16k });
            if (adapterFailed) throw new Error('capture_failed');
            if (offset >= pcm.length && (ended || !counters.get('speech_turns'))) break;
        }
        const turns = counters.get('speech_turns');
        if (turns > 1) throw new Error('multiple_turns');
        if (turns) await completed;
        signal.throwIfAborted();
        if (adapterFailed) throw new Error('capture_failed');
        return observation;
    } catch {
        throw new Error(signal.aborted ? 'cancelled' : 'capture_failed');
    } finally {
        active = false;
        signal.removeEventListener('abort', settle);
        guarded(() => worker.dispose());
    }
}
