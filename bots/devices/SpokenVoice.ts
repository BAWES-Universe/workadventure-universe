/**
 * The sound of a spoken answer (device link contract v2.2, part 8): the Brick's own voice when it has one turned on, else
 * Universe AI's default voice, made by the voice worker and turned into MP3. It is made at most once for a turn, which Orbit
 * holds to, and what it took goes into Orbit's books. On Universe AI it is one of the person's voice replies, counted before it
 * is spoken and given back only when the provider certainly made nothing; on a lent key it is that key's characters and no
 * allowance is touched. Whatever goes wrong, the answer is the caption alone: nothing here throws, and nothing of a key or of
 * the words is logged.
 */
import { decryptApiKey } from '../ai/encryption';
import { HELLO_SPEAK_TIMEOUT_MS, type HelloPreviewAnswer, type HelloPreviewRequest } from '../voice/VoiceHello';
import type { AllowanceOrbit } from '../voice/VoiceAllowance';
import type { VoiceLimits, VoiceOrbit, VoiceSettings } from '../voice/VoiceSettings';
import { runCommand } from '../voice/NoteLength';
import { detectLanguage } from '../matrix/BotStatusNotes';
import { cutAtWord } from './spokenText';
import type { DefaultVoice } from './types';

/** The longest line the voice worker's one-shot path takes, in characters (voice-worker src/preview.ts). */
const WORKER_MAX_CHARACTERS = 1000;
/** When Orbit can't say how long a spoken reply may be, this long: the worker's own default for one line. */
const UNKNOWN_REPLY_SECONDS = 20;
const ORBIT_TIMEOUT_MS = 5000;

export interface SpeakInput {
    botId: string;
    /** The person's uuid, for their voice replies. */
    userId: string;
    turnId: string;
    text: string;
    defaultVoice: DefaultVoice | null;
    /** A stop: nothing more is asked of the provider. */
    signal?: AbortSignal;
    /** Asked right before the provider is: false once the turn may not be worked on any more. */
    stillOn?: () => Promise<boolean>;
    /** Told the words as the provider is given them: the voice's own limit can cut them shorter than `text`. */
    sending?: (text: string) => void;
}

/** Orbit's side of one turn's sound. */
export interface SpeechBooks {
    /**
     * The claim's name, once for a turn: its answer may be made into sound now. Null after that, or when Orbit can't be asked
     * (the claim is then taken back). Orbit keeps the longest it may take and who pays, and counts that itself if `spoken`
     * never reaches it.
     */
    claim(turnId: string, maxSeconds: number, payer: 'universe-ai' | 'owner'): Promise<string | null>;
    /** The seconds it took under that claim, whoever's key made it; 0 when nothing was made. */
    spoken(turnId: string, claim: string, seconds: number, payer: 'universe-ai' | 'owner'): Promise<void>;
}

export interface SpokenVoicePorts {
    /** A fresh view of the Brick's voice, so a change made a moment ago is heard. */
    voice(botId: string): VoiceSettings;
    orbit: Pick<VoiceOrbit, 'getVoiceCredentials' | 'getVoiceLimits'>;
    allowance: Pick<AllowanceOrbit, 'checkVoiceAllowance' | 'releaseVoiceReply'>;
    books: SpeechBooks;
    preview(request: HelloPreviewRequest, timeoutMs: number, signal?: AbortSignal): Promise<HelloPreviewAnswer>;
    toMp3(wav: Buffer): Promise<Buffer | null>;
    log?(message: string): void;
}

interface Chosen {
    speech: HelloPreviewRequest['speech'];
    expression: string;
    /** Whose key speaks. Only a lent key has health to report; only Universe AI is counted. */
    owner: boolean;
    providerId: string;
    /** The version of the key served for this turn, named back by each health report. */
    keyVersion?: string;
    maxChars?: number;
    maxSeconds?: number;
}

export class SpokenVoice {
    constructor(private readonly ports: SpokenVoicePorts) {}

    async speak(input: SpeakInput): Promise<Buffer | null> {
        try {
            return await this.make(input);
        } catch (error) {
            this.log(`could not speak an answer (${error instanceof Error ? error.name : 'unknown'})`);
            return null;
        }
    }

    private log(message: string): void {
        this.ports.log?.(message);
    }

