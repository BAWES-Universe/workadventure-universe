/**
 * BaseBehavior - Abstract base class for all bot behaviors
 */

import { ALREADY_FINISHED_LINE, alreadyFinishedLine, isBareStop, wentOutLines } from '../server/SharedTurn';
import type { ReplySteps } from '../ai/ToolSteps';
import { BotClient } from '../client/BotClient';
import { typedLanguages } from '../voice/NoteWords';
import type { PositionInterface } from '../../play/src/front/Connection/ConnexionModels';
import type { SpaceUser } from '@workadventure/messages';
import { PositionMessage_Direction } from '@workadventure/messages';
import { facingOf, resolveBehaviorModel, type BotFacing } from './behaviorModel';
import type { AIService, InterruptionAction } from '../ai/AIService';
import type { AIEmotionData, AIStreamChunk, ReplyLimitReached } from '../ai/types';
import { withNearbySteps } from './NearbySteps';
import type { AdminApiService } from '../server/AdminApiService';
import type { ToolCallsSettingStore } from '../server/ToolCallsSettingStore';
import type { ConversationStorage } from '../memory/ConversationStorage';
import { ConversationMemory } from '../memory/ConversationMemory';
import { copyHeard, namedOthers, viewFor, type Heard } from '../memory/Heard';
import type { ResponseProcessor, ProcessedResponse } from '../ai/ResponseProcessor';
import { parseEmotionsFromResponse, appendStreamedChunk, detectEmotionPrefixAtEnd } from '../ai/EmotionParser';
import { universeArtifactIdOf } from '../ai/ArtifactReferences';
import { artifactsEnabled } from '../ai/ArtifactTools';
import type { BotMetricsCollector } from '../metrics/BotMetricsCollector';
import { BotBusyError } from '../utils/summonErrors';
import type { ParsedFile } from '../services/FileParser';
import type { ArtifactCall } from '../server/AdminApiService';
import type { GitHubAccessCard } from '../mcp/GitHubAccessCard';
import { fileNote, keptTextOf, kindOf, withFileNotes, type ChatUpload, type SentMedia } from '../services/ChatFiles';
import { chatFileKeeper, sentMediaJob, type FileJob } from '../services/ChatFileKeeper';

/** What a bot says when someone keeps writing while it is still answering (#1159): fixed, so it never calls the AI. */
export const BUSY_LINE = "I'll answer your messages once I've finished this one.";
/** What a typed "cancel" gets when the reply ended while the message was being weighed: there is nothing left to stop. */
export { ALREADY_FINISHED_LINE };
/** After this many messages wait, the busy line is said once (#315). They all still wait: no message is turned away. */
export const BUSY_AFTER_WAITING = 3;

/**
 * Per-player conversation state for mid-stream interruption handling.
 * Active while a player is chatting with the bot — tracks generation status
 * and queued messages received while the bot was mid-response.
 */
export interface ConversationState {
    playerId: number;
    spaceName: string;
    startTime: number;
    lastMessageTime: number;
    /** True while the bot is streaming an AI response for this player */
    isGenerating: boolean;
    /** The last user message that started the current generation */
    currentTask: string;
    /** Messages received while the bot was generating, processed in FIFO order */
    messageQueue: QueuedMessage[];
    /** Lines that arrived while a reply was being made, counted, so a Stop takes only what came before it */
    arrivals?: number;
    /** A line with a lower arrival number was sent before the last Stop: it is not answered */
    stoppedBefore?: number;
    /** The person left: a message still being checked is not answered */
    left?: boolean;
    /** AbortController to cancel the current stream on update/cancel */
    abortController?: AbortController;
    /** Monotonically increasing generation counter — used by .finally() to detect stale calls */
    generation: number;
    /** The id of the reply being written, which the Stop on its line names (#2346) */
    replyId?: string;
    /** Counts the requests answered, not the tries: a reply changed by a new message is still the same request */
    request?: number;
    /** The next reply is the present one changed, not a new request */
    changing?: boolean;
    /** For a line that took its place before its file was read: the request being answered when it was sent */
    sentDuring?: Map<number, number | undefined>;
    /** Arrival numbers of lines still being checked: what was sent after one waits behind it */
    weighing?: Set<number>;
    /** LLM-generated answers for 'answer' classifications, drained after stream finishes */
    pendingAnswers: Array<{ words: string; arrived: number }>;
    /** LLM-generated acknowledgment for 'update', sent before new generation starts */
    pendingUpdateMessage?: string;
    /** Stream id of the bubble the current generation writes into, so an abort can close it */
    activeResponseId?: string;
    /** The bot judged that this person is done talking with it (#1670): this turn is not an answer, so it opens no follow-up window */
    endedByPerson?: boolean;
    /** When the line being answered now reached the bot: a card shown after that was not there when it was written (#1661) */
    heardAt?: number;
}

/**
 * Create a fresh per-player conversation state. Shared factory so all
 * ConversationState construction sites (SocialBehavior x3, startGeneration)
 * stay in sync when the interface gains required fields.
 */
export function createConversationState(
    playerId: number,
    spaceName: string,
    currentTask = ''
): ConversationState {
    const now = Date.now();
    return {
        playerId,
        spaceName,
        startTime: now,
        lastMessageTime: now,
        isGenerating: false,
        currentTask,
        messageQueue: [],
        generation: 0,
        pendingAnswers: [],
    };
}

/**
 * A message received while the bot was mid-response, queued for later processing.
 */
export interface QueuedMessage {
    /** The original user message (before attachment augmentation) */
    originalMessage: string;
    /** The augmented message (with parsed attachment content), used for the AI call */
    message: string;
    url?: string;
    mediaType?: string;
    mimeType?: string;
    galleryUrls?: string[];
    /** When the line reached the bot (not when it was put in line) */
    timestamp: number;
    /** 'answer' | 'queue' — set when queued via interruption classification */
    classification?: string;
    /** Who heard the line when it came (#1993): what its answer's analysis finds is heard by them, however long it waited */
    heard?: ReadonlyArray<Heard | undefined>;
    /** The person's turn the line arrived in (ConversationMemory.turnOf): its answer is made and remembered as theirs */
    inTurn?: <T>(work: () => T) => T;
    /** Its arrival number among the lines sent while a reply was being made */
    arrived?: number;
}

export interface BehaviorConfig {
    type: string;
    showToolCalls?: boolean;
    assignedSpace?: {
        center: PositionInterface;
        radius: number; // Maximum distance from center
    };
    [key: string]: any;
}

const FACING_DIRECTION: Record<BotFacing, PositionMessage_Direction> = {
    down: PositionMessage_Direction.DOWN,
    left: PositionMessage_Direction.LEFT,
    right: PositionMessage_Direction.RIGHT,
    up: PositionMessage_Direction.UP,
};

/** The same stream, each step of it taken inside the turn. */
async function* eachInTurn<T>(source: AsyncGenerator<T>, inTurn: <R>(work: () => R) => R): AsyncGenerator<T> {
    try {
        for (;;) {
            const step = await inTurn(() => source.next());
            if (step.done) return;
            yield step.value;
        }
    } finally {
        await inTurn(() => source.return(undefined));
    }
}

/** How many bots' last "Show app use" value one server keeps. */
const MAX_TOOL_CALLS_SETTINGS = 500;

export abstract class BaseBehavior {
    protected bot: BotClient | null = null;
    protected config: BehaviorConfig;
    protected aiService: AIService | null = null;
    protected adminApiService: AdminApiService | null = null;
    /** The last "Show app use" value Orbit gave for each bot, for a reply whose read of it fails (game #2173). */
    private toolCallsSettings = new Map<string, boolean>();
    /** Where an explicit off is kept across a restart of this server (game #2173), shared by every bot: set once at start. */
    private static toolCallsStore: ToolCallsSettingStore | undefined;

    static setToolCallsSettingStore(store: ToolCallsSettingStore | undefined): void {
        BaseBehavior.toolCallsStore = store;
    }
    protected conversationStorage: ConversationStorage | null = null;
    protected responseProcessor: ResponseProcessor | null = null;
    protected metricsCollector: BotMetricsCollector | null = null;
    protected conversationMemory: ConversationMemory | null = null;

    /**
     * Generate and send an AI response stream for a player. Implemented by each
     * behavior (Social/Idle/Patrol). The optional abort signal is threaded into
     * generateBotResponseStream so cancel/update can stop the in-flight stream.
     */
    protected abstract generateAIResponseStream(
        spaceName: string,
        playerId: number,
        playerMessage: string,
        botId: string,
        abortSignal?: AbortSignal,
        images?: string[]
    ): Promise<void>;
    
    // Engagement tracking - when players are in conversation with the bot
    protected isEngaged = false;
    protected engagedWithUsers: Map<number, { spaceName: string; position?: PositionInterface }> = new Map();
    
    // Proximity tracking - players nearby (based on userMovedMessage)
    protected nearbyPlayers: Map<number, PositionInterface> = new Map();
    
    // UUID tracking - map userId (number) to UUID (string) for conversation storage
    protected userIdToUuid: Map<number, string> = new Map();

    /** The in-room user id of the player with this uuid, if the bot has seen them join. */
    getUserIdForUuid(uuid: string): number | undefined {
        for (const [userId, userUuid] of this.userIdToUuid) {
            if (userUuid === uuid) {
                return userId;
            }
        }
        return undefined;
    }
    /** Called when the bot has finished answering a person (not when it was cancelled): who and where. */
    onAnswerFinished?: (userId: number, spaceName: string) => void;

    /**
     * When the line the bot is answering for this person right now reached it, even if it waited in line behind an earlier
     * answer. A card shown after that time was not there when they wrote it, so the line is not their answer to it (#1661).
     */
    lineHeardAt(userId: number): number | undefined {
        const state = this.activeConversations.get(userId);
        return state?.isGenerating ? state.heardAt : undefined;
    }

    /** Whether the bot is answering this person right now, or has a line of theirs waiting for its turn. */
    isBusyWith(userId: number): boolean {
        const state = this.activeConversations.get(userId);
        return !!state && (state.isGenerating || state.messageQueue.length > 0);
    }

    /**
     * Whether the bot is on a summon to this person right now. The summon ends when they leave or walk far away, and
     * until then what they say is for the bot even with others around (#1220).
     */
    isSummonedBy(userId: number): boolean {
        const uuid = this.userIdToUuid.get(userId);
        return this.isSummoned && !!uuid && uuid === this.summonedPlayerUuid;
    }
    // Authentication tracking - map userId (number) to isLogged (boolean)
    protected userIdToIsLogged: Map<number, boolean> = new Map();

    /** Whether the game has told this bot who the person is yet (their join can arrive just after their first message) */
    isPersonKnown(userId: number): boolean {
        return this.userIdToUuid.has(userId) || this.userIdToIsLogged.has(userId);
    }

    /**
     * Who someone in the room is, for Orbit's bot access check: signed in only when the game says so and their uuid is
     * known (Orbit looks a signed-in person up by it). Anyone else is asked about as a guest.
     */
    getPersonForAccess(userId: number): { signedIn: boolean; identifier: string | null } {
        const identifier = this.userIdToUuid.get(userId) ?? null;
        return { signedIn: !!identifier && this.userIdToIsLogged.get(userId) === true, identifier };
    }

    /** The languages a person in this bubble writes to the bot in: what their voice notes are expected in. */
    typedLanguagesOf(playerId: number): string[] {
        const botId = this.bot?.getBotId?.();
        return typedLanguages((botId && this.conversationMemory?.getMemory?.(botId, playerId)?.conversationHistory) || []);
    }

    /**
     * Who a player is, as Orbit counts people against the Universe AI allowance (#1669): their id as the game gave it and whether
     * they are a guest. Null while the id isn't known (there is nobody to count).
     */
    getTalker(playerId: number): { userId: string; isGuest: boolean } | null {
        const { signedIn, identifier } = this.getPersonForAccess(playerId);
        return identifier ? { userId: identifier, isGuest: !signedIn } : null;
    }

    // Pending UUID tracking - map spaceUserId (string) to userId (number) for users we've seen but don't have UUID yet
    // This helps match addSpaceUserMessage when it arrives after a chat message
    protected pendingSpaceUserIdToUserId: Map<string, number> = new Map();
    protected readonly PROXIMITY_RADIUS = 64; // Pixels - react when player is inside bubble
    protected readonly SUMMON_RELEASE_RADIUS = 200; // A summoned bot goes back once its person is further away than this
    protected readonly SUMMON_SETTING_OFF_GRACE_MS = 5000;
    protected readonly DISENGAGE_RADIUS = 80; // Slightly larger to prevent flickering at edge
    /** A bot standing still turns to look at someone walking by within 4 tiles. Looking never stops it or starts a chat. */
    protected readonly LOOK_RADIUS = 128;
    /** It stops following them with its eyes once they are 5 tiles away. */
    readonly LOOK_AWAY_RADIUS = 160;
    protected closestPlayerId: number | null = null;
    protected lookingAtPlayerId: number | null = null;
    /** The way a standing bot faced before it turned to someone. It turns back once nobody is in sight. */
    protected restDirection: PositionMessage_Direction | null = null;
    /** It waits this long after the last person goes, so someone stepping in and out doesn't make it spin. */
    protected readonly TURN_BACK_DELAY = 1500;
    private nobodyInSightSince = 0;
    
    // Track previous bot position (for position updates)
    private previousBotPosition: PositionInterface | null = null;

    // Summon state - track when bot is summoned to a player
    protected isSummoned = false;
    protected summonedPlayerUuid: string | null = null;
    protected summonerJoinedBubble = false; // Whether the person has stood in a bubble with the bot since it came, so stepping out of it sends the bot back
    protected summonStartedAt = 0; // When the current summon began, so a bot still setting off is not read as left behind
    protected originalPosition: PositionInterface | null = null; // Position to return to after summon (set on first summon only)
    protected spawnPosition: PositionInterface | null = null; // Bot's spawn/assigned position (set when bot is initialized)
    protected isReturning = false; // Track if bot is returning to original position (for speed matching)

    // Leading state - track when bot is leading people to a destination
    protected isLeading = false;
    protected leadingPersonUuid: string | null = null;
    protected leadingTarget: { type: 'person' | 'area'; name: string; position: PositionInterface } | null = null;
    protected leadingStartPosition: PositionInterface | null = null; // Position where leading started
    protected leadingSpaceName: string | null = null; // Space name that was active during leading (for goodbye message)
    /** Whether this trip's arrival message has been started (it is said once per trip, however many ticks the Brick stands at the target) */
    private arrivalClaimed = false;
    /** Counts trips: a goodbye still being made when a new trip starts must not end that new trip when it finishes */
    protected tripCount = 0;
    protected isSendingGoodbye = false; // Track if we're currently sending goodbye message (prevent returnToAssignedSpace)
    protected justCompletedLeading: { targetPersonId: number | null; followerUuid: string | null } | null = null; // Track when we just completed leading to trigger special greeting
    // Track players who already received a leading-completion greeting (from onSpaceJoined).
    // Used to prevent a duplicate generic greeting from onMemoryReady when
    // spaceJoined and addSpaceUserMessage arrive in any order.
    protected leadingGreetedPlayers = new Set<number>();
    protected preparedGoodbyeMessage: string | null = null; // Message prepared in advance while still leading
    protected isPreparingGoodbye = false; // Track if we're currently preparing the goodbye message

    // Conversation interruption state — per-player tracking for mid-stream routing
    protected activeConversations: Map<number, ConversationState> = new Map();
    /** Conversations idle longer than this (and not generating) are pruned to prevent the map from growing unboundedly */
    private readonly CONVERSATION_STALE_MS = 30 * 60 * 1000; // 30 minutes

    constructor(config: BehaviorConfig) {
        this.config = config;
    }

    /**
     * Set the bot instance this behavior controls
     */
    setBot(bot: BotClient): void {
        this.bot = bot;
        // Initialize bot position tracking
        const botPos = bot.getState().getPosition();
        this.previousBotPosition = { x: botPos.x, y: botPos.y };
        
        // Store spawn position from assignedSpace (bot's defined location)
        if (this.config.assignedSpace?.center) {
            this.spawnPosition = { 
                x: this.config.assignedSpace.center.x, 
                y: this.config.assignedSpace.center.y 
            };
        } else {
            // Fallback to current position if no assignedSpace
            this.spawnPosition = { x: botPos.x, y: botPos.y };
        }
    }

