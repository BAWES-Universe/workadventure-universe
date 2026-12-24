/**
 * The sound of a spoken answer (device link contract v2.2, part 8): the Brick's own voice when it has one turned on, else
 * Universe AI's default voice, made once by the voice worker and turned into MP3. On Universe AI it is one of the person's voice
 * replies, counted before it is spoken and given back when no sound came; on a lent key it is that key's characters and no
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

/** The longest line the voice worker's one-shot path takes, in characters (voice-worker src/preview.ts). */
const WORKER_MAX_CHARACTERS = 1000;
/** When Orbit can't say how long a spoken reply may be, this long: the worker's own default for one line. */
const UNKNOWN_REPLY_SECONDS = 20;
const ORBIT_TIMEOUT_MS = 5000;

export interface DefaultVoice {
    providerId: string;
    adapter: string;
    model: string;
    voiceId: string;
}

export interface SpeakInput {
    botId: string;
    /** The person's uuid, for their voice replies. */
    userId: string;
    turnId: string;
    text: string;
    defaultVoice: DefaultVoice | null;
}

export interface SpokenVoicePorts {
    /** A fresh view of the Brick's voice, so a change made a moment ago is heard. */
    voice(botId: string): VoiceSettings;
    orbit: Pick<VoiceOrbit, 'getVoiceCredentials' | 'getVoiceLimits'>;
    allowance: Pick<AllowanceOrbit, 'checkVoiceAllowance' | 'releaseVoiceReply'>;
    preview(request: HelloPreviewRequest, timeoutMs: number): Promise<HelloPreviewAnswer>;
    toMp3(wav: Buffer): Promise<Buffer | null>;
    log?(message: string): void;
}

interface Chosen {
    speech: HelloPreviewRequest['speech'];
    expression: string;
    /** Whose key speaks. Only a lent key has health to report; only Universe AI is counted. */
    owner: boolean;
    providerId: string;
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
        if (!credentials?.apiKeyEncrypted) return null;
        return {
            settings,
            chosen: {
                speech: {
                    adapter: fallback.adapter,
                    model: fallback.model,
                    voiceId: fallback.voiceId,
                    key: decryptApiKey(credentials.apiKeyEncrypted),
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
        const text = cutAtWord(input.text, maxChars);

        if (!chosen.owner) {
            const answer = await this.ports.allowance.checkVoiceAllowance(input.botId, { userId: input.userId, isGuest: false, turnId: input.turnId });
            // Used up, or Orbit can't be asked: nothing is said
            if (!answer?.allowed) return null;
        }
        const giveBack = async () => {
            if (!chosen.owner) await this.ports.allowance.releaseVoiceReply(input.botId, { turnId: input.turnId });
        };

        let sound: Buffer | null = null;
        try {
            const heard = await this.ports.preview(
                {
                    speech: chosen.speech,
                    text,
                    // A voice set to one language says it in that one; any other follows the answer's
                    lang: chosen.speech.language ?? detectLanguage(text),
                    expression: chosen.expression,
                    maxSeconds,
                },
                HELLO_SPEAK_TIMEOUT_MS
            );
            if ('kind' in heard) {
                if (chosen.owner && heard.kind === 'provider') settings.report(chosen.providerId, 'speech', { ok: false, ...(heard.status !== undefined ? { status: heard.status } : {}), ...(heard.rejected ? { rejected: true } : {}) });
                this.log(`no sound for an answer (${heard.kind})`);
            } else {
                if (chosen.owner) settings.report(chosen.providerId, 'speech', { ok: true });
                sound = await this.ports.toMp3((heard as { wav: Buffer }).wav);
            }
        } finally {
            if (!sound) await giveBack();
        }
        return sound;
    }
}

/** A WAV from the voice worker as MP3, mono, 24 kHz, about 48 kbit/s, or null when ffmpeg could not. */
export async function wavToMp3(wav: Buffer, ffmpegPath = process.env.FFMPEG_PATH ?? '/usr/bin/ffmpeg'): Promise<Buffer | null> {
    const result = await runCommand(
        ffmpegPath,
        ['-hide_banner', '-loglevel', 'error', '-f', 'wav', '-i', 'pipe:0', '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'libmp3lame', '-b:a', '48k', '-f', 'mp3', 'pipe:1'],
        wav,
        { timeoutMs: 20_000, maxOutputBytes: 4 * 1024 * 1024 }
    ).catch(() => null);
    return result && result.code === 0 && !result.stopped && result.stdout.byteLength > 0 ? Buffer.from(result.stdout) : null;
}