    private async choose(input: SpeakInput): Promise<{ chosen: Chosen; settings: VoiceSettings } | null> {
        const settings = this.ports.voice(input.botId);
        const active = await settings.active();
        if (!('reason' in active)) {
            const session = await settings.sessionSettings(active);
            if (!session) return null;
            const part = active.providers.speech;
            return {
                settings,
                chosen: {
                    speech: session.speech,
                    expression: session.expression,
                    owner: part.owner,
                    providerId: part.providerId,
                    ...(part.keyVersion ? { keyVersion: part.keyVersion } : {}),
                    maxChars: active.replyLimits?.maxChars,
                    maxSeconds: active.replyLimits?.maxSeconds,
                },
            };
        }
        // Only a Brick with no voice of its own turned on gets the default. One whose own key or provider fails stays quiet:
        // speaking it on Universe AI would change who pays
        const fallback = input.defaultVoice;
        if (!fallback || (active.reason !== 'off' && active.reason !== 'no-profile')) return null;
        const credentials = await this.ports.orbit.getVoiceCredentials(fallback.providerId, input.botId, ORBIT_TIMEOUT_MS);
        const key = credentials?.apiKeyEncrypted ? decryptApiKey(credentials.apiKeyEncrypted) : null;
        if (!credentials || !key) return null;
        return {
            settings,
            chosen: {
                speech: {
                    adapter: fallback.adapter,
                    model: fallback.model,
                    voiceId: fallback.voiceId,
                    key,
                    ...(credentials.endpoint ? { endpoint: credentials.endpoint } : {}),
                    ...(credentials.region ? { region: credentials.region } : {}),
                },
                expression: 'natural',
                owner: false,
                providerId: fallback.providerId,
            },
        };
    }

    private async make(input: SpeakInput): Promise<Buffer | null> {
        if (!input.text.trim()) return null;
        const picked = await this.choose(input);
        if (!picked) return null;
        const { chosen, settings } = picked;

        let limits: Partial<VoiceLimits> | null = null;
        if (chosen.maxChars === undefined || chosen.maxSeconds === undefined) limits = await this.ports.orbit.getVoiceLimits(ORBIT_TIMEOUT_MS).catch(() => null);
        const maxChars = Math.min(chosen.maxChars ?? limits?.replyCharacters ?? WORKER_MAX_CHARACTERS, WORKER_MAX_CHARACTERS);
        const maxSeconds = chosen.maxSeconds ?? limits?.replySeconds ?? UNKNOWN_REPLY_SECONDS;
        // The worker counts `length`, where a character can be two, and turns down the whole request past its limit
        const text = cutAtWord(input.text, maxChars, WORKER_MAX_CHARACTERS);

        const payer = chosen.owner ? 'owner' : 'universe-ai';
        const version: [string] | [] = chosen.keyVersion ? [chosen.keyVersion] : [];
        if (input.signal?.aborted) return null;
        const claim = await this.ports.books.claim(input.turnId, maxSeconds, payer);
        if (!claim) return null;
        // From here every way out says what was made, 0 included: a claim left open is counted as the longest it may have been
        const count = (seconds: number) => this.ports.books.spoken(input.turnId, claim, seconds, payer).catch(() => this.log('could not count a spoken answer'));
        const giveBack = async () => {
            if (!chosen.owner) await this.ports.allowance.releaseVoiceReply(input.botId, { turnId: input.turnId });
            await count(0);
        };
        let asked = false;
        let counted = false;
        try {
            if (!chosen.owner) {
                const answer = await this.ports.allowance.checkVoiceAllowance(input.botId, { userId: input.userId, isGuest: false, turnId: input.turnId });
                // Used up, or Orbit can't be asked: nothing is said
                if (!answer?.allowed) {
                    await count(0);
                    return null;
                }
            }
            if (input.signal?.aborted || (input.stillOn && !(await input.stillOn())) || input.signal?.aborted) {
                await giveBack();
                return null;
            }

            asked = true;
            input.sending?.(text);
            const heard = await this.ports.preview(
                {
                    speech: chosen.speech,
                    text,
                    // A voice set to one language says it in that one; any other follows the answer's
                    lang: chosen.speech.language ?? detectLanguage(text),
                    expression: chosen.expression,
                    maxSeconds,
                },
                HELLO_SPEAK_TIMEOUT_MS,
                input.signal
            );
            if ('kind' in heard) {
                counted = true;
                // Certainly nothing made: the worker did not take the request, or the provider turned it down. So also when a stop
                // arrived meanwhile; what a stop cuts off has no answer (`down`), and counts as the longest it may have been
                const nothingMade =
                    heard.kind === 'provider'
                        ? heard.rejected || (heard.status !== undefined && heard.status >= 400 && heard.status < 500)
                        : heard.kind !== 'down' && !('mayHaveSpoken' in heard && heard.mayHaveSpoken);
                if (!input.signal?.aborted) {
                    if (chosen.owner && heard.kind === 'provider') settings.report(chosen.providerId, 'speech', { ok: false, ...(heard.status !== undefined ? { status: heard.status } : {}), ...(heard.rejected ? { rejected: true } : {}) }, ...version);
                    this.log(`no sound for an answer (${heard.kind})`);
                }
                if (nothingMade) await giveBack();
                else await count(maxSeconds);
                return null;
            }
            const made = heard as { wav: Buffer; ms: number };
            if (chosen.owner) settings.report(chosen.providerId, 'speech', { ok: true }, ...version);
            // Counted before it is turned into MP3: the provider made it whether or not that works
            counted = true;
            await count(made.ms > 0 ? Math.min(Math.ceil(made.ms / 1000), maxSeconds) : maxSeconds);
            return this.ports.toMp3(made.wav);
        } catch (error) {
            if (!counted) await count(asked ? maxSeconds : 0);
            throw error;
        }
    }
}

