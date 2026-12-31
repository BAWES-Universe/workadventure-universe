/**
 * MemoryStorage - Persists conversation memory to Admin API
 * 
 * Handles saving and loading conversation memories to/from Admin API
 * for persistence across bot restarts.
 */

import type { BotPlayerMemory } from './ConversationMemory';
import type { HeldCall } from '../ai/BrickSkills';
import axios from 'axios';
import { forgetsAbove, parseForgetNotice, parseItemForgets, type ForgetsHeard, type ItemForgetHandler, type MemoryForgetHandler, type MemoryForgetNotice } from './ForgetNotice';
import { SAVED_IDS_HEADERS } from '../utils/playerId';

export type { MemoryForgetNotice, MemoryForgetHandler, ItemForgetNotice, ItemForgetHandler } from './ForgetNotice';

/** Answers from Orbit that no retry will change. A busy or unreachable Orbit, a refused token, or an Orbit that does not have the route yet (400, 404) is tried again. */
const PERMANENT_REFUSALS = new Set([410, 422]);

/** A Brick with many people has a big answer, so this is longer than for the small calls below. */
const LOAD_TIMEOUT_MS = 30_000;
/** A save that is never answered is tried again, and whoever waits for it is let go. */
const SAVE_TIMEOUT_MS = 30_000;

/** A failed save in words, without the request it carried. */
function describeSaveError(error: unknown): string {
    if (axios.isAxiosError(error)) {
        return error.response ? `status=${error.response.status} ${error.message}` : `${error.code || 'no response'} ${error.message}`;
    }
    return error instanceof Error ? error.message : 'unknown error';
}

/** Said once per process: the bot server cannot save or load what bots remember without its own service token */
let warnedNoServiceToken = false;

export interface MemoryStorageConfig {
    adminApiUrl?: string;
    /** The bot server's own token for the memory endpoints. The deployment admin token is not used for memory (#444). */
    botServiceToken?: string;
    saveInterval: number; // Save interval in milliseconds (default: 5 minutes)
    maxRetries: number;
}

/**
 * Each save of a person goes out under a number of its own, higher than the one before: Orbit keeps the higher of two, so
 * one that arrives late is not written over a newer one. It is the time in milliseconds, moved past the last one given and
 * past any a save from elsewhere is known to carry.
 */
let lastRevision = 0;
const CLOCK_AHEAD_MS = 10 * 60 * 1000;
const nextRevision = (): number => (lastRevision = Math.max(Date.now(), lastRevision + 1));
/** A number Orbit holds. One further ahead than a clock can be is a clock gone wrong, which Orbit writes over. */
const sawRevision = (value: unknown): void => {
    if (typeof value === 'number' && Number.isFinite(value) && value <= Date.now() + CLOCK_AHEAD_MS) lastRevision = Math.max(lastRevision, value);
};

export class MemoryStorage {
    private adminApiUrl?: string;
    private botServiceToken?: string;
    private saveInterval: number;
    private maxRetries: number;
    private saveTimer: NodeJS.Timeout | null = null;
    private forgetHandler: MemoryForgetHandler | null = null;
    private itemForgetHandler: ItemForgetHandler | null = null;
    private forgetsHeard: ForgetsHeard | null = null;

    constructor(config: MemoryStorageConfig) {
        this.adminApiUrl = config.adminApiUrl || process.env.ADMIN_API_URL;
        this.botServiceToken = config.botServiceToken || process.env.BOT_SERVICE_TOKEN;
        this.saveInterval = config.saveInterval || 5 * 60 * 1000; // 5 minutes
        this.maxRetries = config.maxRetries || 3;
    }

    /** Called when a save is answered with things a person forgot (#2003). */
    setItemForgetHandler(handler: ItemForgetHandler | null): void {
        this.itemForgetHandler = handler;
    }

    /** What every save and read says of the Forgets heard, raised as their answers are applied. */
    setForgetsHeard(heard: ForgetsHeard): void {
        this.forgetsHeard = heard;
    }

