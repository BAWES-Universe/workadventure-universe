// Hold to talk: the worker turns one held clip into words through /hear, and touches nothing anyone could hear it on. The
// hearing provider is a stand-in in memory: no key, no network, no spend.
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorRegistry, Secret, type RecognitionConnector } from '../src/connectors.ts';
import { HeldHearing, muLawToPcm, readHearRequest } from '../src/held.ts';
import { OpenAiCompatibleRecognition } from '../src/openaiCompatible.ts';
import { VoiceWorker, type WorkerOptions } from '../src/server.ts';

const KEY = 'sk-hearing-held-key-123';
const base: WorkerOptions = { port: 0, host: '127.0.0.1', maxLanes: 1, maxSessionsPerConnection: 1, ice: { iceServers: [] }, heldPace: 100 };

const workers: VoiceWorker[] = [];
afterEach(async () => {
    for (const w of workers.splice(0)) await w.close();
});

async function start(connector: RecognitionConnector, options: Partial<WorkerOptions> = {}): Promise<{ worker: VoiceWorker; url: string }> {
    const connectors = new ConnectorRegistry();
    connectors.registerRecognition('test', connector);
    const worker = new VoiceWorker({ ...base, ...options, connectors });
    workers.push(worker);
    const port = await worker.listen();
    return { worker, url: `http://127.0.0.1:${port}` };
}

/** Says the words once the clip is in, and remembers what it was given. */
function ears(words: string, seen: { samples: number; key?: string; closed: number; first?: number }, options: { fail?: number } = {}): RecognitionConnector {
    return {
        listen: (settings, events) => {
            seen.key = settings.key.reveal();
            return {
                push: (pcm) => {
                    seen.first ??= pcm[0];
                    seen.samples += pcm.length;
                },
                finish: () => (options.fail ? events.failed('half of it', { status: options.fail }) : events.final(words)),
                close: () => void seen.closed++,
            };
        },
    };
}

/** Silence in mu-law is 0xff; `seconds` of it. */
const clip = (seconds: number, byte = 0xff) => Buffer.alloc(Math.round(seconds * 16_000), byte).toString('base64');
const recognition = { adapter: 'test', model: 'm', key: KEY };
const hear = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}/hear`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

describe('a held clip', () => {
    it('comes back as words, with the whole clip heard once and no bubble, lane or session opened', async () => {
        const seen = { samples: 0, closed: 0 } as { samples: number; key?: string; closed: number; first?: number };
        const { worker, url } = await start(ears('open the door', seen));
        const answer = await hear(url, { recognition, audio: clip(1.25, 0x80) });
        expect(answer.status).toBe(200);
        expect(await answer.json()).toEqual({ text: 'open the door', ms: 1250, speech: 'unknown' });
        expect(seen).toMatchObject({ samples: 20_000, key: KEY, closed: 1, first: 32124 });
        expect(worker.sessionCount()).toBe(0);
        expect(worker.laneCount()).toBe(0);
    });

    it('is not fed at the pace of speech to an own speech server, which takes it all in one upload', async () => {
        const seen = { samples: 0, closed: 0 };
        const connectors = new ConnectorRegistry();
        connectors.registerRecognition('openai-compatible', ears('a long note', seen));
        // Paced as said, this minute of audio would take a minute
        const worker = new VoiceWorker({ ...base, heldPace: 1, connectors });
        workers.push(worker);
        const port = await worker.listen();
        const answer = await hear(`http://127.0.0.1:${port}`, { recognition: { adapter: 'openai-compatible', model: 'm' }, audio: clip(60) });
        expect(await answer.json()).toMatchObject({ text: 'a long note' });
        expect(seen.samples).toBe(60 * 16_000);
    });

    it('needs the bearer secret', async () => {
        const seen = { samples: 0, closed: 0 };
        const { url } = await start(ears('x', seen), { secret: 's3cret' });
        expect((await hear(url, { recognition, audio: clip(0.1) })).status).toBe(401);
        expect(seen.samples).toBe(0);
        expect((await hear(url, { recognition, audio: clip(0.1) }, { authorization: 'Bearer s3cret' })).status).toBe(200);
    });

    it('refuses a clip longer than one stretch of speech may be, and one the worker cannot hear', async () => {
        const seen = { samples: 0, closed: 0 };
        const { url } = await start(ears('x', seen), { maxUtteranceSeconds: 1 });
        expect((await hear(url, { recognition, audio: clip(1.1) })).status).toBe(413);
        expect((await hear(url, { recognition: { adapter: 'nobody', model: 'm' }, audio: clip(0.1) })).status).toBe(400);
        expect((await hear(url, { recognition })).status).toBe(400);
        expect(seen.samples).toBe(0);
    });

    it('says when the provider gave up, with the words it had and never the key', async () => {
        const seen = { samples: 0, closed: 0 };
        const { url } = await start(ears('', seen, { fail: 401 }));
        const answer = await hear(url, { recognition, audio: clip(0.2) });
        expect(answer.status).toBe(502);
        const body = await answer.text();
        expect(JSON.parse(body)).toEqual({ error: 'provider', status: 401, rejected: true, text: 'half of it' });
        expect(body).not.toContain(KEY);
        expect(seen.closed).toBe(1);
    });

    it('is told to come back over the limit', async () => {
        const seen = { samples: 0, closed: 0 };
        const { url } = await start(ears('x', seen), { maxHeld: 0 });
        expect((await hear(url, { recognition, audio: clip(0.1) })).status).toBe(429);
        expect(seen.samples).toBe(0);
    });

    it('reads mu-law and the request', () => {
        expect([...muLawToPcm(Uint8Array.from([0xff, 0x7f, 0x80, 0x00]))]).toEqual([0, 0, 32124, -32124]);
        expect(readHearRequest({ recognition, audio: '' })).toBe('audio is missing');
    });
});

