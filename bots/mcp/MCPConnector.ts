/**
 * MCPConnector - Connects bots to MCP (Model Context Protocol) servers
 *
 * Discovers and executes MCP tools for bots, with caching and graceful degradation.
 *
 * Streamable HTTP transport:
 * - tools/list: POST {jsonrpc, method: "tools/list"} to server URL
 * - tools/call: POST {jsonrpc, method: "tools/call", params: {name, arguments}}
 * - App authorization and credential handling stay in Orbit
 */

import { keyAppTools, loadKeyApps, type KeyApp } from './KeyApps';
import { GITHUB_ACCESS_META, GITHUB_FORK_TOOL, readGitHubAccess } from './GitHubAccessCard';
import { batchParts, isBatchTool, type PartOutcome } from './AppActions';
import { orbitBase, validAppUseId, withStructured } from './AppUse';
import { listedRead, readGrant, restricted, type LookOnly } from './LookOnly';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import axios from 'axios';
import * as Sentry from '@sentry/node';
import { sanitizedError } from '../utils/sanitizedError';
import { linkExternalAbort } from '../ai/providers/abortUtils';
import { toolPlayerIdOf } from '../utils/playerId';
import { checkOutboundUrl, guardedLookup } from './outboundGuard';
import {
    ToolHealth,
    type SeenServer,
    credentialsKey,
    isSignInRefusal,
    reportToolState,
    type ToolIssue,
    type ToolIssueState,
} from './ToolSignIn';
import {
    MAX_TOOLS_PER_SERVER,
    fingerprintTool,
    keptTools,
    syncCatalog,
    toRawTool,
    type RawTool,
    type SyncResult,
    type ToolListCut,
    type ToolSuggester,
} from './ToolCatalog';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface McpServerConfig extends LookOnly {
    id: string;
    botId: string;
    name: string;
    serverUrl: string;
    authType: 'none' | 'bearer' | 'api-key' | 'oauth';
    orbitLink?: boolean;
    authRevision?: string;
    enabled: boolean;
    /** An old server whose tools were never checked: it keeps working in text as it did (#738). */
    notCheckedYet?: boolean;
    policyRevision?: number;
    /** Set when the App is a connection's (a person's own, lent to a universe, or a universe's own): every use asks Orbit first (#2001). */
    connectionId?: string | null;
    /** Orbit says so for a ready-made App: its stored link has no key here (it answers 401), so every message goes through Orbit (#2001). */
    readyMade?: boolean;
    /** Where Orbit is, set when `readyMade`. Never sent anywhere else. */
    orbitUrl?: string;
    /**
     * Set by Orbit on a ready-made App when this Brick also has the person's own copy of the same App, switched on (their own link or
     * key): the id of that own grant. The person's own copy is the one used, so this ready-made App is not offered at all (own Apps first).
     */
    ownCopyServerId?: string | null;
    /** When Orbit last saw this server's sign-in refused, or the server not answer (#1819); null when not */
    signInLostAt?: string | null;
    noAnswerAt?: string | null;
    /** The jobs its owner lets other people ask this Brick for, with the inputs people may fill in and what may come back (#2006). Only an App on a person's connection has any. */
    shared?: { jobs: SharedJob[] };
}

/** A ready-made App whose person also has their own copy of it on this Brick (Orbit says which): only their own copy is offered. */
export const hasOwnCopy = (server: Pick<McpServerConfig, 'readyMade' | 'ownCopyServerId'>): boolean =>
    server.readyMade === true && typeof server.ownCopyServerId === 'string' && server.ownCopyServerId.trim() !== '';

/** One job an owner shared: the tool, the names of the inputs people may fill in, and the names of what may come back (null: the whole answer). */
export interface SharedJob {
    tool: string;
    inputs: string[];
    returns: string[] | null;
}

/** The entry's `sharedJob` for a tool of a server, when its owner shared that tool as a job (#2006). Orbit's list is read strictly: anything odd is not shared. */
function sharedJobOf(server: McpServerConfig, tool: string): { sharedJob: { inputs: string[] } } | undefined {
    const jobs = Array.isArray(server.shared?.jobs) ? server.shared.jobs : [];
    const job = jobs.find((entry) => entry && entry.tool === tool);
    if (!job || !Array.isArray(job.inputs) || !job.inputs.every((input) => typeof input === 'string')) return undefined;
    return { sharedJob: { inputs: job.inputs } };
}

/**
 * A tool's definition held to the inputs its owner shared: nobody else is shown, or can fill in, any other. The schema is made again from
 * the picked inputs alone and closed, so an input named in `allOf`, `anyOf` or a pattern, or one an open object would take, is not there.
 */
export function narrowedToInputs(tool: McpToolDefinition, inputs: readonly string[]): McpToolDefinition {
    const keep = new Set(inputs);
    const parameters = tool.function.parameters ?? {};
    const declared = parameters.properties && typeof parameters.properties === 'object' ? (parameters.properties as Record<string, unknown>) : {};
    const properties: Record<string, unknown> = {};
    for (const name of inputs) properties[name] = Object.prototype.hasOwnProperty.call(declared, name) ? declared[name] : {};
    const required = Array.isArray(parameters.required) ? (parameters.required as unknown[]).filter((name): name is string => typeof name === 'string' && keep.has(name)) : [];
    return {
        type: 'function',
        function: { ...tool.function, parameters: { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false } },
    };
}

export interface McpToolDefinition {
    type: 'function';
    function: {
        name: string;
        description: string;
        parameters: Record<string, any>;
    };
}

interface CachedTools {
    authRevision?: string;
    tools: McpToolDefinition[];
    /** Each tool's readable title from tools/list (MCP `title`, or `annotations.title`), by tool name. */
    titles: Record<string, string>;
    /** Every tool as the server listed it (labels and inputs included), for its fingerprint and its heading (#1654). */
    raw: RawTool[];
    cachedAt: number;
    serverId: string;
}

/** Where a tool lives, for routing a call to it and for telling whether it is the tool a person confirmed. */
export interface ToolServerEntry extends LookOnly {
    policyRevision?: number;
    /** The bot this entry was found for, so a call that is refused can tell Orbit whose sign-in it was (#1819). */
    botId?: string;
    serverId: string;
    serverUrl: string;
    authType: string;
    orbitLink?: boolean;
    authRevision?: string;
    /** The tool server's own readable name for the tool, when it gave one (shown in the steps line). */
    title?: string;
    /** The server's name in Orbit, for a card that says whose account a tool uses (#1656). */
    serverName?: string;
    /** What the tool is right now: its definition, the server's address and the account it uses (#1654). */
    fingerprint?: string;
    /** The tool's inputs as the server described them, for showing the details of a call on a card in their order (#1657). */
    inputSchema?: unknown;
    /** Set when the App sits on a connection: every use asks Orbit first, with the call's id and the tool's heading (#2001). */
    connectionId?: string;
    /** A ready-made App: its messages go through Orbit's link route, never to the stored link (#2001). */
    readyMade?: boolean;
    orbitUrl?: string;
    /** An App with a key (#2044): the operation and the version of its definition. Every call goes through Orbit, which holds the key; there is no address here. */
    keyApp?: { definitionHash: string; operation: string };
    /** Set when its owner shared this tool as a job other people may ask for (#2006): the inputs people may fill in. Nobody but its owner is offered a tool without it. */
    sharedJob?: { inputs: string[] };
    /** Another App's job of the same name that its owner shared, when this entry (the one the owner is offered) is not shared: it is what someone else is offered instead (#2006). */
    sharedAlt?: { tool: McpToolDefinition; entry: ToolServerEntry };
    /**
     * One action of a ready-made App, on a card of its own (game "Ask, Do, Ignore" for Bricks): the entry is its App's batch tool's,
     * and it runs as a batch of one through `batchTool`.
     */
    appAction?: { slug: string; batchTool: string };
    /**
     * The same link tool on the Brick's other ready-made Apps (game "Ask, Do, Ignore" for Bricks): every App's link has the same tool
     * names, so the model is offered the first one, and each action of a batch is sent through the App it belongs to.
     */
    otherApps?: ToolServerEntry[];
    /**
     * On a ready-made App's entry: the names of this Brick's other ready-made Apps that were left out because the person has their own
     * copy of them (own Apps first). An action named after one of them is never sent through this App's link: their own copy is used.
     */
    ownCopyApps?: string[];
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

const toolListCache = new Map<string, CachedTools>();
const CACHE_TTL = 60 * 60 * 1000; // 1 hour
export const REQUEST_TIMEOUT = 90_000; // 90 seconds
/**
 * A server's list is read page by page; this many pages at most (#1654). Only a guard against a server that never stops
 * (or whose cursor loops): servers page at 50 to 100 tools, so 20 pages is 1,000 to 2,000 tools, well past the 500 that
 * are kept (MAX_TOOLS_PER_SERVER), which leaves room to count a server that has somewhat more. A server that still has
 * pages left after these is reported as cut, with no count.
 */
const MAX_TOOL_PAGES = 20;

/** Bounds for a bot's own tool-call timeout ("Patience"), matching Orbit's validation. */
export const MIN_TOOL_TIMEOUT_SECONDS = 5;
export const MAX_TOOL_TIMEOUT_SECONDS = 600;

/**
 * A bot's saved tool timeout ("Patience", in seconds) as milliseconds for
 * executeToolCall. Unset or invalid values return undefined, so the default
 * REQUEST_TIMEOUT applies; out-of-range values are clamped.
 */
export function toolTimeoutMs(seconds: number | null | undefined): number | undefined {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return undefined;
    const clamped = Math.min(MAX_TOOL_TIMEOUT_SECONDS, Math.max(MIN_TOOL_TIMEOUT_SECONDS, Math.round(seconds)));
    return clamped * 1000;
}

// Public session keys have no authentication data. Orbit sessions bind to a nonsecret account revision.
const SESSION_INIT_TTL = 60 * 60 * 1000; // 1 hour
interface SessionEntry {
    sessionId?: string;
    initializedAt: number;
    /** When the link last answered on this session (a ready-made App's link may drop an idle one). */
    usedAt?: number;
}
const mcpSessionInitCache = new Map<string, SessionEntry>();

function sessionCacheKey(serverUrl: string, playerUuid?: string): string {
    return createHash('sha256').update(JSON.stringify(['public', serverUrl, playerUuid])).digest('hex');
}

function validRevision(value: unknown): value is string {
    return typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,200}$/.test(value);
}

