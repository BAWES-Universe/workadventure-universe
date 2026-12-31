/**
 * Bot Server Entry Point
 * 
 * Main server process that:
 * - Starts HTTP server (Express)
 * - Initializes BotManager
 * - Connects to Redis (for BotRegistry)
 * - Loads bots from storage on startup
 * - Handles graceful shutdown
 */

import "./instrument";
import { installAxiosErrorRedaction } from "./redactAxiosErrors";
import { installEmailRedaction } from "./redactEmails";

import { randomUUID } from 'crypto';
import { watchFileLimits } from './watchFileLimits';
import { BotManager } from './BotManager';
import { BotAPI, type BotAPIOptions } from './BotAPI';
import { deliverReports, saidNotices } from './ReportDelivery';
import { AdminApiService } from './AdminApiService';
import { BotRegistry } from './BotRegistry';
import { brickChangedEverywhere, listenForBrickChanges } from './brickChanges';
import { BrickRunner } from './BrickRunner';
import { BrickSkillChecks } from './BrickSkillChecks';
import { createBrickWorkService } from './BrickWorkService';
import { ComputerReports } from './ComputerReports';
import { movementLogger } from '../utils/MovementLogger';
import { DmReplyService, instructionsFor, type DmRoomLink } from './DmReplyService';
import { ModelTaskRunner } from './BrickTaskModel';
import { TaskApps } from './BrickTaskApps';
import { readWebPageForTool } from '../ai/AIService';
import { botMatrixId, matrixIntentionallyOff, readMatrixConfig } from '../matrix/MatrixConfig';
import { OrbitActions } from '../mcp/OrbitActions';
import { askOrbitAboutAppUse, sayOwnerNote, settleWithOrbit } from '../mcp/AppUse';
import { ToolApprovals, type CardSurface } from '../mcp/ToolApprovals';
import { NearbyAsks } from '../mcp/NearbyAsks';
import { QuestionCards } from '../mcp/QuestionCards';
import { verifyMatrixRegistration } from '../matrix/verifyMatrixRegistration';
import { MatrixAppServiceClient } from '../matrix/MatrixAppServiceClient';
import { MatrixDmBridge, type CarriedPart, type DirectChatAnswer, type GuestChatNote } from '../matrix/MatrixDmBridge';
import { createComputerModelRelay, relayOrbitFor } from './ComputerModelRelay';
import { createFaultReplayRoute } from './ComputerFaultReplayRoute';
import { createRefusalNotes, FAULT_EVIDENCE_MESSAGES, startAgedEvidence } from './ComputerRefusals';
import { RedisEvidenceStore, RedisSharedCalls } from './ComputerEvidenceStore';
import { wireComputerStartKeys } from './ComputerStartKeys';
import { BaseBehavior } from '../behaviors/BaseBehavior';
import { RedisToolCallsSettingStore, type ToolCallsRedis } from './ToolCallsSettingStore';
import { createComputerRunner, probeRelay, relayUrlFromEnv, runnerOrbitFor, type ComputerRunner } from './ComputerRunner';
import { createScreenGateway, screenOrbitFor, type ScreenGateway } from './ComputerScreenGateway';
import { stopInOrder } from './stopInOrder';
import { pretendRunnerOn } from '../ai/ComputerPretendRunner';
import { ChatPurgeSweeper } from '../services/ChatPurges';
import { linkOfStore } from '../services/ChatFiles';
import { COMPUTER_FILE_JOB_TOOL, COMPUTER_FILE_OFF_TOOL, fileJobEntry, fileJobVerdict, isBuiltInFileAction } from '../mcp/ComputerFileCard';
import { askToMeetEntry, askToMeetVerdict, isAskToMeetAction } from '../mcp/PeopleCard';
import { sendAskToMeet } from '../ai/PeopleTools';
import { TEAM_SHARE_TOOL, isBuiltInTeamAction, teamEntry, teamShareWords, teamVerdict } from '../mcp/TeamCard';
import { runTeamChange } from '../ai/TeamTools';
import { askAgainWhenOn, startFileJob } from '../ai/ComputerFileJob';
import { createMatrixAppServiceRouter, type MatrixAppServiceRouter } from '../matrix/MatrixAppServiceRouter';
import { createEventInbox, RECOVER_EVERY_MS } from '../matrix/MatrixEventInbox';
import { uploadAttachment } from '../matrix/uploadAttachment';
import { botWokaPicture } from '../matrix/wokaPicture';
import type { BotAvailability } from '../matrix/BotStatusNotes';
import type { Router } from 'express';
import * as path from 'path';
import * as Sentry from '@sentry/node';
import { LoadMeter } from '../services/filereading/LoadMeter';
import { FileReadingWatch } from '../services/filereading/FileReadingWatch';
import { ParserPool } from '../services/filereading/ParserPool';
import { VoiceLoadWatch, readWorkerLoad, voiceLoadSettings, workerStatsUrl } from '../voice/VoiceLoad';
import { voiceWorkerSettings } from '../voice/settings';
import type { DeviceTurns } from '../devices/DeviceTurns';
import { buildDeviceTurns } from '../devices/DeviceTurnsWiring';
import { createDeviceTurnRoutes } from '../devices/deviceRoutes';
import { sharedNoteHearing, type NoteHearingService } from '../voice/NoteHearingWiring';
import { captureServerEvent } from '../ai/PostHogClient';

// Before anything calls Orbit or an MCP server: a failed call must never put a token or a transcript in the logs
installAxiosErrorRedaction();
// Sentry is up (./instrument), so what it is handed is clean too
installEmailRedaction();

// Environment variables
const BOT_SERVER_PORT = parseInt(process.env.BOT_SERVER_PORT || '3001', 10);
const ADMIN_API_URL = process.env.ADMIN_API_URL || '';
const ADMIN_API_TOKEN = process.env.ADMIN_API_TOKEN || '';
const REDIS_HOST = process.env.REDIS_HOST || 'localhost';
const REDIS_PORT = parseInt(process.env.REDIS_PORT || '6379', 10);
const REDIS_PASSWORD = process.env.REDIS_PASSWORD || '';
const REDIS_DB_NUMBER = parseInt(process.env.REDIS_DB_NUMBER || '1', 10);
const BOT_SERVER_ID = process.env.BOT_SERVER_ID || 'server-1';

