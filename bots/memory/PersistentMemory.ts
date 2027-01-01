/**
 * PersistentMemory - Extends ConversationMemory with immediate emotion persistence and debounced saves
 * 
 * Features:
 * - Immediate persistence on emotion changes
 * - Debounced saves for conversation history
 * - Track conversation purposes
 * - AI-driven emotion updates (unified in AI response, not separate EmotionAnalyzer)
 */

import { withoutFileNotes } from '../services/ChatFiles';
import { ConversationMemory, KEPT_WORK_MAX, MAX_DISLIKES, type MemoryTurn, type BotPlayerMemory, type ConversationMessage, type EmotionalState, type EmotionalWound, type PendingMedia, type PersonalInfo, type FeltChange, joinOpenings } from './ConversationMemory';
import { copyHeard, type Heard } from './Heard';
import { MemoryStorage } from './MemoryStorage';
import type { HeldClaim, HeldSave, HeldSaves } from './HeldSaves';
import { DISLIKE_LABEL, dislikeLabel, plainThing } from './PersonalInfoRules';
import type { ItemForgetNotice, MemoryForgetNotice } from './ForgetNotice';
import { ForgetsHeard } from './ForgetNotice';
import { dropItems, memoryItemsOf } from './MemoryItems';
import { playerIdOf } from '../utils/playerId';
import { forgetKeyOf, MAX_FORGOTTEN_ITEMS, type ForgetFileContents, type ForgetQueueChanges, type ForgetQueueRemoval, type ForgetQueueStore, type ForgottenItem, type PendingItemForget } from './ForgetQueue';

export type ConversationPurpose = 'navigation' | 'information' | 'social' | 'support' | 'entertainment' | 'unknown';

export interface PersistentMemoryConfig {
    maxHistorySize?: number;
    maxMemories?: number;
    adminApiUrl?: string;
    debounceInterval?: number; // Debounce interval for conversation history saves (default: 30 seconds)
    immediateSaveEnabled?: boolean; // Whether to immediately save emotion changes (default: true)
    /**
     * Where forgets Orbit has not taken yet are kept, for every bot server and across a restart or a redeploy (#2031). It can also
     * be given later with `setForgetQueue`. Without one they are kept in this process only.
     */
    forgetQueue?: ForgetQueueStore;
}

/**
 * What two chats of one person each learned, as one: each thing from the side where it was said last (the newer copy where
 * neither says when), with that side's own place and time. A like and a dislike of one thing do not stand together.
 */
function joinPersonalInfo(newer: PersonalInfo, older: PersonalInfo): PersonalInfo {
    type Said = { value: string; side: PersonalInfo; key: string };
    const when = (said: Said) => said.side.drawnFrom?.[said.key] ?? 0;
    // The one said later; the newer copy's where they tie
    const later = (a: Said | undefined, b: Said): Said => (!a || when(b) > when(a) || (when(b) === when(a) && b.side === newer) ? b : a);
    const specific = (said: Said) => plainThing(said.value) !== said.value;

    let name: Said | undefined;
    let birthday: Said | undefined;
    const likes = new Map<string, Said>();
    const facts = new Map<string, Said>();
    for (const side of [older, newer]) {
        if (side.name) name = later(name, { value: side.name, side, key: 'name' });
        if (side.birthday) birthday = later(birthday, { value: side.birthday, side, key: 'birthday' });
        for (const value of side.preferences ?? []) {
            const thing = plainThing(value).toLowerCase();
            const one = { value, side, key: `pref:${value}` };
            const other = likes.get(thing);
            // "pizza (favorite food)" says more than "pizza"
            likes.set(thing, other && specific(other) !== specific(one) ? (specific(one) ? one : other) : later(other, one));
        }
        for (const [label, value] of side.facts) facts.set(label, later(facts.get(label), { value, side, key: `fact:${label}` }));
    }
    for (const [thing, like] of likes) {
        const label = dislikeLabel(plainThing(like.value));
        const dislike = facts.get(label);
        if (!dislike) continue;
        if (later(like, dislike) === dislike) likes.delete(thing);
        else facts.delete(label);
    }
    const dislikes = [...facts].filter(([label]) => label.startsWith(DISLIKE_LABEL)).sort(([, a], [, b]) => when(a) - when(b));
    for (const [label] of dislikes.slice(0, Math.max(0, dislikes.length - MAX_DISLIKES))) facts.delete(label);

    const heard: Record<string, Heard> = {};
    const drawnFrom: Record<string, number> = {};
    for (const said of [name, birthday, ...likes.values(), ...facts.values()]) {
        if (!said) continue;
        const place = copyHeard(said.side.heard?.[said.key]);
        if (place) heard[said.key] = place;
        const at = said.side.drawnFrom?.[said.key];
        if (at !== undefined) drawnFrom[said.key] = at;
    }
    return {
        ...(name ? { name: name.value } : {}),
        ...(birthday ? { birthday: birthday.value } : {}),
        ...(likes.size > 0 || newer.preferences ? { preferences: [...likes.values()].map((one) => one.value) } : {}),
        facts: new Map([...facts].map(([label, one]) => [label, one.value])),
        lastInfoUpdate: Math.max(newer.lastInfoUpdate || 0, older.lastInfoUpdate || 0),
        ...(Object.keys(heard).length > 0 ? { heard } : {}),
        ...(Object.keys(drawnFrom).length > 0 ? { drawnFrom } : {}),
    };
}

/** Which line a file's name belongs to, among lines of one moment: goes along with every copy made here, and is never saved. */
const LINE_ID = Symbol('line');
declare module './ConversationMemory' {
    interface ConversationMessage {
        [LINE_ID]?: symbol;
    }
}

/**
 * Orbit saves a person under an id that is never their email (#505), while this server may know them by it. Everything
 * that matches a saved record or a Forget to a person compares the saved ids.
 */
const savedKey = (botId: string, userUuid: string): string => `${botId}_${playerIdOf(userUuid)}`;
const samePerson = (one: string | undefined, other: string | undefined): boolean => !!one && !!other && playerIdOf(one) === playerIdOf(other);

/** Which of two copies of a person was begun without what Orbit holds of them: the one held `here`, the one put under it (`there`). */
interface Begun {
    here?: boolean;
    there?: boolean;
}

export class PersistentMemory extends ConversationMemory {
    private memoryStorage: MemoryStorage;
    private debounceTimers: Map<string, NodeJS.Timeout> = new Map(); // key: "botId_playerId"
    private debounceInterval: number;
    private immediateSaveEnabled: boolean;
    private pendingSaves: Map<string, BotPlayerMemory> = new Map(); // key: "botId_playerId"
    // Saves being sent now: still reached by a Forget until they are gone
    private readonly beingSaved: Set<{ botId: string; userUuid: string; memory: BotPlayerMemory }> = new Set();
    /** The save each person's memory with a bot was last begun for: an earlier one is not tried again after it. */
    private readonly newestSave = new Map<string, { replacedBy?: { outcome: Promise<boolean> } }>();
    /** The save of each person that Orbit has not answered yet. */
    private readonly underWay = new Map<string, Promise<void>>();
    // UUID tracking - map "botId_playerId" to { userUuid, isLogged }
    private uuidTracking: Map<string, { userUuid: string; isLogged: boolean }> = new Map();
    // Temporary storage for loaded memories (keyed by userUuid) - restored when user joins
    private loadedMemoriesByUuid: Map<string, BotPlayerMemory> = new Map(); // key: "botId_userUuid"
    /** Forgets already applied, by "botId|row:<id>" (or "botId|*" and "botId|uuid:<uuid>" from an older Orbit), with when each may be left out (see forget) */
    private appliedForgets: Map<string, number> = new Map();
    /** Forgets being reported to Orbit right now, by "botId|<id>" */
    private reporting: Set<string> = new Set();
    /**
     * Things a person asked us to forget that Orbit has not yet taken (it was unreachable), by "botId|uuid|key". Each is
     * told again before the next save and by a timer, so a thing never comes back for want of one failed call.
     */
    private unreportedItemForgets: Map<string, { botId: string; userUuid: string; itemKey: string; kind: string; since: number; first: number; refusedSince?: number }> = new Map();
    private unreportedRetryTimer: NodeJS.Timeout | null = null;
    /**
     * Forgets that arrive while a bot's memories are being loaded, by load. A snapshot that finishes loading after a forget was
     * made before it, and would bring back what the person asked to be gone: each load applies what it was handed.
     */
    private forgetsDuringLoad: Set<Array<{ botId: string; everyone: boolean; userUuids: ReadonlySet<string>; items: ReadonlyMap<string, { keys: Set<string>; at: Map<string, number> }> }>> = new Set();
    /**
     * When each person was last forgotten by Orbit's notice, as a count of notices applied, by "botId|<player id>" and
     * "botId|*" for everyone: a save that waits (on Orbit, or to be tried again) sees that what it holds was forgotten.
     */
    private forgottenAt: Map<string, number> = new Map();
    private forgetCount = 0;
    /** The forgetCount at which each person ("botId|saved id", or "botId|*" for everyone) was last forgotten, whole or one thing. */
    private readonly lastForgetOf = new Map<string, number>();
    /** The forgetCount up to which a copy a turn may hold past its number was current. */
    private readonly heldUpTo = new WeakMap<BotPlayerMemory, number>();
    /** Saves that may still ask whether a Forget came after they began: once there is none, the notes above are dropped. */
    private savesAsking = 0;
    /** Bots whose saved memories could not be read: nothing of theirs is saved until they are, or it would replace what Orbit holds. */
    private readonly unread = new Set<string>();
    /** Bots read at least once: what is held of their people began from what Orbit had. */
    private readonly readOnce = new Set<string>();
    /** The people whose save waits for that read, by "botId_saved id". */
    private readonly waitingForRead = new Map<string, { botId: string; userUuid: string }>();
    private readonly reading = new Map<string, Promise<void>>();
    private readAgainTimer: NodeJS.Timeout | null = null;
    /** Saves that waited and are on their way: a flush waits for them, nothing else does. */
    private readonly sendingWaiting = new Set<Promise<void>>();
    private static readonly READ_AGAIN_MS = 30 * 1000;
    private forgetQueue: ForgetQueueStore | null = null;
    /** What the shared store is known to hold, by entry name (as the JSON written), so each write sends only what changed. */
    private queueSynced = { pending: new Map<string, { json: string; since: number }>(), ledger: new Map<string, { json: string; since: number }>() };
    /** Entries a write put that was not answered (it timed out, or failed after the store applied it): they may be in the store, so a removal is sent for them too. */
    private queueMaybe = { pending: new Map<string, { since: number }>(), ledger: new Map<string, { since: number }>() };
    /** Writes to the store one after another, so a later write never lands before an earlier one. */
    private queueWriting: Promise<unknown> = Promise.resolve();
    /** Settles once the store has been read for the first time (whether or not it could be). */
    forgetQueueReady: Promise<void> = Promise.resolve();
    private queueRestored = false;
    private queueRestoreTimer: NodeJS.Timeout | null = null;
    private queueRefresh: Promise<void> | null = null;
    private queueRefreshedAt = 0;
    /** Entries let go in this process while the shared store was being read: what was read may still hold them, and must not bring them back. */
    private letGoWhileReading: Set<Map<string, number>> = new Set();
    /** True when the last write to the shared store failed: it is tried again on the timer even when nothing is owed to Orbit. */
    private queueDirty = false;
    /**
     * Everything a person forgot, kept after Orbit took it, by "botId|uuid|key": what Orbit hands back later (a restored
     * archive, a copy older than the forget) is taken out again by it, and Orbit is told again. Only keys, never words.
     */
    private forgottenLedger: Map<string, ForgottenItem> = new Map();
    /** The saved id of each waiting or recorded Forget's person (personIdOfEntry). */
    private readonly entryPeople = new WeakMap<{ userUuid: string }, string>();
    private static readonly UNREPORTED_RETRY_MS = 30 * 1000;
    /** Orbit answering the request itself with a 4xx (not 408/429) for this long means it will not take it: a safety guard so it is not tried for ever. */
    private static readonly CLIENT_ERROR_GIVE_UP_MS = 7 * 24 * 60 * 60 * 1000;
    /** An older Orbit repeats a Forget for a minute: longer than that plus one 30-second privacy check */
    private static readonly FORGET_REPEAT_WINDOW_MS = 2 * 60 * 1000;
    /**
     * A Forget with an id is repeated by Orbit until we report it (#493), so it is remembered as applied for as long as
     * that takes. This is only the limit for one that is never reported; a reported one is kept for a short tail, for
     * answers that were already on their way.
     */
    private static readonly FORGET_UNREPORTED_KEEP_MS = 24 * 60 * 60 * 1000;

    /** How far the Forgets of each Brick are heard (Orbit numbers them), said with every save, check and read. */
    readonly forgetsHeard = new ForgetsHeard();

    constructor(config: PersistentMemoryConfig = {}) {
        super(config.maxHistorySize || 50, config.maxMemories || 1000);
        
        this.debounceInterval = config.debounceInterval || 30000; // 30 seconds
        this.immediateSaveEnabled = config.immediateSaveEnabled !== false; // Default: true
        
        // Initialize memory storage
        this.memoryStorage = new MemoryStorage({
            adminApiUrl: config.adminApiUrl,
            botServiceToken: process.env.BOT_SERVICE_TOKEN, // the only token memory uses (#444)
            saveInterval: 5 * 60 * 1000, // 5 minutes (not used for debounced saves)
            maxRetries: 3,
        });
        // Orbit answers a save with the people a manager asked the bot to forget (#435)
        this.memoryStorage.setForgetHandler((botId, notice) => this.forget(botId, notice));
        this.memoryStorage.setForgetsHeard(this.forgetsHeard);
        this.memoryStorage.setItemForgetHandler((botId, items) => this.forgetItems(botId, items));
        if (config.forgetQueue) this.setForgetQueue(config.forgetQueue);
    }

    /**
     * Where forgets Orbit has not taken yet are kept (the bot servers' shared store). What it holds is read now and merged with what
     * this process already knows; if it cannot be read just now it is tried again every half minute. Anything this process holds that
     * the store does not is written on the next write.
     */
    setForgetQueue(store: ForgetQueueStore): void {
        this.forgetQueue = store;
        this.queueSynced = { pending: new Map(), ledger: new Map() };
        this.queueMaybe = { pending: new Map(), ledger: new Map() };
        this.queueRestored = false;
        this.queueRefresh = null;
        this.forgetQueueReady = this.restoreForgetQueue(true);
    }

    /** Reads the store and merges it in. `first` settles even when the store cannot be read; later tries run on a timer until it can. */
    private async restoreForgetQueue(first: boolean): Promise<void> {
        const store = this.forgetQueue;
        if (!store) return;
        // No shared store at all (not reached yet, or never there): nothing to read, quietly; it is looked for again, and read once it is there
        if (store.inUse && !store.inUse()) {
            this.scheduleRestoreRetry(store);
            return;
        }
        try {
            const { kept, gone } = await this.loadQueue(store);
            if (store !== this.forgetQueue) return;
            this.mergeStored(kept, gone);
            this.queueRestored = true;
            this.queueRefreshedAt = Date.now();
            if (!first) this.dropRecordedForgetsFromHeld();
            // What was kept and is still owed is told to Orbit again, and what this process had before it could read is written
            if (this.unreportedItemForgets.size > 0) this.armUnreportedRetry();
            void this.persistUnreported();
        } catch (error) {
            console.warn(`[PersistentMemory] Could not read the forgets kept in the shared store; trying again soon: ${error instanceof Error ? error.message : String(error)}`);
            this.scheduleRestoreRetry(store);
        }
    }

    private scheduleRestoreRetry(store: ForgetQueueStore): void {
        if (this.queueRestoreTimer || store !== this.forgetQueue) return;
        this.queueRestoreTimer = setTimeout(() => {
            this.queueRestoreTimer = null;
            void this.restoreForgetQueue(false);
        }, PersistentMemory.UNREPORTED_RETRY_MS);
        this.queueRestoreTimer.unref?.();
    }

    /** What the store holds is taken in: an entry this process holds already is kept if it is the later ask, and the store is known to hold what it answered. */
    private mergeStored(kept: ForgetFileContents, gone: ReadonlyMap<string, number> = new Map()): void {
        // 0 is "whenever it was said", the latest of all
        const rank = (since: number) => (since === 0 ? Infinity : since);
        // Let go here while the store was being read (Orbit took it): a read that is not newer than what was let go is older than that, and it
        // goes from the store on the next write; a later ask that another server stored meanwhile is not let go, it is still owed
        const letGoHere = (kind: string, key: string, since: number) => {
            const released = gone.get(`${kind}|${key}`);
            return released !== undefined && rank(released) >= rank(since);
        };
        for (const entry of kept.pending) {
            const key = forgetKeyOf(entry);
            this.queueSynced.pending.set(key, { json: JSON.stringify(entry), since: entry.since });
            if (letGoHere('pending', key, entry.since)) continue;
            const mine = this.unreportedItemForgets.get(key);
            if (!mine) {
                this.unreportedItemForgets.set(key, entry);
                this.noteForgetOf(entry.botId, entry.userUuid);
            } else {
                // The later ask stands (0 is the latest of all, as in the ledger); the first time it was asked is the earliest of the two
                const later = rank(mine.since) < rank(entry.since) ? entry : mine;
                this.unreportedItemForgets.set(key, { ...later, first: Math.min(entry.first, mine.first) });
            }
        }
        for (const entry of kept.ledger) {
            const key = forgetKeyOf(entry);
            this.queueSynced.ledger.set(key, { json: JSON.stringify(entry), since: entry.since });
            if (letGoHere('ledger', key, entry.since)) continue;
            const mine = this.forgottenLedger.get(key);
            const later = !mine || (mine.since !== 0 && (entry.since === 0 || mine.since < entry.since)) ? entry : mine;
            // Its kind is kept, whichever of the two knew it
            const known = later.kind ?? mine?.kind ?? entry.kind;
            if (later !== mine || known !== mine.kind) this.forgottenLedger.set(key, known ? { ...later, kind: known } : later);
            if (later !== mine) this.noteForgetOf(later.botId, later.userUuid);
        }
        this.capLedger();
    }

