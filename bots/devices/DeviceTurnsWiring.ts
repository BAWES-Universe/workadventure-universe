/**
 * Puts turns spoken on a linked device (DeviceTurns) together out of the bot server's own parts. Kept apart so that file can be
 * tested with plain stand-ins.
 */
import type { AIService } from '../ai/AIService';
import type { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import type { ToolApprovals } from '../mcp/ToolApprovals';
import type { MakeAsks } from '../mcp/MakeAsks';
import type { SpeechEvidence } from '../voice/protocol';
import type { AdminApiService } from '../server/AdminApiService';
import type { DmReplyService } from '../server/DmReplyService';
import type { NoteHearingService } from '../voice/NoteHearingWiring';
import { previewAtWorker, workerPreviewUrl } from '../voice/VoiceHello';
import { BotVoiceSettings } from '../voice/VoiceSettings';
import { voiceOrbitSettings, voiceWorkerSettings } from '../voice/settings';
import { DeviceTurns, followingYes, type DeviceActing, type SpokenChat } from './DeviceTurns';
import { SpokenVoice, wavToMp3 } from './SpokenVoice';

const ORBIT_TIMEOUT_MS = 5000;

export interface DeviceTurnsDeps {
    admin: AdminApiService;
    ai: Pick<AIService, 'talkOnly' | 'deviceReplySource'>;
    notes: NoteHearingService['spoken'];
    replies: DmReplyService;
    chat?: SpokenChat & Partial<Pick<MatrixDmBridge, 'answerDeviceLine' | 'nextDeviceFollowUp'>>;
    /** The questions asked out loud before an action, and whether a card went into a chat since a time. */
    approvals?: Pick<ToolApprovals, 'spokenQuestion' | 'spokenQuestionNeedsTap' | 'questionHeard' | 'dropSpokenQuestion' | 'onYesEnded'>;
    cardSince?: (roomId: string, at: number) => string | undefined;
    /** The questions asked before making something new. */
    makes?: Pick<MakeAsks, 'get' | 'yes' | 'no' | 'onEnd'>;
    voiceIn?: (bytes: Uint8Array) => Promise<SpeechEvidence>;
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
    const { chat, approvals, cardSince, makes } = deps;
    const acting: DeviceActing | undefined =
        chat?.answerDeviceLine && chat.nextDeviceFollowUp && approvals
            ? {
                  answer: (roomId, matrixUserId, line) => chat.answerDeviceLine!(roomId, matrixUserId, line),
                  followUp: (card) => followingYes(chat.nextDeviceFollowUp!(card), (tell) => approvals.onYesEnded(card, tell)),
                  question: (botId, roomId, person) => approvals.spokenQuestion(botId, roomId, person as Parameters<typeof approvals.spokenQuestion>[2]),
                  needsTap: (botId, roomId, person) => approvals.spokenQuestionNeedsTap(botId, roomId, person as Parameters<typeof approvals.spokenQuestionNeedsTap>[2]),
                  heard: (botId, roomId, person, question) => approvals.questionHeard(botId, roomId, person as Parameters<typeof approvals.questionHeard>[2], question),
                  drop: (botId, roomId, person) => approvals.dropSpokenQuestion(botId, roomId, person as Parameters<typeof approvals.dropSpokenQuestion>[2]),
                  cardSince: (roomId, at) => cardSince?.(roomId, at),
                  ...(makes
                      ? {
                            makes: {
                                get: (id) => makes.get(id),
                                yes: (id) => makes.yes(id, 'device'),
                                no: (id) => makes.no(id, 'device'),
                                onEnd: (id, tell) => makes.onEnd(id, () => tell()),
                            },
                        }
                      : {}),
              }
            : undefined;
    return new DeviceTurns({
        ...(acting ? { acting } : {}),
        ...(deps.voiceIn ? { voiceIn: deps.voiceIn } : {}),
        redeem: (ticket) => admin.redeemDeviceTurn(ticket, ORBIT_TIMEOUT_MS),
        live: (turnId) => admin.deviceTurnLive(turnId, ORBIT_TIMEOUT_MS),
        botConfig: (botId) => replies.getBotConfig(botId, true),
        notes: deps.notes,
        replySource: (providerId, botId, userId) => deps.ai.deviceReplySource(providerId, botId, userId),
        talk: (input) => deps.ai.talkOnly(input),
        chat: deps.chat,
        speak: (input) => voice.speak(input),
        log,
    });
}