    /**
     * Move the bot's spot (its home, and the centre of its area) after it was moved in the editor, so it
     * walks back to the new spot after a chat instead of the old one.
     */
    setHome(position: PositionInterface): void {
        this.spawnPosition = { x: position.x, y: position.y };
        if (this.config.assignedSpace) {
            this.config.assignedSpace = { ...this.config.assignedSpace, center: { x: position.x, y: position.y } };
        }
    }

    /**
     * Set AI service, Admin API service, ConversationStorage, ResponseProcessor, and MetricsCollector (called by BotManager)
     */
    setServices(aiService: AIService, adminApiService: AdminApiService, conversationStorage?: ConversationStorage, responseProcessor?: ResponseProcessor | null, metricsCollector?: BotMetricsCollector | null): void {
        this.aiService = aiService;
        this.adminApiService = adminApiService;
        this.conversationStorage = conversationStorage || null;
        this.responseProcessor = responseProcessor || null;
        this.metricsCollector = metricsCollector || null;
    }

    /**
     * Resolve a player's display name for greetings, using a priority chain:
     * 1. Conversation memory (personalized name from past interactions)
     * 2. Player info from BotClient (room nickname, excluding 'Unknown' sentinel)
     * 3. 'Someone' (safe fallback)
     */
    protected resolvePlayerName(botId: string, playerId: number, conversationMemory: ConversationMemory | null, spaceName?: string): string | null {
        const playerInfo = this.bot?.getPlayerInfo(playerId);
        // A name the person gave privately is not said where other people read the greeting (#1993)
        const view = spaceName !== undefined && this.bot ? viewFor(this.bot.othersWith?.(spaceName, playerId)) : 'all';
        return conversationMemory?.nameFor(botId, playerId, view)
            || (playerInfo && playerInfo.name !== 'Unknown' ? playerInfo.name : null);
    }

    /**
     * Set conversation memory (behaviors can override to use shared memory)
     */
    setConversationMemory(memory: ConversationMemory): void {
        this.conversationMemory = memory;
    }

    /** Runs work as this person's turn (ConversationMemory.turnOf). Undefined when there is no memory to hold it to. */
    turnOf(playerId: number): (<T>(work: () => T) => T) | undefined {
        const botId = this.bot?.getBotId?.();
        return botId ? this.conversationMemory?.turnOf?.(botId, playerId) : undefined;
    }

    /**
     * The same, for work that has to be taken in hand before its first wait (a greeting, a goodbye, an arrival): what it
     * records once the connection has ended goes into the memory it began with. Runs it as it is where there is none.
     */
    protected heldTurn(playerId: number): <T>(work: () => T) => T {
        return this.turnOf(playerId) ?? (<T>(work: () => T) => work());
    }

    /**
     * Where what a reply says about a person is recorded: the memory its turn began with. The connection may have ended
     * while the reply was made, and the behaviour's own is a new, empty one from then on.
     */
    protected memoryFor(botId: string, playerId: number): ConversationMemory | null {
        return ConversationMemory.ofTurn(botId, playerId) ?? this.conversationMemory;
    }

    /**
     * The connection ended (BotClient.leaveMemory): the numbers it alone held are let go, what waited its turn is dropped,
     * and nothing more of this behaviour's goes into the shared memory.
     */
    leaveMemory(numbers: number[]): void {
        for (const state of this.activeConversations?.values() ?? []) {
            state.messageQueue = [];
            state.pendingAnswers = [];
        }
        this.releaseNumbers(numbers);
        this.setConversationMemory(new ConversationMemory());
    }

    /** These people are gone: what each said is kept as theirs, and nothing stays under their number. */
    releaseNumbers(numbers: number[]): void {
        const botId = this.bot?.getBotId();
        if (botId) for (const playerId of numbers) this.conversationMemory?.release?.(botId, playerId);
    }
    
    /**
     * Helper method to set user UUID in conversation memory (behaviors can override)
     * This is called when a user joins a space to ensure UUID tracking
     */
    protected setUserUuidInMemory?(botId: string, userId: number, userUuid: string, isLogged: boolean): void;

    /**
     * Called after memory is restored for a user joining the space.
     * This fires AFTER setUserUuidInMemory() so behaviors have access to restored memory.
     * Override this in behavior implementations to trigger greetings at the correct time.
     * @param spaceName Space name
     * @param user User that joined, with id field
     */
    protected onMemoryReady?(spaceName: string, user: SpaceUser & { id: number }): void;

    /**
     * Update behavior (called every frame/tick)
     * @param deltaTime Time since last update in milliseconds
     */
    abstract update(deltaTime: number): void;

    /**
     * Called when a player approaches the bot
     * @param playerId Player's user ID
     * @param distance Distance to player
     */
    onPlayerApproached(playerId: number, distance: number): void {
        // Default: do nothing
    }

