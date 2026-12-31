/**
 * BotManager - Core service to spawn, manage, and coordinate bot instances
 */

import { BotClient } from '../client/BotClient';
import { AdminApiService } from './AdminApiService';
import { BotAccessGate } from './BotAccessGate';
import { BotRegistry } from './BotRegistry';
import { MapDataService } from './MapDataService';
import type { BotConfiguration } from './AdminApiService';
import { ConversationMemory } from '../memory/ConversationMemory';
import { PersistentMemory } from '../memory/PersistentMemory';
import type { MemoryForgetHandler } from '../memory/ForgetNotice';
import { HeldSaves, type HeldSavesRedis } from '../memory/HeldSaves';
import { RedisForgetQueue } from '../memory/ForgetQueue';
import { MemoryStorage } from '../memory/MemoryStorage';
import { ResponseProcessor } from '../ai/ResponseProcessor';
import { AIService } from '../ai/AIService';
import { BotMetricsCollector } from '../metrics/BotMetricsCollector';
import { BotTestRunner } from '../testing/BotTestRunner';
import { ConversationReplay } from '../testing/ConversationReplay';
import { ConversationMonitor } from '../monitoring/ConversationMonitor';
import { ConversationStorage } from '../memory/ConversationStorage';
import { ConversationCleanup } from '../memory/ConversationCleanup';
import { AutoImprovement } from '../improvement/AutoImprovement';
import { SelfImprovementLoop } from '../improvement/SelfImprovementLoop';
import type { AutoPilotImprovement } from '../services/AutoPilotImprovement';
import * as Sentry from '@sentry/node';
import { resolveWsUrl } from '../utils/resolveWsUrl';
import { randomUUID } from 'crypto';
import { BotCannotCallError, BotUnavailableError } from '../utils/summonErrors';
import { callSpaceName } from '../../libs/shared-utils/src/Space/callSpaceName';
import { VisitingBrickBehavior } from '../behaviors/VisitingBrickBehavior';
import { HomedBrickBehavior } from '../behaviors/HomedBrickBehavior';
import { GuideTripReason, GuideTripState } from '@workadventure/messages';
import type { GuideTarget } from '../behaviors/GuideTrip';
import { GuideOffers, type BrickPort, type GuideSeeker, type RoomGuide } from './BrickGuides';
import type { BrickLeaveAnswer } from './AdminApiService';
import { hasPlayersInRoom } from './roomOccupancy';
import {
    buildBehaviorConfig,
    waypointsOf,
    type BehaviorModel,
    type LegacyBehaviorType,
} from '../behaviors/behaviorModel';
import { chatFileKeeper } from '../services/ChatFileKeeper';
import { FileRemovalSweeper } from '../services/FileRemovals';
import { heardInDm, type Heard } from '../memory/Heard';
import { DM_SPACE_NAME } from './DmReplyService';
import { noLongerThan } from './noLongerThan';

/** A Brick asked to leave is gone by then, whatever became of its answer. */
const LEAVE_AT_LATEST_MS = 60_000;

export interface BotInstance {
    botId: string;
    client: BotClient;
    config: BotConfiguration;
    status: 'connecting' | 'connected' | 'disconnected' | 'error';
    lastHeartbeat: number;
}

interface LiveCall {
    client: BotClient;
    spaceName: string;
    /** Which call this is, as its caller named it when it asked (the space's name carries it): an end request for another call leaves it alone. */
    callId: string;
    /** Hangs the call up if its caller never joins the space; cleared when they do, or when the call ends. */
    joinTimer?: ReturnType<typeof setTimeout>;
}

/**
 * How long the bot waits in a call's space for the caller to come in before it hangs up. Internal safety only (a
 * caller who closed the tab between asking and joining, or a script calling the route): never shown to anyone.
 */
export const CALL_JOIN_DEADLINE_MS = 45_000;

const clearJoinTimer = (call: LiveCall): void => {
    if (call.joinTimer) clearTimeout(call.joinTimer);
    call.joinTimer = undefined;
};

const callKey = (botId: string, callerUuid: string): string => `${botId}|${callerUuid}`;

interface RoomState {
    botIds: Set<string>;
    lastActivity: number;
    // playerCount removed - verification system queries WA /rooms API for actual count
}

// Store botId mapping since BotClient doesn't expose it directly
const botIdMap = new WeakMap<BotClient, string>();

/**
 * Where a bot switched to idle by a live update should stand: the center of its square, taken from the
 * update when it carries one, else from the bot's config. Undefined when the update doesn't switch the bot
 * from another behavior to idle (saves repeat the current type), already moves the bot, or there is no square.
 */
export function idleHomeAfterSwitch(
    updates: Partial<BotConfiguration>,
    config: Pick<BotConfiguration, 'assignedSpace'>,
    previousBehaviorType: BotConfiguration['behaviorType'] | undefined
): { x: number; y: number } | undefined {
    if (updates.behaviorType !== 'idle' || previousBehaviorType === 'idle' || updates.position) {
        return undefined;
    }
    const fromUpdate: { x: number; y: number } | undefined = updates.behaviorConfig?.assignedSpace?.center;
    return fromUpdate ?? config.assignedSpace?.center;
}

/**
 * Where a route bot goes when the editor asks it to start its route again (Done after editing the route): stop 1,
 * so it walks the route from the beginning instead of walking back to it from wherever it was. Undefined when the
 * bot doesn't walk a route or has no stops.
 */
export function routeStart(
    model: BehaviorModel,
    config: Record<string, unknown> | undefined
): { x: number; y: number } | undefined {
    if (model.moves !== 'route') {
        return undefined;
    }
    const stops = waypointsOf(config ?? {});
    return stops.length > 0 ? { x: stops[0].x, y: stops[0].y } : undefined;
}

type BehaviorClasses = {
    IdleBehavior: typeof import('../behaviors').IdleBehavior;
    PatrolBehavior: typeof import('../behaviors').PatrolBehavior;
    SocialBehavior: typeof import('../behaviors').SocialBehavior;
};

/**
 * Create the behaviour class picked by buildBehaviorConfig. The config comes from Orbit as loose JSON with
 * every default already filled in, hence the casts.
 */
function instantiateBehavior(kind: LegacyBehaviorType, cfg: Record<string, unknown>, classes: BehaviorClasses) {
    switch (kind) {
        case 'idle':
            return new classes.IdleBehavior(cfg as unknown as ConstructorParameters<BehaviorClasses['IdleBehavior']>[0]);
        case 'patrol':
            return new classes.PatrolBehavior(cfg as unknown as ConstructorParameters<BehaviorClasses['PatrolBehavior']>[0]);
        case 'social':
            return new classes.SocialBehavior(cfg as unknown as ConstructorParameters<BehaviorClasses['SocialBehavior']>[0]);
        default:
            throw new Error(`Unknown behavior type: ${String(kind)}`);
    }
}

/** When the person's game saw them come into the room (ms), and which page load of it said so. */
export interface VisitSince {
    at: number;
    clientId: string;
}

/** How long shutdown waits for memory to reach Orbit: saves usually take well under a second. */
const SHUTDOWN_SAVE_GRACE_MS = 5000;
/** How long shutdown waits for any other step. All the limits of a stop add up to 29 s: a container given 30 s only just fits them. */
const SHUTDOWN_STEP_MS = 3000;
/** For leaving what Orbit has not taken in the shared store: one try to clear it, then the write. */
const SHUTDOWN_HANDOVER_MS = 6000;

/** What a visit sync answers: the Brick now on the map, or why none was put there. */
export interface VisitSyncAnswer {
    botId: string | null;
    /**
     * Why no Brick is there, when it may be only for now: no place for it to start from, or Orbit could not be asked. A plain
     * "none" (nothing to bring along here) has no reason.
     */
    reason?: 'no_position' | 'orbit_unavailable';
}

export class BotManager {
    /**
     * The Brick that walks beside each signed-in person on this server (#2005), by their game uuid: which Brick, and in
     * which room it was put on the map. One per person: bringing another along swaps them.
     */
    private visitors: Map<string, { botId: string; roomUrl: string; since?: VisitSince }> = new Map();
    private bots: Map<string, BotInstance> = new Map();
    /**
     * Every bot spawned since this server started. Its memory stays held here after it despawns (to come back when it
     * respawns), so a Forget must reach it too (#435).
     */
    private botsHoldingMemory: Set<string> = new Set();
    /** Takes files people deleted from a Brick's list off the uploader (#2003) */
    private fileRemovals: FileRemovalSweeper | null = null;
    /**
     * The calls going on now (game #2004), one per person and bot. A call's client is its own: it is not one of
     * `bots` (the bot standing in a room), so a call never shows on the map or in any count of the room's bots.
     */
    private calls: Map<string, LiveCall> = new Map();
    /**
     * Calls being set up (before they are in `calls`): a hang-up or a newer start while the settings are fetched and the
     * client is built cancels the setup, so a caller who already hung up is never connected afterwards.
     */
    private startingCalls: Map<string, { cancelled: boolean; callId?: string }> = new Map();
    private adminApiService: AdminApiService;
    /** Asks Orbit who may chat with a bot nearby or summon it, before the bot's AI is reached. */
    private accessGate: BotAccessGate;
    private botRegistry: BotRegistry;
    private mapDataService: MapDataService;
    private conversationMemory: ConversationMemory | PersistentMemory;
    private aiService: AIService;
    private metricsCollector: BotMetricsCollector;
    private conversationMonitor: ConversationMonitor;
    private responseProcessor: ResponseProcessor | null = null;
    private conversationStorage: ConversationStorage;
    private conversationCleanup: ConversationCleanup;
    private autoImprovement: AutoImprovement | null = null;
    private selfImprovementLoop: SelfImprovementLoop | null = null;
    private testRunner: BotTestRunner | null = null;
    private conversationReplay: ConversationReplay | null = null;
    private autoPilot: AutoPilotImprovement | null = null;
    private isInitialized = false;
    private roomsWithBots: Map<string, RoomState> = new Map();
    private roomSyncLocks: Map<string, Promise<void>> = new Map(); // Prevent concurrent spawning
    // One start or replacement of a bot at a time. A Brick that lives in a room is synced by whichever room asks, and the
    // room locks above do not stop two rooms from starting the same Brick at once
    private botStartLocks: Map<string, Promise<void>> = new Map();
    // Rooms whose last read of the Bricks that live there failed: they stay listed, so the room check reads them again
    // while people are in them, instead of waiting for someone to walk in
    private homedReadFailed: Set<string> = new Set();
    private verificationInterval: NodeJS.Timeout | null = null;
    private readonly VERIFICATION_INTERVAL_MS = 60 * 1000; // 1 minute

