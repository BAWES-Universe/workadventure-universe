// What a person said while holding a bot's voice button (hold to talk), turned into words. The bot server sends the whole
// clip once they let go, with the hearing settings a bubble would open with, and gets the words back. It goes through the
// same recognition connector a bubble's speech does. No session, lane, room or speaker is touched, so nobody can hear any of
// it, and nothing is kept.
import { ConnectorRegistry, Secret, type RecognitionSettings, isRejection, statusOf } from './connectors.ts';
import { OPENAI_COMPATIBLE_ADAPTER } from './openaiCompatible.ts';
import type { RecognitionConfig, SpeechEvidence } from './protocol.ts';
import type { Recognizer } from './recognizer.ts';
import { cleanTerms } from './terms.ts';
import { DEFAULT_UPLOAD_TIMEOUT_MS } from './kit/uploadHearing.ts';
import type { ClipVerdict } from './speechObserver.ts';

/** The clip is 16 kHz mono, one byte a sample (G.711 mu-law). */
export const HELD_BYTES_PER_SECOND = 16_000;
/** How much of the clip is handed to the recognizer at a time. */
const PIECE_SAMPLES = 1600;
/** The default for how much faster than it was said the clip is handed to the provider (`VOICE_HELD_PACE`). */
export const DEFAULT_HELD_PACE = 3;
/** How long the net waits past an upload's own time limit, so the upload's limit is the one that ends it. */
const NET_MARGIN_MS = 1000;
/** The default for how many clips are heard at once (`VOICE_MAX_HELD`). More are told to come back. */
export const DEFAULT_MAX_HELD = 8;

export interface HearRequest {
    recognition: RecognitionConfig;
    /** The clip, base64. */
    audio: string;
}

/** Why a clip did not become words. `text`: the words that had arrived when the provider gave up. */
export type HearFailure =
    | { kind: 'no_adapter' }
    | { kind: 'busy' }
    | { kind: 'too_long' }
    | { kind: 'provider'; status?: number; rejected: boolean; text: string };

export interface HearHost {
    connectors: ConnectorRegistry;
    /** The longest clip that is heard, in milliseconds: the longest one stretch of speech may be. */
    maxClipMs: number;
    pace: number;
    maxAtOnce: number;
    /** The longest wait for the words once the whole clip is in, in milliseconds. */
    finalTimeoutMs: number;
    inc(counter: string, by?: number): void;
    /** Asks the speech detector whether a voice is in the clip (16 kHz). Absent (the observer is off): `unknown`. */
    judge?(pcm: Int16Array): ClipVerdict;
}

const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const optionalText = (value: unknown, max: number): boolean => value === undefined || isText(value, max);

/** The request as a typed value, or the reason it is not one. Nothing from it is ever put in the reason. */
export function readHearRequest(body: unknown): HearRequest | string {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'the request is not an object';
    const { recognition, audio } = body as Record<string, unknown>;
    if (typeof audio !== 'string' || !audio) return 'audio is missing';
    if (typeof recognition !== 'object' || recognition === null || Array.isArray(recognition)) return 'recognition is missing';
    const r = recognition as Record<string, unknown>;
    if (!isText(r.adapter, 64) || !isText(r.model, 128) || !optionalText(r.key, 4096)) return 'recognition needs an adapter and a model, and its key, when it has one';
    if (!optionalText(r.endpoint, 2048) || !optionalText(r.region, 64) || !optionalText(r.language, 32)) return 'recognition has a field that is not text';
    return {
        recognition: { adapter: r.adapter, model: r.model, key: r.key as string | undefined, endpoint: r.endpoint as string | undefined, region: r.region as string | undefined, language: r.language as string | undefined, terms: cleanTerms(r.terms) },
        audio,
    };
}