    /** A late read of the store may bring forgets that apply to what is already held: they are applied to it now. */
    private dropRecordedForgetsFromHeld(): void {
        // Whose forgets there are, taken from the entries themselves: a key cut at an underscore breaks for a person whose id has one (an email)
        const people = new Map<string, Set<string>>();
        for (const entry of [...this.unreportedItemForgets.values(), ...this.forgottenLedger.values()]) {
            const known = people.get(entry.botId);
            if (known) known.add(entry.userUuid);
            else people.set(entry.botId, new Set([entry.userUuid]));
        }
        for (const [botId, userUuids] of people) {
            const prefix = `${botId}_`;
            for (const [key, memory] of this.getAllMemories()) {
                if (key.startsWith(prefix)) this.dropRecordedForgets(botId, memory, this.personOf(key, memory) || undefined);
            }
            // A save under way or waiting may hold a copy of its own, which is what gets sent
            for (const [key, memory] of this.pendingSaves) {
                if (key.startsWith(prefix)) this.dropRecordedForgets(botId, memory, this.personOf(key, memory) || undefined);
            }
            for (const saving of this.beingSaved) {
                if (saving.botId === botId) this.dropRecordedForgets(botId, saving.memory, saving.userUuid);
            }
            // The snapshot's key says whose it is ("<bot>_<uuid>"), whatever the memory inside still calls itself (a memory made before the uuid was known says "temp-<playerId>")
            for (const userUuid of userUuids) {
                const snapshot = this.loadedMemoriesByUuid.get(savedKey(botId, userUuid));
                if (snapshot) this.dropRecordedForgets(botId, snapshot, userUuid);
            }
        }
    }

    /** What other bot servers added since: taken in before memories are loaded (at most once in half a minute), so a forget made on another server applies here too. */
    private async refreshForgetQueue(): Promise<void> {
        await this.forgetQueueReady;
        const store = this.forgetQueue;
        if (!store || (store.inUse && !store.inUse())) return;
        if (!this.queueRestored) return;
        // A load that comes while a read is out waits for that same read: it must not use a snapshot that read would have filtered
        if (this.queueRefresh) return this.queueRefresh;
        if (Date.now() - this.queueRefreshedAt < PersistentMemory.UNREPORTED_RETRY_MS) return;
        const run = (async () => {
            try {
                // Our own writes first, or an entry removed here and not yet removed there would come back (a removal made while
                // those writes are out is noted too: the watch starts before the wait)
                const { kept, gone } = await this.loadQueue(store, true);
                if (store !== this.forgetQueue) return;
                this.mergeStored(kept, gone);
                // What another server forgot applies to what this one already holds (a restore does the same)
                this.dropRecordedForgetsFromHeld();
                // The half minute starts when the read is done; a read that failed is tried again at the next load
                this.queueRefreshedAt = Date.now();
                if (this.unreportedItemForgets.size > 0) this.armUnreportedRetry();
            } catch (error) {
                console.warn(`[PersistentMemory] Could not read the forgets kept in the shared store: ${error instanceof Error ? error.message : String(error)}`);
            } finally {
                if (this.queueRefresh === run) this.queueRefresh = null;
            }
        })();
        this.queueRefresh = run;
        return run;
    }

    /** Lets go of one entry of the waiting list or the ledger, and notes it for any read of the shared store that is out right now. */
    private letGo(map: Map<string, { since: number }>, key: string): void {
        const was = map.get(key);
        map.delete(key);
        if (!was) return;
        const name = `${map === this.forgottenLedger ? 'ledger' : 'pending'}|${key}`;
        for (const gone of this.letGoWhileReading) {
            const before = gone.get(name);
            // The latest ask let go counts (0 is the latest of all)
            gone.set(name, before === 0 || was.since === 0 ? 0 : Math.max(before ?? 0, was.since));
        }
    }

    /** Reads the shared store, and what this process let go of meanwhile is not brought back by it. */
    private async loadQueue(store: ForgetQueueStore, afterOwnWrites = false): Promise<{ kept: ForgetFileContents; gone: Map<string, number> }> {
        const gone = new Map<string, number>();
        this.letGoWhileReading.add(gone);
        try {
            if (afterOwnWrites) await this.queueWriting;
            return { kept: await store.load(), gone };
        } finally {
            this.letGoWhileReading.delete(gone);
        }
    }

    /** Whose a waiting or recorded Forget is, worked out once for each: a load looks at all of them for every memory it takes in. */
    private personIdOfEntry(entry: { userUuid: string }): string {
        let person = this.entryPeople.get(entry);
        if (person === undefined) {
            person = playerIdOf(entry.userUuid);
            this.entryPeople.set(entry, person);
        }
        return person;
    }

    /**
     * Takes out of a memory just loaded from Orbit everything this person forgot: what Orbit has not taken yet, and what it
     * took before (a restored archive or an older copy can bring it back). A thing that came back after Orbit had taken the
     * forget is told to Orbit again, so Orbit keeps it gone too.
     */
    private dropRecordedForgets(botId: string, memory: BotPlayerMemory, userUuid: string | undefined = memory.userUuid): void {
        if (!userUuid || (this.unreportedItemForgets.size === 0 && this.forgottenLedger.size === 0)) return;
        const keys = new Set<string>();
        const at = new Map<string, number>();
        const note = (itemKey: string, since: number) => {
            keys.add(itemKey);
            const seen = at.get(itemKey);
            // 0 is "whenever it was said": nothing later can put that back
            at.set(itemKey, since <= 0 || seen === 0 ? 0 : Math.max(since, seen ?? 0));
        };
        const person = playerIdOf(userUuid);
        for (const entry of this.unreportedItemForgets.values()) if (entry.botId === botId && this.personIdOfEntry(entry) === person) note(entry.itemKey, entry.since);
        const returned: ForgottenItem[] = [];
        for (const entry of this.forgottenLedger.values()) {
            if (entry.botId !== botId || this.personIdOfEntry(entry) !== person) continue;
            note(entry.itemKey, entry.since);
            returned.push(entry);
        }
        if (keys.size === 0) return;
        // What is there now that must go, found before it is dropped
        const back = new Set(
            memoryItemsOf(memory)
                .filter((item) => keys.has(item.id) && !(at.get(item.id)! > 0 && item.at !== null && item.at > at.get(item.id)!))
                .map((item) => item.id)
        );
        dropItems(memory, keys, at);
        // What is owed already, as the latest ask, is not told twice, whichever id it is owed under; Orbit is told the latest time of all
        const owed = new Set<string>();
        for (const entry of this.unreportedItemForgets.values()) if (entry.botId === botId && this.personIdOfEntry(entry) === person && entry.since === at.get(entry.itemKey)) owed.add(entry.itemKey);
        for (const entry of returned) {
            if (!back.has(entry.itemKey) || !entry.kind || owed.has(entry.itemKey)) continue;
            owed.add(entry.itemKey);
            console.warn(`[PersistentMemory] A thing forgotten by a person came back from Orbit for bot ${botId}; dropped again and Orbit told again`);
            void this.keepToReport({ botId: entry.botId, userUuid: entry.userUuid, itemKey: entry.itemKey, kind: entry.kind!, since: at.get(entry.itemKey)! });
        }
    }

    /**
     * Writes what changed in the waiting list and the ledger to the shared store, so a restart or a redeploy does not lose it and the
     * other bot servers see it. True when there is no store to write to, or it was written; false when it could not be (what is
     * waiting is still kept here and written on the next try).
     */
    private persistUnreported(): Promise<boolean> {
        const run = this.queueWriting.then(() => this.writeQueueChanges());
        this.queueWriting = run;
        return run;
    }

    private async writeQueueChanges(): Promise<boolean> {
        const store = this.forgetQueue;
        if (!store) return true;
        await this.forgetQueueReady;
        // No shared store at all: nothing can be written, so these are kept in this process only, and it is said so (not "kept for good")
        if (store.inUse && !store.inUse()) return false;
        const changes: ForgetQueueChanges = { pending: { put: [], del: [], refuse: [] }, ledger: { put: [], del: [] } };
        const sent = { pending: new Map<string, { json: string; since: number }>(), ledger: new Map<string, { json: string; since: number }>() };
        const diff = <T extends { botId: string; userUuid: string; itemKey: string; since: number }>(
            now: ReadonlyMap<string, T>,
            synced: ReadonlyMap<string, { json: string; since: number }>,
            into: { put: T[]; del: ForgetQueueRemoval[]; refuse?: T[] },
            record: Map<string, { json: string; since: number }>,
            maybe: Map<string, { since: number }>
        ) => {
            for (const [key, entry] of now) {
                const json = JSON.stringify(entry);
                const was = synced.get(key);
                if (was?.json !== json) {
                    // Only the time Orbit began refusing it changed: that is written to an entry that is still there, never creating one another server saw Orbit take
                    const sameAsk = was && into.refuse && JSON.stringify({ ...JSON.parse(was.json), refusedSince: undefined }) === JSON.stringify({ ...entry, refusedSince: undefined });
                    (sameAsk ? into.refuse : into.put)!.push(entry);
                    record.set(key, { json, since: entry.since });
                }
            }
            // 0 is "whenever it was said", the latest of all
            const later = (a: number, b: number) => ((a === 0 ? Infinity : a) >= (b === 0 ? Infinity : b) ? a : b);
            // A put that was never answered may have been applied: what is no longer held is removed too, as the later of the two asks (the removal is a harmless nothing if it never was)
            for (const [key, was] of synced) if (!now.has(key)) into.del.push({ key, since: maybe.has(key) ? later(was.since, maybe.get(key)!.since) : was.since });
            for (const [key, was] of maybe) if (!now.has(key) && !synced.has(key)) into.del.push({ key, since: was.since });
        };
        diff<PendingItemForget>(this.unreportedItemForgets, this.queueSynced.pending, changes.pending, sent.pending, this.queueMaybe.pending);
        diff<ForgottenItem>(this.forgottenLedger, this.queueSynced.ledger, changes.ledger, sent.ledger, this.queueMaybe.ledger);
        if (changes.pending.put.length + changes.pending.del.length + (changes.pending.refuse?.length ?? 0) + changes.ledger.put.length + changes.ledger.del.length === 0) return true;
        try {
            await store.write(changes);
        } catch (error) {
            console.warn(`[PersistentMemory] Could not write the waiting forgets to the shared store: ${error instanceof Error ? error.message : String(error)}`);
            // The write may have reached the store before it failed or timed out: what it put is not taken as written (it is put again), but is remembered as possibly there
            for (const [key, one] of sent.pending) this.queueMaybe.pending.set(key, { since: one.since });
            for (const [key, one] of sent.ledger) this.queueMaybe.ledger.set(key, { since: one.since });
            // Tried again on the timer, even when nothing is owed to Orbit (a ledger entry alone must not be lost to a restart)
            this.queueDirty = true;
            this.armUnreportedRetry();
            return false;
        }
        this.queueDirty = false;
        for (const [key, one] of sent.pending) this.queueSynced.pending.set(key, one);
        for (const [key, one] of sent.ledger) this.queueSynced.ledger.set(key, one);
        for (const one of changes.pending.del) this.queueSynced.pending.delete(one.key);
        for (const one of changes.ledger.del) this.queueSynced.ledger.delete(one.key);
        // What was answered is known now: written (kept in the synced list) or removed
        for (const key of sent.pending.keys()) this.queueMaybe.pending.delete(key);
        for (const key of sent.ledger.keys()) this.queueMaybe.ledger.delete(key);
        for (const one of changes.pending.del) this.queueMaybe.pending.delete(one.key);
        for (const one of changes.ledger.del) this.queueMaybe.ledger.delete(one.key);
        return true;
    }

    /**
     * Keeps this forget in the ledger (a later ask for the same thing moves it later, never earlier), under the person's saved
     * id: the game may name them by their email and Orbit by the saved id, and that is one forget, not two.
     */
    private ledgerForget(item: ForgottenItem): void {
        const userUuid = playerIdOf(item.userUuid);
        const mapKey = `${item.botId}|${userUuid}|${item.itemKey}`;
        const before = this.forgottenLedger.get(mapKey);
        const since = item.since <= 0 || before?.since === 0 ? 0 : Math.max(item.since, before?.since ?? 0);
        const kind = item.kind ?? before?.kind;
        this.forgottenLedger.delete(mapKey);
        this.forgottenLedger.set(mapKey, { botId: item.botId, userUuid, itemKey: item.itemKey, ...(kind ? { kind } : {}), since });
        this.capLedger();
    }

    /**
     * A safety limit nobody sees: past it the oldest are no longer remembered, so the file cannot grow without end. The oldest is the one the
     * shared store lets go first too: the earliest time, and "whenever it was said" (0) counts as the latest of all, so it is kept longest.
     */
    private capLedger(): void {
        const over = this.forgottenLedger.size - MAX_FORGOTTEN_ITEMS;
        if (over <= 0) return;
        // Ranked once, however far over it is (a scan for the oldest on every step would be quadratic); equal ranks keep their order of entry
        const ranked = Array.from(this.forgottenLedger, ([key, entry]) => ({ key, rank: entry.since === 0 ? Infinity : entry.since }));
        ranked.sort((a, b) => (a.rank === b.rank ? 0 : a.rank < b.rank ? -1 : 1));
        for (const { key } of ranked.slice(0, over)) this.letGo(this.forgottenLedger, key);
        console.warn(`[PersistentMemory] Too many forgotten things kept; letting the ${over} oldest go`);
    }

    /**
     * Forget every record of this Brick's forgotten things, for when the Brick itself is deleted for good: they are keys
     * and times, never words, but nothing is kept about a Brick that no longer exists.
     */
    purgeForgottenFor(botId: string): void {
        let changed = false;
        for (const map of [this.unreportedItemForgets, this.forgottenLedger] as Array<Map<string, { botId: string; since: number }>>) {
            for (const [key, entry] of map) {
                if (entry.botId === botId) {
                    this.letGo(map, key);
                    changed = true;
                }
            }
        }
        if (changed) void this.persistUnreported();
        for (const key of [...this.claims.keys()]) if (key.startsWith(`${botId}_`)) this.noLongerHeld(key, true);
    }

    /**
     * Says whether a Forget reaches this person (all of them, or one thing) from now until `done` is called (game #2277): for words
     * that are written down only after a wait, so a Forget in between is not undone by them.
     */
    watchForgets(botId: string, userUuid: string): { happened: () => boolean; done: () => void } {
        // Every way a Forget arrives moves this count, one read from the shared store included
        const since = this.forgetCount;
        return { happened: () => this.forgottenSince(botId, userUuid, since), done: () => undefined };
    }

    /**
     * Drop forgotten people from everything held in memory: what is active, what was loaded for them to join later,
     * and any save still waiting. Orbit has already deleted them and skipped them in the save it just answered, so
     * after this the bot does not remember them and nothing saves them again. Someone who is still talking to the
     * bot starts fresh from their next message.
     */
    forget(botId: string, notice: MemoryForgetNotice): void {
        // It can come with the answer to a save an old turn started: what the number holds now is dropped all the same
        ConversationMemory.outsideTurns(() => this.dropForgotten(botId, notice));
        // Every Forget with an id in this notice gets reported, the new ones and the ones a lost report left behind
        if (!notice.rows || notice.rows.length === 0) return;
        const ids = notice.rows.map((row) => row.id);
        // Not reported while a copy of theirs may still lie in the store: the next server would bring it back
        if (this.toDrop.length === 0) this.reportForgotten(botId, ids);
        else {
            void this.dropHeld().then((clear) => {
                if (clear) this.reportForgotten(botId, ids);
            });
        }
    }

    /**
     * Drop things a person forgot one at a time (#2003) from everything held for them: what is active, what was loaded
     * for them to join later and any save still waiting, with what was built from each. A thing is dropped once per
     * Forget (Orbit repeats it until we report it), and a thing the person said again after they forgot it stays.
     * Reported to Orbit when done, which stops it being repeated.
     */
    forgetItems(botId: string, items: ItemForgetNotice[]): void {
        const now = Date.now();
        const fresh = items.filter((item) => !this.appliedForgets.has(`${botId}|item:${item.id}`));
        const byPerson = new Map<string, { keys: Set<string>; at: Map<string, number> }>();
        for (const item of fresh) {
            const person = playerIdOf(item.userUuid);
            const one = byPerson.get(person) ?? { keys: new Set<string>(), at: new Map<string, number>() };
            one.keys.add(item.itemKey);
            // A forget with no time (0) takes the thing whenever it was said, and no other forget of it can put that back
            const seen = one.at.get(item.itemKey);
            one.at.set(item.itemKey, item.at <= 0 || seen === 0 ? 0 : Math.max(item.at, seen ?? 0));
            byPerson.set(person, one);
            this.appliedForgets.set(`${botId}|item:${item.id}`, now + PersistentMemory.FORGET_UNREPORTED_KEEP_MS);
            // Orbit keeps this forget too, but a copy older than it can come back from Orbit later: it is dropped again then
            this.ledgerForget({ botId, userUuid: item.userUuid, itemKey: item.itemKey, since: item.at });
        }
        if (fresh.length > 0) void this.persistUnreported();
        if (byPerson.size > 0) {
            const at = ++this.forgetCount;
            for (const person of byPerson.keys()) this.lastForgetOf.set(`${botId}|${person}`, at);
            for (const seen of this.forgetsDuringLoad) seen.push({ botId, everyone: false, userUuids: new Set(), items: byPerson });
            const prefix = `${botId}_`;
            for (const [key, memory] of this.getAllMemories().entries()) {
                if (!key.startsWith(prefix)) continue;
                const one = byPerson.get(playerIdOf(this.personOf(key, memory)));
                if (one) dropItems(memory, one.keys, one.at);
            }
            for (const [key, memory] of this.loadedMemoriesByUuid) {
                const one = key.startsWith(prefix) ? byPerson.get(key.slice(prefix.length)) : undefined;
                if (one) dropItems(memory, one.keys, one.at);
            }
            for (const saving of this.beingSaved) {
                const one = saving.botId === botId ? byPerson.get(playerIdOf(saving.userUuid)) : undefined;
                if (one) dropItems(saving.memory, one.keys, one.at);
            }
            // A save waiting holds the memory itself; a copy kept for a save is dropped from too
            for (const [key, memory] of this.pendingSaves) {
                const one = key.startsWith(prefix) ? byPerson.get(playerIdOf(this.personOf(key, memory))) : undefined;
                if (one) dropItems(memory, one.keys, one.at);
            }
        }
        // Every Forget in this notice gets reported, the new ones and the ones a lost report left behind
        this.reportForgottenItems(botId, items.map((item) => ({ id: item.id, at: item.at })));
    }