    constructor(adminApiService: AdminApiService, botRegistry: BotRegistry) {
        this.adminApiService = adminApiService;
        this.accessGate = new BotAccessGate(adminApiService);
        this.botRegistry = botRegistry;
        this.mapDataService = new MapDataService();
        
        // Initialize conversation memory - use PersistentMemory when Admin API is configured (both dev and production)
        const isDevelopment = process.env.NODE_ENV === 'development';
        if (adminApiService.isConfigured()) {
            // Use PersistentMemory with MemoryStorage for persistence (works in both dev and production)
            const memoryStorage = new MemoryStorage({
                adminApiUrl: process.env.ADMIN_API_URL,
                botServiceToken: process.env.BOT_SERVICE_TOKEN,
                saveInterval: 5 * 60 * 1000, // 5 minutes
                maxRetries: 3,
            });
            const persistentMemory = new PersistentMemory({
                maxHistorySize: 50,
                maxMemories: 1000,
                adminApiUrl: process.env.ADMIN_API_URL,
                debounceInterval: 30000, // 30 seconds
                immediateSaveEnabled: true,
            });
            this.conversationMemory = persistentMemory;
            // Orbit tells the bot server who a manager asked a private bot to forget (#435)
            // Files still being kept for them are dropped too (#1508); Orbit already removed what it had
            // A memory save and read bring the same notice as the check does, each Forget once: all go to the same place
            const forgetPeople: MemoryForgetHandler = (botId, notice) => {
                chatFileKeeper.forget(botId, notice);
                persistentMemory.forget(botId, notice);
            };
            this.adminApiService.setForgetHandler?.(forgetPeople);
            persistentMemory.getMemoryStorage?.()?.setForgetHandler?.(forgetPeople);
            this.adminApiService.setForgetsHeard?.(persistentMemory.forgetsHeard);
            // Things a person forgot one at a time, in their list in Orbit or in the chat (#2003)
            this.adminApiService.setItemForgetHandler?.((botId, items) => persistentMemory.forgetItems(botId, items));
            
            // Initialize AI service
            const adminApiUrl = process.env.ADMIN_API_URL || '';
            this.aiService = new AIService(
                this.conversationMemory,
                this.adminApiService,
                adminApiUrl,
                this.mapDataService
            );
            
            // Note: Emotion analysis is now unified into the AI response itself
            // The AI outputs emotion data with each response, eliminating the need for separate EmotionAnalyzer
            
            if (isDevelopment || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log('[BotManager] Using PersistentMemory (with persistence enabled)');
                console.log('[BotManager] Unified AI emotion analysis enabled');
            }
        } else {
            // Fallback to in-memory only (Admin API not configured)
            this.conversationMemory = new ConversationMemory(50, 1000);
            if (isDevelopment || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log('[BotManager] Using ConversationMemory (Admin API not configured)');
            }
        }
        
        // Each thing a bot remembers carries where it was said and who else was there (#1993): a direct message, or the
        // bubble or meeting room with whoever is in it at that moment
        this.conversationMemory.useHeard((botId, playerId, spaceName, sender) => this.whoHeard(botId, playerId, spaceName, sender));

        // Initialize metrics collector
        this.metricsCollector = new BotMetricsCollector(this.adminApiService);
        
        // Initialize conversation monitor
        this.conversationMonitor = new ConversationMonitor(this.metricsCollector);
        
        // Initialize response processor (for metrics and quality checks)
        this.responseProcessor = new ResponseProcessor(this.metricsCollector, this.conversationMonitor);
        
        // Initialize conversation storage and cleanup
        this.conversationStorage = new ConversationStorage(this.adminApiService);
        this.conversationCleanup = new ConversationCleanup(this.adminApiService);
        
        // Initialize AI service (if not already initialized in PersistentMemory block)
        if (!this.aiService) {
            const adminApiUrl = process.env.ADMIN_API_URL || '';
            this.aiService = new AIService(
                this.conversationMemory,
                this.adminApiService,
                adminApiUrl,
                this.mapDataService
            );
        }

        // The tool gate asks Orbit who may change, delete or send through the same gate, so its answers are kept once
        this.aiService.useAccessGate(this.accessGate);
        this.aiService.useBricks(this.bricks);

        // Initialize test runner and conversation replay (DEVELOPMENT ONLY)
        // These are only created in development to keep production lightweight
        if (isDevelopment) {
            this.testRunner = new BotTestRunner(
                this.aiService,
                this.conversationMemory,
                this.adminApiService,
                this.metricsCollector,
                this.conversationStorage // Pass conversationStorage to log test conversations
            );
            this.conversationReplay = new ConversationReplay(this.testRunner);
        }

        // Initialize improvement and analytics (DEVELOPMENT ONLY - never in production)
        // Production should be lightweight - no improvement cycles, no heavy analysis
        if (isDevelopment) {
            this.autoImprovement = new AutoImprovement(this.metricsCollector, this.testRunner);
            if (this.testRunner) {
                this.selfImprovementLoop = new SelfImprovementLoop(
                    this.autoImprovement,
                    this.testRunner,
                    this.metricsCollector
                );
            }
        }

        // Initialize analytics (always available)
        // Note: This requires PersistentMemory, but we're using ConversationMemory for now
        // In production, this would use PersistentMemory
        // For now, create a placeholder that will work with ConversationMemory
    }
    
    /**
     * Get bot ID from client instance
     */
    private getBotIdFromClient(client: BotClient): string | null {
        return botIdMap.get(client) || null;
    }

