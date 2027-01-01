/**
 * ConversationMemory - Maintains conversation history and context per bot-person pair
 * 
 * Stores:
 * - Conversation history (messages)
 * - Emotional state (bot's feelings toward person, person's feelings toward bot)
 * - Personal information (birthday, preferences, etc.)
 * - Relationship context (how they met, important events)
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { HIDDEN, hideSecrets, withoutKeySplitters } from '../server/hideSecretsInChat';
import { STAND_CLOSE, STAND_OPEN, hiddenBetweenDifferences, hiddenWhere, maybeHidden, readEitherWithoutStandIns, withoutToolMarkers } from '../server/hiddenReadings';
import { withoutFileNotes } from '../services/ChatFiles';
import { birthdayDateIn, birthdayIsToday, DISLIKE_LABEL, dislikeLabel, nameIn, plainThing, stateIn, tastesIn, visionNoteOf } from './PersonalInfoRules';

/** Who holds a number, as far as is known, and whether they are signed in. */
export interface Holder {
    owner?: string;
    isLogged?: boolean;
}

/**
 * A turn being worked on: the number it started on, how often that number had been let go by then, what the number held
 * and whose it was. A turn belongs to that person: once the number is let go, it never reads or writes the next one's.
 */
export interface MemoryTurn {
    memory: ConversationMemory;
    key: string;
    held?: BotPlayerMemory;
    /** Whose the number is, shared by the turns of one holding of it: that may only be learnt after a turn began. */
    holder: Holder;
    /** How many Forgets had been applied when it began. */
    forgets: number;
}
const turns = new AsyncLocalStorage<MemoryTurn>();

/** How many things they do not like are kept. */
export const MAX_DISLIKES = 10;
import { copyHeard, heardAlso, heardByBoth, mayUse, nothingSaid, type Heard, type MemoryView } from './Heard';

/** Most direct chats whose greeting is remembered, per person. */
const OPENING_ROOMS_KEPT = 8;

/**
 * What is known of each direct chat's saved greeting, by room: `after` is the time of the last line said with this person before
 * the chat's first turn (where its greeting belongs), and `done` that nothing more is to be looked up. Only ever added to, so any
 * two copies of a person's memory join the same way in any order (`joinOpenings`), and none of them can undo what another knows.
 * Past the cap, the rooms whose greeting belongs latest are the ones kept.
 */
export type Openings = Record<string, { after: number; done?: true }>;

export function joinOpenings(...copies: Array<Openings | undefined>): Openings | undefined {
    const joined = new Map<string, Openings[string]>();
    for (const copy of copies) {
        for (const [roomId, one] of Object.entries(copy ?? {})) {
            const seen = joined.get(roomId);
            joined.set(roomId, { after: Math.min(seen?.after ?? one.after, one.after), ...(seen?.done || one.done ? { done: true as const } : {}) });
        }
    }
    // Ordered by what the records say (never by which copy came first), so the cap keeps the same rooms whatever the order
    const ordered = [...joined].sort(([a, one], [b, other]) => one.after - other.after || (a < b ? -1 : 1));
    return ordered.length ? Object.fromEntries(ordered.slice(-OPENING_ROOMS_KEPT)) : undefined;
}

/** Recent messages a reply reads until Orbit serves the bot's own number: the recommended "Messages it remembers". */
const DEFAULT_HISTORY_WINDOW = 20;

export interface ConversationMessage {
    /** On a Brick's saved greeting: the direct chat (room) it opened, so it is remembered once however often it is read. */
    openingOf?: string;
    message: string;
    sender: 'bot' | 'person';
    timestamp: number;
    spaceName?: string;
    /** URL of an attached file/image/audio/video */
    url?: string;
    /** Media type of the attached file: 'image' | 'audio' | 'video' | 'file' */
    mediaType?: string;
    /** MIME type of the attached file */
    mimeType?: string;
    /** Where it was said and who else was there (#1993). None: from before this was kept, so private. */
    heard?: Heard;
    /** Said out loud and transcribed, not typed: it does not show which language the person writes in. */
    spoken?: true;
    /** A reply of the bot made from a file review's notes (the person's own file material): a later reply that reads this line is made from them too, and is held back from a room someone joined. */
    fromReview?: boolean;
    /** The chat event of something the bot posted on its own: a run tried again, also after a restart, keeps it once. */
    eventId?: string;
}

export interface EmotionalWound {
    type: 'insult' | 'betrayal' | 'abandonment' | 'disrespect' | 'cruelty';
    severity: number;       // 1-10, how severe the wound is
    timestamp: number;
    trigger: string;        // The message that caused it
    healed: number;         // 0-100, how much it has healed (100 = fully healed)
    /** Where the person said what hurt (#1993): a reply other people read knows of it only if they were there. */
    heard?: Heard;
}

export interface EmotionalState {
    // Bot's emotional state toward this person
    botEmotion: {
        anger: number;      // 0-100, how angry bot is at person
        happiness: number;  // 0-100, how happy bot is with person
        trust: number;      // 0-100, how much bot trusts person
        familiarity: number; // 0-100, how familiar bot is with person
    };
    // Person's emotional state toward bot (inferred from sentiment analysis)
    personEmotion: {
        anger: number;      // 0-100, inferred from person messages
        happiness: number;  // 0-100, inferred from person messages
        trust: number;      // 0-100, inferred from person messages
    };
    // Emotional wounds - persistent negative experiences that are hard to forget
    wounds: EmotionalWound[];
    // Sentiment tracking for more accurate emotion inference
    recentSentiment: number; // -100 to 100, rolling average of recent message sentiment
    lastEmotionUpdate: number;
}

export interface PersonalInfo {
    // Personal information mentioned by person
    birthday?: string;           // "2024-01-15" or "January 15"
    name?: string;              // Person's preferred name
    preferences?: string[];     // Likes, dislikes, interests
    facts: Map<string, string>; // Key-value facts (e.g., "favorite_color" -> "blue")
    lastInfoUpdate: number;
    /**
     * Where each thing above was said (#1993), by `name`, `birthday`, `pref:<what>` and `fact:<key>`. A thing with no
     * entry is from before this was kept, or its place is not known: private.
     */
    heard?: Record<string, Heard>;
    /**
     * When the person's line a thing above was drawn from was said (#2003), by the same keys as `heard`. This is what
     * tells a thing said again after it was forgotten from the one that was forgotten. None: from before this was kept.
     */
    drawnFrom?: Record<string, number>;
}

/** How many requests to another Brick a chat's memory remembers it has written down: far more than can be open at once. */
export const KEPT_WORK_MAX = 100;

export interface RelationshipContext {
    firstMet: number;           // Timestamp of first conversation
    lastMet: number;            // Timestamp of last conversation
    totalConversations: number; // Number of conversations
    /** The saved greeting of each direct chat (room). A chat the person replaced by another has its own entry. */
    openings?: Openings;
    totalMessages: number;      // Total messages exchanged
    /** The latest requests to another Brick whose outcome is already in the history (game #2277): offered again, it is not added again, however far the history has moved on. */
    keptWork?: string[];
    importantEvents: Array<{    // Significant events in relationship
        event: string;
        timestamp: number;
        description: string;
        /** Where what it is about was said (#1993). None: private. */
        heard?: Heard;
    }>;
}

/**
 * Pending media item — an uploaded file that couldn't be delivered
 * because the user left the space. Retried on reconnect.
 */
/** The most a file sent in a direct message may be: it is downloaded and uploaded to Matrix whole. */
export const MAX_OUTGOING_MEDIA_BYTES = 50 * 1024 * 1024;

export interface PendingMedia {
    url: string;
    /** The original URL from the tool result, before CDN upload. Used for dedup —
     *  the same media may exist at both the original URL and the CDN URL. */
    originalUrl?: string;
    mediaType: 'image' | 'file' | 'audio' | 'video';
    mimeType: string;
    caption?: string;
    createdAt: number;
    retryCount: number;
    /** Timestamp of the last send attempt, used to enforce MIN_RETRY_INTERVAL */
    lastRetryAt?: number;
    /** A file from an earlier chat sent again (#1508): it is already on the person's list of files. */
    again?: boolean;
    /** What the file is called, when it has a name of its own (a file sent again); otherwise the link's last part. */
    name?: string;
    /** Set when it was made for the one person this memory is about (an answer for them alone, #1993): whatever turn sends it later, it goes to them alone, as they are in the space then. The id is only a marker; it is not used to address it, since a player id can belong to someone else after a restore. */
    audience?: number;
}

export interface AiFeeling {
    personSentiment: number; // -100 to 100
    isInsult: boolean;
    insultSeverity: number; // 1-10 or 0
    context: string; // sarcastic, joking, sincere, frustrated, angry, neutral
}

/** One change of feelings, with what it was felt against: kept as data, so it can be felt again from another starting point. */
export interface FeltChange {
    ai?: AiFeeling;
    botEmotion?: Partial<EmotionalState['botEmotion']>;
    personEmotion?: Partial<EmotionalState['personEmotion']>;
    messages: number;
    wounds: EmotionalWound[];
}

export interface BotPlayerMemory {
    // UUID matching fields (for persistence across sessions)
    userUuid: string; // REQUIRED - WorkAdventure UUID
    userId?: string; // Optional - User.id if authenticated (set by Admin API after UUID matching)
    isGuest?: boolean; // Optional - true if not authenticated (defaults to true)
    playerName?: string; // Persistent display name, round-tripped through Admin API
    
    // Internal tracking (not persisted to Admin API)
    playerId: number; // Internal use only - for in-memory tracking
    
    // Conversation history (last N messages)
    conversationHistory: ConversationMessage[];
    maxHistorySize: number;
    
    // Emotional state
    emotions: EmotionalState;
    
    // Personal information
    personalInfo: PersonalInfo;
    
    // Relationship context
    relationship: RelationshipContext;
    
    // Metadata
    lastUpdated: number;
    createdAt: number;
    /** What changed the feelings while what was saved could not be read: felt again on top of it once it is (PersistentMemory). */
    feltUnread?: FeltChange[];
    
    // Pending media delivery (items that were uploaded but couldn't be sent)
    pendingMedia: PendingMedia[];
    maxPendingMedia: number;

