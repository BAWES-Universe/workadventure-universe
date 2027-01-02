/**
 * Puts turns spoken on a linked device (DeviceTurns) together out of the bot server's own parts. Kept apart so that file can be
 * tested with plain stand-ins.
 */
import type { AIService } from '../ai/AIService';
import type { AdminApiService } from '../server/AdminApiService';
import type { DmReplyService } from '../server/DmReplyService';
import type { NoteHearingService } from '../voice/NoteHearingWiring';
import { previewAtWorker, workerPreviewUrl } from '../voice/VoiceHello';
import { BotVoiceSettings } from '../voice/VoiceSettings';
import { voiceOrbitSettings, voiceWorkerSettings } from '../voice/settings';
import { DeviceTurns, type SpokenChat } from './DeviceTurns';
import { SpokenVoice, wavToMp3 } from './SpokenVoice';

const ORBIT_TIMEOUT_MS = 5000;

export interface DeviceTurnsDeps {
    admin: AdminApiService;
    ai: Pick<AIService, 'talkOnly' | 'deviceReplySource' | 'noReplyFor'>;
    notes: NoteHearingService['spoken'];
    replies: DmReplyService;
    chat?: SpokenChat;
    env?: NodeJS.ProcessEnv;
}

export function buildDeviceTurns(deps: DeviceTurnsDeps): DeviceTurns {
    const { admin, replies } = deps;
    const env = deps.env ?? process.env;
    const worker = voiceWorkerSettings(env);
    const log = (message: string) => console.warn(`[DeviceTurns] ${message}`);
    const voice = new SpokenVoice({
        // Nothing kept from before: a voice changed a moment ago is the one heard
        voice: (botId) => new BotVoiceSettings(botId, admin, { ...voiceOrbitSettings(env), activeCacheMs: 0 }, log),
        orbit: admin,
        allowance: admin,
        books: {
            claim: (turnId, maxSeconds, payer) => admin.claimDeviceSpeech(turnId, maxSeconds, payer, ORBIT_TIMEOUT_MS),
            spoken: (turnId, claim, seconds, payer) => admin.recordDeviceSpeech(turnId, claim, seconds, payer, ORBIT_TIMEOUT_MS),
        },
        preview: (request, timeoutMs, signal) => previewAtWorker(workerPreviewUrl(worker.url), worker.secret, request, timeoutMs, fetch, signal),
        toMp3: (wav) => wavToMp3(wav),
        log,
    });
    return new DeviceTurns({
        redeem: (ticket) => admin.redeemDeviceTurn(ticket, ORBIT_TIMEOUT_MS),
        live: (turnId) => admin.deviceTurnLive(turnId, ORBIT_TIMEOUT_MS),
        botConfig: (botId) => replies.getBotConfig(botId, true),
        notes: deps.notes,
        replySource: (providerId, botId, userId) => deps.ai.deviceReplySource(providerId, botId, userId),
        talk: (input) => deps.ai.talkOnly(input),
        noReply: (botId, turnId) => deps.ai.noReplyFor(botId, turnId),
        chat: deps.chat,
        speak: (input) => voice.speak(input),
        log,
    });
}
