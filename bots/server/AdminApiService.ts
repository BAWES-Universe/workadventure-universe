/**
 * AdminApiService - Integration with WorkAdventure Admin API for bot tracking
 * 
 * This service tracks bot configuration and usage across rooms, worlds, and universes.
 */

import type { RedeemedTurn } from '../devices/types';
import { randomUUID } from 'crypto';
import axios, { type AxiosResponse } from 'axios';
import { reasonOf } from './redactAxiosErrors';
import { reviewAnswerOf, type ReviewAnswer } from '../ai/FileReviewTypes';
import * as Sentry from '@sentry/node';
import { parseForgetNotice, parseItemForgets, type ForgetsHeard, type ItemForgetHandler, type MemoryForgetHandler } from '../memory/ForgetNotice';
import { SOMEONE_UNKNOWN } from '../memory/Heard';
import type { WokaList } from '../matrix/wokaPicture';
import type { VoiceActiveAnswer, VoiceCredentialsAnswer, VoiceHealthReport, VoiceLimits } from '../voice/VoiceSettings';
import type { CleanupJob, CleanupOutcome, Lease, NoteHearingAnswer, Reservation, ReserveInput, TurnEvent, VoiceNoteCapabilities } from '../voice/VoiceNoteOrbit';
import { brickLimitFrom } from '../ai/BrickLimit';
import { readFacts, type CostFacts } from '../ai/UsageTools';
import { computerReportOf, type ComputerReport, type UndeliverableWhy } from './ComputerReports';
import { brickTellingOf, type BrickTelling } from './BrickTellings';
import { dueRunOf, failedNoticeOf, heldNoticeOf, type DueRun, type FailedNotice, type HeldNotice, type ReportAnswer, type RunCheck, type RunReport } from './BrickRunner';
import { retryJobOf, type RetryJob } from '../ai/ComputerTryAgain';
import { computerJobsNowOf, type ComputerJobsNow } from '../ai/ComputerJobsNow';
import { parseAnswerSetting, type AnswerLength, type AnswerSetting } from '../../libs/shared-utils/src/AnswerSetting';
import { SAVED_IDS_HEADERS } from '../utils/playerId';

// Optional Sentry integration (uncomment if @sentry/node is installed)
// import * as Sentry from '@sentry/node';

// Helper to safely capture exceptions (works with or without Sentry)
const captureException = (error: unknown) => {
    // Uncomment if Sentry is configured:
    // Sentry.captureException(error);
    console.error('AdminApiService error:', error);
};

/** Which reply limit stopped a reply (#1159): a person's Universe AI replies, a guest's, a bot's guests' pool, or the bot's own. */
export const REPLY_LIMIT_KINDS = ['universe-ai', 'guest', 'guests', 'bot'] as const;
export type ReplyLimitKind = (typeof REPLY_LIMIT_KINDS)[number];
/** Who reached it, so the card shows the one button that fits them: Sign in, Ask the maker, or Use my AI key. */
export const REPLY_ASKERS = ['guest', 'member', 'maker'] as const;
export type ReplyAsker = (typeof REPLY_ASKERS)[number];
/** What Orbit answers when asked for budget warnings. */
type BudgetWarnings = { messages?: import('./ReportDelivery').BudgetWarningMessage[] };
export type ReplyAllowance = { allowed: true } | { allowed: false; limit: ReplyLimitKind; resetsAt: string; who: ReplyAsker; noTime?: true };

export function resolveAdminApiEndpoint(adminApiUrl: string | URL, endpoint: string): string {
    const baseUrl = new URL(adminApiUrl.toString());
    if (!baseUrl.pathname.endsWith('/')) {
        baseUrl.pathname += '/';
    }
    baseUrl.search = '';
    baseUrl.hash = '';
    return new URL(endpoint.replace(/^\/+/, ''), baseUrl).toString();
}

let warnedInsecureAdminUrl = false;

/**
 * Whether an Orbit session may be sent to this Admin API URL. Production needs https. Outside production,
 * plain http is also allowed to hosts that only exist on a local or docker network (loopback, *.localhost,
 * single-label docker service names, host.docker.internal and private IPv4 ranges), never to public hosts.
 */
export function canSendSessionTo(adminApiUrl: URL, nodeEnv: string | undefined = process.env.NODE_ENV): boolean {
    if (adminApiUrl.protocol === 'https:') return true;
    if (adminApiUrl.protocol !== 'http:' || nodeEnv === 'production') return false;

    const hostname = adminApiUrl.hostname.toLowerCase();
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '[::1]') return true;
    if (hostname === 'host.docker.internal' || hostname.endsWith('.internal')) return true;
    if (!hostname.includes('.')) return true; // docker compose service name, e.g. http://admin:3000

    const ipv4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!ipv4) return false;
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// ---- Live artifacts (game #1422, Orbit #622) -----------------------------------------------------------------------

export type ArtifactKind = 'app' | 'page' | 'markdown' | 'svg';

/** A chat by the id the game uses for it: the bubble's space name, or the direct chat's Matrix room. */
export interface ArtifactChat {
    kind: 'nearby' | 'dm';
    ref: string;
}

/** Who asks. A guest has no account (nothing is kept for them beyond a day). */
export interface ArtifactPerson {
    signedIn: boolean;
    identifier?: string | null;
    name?: string | null;
}

/** Every artifact call names the bot, the person and the chat. */
export interface ArtifactCall {
    botId: string;
    person: ArtifactPerson;
    chat: ArtifactChat;
}

/**
 * Read and change also carry the artifacts the person pointed at (game #1781): the one way a bot opens another bot's work.
 * Only these two routes take it; the list and the search refuse a body with fields they do not know.
 */
export interface ArtifactReachCall extends ArtifactCall, ForEveryoneHere {
    referencedArtifactIds?: string[];
}

/**
 * A call for a reply that other people in the bubble or meeting room read too (game #1993). Orbit then answers with only
 * what all of them may see: of the artifacts what the chat shares, and of the files those every one of them was there for.
 * Only the routes that read, change, list and find take it; the ones that make or add refuse a body with it.
 */
export interface ForEveryoneHere {
    everyoneHere?: boolean;
}

/** For files, also everyone else who is there now, by who they are (their uuid): a file goes by who was there for it. */
export interface FileReachCall extends ArtifactCall, ForEveryoneHere {
    others?: string[];
}

/** What Orbit's file routes take as "everyone else who is there": at most this many people, each id at most this long. */
const MAX_OTHERS_NAMED = 200;
const MAX_PERSON_ID_CHARS = 320;

/** Only who and where, for the routes that take nothing else. */
function plainCall(call: ArtifactCall): ArtifactCall {
    return { botId: call.botId, person: call.person, chat: call.chat };
}

/**
 * Who reads a reply, as the file and artifact routes take it: nothing when the person is alone with the bot, and for a
 * reply other people read, that it is one and who else is there.
 */
export function reachFor(present: readonly string[] | undefined): { everyoneHere?: boolean; others?: string[] } {
    if (!present) return {};
    // More people, or a longer id, than Orbit takes in one call: then someone there cannot be named to it, and it uses
    // no file, as for anyone the bot cannot name
    const named = present.length <= MAX_OTHERS_NAMED && present.every((id) => id.length <= MAX_PERSON_ID_CHARS);
    return { everyoneHere: true, others: named ? [...present] : [SOMEONE_UNKNOWN] };
}

/** The answer of an Orbit from before a field in the body existed: its routes refuse a body they do not know. */
export function isUnknownField(error: unknown): boolean {
    return error instanceof ArtifactCallError && error.status === 400 && error.code === 'Invalid request data';
}

export interface ArtifactEdit {
    old: string;
    new: string;
    all?: boolean;
}

export interface ArtifactSummary {
    id: string;
    title: string;
    kind: ArtifactKind;
    makerName: string;
    version: number;
    /** Set when this artifact is a copy; a change to another bot's artifact answers with the bot's own copy (Orbit #800). */
    copiedFromId?: string | null;
}

export interface ArtifactVersionSummary {
    number: number;
    summary: string | null;
    /** The songs, images and videos it carries (#1510); missing from an Orbit before that. */
    media?: Array<{ name: string; contentType: string; sizeBytes: number }>;
}

/** A song, image or video sent with a make or a change (#1510), under the name the page uses. */
export interface ArtifactMediaUpload {
    name: string;
    contentType: string;
    body: Uint8Array;
}

/**
 * One note a Brick sends to the Universe team (mock "Brick reports inbox"): product-only, filled from what ran. `draftWords` only when the
 * person asked to tell the team something: Orbit answers them cleaned (`wordsPreview`) and keeps none of them.
 */
export interface BrickReportSend {
    code?: string;
    botId: string;
    /** Who was in the chat (person:<id>, guest:<id>): Orbit keeps only a one-way hash, to count different people. */
    personKey?: string;
    /** sha256 of the chat's message and what the note is about: sent again, Orbit answers the same receipt. */
    ref: string;
    kind: 'problem' | 'cant_do' | 'friction' | 'idea';
    area: 'apps' | 'computer' | 'pages' | 'chat' | 'voice' | 'map' | 'memory' | 'files' | 'credit' | 'tasks' | 'other';
    /** One of the Brick's own tools, `app` or `none`. */
    operation: string;
    /** For `app`: the connection it ran on, so Orbit can name the catalog App it came from. */
    appConnectionId?: string;
    failure: 'failed' | 'signed_out' | 'timed_out' | 'not_allowed' | 'no_result' | 'missing_ability' | 'corrected' | 'idea' | 'repeated';
    retried: boolean;
    effect: 'stopped' | 'slowed' | 'idea';
    draftWords?: string;
    context?: { model?: string; ownKey?: boolean; gameVersion?: string; tools?: string[] };
}

/** The note as Orbit kept it: what the chat shows under "What was sent". */
export type BrickReportKept = Pick<BrickReportSend, 'kind' | 'area' | 'failure' | 'retried' | 'effect'> & { title: string; operation: string };

export type BrickReportOutcome =
    | { sent: true; id: string; takeBackKey: string; note: BrickReportKept; again?: boolean; takenBack?: boolean; wordsPreview?: string }
    | { sent: false; reason: 'limit' | 'unknown_brick' | 'refused' };

/** Orbit said no, or could not be asked. `code` is Orbit's (edit_not_found, change_not_allowed, ...) or orbit_unavailable. */
export class ArtifactCallError extends Error {
    constructor(
        public readonly code: string,
        public readonly status: number,
        message: string
    ) {
        super(message);
        this.name = 'ArtifactCallError';
    }
}

/**
 * A make or a change takes a little longer than the access check: Orbit saves the file first. How long it may take is a
 * super admin's "Time to save" (Orbit #666), passed with the call; this is for a call without it (a read or a list).
 */
const ARTIFACT_TIMEOUT_MS = 30_000;
const BOT_FILE_TIMEOUT_MS = 15_000;

/** A file to add to the bot's list (Orbit's POST /api/bot-files, #1508). */
export interface BotFileAdd {
    source: 'person' | 'bot';
    kind: 'image' | 'audio' | 'video' | 'document' | 'other';
    name: string;
    mimeType?: string | null;
    sizeBytes?: number | null;
    store: { bucket: string; fileId: string } | { url: string };
    line?: string | null;
    madeWith?: string | null;
    madePrompt?: string | null;
    lengthSeconds?: number | null;
    pages?: number | null;
    /**
     * Everyone else who was in the bubble or meeting room when it was put in the chat (game #1993), by who they are. Orbit
     * keeps them with the person: a reply other people read uses the file only when all of them were there.
     */
    others?: string[];
    /** The stored file is known to be theirs (ChatFileKeeper): only then may Orbit have it removed with the row. */
    uploadProven?: boolean;
}

/** A file in the bot's list as Orbit answers it. */
export interface BotFileSummary {
    ref: string;
    name: string;
    kind: string;
    source: string;
    mimeType: string | null;
    line: string | null;
    lengthSeconds: number | null;
    pages: number | null;
    mine: boolean;
    inThisChat: boolean;
    text: { state: string; chars: number };
    createdAt: string;
}

/** One file as Orbit's get and read answer it: where it is kept, and the whole prompt that made it. */
export interface BotFileView extends BotFileSummary {
    sizeBytes: number | null;
    made: { with: string; prompt: string | null } | null;
    store: { bucket: string; fileId: string } | { url: string };
}

/** A piece of a file's kept text (POST /api/bot-files/read), from `at` to `end`; `next` is null at the end. */
export interface BotFileRead {
    file: BotFileView;
    text: string;
    at: number;
    end: number;
    next: number | null;
    hidden: boolean;
}

/** One page of Orbit's search (POST /api/bot-files/find): files, and artifacts as their own kind of item. */
export interface BotFilesFound {
    items: (
        | ({
              type: 'file';
              made: { with: string; prompt: string | null; promptChars: number } | null;
              sizeBytes?: number | null;
              /** Where the words are in its text: a place to open from, and the text around it. */
              hit?: { at: number; snippet: string };
          } & BotFileSummary)
        | { type: 'artifact'; id: string; title: string; kind: string; makerName: string; version: number; mine: boolean; inThisChat: boolean; updatedAt: string }
    )[];
    total: number;
    page: number;
    pages: number;
    matched: 'all' | 'any' | null;
    hidden: boolean;
}

/**
 * What people do with a bot, as Orbit's check names it. `change` and `deleteOrSend` are the two permissions a bot's tool
 * needs to change things or to delete or send something (Orbit #737, game #1656).
 */
export type BotAccessAction = 'chat' | 'dm' | 'call' | 'summon' | 'change' | 'deleteOrSend';

/** Who is asking: a signed-in person is named by their uuid or email, a guest only by being a guest. */
export interface BotAccessPerson {
    signedIn: boolean;
    identifier?: string | null;
    /** For a direct message that reached the bot over chat: the sender's Matrix ID, which Orbit looks up instead. */
    chatId?: string | null;
}

/** Orbit's answer for a goals and tasks call: what it said, or its refusal with a code the Brick can say plainly. */
export interface ItemRefused {
    ok: false;
    status: number;
    error: string;
    code?: string;
    limit?: number;
}
export type ItemAnswer<T extends object> = ({ ok: true } & T) | ItemRefused;

/** References returned only to this check's owner. Names stay in the delivered chat event. */
export interface DeliveredCheckRecord {
    lastActionId: string | null;
    id: string;
    version: number;
    index: number;
    toldRunId: string;
    toldEventId: string;
    settlement: 'open' | 'got_it' | 'done' | 'remind';
    remindAt: string | null;
    canUndo: boolean;
}

export interface DeliveredCheck {
    raisedCount: number;
    runId: string;
    itemId: string;
    words: string;
    deliveredEventId: string;
    deliveredAt: string;
    current: boolean;
    pendingApproval: boolean;
    result: string | null;
    records: DeliveredCheckRecord[];
}

/** A room a person may enter, as Orbit answers for their Brick's room card. */
export interface PlaceView {
    roomUrl: string;
    room: string;
    world: string;
    universe: string;
    description?: string;
    /** In a universe the person owns: their own room, offered first. An older Orbit sends neither mark. */
    yours?: boolean;
    /** In a world the person belongs to, in a universe that isn't theirs: their team's room. */
    member?: boolean;
    /** The preview of the template the room was made from */
    pictureUrl?: string;
}

/** A reminder, schedule, watch or goal as Orbit shows it (the fields a Brick reads). */
export interface BrickItemView {
    id: string;
    /** It waits and its person has no Universe AI usage at all: Orbit then gives no next time. */
    noUsage?: true;
    kind: 'reminder' | 'schedule' | 'watch' | 'goal';
    words: string;
    /** A watch: when it speaks. A goal: the outcome that counts as reached. */
    condition?: string | null;
    outcome?: string | null;
    cadence: { type: 'once'; at: string } | { type: 'daily'; time: string; days: number[] } | { type: 'every'; minutes: number } | { type: 'none' };
    timeZone: string;
    nextDueAt: string | null;
    /** Where the schedule itself comes next: a snooze moves one run and never this. */
    nextRegularAt?: string | null;
    /** The snoozed run that is still to come (it is `nextDueAt`), or null/absent when nothing is snoozed. */
    snoozedUntil?: string | null;
    state: 'on' | 'paused' | 'done' | 'deleted';
    setBy: 'you' | 'brick';
    lastRunAt: string | null;
    /** The one question a goal has open for its person (close it, keep going, change it), when Orbit says so. */
    asking?: 'unsure' | 'date_passed' | null;
    /** A goal's steps as its last check left them. */
    steps?: { text: string; state: 'todo' | 'doing' | 'done' }[];
}

/** Orbit's answer to "can this person do this with this bot?" (POST /api/bots/:id/access). */
export interface BotAccessAnswer {
    allowed: boolean;
    code: 'allowed' | 'sign_in_required' | 'not_allowed' | 'no_room_access' | 'unknown_person' | 'shared_chat_id' | 'banned';
    /** A line to show as it is. Null when allowed. */
    reason: string | null;
    /** The owner's own line for people who may not chat with the bot, only when the owner wrote one. */
    reply?: string;
    /** Whose chat account it is, when the person was named by `chatId` and Orbit found exactly one account. */
    person?: { uuid: string; name: string | null };
}

/** Orbit failing a direct message's access check is reported to Sentry at most this often, not once per message. */
const DM_ACCESS_REPORT_EVERY_MS = 60_000;
let lastDmAccessReportAt = 0;

/** What a Brick that cannot answer people where it visits or lives says to them (#2005): its owner's own key is not lent to this place. */
export const KEY_NOT_LENT_LINE = "I can't answer here right now. Ask my owner.";

/** How long a bot waits for Orbit's access answer before it counts as "could not check". */
const BOT_ACCESS_TIMEOUT_MS = 4_000;

export interface BotConfiguration {
    botId: string;
    name: string;
    // A Brick (#1995) lives in its owner's chats and stands in no room: both are empty for one.
    roomUrl: string;
    worldUrl: string;
    universeUrl?: string;
    // Set only for a Brick: whose it is, and whether it is the one every account gets. A config with it is answered in
    // direct messages only and is never put on a map.
    // `deleted` (#1996): its owner deleted it and Undo can still give it back. It answers nobody and keeps its chat.
    // `visiting` (#2005): it walks beside this person (their game uuid) in the room `roomUrl`, and goes when they do.
    // `home` (#2005): it lives in the room `roomUrl`, put there by this person (their game uuid), and stays at its spot.
    brick?: { ownerId: string; ownerUuid?: string; isDefault: boolean; deleted?: boolean; visiting?: BrickCompany; home?: BrickCompany };
    userId?: string; // User who created the bot
    behaviorType: 'idle' | 'patrol' | 'social';
    behaviorConfig: Record<string, any>;
    
    // AI Configuration (Sensitive - stored in Admin API only)
    aiProviderRef?: string; // Reference to AI provider (e.g., "lmstudio-local")
    
    // Chat Instructions (Sensitive - stored in Admin API only)
    chatInstructions?: string; // System prompt/instructions for AI behavior

    // How long the bot waits for a tool (MCP) call to answer, in seconds ("Patience").
    // Null or missing means the bot server's default (REQUEST_TIMEOUT, 90 s).
    toolTimeoutSeconds?: number | null;

    // The bot's own longest reply (tokens) and steps in one reply, lower than its key's (Orbit #666). Null follows the key.
    maxReplyTokens?: number | null;
    maxSteps?: number | null;
    
    // Assigned space defines where the bot operates (center + radius)
    // Required: All bots must have an assigned space
    // For idle bots: radius=0 means they won't move
    // For social/patrol bots: radius defines the operational area
    assignedSpace: {
        center: { x: number; y: number };
        radius: number;
    };
    enabled?: boolean; // Whether bot is active (defaults to true if not specified)
    // Whether the bot joins its bubble's audio: the owner's choice, off until the owner turns it on (Orbit #740 will
    // send it). Missing means off, and the bot stays text-only.
    voiceEnabled?: boolean;
    characterTextureIds?: string[]; // Character texture IDs for bot appearance
    // The companion (pet) that walks with the bot: a companion texture id from the room's companion list.
    // Null or missing means none.
    companionTextureId?: string | null;
    position?: { x: number; y: number }; // Teleport position (runtime-only, not persisted)
    createdAt: Date;
    updatedAt: Date;
}

/** Whose a Brick that stands in a room is (#2005): the person it walks beside, by their game uuid, and their name for the card. */
export interface BrickCompany {
    ownerUuid: string;
    ownerName: string | null;
}

function companyOf(value: unknown): BrickCompany | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const { ownerUuid, ownerName } = value as { ownerUuid?: unknown; ownerName?: unknown };
    if (typeof ownerUuid !== 'string' || !ownerUuid) return undefined;
    return { ownerUuid, ownerName: typeof ownerName === 'string' && ownerName.trim() ? ownerName.trim().slice(0, 100) : null };
}

/** Whose Brick a configuration from Orbit is (#1995), or null for a room bot and for anything that isn't shaped like one. */
function brickOf(data: unknown): { ownerId: string; ownerUuid?: string; isDefault: boolean; deleted?: boolean; visiting?: BrickCompany; home?: BrickCompany } | null {
    const brick = (data as { brick?: unknown } | null)?.brick;
    if (!brick || typeof brick !== 'object') return null;
    const { ownerId, ownerUuid, isDefault, deleted, visiting, home } = brick as { ownerId?: unknown; ownerUuid?: unknown; isDefault?: unknown; deleted?: unknown; visiting?: unknown; home?: unknown };
    if (typeof ownerId !== 'string' || !ownerId) return null;
    const company = companyOf(visiting);
    const lives = companyOf(home);
    return { ownerId, ...(typeof ownerUuid === 'string' && ownerUuid ? { ownerUuid } : {}), isDefault: isDefault === true, ...(deleted === true ? { deleted: true } : {}), ...(company ? { visiting: company } : {}), ...(lives ? { home: lives } : {}) };
}

/** One Instant App tool as Orbit offers it to a Brick right now (Orbit `GET /api/instant/tools`). The schema goes to the model as it is. */
export interface InstantToolInfo {
    name: string;
    toolkit: string;
    description: string | null;
    inputSchema: Record<string, unknown>;
    /** The least one run costs, for the Brick's own judgement. Never a bound, and never said to anyone. */
    fromMicros: number;
    /** The App it belongs to, as people know it ("Exa"); empty when Orbit did not say. Never the service that runs it for Universe. */
    app?: string;
    /** What that App is good at, in one line: what the Brick picks an App by. */
    strength?: string;
    /** The owner has never had a run of this App that worked: its first use says once that their own free account has no Universe limit. */
    firstUse?: boolean;
    /** What kind of App it is, as Orbit says it: only a `research` one is told to the Brick as a research App (search right away, pick by strength). */
    kind?: 'research';
}

/**
 * Why research on Universe's account is not offered to the owner now, while it otherwise would be: they were not given credit for it this month
 * (`not_given`: the month's budget ran out, for one) or they spent it (`used_up`, back at `renewsAt` when it is monthly). Comes with no tools.
 */
export interface InstantResearchStanding {
    state: 'not_given' | 'used_up';
    renewsAt: string | null;
}

/** What may be offered now. `ready` false (paused, not set up, no credit source) comes with no tools. */
export interface InstantListing {
    ready: boolean;
    reason: string | null;
    tools: InstantToolInfo[];
    /** Present when the owner has no credit that pays for a search: the Brick says so once, instead of searching. */
    research?: InstantResearchStanding;
}

/** Who an Instant call is for: a person's own chat message, or the Brick working for its owner on its own. */
export type InstantWho = { requesterKey: string; forOwner?: undefined } | { forOwner: true; requesterKey?: undefined };

/**
 * What Orbit said to one Instant run (`POST /api/instant/run`, always HTTP 200 or 202). `refused` and `failed` carry a fixed reason and
 * Orbit's own plain message, shown as it is. `not_owner` is Orbit's 404 (the asker is not the Brick's owner). `unreachable` means no
 * answer was read (a network error, a timeout or a server error): the run may or may not have started, so the same call id is asked again.
 */
export type InstantRunAnswer =
    | { status: 'done'; data: unknown; chargedMicros: number }
    | { status: 'failed'; reason: string; message: string }
    | {
          status: 'refused';
          reason: string;
          message: string;
          /** A rule the person said in chat said no: final. Never tried again for this task, and never answered with an offer of more credit. */
          stop: boolean;
          renewsAt: string | null | undefined;
          canAskForMore: boolean | undefined;
      }
    | { status: 'checking' }
    | { status: 'already_done'; chargedMicros: number | null }
    | { status: 'not_owner' }
    | { status: 'unreachable'; retry: boolean }
    /** Orbit refused the request itself (a refused token, a body it does not take, too many asks): it never reached the run, so nothing ran. */
    | { status: 'rejected' };

/** One task's receipt on the Usage page's Activity (`POST /api/bots/:id/task-receipts`), as the bot server needs it. */
export interface TaskReceiptOpened {
    /** "[What it used](#usage=<id>)": the link a reply may carry. */
    link: string | null;
    /** The words for who pays ("Paid by you"). */
    paidBy: string | null;
    /** The turn the receipt is on: sent with every renew and close, so a word from an older turn changes nothing. Absent from an Orbit that gives none. */
    generation?: number;
}
/** What Orbit says to a renewal: the generation the receipt is on now, and whether this one was too old to count. */
export interface TaskReceiptRenewed {
    generation?: number;
    stale: boolean;
}
/** Orbit's answer to a close that came from an older generation: nothing changed, and this is the one the receipt is on now. */
export interface TaskReceiptStale {
    stale: true;
    generation?: number;
}
/**
 * Orbit's answer to a close of done or refunded for a task that is not over (a computer's job is still running, or a run of the task has not ended):
 * the receipt waits in "checking" and ends with the job. The close is not taken yet: it is said again later, and settles at once when the job is over.
 */
export interface TaskReceiptWaiting {
    waiting: true;
}
const wholeGeneration = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined);
export type TaskReceiptState = 'done' | 'refunded' | 'checking';

/** Orbit's own wait for the provider is a minute; the bot server waits a little longer so the answer comes back. */
const INSTANT_RUN_TIMEOUT_MS = 75_000;
const INSTANT_LIST_TIMEOUT_MS = 10_000;

const asText = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);
/** A short plain line from Orbit (one line, at most `max` long), or undefined: what goes into a Brick's instructions is never long or broken over lines. */
const asShort = (value: unknown, max: number): string | undefined => {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text && text.length <= max ? text : undefined;
};

/** One App on Orbit's list as a Brick may offer it (game #2001): what a person sees of it, and where they stand with it. */
export interface OfferableApp {
    key: string;
    name: string;
    blurb: string;
    /**
     * Which call connects it, as Orbit says: "listed" is an App of Orbit's list, and GitHub through Universe's own GitHub App;
     * "readyMade" is a ready-made App. An older Orbit sends none, and every App it lists is "listed".
     */
    kind: 'listed' | 'readyMade';
    /** The person's own connection to it, when they have one. */
    connectionId: string | null;
    /** That connection is signed in and works. */
    connected: boolean;
    /** This Brick already has it. */
    usable: boolean;
}

/** A person's Brick as Orbit lists it (#1996): what the game needs to show it, nothing that steers it. */
export interface BrickCard {
    id: string;
    name: string;
    description: string | null;
    characterTextureId: string | null;
    enabled: boolean;
    isDefault: boolean;
    hello: string | null;
}

/** What a person's Brick says about a new Brick it makes for them (#1996). */
export interface NewBrickAsk {
    name: string;
    description?: string;
    chatInstructions?: string;
    hello?: string;
    /** They asked for a second one of a name they already have. */
    evenIfThere?: boolean;
}

/** What Orbit serves the bot server to run the Brick for guests in one room (game #1997). Universe AI's own credentials. */
export interface GuestBrickSetup {
    brick: { name: string; description: string; characterTextureId: string; chatInstructions: string };
    credentials: Record<string, any> & { maxTokens?: number; limits?: Partial<import('../ai/types').BotLimits> };
}

/** May a guest get one more reply from the Brick for guests: yes, or which allowance is used up and when it opens again. */
export type GuestBrickAllowance =
    /** `counted` is false when Orbit already counted this very try and it did not fail: it is answered or being answered, so no model runs again. Absent from an Orbit that does not say: treated as counted. */
    | { allowed: true; counted?: boolean }
    | { allowed: false; limit: 'guest' | 'universe'; resetsAt: string };