// Initialize services
const adminApiService = new AdminApiService(ADMIN_API_URL, ADMIN_API_TOKEN);

const botRegistry = new BotRegistry(BOT_SERVER_ID, {
    host: REDIS_HOST,
    port: REDIS_PORT,
    password: REDIS_PASSWORD || undefined,
    db: REDIS_DB_NUMBER,
});

const botManager = new BotManager(adminApiService, botRegistry);

// Direct messages to bots over Matrix (off unless MATRIX_* is set). Synapse pushes events here; no socket per bot.
const preRouters: Router[] = [];
let matrixBridge: MatrixDmBridge | null = null;
let matrixRouter: MatrixAppServiceRouter | null = null;
let noteHearing: NoteHearingService | null = null;
let dmStatus: ((botIds: string[]) => Promise<Record<string, BotAvailability | 'unknown'>>) | undefined;
let dmReplies: DmReplyService | undefined;
let dmCards: CardSurface | undefined;

// The card a bot shows before a tool that asks first runs, saved in Orbit: in the person's direct message (#1657), or in a
// bubble to the person who asked alone, with one plain line for everyone (#1658). Built before direct messages, so a bubble
// has its cards with or without them.
const aiService = botManager.getAIService();
// The key of a computer job's start waits in the shared store while its outcome is open, so a restart between a start and its answer never makes a second job (a second charge)
wireComputerStartKeys(aiService, () => botRegistry.evidenceClient(), () => botRegistry.sharedStoreExpected());
// A bot whose owner turned "Show app use" off stays off through a restart of this server while Orbit does not answer (game #2173)
BaseBehavior.setToolCallsSettingStore(new RedisToolCallsSettingStore(() => botRegistry.evidenceClient() as unknown as ToolCallsRedis | null));
// The address a Brick's computer calls for its AI (OpenAI format, /v1): Orbit checks the key and the room, the provider's key stays here
// The relay notes what it refused for a person's allowance or rules, and the runner of the same job reads it to tell whose failure a turn was
// and records how each model call ended in Orbit's durable fault record, which Orbit judges a failed job's refund by (never held up for it)
// The rows Orbit has not taken yet are also kept in the shared store (Redis), so a restart of this server does not lose the evidence a failed job's
// refund rests on: they are sent again, unchanged, when the server is back (see resumeEvidence)
const computerRefusals = createRefusalNotes(Date.now, {
    sink: (botId, jobId, rows) => adminApiService.computerJobFaults(botId, jobId, rows as unknown as Array<Record<string, unknown>>),
    store: new RedisEvidenceStore(() => botRegistry.evidenceClient()),
    // A machine's calls reach whichever bot server the load balancer picks (a rolling deploy runs two for a while), the runner of its job lives on one:
    // the servers tell each other where a call arrived, so a runner never concludes "no call reached the relay" from its own notes alone
    shared: new RedisSharedCalls(() => botRegistry.evidenceClient(), randomUUID()),
    // Whether this process's runner is working the job this moment (a server that lost the job to another one, or has no runner, runs nothing)
    runsHere: (jobId) => computerRunner?.active().includes(jobId) === true,
    // Told once: a row the shared store could not keep (it is still in memory and still sent), a row Orbit has not taken for an hour, and a row Orbit
    // refused alone while it took others (set aside, kept 30 days), and one Orbit refused with none taken lately (kept, sent again). Ids only.
    report: (what, info) =>
        Sentry.captureMessage(FAULT_EVIDENCE_MESSAGES[what], {
            level: 'warning',
            tags: { area: 'computer-fault-evidence', what },
            extra: info,
        }),
});
preRouters.push(createComputerModelRelay({ orbit: relayOrbitFor(adminApiService), routeFor: (botId) => aiService.relayRoute(botId), refusals: computerRefusals }));
// The operator's way to send the dead letters of the fault record again now (bot service token; counts only)
preRouters.push(createFaultReplayRoute({ token: () => process.env.BOT_SERVICE_TOKEN, replay: (jobId) => computerRefusals.replayDeadLetters(jobId) }));
// Every bot hears voice notes (plan v3): what a bot's reply would run on decides whether the note is checked against the person's
// replies before it is heard, and what the hearing provider still holds is deleted until it confirms
{
    const hearing = sharedNoteHearing(adminApiService);
    hearing?.useReplySource(async (botId) => {
        const config = botManager.getBot(botId)?.getFullConfig() ?? (await adminApiService.getBotConfiguration(botId, 5000, { bricks: true }).catch(() => null));
        return config?.aiProviderRef ? aiService.replySource(config.aiProviderRef, botId) : null;
    });
    hearing?.startCleaning();
}
const nearbyAsks = new NearbyAsks({
    bot: (botId) => botManager.getBot(botId),
    quick: async (botId, system, prompt, timeoutMs) => {
        const provider = botManager.getBot(botId)?.getFullConfig()?.aiProviderRef;
        if (!provider) return '';
        return aiService.quickGenerate(provider, system, prompt, botId, timeoutMs);
    },
    approvals: () => approvals,
});
const orbitActions = new OrbitActions(() => {
    const serviceToken = process.env.BOT_SERVICE_TOKEN;
    return ADMIN_API_URL && ADMIN_API_TOKEN && serviceToken ? { adminApiUrl: ADMIN_API_URL, adminApiToken: ADMIN_API_TOKEN, serviceToken } : null;
});
// Before every use of an App on a connection (a person's own, lent to a universe, or a universe's own), Orbit is asked (#2001)
aiService.useAppUse(
    askOrbitAboutAppUse(() => {
        const serviceToken = process.env.BOT_SERVICE_TOKEN;
        return ADMIN_API_URL && serviceToken ? { adminApiUrl: ADMIN_API_URL, serviceToken } : null;
    })
);
// What a try at a shared job came to is told to Orbit (#2006); the owner is told once, in their own chat with the Brick, that the day's uses ran out
aiService.useAppSettle(
    settleWithOrbit(() => {
        const serviceToken = process.env.BOT_SERVICE_TOKEN;
        return ADMIN_API_URL && serviceToken ? { adminApiUrl: ADMIN_API_URL, serviceToken } : null;
    }),
    async (botId, note) => {
        if (matrixBridge) await sayOwnerNote((matrixUserId, text, transactionId) => matrixBridge.speakInDirectChat(botId, matrixUserId, text, transactionId), botId, note);
    }
);
const cardSurface: CardSurface = {
    send: (botId, roomId, content) => (dmCards ? dmCards.send(botId, roomId, content) : Promise.reject(new Error('Direct messages are off'))),
    say: (botId, roomId, text) => (dmCards ? dmCards.say(botId, roomId, text) : Promise.reject(new Error('Direct messages are off'))),
};
// The question cards a bot shows before a big job (#1661): kept here, and a pick goes back to the bot as what the person said
const questions = new QuestionCards({
    cards: cardSurface,
    nearby: nearbyAsks,
    waitMinutes: async (botId) => (await orbitActions.cardSettings(botId)).cardWaitMinutes,
    onlyTheirs: (botId, roomId) => matrixBridge?.roomIsOnlyBrickAnd(botId, roomId) ?? false,
    // The bot goes on with the pick in the background: the tap that brought it is not held until the job is done
    picked: async ({ botId, roomId, person, nearby, text }) => {
        if (nearby) {
            if (person.playerId === undefined) return false;
            // Whether the bot took it on: false when the person left the bubble or chat is closed to them now
            return (await botManager.getBot(botId)?.answerFromCard(roomId, person.playerId, text).catch(() => false)) ?? false;
        }
        void matrixBridge?.carryOnWith(roomId, person, text);
    },
});
const approvals = new ToolApprovals({
    orbit: orbitActions,
    cards: cardSurface,
    nearby: nearbyAsks,
    questions,
    // Built-in file, friend and team cards ask here before the action runs.
    gate: {
        decide: async (call) => {
            if (isBuiltInFileAction(call.toolName, call.serverId)) return fileJobVerdict(call.toolName);
            if (isBuiltInTeamAction(call.toolName, call.serverId)) return teamVerdict();
            return isAskToMeetAction(call.toolName, call.serverId) ? askToMeetVerdict() : aiService.gate.decide(call);
        },
    },
    tools: {
        find: async (botId, toolName, serverId) => {
            if (isBuiltInFileAction(toolName, serverId)) return fileJobEntry(botId, toolName);
            if (isBuiltInTeamAction(toolName, serverId)) return teamEntry(botId, toolName);
            return isAskToMeetAction(toolName, serverId) ? askToMeetEntry(botId) : aiService.findToolEntry(botId, toolName, serverId);
        },
        run: async (botId, entry, toolName, args, playerUuid, use) => {
            // The tap on "Send" (Ask to meet): the words the card was saved with, as the person who tapped
            if (isAskToMeetAction(toolName, entry.serverId)) return sendAskToMeet((targetUuid, hello) => adminApiService.askToMeet(botId, playerUuid, targetUuid, hello), args);
            // The tap on "Start on the computer": the job starts from the arguments the card was saved with
            if (isBuiltInFileAction(toolName, entry.serverId) && toolName === COMPUTER_FILE_JOB_TOOL) return startFileJob(adminApiService, botId, playerUuid, args, use.callId, Date.now(), use.afterCard, use.approvedAt);
            // The tap on "It's on, ask me again": the first card is asked again, only if the computer is on
            if (isBuiltInFileAction(toolName, entry.serverId) && toolName === COMPUTER_FILE_OFF_TOOL) {
                return askAgainWhenOn(adminApiService, botId, playerUuid, args, async (shown) => {
                    const first = fileJobEntry(botId, COMPUTER_FILE_JOB_TOOL);
                    if (!first) return { error: 'That could not be asked.' };
                    const proposed = await approvals.propose({ botId, roomId: shown.room, person: { uuid: playerUuid }, toolName: COMPUTER_FILE_JOB_TOOL, toolTitle: first.title, entry: first, args: { ...shown }, decision: fileJobVerdict(COMPUTER_FILE_JOB_TOOL) });
                    return proposed.kind === 'run' ? { error: 'That could not be asked.' } : proposed.result;
                });
            }
            // The tap on "Send to team": exactly the words the card showed go to the team chat, and nothing else
            if (isBuiltInTeamAction(toolName, entry.serverId) && toolName === TEAM_SHARE_TOOL) return sendToTeam(botId, playerUuid, args);
            // The tap on a change to a shared Brick: Orbit does it, and checks the person who tapped on every step
            if (isBuiltInTeamAction(toolName, entry.serverId)) return runTeamChange(adminApiService, botId, playerUuid, args);
            const config = botManager.getBot(botId)?.getFullConfig() ?? (await dmReplies?.getBotConfig(botId).catch(() => null));
            return aiService.runApprovedTool(botId, entry, toolName, args, playerUuid, config?.toolTimeoutSeconds, use);
        },
    },
    roomStillTheirs: (botId, roomId, matrixUserId) => matrixBridge?.roomStillTheirs(botId, roomId, matrixUserId) ?? false,
    roomIsOnlyTheirs: (botId, roomId, personUuid) => matrixBridge?.roomIsOnlyBrickAnd(botId, roomId, personUuid) ?? false,
    directRoomIs: async (botId, roomId, matrixUserId) => (await matrixBridge?.isDirectRoomOf(botId, roomId, matrixUserId)) ?? false,
    unshownCards: {
        mark: (actionId) => botRegistry.markTaskCardUnshown(actionId),
        marked: (actionId) => botRegistry.taskCardUnshown(actionId),
        clear: (actionId) => botRegistry.clearTaskCardUnshown(actionId),
    },
    followUp: (outcome) => matrixBridge?.sayHowItEnded(outcome) ?? Promise.resolve(),
    // GitHub said no to a call the owner approved: their card, where the card that asked was
    gitHubCard: async ({ botId, roomId, person, nearby }, card) => {
        if (nearby) return nearbyAsks.gitHub(botId, roomId, person, card);
        if (person.matrixUserId) await matrixBridge?.sendGitHubAccess(botId, roomId, person.matrixUserId, card);
    },
});
aiService.useApprovals(approvals);
aiService.useNearbyAsks(nearbyAsks);
let dmRoom: ((botId: string) => Promise<DmRoomLink | undefined>) | undefined;
let directChat: ((botId: string, chatId: string) => Promise<DirectChatAnswer>) | undefined;
let teamChat: BotAPIOptions['teamChat'];
let brickChanged: ((botId: string, ownerId: string) => boolean) | undefined;
let carryGuestChat: ((botId: string, chatId: string, carryId: string, lines: GuestChatNote[], part?: CarriedPart | null) => Promise<'sent' | 'already' | 'wait' | 'not_brick'>) | undefined;
let carryBrick: ((botId: string) => Promise<boolean>) | undefined;
/** How often Orbit is asked to remove deleted Bricks whose days are over (#1996). Nothing depends on when it runs. */
const BRICK_SWEEP_EVERY_MS = 60 * 60 * 1000;
// A job that stopped renewing its room is stopped safely and jobs in line are tried again (#2000)
const COMPUTER_SWEEP_EVERY_MS = 60 * 1000;
const COMPUTER_RUNNER_EVERY_MS = 10 * 1000;
let brickSweepInterval: NodeJS.Timeout | undefined;
let matrixRecoverInterval: NodeJS.Timeout | undefined;
let computerSweepInterval: NodeJS.Timeout | undefined;
let computerRunner: ComputerRunner | undefined;
/** Clears the chat rooms of Bricks Orbit purged for good (register R29). */
let chatPurges: ChatPurgeSweeper | undefined;
let deviceTurns: DeviceTurns | undefined;
/** Ends the retries of listening for Brick changes from other bot servers, at shutdown. */
let stopBrickListening: (() => void) | undefined;
/** How often Orbit is asked for the goals and tasks that fell due (#2002). Nothing depends on exactly when: Orbit is the scheduler. */
const BRICK_DUE_EVERY_MS = 60 * 1000;
let brickRunner: BrickRunner | undefined;
let brickSkillChecks: BrickSkillChecks | undefined;
// A request one Brick passed to another has someone waiting on it (game #2277): picked up, checked for Stop and answered within seconds
const BRICK_WORK_EVERY_MS = 10 * 1000;
let brickWork: ReturnType<typeof createBrickWorkService>['runner'] | undefined;
/** Brick tells the person how a computer job went, in their own chat with it (the report back). */
let computerReports: ComputerReports | undefined;
const COMPUTER_REPORTS_EVERY_MS = 10 * 1000;