    /** Who a memory is about: the uuid tracked for the chat, else the one it carries ("temp-<id>" until it is known). */
    private personOf(key: string, memory: BotPlayerMemory): string {
        // A turn's own copy, once its number is somebody else's, is about who it says, not who holds the number now
        if (this.pastTurn(key)?.held === memory) return memory.userUuid ?? '';
        return this.uuidTracking.get(key)?.userUuid ?? memory.userUuid ?? '';
    }

    protected override forgetsSoFar(): number {
        return this.forgetCount;
    }

    /**
     * A turn whose number was let go reads a copy of its own, which no Forget finds by number. It is not worked out which
     * things a Forget takes from it: any Forget of its person since the copy was last current leaves the turn an empty one.
     */
    protected override heldOf(turn: MemoryTurn): BotPlayerMemory | undefined {
        const held = turn.held;
        if (!held) return undefined;
        const botId = turn.key.slice(0, turn.key.lastIndexOf('_'));
        // It was current when the turn began, whatever an earlier turn last noted of it
        const since = Math.max(this.heldUpTo.get(held) ?? 0, turn.forgets);
        const forgotten = [held.userUuid, turn.holder.owner].some((who) => !!who && this.forgottenSince(botId, who, since));
        return forgotten ? this.beginHeld(turn) : held;
    }

    /** It begins after every Forget so far: none of them takes what the turn writes into it. */
    protected override beginHeld(turn: MemoryTurn): BotPlayerMemory {
        const held = super.beginHeld(turn);
        this.noteCurrent(held);
        return held;
    }

    /** What a turn reads while the number is still theirs has had every Forget so far applied to it. */
    protected override noteCurrent(memory: BotPlayerMemory): void {
        this.heldUpTo.set(memory, this.forgetCount);
    }

    override forgottenAfter(botId: string, userUuid: string, mark: number): boolean {
        return this.forgottenSince(botId, userUuid, mark);
    }

    private noteForgetOf(botId: string, userUuid: string): void {
        this.lastForgetOf.set(`${botId}|${playerIdOf(userUuid)}`, ++this.forgetCount);
    }

    /** Whether this person, or everyone, has been forgotten (whole or one thing) since forgetsSoFar() answered `since`. */
    private forgottenSince(botId: string, userUuid: string, since: number): boolean {
        return ['*', playerIdOf(userUuid)].some((who) => (this.lastForgetOf.get(`${botId}|${who}`) ?? 0) > since);
    }

    protected override ownerOf(key: string): string | undefined {
        return this.uuidTracking.get(key)?.userUuid ?? super.ownerOf(key);
    }

    protected override loggedOf(key: string): boolean | undefined {
        return this.uuidTracking.get(key)?.isLogged;
    }

    /** The connection that gave this number has ended: what the person said is kept with them, and the number is nobody's. */
    override release(botId: string, playerId: number): void {
        // Whatever led here, it is the number as it is now that is let go
        ConversationMemory.outsideTurns(() => {
            this.releaseSlot(botId, playerId);
            this.uuidTracking.delete(`${botId}_${playerId}`);
        });
    }

    private reportForgottenItems(botId: string, forgets: Array<{ id: string; at: number }>): void {
        if (this.handedOver) return;
        const fresh = forgets.filter((one) => !this.reporting.has(`${botId}|item:${one.id}`));
        if (fresh.length === 0) return;
        const pending = fresh.map((one) => one.id);
        for (const id of pending) this.reporting.add(`${botId}|item:${id}`);
        this.memoryStorage
            .acknowledgeItemForgets(botId, fresh)
            .then((reported) => {
                if (!reported) return;
                const keepUntil = Date.now() + PersistentMemory.FORGET_REPEAT_WINDOW_MS;
                for (const id of pending) {
                    if (this.appliedForgets.has(`${botId}|item:${id}`)) this.appliedForgets.set(`${botId}|item:${id}`, keepUntil);
                }
            })
            .catch(() => undefined)
            .finally(() => {
                for (const id of pending) this.reporting.delete(`${botId}|item:${id}`);
            });
    }

    /**
     * A person asked the bot to forget these things in the chat ("forget that"): they are dropped from memory now, with
     * what was built from them, and Orbit is told by key so it keeps them gone whatever it has saved. Returns how many
     * things went.
     */
    async forgetThings(botId: string, playerId: number, keys: ReadonlySet<string>, kinds: ReadonlyMap<string, string>): Promise<number> {
        return (await this.forgetThingsReported(botId, playerId, keys, kinds)).went;
    }

    /**
     * As forgetThings, and how many of the things Orbit has not taken yet. Those are kept in the shared store and told to Orbit
     * again until it takes them, also after a restart or a redeploy and from any bot server; `durable` is false when the shared
     * store could not be written just now, which is when what is waiting could still be lost to a restart.
     */
    async forgetThingsReported(botId: string, playerId: number, keys: ReadonlySet<string>, kinds: ReadonlyMap<string, string>): Promise<{ went: number; waiting: number; durable: boolean }> {
        const memory = this.getMemory(botId, playerId);
        if (!memory || keys.size === 0) return { went: 0, waiting: 0, durable: true };
        // Their saved id, so what waits for Orbit is never kept under an email
        const userUuid = playerIdOf(this.personOf(`${botId}_${playerId}`, memory));
        const removed = dropItems(memory, keys);
        this.lastForgetOf.set(`${botId}|${userUuid}`, ++this.forgetCount);
        // The snapshots of this person are dropped from too, so joining again does not bring a thing back
        const snapshot = this.loadedMemoriesByUuid.get(savedKey(botId, userUuid));
        if (snapshot) dropItems(snapshot, keys);
        for (const [key, other] of this.getAllMemories()) {
            if (key.startsWith(`${botId}_`) && other !== memory && samePerson(this.personOf(key, other), userUuid)) dropItems(other, keys);
        }
        // A save waiting may hold a copy that is no longer the active memory: it is dropped from too, or a later flush saves the thing again
        for (const [key, waiting] of this.pendingSaves) {
            if (key.startsWith(`${botId}_`) && waiting !== memory && samePerson(this.personOf(key, waiting), userUuid)) dropItems(waiting, keys);
        }
        for (const saving of this.beingSaved) {
            if (saving.botId === botId && saving.memory !== memory && samePerson(saving.userUuid, userUuid)) dropItems(saving.memory, keys);
        }
        // Memories being loaded for this bot right now were read before this: they are told
        for (const seen of this.forgetsDuringLoad) {
            seen.push({ botId, everyone: false, userUuids: new Set(), items: new Map([[playerIdOf(userUuid), { keys: new Set(keys), at: new Map() }]]) });
        }
        // A person who is not known to Orbit yet (no uuid) has nothing there to forget
        let waiting = 0;
        let durable = true;
        if (!userUuid.startsWith('temp-') && this.memoryStorage.canTellOrbit()) {
            const askedAt = Date.now();
            // Written down BEFORE Orbit is told, and before the person is told it is forgotten: a crash from here on still leaves it to be sent
            for (const itemKey of keys) this.recordForget({ botId, userUuid, itemKey, kind: kinds.get(itemKey) ?? 'fact', since: askedAt });
            // Without a shared store there is nothing to wait for (and nothing that could be lost to a restart there)
            if (this.forgetQueue && !(await this.persistUnreported())) durable = false;
            const taken = await Promise.all(
                [...keys].map((itemKey) => this.memoryStorage.reportForgottenItem(botId, userUuid, itemKey, kinds.get(itemKey) ?? 'fact', askedAt))
            );
            let changed = false;
            [...keys].forEach((itemKey, index) => {
                if (!taken[index]) {
                    waiting++;
                    return;
                }
                // Orbit took it: it is no longer owed (unless it was asked again meanwhile, which carries a later time)
                const mapKey = `${botId}|${userUuid}|${itemKey}`;
                if (this.unreportedItemForgets.get(mapKey)?.since === askedAt) {
                    this.letGo(this.unreportedItemForgets, mapKey);
                    changed = true;
                }
            });
            if (changed) void this.persistUnreported();
            if (waiting > 0) this.armUnreportedRetry();
        }
        if (removed > 0) this.scheduleDebouncedSave(botId, playerId);
        return { went: removed, waiting, durable };
    }

    /** Orbit did not take this forget: keep it, and tell Orbit again soon. */
    private keepToReport(entry: { botId: string; userUuid: string; itemKey: string; kind: string; since?: number; first?: number }): Promise<boolean> {
        this.recordForget(entry);
        this.armUnreportedRetry();
        return this.persistUnreported();
    }

    /** Notes this forget as owed to Orbit, and in the ledger. It is written to the shared store by `persistUnreported`. */
    private recordForget(entry: { botId: string; userUuid: string; itemKey: string; kind: string; since?: number; first?: number }): void {
        const userUuid = playerIdOf(entry.userUuid);
        const mapKey = `${entry.botId}|${userUuid}|${entry.itemKey}`;
        const before = this.unreportedItemForgets.get(mapKey);
        const now = Date.now();
        // "since" is when the person last asked for it to go, and is what Orbit is told: a later ask must not be reported as
        // an earlier one, or what they said in between would be kept. "first" is when it was first owed.
        // 0 means "whenever it was said": it is the latest of all and stays 0 (as in the ledger), never turned into a time
        const asked = entry.since ?? now;
        const since = asked === 0 || before?.since === 0 ? 0 : Math.max(asked, before?.since ?? 0);
        this.unreportedItemForgets.delete(mapKey);
        this.unreportedItemForgets.set(mapKey, { ...entry, userUuid, since, first: before?.first ?? entry.first ?? entry.since ?? now });
        this.ledgerForget({ botId: entry.botId, userUuid, itemKey: entry.itemKey, kind: entry.kind, since });
        // Nothing waiting for Orbit is ever let go for size: it can only be as many as the things people had remembered
    }

    /** Try the forgets Orbit has not taken again soon, once (a timer already running is left alone). */
    private armUnreportedRetry(): void {
        if (this.unreportedRetryTimer) return;
        this.unreportedRetryTimer = setTimeout(() => {
            this.unreportedRetryTimer = null;
            void this.reportUnreportedForgets();
        }, PersistentMemory.UNREPORTED_RETRY_MS);
        this.unreportedRetryTimer.unref?.();
    }

    /** Tell Orbit again every forget it has not yet taken (for one bot, or for all). Those it takes now are let go. */
    private async reportUnreportedForgets(botId?: string): Promise<void> {
        // Without the token to tell Orbit nothing can be told (and nothing may be let go as if it were): kept, and tried again
        if (!this.memoryStorage.canTellOrbit()) {
            if (this.unreportedItemForgets.size > 0) this.armUnreportedRetry();
            return;
        }
        const waiting = [...this.unreportedItemForgets].filter(([, entry]) => !botId || entry.botId === botId);
        let changed = false;
        await Promise.all(
            waiting.map(async ([mapKey, entry]) => {
                const { taken, status } = await this.memoryStorage.reportForgottenItemOutcome(entry.botId, entry.userUuid, entry.itemKey, entry.kind, entry.since);
                // A later ask for the same thing may have been kept while Orbit was answering (it carries a later time): only the
                // ask Orbit just answered is let go. Compared by that time, not by the object, which a re-arming may have copied.
                // One Orbit has not taken is kept however long that takes (it is let go only when Orbit refuses it for good, which
                // reads as taken here), so a long outage never leaves a saved thing free to come back.
                const current = this.unreportedItemForgets.get(mapKey);
                const own = current?.since === entry.since;
                // Orbit that keeps answering "no" to the request itself (a 4xx other than "slow down") is let go after a long
                // time of that, counted from the first refusal: an outage (no answer, or a 5xx) never counts, and ends the count.
                const refused = status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
                let refusedForLong = false;
                if (!taken && own && current) {
                    if (refused) {
                        const from = current.refusedSince ?? Date.now();
                        refusedForLong = Date.now() - from > PersistentMemory.CLIENT_ERROR_GIVE_UP_MS;
                        if (current.refusedSince === undefined) {
                            this.unreportedItemForgets.set(mapKey, { ...current, refusedSince: from });
                            changed = true;
                        }
                    } else if (current.refusedSince !== undefined) {
                        const { refusedSince: _ended, ...rest } = current;
                        this.unreportedItemForgets.set(mapKey, rest);
                        changed = true;
                    }
                }
                if (refusedForLong) console.warn(`[PersistentMemory] Orbit has refused a forget for bot ${entry.botId} (HTTP ${status}) for over a week; letting it go`);
                if ((taken || refusedForLong) && own) {
                    this.letGo(this.unreportedItemForgets, mapKey);
                    changed = true;
                }
            })
        );
        // Also writes what could not be written before (the shared store was not reachable), now that this is tried again
        if (changed || this.forgetQueue) await this.persistUnreported();
        if (this.unreportedItemForgets.size > 0 || this.queueDirty) this.armUnreportedRetry();
    }

    private dropForgotten(botId: string, notice: MemoryForgetNotice): void {
        // Orbit repeats a Forget in every answer until we report it dropped (#493; an older Orbit for a minute). Applied
        // each time, it would wipe what the bot learned since from someone who kept talking, so each one is applied
        // once: by its id when Orbit sends one (a second Forget of the same person is a new id), otherwise by who it names.
        const now = Date.now();
        for (const [key, keepUntil] of this.appliedForgets) {
            if (now > keepUntil) this.appliedForgets.delete(key);
        }

        const isNew = (key: string) => !this.appliedForgets.has(`${botId}|${key}`);
        let everyone: boolean;
        let userUuids: string[];
        if (notice.rows && notice.rows.length > 0) {
            const rows = notice.rows.filter((row) => isNew(`row:${row.id}`));
            everyone = rows.some((row) => row.userUuid === null);
            userUuids = rows.flatMap((row) => (row.userUuid === null ? [] : [row.userUuid]));
            for (const row of rows) this.appliedForgets.set(`${botId}|row:${row.id}`, now + PersistentMemory.FORGET_UNREPORTED_KEEP_MS);
        } else {
            everyone = notice.everyone && isNew('*');
            userUuids = notice.userUuids.filter((uuid) => isNew(`uuid:${uuid}`));
            if (everyone) this.appliedForgets.set(`${botId}|*`, now + PersistentMemory.FORGET_REPEAT_WINDOW_MS);
            for (const uuid of userUuids) this.appliedForgets.set(`${botId}|uuid:${uuid}`, now + PersistentMemory.FORGET_REPEAT_WINDOW_MS);
        }
        if (!everyone && userUuids.length === 0) return;

        this.heardWhileTaking?.push({ botId, notice });
        const prefix = `${botId}_`;
        const forgotten = new Set(userUuids.map(playerIdOf));
        for (const seen of this.forgetsDuringLoad) seen.push({ botId, everyone, userUuids: forgotten, items: new Map() });
        const at = ++this.forgetCount;
        for (const who of everyone ? ['*', ...forgotten] : forgotten) this.lastForgetOf.set(`${botId}|${who}`, at);
        // Noted only for a save that is under way: one that begins later already comes after this Forget
        if (this.savesAsking > 0) {
            if (everyone) this.forgottenAt.set(`${botId}|*`, at);
            for (const userUuid of forgotten) this.forgottenAt.set(`${botId}|${userUuid}`, at);
        }
        const isForgotten = (userUuid: string | undefined) => everyone || (!!userUuid && forgotten.has(playerIdOf(userUuid)));

        for (const [key, memory] of this.getAllMemories().entries()) {
            if (!key.startsWith(prefix)) continue;
            // A memory made before the person's uuid was known still says "temp-<playerId>": the tracked uuid counts too
            if (!isForgotten(memory.userUuid) && !isForgotten(this.uuidTracking.get(key)?.userUuid)) continue;
            this.clearMemory(botId, Number(key.slice(prefix.length)));
            const timer = this.debounceTimers.get(key);
            if (timer) clearTimeout(timer);
            this.debounceTimers.delete(key);
            this.pendingSaves.delete(key);
        }
        // A save still to be sent holds its snapshot apart from the active memory, which the cleanup of old memories may have let go:
        // the person is found by who they are, not only by a memory that is still there
        for (const [key, tracked] of this.uuidTracking) {
            if (!key.startsWith(prefix) || !isForgotten(tracked.userUuid) || this.getAllMemories().has(key)) continue;
            // A save still waiting on its timer holds the old snapshot apart too: it would be written over the Forget when the timer fires
            const waiting = this.debounceTimers.get(key);
            if (waiting) clearTimeout(waiting);
            this.debounceTimers.delete(key);
            this.pendingSaves.delete(key);
        }

        for (const key of Array.from(this.loadedMemoriesByUuid.keys())) {
            if (key.startsWith(prefix) && isForgotten(key.slice(prefix.length))) {
                this.loadedMemoriesByUuid.delete(key);
            }
        }
        for (const known of [this.inOrbit, this.heldOfKnown, this.heldFromRead, this.behind]) {
            for (const key of [...known]) if (key.startsWith(prefix) && isForgotten(key.slice(prefix.length))) known.delete(key);
        }
        for (const key of [...this.filesHeld.keys()]) if (key.startsWith(prefix) && isForgotten(key.slice(prefix.length))) this.filesHeld.delete(key);
        for (const key of [...this.claims.keys()]) if (key.startsWith(prefix) && isForgotten(key.slice(prefix.length))) this.noLongerHeld(key, true);
        // It is not sent any more (whileAsking), nor left for the next bot server
        for (const saving of [...this.beingSaved]) if (saving.botId === botId && isForgotten(saving.userUuid)) this.beingSaved.delete(saving);
    }