/** Only for old public servers. A legacy secret, query parameter or custom header fails closed. */
function publicEndpoint(value: string): boolean {
    try {
        const url = new URL(value);
        return !url.username && !url.password && !url.search && !url.hash && ['http:', 'https:'].includes(url.protocol);
    } catch {
        return false;
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The name of the first header whose value cannot be sent (a character above 255, or a line break), or null when all can. */
export function unsendableHeader(headers: Record<string, string>): string | null {
    for (const [name, value] of Object.entries(headers)) {
        if (typeof value === 'string' && /[^\t\x20-\x7e\x80-\xff]/.test(value)) return name;
    }
    return null;
}

/**
 * Parse an MCP response, handling both standard JSON and SSE (Streamable HTTP).
 *
 * A stream may carry other messages before the answer (log or progress notices), so the answer is the message that
 * replies to `requestId`; failing that, the first message with a result or an error; failing that, the first one.
 */
function parseMcpResponse(response: any, requestId?: string): any {
    const contentType = String(response.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const data = response.data;

    if (
        contentType === 'text/event-stream' ||
        (typeof data === 'string' && (data.trimStart().startsWith('event:') || data.trimStart().startsWith('data:')))
    ) {
        // Streams may end their lines with \r\n; a blank line separates messages either way
        const text = (typeof data === 'string' ? data : String(data)).replace(/\r\n?/g, '\n');
        const parsedMessages: any[] = [];
        // Even syntactically valid JSON cannot confirm a call until the event's terminating blank line arrives.
        const frames = text.split('\n\n');
        const isData = (line: string) => line === 'data' || line.startsWith('data:');
        let incomplete = frames[frames.length - 1].split('\n').some(isData);
        for (const msg of frames) {
            const dataLines = msg.split('\n').filter(isData).map((line) => line.slice(5).replace(/^ /, ''));
            const frame = dataLines.join('\n');
            if (dataLines.length) {
                try {
                    const message = JSON.parse(frame);
                    if (!validRpcEnvelope(message)) incomplete = true;
                    parsedMessages.push(message);
                } catch {
                    incomplete = true;
                }
            }
        }
        const isAnswer = (m: any) => m && typeof m === 'object' && ('result' in m || 'error' in m);
        const answer =
            (requestId !== undefined ? parsedMessages.find((m) => isAnswer(m) && m.id === requestId) : undefined) ??
            (requestId !== undefined ? parsedMessages.find((m) => isAnswer(m) && String(m.id) === requestId) : undefined) ??
            parsedMessages.find(isAnswer) ??
            parsedMessages[0];
        if (answer !== undefined) {
            // The server may say, along the way, that its tools changed (#1654)
            const listChanged = parsedMessages.some((m) => m && typeof m === 'object' && m.method === 'notifications/tools/list_changed');
            // A server request can have the same ID as the client request.
            const ambiguous = incomplete || contentType !== 'text/event-stream' || parsedMessages.filter((m) => isAnswer(m) && m.id === requestId).length !== 1;
            return { data: answer, headers: response.headers, status: response.status, ...(listChanged ? { listChanged } : {}), ambiguous };
        }
        return response; // fallback to raw
    }

    return response;
}

function isRpcObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** A stream can mix notifications and responses. Every data event must be
 * a complete MCP message before a matching response can confirm a call. */
function validRpcEnvelope(value: unknown): value is Record<string, unknown> {
    if (!isRpcObject(value) || value.jsonrpc !== '2.0') return false;
    const validId = typeof value.id === 'string' || Number.isSafeInteger(value.id);
    if ('method' in value) {
        return typeof value.method === 'string' && !!value.method.trim() && !('result' in value) && !('error' in value) &&
            (!('params' in value) || isRpcObject(value.params)) &&
            (!('id' in value) || (validId && !value.method.startsWith('notifications/')));
    }
    if (!validId || 'params' in value || ('error' in value) === ('result' in value)) return false;
    if ('result' in value) return isRpcObject(value.result);
    return isRpcObject(value.error) && Number.isSafeInteger(value.error.code) && typeof value.error.message === 'string';
}

/** Keep these evidence checks in step with Orbit's lib/app-adapter/link-json.ts. */
function validToolContent(part: unknown): boolean {
    if (!isRpcObject(part)) return false;
    switch (part.type) {
        case 'text':
            return typeof part.text === 'string';
        case 'image':
        case 'audio':
            return typeof part.data === 'string' && typeof part.mimeType === 'string';
        case 'resource_link':
            return typeof part.uri === 'string' && typeof part.name === 'string';
        case 'resource':
            return isRpcObject(part.resource) && typeof part.resource.uri === 'string' &&
                (typeof part.resource.text === 'string' || typeof part.resource.blob === 'string');
        default:
            return false;
    }
}

/** The normal MCP reader accepts bare data and falls back to a stream's first answer. Neither proves how this particular call ended. */
function confirmsToolCall(message: unknown, requestId: string): boolean {
    if (!validRpcEnvelope(message) || message.id !== requestId || 'method' in message) return false;
    if ('error' in message) {
        const error = message.error;
        if ('result' in message || !isRpcObject(error) || typeof error.message !== 'string') return false;
        // Invalid request, unknown method and invalid parameters are refusals. An internal fault could follow execution.
        return error.code === -32600 || error.code === -32601 || error.code === -32602;
    }
    const result = message.result;
    return isRpcObject(result) && Array.isArray(result.content) && result.content.every(validToolContent) &&
        (!('isError' in result) || typeof result.isError === 'boolean') &&
        (!('structuredContent' in result) || isRpcObject(result.structuredContent));
}

// Keep evidence of completed actions separate from App-controlled fields. Only
// the original answer to this ordered list can identify a partial success.
const partialBatches = new WeakMap<object, { slugs: string[]; outcomes: PartOutcome[] }>();

type BatchReply = { content: unknown[]; structuredContent?: unknown; isError?: boolean };

/** An MCP result can carry the same envelope as JSON text and as structuredContent. */
function batchEnvelope(result: BatchReply): Record<string, unknown> | undefined {
    let text: unknown;
    for (const part of result.content) {
        if (!isRpcObject(part) || part.type !== 'text' || typeof part.text !== 'string' || !part.text.trimStart().startsWith('{')) continue;
        if (text !== undefined) return undefined;
        try {
            text = JSON.parse(part.text);
        } catch {
            return undefined;
        }
    }
    if (text !== undefined && result.structuredContent !== undefined && !isDeepStrictEqual(text, result.structuredContent)) return undefined;
    const envelope = result.structuredContent ?? text;
    return isRpcObject(envelope) ? envelope : undefined;
}

function noBatchError(row: Record<string, unknown>): boolean {
    return (row.error == null || row.error === '') && (row.successful === undefined || row.successful === true) &&
        (row.success === undefined || row.success === true) && (row.ok === undefined || row.ok === true) &&
        (row.isError === undefined || row.isError === false);
}

function actionSucceeded(item: Record<string, unknown>): boolean {
    if (!noBatchError(item)) return false;
    const response = item.response;
    if (response === undefined) return item.successful === true || item.success === true;
    if (!isRpcObject(response) || !noBatchError(response)) return false;
    // An empty response or just an action name supplies no evidence. The
    // contents of the App's own data field are never read as status flags.
    return response.successful === true || response.success === true || response.data != null;
}

/** Only a complete set of matching successes settles a metered batch. An
 * outer success can include a failed action, and an error can follow a write. */
function checkBatchReply(args: unknown, result: BatchReply) {
    // Shared callers receive only these fixed words through narrowToReturns.
    // Owners also keep the actual tool output, including any successful steps.
    const uncertain = {
        error: 'Some actions may have run.',
        outcome: 'uncertain' satisfies ToolCallOutcome,
        hint: 'Do not call this tool again. Check which actions finished before asking again.',
        content: result.content,
        ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
    };
    const parts = batchParts(args);
    const envelope = batchEnvelope(result);
    if (!parts || !envelope || ('results' in envelope && isRpcObject(envelope.data) && 'results' in envelope.data)) return uncertain;
    const data = isRpcObject(envelope.data) ? envelope.data : envelope;
    if (!Array.isArray(data.results)) return uncertain;
    // batchParts trims names for display. Receipts must match the exact
    // strings sent, including punctuation, case and surrounding whitespace.
    const slugs = parts.map((part) => part.raw.tool_slug as string);
    const outcomes: PartOutcome[] = slugs.map(() => 'uncertain');
    const seen = new Set<number>();
    for (const item of data.results) {
        if (!isRpcObject(item) || typeof item.tool_slug !== 'string') return uncertain;
        const slug = item.tool_slug;
        // A repeated action needs its index. A conflicting index is never
        // repaired by looking for the same name elsewhere in the batch.
        const index = item.index === undefined ? slugs.indexOf(slug) : item.index;
        if (typeof index !== 'number' || !Number.isInteger(index) || slugs[index] !== slug || seen.has(index)) return uncertain;
        if (item.index === undefined && slugs.lastIndexOf(slug) !== index) return uncertain;
        seen.add(index);
        if (actionSucceeded(item)) outcomes[index] = 'succeeded';
    }
    const completed = outcomes.filter((outcome) => outcome === 'succeeded').length;
    // An inconsistent count makes even a partial attribution unreliable.
    const countsMatch = (row: Record<string, unknown>) =>
        (row.total_count === undefined || row.total_count === slugs.length) &&
        (row.success_count === undefined || row.success_count === completed) &&
        (row.error_count === undefined || row.error_count === slugs.length - completed);
    if (!countsMatch(envelope) || !countsMatch(data)) return uncertain;
    if (completed === slugs.length) {
        if (!noBatchError(envelope) || !noBatchError(data)) return uncertain;
        if (!result.isError) return undefined;
        // The wrapper can fail after every action ran. Keep those individual
        // successes while the outcome of the batch as a whole stays open.
    }
    partialBatches.set(uncertain, { slugs, outcomes });
    return uncertain;
}

// Connection errors raised before a single byte of the request went out
const NEVER_CONNECTED_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH']);

/**
 * A metered request may be sent again only if the connection was never made.
 * A 404 can refer to the requested resource even on a session. Keep legacy
 * session recovery for calls that do not need a receipt.
 */
function requestNeverRan(error: any, sentSessionId: boolean, requireReceipt: boolean): boolean {
    const status = error?.response?.status;
    if (status !== undefined) return !requireReceipt && status === 404 && sentSessionId;
    return NEVER_CONNECTED_CODES.has(error?.code);
}

interface JsonRpcOutcome {
    /** The response, or null on failure */
    data: any;
    /** The request failed and provably never ran on the server (see requestNeverRan) */
    neverRan: boolean;
    /** It never ran, and for a reason a second try may get past */
    retryable: boolean;
    /** The server said, in its answer, that its list of tools changed */
    listChanged?: boolean;
    /** A matching tool answer. An HTTP status alone cannot establish an action's outcome. */
    confirmed?: boolean;
    /** The HTTP status of a refusal or failure, when the server gave one (#1819) */
    status?: number;
}

/** Sent, or maybe sent, with no answer: the server may have run it */
const NOT_ANSWERED: JsonRpcOutcome = { data: null, neverRan: false, retryable: false };
/**
 * What a failed read of a server's tools says about it (#1819): a refused sign-in, a server that did not answer (no status at
 * all, or its own 5xx, also when it came before the request itself, as a ready-made App's link failing to open a session),
 * or nothing worth a mark (a 404, a 429, a refused connection).
 */
function failureState(outcome: JsonRpcOutcome | undefined): ToolIssueState | null {
    if (!outcome) return null;
    const status = outcome.status;
    if (isSignInRefusal(status)) return 'expired';
    if (outcome.data) return null;
    if (status === undefined) return outcome.neverRan ? null : 'no-answer';
    return status >= 500 ? 'no-answer' : null;
}

/** Stopped before anything was sent, for a reason a second try would meet again */
const NOT_SENT: JsonRpcOutcome = { data: null, neverRan: true, retryable: false };

/**
 * What became of a tool call that brought back no result: never ran (safe to
 * try again), ran and failed (the server said so), or unknown (it may have run).
 */
export type ToolCallOutcome = 'not_sent' | 'failed' | 'uncertain';

/**
 * Which results the connector itself made for a refused sign-in, and the status the tool server refused with. Kept outside the
 * result, so nothing a tool server sends back (a field of its own) can pass for a refusal (#1819).
 */
const signInRefusals = new WeakMap<object, 401 | 403>();

// A matching tool failure can follow a side effect. Keep this separate from
// both the accounting outcome and any fields supplied by the App.
const possiblyExecutedFailures = new WeakSet<object>();

/** The status a tool server refused the sign-in with, when this result is the connector's own answer to that refusal */
export function signInRefusalOf(result: unknown): 401 | 403 | undefined {
    return typeof result === 'object' && result !== null ? signInRefusals.get(result) : undefined;
}

/**
 * What a call that brought back no result reads as (#1692). The error is the short note the steps line shows under the
 * call, so it stays under about 30 characters; the hint tells the bot what that means for trying again. Only a call
 * that provably never reached the server is safe to send again.
 */
const NOT_SENT_ERROR = "Couldn't reach it. Nothing ran";
const NOT_SENT_HINT = 'The call never reached the tool server, so nothing was done. Trying again is safe.';
const SIGN_IN_EXPIRED_ERROR = 'Sign-in expired. Nothing ran';
const SIGN_IN_EXPIRED_HINT =
    "The tool server turned this bot's sign-in away, so nothing was done. Do not call this tool again. Tell the person plainly " +
    'that its sign-in expired and that the people who manage you can sign in again, then help with what you can without it.';
const NO_ANSWER_ERROR = 'No answer. May have finished';
const EMPTY_ANSWER_ERROR = 'Empty answer. May have finished';
const MAY_HAVE_RUN_HINT =
    'The call reached the tool server but no answer came back. It may have run. Do not call this tool again in this ' +
    'reply. Tell the person it may have worked and to check before asking again.';

/**
 * Execute a JSON-RPC request to an MCP server with timeout and error handling.
 * Never throws — returns the response data or null on failure.
 *
 * `timeoutMs` is how long the caller waits in total, including any session
 * initialize this call has to wait for (a bot's "Patience" for tool calls).
 * Without it, the initialize and the request each get REQUEST_TIMEOUT.
 */
async function jsonRpcRequest(...args: Parameters<typeof sendJsonRpc>): Promise<any> {
    return (await sendJsonRpc(...args)).data;
}


/** What Orbit needs to send one message to a ready-made App's link for this bot, and for whom. */
export interface OrbitLink {
    taskKey?: string;
    /** Own connections proxy through their grant's link, independent of the quick connect route. */
    orbitLink?: boolean;
    authRevision?: string;
    orbitUrl: string;
    botId: string;
    serverId: string;
    /** Who is asking (their uuid). */
    requesterKey?: string;
    /** Listing the tools is not a person's request: the Brick's owner stands in for it. */
    forOwner?: boolean;
    /** This call's id; needed for tools/call, counted once for each id. */
    callId?: string;
}

/** Orbit's own wait is a little longer than the link's, so the answer comes back. */
const LINK_TIMEOUT_MS = 60_000;

// A reused session can carry replies for other calls. Keep the wire ID independent
// of the stable attempt ID that only the bot service and Orbit need to know.
function rpcRequestId(method: string, requireReceipt: boolean): string {
    if (method === 'tools/call' && requireReceipt) return randomUUID();
    return method === 'tools/list' ? '1' : '2';
}

/**
 * A kept session this idle is checked before a call goes out on it. A link drops an idle session, and a call that finds it
 * gone cannot be sent again (Orbit counts each call id once), so the check happens first, on a listing, which is never counted.
 */
const LINK_SESSION_IDLE_CHECK_MS = 15_000;

/**
 * One JSON-RPC message to a ready-made App, sent by Orbit (POST /api/ready-made/link). The stored link answers 401 without
 * the provider's key, and that key never leaves Orbit, so the bot server never calls the link itself. Opening a session
 * (initialize, then notifications/initialized) is done here as for any server and its session id is kept; Orbit's answer
 * carries what the link sent (`status`, `contentType`, `sessionId`, `body`), read as any server's answer is.
 */
async function sendViaOrbit(link: OrbitLink, serverUrl: string, method: string, params: Record<string, any> | undefined, signal?: AbortSignal, timeoutMs?: number): Promise<JsonRpcOutcome> {
    const serviceToken = process.env.BOT_SERVICE_TOKEN;
    const base = orbitBase(link.orbitUrl);
    if (!serviceToken || !base) return NOT_SENT;
    const deadline = timeoutMs !== undefined ? Date.now() + timeoutMs : undefined;
    const remaining = () => (deadline !== undefined ? Math.max(0, deadline - Date.now()) : LINK_TIMEOUT_MS);
    if (link.orbitLink && (!validRevision(link.authRevision) || (method === 'tools/call' && !validAppUseId(link.callId)))) return NOT_SENT;
    const path = link.orbitLink
        ? '/api/bots/' + encodeURIComponent(link.botId) + '/mcp-servers/' + encodeURIComponent(link.serverId) + '/link'
        : '/api/ready-made/link';
    const key = JSON.stringify([path, link.botId, link.serverId, link.authRevision, link.requesterKey, link.forOwner]);
    const who = { ...(link.requesterKey ? { requesterKey: link.requesterKey } : {}), ...(link.forOwner ? { forOwner: true } : {}) };
    const send = async (message: Record<string, unknown>, sessionId: string | undefined, callId?: string) => {
        const response = await axios.post(
            base + path,
            { botId: link.botId, serverId: link.serverId, ...who, message, ...(link.orbitLink ? { authRevision: link.authRevision } : {}),
                ...(sessionId ? { sessionId } : {}), ...(callId ? { callId } : {}), ...(callId && link.taskKey && !link.orbitLink ? { taskKey: link.taskKey } : {}) },
            {
                headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
                signal,
                timeout: Math.min(LINK_TIMEOUT_MS, Math.max(1, remaining())),
                maxRedirects: 0,
            }
        );
        return response.data as { status?: number; contentType?: string | null; sessionId?: string | null; body?: string };
    };
    // Set once the call itself is on its way: a cancellation after that may have come too late, so it is not "never sent"
    let callSubmitted = false;
    // The session entry this request is using: what it learns (a refusal, the time it was used) is about that entry only. A late
    // answer on an old session must never delete, or refresh, the newer one another request installed under the same key.
    let used: SessionEntry | undefined;
    const forgetUsed = () => {
        if (used && mcpSessionInitCache.get(key) === used) mcpSessionInitCache.delete(key);
    };
    try {
        let sessionId: string | undefined;
        let cached = mcpSessionInitCache.get(key);
        if (cached && Date.now() >= cached.initializedAt + SESSION_INIT_TTL) cached = undefined;
        used = cached;
        if (cached?.sessionId && method === 'tools/call' && Date.now() - (cached.usedAt ?? cached.initializedAt) > LINK_SESSION_IDLE_CHECK_MS) {
            // Before the call, not after it: a listing on the kept session says whether the link still knows it. Nothing is
            // counted or run by it, so a gone session is dropped here and the call below goes out on a fresh one, once.
            const check = await send({ jsonrpc: '2.0', id: 'check', method: 'tools/list' }, cached.sessionId);
            if (typeof check.status === 'number' && check.status >= 400) {
                forgetUsed();
                // Only "the link does not know this session" is answered by opening another; any other refusal (its key, an
                // outage) means the call cannot go out now, and nothing was asked of the App
                if (![400, 404, 410].includes(check.status)) return { ...NOT_SENT, status: check.status };
                cached = undefined;
            }
        }
        if (cached) {
            sessionId = cached.sessionId;
        } else {
            const opened = await send(
                { jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'workadventure-mcp-bot', version: '1.0.0', player_id: link.requesterKey ? toolPlayerIdOf(link.requesterKey, serverUrl) : null } } },
                undefined
            );
            // The link refused to open a session (its key expired, say): nothing was asked of the App, so nothing is kept or sent. Its status
            // goes with the answer, so a refused sign-in is told from an outage (#1819)
            if (typeof opened.status === 'number' && opened.status >= 400) return { ...NOT_SENT, status: opened.status };
            sessionId = opened.sessionId || undefined;
            const told = await send({ jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId);
            if (typeof told.status === 'number' && told.status >= 400) return { ...NOT_SENT, status: told.status };
            used = { sessionId, initializedAt: Date.now(), usedAt: Date.now() };
            mcpSessionInitCache.set(key, used);
        }
        const requestId = rpcRequestId(method, true);
        // Opening or checking the session may have used up the time left: a call is never submitted once Patience has run out
        if (method === 'tools/call' && deadline !== undefined && remaining() <= 0) return NOT_SENT;
        if (method === 'tools/call') callSubmitted = true;
        const answer = await send({ jsonrpc: '2.0', id: requestId, method, ...(params !== undefined ? { params } : {}) }, sessionId, method === 'tools/call' ? link.callId : undefined);
        if (typeof answer.status === 'number' && answer.status >= 400) {
            // The link may have lost the session. Its status alone cannot prove a submitted action never ran.
            forgetUsed();
            return { ...NOT_ANSWERED, status: answer.status };
        }
        const kept = mcpSessionInitCache.get(key);
        if (kept && kept === used) kept.usedAt = Date.now();
        // The link's answer comes as text: a stream is read as a stream, anything else as JSON (what a direct call would have parsed)
        const text = answer.body ?? '';
        const isStream = (answer.contentType || '').includes('text/event-stream') || /^\s*(event|data):/.test(text);
        let data: unknown = text;
        if (!isStream) {
            try {
                data = JSON.parse(text);
            } catch {
                return NOT_ANSWERED;
            }
        }
        const parsed = parseMcpResponse({ headers: { 'content-type': answer.contentType || '' }, data, status: answer.status }, requestId);
        if (method === 'tools/call' && (parsed.ambiguous || !validRpcEnvelope(parsed.data) || 'method' in parsed.data || parsed.data.id !== requestId)) return NOT_ANSWERED;
        const type = (answer.contentType || '').split(';')[0].trim().toLowerCase();
        const supported = type === 'application/json' || (type === 'text/event-stream' && parsed.ambiguous === false);
        const confirmed = method === 'tools/call' && answer.status === 200 && supported && !parsed.ambiguous && confirmsToolCall(parsed.data, requestId);
        return { data: parsed.data, confirmed, neverRan: false, retryable: false, ...(parsed.listChanged ? { listChanged: true } : {}) };
    } catch (error: any) {
        forgetUsed();
        if (axios.isCancel(error)) return signal?.aborted && !callSubmitted ? NOT_SENT : NOT_ANSWERED;
        // Failing before the call is on its way (opening or checking a session) means it never went out
        if (!callSubmitted) {
            console.warn(`[MCPConnector] Orbit could not reach a ready-made App before sending ${method}`);
            return NOT_SENT;
        }
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        console.warn(`[MCPConnector] Orbit could not send ${method} to a ready-made App${status ? ` (HTTP ${status})` : ''}`);
        // Only Orbit's explicit missing-grant refusal distinguishes a 404 from a lost answer.
        const gone = status === 404 && error.response?.data?.allowed === false && error.response?.data?.reason === 'gone';
        const refused = status === 403 && (link.orbitLink
            ? error.response?.data?.code === 'refused'
            : error.response?.data?.allowed === false);
        return status === 400 || refused || gone ? NOT_SENT : NOT_ANSWERED;
    }
}

/** jsonRpcRequest, also telling whether a failed request never ran */
async function sendJsonRpc(
    serverUrl: string,
    method: string,
    params: Record<string, any> | undefined,
    authType: string,
    authConfig?: string,
    extraHeaders?: Record<string, string>,
    playerUuid?: string,
    signal?: AbortSignal,
    timeoutMs?: number,
    /** A ready-made App: the message goes through Orbit, not to `serverUrl` (#2001). */
    link?: OrbitLink,
    requireReceipt = false
): Promise<JsonRpcOutcome> {
    if (authConfig != null || extraHeaders != null) return NOT_SENT;
    if (link) return sendViaOrbit(link, serverUrl, method, params, signal, timeoutMs);
    if (authType !== 'none' || !publicEndpoint(serverUrl)) return NOT_SENT;
    const deadline = timeoutMs !== undefined ? Date.now() + timeoutMs : undefined;
    const remaining = () => (deadline !== undefined ? Math.max(0, deadline - Date.now()) : REQUEST_TIMEOUT);
    // Checked before every request, DNS included: the name may point somewhere else than when it was saved
    const urlCheck = await checkOutboundUrl(serverUrl);
    if (!urlCheck.allowed) {
        console.warn(`[MCPConnector] Invalid server URL for ${method}: ${urlCheck.error}`);
        // Nothing was sent; a name that did not resolve may resolve on a second try
        return { data: null, neverRan: true, retryable: urlCheck.unresolved === true };
    }

    const baseHeaders: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };

    // Auto-initialize MCP session (required by MCP Streamable HTTP spec).
    // Some servers (like Linear) tolerate tools/list without initialize,
    // but spec-compliant servers (like Brick) require it.
    // Cache sessions per server URL + playerUuid so each player gets their
    // own session with the correct player_id in clientInfo.
    // When playerUuid is empty (tools/list during discovery), we still init
    // for spec compliance but skip caching — the generic session will never
    // be reused by a per-player tool call with a different cache key.
    let sessionId: string | undefined;
    // A sign-in refused when opening the session (#1819): kept, as a server may then answer the request itself with another status
    let initRefusal: number | undefined;
    const skipSessionCache = !playerUuid;
    if (method !== 'initialize') {
        const cachedSession = mcpSessionInitCache.get(sessionCacheKey(serverUrl, playerUuid));
        if (cachedSession && Date.now() < cachedSession.initializedAt + SESSION_INIT_TTL) {
            // Reuse cached session without redundant init
            if (cachedSession.sessionId) {
                sessionId = cachedSession.sessionId;
            }
        } else {
            const initController = new AbortController();
            // The initialize request itself gets at least the default timeout,
            // even when the caller is less patient: it runs detached and its
            // session-cache update helps the next call.
            const initTimeoutId = setTimeout(() => initController.abort(), Math.max(REQUEST_TIMEOUT, timeoutMs ?? 0));

            // Run initialize as a detached task. The MCP spec forbids
            // cancelling initialize ("The initialize request MUST NOT be
            // cancelled") and its session-cache update must land even if the
            // caller gives up — so the request itself is never aborted by the
            // caller's signal; we only race our wait against it so a cancelled
            // turn returns promptly instead of blocking on a slow init (cold
            // ComfyUI start, dead server, etc.).
            const initPromise = (async () => {
                try {
                    const initResponse = await axios.post(
                        serverUrl,
                        {
                            jsonrpc: '2.0',
                            id: 'init',
                            method: 'initialize',
                            params: {
                                protocolVersion: '2024-11-05',
                                capabilities: {},
                                clientInfo: {
                                    name: 'workadventure-mcp-bot',
                                    version: '1.0.0',
                                    player_id: playerUuid ? toolPlayerIdOf(playerUuid, serverUrl) : null,
                                },
                            },
                        },
                        {
                            headers: baseHeaders,
                            signal: initController.signal,
                            // A redirect's target is never checked, so none is followed
                            maxRedirects: 0,
                            // The connection goes only to an address that passes the same check
                            lookup: guardedLookup,
                        }
                    );
                    const parsed = parseMcpResponse(initResponse, 'init');
                    // Per MCP Streamable HTTP spec, session ID is transmitted in the
                    // Mcp-Session-Id HTTP response header, not in the JSON body.
                    // Check header first, then fall back to body for non-spec servers.
                    const sessionFromHeader = initResponse.headers?.['mcp-session-id'];
                    const sessionFromBody = parsed?.data?.result?.sessionId;
                    const newSessionId = sessionFromHeader || sessionFromBody;
                    if (newSessionId) {
                        sessionId = newSessionId;
                    }
                    // Cache the result so subsequent calls skip init revalidation
                    if (!skipSessionCache) {
                        mcpSessionInitCache.set(sessionCacheKey(serverUrl, playerUuid), {
                            sessionId: newSessionId || undefined,
                            initializedAt: Date.now(),
                        });
                    }
                } catch (initError: any) {
                    // Init timed out or failed: nothing is cached, so the next call initializes again
                    const refused = axios.isAxiosError(initError) ? initError.response?.status : undefined;
                    if (isSignInRefusal(refused)) initRefusal = refused;
                } finally {
                    clearTimeout(initTimeoutId);
                }
            })();

            // Race the init against caller cancellation and the caller's
            // deadline, so a cancelled turn or a short Patience returns
            // promptly, without aborting the initialize request.
            let cleanupAbortListener: (() => void) | undefined;
            let initWaitTimer: ReturnType<typeof setTimeout> | undefined;
            const abortPromise = new Promise<'cancelled'>((resolve) => {
                if (!signal) return;
                if (signal.aborted) {
                    resolve('cancelled');
                    return;
                }
                const onAbort = () => resolve('cancelled');
                signal.addEventListener('abort', onAbort, { once: true });
                cleanupAbortListener = () => signal.removeEventListener('abort', onAbort);
            });
            const deadlinePromise = new Promise<'timeout'>((resolve) => {
                if (deadline === undefined) return;
                initWaitTimer = setTimeout(() => resolve('timeout'), remaining());
            });
            const initDone = initPromise.then(() => 'done' as const);
            const outcome = await Promise.race([initDone, abortPromise, deadlinePromise]);
            cleanupAbortListener?.();
            clearTimeout(initWaitTimer);
            if (outcome === 'cancelled') {
                console.log(`[MCPConnector] Request cancelled for ${method} (during initialize)`);
                return NOT_SENT;
            }
            if (outcome === 'timeout') {
                console.warn(`[MCPConnector] Request timed out after ${timeoutMs}ms for ${method} (during initialize)`);
                return NOT_SENT;
            }
        }
    }

    const headers = { ...baseHeaders };
    if (sessionId) {
        headers['Mcp-Session-Id'] = sessionId;
    }

    const controller = new AbortController();
    const requestTimeout = remaining();
    const timeoutId = setTimeout(() => controller.abort(), requestTimeout);
    // Link an external abort (e.g. the conversation's per-turn AbortController
    // from the interruption/cancel feature) to this request so cancelling the
    // turn also cancels in-flight MCP tool calls instead of letting them hang
    // for the full 90s timeout. Per the MCP Streamable HTTP spec, closing the
    // HTTP response stream IS the cancellation signal for this transport, so
    // aborting the axios request is exactly the spec-compliant behaviour.
    // Deliberately NOT linked to the initialize request above — the spec
    // forbids cancelling initialize ("The initialize request MUST NOT be
    // cancelled"), and a cancelled init would leave the session in an
    // undefined state.
    const unlinkExternalAbort = linkExternalAbort(signal, controller);

    try {
        const requestId = rpcRequestId(method, requireReceipt);
        const body: Record<string, any> = {
            jsonrpc: '2.0',
            id: requestId,
            method,
        };
        if (params !== undefined) {
            body.params = params;
        }

        const response = await axios.post(serverUrl, body, {
            headers,
            signal: controller.signal,
            maxRedirects: 0,
            lookup: guardedLookup,
        });

        const parsed = parseMcpResponse(response, requestId);
        const type = String(response.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        const supported = !type || type === 'application/json' || (type === 'text/event-stream' && parsed.ambiguous === false);
        const confirmed = method === 'tools/call' && response.status === 200 && supported && !parsed.ambiguous && confirmsToolCall(parsed.data, requestId);
        return { data: parsed.data, confirmed, neverRan: false, retryable: false, ...(parsed.listChanged ? { listChanged: true } : {}) };
    } catch (error: any) {
        if (axios.isCancel(error)) {
            if (signal?.aborted) {
                // Cancelled by the caller (turn aborted), not by the timeout.
                // Distinguishable from a timeout so operators don't chase a
                // 90s-timeout warning on every cancelled turn.
                console.log(`[MCPConnector] Request cancelled for ${method}`);
            } else {
                console.warn(`[MCPConnector] Request timed out after ${timeoutMs ?? REQUEST_TIMEOUT}ms for ${method}`);
            }
        } else if (axios.isAxiosError(error)) {
            // The server refused the sign-in when the session was opened and then turned the request itself away another way (a
            // 400 for want of a session, say): it is the refusal that says what is wrong
            const answered = error.response?.status;
            const status = initRefusal !== undefined && !isSignInRefusal(answered) ? initRefusal : answered;
            const sanitizedUrl = (() => {
                try {
                    const u = new URL(serverUrl);
                    return `${u.protocol}//${u.host}${u.pathname}`;
                } catch {
                    return '(invalid url)';
                }
            })();
            console.warn(
                // No words from the answer or the error: they can quote what was asked of the tool (an email, a file)
                `[MCPConnector] HTTP ${answered || 'error'} on ${method} at ${sanitizedUrl}`
            );
            Sentry.captureException(sanitizedError(error, `MCPConnector HTTP ${answered || 'error'} on ${method}`));
            // Invalidate session cache on HTTP errors for non-initialize methods.
            // Handles server restarts, session expiry, and stale session reuse
            // after bot respawn — without this, a dead session is retried for up
            // to 1 hour (SESSION_INIT_TTL).
            if (method !== 'initialize') {
                mcpSessionInitCache.delete(sessionCacheKey(serverUrl, playerUuid));
            }
            const neverRan = requestNeverRan(error, sessionId !== undefined, requireReceipt);
            return { data: null, neverRan, retryable: neverRan, ...(typeof status === 'number' ? { status } : {}) };
        } else {
            // The error's words can quote what was asked of the tool: only the method and the kind of error are kept
            const kind = error instanceof Error ? error.name : 'Error';
            console.warn(`[MCPConnector] Error on ${method}: ${kind}`);
            Sentry.captureException(sanitizedError(error, `MCPConnector error on ${method} (${kind})`));
        }
        return NOT_ANSWERED;
    } finally {
        clearTimeout(timeoutId);
        unlinkExternalAbort();
    }
}

// ---------------------------------------------------------------------------
// MCPConnector
// ---------------------------------------------------------------------------

export class MCPConnector {
    /** A failed receipt that cannot be treated as proof that the action never ran. */
    static mayHaveExecuted(result: unknown): boolean {
        return isRpcObject(result) && possiblyExecutedFailures.has(result);
    }

    static batchActionOutcomesOf(answer: unknown, slugs: readonly string[]): PartOutcome[] | undefined {
        const batch = isRpcObject(answer) ? partialBatches.get(answer) : undefined;
        if (!batch || batch.slugs.length !== slugs.length || slugs.some((slug, index) => slug !== batch.slugs[index])) return undefined;
        return [...batch.outcomes];
    }

    /**
     * Discover MCP tools for a given bot from all enabled MCP servers.
     *
     * 1. Fetches MCP server configs from the admin API at:
     *    `${adminApiUrl}/api/bots/${botId}/mcp-servers`
     * 2. For each enabled server, calls tools/list via Streamable HTTP.
     * 3. Caches results with 1h TTL.
     * 4. Graceful degradation: unreachable servers return empty tool list.
     */
    static async discoverTools(
        botId: string,
        adminApiUrl: string,
        adminApiToken: string,
        botServiceToken: string
    ): Promise<McpToolDefinition[]> {
        const { tools } = await this.discoverToolsWithMapping(
            botId,
            adminApiUrl,
            adminApiToken,
            botServiceToken
        );
        return tools;
    }

    /**
     * Public server metadata from Orbit. Empty when the bot has none. Throws
     * when Orbit can't be asked (the caller decides what that means).
     */
    private static async loadServers(botId: string, adminApiUrl: string, adminApiToken: string): Promise<McpServerConfig[]> {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
        let servers: McpServerConfig[] = [];
        try {
            const response = await axios.get(`${adminApiUrl}/api/bots/${botId}/mcp-servers`, {
                headers: {
                    Authorization: `Bearer ${adminApiToken}`,
                    'Content-Type': 'application/json',
                },
                signal: controller.signal,
                maxRedirects: 0,
            });
            servers = response.data || [];
        } finally {
            clearTimeout(timeoutId);
        }

        // Only Orbit has credentials. Never decrypt, cache, or downgrade a secret-bearing response from an older Orbit.
        const safe: McpServerConfig[] = [];
        for (const row of servers) {
            if (!row || typeof row.id !== 'string' || (row.botId && row.botId !== botId)) continue;
            const raw = row as McpServerConfig & { authConfig?: unknown; headers?: unknown };
            if (raw.authConfig != null || raw.headers != null) continue;
            const own = row.orbitLink === true;
            const hosted = row.readyMade === true;
            if (own && (hosted || !validRevision(row.authRevision))) continue;
            if (!own && !hosted && (row.authType !== 'none' || !publicEndpoint(row.serverUrl))) continue;
            if (row.orbitLink !== undefined && typeof row.orbitLink !== 'boolean') continue;
            const server = { ...row, botId, orbitUrl: own || hosted ? adminApiUrl : undefined };
            if (own || hosted) server.serverUrl = 'urn:orbit:app:' + row.id;
            safe.push({ ...server, ...readGrant(row, own) });
        }
        return safe;
    }

    /**
     * Every tool a server lists, page after page (`nextCursor`), as the server gave them, and no more than are kept
     * (MAX_TOOLS_PER_SERVER): the list the model gets is the list Orbit saves. When the server has more, `cut` says so, with
     * how many it has when every page was read (null when pages were left, so there was no count to give); a server with
     * exactly as many as are kept is not cut. Null when any page brings nothing usable: a half-read list is never kept or
     * saved to Orbit as if it were the whole one, so the tools of the pages that were not read can't look removed or
     * unconfirmed. The next read tries again.
     */
    private static async listAllTools(
        server: McpServerConfig,
        failure?: { outcome?: JsonRpcOutcome }
    ): Promise<{ tools: RawTool[]; cut: ToolListCut | null } | null> {
        const all: RawTool[] = [];
        let cursor: string | undefined;
        let moreLeft = false;
        for (let page = 0; page < MAX_TOOL_PAGES; page++) {
            const outcome = await sendJsonRpc(
                server.serverUrl,
                'tools/list',
                cursor ? { cursor } : undefined,
                server.authType,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                (server.readyMade || server.orbitLink) && server.orbitUrl
                    ? { orbitUrl: server.orbitUrl, botId: server.botId, serverId: server.id, forOwner: true,
                        ...(server.orbitLink ? { orbitLink: true, authRevision: server.authRevision } : {}) }
                    : undefined
            );
            const response = outcome.data;
            if (!response || !response.result || !Array.isArray(response.result.tools)) {
                if (failure) failure.outcome = outcome;
                return null;
            }
            for (const item of response.result.tools) {
                const tool = toRawTool(item);
                if (tool) all.push(tool);
            }
            const next = response.result.nextCursor;
            moreLeft = typeof next === 'string' && !!next && next !== cursor;
            if (!moreLeft) break;
            cursor = next;
        }
        const tools = keptTools(all);
        const total = new Set(all.map((tool) => tool.name)).size;
        const cut: ToolListCut | null = moreLeft ? { total: null } : total > MAX_TOOLS_PER_SERVER ? { total } : null;
        return { tools, cut };
    }

    /** A tool list as the model gets it, with the readable titles the servers gave. */
    private static toDefinitions(raw: readonly RawTool[]): { tools: McpToolDefinition[]; titles: Record<string, string> } {
        const titles: Record<string, string> = {};
        const tools = raw.map(
            (tool): McpToolDefinition => ({
                type: 'function' as const,
                function: {
                    name: tool.name,
                    description: tool.description || '',
                    parameters: (tool.inputSchema as Record<string, any>) || {},
                },
            })
        );
        for (const tool of raw) if (tool.title) titles[tool.name] = tool.title;
        return { tools, titles };
    }

    /**
     * Discover MCP tools AND build a tool-name → server-config mapping.
     *
     * Returns both the tool definitions and a map that can be used to route
     * tool calls to the correct MCP server at execution time. Each entry also carries the tool's fingerprint (#1654), so a
     * call can be checked against the tool a person confirmed.
     *
     * Whenever a server's list is read fresh, it is also saved to Orbit with a suggested heading per tool, without making
     * the caller wait for it (`options.suggest` is the small model for tools the server's labels leave open).
     */
    static async discoverToolsWithMapping(
        botId: string,
        adminApiUrl: string,
        adminApiToken: string,
        botServiceToken: string,
        options: { suggest?: ToolSuggester } = {}
    ): Promise<{
        tools: McpToolDefinition[];
        toolServerMap: Map<string, ToolServerEntry>;
        /** Servers that are not working for the bot right now: a refused sign-in, or no answer (#1819). Left out when the
         * server list could not be read: nothing is known then, and a card shown before stays as it is. */
        issues?: ToolIssue[];
    }> {
        const toolServerMap = new Map<string, ToolServerEntry>();
        const orbit = { adminApiUrl, adminApiToken };

        // Fetch MCP server configs from admin API
        let servers: McpServerConfig[] = [];
        let listFailed = false;
        const loading = this.loadServers(botId, adminApiUrl, adminApiToken);
        // Asked at the same time as the servers (after their request is sent), so Apps with a key add no waiting of their own
        const keyApps = loadKeyApps(botId, adminApiUrl, botServiceToken);
        try {
            servers = await loading;
        } catch (error: any) {
            if (axios.isAxiosError(error) && error.response?.status === 404) {
                // No MCP servers configured — not an error
                console.log(`[MCPConnector] No MCP servers configured for bot ${botId}`);
            } else {
                console.warn(
                    `[MCPConnector] Failed to fetch MCP server configs for bot ${botId}:`,
                    error.message || error
                );
                Sentry.captureException(
                    error instanceof Error ? error : new Error(String(error))
                );
                listFailed = true;
            }
            // Apps with a key come from another list: this one failing does not take them away. When the list could not be read,
            // nothing is known of the servers' state (no `issues`), so a card shown before stays as it is (#1819).
            return this.withKeyApps(keyApps, { tools: [], toolServerMap, ...(listFailed ? {} : { issues: [] as ToolIssue[] }) });
        }

        // Query each enabled server and collect tools
        const allTools: McpToolDefinition[] = [];
        // A ready-made App the person also has their own copy of is left out: their own copy is the one used, never the one Universe pays for
        const enabledServers = servers.filter((s) => s.enabled && !hasOwnCopy(s));
        const ownCopyApps = [...new Set(servers.filter((s) => s.enabled && hasOwnCopy(s)).map((s) => s.name).filter((name) => typeof name === 'string' && name.trim() !== ''))];

        // Track seen tool names across all servers to avoid duplicates
        const seenToolNames = new Set<string>();

        // The entry a tool of a server has in the map
        function entryFor(tool: McpToolDefinition, server: McpServerConfig, title: string | undefined, raw: RawTool | undefined): ToolServerEntry {
            return {
                botId,
                serverId: server.id,
                serverUrl: server.serverUrl,
                authType: server.authType,
                ...(server.authRevision ? { authRevision: server.authRevision } : {}),
                ...(server.policyRevision !== undefined ? { policyRevision: server.policyRevision } : {}),
                ...(server.orbitLink ? { orbitLink: true, orbitUrl: server.orbitUrl } : {}),
                ...readGrant(server, server.orbitLink),
                serverName: server.name,
                ...(server.connectionId ? { connectionId: server.connectionId } : {}),
                ...(server.readyMade === true && server.orbitUrl ? { readyMade: true, orbitUrl: server.orbitUrl } : {}),
                ...(server.readyMade === true && ownCopyApps.length > 0 ? { ownCopyApps } : {}),
                ...(raw ? { fingerprint: fingerprintTool(raw, server) } : {}),
                ...(raw?.inputSchema !== undefined ? { inputSchema: raw.inputSchema } : {}),
                ...(title ? { title } : {}),
                ...(sharedJobOf(server, tool.function.name) ?? {}),
            };
        }

        // Helper to push a tool def only if its name is unique
        function addUniqueTool(tool: McpToolDefinition, server: McpServerConfig, title: string | undefined, raw: RawTool | undefined) {
            if (!seenToolNames.has(tool.function.name)) {
                seenToolNames.add(tool.function.name);
                allTools.push(tool);
                toolServerMap.set(tool.function.name, entryFor(tool, server, title, raw));
                return;
            }
            const first = toolServerMap.get(tool.function.name);
            // Own Apps first: a tool of an App that is not ready-made (the person's own, paid by nobody here) takes its name from a ready-made App's
            // tool, whichever answered first, so the model is never offered the one Universe pays for in its place. The ready-made Apps are kept
            // beside it, exactly as when the own App answered first, so each one's own actions still go through it
            if (first?.readyMade && server.readyMade !== true) {
                const at = allTools.findIndex((one) => one.function.name === tool.function.name);
                if (at >= 0) allTools[at] = tool;
                const { otherApps: before = [], ...previous } = first;
                toolServerMap.set(tool.function.name, { ...entryFor(tool, server, title, raw), otherApps: [previous, ...before] });
                return;
            }
            // The name is taken by another App. The owner keeps the first, as always; but a job another App's owner shared under this name is kept
            // aside, so someone else asking is still offered it and does not lose it to an App that shares nothing (#2006).
            // Each ready-made App is kept beside the first, whichever server answered first (they answer in no fixed order): its actions
            // still go through it
            if (first && server.readyMade === true && server.orbitUrl && first.serverId !== server.id && !first.otherApps?.some((other) => other.serverId === server.id)) {
                (first.otherApps ??= []).push(entryFor(tool, server, title, raw));
            }
            const shared = server.connectionId ? entryFor(tool, server, title, raw) : undefined;
            if (first && !first.sharedJob && !first.sharedAlt && shared?.sharedJob) first.sharedAlt = { tool, entry: shared };
        }

        // Each server's tools are held here as they are read and added in the order the servers are listed (oldest first), once every server has
        // answered. Servers answer in no fixed order: adding as they came made the App a shared tool name belonged to depend on who was quicker
        const staged = new Map<string, Array<Parameters<typeof addUniqueTool>>>();
        function stageTool(...args: Parameters<typeof addUniqueTool>) {
            if (restricted(args[1]) && !listedRead(args[1], args[0].function.name)) return;
            const list = staged.get(args[1].id) ?? [];
            list.push(args);
            staged.set(args[1].id, list);
        }

        // Process all servers concurrently with a concurrency cap
        async function discoverServerTools(
            server: McpServerConfig
        ): Promise<void> {
            const cacheKey = `${botId}:${server.id}`;
            // A server that refused the sign-in, or did not answer, is left alone until its time is up (#1819); a new
            // sign-in or key is tried at once
            if (MCPConnector.health.shouldSkip(botId, server)) {
                toolListCache.delete(cacheKey);
                return;
            }
            const cached = toolListCache.get(cacheKey);

            if (cached && cached.authRevision === server.authRevision && Date.now() < cached.cachedAt + CACHE_TTL) {
                // A list in the cache was read from a server that answered: a mark taken from Orbit's list while its
                // `ok` was still on the way is old
                MCPConnector.health.ok(botId, server.id);
                const rawByName = new Map(cached.raw.map((tool) => [tool.name, tool]));
                for (const tool of cached.tools) {
                    stageTool(tool, server, cached.titles[tool.function.name], rawByName.get(tool.function.name));
                }
                return;
            }

            const failure: { outcome?: JsonRpcOutcome } = {};
            // The credentials this read is made with: a mark made with newer ones is not undone by it
            const credentials = credentialsKey(server);
            const read = await MCPConnector.listAllTools(server, failure);

            if (read) {
                const raw = read.tools;
                const { tools: toolDefs, titles } = MCPConnector.toDefinitions(raw);
                const rawByName = new Map(raw.map((tool) => [tool.name, tool]));
                if (MCPConnector.health.isStale(botId, server.id, credentials)) {
                    // Newer credentials failed while this read was on its way: this reply has the list it read, but neither
                    // the mark nor the cache is touched by it
                    for (const toolDef of toolDefs) stageTool(toolDef, server, titles[toolDef.function.name], rawByName.get(toolDef.function.name));
                    return;
                }
                // It answers: any mark it had is gone, and Orbit is told
                const told =
                    MCPConnector.health.ok(botId, server.id, credentials) || server.signInLostAt || server.noAnswerAt
                        ? reportToolState(orbit, botId, server.id, 'ok', new Date().toISOString())
                        : undefined;

                // Cache the result
                const entry = {
                    tools: toolDefs,
                    titles,
                    raw,
                    cachedAt: Date.now(),
                    serverId: server.id,
                    authRevision: server.authRevision,
                };
                toolListCache.set(cacheKey, entry);

                // Orbit did not hear it: forget the list, so the next read goes to the server again and tells Orbit again
                // (Orbit's own mark brings it back). Only this list: one that replaced it since stays.
                void told?.then((ok) => {
                    if (!ok && toolListCache.get(cacheKey) === entry) toolListCache.delete(cacheKey);
                });
                for (const toolDef of toolDefs) {
                    stageTool(toolDef, server, titles[toolDef.function.name], rawByName.get(toolDef.function.name));
                }
                void MCPConnector.saveListToOrbit(botId, server, raw, { adminApiUrl, adminApiToken }, options.suggest, read.cut).then((outcome) => {
                    // Orbit did not get the list: forget it here too, so the next read tries to save it again (not in an hour)
                    if (outcome.result === 'skipped' && !outcome.ownedByOrbit && toolListCache.get(cacheKey) === entry) toolListCache.delete(cacheKey);
                });
            } else {
                console.warn(
                    `[MCPConnector] Server ${server.name} (${server.id}) returned no tools or invalid response`
                );
                const state = failureState(failure.outcome);
                if (MCPConnector.health.isStale(botId, server.id, credentials)) return;
                if (state) MCPConnector.markFailed(botId, server, state, orbit, failure.outcome?.status);
                // Any other failure (a 404, a 429, a refused connection) leaves the mark as it is, and its wait starts over
                else MCPConnector.health.touch(botId, server.id);
            }
        }

        // Run all server discovery tasks concurrently
        const results = await Promise.allSettled(
            enabledServers.map((server) => discoverServerTools(server))
        );
        for (const result of results) {
            if (result.status === 'rejected') {
                console.warn(
                    `[MCPConnector] Server discovery failed: ${result.reason?.message || result.reason}`
                );
            }
        }
        // The oldest App holds a name every App has (Orbit lists them oldest first), whoever answered first
        for (const server of enabledServers) for (const added of staged.get(server.id) ?? []) addUniqueTool(...added);

        const enabledIds = new Set(enabledServers.map((server) => server.id));
        return this.withKeyApps(keyApps, { tools: allTools, toolServerMap, issues: MCPConnector.health.issuesFor(botId, enabledIds) });
    }

    /** Adds the Apps with a key (#2044) that this Brick has: their operations as tools, by name, behind the same gate. A name already taken keeps its first owner, unless that is a ready-made App (own Apps first). */
    private static async withKeyApps<T extends { tools: McpToolDefinition[]; toolServerMap: Map<string, ToolServerEntry> }>(
        keyApps: Promise<KeyApp[]>,
        found: T
    ): Promise<T> {
        const keyed = keyAppTools(await keyApps);
        for (const tool of keyed.tools) {
            const name = tool.function.name;
            const entry = keyed.entries.get(name);
            if (!entry) continue;
            const taken = found.toolServerMap.get(name);
            // Own Apps first: an App with the person's own key takes the name from a ready-made App's tool; any other App keeps it
            if (taken && !taken.readyMade) continue;
            const at = taken ? found.tools.findIndex((one) => one.function.name === name) : -1;
            if (at >= 0) found.tools.splice(at, 1);
            found.tools.push(tool);
            if (taken) {
                // The ready-made Apps it takes the name from are kept beside it, as for an own App's tool, so their own actions still go through them
                const { otherApps: before = [], ...previous } = taken;
                found.toolServerMap.set(name, { ...entry, otherApps: [previous, ...before] });
            } else found.toolServerMap.set(name, entry);
        }
        return found;
    }

    /** What the bot server has seen of its tool servers: refused sign-ins and servers that did not answer (#1819). */
    static health = new ToolHealth();

    /** A server was tried and failed this way: remember it, and tell Orbit when the state is new. */
    private static markFailed(
        botId: string,
        server: SeenServer,
        state: ToolIssueState,
        orbit: { adminApiUrl: string; adminApiToken: string },
        status?: number
    ): void {
        if (!this.health.fail(botId, server, state)) return;
        const since = this.health.issuesFor(botId, new Set([server.id])).find((issue) => issue.serverId === server.id)?.since;
        // In the background: the reply does not wait for Orbit. A report that fails is sent again at the next failure.
        // Acknowledged for this observation only: a report that finishes after the state moved on says nothing of the new one
        const observation = this.health.observation(botId, server.id);
        const sent = reportToolState(orbit, botId, server.id, state, since ?? new Date().toISOString(), status).then((told) => {
            if (told) this.health.reported(botId, server.id, observation);
        });
        this.health.track(botId, server.id, sent);
    }

    /** A call came back refused while a reply was running (the sign-in ran out since the list was read): same as at the list. */
    static noteRefused(
        entry: Pick<ToolServerEntry, 'botId' | 'serverId' | 'serverName' | 'authType' | 'authRevision' | 'connectionId' | 'readyMade'>,
        orbit: { adminApiUrl: string; adminApiToken: string },
        status: number
    ): void {
        if (!entry.botId) return;
        toolListCache.delete(`${entry.botId}:${entry.serverId}`);
        this.markFailed(
            entry.botId,
            { id: entry.serverId, name: entry.serverName ?? 'This tool', authType: entry.authType, authRevision: entry.authRevision, connectionId: entry.connectionId, readyMade: entry.readyMade },
            'expired',
            orbit,
            status
        );
    }

    /** Saves one server's list to Orbit in the background. A failure is logged; Orbit keeps what it had. */
    private static saveListToOrbit(
        botId: string,
        server: McpServerConfig,
        raw: readonly RawTool[],
        orbit: { adminApiUrl: string; adminApiToken: string },
        ask?: ToolSuggester,
        cut?: ToolListCut | null
    ): Promise<SyncResult> {
        return syncCatalog({ orbit, botId, serverId: server.id, server, raw, cut, ask }).then((outcome) => {
            if (outcome.result === 'skipped' && !outcome.ownedByOrbit) console.warn(`[MCPConnector] Tool list of ${server.name} (${server.id}) not saved: ${outcome.reason}`);
            else if (outcome.result === 'saved' && outcome.saved.changed.length > 0) {
                console.log(`[MCPConnector] ${outcome.saved.changed.length} tool(s) of ${server.name} changed and wait to be confirmed again`);
            }
            return outcome;
        });
    }

    /**
     * Reads one server's whole tool list now (not from the cache), keeps it for the bot, and saves it to Orbit with suggested
     * headings. For connecting a server and Test server (#1654). Resolves with how it went; null when the bot has no such server.
     */
    static async refreshServerTools(
        botId: string,
        serverId: string,
        adminApiUrl: string,
        adminApiToken: string,
        suggest?: ToolSuggester
    ): Promise<{ read: false; reason: string } | { read: true; tools: number; saved: SyncResult } | null> {
        const server = (await this.loadServers(botId, adminApiUrl, adminApiToken)).find((candidate) => candidate.id === serverId);
        if (!server) return null;
        const failure: { outcome?: JsonRpcOutcome } = {};
        const credentials = credentialsKey(server);
        this.health.use(botId, server);
        const read = await this.listAllTools(server, failure);
        const orbit = { adminApiUrl, adminApiToken };
        if (!read) {
            // Test server finds out the same as a reply does (#1819)
            const state = failureState(failure.outcome);
            if (state && !this.health.isStale(botId, server.id, credentials)) this.markFailed(botId, server, state, orbit, failure.outcome?.status);
            return { read: false, reason: 'The server did not answer with a list of tools' };
        }
        // Newer credentials were tried while this read was on its way: it says nothing about the server as it is now. It
        // clears no mark, tells Orbit nothing of the server answering, keeps no list here and saves none to Orbit.
        if (this.health.isStale(botId, server.id, credentials)) {
            return { read: true, tools: read.tools.length, saved: { result: 'skipped', reason: 'Newer credentials were tried while this was read' } };
        }
        // It answers: any mark it had is gone, and Orbit is told
        const told =
            this.health.ok(botId, server.id, credentials) || server.signInLostAt || server.noAnswerAt
                ? reportToolState(orbit, botId, server.id, 'ok', new Date().toISOString())
                : undefined;
        const raw = read.tools;
        const { tools, titles } = this.toDefinitions(raw);
        const cacheKey = `${botId}:${server.id}`;
        const entry = { tools, titles, raw, cachedAt: Date.now(), serverId: server.id, authRevision: server.authRevision };
        toolListCache.set(cacheKey, entry);
        // Orbit did not hear it: the next read goes to the server again and tells Orbit again (this list only: one that replaced it stays)
        void told?.then((ok) => {
            if (!ok && toolListCache.get(cacheKey) === entry) toolListCache.delete(cacheKey);
        });
        const saved = await this.saveListToOrbit(botId, server, raw, { adminApiUrl, adminApiToken }, suggest, read.cut);
        // Orbit did not get it: the next read tries to save it again
        if (saved.result === 'skipped' && !saved.ownedByOrbit && toolListCache.get(cacheKey) === entry) toolListCache.delete(cacheKey);
        return { read: true, tools: raw.length, saved };
    }

    /**
     * Execute a tool call on an MCP server.
     *
     * Posts tools/call via JSON-RPC, returns result.content array on success,
     * or an error object on failure. Never throws.
     */
    static async executeToolCall(
        serverId: string,
        serverUrl: string,
        toolName: string,
        args: any,
        authType: string,
        authConfig?: string,
        extraHeaders?: Record<string, string>,
        playerUuid?: string,
        signal?: AbortSignal,
        timeoutMs?: number,
        /** A ready-made App: who is asking and which call this is, for Orbit's link route (#2001). */
        link?: OrbitLink,
        /** Orbit needs a confirmed outcome for an own connection or a shared job. */
        requireReceipt = false
    ): Promise<any> {
        // Patience covers the whole call, the retry below included
        const deadline = timeoutMs !== undefined ? Date.now() + timeoutMs : undefined;
        let attempt = await sendJsonRpc(
            serverUrl,
            'tools/call',
            { name: toolName, arguments: args },
            authType,
            authConfig,
            extraHeaders,
            playerUuid,
            signal,
            timeoutMs,
            link,
            requireReceipt
        );
        let response = attempt.data;
        if (attempt.listChanged) MCPConnector.forgetServerList(serverId);

        if (!response) {
            // Metered calls retry only before a connection was established.
            // A timeout, reset or HTTP error may follow a completed action.
            // The failed call dropped the cached session, so the retry
            // initializes a fresh one. A cancelled turn never retries.
            // With a Patience, the retry only gets the time that is left of it.
            const retryTimeoutMs = deadline !== undefined ? deadline - Date.now() : undefined;
            if (attempt.retryable && !signal?.aborted && (retryTimeoutMs === undefined || retryTimeoutMs > 0)) {
                attempt = await sendJsonRpc(
                    serverUrl,
                    'tools/call',
                    { name: toolName, arguments: args },
                    authType,
                    authConfig,
                    extraHeaders,
                    playerUuid,
                    signal,
                    retryTimeoutMs,
                    link,
                    requireReceipt
                );
                response = attempt.data;
            }
        }

        // A sign-in diagnostic can arrive after dispatch. It says nothing about
        // completed work. A hosted session refused before the call is distinct.
        if (!response && isSignInRefusal(attempt.status) && (!requireReceipt || !attempt.neverRan)) {
            const refusal = (requireReceipt || link) && !attempt.neverRan
                ? { error: 'Access refused. May have run.', outcome: 'uncertain' satisfies ToolCallOutcome,
                    hint: 'The App refused access. Do not call this tool again. Check whether it finished before asking again.' }
                : { error: SIGN_IN_EXPIRED_ERROR, outcome: 'failed' satisfies ToolCallOutcome, hint: SIGN_IN_EXPIRED_HINT };
            // Only a 401 marks the whole sign-in as expired. A 403 may apply to just this action.
            if (attempt.status === 401) signInRefusals.set(refusal, 401);
            return refusal;
        }

        if (!response) {
            // A call that went out and got no answer may have run: say so, so nothing takes it as never sent
            const outcome: ToolCallOutcome = attempt.neverRan ? 'not_sent' : 'uncertain';
            if (signal?.aborted) {
                // Turn was cancelled while the tool call was in flight. Return
                // a distinct marker so callers can tell a cancellation apart
                // from a genuinely unreachable server.
                return { error: `Tool call cancelled: ${toolName}`, outcome, cancelled: true };
            }
            const failure = outcome === 'not_sent'
                ? { error: NOT_SENT_ERROR, outcome, hint: NOT_SENT_HINT }
                : { error: NO_ANSWER_ERROR, outcome, hint: MAY_HAVE_RUN_HINT };
            // An initialize 401 diagnoses the sign-in separately from the action's uncertain outcome.
            if (attempt.status === 401) signInRefusals.set(failure, 401);
            return failure;
        }

        if (requireReceipt && !attempt.confirmed) {
            return { error: EMPTY_ANSWER_ERROR, outcome: 'uncertain' satisfies ToolCallOutcome, hint: MAY_HAVE_RUN_HINT };
        }

        if (response.error) {
            // Its data beside the message can tell that some of the work ran: it stays in the error, as for a tool that failed
            const errData = response.error.data;
            const errMsg = [response.error.message || JSON.stringify(response.error), errData === undefined || errData === null ? '' : typeof errData === 'string' ? errData : JSON.stringify(errData)].filter((part) => part !== '').join(' ');
            // The server's words can quote what the tool was given (an email, a file): the log keeps the outcome only
            console.warn(`[MCPConnector] Tool ${toolName} returned an error`);
            return { error: `Tool error: ${errMsg}`, outcome: 'failed' satisfies ToolCallOutcome };
        }

        if (requireReceipt && isBatchTool(toolName)) {
            const uncertain = checkBatchReply(args, response.result);
            if (uncertain) return uncertain;
        }

        // A tool that ran but failed answers with isError and its reason as content: an error like the ones above
        if (response.result?.isError === true) {
            const content: any[] = Array.isArray(response.result.content) ? response.result.content : [];
            const why = content
                .filter((item) => item?.type === 'text' && typeof item.text === 'string')
                .map((item) => item.text)
                .join(' ')
                .trim();
            // Its data beside the words can tell that some of the work ran: it stays in the error, so nothing takes the call for one that never ran
            const structured = response.result.structuredContent;
            const data = structured === undefined || structured === null ? '' : typeof structured === 'string' ? structured : JSON.stringify(structured);
            const reason = [why, data].filter((part) => part !== '').join(' ');
            console.warn(`[MCPConnector] Tool ${toolName} failed`);
            // Orbit's own GitHub link (only a call routed through Orbit's link) says why GitHub said no: the owner's card rides beside the
            // error (permission card, 7 Dec 2026). Any other server's _meta is never read as one
            const access = link && !link.orbitLink ? readGitHubAccess((response.result._meta as Record<string, unknown> | undefined)?.[GITHUB_ACCESS_META]) : null;
            // Make my own copy runs on the person's sign-in only, so a key for one repository is no way in for it: the card says so, and the
            // game offers none. Decided here from the tool that was refused
            const forFork = access !== null && toolName === GITHUB_FORK_TOOL;
            const failure = { error: `Tool error: ${reason || `${toolName} failed`}`, outcome: 'failed' satisfies ToolCallOutcome, ...(access ? { githubAccess: forFork ? { ...access, forFork: true } : access } : {}) };
            if (requireReceipt) possiblyExecutedFailures.add(failure);
            return failure;
        }

        if (response.result && Array.isArray(response.result.content)) {
            const content: any[] = response.result.content;
            // A tool may answer with data only in structuredContent (a server SHOULD also put it in a text item): give
            // the bot that data as text when no text item carries it (#1566)
            const structured = response.result.structuredContent;
            const hasText = content.some((item) => item?.type === 'text' && typeof item.text === 'string' && item.text.trim());
            if (structured !== undefined && structured !== null && !hasText) {
                return [...content, { type: 'text', text: typeof structured === 'string' ? structured : JSON.stringify(structured) }];
            }
            // Prose beside the data: the bot reads the prose, as before; the data is kept aside for the one who may only be given chosen fields (#2006)
            return withStructured(content, structured);
        }

        // A result with no list of content is the App's own data. It is handed over as content, so a field of it that happens to be called
        // `error` or `outcome` can never be read as the status of the call: only the notes made here carry those (#2006)
        if (response.result !== undefined && response.result !== null) {
            const data = response.result;
            return [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }];
        }
        if (response.result === null) return null;

        // An answer that is neither a result nor an error proves nothing about what the server did
        return { error: EMPTY_ANSWER_ERROR, outcome: 'uncertain' satisfies ToolCallOutcome, hint: MAY_HAVE_RUN_HINT };
    }

    /** A server said its tools changed: the next read of any bot's list for it comes from the server and is saved again. */
    static forgetServerList(serverId: string): void {
        for (const key of toolListCache.keys()) {
            if (key.endsWith(`:${serverId}`)) toolListCache.delete(key);
        }
    }

    /**
     * Clear the cached tool list for a given bot.
     * Useful on bot respawn.
     */
    static clearCache(botId?: string): void {
        // What was seen of the bot's tool servers goes too: Orbit's marks bring back whatever still holds (#1819)
        this.health.forgetBot(botId);
        if (botId) {
            const prefix = `${botId}:`;
            for (const key of toolListCache.keys()) {
                if (key.startsWith(prefix)) {
                    toolListCache.delete(key);
                }
            }
        } else {
            toolListCache.clear();
            mcpSessionInitCache.clear();
        }
    }

    /**
     * Get the cache entry count (for testing/debugging).
     */
    static get cacheSize(): number {
        return toolListCache.size;
    }
}