/*
 * The board plays a spoken answer as it was made, and a speech provider leaves it far quieter than a song. So the quiet and
 * loud parts are first brought closer, then the whole line is lifted to about LOUDNESS LUFS, with a limiter holding the peaks.
 */
/** The deep bass is cut first: the board's small speaker can't play it, and it takes room the voice could use. Then the compressor. */
const LEVEL = 'highpass=f=150,acompressor=threshold=-30dB:ratio=3:attack=5:release=80';
const LOUDNESS = -14;
/** What the limiter takes off again, so it is added to the lift. */
const LIMITED_DB = 2.5;
/**
 * The limiter reads samples, and MP3 adds a little above them, so it stops short of the -1.5 dB the peaks should stay near.
 * `latency` makes up for its 5 ms delay, which would otherwise cut that much off the end of the line.
 */
const CEILING = 'alimiter=limit=-3.5dB:attack=5:release=60:level=disabled:latency=1';
/** A line quieter than this holds no speech to lift, and no line is lifted by more than this many dB. */
const SILENT_LUFS = -60;
const MOST_LIFT_DB = 30;

const FROM_WAV = ['-hide_banner', '-nostats', '-f', 'wav', '-i', 'pipe:0', '-vn', '-ac', '1'];

/** The meter reads nothing from a line shorter than 0.4 seconds ("Yes"), so one it could not read is heard over and over. */
const AGAIN = 'aloop=loop=7:size=480000';

/** The loudness of this line after the compressor, or null when nothing could be read: too short, silent or ffmpeg failed. */
async function loudnessOf(wav: Buffer, ffmpegPath: string, filters: string): Promise<number | null> {
    const result = await runCommand(ffmpegPath, [...FROM_WAV, '-af', `${filters},ebur128=framelog=verbose`, '-f', 'null', '-'], wav, { timeoutMs: 10_000, maxOutputBytes: 1024 }).catch(() => null);
    if (!result || result.code !== 0 || result.stopped) return null;
    // The summary at the end: the lines before it carry no "I:" of their own at this log level
    const loudness = Number(/Integrated loudness:\s+I:\s+(-?\d+(?:\.\d+)?) LUFS/.exec(result.stderr)?.[1]);
    return loudness > SILENT_LUFS ? loudness : null;
}

/** The filters that bring this line to a steady loudness, or none when it could not be measured or holds no sound. */
async function levelling(wav: Buffer, ffmpegPath: string): Promise<string[]> {
    const loudness = (await loudnessOf(wav, ffmpegPath, LEVEL)) ?? (await loudnessOf(wav, ffmpegPath, `${LEVEL},${AGAIN}`));
    if (loudness === null) return [];
    const lift = Math.min(LOUDNESS - loudness + LIMITED_DB, MOST_LIFT_DB);
    return ['-af', `${LEVEL},volume=${lift.toFixed(1)}dB,${CEILING}`];
}

/** A WAV from the voice worker as MP3, mono, 24 kHz, about 48 kbit/s, at a steady loudness, or null when ffmpeg could not. */
export async function wavToMp3(wav: Buffer, ffmpegPath = process.env.FFMPEG_PATH ?? '/usr/bin/ffmpeg'): Promise<Buffer | null> {
    const result = await runCommand(
        ffmpegPath,
        [...FROM_WAV, '-loglevel', 'error', ...(await levelling(wav, ffmpegPath)), '-ar', '24000', '-c:a', 'libmp3lame', '-b:a', '48k', '-f', 'mp3', 'pipe:1'],
        wav,
        { timeoutMs: 20_000, maxOutputBytes: 4 * 1024 * 1024 }
    ).catch(() => null);
    return result && result.code === 0 && !result.stopped && result.stdout.byteLength > 0 ? Buffer.from(result.stdout) : null;
}
