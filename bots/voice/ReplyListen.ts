/**
 * The Listen button on a bot's reply to a voice note: the reply said once, in the bot's own voice, when the person taps it.
 * Nothing plays by itself and nothing is said in any bubble; the audio goes back to the one person who asked.
 *
 * It is paid for as a spoken reply is. On Universe AI each time it is actually spoken is one of the listener's own voice
 * replies (counted by Orbit under its own id before it is asked of the voice company, and given back when no audio came of it);
 * on a lent key it is that key's characters and no allowance is touched. The seconds are booked like a spoken reply's. Audio
 * that was made is kept for a while and played again free, and two taps at once share one making, so tapping again never pays
 * twice while the audio is kept.
 */
import { NOTHING_SAVED_LINE } from '../ai/ArtifactTools';
import { spokenVersion } from './SpokenText';
import type { AllowanceOrbit } from './VoiceAllowance';
import { helloCacheKey, type HelloCache, type HelloPreviewAnswer, type HelloPreviewRequest } from './VoiceHello';
import type { VoiceMeter } from './VoiceMeter';
import type { VoiceSettings } from './VoiceSettings';
import type { ReplyLimits } from './settings';

/** The most the worker says in one go (its MAX_REPLY_CHARACTERS). */
const WORKER_MAX_CHARACTERS = 4000;
/** How long past the reply's own longest length the worker may take to make it, in milliseconds. */
const SPEAK_WAIT_MS = 30_000;

export interface ReplyListenPorts {
    voice(botId: string): VoiceSettings;
    allowance: Pick<AllowanceOrbit, 'checkVoiceAllowance' | 'releaseVoiceReply'>;
    preview(request: HelloPreviewRequest, timeoutMs: number): Promise<HelloPreviewAnswer>;
    meter(botId: string): Pick<VoiceMeter, 'add'>;
    /** The reply limits used when the bot has none of its own. */
    limits: Pick<ReplyLimits, 'maxChars' | 'maxSeconds'>;
    cache: HelloCache;
    newId(): string;
    log?(message: string): void;
}

export type ListenFailure =
    | { status: 409; error: 'voice_off' }
    /** The person's voice replies are used up until `resetsAt`. */
    | { status: 429; error: 'used_up'; resetsAt: string }
    | { status: 429; error: 'busy' }
    | { status: 503; error: 'unavailable' }
    | { status: 502; error: 'provider' };

export type ListenResult = { ok: true; wav: Buffer; ms: number } | ({ ok: false } & ListenFailure);

const fail = (failure: ListenFailure): ListenResult => ({ ok: false, ...failure });

/** The words of a reply as speech: the same cut a reply said in a bubble gets. */
export function listenWords(reply: string, maxChars: number): string {
    // A reply that still carries the "nothing was saved" line said it made something it did not: only the line is true
    if (reply.includes(NOTHING_SAVED_LINE)) return NOTHING_SAVED_LINE;
    return spokenVersion(reply, Math.min(maxChars, WORKER_MAX_CHARACTERS));
}

export class ReplyListen {
    /** Replies being spoken now, by bot, reply and person: a second tap waits for the first instead of paying again. */
    private readonly making = new Map<string, Promise<ListenResult>>();

    constructor(private readonly ports: ReplyListenPorts) {}

    /** Whether a reply of this bot could be listened to now: what decides if it gets the button. Never throws. */
    async canSpeak(botId: string): Promise<boolean> {
        try {
            return !('reason' in (await this.ports.voice(botId).active()));
        } catch {
            return false;
        }
    }

    /** `replyId` names the message; `text` is the message as the server read it, never words the person's device sent. */
    listen(input: { botId: string; personId: string; replyId: string; text: string }): Promise<ListenResult> {
        const key = `${input.botId}\u0000${input.replyId}\u0000${input.personId}`;
        const running = this.making.get(key);
        if (running) return running;
        const next = this.speak(input)
            .catch(() => fail({ status: 503, error: 'unavailable' }))
            .finally(() => this.making.delete(key));
        this.making.set(key, next);
        return next;
    }

    private async speak({ botId, personId, text }: { botId: string; personId: string; text: string }): Promise<ListenResult> {
        const settings = this.ports.voice(botId);
        const active = await settings.active();
        if ('reason' in active) return fail(active.reason === 'orbit' ? { status: 503, error: 'unavailable' } : { status: 409, error: 'voice_off' });
        const session = await settings.sessionSettings(active);
        if (!session) return fail({ status: 503, error: 'unavailable' });
        const words = listenWords(text, active.replyLimits?.maxChars ?? this.ports.limits.maxChars);
        if (!words) return fail({ status: 503, error: 'unavailable' });
        // Read after the keys were served: it says which key spoke, named back with the report
        const { providerId, owner, keyVersion } = active.providers.speech;
        const version = keyVersion ? [keyVersion] : [];
        // How long this Brick's replies may be cuts the audio, so it is part of what is kept
        const maxSeconds = active.replyLimits?.maxSeconds ?? this.ports.limits.maxSeconds;
        const cacheKey = helloCacheKey({ speechProviderId: providerId, speech: session.speech, expression: session.expression, text: words, maxSeconds });
        const kept = this.ports.cache.get(cacheKey);
        if (kept) return { ok: true, wav: kept.wav, ms: kept.ms };

        const turnId = `listen-${this.ports.newId()}`;
        let counted = false;
        let delivered = false;
        try {
            if (!owner) {
                const verdict = await this.ports.allowance.checkVoiceAllowance(botId, { userId: personId, isGuest: false, turnId });
                if (!verdict) return fail({ status: 503, error: 'unavailable' });
                if (verdict.allowed === false) return fail({ status: 429, error: 'used_up', resetsAt: verdict.resetsAt });
                counted = true;
            }
            const answer = await this.ports.preview(
                { speech: session.speech, text: words, ...(active.profile.language ? { lang: active.profile.language } : {}), expression: session.expression, maxSeconds, reply: true },
                maxSeconds * 1000 + SPEAK_WAIT_MS
            );
            if (answer.ok === false) {
                if (answer.kind === 'provider') {
                    if (owner) {
                        settings.report(providerId, 'speech', { ok: false, ...(answer.status !== undefined ? { status: answer.status } : {}), ...(answer.rejected ? { rejected: true } : {}) }, ...version);
                    }
                    return fail({ status: 502, error: 'provider' });
                }
                this.ports.log?.(`listen: the voice worker could not speak it (${answer.kind})`);
                return fail(answer.kind === 'busy' ? { status: 429, error: 'busy' } : { status: 503, error: 'unavailable' });
            }
            if (owner) settings.report(providerId, 'speech', { ok: true }, ...version);
            delivered = true;
            this.ports.meter(botId).add({ part: 'speaking', key: turnId, ms: answer.ms, who: { userId: personId, isGuest: false }, owner });
            this.ports.cache.set(cacheKey, { text: words, wav: answer.wav, ms: answer.ms });
            return { ok: true, wav: answer.wav, ms: answer.ms };
        } finally {
            // Never spoken: the reply that was counted is given back (it gives back at most once, and never throws)
            if (counted && !delivered) void this.ports.allowance.releaseVoiceReply(botId, { turnId }).catch(() => undefined);
        }
    }
}