    // Live artifacts a direct-message turn made, waiting to go out as cards with the reply, and the Matrix room the
    // turn is in. Runtime only: nothing here is saved.
    pendingArtifacts?: Array<{ id: string; version: number; title: string; kind: 'app' | 'page' | 'markdown' | 'svg'; maker: string }>;
    dmRoomId?: string;
    /** The Matrix event of the message this turn answers (the start of a computer job is keyed by it). Runtime only. */
    dmEventId?: string;
    /** What the owner just wrote in this chat and the files sent with it: all a request to another Brick may be made from (game #2277). This turn only. */
    workRequest?: { instruction: string; files: import('../ai/BrickTasks').WorkTurn['files'] };
    /** The request tools' view of this reply (who asks, from which message, on which route). This turn only. */
    workTurn?: import('../ai/BrickTasks').WorkTurn;
    /** The id of the request this reply made: the reply carries it, so the game draws the job card. */
    pendingWork?: string;
    /** When that message was written (its `origin_server_ts`). Runtime only. */
    dmEventTs?: number;
    /** What a direct-message turn did about Bricks (game #1996): one it made, a suggestion to show. Goes out with the reply. Runtime only. */
    pendingBricks?: import('../ai/BrickTools').BrickNote[];
    /** This direct-message turn read something from outside the chat (a file, a web page, an App): the Brick does not change itself in it (ai/BrickSelf.ts). Runtime only. */
    outsideRead?: boolean;
    /** Writes the card of a saved change to how much it says down as owed, and gives the id it is sent under. Runtime only. */
    answersSaved?: (note: import('../ai/AnswerTools').AnswersNote) => Promise<string | undefined>;
    /**
     * Orbit refused to carry a job on in this turn and a new job is a sensible next step (GPT's sixth answer, finding 6): the reply carries a separate "Start a new job" button for
     * the job of this title. Nothing is started by it. Runtime only.
     */
    pendingNewJob?: { title: string; running?: string; ask?: boolean };
    /** The line that asked “Start a new job?” in this turn (the start was not made): asked once however often the model calls. Runtime only. */
    newJobAskedLine?: string;
    /** The reply cards (`show_cards`) this turn made: they go out with the reply as its `universe.blocks` field. Runtime only. */
    pendingCards?: import('../ai/ReplyCards').PendingCards;
    /** The room (`universe_show_room`) this turn chose: it goes out with the reply as its room card. Runtime only. */
    pendingRoom?: import('../server/AdminApiService').PlaceView & { later?: boolean };
    /** The web addresses (by `linkKey`) this turn's own web lookups (page reading, a search) showed the Brick: a card's picture is looked for only at one of them. Runtime only. */
    linksSeen?: Set<string>;
    /** The links (by `linkKey`) a card of this chat was already given a picture lookup for: a later compare of the same things may look them up again. Runtime only. */
    cardLinks?: Set<string>;
    /**
     * This turn is the person's tap on "Start a new job" (GPT's sixth answer, finding 6): the job is started afresh, so "try again" is NOT offered to the model in it (a
     * continuation would be refused again). Set for the turn only. Runtime only.
     */
    newJobAsked?: { title: string };
    /** The artifacts the person pointed at by replying to their card in the turn being answered (game #1781), from the
     * chat app. Their pasted links come from the history. Started fresh with each turn. Runtime only. */
    pointedArtifacts?: string[];
    /** What make and change did in the turn being answered, by their arguments, so asking the model again for the same
     * turn (a repeated reply is regenerated) does not make a second copy. Cleared when the next turn starts. Runtime only. */
    artifactCalls?: Map<string, Record<string, unknown>>;
    /** The Instant App runs of the turn being answered, by tool and arguments, so asking the model again for the same turn (a repeated
     * reply is regenerated) never runs or pays a second time. Cleared when the next turn starts. Runtime only. */
    instantCalls?: Map<string, Promise<Record<string, unknown>>>;
    /** The start keys of the computer jobs asked for in this chat, by chat and title, so asking again (a reply written again, a tool call retried, the person asking again) sends
     * the key of the first ask and Orbit answers with the job it made, never a second. An ask whose outcome is open keeps its key for ten minutes; a settled one is cleared when the
     * next turn starts. Runtime only. */
    computerStarts?: Map<string, { key: string; at: number; open: boolean }>;
    /** The confirmations of the computer jobs the reply being written names (see `ConfirmationQueue`): sent once that reply is delivered to the person's chat, dropped when it is not or
     * a newer message replaces it. Runtime only. */
    computerConfirmations?: import('../ai/ComputerTools').ConfirmationQueue;
    /** Brick's controls of its computer jobs in this chat (see `ComputerControlTools`): the question it asked before cancelling or stopping, which only the person's next message can
     * answer, and this turn's controls, so a reply asked again never pauses, cancels or passes a message on twice. Runtime only. */
    computerControls?: import('../ai/ComputerControlTools').ControlState;
    /** "Try again" (piece 8): the ended job Orbit named for THIS turn, when the person asked to try it again (`ComputerTryAgain`); `use_computer` with `try_again` carries it on. Set fresh each turn. Runtime only. */
    computerRetry?: { id: string; title: string };
    /** The ended jobs the last "which job do you mean?" named, in its order, so the answer picks one by its number (see `ComputerToolContext.endedShown`). Runtime only. */
    computerEndedShown?: { ids?: string[]; at?: number; seq?: number };
    /** The jobs of an App that someone else asked for in the turn being answered and that may have run (no answer came back), by job and
     * inputs: the same one is not sent again in this turn (#2006). Cleared when the next turn starts. Runtime only. */
    sharedUncertain?: Set<string>;
    /** The same, while it is still on its way: a second ask for the same job and inputs in the round waits for it. Runtime only. */
    sharedInFlight?: Map<string, Promise<unknown>>;
    /** The Instant tasks of the turn being answered (the key their runs carry, their receipt, whether a rule ended them). Started fresh with each
     * turn, kept for a repeat of the same one. The turn that started it holds it too, so a newer turn never ends an older one's tasks. Runtime only. */
    instantTurn?: import('../ai/InstantTools').InstantTurn;
    /** The songs, images and videos of the turn being answered, by their short names ("m1"), that an artifact may carry
     * (#1510). Started fresh with each turn from its message, added to by its tools. Runtime only: nothing here is saved. */
    turnMedia?: Array<{ ref: string; url: string; kind: 'audio' | 'image' | 'video' | 'file'; by: 'person' | 'tool' }>;
    /** The files send_again is putting or put in the chat in the turn being answered, by their id, with how it went, so
     * the same turn asked again (or the model calling it twice) sends each one once. Cleared when the next turn starts.
     * Runtime only. */
    sentAgain?: Map<string, Promise<string | null>>;
    /** The artifact cards put in this chat again this turn (#1815), by id, so each goes once however often the model asks.
     * Cleared when the next turn starts. Runtime only. */
    cardsAgain?: Map<string, Promise<Record<string, unknown>>>;
    /** The files make_file made this turn, by what they were made from, so the same turn asked again (or the model calling it twice) sends each
     * one once. Cleared when the next turn starts. Runtime only. */
    filesMade?: Map<string, Promise<Record<string, unknown>>>;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Oct 24, 2026, 14:32" in UTC; the prompt's current-time line says the times are UTC. */
export function formatHistoryTime(timestamp: number): string {
    const d = new Date(timestamp);
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}, ${hh}:${mm}`;
}

/**
 * A tool marker with a number in it (`[get_2]`) is stood in for by STAND_OPEN + its digits + STAND_CLOSE while a bot message is read for keys and codes: private-use characters, which the hider does not read through
 * (a zero-width stand-in is taken out by the hider itself as soon as the text holds any key, and its digits would stay glued to a code next to it).
 */
/** Stands in for a "[hidden]" the bot wrote itself while the two readings of its message are laid over each other. */
const OWN_HIDDEN = '\ue002';
const STAND_RUN = /\ue000\d*\ue001?|\ue001/g;
/** `<think>…</think>` blocks taken out, in one pass (a regex tries every unclosed opener against the whole rest of the text). An opener with no closer stays, as it did. */
function withoutThinkBlocks(text: string): string {
    let out = '';
    let last = 0;
    let open = -1;
    for (const m of text.matchAll(/<think>|<\/think>/gi)) {
        const index = m.index ?? 0;
        if (open < 0) {
            if (m[0].length === 7) open = index;
        } else if (m[0].length === 8) {
            out += text.slice(last, open);
            last = index + 8;
            open = -1;
        }
    }
    return out + text.slice(last);
}
/** What is left of a text to read once what the hider hid is taken away: the more of it, the less was hidden. */
const visibleLetters = (text: string): number => text.split(HIDDEN).join('').replace(/[^\p{L}\p{N}]/gu, '').length;

/**
 * The text read with the bot's own "[hidden]" (stood in for by OWN_HIDDEN) taken out, as a key split by one is one key; what that reading hid is laid back over the text with the stand-ins in it
 * (a stand-in is hidden where the characters on both sides of it are). Null when there is none; `mask` is null when the reading cannot be laid over the text.
 */
function readWithoutOwnHidden(text: string): { out: string; mask: Uint8Array | null } | null {
    if (!text.includes(OWN_HIDDEN)) return null;
    const joined = text.split(OWN_HIDDEN).join('');
    // A tool marker the bot's own "[hidden]" held open (`[ge[hidden]t_2]`) is whole once the gap is closed, and goes: what is read is then not the text with stretches hidden, so no mask
    const gapless = withoutToolMarkers(joined, false);
    const out = hideSecrets(gapless);
    if (gapless !== joined) return { out, mask: null };
    const maskless = maybeHidden(gapless, out);
    if (!maskless) return { out, mask: null };
    const mask = new Uint8Array(text.length);
    let at = 0;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === OWN_HIDDEN) mask[i] = at > 0 && at < gapless.length && maskless[at - 1] && maskless[at] ? 1 : 0;
        else mask[i] = maskless[at++];
    }
    return { out, mask };
}
/** The text with a stretch hidden where either reading may have hidden it (null when a reading cannot be laid over the text). A reading is what the hider returned, or the mask of it already laid over the text. */
function hiddenByEither(text: string, outs: (string | Uint8Array)[]): string | null {
    const either = new Uint8Array(text.length);
    for (const out of outs) {
        const mask = typeof out === 'string' ? maybeHidden(text, out) : out;
        if (!mask) return null;
        for (let i = 0; i < mask.length; i++) if (mask[i]) either[i] = 1;
    }
    return hiddenWhere(text, either);
}

export class ConversationMemory {
    private memories: Map<string, BotPlayerMemory> = new Map(); // key: "botId_playerId"
    private readonly holders: Map<string, Holder> = new Map(); // key: "botId_playerId"
    private maxHistorySize: number = 50; // Keep last 50 messages per player
    /** "Messages it remembers" for each bot (Orbit #666): how many recent messages a reply reads. */
    private historyWindow: Map<string, number> = new Map();
    private maxMemories: number = 1000; // Max memories per bot (prevent memory bloat)

    constructor(maxHistorySize: number = 50, maxMemories: number = 1000) {
        this.maxHistorySize = maxHistorySize;
        this.maxMemories = maxMemories;
    }

    /**
     * Tells where a line is being said and who else is there (#1993). Until it is set nothing is stamped, so all of it is
     * private. `sender` says whose line it is: the bot's own reply may have gone to its person alone.
     */
    /** By memory: where the line the reply being made answers was heard (see `turnStarts`). */
    private readonly turns = new WeakMap<BotPlayerMemory, { heard: Heard | undefined; told?: true }>();
    private whoHeard?: (botId: string, playerId: number, spaceName: string, sender?: 'bot' | 'person') => Heard | undefined;

    /** Set once by the bot server: the one place that knows a direct message from a bubble, and who is in the bubble. */
    useHeard(whoHeard: (botId: string, playerId: number, spaceName: string, sender?: 'bot' | 'person') => Heard | undefined): void {
        this.whoHeard = whoHeard;
    }

    /**
     * Where something said in this space right now is heard, and by whom. Undefined when that cannot be told: what is
     * kept then counts as private. Never throws.
     */
    heardIn(botId: string, playerId: number, spaceName: string | undefined, sender?: 'bot' | 'person'): Heard | undefined {
        if (!spaceName || !this.whoHeard) return undefined;
        try {
            return copyHeard(this.whoHeard(botId, playerId, spaceName, sender));
        } catch (error) {
            console.warn('[ConversationMemory] Could not tell who heard a line, so it is kept as private:', error instanceof Error ? error.message : error);
            return undefined;
        }
    }

    /**
     * Stamps one thing known about a person with where it was said. A new value takes the new place (or none). The same
     * value said again adds whoever heard it this time: they have all heard it now.
     */
    private stampInfo(info: PersonalInfo, key: string, heard: Heard | undefined, changed: boolean, at: number): void {
        (info.drawnFrom ??= {})[key] = at;
        const stamps = (info.heard ??= {});
        const next = changed ? copyHeard(heard) : heardAlso(stamps[key], heard);
        if (next) stamps[key] = next;
        else delete stamps[key];
    }

    /**
     * Clean bot message before storing (remove think tags, tool markers, etc.). With `standIn`, a marker with a number in it (`[get_2]`) is not taken out but stood in for
     * (STAND_OPEN, its digits, STAND_CLOSE), so the message can be read for keys and codes with that marker's place and number still in it.
     */
    private dropMarkers(message: string, standIn: boolean): string {
        let cleaned = message;

        // Remove <think>...</think> tags and their content
        cleaned = withoutThinkBlocks(cleaned);

        // Remove tool markers (a marker that was cut open by another one inside it is taken out too, a numbered one stood in for while the message is read)
        cleaned = withoutToolMarkers(cleaned, standIn);
        return cleaned;
    }

    private tidyBotMessage(cleaned: string): string {
        // Clean up extra whitespace
        return cleaned.replace(/\n{3,}/g, '\n\n').trim();
    }

    /**
     * What a bot said, cleaned and with every key, token, password and login code hidden. The cleaning takes a tool marker out, and what it takes out can matter either way:
     * a key whose halves a marker holds apart is one key only once the marker is gone, and a password whose only digit is in a marker (`[get_2]`) is one only while the marker's number is still there
     * (the private-reply path has no read before this). So the message is read both ways, and a stretch is hidden if either way hides it. A message with no numbered marker is read once, after the cleaning.
     */
    private hiddenBotMessage(message: string): string {
        // The stand-in characters are the code's own: any in what the bot said is read as a blank and as nothing (see readEitherWithoutStandIns)
        return readEitherWithoutStandIns(message, (text) => this.hiddenBotMessageRead(text));
    }

    private hiddenBotMessageRead(message: string): string {
        // The stand-in characters are the code's own: any in what the bot said is gone by now (see readEitherWithoutStandIns), so only the stand-ins are read as stand-ins (and a real digit next to one is never lost).
        // A "[hidden]" the bot wrote itself (its history holds some) is put aside while the readings are laid over each other, so it is not taken for a stretch the hider hid.
        // (invisible characters that split a key, or a marker, are taken out first, as the hider reads without them)
        const marked = this.dropMarkers(withoutKeySplitters(message), true);
        // Without its stand-ins a marker that was cut open by a numbered one is whole again, and goes
        const plain = withoutToolMarkers(marked.replace(STAND_RUN, ''), false);
        const numbered = marked.includes(STAND_OPEN);
        if (!numbered && !plain.includes(HIDDEN)) return hideSecrets(this.tidyBotMessage(hideSecrets(plain)));
        const aside = (text: string): string => text.split(HIDDEN).join(OWN_HIDDEN);
        const back = (text: string): string => text.split(OWN_HIDDEN).join(HIDDEN);
        const plainAside = aside(plain);
        const afterAside = hideSecrets(plainAside);
        // A numbered marker's number counts for the read; it is taken out of what is kept, and what is left is read once more
        const readings: string[] = numbered ? [afterAside, hideSecrets(withoutToolMarkers(hideSecrets(aside(marked)).replace(STAND_RUN, ''), false))] : [afterAside];
        // The bot's own "[hidden]" is read as a gap too (a key split by one is one key)
        const gap = readWithoutOwnHidden(plainAside);
        const gapHides = gap !== null && gap.out !== plainAside.split(OWN_HIDDEN).join('');
        if (readings.every((reading) => reading === afterAside) && !gapHides) return hideSecrets(this.tidyBotMessage(back(afterAside)));
        // Each way hides what the others cannot (a key whose halves a marker or a "[hidden]" holds apart; a password whose only digit is in a marker): a stretch is hidden if any way hides it
        const either = hiddenByEither(plainAside, gapHides && gap.mask ? [...readings, gap.mask] : readings);
        if (either !== null && !(gapHides && !gap.mask)) return hideSecrets(this.tidyBotMessage(back(either)));
        // The readings cannot be laid over the text: the one that shows least is kept, and what lies between where it and each other reading first and last differ is hidden in it
        const all = gapHides && !gap.mask ? [...readings, gap.out] : readings;
        const [shows, ...others] = [...all].sort((x, y) => visibleLetters(x) - visibleLetters(y));
        return hideSecrets(this.tidyBotMessage(back(others.reduce((kept, other) => (kept === other ? kept : hiddenBetweenDifferences(kept, other)), shows))));
    }

    /** How many recent messages this bot's replies read ("Messages it remembers", Orbit #666); 20 until Orbit says. */
    setHistoryWindow(botId: string, messages: number): void {
        if (Number.isInteger(messages) && messages > 0) this.historyWindow.set(botId, messages);
    }

    /** How many recent messages this bot's replies read: what "recent" means for what a person pointed at (game #1781). */
    windowFor(botId: string): number {
        return this.historyWindow.get(botId) ?? DEFAULT_HISTORY_WINDOW;
    }

    /** How many messages a person's history keeps for this bot: never below what its replies read. */
    protected historyLimit(botId: string): number {
        return Math.max(this.maxHistorySize, this.windowFor(botId));
    }

    /**
     * The newest line from the person, so a file's note in it can take the short id Orbit gives the file later (#1508).
     * The line itself, not a copy: a reply added meanwhile doesn't move it.
     */
    lastPersonLine(botId: string, playerId: number): ConversationMessage | undefined {
        const history = this.getMemory(botId, playerId)?.conversationHistory;
        for (let i = (history?.length ?? 0) - 1; i >= 0; i--) {
            if (history![i].sender === 'person') return history![i];
        }
        return undefined;
    }

    /**
     * Names the file behind a note in the person's newest line, once Orbit has given it its short id (#1508). Asked as the
     * line is written and used later: it holds the line itself, so a reply added meanwhile doesn't move it.
     */
    fileNoteNamer(botId: string, playerId: number): (note: string, named: string) => void {
        const line = this.lastPersonLine(botId, playerId);
        return (note, named) => {
            if (line) ConversationMemory.nameNote(line, note, named);
        };
    }

    protected static nameNote(line: ConversationMessage, note: string, named: string): void {
        if (line.message.includes(note)) line.message = line.message.replace(note, () => named);
    }

    /** Whether a reply of the bot made from a file review's notes is still in the history this person's next reply reads (it leaves the history with the line itself). */
    holdsReviewWords(botId: string, playerId: number): boolean {
        return this.getMemory(botId, playerId)?.conversationHistory.some((line) => line.fromReview === true) === true;
    }

    /**
     * Add a message to conversation history
     */
    /** The person's newest line was said out loud. */
    markSpoken(botId: string, playerId: number): void {
        const history = this.getMemory(botId, playerId)?.conversationHistory ?? [];
        for (let i = history.length - 1; i >= 0; i--) {
            if (history[i].sender !== 'person') continue;
            history[i].spoken = true;
            return;
        }
    }

    addMessage(
        botId: string,
        playerId: number,
        message: string,
        sender: 'bot' | 'person',
        spaceName?: string,
        /** False for a line the system wrote in the person's turn (about a card they tapped): nothing is learned about them from it. */
        learn = true,
        /** Who heard it when it was said, for a line kept a while after (its files were read first). Otherwise asked now. */
        arrived?: { heard: Heard | undefined },
        /** The line was made from a file review's notes, or (a line the system wrote about an approved file card) names the person's file: kept marked, so a later reply that reads it from the history is held to the same check. */
        fromReview = false
    ): void {
        const memory = this.getOrCreateMemory(botId, playerId);
        const now = Date.now();

        // Clean bot messages before storing (remove think tags and other artifacts)
        let cleanedMessage = message;
        if (sender === 'bot') {
            // What a bot said is kept without any part of a key, token, password or login code, so no later reply can read one back (the person's own words are theirs)
            cleanedMessage = this.hiddenBotMessage(message);
        }

        // Where it is said and who else is there (#1993): kept with the line, and with what is learned from it
        const heard = arrived ? copyHeard(arrived.heard) : this.heardIn(botId, playerId, spaceName, sender);

        // Add message to history
        memory.conversationHistory.push({
            message: cleanedMessage,
            sender,
            timestamp: now,
            spaceName,
            ...(heard ? { heard } : {}),
            ...(fromReview ? { fromReview: true } : {}),
        });

        // Trim history if too long: never below what this bot's replies read
        const keep = this.historyLimit(botId);
        while (memory.conversationHistory.length > keep) {
            memory.conversationHistory.shift();
        }

        // Update relationship stats
        if (sender === 'person') {
            memory.relationship.totalMessages++;
        }
        memory.relationship.lastMet = now;
        memory.lastUpdated = now;

        // NOTE: Emotions are now updated via updateEmotionsFromAI() after AI response
        // This provides more accurate sentiment analysis from the AI
        
        // Extract personal information (birthday, name, preferences, facts)
        if (sender === 'person' && learn) {
            this.extractPersonalInfo(botId, playerId, withoutFileNotes(message), heard, now);
        }
    }

    /**
     * Something the bot posted on its own in a person's direct chat (a reminder, a goal's news), kept in the conversation so
     * their answer to it is read against it. It is not a talk with them: nothing about how often or how lately they met
     * changes, and nothing is learned about them from it. `at`: when it was posted. A chat event already there is not added again.
     */
    addOwnPost(botId: string, playerId: number, message: string, spaceName: string, at: number, eventId: string): void {
        const memory = this.getOrCreateMemory(botId, playerId);
        if (memory.conversationHistory.some((line) => line.eventId === eventId)) return;
        const heard = this.heardIn(botId, playerId, spaceName, 'bot');
        memory.conversationHistory.push({ message: this.hiddenBotMessage(message), sender: 'bot', timestamp: at, spaceName, eventId, ...(heard ? { heard } : {}) });
        const keep = this.historyLimit(botId);
        while (memory.conversationHistory.length > keep) {
            memory.conversationHistory.shift();
        }
        memory.lastUpdated = Date.now();
    }

    /**
     * Drops things a person asked this bot to forget in the chat (#2003), by key, with what was built from them, and tells
     * Orbit. Only a memory that is kept with Orbit has it (PersistentMemory); a memory held in this process alone does not,
     * and the bot then has no tool for it. Returns how many things went.
     */
    forgetThings?(botId: string, playerId: number, keys: ReadonlySet<string>, kinds: ReadonlyMap<string, string>): Promise<number>;
    /** As forgetThings, and how many of them Orbit has not taken yet: those are tried again, but not if this process restarts. */
    forgetThingsReported?(botId: string, playerId: number, keys: ReadonlySet<string>, kinds: ReadonlyMap<string, string>): Promise<{ went: number; waiting: number; durable?: boolean }>;

    /**
     * A reply only this person read, in a space where other people were (#1993): kept as said with nobody else there,
     * so it is never part of an answer anyone else reads.
     */
    addPrivateReply(botId: string, playerId: number, message: string, spaceName: string): void {
        this.addMessage(botId, playerId, message, 'bot', spaceName);
        const history = this.getMemory(botId, playerId)?.conversationHistory;
        const line = history?.[history.length - 1];
        if (line?.sender === 'bot') line.heard = { place: 'nearby', with: [] };
    }

    /**
     * Append a vision-description note to the last person message in history.
     *
     * The vision describe path (AIService) injects the image description into
     * the current turn's prompt, but the behaviors store the ORIGINAL user
     * message before that injection — so without this, follow-ups like
     * "what did you see in that image?" lose the description entirely.
     *
     * Side-effect free by design: no emotion analysis, no personal-info
     * extraction, no relationship/stat mutation — it only annotates the
     * stored message so history stays consistent with what the model saw.
     */
    appendVisionDescription(
        botId: string,
        playerId: number,
        description: string,
        spaceName?: string
    ): void {
        const memory = this.getOrCreateMemory(botId, playerId);
        // Find the most recent person message (the message the image came with): one said in the same space, so a summary
        // of a picture sent in a private talk is never put on a line said in a group while the picture was being read
        for (let i = memory.conversationHistory.length - 1; i >= 0; i--) {
            const entry = memory.conversationHistory[i];
            if (entry.sender === 'person' && (spaceName === undefined || entry.spaceName === spaceName)) {
                // A short summary with no contact details: a picture may hold other people's e-mail addresses and numbers, and
                // its whole text is not something to keep in what the bot reads back every turn
                const kept = visionNoteOf(description);
                if (!kept) return;
                const note = `\n[Image description: ${kept}]`;
                entry.message = entry.message.endsWith('\n')
                    ? `${entry.message}${note.trimStart()}`
                    : `${entry.message}${note}`;
                memory.lastUpdated = Date.now();
                return;
            }
        }
        // No person message to annotate — nothing to do (rare; the describe
        // path only runs for a message that carried an image).
    }

    // NOTE: Rule-based sentiment analysis has been replaced by unified AI emotion analysis.
    // Emotion detection is now done by the AI itself when generating responses.
    // The AI outputs emotion data in [EMOTION_UPDATE] blocks which are parsed and processed
    // via updateEmotionsFromAI() method.
    // Old rule-based code (SENTIMENT_WORDS, NEGATION_WORDS, INSULT_PATTERNS, analyzeSentiment,
    // createEmotionalWound, updateEmotionsFromMessage) has been removed in favor of this approach.

    /**
     * Calculate emotion modifier based on active wounds
     * Returns a modifier that makes it harder to improve emotions when wounds exist
     */
    private getWoundModifier(memory: BotPlayerMemory): { positiveReduction: number; negativeBoost: number; trustPenalty: number } {
        if (!memory.emotions.wounds || memory.emotions.wounds.length === 0) {
            return { positiveReduction: 1, negativeBoost: 1, trustPenalty: 0 };
        }

        let totalWoundSeverity = 0;
        const now = Date.now();

        for (const wound of memory.emotions.wounds) {
            // Wounds heal slowly over time (1% per hour, capped at 90% - scars remain)
            const hoursSinceWound = (now - wound.timestamp) / (1000 * 60 * 60);
            wound.healed = Math.min(90, wound.healed + (hoursSinceWound * 0.1));
            
            // Active wound severity (reduced by healing)
            const activeWoundSeverity = wound.severity * (1 - wound.healed / 100);
            totalWoundSeverity += activeWoundSeverity;
        }

        // More wounds = harder to make bot happy, easier to make them upset
        const woundFactor = Math.min(totalWoundSeverity / 10, 1); // 0-1 scale
        
        return {
            positiveReduction: 1 - (woundFactor * 0.7), // Reduce positive emotion gains by up to 70%
            negativeBoost: 1 + (woundFactor * 0.5),     // Boost negative emotions by up to 50%
            trustPenalty: woundFactor * 30,             // Permanent trust penalty based on wounds
        };
    }

    /**
     * Helper: decay a value toward a target at a given rate
     */
    private decayToward(current: number, target: number, rate: number): number {
        if (current > target) {
            return Math.max(target, current - rate);
        } else if (current < target) {
            return Math.min(target, current + rate);
        }
        return current;
    }

    /**
     * Get all emotional wounds for a bot-player pair
     */
    getEmotionalWounds(botId: string, playerId: number): EmotionalWound[] {
        const memory = this.getMemory(botId, playerId);
        return memory?.emotions?.wounds || [];
    }

    /**
     * Check if bot is holding a grudge (has active wounds that affect behavior)
     */
    isHoldingGrudge(botId: string, playerId: number): boolean {
        const wounds = this.getEmotionalWounds(botId, playerId);
        if (wounds.length === 0) return false;
        
        // Check if any wound is still significantly affecting emotions (< 50% healed)
        return wounds.some(wound => wound.healed < 50 && wound.severity >= 5);
    }

    /**
     * Extract and store personal information from message.
     *
     * `where` is the space the message was said in (or where it was heard, when the caller already knows): each thing
     * learned is stamped with it (#1993). Without it, what is learned counts as private.
     */
    extractPersonalInfo(botId: string, playerId: number, message: string, where?: string | Heard, at: number = Date.now()): void {
        const memory = this.getOrCreateMemory(botId, playerId);
        this.learnFrom(memory, message, typeof where === 'string' ? this.heardIn(botId, playerId, where) : copyHeard(where), at);
    }

    /** Takes into `memory` what a line of the person says about them. */
    protected learnFrom(memory: BotPlayerMemory, message: string, heard: Heard | undefined, at: number): void {
        const info = memory.personalInfo;

        // What the person says about themselves and only that (PersonalInfoRules): not what a line says about the bot, about
        // someone else, or about a task, and nothing said with a "not" kept as if it were said without one.
        // Extract birthday - check for simple "its my birthday" first
        // Only trigger once per conversation (check if already set today)
        const alreadyKnowsBirthdayToday = memory.personalInfo.facts.get('birthday_today') === 'true';

        if (!alreadyKnowsBirthdayToday && birthdayIsToday(message)) {
            // Today is their birthday!
            const today = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
            this.stampInfo(info, 'birthday', heard, memory.personalInfo.birthday !== today, at);
            memory.personalInfo.birthday = today;
            memory.personalInfo.lastInfoUpdate = Date.now();
            memory.personalInfo.facts.set('birthday_today', 'true');
            memory.personalInfo.facts.set('birthday_mentioned_at', Date.now().toString());
            this.addImportantEvent(memory, 'birthday_today', `Player said today is their birthday!`, heard);
        } else if (!alreadyKnowsBirthdayToday) {
            const date = birthdayDateIn(message);
            if (date) {
                this.stampInfo(info, 'birthday', heard, memory.personalInfo.birthday !== date, at);
                memory.personalInfo.birthday = date;
                memory.personalInfo.lastInfoUpdate = Date.now();
                this.addImportantEvent(memory, 'birthday_mentioned', `Player mentioned birthday: ${date}`, heard);
            }
        }

        // Extract name: only when they say it is their own ("my name is Sara", "call me Sara", "I'm Sara")
        const name = nameIn(message);
        if (name) {
            this.stampInfo(info, 'name', heard, memory.personalInfo.name !== name, at);
            memory.personalInfo.name = name;
            memory.personalInfo.lastInfoUpdate = Date.now();
        }

        // Extract likes and dislikes. What they like and then say they do not (or the other way round) moves to the other list.
        const { likes, dislikes } = tastesIn(message);
        for (const like of likes) {
            // The same thing ("pizza" and "pizza (favorite food)" are one): said again with other capitals it is stamped under the spelling that is kept
            const kept = (info.preferences ?? []).find((one) => plainThing(one).toLowerCase() === plainThing(like).toLowerCase());
            if (kept !== undefined && kept.toLowerCase() === like.toLowerCase()) {
                this.stampInfo(info, `pref:${kept}`, heard, false, at);
            } else if (kept !== undefined && plainThing(like) === like) {
                // "I like pizza" after "my favorite food is pizza": nothing is new, so nothing changes: not who heard the favorite, and not
                // the line it was drawn from (that would tell Forget it was said again after it was forgotten)
            } else {
                // New, or a favorite that says more than the plain like kept: it replaces it, with the stamp of the line it came from
                if (kept !== undefined) {
                    info.preferences = (info.preferences ?? []).filter((one) => one !== kept);
                    if (info.heard) delete info.heard[`pref:${kept}`];
                    if (info.drawnFrom) delete info.drawnFrom[`pref:${kept}`];
                }
                this.stampInfo(info, `pref:${like}`, heard, true, at);
                (info.preferences ??= []).push(like);
                info.lastInfoUpdate = Date.now();
            }
            this.dropDislike(info, like);
        }
        for (const dislike of dislikes) {
            this.addDislike(info, dislike, heard, at);
            this.dropLike(info, dislike);
        }

        // Extract emotional/physical states (facts)
        const state = stateIn(message);
        if (state) {
            this.stampInfo(info, 'fact:current_state', heard, memory.personalInfo.facts.get('current_state') !== state, at);
            memory.personalInfo.facts.set('current_state', state);
            memory.personalInfo.facts.set(`${state}_mentioned_at`, Date.now().toString());
            memory.personalInfo.lastInfoUpdate = Date.now();
        }
    }

    /** What they do not like: one fact for each thing, so each keeps where it was said (and who may hear it) and can be forgotten alone. The latest few are kept. */
    private addDislike(info: PersonalInfo, dislike: string, heard: Heard | undefined, at: number): void {
        const label = dislikeLabel(dislike);
        const stored = info.facts.get(label);
        const known = stored?.toLowerCase() === dislike.toLowerCase();
        this.stampInfo(info, `fact:${label}`, heard, !known, at);
        // Said again or new, it counts as the latest, so the oldest is the one that goes. The spelling already kept stays.
        info.facts.delete(label);
        info.facts.set(label, known && stored ? stored : dislike);
        if (!known) info.lastInfoUpdate = Date.now();
        const labels = [...info.facts.keys()].filter((key) => key.startsWith(DISLIKE_LABEL));
        for (const oldest of labels.slice(0, Math.max(0, labels.length - MAX_DISLIKES))) {
            info.facts.delete(oldest);
            if (info.heard) delete info.heard[`fact:${oldest}`];
            if (info.drawnFrom) delete info.drawnFrom[`fact:${oldest}`];
        }
    }

    /** They now say they do not like it: it is no longer something they like. */
    private dropLike(info: PersonalInfo, thing: string): void {
        const before = info.preferences?.length ?? 0;
        info.preferences = (info.preferences ?? []).filter((kept) => {
            // A favorite is kept as "pizza (favorite food)": it is the same thing as "pizza"
            if (plainThing(kept).toLowerCase() !== plainThing(thing).toLowerCase()) return true;
            if (info.heard) delete info.heard[`pref:${kept}`];
            if (info.drawnFrom) delete info.drawnFrom[`pref:${kept}`];
            return false;
        });
        if (info.preferences.length !== before) info.lastInfoUpdate = Date.now();
    }

    /** They now say they like it: it is no longer something they do not like. */
    private dropDislike(info: PersonalInfo, thing: string): void {
        const plain = plainThing(thing);
        const label = dislikeLabel(plain);
        if (info.facts.get(label)?.toLowerCase() !== plain.toLowerCase()) return;
        info.facts.delete(label);
        if (info.heard) delete info.heard[`fact:${label}`];
        if (info.drawnFrom) delete info.drawnFrom[`fact:${label}`];
        info.lastInfoUpdate = Date.now();
    }

    /**
     * Add an important event to relationship history
     */
    addImportantEvent(memory: BotPlayerMemory, eventType: string, description: string, heard?: Heard): void {
        const stamp = copyHeard(heard);
        memory.relationship.importantEvents.push({
            event: eventType,
            timestamp: Date.now(),
            description,
            ...(stamp ? { heard: stamp } : {}),
        });

        // Keep only last 20 events
        if (memory.relationship.importantEvents.length > 20) {
            memory.relationship.importantEvents.shift();
        }
    }

    /**
     * Get conversation history for a bot-player pair
     */
    getConversationHistory(botId: string, playerId: number, limit?: number): ConversationMessage[] {
        const memory = this.getMemory(botId, playerId);
        if (!memory) return [];
        const history = memory.conversationHistory;
        
        if (limit) {
            return history.slice(-limit);
        }
        
        return history;
    }

    /**
     * Get emotional state for a bot-player pair
     */
    getEmotionalState(botId: string, playerId: number): EmotionalState | null {
        const memory = this.getMemory(botId, playerId);
        if (!memory) {
            return null;
        }
        return memory.emotions;
    }

    /**
     * Get personal information for a player
     */
    /**
     * The name this person gave the bot, when a reply for this view may use it (#1993): a name given privately is not
     * said in front of other people.
     */
    nameFor(botId: string, playerId: number, view: MemoryView = 'all'): string | undefined {
        const info = this.getMemory(botId, playerId)?.personalInfo;
        return info?.name && mayUse(info.heard?.name, view) ? info.name : undefined;
    }

    getPersonalInfo(botId: string, playerId: number): PersonalInfo | null {
        const memory = this.getMemory(botId, playerId);
        return memory?.personalInfo || null;
    }

    /**
     * Get relationship context
     */
    getRelationship(botId: string, playerId: number): RelationshipContext | null {
        const memory = this.getMemory(botId, playerId);
        return memory?.relationship || null;
    }

    /**
     * Get full memory for a bot-player pair
     */
    /**
     * Runs work as part of this person's turn. Whatever it reads and writes under this number, however long it takes, is theirs:
     * once the number is let go (the connection ended, or the game gave the number to somebody else) it keeps to their copy.
     * A turn started inside another one for the same number is part of that one.
     */
    turnOf(botId: string, playerId: number): <T>(work: () => T) => T {
        const key = `${botId}_${playerId}`;
        const outer = turns.getStore();
        const turn =
            outer && outer.key === key
                ? outer
                : { memory: this, key, held: this.memories.get(key), holder: this.holderOf(key), forgets: this.forgetsSoFar() };
        return (work) => turns.run(turn, work);
    }

    /** Work that starts something of its own (a message that waited its turn) is no part of the turn that led to it. */
    static outsideTurns<T>(work: () => T): T {
        return turns.exit(work);
    }

    /** The memory this person's turn began with, for work under way: the connection may have ended since. */
    static ofTurn(botId: string, playerId: number): ConversationMemory | undefined {
        const turn = turns.getStore();
        return turn?.key === `${botId}_${playerId}` ? turn.memory : undefined;
    }

    /** The number this work's turn began on has been let go since. */
    static turnIsOver(): boolean {
        const turn = turns.getStore();
        return !!turn && !!turn.memory.pastTurn(turn.key);
    }

    /** This number's memory is nobody's now: the next one to hold the number starts with nothing of the one before. */
    release(botId: string, playerId: number): void {
        this.clearMemory(botId, playerId);
        this.noteLetGo(`${botId}_${playerId}`);
    }

    protected noteLetGo(key: string): void {
        this.holders.delete(key);
    }

    private holderOf(key: string): Holder {
        const holder = this.holders.get(key) ?? { owner: this.ownerOf(key), isLogged: this.loggedOf(key) };
        this.holders.set(key, holder);
        return holder;
    }

    /** The number is this person's, now that it is known: turns under way on it are theirs too. */
    protected noteOwner(key: string, owner: string, isLogged: boolean): void {
        const holder = this.holders.get(key);
        if (holder) Object.assign(holder, { owner, isLogged });
    }

    /** Whether the one holding this number is signed in, where that is known (PersistentMemory). */
    protected loggedOf(_key: string): boolean | undefined {
        return undefined;
    }

    /** The turn this work is part of, when the number has been let go since it began. */
    protected pastTurn(key: string): MemoryTurn | undefined {
        const turn = turns.getStore();
        return turn && turn.memory === this && turn.key === key && turn.holder !== this.holders.get(key) ? turn : undefined;
    }

    /** What a turn reads once its number is let go. Where Forgets are applied (PersistentMemory), one since then empties it. */
    protected heldOf(turn: MemoryTurn): BotPlayerMemory | undefined {
        return turn.held;
    }

    /** A copy of its own for a turn that holds nothing of its person any more, or never did. */
    protected beginHeld(turn: MemoryTurn): BotPlayerMemory {
        return (turn.held = this.blankMemory(Number(turn.key.slice(turn.key.lastIndexOf('_') + 1)), turn.holder));
    }

    /** A turn keeps hold of what its number holds while the number is still theirs. */
    private holdForTurn(key: string, memory: BotPlayerMemory): void {
        const turn = turns.getStore();
        if (!turn || turn.memory !== this || turn.key !== key) return;
        turn.held = memory;
        this.noteCurrent(memory);
    }

    /** A memory a turn has just read while its number was theirs. */
    protected noteCurrent(_memory: BotPlayerMemory): void {}

    protected forgetsSoFar(): number {
        return 0;
    }

    /** A point among the Forgets, to ask later whether one of a person came after it (forgottenAfter). */
    forgetMark(): number {
        return this.forgetsSoFar();
    }

    /** Whether this person, or everyone, has been forgotten since forgetMark() answered `mark`. Only a memory kept with Orbit has Forgets. */
    forgottenAfter(_botId: string, _userUuid: string, _mark: number): boolean {
        return false;
    }

    /** Whose this number is, as far as is known. */
    protected ownerOf(key: string): string | undefined {
        return this.memories.get(key)?.userUuid;
    }

    getMemory(botId: string, playerId: number): BotPlayerMemory | null {
        const key = `${botId}_${playerId}`;
        const past = this.pastTurn(key);
        if (past) return this.heldOf(past) ?? null;
        const memory = this.memories.get(key);
        if (memory) {
            this.holdForTurn(key, memory);
            return memory;
        }
        // Return null if no memory exists (don't create it here)
        return null;
    }

    /**
     * Get all memories (for API access - e.g., emotions endpoint)
     */
    getAllMemories(): Map<string, BotPlayerMemory> {
        return new Map(this.memories);
    }

    /**
     * Get or create memory (internal use)
     */
    private blankMemory(playerId: number, holder?: Holder): BotPlayerMemory {
        const now = Date.now();
        return {
            userUuid: holder?.owner ?? `temp-${playerId}`, // Temporary UUID - will be set by PersistentMemory if available
            // A turn's own copy is saved without ever being on a number again, so it says this itself
            ...(holder?.isLogged === undefined ? {} : { isGuest: !holder.isLogged }),
            playerId,
            conversationHistory: [],
            maxHistorySize: this.maxHistorySize,
            emotions: {
                botEmotion: {
                    anger: 0,
                    happiness: 50, // Neutral
                    trust: 50,
                    familiarity: 0,
                },
                personEmotion: {
                    anger: 0,
                    happiness: 50,
                    trust: 50,
                },
                wounds: [], // Emotional wounds that persist
                recentSentiment: 0, // Neutral sentiment
                lastEmotionUpdate: now,
            },
            personalInfo: {
                facts: new Map(),
                lastInfoUpdate: now,
            },
            relationship: {
                firstMet: now,
                lastMet: now,
                totalConversations: 0,
                totalMessages: 0,
                importantEvents: [],
            },
            lastUpdated: now,
            createdAt: now,
            pendingMedia: [],
            maxPendingMedia: 5,
        };
    }

    /** What a number with no memory begins with. */
    protected startingMemory(_key: string, playerId: number): BotPlayerMemory {
        return this.blankMemory(playerId);
    }

    /** A memory is about to be dropped to make room: the last chance to keep what it holds. */
    protected beforeMakingRoom(_key: string, _memory: BotPlayerMemory): void {}

    protected getOrCreateMemory(botId: string, playerId: number): BotPlayerMemory {
        const key = `${botId}_${playerId}`;
        const past = this.pastTurn(key);
        // A turn whose number has been let go writes into a copy of its own, never into the next holder's
        if (past) return this.heldOf(past) ?? this.beginHeld(past);

        if (!this.memories.has(key)) {
            this.memories.set(key, this.startingMemory(key, playerId));

            // Cleanup old memories if we exceed limit
            if (this.memories.size > this.maxMemories) {
                this.cleanupOldMemories();
            }
        }

        const memory = this.memories.get(key)!;
        this.holdForTurn(key, memory);
        return memory;
    }

    /**
     * Set bot's emotional state (for AI-driven emotions)
     */
    setBotEmotion(botId: string, playerId: number, emotion: Partial<EmotionalState['botEmotion']>): void {
        const memory = this.getOrCreateMemory(botId, playerId);
        this.noteFelt(botId, memory, { botEmotion: emotion });
        memory.emotions.botEmotion = {
            ...memory.emotions.botEmotion,
            ...emotion,
        };
        memory.emotions.lastEmotionUpdate = Date.now();
        memory.lastUpdated = Date.now();
    }

    /**
     * Update emotions from AI analysis (unified emotion system)
     * This is the primary emotion update method - called after AI generates response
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
        const memory = this.getOrCreateMemory(botId, playerId);
        const emotions = memory.emotions;
        const now = Date.now();

        // Initialize wounds array if missing
        if (!emotions.wounds) {
            emotions.wounds = [];
        }

        this.noteFelt(botId, memory, { ai: aiEmotions });

        // Get wound modifier (makes emotions "sticky" after negative experiences)
        const woundMod = this.getWoundModifier(memory);

        // Create emotional wound if this is a severe insult
        if (aiEmotions.isInsult && aiEmotions.insultSeverity >= 4) {
            this.createEmotionalWoundFromAI(memory, aiEmotions.insultSeverity, aiEmotions.context);
        }

        const sentiment = aiEmotions.personSentiment;
        this.feel(memory, aiEmotions, woundMod);

        emotions.lastEmotionUpdate = now;
        memory.lastUpdated = now;

        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[ConversationMemory] AI emotions updated for ${botId}_${playerId}:`, {
                sentiment,
                isInsult: aiEmotions.isInsult,
                context: aiEmotions.context,
                botEmotion: emotions.botEmotion,
                personEmotion: emotions.personEmotion,
            });
        }
    }

    /** A change of feelings is about to be made to this memory (PersistentMemory keeps those made while unread). */
    protected noteFelt(_botId: string, _memory: BotPlayerMemory, _change: Pick<FeltChange, 'ai' | 'botEmotion' | 'personEmotion'>): void {}

    /** Feels these changes again, in order, from the feelings and the history of another copy of the same person. */
    protected feelAgain(from: BotPlayerMemory, changes: FeltChange[]): EmotionalState {
        const emotions: EmotionalState = {
            ...from.emotions,
            botEmotion: { ...from.emotions.botEmotion },
            personEmotion: { ...from.emotions.personEmotion },
        };
        // Once: a wound heals a little each time it is weighed, and keeps what it healed for the next change
        const theirs = from.emotions.wounds.map((wound) => ({ ...wound }));
        for (const change of changes) {
            emotions.wounds = [...theirs, ...change.wounds.map((wound) => ({ ...wound }))];
            const then = { ...from, emotions, relationship: { ...from.relationship, totalMessages: from.relationship.totalMessages + change.messages } };
            if (change.ai) this.feel(then, change.ai, this.getWoundModifier(then));
            if (change.botEmotion) emotions.botEmotion = { ...emotions.botEmotion, ...change.botEmotion };
            if (change.personEmotion) emotions.personEmotion = { ...emotions.personEmotion, ...change.personEmotion };
        }
        return emotions;
    }

    /** What one answer of the AI does to the numbers. */
    private feel(memory: BotPlayerMemory, aiEmotions: AiFeeling, woundMod: { positiveReduction: number; negativeBoost: number; trustPenalty: number }): void {
        const emotions = memory.emotions;
        // Update person emotions based on AI-detected sentiment
        const sentiment = aiEmotions.personSentiment;
        
        // Handle sarcasm: if context is sarcastic, the actual sentiment is opposite of literal
        // AI should already account for this, but we add a note for debugging
        if (aiEmotions.context === 'sarcastic') {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[ConversationMemory] Sarcasm detected - AI sentiment: ${sentiment}`);
            }
        }

        if (sentiment < -30) {
            // Strongly negative sentiment - person is upset/angry
            const angerIncrease = Math.abs(sentiment) * 0.5 * woundMod.negativeBoost;
            emotions.personEmotion.anger = Math.min(100, emotions.personEmotion.anger + angerIncrease);
            emotions.personEmotion.happiness = Math.max(0, emotions.personEmotion.happiness - angerIncrease * 0.5);
            emotions.personEmotion.trust = Math.max(0, emotions.personEmotion.trust - angerIncrease * 0.3);
            
            // Bot also gets upset when mistreated
            if (aiEmotions.isInsult) {
                emotions.botEmotion.anger = Math.min(100, emotions.botEmotion.anger + (aiEmotions.insultSeverity * 8));
                emotions.botEmotion.happiness = Math.max(0, emotions.botEmotion.happiness - (aiEmotions.insultSeverity * 5));
                emotions.botEmotion.trust = Math.max(0, emotions.botEmotion.trust - (aiEmotions.insultSeverity * 10));
            } else {
                emotions.botEmotion.anger = Math.min(100, emotions.botEmotion.anger + angerIncrease * 0.3);
                emotions.botEmotion.happiness = Math.max(0, emotions.botEmotion.happiness - angerIncrease * 0.2);
                emotions.botEmotion.trust = Math.max(0, emotions.botEmotion.trust - Math.abs(sentiment) * 0.1);
            }
        } else if (sentiment < 0) {
            // Mildly negative sentiment
            const negativity = Math.abs(sentiment);
            const angerIncrease = negativity * 0.3 * woundMod.negativeBoost;
            emotions.personEmotion.anger = Math.min(100, emotions.personEmotion.anger + angerIncrease);
            emotions.personEmotion.happiness = Math.max(0, emotions.personEmotion.happiness - angerIncrease * 0.3);
            emotions.personEmotion.trust = Math.max(0, emotions.personEmotion.trust - negativity * 0.15);
            
            emotions.botEmotion.anger = Math.min(100, emotions.botEmotion.anger + angerIncrease * 0.2);
            emotions.botEmotion.happiness = Math.max(0, emotions.botEmotion.happiness - angerIncrease * 0.15);
            emotions.botEmotion.trust = Math.max(0, emotions.botEmotion.trust - negativity * 0.08);
        } else if (sentiment > 30) {
            // Positive sentiment - person is happy
            const happyIncrease = sentiment * 0.3 * woundMod.positiveReduction;
            emotions.personEmotion.happiness = Math.min(100, emotions.personEmotion.happiness + happyIncrease);
            emotions.personEmotion.anger = Math.max(0, emotions.personEmotion.anger - happyIncrease * 0.3);
            emotions.personEmotion.trust = Math.min(100, emotions.personEmotion.trust + happyIncrease * 0.2);
            
            emotions.botEmotion.happiness = Math.min(100, emotions.botEmotion.happiness + happyIncrease * 0.5);
            
            // Trust only improves if there are no active wounds
            if (woundMod.trustPenalty < 10) {
                emotions.botEmotion.trust = Math.min(100, emotions.botEmotion.trust + happyIncrease * 0.2);
            }
        } else {
            // Neutral sentiment - slight decay toward baseline
            const decayRate = 0.5;
            emotions.personEmotion.anger = Math.max(0, emotions.personEmotion.anger - decayRate);
            emotions.personEmotion.happiness = this.decayToward(emotions.personEmotion.happiness, 50, decayRate);
            emotions.personEmotion.trust = this.decayToward(emotions.personEmotion.trust, 50, decayRate * 0.2);
            emotions.botEmotion.anger = Math.max(0, emotions.botEmotion.anger - decayRate * 0.5);
        }

        // Apply trust penalty from wounds
        emotions.botEmotion.trust = Math.max(0, emotions.botEmotion.trust - woundMod.trustPenalty * 0.1);

        // Increase familiarity for non-hostile interactions
        if (sentiment >= -20 && !aiEmotions.isInsult) {
            const familiarityIncrease = Math.min(2, Math.max(0.5, 100 / (memory.relationship.totalMessages + 1)));
            emotions.botEmotion.familiarity = Math.min(100, emotions.botEmotion.familiarity + familiarityIncrease);
        } else if (aiEmotions.isInsult || sentiment < -50) {
            // Severe negativity decreases familiarity
            emotions.botEmotion.familiarity = Math.max(0, emotions.botEmotion.familiarity - 2);
        }
    }

    /**
     * Create emotional wound from AI-detected insult
     */
    private createEmotionalWoundFromAI(memory: BotPlayerMemory, severity: number, context: string): void {
        if (!memory.emotions.wounds) {
            memory.emotions.wounds = [];
        }

        // Determine wound type from context
        let woundType: EmotionalWound['type'] = 'insult';
        if (context.includes('cruel') || context.includes('angry')) {
            woundType = 'cruelty';
        } else if (context.includes('abandon') || context.includes('leave')) {
            woundType = 'abandonment';
        } else if (context.includes('betray') || context.includes('lie')) {
            woundType = 'betrayal';
        }

        // What hurt is something the person said since the bot last spoke: the wound is heard where that was (#1993).
        // With more than one such line (they wrote again while the answer was being made), it cannot be told which
        // one hurt, so only the people who heard every one of them heard the wound, and nobody if any was private.
        let heard: Heard | undefined;
        let lines = 0;
        for (let i = memory.conversationHistory.length - 1; i >= 0; i--) {
            const line = memory.conversationHistory[i];
            if (line.sender !== 'person') {
                if (lines > 0) break;
                continue;
            }
            const stamp = copyHeard(line.heard);
            heard = lines++ === 0 ? stamp : heardByBoth(heard, stamp);
            if (!heard) break;
        }
        // The line the reply now ending was started for counts too, wherever it is in the history by now: an answer
        // to an earlier message may have been kept after it, and a later line may have come in front of other people
        const turn = this.turns.get(memory);
        if (turn) heard = lines === 0 ? copyHeard(turn.heard) : heardByBoth(heard, turn.heard);

        const wound: EmotionalWound = {
            type: woundType,
            severity: Math.min(10, severity),
            timestamp: Date.now(),
            trigger: `AI-detected ${context} insult (severity: ${severity})`,
            healed: 0,
            ...(heard ? { heard } : {}),
        };

        memory.emotions.wounds.push(wound);
        
        this.addImportantEvent(memory, `emotional_wound_${woundType}`, 
            `AI detected ${woundType} (severity: ${severity})`, heard);

        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[ConversationMemory] ⚠️ AI emotional wound created: ${woundType} (severity: ${severity})`);
        }
    }

    /**
     * A reply to this person starts now: the newest thing they said is what it answers, and where that was heard is
     * kept until the next reply starts, for a wound the reply's analysis finds (#1993).
     */
    turnStarts(botId: string, playerId: number): void {
        const memory = this.getMemory(botId, playerId);
        if (!memory) return;
        // The behaviour said which line this reply answers (see `turnAnswers`): that holds, whatever was said since
        if (this.turns.get(memory)?.told) return;
        this.turns.set(memory, { heard: copyHeard(this.lastPersonLine(botId, playerId)?.heard) });
    }

    /**
     * The reply now starting answers these lines, heard by these people when each came (#1993). A line that waited in
     * line is no longer the newest by the time it is answered, so the one who kept it in line says where it was heard.
     * Several lines answered as one: only the people who heard every one of them, and nobody if any was private.
     */
    turnAnswers(botId: string, playerId: number, lines: ReadonlyArray<Heard | undefined>): void {
        const memory = this.getMemory(botId, playerId);
        if (!memory) return;
        let heard: Heard | undefined;
        lines.forEach((line, index) => {
            heard = index === 0 ? copyHeard(line) : heardByBoth(heard, line);
        });
        this.turns.set(memory, { heard, told: true });
    }

    /**
     * Puts a Brick's saved greeting in where it was said: after what had been said with this person before that chat's first turn
     * (`after`), and before everything since, without counting it as a conversation or a meeting (the turn that follows decides
     * that). The line names its chat, so the greeting is kept once even when the note that it was settled is lost (a stale copy
     * saved by another server). Like any line it drops off when the history is full of newer ones.
     */
    restoreOpening(botId: string, playerId: number, words: string, spaceName: string, after: number, roomId: string): void {
        const memory = this.getOrCreateMemory(botId, playerId);
        const history = memory.conversationHistory;
        if (history.some((line) => line.openingOf === roomId)) return;
        const message = this.hiddenBotMessage(words);
        const found = history.findIndex((line) => line.timestamp > after);
        const next = history[found];
        const timestamp = Math.max(after + 1, next ? next.timestamp - 1 : Date.now());
        const heard = this.heardIn(botId, playerId, spaceName, 'bot');
        history.splice(next ? found : history.length, 0, { message, sender: 'bot', timestamp, spaceName, openingOf: roomId, ...(heard ? { heard } : {}) });
        const keep = this.historyLimit(botId);
        while (history.length > keep) history.shift();
        memory.lastUpdated = Date.now();
    }

    /** Whether the saved greeting of this direct chat (room) is settled. A chat's greeting is only ever settled by a look at that chat. */
    openingSettled(botId: string, playerId: number, roomId: string): boolean {
        return this.getMemory(botId, playerId)?.relationship?.openings?.[roomId]?.done === true;
    }

    /** Whether this chat's own look-up failed before, so it is still to be made. */
    helloOwedIn(botId: string, playerId: number, roomId: string): boolean {
        const known = this.getMemory(botId, playerId)?.relationship?.openings?.[roomId];
        return !!known && !known.done;
    }

    /** Where this chat's greeting belongs: as noted at its first turn, or after everything said so far when this is that turn. */
    openingAfter(botId: string, playerId: number, roomId: string): number {
        const memory = this.getMemory(botId, playerId);
        return memory?.relationship?.openings?.[roomId]?.after ?? memory?.conversationHistory?.at(-1)?.timestamp ?? 0;
    }

    /** What a look at this chat's saved greeting came to: settled (put in, or none there) or owed (the look could not be made, so it is made again). */
    setOpening(botId: string, playerId: number, roomId: string, state: 'settled' | 'owed', after = this.openingAfter(botId, playerId, roomId)): void {
        const relationship = this.getOrCreateMemory(botId, playerId).relationship;
        // A new object, never changed in place: copies of a memory share it
        relationship.openings = joinOpenings(relationship.openings, { [roomId]: state === 'settled' ? { after, done: true } : { after } });
    }

    /**
     * Mark conversation start
     */
    startConversation(botId: string, playerId: number): void {
        const memory = this.getOrCreateMemory(botId, playerId);
        const now = Date.now();
        this.countConversation(memory, now);
        memory.relationship.lastMet = now;
        memory.lastUpdated = now;
    }

    /** One more conversation with this person, their first one noted as such. */
    protected countConversation(memory: BotPlayerMemory, at: number): void {
        if (memory.relationship.totalConversations === 0) {
            memory.relationship.firstMet = at;
            this.addImportantEvent(memory, 'first_meeting', 'First conversation with player', nothingSaid());
        }
        memory.relationship.totalConversations++;
    }

    /**
     * Auto-delivered media notification — tells the bot that media items it
     * GENERATED SUCCESSFULLY (but couldn't deliver) are being re-sent alongside
     * the greeting. Media-agnostic — works for images, files, audio, video.
     * Reads pendingMedia directly (no fact) so the AI always knows about
     * pending items at turn start, whether from re-entry or orphaned tool
     * results from a previous turn. Items in retry cooldown (lastRetryAt
     * within 10s) are excluded — they won't be delivered this turn.
     *
     * Kept out of getConversationContext: it toggles between calls, so it
     * goes at the very end of the system prompt, after everything the
     * provider can cache (issue #1333).
     */
    getPendingMediaNotice(botId: string, playerId: number): string {
        const memory = this.getMemory(botId, playerId);
        if (!memory) {
            return '';
        }
        const now = Date.now();
        const MIN_RETRY_INTERVAL_MS = 10_000;
        const deliverableCount = memory.pendingMedia?.filter(p =>
            p.retryCount < 3 &&
            (!p.lastRetryAt || (now - p.lastRetryAt) >= MIN_RETRY_INTERVAL_MS)
        ).length || 0;
        if (deliverableCount === 0) {
            return '';
        }
        return `[System: ${deliverableCount} media item(s) from the previous session are being delivered alongside this message. Do NOT generate or request them again.]`;
    }

    /**
     * Whether a reply for this view would be built without something the bot knows about this person (#1993): only then
     * can a question need more than everyone here may read.
     */
    leavesOut(botId: string, playerId: number, view: MemoryView): boolean {
        // The mood line is rendered the same for both views here: what it says of the person's mood is kept out of a
        // group on purpose (see getConversationContext), and that must not count as "something was left out".
        return (
            view !== 'all' &&
            this.buildConversationContext(botId, playerId, 'all', true) !== this.buildConversationContext(botId, playerId, view, true)
        );
    }

    /**
     * Get conversation context for AI (formatted for prompt)
     * Returns natural, human-like context that feels like remembering a friend
     *
     * This is the one place memory becomes words a model reads. `view` says who will read the reply (#1993): 'all' is
     * the person alone (a direct message, or nobody else in the bubble), and everything is there. With other people
     * present, only what all of them were there for is: a line said in a direct message or alone with the bot, a fact
     * learned there and anything kept before places were kept is left out entirely, so the reply holds no secret to keep.
     */
    getConversationContext(botId: string, playerId: number, view: MemoryView = 'all'): string {
        return this.buildConversationContext(botId, playerId, view, false);
    }

    /**
     * `comparing` is for leavesOut only: it renders the mood line the same for every view (the bot's own feeling, nothing
     * about the person's mood, no extra sentence), so two views differ only by what was heard.
     */
    private buildConversationContext(botId: string, playerId: number, view: MemoryView, comparing: boolean): string {
        const memory = this.getMemory(botId, playerId);
        if (!memory) {
            return '';
        }

        const context: string[] = [];
        const emotions = memory.emotions;
        const relationship = memory.relationship;
        const stamps = memory.personalInfo.heard ?? {};
        const known = (key: string) => mayUse(stamps[key], view);
        // What the reply may use of what is known about them
        const personalInfo = {
            name: memory.personalInfo.name && known('name') ? memory.personalInfo.name : undefined,
            birthday: memory.personalInfo.birthday && known('birthday') ? memory.personalInfo.birthday : undefined,
            preferences: (memory.personalInfo.preferences ?? []).filter((preference) => known(`pref:${preference}`)),
            facts: new Map([...memory.personalInfo.facts.entries()].filter(([key]) => known(`fact:${key}`))),
        };
        const playerName = personalInfo.name || `this person`;

        // Build natural relationship narrative
        const daysSinceFirstMet = Math.floor((Date.now() - relationship.firstMet) / (1000 * 60 * 60 * 24));
        const daysSinceLastMet = Math.floor((Date.now() - relationship.lastMet) / (1000 * 60 * 60 * 24));
        
        // Natural relationship context based on history
        if (relationship.totalConversations === 1) {
            context.push(`You just met ${playerName} for the first time.`);
        } else if (daysSinceLastMet > 30) {
            context.push(`You haven't seen ${playerName} in over a month. You've talked ${relationship.totalConversations} times before.`);
        } else if (daysSinceLastMet > 7) {
            context.push(`You haven't seen ${playerName} in ${daysSinceLastMet} days. You've talked ${relationship.totalConversations} times before.`);
        } else if (daysSinceLastMet > 1) {
            context.push(`You last saw ${playerName} ${daysSinceLastMet} days ago. You've had ${relationship.totalConversations} conversations together.`);
        } else if (relationship.totalConversations > 10) {
            context.push(`You know ${playerName} very well - you've talked ${relationship.totalConversations} times.`);
        } else if (relationship.totalConversations > 5) {
            context.push(`You know ${playerName} well - you've talked ${relationship.totalConversations} times.`);
        } else if (relationship.totalMessages > 20) {
            context.push(`You've had several conversations with ${playerName} - ${relationship.totalMessages} messages exchanged.`);
        } else {
            context.push(`You've talked with ${playerName} ${relationship.totalConversations} times before.`);
        }

        // Natural personal information recall
        const personalDetails: string[] = [];
        if (personalInfo.name) {
            personalDetails.push(`Their name is ${personalInfo.name}`);
        }
        if (personalInfo.birthday) {
            const today = new Date();
            const birthdayDate = this.parseBirthdayDate(personalInfo.birthday);
            if (birthdayDate && this.isBirthdayToday(birthdayDate, today)) {
                personalDetails.push(`Today is their birthday!`);
            } else {
                personalDetails.push(`Their birthday is ${personalInfo.birthday}`);
            }
        }
        if (personalInfo.preferences && personalInfo.preferences.length > 0) {
            personalDetails.push(`They like: ${personalInfo.preferences.join(', ')}`);
        }

        const dislikes = [...personalInfo.facts.entries()].filter(([key]) => key.startsWith(DISLIKE_LABEL)).map(([, value]) => value);
        if (dislikes.length > 0) {
            personalDetails.push(`They don't like: ${dislikes.join(', ')}`);
        }

        // Natural facts recall (especially current state)
        const currentState = personalInfo.facts.get('current_state');
        if (currentState) {
            personalDetails.push(`They mentioned they're ${currentState} right now`);
        }

        // Add other notable facts naturally
        const otherFacts: string[] = [];
        for (const [key, value] of personalInfo.facts.entries()) {
            if (key !== 'current_state' && !key.startsWith(DISLIKE_LABEL) && !key.endsWith('_mentioned_at') && !key.startsWith('birthday_')) {
                otherFacts.push(`${key}: ${value}`);
            }
        }
        if (otherFacts.length > 0) {
            personalDetails.push(`You remember: ${otherFacts.join(', ')}`);
        }

        if (personalDetails.length > 0) {
            context.push(`\nWhat you know about them: ${personalDetails.join('. ')}.`);
        }

        // Natural emotion expression
        // With other people here, how the person seemed is left out: the bot reads it from private talks too, so saying
        // it in front of others could give a private moment away. The bot keeps its own feeling, and keeps the reason to
        // itself, so it does not turn flat the moment a third person walks up.
        const inGroup = view !== 'all';
        const botFeelingsDesc = this.describeEmotionNatural(emotions.botEmotion);
        const personFeelingsDesc = inGroup ? '' : this.describeEmotionNatural(emotions.personEmotion);
        const groupFeelingNote = inGroup && !comparing && botFeelingsDesc;

        if (botFeelingsDesc || (personFeelingsDesc && !comparing)) {
            const emotionParts: string[] = [];
            if (botFeelingsDesc) {
                emotionParts.push(`You feel ${botFeelingsDesc}`);
            }
            if (personFeelingsDesc && !comparing) {
                emotionParts.push(`They seem ${personFeelingsDesc}`);
            }
            if (emotionParts.length > 0) {
                context.push(`\nEmotional context: ${emotionParts.join(', ')}.`);
            }
            if (groupFeelingNote) {
                context.push(
                    `Other people are here: keep the reason for how you feel to yourself, and do not bring up anything from your private talks.`
                );
            }
        }

        // Emotional wounds - persistent negative experiences that affect behavior
        if (emotions.wounds && emotions.wounds.length > 0) {
            const activeWounds = emotions.wounds.filter(w => w.healed < 50 && mayUse(w.heard, view));
            if (activeWounds.length > 0) {
                context.push(`\n⚠️ EMOTIONAL WOUNDS (These deeply affect how you feel about this person):`);
                for (const wound of activeWounds) {
                    const woundAge = Math.floor((Date.now() - wound.timestamp) / (1000 * 60 * 60 * 24));
                    const severity = wound.severity >= 7 ? 'severely' : wound.severity >= 5 ? 'significantly' : 'moderately';
                    const healStatus = wound.healed > 30 ? ' (slowly healing)' : wound.healed > 10 ? ' (still fresh)' : ' (very raw)';
                    
                    let woundDesc = '';
                    switch (wound.type) {
                        case 'insult':
                            woundDesc = `They insulted you ${severity}${healStatus}`;
                            break;
                        case 'cruelty':
                            woundDesc = `They were cruel to you ${severity}${healStatus}`;
                            break;
                        case 'betrayal':
                            woundDesc = `You feel betrayed by them${healStatus}`;
                            break;
                        case 'abandonment':
                            woundDesc = `They made you feel abandoned${healStatus}`;
                            break;
                        case 'disrespect':
                            woundDesc = `They disrespected you ${severity}${healStatus}`;
                            break;
                    }
                    
                    if (woundAge === 0) {
                        context.push(`- ${woundDesc}. They said: "${wound.trigger.substring(0, 50)}..." (today)`);
                    } else if (woundAge === 1) {
                        context.push(`- ${woundDesc}. They said: "${wound.trigger.substring(0, 50)}..." (yesterday)`);
                    } else {
                        context.push(`- ${woundDesc}. They said: "${wound.trigger.substring(0, 50)}..." (${woundAge} days ago)`);
                    }
                }
                context.push(`You have NOT forgiven them. Be guarded, hurt, or upset. Don't easily trust their nice words.`);
            }
        }

        // Recent conversation (natural flow with timestamps for context)
        // "Messages it remembers" (Orbit #666), then what this reply may read of them: never further back than the bot reads alone
        const recentHistory = memory.conversationHistory.slice(-this.windowFor(botId)).filter((msg) => mayUse(msg.heard, view));
        if (recentHistory.length > 0) {
            context.push(`\nRecent conversation:`);
            recentHistory.forEach((msg, index) => {
                const sender = msg.sender === 'bot' ? 'You' : 'They';
                // Fixed UTC date and time instead of "N minutes ago": a line
                // that is written once never changes, so the provider can
                // keep serving it from its prompt cache (issue #1333). The
                // current date and time sit at the end of the prompt, so the
                // bot still sees multi-day gaps (issue #268) by comparing.
                context.push(`${sender}: "${msg.message}" (${formatHistoryTime(msg.timestamp)})`);
            });
        }

        // Important events (natural memory)
        if (memory.relationship.importantEvents.length > 0) {
            const recentEvents = memory.relationship.importantEvents.slice(-3).filter((event) => mayUse(event.heard, view)); // Last 3 events
            if (recentEvents.length > 0) {
                context.push(`\nNotable moments: ${recentEvents.map(e => e.description).join('; ')}.`);
            }
        }

        return context.join('\n');
    }

    /**
     * Parse birthday string to Date object
     */
    private parseBirthdayDate(birthdayStr: string): Date | null {
        try {
            // Try parsing formats like "January 15" or "1/15"
            const parts = birthdayStr.split(/[\s\/-]+/);
            if (parts.length >= 2) {
                const monthNames = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
                const monthStr = parts[0].toLowerCase();
                const monthIndex = monthNames.findIndex(m => m.startsWith(monthStr));
                if (monthIndex >= 0) {
                    const day = parseInt(parts[1]);
                    if (day >= 1 && day <= 31) {
                        const date = new Date();
                        date.setMonth(monthIndex);
                        date.setDate(day);
                        return date;
                    }
                }
            }
        } catch (e) {
            // Ignore parsing errors
        }
        return null;
    }

    /**
     * Check if birthday is today
     */
    private isBirthdayToday(birthdayDate: Date, today: Date): boolean {
        return birthdayDate.getMonth() === today.getMonth() && birthdayDate.getDate() === today.getDate();
    }

    /**
     * Describe emotional state in natural, human-like language
     */
    private describeEmotionNatural(emotion: EmotionalState['botEmotion'] | EmotionalState['personEmotion']): string {
        const parts: string[] = [];

        // Anger
        if (emotion.anger > 70) {
            parts.push(`quite angry`);
        } else if (emotion.anger > 50) {
            parts.push(`frustrated`);
        } else if (emotion.anger > 30) {
            parts.push(`a bit annoyed`);
        }

        // Happiness
        if (emotion.happiness > 80) {
            parts.push(`really happy`);
        } else if (emotion.happiness > 65) {
            parts.push(`happy`);
        } else if (emotion.happiness < 30) {
            parts.push(`a bit down`);
        }

        // Trust (only for bot emotion)
        if ('trust' in emotion) {
            if (emotion.trust > 75) {
                parts.push(`trusting`);
            } else if (emotion.trust < 30) {
                parts.push(`wary`);
            }
        }

        // Familiarity (only for bot emotion)
        if ('familiarity' in emotion) {
            if (emotion.familiarity > 60) {
                parts.push(`comfortable with them`);
            } else if (emotion.familiarity < 20) {
                parts.push(`still getting to know them`);
            }
        }

        return parts.length > 0 ? parts.join(', ') : '';
    }

    /**
     * Describe emotional state in natural language
     * Returns empty string if emotions are at default/neutral values
     * IMPORTANT: Do NOT return "neutral" as the AI will literally say "I'm neutral"
     */
    private describeEmotion(emotion: EmotionalState['botEmotion'] | EmotionalState['personEmotion']): string {
        const parts: string[] = [];

        if (emotion.anger > 30) {
            parts.push(`slightly irritated (${Math.round(emotion.anger)}%)`);
        }
        if (emotion.anger > 50) {
            parts.pop(); // Remove "slightly irritated"
            parts.push(`angry (${Math.round(emotion.anger)}%)`);
        }
        if (emotion.happiness > 65) {
            parts.push(`happy (${Math.round(emotion.happiness)}%)`);
        } else if (emotion.happiness < 35) {
            parts.push(`unhappy (${Math.round(emotion.happiness)}%)`);
        }
        if ('familiarity' in emotion && emotion.familiarity > 40) {
            parts.push(`familiar with this person (${Math.round(emotion.familiarity)}%)`);
        }
        if ('trust' in emotion && emotion.trust > 65) {
            parts.push(`trusting (${Math.round(emotion.trust)}%)`);
        } else if ('trust' in emotion && emotion.trust < 35) {
            parts.push(`wary (${Math.round(emotion.trust)}%)`);
        }

        // Return empty string for neutral state - never return "neutral" as text
        return parts.length > 0 ? parts.join(', ') : '';
    }

    /**
     * Cleanup old memories (LRU eviction)
     */
    private cleanupOldMemories(): void {
        // Sort by lastUpdated, remove oldest
        const sorted = Array.from(this.memories.entries())
            .sort((a, b) => a[1].lastUpdated - b[1].lastUpdated);

        // Remove oldest 10%
        const toRemove = Math.ceil(this.memories.size * 0.1);
        for (let i = 0; i < toRemove; i++) {
            this.beforeMakingRoom(sorted[i][0], sorted[i][1]);
            this.memories.delete(sorted[i][0]);
        }
    }

    /**
     * Get all memories for a bot (for persistence)
     */
    getAllMemoriesForBot(botId: string): BotPlayerMemory[] {
        return Array.from(this.memories.values())
            .filter(memory => {
                // Extract botId from key (format: "botId_playerId")
                const key = Array.from(this.memories.entries())
                    .find(([_, mem]) => mem === memory)?.[0];
                return key?.startsWith(`${botId}_`);
            });
    }

    /**
     * Load memories from storage
     */
    loadMemories(botId: string, memories: BotPlayerMemory[]): void {
        for (const memory of memories) {
            const key = `${botId}_${memory.playerId}`;
            this.memories.set(key, memory);
        }
    }

    /**
     * Clear memory for a specific bot-player pair
     */
    clearMemory(botId: string, playerId: number): void {
        const key = `${botId}_${playerId}`;
        // Not the next holder's to clear
        if (this.pastTurn(key)) return;
        this.memories.delete(key);
    }

    /**
     * Clear all memories for a bot
     */
    clearBotMemories(botId: string): void {
        const keysToDelete: string[] = [];
        for (const [key] of this.memories.entries()) {
            if (key.startsWith(`${botId}_`)) {
                keysToDelete.push(key);
            }
        }
        keysToDelete.forEach(key => this.memories.delete(key));
    }
}