describe('how long a clip is waited for', () => {
    /** Answers `after` ms once the clip is in, and keeps how long it was told it may take. */
    const slow = (after: number, told: (number | undefined)[]): RecognitionConnector => ({
        listen: (settings, events) => {
            told.push(settings.answerWithinMs);
            return { push: () => undefined, finish: () => void setTimeout(() => events.final('at last'), after), close: () => undefined };
        },
    });
    const hearing = (adapter: string, connector: RecognitionConnector) => {
        const connectors = new ConnectorRegistry();
        connectors.registerRecognition(adapter, connector);
        return new HeldHearing({ connectors, maxClipMs: 120_000, pace: 1000, maxAtOnce: 1, finalTimeoutMs: 20, inc: () => undefined });
    };
    const request = (adapter: string, seconds: number) => ({ recognition: { adapter, model: 'm' }, audio: clip(seconds) });

    it('goes with its length on an own speech server, which answers once it has worked through it', async () => {
        const told: (number | undefined)[] = [];
        const own = hearing('openai-compatible', slow(100, told));
        await expect(own.hear(request('openai-compatible', 60), new AbortController().signal)).resolves.toMatchObject({ text: 'at last' });
        await expect(own.hear(request('openai-compatible', 1), new AbortController().signal)).resolves.toMatchObject({ text: 'at last' });
        // The clip's length, and never less than any upload gets
        expect(told).toEqual([60_000, 30_000]);
    });

    it('is as it was for a company that listens as the clip goes in', async () => {
        const told: (number | undefined)[] = [];
        await expect(hearing('test', slow(100, told)).hear(request('test', 1), new AbortController().signal)).rejects.toMatchObject({ kind: 'provider' });
        expect(told).toEqual([undefined]);
    });

    it('is what the upload itself waits, when it is given', async () => {
        const fetcher = async () => {
            await new Promise((resolve) => setTimeout(resolve, 30));
            return new Response(JSON.stringify({ text: 'at last' }));
        };
        const connector = new OpenAiCompatibleRecognition({ fetch: fetcher });
        const heard = (answerWithinMs: number) =>
            new Promise<string>((resolve) => {
                const recognizer = connector.listen(
                    { adapter: 'openai-compatible', model: 'm', key: new Secret(''), endpoint: 'https://speech.example.com/v1', answerWithinMs },
                    { partial: () => undefined, final: resolve, failed: () => resolve('gave up') }
                );
                recognizer.push(new Int16Array(160));
                recognizer.finish();
            });
        expect(await heard(5)).toBe('gave up');
        expect(await heard(1000)).toBe('at last');
    });
});