    /** Called when a save or a read is answered with people to forget. */
    setForgetHandler(handler: MemoryForgetHandler | null): void {
        this.forgetHandler = handler;
    }

    /**
     * Check if storage is configured
     */
    isConfigured(): boolean {
        if (this.adminApiUrl && !this.botServiceToken) {
            // No quiet fallback to the admin token (#444): without BOT_SERVICE_TOKEN what bots remember is neither
            // saved nor loaded, so say so where it can be seen
            if (!warnedNoServiceToken) {
                warnedNoServiceToken = true;
                console.error('[MemoryStorage] BOT_SERVICE_TOKEN is not set: bot memory is not saved or loaded. Set it on the bot server and on Orbit.');
            }
            return false;
        }
        return !!(this.adminApiUrl && this.botServiceToken);
    }

    /**
     * Start periodic saving
     */
    startAutoSave(saveCallback: () => { botId: string; memories: BotPlayerMemory[] }): void {
        if (!this.isConfigured()) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn('[MemoryStorage] Admin API not configured, auto-save disabled');
            }
            return;
        }

        if (this.saveTimer) {
            clearInterval(this.saveTimer);
        }

        this.saveTimer = setInterval(async () => {
            const { botId, memories } = saveCallback();
            if (memories.length > 0) {
                await this.saveMemories(botId, memories);
            }
        }, this.saveInterval);

        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[MemoryStorage] Auto-save started (interval: ${this.saveInterval}ms)`);
        }
    }

    /**
     * Stop periodic saving
     */
    stopAutoSave(): void {
        if (this.saveTimer) {
            clearInterval(this.saveTimer);
            this.saveTimer = null;
        }
    }

    /**
     * Save memories for a bot
     * @param saveType - "immediate" for emotion-only updates, "periodic" for full memory saves
     * @param stands - asked before every try: false once what is being saved was forgotten, and it is not sent
     * @param onRefused - called when Orbit holds a copy this one does not come after: it is read before this is sent again
     * @returns true only when Orbit took the save
     */
    async saveMemories(botId: string, memories: BotPlayerMemory[], saveType: 'immediate' | 'periodic' = 'periodic', stands?: () => boolean, onRefused?: () => void): Promise<boolean> {
        if (!this.isConfigured() || memories.length === 0) {
            return false;
        }

        if (!botId) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn('[MemoryStorage] botId is required');
            }
            return false;
        }

        const authToken = this.botServiceToken;
        if (!authToken) return false;

        // One number for the whole save, not one for each try: a try made after another bot server has saved the same person
        // must not count as newer than that save
        const revisions = memories.map(() => nextRevision());
        let retries = 0;
        while (retries < this.maxRetries) {
            // A Forget dropped and reported while this waited to try again: Orbit would take what is sent now for new
            if (stands && !stands()) return false;
            try {
                const serializedMemories = memories.map((mem, index) => this.serializeMemory(mem, revisions[index]));
                
                // Debug: Log what we're sending (dev only)
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    for (const mem of serializedMemories) {
                        console.log(`[MemoryStorage] Saving memory for userUuid=${mem.userUuid}, saveType=${saveType}:`);
                        console.log(`  - memories.conversationHistory: ${mem.memories?.conversationHistory?.length || 0} messages`);
                        console.log(`  - memories.personalInfo.name: ${mem.memories?.personalInfo?.name || 'not set'}`);
                        console.log(`  - memories.personalInfo.birthday: ${mem.memories?.personalInfo?.birthday || 'not set'}`);
                        console.log(`  - memories.personalInfo.facts: ${mem.memories?.personalInfo?.facts?.length || 0} facts`);
                        console.log(`  - memories.relationship.totalConversations: ${mem.memories?.relationship?.totalConversations || 0}`);
                        console.log(`  - memories.relationship.importantEvents: ${mem.memories?.relationship?.importantEvents?.length || 0} events`);
                        console.log(`  - emotions: ${mem.emotions ? 'present' : 'missing'}`);
                    }
                }
                
                const response = await axios.post(
                    `${this.adminApiUrl}/api/bots/memory/${botId}`,
                    {
                        memories: serializedMemories,
                        timestamp: Date.now(),
                        saveType: saveType, // "immediate" for emotions, "periodic" for full saves
                        // Read in the same step as the copies above were written out
                        ...this.forgetsHeard?.asked(botId),
                    },
                    {
                        headers: {
                            Authorization: `Bearer ${authToken}`,
                            'Content-Type': 'application/json',
                            ...SAVED_IDS_HEADERS,
                        },
                        timeout: SAVE_TIMEOUT_MS,
                    }
                );
                // Only Orbit's own answer counts: a proxy's page with a 200 stored nothing
                if (response?.data?.status !== 'saved') throw new Error(`Not an answer to a save (status ${response?.status})`);
                // A person Orbit holds a newer copy of was not written: their next save goes out above its number
                const rows: Array<{ userUuid?: string; revision?: number; committed?: boolean; stored?: number }> | undefined = Array.isArray(response.data.rows) ? response.data.rows : undefined;
                for (const row of rows ?? []) sawRevision(row?.stored);
                this.applyForgetNotice(botId, response.data.forget, response.data.forgetsHeard);
                this.applyItemForgets(botId, response.data.forgetItems);
                // An Orbit from before the numbers lists none; a Brick deleted for good keeps nothing by design
                if (!rows || response.data.gone === true) return true;
                // "saved" also answers a save Orbit did not write: each is taken only when its own row says so
                let taken = true;
                for (const sent of serializedMemories) {
                    const row = rows.find((one) => one?.userUuid === sent.userUuid && one?.revision === sent.memories.revision);
                    if (row?.committed !== true) taken = false;
                    if (row?.committed === false && typeof row.stored === 'number') onRefused?.();
                }
                return taken;
            } catch (error: any) {
                retries++;
                if (retries >= this.maxRetries) {
                    // Always log critical errors (max retries exceeded)
                    // Status and message only: the error also carries the request, and that is what the bot remembers
                    // (facts, recent messages). Error lines go to Sentry, private bots' too (#1166).
                    console.error(`[MemoryStorage] Failed to save memories for bot ${botId} after ${this.maxRetries} retries: ${describeSaveError(error)}`);
                    // Don't throw - memory persistence shouldn't break bot functionality. A caller that owes a receipt is told
                    return false;
                } else {
                    // Wait before retry (exponential backoff)
                    await new Promise(resolve => setTimeout(resolve, 1000 * retries));
                }
            }
        }
        return false;
    }

    /**
     * Tell Orbit these Forgets are dropped from memory, by row id. Orbit keeps a Forget, and keeps skipping that person
     * in saves, until it hears this (#493). True when Orbit took it. A report that fails is not retried here: Orbit
     * keeps sending the Forget, and the next answer that carries it reports again.
     */
    async acknowledgeForgets(botId: string, ids: string[]): Promise<boolean> {
        if (!this.isConfigured() || !this.botServiceToken || !botId || ids.length === 0) return false;
        try {
            await axios.post(
                `${this.adminApiUrl}/api/bots/memory/${encodeURIComponent(botId)}/forgotten`,
                { ids },
                { headers: { Authorization: `Bearer ${this.botServiceToken}`, 'Content-Type': 'application/json' }, timeout: 10000 }
            );
            return true;
        } catch (error) {
            // An Orbit that does not have the route yet answers 404 or 405: it deletes by time as before, nothing to say
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            if (status !== 404 && status !== 405) {
                console.warn(`[MemoryStorage] Could not report forgotten memories for bot ${botId}: ${describeSaveError(error)}`);
            }
            return false;
        }
    }

    /**
     * Tell Orbit these things are dropped from memory, by Forget id (#2003). Orbit keeps sending a Forget until it hears
     * this; the Forget itself stays, so a restored row cannot bring the thing back. True when Orbit took it.
     */
    async acknowledgeItemForgets(botId: string, forgets: Array<string | { id: string; at?: number }>): Promise<boolean> {
        const items = forgets.map((one) => (typeof one === 'string' ? { id: one } : { id: one.id, ...(one.at && one.at > 0 ? { at: one.at } : {}) }));
        if (!this.isConfigured() || !this.botServiceToken || !botId || items.length === 0) return false;
        try {
            // Each carries when it was forgotten: Orbit marks a Forget dropped only if it is not newer than that, so a thing forgotten again
            // meanwhile is handed out again. `itemIds` stays for an Orbit that reads only that
            await axios.post(
                `${this.adminApiUrl}/api/bots/memory/${encodeURIComponent(botId)}/forgotten`,
                { itemIds: items.map((one) => one.id), items },
                { headers: { Authorization: `Bearer ${this.botServiceToken}`, 'Content-Type': 'application/json' }, timeout: 10000 }
            );
            return true;
        } catch (error) {
            console.warn(`[MemoryStorage] Could not report forgotten things for bot ${botId}: ${describeSaveError(error)}`);
            return false;
        }
    }

    /** Whether there is an Orbit to tell about a forget at all (when not, nothing is owed and nothing needs to be kept). */
    canTellOrbit(): boolean {
        return this.isConfigured() && !!this.botServiceToken;
    }

    /**
     * Tell Orbit one thing a person asked this bot to forget in the chat ("forget that"), by its key. Orbit keeps it as
     * forgotten whether or not it has saved the thing yet. True when Orbit took it, or when it never can (no Orbit set up).
     */
    async reportForgottenItem(botId: string, userUuid: string, itemKey: string, kind: string, at?: number): Promise<boolean> {
        return (await this.reportForgottenItemOutcome(botId, userUuid, itemKey, kind, at)).taken;
    }

    /** As reportForgottenItem, and the status Orbit answered with when it did not take it (none when it could not be reached). */
    async reportForgottenItemOutcome(botId: string, userUuid: string, itemKey: string, kind: string, at?: number): Promise<{ taken: boolean; status?: number }> {
        // No Orbit to tell, or nothing to name: this never changes, so there is nothing to try again later (not a failure)
        if (!this.isConfigured() || !this.botServiceToken || !botId || !userUuid || !itemKey) return { taken: true };
        try {
            await axios.post(
                `${this.adminApiUrl}/api/bots/memory/${encodeURIComponent(botId)}/items`,
                { userUuid, itemKey, kind, ...(at ? { at } : {}) },
                { headers: { Authorization: `Bearer ${this.botServiceToken}`, 'Content-Type': 'application/json' }, timeout: 10000 }
            );
            return { taken: true };
        } catch (error) {
            console.warn(`[MemoryStorage] Could not tell Orbit what was forgotten for bot ${botId}: ${describeSaveError(error)}`);
            // Orbit answered that this can never be taken (gone, or cannot be processed): telling it again changes nothing, so it is let go
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            return { taken: status !== undefined && PERMANENT_REFUSALS.has(status), status };
        }
    }

    private applyItemForgets(botId: string, forgetItems: unknown): void {
        const items = parseItemForgets(forgetItems);
        if (!this.itemForgetHandler || items.length === 0) return;
        try {
            this.itemForgetHandler(botId, items);
        } catch (error) {
            console.error('[MemoryStorage] Could not drop forgotten things:', error);
        }
    }

    /**
     * Pass on who Orbit asked us to forget, then note how far the Forgets are heard: in one step, and not where the drop
     * failed, so Orbit tells it again. A handler that fails must never turn a save that worked into a retry.
     */
    private applyForgetNotice(botId: string, forget: unknown, heard?: unknown): void {
        const notice = parseForgetNotice(forget);
        if (notice) {
            if (!this.forgetHandler) return;
            try {
                this.forgetHandler(botId, notice);
            } catch (error) {
                console.error('[MemoryStorage] Could not drop forgotten memories:', error);
                return;
            }
        }
        this.forgetsHeard?.raise(botId, heard);
    }

    /**
     * The Forgets above a number, for a copy a stopped bot server left (see PersistentMemory.holdWhatWasLeft). `numbered`
     * is false from an Orbit that does not number them; null when Orbit could not be asked. What this process holds drops
     * them too, in the step the answer is taken, as it may not have heard as far as that server had: those above the number
     * `appliesAbove` then gives, and none when it gives none. One heard here already would take what was said since.
     */
    async forgetsSince(botId: string, heard: number, appliesAbove: () => number | undefined): Promise<{ numbered: boolean; notice: MemoryForgetNotice | null; heard?: number } | null> {
        // No Orbit to ask: nothing is saved there either, and the copy is used as before
        if (!this.isConfigured() || !this.botServiceToken) return { numbered: false, notice: null };
        try {
            const response = await axios.get(`${this.adminApiUrl}/api/bots/${encodeURIComponent(botId)}/privacy`, {
                params: { forgetsHeard: heard },
                headers: { Authorization: `Bearer ${this.botServiceToken}`, ...SAVED_IDS_HEADERS },
                timeout: 10_000,
            });
            // Only Orbit's own answer counts, as with a save
            if (typeof response?.data?.hidden !== 'boolean') return null;
            const numbered = typeof response.data.forgetsHeard === 'number';
            const notice = parseForgetNotice(response.data.forget);
            const above = numbered ? appliesAbove() : undefined;
            if (above !== undefined) this.applyForgetNotice(botId, forgetsAbove(notice, above), response.data.forgetsHeard);
            return { numbered, notice, ...(numbered ? { heard: response.data.forgetsHeard as number } : {}) };
        } catch (error) {
            // Orbit has no such Brick any more: its copies go the way they did before the numbers, and are not asked about for a week
            if (axios.isAxiosError(error) && error.response?.status === 404 && error.response.data?.error === 'Brick not found') return { numbered: false, notice: null };
            console.warn(`[MemoryStorage] Could not ask what was forgotten for bot ${botId}: ${describeSaveError(error)}`);
            return null;
        }
    }

    /**
     * Load memories for a bot
     */
    async loadMemories(botId: string, beforeNotice?: () => void): Promise<BotPlayerMemory[]> {
        if (!this.isConfigured()) {
            return [];
        }

        const authToken = this.botServiceToken;
        if (!authToken) return [];

        const url = `${this.adminApiUrl}/api/bots/memory/${botId}`;

        try {
            const heard = this.forgetsHeard?.asked(botId);
            const response = await axios.get(url, {
                headers: {
                    Authorization: `Bearer ${authToken}`,
                    ...SAVED_IDS_HEADERS,
                },
                ...(heard ? { params: heard } : {}),
                // Saves wait for this answer: one that never comes must not hold them for good
                timeout: LOAD_TIMEOUT_MS,
            });

            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[MemoryStorage] Admin API response for bot ${botId}: status=${response.status}, hasMemories=${!!response.data?.memories}, count=${response.data?.memories?.length || 0}`);
            }

            if (Array.isArray(response.data?.memories)) {
                const deserialized = response.data.memories.map((mem: any) => this.deserializeMemory(mem));
                // The rows were read after these Forgets: what is held here drops them, the rows do not
                beforeNotice?.();
                this.applyForgetNotice(botId, response.data.forget, response.data.forgetsHeard);
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    const uuids = deserialized.map(m => m.userUuid).filter(Boolean);
                    console.log(`[MemoryStorage] Loaded ${deserialized.length} memories for bot ${botId}: uuids=[${uuids.join(', ')}]`);
                }
                return deserialized;
            }

            // Orbit answers for a bot nobody has talked to with an empty list. Anything else (a proxy's 404 or its own page while
            // Orbit restarts) says nothing about what is saved, and taken as "nobody" it would have the next save replace it.
            throw new Error(`No memories in the answer for bot ${botId} (status ${response.status})`);
        } catch (error: any) {
            // Status and message only: the body of an answer may hold what a bot remembers, or whatever a proxy put on its page
            console.error(`[MemoryStorage] Could not load memories for bot ${botId}: ${describeSaveError(error)}`);
            throw error;
        }
    }

    /**
     * Save a single memory update (for immediate persistence)
     * @param saveType - "immediate" for emotion-only updates, "periodic" for full memory saves
     */
    async saveMemory(botId: string, memory: BotPlayerMemory, saveType: 'immediate' | 'periodic' = 'periodic', stands?: () => boolean, onRefused?: () => void): Promise<boolean> {
        return this.saveMemories(botId, [memory], saveType, stands, onRefused);
    }

    /**
     * Serialize memory for storage (convert Maps to objects)
     * Admin API expects nested structure: { userUuid, memories: {...}, emotions: {...} }
     */
    private serializeMemory(memory: BotPlayerMemory, revision: number): any {
        return {
            // Top-level identification
            userUuid: memory.userUuid,
            userId: memory.userId,
            userName: memory.playerName,
            isGuest: memory.isGuest,
            pendingMedia: memory.pendingMedia || [],
            maxPendingMedia: memory.maxPendingMedia ?? 5,
            
            // Nested memories object (what Admin API looks for)
            memories: {
                personalInfo: {
                    ...memory.personalInfo,
                    facts: Array.from(memory.personalInfo.facts.entries()),
                },
                relationship: memory.relationship,
                conversationHistory: memory.conversationHistory,
                lastUpdated: memory.lastUpdated,
                createdAt: memory.createdAt,
                // What waits for their yes outlives a restart: forgetting it would let the call run unasked
                ...(memory.skillHeld?.some((one) => one.until > Date.now()) ? { skillHeld: memory.skillHeld.filter((one) => one.until > Date.now()) } : {}),
                revision,
            },
            
            // Emotions at top level (matches Admin API expectation)
            emotions: memory.emotions,
            lastEmotionUpdate: memory.emotions.lastEmotionUpdate,
        };
    }

    /**
     * Deserialize memory from storage (convert objects back to Maps)
     * Handles both nested format (from Admin API) and flat format (legacy)
     */
    private deserializeMemory(data: any): BotPlayerMemory {
        // Handle nested format from Admin API: { userUuid, memories: {...}, emotions: {...} }
        const memoryData = data.memories || data; // Use nested memories if present, otherwise assume flat
        sawRevision(memoryData.revision);
        const emotions = data.emotions || memoryData.emotions;
        const personalInfo = memoryData.personalInfo || {};
        
        return {
            userUuid: data.userUuid || memoryData.userUuid || '',
            userId: data.userId || memoryData.userId,
            isGuest: data.isGuest ?? memoryData.isGuest ?? true,
            playerId: memoryData.playerId || 0,
            playerName: data.userName || memoryData.playerName,
            conversationHistory: memoryData.conversationHistory || [],
            maxHistorySize: memoryData.maxHistorySize || 50,
            pendingMedia: data.pendingMedia || memoryData.pendingMedia || [],
            maxPendingMedia: data.maxPendingMedia ?? memoryData.maxPendingMedia ?? 5,
            personalInfo: {
                ...personalInfo,
                facts: new Map(personalInfo.facts || []),
            },
            relationship: memoryData.relationship || {
                firstMet: Date.now(),
                lastMet: Date.now(),
                totalConversations: 0,
                totalMessages: 0,
                importantEvents: [],
            },
            emotions: {
                botEmotion: emotions?.botEmotion || { anger: 0, happiness: 50, trust: 50, familiarity: 0 },
                personEmotion: emotions?.personEmotion || { anger: 0, happiness: 50, trust: 50 },
                wounds: emotions?.wounds || [],
                recentSentiment: emotions?.recentSentiment || 0,
                lastEmotionUpdate: emotions?.lastEmotionUpdate || data.lastEmotionUpdate || Date.now(),
            },
            lastUpdated: memoryData.lastUpdated || Date.now(),
            createdAt: memoryData.createdAt || Date.now(),
            ...(Array.isArray(memoryData.skillHeld)
                ? {
                      // Read back after a restart, none can be answered: the copy may be from before its yes was used
                      skillHeld: (memoryData.skillHeld as HeldCall[])
                          .filter((one) => typeof one?.name === 'string' && typeof one.args === 'string' && one.until > Date.now())
                          .map((one) => ({ ...one, asking: undefined, closed: true })),
                  }
                : {}),
        };
    }

}