/** G.711 mu-law to 16-bit samples. */
export function muLawToPcm(bytes: Uint8Array): Int16Array {
    const pcm = new Int16Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) {
        const u = ~bytes[i] & 0xff;
        const magnitude = ((((u & 0x0f) << 3) + 0x84) << ((u >> 4) & 0x07)) - 0x84;
        pcm[i] = u & 0x80 ? -magnitude : magnitude;
    }
    return pcm;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class HeldHearing {
    private active = 0;

    constructor(private readonly host: HearHost) {}

    /** Only whether a voice is in the clip: no provider is asked, nothing is paid. Rejects when the clip is too long or too many are at work. */
    async speech(audio: string): Promise<SpeechEvidence> {
        const pcm = muLawToPcm(Buffer.from(audio, 'base64'));
        if (Math.round((pcm.length / HELD_BYTES_PER_SECOND) * 1000) > this.host.maxClipMs) throw { kind: 'too_long' } satisfies HearFailure;
        if (this.active >= this.host.maxAtOnce) {
            this.host.inc('held_refused');
            throw { kind: 'busy' } satisfies HearFailure;
        }
        this.active++;
        const judged = this.host.judge?.(pcm);
        try {
            return judged ? await judged.speech() : 'unknown';
        } finally {
            judged?.cancel();
            this.active--;
        }
    }

    /** The clip's words. `signal`: the asker went away, so the provider call is closed. Rejects with a HearFailure. */
    async hear(request: HearRequest, signal: AbortSignal): Promise<{ text: string; ms: number; speech: SpeechEvidence }> {
        const connector = this.host.connectors.recognition(request.recognition.adapter);
        if (!connector) throw { kind: 'no_adapter' } satisfies HearFailure;
        const pcm = muLawToPcm(Buffer.from(request.audio, 'base64'));
        const ms = Math.round((pcm.length / HELD_BYTES_PER_SECOND) * 1000);
        if (ms > this.host.maxClipMs) throw { kind: 'too_long' } satisfies HearFailure;
        if (this.active >= this.host.maxAtOnce) {
            this.host.inc('held_refused');
            throw { kind: 'busy' } satisfies HearFailure;
        }
        this.active++;
        let recognizer: Recognizer | undefined;
        let timer: NodeJS.Timeout | undefined;
        let latest = '';
        let settled = false;
        let resolveWords!: (text: string) => void;
        let rejectWords!: (failure: HearFailure) => void;
        const words = new Promise<string>((resolve, reject) => {
            resolveWords = resolve;
            rejectWords = reject;
        });
        // Looked at below, after the clip is in: a provider that fails part-way must not be an unhandled rejection
        words.catch(() => undefined);
        const fail = (text: string, status?: number): void => {
            if (settled) return;
            settled = true;
            rejectWords({ kind: 'provider', ...(status !== undefined ? { status } : {}), rejected: isRejection(status), text });
        };
        const onAbort = (): void => fail(latest);
        // Beside the hearing, which is given the same audio as ever
        let judged: ClipVerdict | undefined;
        signal.addEventListener('abort', onAbort, { once: true });
        // An own speech server takes the whole clip in one upload and answers when it has worked through it: it is given as long
        // as the clip lasts, and never less than any upload gets. The bot server waits longer still (the clip and 30 s more)
        const own = request.recognition.adapter === OPENAI_COMPATIBLE_ADAPTER;
        const uploadMs = Math.max(DEFAULT_UPLOAD_TIMEOUT_MS, ms);
        const finalTimeoutMs = own ? Math.max(this.host.finalTimeoutMs, uploadMs + NET_MARGIN_MS) : this.host.finalTimeoutMs;
        try {
            judged = this.host.judge?.(pcm);
            const settings: RecognitionSettings = { ...request.recognition, key: new Secret(request.recognition.key ?? ''), ...(own ? { answerWithinMs: uploadMs } : {}) };
            try {
                recognizer = connector.listen(settings, {
                    partial: (text) => (latest = text),
                    final: (text) => {
                        if (settled) return;
                        settled = true;
                        resolveWords(text);
                    },
                    failed: (text, failure) => fail(text || latest, failure?.status),
                });
                // Handed over a piece at a time: a provider listening live expects the audio to arrive over time. An own speech
                // server takes it all in one upload, so there is nothing to wait for
                const wait = own ? 0 : PIECE_SAMPLES / 16 / this.host.pace;
                for (let at = 0; at < pcm.length && !settled; at += PIECE_SAMPLES) {
                    recognizer.push(pcm.subarray(at, at + PIECE_SAMPLES));
                    if (wait) await sleep(wait);
                }
                if (!settled) {
                    recognizer.finish();
                    timer = setTimeout(() => fail(latest), finalTimeoutMs);
                }
            } catch (error) {
                // A connector that throws is a failure at the provider
                fail(latest, statusOf(error));
            }
            const text = await words;
            const speech = judged ? await judged.speech() : 'unknown';
            this.host.inc('held_heard');
            this.host.inc('held_ms', ms);
            return { text: text.trim(), ms, speech };
        } catch (error) {
            this.host.inc('held_failed');
            throw error;
        } finally {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            recognizer?.close();
            judged?.cancel();
            this.active--;
        }
    }
}