const BRICK_CALL_TIMEOUT_MS = 8_000;
/** The Instant sweep looks a batch of runs up at the provider, so it may take longer than one Brick call. */
const INSTANT_SWEEP_TIMEOUT_MS = 60_000;
/** Claiming due checks reads what each was told before, for a batch of up to fifty. */
const BRICK_CLAIM_TIMEOUT_MS = 30_000;
/** What this bot server can do that Orbit must know before it hands the work out. */
export const BRICK_ACCEPTS_HEADER = 'X-Brick-Accepts';
/** Ending a computer job: Orbit hands its files over before it answers, which can take up to about four minutes. */
const COMPUTER_FINISH_TIMEOUT_MS = 6 * 60_000;
/**
 * The first job on a brand-new Brick makes its machine inside Orbit's start call (40 to 126 s measured on dev); Orbit waits up to 4 minutes for a machine to be
 * ready (READY_WITHIN_MS), so the start call waits longer than that, and the answer is never cut while the machine is still being made.
 */
export const COMPUTER_START_TIMEOUT_MS = 6 * 60_000;
/** How long the confirmation of a start waits for Orbit: it is best effort, and never holds an answer to the person for long. */
const ACK_TIMEOUT_MS = 5000;
/** When Orbit cannot look up who the question is about it answers 503 `retry: true`: the question is asked again after each of these waits (ms), then it is unknown. */
const COMPUTER_STARTED_RETRY_MS = [1000, 2000];
/** The header a start carries its own key in, and the query parameter the read asks for it by (Orbit's contract: ^[A-Za-z0-9_-]{8,64}$, a uuid fits). */
export const COMPUTER_START_ATTEMPT_HEADER = 'X-Computer-Start-Attempt';
/**
 * Sent with the key on every start: it says this game confirms (acks) what it learns of a start. Orbit makes a job of such a start UNCONFIRMED until the game says it has seen the
 * job (`ackComputerStart`, or a look-up by the key that returns it), and while the person has an unconfirmed job on the Brick a start with another key makes nothing and
 * answers `earlier` with that job. A start without it is confirmed at creation (an older game is unchanged).
 */
export const COMPUTER_START_ACKS_HEADER = 'X-Computer-Start-Acks';
/**
 * "Try again" of an ended job (piece 8): the job to carry on in the conversation of, named by Orbit's own look (`computerState`'s `retry`). A header, so the start's body stays as Orbit
 * takes it: an Orbit without it reads an ordinary fresh start. Orbit decides again from its own record, and says `continued: true` only when the new job does carry on.
 */
export const COMPUTER_CONTINUES_HEADER = 'X-Computer-Continues';
/**
 * The header a control carries its own id in (GPT's sixth answer, finding 4; Orbit's `computer_job_commands`): Orbit applies the control once per id and answers a repeat with the
 * outcome it stored, so a pause that is sent twice pauses once, a note that is sent twice is one note, and a repeat cancels no provider turn. Same shape as a start's key.
 */
export const COMPUTER_COMMAND_HEADER = 'X-Computer-Command';
/** The states of a job that was made and is going to run or is waiting its turn (a failed or stopped one is not "starting"). */
const COMPUTER_JOB_LIVE = ['running', 'waiting', 'queued'];
/** The states of a job that was made and is over without having finished: it failed or was stopped. */
const COMPUTER_JOB_OVER = ['failed', 'stopped'];
/** The state of a job that finished. */
const COMPUTER_JOB_DONE = ['done'];

/**
 * What is true of a job Orbit has, by its state: ONE reading, for the start's own answer, for the answer to a start that repeats a key and for the look-up of a start whose
 * answer was lost, so the same job is never told one way on one path and another way on another. `live`: it is queued, waiting or running. `done`: it finished. `ended`: it
 * failed or was stopped. `unknown`: a state this server does not know, of which nothing can be said.
 */
export function readComputerJobState(status: string): 'live' | 'done' | 'ended' | 'unknown' {
    if (COMPUTER_JOB_LIVE.includes(status)) return 'live';
    if (COMPUTER_JOB_DONE.includes(status)) return 'done';
    if (COMPUTER_JOB_OVER.includes(status)) return 'ended';
    return 'unknown';
}

/** What is true of a job that was made, by its state: live is `starting` (it exists; nothing is said of the machine), finished is `done`, failed or stopped is `ended`; a state this server does not know says nothing. */
/** A start (or the look-up of one) that made no new job for the caller to say yet: what is true of the job by its state. `queued` is set when that job has not started (it waits). */
export type ComputerJobToldResult = { ok: false; reason: string; queued?: true };

function computerJobTold(status: string): ComputerJobToldResult {
    const state = readComputerJobState(status);
    // A queued job has not started: the person is never told it is being worked on
    return { ok: false, reason: state === 'live' ? 'starting' : state === 'unknown' ? 'unknown' : state, ...(status === 'queued' ? { queued: true as const } : {}) };
}

/**
 * The end Orbit holds for a job (its finish intent), as the job read gives it: `outcome` is the one thing it must have; the rest is read only when it is well formed, and the end is completed
 * with what is there. Null when there is none (or it is not one).
 */
/** The notes of a job read, kept only when each has a whole positive number and some words, oldest first; one number once. */
export function jobNotesOf(raw: unknown): Array<{ seq: number; text: string }> {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<number>();
    const notes: Array<{ seq: number; text: string }> = [];
    for (const one of raw) {
        const note = one as { seq?: unknown; text?: unknown } | null;
        if (typeof note?.seq === 'number' && Number.isInteger(note.seq) && note.seq > 0 && typeof note.text === 'string' && note.text.trim() && !seen.has(note.seq)) {
            seen.add(note.seq);
            notes.push({ seq: note.seq, text: note.text });
        }
    }
    return notes.sort((a, b) => a.seq - b.seq);
}

const RESTART_KINDS = ['details', 'signin', 'upload', 'pay', 'submit', 'answer', 'person'] as const;

/** The ask that was open when the person had the computer restarted (what Brick waited for, or `person` when it was working and the person took over, and for details what it was ready to put in and where): only a known kind, words trimmed. Null when Orbit gave none. */
export function restartAskOf(raw: unknown): { kind: (typeof RESTART_KINDS)[number]; what: string | null; where: string | null } | null {
    if (!raw || typeof raw !== 'object') return null;
    const row = raw as Record<string, unknown>;
    const kind = (RESTART_KINDS as readonly unknown[]).includes(row.kind) ? (row.kind as (typeof RESTART_KINDS)[number]) : null;
    if (!kind) return null;
    const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 150) : null);
    return { kind, what: text(row.what), where: text(row.where) };
}

function finishPendingOf(raw: unknown): { outcome: 'done' | 'failed'; cause?: 'ours' | 'agent'; why?: string; turns?: number[]; run?: string; generation?: number } | null {
    if (!isPlainObject(raw) || (raw.outcome !== 'done' && raw.outcome !== 'failed')) return null;
    const turns = Array.isArray(raw.turns) ? raw.turns.filter((one): one is number => typeof one === 'number' && Number.isInteger(one) && one >= 0) : [];
    return {
        outcome: raw.outcome,
        ...(raw.cause === 'ours' || raw.cause === 'agent' ? { cause: raw.cause } : {}),
        ...(typeof raw.why === 'string' && raw.why !== '' ? { why: raw.why } : {}),
        ...(turns.length > 0 ? { turns } : {}),
        ...(typeof raw.run === 'string' && raw.run !== '' ? { run: raw.run } : {}),
        ...(typeof raw.generation === 'number' && Number.isInteger(raw.generation) && raw.generation >= 0 ? { generation: raw.generation } : {}),
    };
}

/** The job of an earlier start of the person on this Brick that was never confirmed (Orbit's `earlier` answer): its id and state, and the key of the start that made it. */
export interface EarlierStart {
    /** Null while an older start of the person on this Brick is still going and has made no job yet (Orbit says so: `state: 'starting'`): then nothing is read of the job, only its key. */
    id: string | null;
    status: string | null;
    attempt: string;
}

/**
 * Orbit's refusal to carry a job on ("try again", GPT's sixth answer, finding 6): `why` says which refusal it is, and for a job it cannot carry on it also says who or what ended it
 * (`endedBy`) or that it had finished (`status`). Nothing was made, and nothing takes its place.
 */
export interface CannotContinue {
    why: 'not_found' | 'not_theirs' | 'live' | 'not_continuable' | 'no_conversation';
    endedBy?: 'person' | 'off';
    status?: string;
}

/** Orbit's `cannot_continue`, read as this server will use it: a `why` it knows (anything else is read as the one that says least, `not_continuable`), and the little more it says. */
export function cannotContinueOf(data: Record<string, unknown>): CannotContinue {
    const whys: readonly CannotContinue['why'][] = ['not_found', 'not_theirs', 'live', 'not_continuable', 'no_conversation'];
    const said = typeof data.why === 'string' ? data.why : '';
    const why = whys.find((one) => one === said) ?? 'not_continuable';
    // Orbit names who ended the job and how it stood on the refusal itself or under `job` (`{ why, job: { title, status, endedBy } }`): both are read, so the words are the right
    // ones whichever shape comes back. Nothing is guessed from a shape that has neither
    const about = isPlainObject(data.job) ? data.job : {};
    const by = data.endedBy ?? about.endedBy;
    const how = typeof data.status === 'string' && data.status ? data.status : about.status;
    const endedBy = by === 'person' || by === 'off' ? (by as 'person' | 'off') : undefined;
    const status = typeof how === 'string' && how ? how.slice(0, 40) : undefined;
    return { why, ...(endedBy ? { endedBy } : {}), ...(status ? { status } : {}) };
}

/** A key Orbit takes for a start (`^[A-Za-z0-9_-]{8,64}$`): one that is not that is replaced by a new one, so the start is never refused for its key. */
const START_KEY_SHAPE = /^[A-Za-z0-9_-]{8,64}$/;

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Orbit's own refusal of a start, in the shape Orbit gives it (`{ ok: false, reason }`, with the reason a word): the only answer that says no and why. */
function isOrbitRefusal(data: unknown): data is { ok: false; reason: string; app?: unknown } {
    return isPlainObject(data) && data.ok === false && typeof data.reason === 'string' && data.reason !== '';
}

/** What Brick can ask of its own computer jobs through Orbit's door (computers full plan: piece 2 builds the door, piece 5 calls it). */
export type ComputerControlAction = 'list' | 'pause' | 'resume' | 'first' | 'cancel' | 'note' | 'stop' | 'activity';

export interface ComputerControlAsk {
    action: ComputerControlAction;
    jobId?: string;
    /** A message for the job (`note`). */
    text?: string;
    /** With `first`: pause the job that has the computer and start this one now (the paused one carries on by itself after). */
    pauseRunning?: boolean;
    /** With `stop`: the jobs the person confirmed. Orbit ends only those still live, never a job that began after the question was asked. */
    confirmedJobIds?: string[];
    /**
     * With `cancel`, sent only when the job was shown as never started and so goes without a question: Orbit then cancels it only if it still has not started, and otherwise
     * cancels nothing and answers `{ ok: false, reason: 'started' }` (the job began after it was listed: the person is asked first, as for any job that has started).
     */
    expected?: 'not_started';
    isGuest?: boolean;
    /**
     * This control's own id (GPT's sixth answer, finding 4), made once where the person asked for it and the same every time THAT ask is sent again: Orbit applies a control once
     * per id and answers a repeat with what it did the first time. Without one a control that is sent twice (a retried turn, a resent click) could pause twice or make a second note.
     */
    commandId?: string;
}

/** One job as the door's view gives it: only what Brick needs to name it and say where it is (never a price, a count of time or a machine). */
export interface ComputerControlJob {
    id: string;
    title: string;
    /** `queued`, `running`, `waiting` (or an ended state, which a live view never holds). */
    status: string;
    /** Why a queued job is not running: `turn`, `allowance`, `busy`, `pool`, `paused`. */
    queuedFor: string | null;
    pausedAt: string | null;
    /** `person` (they paused it) or `allowance` (the month ran out while it ran). */
    pausedWhy: string | null;
    stepLabel: string | null;
    stepDone: number | null;
    stepTotal: number | null;
    /** What a waiting job needs from the person: `details`, `signin`, `upload`, `pay`, `submit`, `answer`. */
    waitingFor: string | null;
    /** Orbit confirms a finished takeover separately from a pending control transition. */
    screenHeldByPerson?: boolean;
    control: 'brick' | 'person';
    /** The job has been paused before (Orbit's `pausedBefore`, or a pause count above 0): a job put back in line after it ran is `queued` with `queuedFor` `turn` and has this set. */
    pausedBefore: boolean;
    /** When the person asked for the job (milliseconds), from Orbit's `askedAt` (an ISO time): a question that tells two jobs of one title apart says how long ago. Absent when Orbit did not say. */
    askedAt?: number;
}

export interface ComputerControlView {
    /** The job that has the computer (running, or waiting for the person), or null. */
    job: ComputerControlJob | null;
    /** The jobs in line behind it, in the order they are taken, paused ones included. */
    queued: ComputerControlJob[];
    on: boolean | null;
}

export type ComputerControlAnswer =
    | {
          ok: true;
          view: ComputerControlView | null;
          /** `activity`: the job's steps so far, oldest first. */
          steps?: { seq: number; label: string; at: string | null }[];
          /** `note`: how the words reach the job: `now`, `answer` (it answered the job's question), `after_hand_back`, `when_it_starts`. */
          delivery?: string;
          /** `pause`: false when the job's sign-ins could not be put away (the person signs in again when it carries on). */
          signInsKept?: boolean;
          /** `stop`: how many jobs this stop ended (of the ones the person confirmed). */
          stopped?: number;
          /** `stop`: the jobs that were live but were NOT in the set the person confirmed (they began after the question), by title (null: none). Nothing was done to them. */
          left?: Array<string | null>;
      }
    | { ok: false; reason: string };

const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const countOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null);

/** A job of the door's view, or null when it has no id or no status (it cannot be named or acted on). */
export function controlJobOf(value: unknown): ComputerControlJob | null {
    if (!isPlainObject(value) || typeof value.id !== 'string' || value.id === '' || typeof value.status !== 'string') return null;
    return {
        id: value.id,
        title: typeof value.title === 'string' ? value.title.replace(/\s+/g, ' ').trim().slice(0, 120) : '',
        status: value.status,
        queuedFor: textOrNull(value.queuedFor),
        pausedAt: textOrNull(value.pausedAt),
        pausedWhy: textOrNull(value.pausedWhy),
        stepLabel: textOrNull(value.stepLabel),
        stepDone: countOrNull(value.stepDone),
        stepTotal: countOrNull(value.stepTotal),
        waitingFor: textOrNull(value.waitingFor),
        ...(typeof value.screenHeldByPerson === 'boolean' ? { screenHeldByPerson: value.screenHeldByPerson } : {}),
        control: value.control === 'person' ? 'person' : 'brick',
        pausedBefore: value.pausedBefore === true || (countOrNull(value.pauses) ?? 0) > 0,
        ...(typeof value.askedAt === 'string' && Number.isFinite(Date.parse(value.askedAt)) ? { askedAt: Date.parse(value.askedAt) } : typeof value.askedAt === 'number' && Number.isFinite(value.askedAt) && value.askedAt > 0 ? { askedAt: value.askedAt } : {}),
    };
}

/** The door's answer: its view (`view`, or `computer` as the owner routes call it; null when it gave none), Orbit's own refusal, or `unknown` for an answer that says neither. */
export function controlAnswerOf(data: unknown): ComputerControlAnswer {
    if (isOrbitRefusal(data)) return { ok: false, reason: data.reason };
    if (!isPlainObject(data) || data.ok !== true) return { ok: false, reason: 'unknown' };
    const raw = isPlainObject(data.view) ? data.view : isPlainObject(data.computer) ? data.computer : null;
    const steps = Array.isArray(data.steps)
        ? data.steps.flatMap((step: unknown) => (isPlainObject(step) && typeof step.label === 'string' && countOrNull(step.seq) !== null ? [{ seq: step.seq as number, label: step.label.slice(0, 200), at: textOrNull(step.at) }] : []))
        : undefined;
    const delivery = isPlainObject(data.note) && typeof data.note.delivery === 'string' ? data.note.delivery : undefined;
    // A stop says how many it ended and which live jobs it left (GPT seventh note, D2): a count or a list of ids for what it ended; a list of `{ title }` (or titles, or just a count) for what it left
    const stopped = Array.isArray(data.stopped) ? data.stopped.length : countOrNull(data.stopped) ?? undefined;
    const left = Array.isArray(data.left)
        ? data.left.map((one: unknown): string | null => (typeof one === 'string' ? textOrNull(one.slice(0, 200)) : isPlainObject(one) ? textOrNull(typeof one.title === 'string' ? one.title.slice(0, 200) : null) : null))
        : countOrNull(data.left) ? Array.from({ length: data.left as number }, (): string | null => null) : undefined;
    const extra = { ...(steps ? { steps } : {}), ...(delivery ? { delivery } : {}), ...(typeof data.signInsKept === 'boolean' ? { signInsKept: data.signInsKept } : {}), ...(stopped !== undefined ? { stopped } : {}), ...(left && left.length > 0 ? { left } : {}) };
    // Orbit said it was done but gave no view: done, and what the line says is read from the job as it was named
    if (!raw) return { ok: true, view: null, ...extra };
    const queued = Array.isArray(raw.queued) ? raw.queued.map(controlJobOf).filter((job): job is ComputerControlJob => job !== null) : [];
    return { ok: true, view: { job: controlJobOf(raw.job), queued, on: typeof raw.on === 'boolean' ? raw.on : null }, ...extra };
}

/**
 * An answer that Orbit itself wrote to a start it refused before making anything: its refusal (`{ ok: false, reason }`), its own 400 for a request it cannot read
 * (`{ error: 'Invalid input data' }`) or 401 for a service token it does not know (`{ error: 'Unauthorized' }`). A JSON answer of any other kind (a rate limiter's 429 in front
 * of Orbit, a gateway's 403 with a JSON body) is not Orbit's: what Orbit decided is not known.
 */
function isOrbitsOwnAnswer(status: number, data: unknown): boolean {
    // Orbit's business refusals are sent as a SUCCESSFUL HTTP answer (200): the same body on an error status (a rate limiter's 429 in front of Orbit) is not Orbit's no, and says
    // nothing of whether the start was taken
    if (status >= 200 && status < 300 && isOrbitRefusal(data)) return true;
    if (!isPlainObject(data)) return false;
    return (status === 400 && data.error === 'Invalid input data') || (status === 401 && data.error === 'Unauthorized');
}

/** Whether a call failed because it took too long (our own timeout, or a gateway in front of Orbit that gave up): the work may be going on behind it. */
export function isSlowAnswer(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const { code, response } = error as { code?: unknown; response?: { status?: unknown } };
    return code === 'ECONNABORTED' || code === 'ETIMEDOUT' || response?.status === 504 || response?.status === 524;
}
/**
 * Whether a failed start proves NOTHING about what Orbit decided, so the start may well have made a job behind it and the question "did this start make one?" has to be asked
 * before anyone is told it failed. Only an answer Orbit ITSELF gave is final: a 4xx in the shape of its own refusal or error (see `isOrbitsOwnAnswer`). Everything else may have been
 * committed behind it: no HTTP answer at all (a connection reset, a broken pipe, a refused or dropped connection, a timeout: any network code), 408, every 5xx (502, 503,
 * 504, 524...), and a 4xx that is not Orbit's own (a gateway's or proxy's page, or a JSON answer of another kind: a rate limiter's 429). An error raised before anything was sent (no setup, a bad address) is no
 * failure of a start that was made: nothing was started, and the caller is told it failed.
 */
export function mayHaveStarted(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const { code, response, isAxiosError } = error as { code?: unknown; response?: { status?: unknown; data?: unknown }; isAxiosError?: unknown };
    if (response && typeof response === 'object') {
        const status = typeof response.status === 'number' ? response.status : 0;
        if (status === 408 || status >= 500) return true;
        // A 4xx is Orbit's own no only when it has the shape Orbit gives its own refusals and errors (see `isOrbitsOwnAnswer`): a page, an empty answer, or a JSON
        // answer of another kind (a rate limiter's 429, a gateway's 403) is not, and says nothing of whether Orbit made the job behind it
        return !isOrbitsOwnAnswer(status, response.data);
    }
    // Raised before the request went out: nothing was sent, so nothing was started
    if (typeof code === 'string' && (code === 'ERR_INVALID_URL' || code.startsWith('ERR_BAD_OPTION'))) return false;
    // A failed request with no answer: the network code says how it broke, and says nothing of whether Orbit had already taken the start
    return isAxiosError === true || typeof code === 'string';
}
/** A file a computer job made can be as big as Limits allow, so its fetch gets longer than a call for a list. */
const COMPUTER_FILE_TIMEOUT_MS = 120_000;
/** Pages of running jobs read in one look: far more than a runner will ever hold, so a broken answer cannot walk for ever. */
const RUNNING_PAGES_MAX = 100;

function brickCardOf(data: unknown): BrickCard | null {
    const card = data as Partial<BrickCard> | null;
    if (!card || typeof card.id !== 'string' || typeof card.name !== 'string') return null;
    return {
        id: card.id,
        name: card.name,
        description: typeof card.description === 'string' ? card.description : null,
        characterTextureId: typeof card.characterTextureId === 'string' ? card.characterTextureId : null,
        enabled: card.enabled !== false,
        isDefault: card.isDefault === true,
        hello: typeof card.hello === 'string' ? card.hello : null,
    };
}

export interface BotUsageMetrics {
    botId: string;
    roomUrl: string;
    worldUrl: string;
    universeUrl?: string;
    userId?: string;
    totalConversations: number;
    totalMessages: number;
    totalActiveTime: number; // milliseconds
    lastActiveAt: Date;
    conversationsByDate: Array<{
        date: string;
        count: number;
    }>;
}

export interface BotUsageQuery {
    roomUrl?: string;
    worldUrl?: string;
    universeUrl?: string;
    userId?: string;
    botId?: string;
    startDate?: Date;
    endDate?: Date;
}

/** Orbit turned a bot save down and said why, in words meant for the person saving. */
export class BotConfigRefused extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'BotConfigRefused';
    }
}

/** The fields of one provider, as Orbit serves them. */
export interface AIProviderCredentials {
    providerId: string;
    name: string;
    type: string;
    enabled: boolean;
    endpoint: string;
    apiKeyEncrypted: string | null;
    model: string;
    temperature: number;
    maxTokens: number;
    supportsStreaming: boolean;
    supportsVision: boolean | null;
    visionModel: string | null;
    defaultVision: boolean;
    settings?: Record<string, any>;
    /** The bot's limits (Orbit #666); only on an answer for one bot, from an Orbit that has them. */
    limits?: unknown;
}

/**
 * Where a bot's images go (#374, the Vision row): "this" is its own model (when that can't see, only the link stays in the
 * text; `problem: 'key'` says the key picked for images can't be used now), "universe-ai" is Universe AI's default vision
 * provider, "another" is a Vision model on the maker's own key, with that key's credentials.
 */
export type BotVisionPlan =
    | { choice: 'this'; problem?: 'key' }
    | { choice: 'universe-ai' }
    | { choice: 'another'; credentials: AIProviderCredentials & { keyOwnerId?: string; keyAddressTyped?: boolean } };

/**
 * Orbit's answer for a bot (#374): a provider and where it came from, or "resting". `own-key` is a person's own key
 * (`keyAddressTyped` says the person typed its address, so the address guard applies); `universe-ai` may stand in for
 * a key that is down (`standingInFor`); `resting` means the owner chose Stop replying: say the line, call nothing.
 */
export type BotAiCredentialsAnswer =
    | (AIProviderCredentials & {
          source: 'provider' | 'universe-ai' | 'own-key';
          keyOwnerId?: string;
          keyAddressTyped?: boolean;
          /** Own key only: the number of the Brick's choice of key and model this answer is for; a report of the reply names it back (Orbit #1102). */
          assignment?: number;
          /** Own key only: which address and secret of the key this answer is for; a report of the reply names it back. */
          keyVersion?: string;
          standingInFor?: string;
          movedFromKey?: string;
          /** Orbit says the answer is for someone the Brick does not belong to (#2005): its owner's apps, files and computer stay out of the reply. */
          forOthers?: boolean;
          /** Where the bot's images go, when that isn't left to its own model (the Vision row). Missing: as it always was. */
          vision?: BotVisionPlan;
      })
    | { source: 'resting'; keyOwnerId: string; restingLine: string };

/** How long keepItemDelivered waits before trying a call again that failed for a reason that is not a refusal (so it tries three times) */
const KEEP_DELIVERED_RETRY_MS = [300, 900] as const;

/**
 * The rows an Orbit that reads each row on its own says it could not read: `rejected: [{ callId, why }]` (and `rejectedCount`). `named` are the call ids that were really
 * sent (each once); `unnamed` is how many Orbit counts that it does not name (an older Orbit sends a count, or entries with no call id, or one that names a call that was
 * not sent).
 */
function rejectedRowsOf(data: unknown, faults: Array<Record<string, unknown>>): { named: string[]; unnamed: number } {
    const body = (typeof data === 'object' && data !== null ? data : {}) as { rejected?: unknown; rejectedCount?: unknown };
    const list = Array.isArray(body.rejected) ? body.rejected : [];
    const sent = new Set(faults.map((fault) => fault.callId));
    const ids = new Set<string>();
    // An entry that names a row already named is the same row said twice, not another one
    let repeats = 0;
    for (const one of list) {
        const id = typeof one === 'object' && one !== null ? (one as { callId?: unknown }).callId : undefined;
        if (typeof id === 'string' && id !== '' && sent.has(id)) {
            if (ids.has(id)) repeats += 1;
            else ids.add(id);
        }
    }
    const counted = Math.max(list.length - repeats, typeof body.rejected === 'number' ? body.rejected : 0, typeof body.rejectedCount === 'number' ? body.rejectedCount : 0);
    return { named: [...ids], unnamed: Math.max(0, counted - ids.size) };
}

/** How a reply through a person's own key went, and what it went out on: sent to Orbit's POST /api/bots/:id/ai-health */
export type AiHealthReport = ({ ok: true } | { ok: false; rejected: boolean; status?: number }) & {
    providerId?: string;
    model?: string;
    assignment?: number;
    /** The model the reply went out on, whoever it was served to: Orbit keeps health for each model of a key. */
    sentModel?: string;
    /** Which address and secret of the key it went out on, as Orbit served it. */
    keyVersion?: string;
};

export type BrickSelfState = { name: string; characterTextureId: string | null; chatInstructions: string | null };
type BrickSelfPart = { before: string | null; after: string };
export type BrickSelfChanged = { name?: BrickSelfPart; characterTextureId?: BrickSelfPart; chatInstructions?: BrickSelfPart };

export class AdminApiService {
    // One sweep per bot process, even if more than one service instance ticks while Orbit is still answering.
    private static instantSweepRunning = false;
    private adminApiUrl: string;
    // Cache for room metadata (room URL -> metadata, cached for 5 minutes)
    private roomMetadataCache: Map<string, { data: { universeName: string; worldName: string; roomName: string }; cachedAt: number }> = new Map();
    private readonly ROOM_METADATA_CACHE_TTL = 5 * 60 * 1000; // 5 minutes
    private adminApiToken: string;
    // Hide bot conversations (#1166): the answer per bot, asked of Orbit at most every 30 seconds
    private botPrivacyCache: Map<string, { hidden: boolean; cachedAt: number; notFoundInARow?: number }> = new Map();
    private botPrivacyRequests: Map<string, Promise<boolean>> = new Map();
    private readonly BOT_PRIVACY_CACHE_TTL = 30 * 1000;
    // "Not found" answers in a row (30 seconds apart) before a bot is taken as deleted
    private readonly BOT_GONE_AFTER = 3;
    private forgetHandler: MemoryForgetHandler | null = null;
    private forgetsHeard: ForgetsHeard | null = null;
    private itemForgetHandler: ItemForgetHandler | null = null;
    private privacySyncTimer: NodeJS.Timeout | null = null;