    /**
     * Initialize bot manager
     */
    async initialize(): Promise<void> {
        if (this.isInitialized) {
            return;
        }

        // Initialize bot registry
        await this.botRegistry.connect();
        // Forgets Orbit has not taken yet are kept in the shared store, for every bot server and across a restart or a redeploy (#2031)
        if (this.conversationMemory instanceof PersistentMemory) this.conversationMemory.setForgetQueue(new RedisForgetQueue(
                    () => this.botRegistry.forgetQueueClient(),
                    () => this.botRegistry.forgetQueueInUse()
                ));
        await this.takeUnsentMemory();
        
        // Register this server with capacity
        const capacity = parseInt(process.env.BOT_SERVER_CAPACITY || '100', 10);
        await this.botRegistry.registerServer(capacity);

        // Start room occupancy verification
        this.startRoomVerification();
        // Hide bot conversations (#1166): a Forget reaches bots nobody is talking to
        this.adminApiService.startPrivacySync?.(
            () => new Set([...this.bots.keys(), ...this.botsHoldingMemory]),
            // A bot Orbit no longer knows, and that is not running, has nothing left to Forget: stop asking about it
            (botId) => {
                if (!this.bots.has(botId)) this.botsHoldingMemory.delete(botId);
            }
        );

        // Files people deleted from a Brick's list leave the uploader too (#2003)
        this.fileRemovals = new FileRemovalSweeper({
            adminApiUrl: process.env.ADMIN_API_URL,
            uploaderUrl: process.env.UPLOADER_URL,
            botServiceToken: process.env.BOT_SERVICE_TOKEN,
        });
        this.fileRemovals.start();

        // TODO: Load bots from storage (WAM files + Admin API)
        // This will be called on server startup

        this.isInitialized = true;
        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log('[BotManager] Initialized');
        }
    }

    /**
     * Spawn a bot instance
     * If bot already exists and is connected, returns existing instance
     * If bot exists but is disconnected, despawns it first and spawns a new one
     */
    async spawnBot(botId: string, config: BotConfiguration, options: { position?: { x: number; y: number } } = {}): Promise<BotClient> {
        // A Brick (#1995) lives in its owner's chats: it stands in no room, so it is never put on a map. One that walks
        // beside its person (#2005) is put on the map of the room it visits, and one that has a home (#2005) in its room
        if ((config.brick && !config.brick.visiting && !config.brick.home) || !config.roomUrl) throw new Error(`Bot ${botId} has no room, so it cannot be put on a map`);

        // Check if bot already exists
        const existingInstance = this.bots.get(botId);
        if (existingInstance) {
            // Bot exists - check if it's connected
            if (existingInstance.client.isConnected()) {
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.log(`[BotManager] Bot ${botId} already exists and is connected, returning existing instance`);
                }
                return existingInstance.client;
            } else {
                // Bot exists but is disconnected - despawn it first
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.log(`[BotManager] Bot ${botId} exists but is disconnected, despawning before respawn`);
                }
                try {
                    await this.despawnBot(botId);
                } catch (error) {
                    if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                        console.warn(`[BotManager] Error despawning disconnected bot ${botId}:`, error);
                    }
                    // Continue anyway - try to remove from map manually
                    this.bots.delete(botId);
                }
            }
        }

        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[BotManager] Spawning bot: ${botId}`);
        }

        // A visiting Brick starts beside its person (#2005)
        const visiting = config.brick?.visiting;
        const home = config.brick?.home;
        // Whose it is is told to the AI service before the bot can hear anyone: a message in the moment between connecting and
        // being noted would otherwise be answered as for nobody in particular (#2005)
        const company = visiting ?? home;
        if (company) this.aiService.noteRoomBrick(botId, { ownerUuid: company.ownerUuid, ownerName: company.ownerName, roomUrl: config.roomUrl });
        const client = await this.buildClient(botId, config, { position: options.position }).catch((error: unknown) => {
            if (company && !this.bots.has(botId)) this.aiService.noteRoomBrick(botId, undefined);
            throw error;
        });

        // Connect bot
        try {
            await client.connect();
            
            // Initialize pathfinding after connection (non-blocking)
            this.initializePathfinding(client, config.roomUrl).catch(error => {
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.warn(`[BotManager] Failed to initialize pathfinding for bot ${botId}:`, error);
                }
                // Continue without pathfinding - graceful degradation
            });
            
            const instance: BotInstance = {
                botId,
                client,
                config,
                status: 'connected',
                lastHeartbeat: Date.now(),
            };

            // Wire disconnect callback BEFORE storing in this.bots to prevent
            // a race where a WebSocket close could fire before the handler is set
            instance.client.onDisconnect = () => {
                instance.status = 'disconnected';
            };

            this.bots.set(botId, instance);

            // Register in bot registry
            await this.botRegistry.assignBot(botId);

            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[BotManager] Bot ${botId} spawned successfully`);
            }
            return client;
        } catch (error) {
            console.error(`[BotManager] Failed to spawn bot ${botId}:`, error);
            // A start that fails part-way (the registry could not be reached after the client connected) leaves nothing behind:
            // not a connected client standing on the map, and not a connected-looking instance the next sync would find and skip
            if (this.bots.get(botId)?.client === client) {
                this.bots.delete(botId);
                this.aiService.noteRoomBrick(botId, undefined);
            } else if (!this.bots.has(botId)) {
                this.aiService.noteRoomBrick(botId, undefined);
            }
            try {
                await client.disconnect();
            } catch (disconnectError) {
                console.warn(`[BotManager] Could not disconnect bot ${botId} after a failed start:`, disconnectError);
            }
            throw error;
        }
    }

    /**
     * Builds a bot's client with its behaviour, services and memory, ready to connect. Spawning a bot on the map and
     * opening a call-only connection for a call (game #2004) build it the same way, so the bot talks the same in both.
     */
    private async buildClient(botId: string, config: BotConfiguration, options: { callOnly?: boolean; position?: { x: number; y: number } } = {}): Promise<BotClient> {
        // Create bot client config
        // BotClient requires: botId, name, roomUrl, pusherUrl, position, viewport, characterTextureIds
        const pusherUrl = process.env.PUSHER_URL || process.env.WORKADVENTURE_URL || 'http://localhost:8080';

        // The game WebSocket can be served from a different host than the pusher (WS_URL). It defaults
        // to the pusher URL, and a root-relative WS_URL is resolved against it, so this changes nothing
        // unless the operator sets WS_URL explicitly.
        const wsUrl = resolveWsUrl(process.env.WS_URL, pusherUrl);

        // Get position from assignedSpace.center (required field). A visiting Brick starts beside its person
        const position = options.position ?? config.assignedSpace?.center ?? { x: 0, y: 0 };
        const visiting = config.brick?.visiting;
        const home = config.brick?.home;

        const botConfig = {
            botId,
            name: config.name || `Bot ${botId}`,
            roomUrl: config.roomUrl,
            pusherUrl: pusherUrl.replace('ws://', 'http://').replace('wss://', 'https://'),
            wsUrl,
            position,
            viewport: { top: 0, bottom: 1000, left: 0, right: 1000 }, // TODO: Get from config
            characterTextureIds: config.characterTextureIds || [], // TODO: Get from config or WAM file
            companionTextureId: config.companionTextureId || undefined,
            uploaderUrl: process.env.UPLOADER_URL,
            callOnly: options.callOnly === true ? true : undefined,
        };
        
        const client = new BotClient(botConfig);
        // Cards in nearby chat and voice come and go through the AI service's side of it (#1658)
        client.setAsks(this.aiService.asksPort());
        client.setAccessGate(this.accessGate);
        client.setBrickPort(this.bricks);
        
        // Store botId mapping
        botIdMap.set(client, botId);
        
        // Set behavior based on config
        const { IdleBehavior, PatrolBehavior, SocialBehavior } = await import('../behaviors');
        
        // Pick the behaviour from the bot's model (where it moves, whether it goes to people), filling in
        // every default. The same helper runs on live edits, so spawn and edit can't disagree.
        const built = visiting
            ? buildBehaviorConfig('idle', {}, undefined)
            : buildBehaviorConfig(config.behaviorType, config.behaviorConfig, config.assignedSpace);
        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[BotManager] Bot ${botId} behaviour: ${built.kind} (moves=${built.model.moves}, goesToPeople=${built.model.goesToPeople})`);
        }
        const behavior = visiting
            ? this.visitingBehavior(visiting.ownerUuid, botId, config.roomUrl, built.config, client)
            : home
              ? new HomedBrickBehavior(built.config as unknown as ConstructorParameters<typeof HomedBrickBehavior>[0])
              : instantiateBehavior(built.kind, built.config, { IdleBehavior, PatrolBehavior, SocialBehavior });
        
        // Set services for behavior (including response processor and metrics collector for metrics)
        behavior.setServices(this.aiService, this.adminApiService, this.conversationStorage, this.responseProcessor, this.metricsCollector);
        
        // Set shared conversation memory (so behaviors use PersistentMemory if enabled)
        if (behavior.setConversationMemory) {
            behavior.setConversationMemory(this.conversationMemory);
        }

        // Load persisted memories for this bot from Admin API
        // This is critical for restoring emotional state, wounds, etc. after server restart
        const hasLoadMemories = 'loadMemories' in this.conversationMemory && typeof (this.conversationMemory as any).loadMemories === 'function';
        
        // A call-only client of a bot that is already running shares what the running bot holds: loading again would only repeat it
        if (hasLoadMemories && !(options.callOnly && this.bots.has(botId))) {
            this.botsHoldingMemory.add(botId);
            // A Forget pressed while the bot was away is applied to what is still held for it before anyone can be
            // remembered from it (Orbit's answer carries the Forget; this never throws)
            await this.adminApiService.isBotPrivate?.(botId, { fresh: true });
            const MAX_LOAD_RETRIES = 2;
            for (let attempt = 1; attempt <= MAX_LOAD_RETRIES; attempt++) {
                try {
                    await (this.conversationMemory as any).loadMemories(botId);
                    if (process.env.ENABLE_BOT_DEBUG === 'true') {
                        console.log(`[BotManager] Loaded persisted memories for bot ${botId}`);
                    }
                    break;
                } catch (error) {
                    console.warn(`[BotManager] Failed to load memories for bot ${botId} (attempt ${attempt}/${MAX_LOAD_RETRIES}):`, error);
                    if (attempt === MAX_LOAD_RETRIES) {
                        Sentry.captureException(error instanceof Error ? error : new Error(String(error)));
                    } else {
                        await new Promise(r => setTimeout(r, 2000));
                    }
                }
            }
        }

        // Store full config in client so behaviors can access it without HTTP requests
        client.setFullConfig(config);

        client.setBehavior(behavior);
        return client;
    }

    /**
     * Despawn a bot instance
     */
    async despawnBot(botId: string): Promise<void> {
        const instance = this.bots.get(botId);
        if (!instance) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn(`[BotManager] Bot ${botId} not found`);
            }
            return;
        }

        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[BotManager] Despawning bot: ${botId}`);
        }

        try {
            // Disconnect bot
            await instance.client.disconnect();

            // Unregister from bot registry
            await this.botRegistry.unassignBot(botId);

            // Remove from map
            this.bots.delete(botId);
            this.aiService.noteRoomBrick(botId, undefined);
            this.guideOffers.forget(botId);

            // Remove from room tracking
            for (const [roomId, roomState] of this.roomsWithBots.entries()) {
                if (roomState.botIds.has(botId)) {
                    roomState.botIds.delete(botId);
                    // If room has no bots left, clean up room state
                    if (roomState.botIds.size === 0) {
                        this.roomsWithBots.delete(roomId);
                    }
                }
            }

            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[BotManager] Bot ${botId} despawned successfully`);
            }
        } catch (error) {
            console.error(`[BotManager] Error despawning bot ${botId}:`, error);
            throw error;
        }
    }

    /**
     * Where a line said to this bot is heard, and by whom (#1993). A direct message has nobody else in it; on the map it is
     * whoever the bot's own client sees in that space. Undefined when the bot is not there to see: the line is then kept
     * as private. The bot's own line (`sender` 'bot') is heard by whoever its reply went to: its person alone when the
     * reply was written for them alone, whoever has walked up since.
     */
    whoHeard(botId: string, playerId: number, spaceName: string, sender?: 'bot' | 'person'): Heard | undefined {
        if (spaceName === DM_SPACE_NAME) return heardInDm();
        const bot = this.getBot(botId);
        return sender === 'bot' ? bot?.saidIn(spaceName, playerId) : bot?.heardIn(spaceName, playerId);
    }

    /** The last ask for a running Brick's skills, so an answer that comes late never replaces a newer one. */
    private skillReads = new Map<string, number>();

    /**
     * A Brick's skills may have changed (one added, turned off or removed): its running copy, beside its owner or in a room, is told
     * only what it has now. Until Orbit answers it is told none, so a skill taken away is not used in between. `ownerId`: whoever
     * said it changed, and only their own copy is touched.
     */
    async refreshBrickSkills(botId: string, ownerId?: string): Promise<void> {
        const tell = (skills?: NonNullable<BotConfiguration['brick']>['skills']) => {
            const running = this.bots.get(botId);
            const brick = running?.config.brick;
            if (!running || !brick || (ownerId !== undefined && brick.ownerId !== ownerId)) return false;
            running.config = { ...running.config, brick: { ...brick, skills } };
            running.client.setFullConfig(running.config);
            return true;
        };
        if (!tell(undefined)) return;
        const read = (this.skillReads.get(botId) ?? 0) + 1;
        this.skillReads.set(botId, read);
        try {
            const fresh = await this.adminApiService.getBotConfiguration(botId, 10_000, { bricks: true });
            if (this.skillReads.get(botId) === read) tell(fresh?.brick?.skills);
        } catch (error) {
            console.warn(`[BotManager] Could not read the skills of Brick ${botId}:`, error instanceof Error ? error.message : error);
        }
    }

    /**
     * Get bot instance
     */
    getBot(botId: string): BotClient | null {
        const instance = this.bots.get(botId);
        return instance?.client || null;
    }

    /**
     * Get bot instance with conversation memory access
     * Used for emotions API endpoint
     */
    getBotInstance(botId: string): { getConversationMemory: () => ConversationMemory | PersistentMemory | null } | null {
        const instance = this.bots.get(botId);
        if (!instance) {
            return null;
        }
        
        // Return an object that provides access to conversation memory
        return {
            getConversationMemory: () => this.conversationMemory,
        };
    }

    /**
     * Get all bot instances
     */
    getAllBots(): BotClient[] {
        return Array.from(this.bots.values()).map(instance => instance.client);
    }

    /**
     * Get all bot instances with metadata
     */
    getAllBotInstances(): BotInstance[] {
        return Array.from(this.bots.values());
    }

    /**
     * Get AIService instance
     */
    getAIService(): AIService {
        return this.aiService;
    }

    /**
     * Get the response processor (cleaning, repetition checks, response metrics)
     */
    getResponseProcessor(): ResponseProcessor | null {
        return this.responseProcessor;
    }

    /**
     * Get metrics collector
     */
    getMetricsCollector(): BotMetricsCollector {
        return this.metricsCollector;
    }

    /**
     * Get test runner (only available in development/testing mode)
     */
    getTestRunner(): BotTestRunner | null {
        return this.testRunner;
    }

    /**
     * Get conversation replay (only available in development/testing mode)
     */
    getConversationReplay(): ConversationReplay | null {
        return this.conversationReplay;
    }

    /**
     * Get conversation monitor
     */
    getConversationMonitor(): ConversationMonitor {
        return this.conversationMonitor;
    }

    /**
     * Get conversation storage
     */
    getConversationStorage(): ConversationStorage {
        return this.conversationStorage;
    }

    /**
     * Get conversation cleanup
     */
    getConversationCleanup(): ConversationCleanup {
        return this.conversationCleanup;
    }

    /**
     * Get auto-improvement (development only)
     */
    getAutoImprovement(): AutoImprovement | null {
        return this.autoImprovement;
    }

    /**
     * Get self-improvement loop (development only)
     */
    getSelfImprovementLoop(): SelfImprovementLoop | null {
        return this.selfImprovementLoop;
    }

    /**
     * Get ConversationMemory instance
     */
    getConversationMemory(): ConversationMemory {
        return this.conversationMemory;
    }

    /**
     * Set AutoPilot instance (called from index.ts)
     */
    setAutoPilot(autoPilot: AutoPilotImprovement): void {
        this.autoPilot = autoPilot;
    }

    /**
     * Get AutoPilot instance
     */
    getAutoPilot(): AutoPilotImprovement | null {
        return this.autoPilot;
    }

    /**
     * Get AdminApiService instance
     */
    getAdminApiService(): AdminApiService {
        return this.adminApiService;
    }

    /** Who may chat with a bot nearby or summon it (asks Orbit, remembers its answer for a short while) */
    getAccessGate(): BotAccessGate {
        return this.accessGate;
    }

    /**
     * Update bot configuration (live update for running bot)
     */
    async updateBot(
        botId: string,
        updates: Partial<BotConfiguration>,
        options: { restartRoute?: boolean } = {}
    ): Promise<{ updated: boolean; reason?: string; changes?: string[] }> {
        const instance = this.bots.get(botId);
        if (!instance) {
            return { updated: false, reason: 'Bot not found or not running' };
        }

        const changes: string[] = [];
        const previousBehaviorType = instance.config.behaviorType;

        // Handle position update (teleport)
        if (updates.position) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[BotManager] Teleporting bot ${botId} to (${updates.position.x}, ${updates.position.y})`);
            }
            instance.client.updateConfig({ position: updates.position });
            
            // Update stored config: the bot's spot is the centre of its assigned space, kept in two places
            if (instance.config.assignedSpace) {
                instance.config.assignedSpace.center = updates.position;
            }
            const savedSpace = instance.config.behaviorConfig?.assignedSpace as { center: { x: number; y: number }; radius: number } | undefined;
            if (savedSpace) {
                instance.config.behaviorConfig.assignedSpace = { ...savedSpace, center: { ...updates.position } };
            }
            // The running behavior walks back to its spot after chats: point it at the new one
            instance.client.getBehavior()?.setHome(updates.position);
            changes.push('position');
        }

        // Handle behavior config or type change
        if (updates.behaviorConfig || updates.behaviorType) {
            const { IdleBehavior, PatrolBehavior, SocialBehavior } = await import('../behaviors');
            
            // ADD DEBUG LOGGING
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[BotManager] updateBot behavior change triggered for ${botId}:`, {
                    hasBehaviorType: 'behaviorType' in updates,
                    behaviorTypeValue: updates.behaviorType,
                    hasBehaviorConfig: 'behaviorConfig' in updates,
                    currentInstanceBehaviorType: instance.config.behaviorType,
                    currentInstanceBehaviorConfigKeys: instance.config.behaviorConfig ? Object.keys(instance.config.behaviorConfig) : [],
                });
            }
            
            const newBehaviorType = updates.behaviorType || instance.config.behaviorType;

            // CRITICAL FIX: Ensure we have a valid behaviorType before proceeding
            if (!newBehaviorType) {
                console.error(`[BotManager] Cannot update behavior for ${botId}: behaviorType is missing!`, {
                    updatesBehaviorType: updates.behaviorType,
                    instanceBehaviorType: instance.config.behaviorType,
                });
                throw new Error(`Cannot update behavior: behaviorType is required`);
            }

            // Update stored config
            if (updates.behaviorType) {
                instance.config.behaviorType = updates.behaviorType as 'idle' | 'patrol' | 'social';
            }
            if (updates.behaviorConfig) {
                instance.config.behaviorConfig = { ...instance.config.behaviorConfig, ...updates.behaviorConfig };
            }

            // Rebuild from the whole merged config, not only the fields this edit sent: the editor sends one
            // field at a time (a stop, the radius), and rebuilding from that alone dropped everything else.
            const built = buildBehaviorConfig(newBehaviorType, instance.config.behaviorConfig, instance.config.assignedSpace);
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[BotManager] Live update for ${botId}: ${built.kind} (moves=${built.model.moves}, goesToPeople=${built.model.goesToPeople})`);
            }
            // A Brick that walks beside its person (#2005) keeps walking beside them: an edit never turns it into a room bot
            const visiting = instance.config.brick?.visiting;
            const lives = instance.config.brick?.home;
            const behavior = visiting
            ? this.visitingBehavior(visiting.ownerUuid, botId, instance.config.roomUrl, built.config, instance.client)
            : lives
              ? new HomedBrickBehavior(built.config as unknown as ConstructorParameters<typeof HomedBrickBehavior>[0])
              : instantiateBehavior(built.kind, built.config, { IdleBehavior, PatrolBehavior, SocialBehavior });
            // Set services for behavior (required for AI responses)
            behavior.setServices(this.aiService, this.adminApiService, this.conversationStorage, this.responseProcessor, this.metricsCollector);
            if (behavior.setConversationMemory) {
                behavior.setConversationMemory(this.conversationMemory);
            }
            // Done after editing a route: the bot starts it again from stop 1. Only then: each stop added or dragged
            // while editing is also sent here, and the bot shouldn't jump on every one.
            const restartAt = options.restartRoute ? routeStart(built.model, instance.config.behaviorConfig) : undefined;
            if (restartAt) {
                instance.client.teleportTo(restartAt.x, restartAt.y);
                changes.push('position');
            }
            instance.client.setBehavior(behavior);

            // An idle bot stands on its square: put it back there when it's switched to idle,
            // wherever its previous behavior had walked it.
            const home = idleHomeAfterSwitch(updates, instance.config, previousBehaviorType);
            if (home) {
                instance.client.teleportTo(home.x, home.y);
                changes.push('position');
            }
            
            if (updates.behaviorType) {
                changes.push('behaviorType');
            }
            if (updates.behaviorConfig) {
                changes.push('behaviorConfig');
            }
        }

        // Handle AI configuration updates (aiProviderRef, chatInstructions, toolTimeoutSeconds)
        // Check if any AI config fields are present in the updates (including empty strings)
        const aiConfigUpdated = 'aiProviderRef' in updates || 
                               'chatInstructions' in updates ||
                               'toolTimeoutSeconds' in updates;
        
        if (aiConfigUpdated) {
            // Update stored config (allow empty strings to clear values)
            if ('aiProviderRef' in updates) {
                instance.config.aiProviderRef = updates.aiProviderRef;
            }
            if ('chatInstructions' in updates) {
                instance.config.chatInstructions = updates.chatInstructions;
            }
            if ('toolTimeoutSeconds' in updates) {
                instance.config.toolTimeoutSeconds = updates.toolTimeoutSeconds;
            }
            
            // Update BotClient's fullConfig so behaviors get the new config immediately
            instance.client.setFullConfig(instance.config);
            
            changes.push('aiConfig');
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[BotManager] Updated AI config for bot ${botId}:`, {
                    aiProviderRef: instance.config.aiProviderRef,
                    chatInstructions: instance.config.chatInstructions?.substring(0, 100) || '(none)',
                    chatInstructionsLength: instance.config.chatInstructions?.length || 0,
                });
            }
        }

        // Handle other configuration updates (name, description, enabled, etc.)
        // Name, characterTextureIds and the companion require respawn (part of WebSocket connection)
        const needsRespawn = ('name' in updates && updates.name !== instance.config.name) ||
                            ('characterTextureIds' in updates && 
                             JSON.stringify(updates.characterTextureIds) !== JSON.stringify(instance.config.characterTextureIds)) ||
                            ('companionTextureId' in updates &&
                             (updates.companionTextureId ?? null) !== (instance.config.companionTextureId ?? null));
        
        if ('name' in updates) {
            instance.config.name = updates.name || instance.config.name;
            changes.push('name');
        }
        if ('description' in updates) {
            // Note: description might not be in BotConfiguration interface, but we'll store it if provided
            (instance.config as any).description = updates.description;
            changes.push('description');
        }
        if ('enabled' in updates) {
            instance.config.enabled = updates.enabled;
            changes.push('enabled');
        }
        if ('characterTextureIds' in updates) {
            instance.config.characterTextureIds = updates.characterTextureIds;
            changes.push('characterTextureIds');
        }
        if ('companionTextureId' in updates) {
            instance.config.companionTextureId = updates.companionTextureId ?? null;
            changes.push('companionTextureId');
        }

        // Update BotClient's fullConfig if any config fields changed
        if (changes.length > 0 && (aiConfigUpdated || 'name' in updates || 'description' in updates || 'enabled' in updates || 'characterTextureIds' in updates || 'companionTextureId' in updates)) {
            instance.client.setFullConfig(instance.config);
        }

        // If name or texture changed, we need to respawn (these are part of WebSocket connection)
        // Note: We can't respawn here directly because we're in updateBot, but ensureBotsForRoom will handle it
        // when the bot is toggled or when the room syncs. For immediate effect, the caller should trigger respawn.
        if (needsRespawn) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[BotManager] Bot ${botId} name or texture changed - respawn required for changes to take effect`);
            }
            // Mark that respawn is needed - the next ensureBotsForRoom will handle it
            changes.push('respawnRequired');
        }

        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[BotManager] Bot ${botId} updated: ${changes.join(', ')}`);
        }
        return { updated: true, changes };
    }

    getBotStatus(botId: string): 'connecting' | 'connected' | 'disconnected' | 'error' | null {
        const instance = this.bots.get(botId);
        if (!instance) return null;
        return instance.status;
    }

    /**
     * Summon a bot to a player's position
     * The bot will pathfind to the player, stop at their position, and initiate a bubble
     * When the player leaves, the bot will return to its assigned space center
     */
    async summonBot(
        botId: string,
        options: {
            playerUuid: string;
        }
    ): Promise<{ x: number; y: number } | undefined> {
        const instance = this.bots.get(botId);
        if (!instance) {
            throw new BotUnavailableError(`Bot ${botId} not found or not spawned`);
        }

        const bot = instance.client;
        if (!bot.isConnected()) {
            throw new BotUnavailableError(`Bot ${botId} is not connected`);
        }

        // The bot goes where it sees the player, never to a spot the caller names. A player the bot cannot see in
        // its own room cannot summon it.
        const targetPosition = bot.getPlayerPositionByUuid(options.playerUuid);
        if (!targetPosition) {
            return undefined;
        }

        // Call summon on the bot client
        await bot.summonToPlayer(options.playerUuid, targetPosition);
        
        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[BotManager] Bot ${botId} summoned to player ${options.playerUuid} at (${targetPosition.x}, ${targetPosition.y})`);
        }
        return targetPosition;
    }

    /**
     * Puts the Brick a person brought along on the map of the room they are in, or takes it off (game #2005). Orbit
     * decides: the person is asked about there, by their own uuid, and Orbit says which Brick (if any) walks beside them
     * in this room, and nothing at all where the universe does not take visits. Called when the person walks into a
     * room, brings a Brick along, or ends the visit. The Brick of an earlier room, or a Brick they swapped it for, is
     * taken off the map first. Never throws for a person Orbit has nothing for: it only takes the Brick off.
     */
    async syncVisitingBrick(roomUrl: string, person: { uuid: string }, position?: { x: number; y: number }, mayPlace = true, since?: VisitSince): Promise<VisitSyncAnswer> {
        return this.inVisitLine(person.uuid, () => this.runVisitSync(roomUrl, person.uuid, position, mayPlace, since));
    }

    /**
     * One thing at a time per person for their visiting Brick: a sync that puts it on the map, one that takes it off, and the
     * Brick leaving because its person did. Calls that queue behind the same one wake together, so each goes only when none
     * is left in front of it (a loop), and two never put the Brick on the map twice or find one that is being taken off.
     */
    private async inVisitLine<T extends VisitSyncAnswer | void>(uuid: string, work: () => Promise<T>): Promise<T> {
        let pending = this.visitSyncs.get(uuid);
        while (pending) {
            await pending.catch(() => undefined);
            pending = this.visitSyncs.get(uuid);
        }
        const run = work();
        this.visitSyncs.set(uuid, run as Promise<VisitSyncAnswer | void>);
        try {
            return await run;
        } finally {
            if (this.visitSyncs.get(uuid) === run) this.visitSyncs.delete(uuid);
        }
    }

    private visitSyncs: Map<string, Promise<VisitSyncAnswer | void>> = new Map();

    /**
     * How many times a visiting Brick came or went in each room. A Brick replaced by another leaves the count of them as it was,
     * so the room check compares this too: a change of either means the game's count and ours are of two moments.
     */
    private visitorChanges: Map<string, number> = new Map();

    /** Visiting Bricks being connected or disconnected in each room right now: the game's own list of the room is behind or ahead of ours meanwhile. */
    private visitorOpsInFlight: Map<string, number> = new Map();

    private async withVisitorOp<T>(roomUrl: string, work: () => Promise<T>): Promise<T> {
        this.visitorOpsInFlight.set(roomUrl, (this.visitorOpsInFlight.get(roomUrl) ?? 0) + 1);
        this.noteVisitorChange(roomUrl);
        try {
            return await work();
        } finally {
            const left = (this.visitorOpsInFlight.get(roomUrl) ?? 1) - 1;
            if (left > 0) this.visitorOpsInFlight.set(roomUrl, left);
            else this.visitorOpsInFlight.delete(roomUrl);
            this.noteVisitorChange(roomUrl);
        }
    }

    private dropVisitorRecordsOf(botId: string): void {
        for (const [uuid, visitor] of [...this.visitors.entries()]) {
            if (visitor.botId !== botId) continue;
            this.visitors.delete(uuid);
            this.noteVisitorChange(visitor.roomUrl);
        }
    }

    private instanceIds = new WeakMap<object, number>();
    private nextInstanceId = 1;

    /**
     * The bots a room has and how each stands, so a Brick that is connected again (a home sync replaced it) or taken away while the game was
     * asked for its rooms is seen as a change: the game's count and ours are then of two moments, and the room is left alone this time.
     */
    private standingBotsOf(roomId: string): string {
        const room = this.roomsWithBots.get(roomId);
        if (!room) return '';
        return [...room.botIds]
            .sort()
            .map((botId) => {
                const instance = this.bots.get(botId);
                if (!instance) return `${botId}=none`;
                let id = this.instanceIds.get(instance);
                if (id === undefined) this.instanceIds.set(instance, (id = this.nextInstanceId++));
                return `${botId}=${id}/${instance.status}`;
            })
            .join(',');
    }

    private noteVisitorChange(roomUrl: string): void {
        this.visitorChanges.set(roomUrl, (this.visitorChanges.get(roomUrl) ?? 0) + 1);
    }

    private async runVisitSync(roomUrl: string, uuid: string, position?: { x: number; y: number }, mayPlace = true, since?: VisitSince): Promise<VisitSyncAnswer> {
        // A sync for a room the person came into before the room the Brick now stands in (it was held up on the way) says
        // nothing about where they are: it must not take down, or hold off, the newer placement. Times are only compared from
        // the same page load of the game, like Orbit does.
        const placed = this.visitors.get(uuid);
        if (placed && placed.roomUrl !== roomUrl && since && placed.since && placed.since.clientId === since.clientId && since.at < placed.since.at) {
            return { botId: null };
        }
        let configs: BotConfiguration[];
        try {
            configs = await (since === undefined ? this.adminApiService.getVisitingBricks(roomUrl, [uuid]) : this.adminApiService.getVisitingBricks(roomUrl, [uuid], since));
        } catch (error) {
            // Orbit cannot answer: what is on the map stays as it is
            console.warn('[BotManager] Could not ask Orbit for the visiting Brick:', error instanceof Error ? error.message : error);
            // (a Brick standing in another room is not on the map of this one)
            const standing = this.visitors.get(uuid);
            return standing && standing.roomUrl === roomUrl ? { botId: standing.botId } : { botId: null, reason: 'orbit_unavailable' };
        }
        const mine = configs.find((config) => config.brick?.visiting?.ownerUuid === uuid);
        const current = this.visitors.get(uuid);
        if (current && (!mine || mine.botId !== current.botId || current.roomUrl !== roomUrl)) {
            await this.endVisitor(uuid, current.botId);
        }
        if (!mine) return { botId: null };
        // Taking a Brick off the map is always allowed (ending a visit is never refused); only putting one on needs the
        // caller to have been checked
        if (!mayPlace) return { botId: this.visitors.get(uuid)?.botId ?? null };

        const running = this.bots.get(mine.botId);
        if (running && running.status === 'connected' && this.visitors.get(uuid)?.botId === mine.botId) {
            running.config = { ...running.config, ...mine };
            running.client.setFullConfig(running.config);
            const standing = this.visitors.get(uuid);
            if (standing && since && standing.roomUrl === roomUrl) standing.since = since;
            return { botId: mine.botId };
        }
        // Its own chat is the owner's: a Brick that is also somewhere else as a room Brick (#2005, home) stands there too
        // and is one bot with one name, so a Brick that already runs is not started a second time
        if (running && running.status === 'connected') return { botId: mine.botId };
        const start = position && Number.isFinite(position.x) && Number.isFinite(position.y) ? { x: position.x, y: position.y } : undefined;
        // Where its person stands is where it first appears. Without it the Brick is not put on the map at all (never at the
        // map's corner, to walk across the whole room): the caller says "no position yet" and tries again with one
        if (!start) return { botId: null, reason: 'no_position' };
        // One start of a bot at a time, the home start's lock too: a Brick that also lives in a room is started there under the same lock,
        // and two starts at once would connect two clients for one bot, one of them with nobody to track it
        const started = await this.withBotStartLock(mine.botId, async () => {
            // Read inside the lock: the home start may have connected it while this one waited
            const meanwhile = this.bots.get(mine.botId);
            if (meanwhile && meanwhile.status === 'connected') return false;
            await this.withVisitorOp(roomUrl, () => this.spawnBot(mine.botId, mine, { position: start }));
            return true;
        });
        // Already standing (as a room Brick): it is one bot, and its person is not a second visit to it
        if (!started) return { botId: mine.botId };
        this.visitors.set(uuid, { botId: mine.botId, roomUrl, ...(since ? { since } : {}) });
        this.noteVisitorChange(roomUrl);
        return { botId: mine.botId };
    }

    /** The behaviour of a Brick that walks beside its person, with what it tells the manager. */
    private visitingBehavior(ownerUuid: string, botId: string, roomUrl: string | undefined, built: unknown, client: BotClient): VisitingBrickBehavior {
        return new VisitingBrickBehavior({
            ...(built as ConstructorParameters<typeof VisitingBrickBehavior>[0]),
            ownerUuid,
            // Its person has left the room: the Brick leaves the map with them. Orbit keeps the visit until it ends
            onOwnerGone: () => {
                this.inVisitLine(ownerUuid, () => this.endVisitor(ownerUuid, botId, client)).catch((error) => console.warn(`[BotManager] Could not take ${botId} off the map:`, error));
            },
            // Its own client sees its person: Orbit is told, and says when the visit is over (ended, switched, ran out, the Brick
            // switched off or deleted, the place stopped taking visits, or the person may no longer open the room)
            onOwnerSeen: () => {
                if (roomUrl) void this.keepVisitSeen(ownerUuid, botId, roomUrl, client);
            },
        });
    }

    private async keepVisitSeen(ownerUuid: string, botId: string, roomUrl: string, client: BotClient): Promise<void> {
        // Asked to leave and still answering: it leaves once the answer is out
        if (this.leaving.has(botId)) return;
        try {
            const alive = await this.adminApiService.keepVisitAlive(botId, ownerUuid, roomUrl);
            if (alive === false) await this.inVisitLine(ownerUuid, () => this.endVisitor(ownerUuid, botId, client));
        } catch (error) {
            // Orbit cannot answer: the Brick stays as it is and is asked again at the next sighting
            console.warn(`[BotManager] Could not tell Orbit ${botId} is still with its person:`, error instanceof Error ? error.message : error);
        }
    }

    private readonly guideOffers = new GuideOffers();
    /** Bricks asked to leave by talking that leave once the person has their answer. */
    private readonly leaving = new Map<string, { ownerUuid: string; playerId: number; client: BotClient | undefined; timer: NodeJS.Timeout }>();

    /** Guiding and leaving, as a bot that is talking asks for them (game #2406). */
    readonly bricks: BrickPort = {
        findRoomGuide: (asking, seeker, target) => this.findRoomGuide(asking, seeker, target),
        offerGuide: (asking, seeker, guide, target, arabic) =>
            this.guideOffers.add({ botId: guide.botId, roomUrl: asking.getRoomUrl(), userId: seeker.userId, uuid: seeker.uuid, at: seeker.position, target, arabic }),
        guideCome: (guide, userId, offerId) => this.guideCome(guide, userId, offerId),
        visitOf: (botId) => this.visitOf(botId),
        leave: (botId, askerUuid, afterReplyTo) => this.leaveVisit(botId, askerUuid, afterReplyTo),
        replied: (botId, playerId) => {
            if (this.leaving.get(botId)?.playerId === playerId) void this.leaveNow(botId);
        },
    };

    visitOf(botId: string): { ownerUuid: string; roomUrl: string; client: BotClient } | undefined {
        for (const [ownerUuid, visitor] of this.visitors) {
            const instance = this.bots.get(botId);
            if (visitor.botId === botId && instance?.status === 'connected') return { ownerUuid, roomUrl: visitor.roomUrl, client: instance.client };
        }
        return undefined;
    }

    /**
     * The room's own Brick for a visiting Brick to offer: connected here and not visiting, one this person may chat with,
     * with a way to them and on to the place. Nearest first; a busy one only when none is free.
     */
    private async findRoomGuide(asking: BotClient, seeker: GuideSeeker, target: GuideTarget): Promise<RoomGuide | undefined> {
        const away = (client: BotClient) => {
            const at = client.getState().getPosition();
            return Math.hypot(at.x - seeker.position.x, at.y - seeker.position.y);
        };
        const here = [...this.bots.values()]
            .filter(
                ({ client, status, config }) =>
                    status === 'connected' && client !== asking && !config.brick?.visiting && client.getRoomUrl() === asking.getRoomUrl() && client.getUserId() !== null
            )
            .sort((a, b) => away(a.client) - away(b.client));
        let busy: RoomGuide | undefined;
        for (const { botId, client, config } of here) {
            const behavior = client.getBehavior();
            if (!behavior || !(await client.mayChatWith(seeker.person))) continue;
            if (!(await client.canReach(client.getState().getPosition(), seeker.position)) || !(await client.canReach(seeker.position, target.position))) continue;
            const guide = { botId, userId: client.getUserId()!, name: config.name };
            if (!behavior.isTaken(seeker.userId)) return { kind: 'free', ...guide };
            busy ??= { kind: 'busy', ...guide };
        }
        return busy;
    }

    /** "Go with": the offer is checked, then the Brick comes over and takes them. Every no is said to their screen. */
    private async guideCome(client: BotClient, userId: number, offerId: string): Promise<void> {
        const botId = [...this.bots.values()].find((instance) => instance.client === client)?.botId;
        if (!botId) return;
        const seen = client.getPlayerInfo(userId);
        const offer = this.guideOffers.take(offerId, { botId, roomUrl: client.getRoomUrl(), userId, uuid: seen?.uuid || undefined });
        if (offer === 'repeat') return;
        const cannot = () => client.sendGuideTrip({ person: userId, tripId: offerId, state: GuideTripState.GUIDE_LEFT, reason: GuideTripReason.GUIDE_NO_REASON, place: '', x: 0, y: 0 });
        if (offer === 'gone') {
            cannot();
            return;
        }
        const at = seen?.position ?? offer.at;
        const target = { ...offer.target };
        // A person they are taken to may have moved since the offer
        const person = target.userId === undefined ? undefined : client.getPlayerInfo(target.userId);
        if (person) target.position = { ...person.position };
        const way = (await client.canReach(client.getState().getPosition(), at)) && (await client.canReach(at, target.position));
        // Asked again after the waits: someone else may have taken it meanwhile
        const behavior = client.getBehavior();
        if (!way || !behavior || behavior.isTaken(userId)) {
            cannot();
            return;
        }
        try {
            await client.leadPersonToTarget({ userId, arabic: offer.arabic, at, tripId: offerId }, target);
        } catch (error) {
            console.warn(`[Guide] ${botId} could not set off:`, error instanceof Error ? error.message : error);
            cannot();
        }
    }

    /**
     * A visit ended by talking: Orbit ends it only for the Brick's owner, then the Brick leaves the map (after its answer
     * when it was told nearby). Throws when Orbit cannot answer.
     */
    async leaveVisit(botId: string, askerUuid: string, afterReplyTo?: number): Promise<BrickLeaveAnswer> {
        const visit = this.visitOf(botId);
        let answer = null as BrickLeaveAnswer | null;
        const end = async () => {
            answer = await this.adminApiService.leaveVisit(botId, askerUuid);
            if (!answer.left) return;
            if (afterReplyTo === undefined || !visit) {
                try {
                    await this.endVisitor(askerUuid, botId);
                } catch (error) {
                    // Orbit has ended the visit: its owner is answered all the same
                    console.warn(`[BotManager] Could not take ${botId} off the map; the next sync or sighting does:`, error);
                }
                return;
            }
            clearTimeout(this.leaving.get(botId)?.timer);
            // A reply that never ends does not keep it on the map
            const timer = setTimeout(() => void this.leaveNow(botId), LEAVE_AT_LATEST_MS);
            this.leaving.set(botId, { ownerUuid: askerUuid, playerId: afterReplyTo, client: visit.client, timer });
        };
        // In the owner's line, so a sync on its way cannot put the Brick back after it was taken off
        await (visit ? this.inVisitLine(visit.ownerUuid, end) : end());
        return answer!;
    }

    private async leaveNow(botId: string): Promise<void> {
        const due = this.leaving.get(botId);
        if (!due) return;
        clearTimeout(due.timer);
        this.leaving.delete(botId);
        try {
            await this.inVisitLine(due.ownerUuid, () => this.endVisitor(due.ownerUuid, botId, due.client));
        } catch (error) {
            console.warn(`[BotManager] Could not take ${botId} off the map:`, error);
        }
    }

    /**
     * Takes a person's visiting Brick off the map. Only the one it is asked about, and only while it is still theirs.
     * `client` is the stand the caller spoke for: a late report from a room the person has already left (its answer comes
     * after the sync that put the Brick in the next room) finds another client on the map and takes down nothing.
     */
    private async endVisitor(uuid: string, botId: string, client?: BotClient): Promise<void> {
        const instance = this.bots.get(botId);
        if (client && instance?.client !== client) return;
        let despawned = false;
        try {
            if (instance?.config.brick?.visiting?.ownerUuid === uuid) {
                const standingIn = this.visitors.get(uuid)?.roomUrl ?? instance.config.roomUrl;
                await (standingIn ? this.withVisitorOp(standingIn, () => this.despawnBot(botId)) : this.despawnBot(botId));
            }
            despawned = true;
        } finally {
            // The visitor is dropped after the despawn, not before: dropped first, a Brick whose despawn then failed (the
            // registry could not be reached) would stand on the map with nobody to end it. And a failed despawn must not
            // leave a connected-looking instance behind (it would be counted as present and be found again by the next sync):
            // its client is already disconnected, so it is forgotten here and the error still goes on.
            if (!despawned && instance && this.bots.get(botId) === instance) {
                this.bots.delete(botId);
                this.aiService.noteRoomBrick(botId, undefined);
            }
            const visitor = this.visitors.get(uuid);
            if (visitor?.botId === botId) {
                this.visitors.delete(uuid);
                this.noteVisitorChange(visitor.roomUrl);
            }
        }
    }

    /**
     * A person calls a bot (game #2004): the bot opens a call-only connection, which is no body in any room, and joins
     * the call's private space; the caller's browser joins the same space and offers the audio. Whether the person may
     * call is Orbit's answer, asked by the caller of this. One call per person and bot: a new one replaces the old
     * (a reload, a second tab). Returns the name of the space to join.
     */
    /** Whether this bot has a voice to take a call with (for the call button: the start asks again). */
    async canTakeCall(botId: string): Promise<boolean> {
        try {
            const config = await this.adminApiService.getBotConfiguration(botId);
            return !!config && (config as { enabled?: boolean }).enabled !== false && config.voiceEnabled === true;
        } catch {
            return false;
        }
    }

    async startCall(botId: string, callerUuid: string, callId?: string): Promise<{ spaceName: string }> {
        const key = callKey(botId, callerUuid);
        // Registered at once, before anything is awaited: a hang-up or a newer start cancels it
        const starting: { cancelled: boolean; callId?: string } = { cancelled: false, callId };
        const earlier = this.startingCalls.get(key);
        if (earlier) earlier.cancelled = true;
        this.startingCalls.set(key, starting);
        await this.endLiveCall(key);
        if (starting.cancelled) throw new BotUnavailableError('The call was ended before it started');
        const cancelledError = () => new BotUnavailableError('The call was ended before it started');
        try {
            return await this.startCallSetUp(botId, callerUuid, key, starting, cancelledError, callId ?? randomUUID());
        } finally {
            if (this.startingCalls.get(key) === starting) this.startingCalls.delete(key);
        }
    }

    private async startCallSetUp(
        botId: string,
        callerUuid: string,
        key: string,
        starting: { cancelled: boolean },
        cancelledError: () => Error,
        callId: string
    ): Promise<{ spaceName: string }> {
        const config = await this.adminApiService.getBotConfiguration(botId);
        if (starting.cancelled) throw cancelledError();
        if (!config || (config as { enabled?: boolean }).enabled === false) {
            throw new BotUnavailableError(`Bot ${botId} not found`);
        }
        if (config.voiceEnabled !== true) {
            throw new BotCannotCallError();
        }
        const spaceName = callSpaceName({ botId, callerUuid, callId });
        const client = await this.buildClient(botId, config, { callOnly: true });
        // Hung up while it was being built: nothing was connected, so nothing is left to end
        if (starting.cancelled) throw cancelledError();
        const call: LiveCall = { client, spaceName, callId };
        // Two starts for the same person and bot can both be here: the one registered last wins, and the one that
        // was registered first (maybe already connected) is ended, so none is left running with no entry.
        // Registered before it connects: a later start for the same person ends this one instead of racing it.
        const previous = this.calls.get(key);
        this.calls.set(key, call);
        if (previous) {
            clearJoinTimer(previous);
            await previous.client.endCall(previous.spaceName);
        }
        const hangUp = (): void => {
            clearJoinTimer(call);
            if (this.calls.get(key) === call) this.calls.delete(key);
            client.disconnect();
        };
        client.onDisconnect = () => {
            clearJoinTimer(call);
            if (this.calls.get(key) === call) this.calls.delete(key);
        };
        // The caller left the space (closed the tab, lost the connection): nobody is left to talk to
        client.onCallOver = hangUp;
        // The caller is in the space (or was before the bot): the join deadline no longer applies
        let callerIn = false;
        client.onCallJoined = () => {
            callerIn = true;
            clearJoinTimer(call);
        };
        try {
            await client.connect();
            if (this.calls.get(key) !== call) {
                client.disconnect();
                throw new BotUnavailableError('The call was replaced by a newer one');
            }
            if (!(await client.acceptCall(spaceName))) {
                throw new BotUnavailableError(`Bot ${botId} could not take the call`);
            }
            // Ended or replaced while the bot was joining: the caller must not be told it is on
            if (this.calls.get(key) !== call) {
                throw new BotUnavailableError('The call was replaced or ended while the bot was taking it');
            }
        } catch (error) {
            hangUp();
            throw error;
        }
        // A call nobody joins would stay open until this server restarts: hang up if the caller never comes
        if (!callerIn && this.calls.get(key) === call) {
            call.joinTimer = setTimeout(hangUp, CALL_JOIN_DEADLINE_MS);
            call.joinTimer.unref?.();
        }
        return { spaceName };
    }

    /**
     * The call is over (the caller hung up): the bot leaves its space and closes its connection. Never throws.
     * With `callId` (the one the caller named when it asked) only that call is ended, whether it is live or still being set
     * up: a late hang-up for an earlier call must not end the newer call that replaced it. Without one, whatever call this
     * person has with this bot is ended.
     */
    async endCall(botId: string, callerUuid: string, callId?: string): Promise<boolean> {
        const key = callKey(botId, callerUuid);
        const starting = this.startingCalls.get(key);
        const cancelsStart = starting !== undefined && (callId === undefined || starting.callId === callId);
        if (starting && cancelsStart) {
            starting.cancelled = true;
            this.startingCalls.delete(key);
        }
        const live = this.calls.get(key);
        const ended = !live || (callId !== undefined && live.callId !== callId) ? false : await this.endLiveCall(key);
        return ended || cancelsStart;
    }

    private async endLiveCall(key: string): Promise<boolean> {
        const call = this.calls.get(key);
        if (!call) return false;
        this.calls.delete(key);
        clearJoinTimer(call);
        await call.client.endCall(call.spaceName);
        return true;
    }

    /** How many calls are going on now. */
    liveCalls(): number {
        return this.calls.size;
    }

    /**
     * Handle a player entering a room
     * Initializes room if needed and ensures bots are spawned
     * Player count is tracked by verification system querying WA /rooms API
     */
    async handlePlayerEnterRoom(roomId: string): Promise<void> {
        let room = this.roomsWithBots.get(roomId);
        
        if (!room) {
            // Room doesn't exist - initialize it
            room = {
                botIds: new Set(),
                lastActivity: Date.now(),
            };
            this.roomsWithBots.set(roomId, room);
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[BotManager] Room ${roomId} initialized`);
            }
        } else {
            // Room exists - just update activity timestamp
            room.lastActivity = Date.now();
        }
        
        // Ensure bots are spawned
        await this.ensureBotsForRoom(roomId);
    }

    /**
     * Ensure bots are spawned for a room when players enter
     * This is called when a player enters a room to spawn all enabled bots for that room
     * Also syncs with Admin API to spawn new bots and despawn deleted ones
     * NOTE: This does NOT increment playerCount - use handlePlayerEnterRoom for that
     */
    async ensureBotsForRoom(roomId: string): Promise<void> {
        // Wait for any existing sync to complete (prevent race conditions). Waiters are woken together when a sync ends, so
        // each looks again before it takes the lock: with one wait, two callers queued behind a sync would both run at once
        // and could spawn the same bot twice (a voice switch flipped twice in a row syncs the room twice).
        let existingLock = this.roomSyncLocks.get(roomId);
        while (existingLock) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[BotManager] Waiting for existing sync for room: ${roomId}`);
            }
            await existingLock;
            existingLock = this.roomSyncLocks.get(roomId);
        }

        // Create a new lock for this sync operation
        let releaseLock: () => void;
        const lockPromise = new Promise<void>((resolve) => {
            releaseLock = resolve;
        });
        this.roomSyncLocks.set(roomId, lockPromise);

        try {
            await this._doEnsureBotsForRoom(roomId);
        } finally {
            releaseLock!();
            this.roomSyncLocks.delete(roomId);
        }
    }

    /**
     * Runs one start or replacement of a bot at a time. `waited` says whether another one was ahead of this one.
     */
    private async withBotStartLock<T>(botId: string, run: (waited: boolean) => Promise<T>): Promise<T> {
        let waited = false;
        let ahead = this.botStartLocks.get(botId);
        while (ahead) {
            waited = true;
            await ahead;
            ahead = this.botStartLocks.get(botId);
        }
        let release!: () => void;
        const lock = new Promise<void>((resolve) => {
            release = resolve;
        });
        this.botStartLocks.set(botId, lock);
        try {
            return await run(waited);
        } finally {
            this.botStartLocks.delete(botId);
            release();
        }
    }

    /**
     * Internal implementation of ensureBotsForRoom (called with lock held)
     */
    private async _doEnsureBotsForRoom(roomId: string): Promise<void> {
        const room = this.roomsWithBots.get(roomId);
        
        // Room should already exist (created by handlePlayerEnterRoom)
        // If it doesn't, something went wrong, but we'll continue anyway
        if (!room) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn(`[BotManager] Room ${roomId} doesn't exist in ensureBotsForRoom - this shouldn't happen`);
            }
        } else {
            // Update activity timestamp
            room.lastActivity = Date.now();
        }

        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[BotManager] Syncing bots for room: ${roomId}`);
        }

        try {
            // Always load bot configs from Admin API to catch new/deleted bots
            const roomBots = await this.adminApiService.getBotConfigurations({ roomUrl: roomId });
            // The Bricks that live in this room (#2005) stand here like room bots. When Orbit cannot say, the ones already
            // here stay: a failed read must not clear them off the map
            const homed = await this.adminApiService.getHomedBricks(roomId).catch((error) => {
                console.warn('[BotManager] Could not ask Orbit for the Bricks that live in the room:', error instanceof Error ? error.message : error);
                return undefined;
            });
            if (homed) this.homedReadFailed.delete(roomId);
            else this.homedReadFailed.add(roomId);
            const bots = [...roomBots, ...(homed ?? [])];
            
            // Filter to only enabled bots (if enabled field exists)
            const enabledBots = bots.filter(bot => {
                // Check if bot has enabled field (may not be in BotConfiguration interface yet)
                const botAny = bot as any;
                return botAny.enabled !== false; // Default to enabled if field doesn't exist
            });

            // Ensure room exists (fallback - should already exist)
            if (!room) {
                const newRoom: RoomState = {
                    botIds: new Set<string>(),
                    lastActivity: Date.now(),
                };
                this.roomsWithBots.set(roomId, newRoom);
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.warn(`[BotManager] Created room ${roomId} as fallback in ensureBotsForRoom`);
                }
            }
            
            const targetRoom = room || this.roomsWithBots.get(roomId)!;

            // Get set of enabled bot IDs from Admin API
            const enabledBotIds = new Set(enabledBots.map(b => b.botId));
            if (!homed) {
                for (const botId of targetRoom.botIds) if (this.bots.get(botId)?.config.brick?.home) enabledBotIds.add(botId);
            }
            
            // Despawn bots that are no longer in Admin API (deleted)
            for (const botId of targetRoom.botIds) {
                if (!enabledBotIds.has(botId)) {
                    if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                        console.log(`[BotManager] Despawning deleted bot ${botId}`);
                    }
                    await this.despawnBot(botId);
                    targetRoom.botIds.delete(botId);
                }
            }

            // Spawn new bots that aren't already running, or respawn if config changed
            let newBotsSpawned = 0;
            for (const bot of enabledBots) {
                try {
                    await this.withBotStartLock(bot.botId, async (waited) => {
                        // Read inside the lock: another room may have started or replaced this bot while we waited
                        const existingInstance = this.bots.get(bot.botId);

                        // A homed Brick is brought here (or replaced) only when Orbit still says it lives in this room. The list
                        // may have been read before the Brick was moved or taken out while another room was syncing, so it is
                        // read again when the Brick is not already standing here or when another start was ahead of us
                        const standsElsewhere = !existingInstance || existingInstance.config.roomUrl !== bot.roomUrl;
                        if (bot.brick?.home && (waited || standsElsewhere)) {
                            const now = await this.adminApiService.getHomedBricks(bot.roomUrl).catch(() => undefined);
                            // Orbit could not be asked again: the room is kept listed, so the room check reads it again and the Brick comes then
                            if (now === undefined) this.homedReadFailed.add(roomId);
                            // Orbit says it lives elsewhere now, or cannot say: it is not started or replaced on the strength of a
                            // list that may be older than a move or a take-out. The next sync of the room brings it
                            if (!now?.some((current) => current.botId === bot.botId)) return;
                        }
                        // A Brick that stands here as a room Brick is no one's visitor: a visit it had (Orbit ended it as the home was
                        // placed) would otherwise be counted next to it as a second bot of the room
                        if (bot.brick?.home) this.dropVisitorRecordsOf(bot.botId);
                        const current = this.bots.get(bot.botId);

                        // Check if bot is already spawned
                        if (current) {
                            // Check if bot needs respawn (config changed OR disconnected/errored)
                            const needsRespawn =
                                current.status !== 'connected' ||
                                current.config.name !== bot.name ||
                                current.config.behaviorType !== bot.behaviorType ||
                                JSON.stringify(current.config.characterTextureIds) !== JSON.stringify(bot.characterTextureIds) ||
                                (current.config.companionTextureId ?? null) !== (bot.companionTextureId ?? null) ||
                                // The voice tag is part of the bot's token, so a change of the owner's choice reconnects it
                                !!current.config.voiceEnabled !== !!bot.voiceEnabled ||
                                JSON.stringify(current.config.assignedSpace) !== JSON.stringify(bot.assignedSpace) ||
                                // A Brick moved to another room (same spot or not) is connected to the room it was in: it joins this one
                                current.config.roomUrl !== bot.roomUrl ||
                                (current.config.brick?.home?.ownerUuid ?? null) !== (bot.brick?.home?.ownerUuid ?? null);

                            if (needsRespawn) {
                                const reason = current.status !== 'connected'
                                    ? `status is ${current.status}`
                                    : `config changed`;
                                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                                    console.log(`[BotManager] Bot ${bot.botId} ${reason}, respawning with new config`);
                                }
                                // Despawn old bot
                                await this.despawnBot(bot.botId);
                                // Spawn with new config
                                await this.spawnBot(bot.botId, bot);
                                targetRoom.botIds.add(bot.botId);
                                newBotsSpawned++;
                            } else {
                                // Config unchanged, just update the stored config in case other fields changed
                                current.config = { ...current.config, ...bot };
                                current.client.setFullConfig(current.config);
                                targetRoom.botIds.add(bot.botId);
                            }
                            return;
                        }

                        // Bot not spawned yet, spawn it
                        await this.spawnBot(bot.botId, bot);
                        targetRoom.botIds.add(bot.botId);
                        newBotsSpawned++;
                        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                            console.log(`[BotManager] Spawned bot ${bot.botId} for room ${roomId}`);
                        }
                    });
                } catch (error) {
                    console.error(`[BotManager] Failed to spawn bot ${bot.botId} for room ${roomId}:`, error);
                    // Continue spawning other bots even if one fails
                }
            }

            if (newBotsSpawned > 0) {
                console.log(`[BotManager] Spawned ${newBotsSpawned} new bots for room ${roomId}`);
            }
            console.log(`[BotManager] Room ${roomId} has ${targetRoom.botIds.size} bots total`);
            // A room without bots isn't kept, so room ids that have no bots (or don't exist) don't pile up
            if (targetRoom.botIds.size === 0 && !this.homedReadFailed.has(roomId)) {
                this.roomsWithBots.delete(roomId);
            } else if (targetRoom.botIds.size === 0) {
                // Orbit could not say which Bricks live here: the room stays listed so the room check asks again
                if (!this.roomsWithBots.has(roomId)) this.roomsWithBots.set(roomId, targetRoom);
            } else {
                // Respawning the only bot of a room (a changed voice switch, a new name) despawns it, and despawning the last
                // bot drops the room's entry while this sync still holds the old one: keep the room listed, with its bots,
                // so the bot is still found when the room empties.
                const listed = this.roomsWithBots.get(roomId);
                if (!listed) {
                    this.roomsWithBots.set(roomId, targetRoom);
                } else if (listed !== targetRoom) {
                    for (const botId of targetRoom.botIds) listed.botIds.add(botId);
                }
            }
        } catch (error) {
            console.error(`[BotManager] Error ensuring bots for room ${roomId}:`, error);
            throw error;
        }
    }

    /**
     * Handle player leaving a room
     * When player count reaches 0, despawn all bots for that room
     */
    async handlePlayerLeaveRoom(roomId: string): Promise<void> {
        const room = this.roomsWithBots.get(roomId);
        if (!room) {
            return;
        }

        // Just update activity - verification system will check actual WA room count and despawn if empty
        room.lastActivity = Date.now();
        console.log(`[BotManager] Room ${roomId} activity updated (verification will check if room is empty)`);
    }

    /**
     * Get room state
     */
    getRoomState(roomId: string): RoomState | null {
        return this.roomsWithBots.get(roomId) || null;
    }

    /**
     * Update all bots (called from game loop)
     */
    update(deltaTime: number): void {
        this.bots.forEach((instance) => {
            if (instance.status === 'connected' && instance.client) {
                try {
                    instance.client.update(deltaTime);
                    instance.lastHeartbeat = Date.now();
                } catch (error) {
                    console.error(`[BotManager] Error updating bot ${instance.botId}:`, error);
                    instance.status = 'error';
                }
            }
        });
    }

    /**
     * Query WorkAdventure /rooms endpoint to get actual room occupancy
     * Returns a map of roomUrl -> userCount (includes bots). The map is empty when the query could not be made.
     */
    private async queryWorkAdventureRooms(): Promise<Map<string, number>> {
        return (await this.fetchWorkAdventureRooms()) ?? new Map();
    }

    /**
     * The same query, but undefined when it could not be made (no admin token, the game did not answer), so that
     * "nobody is anywhere" can be told apart from "could not ask".
     */
    private async fetchWorkAdventureRooms(): Promise<Map<string, number> | undefined> {
        const pusherUrl = process.env.PUSHER_URL || process.env.WORKADVENTURE_URL || 'http://localhost:8080';
        const adminToken = process.env.ADMIN_API_TOKEN || '';
        
        if (!adminToken) {
            console.warn('[BotManager] ADMIN_API_TOKEN not set, skipping room verification');
            return undefined;
        }

        try {
            const url = `${pusherUrl}/rooms`;
            const response = await fetch(url, {
                method: 'GET',
                headers: {
                    'admin-token': adminToken,
                },
            });

            if (!response.ok) {
                console.warn(`[BotManager] Failed to query WA rooms: ${response.status} ${response.statusText}`);
                return undefined;
            }

            const rooms: Record<string, number> = await response.json() as Record<string, number>;
            const roomMap = new Map<string, number>();
            
            for (const [roomUrl, userCount] of Object.entries(rooms)) {
                roomMap.set(roomUrl, userCount);
            }

            return roomMap;
        } catch (error) {
            console.error('[BotManager] Error querying WA rooms:', error);
            return undefined;
        }
    }

    /** Our bots that are in the room as far as the game can tell: a disconnected one is not in its room list. */
    private connectedBotCount(roomId: string): number {
        let connected = 0;
        for (const botId of this.roomsWithBots.get(roomId)?.botIds ?? []) {
            if (this.bots.get(botId)?.status === 'connected') {
                connected++;
            }
        }
        return connected + this.visitingBrickCount(roomId);
    }

    /**
     * The Bricks walking beside their person (#2005) that are connected in this room. They are in the game's list of the
     * room like any bot, are no person, and are not in `roomsWithBots` (a room's own bots only), so every count of who is
     * a person has to add them.
     */
    private visitingBrickCount(roomId: string): number {
        let connected = 0;
        for (const visitor of this.visitors.values()) {
            if (visitor.roomUrl === roomId && this.bots.get(visitor.botId)?.status === 'connected') connected++;
        }
        return connected;
    }

    /**
     * Whether people (not our own bots) are in a room right now, according to the game. See hasPlayersInRoom.
     */
    async hasPlayersIn(roomId: string, attempts = 4, delayMs = 1500): Promise<boolean> {
        return hasPlayersInRoom(
            () => this.fetchWorkAdventureRooms(),
            roomId,
            () => this.connectedBotCount(roomId),
            attempts,
            delayMs
        );
    }

    /**
     * Respawn bots for all rooms that have players (called on server startup after hot reload)
     */
    async respawnBotsForActiveRooms(): Promise<void> {
        console.log('[BotManager] Respawning bots for active rooms after server restart...');
        
        const waRooms = await this.queryWorkAdventureRooms();
        if (waRooms.size === 0) {
            console.log('[BotManager] No active rooms found - bots will spawn when players enter');
            return;
        }

        let respawnedCount = 0;
        for (const [roomId, userCount] of waRooms.entries()) {
            // Only respawn for rooms that have players (userCount > 0)
            // Note: userCount includes bots, so we need to check if there are real players
            if (userCount > 0) {
                try {
                    // Initialize room if needed
                    await this.handlePlayerEnterRoom(roomId);
                    respawnedCount++;
                    console.log(`[BotManager] Respawning bots for room ${roomId} (${userCount} users)`);
                } catch (error) {
                    console.error(`[BotManager] Failed to respawn bots for room ${roomId}:`, error);
                }
            }
        }

        if (respawnedCount > 0) {
            console.log(`[BotManager] Respawned bots for ${respawnedCount} active rooms`);
        } else {
            console.log('[BotManager] No rooms with players found - bots will spawn when players enter');
        }
    }

    /**
     * Verify room occupancy by comparing WA room counts with our bot counts
     * If WA says room has N users but we have N bots, the room is empty -> despawn
     */
    async verifyRoomOccupancy(): Promise<void> {
        console.log(`[BotManager] Verification running - checking ${this.roomsWithBots.size} rooms`);
        
        if (this.roomsWithBots.size === 0) {
            console.log('[BotManager] No rooms to verify');
            return; // No rooms to verify
        }

        // What the game counts in a room and what this server counts must be of the same moment: a visiting Brick put on the
        // map, or taken off, while the game was asked is a count from two moments, and the room is left alone this time
        const visitingBefore = new Map<string, string>();
        const placementOf = (roomId: string) => `${this.visitingBrickCount(roomId)}:${this.visitorChanges.get(roomId) ?? 0}:${this.visitorOpsInFlight.get(roomId) ?? 0}:${this.standingBotsOf(roomId)}`;
        for (const roomId of this.roomsWithBots.keys()) visitingBefore.set(roomId, placementOf(roomId));
        const waRooms = await this.queryWorkAdventureRooms();
        console.log(`[BotManager] WA rooms query returned ${waRooms.size} rooms`);
        
        if (waRooms.size === 0) {
            console.warn('[BotManager] WA rooms query failed or returned no rooms');
            return; // Query failed or no rooms
        }

        // A snapshot of the rooms: reading Orbit again below can drop a room's entry and put it back, and the live map would
        // then offer the room a second time in this pass, now with a count of the game taken before that
        for (const roomId of [...this.roomsWithBots.keys()]) {
            const roomState = this.roomsWithBots.get(roomId);
            if (!roomState) continue; // dropped by an earlier room in this pass
            const waUserCount = waRooms.get(roomId) || 0;
            // Kept only for a read of Orbit that failed: with nobody in it, there is nothing to read for
            if (roomState.botIds.size === 0 && this.visitingBrickCount(roomId) === 0 && waUserCount === 0) {
                this.roomsWithBots.delete(roomId);
                this.homedReadFailed.delete(roomId);
                continue;
            }
            // A visiting Brick is in the game's count of the room too, and is no person
            const visiting = this.visitingBrickCount(roomId);
            if ((this.visitorOpsInFlight.get(roomId) ?? 0) > 0 || placementOf(roomId) !== visitingBefore.get(roomId)) {
                console.log(`[BotManager] Room ${roomId}: a visiting Brick is, or was while the game was asked, being connected, disconnected or replaced. Checking again next time.`);
                continue;
            }
            const ourBotCount = roomState.botIds.size + visiting;

            // If WA reports at or below our bot count, room is empty of real players
            // WA user count includes bots, so waUserCount <= ourBotCount means no real players present
            if (waUserCount <= ourBotCount) {
                // Double-check: are any bots actually connected?
                let connectedBots = visiting;
                for (const botId of roomState.botIds) {
                    const instance = this.bots.get(botId);
                    if (instance && instance.status === 'connected') {
                        connectedBots++;
                    }
                }
                
                // Despawn if we have connected bots and WA count is at or below our count
                // WA count includes bots, so waUserCount <= connectedBots means no real players
                // The connectedBots > 0 guard prevents false despawns when all bots have
                // temporarily disconnected (network blip) and connectedBots reads 0
                if (connectedBots > 0 && waUserCount <= connectedBots) {
                    console.log(
                        `[BotManager] Room ${roomId} appears empty: WA reports ${waUserCount} users, we have ${connectedBots} connected bots. Despawning bots.`
                    );
                    
                    // Despawn all bots for this room
                    const despawnPromises = Array.from(roomState.botIds).map(botId => 
                        this.despawnBot(botId).catch(error => {
                            console.error(`[BotManager] Error despawning bot ${botId} during verification:`, error);
                        })
                    );
                    
                    await Promise.all(despawnPromises);
                    this.roomsWithBots.delete(roomId);
                } else {
                    // WA count is above our connected bot count - room has real players
                    console.log(
                        `[BotManager] Room ${roomId} verification: WA reports ${waUserCount} users, we have ${connectedBots} connected bots. Keeping bots (possible timing issue).`
                    );
                    // A person and only Bricks that are not connected: a room Orbit could not be read for is read again here as well,
                    // or it would wait for a count that never changes
                    if (waUserCount > connectedBots && this.homedReadFailed.has(roomId)) {
                        await this.ensureBotsForRoom(roomId).catch((error: unknown) => {
                            console.warn(`[BotManager] Could not read Orbit again for room ${roomId}:`, error instanceof Error ? error.message : error);
                        });
                    }
                }
            } else {
                // Room has real players (waUserCount > ourBotCount)
                const realPlayerCount = waUserCount - ourBotCount;
                console.log(
                    `[BotManager] Room ${roomId} has ${realPlayerCount} real player(s) (WA: ${waUserCount} total, bots: ${ourBotCount})`
                );
                // Orbit returns a Brick on its own (a deleted room, a switch turned off, a take-out by someone else) and tells nobody:
                // while people are here, a room with a Brick that lives in it is read again, once a minute, so it is never kept longer
                if (this.homedReadFailed.has(roomId) || [...roomState.botIds].some((botId) => this.bots.get(botId)?.config.brick?.home)) {
                    await this.ensureBotsForRoom(roomId).catch((error: unknown) => {
                        console.warn(`[BotManager] Could not read Orbit again for room ${roomId}:`, error instanceof Error ? error.message : error);
                    });
                }
            }
        }
    }

    /**
     * Start periodic room occupancy verification
     */
    private startRoomVerification(): void {
        if (this.verificationInterval) {
            clearInterval(this.verificationInterval);
        }

        this.verificationInterval = setInterval(() => {
            void this.verifyRoomOccupancy();
        }, this.VERIFICATION_INTERVAL_MS);

        console.log(`[BotManager] Room verification started (every ${this.VERIFICATION_INTERVAL_MS / 1000}s)`);
    }

    /**
     * Stop periodic room occupancy verification
     */
    private stopRoomVerification(): void {
        if (this.verificationInterval) {
            clearInterval(this.verificationInterval);
            this.verificationInterval = null;
            console.log('[BotManager] Room verification stopped');
        }
    }

    /**
     * Initialize pathfinding for a bot
     */
    private async initializePathfinding(client: BotClient, roomUrl: string): Promise<void> {
        try {
            const mapData = await this.mapDataService.getMapData(roomUrl);
            if (mapData && mapData.collisionGrid && mapData.tileDimensions) {
                client.initializePathfinding(mapData.collisionGrid, mapData.tileDimensions);
                // Only a voice bot has anything to do with the meeting rooms of the map
                client.setMeetingAreas(mapData.meetingAreas || [], roomUrl);
                console.log(`[BotManager] Pathfinding initialized for room ${roomUrl}`);
            } else {
                console.log(`[BotManager] No collision data available for room ${roomUrl}, pathfinding disabled`);
            }
        } catch (error) {
            console.error(`[BotManager] Error initializing pathfinding for room ${roomUrl}:`, error);
            throw error;
        }
    }

    /** Where memory Orbit has not taken waits between two bot servers. */
    private readonly heldSaves = new HeldSaves(() => this.botRegistry.forgetQueueClient() as unknown as HeldSavesRedis | null);

    private async takeUnsentMemory(): Promise<void> {
        if (!(this.conversationMemory instanceof PersistentMemory)) return;
        try {
            await this.conversationMemory.takeFromLastServer(this.heldSaves);
        } catch (error) {
            console.warn(`[BotManager] Could not fetch the memory the last bot server left: ${error instanceof Error ? error.message : 'unknown error'}`);
        }
    }

    /**
     * Waiting and in-flight saves of memory, within what is left of the container's stop time. `leaving`: Bricks still on their
     * way out, which may yet save something: within the same time, what is waiting is sent once more when they have gone.
     */
    async saveMemoryBeforeStopping(leaving?: Promise<unknown>): Promise<void> {
        const memory = this.conversationMemory;
        if (!(memory instanceof PersistentMemory)) return;
        memory.sendAtOnce();
        const save = async (): Promise<boolean> => {
            await memory.flushAllPendingSaves();
            if (leaving) {
                await leaving;
                await memory.flushAllPendingSaves();
            }
            return true;
        };
        let limit: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<boolean>((resolve) => {
            limit = setTimeout(() => resolve(false), SHUTDOWN_SAVE_GRACE_MS);
        });
        const saved = await Promise.race([save(), late]);
        clearTimeout(limit);
        if (!saved) console.warn('[BotManager] Some memory was still being saved at shutdown');
        try {
            await noLongerThan(SHUTDOWN_HANDOVER_MS, 'memory to be left in the shared store', memory.keepForNextServer(this.heldSaves));
        } catch (error) {
            console.error(`[BotManager] Memory Orbit has not taken is lost with this process: ${error instanceof Error ? error.message : 'unknown error'}`);
        }
    }

    /**
     * Shutdown all bots gracefully
     */
    async shutdown(): Promise<void> {
        console.log('[BotManager] Shutting down all bots...');

        // Stop verification interval
        this.stopRoomVerification();
        this.adminApiService.stopPrivacySync?.();
        this.fileRemovals?.stop();

        for (const starting of this.startingCalls.values()) starting.cancelled = true;
        this.startingCalls.clear();
        for (const call of this.calls.values()) {
            clearJoinTimer(call);
            call.client.disconnect();
        }
        this.calls.clear();
        const shutdownPromises = Array.from(this.bots.keys()).map(botId => this.despawnBot(botId));
        let left: unknown;
        try {
            left = await noLongerThan(SHUTDOWN_STEP_MS, 'the Bricks to leave', Promise.all(shutdownPromises));
        } finally {
            // Before the shared store closes and the process ends: what people said last may not be in Orbit yet
            await this.saveMemoryBeforeStopping(left ? undefined : Promise.allSettled(shutdownPromises));
        }

        // Clear room tracking
        this.roomsWithBots.clear();

        // Disconnect bot registry
        await noLongerThan(SHUTDOWN_STEP_MS, 'the shared store to close', this.botRegistry.disconnect());

        this.isInitialized = false;
        console.log('[BotManager] Shutdown complete');
    }
}

