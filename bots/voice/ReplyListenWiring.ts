/**
 * Puts the Listen button's speaking (see ReplyListen) together out of the bot server's own parts: Orbit for what the bot speaks
 * with, the person's allowance and the books; the voice worker for the audio. Kept apart from ReplyListen so that file can be
 * tested with plain stand-ins.
 */
import { randomUUID } from 'crypto';
import type { AdminApiService } from '../server/AdminApiService';
import { ReplyListen } from './ReplyListen';
import { HelloCache, previewAtWorker, workerPreviewUrl } from './VoiceHello';
import { VoiceMeter } from './VoiceMeter';
import { BotVoiceSettings } from './VoiceSettings';
import { voiceListenCacheSettings, voiceOrbitSettings, voiceReplyLimits, voiceWorkerSettings } from './settings';

/** Null where speaking can't work: no Orbit set up for voice (no reply then gets the button). */
export function buildReplyListen(admin: AdminApiService, env: NodeJS.ProcessEnv = process.env): ReplyListen | null {
    if (!admin.isConfigured() || !env.BOT_SERVICE_TOKEN) return null;
    const worker = voiceWorkerSettings(env);
    let previewUrl: string;
    try {
        previewUrl = workerPreviewUrl(worker.url);
    } catch {
        return null;
    }
    const log = (message: string) => console.warn(`[ReplyListen] ${message}`);
    const settings = new Map<string, BotVoiceSettings>();
    const meters = new Map<string, VoiceMeter>();
    return new ReplyListen({
        voice: (botId) => {
            let known = settings.get(botId);
            if (!known) settings.set(botId, (known = new BotVoiceSettings(botId, admin, voiceOrbitSettings(env), log)));
            return known;
        },
        allowance: admin,
        preview: (request, timeoutMs) => previewAtWorker(previewUrl, worker.secret, request, timeoutMs),
        meter: (botId) => {
            let known = meters.get(botId);
            if (!known) meters.set(botId, (known = new VoiceMeter(botId, admin, log)));
            return known;
        },
        limits: voiceReplyLimits(env),
        cache: new HelloCache(voiceListenCacheSettings(env)),
        newId: () => randomUUID(),
        log,
    });
}
