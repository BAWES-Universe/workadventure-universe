/**
 * Puts turns spoken on a linked device (DeviceTurns) together out of the bot server's own parts. Kept apart so that file can be
 * tested with plain stand-ins.
 */
import type { AdminApiService } from '../server/AdminApiService';
import type { DmReplyService } from '../server/DmReplyService';
import type { NoteHearingService } from '../voice/NoteHearingWiring';
import { previewAtWorker, workerPreviewUrl } from '../voice/VoiceHello';
import { BotVoiceSettings } from '../voice/VoiceSettings';
import { voiceOrbitSettings, voiceWorkerSettings } from '../voice/settings';
import { DeviceTurns, type SpokenApprovals, type SpokenChat } from './DeviceTurns';
import { SpokenVoice, wavToMp3 } from './SpokenVoice';

export interface DeviceTurnsDeps {
    admin: AdminApiService;
    notes: NoteHearingService['spoken'];
    replies: DmReplyService;
    chat?: SpokenChat;
    approvals?: SpokenApprovals;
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
        preview: (request, timeoutMs) => previewAtWorker(workerPreviewUrl(worker.url), worker.secret, request, timeoutMs),
        toMp3: (wav) => wavToMp3(wav),
        log,
    });
    return new DeviceTurns({
        redeem: (ticket) => admin.redeemDeviceTurn(ticket, 5000),
        botConfig: (botId) => replies.getBotConfig(botId, true),
        notes: deps.notes,
        reply: (botId, person, text, hooks) => replies.reply(botId, person, text, [], hooks),
        chat: deps.chat,
        approvals: deps.approvals,
        speak: (input) => voice.speak(input),
        log,
    });
}
