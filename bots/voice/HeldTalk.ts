/**
 * Hold to talk: what a person said while holding the bot's voice button arrives as one clip, for this bot alone, and is turned
 * into words by the voice worker's /hear with the hearing the bot speaks with. Nothing of it is played to anyone or kept.
 */
import type { RecognitionConfig, SpeechEvidence } from './protocol';

/** The clip is 16 kHz mono, one byte a sample (G.711 mu-law): this many bytes a millisecond. */
export const HELD_BYTES_PER_MS = 16;
/** How long past the clip's own length the worker may take to answer. */
const HEAR_WAIT_MS = 30_000;

export interface HeldRequest {
    /** The hearing settings, with the key: it goes to the worker and nowhere else. */
    recognition: RecognitionConfig;
    audio: Uint8Array;
}

/**
 * `ok`: the whole clip became `text`. Otherwise `text` is what had arrived when it failed, offered back and never sent.
 * `provider`: the hearing took the clip and failed, with its `status` and whether it `rejected` the key.
 * `sent`: the request left and no answer came (too slow, or the connection dropped), so the provider may have taken the audio.
 */
export interface HeldAnswer {
    ok: boolean;
    text?: string;
    /** With `ok`: whether the worker heard a voice in the clip. Left out by an older worker, which means `unknown`. */
    speech?: SpeechEvidence;
    provider?: boolean;
    status?: number;
    rejected?: boolean;
    sent?: boolean;
    /** The worker's own answer, when it answered with a refusal or a failure. */
    http?: number;
}

/** Failures that mean the request never reached the worker. */
const NOT_REACHED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

export function workerHearUrl(bridgeUrl: string): string {
    const url = new URL('hear', bridgeUrl.endsWith('/') ? bridgeUrl : `${bridgeUrl}/`);
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    url.search = '';
    return url.toString();
}

/** Never throws: a worker that can't be reached is a clip that was not heard. `withinMs`: no longer than this is waited. */
export async function hearAtWorker(hearUrl: string, secret: string | undefined, request: HeldRequest, fetcher: typeof fetch = fetch, withinMs?: number): Promise<HeldAnswer> {
    try {
        const response = await fetcher(hearUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
            body: JSON.stringify({ recognition: request.recognition, audio: Buffer.from(request.audio).toString('base64') }),
            signal: AbortSignal.timeout(Math.min(Math.ceil(request.audio.length / HELD_BYTES_PER_MS) + HEAR_WAIT_MS, Math.ceil(withinMs ?? Infinity))),
        });
        const body = (await response.json()) as { text?: unknown; speech?: unknown; error?: unknown; status?: unknown; rejected?: unknown };
        const text = typeof body.text === 'string' ? body.text : '';
        if (response.ok) {
            const speech = body.speech === 'heard' || body.speech === 'none' || body.speech === 'unknown' ? body.speech : undefined;
            return { ok: true, text, ...(speech ? { speech } : {}) };
        }
        return {
            ok: false,
            text,
            http: response.status,
            provider: body.error === 'provider',
            ...(typeof body.status === 'number' ? { status: body.status } : {}),
            ...(body.rejected === true ? { rejected: true } : {}),
        };
    } catch (error) {
        const code = (error as { cause?: { code?: unknown } } | undefined)?.cause?.code;
        return typeof code === 'string' && NOT_REACHED.has(code) ? { ok: false } : { ok: false, sent: true };
    }
}

export function workerSpeechUrl(bridgeUrl: string): string {
    return new URL('speech', workerHearUrl(bridgeUrl)).toString();
}

/**
 * Whether the worker's speech detector hears a voice in a clip. No provider is asked and nothing is paid. `unknown` whenever
 * it can't tell, the worker can't be reached, or it is from before it had this door. Never throws.
 */
export async function speechAtWorker(speechUrl: string, secret: string | undefined, audio: Uint8Array, fetcher: typeof fetch = fetch): Promise<SpeechEvidence> {
    try {
        const response = await fetcher(speechUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
            body: JSON.stringify({ audio: Buffer.from(audio).toString('base64') }),
            signal: AbortSignal.timeout(HEAR_WAIT_MS),
        });
        if (!response.ok) return 'unknown';
        const { speech } = (await response.json()) as { speech?: unknown };
        return speech === 'heard' || speech === 'none' ? speech : 'unknown';
    } catch {
        return 'unknown';
    }
}