    /**
     * Tell Orbit these Forgets are dropped, so it stops skipping those people and removes the rows. Fire and forget: when
     * the report does not get through, Orbit keeps sending the Forget and the next answer that carries it reports again.
     * The dropped people are never wiped twice meanwhile, because the id stays in appliedForgets.
     */
    private reportForgotten(botId: string, ids: string[]): void {
        if (this.handedOver) return;
        const pending = ids.filter((id) => !this.reporting.has(`${botId}|${id}`));
        if (pending.length === 0) return;
        for (const id of pending) this.reporting.add(`${botId}|${id}`);
        this.memoryStorage
            .acknowledgeForgets(botId, pending)
            .then((reported) => {
                if (!reported) return;
                // Answers Orbit already sent may still carry the Forget: keep the id for a little, so it is not applied again
                const keepUntil = Date.now() + PersistentMemory.FORGET_REPEAT_WINDOW_MS;
                for (const id of pending) {
                    if (this.appliedForgets.has(`${botId}|row:${id}`)) this.appliedForgets.set(`${botId}|row:${id}`, keepUntil);
                }
            })
            .catch(() => undefined)
            .finally(() => {
                for (const id of pending) this.reporting.delete(`${botId}|${id}`);
            });
    }

    /**
     * What a look at a chat's saved greeting came to is written to every copy of this person's memory held here (the snapshot
     * kept for them, and their other active chats): whichever of them is saved or restored next knows it. A copy without the
     * greeting line this one holds is not told it is settled, so restoring from that copy looks the greeting up again.
     */
    setOpening(botId: string, playerId: number, roomId: string, state: 'settled' | 'owed', after?: number): void {
        super.setOpening(botId, playerId, roomId, state, after);
        const memory = this.getMemory(botId, playerId);
        if (!memory) return;
        const userUuid = this.personOf(`${botId}_${playerId}`, memory);
        const snapshot = this.loadedMemoriesByUuid.get(`${botId}_${userUuid}`);
        const greeted = (of: BotPlayerMemory) => new Set(of.conversationHistory.map((line) => line.openingOf));
        const mine = greeted(memory);
        for (const copy of [snapshot, ...this.otherMemories(botId, playerId, userUuid)]) {
            if (!copy) continue;
            const theirs = greeted(copy);
            const told = Object.entries(memory.relationship.openings ?? {}).map(
                ([room, one]) => [room, mine.has(room) && !theirs.has(room) ? { after: one.after } : one] as const
            );
            copy.relationship.openings = joinOpenings(copy.relationship.openings, Object.fromEntries(told));
        }
    }