    constructor(adminApiUrl?: string, adminApiToken?: string) {
        this.adminApiUrl = adminApiUrl || process.env.ADMIN_API_URL || '';
        this.adminApiToken = adminApiToken || process.env.ADMIN_API_TOKEN || '';
    }

    /**
     * Orbit's addresses, whose share pages (`/a/<id>`) are artifacts read with the artifact reader: the one this bot server
     * talks to (ADMIN_API_URL), and the one the game builds share links with (ADMIN_URL, the same variable the game's play
     * service reads) when this server is given it and it differs, as when Orbit is reached on an inside address.
     */
    orbitUrls(env: Record<string, string | undefined> = process.env): string[] {
        return [...new Set([this.adminApiUrl, env.ADMIN_URL ?? ''].filter((url) => url.trim() !== ''))];
    }

    /**
     * Check if admin API is configured
     */
    isConfigured(): boolean {
        return !!this.adminApiUrl && !!this.adminApiToken;
    }

    /**
     * Save bot configuration to admin API. With the Admin API token, Orbit knows no person is saving; a change that only a
     * person may make (putting a bot on their own key, picking their key for its images) carries that person's own Orbit
     * session instead, so Orbit checks it is their key and their bot.
     */
    async saveBotConfiguration(config: BotConfiguration, actingSession?: string): Promise<void> {
        if (!this.isConfigured()) {
            console.warn('[AdminApiService] Admin API not configured, skipping bot configuration save');
            return;
        }

        try {
            const payload = {
                ...config,
                createdAt: config.createdAt.toISOString(),
                updatedAt: config.updatedAt.toISOString(),
            };
            
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[AdminApiService] Saving bot config for ${config.botId}:`, {
                    botId: payload.botId,
                    name: payload.name,
                    behaviorType: payload.behaviorType,
                    hasBehaviorConfig: !!payload.behaviorConfig,
                    hasAiProviderRef: !!payload.aiProviderRef,
                    aiProviderRef: payload.aiProviderRef,
                    hasChatInstructions: !!payload.chatInstructions,
                });
            }
            
            await axios.post(
                `${this.adminApiUrl}/api/bots/configuration`,
                payload,
                {
                    headers: {
                        // A change only a person may make (a bot on their own AI key) goes with their session, so Orbit can see whose it is
                        Authorization: `Bearer ${actingSession ?? this.adminApiToken}`,
                        'Content-Type': 'application/json',
                    },
                }
            );
            
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[AdminApiService] Successfully saved bot config for ${config.botId}`);
            }
        } catch (error) {
            // Orbit refused the save and said why (a key that isn't theirs, a model that can't see images): that is an answer for the
            // person, not a crash, so it travels on as a BotConfigRefused.
            if (axios.isAxiosError(error) && error.response?.status === 400 && typeof error.response.data?.error === 'string') {
                throw new BotConfigRefused(error.response.data.error);
            }
            console.error('[AdminApiService] Error saving bot configuration:', error);
            if ((process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') && axios.isAxiosError(error) && error.response) {
                console.error('[AdminApiService] Response status:', error.response.status);
                console.error('[AdminApiService] Response reason:', reasonOf(error.response.data));
            }
            captureException(error);
            throw error;
        }
    }

    /**
     * Get bot configuration from admin API.
     *
     * `bricks` also takes a Brick (#1995), which Orbit answers only when asked for by name: a Brick has no room, so only
     * a caller that never puts the bot on a map (direct messages) may ask for one. Everyone else still gets "no such
     * bot" for a Brick's id.
     */
    async getBotConfiguration(botId: string, timeoutMs?: number, options: { bricks?: boolean } = {}): Promise<BotConfiguration | null> {
        if (!this.isConfigured()) {
            return null;
        }

        try {
            const response: AxiosResponse<BotConfiguration> = await axios.get(
                `${this.adminApiUrl}/api/bots/configuration/${encodeURIComponent(botId)}`,
                {
                    timeout: timeoutMs,
                    ...(options.bricks ? { params: { bricks: 1 } } : {}),
                    headers: {
                        Authorization: `Bearer ${this.adminApiToken}`,
                    },
                }
            );

            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[AdminApiService] Fetched bot config for ${botId}:`, {
                    botId: response.data.botId,
                    name: response.data.name,
                    behaviorType: response.data.behaviorType,
                    hasBehaviorConfig: !!response.data.behaviorConfig,
                    hasAiProviderRef: !!response.data.aiProviderRef,
                    aiProviderRef: response.data.aiProviderRef,
                    hasChatInstructions: !!response.data.chatInstructions,
                });
            }

            const brick = brickOf(response.data);
            // A Brick that was not asked for is not a bot this caller can run: the same answer as a bot that isn't there
            if (brick && !options.bricks) return null;
            return {
                ...response.data,
                // Orbit sends no room for a Brick; the rest of the bot server reads "no room" as an empty address
                roomUrl: response.data.roomUrl || '',
                worldUrl: response.data.worldUrl || '',
                universeUrl: response.data.universeUrl || undefined,
                brick: brick ?? undefined,
                createdAt: new Date(response.data.createdAt),
                updatedAt: new Date(response.data.updatedAt),
            };
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) {
                return null;
            }
            console.error('[AdminApiService] Error getting bot configuration:', error);
            captureException(error);
            throw error;
        }
    }

    /**
     * The woka list the game uses for a bot in its room (the bot picker's list), to draw the bot's Woka. Null when
     * Orbit isn't set up; errors throw, so the caller tries again later.
     */
    async getBotWokaList(roomUrl: string, botId: string): Promise<WokaList | null> {
        if (!this.isConfigured()) return null;
        const response: AxiosResponse<WokaList> = await axios.get(`${this.adminApiUrl}/api/woka/list`, {
            params: { roomUrl, context: 'bot', botId },
            timeout: 10000,
            headers: { Authorization: `Bearer ${this.adminApiToken}` },
        });
        return response.data && typeof response.data === 'object' ? response.data : null;
    }

    /**
     * Get all bot configurations for a room/world/universe
     */
    async getBotConfigurations(query: {
        roomUrl?: string;
        worldUrl?: string;
        universeUrl?: string;
        userId?: string;
    }): Promise<BotConfiguration[]> {
        if (!this.isConfigured()) {
            return [];
        }

        try {
            const response: AxiosResponse<BotConfiguration[]> = await axios.get(
                `${this.adminApiUrl}/api/bots/configuration`,
                {
                    headers: {
                        Authorization: `Bearer ${this.adminApiToken}`,
                    },
                    params: query,
                }
            );

            return response.data.map((config) => ({
                ...config,
                createdAt: new Date(config.createdAt),
                updatedAt: new Date(config.updatedAt),
            }));
        } catch (error) {
            console.error('[AdminApiService] Error getting bot configurations:', error);
            captureException(error);
            throw error;
        }
    }

    /**
     * The Bricks that walk beside the given people in this room (#2005), each in the Brick shape with `brick.visiting`.
     * Asking is also how Orbit learns the person is here, which is how a Brick follows them room to room. Orbit answers
     * nothing where the universe does not take visits. Throws when Orbit cannot answer: the caller leaves what it has.
     */
    async getVisitingBricks(roomUrl: string, people: string[], since?: { at: number; clientId: string }): Promise<BotConfiguration[]> {
        if (!this.isConfigured() || people.length === 0) return [];
        const response = await this.brickCall<BotConfiguration[]>('post', 'api/brick-visits/room', { roomUrl, people, ...(since ? { enteredAt: since.at, clientId: since.clientId } : {}) });
        const list = Array.isArray(response.data) ? response.data : [];
        const configs: BotConfiguration[] = [];
        for (const config of list) {
            const brick = brickOf(config);
            // Only a Brick that names the person it walks beside is a visitor
            if (!brick?.visiting || typeof config.botId !== 'string') continue;
            configs.push({ ...config, brick, createdAt: new Date(config.createdAt), updatedAt: new Date(config.updatedAt) });
        }
        return configs;
    }

    /**
     * This Brick's own client sees its owner in this room (#2005): Orbit sees the visit now. Answers whether the visit is still
     * alive (false: it ended, ran out, the Brick is off, or the place no longer takes it) or undefined when Orbit did not say.
     * Throws when Orbit cannot answer: the caller leaves the Brick as it is.
     */
    async keepVisitAlive(botId: string, ownerUuid: string, roomUrl: string): Promise<boolean | undefined> {
        if (!this.isConfigured()) return undefined;
        const response = await this.brickCall<{ alive?: unknown }>('post', 'api/brick-visits/seen', { botId, ownerUuid, roomUrl });
        return typeof response.data?.alive === 'boolean' ? response.data.alive : undefined;
    }

    /**
     * The Bricks that live in this room (#2005), each in the Brick shape with `brick.home`, the room's URLs and how it
     * stands there. Throws when Orbit cannot answer: the caller leaves the ones it has on the map.
     */
    async getHomedBricks(roomUrl: string): Promise<BotConfiguration[]> {
        if (!this.isConfigured()) return [];
        const response = await this.brickCall<BotConfiguration[]>('post', 'api/brick-homes/room', { roomUrl });
        const list = Array.isArray(response.data) ? response.data : [];
        const configs: BotConfiguration[] = [];
        for (const config of list) {
            const brick = brickOf(config);
            // Only a Brick that names whose it is, and where, is one that lives in a room
            if (!brick?.home || typeof config.botId !== 'string' || typeof config.roomUrl !== 'string') continue;
            configs.push({ ...config, brick, createdAt: new Date(config.createdAt), updatedAt: new Date(config.updatedAt) });
        }
        return configs;
    }

    /**
     * Delete bot configuration
     */
    async deleteBotConfiguration(botId: string): Promise<void> {
        if (!this.isConfigured()) {
            return;
        }

        try {
            await axios.delete(`${this.adminApiUrl}/api/bots/configuration/${encodeURIComponent(botId)}`, {
                headers: {
                    Authorization: `Bearer ${this.adminApiToken}`,
                },
            });
        } catch (error) {
            console.error('[AdminApiService] Error deleting bot configuration:', error);
            captureException(error);
            throw error;
        }
    }

    /**
     * Track bot usage metrics
     */
    async trackBotUsage(metrics: Partial<BotUsageMetrics>): Promise<void> {
        if (!this.isConfigured()) {
            return;
        }

        try {
            await axios.post(
                `${this.adminApiUrl}/api/bots/usage`,
                {
                    ...metrics,
                    lastActiveAt: metrics.lastActiveAt?.toISOString(),
                },
                {
                    headers: {
                        Authorization: `Bearer ${this.adminApiToken}`,
                        'Content-Type': 'application/json',
                    },
                }
            );
        } catch (error) {
            console.error('[AdminApiService] Error tracking bot usage:', error);
            captureException(error);
            // Don't throw - usage tracking shouldn't break bot functionality
        }
    }

    /**
     * Get bot usage metrics
     */
    async getBotUsage(query: BotUsageQuery): Promise<BotUsageMetrics[]> {
        if (!this.isConfigured()) {
            return [];
        }

        try {
            const params: Record<string, string> = {};
            if (query.roomUrl) params.roomUrl = query.roomUrl;
            if (query.worldUrl) params.worldUrl = query.worldUrl;
            if (query.universeUrl) params.universeUrl = query.universeUrl;
            if (query.userId) params.userId = query.userId;
            if (query.botId) params.botId = query.botId;
            if (query.startDate) params.startDate = query.startDate.toISOString();
            if (query.endDate) params.endDate = query.endDate.toISOString();

            const response: AxiosResponse<BotUsageMetrics[]> = await axios.get(
                `${this.adminApiUrl}/api/bots/usage`,
                {
                    headers: {
                        Authorization: `Bearer ${this.adminApiToken}`,
                    },
                    params,
                }
            );

            return response.data.map((metrics) => ({
                ...metrics,
                lastActiveAt: new Date(metrics.lastActiveAt),
            }));
        } catch (error) {
            console.error('[AdminApiService] Error getting bot usage:', error);
            captureException(error);
            throw error;
        }
    }

    /**
     * Track bot conversation event
     */
    async trackConversation(botId: string, playerId: number, roomUrl: string, duration: number): Promise<void> {
        if (!this.isConfigured()) {
            return;
        }

        try {
            await axios.post(
                `${this.adminApiUrl}/api/bots/conversations`,
                {
                    botId,
                    playerId,
                    roomUrl,
                    duration,
                    timestamp: new Date().toISOString(),
                },
                {
                    headers: {
                        Authorization: `Bearer ${this.adminApiToken}`,
                        'Content-Type': 'application/json',
                    },
                }
            );
        } catch (error: any) {
            const msg = error?.response?.data?.message || error?.message || 'Unknown error';
            console.error(`[AdminApiService] Error tracking conversation: ${msg}`);
            // Don't throw - tracking shouldn't break functionality
        }
    }

    /**
     * Track bot message sent
     */
    async trackMessage(botId: string, roomUrl: string, messageLength: number): Promise<void> {
        if (!this.isConfigured()) {
            return;
        }

        try {
            await axios.post(
                `${this.adminApiUrl}/api/bots/messages`,
                {
                    botId,
                    roomUrl,
                    messageLength,
                    timestamp: new Date().toISOString(),
                },
                {
                    headers: {
                        Authorization: `Bearer ${this.adminApiToken}`,
                        'Content-Type': 'application/json',
                    },
                }
            );
        } catch (error: any) {
            const msg = error?.response?.data?.message || error?.message || 'Unknown error';
            console.error(`[AdminApiService] Error tracking message: ${msg}`);
            // Don't throw
        }
    }

    /**
     * Get AI provider credentials from Admin API
     * Uses BOT_SERVICE_TOKEN (separate from ADMIN_API_TOKEN)
     */
    async getAIProviderCredentials(providerId: string): Promise<{
        providerId: string;
        name: string;
        type: string;
        enabled: boolean;
        endpoint: string;
        apiKeyEncrypted: string | null;
        model: string;
        temperature: number;
        maxTokens: number;
        supportsStreaming: boolean;
        supportsVision: boolean | null;
        visionModel: string | null;
        defaultVision: boolean;
        settings?: Record<string, any>;
    } | null> {
        if (!this.isConfigured()) {
            return null;
        }

        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) {
            throw new Error('BOT_SERVICE_TOKEN environment variable is not set');
        }

        try {
            const response: AxiosResponse = await axios.get(
                `${this.adminApiUrl}/api/bots/ai-providers/${providerId}/credentials`,
                {
                    headers: {
                        Authorization: `Bearer ${botServiceToken}`,
                    },
                }
            );

            return response.data;
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) {
                return null;
            }
            console.error('[AdminApiService] Error getting AI provider credentials:', error);
            captureException(error as Error);
            throw error;
        }
    }

    /**
     * Ask Orbit whether the person behind a Matrix ID may message this bot directly: the same check the game asks
     * before it shows Message (roles, the bot's own rules, Private bot, room access, bans), with Orbit finding whose
     * chat account it is. Fails closed: anything that stops Orbit answering is a no whose reason starts `admin_api_`.
     *
     * `user` (the verified person) comes back only when Orbit allows the chat. A refusal carries Orbit's code as
     * `reason` and no identity.
     */
    async checkDmAccess(botId: string, chatId: string): Promise<{
        allowed: boolean;
        reason: string | null;
        user: { uuid: string; name: string | null; isGuest: boolean } | null;
    }> {
        const denied = (reason: string) => ({ allowed: false, reason, user: null });
        if (!this.isConfigured() || !process.env.BOT_SERVICE_TOKEN) {
            return denied('admin_api_not_configured');
        }
        let answer: BotAccessAnswer;
        try {
            answer = await this.checkBotAccess(botId, 'dm', { signedIn: true, chatId });
        } catch (error) {
            console.error('[AdminApiService] Error checking DM access:', error instanceof Error ? error.message : error);
            if (Date.now() - lastDmAccessReportAt >= DM_ACCESS_REPORT_EVERY_MS) {
                lastDmAccessReportAt = Date.now();
                Sentry.captureException(error instanceof Error ? error : new Error(String(error)), {
                    tags: { area: 'bot-dm-access' },
                });
            }
            return denied('admin_api_error');
        }
        if (!answer.allowed) {
            return denied(answer.code);
        }
        const person = answer.person;
        if (typeof person?.uuid !== 'string' || person.uuid === '') {
            // A yes without a verified person is not something to act on.
            return denied('admin_api_missing_user');
        }
        return {
            allowed: true,
            reason: null,
            user: { uuid: person.uuid, name: typeof person.name === 'string' ? person.name : null, isGuest: false },
        };
    }

    private async brickCall<T>(method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: unknown, params?: Record<string, string>, timeoutMs: number = BRICK_CALL_TIMEOUT_MS, extraHeaders?: Record<string, string>): Promise<AxiosResponse<T>> {
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!this.isConfigured() || !botServiceToken) throw new Error('Orbit is not set up for Bricks');
        return axios.request<T>({
            method,
            url: resolveAdminApiEndpoint(this.adminApiUrl, path),
            ...(body === undefined ? {} : { data: body }),
            ...(params ? { params } : {}),
            headers: { Authorization: `Bearer ${botServiceToken}`, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(extraHeaders ?? {}) },
            timeout: timeoutMs,
        });
    }

    /** The service token and the person's id go only where an Orbit session may go (https in production): never over plain http to a public host. */
    private requireSecureOrbit(): void {
        let orbit: URL;
        try {
            orbit = new URL(this.adminApiUrl);
        } catch {
            throw new Error('Orbit is not set up for Bricks');
        }
        if (!canSendSessionTo(orbit)) throw new Error('Orbit address is not safe for the service token');
    }

    /** The owner's first delivered explanation is kept on the Brick across devices. */
    async jobsIntroduction(botId: string, personId: string, action: 'read' | 'set'): Promise<'new' | 'told' | 'unknown'> {
        try {
            this.requireSecureOrbit();
            const { data } = await this.brickCall<{ status?: unknown; toldAt?: unknown }>('post', `api/bricks/${encodeURIComponent(botId)}/usage/side-by-side`, { personId, action });
            if (data?.status !== 'ok') return 'unknown';
            if (action === 'read' && data.toldAt === null) return 'new';
            return typeof data.toldAt === 'string' && Number.isFinite(Date.parse(data.toldAt)) ? 'told' : 'unknown';
        } catch {
            return 'unknown';
        }
    }

    async usageCostFacts(botId: string, personId: string): Promise<CostFacts> {
        try {
            this.requireSecureOrbit();
            const response = await this.brickCall<unknown>('post', `api/bricks/${encodeURIComponent(botId)}/usage/facts`, { personId });
            return readFacts(response.data);
        } catch {
            return { status: 'unreadable' };
        }
    }

    /**
     * A person asks their Brick for another Brick (#1996). Orbit makes it only for the owner of the Brick that asks
     * (`userId` is their game uuid), and answers the one they already have when its name is taken. Throws when Orbit
     * says no or cannot be reached: the caller tells the person it did not work. When they have made too many new Bricks this
     * hour ("New Bricks per hour") it throws BrickLimitReached, whose `line` is Orbit's kind answer with the time to say as it is.
     */
    async makeBrickFor(viaBotId: string, userId: string, ask: NewBrickAsk): Promise<{ made: boolean; brick: BrickCard }> {
        const response = await this.brickCall<{ made?: unknown; brick?: unknown }>('post', `api/bots/${encodeURIComponent(viaBotId)}/bricks`, { userId, ...ask }).catch((error: unknown) => {
            throw brickLimitFrom(error) ?? error;
        });
        const brick = brickCardOf(response.data?.brick);
        if (!brick) throw new Error('Orbit answered without a Brick');
        return { made: response.data?.made === true, brick };
    }

    /** Read the exact current values before proposing an undoable change. Fail closed for partial or older responses. */
    async brickSelfState(botId: string, userId: string): Promise<BrickSelfState> {
        const { data } = await this.brickCall<BrickSelfState>('get', `api/bots/${encodeURIComponent(botId)}/self`, undefined, { userId });
        if (!data || typeof data.name !== 'string' || (data.characterTextureId !== null && typeof data.characterTextureId !== 'string') ||
            (data.chatInstructions !== null && typeof data.chatInstructions !== 'string')) throw new Error('Missing Brick settings');
        return data;
    }

    /**
     * A Brick changes its own name, look or personality at its owner's ask (bots/ai/BrickSelf.ts): Orbit answers each changed
     * part as it was and is now, or why it would not (its words, for the Brick to say). Throws when it cannot be reached.
     */
    async changeBrickItself(
        botId: string,
        userId: string,
        change: { expected: Partial<BrickSelfState>; name?: string; characterTextureId?: string; personality?: { mode: 'add' | 'replace'; text: string } }
    ): Promise<{ changed: BrickSelfChanged } | { refused: string }> {
        const response = await this.brickCall<{ changed?: unknown }>('post', `api/bots/${encodeURIComponent(botId)}/self`, { userId, ...change }).catch((error: unknown) => {
            const answer = (error as { response?: { status?: number; data?: { error?: unknown; details?: unknown } } }).response;
            if (answer?.status === 409) return { data: { refused: 'The settings changed before this could be saved. Nothing was changed here.' } };
            // A 400 with words and no field list is Orbit saying no in its own words ("Its personality is full")
            if (answer?.status === 400 && typeof answer.data?.error === 'string' && !answer.data.details) return { data: { refused: answer.data.error } };
            throw error;
        });
        const data = response.data as { changed?: Record<string, unknown>; refused?: string };
        if (data?.refused) return { refused: data.refused };
        if (!data?.changed || typeof data.changed !== 'object') throw new Error('Orbit answered without what changed');
        const part = (value: unknown) => {
            const one = value as { before?: unknown; after?: unknown } | null | undefined;
            if (!one || typeof one.after !== 'string') return undefined;
            return { before: typeof one.before === 'string' ? one.before : null, after: one.after };
        };
        const name = part(data.changed.name);
        const characterTextureId = part(data.changed.characterTextureId);
        const chatInstructions = part(data.changed.chatInstructions);
        return { changed: { ...(name ? { name } : {}), ...(characterTextureId ? { characterTextureId } : {}), ...(chatInstructions ? { chatInstructions } : {}) } };
    }

    /** Told when a Brick's settings were just saved from its chat, so no copy read before the change answers the next message. */
    onBrickSaved?: (botId: string) => void | Promise<void>;

    /** The owner told their Brick how much to say, in its chat: saved, answered with the setting as it was and as it is (POST /api/bots/:id/answer-length). */
    async changeAnswerLength(botId: string, userId: string, set: { length: AnswerLength; topic?: string }): Promise<{ before: AnswerSetting; after: AnswerSetting; change?: string }> {
        const response = await this.brickCall<{ before?: unknown; after?: unknown; change?: unknown }>('post', `api/bots/${encodeURIComponent(botId)}/answer-length`, { userId, set });
        const before = parseAnswerSetting(response.data?.before);
        const after = parseAnswerSetting(response.data?.after);
        if (!before || !after) throw new Error('Orbit answered without the setting');
        await this.onBrickSaved?.(botId);
        const change = response.data?.change;
        return { before, after, ...(typeof change === 'string' && change ? { change } : {}) };
    }

    /** "Undo" on that change's card: `changed` when it was changed again since, and then left as it is. */
    async undoAnswerLength(botId: string, userId: string, from: AnswerSetting, to: AnswerSetting, change?: string): Promise<'undone' | 'changed'> {
        const response = await this.brickCall<{ state?: unknown }>('post', `api/bots/${encodeURIComponent(botId)}/answer-length`, { userId, undo: { from, to, ...(change ? { change } : {}) } });
        if (response.data?.state !== 'undone' && response.data?.state !== 'changed') throw new Error('Orbit answered without a state');
        await this.onBrickSaved?.(botId);
        return response.data.state;
    }

    /** How often a job has to come back before a Brick is suggested for it, and every topic already suggested to this person (#1996). */
    async brickOffersFor(viaBotId: string, userId: string): Promise<{ after: number; topics: string[] }> {
        const response = await this.brickCall<{ after?: unknown; topics?: unknown }>('get', `api/bots/${encodeURIComponent(viaBotId)}/brick-offers`, undefined, { userId });
        const topics = Array.isArray(response.data?.topics) ? response.data.topics : [];
        return {
            after: typeof response.data?.after === 'number' && response.data.after >= 2 ? response.data.after : 3,
            topics: topics.map((one: unknown) => (one as { topic?: unknown } | null)?.topic).filter((topic: unknown): topic is string => typeof topic === 'string'),
        };
    }

    /**
     * A Brick's note to the Universe team (mock "Brick reports inbox"): Orbit counts it into a problem and answers it as kept, with the key
     * the chat holds to take it back; the same `ref` sent again answers the same receipt (`again`). A refusal (`limit`, `unknown_brick`) is
     * an answer, not an error. Throws when Orbit cannot be reached or says anything else: the caller may ask again with the same `ref`.
     */
    async sendBrickReport(report: BrickReportSend): Promise<BrickReportOutcome> {
        let response: AxiosResponse<Record<string, unknown>>;
        try {
            response = await this.brickCall<Record<string, unknown>>('post', 'api/bricks/reports', report);
        } catch (error) {
            // Orbit turned the request down (not its kind of note, or not this bot's to send): nothing was kept, so asking again changes nothing.
            // A timeout, "too many", a server error or no answer at all may still be a note Orbit kept: that throws, and is asked again.
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429) return { sent: false, reason: 'refused' };
            throw error;
        }
        const data = response.data ?? {};
        if (data.sent === true && typeof data.id === 'string' && typeof data.takeBackKey === 'string' && data.note && typeof data.note === 'object') {
            const note = data.note as Record<string, unknown>;
            const words = (value: unknown) => (typeof value === 'string' ? value : '');
            return {
                sent: true,
                id: data.id,
                takeBackKey: data.takeBackKey,
                note: {
                    kind: report.kind,
                    area: report.area,
                    effect: report.effect,
                    title: words(note.title),
                    operation: words(note.operation) || report.operation,
                    failure: report.failure,
                    retried: note.retried === true,
                },
                ...(data.again === true ? { again: true } : {}),
                ...(data.takenBack === true ? { takenBack: true } : {}),
                ...(typeof data.wordsPreview === 'string' && data.wordsPreview ? { wordsPreview: data.wordsPreview } : {}),
            };
        }
        if (data.sent === false && (data.reason === 'limit' || data.reason === 'unknown_brick')) return { sent: false, reason: data.reason };
        // Anything else may be a note Orbit kept: never read as a refusal; asked again with the same reference, Orbit answers its receipt
        throw new Error('Orbit answered the note in a way it does not know');
    }

    /**
     * Tells Orbit the chat message carrying these notes' receipts went out (mock "Brick reports inbox"). A note never confirmed is withdrawn
     * after 15 minutes. Throws when Orbit cannot be reached; asking again is harmless.
     */
    async confirmBrickReports(botId: string, ids: string[]): Promise<number> {
        const response = await this.brickCall<{ confirmed?: unknown }>('post', 'api/bricks/reports/delivered', { botId, ids: ids.slice(0, 4) });
        return typeof response.data?.confirmed === 'number' ? response.data.confirmed : 0;
    }

    async lookupReportCase(tool: string, code: string, effect: string): Promise<Record<string, unknown> | null> {
        const response = await this.brickCall<{ found: Record<string, unknown> | null }>('post', 'api/bricks/reports/work', { action: 'case', tool, code, effect });
        return response.data.found;
    }

    async reportWork(body: object): Promise<import('./ReportDelivery').ReportWork> {
        const response = await this.brickCall<import('./ReportDelivery').ReportWork>('post', 'api/bricks/reports/work', body);
        const { action } = body as { action?: unknown };
        // An acknowledgement counts only when Orbit says so: a 200 from something in between (a page, say) must not clear the records
        if ((action === 'event' || action === 'notice') && (response.data as { ok?: unknown } | undefined)?.ok !== true) {
            throw new Error('Orbit did not acknowledge');
        }
        return response.data;
    }

    /** The budget warnings waiting to be said to super admins in chat ({ action: 'claim' }), and telling Orbit one was ({ action: 'sent', key }). */
    async budgetWarnings(body: object): Promise<BudgetWarnings> {
        const response = await this.brickCall<BudgetWarnings>('post', 'api/bricks/budget-warnings', body);
        return response.data;
    }

    /** May the suggestion for this topic be shown now? Orbit says yes once per person and topic, on every device (#1996). */
    async claimBrickOffer(viaBotId: string, userId: string, topic: string): Promise<{ show: boolean; topic: string }> {
        const response = await this.brickCall<{ show?: unknown; topic?: unknown }>('post', `api/bots/${encodeURIComponent(viaBotId)}/brick-offers`, { userId, topic });
        return { show: response.data?.show === true, topic: typeof response.data?.topic === 'string' ? response.data.topic : topic };
    }

    /**
     * The card for this topic was claimed (`claimBrickOffer`) but never reached the person (the chat refused it twice): Orbit takes the claim back, so the topic is suggested again
     * another time and a card nobody saw never closes it (GPT's fifth note, after release). Orbit takes back only a claim the person has not answered. Never throws; says whether Orbit
     * took it back (an older Orbit without this answers 404 or 405: nothing changes, as before).
     */
    async releaseBrickOffer(viaBotId: string, userId: string, topic: string): Promise<boolean> {
        try {
            const response = await this.brickCall<{ released?: unknown }>('delete', `api/bots/${encodeURIComponent(viaBotId)}/brick-offers`, { userId, topic });
            return response.data?.released === true;
        } catch (error) {
            console.warn('[AdminApiService] Could not take back an offer that was never shown:', error instanceof Error ? error.message : error);
            return false;
        }
    }

    /**
     * The Apps a Brick of this person could offer to connect (game #2001): every App the Apps page offers under Connect another
     * (the list a super admin keeps, ready-made Apps and GitHub), with the person's own connection to each when they have one, whether it works, and whether this Brick may already use it. Orbit
     * answers only for the Brick's owner. Throws when Orbit says no or cannot be reached: the caller offers nothing then.
     */
    async appsOfferableFor(viaBotId: string, userId: string): Promise<OfferableApp[]> {
        const response = await this.brickCall<{ apps?: unknown }>('get', `api/bots/${encodeURIComponent(viaBotId)}/apps/offerable`, undefined, { userId });
        const apps = Array.isArray(response.data?.apps) ? response.data.apps : [];
        const out: OfferableApp[] = [];
        for (const one of apps) {
            const app = one as Record<string, unknown> | null;
            if (!app || typeof app.key !== 'string' || !app.key || typeof app.name !== 'string' || !app.name) continue;
            out.push({
                key: app.key,
                name: app.name,
                blurb: typeof app.blurb === 'string' ? app.blurb : '',
                kind: app.kind === 'readyMade' ? 'readyMade' : 'listed',
                connectionId: typeof app.connectionId === 'string' && app.connectionId ? app.connectionId : null,
                connected: app.connected === true,
                usable: app.usable === true,
            });
        }
        return out;
    }

    /**
     * The Apps this person asked for that are ready and not yet told (Apps for the full list). Orbit holds each one it answers with for a
     * while, so only one Brick says it; a hold that is neither confirmed nor released runs out. Throws when Orbit says no or cannot be
     * reached: the caller says nothing then.
     */
    async claimReadyAppAsks(viaBotId: string, userId: string): Promise<unknown> {
        const response = await this.brickCall<unknown>('post', `api/bots/${encodeURIComponent(viaBotId)}/apps/ready-asks/claim`, { userId });
        return response.data;
    }

    /** The notes that went out: Orbit marks those Apps told, for good. Throws when Orbit says no or cannot be reached (the hold then runs out). */
    async confirmReadyAppAsks(viaBotId: string, userId: string, keys: string[]): Promise<void> {
        await this.brickCall('post', `api/bots/${encodeURIComponent(viaBotId)}/apps/ready-asks/confirm`, { userId, keys });
    }

    /** The note did not get out: Orbit lets go of the hold so the next reply says it. Never throws. */
    async releaseReadyAppAsks(viaBotId: string, userId: string, keys: string[]): Promise<void> {
        await this.brickCall('post', `api/bots/${encodeURIComponent(viaBotId)}/apps/ready-asks/release`, { userId, keys }).catch((error) =>
            console.warn(`[AdminApiService] Could not give back the ready App notes of bot ${viaBotId}:`, error?.message ?? error)
        );
    }

    /** What the person tapped on the suggestion (#1996). Kept for the record; never throws, the topic is closed either way. */
    async answerBrickOffer(viaBotId: string, userId: string, topic: string, answer: 'made' | 'not_now'): Promise<boolean> {
        // Never throws, and says whether Orbit kept it: brickCall throws before it asks when Orbit is not set up for
        // Bricks, so that is caught here too
        try {
            await this.brickCall('put', `api/bots/${encodeURIComponent(viaBotId)}/brick-offers`, { userId, topic, answer });
            return true;
        } catch (error) {
            console.warn('[AdminApiService] Could not keep the answer to a Brick suggestion:', error instanceof Error ? error.message : error);
            return false;
        }
    }

    /**
     * One call to Orbit's goals and tasks routes for the owner of a Brick (game #2002). Orbit's own refusals (not the owner, too many,
     * a time that passed, no time zone kept) come back as an answer the Brick can say plainly; anything else (Orbit down, an error) throws.
     */
    private async itemCall<T extends object>(method: 'get' | 'post' | 'put' | 'patch', path: string, body?: unknown, params?: Record<string, string>): Promise<ItemAnswer<T>> {
        try {
            const response = await this.brickCall<T>(method, path, body, params);
            return { ok: true, ...(response.data as T) };
        } catch (error) {
            const response = (error as { response?: { status?: number; data?: { error?: unknown; code?: unknown; limit?: unknown } } } | null)?.response;
            const status = response?.status;
            if (status && status >= 400 && status < 500) {
                return {
                    ok: false,
                    status,
                    error: typeof response?.data?.error === 'string' ? response.data.error : 'Refused',
                    ...(typeof response?.data?.code === 'string' ? { code: response.data.code } : {}),
                    ...(typeof response?.data?.limit === 'number' ? { limit: response.data.limit } : {}),
                };
            }
            throw error;
        }
    }

    /** What a Brick needs to know about its owner before setting a reminder: their time zone, their workdays and the limits. Refused (404) for anyone but the owner. */
    brickItemSettings(brickId: string, userId: string): Promise<ItemAnswer<{ timeZone: string | null; workdays: number[] | null; limits: Record<string, number> }>> {
        return this.itemCall('get', `api/bots/${encodeURIComponent(brickId)}/brick-items/settings`, undefined, { userId });
    }

    keepBrickWorkdays(brickId: string, userId: string, days: number[]): Promise<ItemAnswer<{ workdays: number[] }>> {
        return this.itemCall('put', `api/bots/${encodeURIComponent(brickId)}/brick-items/settings`, { userId, days });
    }

    setBrickItem(brickId: string, item: Record<string, unknown>): Promise<ItemAnswer<{ item: BrickItemView }>> {
        return this.itemCall('post', `api/bots/${encodeURIComponent(brickId)}/brick-items`, item);
    }

    deliveredCheck(brickId: string, userId: string, eventId: string): Promise<ItemAnswer<{ messages: DeliveredCheck[] }>> {
        return this.itemCall('get', `api/bots/${encodeURIComponent(brickId)}/brick-items/delivered`, undefined, { userId, eventId });
    }

    /**
     * The rooms this person may enter that match `query` (or the one at `roomUrl`), for their Brick's room card. Undefined when Orbit
     * cannot say (an older Orbit, or a lookup that failed): no room is shown then. Without `signedIn` Orbit answers as to a guest.
     */
    async findPlaces(botId: string, userId: string, ask: { query?: string; roomUrl?: string; signedIn: boolean }): Promise<PlaceView[] | undefined> {
        try {
            const response = await this.brickCall<{ places?: PlaceView[] }>('get', `api/bots/${encodeURIComponent(botId)}/places`, undefined, {
                userId,
                ...(ask.signedIn ? { signedIn: 'true' } : {}),
                ...(ask.query !== undefined ? { q: ask.query } : {}),
                ...(ask.roomUrl ? { roomUrl: ask.roomUrl } : {}),
            });
            const places = response.data?.places;
            return Array.isArray(places)
                ? places.filter((place) => place && [place.roomUrl, place.room, place.world, place.universe].every((value) => typeof value === 'string' && value.trim()))
                : undefined;
        } catch (error) {
            console.warn('[AdminApiService] Rooms could not be looked up:', (error as { response?: { status?: number } })?.response?.status ?? (error as Error)?.name);
            return undefined;
        }
    }

    listBrickItems(brickId: string, userId: string): Promise<ItemAnswer<{ items: BrickItemView[] }>> {
        return this.itemCall('get', `api/bots/${encodeURIComponent(brickId)}/brick-items`, undefined, { userId });
    }

    changeBrickItem(brickId: string, itemId: string, body: Record<string, unknown>): Promise<ItemAnswer<{ item: BrickItemView; run?: { runId: string; state: string; replay: boolean } }>> {
        return this.itemCall('patch', `api/bots/${encodeURIComponent(brickId)}/brick-items/${encodeURIComponent(itemId)}`, body);
    }

    /**
     * The Brick for guests (game #1997) for the room a guest is in: what steers it, with the place added, and how it talks
     * to its AI (Universe AI's, never a host's). Throws when Orbit says it is not available or cannot be reached.
     */
    async getGuestBrick(roomUrl: string): Promise<GuestBrickSetup> {
        const response = await this.brickCall<Partial<GuestBrickSetup>>('get', 'api/guest-brick', undefined, { roomUrl });
        const brick = response.data?.brick;
        const credentials = response.data?.credentials;
        if (!brick || typeof brick.chatInstructions !== 'string' || !brick.chatInstructions || !credentials || typeof credentials !== 'object') {
            throw new Error('Orbit answered without the Brick for guests');
        }
        return { brick, credentials } as GuestBrickSetup;
    }

    /**
     * May this guest get one more reply from the Brick for guests now (game #1997)? Orbit counts it at once, against the guest's
     * own allowance and the universe's pool for guests, and never against a host's bot. Throws when it cannot say: no reply
     * is made without an answer, so nothing is spent that is not counted.
     */
    async claimGuestBrickReply(input: { guestId: string; turnId: string; roomUrl: string }): Promise<GuestBrickAllowance> {
        const body = (await this.brickCall<Partial<{ allowed: boolean; counted: boolean; limit: string; resetsAt: string }>>('post', 'api/guest-brick/replies', input)).data;
        if (body?.allowed === true) return body.counted === false ? { allowed: true, counted: false } : { allowed: true };
        const limit = body?.limit === 'guest' || body?.limit === 'universe' ? body.limit : null;
        if (body?.allowed === false && limit && typeof body.resetsAt === 'string' && !Number.isNaN(Date.parse(body.resetsAt))) {
            return { allowed: false, limit, resetsAt: body.resetsAt };
        }
        throw new Error('Orbit answered the guest allowance in a way that cannot be read');
    }

    /** Whether Orbit handed this guest's chat to the person with this uuid (plan v3: their uploads go with it). False when Orbit can't say. */
    async guestChatHandedTo(guestId: string, userUuid: string): Promise<boolean> {
        try {
            const body = (await this.brickCall<{ handed?: unknown }>('post', 'api/guest-brick/handover', { guestId, userUuid })).data;
            return body?.handed === true;
        } catch (error) {
            // Orbit said no (an Orbit from before has no such route): not handed. Anything else is "can't say now", and throws
            const status = (error as { response?: { status?: number } })?.response?.status;
            if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429) return false;
            console.warn('[AdminApiService] Could not check a hand-over of a guest chat:', error instanceof Error ? error.message : error);
            throw error;
        }
    }

    /** Closes a counted turn: a reply that failed is given back, and what it took is kept as totals. Never throws. */
    async finishGuestBrickReply(turnId: string, result: { failed?: boolean; tokensUsed?: number; costMicros?: number | null }): Promise<void> {
        const body: Record<string, unknown> = {};
        if (result.failed) body.failed = true;
        if (typeof result.tokensUsed === 'number' && Number.isInteger(result.tokensUsed) && result.tokensUsed >= 0) body.tokensUsed = result.tokensUsed;
        if (typeof result.costMicros === 'number' && Number.isInteger(result.costMicros) && result.costMicros >= 0) body.costMicros = result.costMicros;
        await this.brickCall('patch', `api/guest-brick/replies/${encodeURIComponent(turnId)}`, body).catch((error) => {
            console.warn('[AdminApiService] Could not close a turn of the Brick for guests:', error instanceof Error ? error.message : error);
        });
    }

    /**
     * The goals and tasks that fell due (game #2002): one run for each due time, claimed in Orbit's database so two bot servers or a
     * retry never share one, and a run that was handed out and never reported, again with the same run id. Throws when Orbit cannot
     * be asked: nothing is lost, the runs are handed out again.
     */
    async claimDueItems(kinds: readonly DueRun['kind'][]): Promise<{ runs: DueRun[]; held: HeldNotice[]; failed: FailedNotice[] }> {
        // Up to fifty checks come back with what each was told before, so this call has longer than the others (polls never overlap).
        // The header says this server sends a picked reminder without a model: Orbit hands those out only to a server that says so. A header,
        // not a body field, because an Orbit from before refuses a body field it does not know.
        const response = await this.brickCall<{ runs?: unknown; held?: unknown; failed?: unknown }>('post', 'api/bricks/items/due', { kinds }, undefined, BRICK_CLAIM_TIMEOUT_MS, { [BRICK_ACCEPTS_HEADER]: 'item_reminder, no_usage_notice' });
        const runs = Array.isArray(response.data?.runs) ? response.data.runs : [];
        const held = Array.isArray(response.data?.held) ? response.data.held : [];
        // An Orbit from before has no `failed`: none
        const failed = Array.isArray(response.data?.failed) ? response.data.failed : [];
        return {
            runs: runs.map(dueRunOf).filter((run): run is DueRun => run !== null),
            held: held.map(heldNoticeOf).filter((notice): notice is HeldNotice => notice !== null),
            failed: failed.map(failedNoticeOf).filter((notice): notice is FailedNotice => notice !== null),
        };
    }

    /** May this run take its next step? No once its item was paused, finished, deleted or changed, or its Brick switched off or deleted. */
    async checkItemRun(runId: string, attempt: number, paidBy?: 'universe'): Promise<RunCheck> {
        try {
            const response = await this.brickCall<{ ok?: unknown; reason?: unknown }>('get', `api/bricks/items/runs/${encodeURIComponent(runId)}`, undefined, { attempt: String(attempt), ...(paidBy ? { paidBy } : {}) });
            return response.data?.ok === true ? { ok: true } : { ok: false, reason: typeof response.data?.reason === 'string' ? response.data.reason : 'no' };
        } catch (error) {
            // A 404 or 409 answer says no; anything else says nothing, and the run goes on again when its lease is over
            const status = (error as { response?: { status?: number; data?: { reason?: unknown } } })?.response;
            if (status && (status.status === 404 || status.status === 409)) return { ok: false, reason: typeof status.data?.reason === 'string' ? status.data.reason : 'gone' };
            throw error;
        }
    }

    /**
     * Keeps the chat event a run's message got, and with it how the run is to be reported (a goal that reached its outcome, its progress).
     * True when Orbit kept it (or already had this one). An Orbit from before the report is kept refuses (4xx) the call that carries one: the
     * event id is then kept alone, because where the message went matters more than how the run is reported.
     */
    async keepItemDelivered(runId: string, eventId: string, report?: { outcome?: string; result?: string; progress?: unknown; reached?: boolean }): Promise<boolean> {
        const path = `api/bricks/items/runs/${encodeURIComponent(runId)}/delivered`;
        for (const body of report ? [{ eventId, report: this.withoutEmpty(report) }, { eventId }] : [{ eventId }]) {
            // A call that fails for a reason that is not a refusal is tried again a short while later (twice), so a blip does not lose the report
            for (let attempt = 0; attempt <= KEEP_DELIVERED_RETRY_MS.length; attempt++) {
                try {
                    await this.brickCall('post', path, body);
                    return true;
                } catch (error) {
                    console.warn('[AdminApiService] Could not keep where a run spoke:', error instanceof Error ? error.message : error);
                    // Only a refusal (4xx, but not "too early" or "too many") says the call that carries the report is not understood: the next
                    // body is then tried. A 503 or a timeout says nothing: the same call is tried again, and when it never gets through the
                    // answer is false, so the report is not dropped quietly
                    const status = (error as { response?: { status?: number } })?.response?.status;
                    const refused = typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429;
                    if (refused) break;
                    if (attempt === KEEP_DELIVERED_RETRY_MS.length) return false;
                    await new Promise<void>((resolve) => setTimeout(resolve, KEEP_DELIVERED_RETRY_MS[attempt]));
                }
            }
        }
        return false;
    }

    private withoutEmpty(report: Record<string, unknown>): Record<string, unknown> {
        return Object.fromEntries(Object.entries(report).filter(([, value]) => value !== undefined));
    }

    /** How a run went. What Orbit answered (whether the person is to be told of a row of failures), or null when it did not record it. */
    async reportItemRun(runId: string, report: RunReport): Promise<ReportAnswer | null> {
        try {
            const response = await this.brickCall<{ tellPerson?: unknown; askPerson?: unknown }>('post', `api/bricks/items/runs/${encodeURIComponent(runId)}`, report);
            const asked = response.data?.askPerson;
            return { tellPerson: response.data?.tellPerson === true, askPerson: asked === 'unsure' || asked === 'date_passed' ? asked : null };
        } catch (error) {
            console.warn('[AdminApiService] Could not report a run:', error instanceof Error ? error.message : error);
            return null;
        }
    }

    /** The person was asked a goal's one question. Called only after it went out. True when Orbit kept it. */
    async keepItemAsked(runId: string): Promise<boolean> {
        try {
            await this.brickCall('post', `api/bricks/items/runs/${encodeURIComponent(runId)}/asked`, {});
            return true;
        } catch (error) {
            console.warn('[AdminApiService] Could not keep that a goal asked its person:', error instanceof Error ? error.message : error);
            return false;
        }
    }

    /** The person was told about a row of failures. Called only after the tell went out. True when Orbit kept it. */
    async keepItemTold(runId: string): Promise<boolean> {
        try {
            await this.brickCall('post', `api/bricks/items/runs/${encodeURIComponent(runId)}/told`, {});
            return true;
        } catch (error) {
            console.warn('[AdminApiService] Could not keep that a run told its person:', error instanceof Error ? error.message : error);
            return false;
        }
    }

    /** The person was told their goal or task waits for usage. Called only after it went out. True when Orbit kept it. */
    async keepItemHeldTold(itemId: string, waitId: string, eventId?: string, delivery?: string): Promise<boolean> {
        try {
            await this.brickCall('post', `api/bricks/items/held/${encodeURIComponent(itemId)}/told`, {
                waitId,
                ...(eventId ? { eventId } : {}),
                ...(delivery ? { delivery } : {}),
            });
            return true;
        } catch (error) {
            console.warn('[AdminApiService] Could not keep that a wait was told:', error instanceof Error ? error.message : error);
            return false;
        }
    }

    /**
     * What Brick is to tell people about their computer jobs now (the report back): endings and waits not told yet, each with the facts Orbit's
     * record proves. Throws when Orbit cannot be asked, so nothing is taken for "nothing to tell".
     */
    async computerReports(): Promise<ComputerReport[]> {
        // `accepts=late,paused,carried_on,can_carry_on,back_in_line,screen_back,reminder,screen_yours`: this game knows the late follow-up and what is said about a job Orbit paused by itself (`paused`, then
        // `carried_on` when it is running again, `can_carry_on` when it asks first, or `back_in_line` when the pause is over but its turn has not come). Orbit offers each of those
        // kinds only to a game that names it (an older game is untouched while Orbit is deployed first)
        const response = await this.brickCall<{ reports?: unknown }>('get', 'api/computer/jobs/reports', undefined, { accepts: 'late,paused,carried_on,can_carry_on,back_in_line,screen_back,reminder,screen_yours' });
        const reports = Array.isArray(response.data?.reports) ? response.data.reports : [];
        return reports.map(computerReportOf).filter((report): report is ComputerReport => report !== null);
    }

    /** That a report was said, or can never be: Orbit does not offer it again. False when Orbit did not take it (it is offered again and said as the same message). Never throws. */
    async keepComputerReportTold(report: Pick<ComputerReport, 'jobId' | 'kind' | 'seq'> & { through?: string | null }): Promise<boolean> {
        try {
            // The late follow-up says outright that it was delivered (Orbit stops offering it either way); every other kind is told as before
            await this.brickCall('post', 'api/computer/jobs/reports', { jobId: report.jobId, kind: report.kind, ...(report.seq === null ? {} : { seq: report.seq }), ...(report.kind === 'late' ? { outcome: 'delivered' } : {}), ...(report.through ? { through: report.through } : {}) });
            return true;
        } catch (error) {
            // A job that is gone has nothing left to be told: that is an answer, not a failure
            if (axios.isAxiosError(error) && error.response?.status === 404) return true;
            console.warn('[AdminApiService] Could not keep that a computer job was told:', error instanceof Error ? error.message : error);
            return false;
        }
    }

    /**
     * That a report can never reach the chat, and why: Orbit does not offer it again, does NOT record it as told, and what the job made stays with the person in
     * Files. False when Orbit did not take it (it is offered again). Never throws.
     */
    async keepComputerReportUndeliverable(report: Pick<ComputerReport, 'jobId' | 'kind' | 'seq'> & { through?: string | null }, why: UndeliverableWhy): Promise<boolean> {
        try {
            await this.brickCall('post', 'api/computer/jobs/reports', { jobId: report.jobId, kind: report.kind, ...(report.seq === null ? {} : { seq: report.seq }), outcome: 'undeliverable', why, ...(report.through ? { through: report.through } : {}) });
            return true;
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) return true;
            console.warn('[AdminApiService] Could not keep that a computer report is undeliverable:', error instanceof Error ? error.message : error);
            return false;
        }
    }

    /** That one file of a finished job is in the person's chat: it is not handed over again after a restart, and Files shows it as delivered. Safe to say twice. Never throws. */
    async keepComputerFileDelivered(jobId: string, fileId: string): Promise<boolean> {
        try {
            await this.brickCall('post', `api/computer/jobs/${encodeURIComponent(jobId)}/files/${encodeURIComponent(fileId)}`, {});
            return true;
        } catch (error) {
            // A file that is not kept any more has nothing left to be marked
            if (axios.isAxiosError(error) && error.response?.status === 404) return true;
            console.warn('[AdminApiService] Could not keep that a computer file was delivered:', error instanceof Error ? error.message : error);
            return false;
        }
    }

    /** What people's own Bricks are to tell them now (Orbit keeps it; the bot server says it). Throws when Orbit cannot be asked. */
    async tellings(): Promise<BrickTelling[]> {
        const response = await this.brickCall<{ tellings?: unknown }>('get', 'api/brick-tellings');
        const tellings = Array.isArray(response.data?.tellings) ? response.data.tellings : [];
        return tellings.map(brickTellingOf).filter((telling): telling is BrickTelling => telling !== null);
    }

    /** That a telling reached the chat, or never can. Never throws: one Orbit did not take is offered again and said as the same message. */
    async keepTelling(id: string, outcome: { said: true } | { said: false; why: string }): Promise<void> {
        try {
            await this.brickCall('post', 'api/brick-tellings', 'why' in outcome ? { id, outcome: 'undeliverable', why: outcome.why.slice(0, 20) } : { id, outcome: 'said' });
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) return;
            console.warn('[AdminApiService] Could not keep that a telling was said:', error instanceof Error ? error.message : error);
        }
    }

    /**
     * One file a finished computer job made, to put in the person's chat as a card (the file card). Null when Orbit no longer has it (it reached the chat,
     * the Brick is gone, or its days passed): that is an answer. Throws when Orbit cannot be asked, so the caller tries again.
     */
    async computerReportFile(jobId: string, fileId: string): Promise<Buffer | null> {
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!this.isConfigured() || !botServiceToken) throw new Error('Orbit is not set up for Bricks');
        try {
            const response = await axios.get<ArrayBuffer>(resolveAdminApiEndpoint(this.adminApiUrl, `api/computer/jobs/${encodeURIComponent(jobId)}/files/${encodeURIComponent(fileId)}`), {
                responseType: 'arraybuffer',
                headers: { Authorization: `Bearer ${botServiceToken}`, 'Cache-Control': 'no-store' },
                timeout: COMPUTER_FILE_TIMEOUT_MS,
                // The size is Orbit's to limit (Limits); what the chat can carry is the chat's to refuse
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
            });
            return Buffer.from(response.data);
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) return null;
            throw error;
        }
    }

    /** Is this Brick's computer on for its owner (#2000)? Read only: it never makes or wakes anything. False when Orbit cannot be asked. */
    async computerIsOn(viaBotId: string, userId: string): Promise<boolean> {
        try {
            const response = await this.brickCall<{ on?: unknown; available?: unknown }>('get', `api/bots/${encodeURIComponent(viaBotId)}/computer-jobs`, undefined, { userId });
            return response.data?.available === true && response.data?.on === true;
        } catch (error) {
            console.warn("[AdminApiService] Could not read a Brick's computer:", error instanceof Error ? error.message : error);
            return false;
        }
    }

    /** One call about a long review (file reading, step 8). Never throws: Orbit not answering is `unavailable`, and nothing is then claimed about the review. */
    private async reviewCall(method: 'get' | 'post', path: string, body?: unknown, params?: Record<string, string>): Promise<ReviewAnswer> {
        try {
            const botServiceToken = process.env.BOT_SERVICE_TOKEN;
            if (!this.isConfigured() || !botServiceToken) return { ok: false, reason: 'unavailable' };
            const response = await axios.request({
                method,
                url: resolveAdminApiEndpoint(this.adminApiUrl, path),
                ...(body === undefined ? {} : { data: body }),
                ...(params ? { params } : {}),
                headers: { Authorization: `Bearer ${botServiceToken}`, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
                timeout: BRICK_CALL_TIMEOUT_MS,
                // A refusal is an answer (a file that is not theirs, a name the review did not list): it is read, never thrown
                validateStatus: () => true,
            });
            return reviewAnswerOf(response.status, response.data);
        } catch (error) {
            console.warn('[AdminApiService] Could not reach Orbit about a review:', error instanceof Error ? error.message : error);
            return { ok: false, reason: 'unavailable' };
        }
    }

    /** Begin the review of a chat file, or carry on the one that was stopped. Orbit reads the file from its own record: only which one (`f12`) is said here. */
    beginFileReview(viaBotId: string, userId: string, file: string, title: string, members: Array<{ name: string; state?: 'pending' | 'unreadable'; reason?: string }>, chatRef: string): Promise<ReviewAnswer> {
        return this.reviewCall('post', `api/bots/${encodeURIComponent(viaBotId)}/file-reviews`, { userId, origin: { kind: 'dm', ref: chatRef }, file, title, members });
    }

    /** One file of the review went through (or could not be read), with its short note. */
    keepReviewItem(viaBotId: string, userId: string, reviewId: string, item: { name: string; state: 'reviewed' | 'unreadable'; reason?: string; note?: string; findings?: number }, chatRef: string): Promise<ReviewAnswer> {
        return this.reviewCall('post', `api/bots/${encodeURIComponent(viaBotId)}/file-reviews/${encodeURIComponent(reviewId)}`, { userId, origin: { kind: 'dm', ref: chatRef }, action: 'item', ...item });
    }

    /** The review ends: Orbit says finished only when every file it can read is reviewed, otherwise stopped, with the reason. */
    endFileReview(viaBotId: string, userId: string, reviewId: string, reason: string | undefined, chatRef: string): Promise<ReviewAnswer> {
        return this.reviewCall('post', `api/bots/${encodeURIComponent(viaBotId)}/file-reviews/${encodeURIComponent(reviewId)}`, { userId, origin: { kind: 'dm', ref: chatRef }, action: 'end', ...(reason ? { reason } : {}) });
    }

    /** The latest review of that file, and whether the file is still the one that was reviewed. */
    readFileReview(viaBotId: string, userId: string, file: string): Promise<ReviewAnswer> {
        // Only ever asked for from the person's direct chat with the Brick (the tools are offered and run nowhere else): Orbit is told so
        return this.reviewCall('get', `api/bots/${encodeURIComponent(viaBotId)}/file-reviews`, undefined, { userId, origin: 'dm', file });
    }

    /**
     * The same read, with the job "try again" would carry on (piece 8, `retry=1`): the person's latest ended job on this Brick that failed as ours or that we ended, or null (none, or an
     * Orbit that does not say). One request. Read only. Off and no job when Orbit cannot be asked.
     */
    async computerState(viaBotId: string, userId: string): Promise<{ on: boolean; retry: RetryJob | null; available?: boolean; jobs?: ComputerJobsNow | null; read?: boolean }> {
        try {
            // `jobs=1` (the Brick chat audit, 26 Nov): the person's jobs on this Brick, live and lately ended, for the note the Brick gets with every message. An Orbit without it sends none
            const response = await this.brickCall<{ on?: unknown; available?: unknown; retry?: unknown; jobs?: unknown }>('get', `api/bots/${encodeURIComponent(viaBotId)}/computer-jobs`, undefined, { userId, retry: '1', jobs: '1' });
            const available = response.data?.available === true;
            const on = available && response.data?.on === true;
            return { on, retry: on ? retryJobOf(response.data?.retry) : null, available, jobs: on ? computerJobsNowOf(response.data?.jobs) : null, read: true };
        } catch (error) {
            console.warn("[AdminApiService] Could not read a Brick's computer:", error instanceof Error ? error.message : error);
            return { on: false, retry: null, available: false, jobs: null, read: false };
        }
    }

    /**
     * The ended jobs of this person on this Brick that Orbit would carry on, newest first (GPT seventh note, E): what "which job do you mean?" lists when "try again" is said and no job is
     * named for the turn. Orbit's `ended` (`{ id, title, how, endedAt, continuable }` each, asked for up to 5): only the ones with `continuable: true` are offered (Orbit still decides after the
     * pick). An Orbit that sends no `ended` list is answered with the one `retry` job it names. `null` when Orbit cannot be asked or the computer is not on (nothing is listed, and nothing is
     * started either way). One request, read only.
     */
    async computerEndedJobs(viaBotId: string, userId: string): Promise<Array<{ id: string; title: string; endedAt?: number }> | null> {
        try {
            const response = await this.brickCall<{ on?: unknown; available?: unknown; retry?: unknown; ended?: unknown }>('get', `api/bots/${encodeURIComponent(viaBotId)}/computer-jobs`, undefined, { userId, retry: '1', ended: '5' });
            if (!(response.data?.available === true && response.data?.on === true)) return null;
            const jobs: Array<{ id: string; title: string; endedAt?: number }> = [];
            if (Array.isArray(response.data.ended)) {
                for (const raw of response.data.ended) {
                    if (typeof raw !== 'object' || raw === null || (raw as { continuable?: unknown }).continuable !== true) continue;
                    const one = retryJobOf({ ...raw, how: 'ended' });
                    // When it ended (milliseconds), as Orbit says it (a time, or a number): the question that tells two jobs of one title apart says how long ago
                    const rawEnd = (raw as { endedAt?: unknown }).endedAt;
                    const endedAt = typeof rawEnd === 'number' ? rawEnd : typeof rawEnd === 'string' ? Date.parse(rawEnd) : NaN;
                    if (one && !jobs.some((seen) => seen.id === one.id)) jobs.push({ id: one.id, title: one.title, ...(Number.isFinite(endedAt) && endedAt > 0 ? { endedAt } : {}) });
                }
                return jobs;
            }
            const single = retryJobOf(response.data.retry);
            return single ? [{ id: single.id, title: single.title }] : [];
        } catch (error) {
            console.warn("[AdminApiService] Could not read a Brick's ended computer jobs:", error instanceof Error ? error.message : error);
            return null;
        }
    }

    /**
     * The job this very start made (#2000): read only, asked after a start whose answer was slow. Every start carries a `startKey` of its own (one random id per start
     * the person asked for), Orbit keeps it with the job the start makes, and this asks for the job of THAT key and no other: the title, the conversation and the time
     * are only what a person reads, so a job of an earlier start (the same title, just before) is never taken for this one. `'none'` when Orbit answers that no job
     * has that key (`started: null`). `'unknown'` when it does not say (an Orbit without this read answers without `started`, a damaged answer) or cannot be asked:
     * the start may well have made a job, which nobody can tell. An Orbit that could not look up who the question is about, or whose start with that key is still
     * going on, answers HTTP 503 with `retry: true` and no `started`: that is never "no job", so the question is asked again (after one second, then after two), and
     * when it is still not answered it is `'unknown'`: the job is not started a second time.
     */
    async computerJobStarted(viaBotId: string, userId: string, find: { isGuest?: boolean; startKey: string }): Promise<{ id: string; status: string } | 'none' | 'unknown'> {
        for (let attempt = 0; ; attempt++) {
            const answer = await this.lookAtStarted(viaBotId, userId, find);
            if (answer !== 'retry') return answer;
            if (attempt >= COMPUTER_STARTED_RETRY_MS.length) return 'unknown';
            await new Promise((resolve) => setTimeout(resolve, COMPUTER_STARTED_RETRY_MS[attempt]));
        }
    }

    /** One asking of `computerJobStarted`; `'retry'` when Orbit says it could not look up the person (503, or `retry: true`) and the question can be asked again. */
    private async lookAtStarted(viaBotId: string, userId: string, find: { isGuest?: boolean; startKey: string }): Promise<{ id: string; status: string } | 'none' | 'unknown' | 'retry'> {
        try {
            const response = await this.brickCall<{ started?: { id?: unknown; status?: unknown; attempt?: unknown } | null }>('get', `api/bots/${encodeURIComponent(viaBotId)}/computer-jobs`, undefined, {
                userId,
                ...(typeof find.isGuest === 'boolean' ? { isGuest: String(find.isGuest) } : {}),
                // The key of this start and nothing else: Orbit finds the job by it alone (an Orbit that has not got it answers without `started`: unknown)
                attempt: find.startKey,
            });
            const data = response.data;
            // No `started` at all is an Orbit that does not have this read: it says nothing. Only its own `null` says there is no such job. One that says to
            // try again (`retry: true`) could not look the person up
            if (data && typeof data === 'object' && (data as { retry?: unknown }).retry === true && !(data as { started?: unknown }).started) return 'retry';
            if (!data || typeof data !== 'object' || !('started' in data) || data.started === undefined) return 'unknown';
            const started = data.started;
            if (started === null) return 'none';
            // The job counts for THIS start only when Orbit says it is the job of this very key: a missing or a different attempt is no proof of anything
            return typeof started === 'object' && typeof started.id === 'string' && started.id !== '' && typeof started.status === 'string' && started.attempt === find.startKey ? { id: started.id, status: started.status } : 'unknown';
        } catch (error) {
            console.warn("[AdminApiService] Could not read whether a Brick's computer job was started:", error instanceof Error ? error.message : error);
            // Orbit's own "could not look the person up": 503, with `retry: true` in its answer. A bare 503 (a gateway) is a failed read, asked again the same way
            const response = axios.isAxiosError(error) ? error.response : undefined;
            if (response && (response.status === 503 || (response.data as { retry?: unknown } | undefined)?.retry === true)) return 'retry';
            return 'unknown';
        }
    }

    /** An Instant call to Orbit with the service token. Never throws: 200 and 202 are answers, 404 is "not the owner", the rest are not answers. */
    private async instantCall(method: 'get' | 'post', path: string, body: unknown, params: Record<string, string> | undefined, timeout: number): Promise<{ status: number; data: Record<string, unknown> } | { status: 'none'; retry: boolean; rejected?: true; http?: number }> {
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        // Nothing was sent, so nothing ran
        if (!this.isConfigured() || !botServiceToken) return { status: 'none', retry: false, rejected: true };
        try {
            const response = await axios.request<Record<string, unknown>>({
                method,
                url: resolveAdminApiEndpoint(this.adminApiUrl, path),
                ...(body === undefined ? {} : { data: body }),
                ...(params ? { params } : {}),
                headers: { Authorization: `Bearer ${botServiceToken}`, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
                timeout,
                maxRedirects: 0,
                validateStatus: () => true,
            });
            const data = response.data && typeof response.data === 'object' && !Array.isArray(response.data) ? response.data : {};
            if (response.status === 200 || response.status === 201 || response.status === 202 || response.status === 404) return { status: response.status, data };
            // A server error may have come after the run started: the same call id is asked again. A refusal of the request itself (a refused token, a body
            // Orbit does not take, too many asks) came before any run and will not change: it is certain nothing ran. A timeout from something on the way (408) is not.
            if (response.status >= 400 && response.status < 500 && response.status !== 408) return { status: 'none', retry: false, rejected: true, http: response.status };
            return { status: 'none', retry: response.status >= 500 || response.status === 408 };
        } catch (error) {
            console.warn('[AdminApiService] An Instant call got no answer:', error instanceof Error ? error.message : error);
            return { status: 'none', retry: true };
        }
    }

    /** The Instant tools this Brick may be offered now (Orbit decides: Apps its owner switched on for it, only while Instant can really run). Null when Orbit cannot say. */
    async instantTools(botId: string): Promise<InstantListing | null> {
        const answer = await this.instantCall('get', 'api/instant/tools', undefined, { botId }, INSTANT_LIST_TIMEOUT_MS);
        if (answer.status !== 200) return null;
        const list = Array.isArray(answer.data.tools) ? answer.data.tools : [];
        const tools: InstantToolInfo[] = [];
        for (const one of list) {
            const tool = one as Record<string, unknown> | null;
            const name = asText(tool?.name);
            if (!tool || !name) continue;
            const schema = tool.inputSchema;
            tools.push({
                name,
                toolkit: asText(tool.toolkit) ?? '',
                description: asText(tool.description),
                // Passed to the model as Orbit gave it; only a missing one is made an empty object
                inputSchema: schema && typeof schema === 'object' && !Array.isArray(schema) ? (schema as Record<string, unknown>) : { type: 'object', properties: {} },
                fromMicros: typeof tool.fromMicros === 'number' && Number.isFinite(tool.fromMicros) ? tool.fromMicros : 0,
                // Short words only: a name and a line, never a page of text in the Brick's instructions
                ...(asShort(tool.app, 40) ? { app: asShort(tool.app, 40) } : {}),
                ...(asShort(tool.strength, 120) ? { strength: asShort(tool.strength, 120) } : {}),
                ...(tool.firstUse === true ? { firstUse: true } : {}),
                ...(tool.kind === 'research' ? { kind: 'research' as const } : {}),
            });
        }
        const research = answer.data.research as Record<string, unknown> | null | undefined;
        const state = research?.state === 'not_given' || research?.state === 'used_up' ? research.state : null;
        return {
            ready: answer.data.ready === true,
            reason: asText(answer.data.reason),
            tools,
            ...(state ? { research: { state, renewsAt: asShort(research?.renewsAt, 40) ?? null } } : {}),
        };
    }

    /**
     * One Instant run for the Brick's owner. `callId` is this attempt's own id: asking again with the same one never runs or pays twice,
     * and is how an unclear run is looked at again. Never throws.
     */
    async instantRun(botId: string, ask: InstantWho & { tool: string; arguments: Record<string, unknown>; callId: string; taskKey?: string }): Promise<InstantRunAnswer> {
        const answer = await this.instantCall(
            'post',
            'api/instant/run',
            {
                botId,
                tool: ask.tool,
                arguments: ask.arguments,
                callId: ask.callId,
                // The task this run is part of: Orbit's rules about one task count all of its runs
                ...(ask.taskKey ? { taskKey: ask.taskKey } : {}),
                ...(ask.forOwner ? { forOwner: true } : { requesterKey: ask.requesterKey }),
            },
            undefined,
            INSTANT_RUN_TIMEOUT_MS
        );
        if (answer.status === 'none') return answer.rejected ? { status: 'rejected' } : { status: 'unreachable', retry: answer.retry };
        if (answer.status === 404) return { status: 'not_owner' };
        const data = answer.data;
        const message = asText(data.message) ?? '';
        const reason = asText(data.reason) ?? 'unclear';
        switch (data.status) {
            case 'done':
                return { status: 'done', data: data.data, chargedMicros: typeof data.chargedMicros === 'number' && data.chargedMicros > 0 ? data.chargedMicros : 0 };
            case 'failed':
                return { status: 'failed', reason, message };
            case 'refused':
                return {
                    status: 'refused',
                    reason,
                    message,
                    stop: data.stop === true || reason === 'rule',
                    renewsAt: typeof data.renewsAt === 'string' ? data.renewsAt : data.renewsAt === null ? null : undefined,
                    canAskForMore: typeof data.canAskForMore === 'boolean' ? data.canAskForMore : undefined,
                };
            case 'checking':
                return { status: 'checking' };
            case 'already_done':
                return { status: 'already_done', chargedMicros: typeof data.chargedMicros === 'number' ? data.chargedMicros : null };
            default:
                // An answer this server does not know is not a result: nothing is claimed, and the same call id is asked about again
                return { status: 'unreachable', retry: true };
        }
    }

    /**
     * Opens the receipt of a task for the person who asked, for Activity on the Usage page (Orbit `POST /api/bots/:id/task-receipts`). Once for each
     * Brick and task: opening it again finds it. Null when Orbit cannot say or says no: a receipt is never in the way of a reply.
     */
    async openTaskReceipt(botId: string, userId: string, task: { taskKey: string; title: string; category: 'apps' | 'computer' }): Promise<TaskReceiptOpened | null> {
        const answer = await this.instantCall('post', `api/bots/${encodeURIComponent(botId)}/task-receipts`, { userId, action: 'open', taskKey: task.taskKey, title: task.title, category: task.category }, undefined, INSTANT_LIST_TIMEOUT_MS);
        if (answer.status !== 200 && answer.status !== 201) return null;
        const paid = answer.data.paidBy as { label?: unknown } | undefined;
        const generation = wholeGeneration(answer.data.generation);
        return { link: asText(answer.data.link), paidBy: asText(paid?.label), ...(generation === undefined ? {} : { generation }) };
    }

    /**
     * Says a task's receipt is alive (a run starts, a turn ends): Orbit moves its lease on (`action: 'renew'`). A renewal never revives an ended receipt. A
     * `generation` older than the receipt's changes nothing and the answer names the one it is on now. Null when Orbit cannot say: a lease that lapses is
     * settled by Orbit's own sweep, so nothing waits on this. Never throws.
     */
    async renewTaskReceipt(botId: string, userId: string, task: { taskKey: string; generation?: number }): Promise<TaskReceiptRenewed | null> {
        const answer = await this.instantCall('post', `api/bots/${encodeURIComponent(botId)}/task-receipts`, { userId, action: 'renew', taskKey: task.taskKey, ...(task.generation === undefined ? {} : { generation: task.generation }) }, undefined, INSTANT_LIST_TIMEOUT_MS);
        if (answer.status !== 200) return null;
        return { generation: wholeGeneration(answer.data.generation), stale: answer.data.stale === true };
    }

    /**
     * Ends a task's receipt: done, refunded (a failure on our side took nothing) or checking (no answer came back). What it used is never sent: Orbit reads
     * it from its books by the task's key, and settles a receipt left in checking by itself. Safe to say twice. Never throws. True when there is nothing
     * more to ask: Orbit took it, or said it never will (a receipt that is not this person's or does not exist, a guest without Activity, a request it
     * refuses: asking again will not change that). False when Orbit gave no answer (down, a server error, a timeout) or said to slow down (429), so it is worth asking again.
     */
    async closeTaskReceipt(botId: string, userId: string, task: { taskKey: string; state: TaskReceiptState; generation?: number }): Promise<boolean | TaskReceiptStale | TaskReceiptWaiting> {
        const answer = await this.instantCall(
            'post',
            `api/bots/${encodeURIComponent(botId)}/task-receipts`,
            { userId, action: 'close', taskKey: task.taskKey, state: task.state, ...(task.generation === undefined ? {} : { generation: task.generation }) },
            undefined,
            INSTANT_LIST_TIMEOUT_MS
        );
        // "Too many asks" (429) passes, so it is asked again; any other refusal of the request itself will not change
        if (answer.status === 'none') return answer.rejected === true && answer.http !== 429;
        // A close from an older generation changed nothing: the caller says which one the receipt is on now, and decides whether it is still the closer
        if (answer.status === 200 && answer.data.stale === true) return { stale: true, generation: wholeGeneration(answer.data.generation) };
        // A done or a refunded that Orbit answers with "checking": the task is not over (its job is still running), so the receipt waits for it. It is
        // not ended, and not a failure: the close goes again later. When the word sent was "checking" itself, "checking" is the answer it asked for
        if (answer.status === 200 && task.state !== 'checking' && answer.data.state === 'checking') return { waiting: true };
        return answer.status === 200 || answer.status === 404;
    }

    /**
     * Where the start of THIS key stands, asked of Orbit by the key alone (the same read a slow start is followed by): what is true of the job it made (`starting`: it is live, `done`,
     * `ended`), `unknown` when Orbit cannot say (the read failed, an Orbit without it, a start with that key still going on), and `none` when Orbit answers that no job has that key
     * YET (a POST it still processes can commit after this read, so the same key may still be sent: Orbit makes one job of one key). Never throws.
     */
    async lookUpComputerStart(viaBotId: string, userId: string, find: { isGuest?: boolean; startKey: string }): Promise<{ ok: false; reason: string } | 'none'> {
        const made = await this.computerJobStarted(viaBotId, userId, find);
        if (made === 'none') return 'none';
        if (made === 'unknown') return { ok: false, reason: 'unknown' };
        return computerJobTold(made.status);
    }

    /**
     * Says to Orbit that this game has seen the job of the start with this key (the answer named it, a look-up found it, or Orbit said `earlier` of it): it stops being unconfirmed, so
     * it no longer stands in the way of the person's next start. Best effort and never throws: an ack that is lost only means the next start meets `earlier` once more. An Orbit
     * that does not know it (400) or cannot look the person up (503) changes nothing. True when Orbit said it took the ack.
     */
    async ackComputerStart(viaBotId: string, userId: string, ack: { isGuest?: boolean; attempt: string }): Promise<boolean> {
        try {
            const response = await this.brickCall<{ ok?: unknown }>(
                'post',
                `api/bots/${encodeURIComponent(viaBotId)}/computer-jobs`,
                { action: 'start-ack', userId, ...(typeof ack.isGuest === 'boolean' ? { isGuest: ack.isGuest } : {}), attempt: ack.attempt },
                undefined,
                ACK_TIMEOUT_MS
            );
            return response.data?.ok === true;
        } catch (error) {
            console.warn('[AdminApiService] Could not confirm a computer start to Orbit:', error instanceof Error ? error.message : error);
            return false;
        }
    }

    /**
     * Retires a start key that Orbit never saw (CodeRabbit on 24dea75c, item 4): the person asked for something ELSE while that key was still open, so the old request may never be
     * sent again behind their back. Orbit marks the key (a tombstone, under the person's lock) so that a start with it is answered `retired`, never made. Same door as `start-ack`:
     * `{ action: 'start-retire', userId, isGuest?, attempt }`. `{ retired: true }`: the key is dead. `{ retired: false }`: that start DID happen (Orbit has a job or an attempt for it), so it is
     * looked up as before. `undefined`: Orbit cannot say (an Orbit without it, the call failed): nothing is assumed. Never throws.
     */
    async retireComputerStart(viaBotId: string, userId: string, retire: { isGuest?: boolean; attempt: string }): Promise<{ retired: boolean } | undefined> {
        try {
            const response = await this.brickCall<{ ok?: unknown; retired?: unknown }>(
                'post',
                `api/bots/${encodeURIComponent(viaBotId)}/computer-jobs`,
                { action: 'start-retire', userId, ...(typeof retire.isGuest === 'boolean' ? { isGuest: retire.isGuest } : {}), attempt: retire.attempt },
                undefined,
                ACK_TIMEOUT_MS
            );
            if (response.data?.ok !== true || typeof response.data.retired !== 'boolean') return undefined;
            return { retired: response.data.retired };
        } catch (error) {
            console.warn('[AdminApiService] Could not retire a computer start at Orbit:', error instanceof Error ? error.message : error);
            return undefined;
        }
    }

    /**
     * Starts a job on the Brick's computer for its owner (#2000). Throws when Orbit cannot be reached. Every start carries a key of its own (`startKey`, one random id
     * per start), which Orbit keeps with the job it makes. A start whose answer did not come back whole (it took longer than we wait, a gateway cut it, the connection
     * was reset or broken, or a server or proxy answered 5xx: see `mayHaveStarted`) is not a failure of the computer when Orbit says that the job of THIS key was made.
     * Only an answer Orbit itself gave to say no (a 4xx) or an error raised before anything was sent is thrown at once, with no look-up. When the job of the key is running, waiting or queued the machine is being made, and the answer is `starting`. Another job of the person's, even one of the
     * same title in the same chat that ran just before, proves nothing about this start and is never read for it. When the job of the key has failed or stopped the answer is
     * `ended` (it was made and is over: not a failure to reach the computer). When Orbit CANNOT say (an Orbit without the read, a damaged answer, the read failing, a
     * start with that key still going on) or finds no job of the key YET (`started: null`: the POST may still be processed and commit after this one read) the answer is
     * `unknown`: the slow start may well make a job, and telling the person it failed would have them ask again and pay for a second one.
     */
    async startComputerJob(
        viaBotId: string,
        userId: string,
        ask: { title: string; isGuest?: boolean; brief?: string; writes?: boolean; origin?: { kind: 'dm'; ref: string }; plan?: { app: string; steps?: number; appCannot?: string }; /** The one chat file the person said yes to copy onto the computer for this job (its short id, `f12`): Orbit checks it against its own record. */ files?: Array<{ ref: string }>; startKey?: string; /** "Try again" (piece 8): the ended job to carry on. */ continuesJobId?: string }
    ): Promise<{ ok: true; job: { id: string; status: string; queuedFor: string | null }; restoredFrom: string | null; continued?: true } | ({ ok: false; reason: string; queued?: true; app?: string; earlier?: EarlierStart; cannotContinue?: CannotContinue })> {
        // The key of this start. A caller that asks for the same thing again (a reply written again, a tool call retried) sends the key of the first ask, so Orbit answers with
        // the job that ask made and never makes a second; a deliberate second job is a new ask and has a key of its own
        const startKey = typeof ask.startKey === 'string' && START_KEY_SHAPE.test(ask.startKey) ? ask.startKey : `t${Date.now().toString(36)}-${randomUUID().replace(/-/g, '')}`;
        // Asks Orbit which job THIS start made (by its key), and says what is true of it: the same for a start whose answer was lost and for one whose answer came but
        // did not say what happened
        const lookUp = async (): Promise<ComputerJobToldResult> => {
            const made = await this.lookUpComputerStart(viaBotId, userId, { ...(typeof ask.isGuest === 'boolean' ? { isGuest: ask.isGuest } : {}), startKey });
            // No job found by this one read is no proof that none will be made: a POST that Orbit still processes can commit after it
            return made === 'none' ? { ok: false, reason: 'unknown' } : made;
        };
        // What is true of a job that was made, by its state (the same reading for every way an answer about it comes): live is `starting` (it exists; nothing is
        // said of the machine), one that finished is `done`, one that failed or was stopped is `ended`: it WAS made and is over, which is no connection failure of
        // the start (nothing was unreachable); a state this server does not know says nothing
        const told = (status: string): ComputerJobToldResult => computerJobTold(status);
        let answer: Awaited<ReturnType<AdminApiService['sendComputerJob']>>;
        try {
            answer = await this.sendComputerJob(viaBotId, userId, ask, startKey);
        } catch (error) {
            if (isSlowAnswer(error) || mayHaveStarted(error)) return lookUp();
            throw error;
        }
        // An answer that says it worked (`ok: true`) but not what was made, or that says neither one thing nor the other: the job may well have been made, so it is
        // asked for by its key like a lost answer, and when that cannot confirm it nothing is said of it (never a second job, never "failed")
        if (answer === 'unclear') return lookUp();
        // Nothing was made for this start: the person has an earlier job that this game never confirmed it saw (Orbit names it and its key), told by its state like any job that was made
        const earlierJob = answer.ok === false && answer.reason === 'earlier' ? answer.earlier : undefined;
        // An older start still going with no job yet: nothing is said of a job (there is none), only that the start of the earlier ask is still being set up
        if (earlierJob && earlierJob.status === null) return { ok: false, reason: 'setting_up', earlier: earlierJob };
        if (earlierJob && earlierJob.status !== null) return { ...told(earlierJob.status), earlier: earlierJob };
        // A job that Orbit answers with is told by its state, whichever way the answer came (a start that repeated a key is answered with the job that key made,
        // which may be over): one that is still going on (queued, waiting, running) is the whole success; one that finished, or failed or was stopped, or is in a
        // state this server does not know is told the way the look-up tells it, never as a job that "is running"
        if (answer.ok && readComputerJobState(answer.job.status) !== 'live') return told(answer.job.status);
        return answer;
    }

    private async sendComputerJob(
        viaBotId: string,
        userId: string,
        ask: { title: string; isGuest?: boolean; brief?: string; writes?: boolean; origin?: { kind: 'dm'; ref: string }; plan?: { app: string; steps?: number; appCannot?: string }; files?: Array<{ ref: string }>; continuesJobId?: string },
        startKey: string
    ): Promise<{ ok: true; job: { id: string; status: string; queuedFor: string | null }; restoredFrom: string | null; continued?: true } | { ok: false; reason: string; app?: string; earlier?: EarlierStart; cannotContinue?: CannotContinue } | 'unclear'> {
        const response = await this.brickCall<{ ok?: unknown; reason?: unknown; app?: unknown; job?: { id?: unknown; status?: unknown; queuedFor?: unknown; attempt?: unknown }; restoredFrom?: unknown; continued?: unknown }>(
            'post',
            `api/bots/${encodeURIComponent(viaBotId)}/computer-jobs`,
            {
                userId,
                ...(typeof ask.isGuest === 'boolean' ? { isGuest: ask.isGuest } : {}),
                title: ask.title,
                ...(ask.brief ? { brief: ask.brief } : {}),
                ...(ask.writes === undefined ? {} : { writes: ask.writes }),
                ...(ask.plan ? { plan: ask.plan } : {}),
                ...(ask.origin ? { origin: ask.origin } : {}),
                ...(ask.files && ask.files.length > 0 ? { files: ask.files } : {}),
            },
            undefined,
            COMPUTER_START_TIMEOUT_MS,
            // This start's own key, in a header (the body stays as it was): Orbit keeps it with the job, and a start that repeats it is answered with that job and never makes a second
            { [COMPUTER_START_ATTEMPT_HEADER]: startKey, [COMPUTER_START_ACKS_HEADER]: '1', ...(ask.continuesJobId && START_KEY_SHAPE.test(ask.continuesJobId) ? { [COMPUTER_CONTINUES_HEADER]: ask.continuesJobId } : {}) }
        );
        const data = response.data;
        const job = data?.job;
        // A job with no id is no job: a reply that says it worked without saying which job is asked for by its key like one that did not say
        if (data?.ok === true && job && typeof job.id === 'string' && job.id !== '' && typeof job.status === 'string') {
            return {
                ok: true,
                job: { id: job.id, status: job.status, queuedFor: typeof job.queuedFor === 'string' ? job.queuedFor : null },
                restoredFrom: typeof data.restoredFrom === 'string' ? data.restoredFrom : null,
                // Orbit carried it on in the old job's conversation ("try again"): said only when Orbit says so
                ...(data.continued === true ? { continued: true as const } : {}),
            };
        }
        // `earlier`: the person has a job of an earlier start on this Brick that this game never confirmed it saw, and nothing was made for THIS start. It names that job and its key; one
        // that does not (no key of the shape Orbit takes, no state) is read as an answer that said nothing, and the key of this start is looked up as for any answer that did not say
        if (isOrbitRefusal(data) && data.reason === 'earlier') {
            if (!job || typeof job.attempt !== 'string' || !START_KEY_SHAPE.test(job.attempt)) return 'unclear';
            // An older start that is still going and made no job yet: only its key is taken (id and status are null and are not read), and it is looked up by that key
            if (job.id === null && job.status === null && (job as { state?: unknown }).state === 'starting') return { ok: false, reason: 'earlier', earlier: { id: null, status: null, attempt: job.attempt } };
            return typeof job.id === 'string' && job.id !== '' && typeof job.status === 'string' ? { ok: false, reason: 'earlier', earlier: { id: job.id, status: job.status, attempt: job.attempt } } : 'unclear';
        }
        // Only Orbit's own refusal, in the shape it gives it (`ok: false` and a reason that is a word), is final here; an answer that is neither a whole success nor that is `'unclear'`
        if (isOrbitRefusal(data)) {
            // Orbit will not carry that job on (GPT's sixth answer, finding 6): it made NOTHING, and says why (and, for a job it cannot carry on, who or what ended it, or that it
            // finished). The game says that reason in Fable's approved words and starts nothing in its place
            if (data.reason === 'cannot_continue') return { ok: false, reason: 'cannot_continue', cannotContinue: cannotContinueOf(data) };
            return { ok: false, reason: data.reason, ...(typeof data.app === 'string' ? { app: data.app } : {}) };
        }
        return 'unclear';
    }

    /**
     * Brick's door to its owner's computer jobs (computers full plan, piece 2's route, piece 5 calls it): list them, or pause, carry on, move first (optionally pausing the
     * running one), cancel one, stop everything, or pass a message on. Orbit checks that `userId` owns the Brick and that the job is on it, exactly as for a start.
     * Never throws. `{ ok: true, view }` (the computer view, read fresh after the change); `{ ok: false, reason }` for Orbit's own refusal (`not_found`, `over`, `taken_over`,
     * `ending`, `not_paused`, `not_queued`, ...), with any status it comes with; `unknown` when the answer did not come back whole (a timeout, a 5xx, a dropped connection:
     * the change may have been made behind it, so it is never told as done or as failed, and nothing is sent again); `unreachable` when nothing went out or Orbit has no such door
     * yet (a bare 404 or 405).
     */
    async controlComputerJobs(viaBotId: string, userId: string, ask: ComputerControlAsk): Promise<ComputerControlAnswer> {
        // A stop always names the jobs the person confirmed (GPT's seventh note D2): a bare one would let Orbit end whatever is live when it lands, a job that began after the
        // question included. With none it is never sent: nothing is stopped, and the person is asked again over the jobs there are now
        if (ask.action === 'stop' && !(Array.isArray(ask.confirmedJobIds) && ask.confirmedJobIds.length > 0)) {
            console.warn('[AdminApiService] A stop with no confirmed jobs was not sent');
            return { ok: false, reason: 'no_confirmed_jobs' };
        }
        // Orbit's own "could not look the person up" (503 with `retry: true`) did nothing: asked again after one second, then after two, and then it could not be done
        for (let attempt = 0; ; attempt++) {
            const answer = await this.controlOnce(viaBotId, userId, ask);
            if (answer !== 'retry') return answer;
            if (attempt >= COMPUTER_STARTED_RETRY_MS.length) return { ok: false, reason: 'unreachable' };
            await new Promise((resolve) => setTimeout(resolve, COMPUTER_STARTED_RETRY_MS[attempt]));
        }
    }

    private async controlOnce(viaBotId: string, userId: string, ask: ComputerControlAsk): Promise<ComputerControlAnswer | 'retry'> {
        try {
            const response = await this.brickCall<unknown>(
                'post',
                `api/bots/${encodeURIComponent(viaBotId)}/computer-jobs/control`,
                {
                    personId: userId,
                    ...(typeof ask.isGuest === 'boolean' ? { isGuest: ask.isGuest } : {}),
                    action: ask.action,
                    ...(ask.jobId ? { jobId: ask.jobId } : {}),
                    ...(ask.action === 'stop' && Array.isArray(ask.confirmedJobIds) && ask.confirmedJobIds.length > 0 ? { confirmedJobIds: ask.confirmedJobIds } : {}),
                    ...(typeof ask.text === 'string' ? { text: ask.text } : {}),
                    ...(ask.pauseRunning ? { pauseRunning: true } : {}),
                    ...(ask.action === 'cancel' && ask.expected === 'not_started' ? { expected: 'not_started' } : {}),
                },
                undefined,
                undefined,
                // This control's own id, in a header (the body stays as it was): Orbit does it once per id, and a repeat is answered with what the first one did
                ask.commandId && START_KEY_SHAPE.test(ask.commandId) ? { [COMPUTER_COMMAND_HEADER]: ask.commandId } : undefined
            );
            return controlAnswerOf(response.data);
        } catch (error) {
            const response = (error as { response?: { status?: unknown; data?: unknown } } | null)?.response;
            const status = typeof response?.status === 'number' ? response.status : 0;
            if (status === 503 && isPlainObject(response?.data) && response.data.retry === true) return 'retry';
            // A 5xx (or a 408) in front of Orbit, whatever its body says, is not Orbit's decision: the request may have been committed behind it. It is never read as a refusal (that would tell the person nothing changed)
            if (status === 408 || status >= 500) {
                console.warn('[AdminApiService] A computer job control got no whole answer:', status);
                return { ok: false, reason: 'unknown' };
            }
            // Orbit's own no comes with its status (404 not_found, 409 for the others): read the same as a 200 that says no
            if (response && isOrbitRefusal(response.data)) return { ok: false, reason: response.data.reason };
            if (!response && !mayHaveStarted(error)) return { ok: false, reason: 'unreachable' };
            // An Orbit with no door yet (a bare 404 or 405, not its own refusal): nothing was done
            if (status === 404 || status === 405) return { ok: false, reason: 'unreachable' };
            if (isSlowAnswer(error) || mayHaveStarted(error)) {
                console.warn('[AdminApiService] A computer job control got no whole answer:', error instanceof Error ? error.message : error);
                return { ok: false, reason: 'unknown' };
            }
            console.warn('[AdminApiService] Could not control a computer job:', error instanceof Error ? error.message : error);
            return { ok: false, reason: 'unreachable' };
        }
    }

    /** Whether the steps an app has taken in one answer already cost what the job would on the computer, so the Brick should look again at the way. Throws when Orbit cannot be reached. */
    async reviewAppSteps(viaBotId: string, userId: string, app: string, steps: number): Promise<boolean> {
        const response = await this.brickCall<{ review?: unknown }>('post', `api/bots/${encodeURIComponent(viaBotId)}/computer-route-review`, { userId, app, steps });
        return response.data?.review === true;
    }

    /** The job as Orbit has it (#2000), with its control generation when Orbit gives one; null only when Orbit says it is not there (404). Any other failure throws, so the runner asks again rather than take a hiccup for a deleted job. */
    async getComputerJob(viaBotId: string, jobId: string): Promise<{ id: string; status: string; control: string; generation?: number; ownerEpoch?: number; finishPending?: { outcome: 'done' | 'failed'; cause?: 'ours' | 'agent'; why?: string; turns?: number[]; run?: string; generation?: number } | null; resumed?: boolean; askAgain?: boolean; restarts?: number; restartAsk?: { kind: 'details' | 'signin' | 'upload' | 'pay' | 'submit' | 'answer' | 'person'; what: string | null; where: string | null }; notes?: Array<{ seq: number; text: string }> } | null> {
        try {
            const response = await this.brickCall<{ job?: { id?: unknown; status?: unknown; control?: unknown; generation?: unknown; ownerEpoch?: unknown; finishPending?: unknown; resumed?: unknown; askAgain?: unknown; restarts?: unknown; restartAsk?: unknown; notes?: unknown } }>('get', `api/bots/${encodeURIComponent(viaBotId)}/computer-jobs/${encodeURIComponent(jobId)}`);
            const job = response.data?.job;
            if (job && typeof job.id === 'string' && typeof job.status === 'string') {
                // The control generation, when Orbit gives one (an Orbit that does not is not asked to fence)
                const generation = typeof job.generation === 'number' && Number.isInteger(job.generation) && job.generation >= 0 ? job.generation : undefined;
                const finishPending = finishPendingOf(job.finishPending);
                // The job's ownership epoch (0 = never claimed), when Orbit gives one: an Orbit that does not is not asked to fence, and no claim is made
                const ownerEpoch = typeof job.ownerEpoch === 'number' && Number.isInteger(job.ownerEpoch) && job.ownerEpoch >= 0 ? job.ownerEpoch : undefined;
                // What the person told the job that its agent has not had yet (computers plan piece 2), in order: only notes with a whole number and some words
                const notes = jobNotesOf(job.notes);
                return {
                    id: job.id,
                    status: job.status,
                    control: typeof job.control === 'string' ? job.control : 'brick',
                    ...(generation === undefined ? {} : { generation }),
                    ...(ownerEpoch === undefined ? {} : { ownerEpoch }),
                    ...(finishPending ? { finishPending } : {}),
                    // The job was paused before (piece 1): the agent carries on in the same conversation, told it was paused
                    ...(job.resumed === true ? { resumed: true } : {}),
                    // That pause took the screen back from the person (Orbit piece 3, held screen): on carrying on, the agent asks them for their step again
                    ...(job.askAgain === true ? { askAgain: true } : {}),
                    // The person had the computer restarted (post 0.5.0, 1B): how many times, and the ask that was open then, so Brick asks again with the same words once its page is ready
                    ...(typeof job.restarts === 'number' && Number.isInteger(job.restarts) && job.restarts > 0 ? { restarts: job.restarts } : {}),
                    ...(restartAskOf(job.restartAsk) ? { restartAsk: restartAskOf(job.restartAsk) as NonNullable<ReturnType<typeof restartAskOf>> } : {}),
                    ...(notes.length > 0 ? { notes } : {}),
                };
            }
            throw new Error('Orbit gave no job');
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) return null;
            throw error;
        }
    }

    /** What a running job tells Orbit (#2000): steps, renewing its room, handing over, finishing. Throws when Orbit says no. */
    async computerJobAction(viaBotId: string, jobId: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
        // Finishing waits for Orbit to read the job's files off its computer (it is limited by time there, up to a few minutes): the other calls answer at once
        const response = await this.brickCall<Record<string, unknown>>('post', `api/bots/${encodeURIComponent(viaBotId)}/computer-jobs/${encodeURIComponent(jobId)}`, body, undefined, body.action === 'finish' ? COMPUTER_FINISH_TIMEOUT_MS : BRICK_CALL_TIMEOUT_MS);
        return response.data ?? {};
    }

    /**
     * The model relay's durable record of how a job's model calls ended (the fault record Orbit judges a failed job's refund by): one row per job and
     * call, idempotent. True when Orbit took the rows. `'missing'` when it answered with its own "Job not found" (it has no such job, so there is nothing to keep
     * them for: the rows are dropped, but Orbit read none of them, so this is not Orbit taking evidence). False when it could not be reached, failed, or has no such route yet (a bare 404 or 405 from an older Orbit): the rows are kept and sent again,
     * so they are still there once Orbit is upgraded. `'rejected'` when Orbit answered with its own 400 ("Invalid request": one row it cannot read
     * rejects the whole batch, and the same rows are refused every time): the caller splits the batch to find the row. `{ rejected, unnamed }` when Orbit read the rows
     * on their own and refused some: `rejected` are the call ids it names (only ids that were sent), `unnamed` how many more it says it refused without saying which
     * (a count, entries with no call id, an id that was not sent): the caller never takes the rows it did not name as delivered, it splits them to find the refused ones.
     */
    async computerJobFaults(viaBotId: string, jobId: string, faults: Array<Record<string, unknown>>): Promise<boolean | 'rejected' | 'missing' | { rejected: string[]; unnamed?: number }> {
        try {
            const response = await this.brickCall<{ ok?: unknown; rejected?: unknown }>('post', `api/bots/${encodeURIComponent(viaBotId)}/computer-jobs/${encodeURIComponent(jobId)}/faults`, { faults });
            // Only Orbit's own positive answer (200 with `ok: true`) says it took the rows: a 200 from something on the way, or a body without it, does not
            if (!(response.status === 200 && response.data?.ok === true)) return false;
            // An Orbit that reads each row on its own keeps the readable rows and names the ones it could not read (`rejected: [{ callId, why }]`): exactly those are refused
            // alone. A `rejected` it does not name the rows of (a count, or entries without a call id: an older Orbit) is NOT taken as "delivered": the caller is told how many
            // rows are unaccounted for, keeps the rows it cannot vouch for, finds the refused ones by splitting, and tells the operators. Nothing is dropped in silence.
            const { named, unnamed } = rejectedRowsOf(response.data, faults);
            if (unnamed > 0) return { rejected: named, unnamed };
            return named.length > 0 ? { rejected: named } : true;
        } catch (error) {
            // Only Orbit's own answer for an unknown job is final; a missing route answers 404 or 405 with something else
            if (axios.isAxiosError(error) && error.response?.status === 404 && (error.response.data as { error?: unknown } | undefined)?.error === 'Job not found') return 'missing';
            // Likewise only Orbit's own words for a refused body: a bare 400 (a proxy, a gateway) says nothing of the rows and is tried again
            if (axios.isAxiosError(error) && error.response?.status === 400 && (error.response.data as { error?: unknown } | undefined)?.error === 'Invalid request') {
                // Orbit that names the rows it could not read says so here too (nothing could be kept): when it names EVERY row of the batch there is nothing to split for
                const { named } = rejectedRowsOf(error.response.data, faults);
                const sent = new Set(faults.map((fault) => fault.callId));
                return named.length > 0 && named.length === sent.size ? { rejected: named } : 'rejected';
            }
            return false;
        }
    }

    /**
     * The three calls the model relay makes of Orbit about a computer's model call (identify the key, take room, settle). The relay
     * says what to do with each answer, so a status Orbit gives is passed on (a refused key is a 200 with ok: false). Throws when
     * Orbit cannot be reached or fails.
     */
    async computerRelayCall(step: 'identify' | 'authorize' | 'settle', body: Record<string, unknown>): Promise<{ status: number; data: Record<string, unknown> }> {
        const response = await this.brickCall<Record<string, unknown>>('post', `api/computer/llm/${step}`, body).catch((error: unknown) => {
            // A 404 from settle means "no such call" (nothing was written): an answer, not a failure
            if (axios.isAxiosError(error) && error.response && error.response.status < 500) return error.response as AxiosResponse<Record<string, unknown>>;
            throw error;
        });
        return { status: response.status, data: response.data ?? {} };
    }

    /** The screen gateway's calls to Orbit (open a socket with a ticket, check an open one, take the keyboard on an open one, say an input socket is closed): the status is passed on, never thrown for a 4xx. */
    async computerScreenCall(step: 'open' | 'check' | 'switch' | 'release', body: Record<string, unknown>): Promise<{ status: number; data: Record<string, unknown> }> {
        const response = await this.brickCall<Record<string, unknown>>('post', `api/computer/screen/${step}`, body).catch((error: unknown) => {
            if (axios.isAxiosError(error) && error.response && error.response.status < 500) return error.response as AxiosResponse<Record<string, unknown>>;
            throw error;
        });
        return { status: response.status, data: response.data ?? {} };
    }

    /**
     * The jobs Brick is working on now, with the words for the agent (#2000). Orbit gives them a page at a time and every page is read, so no
     * running job stays out of sight when there are many. Throws when Orbit cannot be reached.
     */
    async computerRunningJobs(): Promise<Array<{ jobId: string; botId: string; title: string; brief: string | null; writes: boolean; hasTurn: boolean; continuesJobId?: string; files?: string[] }>> {
        const found: Array<{ jobId: string; botId: string; title: string; brief: string | null; writes: boolean; hasTurn: boolean; continuesJobId?: string; files?: string[] }> = [];
        const seen = new Set<string>();
        let cursor: string | null = null;
        for (let page = 0; page < RUNNING_PAGES_MAX; page++) {
            // eslint-disable-next-line no-await-in-loop
            const response: AxiosResponse<{ jobs?: unknown; nextCursor?: unknown }> = await this.brickCall<{ jobs?: unknown; nextCursor?: unknown }>(
                'get',
                'api/computer/jobs/running',
                undefined,
                cursor ? { cursor } : undefined
            );
            const jobs: unknown[] = Array.isArray(response.data?.jobs) ? response.data.jobs : [];
            for (const entry of jobs) {
                const job = entry as Record<string, unknown>;
                if (typeof job?.jobId === 'string' && typeof job.botId === 'string' && typeof job.title === 'string' && !seen.has(job.jobId)) {
                    seen.add(job.jobId);
                    found.push({ jobId: job.jobId, botId: job.botId, title: job.title, brief: typeof job.brief === 'string' ? job.brief : null, writes: job.writes !== false, hasTurn: job.hasTurn === true, ...(typeof job.continuesJobId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(job.continuesJobId) ? { continuesJobId: job.continuesJobId } : {}), ...(Array.isArray(job.files) && job.files.some((name: unknown) => typeof name === 'string') ? { files: (job.files as unknown[]).filter((name): name is string => typeof name === 'string').slice(0, 4) } : {}) });
                }
            }
            const next: unknown = response.data?.nextCursor;
            // A cursor that does not move on ends the walk, so a broken answer never loops
            if (typeof next !== 'string' || next === '' || next === cursor) break;
            cursor = next;
        }
        return found;
    }

    /** One call to a computer's broker route in Orbit that answers with JSON (prepare, cancel): the status is passed on, never thrown for a 4xx or 5xx. */
    async computerBroker(jobId: string, step: 'prepare' | 'cancel' | 'bring', body: Record<string, unknown>, timeoutMs?: number): Promise<{ status: number; data: Record<string, unknown> }> {
        const response = await this.brickCall<Record<string, unknown>>('post', `api/computer/jobs/${encodeURIComponent(jobId)}/${step}`, body, undefined, timeoutMs).catch((error: unknown) => {
            if (axios.isAxiosError(error) && error.response) return error.response as AxiosResponse<Record<string, unknown>>;
            throw error;
        });
        return { status: response.status, data: response.data ?? {} };
    }

    /**
     * Opens a computer's turn in Orbit as a stream: `turn` sends the agent a message, `stream` reconnects to the turn it is on. A 200 is
     * the events; any other answer is its JSON ({ reason, responseId? }). Throws when Orbit cannot be reached.
     */
    async computerOpenTurn(
        jobId: string,
        step: 'turn' | 'stream',
        input: string | null,
        signal: AbortSignal,
        epoch?: number
    ): Promise<{ ok: true; body: ReadableStream<Uint8Array> } | { ok: false; status: number; reason: string; responseId?: string; superseded?: true }> {
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!this.isConfigured() || !botServiceToken) throw new Error('Orbit is not set up for Bricks');
        // The ownership epoch the runner holds the job under: in the body of a turn, in the query of a reconnect (a GET has no body)
        const address = resolveAdminApiEndpoint(this.adminApiUrl, `api/computer/jobs/${encodeURIComponent(jobId)}/${step}`);
        const answer = await fetch(step === 'stream' && epoch !== undefined ? `${address}${address.includes('?') ? '&' : '?'}epoch=${epoch}` : address, {
            method: step === 'turn' ? 'POST' : 'GET',
            headers: { Authorization: `Bearer ${botServiceToken}`, 'Cache-Control': 'no-store', ...(step === 'turn' ? { 'Content-Type': 'application/json' } : {}), Accept: 'text/event-stream' },
            ...(step === 'turn' ? { body: JSON.stringify({ input, ...(epoch === undefined ? {} : { epoch }) }) } : {}),
            signal,
        });
        if (answer.ok && answer.body) return { ok: true, body: answer.body };
        const data = (await answer.json().catch(() => ({}))) as { reason?: unknown; responseId?: unknown; run?: unknown };
        return { ok: false, status: answer.status, reason: typeof data.reason === 'string' ? data.reason : 'failed', ...(typeof data.responseId === 'string' ? { responseId: data.responseId } : {}), ...(data.reason === 'stale' && data.run === 'superseded' ? { superseded: true as const } : {}) };
    }

    /** Has Orbit stop jobs that stopped renewing and try the ones in line again (#2000). Never throws. */
    async sweepComputers(): Promise<void> {
        try {
            await this.brickCall('post', 'api/computer/sweep', {});
        } catch (error) {
            console.warn('[AdminApiService] Could not sweep computers:', error instanceof Error ? error.message : error);
        }
    }

    /**
     * Has Orbit finish what Instant Apps runs left open: unfinished runs are looked up and settled or released, give-backs and usage
     * records are mended, trusted prices are checked and page payments nobody watches are asked about. Never throws.
     */
    async sweepInstant(): Promise<void> {
        if (AdminApiService.instantSweepRunning) return;
        AdminApiService.instantSweepRunning = true;
        try {
            await this.brickCall('post', 'api/instant/sweep', {}, undefined, INSTANT_SWEEP_TIMEOUT_MS);
        } catch (error) {
            console.warn('[AdminApiService] Could not sweep Instant Apps:', error instanceof Error ? error.message : error);
        } finally {
            AdminApiService.instantSweepRunning = false;
        }
    }

    /** Has Orbit remove every deleted Brick whose days are over (#1996), and names them. Empty when Orbit cannot be asked. */
    async sweepBricks(): Promise<string[]> {
        try {
            const response = await this.brickCall<{ removed?: unknown }>('post', 'api/bricks/sweep', {});
            return Array.isArray(response.data?.removed) ? response.data.removed.filter((id: unknown): id is string => typeof id === 'string') : [];
        } catch (error) {
            console.warn('[AdminApiService] Could not sweep deleted Bricks:', error instanceof Error ? error.message : error);
            return [];
        }
    }

    /**
     * How one bot talks to its AI, asked by bot id (#374). Needed for bots on Universe AI or on a person's own key:
     * Orbit decides, per bot, whether that key may run it now, and answers with the key, with Universe AI's provider,
     * or (when the owner chose "Stop replying" for a key that is down) with a resting line and no provider at all.
     * Returns null when Orbit does not know the bot or has no such route yet.
     */
    async getBotAiCredentials(botId: string, forOthers?: { asker: string; roomUrl?: string }): Promise<BotAiCredentialsAnswer | null> {
        if (!this.isConfigured()) {
            return null;
        }

        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) {
            throw new Error('BOT_SERVICE_TOKEN environment variable is not set');
        }

        try {
            const response: AxiosResponse = await axios.get(
                `${this.adminApiUrl}/api/bots/${encodeURIComponent(botId)}/ai-credentials`,
                {
                    headers: { Authorization: `Bearer ${botServiceToken}` },
                    timeout: 15000,
                    // A Brick that walks beside its owner (#2005) is asked about who is about to be answered, and where
                    ...(forOthers ? { params: { asker: forOthers.asker, ...(forOthers.roomUrl ? { roomUrl: forOthers.roomUrl } : {}) } } : {}),
                }
            );
            return response.data;
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) {
                return null;
            }
            // A Brick that runs on its owner's own key, where the key is not lent to this universe (#2005): it is not
            // moved off its key, it just cannot answer this person here
            if (axios.isAxiosError(error) && error.response?.status === 403 && error.response.data?.code === 'key_not_lent') {
                return { source: 'resting', keyOwnerId: '', restingLine: KEY_NOT_LENT_LINE } as BotAiCredentialsAnswer;
            }
            console.error('[AdminApiService] Error getting bot AI credentials:', error);
            captureException(error as Error);
            throw error;
        }
    }

    /**
     * Tells Orbit how a reply through a person's own key went (#374), so it can mark the key Down after two failed
     * replies in a row or a rejected key. `status` is the HTTP status the provider answered with, when it did: Orbit decides
     * which statuses count against the key (a 400 or a 429 says nothing about the key). Fire-and-forget: a report never
     * slows or breaks a reply. `providerId`, `model` and `assignment` say which key, model and choice of the Brick the reply went out
     * on (Orbit #1102): a report for a choice the Brick has since left is dropped there, so it never counts against the new one.
     */
    async reportAiHealth(botId: string, outcome: AiHealthReport): Promise<void> {
        if (!this.isConfigured()) return;
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) return;
        try {
            await axios.post(
                `${this.adminApiUrl}/api/bots/${encodeURIComponent(botId)}/ai-health`,
                outcome,
                { headers: { Authorization: `Bearer ${botServiceToken}` }, timeout: 10000 }
            );
        } catch (error) {
            const msg = (axios.isAxiosError(error) && error.response?.data?.message) || (error as Error)?.message || 'Unknown error';
            console.error(`[AdminApiService] Error reporting AI health: ${msg}`);
        }
    }

    // ---- Voice (Orbit #740, game #1746) ----------------------------------------------------------------------
    // These throw when Orbit cannot be asked, and the voice code answers in text then. An error here never carries the
    // key: a credentials answer holds only the encrypted key, and nothing from the request or the answer is put in a message.

    private voiceHeaders(): { Authorization: string } {
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!this.isConfigured() || !botServiceToken) throw new Error('Orbit is not set up for voice');
        // Plain http only on a network that is private (the names and ranges listed at canSendSessionTo), in production too
        if (!canSendSessionTo(new URL(this.adminApiUrl.toString()), 'development')) throw new Error('Orbit is not set up for voice: use https for a public address');
        return { Authorization: `Bearer ${botServiceToken}` };
    }

    /**
     * Uses the one-time ticket of a turn spoken on a linked device (POST /api/devices/turns/redeem): whose turn it is, for which
     * Brick. Null when the ticket is no good; throws when Orbit can't be asked.
     */
    async redeemDeviceTurn(ticket: string, timeoutMs: number): Promise<RedeemedTurn | null> {
        try {
            const response: AxiosResponse<RedeemedTurn> = await axios.post(
                resolveAdminApiEndpoint(this.adminApiUrl, 'api/devices/turns/redeem'),
                { ticket },
                { headers: this.voiceHeaders(), timeout: timeoutMs }
            );
            return response.data;
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) return null;
            // The ticket is in the request: only the status is passed on
            throw new Error(`Orbit could not take a device turn (${(axios.isAxiosError(error) && error.response?.status) || 'no answer'})`);
        }
    }

    /** Whether a device turn may still be worked on (POST /api/devices/turns/live). Null when Orbit can't be asked. */
    async deviceTurnLive(turnId: string, timeoutMs: number): Promise<boolean | null> {
        try {
            const response = await axios.post(resolveAdminApiEndpoint(this.adminApiUrl, 'api/devices/turns/live'), { turnId }, { headers: this.voiceHeaders(), timeout: timeoutMs });
            // Anything but Orbit's own yes or no (a proxy's page, say) is no answer, and it is asked again
            const live = (response.data as { live?: unknown } | null)?.live;
            return typeof live === 'boolean' ? live : null;
        } catch {
            return null;
        }
    }

    /**
     * The one time a device turn's answer may be made into sound: the claim's name, or null when it may not be made. An answer
     * that never came, or says neither yes nor no, is asked once more under the same name; still none, the claim is taken back, so that Orbit counts nothing
     * for sound that is not made. The take-back is not waited for: the caption is waiting on this.
     */
    async claimDeviceSpeech(turnId: string, seconds: number, payer: 'universe-ai' | 'owner', timeoutMs: number): Promise<string | null> {
        const claim = randomUUID();
        let unanswered = false;
        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                const response = await axios.post(resolveAdminApiEndpoint(this.adminApiUrl, 'api/devices/turns/speak'), { turnId, claim, seconds, payer }, { headers: this.voiceHeaders(), timeout: timeoutMs });
                const speak = (response.data as { speak?: unknown } | null)?.speak;
                if (speak === true) return claim;
                if (speak === false) break;
                // Neither yes nor no (a proxy's page, an empty object): Orbit may hold the claim, as when nothing came back
                unanswered = true;
            } catch {
                unanswered = true;
            }
        }
        if (unanswered) void this.recordDeviceSpeech(turnId, claim, 0, payer, timeoutMs).catch(() => console.warn('[AdminApiService] could not take a speech claim back yet'));
        return null;
    }

    /** When a count Orbit did not take is sent again, all before Orbit counts an open claim itself. */
    deviceSpeechLaterMs: number[] = [30_000, 2 * 60_000, 5 * 60_000];

    /**
     * What a device turn's sound took, into Orbit's books. Safe to send again: Orbit counts a turn once. Only Orbit's own yes
     * ends the tries: three now, then a few later. A claim it is never told about it counts itself, as the longest the sound
     * may have been.
     */
    async recordDeviceSpeech(turnId: string, claim: string, seconds: number, payer: 'universe-ai' | 'owner', timeoutMs: number): Promise<void> {
        const body = { turnId, claim, seconds, payer };
        for (let attempt = 1; ; attempt++) {
            try {
                await this.sendDeviceSpeech(body, timeoutMs);
                return;
            } catch (error) {
                if (attempt < 3) continue;
                this.sendDeviceSpeechLater(body, timeoutMs, 0);
                throw new Error(`Orbit did not take a spoken answer's count (${(axios.isAxiosError(error) && error.response?.status) || 'no answer'})`);
            }
        }
    }

    private async sendDeviceSpeech(body: Record<string, unknown>, timeoutMs: number): Promise<void> {
        const response = await axios.post(resolveAdminApiEndpoint(this.adminApiUrl, 'api/devices/turns/spoken'), body, { headers: this.voiceHeaders(), timeout: timeoutMs });
        if ((response.data as { recorded?: unknown } | null)?.recorded !== true) throw new Error('not recorded');
    }

    private sendDeviceSpeechLater(body: Record<string, unknown>, timeoutMs: number, step: number): void {
        const wait = this.deviceSpeechLaterMs[step];
        if (wait === undefined) return;
        setTimeout(() => {
            this.sendDeviceSpeech(body, timeoutMs).catch(() => this.sendDeviceSpeechLater(body, timeoutMs, step + 1));
        }, wait).unref?.();
    }

    /** What a voice bot speaks with now. Null when Orbit does not know the bot. */
    async getVoiceActive(botId: string, timeoutMs: number): Promise<VoiceActiveAnswer | null> {
        try {
            const response: AxiosResponse<VoiceActiveAnswer> = await axios.get(resolveAdminApiEndpoint(this.adminApiUrl, `api/bots/${encodeURIComponent(botId)}/voice/active`), {
                headers: { ...this.voiceHeaders(), 'Cache-Control': 'no-store' },
                timeout: timeoutMs,
            });
            return response.data;
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) return null;
            throw error;
        }
    }

    /** One voice provider for one bot, the key still encrypted. Null when the bot may not use it (404, or 400). */
    async getVoiceCredentials(providerId: string, botId: string, timeoutMs: number, options: { hello?: boolean } = {}): Promise<VoiceCredentialsAnswer | null> {
        try {
            const response: AxiosResponse<VoiceCredentialsAnswer> = await axios.get(
                resolveAdminApiEndpoint(this.adminApiUrl, `api/voice/providers/${encodeURIComponent(providerId)}/credentials`),
                { headers: { ...this.voiceHeaders(), 'Cache-Control': 'no-store' }, params: { botId, ...(options.hello ? { hello: 1 } : {}) }, timeout: timeoutMs }
            );
            return response.data;
        } catch (error) {
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            if (status === 404 || status === 400) return null;
            throw error;
        }
    }

    /** The server's voice limits (GET /api/voice/limits). */
    async getVoiceLimits(timeoutMs: number): Promise<Partial<VoiceLimits> | null> {
        const response: AxiosResponse<{ limits?: Partial<VoiceLimits> }> = await axios.get(resolveAdminApiEndpoint(this.adminApiUrl, 'api/voice/limits'), {
            headers: { ...this.voiceHeaders(), 'Cache-Control': 'no-store' },
            timeout: timeoutMs,
        });
        return response.data?.limits ?? null;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Voice notes for every bot (Orbit /api/voice-notes/*): see voice/VoiceNoteOrbit.ts
    // -----------------------------------------------------------------------------------------------------------------

    /** Which parts of voice notes Orbit has. Null only for an Orbit from before (404); anything else that fails throws. */
    async voiceNoteCapabilities(timeoutMs: number): Promise<VoiceNoteCapabilities | null> {
        try {
            const response: AxiosResponse<{ voiceNotes?: VoiceNoteCapabilities }> = await axios.get(resolveAdminApiEndpoint(this.adminApiUrl, 'api/voice-notes/capabilities'), {
                headers: { ...this.voiceHeaders(), 'Cache-Control': 'no-store' },
                timeout: timeoutMs,
            });
            return response.data?.voiceNotes ?? null;
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) return null;
            throw error;
        }
    }

    /** What a bot hears voice notes with now, whatever its Voice switch says. Null when Orbit does not know the bot. */
    async noteHearing(botId: string, adapters: string[], timeoutMs: number): Promise<NoteHearingAnswer | null> {
        try {
            const response: AxiosResponse<NoteHearingAnswer> = await axios.get(resolveAdminApiEndpoint(this.adminApiUrl, `api/bots/${encodeURIComponent(botId)}/voice/hearing`), {
                headers: { ...this.voiceHeaders(), 'Cache-Control': 'no-store' },
                params: { adapters: adapters.join(',') },
                timeout: timeoutMs,
            });
            return response.data;
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) return null;
            throw error;
        }
    }

    /** What the Brick for guests hears a guest's voice notes with: Universe AI only. */
    async guestBrickHearing(adapters: string[], timeoutMs: number): Promise<NoteHearingAnswer> {
        const response: AxiosResponse<NoteHearingAnswer> = await axios.get(resolveAdminApiEndpoint(this.adminApiUrl, 'api/guest-brick/hearing'), {
            headers: { ...this.voiceHeaders(), 'Cache-Control': 'no-store' },
            params: { adapters: adapters.join(',') },
            timeout: timeoutMs,
        });
        return response.data;
    }

    /** Reserves one voice note before anything is paid. */
    async reserveVoiceNote(input: ReserveInput, timeoutMs: number): Promise<Reservation> {
        const response: AxiosResponse<Reservation> = await axios.post(resolveAdminApiEndpoint(this.adminApiUrl, 'api/voice-notes/turns'), input, { headers: this.voiceHeaders(), timeout: timeoutMs });
        return response.data;
    }

    /** Asks to run a stage of a voice note turn. */
    async leaseVoiceNote(turnId: string, input: { stage: 'hearing' | 'answer'; adapters?: string[] }, timeoutMs: number): Promise<Lease> {
        const response: AxiosResponse<Lease> = await axios.post(resolveAdminApiEndpoint(this.adminApiUrl, `api/voice-notes/turns/${encodeURIComponent(turnId)}/lease`), input, {
            headers: this.voiceHeaders(),
            timeout: timeoutMs,
        });
        return response.data;
    }

    /** Says what happened in the stage this server holds. Throws on a refusal (409: another server has it now). */
    async recordVoiceNote(turnId: string, event: TurnEvent, timeoutMs: number): Promise<void> {
        await axios.patch(resolveAdminApiEndpoint(this.adminApiUrl, `api/voice-notes/turns/${encodeURIComponent(turnId)}`), event, { headers: this.voiceHeaders(), timeout: timeoutMs });
    }

    /** Something a listening provider still holds after a note, to delete until it is gone. */
    async addVoiceNoteCleanup(job: { providerId: string; region?: string | null; kind: 'file' | 'transcription'; objectId: string }, timeoutMs: number): Promise<void> {
        await axios.post(resolveAdminApiEndpoint(this.adminApiUrl, 'api/voice-notes/cleanups'), job, { headers: this.voiceHeaders(), timeout: timeoutMs });
    }

    /** The cleanups that are due, each held for this server for a moment. */
    async claimVoiceNoteCleanups(limit: number, timeoutMs: number): Promise<CleanupJob[]> {
        const response: AxiosResponse<{ jobs?: CleanupJob[] }> = await axios.post(resolveAdminApiEndpoint(this.adminApiUrl, 'api/voice-notes/cleanups/claim'), { limit }, {
            headers: this.voiceHeaders(),
            timeout: timeoutMs,
        });
        return response.data?.jobs ?? [];
    }

    /** What the provider answered a delete with. Throws on a refusal (409: this server's hold ran out and another has the job). */
    async settleVoiceNoteCleanup(id: string, outcome: CleanupOutcome, timeoutMs: number): Promise<void> {
        await axios.patch(resolveAdminApiEndpoint(this.adminApiUrl, `api/voice-notes/cleanups/${encodeURIComponent(id)}`), outcome, { headers: this.voiceHeaders(), timeout: timeoutMs });
    }

    /** How a call to a voice provider went. A provider of the server's own has no health to keep: Orbit answers 404, which is fine. */
    async reportVoiceHealth(providerId: string, report: VoiceHealthReport, timeoutMs: number): Promise<void> {
        try {
            await axios.post(resolveAdminApiEndpoint(this.adminApiUrl, `api/voice/providers/${encodeURIComponent(providerId)}/health`), report, {
                headers: this.voiceHeaders(),
                timeout: timeoutMs,
            });
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) return;
            throw error;
        }
    }

    /**
     * May this person get one more reply from this bot now (#1159)? Orbit counts their Universe AI replies (30 every 5
     * hours signed in, 10 for a guest, 200 shared by a bot's guests) and the bot's own limit per person. `source` is
     * what the reply would run on, from the bot's AI credentials. Never stops a reply because Orbit can't be asked:
     * anything but a clear "no" (not configured, an Orbit from before, a timeout, an error) lets the reply through.
     */
    async checkReplyAllowance(
        botId: string,
        input: { userId: string; isGuest?: boolean; source: 'universe-ai' | 'provider' | 'own-key'; greeting?: boolean }
    ): Promise<ReplyAllowance> {
        if (!this.isConfigured()) return { allowed: true };
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) return { allowed: true };
        try {
            const response = await axios.post(
                `${this.adminApiUrl}/api/bots/${encodeURIComponent(botId)}/reply-allowance`,
                input,
                { headers: { Authorization: `Bearer ${botServiceToken}` }, timeout: 5000 }
            );
            const body = response.data as Partial<{ allowed: boolean; limit: string; resetsAt: string; who: string; noTime: boolean }>;
            if (body?.allowed !== false) return { allowed: true };
            const limit = REPLY_LIMIT_KINDS.find((kind) => kind === body.limit);
            const who = REPLY_ASKERS.find((asker) => asker === body.who);
            if (!limit || !who || typeof body.resetsAt !== 'string' || Number.isNaN(Date.parse(body.resetsAt))) return { allowed: true };
            const noTime = body.noTime === true && limit === 'universe-ai' && who !== 'guest' && input.isGuest !== true;
            return { allowed: false, limit, resetsAt: body.resetsAt, who, ...(noTime ? { noTime: true as const } : {}) };
        } catch (error) {
            const msg = (axios.isAxiosError(error) && error.response?.status) || (error as Error)?.message || 'Unknown error';
            console.warn(`[AdminApiService] Reply limit check failed, letting the reply through: ${msg}`);
            return { allowed: true };
        }
    }

    /**
     * May this reply be spoken (game #1669, Orbit voice-allowance)? Counts it against the person's Universe AI window when it
     * is, under the reply's turn, so asking again never counts it twice. Null when Orbit can't be asked or doesn't know the
     * question: the caller keeps the reply in text, so nothing is spoken on Universe AI's account without an answer.
     */
    async checkVoiceAllowance(
        botId: string,
        input: { userId: string; isGuest: boolean; turnId: string }
    ): Promise<{ allowed: true; left?: number; resetsAt?: string } | { allowed: false; resetsAt: string } | null> {
        if (!this.isConfigured()) return null;
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) return null;
        try {
            const response = await axios.post(
                `${this.adminApiUrl}/api/bots/${encodeURIComponent(botId)}/voice-allowance`,
                input,
                { headers: { Authorization: `Bearer ${botServiceToken}` }, timeout: 5000 }
            );
            const body = response.data as Partial<{ allowed: boolean; resetsAt: string; left: number }>;
            if (body?.allowed === true) {
                // What is left comes with a yes from an Orbit that counts it; an Orbit from before sends only the yes
                const left = typeof body.left === 'number' && Number.isInteger(body.left) && body.left >= 0 ? body.left : undefined;
                const resetsAt = typeof body.resetsAt === 'string' && !Number.isNaN(Date.parse(body.resetsAt)) ? body.resetsAt : undefined;
                return left === undefined ? { allowed: true } : { allowed: true, left, resetsAt };
            }
            if (body?.allowed === false && typeof body.resetsAt === 'string' && !Number.isNaN(Date.parse(body.resetsAt))) return { allowed: false, resetsAt: body.resetsAt };
            return null;
        } catch (error) {
            const msg = (axios.isAxiosError(error) && error.response?.status) || (error as Error)?.message || 'Unknown error';
            console.warn(`[AdminApiService] Voice allowance check failed, the reply stays in text: ${msg}`);
            return null;
        }
    }

    /**
     * How many spoken replies a person has left (#1669, Orbit voice-allowance/left), counting nothing and starting no window.
     * `left` is null when Orbit can't name the person; `resetsAt` is null while no window is running. Null when Orbit can't be
     * asked or is from before this existed: the Voice menu then says nothing about what is left.
     */
    async voiceRepliesLeft(botId: string, input: { userId: string; isGuest: boolean }): Promise<{ left: number | null; resetsAt: string | null } | null> {
        if (!this.isConfigured()) return null;
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) return null;
        try {
            const response = await axios.post(
                `${this.adminApiUrl}/api/bots/${encodeURIComponent(botId)}/voice-allowance/left`,
                input,
                { headers: { Authorization: `Bearer ${botServiceToken}` }, timeout: 5000 }
            );
            const body = response.data as Partial<{ left: number | null; resetsAt: string | null }>;
            // Anything but an answer in this shape is an Orbit that doesn't know the question
            if (!body || typeof body !== 'object') return null;
            const left = typeof body?.left === 'number' && Number.isInteger(body.left) && body.left >= 0 ? body.left : null;
            const resetsAt = typeof body?.resetsAt === 'string' && !Number.isNaN(Date.parse(body.resetsAt)) ? body.resetsAt : null;
            return { left, resetsAt };
        } catch (error) {
            const msg = (axios.isAxiosError(error) && error.response?.status) || (error as Error)?.message || 'Unknown error';
            console.warn(`[AdminApiService] Asking what is left of the spoken replies failed: ${msg}`);
            return null;
        }
    }

    /**
     * Gives back a spoken reply that was counted and never heard (#1669). Safe to repeat: Orbit gives back at most once.
     * True: given back. False: nothing was counted under that turn. Null: it could not be done (Orbit down, or an Orbit
     * from before this existed); the caller carries on, the reply it belongs to is already settled.
     */
    async releaseVoiceReply(botId: string, input: { turnId: string }): Promise<boolean | null> {
        if (!this.isConfigured()) return null;
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) return null;
        try {
            const response = await axios.post(
                `${this.adminApiUrl}/api/bots/${encodeURIComponent(botId)}/voice-allowance/release`,
                input,
                { headers: { Authorization: `Bearer ${botServiceToken}` }, timeout: 5000 }
            );
            const released = (response.data as Partial<{ released: boolean }>)?.released;
            return typeof released === 'boolean' ? released : null;
        } catch (error) {
            const msg = (axios.isAxiosError(error) && error.response?.status) || (error as Error)?.message || 'Unknown error';
            console.warn(`[AdminApiService] Giving back a voice reply failed: ${msg}`);
            return null;
        }
    }

    /**
     * Adds seconds of group listening to a bot's day and says whether the day's minutes are used (game #1859, Orbit voice-listening).
     * With no seconds (0) it only asks. Null when Orbit can't be asked or is from before this existed: the caller keeps listening, so
     * a bot is never stopped over an answer that did not come.
     */
    async reportVoiceListening(
        botId: string,
        input: { seconds: number }
    ): Promise<{ spent: boolean; usedSeconds: number; limitSeconds: number; resetsAt: string } | null> {
        if (!this.isConfigured()) return null;
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) return null;
        try {
            const response = await axios.post(
                `${this.adminApiUrl}/api/bots/${encodeURIComponent(botId)}/voice-listening`,
                input,
                { headers: { Authorization: `Bearer ${botServiceToken}` }, timeout: 5000 }
            );
            const body = response.data as Partial<{ spent: boolean; usedSeconds: number; limitSeconds: number; resetsAt: string }>;
            // Anything but an answer in this shape is an Orbit that doesn't know the question
            if (
                !body ||
                typeof body.spent !== 'boolean' ||
                typeof body.usedSeconds !== 'number' ||
                typeof body.limitSeconds !== 'number' ||
                typeof body.resetsAt !== 'string' ||
                Number.isNaN(Date.parse(body.resetsAt))
            ) {
                return null;
            }
            return { spent: body.spent, usedSeconds: body.usedSeconds, limitSeconds: body.limitSeconds, resetsAt: body.resetsAt };
        } catch (error) {
            const msg = (axios.isAxiosError(error) && error.response?.status) || (error as Error)?.message || 'Unknown error';
            console.warn(`[AdminApiService] Reporting the daily listening failed: ${msg}`);
            return null;
        }
    }

    /**
     * Get available AI providers
     * Uses BOT_SERVICE_TOKEN (separate from ADMIN_API_TOKEN)
     */
    async getAvailableAIProviders(enabled?: boolean): Promise<Array<{
        providerId: string;
        name: string;
        type: string;
        enabled: boolean;
        model: string;
        supportsStreaming: boolean;
        supportsVision: boolean | null;
        visionModel: string | null;
        defaultVision: boolean;
    }>> {
        if (!this.isConfigured()) {
            return [];
        }

        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) {
            throw new Error('BOT_SERVICE_TOKEN environment variable is not set');
        }

        try {
            const params: Record<string, any> = {};
            if (enabled !== undefined) {
                params.enabled = enabled;
            }

            const response: AxiosResponse = await axios.get(
                `${this.adminApiUrl}/api/bots/ai-providers`,
                {
                    headers: {
                        Authorization: `Bearer ${botServiceToken}`,
                    },
                    params,
                }
            );

            return response.data;
        } catch (error) {
            console.error('[AdminApiService] Error getting available AI providers:', error);
            captureException(error as Error);
            return [];
        }
    }

    /**
     * Does this bot hide its conversations (Orbit "Hide bot conversations", #435)? The universe default and the
     * bot's own choice are resolved by Orbit; this only asks. A private bot sends nothing to PostHog or Sentry
     * spans; chats, memory, usage counts and everything else work as always.
     *
     * Orbit is asked at most every 30 seconds per bot. A bot Orbit does not know, or an Orbit without the setting
     * yet, is "not private", as every bot was before this setting existed. If Orbit cannot answer (down, timeout,
     * refused), the last answer is kept, and with none yet the bot counts as private until Orbit answers. Never throws. `fresh` skips the 30 second wait (the bot server's own check).
     *
     * Orbit's answer also carries the people a manager asked the bot to forget; those go to the forget handler.
     */
    async isBotPrivate(botId: string, options: { fresh?: boolean } = {}): Promise<boolean> {
        const cached = this.botPrivacyCache.get(botId);
        if (!options.fresh && cached && Date.now() - cached.cachedAt < this.BOT_PRIVACY_CACHE_TTL) {
            return cached.hidden;
        }
        if (!this.isConfigured()) {
            return cached?.hidden ?? false;
        }
        const inFlight = this.botPrivacyRequests.get(botId);
        if (inFlight) return inFlight;

        const request = this.fetchBotPrivacy(botId, cached?.hidden).finally(() => {
            this.botPrivacyRequests.delete(botId);
        });
        this.botPrivacyRequests.set(botId, request);
        return request;
    }

    /**
     * Ask Orbit about each running bot every 30 seconds. The answer keeps the privacy setting fresh and carries the
     * people a manager asked the bot to forget, so a Forget lands even while nobody is talking to the bot.
     */
    startPrivacySync(getBotIds: () => Iterable<string>, onGone?: (botId: string) => void): void {
        if (this.privacySyncTimer || !this.isConfigured()) {
            return;
        }
        this.privacySyncTimer = setInterval(() => {
            for (const botId of getBotIds()) {
                void this.isBotPrivate(botId, { fresh: true }).then(() => {
                    // Orbit has said "not found" several times running (the bot was deleted, not a hiccup): stop asking,
                    // and let the caller stop tracking it
                    if ((this.botPrivacyCache.get(botId)?.notFoundInARow ?? 0) >= this.BOT_GONE_AFTER) {
                        this.botPrivacyCache.delete(botId);
                        onGone?.(botId);
                    }
                });
            }
        }, this.BOT_PRIVACY_CACHE_TTL);
        // Never keep the process alive for this
        this.privacySyncTimer.unref?.();
    }

    stopPrivacySync(): void {
        if (this.privacySyncTimer) {
            clearInterval(this.privacySyncTimer);
            this.privacySyncTimer = null;
        }
    }

    /** Called with the people Orbit asks the bot server to forget. */
    setForgetHandler(handler: MemoryForgetHandler | null): void {
        this.forgetHandler = handler;
    }

    /** What the privacy check says of the Forgets heard, raised as its answers are applied. */
    setForgetsHeard(heard: ForgetsHeard): void {
        this.forgetsHeard = heard;
    }

    /** Called with the things a person forgot through Orbit (#2003). */
    setItemForgetHandler(handler: ItemForgetHandler | null): void {
        this.itemForgetHandler = handler;
    }

    private applyItemForgets(botId: string, forgetItems: unknown): void {
        const items = parseItemForgets(forgetItems);
        if (!this.itemForgetHandler || items.length === 0) return;
        try {
            this.itemForgetHandler(botId, items);
        } catch (error) {
            console.error('[AdminApiService] Could not drop forgotten things:', error);
        }
    }

    /** The drop, then how far the Forgets are heard, in one step: not where the drop failed, so Orbit tells it again. */
    private applyForgetNotice(botId: string, forget: unknown, heard?: unknown): void {
        const notice = parseForgetNotice(forget);
        if (notice) {
            if (!this.forgetHandler) return;
            try {
                this.forgetHandler(botId, notice);
            } catch (error) {
                console.error('[AdminApiService] Could not drop forgotten memories:', error);
                return;
            }
        }
        this.forgetsHeard?.raise(botId, heard);
    }

    private async fetchBotPrivacy(botId: string, lastKnown: boolean | undefined): Promise<boolean> {
        // BOT_SERVICE_TOKEN is preferred, the admin token is the fallback. Memory itself takes only BOT_SERVICE_TOKEN (#444).
        const token = process.env.BOT_SERVICE_TOKEN || this.adminApiToken;
        try {
            const heard = this.forgetsHeard?.asked(botId);
            const response: AxiosResponse = await axios.get(
                `${this.adminApiUrl}/api/bots/${encodeURIComponent(botId)}/privacy`,
                {
                    ...(heard ? { params: heard } : {}),
                    headers: { Authorization: `Bearer ${token}`, ...SAVED_IDS_HEADERS },
                    timeout: 5000,
                }
            );
            const hidden = response.data?.hidden === true;
            this.botPrivacyCache.set(botId, { hidden, cachedAt: Date.now() });
            this.applyForgetNotice(botId, response.data?.forget, response.data?.forgetsHeard);
            this.applyItemForgets(botId, response.data?.forgetItems);
            return hidden;
        } catch (error) {
            // Not found (or an Orbit without the setting yet) is a plain "not private", except for a bot last known as
            // private: its proxy can answer "not found" while Orbit restarts, so it stays private until Orbit has said
            // it BOT_GONE_AFTER times running, the same rule that decides the bot is gone. Anything else keeps what we knew.
            // With nothing known yet (a bot server that just started, while Orbit restarts too), the bot counts as
            // private until Orbit answers: a hidden bot must never send its text out because Orbit was slow to say so.
            // Only telemetry waits; replies, memory and saved chats are the same either way.
            const notFound = axios.isAxiosError(error) && (error.response?.status === 404 || error.response?.status === 405);
            const notFoundInARow = notFound ? (this.botPrivacyCache.get(botId)?.notFoundInARow ?? 0) + 1 : 0;
            const hidden = notFound ? lastKnown === true && notFoundInARow < this.BOT_GONE_AFTER : lastKnown ?? true;
            // Retry soon, not after the full 30 seconds, when Orbit could not answer
            this.botPrivacyCache.set(botId, { hidden, cachedAt: notFound ? Date.now() : Date.now() - this.BOT_PRIVACY_CACHE_TTL + 5000, ...(notFoundInARow ? { notFoundInARow } : {}) });
            if (!notFound) {
                console.warn('[AdminApiService] Could not read the bot privacy setting, keeping the last answer:', axios.isAxiosError(error) ? error.message : 'unknown error');
            }
            return hidden;
        }
    }

    /**
     * Validate an opaque Orbit session with the Admin API, which owns the
     * server-side session record. The bot server never decodes credentials.
     */
    async validateSessionToken(sessionToken: string): Promise<{
        userId: string;
        uuid: string;
        email: string | null;
        name: string | null;
        tags: string[];
    } | null> {
        if (!this.adminApiUrl || !/^orb_sess_v2_[0-9a-f]{64}$/.test(sessionToken)) {
            return null;
        }

        let adminApiUrl: URL;
        try {
            adminApiUrl = new URL(this.adminApiUrl);
        } catch {
            return null;
        }
        if (!canSendSessionTo(adminApiUrl)) {
            if (!warnedInsecureAdminUrl) {
                warnedInsecureAdminUrl = true;
                console.warn(
                    `[AdminApiService] Not validating Orbit sessions against ${adminApiUrl.origin}: ` +
                        'ADMIN_API_URL must be https, or http to a local or private host outside production'
                );
            }
            return null;
        }

        try {
            const response: AxiosResponse = await axios.get(resolveAdminApiEndpoint(adminApiUrl, 'api/auth/me'), {
                headers: {
                    Authorization: `Bearer ${sessionToken}`,
                    'Cache-Control': 'no-store',
                },
                timeout: 5_000,
            });
            const user = response.data?.user;
            if (!user?.id || !user?.uuid) return null;
            return {
                userId: user.id,
                uuid: user.uuid,
                email: user.email || null,
                name: user.name || null,
                tags: Array.isArray(user.tags) ? user.tags : [],
            };
        } catch (error) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.error('[AdminApiService] Admin API rejected Orbit session');
            }
            return null;
        }
    }

    /** Only the owner's live Brick list can supply a saved hello (including one made by another Brick). */
    async brickHelloForSession(sessionToken: string, botId: string, personName: string | null, arabic = false): Promise<string | null> {
        if (!this.adminApiUrl || !/^orb_sess_v2_[0-9a-f]{64}$/.test(sessionToken) || !botId) return null;
        const base = new URL(this.adminApiUrl);
        if (!canSendSessionTo(base)) return null;
        const response = await axios.get<{ bricks?: unknown }>(resolveAdminApiEndpoint(base, 'api/bricks'), {
            headers: { Authorization: `Bearer ${sessionToken}`, 'Cache-Control': 'no-store' },
            timeout: 5_000,
            maxRedirects: 0,
        });
        const cards = response.data?.bricks;
        if (response.status !== 200 || !Array.isArray(cards)) throw new Error('Could not read the owner’s Bricks');
        const brick = cards.find((card) => card?.id === botId);
        if (brick?.enabled !== true || brick.deletedAt != null || typeof brick.name !== 'string' || !brick.name.trim()) return null;
        if (typeof brick.hello === 'string' && brick.hello.trim()) return brick.hello.trim();

        // Same fixed words as chat.brick.hello and helloNoName. No model call.
        const name = personName?.trim();
        if (arabic) return `مرحبًا${name ? ' ' + name : ''}، أنا ${brick.name.trim()}، مساعدك في Universe. اسألني عن أي شيء، أو كلّفني بمهمة، أو أعطني هدفًا وسأواصل العمل عليه في غيابك.`;
        return `Hi${name ? ' ' + name : ''}, I'm ${brick.name.trim()}, your own helper in Universe. Ask me anything, hand me a job, or give me a goal and I'll keep at it while you're away.`;
    }

    /**
     * Ask the Admin API whether the person behind an Orbit session may manage a bot. The Admin API answers a bot's
     * configuration only to people who can manage bots in that bot's room (or super admins), so a 200 means yes and
     * anything else means no. Fails closed.
     */
    async canSessionManageBot(sessionToken: string, botId: string): Promise<boolean> {
        if (!this.adminApiUrl || !/^orb_sess_v2_[0-9a-f]{64}$/.test(sessionToken) || !botId) {
            return false;
        }

        let adminApiUrl: URL;
        try {
            adminApiUrl = new URL(this.adminApiUrl);
        } catch {
            return false;
        }
        if (!canSendSessionTo(adminApiUrl)) {
            return false;
        }

        try {
            const response: AxiosResponse = await axios.get(
                resolveAdminApiEndpoint(adminApiUrl, `api/bots/configuration/${encodeURIComponent(botId)}`),
                {
                    headers: {
                        Authorization: `Bearer ${sessionToken}`,
                        'Cache-Control': 'no-store',
                    },
                    timeout: 5_000,
                    validateStatus: () => true,
                }
            );
            return response.status === 200;
        } catch (error) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.error('[AdminApiService] Bot permission check failed');
            }
            return false;
        }
    }

    /**
     * Ask Orbit whether a person may do something with a bot (Orbit #426/#427): chat in its bubble, message it, or
     * summon it. A no is an answer ({ allowed: false }); anything that stops Orbit answering throws, so the caller
     * can tell "no" from "could not check". Uses BOT_SERVICE_TOKEN.
     */
    async checkBotAccess(
        botId: string,
        action: BotAccessAction,
        person: BotAccessPerson,
        roomUrl?: string
    ): Promise<BotAccessAnswer> {
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) {
            throw new Error('BOT_SERVICE_TOKEN environment variable is not set');
        }

        const response: AxiosResponse<BotAccessAnswer> = await axios.post(
            resolveAdminApiEndpoint(this.adminApiUrl, `api/bots/${encodeURIComponent(botId)}/access`),
            {
                action,
                // A Brick that walks beside its owner (#2005) is reached only from the room it is in
                ...(roomUrl ? { roomUrl } : {}),
                person: {
                    signedIn: person.signedIn,
                    ...(person.identifier ? { identifier: person.identifier } : {}),
                    ...(person.chatId ? { chatId: person.chatId } : {}),
                },
            },
            {
                headers: {
                    Authorization: `Bearer ${botServiceToken}`,
                    'Content-Type': 'application/json',
                    'Cache-Control': 'no-store',
                },
                timeout: BOT_ACCESS_TIMEOUT_MS,
            }
        );
        const answer = response.data;
        if (!answer || typeof answer.allowed !== 'boolean') {
            throw new Error('Orbit answered the bot access check with something unexpected');
        }
        return answer;
    }

    /**
     * Whether this person may manage the bot's tools (Manage bots for it). Such a person may try a tool that is not
     * confirmed yet, with a card every time (game #1656). A guest or an unknown person is not one. Throws when Orbit
     * can't answer, so the caller can tell "no" from "could not check". Uses BOT_SERVICE_TOKEN.
     */
    async canManageBotTools(botId: string, identifier: string): Promise<boolean> {
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) {
            throw new Error('BOT_SERVICE_TOKEN environment variable is not set');
        }
        const response: AxiosResponse<{ canManage?: unknown }> = await axios.post(
            resolveAdminApiEndpoint(this.adminApiUrl, `api/bots/${encodeURIComponent(botId)}/tool-manager`),
            { identifier },
            {
                headers: {
                    Authorization: `Bearer ${botServiceToken}`,
                    'Content-Type': 'application/json',
                    'Cache-Control': 'no-store',
                },
                timeout: BOT_ACCESS_TIMEOUT_MS,
            }
        );
        if (typeof response.data?.canManage !== 'boolean') {
            throw new Error('Orbit answered the tool manager check with something unexpected');
        }
        return response.data.canManage;
    }

    /**
     * One call to Orbit's artifact routes with the bot service token. A refusal comes back as an ArtifactCallError with
     * Orbit's own code and line (no content is ever logged); anything that stops Orbit answering is `orbit_unavailable`.
     */
    private async artifactCall<T>(path: string, body: object, timeoutMs = ARTIFACT_TIMEOUT_MS, media: ArtifactMediaUpload[] = []): Promise<T> {
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!this.isConfigured() || !botServiceToken) {
            throw new ArtifactCallError('orbit_unavailable', 503, 'Orbit is not set up for artifacts.');
        }
        // With songs, images or videos (#1510) the same JSON goes as a form's "request" part, one "media" part per file
        let payload: object | FormData = body;
        if (media.length > 0) {
            const form = new FormData();
            form.append('request', JSON.stringify(body));
            for (const file of media) form.append('media', new Blob([file.body], { type: file.contentType }), file.name);
            payload = form;
        }
        try {
            const response: AxiosResponse<T> = await axios.post(resolveAdminApiEndpoint(this.adminApiUrl, path), payload, {
                headers: {
                    Authorization: `Bearer ${botServiceToken}`,
                    ...(media.length > 0 ? {} : { 'Content-Type': 'application/json' }),
                    'Cache-Control': 'no-store',
                },
                // 0 would mean no time limit at all to axios
                timeout: timeoutMs > 0 ? timeoutMs : ARTIFACT_TIMEOUT_MS,
                maxBodyLength: Infinity,
            });
            return response.data;
        } catch (error) {
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            const data = axios.isAxiosError(error) ? error.response?.data : undefined;
            if (status && status < 500 && data && typeof data.error === 'string') {
                throw new ArtifactCallError(data.error, status, typeof data.message === 'string' ? data.message : data.error);
            }
            if (status === 503 && data?.error === 'storage_not_configured') {
                throw new ArtifactCallError('storage_not_configured', 503, 'Artifact storage is not set up.');
            }
            // Only where it broke: the request holds the person's file
            Sentry.captureException(new Error(`Artifact call ${path} failed (${status ?? 'no answer'})`), { tags: { area: 'bot-artifacts' } });
            throw new ArtifactCallError('orbit_unavailable', status ?? 503, 'Orbit could not be reached.');
        }
    }

    /** Make an artifact for the person who asked, in the chat they asked in. */
    private async saveWithPreview<T>(path: string, body: { line?: string; play?: unknown[] }, timeout: number | undefined, media: ArtifactMediaUpload[]): Promise<T> {
        try {
            return await this.artifactCall<T>(path, body, timeout, media);
        } catch (error) {
            // Only an explicit pre-write schema refusal is safe to repeat against an older Orbit.
            if (!isUnknownField(error) || (body.line === undefined && body.play === undefined)) throw error;
            const legacy = { ...body };
            delete legacy.line;
            delete legacy.play;
            return this.artifactCall<T>(path, legacy, timeout, media);
        }
    }

    makeArtifact(
        call: ArtifactCall,
        artifact: { title: string; kind: ArtifactKind; content: string; line?: string; play?: unknown[]; summary?: string | null },
        timeoutMs?: number,
        media: ArtifactMediaUpload[] = []
    ): Promise<{ artifact: ArtifactSummary; version: ArtifactVersionSummary; hidden: boolean }> {
        return this.saveWithPreview('api/artifacts', { ...plainCall(call), ...artifact }, timeoutMs, media);
    }

    /** Change one with small edits (or the whole new file). Every change is a new version. */
    changeArtifact(
        id: string,
        call: ArtifactReachCall,
        change: { edits?: ArtifactEdit[]; content?: string; line?: string; play?: unknown[]; summary?: string | null; title?: string | null; baseVersion?: number | null; dropMedia?: string[] },
        timeoutMs?: number,
        media: ArtifactMediaUpload[] = []
    ): Promise<{ artifact: ArtifactSummary; version: ArtifactVersionSummary; hidden: boolean }> {
        return this.saveWithPreview(`api/artifacts/${encodeURIComponent(id)}/change`, { ...call, ...change }, timeoutMs, media);
    }

    /** Read one version of an artifact, with its text. */
    readArtifact(
        id: string,
        call: ArtifactReachCall,
        version?: number | null
    ): Promise<{ artifact: ArtifactSummary; version: ArtifactVersionSummary; content: string; hidden: boolean }> {
        return this.artifactCall(`api/artifacts/${encodeURIComponent(id)}/read`, { ...call, ...(version ? { version } : {}) });
    }

    /**
     * The artifacts made in this chat that the person may open, plus the ones this bot made for them in other chats, the
     * most recently changed first. For a reply other people read (`everyoneHere`), only this chat's that all of them may open.
     */
    listArtifactsInChat(call: ArtifactCall & ForEveryoneHere): Promise<{ artifacts: ArtifactSummary[]; hidden: boolean }> {
        return this.artifactCall('api/artifacts/in-chat', { ...plainCall(call), ...(call.everyoneHere ? { everyoneHere: true } : {}) });
    }

    /**
     * One call to Orbit's routes for files in bot chats (#1508), with the bot service token. A refusal comes back as an
     * ArtifactCallError with Orbit's own code and line; anything that stops Orbit answering is `orbit_unavailable`. No
     * file name or text is ever logged. `report` false keeps a call made before every reply out of Sentry, so a slow
     * Orbit doesn't send one event per reply.
     */
    private async botFileCall<T>(path: string, body: object, timeoutMs: number, report = true): Promise<T> {
        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!this.isConfigured() || !botServiceToken) {
            throw new ArtifactCallError('orbit_unavailable', 503, 'Orbit is not set up for files.');
        }
        try {
            const response: AxiosResponse<T> = await axios.post(resolveAdminApiEndpoint(this.adminApiUrl, path), body, {
                headers: { Authorization: `Bearer ${botServiceToken}`, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
                timeout: timeoutMs,
                maxBodyLength: Infinity,
            });
            return response.data;
        } catch (error) {
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            const data = axios.isAxiosError(error) ? error.response?.data : undefined;
            if (status && status < 500 && data && typeof data.error === 'string') {
                throw new ArtifactCallError(data.error, status, typeof data.message === 'string' ? data.message : data.error);
            }
            // An Orbit without the routes yet (it ships first, but a bot server can talk to an older one)
            if (status === 404) throw new ArtifactCallError('not_available', 404, 'Orbit does not keep chat files yet.');
            if (report) Sentry.captureException(new Error(`Bot file call ${path} failed (${status ?? 'no answer'})`), { tags: { area: 'bot-files' } });
            throw new ArtifactCallError('orbit_unavailable', status ?? 503, 'Orbit could not be reached.');
        }
    }

    /**
     * Add a file someone sent the bot, or the bot sent them. Orbit gives it its short id. An Orbit from before it kept
     * who was there (game #1993) refuses the body: the file is then added without them, and so stays with its person.
     */
    async addBotFile(call: ArtifactCall, file: BotFileAdd, timeoutMs = BOT_FILE_TIMEOUT_MS): Promise<{ file: BotFileSummary; hidden: boolean }> {
        const { others, uploadProven, ...rest } = file;
        const withOthers = others?.length ? { ...rest, others } : rest;
        if (uploadProven) {
            try {
                return await this.botFileCall('api/bot-files', { ...plainCall(call), ...withOthers, uploadProven }, timeoutMs);
            } catch (error) {
                if (!isUnknownField(error)) throw error;
            }
        }
        if (!others || others.length === 0) return this.botFileCall('api/bot-files', { ...plainCall(call), ...rest }, timeoutMs);
        try {
            return await this.botFileCall('api/bot-files', { ...plainCall(call), ...rest, others }, timeoutMs);
        } catch (error) {
            if (!isUnknownField(error)) throw error;
            return this.botFileCall('api/bot-files', { ...plainCall(call), ...rest }, timeoutMs);
        }
    }

    /** Keep one piece of a file's text (or that it could not be read). Pieces go in order, each from where the last ended. */
    keepBotFileText(
        call: ArtifactCall,
        ref: string,
        piece: { text: string; from: number; last: boolean } | { failed: true },
        timeoutMs = BOT_FILE_TIMEOUT_MS
    ): Promise<{ file: BotFileSummary; hidden: boolean }> {
        return this.botFileCall('api/bot-files/text', { ...plainCall(call), ref, ...piece }, timeoutMs);
    }

    /** The SHA-256 of a kept file's content: how the Drive tells a second copy from another file. */
    keepBotFileFingerprint(call: ArtifactCall, ref: string, sha256: string, sizeBytes: number, timeoutMs = BOT_FILE_TIMEOUT_MS): Promise<unknown> {
        return this.botFileCall('api/bot-files/fingerprint', { ...plainCall(call), ref, sha256, sizeBytes }, timeoutMs);
    }

    /** One file by its short id, if this person may use it here (and, for a reply other people read, all of them were there for it). */
    getBotFile(call: FileReachCall, ref: string, timeoutMs = BOT_FILE_TIMEOUT_MS): Promise<{ file: BotFileView; hidden: boolean }> {
        return this.botFileCall('api/bot-files/get', { ...call, ref }, timeoutMs);
    }

    /** A piece of a file's kept text, `chars` long from `at` (a search hit's place, or the last read's `next`). */
    readBotFile(call: FileReachCall, read: { ref: string; at?: number | null; chars: number }, timeoutMs = BOT_FILE_TIMEOUT_MS): Promise<BotFileRead> {
        return this.botFileCall('api/bot-files/read', { ...call, ...read }, timeoutMs);
    }

    /** Files and artifacts this person may use with the bot, newest first (or those that match `words`). */
    findBotFiles(
        call: FileReachCall,
        find: {
            limit: number;
            words?: string | null;
            kinds?: string[] | null;
            source?: 'person' | 'bot' | null;
            since?: string | null;
            until?: string | null;
            page?: number | null;
        },
        timeoutMs = BOT_FILE_TIMEOUT_MS,
        report = true
    ): Promise<BotFilesFound> {
        return this.botFileCall('api/bot-files/find', { ...call, ...find }, timeoutMs, report);
    }

    /**
     * Track AI usage
     * Uses BOT_SERVICE_TOKEN (separate from ADMIN_API_TOKEN)
     * Fire-and-forget (doesn't throw errors)
     */
    async trackAIUsage(usage: {
        botId: string;
        providerId: string;
        tokensUsed?: number;
        promptTokens?: number;
        completionTokens?: number;
        /** Part of the input read from / written to the provider's cache (inside the input, not on top of it) */
        cacheReadTokens?: number;
        cacheWriteTokens?: number;
        apiCalls?: number;
        durationSeconds?: number | null;
        /** Dollars, the old estimate. Orbit keeps it as one only when no `price` comes with it. */
        cost?: number;
        /** What the reply cost and how that was worked out (#1173). */
        price?: {
            inputTokens: number;
            cachedTokens: number;
            cacheWriteTokens: number;
            outputTokens: number;
            reasoningTokens: number;
            /** Millionths of a dollar; null when the price is unknown. */
            costMicros: number | null;
            costBasis: string;
            priceSource: string | null;
            priceVersion: string | null;
        };
        latency?: number;
        error?: boolean;
        timestamp?: string;
        /** Where the reply was given: direct messages or nearby chat (Orbit #491). */
        channel?: "dm" | "nearby" | "task";
        /** A call a goal or task made (channel "task"): the run it was for and this call's own id, so a retried report is one call (Orbit #930, #938). */
        runId?: string;
        eventId?: string;
        /** Who it was for, as the bot knows them (WorkAdventure uuid or email); Orbit matches it to their account. */
        userId?: string;
        isGuest?: boolean;
        /** A greeting the bot made on its own (greetings cooldown): free for the person, still the payer's usage. */
        greeting?: boolean;
        /** A look Universe AI's vision took at an image (G7): the person's Universe AI use, never counted as a reply. */
        imageRead?: boolean;
    }): Promise<boolean> {
        if (!this.isConfigured()) {
            if (process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn('[AdminApiService] Admin API not configured, skipping AI usage tracking');
            }
            return true;
        }

        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) {
            console.warn('[AdminApiService] BOT_SERVICE_TOKEN not set, skipping AI usage tracking');
            return true;
        }

        try {
            const payload = {
                botId: usage.botId,
                providerId: usage.providerId,
                tokensUsed: usage.tokensUsed || 0,
                // Orbit ignores what it doesn't store yet; its usage table takes these with the cost rework (#1173)
                ...(usage.cacheReadTokens ? { cacheReadTokens: usage.cacheReadTokens } : {}),
                ...(usage.cacheWriteTokens ? { cacheWriteTokens: usage.cacheWriteTokens } : {}),
                apiCalls: usage.apiCalls || 1,
                durationSeconds: usage.durationSeconds ?? null,
                cost: usage.price ? null : usage.cost ?? null,
                ...(usage.price ?? {}),
                latency: usage.latency ?? null,
                error: usage.error || false,
                timestamp: usage.timestamp || new Date().toISOString(),
                ...(usage.channel ? { channel: usage.channel } : {}),
                ...(usage.runId ? { runId: usage.runId } : {}),
                ...(usage.eventId ? { eventId: usage.eventId } : {}),
                ...(usage.userId ? { userId: usage.userId } : {}),
                ...(typeof usage.isGuest === "boolean" ? { isGuest: usage.isGuest } : {}),
                // A greeting the bot made on its own: the payer's usage, never counted against the person it greeted
                ...(usage.greeting ? { greeting: true } : {}),
                // A look at an image is also marked a greeting, so an Orbit from before image looks still keeps it out of every reply
                // count; an Orbit that knows `imageRead` stores it as a look at an image and not as a greeting
                ...(usage.imageRead ? { imageRead: true, greeting: true } : {}),
            };

            if (process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[AdminApiService] Sending usage tracking:`, JSON.stringify(payload, null, 2));
            }

            const response = await axios.post(
                `${this.adminApiUrl}/api/bots/ai-usage`,
                payload,
                {
                    headers: {
                        Authorization: `Bearer ${botServiceToken}`,
                        'Content-Type': 'application/json',
                    },
                    // A report that never comes back must not hold what waits on it (a run's next step) for ever
                    timeout: 10_000,
                }
            );

            if (process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[AdminApiService] Usage tracking response:`, response.status, JSON.stringify(response.data, null, 2));
            }
            // Only Orbit's own word counts: a gateway or a sign-in page can answer 200 for it
            if (response?.data?.status !== 'tracked') {
                console.warn('[AdminApiService] Orbit did not confirm the usage report');
                return false;
            }
            return true;
        } catch (error: any) {
            // Fire-and-forget: don't throw, just log
            console.error('[AdminApiService] Error tracking AI usage:', error);
            if (error.response) {
                console.error('[AdminApiService] Error response status:', error.response.status);
                console.error('[AdminApiService] Error response reason:', reasonOf(error.response.data));
            } else if (error.message) {
                console.error('[AdminApiService] Error message:', error.message);
            }
            // Said to the caller: work one Brick does for another goes no further on a call Orbit has not counted
            return false;
        }
    }

    /**
     * Save bot metrics to Admin API
     * Uses BOT_SERVICE_TOKEN (separate from ADMIN_API_TOKEN)
     * Fire-and-forget (doesn't throw errors)
     */
    async saveBotMetrics(metrics: Array<{
        botId: string;
        timestamp: number;
        metrics: {
            responseTime?: number;
            tokenUsage?: {
                prompt: number;
                completion: number;
                total: number;
            };
            repetitionScore?: number;
            systemPromptLeakage?: boolean;
            personalityCompliance?: number;
            conversationQuality?: number;
            errorCount?: number;
        };
        metadata?: Record<string, any>;
    }>): Promise<void> {
        if (!this.isConfigured()) {
            if (process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn('[AdminApiService] Admin API not configured, skipping metrics save');
            }
            return;
        }

        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) {
            console.warn('[AdminApiService] BOT_SERVICE_TOKEN not set, skipping metrics save');
            return;
        }

        try {
            // Filter out test metrics one more time (defense in depth)
            const realMetrics = metrics.filter(metric => {
                const playerId = metric.metadata?.playerId;
                return playerId !== 999999 && playerId !== '999999';
            });

            if (realMetrics.length === 0) {
                if (process.env.ENABLE_BOT_DEBUG === 'true') {
                    console.log(`[AdminApiService] Skipped saving ${metrics.length} test metrics`);
                }
                return; // No real metrics to save
            }

            await axios.post(
                `${this.adminApiUrl}/api/bots/metrics`,
                { metrics: realMetrics },
                {
                    headers: {
                        Authorization: `Bearer ${botServiceToken}`,
                        'Content-Type': 'application/json',
                    },
                }
            );

            if (process.env.ENABLE_BOT_DEBUG === 'true') {
                const filteredCount = metrics.length - realMetrics.length;
                if (filteredCount > 0) {
                    console.log(`[AdminApiService] Saved ${realMetrics.length} metrics (filtered ${filteredCount} test metrics)`);
                } else {
                    console.log(`[AdminApiService] Saved ${realMetrics.length} metrics`);
                }
            }
        } catch (error: any) {
            // Fire-and-forget: don't throw, just log
            console.error('[AdminApiService] Error saving bot metrics:', error);
            if (error.response) {
                console.error('[AdminApiService] Error response status:', error.response.status);
                console.error('[AdminApiService] Error response reason:', reasonOf(error.response.data));
            }
        }
    }

    /**
     * Save test results to Admin API
     * Uses BOT_SERVICE_TOKEN (separate from ADMIN_API_TOKEN)
     * Fire-and-forget (doesn't throw errors)
     */
    async saveTestResults(testResult: {
        testId: string;
        botId: string;
        testSuite: string;
        results: any;
        passed: boolean;
        summary?: {
            total: number;
            passed: number;
            failed: number;
            skipped: number;
        };
        startedAt?: number;
        completedAt?: number;
        duration?: number;
    }): Promise<void> {
        // Check only adminApiUrl (not adminApiToken - test results use BOT_SERVICE_TOKEN)
        if (!this.adminApiUrl) {
            if (process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn('[AdminApiService] Admin API URL not configured, skipping test results save');
            }
            return;
        }

        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) {
            if (process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn('[AdminApiService] BOT_SERVICE_TOKEN not set, skipping test results save');
            }
            return;
        }

        try {
            await axios.post(
                `${this.adminApiUrl}/api/bots/test/results`,
                testResult,
                {
                    headers: {
                        Authorization: `Bearer ${botServiceToken}`,
                        'Content-Type': 'application/json',
                    },
                }
            );

            if (process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[AdminApiService] Saved test result: ${testResult.testId}`);
            }
        } catch (error: any) {
            // Fire-and-forget: don't throw, just log
            console.error('[AdminApiService] Error saving test results:', error);
            if (error.response) {
                console.error('[AdminApiService] Error response status:', error.response.status);
                console.error('[AdminApiService] Error response reason:', reasonOf(error.response.data));
            }
        }
    }

    /**
     * @deprecated This method is no longer used - improvements endpoint was removed
     * Task files in bots/improvement-tasks/ are now the source of truth
     * This method is kept for backward compatibility but does nothing
     */
    async saveImprovement(improvement: {
        botId: string;
        improvementType: string;
        changes: any;
        metricsBefore?: any;
        metricsAfter?: any;
        deployed?: boolean;
        recommendations?: any[];
        testRunId?: string;
    }): Promise<void> {
        // No-op: Improvements endpoint was removed, task files are now the source of truth
        if (process.env.ENABLE_BOT_DEBUG === 'true') {
            console.log(`[AdminApiService] saveImprovement called but ignored (endpoint removed, using task files instead)`);
        }
        return;
    }

    /**
     * Get bot metrics from Admin API
     */
    async getBotMetrics(botId: string, query?: {
        metricType?: string;
        startTime?: number;
        endTime?: number;
        limit?: number;
        offset?: number;
    }): Promise<Array<{
        botId: string;
        timestamp: number;
        metrics: Record<string, any>;
        metadata?: Record<string, any>;
    }>> {
        if (!this.isConfigured()) {
            return [];
        }

        const botServiceToken = process.env.BOT_SERVICE_TOKEN;
        if (!botServiceToken) {
            console.warn('[AdminApiService] BOT_SERVICE_TOKEN not set, cannot get metrics');
            return [];
        }

        try {
            const params: Record<string, any> = { botId };
            if (query) {
                if (query.metricType) params.metricType = query.metricType;
                if (query.startTime) params.startTime = query.startTime;
                if (query.endTime) params.endTime = query.endTime;
                if (query.limit) params.limit = query.limit;
                if (query.offset) params.offset = query.offset;
            }

            const response = await axios.get(
                `${this.adminApiUrl}/api/bots/${botId}/metrics`,
                {
                    headers: {
                        Authorization: `Bearer ${botServiceToken}`,
                    },
                    params,
                }
            );

            return response.data || [];
        } catch (error: any) {
            if (axios.isAxiosError(error) && error.response?.status === 404) {
                return [];
            }
            console.error('[AdminApiService] Error getting bot metrics:', error);
            return [];
        }
    }

    /**
     * Get room metadata (universe, world, room names)
     * Calls the Admin API's /api/room/info endpoint or extracts from URL
     * Results are cached for 5 minutes to improve performance
     */
    async getRoomMetadata(roomUrl: string): Promise<{ universeName: string; worldName: string; roomName: string } | null> {
        // Check cache first
        const cached = this.roomMetadataCache.get(roomUrl);
        const cacheAge = cached ? Date.now() - cached.cachedAt : Infinity;
        
        if (cached && cacheAge < this.ROOM_METADATA_CACHE_TTL) {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[AdminApiService] Using cached room metadata for ${roomUrl} (cached ${Math.round(cacheAge / 1000)}s ago):`, cached.data);
            }
            return cached.data;
        }
        
        if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
            if (cached) {
                console.log(`[AdminApiService] Cache expired for ${roomUrl} (age: ${Math.round(cacheAge / 1000)}s, TTL: ${this.ROOM_METADATA_CACHE_TTL / 1000}s), fetching fresh data`);
            } else {
                console.log(`[AdminApiService] No cache for ${roomUrl}, fetching fresh data`);
            }
        }

        let result: { universeName: string; worldName: string; roomName: string } | null = null;

        try {
            // Extract slug from roomUrl: "https://universe.bawes.net/@/bawes/bawes/headquarters" -> "bawes/bawes/headquarters"
            const urlObj = new URL(roomUrl);
            const pathMatch = /^\/@\/(.+)/.exec(urlObj.pathname);
            
            if (pathMatch) {
                const slug = pathMatch[1]; // "bawes/bawes/headquarters"
                
                // Call Admin API's /api/room/info endpoint (public, no auth required)
                const adminApiUrl = this.adminApiUrl || process.env.ADMIN_API_URL;
                if (adminApiUrl) {
                    const infoUrl = `${adminApiUrl}/api/room/info?slug=${encodeURIComponent(slug)}`;
                    
                    const response = await axios.get(infoUrl, {
                        timeout: 10000,
                    });

                    if (response.data && response.data.roomName && response.data.worldName && response.data.universeName) {
                        result = {
                            universeName: response.data.universeName,
                            worldName: response.data.worldName,
                            roomName: response.data.roomName,
                        };
                    }
                }
            }
        } catch (error) {
            console.warn(`[AdminApiService] Failed to get room metadata from Admin API for ${roomUrl}, using URL fallback:`, error);
        }

        // Fallback: extract from URL if API call failed
        if (!result) {
            try {
                const urlObj = new URL(roomUrl);
                const pathMatch = /^\/@\/(.+)/.exec(urlObj.pathname);
                if (pathMatch) {
                    const parts = pathMatch[1].split('/').filter(p => p);
                    if (parts.length >= 3) {
                        result = {
                            universeName: parts[0] || '',
                            worldName: parts[1] || '',
                            roomName: parts[2] || '',
                        };
                    }
                }
            } catch (error) {
                console.error(`[AdminApiService] Failed to parse room URL: ${roomUrl}`, error);
            }
        }

        // Cache the result (even if null, to avoid repeated failed lookups)
        if (result) {
            this.roomMetadataCache.set(roomUrl, {
                data: result,
                cachedAt: Date.now(),
            });
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.log(`[AdminApiService] Cached room metadata for ${roomUrl}: ${result.universeName}/${result.worldName}/${result.roomName}`);
            }
        } else {
            if (process.env.NODE_ENV === 'development' || process.env.ENABLE_BOT_DEBUG === 'true') {
                console.warn(`[AdminApiService] Failed to get room metadata for ${roomUrl}, result is null`);
            }
        }

        return result;
    }
}

// Singleton instance
export const adminApiService = new AdminApiService();