    /**
     * Called when a player moves
     * @param playerId Player's user ID
     * @param position New position
     */
    onPlayerMoved(playerId: number, position: PositionInterface): void {
        if (!this.bot) return;
        
        // Ignore other bots - only react to real players
        if (this.bot.isOtherBot(playerId)) {
            return;
        }
        
        // If summoned, let the bot go back once the person it came for has left or walked far away
        if (this.isSummoned && this.endSummonIfPersonAway()) {
            return;
        }
        
        const behaviorType = (this.config as any).type;
        const respondToPlayers = (this.config as any).respondToPlayers;
        
        // For patrol bots with respondToPlayers=false, don't track players (ghost mode)
        if (behaviorType === 'patrol' && respondToPlayers === false) {
            return; // Skip all player tracking for ghost mode
        }
        
        const botPos = this.bot.getState().getPosition();
        const dx = position.x - botPos.x;
        const dy = position.y - botPos.y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        
        const wasNearby = this.nearbyPlayers.has(playerId);
        
        // Use enter radius - 100px for patrol bots (respondToPlayers), 80px for others
        // This matches the original behavior where patrol bots detected players at 100px
        const enterRadius = (behaviorType === 'patrol' && respondToPlayers !== false) ? 100 : 80;
        const leaveRadius = this.DISENGAGE_RADIUS;
        
        // If already engaged with this player, use a much larger leave radius
        // This prevents disengagement due to bot movement before stopping
        const effectiveLeaveRadius = wasNearby && this.isEngaged ? leaveRadius * 2 : leaveRadius;
        
        if (!wasNearby && distance <= enterRadius) {
            // Player entered proximity
            this.nearbyPlayers.set(playerId, position);
            console.log(`[Behavior] Player ${playerId} entered proximity (${Math.round(distance)}px) - engaging`);
            this.updateProximityEngagement();
        } else if (wasNearby && distance > effectiveLeaveRadius) {
            // Player left proximity
            this.nearbyPlayers.delete(playerId);
            console.log(`[Behavior] Player ${playerId} left proximity (${Math.round(distance)}px)`);
            this.updateProximityEngagement();
        } else if (wasNearby) {
            // Player still nearby, update position for facing
            this.nearbyPlayers.set(playerId, position);
            this.updateProximityEngagement();
        }

        this.lookAtPassersBy();
        // Log current state for debugging
        if (this.nearbyPlayers.size > 0 || this.isEngaged) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[Behavior] State: nearbyPlayers=${this.nearbyPlayers.size}, isEngaged=${this.isEngaged}`);
            }
        }
    }
    
    /**
     * Called when a player leaves the room. They send no last move, so forget them here: otherwise the bot
     * stays engaged with nobody, never turns back, and a route bot never walks on.
     */
    onPlayerLeft(playerId: number): void {
        if (this.lookingAtPlayerId === playerId) {
            this.lookingAtPlayerId = null;
        }
        if (this.nearbyPlayers.delete(playerId)) {
            this.updateProximityEngagement();
        }
        // They send no last move, so a summon to the person who just left would otherwise never end
        if (this.isSummoned) {
            this.endSummonIfPersonAway();
        }
    }

    /**
     * Called every frame to update engagement state (for continuous facing updates)
     * This ensures bots face players even when players stop moving
     */
    updateEngagement(): void {
        if (this.isEngaged && this.nearbyPlayers.size > 0) {
            // Update engagement to refresh facing direction
            this.updateProximityEngagement();
        }
    }
    
    /**
     * Turn to look at the closest person within LOOK_RADIUS, and keep looking at them until they are past
     * LOOK_AWAY_RADIUS. Only while the bot stands still (no path, no step in the last half second) and isn't
     * already facing someone it is engaged with, since facing someone stops the bot. Once nobody is in sight
     * it turns back the way it faced before (or to its configured facing). Runs on every player move and every tick, so it also turns back
     * when the person it looked at leaves the room.
     */
    lookAtPassersBy(): void {
        if (!this.bot) return;
        const config = this.config as any;
        // Ghost route bots don't notice people
        if (config.type === 'patrol' && config.respondToPlayers === false) return;
        const state = this.bot.getState();
        // The moving flag stays set after a path ends, so ask when the bot last took a step instead
        const walking = this.bot.getIsFollowingPath() || Date.now() - (state.getLastMovedAt?.() ?? 0) < 500;
        // A bot that walks (on) faces the way it walks, so there is nothing to turn back to. Ask the moving
        // flag here, not the last step: a bot that just stopped to face someone has cleared it, and keeps
        // the way it was walking as the way to turn back to.
        if (this.bot.getIsFollowingPath() || state.isMoving() || this.isSummoned || this.isLeading || this.isReturning) {
            this.restDirection = null;
        }
        if (this.isEngaged || this.isSummoned || this.isLeading || this.isReturning) {
            this.lookingAtPlayerId = null;
            this.nobodyInSightSince = 0;
            return;
        }
        if (walking) return;

        const botPos = state.getPosition();
        const distanceTo = (p: PositionInterface) => Math.hypot(p.x - botPos.x, p.y - botPos.y);

        let target: PositionInterface | null = null;
        if (this.lookingAtPlayerId !== null) {
            const current = this.bot.getPlayerInfo(this.lookingAtPlayerId);
            if (current && distanceTo(current.position) <= this.LOOK_AWAY_RADIUS) {
                target = current.position;
            } else {
                this.lookingAtPlayerId = null;
            }
        }
        if (!target) {
            let closest = Infinity;
            for (const player of this.bot.getNearbyPlayers(this.LOOK_RADIUS)) {
                const d = distanceTo(player.position);
                if (d < closest) {
                    closest = d;
                    target = player.position;
                    this.lookingAtPlayerId = player.userId;
                }
            }
        }
        if (target) {
            this.nobodyInSightSince = 0;
            this.facePosition(target);
        } else {
            this.turnBack();
        }
    }

    /**
     * Keep watching whoever the previous behavior watched when a settings save rebuilds it. The new one only
     * notices people within LOOK_RADIUS, so it would turn away from someone 4-5 tiles off. Keeps the way to
     * turn back to as well.
     */
    carryLookFrom(previous: BaseBehavior): void {
        this.lookingAtPlayerId = previous.lookingAtPlayerId;
        this.restDirection = previous.restDirection;
    }

    /**
     * Who is around, as the game told this bot. A rebuilt behavior is not told about people already there, so without
     * this a signed-in person already chatting would be asked about as a stranger (and could be refused).
     */
    carryPeopleFrom(previous: BaseBehavior): void {
        for (const [userId, uuid] of previous.userIdToUuid) this.userIdToUuid.set(userId, uuid);
        for (const [userId, isLogged] of previous.userIdToIsLogged) this.userIdToIsLogged.set(userId, isLogged);
    }

    /**
     * The direction a bot that stays put faces when nobody is around: its saved facing, else down (what the editor
     * shows). Null for a bot that wanders or walks a route: it faces the way it walks.
     */
    getConfiguredFacing(): PositionMessage_Direction | null {
        const config = this.config as Record<string, unknown>;
        if (resolveBehaviorModel(config.type as string | undefined, config).moves !== 'stay') return null;
        return FACING_DIRECTION[facingOf(config) ?? 'down'];
    }

    /**
     * Face the way the bot rests, a moment after the last person went: its configured facing if it has one,
     * else the way it faced before it turned to someone.
     */
    private turnBack(): void {
        const direction = this.getConfiguredFacing() ?? this.restDirection;
        if (!this.bot || direction === null) return;
        const now = Date.now();
        if (this.nobodyInSightSince === 0) {
            this.nobodyInSightSince = now;
            return;
        }
        if (now - this.nobodyInSightSince < this.TURN_BACK_DELAY) return;
        this.restDirection = null;
        this.nobodyInSightSince = 0;
        const state = this.bot.getState();
        if (state.getDirection() !== direction) {
            state.setDirection(direction);
            state.setMoving(false);
            this.bot.stopAndUpdate();
        }
    }

    /**
     * Called when bot position updates - track bot movement to distinguish from player movement
     */
    onBotPositionUpdated(): void {
        if (!this.bot) return;
        const botPos = this.bot.getState().getPosition();
        this.previousBotPosition = { x: botPos.x, y: botPos.y };
    }
    
    /**
     * Update engagement state based on nearby players
     */
    protected updateProximityEngagement(): void {
        if (!this.bot) return;
        
        const wasEngaged = this.isEngaged;
        // Check both proximity-based and space-based engagement
        this.isEngaged = this.nearbyPlayers.size > 0 || this.engagedWithUsers.size > 0;
        
        // For patrol bots with respondToPlayers enabled, stop when players are nearby
        const behaviorType = (this.config as any).type;
        const respondToPlayers = (this.config as any).respondToPlayers;
        const shouldStopForPlayers = behaviorType === 'patrol' && respondToPlayers !== false;
        
        if (this.isEngaged) {
            // Find closest player (check both nearbyPlayers and engagedWithUsers)
            let closestDistance = Infinity;
            let closestId: number | null = null;
            let closestPos: PositionInterface | null = null;
            const botPos = this.bot.getState().getPosition();
            
            // Check nearby players first (proximity-based)
            for (const [playerId, playerPos] of this.nearbyPlayers) {
                const dx = playerPos.x - botPos.x;
                const dy = playerPos.y - botPos.y;
                const dist = Math.sqrt(dx * dx + dy * dy);
                
                if (dist < closestDistance) {
                    closestDistance = dist;
                    closestId = playerId;
                    closestPos = playerPos;
                }
            }
            
            // Also check engaged users (space-based) if no nearby player found
            if (!closestPos) {
                for (const [userId, userData] of this.engagedWithUsers) {
                    if (userData.position) {
                        const dx = userData.position.x - botPos.x;
                        const dy = userData.position.y - botPos.y;
                        const dist = Math.sqrt(dx * dx + dy * dy);
                        
                        if (dist < closestDistance) {
                            closestDistance = dist;
                            closestId = userId;
                            closestPos = userData.position;
                        }
                    }
                }
            }
            
            // Face the closest player
            if (closestPos) {
                if (closestId !== this.closestPlayerId) {
                    // Different player or first time
                    this.closestPlayerId = closestId;
                    
                    // For patrol bots with respondToPlayers, stop and face
                    // BUT: Don't stop if bot is summoned AND still moving (needs to reach player first)
                    // If summoned but not moving, bot has reached target - allow stopping
                    const isSummonedAndMoving = this.isSummoned && this.bot.getState().isMoving();
                    if (shouldStopForPlayers && !isSummonedAndMoving) {
                        if (this.bot.getIsFollowingPath()) {
                            this.bot.cancelPathfinding();
                        }
                        this.bot.stop();
                    }
                    
                    // Face the player
                    // If summoned but not moving, bot has reached target - allow facing
                    // If not summoned, always face
                    if (!isSummonedAndMoving) {
                        this.facePosition(closestPos);
                    }
                    if (!wasEngaged) {
                        console.log(`[Behavior] Engaged with player ${closestId} - ${isSummonedAndMoving ? 'summoned, continuing' : 'stopped and facing'}`);
                    } else {
                        console.log(`[Behavior] Facing player ${closestId}`);
                    }
                } else {
                    // Same player, but they might have moved - update facing
                    // For patrol bots, ensure we're still stopped (unless summoned/leading and moving)
                    const isSummonedAndMoving = this.isSummoned && this.bot.getState().isMoving();
                    const isLeadingAndMoving = this.isLeading && this.bot.getState().isMoving();
                    // Don't stop if bot is leading or summoned and moving
                    if (shouldStopForPlayers && !isSummonedAndMoving && !isLeadingAndMoving && this.bot.getState().isMoving()) {
                        if (this.bot.getIsFollowingPath()) {
                            this.bot.cancelPathfinding();
                        }
                        this.bot.stop();
                    }
                    // Face the player (always face, unless summoned/leading and still moving)
                    if (!isSummonedAndMoving && !isLeadingAndMoving) {
                        this.facePosition(closestPos);
                    }
                }
            }
        } else {
            // No longer engaged
            const previousClosestPlayerId = this.closestPlayerId;
            this.closestPlayerId = null;
            
            if (wasEngaged) {
                console.log(`[Behavior] No longer engaged - all players left proximity/space`);
                
                // End conversation in storage if player left (with a small delay to ensure all messages are stored)
                if (previousClosestPlayerId && this.conversationStorage && this.bot) {
                    const botId = this.bot.getBotId();
                    // Delay to ensure any pending messages are stored
                    setTimeout(() => {
                        const userUuid = this.userIdToUuid.get(previousClosestPlayerId);
                        if (userUuid && this.conversationStorage) {
                            this.conversationStorage.endConversation(botId, userUuid, 'timeout').catch(error => {
                                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                                    console.error(`[Behavior] Error ending conversation:`, error);
                                }
                            });
                        } else if (!userUuid) {
                            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                                console.warn(`[Behavior] Cannot end conversation: UUID not found for user ${previousClosestPlayerId}`);
                            }
                        }
                        
                        // Clear repetition tracking for this conversation
                        if (this.responseProcessor && previousClosestPlayerId) {
                            (this.responseProcessor as any).clearRecentResponses(botId, previousClosestPlayerId);
                        }
                    }, 2000); // 2 second delay to capture any final messages
                }
            }
        }
    }

    /**
     * Called when bot joins a group (conversation bubble)
     * @param groupId Group ID
     * @param userIds User IDs in the group
     */
    onGroupJoined(groupId: number, userIds: number[]): void {
        // Default: do nothing
    }

    /**
     * Called when bot joins a space (for chat/audio)
     * @param spaceName Space name
     */
    onSpaceJoined(spaceName: string): void {
        // If leading and space name not set yet, set it now (space was just created)
        if (this.isLeading && !this.leadingSpaceName) {
            this.leadingSpaceName = spaceName;
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[Behavior] Leading space name set to: ${spaceName}`);
            }
        }
    }

    /**
     * Called when bot leaves a space
     * @param spaceName Space name
     */
    onSpaceLeft(spaceName: string): void {
        // Clear justCompletedLeading flag if we left the space before greeting was sent
        // BUT: Don't clear it if we're still leading (we intentionally left to join target's space)
        if (!this.isLeading) {
            this.justCompletedLeading = null;
            this.leadingGreetedPlayers.clear();
        }
        
        // If we just finished leading (not currently leading but have leadingStartPosition), check if follower left
        if (!this.isLeading && this.leadingStartPosition) {
            // If we're sending goodbye, don't return yet - wait for message to complete
            if (this.isSendingGoodbye) {
                return;
            }
            // Check if any followers are still nearby
            const followersStillNearby = this.checkFollowerStillNearby();
            if (!followersStillNearby) {
                // All followers left, return to where we started leading
                this.returnAfterLeading();
                return;
            }
            // If followers still nearby, don't return yet - wait for them to leave
            return;
        }
        
        // If we're leading, don't return to assigned space - we're moving to a target
        if (this.isLeading) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[Behavior] Left space ${spaceName} while leading - not returning to assigned space`);
            }
            return;
        }
        
        // If we're sending goodbye message, don't return to assigned space yet
        if (this.isSendingGoodbye) {
            return;
        }
        
        // If summoned and player left, return to original position
        if (this.isSummoned && this.summonedPlayerUuid) {
            // Check if the summoned player is still nearby
            const playerStillNearby = this.checkSummonedPlayerStillNearby();
            if (!playerStillNearby) {
                this.endSummon();
            }
        } else {
            // Default: return to assigned space if configured
            this.returnToAssignedSpace();
        }
    }

    /**
     * Start summon - bot is being summoned to a player
     * @param playerUuid Player UUID being summoned to
     * @param targetPosition Target position to move to
     */
    startSummon(playerUuid: string, targetPosition: PositionInterface): void {
        if (!this.bot) return;

        // Always sync isEngaged with actual engagedWithUsers size FIRST to avoid stale state
        const actualEngagedCount = this.engagedWithUsers.size;
        this.isEngaged = actualEngagedCount > 0;

        // If bot was returning (from summon or leading), cancel the return and start new summon
        // Allow summoning even if engaged when returning (returning is a transitional state)
        if (this.isReturning) {
            console.log(`[Behavior] Bot was returning, canceling return and starting new summon`);
            this.isReturning = false;
            // If returning from leading, clear leadingStartPosition (summon will use originalPosition)
            if (this.leadingStartPosition) {
                this.leadingStartPosition = null;
            }
            // Cancel any ongoing return pathfinding
            if (this.bot.getIsFollowingPath()) {
                this.bot.cancelPathfinding();
            }
            // Clear engagement state when returning (bot is transitioning)
            this.engagedWithUsers.clear();
            this.isEngaged = false;
        } else {
            // Check if bot is engaged with someone else - don't allow summon if busy (unless returning)
            // Only check the actual size, not the stale isEngaged flag
            if (actualEngagedCount > 0) {
                console.log(`[Behavior] Bot cannot be summoned - currently engaged with ${actualEngagedCount} user(s)`);
                // Only the player asking? Then the bot is already with them.
                const summonerId = this.getUserIdForUuid(playerUuid);
                throw new BotBusyError(
                    summonerId !== undefined && actualEngagedCount === 1 && this.engagedWithUsers.has(summonerId)
                );
            }
            // If we get here, bot is not engaged - ensure isEngaged is false
            this.isEngaged = false;
        }
        
        this.isSummoned = true;
        this.summonedPlayerUuid = playerUuid;
        this.summonStartedAt = Date.now();
        this.summonerJoinedBubble = false;
        
        // Only store original position on FIRST summon (don't overwrite on subsequent summons)
        // This ensures bot always returns to its spawn/assigned position, not the last summon position
        if (!this.originalPosition) {
            // Use spawn position if available, otherwise use current position
            if (this.spawnPosition) {
                this.originalPosition = { x: this.spawnPosition.x, y: this.spawnPosition.y };
            } else {
                const botPos = this.bot.getState().getPosition();
                this.originalPosition = { x: botPos.x, y: botPos.y };
            }
        }

        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[Behavior] Bot summoned to player ${playerUuid} at (${targetPosition.x}, ${targetPosition.y}), will return to: (${this.originalPosition?.x}, ${this.originalPosition?.y})`);
        }
    }

    /**
     * Where the person this bot was summoned to stands now, found by who they are. Null once they are not in the
     * room. It must never be "whoever is close": another person, or another bot, standing near this one would then
     * stand in for the summoner and the bot would never be released.
     */
    protected getSummonedPlayerPosition(): PositionInterface | null {
        if (!this.bot || !this.summonedPlayerUuid) return null;
        return this.bot.getPlayerPositionByUuid(this.summonedPlayerUuid) ?? null;
    }

    /** Still setting off, or walking, towards the person it was called to. */
    protected isSummonOnItsWay(): boolean {
        return !!this.bot && (this.bot.getIsFollowingPath() || Date.now() - this.summonStartedAt < this.SUMMON_SETTING_OFF_GRACE_MS);
    }

    /**
     * Whether a person other than the summoner is in a conversation with the bot. Neither the summoner themselves
     * nor another bot sharing the bubble keeps a summon going.
     */
    protected isTalkingWithSomeoneElse(): boolean {
        const summonerId = this.summonedPlayerUuid ? this.getUserIdForUuid(this.summonedPlayerUuid) : undefined;
        return [...this.engagedWithUsers.keys()].some((userId) => userId !== summonerId && !this.bot?.isOtherBot(userId));
    }

    /**
     * Let the bot go back to where it was when the person it came for has left the room or walked far away, unless
     * it is still on its way to them or is in a conversation with someone else. Checked on every move, when somebody
     * leaves and on every tick, so it does not hang on one more step from the person.
     * @returns true when the summon was ended
     */
    protected endSummonIfPersonAway(): boolean {
        if (!this.bot || !this.isSummoned) return false;

        const playerPos = this.getSummonedPlayerPosition();
        if (!playerPos) {
            console.log(`[Behavior] Summoned player not found, ending summon and returning`);
            this.endSummon();
            return true;
        }

        if (this.isSummonOnItsWay()) {
            return false;
        }

        const botPos = this.bot.getState().getPosition();
        const distance = Math.hypot(playerPos.x - botPos.x, playerPos.y - botPos.y);
        if (distance <= this.SUMMON_RELEASE_RADIUS) {
            return false;
        }

        if (this.isTalkingWithSomeoneElse()) {
            return false;
        }

        console.log(`[Behavior] Summoned player moved far away (${Math.round(distance)}px), ending summon and returning`);
        this.endSummon();
        return true;
    }

    /**
     * Check if summoned player is still nearby
     * Returns true if player is still in proximity, false if they left
     */
    protected checkSummonedPlayerStillNearby(): boolean {
        if (!this.bot || !this.summonedPlayerUuid) return false;

        // Called when the bot's bubble is gone. If the person had stood in it with the bot, they stepped out of it.
        // This is the rule on purpose: it goes by who is in the bubble, never by how close the person stands. A person
        // right beside the bot who is no longer in its bubble has still left it, so no distance check may soften this.
        if (this.summonerJoinedBubble) return false;

        // The bubble it passed through on the way to a person far off is not a person leaving
        if (this.isSummonOnItsWay()) return true;

        // Check if we can find the player position
        const playerPos = this.getSummonedPlayerPosition();
        if (!playerPos) {
            return false; // Player not found, they likely left
        }

        // Check if player is still within reasonable range (200px)
        const botPos = this.bot.getState().getPosition();
        const dx = playerPos.x - botPos.x;
        const dy = playerPos.y - botPos.y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        
        return distance < this.SUMMON_RELEASE_RADIUS; // Player is still nearby
    }

    /**
     * Check if follower is still nearby
     * Returns true if any follower is still in proximity, false if they all left
     */
    protected checkFollowerStillNearby(): boolean {
        if (!this.bot) return false;

        const allPeople = this.bot.getAllPeople();
        const botPos = this.bot.getState().getPosition();
        
        // Find nearby non-bot people (followers)
        const nearbyPeople = allPeople.filter(p => {
            if (BotClient.isBot(p.userId)) return false;
            const dx = p.position.x - botPos.x;
            const dy = p.position.y - botPos.y;
            return Math.sqrt(dx * dx + dy * dy) < 200;
        });
        
        return nearbyPeople.length > 0;
    }

    /**
     * Return to position where leading started (similar to endSummon)
     */
    protected returnAfterLeading(): void {
        if (!this.bot || !this.leadingStartPosition) return;

        console.log(`[Behavior] Follower left after leading, returning to start position: (${this.leadingStartPosition.x}, ${this.leadingStartPosition.y})`);

        // Store return position but DON'T clear leadingStartPosition yet (similar to endSummon)
        // We need it to check when we've reached it, and to preserve it if interrupted
        const startPos = this.leadingStartPosition;
        this.leadingPersonUuid = null;
        this.leadingSpaceName = null; // Clear space name after return
        // Set returning flag so bot moves at 3x speed (matching summon/leading speed)
        this.isReturning = true;

        // Return to start position if we have one
        const botPos = this.bot.getState().getPosition();
        const dx = startPos.x - botPos.x;
        const dy = startPos.y - botPos.y;
        const distance = Math.sqrt(dx * dx + dy * dy);

        // If not at start position, move back using pathfinding
        if (distance > 50) {
            console.log(`[Behavior] Bot at (${Math.round(botPos.x)}, ${Math.round(botPos.y)}), returning to (${Math.round(startPos.x)}, ${Math.round(startPos.y)}), distance: ${Math.round(distance)}px`);
            
            // Reset path end time so we can immediately start return path
            (this.bot as any).lastPathEndTime = 0;
            
            // Use pathfinding to return (will use 3x speed because isReturning is true)
            // Match endSummon behavior exactly - clear leadingStartPosition only when return completes
            this.bot.moveToWithPathfinding(startPos.x, startPos.y).then((success) => {
                if (success) {
                    console.log(`[Behavior] ✅ Return after leading pathfinding started to start position (3x speed)`);
                } else {
                    console.error(`[Behavior] ❌ Return after leading pathfinding failed, retrying pathfinding`);
                    // Don't clear isReturning or leadingStartPosition — retry on next attempt.
                    // Clear path end cooldown so retry isn't blocked.
                    (this.bot as any).lastPathEndTime = 0;
                    // Try pathfinding again with a small random delay. Check if pathfinding is available first.
                    setTimeout(() => {
                        if (this.isReturning && this.leadingStartPosition && this.bot) {
                            if ((this.bot as any).hasPathfinding?.()) {
                                this.bot.moveToWithPathfinding(startPos.x, startPos.y).then((success) => {
                                    if (!success) {
                                        console.error(`[Behavior] ❌ Return after leading retry pathfinding also failed, giving up`);
                                        this.isReturning = false;
                                        this.leadingStartPosition = null;
                                    }
                                }).catch(() => {
                                    console.error(`[Behavior] ❌ Return after leading retry rejected, giving up`);
                                    this.isReturning = false;
                                    this.leadingStartPosition = null;
                                });
                            } else {
                                // No pathfinding available after retry, give up
                                console.error(`[Behavior] ❌ Pathfinding still not available after retry, giving up`);
                                this.isReturning = false;
                                this.leadingStartPosition = null;
                            }
                        }
                    }, 500);
                }
            }).catch((error) => {
                console.error(`[Behavior] Error returning after leading:`, error);
                this.isReturning = false;
                this.leadingStartPosition = null; // Clear only on error
            });
        } else {
            console.log(`[Behavior] Bot already at start position, no need to move`);
            this.isReturning = false;
            this.leadingStartPosition = null; // Clear when already at destination
        }
    }

    /**
     * Start leading - bot is leading people to a destination
     * @param personUuid Person UUID (or 'group' for group leading)
     * @param target Target destination (person or area)
     */
    startLeading(personUuid: string, target: { type: 'person' | 'area'; name: string; position: PositionInterface }): void {
        if (!this.bot) return;

        // If bot was returning, cancel the return and start leading
        if (this.isReturning) {
            console.log(`[Behavior] Bot was returning, canceling return and starting to lead`);
            this.isReturning = false;
            // Cancel any ongoing return pathfinding
            if (this.bot.getIsFollowingPath()) {
                this.bot.cancelPathfinding();
            }
        }

        // If bot was summoned, cancel summon and start leading
        if (this.isSummoned) {
            console.log(`[Behavior] Bot was summoned, canceling summon and starting to lead`);
            this.isSummoned = false;
            this.summonedPlayerUuid = null;
            // Cancel any ongoing summon pathfinding
            if (this.bot.getIsFollowingPath()) {
                this.bot.cancelPathfinding();
            }
        }
        
        this.isLeading = true;
        this.tripCount++;
        this.arrivalClaimed = false;
        this.leadingPersonUuid = personUuid;
        this.leadingTarget = target;
        
        // Store start position for return (only on first lead, similar to summon)
        // If bot is returning from a previous lead, preserve the original start position
        // This ensures bot always returns to spawn/assigned position, not the interrupted position
        if (!this.leadingStartPosition) {
            // Use spawn position if available (like summon does), otherwise use current position
            if (this.spawnPosition) {
                this.leadingStartPosition = { x: this.spawnPosition.x, y: this.spawnPosition.y };
            } else {
                const botPos = this.bot.getState().getPosition();
                this.leadingStartPosition = { x: botPos.x, y: botPos.y };
            }
        }
        // If leadingStartPosition already exists (from previous lead), keep it - don't overwrite
        
        // Store the current space name (the space we're in during follow)
        // If not in a space yet, we'll set it when the space is created (when follower joins)
        const currentSpaces = this.bot.getCurrentSpaces();
        if (currentSpaces.length > 0) {
            this.leadingSpaceName = currentSpaces[0];
        } else {
            // Not in a space yet - will be set when space is created
            // This happens when the bot sends follow request and the person follows
            this.leadingSpaceName = null;
        }

        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[Behavior] Bot started leading to ${target.type} "${target.name}" at (${target.position.x}, ${target.position.y})`);
        }
    }

    /**
     * End leading - bot stops leading and can return to original position
     * @param targetPersonId Optional: ID of the person we led to (for special greeting)
     * @param followerUuid Optional: UUID of the person who was following (for special greeting)
     */
    /**
     * True the first time it is asked on a trip, false after. The Brick's update runs every tick and the arrival message is a slow model
     * reply, so without this each tick at the target started another goodbye (20 to 50 in a minute in Khalid's chats).
     */
    protected finishTrip(trip: number): void {
        if (trip !== this.tripCount) return;
        this.endLeading();
        this.returnAfterLeading();
    }

    protected claimArrival(): boolean {
        if (this.arrivalClaimed) return false;
        this.arrivalClaimed = true;
        return true;
    }

    endLeading(targetPersonId?: number, followerUuid?: string): void {
        if (!this.bot) return;

        // Send follow abort before clearing leading state
        if (this.bot && typeof (this.bot as any).sendFollowAbort === 'function') {
            (this.bot as any).sendFollowAbort();
        }

        // Store info about who we just led and to whom (for special greeting when bubble forms)
        if (targetPersonId !== undefined && followerUuid !== undefined) {
            this.justCompletedLeading = { targetPersonId, followerUuid };
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[Behavior] Bot completed leading - will send special greeting to person ${targetPersonId}`);
            }
        }

        this.isLeading = false;
        this.leadingPersonUuid = null;
        this.leadingTarget = null;
        // Don't clear leadingStartPosition or leadingSpaceName - keep them for potential return and message

        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[Behavior] Bot stopped leading`);
        }
    }

    /**
     * End summon - return bot to original position
     */
    endSummon(): void {
        if (!this.bot || !this.isSummoned) return;

        console.log(`[Behavior] Ending summon, returning to original position: (${this.originalPosition?.x}, ${this.originalPosition?.y})`);

        // Clear summon state but keep track of return position
        const originalPos = this.originalPosition;
        this.isSummoned = false;
        this.summonedPlayerUuid = null;
        this.summonerJoinedBubble = false;
        // Don't clear originalPosition yet - we need it to check when we've reached it
        // Set returning flag so bot moves at 3x speed (matching summon speed)
        this.isReturning = true;

        // Return to original position if we have one
        if (originalPos) {
            const botPos = this.bot.getState().getPosition();
            const dx = originalPos.x - botPos.x;
            const dy = originalPos.y - botPos.y;
            const distance = Math.sqrt(dx * dx + dy * dy);

            // If not at original position, move back using pathfinding
            if (distance > 50) {
                console.log(`[Behavior] Bot at (${Math.round(botPos.x)}, ${Math.round(botPos.y)}), returning to (${Math.round(originalPos.x)}, ${Math.round(originalPos.y)}), distance: ${Math.round(distance)}px`);
                
                // Reset path end time so we can immediately start return path
                (this.bot as any).lastPathEndTime = 0;
                
                // Use pathfinding to return (will use 3x speed because isReturning is true)
                this.bot.moveToWithPathfinding(originalPos.x, originalPos.y).then((success) => {
                    if (success) {
                        console.log(`[Behavior] ✅ Return pathfinding started to original position (3x speed)`);
                    } else {
                        console.error(`[Behavior] ❌ Return pathfinding failed, retrying pathfinding`);
                        // Don't clear isReturning or originalPosition — retry on next attempt.
                        // Clear path end cooldown so retry isn't blocked.
                        (this.bot as any).lastPathEndTime = 0;
                        // Try pathfinding again with a small random delay. Check if pathfinding is available first.
                        setTimeout(() => {
                            if (this.isReturning && this.originalPosition && this.bot) {
                                if ((this.bot as any).hasPathfinding?.()) {
                                    this.bot.moveToWithPathfinding(originalPos.x, originalPos.y).then((success) => {
                                        if (!success) {
                                            console.error(`[Behavior] ❌ Return pathfinding retry also failed, giving up`);
                                            this.isReturning = false;
                                            this.originalPosition = null;
                                        }
                                    }).catch(() => {
                                        console.error(`[Behavior] ❌ Return pathfinding retry rejected, giving up`);
                                        this.isReturning = false;
                                        this.originalPosition = null;
                                    });
                                } else {
                                    console.error(`[Behavior] ❌ Pathfinding still not available after retry, giving up`);
                                    this.isReturning = false;
                                    this.originalPosition = null;
                                }
                            }
                        }, 500);
                    }
                }).catch((error) => {
                    console.error(`[Behavior] Error returning to original position:`, error);
                    this.isReturning = false;
                    this.originalPosition = null;
                });
            } else {
                console.log(`[Behavior] Bot already at original position, no need to move`);
                this.isReturning = false;
                this.originalPosition = null;
            }
        } else {
            console.log(`[Behavior] No original position stored, bot will stay at current position`);
            this.isReturning = false;
        }
    }

    /**
     * Determine if the bot should join a proximity/bubble space
     * Override in subclasses to control chat participation
     * @param spaceName Space name
     * @returns true if bot should join, false to decline
     */
    shouldJoinProximitySpace(_spaceName: string): boolean {
        // Default: accept all proximity spaces (players can talk to bots)
        return true;
    }

    /**
     * Return bot to its assigned space/area
     * Uses pathfinding to walk back (not teleport)
     */
    protected returnToAssignedSpace(): void {
        if (!this.bot || !this.config.assignedSpace) return;

        const assignedSpace = this.config.assignedSpace;
        const botPos = this.bot.getState().getPosition();
        
        // Prefer spawn position if available, otherwise use center of assigned space
        let targetX: number;
        let targetY: number;
        
        if (this.spawnPosition) {
            // Return to spawn position (actual spawn point)
            targetX = this.spawnPosition.x;
            targetY = this.spawnPosition.y;
        } else {
            // Fallback to center of assigned space
            targetX = assignedSpace.center.x;
            targetY = assignedSpace.center.y;
        }
        
        const dx = targetX - botPos.x;
        const dy = targetY - botPos.y;
        const distance = Math.sqrt(dx * dx + dy * dy);

        // If outside assigned space or not at spawn, return to it using pathfinding
        const distanceToCenter = Math.sqrt(
            Math.pow(assignedSpace.center.x - botPos.x, 2) + 
            Math.pow(assignedSpace.center.y - botPos.y, 2)
        );
        
        if (distanceToCenter > assignedSpace.radius || distance > 50) {
            
            // Use pathfinding to return (walk back, don't teleport)
            if (this.bot.hasPathfinding() && !this.bot.getIsFollowingPath()) {
                // Reset path end time to allow immediate pathfinding
                (this.bot as any).lastPathEndTime = 0;
                
                this.bot.moveToWithPathfinding(targetX, targetY).then((success) => {
                    if (success) {
                        console.log(`[Behavior] ✅ Return to assigned space pathfinding started`);
                    } else {
                        console.warn(`[Behavior] ⚠️ Return to assigned space pathfinding failed, using direct movement`);
                        // Fallback to direct movement if pathfinding fails
                        let direction = PositionMessage_Direction.DOWN;
                        if (Math.abs(dx) > Math.abs(dy)) {
                            direction = dx > 0 ? PositionMessage_Direction.RIGHT : PositionMessage_Direction.LEFT;
                        } else {
                            direction = dy > 0 ? PositionMessage_Direction.DOWN : PositionMessage_Direction.UP;
                        }
                        this.bot.moveTo(targetX, targetY, direction);
                    }
                }).catch((error) => {
                    console.error(`[Behavior] Error returning to assigned space:`, error);
                });
            } else {
                // Pathfinding not available or already following path - use direct movement as fallback
                let direction = PositionMessage_Direction.DOWN;
                if (Math.abs(dx) > Math.abs(dy)) {
                    direction = dx > 0 ? PositionMessage_Direction.RIGHT : PositionMessage_Direction.LEFT;
                } else {
                    direction = dy > 0 ? PositionMessage_Direction.DOWN : PositionMessage_Direction.UP;
                }
                this.bot.moveTo(targetX, targetY, direction);
            }
        }
    }

    /**
     * Check if bot is within assigned space
     */
    protected isWithinAssignedSpace(): boolean {
        if (!this.bot || !this.config.assignedSpace) return true; // No restriction

        const assignedSpace = this.config.assignedSpace;
        const botPos = this.bot.getState().getPosition();
        const dx = assignedSpace.center.x - botPos.x;
        const dy = assignedSpace.center.y - botPos.y;
        const distance = Math.sqrt(dx * dx + dy * dy);

        return distance <= assignedSpace.radius;
    }

    /**
     * Retry any pending media that was queued when the user previously left the space.
     * Re-uploads (CDN copies are fast) and re-sends. On success, injects an
     * autoDeliveredMedia fact so the greeting AI knows not to re-announce it.
     */
    protected async retryPendingMedia(spaceName: string, user: SpaceUser & { id: number }): Promise<void> {
        const botId = this.bot?.getBotId();
        const botClient = this.bot;
        if (!botId || !botClient || !this.conversationMemory) return;

        const memory = this.conversationMemory?.getMemory(botId, user.id) ?? null;
        if (process.env.ENABLE_BOT_DEBUG === 'true') {
            const pm = memory?.pendingMedia ?? [];
            console.log(`[PM-TRACE] retryPendingMedia entry: pendingMediaLen=${pm.length} urls=[${pm.map(p => p.url.substring(0, 60)).join(', ')}]`);
        }
        if (!memory?.pendingMedia?.length) return;

        const now = Date.now();
        const MIN_RETRY_INTERVAL_MS = 10_000; // Must match AIService.ts

        for (const pending of memory.pendingMedia) {
            if (pending.retryCount >= 3) {
                if (process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.log(`[Behavior] Dropping pending media after ${pending.retryCount} retries: ${pending.url.substring(0, 60)}`);
                }
                continue;
            }
            if (pending.lastRetryAt && (now - pending.lastRetryAt) < MIN_RETRY_INTERVAL_MS) {
                continue;
            }
            if (process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[Behavior] Queued pending ${pending.mediaType} for conversation-turn delivery to user ${user.id}`);
            }
        }
        // Remove exhausted items (retryCount >= 3) so they don't accumulate
        // indefinitely, generating log spam on every re-join and consuming
        // limited slots in the pendingMedia array.
        memory.pendingMedia = memory.pendingMedia.filter(p => p.retryCount < 3);
        // Keep ready items in pendingMedia — flushPendingMedia will send them
        // during the conversation turn (after "New discussion with..." appears).

        // Note: autoDeliveredMedia fact removed — getConversationContext now
        // reads pendingMedia directly, so the AI always knows about pending
        // items without needing a fact to be set beforehand.

        // Sync the snapshot so pendingMedia changes survive setUserUuid restoration
        // on the next re-entry. Without this, the stale snapshot (captured before
        // tool results queued items to pendingMedia) would overwrite the in-memory
        // state with empty pendingMedia.
        if (typeof (this.conversationMemory as any)?.syncSnapshot === 'function') {
            (this.conversationMemory as any).syncSnapshot(botId, user.id, memory);
            if (process.env.ENABLE_BOT_DEBUG === 'true') {
                const pm = memory.pendingMedia ?? [];
                console.log(`[PM-TRACE] syncSnapshot called: pendingMediaLen=${pm.length} urls=[${pm.map(p => p.url.substring(0, 60)).join(', ')}]`);
            }
        }
    }

    /**
     * Called when a user joins the space
     * @param spaceName Space name
     * @param user User that joined
     */
    async onSpaceUserJoined(spaceName: string, user: SpaceUser & { id: number }): Promise<void> {
        // Skip if it's the bot itself
        if (user.id === this.bot?.getUserId()) {
            return;
        }

        // Track UUID for conversation storage (REQUIRED by Admin API)
        if (user.uuid) {
            this.userIdToUuid.set(user.id, user.uuid);
        }
        
        // Track authentication status (for isGuest determination)
        if (user.isLogged !== undefined) {
            this.userIdToIsLogged.set(user.id, user.isLogged);
        }
        
        // Check if this spaceUserId was pending (we saw a chat message before addSpaceUserMessage)
        if (user.spaceUserId && this.pendingSpaceUserIdToUserId.has(user.spaceUserId)) {
            const pendingUserId = this.pendingSpaceUserIdToUserId.get(user.spaceUserId);
            if (pendingUserId === user.id && user.uuid) {
                // This matches a pending user - UUID is now available
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.log(`[Behavior] ✅ Matched pending spaceUserId ${user.spaceUserId} to userId ${user.id} with UUID ${user.uuid}`);
                }
            }
            // Clean up pending entry
            this.pendingSpaceUserIdToUserId.delete(user.spaceUserId);
        }
        
        // Track this user as engaged IMMEDIATELY, before any async work.
        // This prevents a race with onSpaceUserLeft: if the user leaves
        // during retryPendingMedia, onSpaceUserLeft's engagedWithUsers.delete()
        // will correctly remove them. Without this ordering, the engagedWithUsers.set()
        // after the await would re-add the user after they'd already left.
        this.engagedWithUsers.set(user.id, { spaceName, position: undefined });
        this.isEngaged = this.engagedWithUsers.size > 0;
        if (this.isSummoned && user.uuid && user.uuid === this.summonedPlayerUuid) {
            this.summonerJoinedBubble = true;
        }
        
        // Also track UUID in PersistentMemory for memory/emotion persistence
        if (user.uuid) {
            const botId = this.bot?.getBotId();
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[Behavior] onSpaceUserJoined: user.id=${user.id}, uuid=${user.uuid}, isLogged=${user.isLogged}, spaceName=${spaceName}, botId=${botId || 'unknown'}`);
            }
            if (botId && this.setUserUuidInMemory) {
                this.setUserUuidInMemory(botId, user.id, user.uuid, user.isLogged || false);
            }
            
            // Notify behavior that memory is restored and UUID is available
            // This is the correct time to generate greetings (after memory is ready)
            if (botId) {
                // Retry any pending media that was queued when the user left
                // Must complete before greeting so autoDeliveredMedia fact is set
                try {
                    await this.retryPendingMedia(spaceName, user);
                } catch (err) {
                    console.error(`[Behavior] Error retrying pending media:`, err);
                }
                // Only notify memory ready if the user is still engaged
                // (they may have left during the async retry)
                if (this.engagedWithUsers.has(user.id)) {
                    this.onMemoryReady?.(spaceName, user);
                }
            }
        }

        // If leading and space name not set yet, set it now (space was just created)
        if (this.isLeading && !this.leadingSpaceName) {
            this.leadingSpaceName = spaceName;
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[Behavior] Leading space name set to: ${spaceName}`);
            }
        }

        // Try to get player position from room data if available
        // Only if the user is still engaged (they may have left during async retryPendingMedia)
        if (this.bot && this.engagedWithUsers.has(user.id)) {
            const playerInfo = this.bot.getPlayerInfo(user.id);
            if (playerInfo?.position) {
                this.engagedWithUsers.set(user.id, { spaceName, position: playerInfo.position });
                this.facePosition(playerInfo.position);
            }
        }

        console.log(`[Behavior] User ${user.id} joined space ${spaceName}, now engaged with ${this.engagedWithUsers.size} users`);
    }
    
    /**
     * Register a pending spaceUserId -> userId mapping when we receive a chat message
     * but don't have the UUID yet. This helps match addSpaceUserMessage when it arrives.
     */
    protected registerPendingSpaceUserId(spaceUserId: string, userId: number): void {
        if (spaceUserId && userId > 0) {
            this.pendingSpaceUserIdToUserId.set(spaceUserId, userId);
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[Behavior] 📝 Registered pending spaceUserId ${spaceUserId} -> userId ${userId} (waiting for UUID)`);
            }
        }
    }

    /**
     * Called when a user leaves the space
     * @param spaceName Space name
     * @param userId User ID that left
     */
    onSpaceUserLeft(spaceName: string, userId: number): void {
        // Whether the person this bot came for just stepped out of the bubble they stood in with it
        const summonerLeftBubble = this.summonerJoinedBubble && this.isSummonedBy(userId);

        // Remove from engaged users
        this.engagedWithUsers.delete(userId);
        this.isEngaged = this.engagedWithUsers.size > 0;
        
        // Clear the greeting-dedup slot so the player gets a fresh greeting on return
        this.leadingGreetedPlayers.delete(userId);
        
        // End conversation for this user when they leave the space
        const userUuid = this.userIdToUuid.get(userId);
        if (userUuid && this.conversationStorage && this.bot) {
            const botId = this.bot.getBotId();
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[Behavior] Ending conversation for user ${userId} (${userUuid}) who left space`);
            }
            this.conversationStorage.endConversation(botId, userUuid, 'user_left').catch(error => {
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.error(`[Behavior] Error ending conversation on space leave:`, error);
                }
            });
        }
        
        // Clean up UUID mapping after conversation is ended
        this.userIdToUuid.delete(userId);
        this.userIdToIsLogged.delete(userId);

        // The person it came for stepped out of the bubble: go back, unless it is still talking with someone else
        if (summonerLeftBubble && !this.isTalkingWithSomeoneElse()) {
            console.log(`[Behavior] Summoned player stepped out of the bubble, ending summon and returning`);
            this.endSummon();
            return;
        }

        // If summoned and no players left, end summon and return
        // (not while it is still on its way: a stranger leaving a bubble it passed through is not its person leaving)
        if (this.isSummoned && !this.isSummonOnItsWay() && this.engagedWithUsers.size === 0 && this.nearbyPlayers.size === 0) {
            console.log(`[Behavior] Summoned player left space, ending summon and returning`);
            this.endSummon();
            return;
        }

        // If still engaged with others, face the first remaining user
        if (this.isEngaged) {
            const firstUser = this.engagedWithUsers.values().next().value;
            if (firstUser?.position) {
                this.facePosition(firstUser.position);
            }
        }

        console.log(`[Behavior] User ${userId} left space ${spaceName}, now engaged with ${this.engagedWithUsers.size} users`);
    }

    /**
     * Check if the bot is currently engaged in conversation
     */
    isInConversation(): boolean {
        return this.isEngaged;
    }

    /**
     * Face toward a specific position
     */
    protected facePosition(position: PositionInterface): void {
        if (!this.bot) return;

        const botPos = this.bot.getState().getPosition();
        const dx = position.x - botPos.x;
        const dy = position.y - botPos.y;

        // Determine the direction to face
        let direction: PositionMessage_Direction;
        if (Math.abs(dx) > Math.abs(dy)) {
            direction = dx > 0 ? PositionMessage_Direction.RIGHT : PositionMessage_Direction.LEFT;
        } else {
            direction = dy > 0 ? PositionMessage_Direction.DOWN : PositionMessage_Direction.UP;
        }

        const oldDirection = this.bot.getState().getDirection();
        // Only update if direction actually changed
        if (oldDirection !== direction) {
            // Remember which way a standing bot faced, to turn back to it later (cleared again once it walks)
            if (this.restDirection === null && !this.isLeading && !this.isSummoned && !this.isReturning) {
                this.restDirection = oldDirection;
            }
            this.bot.getState().setDirection(direction);
            // If bot is leading, don't stop - just update direction while continuing to move
            if (this.isLeading) {
                // Update direction but keep moving - send position update without stopping
                const currentPos = this.bot.getState().getPosition();
                const isMoving = this.bot.getState().isMoving();
                this.bot.sendPosition(currentPos, direction, isMoving);
            } else {
                // Not leading - stop and update (normal behavior)
                this.bot.getState().setMoving(false);
                this.bot.stopAndUpdate(); // Force immediate position/direction update to server
            }
        }
    }

    /**
     * Face toward a specific player by ID
     */
    protected facePlayer(playerId: number): void {
        if (!this.bot) return;

        const player = this.bot.getPlayerInfo(playerId);
        if (player?.position) {
            this.facePosition(player.position);
        }
    }

    /**
     * Called when a chat message is received
     * @param spaceName Space name
     * @param message Chat message
     * @param senderId Sender's user ID
     * @param heardAt When the line reached the bot, before its files were read or anything was asked about it
     */
    onChatMessage(spaceName: string, message: string, senderId: number, url?: string, mediaType?: string, mimeType?: string, galleryUrls?: string[], uploads?: ChatUpload[], heardAt?: number): Promise<void> {
        // Default: do nothing
        return Promise.resolve();
    }

    /**
     * Get conversation memory for a player
     * Override in behaviors that use memory
     */
    getConversationMemory(playerId: number): any {
        return null;
    }

    /**
     * Get behavior configuration
     */
    getConfig(): BehaviorConfig {
        return this.config;
    }

    /**
     * A reply's stream with its steps line in nearby chat (#1545): one line the bot edits while it uses its tools,
     * shown only when the bot's "Show tool calls" switch is on.
     */
    protected withToolSteps(
        stream: AsyncIterable<AIStreamChunk>,
        spaceName: string,
        botId: string,
        playerId: number,
        abortSignal?: AbortSignal,
        ran?: ReplySteps
    ): AsyncGenerator<AIStreamChunk> {
        // None for a greeting, or for the retry of a direct message, which has its own record
        const current = this.activeConversations?.get(playerId);
        const asked = current?.currentTask ?? '';
        const steps = withNearbySteps(stream, {
            shouldShow: () => this.shouldShowToolCalls(botId),
            send: (responseId, text, isFinal, field) =>
                this.bot?.sendStreamMessage(spaceName, responseId, '', isFinal, text, false, undefined, false, JSON.stringify(field)),
            newResponseId: () => `bot-${botId}-player-${playerId}-steps-${crypto.randomUUID()}`,
            aborted: () => abortSignal?.aborted === true,
            // Said to whoever the reply was for (the player in the id), and remembered so it is not done twice
            gone: (out) => {
                const words = wentOutLines(out, asked);
                this.bot?.sendStreamMessage(spaceName, `bot-${botId}-player-${playerId}-gone-${crypto.randomUUID()}`, '', true, words);
                this.memoryFor(botId, playerId)?.addMessage(botId, playerId, words, 'bot', spaceName);
            },
            ran,
            askedBy: playerId,
            replyId: current?.isGenerating ? current.replyId : undefined,
        });
        // Every step of the reply is the person's turn: whatever the AI keeps while making it is kept for them
        const inTurn = this.conversationMemory?.turnOf?.(botId, playerId);
        return inTurn ? eachInTurn(steps, inTurn) : steps;
    }

    /**
     * Update behavior configuration
     */
    updateConfig(config: Partial<BehaviorConfig>): void {
        this.config = { ...this.config, ...config };
    }

    /**
     * "Show app use": on unless its owner turned it off. A bot that never had the setting shows it (it starts on). Read only when
     * tools are used, so Orbit edits apply without idle work or polling.
     *
     * Only an answer from Orbit can turn it off. A read that is slow, fails or gets no answer (game #2173) says nothing about the
     * switch, so the last value Orbit gave for this bot stands in (an explicit off stays off through an outage), and a bot never
     * read before shows it: a reply must not lose its line for a settings hiccup, and the hiccup is logged.
     */
    protected async shouldShowToolCalls(botId: string): Promise<boolean> {
        if (!this.adminApiService) return this.config.showToolCalls !== false;
        let why = 'Orbit gave no answer';
        try {
            const botConfig = await this.readToolCallsSetting(botId);
            if (botConfig) {
                const show = botConfig.behaviorConfig?.showToolCalls !== false;
                this.rememberToolCallsSetting(botId, show);
                return show;
            }
        } catch (error) {
            why = error instanceof Error ? error.message : String(error);
        }
        // A server that was just restarted has no value in memory: an explicit off it was told before is in the shared store
        let known = this.lastToolCallsSettings().get(botId);
        let from = 'the last known value';
        if (known === undefined && (await BaseBehavior.toolCallsStore?.wasOff(botId)) === true) {
            known = false;
            from = 'the stored value from before a restart';
        }
        console.warn(`[BaseBehavior] Could not read "Show app use" for bot ${botId} (${why}); using ${known === undefined ? 'on, the default' : `${from}, ${known ? 'on' : 'off'}`}`);
        return known ?? true;
    }

    /**
     * One read of the bot's settings for the "Show app use" switch, bounded to 2 seconds, asked of Orbit itself (not the live bot's copy or a
     * cache, which lag an owner's edit). Bricks are asked for by name: Orbit answers a Brick's id with a 404 without it, which read as "no answer"
     * for every Brick, in direct messages and in nearby chat when one visits or lives in a room (game #2173). A bot in a room is answered the same.
     */
    protected readToolCallsSetting(botId: string): Promise<{ behaviorConfig?: { showToolCalls?: boolean } | null } | null> {
        return this.adminApiService!.getBotConfiguration(botId, 2000, { bricks: true });
    }

    /** The values kept so far. A behavior made without its field initializers (a test double, a prototype) gets its list on first use. */
    private lastToolCallsSettings(): Map<string, boolean> {
        return (this.toolCallsSettings ??= new Map());
    }

    /** A value Orbit gave for the bot's "Show app use": what stands in for it when a later read fails (game #2173). */
    protected rememberToolCallsSetting(botId: string, show: boolean): void {
        const settings = this.lastToolCallsSettings();
        // Most recent last, so the oldest goes first when the list is full
        settings.delete(botId);
        settings.set(botId, show);
        if (settings.size > MAX_TOOL_CALLS_SETTINGS) settings.delete(settings.keys().next().value!);
        // Told to the shared store at every answer, never held up for. Not once per value: another bot server may have changed the store since
        // (it saw the switch turned on and cleared it), and this one's answer is the newer word on it
        void BaseBehavior.toolCallsStore?.remember(botId, show).catch(() => undefined);
    }

    /**
     * Mark a player as currently having an active AI generation stream.
     * Increments the generation counter so stale .finally() calls from old
     * aborted streams are detected and ignored by finishGeneration().
     */
    protected startGeneration(senderId: number, spaceName: string, currentTask?: string): void {
        let state = this.activeConversations.get(senderId);
        if (!state) {
            state = createConversationState(senderId, spaceName, currentTask || '');
            this.activeConversations.set(senderId, state);
        }
        state.isGenerating = true;
        state.endedByPerson = false;
        // Where the person is now: they may have come back in a new bubble since the conversation began
        state.spaceName = spaceName;
        state.lastMessageTime = Date.now();
        state.currentTask = currentTask || state.currentTask;
        state.generation = (state.generation || 0) + 1;
        if (!state.changing) state.request = (state.request ?? 0) + 1;
        state.changing = false;
        state.replyId = crypto.randomUUID();
        // This reply has no bubble yet: a Stop before it begins one must not touch or mark the last reply's
        state.activeResponseId = undefined;
        state.abortController = new AbortController();
        this.bot?.sendWriting?.(spaceName, state.replyId, senderId);
    }

    /**
     * Record the stream bubble id the current generation is writing into, so an
     * abort can finalize the in-flight bubble instead of leaving partial text
     * stuck in the frontend's streaming map. Behaviors call this whenever they
     * create or rotate their local responseId.
     */
    protected trackActiveResponseId(senderId: number, responseId: string): void {
        const state = this.activeConversations.get(senderId);
        if (state) state.activeResponseId = responseId;
    }

    /**
     * Block + regenerate a response flagged as repetitive (score >= 0.85).
     *
     * Shared by Idle/Social/Patrol (previously triplicated ~160-line blocks).
     * Streams a fresh response with an anti-repetition prompt, up to 3 attempts,
     * then asks the LLM for a short fresh line if the model keeps repeating.
     * If that call fails, the method returns an empty message and stays silent.
     *
     * Fix: on a tool-call `reset` chunk, the accumulated ack is FINALIZED as its
     * own bubble and the responseId rotated — previously a blank reset was sent,
     * which wiped the just-streamed ack on the frontend ("empty bubble → small
     * message → cleared → replaced" artifact).
     *
     * @returns the (possibly rotated) responseId and the final processed content.
     */
    protected async regenerateOnRepetition(params: {
        botId: string;
        playerId: number;
        playerMessage: string;
        chatInstructions: string;
        aiProviderRef: string;
        spaceName: string;
        context: string;
        abortSignal?: AbortSignal;
        processed: ProcessedResponse;
        processedMessage: string;
        fullMessage: string;
        responseTime?: number;
        tokenUsage?: { prompt: number; completion: number; total: number };
        responseId: string;
        debugLabel: string;
        /** A caller's record of what ran (a direct message): the retry's calls join it, and the caller tells what left. */
        ran?: ReplySteps;
        /** Image URLs to carry into the regenerated attempt (vision context must survive repetition retries). */
        images?: string[];
        /** 'dm' when regenerating a direct message reply, so the retry keeps the direct message prompt. */
        channel?: 'world' | 'dm';
        /** The bot's Patience for tools, for a caller with no bot client (a direct message). */
        toolTimeoutSeconds?: number | null;
        /** The bot's room, for a caller with no bot client (a direct message), so the retry still knows it. */
        homeRoomUrl?: string;
        /** Who is in that room right now, so the retry sees the same people. */
        peopleInRoom?: string[] | null;
        /**
         * A reply's cards stand aside while its answer checks run. Given for a direct message: it is asked for each replacement attempt's
         * answer (an attempt may make cards of its own), and `restore` puts them back into what the checks gave. Without it the checks see the text as it is.
         */
        shieldReplacement?: (replacement: string) => { text: string; restore: (checked: string) => string };
    }): Promise<{ processed: ProcessedResponse; processedMessage: string; responseId: string; githubAccess?: GitHubAccessCard; toolsRan?: boolean; usedReviewNotes?: boolean }> {
        const {
            botId,
            playerId,
            playerMessage,
            chatInstructions,
            aiProviderRef,
            spaceName,
            context,
            abortSignal,
            processed: initialProcessed,
            processedMessage: initialProcessedMessage,
            fullMessage,
            responseTime,
            tokenUsage,
            responseId: initialResponseId,
            debugLabel,
            images,
        } = params;

        // Self-contained guard: callers (Idle/Social/Patrol) early-return when
        // aiService is null, but this shared method must not assume it.
        if (!this.aiService) {
            return { processed: initialProcessed, processedMessage: initialProcessedMessage, responseId: initialResponseId };
        }

        // A resting bot (its key is down and its owner chose Stop replying) says one fixed line. Asking again could only
        // bring the same line back, and the failed retries would end with no reply at all (#374).
        if (this.aiService.isRestingLine(fullMessage)) {
            return { processed: initialProcessed, processedMessage: initialProcessedMessage, responseId: initialResponseId };
        }

        // If high repetition detected (score >= 0.85), block and regenerate (up to 3 attempts)
        // Lower threshold catches near-duplicates like "*snorts* response" vs "*grunts* response"
        let regenerationAttempts = 0;
        // GitHub's card from the retries' own tool runs: the latest retry whose tools ran decides (one with no refusal leaves none); within a
        // retry, a refusal's card stays through its later rounds. Tools never run again for it
        let githubAccess: GitHubAccessCard | undefined;
        let toolsRan = false;
        // A retry's own tool rounds read a file review's notes: the reply that is sent is made from them, so it is checked again right before it goes (the first try's flag does not cover it)
        let usedReviewNotes = false;
        const maxRegenerationAttempts = 3;
        const repetitionThreshold = 0.85; // Block at 85% similarity, not just exact duplicates
        let currentRepetitionScore = initialProcessed.metrics.repetitionScore;
        let currentMessage = fullMessage;
        let processed = initialProcessed;
        let processedMessage = initialProcessedMessage;
        let responseId = initialResponseId;

        while (currentRepetitionScore >= repetitionThreshold && regenerationAttempts < maxRegenerationAttempts && !abortSignal?.aborted) {
            regenerationAttempts++;
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn(`[${debugLabel}] ⚠️ High repetition (${(currentRepetitionScore * 100).toFixed(0)}%) detected for bot ${botId}, player ${playerId} (attempt ${regenerationAttempts}/${maxRegenerationAttempts}). Blocking response: "${currentMessage.substring(0, 50)}..."`);
            }

            // BLOCK the duplicate - clear frontend buffer and start fresh
            this.bot?.sendStreamMessage(spaceName, responseId, '', false, undefined, false, undefined, true);

            // Instead, generate a new response with explicit anti-repetition instruction
            const urgency = regenerationAttempts > 1 ? `ATTEMPT ${regenerationAttempts} - ` : '';
            const antiRepetitionPrompt = `${chatInstructions}\n\n${urgency}CRITICAL: You just said "${currentMessage.substring(0, 100)}". DO NOT repeat this. Give a COMPLETELY DIFFERENT response. Use different words and structure.`;

            // Regenerate with anti-repetition prompt
            let regeneratedMessage = '';
            try {
                let emotionBlockStarted = false;
                // Deferred '[' that may be the start of [EMOTION_UPDATE] across chunk boundaries
                let pendingPrefix = '';
                // This retry's own GitHub card, kept through its later tool rounds
                let attemptCard: GitHubAccessCard | undefined;
                for await (const chunk of this.withToolSteps(this.aiService.generateBotResponseStream(
                    botId,
                    playerId,
                    playerMessage + ` [IMPORTANT: Give a COMPLETELY DIFFERENT response- attempt ${regenerationAttempts}]`,
                    antiRepetitionPrompt,
                    aiProviderRef,
                    spaceName,
                    context,
                    this.bot,
                    this.adminApiService,
                    abortSignal,
                    images,
                    params.channel ?? 'world',
                    params.toolTimeoutSeconds,
                    params.homeRoomUrl,
                    params.peopleInRoom,
                    true
                ), spaceName, botId, playerId, abortSignal, params.ran)) {
                    if (chunk.usedReviewNotes) {
                        usedReviewNotes = true;
                        continue;
                    }
                    if (chunk.githubAccess) {
                        // A tool in this retry was refused by GitHub: the newest card wins (the reply sends it once)
                        attemptCard = chunk.githubAccess;
                        githubAccess = attemptCard;
                        toolsRan = true;
                        continue;
                    }
                    if (chunk.gitHubRan) {
                        // A round of this retry asked GitHub and ran: what it found replaces an earlier retry's card (or the first reply's); this
                        // retry's own refusal stays through its later rounds. A reset only asks for tools (the step limit may drop them), and a
                        // round of other tools says nothing about GitHub, so neither changes the card
                        githubAccess = attemptCard;
                        toolsRan = true;
                        continue;
                    }
                    if (chunk.reset) {
                        if (abortSignal?.aborted) break;
                        // Tool calls overrode the streamed ack — finalize the current
                        // bubble with the accumulated ack instead of wiping it, then
                        // rotate to a fresh responseId for the follow-up content.
                        if (regeneratedMessage.trim()) {
                            // Strip any deferred '[' that was not streamed to the frontend
                            const finalAck = pendingPrefix ? regeneratedMessage.slice(0, -pendingPrefix.length) : regeneratedMessage;
                            this.bot?.sendStreamMessage(spaceName, responseId, '', true, finalAck);
                        }
                        responseId = `bot-${botId}-player-${playerId}-${crypto.randomUUID()}`;
                        this.trackActiveResponseId(playerId, responseId);
                        regeneratedMessage = '';
                        emotionBlockStarted = false;
                        pendingPrefix = '';
                        continue;
                    }

                    if (chunk.content) {
                        regeneratedMessage = appendStreamedChunk(regeneratedMessage, chunk.content);

                        if (emotionBlockStarted) {
                            continue;
                        }
                        // Check for [EM both within current chunk AND across chunk boundaries.
                        // With true per-chunk streaming, the provider may split [EMOTION_UPDATE]
                        // across two tokens (e.g. "[" then "EMOTION_UPDATE]...").
                        const emInChunk = chunk.content.includes('[EMOTION_UPDATE');
                        const emInFull = regeneratedMessage.includes('[EMOTION_UPDATE');
                        if (emInChunk || emInFull) {
                            emotionBlockStarted = true;
                            pendingPrefix = ''; // discard — it's part of [EMOTION_UPDATE]
                            if (emInChunk) {
                                const emotionIdx = chunk.content.indexOf('[EMOTION_UPDATE');
                                const beforeEmotion = chunk.content.substring(0, emotionIdx);
                                if (beforeEmotion.trim()) {
                                    this.bot?.sendStreamMessage(spaceName, responseId, beforeEmotion, false);
                                }
                            }
                            continue;
                        }

                        /*
                         * Check if chunk ends with a prefix of [EMOTION_UPDATE.
                         * With per-chunk streaming, the provider may split the tag at any
                         * character boundary (e.g. "[EMOTIO" / "N_UPDATE..."). Defer the
                         * matching suffix until we can confirm or reject the full tag.
                         */
                        const combinedContent = pendingPrefix + chunk.content;
                        const deferredLen = detectEmotionPrefixAtEnd(combinedContent);
                        if (deferredLen > 0) {
                            pendingPrefix = combinedContent.slice(-deferredLen);
                            const contentToStream = combinedContent.slice(0, -deferredLen);
                            if (contentToStream) {
                                this.bot?.sendStreamMessage(spaceName, responseId, contentToStream, false);
                            }
                            continue;
                        }

                        // Flush any previously deferred prefix — not the start of [EMOTION_UPDATE]
                        const contentToStream = pendingPrefix + chunk.content;
                        pendingPrefix = '';

                        this.bot?.sendStreamMessage(spaceName, responseId, contentToStream, false);
                    }
                    if (chunk.done) {
                        break;
                    }
                }

                // Parse emotions from regenerated response
                const regeneratedParsed = parseEmotionsFromResponse(regeneratedMessage);

                // Update emotions from regenerated response
                if (regeneratedParsed.emotions && this.conversationMemory) {
                    this.memoryFor(botId, playerId)?.updateEmotionsFromAI(botId, playerId, regeneratedParsed.emotions);
                }

                // Process the regenerated response
                if (regeneratedParsed.cleanedResponse.trim() && this.responseProcessor) {
                    const shielded = params.shieldReplacement?.(regeneratedParsed.cleanedResponse);
                    // Use the same responseTime and tokenUsage from the original response
                    const reprocessed = this.responseProcessor.processResponse(
                        botId,
                        playerId,
                        shielded ? shielded.text : regeneratedParsed.cleanedResponse,
                        chatInstructions,
                        responseTime, // Use original response time
                        tokenUsage    // Use original token usage
                    );
                    processedMessage = shielded ? shielded.restore(reprocessed.cleaned) : reprocessed.cleaned;
                    currentRepetitionScore = reprocessed.metrics.repetitionScore;
                    currentMessage = regeneratedParsed.cleanedResponse;
                    processed = reprocessed; // Update processed for next iteration check

                    if (currentRepetitionScore < 1.0) {
                        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                            console.log(`[${debugLabel}] ✅ Regenerated response after blocking duplicate (attempt ${regenerationAttempts})`);
                        }
                    }
                } else {
                    // Fallback if regeneration fails - don't break, try again
                    continue;
                }
            } catch (error) {
                console.error(`[${debugLabel}] Error regenerating response after duplicate:`, error);
                // Don't break, try again if attempts remaining
                continue;
            }
        }

        // If still too similar after max attempts, use a varied fallback
        // (skipped if the turn was aborted — the player already got an ack)
        if (currentRepetitionScore >= repetitionThreshold && regenerationAttempts >= maxRegenerationAttempts && !abortSignal?.aborted) {
            console.warn(`[${debugLabel}] ⚠️ Still duplicate after ${maxRegenerationAttempts} attempts, using fallback and clearing context`);
            // LLM-generate the fallback in the bot's own voice — never hardcoded
            // strings (they break persona + localization). One-shot call, no
            // tools; if it fails, stay silent ('' — the caller's empty-final
            // guard drops the bubble) rather than emitting a canned phrase or
            // sending the stale repeated text.
            processedMessage = '';
            // Use the method's aiProviderRef parameter (already validated and used
            // for the regeneration stream above) instead of re-reading the bot's
            // full config — getFullConfig() can return null, silently disabling
            // the fallback when the bot is mid-config-update.
            if (aiProviderRef && this.aiService) {
                const fallbackPrompt =
                    `You keep catching yourself about to repeat the same thing you just said to ` +
                    `the person you're talking to (${currentMessage.substring(0, 150)}...). ` +
                    `Say one short, natural line that genuinely moves the conversation forward — ` +
                    `a new thought, a question, or a fresh angle. Do NOT repeat anything you already said. ` +
                    `No emojis, no apologies for repeating.`;
                const fallbackMessage = await this.aiService.quickGenerate(aiProviderRef, chatInstructions, fallbackPrompt, botId, undefined, this.userIdToUuid.get(playerId) ?? 'unknown');
                if (fallbackMessage.trim()) {
                    processedMessage = fallbackMessage.trim();
                }
            }
            // Clear recent responses to break the repetition cycle
            if (this.responseProcessor) {
                this.responseProcessor.clearRecentResponses(botId, playerId);
            }
        }

        if (processed.metrics.repetitionScore > 0.8 && processed.metrics.repetitionScore < 1.0) {
            // High repetition (but not exact duplicate) - warn but allow
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn(`[${debugLabel}] ⚠️ High repetition detected (${(processed.metrics.repetitionScore * 100).toFixed(1)}%) for bot ${botId}, player ${playerId}`);
            }
        }

        return { processed, processedMessage, responseId, ...(githubAccess ? { githubAccess } : {}), ...(toolsRan ? { toolsRan } : {}), ...(usedReviewNotes ? { usedReviewNotes } : {}) };
    }

    /**
     * Mark a player's generation as finished. Only acts if the generation
     * counter matches — stale calls from aborted streams' .finally() are ignored.
     * Flushes the message queue after normal completion.
     */
    protected finishGeneration(senderId: number, aborted = false, expectedGen?: number): void {
        const state = this.activeConversations.get(senderId);
        if (!state) return;

        // Stale call from an aborted stream's .finally() — the generation has moved on
        if (expectedGen !== undefined && state.generation !== expectedGen) return;

        state.isGenerating = false;
        state.abortController = undefined;
        if (state.replyId) this.bot?.sendWriting?.(state.spaceName, state.replyId);

        if (!aborted) {
            // Only an answer to the person opens their follow-up window; a greeting or arrival line (the bot speaking
            // first) does not and never comes through here (game #1220 option b)
            // ...nor does a turn in which the person told the bot they are done (#1670)
            if (!state.endedByPerson) this.onAnswerFinished?.(senderId, state.spaceName);
            // Drain LLM-generated answers first (one-shot, no new generation)
            while (state.pendingAnswers.length > 0) {
                this.sayPendingAnswer(senderId, state.spaceName, state.pendingAnswers.shift()!.words);
            }
            if (state.messageQueue.length > 0) {
                this.flushMessageQueue(senderId);
            }
        }
    }

    /**
     * Single entry point for interruption-safe generation. Every behavior calls
     * this instead of duplicating the interruption check + .catch/.finally pattern.
     *
     * @returns The action taken: 'generated' | 'queued' | 'cancelled'
     */
    protected async safeGenerateResponse(
        spaceName: string,
        senderId: number,
        originalMessage: string,
        augmentedMessage: string,
        botId: string,
        generator: (signal?: AbortSignal, images?: string[]) => Promise<void>,
        url?: string,
        mediaType?: string,
        mimeType?: string,
        galleryUrls?: string[],
        /** When the line reached the bot; a line that waited in line keeps the time it came */
        heardAt = Date.now(),
        /** Who heard the line(s) this answers, for one that waited in line. Left out, it is the line the person just said */
        answers?: ReadonlyArray<Heard | undefined>,
        /** The place in line it took before its file was read (`placeInLine`) */
        place?: number
    ): Promise<'generated' | 'queued' | 'cancelled'> {
        this.pruneStaleConversations();
        // Stopped while its file was read: it starts no reply, like anything else that waited
        const stopped = this.activeConversations.get(senderId);
        if (stopped && place !== undefined && place < (stopped.stoppedBefore ?? 0)) {
            if (!stopped.isGenerating) this.bot?.stopTyping(spaceName);
            this.leaveLine(senderId, place);
            return 'cancelled';
        }
        // Taken before anything is awaited: the line was kept just now, and a later one may be kept while this one waits
        const heard = answers ?? [copyHeard(this.conversationMemory?.lastPersonLine?.(botId, senderId)?.heard)];

        const action = await this.handleInterruption(senderId, originalMessage, augmentedMessage, url, mediaType, mimeType, galleryUrls, heardAt, heard, place, answers !== undefined);
        if (action === 'queued' || action === 'cancelled') {
            // Not when what came after the stop has already started its own reply
            if (action === 'cancelled' && !this.activeConversations.get(senderId)?.isGenerating) {
                this.bot?.stopTyping(spaceName);
            }
            return action;
        }

        // Send update acknowledgment before starting new generation
        const convState = this.activeConversations.get(senderId);
        if (convState?.pendingUpdateMessage) {
            this.sendStatusAck(spaceName, senderId, convState.pendingUpdateMessage);
            convState.pendingUpdateMessage = undefined;
        }

        // The connection that heard this line has ended: no reply could reach them
        if (ConversationMemory.turnIsOver()) return 'cancelled';

        this.startGeneration(senderId, spaceName, originalMessage);
        const started = this.activeConversations.get(senderId);
        if (started) started.heardAt = heardAt;
        const capturedGen = started?.generation ?? 0;
        // The AbortController for THIS generation — passed to the stream so
        // cancel/update can actually stop the in-flight provider call.
        const abortSignal = this.activeConversations.get(senderId)?.abortController?.signal;

        try {
            // Image URLs from the attachment(s) — sent as multipart content when the
            // main model supports vision, described via the fallback model otherwise.
            // Inside the try so any throw still reaches the finally that calls
            // finishGeneration (a stuck isGenerating would wedge this player's queue).
            const imageUrls = await this.collectImageUrls(url, mediaType, mimeType, galleryUrls);
            // Stopped or changed while its pictures were looked at: it starts no stream, which would take the next reply's bubble
            if (abortSignal?.aborted || this.activeConversations.get(senderId)?.generation !== capturedGen) return 'cancelled';
            // What this answer's analysis finds (a wound) is heard where the answered line was, not where a later one is (#1993)
            this.conversationMemory?.turnAnswers?.(botId, senderId, heard);
            await generator(abortSignal, imageUrls);
        } catch (error) {
            // A stale generation means cancel/update already aborted this stream
            // and sent its own acknowledgment. Do not add a confusing error bubble.
            const stillCurrent = this.activeConversations.get(senderId)?.generation === capturedGen;
            if (!stillCurrent) {
                return 'cancelled';
            }
            console.error(`[${this.constructor.name}] Error generating AI response:`, error);
            this.bot?.stopTyping(spaceName);
            const errId = `bot-${botId}-player-${senderId}-${crypto.randomUUID()}`;
            this.bot?.sendStreamMessage(spaceName, errId, "I'm having trouble processing that. Could you rephrase?", true, "I'm having trouble processing that. Could you rephrase?");
        } finally {
            this.finishGeneration(senderId, false, capturedGen);
        }
        return 'generated';
    }

    private sayPendingAnswer(senderId: number, spaceName: string, words: string): void {
        this.bot?.sendStreamMessage(spaceName, `bot-answer-${senderId}-${crypto.randomUUID()}`, '', true, words);
    }

    /**
     * The Stop button on the steps line (#2346): ends the reply being made for this person, there and then. Nothing is read, judged by a
     * model, queued or answered, so a press costs nothing. It names one reply: a late press, or one meant for another Brick in the
     * bubble, does nothing at all.
     */
    stopReply(spaceName: string, senderId: number, replyId: string): void {
        const state = this.activeConversations.get(senderId);
        if (!state?.isGenerating || state.spaceName !== spaceName || state.replyId !== replyId) return;
        this.cancelReply(senderId, state.generation);
    }

    /** Ends the running reply and drops what waited behind it: what the person asked for by stopping. */
    private cancelReply(senderId: number, generation: number, before?: number): void {
        const state = this.activeConversations.get(senderId);
        if (!state) return;
        this.stopCurrentStream(senderId);
        // Pass expectedGen AND invalidate the aborted generation so the original stream's stale .finally() (carrying capturedGen ===
        // generation) is dropped by the guard instead of running the normal-completion path (drain answers + flush queue). Cancel is
        // the one path where generation would otherwise never advance.
        this.finishGeneration(senderId, true, generation);
        state.generation = generation + 1;
        this.clearWaiting(state, before);
        state.pendingUpdateMessage = undefined;
    }

    /**
     * Abort the current stream for a player. The words already shown stay in their bubble, marked "Stopped" (#315).
     * Returns those words, or nothing when none were shown.
     */
    protected abortCurrentStream(senderId: number): string | undefined {
        const state = this.activeConversations.get(senderId);
        if (!state) return;

        if (state.abortController) {
            state.abortController.abort();
        }
        // Finalize the bubble the in-flight stream writes into, so it doesn't stay half-written. Only that one: it goes to those the reply
        // went to, and a new id would have its readers decided afresh. With none begun there is nothing to finalize.
        if (this.bot && state.spaceName && state.activeResponseId) {
            return this.bot.sendStreamMessage(state.spaceName, state.activeResponseId, '', true, undefined, false, undefined, false, undefined, undefined, true);
        }
        return undefined;
    }

    /** The reply is given up by the person: what they were shown of it is remembered as what was said. */
    private stopCurrentStream(senderId: number): void {
        const shown = this.abortCurrentStream(senderId);
        const spaceName = this.activeConversations.get(senderId)?.spaceName;
        const botId = this.bot?.getBotId();
        if (shown?.trim() && botId && spaceName) this.conversationMemory?.addMessage(botId, senderId, shown, 'bot', spaceName);
    }

    /**
     * Process queued messages for a player in FIFO order.
     *
     * Calls safeGenerateResponse directly with the ALREADY-augmented queued
     * message instead of re-entering onChatMessage. Re-entering onChatMessage
     * would (a) store the message in memory a second time and (b) re-augment
     * attachment content — both are wrong since the message was already stored
     * and augmented when it first arrived mid-stream.
     */
    protected flushMessageQueue(senderId: number): void {
        const state = this.activeConversations.get(senderId);
        if (!state || state.messageQueue.length === 0) return;
        // Guard BEFORE removing the message: if a generation is somehow active,
        // leave the message queued instead of dropping it.
        if (state.isGenerating) return;

        // A line whose number was let go while it waited is answered to nobody: the number may be somebody else's now
        state.messageQueue = state.messageQueue.filter((waiting) => !waiting.inTurn?.(() => ConversationMemory.turnIsOver()));
        // One sent before it is still being read or checked: that one takes its turn first, and moves the line on when it is done
        const next = state.messageQueue[0];
        if (!next || this.stillChecking(state, next.arrived ?? 0)) return;
        const first = state.messageQueue.shift()!;
        // One answer for the words that waited together (#1159). A message with a file is answered on its own, as before.
        let queued = first;
        if (!first.url) {
            const words = [first];
            while (state.messageQueue.length > 0 && !state.messageQueue[0].url && !this.stillChecking(state, state.messageQueue[0].arrived ?? 0)) words.push(state.messageQueue.shift()!);
            if (words.length > 1) {
                queued = {
                    ...first,
                    originalMessage: words.map((item) => item.originalMessage).join('\n'),
                    message: words.map((item) => item.message).join('\n'),
                    // Answered as one: the words came when the last of them did
                    timestamp: Math.max(...words.map((item) => item.timestamp)),
                    heard: words.flatMap((item) => item.heard ?? [undefined]),
                };
            }
        }

        const botId = this.bot?.getBotId() || '';
        this.bot?.startTyping(state.spaceName);
        const inTurn = queued.inTurn ?? (<T>(work: () => T) => work());
        void ConversationMemory.outsideTurns(() =>
            inTurn(() =>
                this.safeGenerateResponse(
                    state.spaceName,
                    senderId,
                    queued.originalMessage,
                    queued.message,
                    botId,
                    (signal, images) => this.generateAIResponseStream(state.spaceName, senderId, queued.message, botId, signal, images),
                    queued.url,
                    queued.mediaType,
                    queued.mimeType,
                    queued.galleryUrls,
                    queued.timestamp,
                    queued.heard ?? [undefined]
                )
            )
        );
    }

    /**
     * A line that takes a while before it is weighed (its file is being read) takes its place in line now, while a reply
     * is being made for them: a Stop pressed during the read takes it too.
     */
    protected placeInLine(senderId: number): number | undefined {
        const state = this.activeConversations?.get(senderId);
        if (!state || (!state.isGenerating && !this.stillChecking(state))) return undefined;
        const place = (state.arrivals = (state.arrivals ?? 0) + 1);
        (state.sentDuring ??= new Map()).set(place, state.request);
        return place;
    }

    /** A line that took its place and will not be weighed after all (its file failed, or nothing came of it) gives it up. */
    protected leaveLine(senderId: number, place: number | undefined): void {
        const state = this.activeConversations?.get(senderId);
        if (place === undefined || !state?.sentDuring?.delete(place)) return;
        if (!state.isGenerating) this.flushMessageQueue(senderId);
    }

    /** Whether a line sent before `place` is still being read or checked (one a Stop took no longer counts). */
    private stillChecking(state: ConversationState, place = Number.POSITIVE_INFINITY): boolean {
        const from = state.stoppedBefore ?? 0;
        return [...(state.weighing ?? []), ...(state.sentDuring?.keys() ?? [])].some((other) => other >= from && other < place);
    }

    /**
     * Handle a new chat message when the bot is already mid-stream for this player.
     * Returns 'proceed' | 'queued' | 'cancelled'.
     */
    protected async handleInterruption(
        senderId: number,
        originalMessage: string,
        augmentedMessage: string,
        url?: string,
        mediaType?: string,
        mimeType?: string,
        galleryUrls?: string[],
        heardAt = Date.now(),
        heard?: ReadonlyArray<Heard | undefined>,
        place?: number,
        /** It already waited its turn in line: it is not put behind anything again */
        waited = false
    ): Promise<'queued' | 'cancelled' | 'proceed'> {
        const state = this.activeConversations.get(senderId);
        if (!state) return 'proceed';
        if (!state.isGenerating) {
            // Nothing is being written, but a line sent earlier is still being checked: this one is answered after it
            if (!waited && this.stillChecking(state, place)) {
                const behind = place ?? (state.arrivals = (state.arrivals ?? 0) + 1);
                if (place !== undefined) state.sentDuring?.delete(place);
                await this.enqueueMessage(senderId, originalMessage, augmentedMessage, url, mediaType, mimeType, galleryUrls, undefined, false, heardAt, heard, behind);
                return 'queued';
            }
            if (place !== undefined) state.sentDuring?.delete(place);
            return 'proceed';
        }

        // Taken before anything is awaited: checks finish in any order, and a Stop takes only what was sent before it
        const arrived = place ?? (state.arrivals = (state.arrivals ?? 0) + 1);

        // Several people around a voice bot: what a person SAYS while it answers them is kept in line, and never asked about
        // (it costs a call each) nor allowed to cancel or rewrite the answer: the answer may be the one to "stop", and
        // room talk would replace it with an answer to the talk. A TYPED line is never room talk: it is checked as always,
        // so a typed "stop" or "do this instead" still stops or changes the answer
        if (this.bot?.mayEndFollowUp?.(state.spaceName, senderId) && this.bot.saidOutLoud?.(state.spaceName, senderId)) {
            // A full line is dropped without a word: "I'll answer once I've finished" would be spoken to a room that was only talking
            await this.enqueueMessage(senderId, originalMessage, augmentedMessage, url, mediaType, mimeType, galleryUrls, 'queue', true, heardAt, heard, arrived);
            return 'queued';
        }

        (state.weighing ??= new Set()).add(arrived);
        let outcome: 'queued' | 'cancelled' | 'proceed' | undefined;
        try {
            outcome = await this.weighLine(state, arrived, senderId, originalMessage, augmentedMessage, url, mediaType, mimeType, galleryUrls, heardAt, heard, place);
            return outcome;
        } finally {
            state.weighing.delete(arrived);
            // What was held behind this check moves on now, unless this line is about to start its own reply
            if (outcome !== 'proceed' && this.activeConversations.get(senderId) === state && !state.isGenerating) this.flushMessageQueue(senderId);
        }
    }

    /** Asks the classifier about a line sent while a reply is being written, and does what it says. */
    private async weighLine(
        state: ConversationState,
        arrived: number,
        senderId: number,
        originalMessage: string,
        augmentedMessage: string,
        url?: string,
        mediaType?: string,
        mimeType?: string,
        galleryUrls?: string[],
        heardAt = Date.now(),
        heard?: ReadonlyArray<Heard | undefined>,
        place?: number
    ): Promise<'queued' | 'cancelled' | 'proceed'> {
        const interruptedGen = state.generation;
        // The request they were reading when they sent it: a file's read may have let another begin since
        const interruptedRequest = place !== undefined && state.sentDuring?.has(place) ? state.sentDuring.get(place) : state.request;
        if (place !== undefined) state.sentDuring?.delete(place);
        // Stopped after it was sent, or gone: it goes with whatever else was waiting, and starts no new reply
        const dropped = () => !!state.left || arrived < (state.stoppedBefore ?? 0);
        const currentTask = state.currentTask || originalMessage;

        let result: { action: InterruptionAction; message: string };
        try {
            // The exact word on its own needs no call (#315, phase 2); every other message is read by the classifier
            result = !url && isBareStop(originalMessage) ? { action: 'cancel', message: '' } : await this.classifyInterruption(currentTask, originalMessage, senderId);
        } catch {
            if (ConversationMemory.turnIsOver() || dropped()) return 'cancelled';
            // Nothing is being written any more, so nothing would ever take it out of line: it is answered now, unless an earlier line is still being checked
            if (!this.activeConversations.get(senderId)?.isGenerating && !this.stillChecking(state, arrived)) return 'proceed';
            await this.enqueueMessage(senderId, originalMessage, augmentedMessage, url, mediaType, mimeType, galleryUrls, undefined, false, heardAt, heard, arrived);
            return 'queued';
        }

        // The connection that heard this line may have ended while it was weighed: nothing of it waits or is answered
        if (ConversationMemory.turnIsOver() || dropped()) return 'cancelled';

        const currentState = this.activeConversations.get(senderId);
        // The reply ended while the message was weighed. Put in line now it would wait for a reply that is over, and
        // stopping "the reply" would blank one already read. So each outcome does what it means after a finished reply
        if (!currentState || !currentState.isGenerating) {
            if (result.action === 'cancel') {
                if (currentState) this.sendStatusAck(currentState.spaceName, senderId, alreadyFinishedLine(originalMessage));
                return 'cancelled';
            }
            if (result.action === 'answer' && result.message && currentState) {
                this.sendStatusAck(currentState.spaceName, senderId, result.message);
                return 'queued';
            }
            // A line sent before this one is still being checked: this one is answered after it
            if (currentState && this.stillChecking(currentState, arrived)) {
                await this.enqueueMessage(senderId, originalMessage, augmentedMessage, url, mediaType, mimeType, galleryUrls, undefined, false, heardAt, heard, arrived);
                return 'queued';
            }
            return 'proceed';
        }

        // Guard against the generation advancing during the classifyInterruption await
        // A Stop meant for a reply that has finished since: they are told so, and the one being written now is left alone.
        // One only changed meanwhile is still the one they meant
        if (result.action === 'cancel' && currentState.request !== interruptedRequest) {
            this.sendStatusAck(currentState.spaceName, senderId, alreadyFinishedLine(originalMessage));
            return 'cancelled';
        }
        if (currentState.generation !== interruptedGen && result.action !== 'cancel') {
            await this.enqueueMessage(senderId, originalMessage, augmentedMessage, url, mediaType, mimeType, galleryUrls, undefined, false, heardAt, heard, arrived);
            return 'queued';
        }

        switch (result.action) {
            case 'cancel': {
                this.cancelReply(senderId, currentState.generation, arrived);
                if (result.message) {
                    this.sendStatusAck(currentState.spaceName, senderId, result.message);
                }
                this.answerWhatCameAfter(senderId, currentState);
                return 'cancelled';
            }
            case 'update': {
                this.stopCurrentStream(senderId);
                // Same invalidation: even though startGeneration will bump the
                // counter right after 'proceed' is returned, advancing it here
                // closes the window where the aborted stream's stale .finally()
                // could resolve before the new generation starts.
                this.finishGeneration(senderId, true, interruptedGen);
                currentState.generation = interruptedGen + 1;
                currentState.changing = true;
                // Keep messageQueue: those messages were acknowledged to the
                // player and are unrelated to the correction. Drop only the
                // pending one-shot answers, which referred to the now-abandoned
                // response.
                currentState.pendingAnswers = [];
                // Store acknowledgment to be sent before new generation starts
                currentState.pendingUpdateMessage = result.message;
                return 'proceed';
            }
            case 'answer': {
                // LLM generated the answer — store to send after current stream finishes.
                // The answer IS the response; do NOT also enqueue the message, otherwise
                // the question gets answered twice (one-shot + full regeneration).
                currentState.pendingAnswers = currentState.pendingAnswers || [];
                if (result.message) {
                    currentState.pendingAnswers.push({ words: result.message, arrived });
                    currentState.pendingAnswers.sort((a, b) => a.arrived - b.arrived);
                } else {
                    // No quick answer produced — fall back to queueing so it isn't lost.
                    await this.enqueueMessage(senderId, originalMessage, augmentedMessage, url, mediaType, mimeType, galleryUrls, 'answer', false, heardAt, heard, arrived);
                }
                return 'queued';
            }
            case 'queue':
            default: {
                // Send the LLM-generated acknowledgment immediately
                if (result.message) {
                    this.sendStatusAck(currentState.spaceName, senderId, result.message);
                }
                await this.enqueueMessage(senderId, originalMessage, augmentedMessage, url, mediaType, mimeType, galleryUrls, 'queue', false, heardAt, heard, arrived);
                return 'queued';
            }
        }
    }

    /**
     * Classify a mid-stream message using AIService.quickClassify().
     * Uses the bot's own configured provider so classification works for
     * bots on any provider (not just DeepSeek).
     */
    private async classifyInterruption(currentTask: string, newMessage: string, senderId?: number): Promise<{ action: InterruptionAction; message: string }> {
        if (!this.aiService) return { action: 'queue', message: '' };
        const botConfig = this.bot?.getFullConfig();
        const providerId = botConfig?.aiProviderRef;
        if (!providerId) return { action: 'queue', message: '' };
        return this.aiService.quickClassify(
            providerId,
            currentTask,
            newMessage,
            botConfig?.botId,
            senderId !== undefined ? (this.userIdToUuid.get(senderId) ?? 'unknown') : undefined,
            senderId !== undefined ? { playerId: senderId, channel: 'world' } : undefined
        );
    }

    private async enqueueMessage(
        senderId: number,
        originalMessage: string,
        message: string,
        url?: string,
        mediaType?: string,
        mimeType?: string,
        galleryUrls?: string[],
        classification?: string,
        quiet = false,
        heardAt = Date.now(),
        heard?: ReadonlyArray<Heard | undefined>,
        arrived?: number
    ): Promise<void> {
        const state = this.activeConversations.get(senderId);
        if (!state) return;

        // The line is fixed text, never an AI call (#1159)
        if (state.messageQueue.length === BUSY_AFTER_WAITING && !quiet) this.sendStatusAck(state.spaceName, senderId, BUSY_LINE);

        const waiting = { originalMessage, message, url, mediaType, mimeType, galleryUrls, classification, timestamp: heardAt, heard, inTurn: this.turnOf(senderId), arrived };
        // Kept in the order they were sent, whatever order their checks finished in
        const later = state.messageQueue.findIndex((other) => (other.arrived ?? 0) > (arrived ?? Number.POSITIVE_INFINITY));
        state.messageQueue.splice(later < 0 ? state.messageQueue.length : later, 0, waiting);
    }

    /**
     * What "stop everything" means for what waits (#315): one place, for a cancel however it was given. "Everything" is what
     * was sent before it; `before` is the stop's own arrival number, and left out (a button) it is now.
     */
    private clearWaiting(state: ConversationState, before = (state.arrivals ?? 0) + 1): void {
        state.stoppedBefore = before;
        state.messageQueue = state.messageQueue.filter((waiting) => (waiting.arrived ?? 0) > before);
        state.pendingAnswers = state.pendingAnswers.filter((answer) => answer.arrived > before);
    }

    /** What was sent after a stop, and was checked before the stop landed, is still answered. */
    private answerWhatCameAfter(senderId: number, state: ConversationState): void {
        for (const answer of state.pendingAnswers.splice(0)) this.sayPendingAnswer(senderId, state.spaceName, answer.words);
        this.flushMessageQueue(senderId);
    }

    /**
     * Remove conversation state entries that have been idle (no active
     * generation) for longer than CONVERSATION_STALE_MS. Prevents the
     * activeConversations map from growing unboundedly over long uptimes.
     */
    private pruneStaleConversations(): void {
        const now = Date.now();
        for (const [senderId, state] of this.activeConversations) {
            if (!state.isGenerating && now - state.lastMessageTime > this.CONVERSATION_STALE_MS) {
                this.activeConversations.delete(senderId);
            }
        }
    }

    /** The fixed reply limit card (#1159), to this person only, in place of an answer. */
    /**
     * The bot's own judgement, written in its emotion block, that this person is done talking with it (#1670). Their
     * follow-up window ends and no reply is made: the caller sends an empty final with the wave. False when the bot did
     * not say so, or when it cannot apply here (the caller answers as usual).
     */
    protected personIsDone(spaceName: string, playerId: number, emotions: AIEmotionData | null | undefined): boolean {
        if (emotions?.doneTalking !== true || !this.bot?.endFollowUp(spaceName, playerId)) return false;
        const state = this.activeConversations.get(playerId);
        if (state) {
            state.endedByPerson = true;
            // What they said after "stop" while the bot was thinking about it is not for the bot, unless it calls the bot by name
            state.messageQueue = state.messageQueue.filter((queued) => this.bot?.isForBot(spaceName, playerId, queued.originalMessage) === true);
            state.pendingAnswers = [];
        }
        return true;
    }

    protected showReplyLimit(spaceName: string, playerId: number, limit: ReplyLimitReached): void {
        this.bot?.sendReplyLimitCard(spaceName, playerId, limit);
    }

    /** A line about the reply being written for this person. It carries their id, so it goes to those that reply goes to (#1993). */
    private sendStatusAck(spaceName: string, senderId: number, text: string): void {
        if (!this.bot) return;
        const botId = this.bot.getBotId();
        const statusId = `bot-${botId}-player-${senderId}-status-${crypto.randomUUID()}`;
        this.bot.sendStreamMessage(spaceName, statusId, '', true, text);
    }

    /**
     * Parse a file attachment using FileParser and format the result into
     * the message for AI context. Handles sanitization, undefined guards,
     * and error logging — shared by all behaviors to avoid duplication.
     *
     * @param message The original user message
     * @param url The attachment URL
     * @param mimeType The attachment MIME type
     * @param mediaType Optional media type label for fallback messaging
     * @returns Augmented message with parsed content (or fallback on error)
     */
    /**
     * Infer a MIME type from a URL's file extension.
     * Used to give each gallery file its own MIME type instead of using the
     * primary file's MIME type for all files.
     */
    private inferMimeFromUrl(url: string): string | undefined {
        const pathPart = url.split('?')[0];
        const ext = pathPart.split('.').pop()?.toLowerCase();
        if (!ext) return undefined;
        const mimeMap: Record<string, string> = {
            png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
            webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
            pdf: 'application/pdf',
            doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            csv: 'text/csv',
            ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            mp3: 'audio/mpeg', wav: 'audio/wav', aac: 'audio/aac', flac: 'audio/flac', m4a: 'audio/mp4',
            mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', avi: 'video/x-msvideo', mkv: 'video/x-matroska',
            txt: 'text/plain', md: 'text/markdown', html: 'text/html', htm: 'text/html',
            zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
        };
        return mimeMap[ext];
    }

    /**
     * Collect image URLs from a message's attachments (primary upload + gallery).
     * Used to send images as multipart content to vision-capable models, or to
     * the vision fallback model when the main model is text-only.
     */
    protected async collectImageUrls(
        url: string | undefined,
        mediaType: string | undefined,
        mimeType: string | undefined,
        galleryUrls: string[] | undefined
    ): Promise<string[]> {
        // Single hoisted import — every URL handed to the vision provider (as
        // image_url blocks) must first pass the same SSRF-safe destination
        // validation as fetched files, including URLs recognized by extension
        // (which previously skipped validation on the fast path). Extension
        // inference then wins (cheap, sync); only extension-less URLs get a
        // Content-Type sniff (SSRF-safe HEAD, 5s cap, in parallel) so Unsplash
        // / signed-S3 gallery images are still collected for vision instead of
        // silently dropping out of the vision list.
        const { FileParser } = await import('../services/FileParser');
        const classify = async (u: string): Promise<{ safe: boolean; mime?: string }> => {
            try {
                await FileParser.validateUrl(u); // throws on unsafe destination
                const byExt = this.inferMimeFromUrl(u);
                if (byExt) return { safe: true, mime: byExt };
                try {
                    return { safe: true, mime: (await FileParser.sniffContentType(u)) || undefined };
                } catch {
                    return { safe: true, mime: undefined };
                }
            } catch {
                return { safe: false }; // unsafe destination — never reach the provider
            }
        };

        // Primary MIME resolution: classify the URL FIRST — its actual
        // extension/content decides whether this is an image. The passed-in
        // mimeType is only a fallback when classification can't determine a
        // type, so a generic application/octet-stream label can't drop a real
        // image from vision. Classification also validates the primary URL even
        // when mimeType was supplied (it previously skipped validation).
        const primary = url ? await classify(url) : undefined;
        const primaryMime = primary?.mime || mimeType || undefined;
        const candidates: Array<{ u: string; m: string | undefined; primary: boolean; safe: boolean }> = [];
        if (url && primary?.safe !== false) {
            candidates.push({ u: url, m: primaryMime, primary: true, safe: true });
        }
        const galleryResults = await Promise.all((galleryUrls || []).map(classify));
        (galleryUrls || []).forEach((g, i) => {
            candidates.push({ u: g, m: galleryResults[i].mime, primary: false, safe: galleryResults[i].safe });
        });
        const seen = new Set<string>();
        return candidates
            .filter((c) => c.safe && ((c.primary && mediaType === 'image') || (c.m && c.m.startsWith('image/'))))
            .filter((c) => (seen.has(c.u) ? false : (seen.add(c.u), true)))
            .map((c) => c.u);
    }

    /**
     * Files someone sent (#1508): the line the history keeps for their message (what they wrote, then a one-line note
     * for each file, in place of "[sent a file]"), and `keep`, which puts the files on Orbit's list once that line is in
     * the history. Keeping runs in the background: the reply never waits for it, and nothing here can fail the reply.
     */
    protected noteSentFiles(where: {
        botId: string;
        playerId: number;
        text: string;
        uploads: ChatUpload[];
        /** What the reply read from each upload, by its link (formatParsedAttachment's `found`). */
        read: Map<string, ParsedFile | null>;
        /** Who and where, as Orbit's file routes take them; null when the files can't be kept here. */
        call: ArtifactCall | null;
        personRef: string | null;
        /** Everyone else who was in the bubble or meeting room when the files were sent (#1993). Nobody in a direct message. */
        others?: string[];
    }): { line: string; keep: () => void } {
        const files = where.uploads.map((upload) => {
            const parsed = where.read.get(upload.url) ?? null;
            const kind = kindOf(upload);
            const pages = parsed?.metadata?.pageCount ?? null;
            return { upload, parsed, kind, pages, note: fileNote({ name: upload.name, kind, pages, lengthSeconds: upload.lengthSeconds }) };
        });
        const line = withFileNotes(where.text, files.map((file) => file.note));
        const keep = () => {
            const admin = this.adminApiService;
            if (!where.call || !admin || files.length === 0) return;
            // The line as it is in the history now, in the memory it was written to (the connection may have ended since):
            // the ids go into its notes as Orbit gives them
            const memory = ConversationMemory.ofTurn(where.botId, where.playerId) ?? this.conversationMemory;
            const nameNote = memory?.fileNoteNamer?.(where.botId, where.playerId);
            const maxTextChars = this.aiService?.botLimitsFor(where.botId).fileTextChars ?? 0;
            const readChars = this.aiService?.readCharsFor(where.botId) ?? 0;
            const jobs: FileJob[] = files.map((file) => {
                // A file with text to keep: one FileParser read as text, or a document it could not read this time
                const textual = file.parsed ? file.parsed.type === 'text' || file.parsed.type === 'document' : file.kind === 'document';
                // All of it was read for the reply; or only part, so the whole file is read again afterwards
                // A read the file reader was too busy to do for the reply is also made again afterwards, where the keeper's own retries apply
                const readAgain = textual && maxTextChars > 0 && (file.parsed?.outcome === 'busy' || (!!file.parsed?.truncated && maxTextChars > readChars));
                return {
                    call: where.call!,
                    personRef: where.personRef,
                    upload: file.upload,
                    kind: file.kind,
                    pages: file.pages,
                    maxTextChars,
                    ...(where.others?.length ? { others: where.others } : {}),
                    ...(!textual ? {} : readAgain ? { readAgain: { mimeType: file.parsed!.mimeType } } : { text: keptTextOf(file.parsed) }),
                    // The note says so, and the Brick can tell them what happened when the file comes up
                    onFull: () => nameNote?.(file.note, `[file · "${file.upload.name.replace(/[[\]\n\r"]/g, ' ')}" · not kept: their Drive is full]`),
                    onRef: (ref) => nameNote?.(file.note, fileNote({ ref, name: file.upload.name, kind: file.kind, pages: file.pages, lengthSeconds: file.upload.lengthSeconds })),
                };
            });
            void chatFileKeeper.keepAll(admin, jobs);
        };
        return { line, keep };
    }

    /**
     * Files the bot just sent in a bubble (#1508), to the person it is answering: they go on that person's list with the
     * tool that made each one and what the bot asked it for. In the background; nothing here stops the file being sent.
     */
    onBotMediaSent(spaceName: string, playerId: number, items: SentMedia[], toThemAlone = false): void {
        const admin = this.adminApiService;
        const botId = this.bot?.getBotId();
        if (!admin || !botId || !this.bot || items.length === 0) return;
        const where = {
            call: { botId, person: this.bot.getPersonForArtifacts(playerId), chat: { kind: 'nearby' as const, ref: spaceName } },
            personRef: this.userIdToUuid.get(playerId) ?? null,
            maxTextChars: this.aiService?.botLimitsFor(botId).fileTextChars ?? 0,
            // Whoever is in the space as it goes out received it with the person (#1993). Sent with a reply written for
            // the person alone, nobody else received it, whoever has walked up meanwhile
            others: toThemAlone ? [] : namedOthers(this.bot.heardIn?.(spaceName, playerId)),
        };
        // The bubble sends the uploader's copy: the tool gave back the link it was uploaded from
        const jobs = items.map((item) => sentMediaJob(item, where, this.aiService?.madeFor(item.url, this.bot!.uploadedFromOf(item.url)) ?? null));
        void chatFileKeeper.keepAll(admin, jobs);
    }

    /**
     * A bubble's files (#1508): reads them for the reply as before, and gives the line the history keeps with a note
     * for each upload, and `keep` to call once that line is in the history. Text links in the message are read for
     * the reply but are not files, so only uploads get a note. `arrived` is who heard the message when it came:
     * the line and what is learned from it are kept with that, not with who is there once the files are read.
     */
    protected async readBubbleFiles(
        spaceName: string,
        senderId: number,
        message: string,
        url: string,
        mimeType: string,
        mediaType: string | undefined,
        galleryUrls: string[] | undefined,
        uploads: ChatUpload[] | undefined
    ): Promise<{ augmented: string; line: string; keep: () => void; arrived: { heard: Heard | undefined } }> {
        // Who was there when it was sent, asked before the files are read: reading takes a while, and someone who walks
        // up meanwhile was never sent the message or its files (#1993)
        const arrived = { heard: this.bot?.heardIn?.(spaceName, senderId) };
        const read = new Map<string, ParsedFile | null>();
        const augmented = await this.formatParsedAttachment(message, url, mimeType, mediaType, galleryUrls, undefined, read);
        const botId = this.bot?.getBotId();
        if (!uploads?.length || !botId || !this.bot) return { augmented, line: message, keep: () => undefined, arrived };
        const noted = this.noteSentFiles({
            botId,
            playerId: senderId,
            text: message,
            uploads,
            read,
            // The same person and chat the artifact tools name: Orbit decides who may use the file from them
            call: { botId, person: this.bot.getPersonForArtifacts(senderId), chat: { kind: 'nearby', ref: spaceName } },
            personRef: this.userIdToUuid.get(senderId) ?? null,
            // Whoever was in the space when they sent it saw it too (#1993)
            others: namedOthers(arrived.heard),
        });
        return { augmented, ...noted, arrived };
    }

    protected async formatParsedAttachment(
        message: string,
        url: string,
        mimeType: string,
        mediaType?: string,
        galleryUrls?: string[],
        /** The bot reading it, for a caller with no bot client (a direct message). */
        botId?: string,
        /** Filled with what was read from each link (null when reading it failed), for keeping the files (#1508). */
        found?: Map<string, ParsedFile | null>,
        /** How much of each file is read, for a caller with no bot (the Brick for guests). */
        readCharsOverride?: number
    ): Promise<string> {
        const linked = [...new Set([url, ...(galleryUrls || [])])];
        // A Universe share address (`<Orbit>/a/<id>`) is an artifact, not a page to fetch: its page is only a frame around it,
        // so reading it gave the bot a title and nothing inside (10 Dec). The bot is told to read it with read_artifact, where
        // Orbit still decides what it may see. Only where artifacts are on; read_artifact is not offered in every turn (a visitor's,
        // a guest's), so the line says what to do without it too.
        const orbitUrls = artifactsEnabled() && this.adminApiService?.isConfigured?.() ? this.adminApiService.orbitUrls?.() : undefined;
        const artifactLinks = linked.map((link) => universeArtifactIdOf(link, orbitUrls)).filter((id): id is string => !!id);
        const allUrls = linked.filter((link) => !universeArtifactIdOf(link, orbitUrls));
        const readChars = readCharsOverride ?? this.aiService?.readCharsFor(botId ?? this.bot?.getBotId());
        let augmentedMessage = message;
        for (const id of new Set(artifactLinks)) {
            augmentedMessage = `${augmentedMessage}\n[User shared a Universe artifact (id ${id}). Its link page is only a frame, so it was not read as a web page: if you can use read_artifact, read it with that; if not, say you can't open it here.]`;
        }
        if (allUrls.length === 0) return augmentedMessage;

        // Hoist dynamic import and load all files in parallel
        const { FileParser } = await import('../services/FileParser');
        const results = await Promise.allSettled(allUrls.map(async (fileUrl) => {
            // Extension match wins; otherwise sniff Content-Type (SSRF-validated,
            // 5s cap) so extension-less URLs (Unsplash, signed S3) route to image
            // handling instead of the web-page bucket or the primary's mime.
            let fileMime = this.inferMimeFromUrl(fileUrl);
            if (!fileMime) {
                fileMime = (await FileParser.sniffContentType(fileUrl)) || mimeType || 'application/octet-stream';
            }
            // A reply someone is waiting for: it goes before the files being kept for later, and each bot holds only so many reads at once
            return FileParser.parseFile(fileUrl, fileMime, readChars, { owner: botId ?? this.bot?.getBotId() ?? 'shared', priority: 'interactive', botId: botId ?? this.bot?.getBotId() });
        }));

        // Sanitize extracted text to neutralize embedded boundary markers
        // that an attacker could use for prompt injection
        const sanitize = (text: string) =>
            text.replace(/---\s*(BEGIN|END)\s+(FILE|DOCUMENT|WEB PAGE)\s+CONTENT\s*---/gi,
                match => match.replace(/-/g, '−')); // replace hyphens with minus signs
        // A summary (a web page's title) stays on its line, so it can't start one that reads as an attachment (#1510)
        const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ');

        for (let i = 0; i < allUrls.length; i++) {
            const fileUrl = allUrls[i];
            const settled = results[i];
            found?.set(fileUrl, settled.status === 'fulfilled' ? settled.value : null);
            if (settled.status === 'rejected') {
                const mediaLabel = mediaType || 'file';
                augmentedMessage = `${augmentedMessage}\n[User also sent a ${mediaLabel}: ${fileUrl}]`;
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.warn(`[BaseBehavior] FileParser failed for ${fileUrl}: ${settled.reason?.message || 'Unknown error'}, falling back to URL text`);
                }
                continue;
            }
            const parsed = settled.value;

            switch (parsed.type) {
                case 'text':
                    augmentedMessage = `${augmentedMessage}\n[User also sent a file]\n--- BEGIN FILE CONTENT ---\n${parsed.text ? sanitize(parsed.text) : '[No text content]'}\n--- END FILE CONTENT ---`;
                    break;
                case 'image':
                    augmentedMessage = `${augmentedMessage}\n[User also sent an image: ${fileUrl}]`;
                    break;
                case 'document':
                    augmentedMessage = `${augmentedMessage}\n[User sent a document]${parsed.text ? `\n--- BEGIN DOCUMENT CONTENT ---\n${sanitize(parsed.text)}\n--- END DOCUMENT CONTENT ---\n(Summary: ${oneLine(parsed.summary)})` : `\n(Summary: ${oneLine(parsed.summary)})`}`;
                    break;
                case 'webpage':
                    augmentedMessage = `${augmentedMessage}\n[User shared a web page]${parsed.text ? `\n--- BEGIN WEB PAGE CONTENT ---\n${sanitize(parsed.text)}\n--- END WEB PAGE CONTENT ---\n(Summary: ${oneLine(parsed.summary)})` : `\n(Summary: ${oneLine(parsed.summary)})`}`;
                    break;
                // With the address, so the bot can put it in an artifact (#1510): the turn's media list reads it from this line
                case 'audio':
                    augmentedMessage = `${augmentedMessage}\n[User sent an audio file: ${fileUrl}]`;
                    break;
                case 'video':
                    augmentedMessage = `${augmentedMessage}\n[User sent a video file: ${fileUrl}]`;
                    break;
                default:
                    augmentedMessage = `${augmentedMessage}\n[User sent a file (${parsed.mimeType || 'unknown'}) — content not extracted]`;
                    break;
            }
        }
        return augmentedMessage;
    }
}