/** Turns direct messages on once Synapse accepts this bot server's registration; leaves them off otherwise. */
/** Real computers: Orbit's sweep, and the runner that works the jobs Orbit says are running. They need no Matrix, so they start whether or not direct messages are set up. */
/** Replays the evidence of failed computer jobs that Orbit has not taken, kept in the shared store, every 5 minutes (and at start). */
const EVIDENCE_REPLAY_EVERY_MS = 5 * 60 * 1000;
/** Dead letters are offered again once a day. */
const DEAD_LETTER_REPLAY_EVERY_MS = 24 * 60 * 60 * 1000;
/** Sends again the evidence of failed computer jobs that was kept when this server stopped. The shared store may not be up yet: it is asked again a few times. */
function resumeEvidence(attempt = 0): void {
    const delays = [0, 2000, 10_000, 30_000, 120_000, 300_000];
    void computerRefusals.resume().then((read) => {
        if (read || attempt + 1 >= delays.length) {
            if (!read) console.warn('[BotServer] The evidence kept for failed computer jobs could not be read; rows made from now on are still kept.');
            return;
        }
        const timer = setTimeout(() => resumeEvidence(attempt + 1), delays[attempt + 1]);
        timer.unref?.();
    });
}

function startComputers(): void {
    resumeEvidence();
    // Again every 5 minutes: only evidence is sent (under the same call ids, Orbit keeps one row per job and call); nothing is ever run again
    const evidenceReplay = setInterval(() => void computerRefusals.resume(), EVIDENCE_REPLAY_EVERY_MS);
    evidenceReplay.unref?.();
    // The dead letters (rows Orbit refused alone) are offered again once a day under the same ids: one Orbit takes leaves them, one it refuses again stays
    const deadLetterReplay = setInterval(() => void computerRefusals.replayDeadLetters(), DEAD_LETTER_REPLAY_EVERY_MS);
    deadLetterReplay.unref?.();
    // Rows close to the end of the time they are kept are told to the operators (Sentry) in time to replay them: at start (the store may not be up yet) and then every hour
    startAgedEvidence(computerRefusals);
    computerSweepInterval = setInterval(() => void adminApiService.sweepComputers(), COMPUTER_SWEEP_EVERY_MS);
    computerSweepInterval.unref?.();
    // A development server that pretends (COMPUTER_PRETEND_RUNNER=yes) has no runner
    if (pretendRunnerOn()) return;
    const relayUrl = relayUrlFromEnv();
    // The host only: never a path, a token or anything after it
    console.log(`[BotServer] Computer model address for machines: ${relayUrl ? new URL(relayUrl).host : 'none (a job will end with a clear line)'}`);
    computerRunner = createComputerRunner({ orbit: runnerOrbitFor(adminApiService), relayUrl, refusals: computerRefusals, relayProbe: (relay) => probeRelay(relay), fileLink: async (store) => {
            const link = await linkOfStore(store);
            // Orbit copies over https only: say which kind of store gave a plain http link (never the link itself, it carries its key)
            if (link && !/^https:\/\//i.test(link)) console.warn(`[BotServer] A chat file's link for a computer is not https (store kind: ${'url' in store ? 'kept link' : 'bucket'}); Orbit will refuse it.`);
            return link;
        } });
    computerRunner.start(COMPUTER_RUNNER_EVERY_MS);
}

function startSkillChecks(): void {
    // Every skill is read on the Brick's own AI before it is added
    brickSkillChecks = new BrickSkillChecks({
        orbit: (body) => adminApiService.skillCall(body),
        ai: aiService,
        brick: async (brickId) => {
            const config = await adminApiService.getBotConfiguration(brickId, 5000, { bricks: true });
            if (!config || !config.brick) return null;
            return { name: config.name || 'Brick', instructions: instructionsFor(config), providerId: config.aiProviderRef ?? null, deleted: config.brick.deleted === true };
        },
    });
    brickSkillChecks.start();
}

/** The tap on the card that sends words from a person's own chat to the team chat: checked again, and said as it went. */
async function sendToTeam(botId: string, userUuid: string, args: unknown): Promise<unknown> {
    const words = teamShareWords(args);
    const sent = words && matrixBridge ? await matrixBridge.shareWithTeam(botId, userUuid, words) : 'failed';
    if (sent === 'sent') return 'Sent to the team chat: these words only.';
    const why = { no_team: 'There is no team chat for them any more', held: "Someone in the team chat can't use this Brick any more", failed: 'The team chat could not be reached' }[sent];
    return { error: `${why}, so nothing was sent.`, outcome: 'not_sent' };
}

async function setupMatrix(): Promise<void> {
    const matrixConfig = readMatrixConfig();
    if (!matrixConfig) return;
    const matrixClient = new MatrixAppServiceClient(matrixConfig);
    if (!(await verifyMatrixRegistration(matrixClient, matrixConfig))) return;
    const dmReplyService = new DmReplyService(botManager);
    dmReplies = dmReplyService;
    // The card a bot shows in the person's direct message (#1657) goes through the Matrix account of the bot
    const botUser = (botId: string) => botMatrixId(matrixConfig.domain, botId) ?? '';
    dmCards = {
        // Through the bridge: nothing is sent as a Brick whose purge has begun, and the purge waits for a card already being sent
        send: (botId, roomId, content) => {
            const sendIt = () => matrixClient.sendMessage(botUser(botId), roomId, content);
            return matrixBridge ? matrixBridge.sendAsBrick(botId, sendIt) : sendIt();
        },
        say: async (botId, roomId, text) => {
            const sendIt = () => matrixClient.sendText(botUser(botId), roomId, text);
            void (await (matrixBridge ? matrixBridge.sendAsBrick(botId, sendIt) : sendIt()));
        },
    };
    matrixBridge = new MatrixDmBridge(matrixConfig, matrixClient, {
        approvals,
        getBotConfig: (botId, fresh) => dmReplyService.getBotConfig(botId, fresh),
        visitorHelp: (help) => adminApiService.recordVisitorHelp(help),
        checkAccess: (botId, chatId) => adminApiService.checkDmAccess(botId, chatId),
        noteSaid: (botId, userUuid, at) => adminApiService.instructionsTold(botId, userUuid, at),
        appConnected: async (botId, userUuid, app) => (await adminApiService.appsOfferableFor(botId, userUuid)).some((one) => one.key.toLowerCase() === app.toLowerCase() && one.connected),
        appName: async (botId, userUuid, app) => (await adminApiService.appsOfferableFor(botId, userUuid)).find((one) => one.key.toLowerCase() === app.toLowerCase() && one.connected)?.name ?? null,
        undoAnswers: (botId, userUuid, from, to, change) => adminApiService.undoAnswerLength(botId, userUuid, from, to, change),
        readyApps: (botId, userUuid) => adminApiService.claimReadyAppAsks(botId, userUuid),
        confirmReadyApps: (botId, userUuid, keys) => adminApiService.confirmReadyAppAsks(botId, userUuid, keys),
        releaseReadyApps: (botId, userUuid, keys) => adminApiService.releaseReadyAppAsks(botId, userUuid, keys),
        reply: (botId, person, text, attachments, hooks) => dmReplyService.reply(botId, person, text, attachments, hooks),
        friendDraft: (botId, question) => dmReplyService.friendDraft(botId, question),
        keepPosted: (botId, person, words, at, eventId, posted) => dmReplyService.keepPosted(botId, person, words, at, eventId, posted),
        forgetMark: (botId) => dmReplyService.forgetMark(botId),
        rooms: botRegistry,
        team: { orbit: adminApiService, reply: (botId, ask) => dmReplyService.teamReply(ask) },
        uploadAttachment,
        stopReview: async (botId, userUuid, reviewId, roomId) => {
            const ended = await adminApiService.endFileReview(botId, userUuid, reviewId, 'you_stopped', roomId);
            return ended.ok ? ended.review : null;
        },
        noteHearing: (noteHearing = sharedNoteHearing(adminApiService)) ?? undefined,
        offerLesson: (request) => adminApiService.offerLesson(request),
        noteLanguages: (botId, person) => dmReplyService.typedLanguagesFor(botId, person),
        restingLine: (config, text, asker) => dmReplyService.restingLine(config, text, asker),
        waiting: botRegistry,
        wokaPicture: (config) => botWokaPicture(config, { wokaList: (roomUrl, botId) => adminApiService.getBotWokaList(roomUrl, botId) }),
    });
    // From a person's own chat, a shared Brick can read its team chat
    const teamBridge = matrixBridge;
    aiService.teamChatPort = { available: (botId, userUuid) => teamBridge.hasTeamChat(botId, userUuid), read: (botId, userUuid) => teamBridge.readTeamChat(botId, userUuid) };
    teamChat = { open: (botId, userUuid) => teamBridge.openTeamChat(botId, userUuid), sync: (botId) => teamBridge.syncTeamChat(botId) };
    // An answer one person got in nearby chat, with others around, is found again in their direct messages (#1993)
    const answersBridge = matrixBridge;
    aiService.keepPrivateAnswersIn({
        keep: (botId, chatId, text) => void answersBridge.keepNearbyAnswer(botId, chatId, text),
        opened: (botId, chatId, roomId) => void answersBridge.openedFromNearby(botId, chatId, roomId),
    });
    // Every event is KEPT in the shared store before Matrix is answered (the durable inbox): an event Matrix sends again is handled once, and one whose server died is taken up here
    // instead of being lost behind a marker (GPT's sixth answer, finding 9)
    matrixRouter = createMatrixAppServiceRouter(matrixConfig, matrixBridge, { inbox: createEventInbox(() => botRegistry.evidenceClient(), { expected: () => botRegistry.sharedStoreExpected() }) });
    preRouters.push(matrixRouter);
    // What is said on a linked device (the device gateway hands it over with a one-time ticket): heard and answered like a
    // direct message. Where notes can't be heard there is nothing to hand it to, and the device is told it failed
    if (noteHearing) {
        preRouters.push(
            createDeviceTurnRoutes(
                (deviceTurns = buildDeviceTurns({ admin: adminApiService, ai: aiService, notes: noteHearing.spoken, replies: dmReplyService, chat: matrixBridge }))
            )
        );
    }
    const saidReportNotices = saidNotices(() => botRegistry.evidenceClient());
    // Every half minute: the events whose server went away are taken up here, oldest first
    matrixRecoverInterval = setInterval(() => {
        void matrixRouter?.recover();
        void deliverReports(
            (body) => adminApiService.reportWork(body),
            async (botId, address, text, key) => 'eventId' in (await answersBridge.speakInDirectChat(botId, address, text, key)),
            undefined,
            undefined,
            saidReportNotices
        );
    }, RECOVER_EVERY_MS);
    matrixRecoverInterval.unref?.();
    // The game shows a bot's state in its chat header and the People list. Same cached lookup the replies use.
    const bridge = matrixBridge;
    dmStatus = async (botIds) =>
        Object.fromEntries(
            await Promise.all(
                botIds.map(async (botId) => {
                    try {
                        return [botId, bridge.availability(botId, await dmReplyService.getBotConfig(botId))] as const;
                    } catch {
                        return [botId, 'unknown'] as const;
                    }
                })
            )
        );
    dmRoom = (botId) => dmReplyService.roomOf(botId);
    // One chat for a person and a bot across their devices (#1995)
    directChat = (botId, chatId) => bridge.directChatFor(botId, chatId);
    // A Brick that was just deleted, or taken back with Undo, is read again before its next message (#1996)
    // On every bot server, not only this one
    const forgetEverywhere = brickChangedEverywhere(botRegistry, (botId, ownerId) => {
        // A copy standing on a map is not in the chats' cache: its skills are read again for it
        void botManager.refreshBrickSkills(botId, ownerId);
        // A skill waiting to be checked is looked at now, not at the next half minute
        void brickSkillChecks?.tick();
        return dmReplyService.forgetBrickOf(botId, ownerId);
    });
    brickChanged = (botId, ownerId) => {
        const held = forgetEverywhere(botId, ownerId);
        // Only here, where the change arrived, so one server writes the new chat name and picture
        void bridge.refreshProfile(botId, ownerId);
        return held;
    };
    // ...and one whose settings were saved from its chat, which only this server knows of
    adminApiService.onBrickSaved = (botId) => dmReplyService.brickSaved(botId, brickChanged);
    // A guest's chat is brought into the Brick they now have (#1997), and only into the one Brick everyone gets
    carryBrick = async (botId) => {
        const config = await dmReplyService.getBotConfig(botId);
        return Boolean(config?.brick?.isDefault && !config.brick.deleted);
    };
    carryGuestChat = async (botId, chatId, carryId, lines, part) => {
        if (!(await carryBrick!(botId))) return 'not_brick';
        return bridge.carryGuestChat(botId, chatId, carryId, lines, part);
    };
    brickSweepInterval = setInterval(() => void adminApiService.sweepBricks(), BRICK_SWEEP_EVERY_MS);
    brickSweepInterval.unref?.();
    // Reminders (#2002): what Orbit says is due is said in the owner's own chat with their Brick
    brickRunner = new BrickRunner(
        {
            claimDue: (kinds) => adminApiService.claimDueItems(kinds),
            checkRun: (runId, attempt, paidBy) => adminApiService.checkItemRun(runId, attempt, paidBy),
            keepDelivered: (runId, eventId, report) => adminApiService.keepItemDelivered(runId, eventId, report),
            report: (runId, report) => adminApiService.reportItemRun(runId, report),
            keepTold: (runId) => adminApiService.keepItemTold(runId),
            keepAsked: (runId) => adminApiService.keepItemAsked(runId),
            keepHeldTold: (itemId, waitId) => adminApiService.keepItemHeldTold(itemId, waitId),
        },
        {
            // A goal or reminder has no conversation it began in and no result to keep: a chat that turned it down is tried again, as it always was
            say: async (brickId, matrixUserId, text, transactionId, extra) => {
                const spoke = await bridge.speakInDirectChat(brickId, matrixUserId, text, transactionId, extra);
                return 'eventId' in spoke ? spoke : { ok: false, reason: spoke.reason === 'origin_gone' || spoke.reason === 'refused' ? 'unsure' : spoke.reason };
            },
        },
        console,
        // Watches, briefings and goals run on the Brick's own model, as system jobs
        new ModelTaskRunner({
            ai: aiService,
            brick: async (brickId) => {
                const config = await dmReplyService.getBotConfig(brickId);
                if (!config || !config.brick) return null;
                return { name: config.name || 'Brick', instructions: instructionsFor(config), providerId: config.aiProviderRef ?? null, deleted: config.brick.deleted === true, skills: config.brick.skills };
            },
            skillFile: (body) => adminApiService.skillCall(body),
            readPage: (brickId, url) => readWebPageForTool(url, aiService.readCharsFor(brickId), brickId),
            // The owner's Apps, used as their own chat would, a step that makes, sends or deletes asking on a card first
            apps: new TaskApps({
                discover: (brickId) => aiService.appToolsOf(brickId),
                gate: aiService.gate,
                approvals,
                room: (brickId, matrixUserId) => bridge.roomToSpeakIn(brickId, matrixUserId),
                call: async (brickId, entry, toolName, args, ownerId, use) => {
                    const config = botManager.getBot(brickId)?.getFullConfig() ?? (await dmReplyService.getBotConfig(brickId).catch(() => null));
                    return aiService.runApprovedTool(brickId, entry, toolName, args, ownerId, config?.toolTimeoutSeconds, use);
                },
            }),
        })
    );
    brickRunner.start(BRICK_DUE_EVERY_MS);
    // One Brick asking another of its owner's (game #2277): the tools are offered in a chat only once the worker that runs them is up
    const work = createBrickWorkService(ADMIN_API_URL, aiService, dmReplyService, bridge, approvals);
    brickWork = work.runner;
    brickWork.start(BRICK_WORK_EVERY_MS);
    aiService.setWorkClient(work.client);
    // A computer job that ended or waits for its person: Brick says so in the same chat, as it says a goal's news. Nothing to switch on.
    computerReports = new ComputerReports(
        { reports: () => adminApiService.computerReports(), keepTold: (report) => adminApiService.keepComputerReportTold(report), keepUndeliverable: (report, why) => adminApiService.keepComputerReportUndeliverable(report, why), keepFileDelivered: (jobId, fileId) => adminApiService.keepComputerFileDelivered(jobId, fileId), file: (jobId, fileId) => adminApiService.computerReportFile(jobId, fileId) },
        { say: (brickId, matrixUserId, text, transactionId, extra) => bridge.speakInDirectChat(brickId, matrixUserId, text, transactionId, extra) },
        console
    );
    computerReports.start(COMPUTER_REPORTS_EVERY_MS);
    console.log(`[BotServer] Matrix direct messages on for ${matrixConfig.domain}`);
}
// Made in start(), once direct messages are settled: their routes are part of the API.
let botAPI: BotAPI | undefined;
let screenGateway: ScreenGateway | undefined;

// Start autopilot improvement system (DEVELOPMENT ONLY - fully autonomous)
// This system runs tests every 30 seconds and creates improvement task files for AI analysis
const isDevelopment = process.env.NODE_ENV === 'development';
if (isDevelopment) {
    import('../services/AutoPilotImprovement').then(({ AutoPilotImprovement }) => {
        const autopilot = new AutoPilotImprovement(botManager, {
            enabled: true,
            testIntervalMs: parseInt(process.env.AUTOPILOT_TEST_INTERVAL_MS || '30000', 10), // Default: 30 seconds (FAST)
            improvementIntervalMs: parseInt(process.env.AUTOPILOT_IMPROVEMENT_INTERVAL_MS || '60000', 10), // Default: 1 minute
            autoApplyImprovements: process.env.AUTOPILOT_AUTO_APPLY !== 'false', // Default: true
            maxIterationsPerBot: parseInt(process.env.AUTOPILOT_MAX_ITERATIONS || '50', 10), // Higher for continuous iteration
            tasksDirectory: process.env.IMPROVEMENT_TASKS_DIR || path.join(process.cwd(), 'bots', 'improvement-tasks'),
        });
        // Register with BotManager so API can access it
        botManager.setAutoPilot(autopilot);
        autopilot.start();
        console.log('[BotServer] 🚀 AutoPilot improvement system started (FAST CONTINUOUS ITERATION)');
        console.log('[BotServer]    Tests run every 30 seconds');
        console.log('[BotServer]    Improvement tasks created in: bots/improvement-tasks/');
    }).catch(error => {
        console.error('[BotServer] Failed to start autopilot:', error);
    });
} else {
    console.log('[BotServer] AutoPilot disabled (production mode)');
}

let stopFileLimits: (() => void) | undefined;

// Graceful shutdown handler
async function shutdown(signal: string) {
    console.log(`[BotServer] Received ${signal}, shutting down gracefully...`);
    
    try {
        // Stop game loop
        stopGameLoop();
        // No more tries at hearing Brick changes, even when the game loop never started
        stopBrickListening?.();
        brickRunner?.stop();
        brickSkillChecks?.stop();
        brickWork?.stop();
        computerReports?.stop();
        
        // Stop movement analysis
        stopMovementAnalysis();

        stopFileLimits?.();
        voiceLoadWatch?.stop();
        fileReadingWatch?.stop();
        
        // Then what takes time: direct messages, the API server, the Bricks and their memory
        await stopInOrder({ router: matrixRouter, bridge: matrixBridge, purges: chatPurges, devices: deviceTurns, api: botAPI, bots: botManager });
        
        process.exit(0);
    } catch (error) {
        console.error('[BotServer] Error during shutdown:', error);
        process.exit(1);
    }
}

// Initialize and start server
async function start() {
    try {
        console.log('[BotServer] Starting bot server...');
        console.log(`[BotServer] Server ID: ${BOT_SERVER_ID}`);
        console.log(`[BotServer] Admin API URL: ${ADMIN_API_URL || 'Not configured'}`);
        console.log(`[BotServer] Redis: ${REDIS_HOST}:${REDIS_PORT} (DB ${REDIS_DB_NUMBER})`);

        // The load meter runs from the start, so there is a record of how long the thread is held up before and after any file is read
        const loadMeter = LoadMeter.shared();
        startFileReadingWatch(loadMeter);

        // Before any bot connects: a bot shows Message only when Synapse accepted the registration
        stopFileLimits = await watchFileLimits(ADMIN_API_URL);
        startSkillChecks();
        await setupMatrix();
        botAPI = new BotAPI(botManager, adminApiService, botRegistry, preRouters, { dmStatus, dmRoom, directChat, teamChat, brickChanged, carryGuestChat, carryBrick, noteHearing: noteHearing ?? undefined });

        // Initialize bot manager
        await botManager.initialize();
        // Only now, with the shared store connected: a purge writes the rooms it leaves down there, and has no store to write to before this.
        // A Brick purged for good keeps nothing in chat: its rooms are cleared from Orbit's list. With no chat server on purpose (none of its settings set)
        // there is none to clear; with settings half set, or a chat server this process could not verify at start, the purge waits (a verified one needs a restart to be reached).
        chatPurges = new ChatPurgeSweeper({
            adminApiUrl: ADMIN_API_URL,
            botServiceToken: process.env.BOT_SERVICE_TOKEN,
            purge: async (botId) => (matrixBridge ? matrixBridge.purgeChats(botId) : matrixIntentionallyOff()),
        });
        chatPurges.start();
        // A Brick deleted through another bot server stops here at once too (#1996). Without it, within the minute.
        const replies = dmReplies;
        if (replies) {
            // The stop is kept before the first try ends, so a shutdown meanwhile ends the retries too
            const listening = listenForBrickChanges(botRegistry, (botId, ownerId) => {
                void botManager.refreshBrickSkills(botId, ownerId);
                replies.forgetBrickOf(botId, ownerId);
            });
            stopBrickListening = listening.stop;
            await listening.firstTry;
        }

        // Start API server
        botAPI.start(BOT_SERVER_PORT);
        // The screen of a Brick's computer: the socket lives here, every decision is Orbit's
        screenGateway = createScreenGateway({ orbit: screenOrbitFor(adminApiService) });
        botAPI.addUpgradeHandler((request, socket, head) => screenGateway?.handleUpgrade(request, socket, head) ?? false);
        startComputers();
        matrixBridge?.start();

        console.log(`[BotServer] Bot server started on port ${BOT_SERVER_PORT}`);

        // Start game loop to update bots
        startGameLoop(botManager);

        // Start periodic movement analysis
        startMovementAnalysis(botManager);

        startVoiceLoadWatch();

        // Respawn bots for rooms that have players (after hot reload)
        // Wait a bit for server to be fully ready, then respawn
        setTimeout(async () => {
            try {
                await botManager.respawnBotsForActiveRooms();
            } catch (error) {
                console.error('[BotServer] Failed to respawn bots for active rooms:', error);
            }
        }, 2000); // Wait 2 seconds for server to be ready

    } catch (error) {
        console.error('[BotServer] Failed to start:', error);
        process.exit(1);
    }
}

// How full the voice worker is (#1751). Only where a voice worker is set up: a server without one has nothing to read.
let voiceLoadWatch: VoiceLoadWatch | null = null;

/** What file reading tells the operators: a log line for each read that failed, Sentry events for a crash or a long hold-up of the thread, and metrics on a timer. Counts and bands only. */
let fileReadingWatch: FileReadingWatch | null = null;
function startFileReadingWatch(meter: LoadMeter): void {
    const tags = { area: 'file-reading', bot_server: BOT_SERVER_ID };
    fileReadingWatch = new FileReadingWatch({
        meter,
        pool: () => ParserPool.shared(),
        sink: {
            log: (message) => console.warn(message),
            warn: (message, details) => Sentry.captureMessage(message, { level: 'warning', tags, extra: details }),
            count: (name, value, attributes) => Sentry.metrics.count(name, value, { attributes: { ...attributes, bot_server: BOT_SERVER_ID } }),
            gauge: (name, value, unit) => Sentry.metrics.gauge(name, value, { unit, attributes: { bot_server: BOT_SERVER_ID } }),
        },
    });
    ParserPool.shared().config.onFailure = (failure) => fileReadingWatch?.failure(failure);
    fileReadingWatch.start();
}

function startVoiceLoadWatch(): void {
    if (!process.env.VOICE_WORKER_URL) return;
    const worker = voiceWorkerSettings();
    const settings = voiceLoadSettings();
    let statsUrl: string;
    try {
        statsUrl = workerStatsUrl(worker.url);
    } catch {
        console.warn('[BotServer] VOICE_WORKER_URL is not a valid address: voice load is not watched');
        return;
    }
    voiceLoadWatch = new VoiceLoadWatch(
        {
            read: () => readWorkerLoad(statsUrl, worker.secret, settings.timeoutMs),
            capture: (event, properties) => captureServerEvent(`voice-worker:${BOT_SERVER_ID}`, event, { ...properties, bot_server: BOT_SERVER_ID }),
            warn: (message, details) => Sentry.captureMessage(message, { level: 'warning', tags: { area: 'voice' }, extra: details }),
            log: (message) => console.warn(`[BotServer] ${message}`),
        },
        settings
    );
    voiceLoadWatch.start();
    console.log(`[BotServer] Voice load watch started (every ${settings.intervalMs / 1000}s)`);
}

// Game loop to update all bots
let gameLoopInterval: NodeJS.Timeout | null = null;
let lastUpdateTime = Date.now();

function startGameLoop(botManager: BotManager): void {
    const TARGET_FPS = 30; // 30 updates per second
    const UPDATE_INTERVAL = 1000 / TARGET_FPS; // ~33ms

    gameLoopInterval = setInterval(() => {
        const currentTime = Date.now();
        const deltaTime = currentTime - lastUpdateTime;
        lastUpdateTime = currentTime;

        // Update all bots
        botManager.update(deltaTime);
    }, UPDATE_INTERVAL);

    console.log(`[BotServer] Game loop started (${TARGET_FPS} FPS)`);
}

// Periodic movement analysis (DEV ONLY)
let movementAnalysisInterval: NodeJS.Timeout | null = null;

function startMovementAnalysis(botManager: BotManager): void {
    // Only enable in development
    const isDevMode = process.env.ENABLE_MOVEMENT_LOGGING === 'true' || process.env.NODE_ENV === 'development';
    
    console.log(`[BotServer] Movement logging check: ENABLE_MOVEMENT_LOGGING=${process.env.ENABLE_MOVEMENT_LOGGING}, NODE_ENV=${process.env.NODE_ENV}, isDevMode=${isDevMode}`);
    
    if (!isDevMode) {
        console.log('[BotServer] Movement analysis disabled (production mode)');
        return;
    }

    const ANALYSIS_INTERVAL = 30000; // Analyze every 30 seconds

    movementAnalysisInterval = setInterval(() => {
        const instances = botManager.getAllBotInstances();
        
        for (const instance of instances) {
            const analysis = movementLogger.analyzeMovement(instance.botId, 10000);
            
            if (analysis.oscillationDetected) {
                console.warn(`[MovementAnalysis] Bot ${instance.botId.substring(0, 8)}: OSCILLATION DETECTED! avgSpeed=${analysis.averageSpeed.toFixed(1)}, waypointChanges=${analysis.waypointChanges}, pathFailures=${analysis.pathFailures}`);
            }
            
            // Log summary every 30 seconds
            if (Math.random() < 0.1) { // 10% chance to log (avoid spam)
                console.log(`[MovementAnalysis] Bot ${instance.botId.substring(0, 8)}: avgSpeed=${analysis.averageSpeed.toFixed(1)}, totalDist=${analysis.totalDistance.toFixed(1)}, waypoints=${analysis.waypointChanges}, pathFails=${analysis.pathFailures}`);
            }
        }
        
        const summary = movementLogger.getSummary();
        if (summary.totalEvents > 0 && Math.random() < 0.05) { // 5% chance
            console.log(`[MovementAnalysis] Summary: ${summary.totalEvents} events, ${summary.botsTracked} bots, types:`, summary.eventTypes);
        }
    }, ANALYSIS_INTERVAL);

    console.log(`[BotServer] Movement analysis started (DEV MODE - every ${ANALYSIS_INTERVAL / 1000}s)`);
}

function stopMovementAnalysis(): void {
    if (movementAnalysisInterval) {
        clearInterval(movementAnalysisInterval);
        movementAnalysisInterval = null;
    }
}

function stopGameLoop(): void {
    if (gameLoopInterval) {
        clearInterval(gameLoopInterval);
        if (brickSweepInterval) clearInterval(brickSweepInterval);
        if (matrixRecoverInterval) clearInterval(matrixRecoverInterval);
        if (computerSweepInterval) clearInterval(computerSweepInterval);
        computerRunner?.stop();
        screenGateway?.close();
        gameLoopInterval = null;
        console.log('[BotServer] Game loop stopped');
    }
}

// Handle shutdown signals
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Handle uncaught errors
process.on('uncaughtException', (error) => {
    console.error('[BotServer] Uncaught exception:', error);
    shutdown('uncaughtException');
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('[BotServer] Unhandled rejection at:', promise, 'reason:', reason);
});

// Start the server
start();