    /**
     * Set UUID tracking info for a user (called by behaviors when user joins)
     * This allows memory saves to include userUuid and isGuest
     * NOW ALSO: Restores memory if it was loaded for this userUuid (lazy restoration)
     */
    setUserUuid(botId: string, playerId: number, userUuid: string, isLogged: boolean): void {
        const key = `${botId}_${playerId}`;
        // The game gives a number that was one person's to another (a room made again): first let go of what it held
        const before = this.uuidTracking.get(key);
        if (before && !samePerson(before.userUuid, userUuid)) this.releaseSlot(botId, playerId);
        this.uuidTracking.set(key, { userUuid, isLogged });
        this.noteOwner(key, userUuid, isLogged);
        
        // Check if we have a loaded memory for this userUuid (lazy restoration)
        const loadedMemoryKey = savedKey(botId, userUuid);
        let loadedMemory = this.loadedMemoriesByUuid.get(loadedMemoryKey);

        // If there's an active memory for this userUuid on a different playerId (another tab, or the person's
        // direct messages while they chat on the map), use that instead when it is more recently updated than the
        // cached snapshot. Also when there is no snapshot: someone who first met the bot in this process has none, and
        // their chat on the map must still be there when they send it a direct message.
        const others = this.otherMemories(botId, playerId, userUuid);
        // Known by any copy, known afterwards: the merge below takes one copy's relationship, which must not forget the rest
        let openings = joinOpenings(loadedMemory?.relationship.openings, ...others.map((other) => other.relationship.openings));
        if (others.length > 0) {
            const snapshot = loadedMemory;
            const freshest = others.reduce((a, b) => (b.lastUpdated > a.lastUpdated ? b : a));
            const base = freshest.lastUpdated > (snapshot?.lastUpdated || 0) ? freshest : snapshot!;
            // A copy, so neither the cached snapshot nor another chat changes with what follows
            loadedMemory = this.cloneMemory(base);
            // Lines from every chat of this person (and the snapshot), so none is lost when they have several
            for (const source of [snapshot, ...others]) {
                if (!source || source === base) continue;
                PersistentMemory.keepAllWork(loadedMemory, source);
                loadedMemory.conversationHistory = PersistentMemory.mergeHistories(
                    loadedMemory.conversationHistory,
                    source.conversationHistory ?? [],
                    this.historyLimit(botId)
                );
            }
        }
        
        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[PersistentMemory] setUserUuid called: botId=${botId}, playerId=${playerId}, userUuid=${userUuid}, isLogged=${isLogged}`);
            console.log(`[PersistentMemory] Available memories: ${Array.from(this.loadedMemoriesByUuid.keys()).join(', ') || 'none'}`);
            console.log(`[PersistentMemory] Looking for key: ${loadedMemoryKey}, found: ${loadedMemory ? 'YES' : 'NO'}`);
            if (loadedMemory) {
                console.log(`[PersistentMemory] Memory has ${loadedMemory.emotions?.wounds?.length || 0} wounds, familiarity: ${loadedMemory.emotions?.botEmotion?.familiarity || 0}`);
            }
        }
        
        if (loadedMemory) {
            // Check if existing active memory belongs to a different user (recycled playerId)
            const existing = this.getMemory(botId, playerId);
            if (existing && existing.userUuid && !samePerson(existing.userUuid, userUuid)) {
                // Distinguish between first-time UUID assignment (temp UUID from getOrCreateMemory
                // being replaced with actual UUID) vs a truly recycled playerId (a different user).
                // Temp UUIDs are set by ConversationMemory.getOrCreateMemory as `temp-{playerId}`.
                // For recycled playerIds we MUST clear the memory to prevent data leakage.
                const isFirstTimeAssignment = existing.userUuid.startsWith('temp-');
                if (!isFirstTimeAssignment) {
                    if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                        console.log(`[PersistentMemory] Recycled playerId ${playerId}: clearing stale memory for UUID ${existing.userUuid}, restoring for ${userUuid}`);
                    }
                    this.clearMemory(botId, playerId);
                }
            }

            // Restore memory to current playerId
            const existingOrNew = this.getMemory(botId, playerId);
            openings = joinOpenings(openings, existingOrNew?.relationship.openings);
            if (process.env.ENABLE_BOT_DEBUG === 'true') {
                const livePM = existingOrNew?.pendingMedia ?? [];
                const snapPM = loadedMemory.pendingMedia ?? [];
                console.log(`[PM-TRACE] before restore: liveLen=${livePM.length} liveUrls=[${livePM.map(p => p.url.substring(0, 60)).join(', ')}] snapLen=${snapPM.length} snapUrls=[${snapPM.map(p => p.url.substring(0, 60)).join(', ')}] histLen=${existingOrNew?.conversationHistory?.length ?? 0} existingUuid=${existingOrNew?.userUuid ?? 'none'}`);
            }
            if (existingOrNew) {
                // Whichever side wins below, a request already handed over stays known
                PersistentMemory.keepAllWork(loadedMemory, existingOrNew);
                PersistentMemory.keepAllWork(existingOrNew, loadedMemory);
                // Merge: keep current memory but restore loaded data (preserve any new messages)
                // Only restore if existing memory is empty (just joined, no conversation yet)
                const existingIsNew = existingOrNew.conversationHistory.length === 0;
                if (process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.log(`[PM-TRACE] restore branch: existingIsNew=${existingIsNew} histLen=${existingOrNew.conversationHistory.length} livePendingMedia=${existingOrNew.pendingMedia?.length ?? 0}`);
                }
                
                if (existingIsNew) {
                    // Replace with loaded memory (user just joined, no conversation yet)
                    Object.assign(existingOrNew, loadedMemory);
                    existingOrNew.playerId = playerId; // Update to current playerId
                } else {
                    // Merge: keep conversation history, merge emotions and personal info
                    // selectively so current session data is never erased by stale snapshot
                    existingOrNew.emotions = {
                        botEmotion: {
                            ...loadedMemory.emotions.botEmotion,
                            ...existingOrNew.emotions.botEmotion,
                        },
                        personEmotion: {
                            ...loadedMemory.emotions.personEmotion,
                            ...existingOrNew.emotions.personEmotion,
                        },
                        wounds: existingOrNew.emotions.wounds.length > 0
                            ? existingOrNew.emotions.wounds
                            : loadedMemory.emotions.wounds,
                        recentSentiment: existingOrNew.emotions.recentSentiment || loadedMemory.emotions.recentSentiment,
                        lastEmotionUpdate: existingOrNew.emotions.lastEmotionUpdate,
                    };
                    // Personal info: what they said before they were known stands over what was kept, and nothing kept is lost to it.
                    // Each thing keeps the place (#1993) and the time (#2003) it was said, from whichever side it is taken. Told again who
                    // they are, there is nothing to put together: what is held went on from what was kept
                    if (!before) existingOrNew.personalInfo = joinPersonalInfo(existingOrNew.personalInfo, loadedMemory.personalInfo);
                    // Relationship: take the best of both (max conversations, earliest firstMet, latest lastMet)
                    existingOrNew.relationship = {
                        ...loadedMemory.relationship,
                        totalConversations: Math.max(existingOrNew.relationship.totalConversations, loadedMemory.relationship.totalConversations),
                        totalMessages: Math.max(existingOrNew.relationship.totalMessages, loadedMemory.relationship.totalMessages),
                        firstMet: Math.min(existingOrNew.relationship.firstMet, loadedMemory.relationship.firstMet),
                        lastMet: Math.max(existingOrNew.relationship.lastMet, loadedMemory.relationship.lastMet),
                        importantEvents: existingOrNew.relationship.importantEvents.length > 0
                            ? existingOrNew.relationship.importantEvents
                            : loadedMemory.relationship.importantEvents,
                    };
                    // Keep the current conversation and add what was said elsewhere since (on the map or in direct
                    // messages), so memory follows the person, not the chat
                    existingOrNew.conversationHistory = PersistentMemory.mergeHistories(
                        existingOrNew.conversationHistory,
                        loadedMemory.conversationHistory ?? [],
                        Math.max(this.historyLimit(botId), existingOrNew.maxHistorySize || 0)
                    );
                }
            } else {
                // Create new memory with loaded data
                super.addMessage(botId, playerId, '', 'person');
                const newMemory = this.getMemory(botId, playerId);
                if (newMemory) {
                    Object.assign(newMemory, loadedMemory);
                    newMemory.playerId = playerId; // Update to current playerId
                    // Remove dummy message
                    if (newMemory.conversationHistory.length > 0 && 
                        newMemory.conversationHistory[0]?.message === '') {
                        newMemory.conversationHistory.shift();
                    }
                }
            }
            
            // Store a snapshot in cache (not the live reference) so subsequent reconnects
            // within the same bot session get the latest data, without sharing mutable state
            const restoredMemory = this.getMemory(botId, playerId);
            if (restoredMemory) {
                if (openings) restoredMemory.relationship.openings = openings;
                this.loadedMemoriesByUuid.set(loadedMemoryKey, this.cloneMemory(restoredMemory));
                this.noteShared(`${botId}_${playerId}`, restoredMemory);
                this.shareInfo(botId, playerId);
            }
            if (process.env.ENABLE_BOT_DEBUG === 'true') {
                const afterRestore = this.getMemory(botId, playerId);
                const afterPM = afterRestore?.pendingMedia ?? [];
                console.log(`[PM-TRACE] after restore: pendingMediaLen=${afterPM.length} urls=[${afterPM.map(p => p.url.substring(0, 60)).join(', ')}] existingIsNew=${afterRestore?.conversationHistory?.length === 0} snapshotStored=${!!restoredMemory}`);
            }
            
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[PersistentMemory] ✅ Restored memory for userUuid ${userUuid} to playerId ${playerId}`);
            }
        } else {
            // No pre-loaded memory for this userUuid
            // Check if there's an existing active memory with a DIFFERENT UUID on this playerId
            // (recycled playerId scenario without pre-loaded memory)
            const existing = this.getMemory(botId, playerId);
            if (existing && existing.userUuid && !samePerson(existing.userUuid, userUuid)) {
                // Temp UUIDs are first-time assignments from getOrCreateMemory.
                // Only clear for truly recycled playerIds (real UUID from a different user).
                const isFirstTimeAssignment = existing.userUuid.startsWith('temp-');
                if (!isFirstTimeAssignment) {
                    if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                        console.log(`[PersistentMemory] Recycled playerId ${playerId}: clearing memory for UUID ${existing.userUuid}, new user ${userUuid} has no pre-loaded memory`);
                    }
                    this.clearMemory(botId, playerId);
                }
            }
        }
        
        // Also update the memory object if it exists (existing behavior)
        const memory = this.getMemory(botId, playerId);
        if (memory) {
            memory.userUuid = userUuid; // REQUIRED - update to actual UUID
            memory.isGuest = !isLogged;
        }
    }

    /**
     * A player number is about to belong to somebody else: what still waits to be saved for the one before goes out now,
     * under their own id, and nothing of theirs stays on the number. Called before the number is given away.
     */
    private releaseSlot(botId: string, playerId: number): void {
        const key = `${botId}_${playerId}`;
        const tracked = this.uuidTracking.get(key);
        const owner = tracked?.userUuid;
        const memory = this.getMemory(botId, playerId) ?? this.pendingSaves.get(key);
        // The copy kept of them may be what is saved later: it says whether they were signed in, as a save of theirs does
        if (tracked && memory) memory.isGuest = !tracked.isLogged;
        // They may be back before Orbit has this: what they come back to is what they left, not the older copy
        if (owner && memory && (memory.userUuid.startsWith('temp-') || samePerson(memory.userUuid, owner))) this.keepForReturn(botId, owner, memory);
        // It reads whose save this is before its first wait, so the next person cannot be taken for them
        if (this.pendingSaves.has(key)) void this.flushDebouncedSave(botId, playerId);
        const timer = this.debounceTimers.get(key);
        if (timer) clearTimeout(timer);
        this.debounceTimers.delete(key);
        this.clearMemory(botId, playerId);
        this.filesShared.delete(key);
        this.noteLetGo(key);
    }

    /**
     * What a person says about themselves in one chat is known in all of them: every copy of theirs takes it at once, so whichever is
     * saved or kept last has it, and a thing they changed or forgot is in none of them any more, not even as it was before.
     */
    private shareInfo(botId: string, playerId: number): void {
        const key = `${botId}_${playerId}`;
        const memory = this.getMemory(botId, playerId);
        const owner = memory && this.personOf(key, memory);
        // Someone not known yet has one copy, and a line that arrives after the connection ended goes into each (keepLateLine)
        if (!memory || !owner || owner.startsWith('temp-') || this.pastTurn(key)) return;
        const copies = new Set(this.activeOf(botId, owner));
        const kept = this.loadedMemoriesByUuid.get(savedKey(botId, owner));
        if (kept) copies.add(kept);
        for (const [name, waiting] of this.pendingSaves) {
            if (name.startsWith(`${botId}_`) && samePerson(this.personOf(name, waiting), owner)) copies.add(waiting);
        }
        for (const copy of copies) if (copy !== memory) copy.personalInfo = this.cloneMemory(memory).personalInfo;
    }

    override extractPersonalInfo(botId: string, playerId: number, message: string, where?: string | Heard, at: number = Date.now()): void {
        super.extractPersonalInfo(botId, playerId, message, where, at);
        this.shareInfo(botId, playerId);
    }

    private keepForReturn(botId: string, owner: string, memory: BotPlayerMemory): void {
        const key = savedKey(botId, owner);
        const kept = this.loadedMemoriesByUuid.get(key);
        // Never an empty one over what they had
        if (kept && memory.conversationHistory.length === 0) return;
        // Two chats of one person (two tabs) end one after the other: the newer copy stands, with the lines of both
        const [newer, older] = kept && kept.lastUpdated > memory.lastUpdated ? [kept, memory] : [memory, kept];
        const copy = { ...this.cloneMemory(newer), userUuid: owner };
        if (older) copy.conversationHistory = PersistentMemory.mergeHistories(copy.conversationHistory, older.conversationHistory, Math.max(this.historyLimit(botId), copy.maxHistorySize || 0));
        if (older) PersistentMemory.keepAllWork(copy, older);
        copy.pendingMedia = this.waitingFiles(botId, owner, newer, older ? [older] : []);
        // A thing forgotten since one of the two was written does not come back with its lines
        this.dropRecordedForgets(botId, copy, owner);
        this.loadedMemoriesByUuid.set(key, copy);
    }

    /**
     * Someone's number may lose its memory to make room while it is still theirs. The copies by person are never dropped:
     * they are read from Orbit only as a bot starts, so a person without one would begin blank, and the next save would
     * put that blank over everything Orbit has of them.
     */
    protected override beforeMakingRoom(key: string, memory: BotPlayerMemory): void {
        const owner = this.uuidTracking.get(key)?.userUuid;
        if (owner && (memory.userUuid.startsWith('temp-') || samePerson(memory.userUuid, owner))) this.keepForReturn(key.slice(0, key.lastIndexOf('_')), owner, memory);
    }

    protected override startingMemory(key: string, playerId: number): BotPlayerMemory {
        const owner = this.uuidTracking.get(key)?.userUuid;
        const kept = owner ? this.loadedMemoriesByUuid.get(savedKey(key.slice(0, key.lastIndexOf('_')), owner)) : undefined;
        if (kept) return { ...this.cloneMemory(kept), userUuid: owner!, playerId, lastUpdated: Date.now() };
        // Met for the first time and in two chats at once: what the other one learned is known here too
        const other = owner ? this.activeOf(key.slice(0, key.lastIndexOf('_')), owner)[0] : undefined;
        const blank = super.startingMemory(key, playerId);
        return other ? { ...blank, personalInfo: this.cloneMemory(other).personalInfo } : blank;
    }

    /** The turns that began a conversation after their number was let go: it is counted with the line that follows (keepLateLine). */
    private readonly startedLate = new WeakSet<MemoryTurn>();

    override startConversation(botId: string, playerId: number): void {
        super.startConversation(botId, playerId);
        const past = this.pastTurn(`${botId}_${playerId}`);
        if (past) this.startedLate.add(past);
    }

    /**
     * A line a person said before their number was let go, which only now reaches memory (a file of theirs was still being
     * read): it goes with them, wherever they are kept now. `held` is the turn's own copy, all there is of someone whose
     * first line this was. Nothing is kept of someone who has been forgotten meanwhile.
     */
    private keepLateLine(botId: string, owner: string, line: ConversationMessage, held: BotPlayerMemory, learn: boolean, started: boolean): void {
        const add = (memory: BotPlayerMemory) => {
            memory.conversationHistory = PersistentMemory.mergeHistories(memory.conversationHistory, [line], Math.max(this.historyLimit(botId), memory.maxHistorySize || 0));
            // It counts, with the conversation it began, and says what it says about them, as it did for the turn's own copy
            if (started) this.countConversation(memory, line.timestamp);
            memory.relationship.totalMessages++;
            memory.relationship.lastMet = Math.max(memory.relationship.lastMet, line.timestamp);
            if (learn) this.learnFrom(memory, withoutFileNotes(line.message), line.heard, line.timestamp);
            memory.lastUpdated = Date.now();
        };
        const key = savedKey(botId, owner);
        const snapshot = this.loadedMemoriesByUuid.get(key);
        if (snapshot) add(snapshot);
        const active = this.activeOf(botId, owner);
        active.forEach(add);
        if (active.length > 0) {
            this.scheduleDebouncedSave(botId, active.reduce((a, b) => (b.lastUpdated > a.lastUpdated ? b : a)).playerId);
            return;
        }
        if (!snapshot) this.keepForReturn(botId, owner, held);
        const kept = this.loadedMemoriesByUuid.get(key);
        if (kept) this.sendKept(botId, owner, kept);
    }

    /**
     * A file's short id can arrive after the chat that sent it has ended, when the line has been copied: every copy of its
     * person that holds the line takes the id, and what is kept of them is saved again.
     */
    override fileNoteNamer(botId: string, playerId: number): (note: string, named: string) => void {
        const nameLine = super.fileNoteNamer(botId, playerId);
        const line = this.lastPersonLine(botId, playerId);
        const memory = this.getMemory(botId, playerId);
        const past = this.pastTurn(`${botId}_${playerId}`);
        const owner = past ? past.holder.owner : memory && this.personOf(`${botId}_${playerId}`, memory);
        // Two lines can share a moment: which of them this one is, so that a copy's own takes the name
        const nth = line && memory ? Math.max(0, PersistentMemory.saidAt(memory, line).indexOf(line)) : 0;
        if (line) line[LINE_ID] ??= Symbol();
        return (note, named) => {
            const before = line?.message ?? '';
            nameLine(note, named);
            if (!line || !owner || owner.startsWith('temp-')) return;
            // This is the memory's own work, not the turn's that sent the file
            ConversationMemory.outsideTurns(() => this.nameCopies(botId, owner, { line, before, nth }, note, named));
        };
    }

    /** The person's lines of one moment, in the order kept. */
    private static saidAt(copy: BotPlayerMemory, line: ConversationMessage): ConversationMessage[] {
        return copy.conversationHistory.filter((other) => other.sender === 'person' && other.timestamp === line.timestamp);
    }

    private nameCopies(botId: string, owner: string, { line, before, nth }: { line: ConversationMessage; before: string; nth: number }, note: string, named: string): void {
        const holds = (copy: BotPlayerMemory) => {
            const same = PersistentMemory.saidAt(copy, line);
            if (same.includes(line)) return line.message.includes(named);
            // One line only: a copy of this very line, or where the copy came from Orbit, which knows no such ids, the one
            // that reads as this one did, in its own place before any other
            const inOrder = [...same.slice(nth, nth + 1), ...same].filter((other) => other[LINE_ID] === undefined);
            const its = same.find((other) => other[LINE_ID] === line[LINE_ID]) ?? inOrder.find((other) => other.message === line.message) ?? inOrder.find((other) => other.message === before) ?? inOrder.find((other) => other.message.includes(note));
            if (!its) return false;
            PersistentMemory.nameNote(its, note, named);
            return its.message.includes(named);
        };
        const snapshot = this.loadedMemoriesByUuid.get(savedKey(botId, owner));
        const inSnapshot = !!snapshot && holds(snapshot);
        const active = [...this.getAllMemories()].filter(([name, copy]) => name.startsWith(`${botId}_`) && samePerson(this.personOf(name, copy), owner)).map(([, copy]) => copy);
        const holding = active.filter(holds);
        // From their freshest copy, with the line of the others put in as it is sent: Orbit does not take an older one over a newer
        // Also where only what is kept holds it: that is put in too
        if (active.length > 0 && (holding.length > 0 || inSnapshot)) this.scheduleDebouncedSave(botId, active.reduce((a, b) => (b.lastUpdated > a.lastUpdated ? b : a)).playerId);
        // Nobody of theirs is on a number: what is kept of them is all there is to save
        if (active.length === 0 && inSnapshot) this.sendKept(botId, owner, snapshot!);
    }

    /** One save of what is kept of someone who is on no number. */
    private sendKept(botId: string, owner: string, kept: BotPlayerMemory): void {
        const wait = () => this.waitToSend(botId, owner);
        void this.send(botId, owner, { ...this.cloneMemory(kept), userUuid: owner }, 'periodic').then((taken) => (taken ? undefined : wait()), wait);
    }

    /** A save Orbit did not take: sent again later, from their copies as they are then. */
    private waitToSend(botId: string, userUuid: string): void {
        this.waitingForRead.set(savedKey(botId, userUuid), { botId, userUuid });
        this.armReadAgain();
    }

    /** Copies the last bot server held for a bot it had read: they are compared with Orbit's by age, not put on top of it. */
    private readonly heldFromRead = new Set<string>();
    /** The same of people Orbit had then: when it no longer has them, somebody forgot them while these copies waited. */
    private readonly heldOfKnown = new Set<string>();
    /** This server is stopping and has left copies for the next one: a Forget is that one's to report, with those copies to drop. */
    private handedOver = false;
    /** This server is stopping: nothing more is taken from the store. */
    private leaving = false;
    /** The Forgets this server heard while it looks into the store. */
    private heardWhileTaking: Array<{ botId: string; notice: MemoryForgetNotice }> | null = null;
    /** When this server fetched what the last one left. */
    private takenAt = 0;
    /** Looks into the store again while this server runs, and the look now under way. */
    private takeTimer: NodeJS.Timeout | null = null;
    private taking: Promise<void> | null = null;
    /**
     * What the last server left and this one holds: it stays in the store until Orbit has taken it or the person is
     * forgotten, so a server that stops in between loses nothing. One a server that left something of the person.
     */
    private readonly claims = new Map<string, HeldClaim[]>();
    private heldStore: HeldSaves | null = null;
    /** Claims that are no longer owed and still have to be taken out of the store. */
    private toDrop: HeldClaim[] = [];
    private dropping: Promise<boolean> | null = null;
    /**
     * How far Orbit's Forgets had been looked through for a copy taken from the store with nothing else of the person held:
     * said again when it is left for the next server, while this one has not heard from Orbit itself.
     */
    private readonly checkedTo = new Map<string, number>();

    /** `forgotten`: whatever lies there goes, also a newer copy the server before this one wrote as it stopped. */
    private noLongerHeld(key: string, forgotten = false, claims = this.claims.get(key)): void {
        if (!claims || claims.length === 0) return;
        const others = (this.claims.get(key) ?? []).filter((claim) => !claims.includes(claim));
        if (others.length > 0) this.claims.set(key, others);
        else this.claims.delete(key);
        this.toDrop.push(...claims.map((claim) => (forgotten ? { ...claim, raw: null } : claim)));
        void this.dropHeld();
    }

    /**
     * True once nothing that should be gone is left in the store. What could not be taken out is tried again later.
     * One try at a time, shared by all who ask: what is added while it runs goes with its next turn, and a try the store does
     * not answer is not made once more for each of them, as stopping waits for this.
     */
    private dropHeld(): Promise<boolean> {
        this.dropping ??= Promise.resolve().then(() => this.dropGone());
        return this.dropping;
    }

    private async dropGone(): Promise<boolean> {
        while (this.heldStore && this.toDrop.length > 0) {
            const claims = [...this.toDrop];
            try {
                await this.heldStore.drop(claims);
            } catch (error) {
                console.warn(`[PersistentMemory] Could not clear the memory the last bot server left: ${error instanceof Error ? error.message : 'unknown error'}`);
                this.armReadAgain();
                this.dropping = null;
                return false;
            }
            this.toDrop = this.toDrop.filter((claim) => !claims.includes(claim));
        }
        this.dropping = null;
        return true;
    }
    /** The people Orbit has a memory of, as far as this server knows. */
    private readonly inOrbit = new Set<string>();

    /** The people Orbit refused a save of, as it holds a copy that one did not come after: that copy goes under ours first. */
    private readonly behind = new Set<string>();

    /** The saves on their way to Orbit: shutting down waits for them. */
    private readonly sends = new Set<Promise<unknown>>();

    /** One save to Orbit, held to every Forget: the copy stays within a Forget's reach until it has gone. */
    private send(botId: string, userUuid: string, memory: BotPlayerMemory, saveType: 'periodic' | 'immediate'): Promise<boolean> {
        // A save is the memory's own work, not the turn's that led to it: its answer may carry a Forget for anybody
        if (this.getMemory(botId, memory.playerId) === memory) this.noteShared(`${botId}_${memory.playerId}`, memory);
        const sending = ConversationMemory.outsideTurns(() => this.sendNow(botId, userUuid, this.withEveryLine(botId, userUuid, memory), saveType));
        this.sends.add(sending);
        const over = () => void this.sends.delete(sending);
        void sending.then(over, over);
        return sending;
    }

    /**
     * Orbit keeps one copy of a person and a save replaces it: what one tab saves carries the lines of their other chats
     * too, and the files that wait in them, or the last tab to save would take those of the others out.
     */
    private withEveryLine(botId: string, userUuid: string, memory: BotPlayerMemory): BotPlayerMemory {
        const snapshot = this.loadedMemoriesByUuid.get(savedKey(botId, userUuid));
        const active = [...this.getAllMemories()].filter(([name, other]) => name.startsWith(`${botId}_`) && samePerson(this.personOf(name, other), userUuid));
        // Orbit has the files of each from here on: one that waits there no more was sent, and the next save leaves it out
        for (const [name, other] of active) this.noteShared(name, other);
        const others = [...active.map(([, other]) => other), ...(snapshot ? [snapshot] : [])];
        const max = Math.max(this.historyLimit(botId), memory.maxHistorySize || 0);
        let lines = memory.conversationHistory;
        for (const other of others) if (other !== memory) lines = PersistentMemory.mergeHistories(lines, other.conversationHistory, max);
        const files = this.waitingFiles(botId, userUuid, memory, others);
        // The whole of each file: how often and how lately it was tried may differ between the chats
        const handled = memory.relationship?.keptWork ?? [];
        const moreWork = others.some((other) => other.relationship?.keptWork?.some((id) => !handled.includes(id)));
        if (!moreWork && lines === memory.conversationHistory && JSON.stringify(files) === JSON.stringify(memory.pendingMedia ?? [])) return memory;
        const copy = { ...this.cloneMemory(memory), conversationHistory: lines.map((line) => ({ ...line })), pendingMedia: files };
        for (const other of others) PersistentMemory.keepAllWork(copy, other);
        return copy;
    }

    /** False only when Orbit was asked and did not take it. */
    private async sendNow(botId: string, userUuid: string, memory: BotPlayerMemory, saveType: 'periodic' | 'immediate'): Promise<boolean> {
        // Begun without what Orbit holds, this would replace it: the save waits until that has been read
        if (this.unread.has(botId)) {
            this.waitingForRead.set(savedKey(botId, userUuid), { botId, userUuid });
            await this.readAgain(botId);
            return true;
        }
        let taken = true;
        // Set when a newer save of theirs takes this one's place before it was sent: how that one ends is how this one did
        let replaced = false;
        let settle: (ok: boolean) => void = () => undefined;
        const saving: { botId: string; userUuid: string; memory: BotPlayerMemory; outcome: Promise<boolean>; replacedBy?: { outcome: Promise<boolean> } } = {
            botId,
            userUuid,
            memory,
            outcome: new Promise<boolean>((resolve) => (settle = resolve)),
        };
        this.beingSaved.add(saving);
        // An earlier save that Orbit was slow to answer holds less than one begun since, and must not land on top of it
        const key = savedKey(botId, userUuid);
        const previous = this.newestSave.get(key);
        if (previous) previous.replacedBy = saving;
        this.newestSave.set(key, saving);
        this.noteFiles(key, memory);
        const newest = () => this.newestSave.get(key) === saving;
        // And Orbit keeps whichever arrives last, so this one goes when the one under way has been answered
        const before = this.underWay.get(key);
        let answered: () => void = () => undefined;
        const mine = new Promise<void>((resolve) => (answered = resolve));
        this.underWay.set(key, mine);
        try {
            await this.whileAsking(botId, userUuid, async (stands) => {
                await this.reportUnreportedForgets(botId);
                // Only the send itself waits its turn: what Orbit is owed is told without waiting
                if (before) await before;
                // A Forget of the whole person that came while Orbit was being told is not written over by what this save holds
                if (!stands()) return;
                // Read first: sent again under a higher number, ours would be written over what Orbit holds
                if (this.behind.has(key) && !(await this.takeNewer(botId, userUuid))) {
                    taken = false;
                    return;
                }
                if (!stands()) return;
                const refused = () => void (stands() && this.behind.add(key));
                // What is found in the store from here on is not in this save
                const claims = this.claims.get(key) ?? [];
                if (!(await this.memoryStorage.saveMemory(botId, memory, saveType, () => stands() && newest(), refused))) {
                    // Not sent because it was forgotten meanwhile, or because a newer save goes in its place, is not a refusal
                    replaced = stands() && !newest();
                    taken = !stands() || !newest();
                    return;
                }
                // Its answer may have been that they were forgotten
                if (stands()) this.inOrbit.add(key);
                this.noLongerHeld(key, false, claims);

                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.log(`[PersistentMemory] Saved memory (${saveType}) for bot ${botId}, player ${memory.playerId}`);
                }
            });
        } catch (error) {
            settle(false);
            throw error;
        } finally {
            this.beingSaved.delete(saving);
            if (newest()) this.newestSave.delete(key);
            answered();
            if (this.underWay.get(key) === mine) this.underWay.delete(key);
        }
        // Asked only after this save let the line go: the newer one waits for it
        if (replaced && saving.replacedBy) taken = await saving.replacedBy.outcome;
        settle(taken);
        return taken;
    }

    /**
     * Override addMessage to add debounced save, immediate save for important changes, and AI analysis
     */
    addMessage(
        botId: string,
        playerId: number,
        message: string,
        sender: 'bot' | 'person',
        spaceName?: string,
        /** False for a line the system wrote in the person's turn: nothing is learned about them from it. */
        learn = true,
        arrived?: { heard: Heard | undefined },
        /** The line was made from a file review's notes: kept marked, so a later reply that reads it from the history is held to the same check. */
        fromReview = false
    ): void {
        // The number has been let go since this turn began: nothing is written under it. The person's own words stay
        // theirs; the rest of an unfinished answer is not kept
        const past = this.pastTurn(`${botId}_${playerId}`);
        if (past) {
            super.addMessage(botId, playerId, message, sender, spaceName, learn, arrived, fromReview);
            const line = past.held?.conversationHistory.at(-1);
            // A Forget since the turn began takes this line too: it was said before it
            const { held } = past;
            const owner = past.holder.owner;
            if (sender === 'person' && line && held && owner && !owner.startsWith('temp-') && !this.forgottenSince(botId, owner, past.forgets)) {
                // This is the memory's own work: the number the turn began on may be theirs again, and is saved as usual then
                ConversationMemory.outsideTurns(() => this.keepLateLine(botId, owner, line, held, learn, this.startedLate.delete(past)));
            }
            return;
        }

        // Get state before update
        const memory = this.getOrCreateMemory(botId, playerId);
        const oldEmotions = {
            personAnger: memory.emotions.personEmotion.anger,
            personHappiness: memory.emotions.personEmotion.happiness,
            botAnger: memory.emotions.botEmotion.anger,
            botHappiness: memory.emotions.botEmotion.happiness,
        };
        const oldPersonalInfo = {
            birthday: memory.personalInfo.birthday,
            name: memory.personalInfo.name,
            factsCount: memory.personalInfo.facts.size,
            preferencesCount: memory.personalInfo.preferences?.length || 0,
        };
        const oldImportantEventsCount = memory.relationship.importantEvents.length;

        // Call parent implementation (updates emotions, extracts personal info)
        super.addMessage(botId, playerId, message, sender, spaceName, learn, arrived, fromReview);

        // Get updated state
        const updatedMemory = this.getOrCreateMemory(botId, playerId);
        const newEmotions = updatedMemory.emotions;
        const newPersonalInfo = updatedMemory.personalInfo;
        const newImportantEventsCount = updatedMemory.relationship.importantEvents.length;

        // Check if emotions changed
        const emotionsChanged = (
            oldEmotions.personAnger !== newEmotions.personEmotion.anger ||
            oldEmotions.personHappiness !== newEmotions.personEmotion.happiness ||
            oldEmotions.botAnger !== newEmotions.botEmotion.anger ||
            oldEmotions.botHappiness !== newEmotions.botEmotion.happiness
        );

        // Check if personal info changed (birthday, name, facts, preferences, important events)
        const personalInfoChanged = (
            oldPersonalInfo.birthday !== newPersonalInfo.birthday ||
            oldPersonalInfo.name !== newPersonalInfo.name ||
            oldPersonalInfo.factsCount !== newPersonalInfo.facts.size ||
            oldPersonalInfo.preferencesCount !== (newPersonalInfo.preferences?.length || 0) ||
            oldImportantEventsCount !== newImportantEventsCount
        );

        // If emotions OR personal info changed, trigger immediate save
        if (emotionsChanged || personalInfoChanged) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                if (personalInfoChanged) {
                    console.log(`[PersistentMemory] Personal info changed for player ${playerId}:`);
                    if (oldPersonalInfo.birthday !== newPersonalInfo.birthday) {
                        console.log(`  - birthday: ${oldPersonalInfo.birthday || 'not set'} -> ${newPersonalInfo.birthday || 'not set'}`);
                    }
                    if (oldPersonalInfo.name !== newPersonalInfo.name) {
                        console.log(`  - name: ${oldPersonalInfo.name || 'not set'} -> ${newPersonalInfo.name || 'not set'}`);
                    }
                    if (oldPersonalInfo.factsCount !== newPersonalInfo.facts.size) {
                        console.log(`  - facts: ${oldPersonalInfo.factsCount} -> ${newPersonalInfo.facts.size}`);
                    }
                    if (oldImportantEventsCount !== newImportantEventsCount) {
                        console.log(`  - importantEvents: ${oldImportantEventsCount} -> ${newImportantEventsCount}`);
                    }
                }
            }
            
            // Save immediately (includes full memory with personal info)
            this.saveMemoryImmediately(botId, updatedMemory);
        }

        // Note: AI emotion analysis is now unified into the AI response itself
        // The AI outputs emotion data with each response, eliminating the need for separate analysis scheduling

        // Schedule debounced save for conversation history
        this.scheduleDebouncedSave(botId, playerId);
    }

    /** Keeps what the bot posted on its own, and saves the history with it (debounced). */
    override addOwnPost(botId: string, playerId: number, message: string, spaceName: string, at: number, eventId: string): void {
        super.addOwnPost(botId, playerId, message, spaceName, at, eventId);
        this.scheduleDebouncedSave(botId, playerId);
    }

    /**
     * Append a vision-description note to the last person message AND persist
     * the annotated history (debounced), so the description survives restarts.
     * Deliberately side-effect free in the base class — here we only add the
     * debounced save on top.
     */
    override appendVisionDescription(
        botId: string,
        playerId: number,
        description: string,
        spaceName?: string
    ): void {
        super.appendVisionDescription(botId, playerId, description, spaceName);
        this.scheduleDebouncedSave(botId, playerId);
    }

    /**
     * Update emotions with immediate persistence
     */
    updateEmotions(
        botId: string,
        playerId: number,
        emotions: Partial<EmotionalState>
    ): void {
        const memory = this.getOrCreateMemory(botId, playerId);
        const now = Date.now();
        const { botEmotion, personEmotion } = emotions;
        if (botEmotion || personEmotion) this.noteFelt(botId, memory, { botEmotion, personEmotion });

        // Update emotions
        if (emotions.botEmotion) {
            memory.emotions.botEmotion = {
                ...memory.emotions.botEmotion,
                ...emotions.botEmotion,
            };
        }
        if (emotions.personEmotion) {
            memory.emotions.personEmotion = {
                ...memory.emotions.personEmotion,
                ...emotions.personEmotion,
            };
        }
        if (emotions.lastEmotionUpdate !== undefined) {
            memory.emotions.lastEmotionUpdate = emotions.lastEmotionUpdate;
        } else {
            memory.emotions.lastEmotionUpdate = now;
        }

        memory.lastUpdated = now;

        // Immediate save for emotion changes
        if (this.immediateSaveEnabled) {
            this.saveMemoryImmediately(botId, memory).catch(error => {
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.error('[PersistentMemory] Error saving emotions immediately:', error);
                }
            });
        }
    }

    /** Only for a bot never read: one read before goes on from what Orbit had. */
    protected noteFelt(botId: string, memory: BotPlayerMemory, change: Pick<FeltChange, 'ai' | 'botEmotion' | 'personEmotion'>): void {
        if (!this.unread.has(botId) || this.readOnce.has(botId)) return;
        const felt = { ...change, messages: memory.relationship.totalMessages, wounds: memory.emotions.wounds.map((wound) => ({ ...wound })) };
        memory.feltUnread = [...(memory.feltUnread ?? []), felt];
    }

    /**
     * Override updateEmotionsFromAI to ensure AI emotion updates are saved immediately
     */
    updateEmotionsFromAI(
        botId: string,
        playerId: number,
        aiEmotions: {
            personSentiment: number;      // -100 to 100
            isInsult: boolean;
            insultSeverity: number;       // 1-10 or 0
            context: string;              // sarcastic, joking, sincere, frustrated, angry, neutral
        }
    ): void {
        // Call parent implementation (updates emotions in memory)
        super.updateEmotionsFromAI(botId, playerId, aiEmotions);
        
        // Get updated memory and save immediately
        const memory = this.getMemory(botId, playerId);
        if (memory && this.immediateSaveEnabled) {
            this.saveMemoryImmediately(botId, memory).catch(error => {
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.error('[PersistentMemory] Error saving AI emotions immediately:', error);
                }
            });
        }
    }

    /**
     * Set conversation purpose
     */
    setConversationPurpose(
        botId: string,
        playerId: number,
        purpose: ConversationPurpose
    ): void {
        const memory = this.getOrCreateMemory(botId, playerId);
        
        // Store purpose in metadata (we'll add a purpose field to BotPlayerMemory if needed)
        // For now, we can store it in a custom field or extend the interface
        // This is a placeholder - in a real implementation, we'd add purpose to BotPlayerMemory
        (memory as any).conversationPurpose = purpose;
        
        // Schedule debounced save
        this.scheduleDebouncedSave(botId, playerId);
    }

    /**
     * Get conversation purpose
     */
    getConversationPurpose(botId: string, playerId: number): ConversationPurpose {
        const memory = this.getMemory(botId, playerId);
        if (!memory) {
            return 'unknown';
        }
        return (memory as any).conversationPurpose || 'unknown';
    }

    /** Saves this person's memory now instead of after the usual wait. False when Orbit did not take it. */
    async saveNow(botId: string, playerId: number): Promise<boolean> {
        // While Orbit has not been read for this Brick a save only waits, so it is not saved yet
        if (this.unread.has(botId)) await this.readAgain(botId);
        if (this.unread.has(botId)) return false;
        const memory = this.getMemory(botId, playerId);
        if (!memory) return true;
        this.pendingSaves.set(`${botId}_${playerId}`, memory);
        return this.flushDebouncedSave(botId, playerId);
    }

    /**
     * A check for a save about to be sent: false once a Forget of this person, or of everyone, has been applied since this
     * was called, so what the save holds is not written back.
     */
    private async whileAsking(botId: string, userUuid: string, save: (stands: () => boolean) => Promise<void>): Promise<void> {
        const since = this.forgetCount;
        const last = (who: string) => this.forgottenAt.get(`${botId}|${who}`) ?? 0;
        this.savesAsking++;
        try {
            await save(() => last('*') <= since && last(playerIdOf(userUuid)) <= since);
        } finally {
            if (--this.savesAsking === 0) this.forgottenAt.clear();
        }
    }

    /** The server is stopping (sendAtOnce). */
    private stopping = false;

    /**
     * From here on what is said goes to Orbit as it is said, without the usual wait: an answer finished while the server
     * stops must not sit on its timer until the container's stop time has run out.
     */
    sendAtOnce(): void {
        this.stopping = true;
    }

    /**
     * Schedule a debounced save for conversation history
     */
    private scheduleDebouncedSave(botId: string, playerId: number): void {
        const key = `${botId}_${playerId}`;
        if (this.pastTurn(key)) return;

        // Clear existing timer
        const existingTimer = this.debounceTimers.get(key);
        if (existingTimer) {
            clearTimeout(existingTimer);
        }

        // Get current memory state
        const memory = this.getMemory(botId, playerId);
        // A turn whose number was let go has nothing to save under it
        if (!memory || this.pastTurn(key)) {
            return;
        }

        // Store pending save
        this.pendingSaves.set(key, memory);

        // Schedule new save
        const timer = setTimeout(() => {
            this.flushDebouncedSave(botId, playerId);
        }, this.stopping ? 0 : this.debounceInterval);

        this.debounceTimers.set(key, timer);
    }

    /**
     * Flush a debounced save
     */
    private async flushDebouncedSave(botId: string, playerId: number): Promise<boolean> {
        const key = `${botId}_${playerId}`;
        const memory = this.pendingSaves.get(key);
        
        if (!memory) {
            return true;
        }

        // Clear timer and pending save
        const timer = this.debounceTimers.get(key);
        if (timer) {
            clearTimeout(timer);
            this.debounceTimers.delete(key);
        }
        this.pendingSaves.delete(key);

        // Add UUID info to memory before saving (REQUIRED for Admin API)
        const uuidInfo = this.uuidTracking.get(key);
        if (uuidInfo) {
            memory.userUuid = uuidInfo.userUuid; // REQUIRED
            memory.isGuest = !uuidInfo.isLogged;
        } else {
            // UUID should be available from InitSpaceUsersMessage or addSpaceUserMessage
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn(`[PersistentMemory] UUID not found for player ${playerId} when saving memory. Skipping save.`);
            }
            // Don't save without UUID - memory cannot be stored correctly
            return true;
        }

        // Save to storage (periodic save for conversation history)
        // What Orbit does not take waits, also while they are still here: they may leave without another word to save
        const unsent = () => this.waitToSend(botId, uuidInfo.userUuid);
        try {
            const taken = await this.send(botId, uuidInfo.userUuid, memory, 'periodic');
            if (!taken) unsent();
            return taken;
        } catch (error) {
            unsent();
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.error('[PersistentMemory] Error flushing debounced save:', error);
            }
            return false;
        }
    }

    /**
     * Save memory immediately (for emotion changes)
     */
    private async saveMemoryImmediately(botId: string, memory: BotPlayerMemory): Promise<void> {
        try {
            // Add UUID info to memory before saving (for Admin API UUID matching)
            const key = `${botId}_${memory.playerId}`;
            // Whoever holds the number now is not whose memory this is
            if (this.pastTurn(key)) return;
            const uuidInfo = this.uuidTracking.get(key);
            if (uuidInfo) {
                memory.userUuid = uuidInfo.userUuid;
                memory.isGuest = !uuidInfo.isLogged;
            } else {
                // UUID should be available from InitSpaceUsersMessage or addSpaceUserMessage
                if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.warn(`[PersistentMemory] UUID not found for player ${memory.playerId} when saving memory immediately. Skipping save.`);
                }
                // Don't save without UUID - memory cannot be stored correctly
                return;
            }
            
            // Use "immediate" saveType for emotion-only updates
            const { userUuid } = uuidInfo;
            const taken = await this.send(botId, userUuid, memory, 'immediate').catch(() => false);
            // It took the place of any save before it, so what it holds must still get there
            if (!taken) this.waitToSend(botId, userUuid);
        } catch (error) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.error('[PersistentMemory] Error saving memory immediately:', error);
            }
        }
    }

    /** Everything Orbit has not taken, one copy a person: left in the shared store for the next bot server. */
    async keepForNextServer(store: HeldSaves): Promise<void> {
        // This server is stopping: what it leaves is for the next one, not to be taken back
        if (this.takeTimer) clearInterval(this.takeTimer);
        this.takeTimer = null;
        // Nor is a look under way waited for, which may be asking an Orbit that does not answer: what it has not joined yet stays in the store
        this.leaving = true;
        // What has to go from the store goes before anything is written over it
        await this.dropHeld();
        const people = new Map<string, { botId: string; userUuid: string; copies: BotPlayerMemory[] }>();
        const add = (botId: string, userUuid: string, copy?: BotPlayerMemory) => {
            if (!userUuid || userUuid.startsWith('temp-')) return;
            const key = savedKey(botId, userUuid);
            const person = people.get(key) ?? { botId, userUuid, copies: [] };
            if (copy) person.copies.push(copy);
            people.set(key, person);
        };
        for (const waiting of this.waitingForRead.values()) add(waiting.botId, waiting.userUuid);
        for (const saving of this.beingSaved) add(saving.botId, saving.userUuid, saving.memory);
        for (const [key, memory] of this.pendingSaves) add(key.slice(0, key.lastIndexOf('_')), this.personOf(key, memory), memory);
        const saves: HeldSave[] = [];
        for (const [key, { botId, userUuid, copies }] of people) {
            const kept = this.loadedMemoriesByUuid.get(key);
            const all = [...copies, ...this.activeOf(botId, userUuid), ...(kept ? [kept] : [])];
            // None: they were forgotten meanwhile
            if (all.length === 0) continue;
            const freshest = all.reduce((a, b) => (b.lastUpdated > a.lastUpdated ? b : a));
            const memory = { ...this.withEveryLine(botId, userUuid, freshest), userUuid };
            // A file waits in the chat it was asked for in, and one copy is left for all of them: it carries the files of all
            const files = this.waitingFiles(botId, userUuid, freshest, all);
            if (files.length > 0 || memory.pendingMedia?.length) memory.pendingMedia = files;
            // A file that began to wait after the last line is news too, or a copy Orbit took before it would look as new as this one
            memory.lastUpdated = Math.max(memory.lastUpdated, ...files.map((file) => file.createdAt));
            const heard = this.forgetsHeard.of(botId) ?? this.checkedTo.get(key);
            saves.push({
                botId,
                userUuid,
                // Not so once a copy from a server that had read Orbit joined it: then it holds what Orbit had too
                late: this.unread.has(botId) && !this.readOnce.has(botId) && !this.heldFromRead.has(key),
                known: this.inOrbit.has(key) || this.heldOfKnown.has(key),
                ...(this.behind.has(key) ? { behind: true } : {}),
                ...(heard === undefined ? {} : { heard }),
                memory,
            });
        }
        // Before the write: from the moment they are there the next server may hold them
        if (saves.length > 0) this.handedOver = true;
        await store.keep(saves);
        // What it had taken over is in what it leaves now
        for (const { botId, userUuid } of saves) this.noLongerHeld(savedKey(botId, userUuid));
        await this.dropHeld();
    }

    /**
     * What the last bot server left unsent is held again, and goes out once its bot has been read. Called before any bot is
     * up, so every Forget from here on finds these copies. The server before may still be stopping, and write what it
     * leaves after this one has looked: the store is looked into again while this one runs.
     */
    async takeFromLastServer(store: HeldSaves): Promise<void> {
        await this.forgetQueueReady;
        this.heldStore = store;
        this.takenAt = Date.now();
        if (!this.takeTimer) {
            this.takeTimer = setInterval(() => {
                void ConversationMemory.outsideTurns(() => this.takeHeld()).catch((error: unknown) =>
                    console.warn(`[PersistentMemory] Could not look for memory a bot server left: ${error instanceof Error ? error.message : 'unknown error'}`)
                );
            }, PersistentMemory.READ_AGAIN_MS);
            this.takeTimer.unref?.();
        }
        await this.takeHeld();
    }

    /** One look into the store, shared with a look already under way. */
    private takeHeld(): Promise<void> {
        this.taking ??= this.holdWhatWasLeft().finally(() => (this.taking = null));
        return this.taking;
    }

    private async holdWhatWasLeft(): Promise<void> {
        if (!this.heldStore) return;
        const found = (await this.heldStore.take()).filter(({ botId, userUuid, claim }) => {
            // Held already, or on its way out of the store
            if ((this.claims.get(savedKey(botId, userUuid)) ?? []).some((one) => one.field === claim.field && one.raw === claim.raw)) return false;
            return !this.toDrop.some((gone) => gone.field === claim.field && (gone.raw === null || gone.raw === claim.raw));
        });
        // A Forget heard while Orbit is asked is too new for its answer, and nothing is held yet for it to drop
        const heardMeanwhile: Array<{ botId: string; notice: MemoryForgetNotice }> = (this.heardWhileTaking = []);
        const forgotten = await this.forgottenSinceKept(found).finally(() => (this.heardWhileTaking = null));
        if (this.leaving) return;
        for (const save of found) {
            const { botId, userUuid, late, known, behind, memory, claim } = save;
            const key = savedKey(botId, userUuid);
            // Orbit could not be asked: it stays in the store for the next look, and is used by no one till then
            const answer = forgotten.get(save);
            if (answer === undefined) continue;
            if (answer.gone || heardMeanwhile.some((one) => one.botId === botId && PersistentMemory.forgetsCopy(one.notice, save))) {
                // Only as it was read: written again since, it is looked at again
                this.toDrop.push(claim);
                continue;
            }
            const claims = this.claims.get(key) ?? [];
            this.claims.set(key, [...claims.filter((one) => one.field !== claim.field), claim]);
            this.dropRecordedForgets(botId, memory, userUuid);
            // Met here already, or this bot read before: what was left joins what is held, and neither takes the other's place
            const here = this.loadedMemoriesByUuid.has(key) || this.activeOf(botId, userUuid).length > 0;
            // What was said here before this look was not looked through: only a copy that stands alone takes the mark
            if (answer.heard !== undefined && (!here || this.checkedTo.has(key))) this.checkedTo.set(key, Math.min(answer.heard, this.checkedTo.get(key) ?? answer.heard));
            if (behind || here || this.readOnce.has(botId)) this.behind.add(key);
            if (here) {
                // Begun by this server without what Orbit holds: no read, and no copy of a server that had read joined it
                this.takeLate(botId, memory, userUuid, { here: !this.readOnce.has(botId) && !this.heldFromRead.has(key), there: late });
            } else {
                this.loadedMemoriesByUuid.set(key, memory);
                this.noteFiles(key, memory);
            }
            // The copy had read Orbit, so what is held now has that in it: the first read does not add it again
            if (!late && !this.readOnce.has(botId)) this.heldFromRead.add(key);
            if (known) this.heldOfKnown.add(key);
            this.waitingForRead.set(key, { botId, userUuid });
            this.unread.add(botId);
        }
        await this.dropHeld();
        this.armReadAgain();
    }

    /** Whether a notice holds a Forget of this person that the server that left the copy had not heard. */
    private static forgetsCopy(notice: MemoryForgetNotice, { userUuid, heard = 0 }: HeldSave): boolean {
        const who = playerIdOf(userUuid);
        const names = (one: string | null) => one === null || playerIdOf(one) === who;
        // From an Orbit that does not number them, any Forget may be a later one
        if (!notice.rows?.length) return notice.everyone || notice.userUuids.some(names);
        return notice.rows.some((row) => (row.number ?? Infinity) > heard && names(row.userUuid));
    }

    /** Nothing of the bot's is held here. */
    private holdsNothingOf(botId: string): boolean {
        const prefix = `${botId}_`;
        return ![...this.getAllMemories().keys(), ...this.loadedMemoriesByUuid.keys()].some((key) => key.startsWith(prefix));
    }

    /**
     * Whether each copy left by a stopped server was forgotten after that server last heard: another one may have reported
     * the Forget since. Left out when Orbit could not be asked. From an Orbit that does not number them, any Forget it names
     * the person in may be a later one. With each, how far it has now been looked through.
     */
    private async forgottenSinceKept<T extends HeldSave>(saves: T[]): Promise<Map<T, { gone: boolean; heard?: number }>> {
        const result = new Map<T, { gone: boolean; heard?: number }>();
        const byBot = new Map<string, T[]>();
        for (const save of saves) byBot.set(save.botId, [...(byBot.get(save.botId) ?? []), save]);
        await Promise.all(
            [...byBot].map(async ([botId, theirs]) => {
                // Held from here on: what is reported from now is told with the next answer
                this.forgetsHeard.begin(botId);
                const own = this.forgetsHeard.of(botId);
                const from = Math.min(own ?? Infinity, ...theirs.map((save) => save.heard ?? 0));
                // Heard here now as far as those servers had: told later, a Forget they had dropped would take what was said to them since
                const answer = await this.memoryStorage.forgetsSince(botId, from, () => this.forgetsHeard.of(botId) ?? (this.holdsNothingOf(botId) ? 0 : undefined));
                if (!answer) return;
                for (const save of theirs) result.set(save, { gone: !!answer.notice && PersistentMemory.forgetsCopy(answer.notice, save), heard: answer.heard ?? save.heard });
            })
        );
        return result;
    }

    /**
     * Send what still waits, and wait for every save on its way (for shutdown)
     */
    async flushAllPendingSaves(): Promise<void> {
        const promises: Promise<unknown>[] = [...new Set([...this.waitingForRead.values()].map((waiting) => waiting.botId))].map(async (botId) => {
            if (this.unread.has(botId)) await this.readAgain(botId);
            else this.startWaiting(botId);
        });

        for (const [key, memory] of this.pendingSaves.entries()) {
            const [botId, playerIdStr] = key.split('_');
            const playerId = parseInt(playerIdStr, 10);
            
            // Clear timer
            const timer = this.debounceTimers.get(key);
            if (timer) {
                clearTimeout(timer);
                this.debounceTimers.delete(key);
            }

            // Save immediately
            promises.push(this.flushDebouncedSave(botId, playerId));
        }

        await Promise.all(promises);
        // After the rest: a save above may have been the one that had the bot read, which sends what waited. And the ones
        // started before this: a number that was let go sends without anybody waiting for it
        while (this.sendingWaiting.size + this.sends.size > 0) await Promise.allSettled([...this.sendingWaiting, ...this.sends]);
        await this.dropHeld();
    }

    /**
     * What a person forgot while a snapshot was being read, or that Orbit has not taken yet (so the snapshot it gave back may still
     * hold it), is taken out of the snapshot before it is kept: a snapshot never brings a forgotten thing back.
     */
    private withoutForgotten(botId: string, memories: BotPlayerMemory[], seen: Array<{ botId: string; everyone: boolean; userUuids: ReadonlySet<string>; items: ReadonlyMap<string, { keys: Set<string>; at: Map<string, number> }> }>): BotPlayerMemory[] {
        const wholly = seen.filter((one) => one.botId === botId && (one.everyone || one.userUuids.size > 0));
        const kept = memories.filter((memory) => !wholly.some((one) => one.everyone || (!!memory.userUuid && one.userUuids.has(playerIdOf(memory.userUuid)))));
        const byPerson = new Map<string, { keys: Set<string>; at: Map<string, number> }>();
        const add = (userUuid: string, itemKey: string, at: number) => {
            const one = byPerson.get(userUuid) ?? { keys: new Set<string>(), at: new Map<string, number>() };
            one.keys.add(itemKey);
            const before = one.at.get(itemKey);
            one.at.set(itemKey, at <= 0 || before === 0 ? 0 : Math.max(at, before ?? 0));
            byPerson.set(userUuid, one);
        };
        for (const one of seen) {
            if (one.botId !== botId) continue;
            for (const [userUuid, items] of one.items) for (const itemKey of items.keys) add(userUuid, itemKey, items.at.get(itemKey) ?? 0);
        }
        for (const entry of this.unreportedItemForgets.values()) {
            if (entry.botId === botId) add(playerIdOf(entry.userUuid), entry.itemKey, entry.since);
        }
        for (const memory of kept) {
            const one = memory.userUuid ? byPerson.get(playerIdOf(memory.userUuid)) : undefined;
            if (one) dropItems(memory, one.keys, one.at);
        }
        return kept;
    }

    /**
     * Load memories for a bot from storage
     * NOW: Stores memories temporarily by userUuid, to be restored when user joins (lazy restoration)
     * This allows memory to persist across playerId changes (e.g., guest reloads)
     */
    async loadMemories(botId: string): Promise<void> {
        // What other bot servers had forgotten is read before anything is loaded
        if (this.forgetQueue) await this.refreshForgetQueue();
        const seen: Array<{ botId: string; everyone: boolean; userUuids: ReadonlySet<string>; items: ReadonlyMap<string, { keys: Set<string>; at: Map<string, number> }> }> = [];
        this.forgetsDuringLoad.add(seen);
        try {
            let memories: BotPlayerMemory[];
            try {
                memories = await this.memoryStorage.loadMemories(botId, () => this.forgetsDuringLoad.delete(seen));
            } finally {
                this.forgetsDuringLoad.delete(seen);
            }
            memories = this.withoutForgotten(botId, memories, seen);
            // Read late: what people have said since was said to a bot that knew nothing of them. Not so for a bot read before:
            // its copies go on from what Orbit had, and what was dropped or felt since must not be undone
            const late = this.unread.has(botId) && !this.readOnce.has(botId);
            
            // Store memories temporarily by userUuid (not playerId)
            // They will be restored when setUserUuid is called (when user joins)
            let storedCount = 0;
            const prefix = `${botId}_`;
            const has = new Set(memories.map((memory) => savedKey(botId, memory.userUuid)));
            const gone = [...this.heldOfKnown].filter((key) => key.startsWith(prefix) && !has.has(key));
            for (const key of [...this.heldOfKnown]) if (key.startsWith(prefix)) this.heldOfKnown.delete(key);
            if (gone.length > 0) this.dropWhatWasKept(botId, gone.map((key) => key.slice(prefix.length)));
            for (const memory of memories) {
                if (memory.userUuid) {
                    const loadedMemoryKey = savedKey(botId, memory.userUuid);
                    this.inOrbit.add(loadedMemoryKey);
                    // Left by the last server and sent since, but that one stopped before it was out of the store: Orbit has it already
                    const left = this.claims.has(loadedMemoryKey) ? this.loadedMemoriesByUuid.get(loadedMemoryKey) : undefined;
                    // Its lines say so, every one of them: a row that is only newer may be another server's, without some of these.
                    // A file it does not hold was sent since, as a save carries the files of every chat (withEveryLine)
                    const sentBefore =
                        !!left &&
                        memory.lastUpdated >= left.lastUpdated &&
                        PersistentMemory.hasEveryLine(memory.conversationHistory, left.conversationHistory, this.historyLimit(botId)) &&
                        this.activeOf(botId, memory.userUuid).length === 0;
                    const startedBlank = late && !this.heldFromRead.delete(loadedMemoryKey) && !sentBefore;
                    // Left by the last server, while another one saved them too: each holds what the other does not
                    const theirLast = memory.conversationHistory[memory.conversationHistory.length - 1];
                    const parted =
                        !!left &&
                        !sentBefore &&
                        (memory.lastUpdated >= left.lastUpdated || (!!theirLast && !left.conversationHistory.some((line) => line.timestamp === theirLast.timestamp && line.sender === theirLast.sender)));
                    // So too when Orbit refused what is held here: neither takes the other's place
                    if (!startedBlank && (this.behind.delete(loadedMemoryKey) || parted)) {
                        this.dropRecordedForgets(botId, memory);
                        this.takeLate(botId, memory, memory.userUuid, {});
                        storedCount++;
                        continue;
                    }
                    // A connection that just ended may have left a newer copy than Orbit has taken: that one stays
                    if (!startedBlank && (this.loadedMemoriesByUuid.get(loadedMemoryKey)?.lastUpdated ?? 0) > memory.lastUpdated) continue;
                    // What Orbit hands back may hold a thing the person forgot (it could not be told, or an older copy was restored): it is dropped again
                    this.dropRecordedForgets(botId, memory);
                    if (startedBlank) this.takeLate(botId, memory, memory.userUuid, { here: true });
                    else {
                        this.loadedMemoriesByUuid.set(loadedMemoryKey, memory);
                        this.noteFiles(loadedMemoryKey, memory);
                    }
                    storedCount++;
                } else {
                    if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                        console.warn(`[PersistentMemory] Loaded memory without userUuid, skipping (playerId: ${memory.playerId})`);
                    }
                }
            }
            
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                if (storedCount > 0) {
                    const keys = Array.from(this.loadedMemoriesByUuid.keys())
                        .filter(k => k.startsWith(`${botId}_`))
                        .map(k => k.replace(`${botId}_`, ''));
                    console.log(`[PersistentMemory] Loaded ${storedCount} memories for bot ${botId}: uuids=[${keys.join(', ')}]`);
                    console.log(`[PersistentMemory] Will restore when setUserUuid is called with matching UUID`);
                } else {
                    console.log(`[PersistentMemory] No persisted memories found for bot ${botId} (will create fresh when users interact)`);
                }
            }
        } catch (error) {
            console.error(`[PersistentMemory] Error loading memories for bot ${botId}:`, error);
            this.unread.add(botId);
            this.armReadAgain();
            throw error;
        }
        this.readOnce.add(botId);
        // Not waited for: the reply that asked for this read, and other bots' reads, must not wait on a save
        if (this.unread.delete(botId)) this.startWaiting(botId);
    }

    /**
     * People forgotten while no bot server held them: what was kept of them goes, and what they have said to this one since
     * stays, also when they have left again. Only their own lines: nothing drawn from them is kept, and an answer of the
     * bot's may repeat what they had forgotten.
     */
    private dropWhatWasKept(botId: string, userUuids: string[]): void {
        const who = new Set(userUuids.map(playerIdOf));
        const prefix = `${botId}_`;
        const linesSince = (memory: BotPlayerMemory) => memory.conversationHistory.filter((line) => line.sender === 'person' && line.timestamp >= this.takenAt);
        const since = [...this.getAllMemories()]
            .filter(([name, memory]) => name.startsWith(prefix) && who.has(playerIdOf(this.personOf(name, memory))))
            .map(([name, memory]) => ({ playerId: Number(name.slice(prefix.length)), lines: linesSince(memory) }));
        const left = [...this.loadedMemoriesByUuid]
            .filter(([key]) => key.startsWith(prefix) && who.has(playerIdOf(key.slice(prefix.length))))
            .map(([key, memory]) => ({ key, memory, lines: linesSince(memory) }));
        this.dropForgotten(botId, { everyone: false, userUuids });
        for (const { playerId, lines } of since) {
            if (lines.length === 0) continue;
            this.getOrCreateMemory(botId, playerId).conversationHistory = lines;
            this.scheduleDebouncedSave(botId, playerId);
        }
        for (const { key, memory, lines } of left) {
            if (lines.length === 0) continue;
            const { userUuid, isGuest, playerId } = memory;
            this.loadedMemoriesByUuid.set(key, { ...super.startingMemory(`${prefix}${playerId}`, playerId), userUuid, isGuest, conversationHistory: lines });
            this.waitToSend(botId, userUuid);
        }
    }

    /** One more read for a bot that has none yet, shared by all who ask while it is under way. */
    private readAgain(botId: string): Promise<void> {
        let read = this.reading.get(botId);
        if (!read) {
            read = this.loadMemories(botId)
                .catch(() => undefined)
                .finally(() => this.reading.delete(botId));
            this.reading.set(botId, read);
        }
        return read;
    }

    private armReadAgain(): void {
        if (this.readAgainTimer || (this.unread.size === 0 && this.waitingForRead.size === 0 && this.toDrop.length === 0)) return;
        this.readAgainTimer = setTimeout(() => {
            void this.dropHeld();
            // Read, but Orbit did not take what waited: sent again
            for (const botId of new Set([...this.waitingForRead.values()].map((waiting) => waiting.botId))) {
                if (!this.unread.has(botId)) ConversationMemory.outsideTurns(() => this.startWaiting(botId));
            }
            void Promise.all([...this.unread].map((botId) => ConversationMemory.outsideTurns(() => this.readAgain(botId)))).then(() => {
                this.readAgainTimer = null;
                this.armReadAgain();
            });
        }, PersistentMemory.READ_AGAIN_MS);
        this.readAgainTimer.unref?.();
    }

    /** This person's active memories with the bot, whichever numbers they are on. */
    private activeOf(botId: string, userUuid: string): BotPlayerMemory[] {
        return [...this.getAllMemories()].filter(([name, memory]) => name.startsWith(`${botId}_`) && samePerson(this.personOf(name, memory), userUuid)).map(([, memory]) => memory);
    }

    /** Reads what Orbit holds of a person and puts it under every copy held here. False when it could not be read. */
    private async takeNewer(botId: string, userUuid: string): Promise<boolean> {
        const key = savedKey(botId, userUuid);
        const seen: Array<{ botId: string; everyone: boolean; userUuids: ReadonlySet<string>; items: ReadonlyMap<string, { keys: Set<string>; at: Map<string, number> }> }> = [];
        this.forgetsDuringLoad.add(seen);
        let memories: BotPlayerMemory[];
        try {
            memories = await this.memoryStorage.loadMemories(botId, () => this.forgetsDuringLoad.delete(seen));
        } catch {
            return false;
        } finally {
            this.forgetsDuringLoad.delete(seen);
        }
        // Gone: another read put it under meanwhile, or they were forgotten
        if (!this.behind.delete(key)) return true;
        const theirs = memories.filter((one) => !!one.userUuid && savedKey(botId, one.userUuid) === key);
        for (const saved of this.withoutForgotten(botId, theirs, seen)) {
            this.dropRecordedForgets(botId, saved);
            this.takeLate(botId, saved, userUuid, {});
        }
        return true;
    }

    /**
     * What Orbit holds of a person, put under every copy held here: read after the bot had already met them again (`begun.here`),
     * or after Orbit refused a save of theirs, when the copies here went on from an older one. Also a copy the last bot server left.
     */
    private takeLate(botId: string, saved: BotPlayerMemory, userUuid: string, begun: Begun): void {
        const key = savedKey(botId, userUuid);
        const kept = this.loadedMemoriesByUuid.get(key);
        const held = new Set([...this.activeOf(botId, userUuid), ...(kept ? [kept] : [])]);
        // A save still on its timer may hold a copy that is no longer active
        for (const [name, memory] of this.pendingSaves) {
            if (name.startsWith(`${botId}_`) && samePerson(this.personOf(name, memory), userUuid)) held.add(memory);
        }
        for (const saving of this.beingSaved) {
            if (saving.botId === botId && samePerson(saving.userUuid, userUuid)) held.add(saving.memory);
        }
        // Each now holds what Orbit had too, so none counts as changed before it: Orbit sets a numbered copy against an unnumbered
        // one by this time. Never later than that takes, as another server may save them meanwhile, and in the order they had:
        // whoever goes on from one of them picks the last changed
        let was: number | undefined;
        let changed = saved.lastUpdated || 0;
        const known = new Set(this.filesHeld.get(key));
        for (const memory of [...held].sort((a, b) => a.lastUpdated - b.lastUpdated)) {
            this.putUnder(memory, saved, Math.max(this.historyLimit(botId), memory.maxHistorySize || 0), begun, known);
            this.noteFiles(key, memory);
            if (memory.lastUpdated !== was) changed = Math.max(memory.lastUpdated, changed + 1);
            was = memory.lastUpdated;
            memory.lastUpdated = changed;
        }
        // One begun without what Orbit has is no copy to go on from where a fuller one is held
        if (!kept && (held.size === 0 || begun.here || !begun.there)) this.loadedMemoriesByUuid.set(key, saved);
        if (held.size === 0) this.noteFiles(key, saved);
    }

    /**
     * The files that waited here for each person. One that waits no more was sent or given up, so a copy from elsewhere that
     * still has it does not bring it back: it would be sent twice.
     */
    private readonly filesHeld = new Map<string, Set<string>>();

    /** One file queued once: a file sent again later is another one. Its link may change as it is uploaded. */
    private static fileId(item: PendingMedia): string {
        return JSON.stringify([item.createdAt, item.originalUrl || item.url, item.audience !== undefined]);
    }

    /** The files a number's copy had waiting when another copy of the person was made from it (also one to save), or it from another. */
    private readonly filesShared = new Map<string, Set<string>>();

    private noteShared(key: string, memory: BotPlayerMemory): void {
        const files = this.filesShared.get(key) ?? new Set<string>();
        for (const item of memory.pendingMedia ?? []) files.add(PersistentMemory.fileId(item));
        if (files.size > 0) this.filesShared.set(key, files);
    }

    /**
     * The files that wait in any of these copies of a person, each once. One a chat of theirs had and has no more was sent or
     * given up there: the copy kept from before still has it, and it would be sent twice.
     */
    private waitingFiles(botId: string, userUuid: string, freshest: BotPlayerMemory, others: BotPlayerMemory[]): PendingMedia[] {
        const gone = new Set<string>();
        for (const [name, memory] of this.getAllMemories()) {
            const shared = this.filesShared.get(name);
            if (!shared || !name.startsWith(`${botId}_`) || !samePerson(this.personOf(name, memory), userUuid)) continue;
            const waiting = new Set((memory.pendingMedia ?? []).map(PersistentMemory.fileId));
            for (const file of shared) if (!waiting.has(file)) gone.add(file);
        }
        const still = (memory: BotPlayerMemory) => (memory.pendingMedia ?? []).filter((item) => !gone.has(PersistentMemory.fileId(item)));
        return others.reduce(
            (held, other) => (other === freshest ? held : PersistentMemory.mergePending(held, still(other), freshest.maxPendingMedia || 5)),
            still(freshest).map((item) => ({ ...item }))
        );
    }

    private noteFiles(key: string, memory: BotPlayerMemory): void {
        if (!memory.pendingMedia?.length) return;
        const files = this.filesHeld.get(key) ?? new Set<string>();
        for (const item of memory.pendingMedia) files.add(PersistentMemory.fileId(item));
        // Only the latest: a copy that still has an older one is long replaced
        this.filesHeld.set(key, new Set([...files].slice(-50)));
    }

    /**
     * `saved` is what a person had before, `memory` one begun without it: nothing they had is lost to the blanks it started
     * from, and what was learned since stays on top. `begun` says which of the two were begun without what Orbit holds: such a
     * one counted and felt only what is new, which comes on top of the other, but for the lines both have. Two that both began
     * with it share a past: their counts are not added up, and of two things that do not stand together the later one does.
     */
    private putUnder(memory: BotPlayerMemory, saved: BotPlayerMemory, max: number, begun: Begun, known?: ReadonlySet<string>): void {
        // Each thing from the copy it was said last in. Where neither says when: from the copy with the later news, ours
        // when ours is the one begun without theirs
        const blank = !!begun.here || !!begun.there;
        const [infoThere, infoHere] = [saved.personalInfo.lastInfoUpdate || 0, memory.personalInfo.lastInfoUpdate || 0];
        const savedLater = !begun.here && (begun.there ? infoThere >= infoHere : infoThere > infoHere);
        const [newer, older] = savedLater ? [saved.personalInfo, memory.personalInfo] : [memory.personalInfo, saved.personalInfo];
        // One begun without what Orbit holds has no feelings built over time, so the other's stand, whichever is later
        const oursStands = begun.here ? false : begun.there ? true : memory.emotions.lastEmotionUpdate >= saved.emotions.lastEmotionUpdate;
        const [stands, other] = oursStands ? [memory, saved] : [saved, memory];
        const [counted, more] = [stands.relationship, other.relationship];
        const news = blank ? PersistentMemory.newLines(other, stands, max) : 0;
        // Counted in both: what was felt up to there is in the one that stands already
        const shared = more.totalMessages - news;
        const totalHeard = counted.totalMessages;
        memory.personalInfo = joinPersonalInfo(newer, older);
        // Whichever copy stands, a request already written down stays known (game #2277)
        PersistentMemory.keepAllWork(memory, saved);
        const { keptWork } = memory.relationship;
        const events = [...saved.relationship.importantEvents, ...memory.relationship.importantEvents];
        memory.relationship = {
            ...saved.relationship,
            ...(keptWork ? { keptWork } : {}),
            totalConversations: blank && shared === 0 ? counted.totalConversations + more.totalConversations : Math.max(counted.totalConversations, more.totalConversations),
            totalMessages: Math.max(totalHeard + news, more.totalMessages),
            firstMet: Math.min(memory.relationship.firstMet, saved.relationship.firstMet),
            lastMet: Math.max(memory.relationship.lastMet, saved.relationship.lastMet),
            importantEvents: [...new Map(events.map((event) => [JSON.stringify(event), { ...event }])).values()],
        };
        // Feelings built over time stand; what changed them since is felt again on top of them, and any new wound is added
        const felt = oursStands && !blank ? [] : (other.feltUnread ?? []).filter((change) => !blank || shared === 0 || change.messages > shared);
        const { botEmotion, personEmotion, wounds: healed } = this.feelAgain(stands, felt);
        // Neither has what Orbit holds: all of it is felt again on top of that, once it is read
        const waiting =
            begun.here && begun.there
                ? [
                      ...(saved.feltUnread ?? []),
                      ...felt.map((change) => ({ ...change, messages: change.messages + totalHeard - shared, wounds: [...saved.emotions.wounds, ...change.wounds].map((wound) => ({ ...wound })) })),
                  ]
                : [];
        if (waiting.length > 0) memory.feltUnread = waiting;
        else delete memory.feltUnread;
        const wounds = new Map<string, EmotionalWound>();
        for (const wound of [...saved.emotions.wounds, ...healed, ...memory.emotions.wounds]) {
            // One wound in two copies has healed by different amounts in them: it is kept once, as healed as either has it
            const same = JSON.stringify([wound.timestamp, wound.type, wound.severity, wound.trigger]);
            if (wound.healed >= (wounds.get(same)?.healed ?? wound.healed)) wounds.set(same, { ...wound });
        }
        memory.emotions = {
            ...stands.emotions,
            botEmotion,
            personEmotion,
            ...(felt.length > 0 ? { lastEmotionUpdate: Math.max(memory.emotions.lastEmotionUpdate, saved.emotions.lastEmotionUpdate) } : {}),
            wounds: [...wounds.values()],
        };
        memory.conversationHistory = PersistentMemory.mergeHistories(memory.conversationHistory, saved.conversationHistory ?? [], max);
        memory.pendingMedia = PersistentMemory.mergePending(memory.pendingMedia ?? [], (saved.pendingMedia ?? []).filter((item) => !known?.has(PersistentMemory.fileId(item))), memory.maxPendingMedia || 5);
        memory.playerName = memory.playerName || saved.playerName;
        memory.userId = memory.userId || saved.userId;
        memory.createdAt = Math.min(memory.createdAt, saved.createdAt);
    }

    /**
     * The files two copies have waiting, as one list: each once (one link, for the same kind of reader: them alone, or
     * whoever is there), with the most tries either copy made. What is held stays; the other's are added while there is room.
     */
    private static mergePending(held: PendingMedia[], other: PendingMedia[], max: number): PendingMedia[] {
        const merged = [...held];
        for (const item of other) {
            const links = [item.url, item.originalUrl].filter(Boolean);
            const kept = merged.find((one) => (one.audience === undefined) === (item.audience === undefined) && (links.includes(one.url) || (!!one.originalUrl && links.includes(one.originalUrl))));
            if (kept) {
                kept.retryCount = Math.max(kept.retryCount, item.retryCount);
                if (item.lastRetryAt) kept.lastRetryAt = Math.max(kept.lastRetryAt ?? 0, item.lastRetryAt);
                kept.originalUrl ??= item.originalUrl;
            } else if (merged.length < max) merged.push({ ...item });
        }
        return merged;
    }

    private startWaiting(botId: string): void {
        const sending: Promise<void> = this.sendWaiting(botId)
            .catch((error: unknown) => console.error(`[PersistentMemory] Could not send the saves that waited for bot ${botId}: ${error instanceof Error ? error.message : 'unknown error'}`))
            .finally(() => this.sendingWaiting.delete(sending));
        this.sendingWaiting.add(sending);
    }

    /** The saves that waited go out now, each from the freshest copy of its person with what every copy of theirs holds. */
    private async sendWaiting(botId: string): Promise<void> {
        const sends: Array<Promise<void>> = [];
        for (const [key, waiting] of this.waitingForRead) {
            if (waiting.botId !== botId) continue;
            this.waitingForRead.delete(key);
            const kept = this.loadedMemoriesByUuid.get(key);
            const copies = [...this.activeOf(botId, waiting.userUuid), ...(kept ? [kept] : [])];
            // None: they were forgotten meanwhile
            if (copies.length === 0) {
                this.noLongerHeld(key);
                continue;
            }
            const freshest = copies.reduce((a, b) => (b.lastUpdated > a.lastUpdated ? b : a));
            const memory = { ...this.cloneMemory(freshest), userUuid: waiting.userUuid };
            for (const other of copies) {
                if (other !== freshest) memory.conversationHistory = PersistentMemory.mergeHistories(memory.conversationHistory, other.conversationHistory, this.historyLimit(botId));
            }
            // Held until Orbit takes it
            const held = () => {
                this.waitingForRead.set(key, waiting);
                this.armReadAgain();
            };
            sends.push(this.send(botId, waiting.userUuid, memory, 'periodic').then((taken) => (taken ? undefined : held()), held));
        }
        await Promise.allSettled(sends);
    }

    /**
     * Get memory by userUuid - checks both active memories AND pre-loaded memories
     * This is useful for API endpoints that need to access emotions before user enters proximity
     */
    getMemoryByUserUuid(botId: string, userUuid: string): BotPlayerMemory | null {
        // First check active memories - MUST filter by botId
        const activeMemories = this.getAllMemories();
        for (const [key, memory] of activeMemories.entries()) {
            // CRITICAL: Check that this memory belongs to the correct bot
            if (key.startsWith(`${botId}_`) && samePerson(memory.userUuid, userUuid)) {
                return memory;
            }
        }
        
        // Then check pre-loaded memories (not yet restored to active)
        const loadedMemoryKey = savedKey(botId, userUuid);
        const loadedMemory = this.loadedMemoriesByUuid.get(loadedMemoryKey);
        if (loadedMemory) {
            return loadedMemory;
        }
        
        return null;
    }

    /**
     * This person's active memories on other playerIds, e.g. their chat on the map while they send a direct message. A
     * memory made before the person's uuid was known still says "temp-<playerId>": the tracked uuid counts for it.
     */
    private otherMemories(botId: string, playerId: number, userUuid: string): BotPlayerMemory[] {
        const others: BotPlayerMemory[] = [];
        for (const [key, memory] of this.getAllMemories().entries()) {
            if (key !== `${botId}_${memory.playerId}` || memory.playerId === playerId) continue;
            const owner = memory.userUuid?.startsWith('temp-') ? this.uuidTracking.get(key)?.userUuid : memory.userUuid;
            if (samePerson(owner, userUuid)) others.push(memory);
        }
        return others;
    }

    /** Adds to `into` the requests `from` remembers as handed over, so a merge never adds an outcome twice. */
    private static keepAllWork(into: BotPlayerMemory, from: BotPlayerMemory): void {
        const theirs = from.relationship?.keptWork;
        if (!theirs?.length) return;
        const mine = into.relationship.keptWork ?? [];
        into.relationship = { ...into.relationship, keptWork: [...new Set([...theirs, ...mine])].slice(-KEPT_WORK_MAX) };
    }

    /** `longer` is `shorter` plus vision notes (an image sent with no words starts out empty). */
    private static withNote(longer: string, shorter: string): boolean {
        return longer.startsWith(shorter) && longer.slice(shorter.length).trimStart().startsWith('[Image description:');
    }

    /** Whether each of these lines is in this history: without the note on a picture that the line has, it is not. */
    private static hasEveryLine(history: ConversationMessage[], lines: ConversationMessage[], max: number): boolean {
        // A full history has let its oldest lines go: one from before all it keeps is not missing from it
        const from = history.length >= max ? history[0]?.timestamp ?? 0 : 0;
        return lines.every(
            (line) =>
                line.timestamp < from ||
                history.some((kept) => kept.timestamp === line.timestamp && kept.sender === line.sender && (kept.message === line.message || PersistentMemory.withNote(kept.message, line.message)))
        );
    }

    /**
     * Both histories as one, in time order, each message once, keeping the last `max`. Two copies of one message have
     * the same time, sender and text, except that one may carry a vision note at its end: the longer copy is kept.
     */
    /**
     * How many messages `one` counted that `other` did not. Two that have no line in common count apart. Of two that have, only
     * the lines that are not in the other are new: whatever went from a full history came before them.
     */
    private static newLines(one: BotPlayerMemory, other: BotPlayerMemory, max: number): number {
        const [lines, left] = [one.conversationHistory ?? [], [...(other.conversationHistory ?? [])]];
        const from = left.length >= max ? (left[0]?.timestamp ?? 0) : 0;
        let missing = 0;
        let both = 0;
        for (const line of lines) {
            const index = left.findIndex(
                (theirs) =>
                    theirs.timestamp === line.timestamp &&
                    theirs.sender === line.sender &&
                    (theirs.message === line.message || PersistentMemory.withNote(theirs.message, line.message) || PersistentMemory.withNote(line.message, theirs.message))
            );
            if (index !== -1) {
                left.splice(index, 1);
                both++;
                // Only what the person said is counted (addMessage)
            } else if (line.sender === 'person' && line.timestamp >= from) missing++;
        }
        return both === 0 ? one.relationship.totalMessages : Math.min(missing, one.relationship.totalMessages);
    }

    private static mergeHistories(current: ConversationMessage[], other: ConversationMessage[], max: number): ConversationMessage[] {
        const sameMessage = (a: ConversationMessage, b: ConversationMessage) =>
            a.timestamp === b.timestamp &&
            a.sender === b.sender &&
            (a.message === b.message || PersistentMemory.withNote(a.message, b.message) || PersistentMemory.withNote(b.message, a.message));
        const merged = [...current];
        // Each line stands for one of the other's: the same words twice in one moment are two lines
        const paired = new Set<number>();
        let changed = false;
        for (const message of other) {
            const index = merged.findIndex((kept, at) => !paired.has(at) && sameMessage(kept, message));
            paired.add(index === -1 ? merged.length : index);
            if (index === -1) {
                merged.push({ ...message });
                changed = true;
            } else if (message.message.length > merged[index].message.length) {
                merged[index] = { ...merged[index], message: message.message };
                changed = true;
            }
        }
        if (!changed) return current.length > max ? current.slice(-max) : current;
        return merged.sort((a, b) => a.timestamp - b.timestamp).slice(-max);
    }

    /**
     * Get memory storage instance (for external access)
     */
    getMemoryStorage(): MemoryStorage {
        return this.memoryStorage;
    }

    /**
     * Deep-clone a BotPlayerMemory for safe cache storage.
     * Prevents shared mutable state between different playerId sessions.
     * Handles Map serialization (personalInfo.facts).
     */
    private cloneMemory(memory: BotPlayerMemory): BotPlayerMemory {
        return {
            ...memory,
            conversationHistory: memory.conversationHistory.map(msg => ({ ...msg })),
            emotions: {
                ...memory.emotions,
                botEmotion: { ...memory.emotions.botEmotion },
                personEmotion: { ...memory.emotions.personEmotion },
                wounds: memory.emotions.wounds.map(w => ({ ...w })),
            },
            personalInfo: {
                ...memory.personalInfo,
                facts: new Map(memory.personalInfo.facts),
                preferences: memory.personalInfo.preferences ? [...memory.personalInfo.preferences] : undefined,
                // Where each thing was said (#1993): its own copy, so a place learned in one chat never changes a snapshot
                ...(memory.personalInfo.heard
                    ? { heard: Object.fromEntries(Object.entries(memory.personalInfo.heard).map(([key, stamp]) => [key, copyHeard(stamp)!])) }
                    : {}),
                ...(memory.personalInfo.drawnFrom ? { drawnFrom: { ...memory.personalInfo.drawnFrom } } : {}),
            },
            relationship: {
                ...memory.relationship,
                importantEvents: memory.relationship.importantEvents.map(e => ({ ...e })),
            },
            pendingMedia: memory.pendingMedia ? memory.pendingMedia.map(item => ({ ...item })) : [],
            // The turn being answered belongs to the chat it is in, never to a copy in another one
            pendingArtifacts: undefined,
            pendingBricks: undefined,
            outsideRead: undefined,
            answersSaved: undefined,
            pendingNewJob: undefined,
            pendingCards: undefined,
            pendingRoom: undefined,
            linksSeen: undefined,
            cardLinks: undefined,
            newJobAskedLine: undefined,
            newJobAsked: undefined,
            dmRoomId: undefined,
            dmEventId: undefined,
            workRequest: undefined,
            workTurn: undefined,
            pendingWork: undefined,
            dmEventTs: undefined,
            pointedArtifacts: undefined,
            artifactCalls: undefined,
            instantCalls: undefined,
            computerStarts: undefined,
            computerConfirmations: undefined,
            // the turn's own state (the retry choice, and what a Stop or cancel question is answerable by) is the active chat's: another chat of the person starts with none, and never shares the object
            computerControls: undefined,
            computerRetry: undefined,
            sharedUncertain: undefined,
            sharedInFlight: undefined,
            instantTurn: undefined,
            turnMedia: undefined,
            sentAgain: undefined,
            cardsAgain: undefined,
            filesMade: undefined,
        };
    }

    /**
     * Sync the loaded-memories snapshot with the current in-memory state.
     * Called after retryPendingMedia modifies pendingMedia so the snapshot
     * reflects up-to-date items and survives setUserUuid restoration on re-entry.
     * The snapshot is keyed by UUID (matching loadMemories and setUserUuid).
     */
    syncSnapshot(botId: string, playerId: number, memory: BotPlayerMemory): void {
        const key = `${botId}_${playerId}`;
        // Held across a wait while the number went to somebody else: it must not be filed under them
        if (this.pastTurn(key) || this.getMemory(botId, playerId) !== memory) return;
        const uuidInfo = this.uuidTracking.get(key);
        if (uuidInfo) {
            const loadedMemoryKey = savedKey(botId, uuidInfo.userUuid);
            this.loadedMemoriesByUuid.set(loadedMemoryKey, this.cloneMemory(memory));
            this.noteShared(key, memory);
        }
    }
}
