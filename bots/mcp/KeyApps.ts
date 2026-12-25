/**
 * Apps with a key (game #2044): an App the person connected by its service and a key (a payment gateway, or any service they set up), used
 * by their own Brick. Orbit holds the key and does the request; this side only knows the operations, as tools, and carries
 * the model's choice of operation and arguments to Orbit. The model never sees an address, a header or the key.
 *
 * The tools go through the same gate, the same cards and the same remembered approvals as every other tool: Orbit gives each
 * operation as a tool of its grant with a confirmed or waiting state and the heading it is under, and the answer here is just
 * the tool list and how a call is run. A call is checked by Orbit again at every use (own Brick, switched on, the owner asking,
 * the version of the definition that was approved), so nothing here is trusted on its own.
 */
import axios from 'axios';
import type { McpToolDefinition, ToolServerEntry } from './MCPConnector';
import { appNotUsedLine, orbitBase, type AppUseRefusal } from './AppUse';

export interface KeyAppOperation {
    id: string;
    label: string;
    heading: string;
    verified: boolean;
    /** The tool's name as the model calls it, and the fingerprint Orbit's tool policy holds for it. */
    tool: string;
    fingerprint: string;
    inputSchema: Record<string, unknown>;
}

export interface KeyApp {
    serverId: string;
    connectionId: string;
    name: string;
    short: string;
    definitionHash: string;
    enabled: boolean;
    working: boolean;
    /** The App can take a payment for a page. */
    payments: boolean;
    operations: KeyAppOperation[];
}

const TIMEOUT_MS = 8_000;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Orbit's list for one Brick (GET /api/bots/:id/key-apps), read defensively. Never throws: a Brick whose list cannot be read has no key apps this turn. */
export async function loadKeyApps(botId: string, adminApiUrl: string, serviceToken: string): Promise<KeyApp[]> {
    return (await loadKeyAppList(botId, adminApiUrl, serviceToken)).apps;
}

export interface KeyService {
    service: string;
    name: string;
    short: string;
}

/** The same list with the services Universe ships a setup for. */
export async function loadKeyAppList(botId: string, adminApiUrl: string, serviceToken: string): Promise<{ apps: KeyApp[]; services: KeyService[] }> {
    const none = { apps: [], services: [] };
    const base = orbitBase(adminApiUrl);
    if (!base || !serviceToken) return none;
    try {
        const response = await axios.get(`${base}/api/bots/${encodeURIComponent(botId)}/key-apps`, {
            headers: { Authorization: `Bearer ${serviceToken}`, 'Cache-Control': 'no-store' },
            timeout: TIMEOUT_MS,
            maxRedirects: 0,
            validateStatus: (status) => status === 200 || status === 404,
        });
        return response.status === 200 ? { apps: parseKeyApps(response.data), services: parseServices(response.data) } : none;
    } catch (error) {
        console.warn('[KeyApps] Could not read the key apps:', error instanceof Error ? error.message : error);
        return none;
    }
}

export function parseServices(data: unknown): KeyService[] {
    const list = isRecord(data) && Array.isArray(data.services) ? data.services : [];
    return list.flatMap((one) => (isRecord(one) && typeof one.service === 'string' && /^[a-z][a-z0-9-]{0,30}$/.test(one.service) ? [{ service: one.service, name: text(one.name, 60) || one.service, short: text(one.short, 30) || one.service }] : []));
}

export function parseKeyApps(data: unknown): KeyApp[] {
    const apps = isRecord(data) && Array.isArray(data.apps) ? data.apps : [];
    const out: KeyApp[] = [];
    for (const raw of apps) {
        if (!isRecord(raw) || typeof raw.serverId !== 'string' || typeof raw.connectionId !== 'string' || typeof raw.definitionHash !== 'string' || !Array.isArray(raw.operations)) continue;
        const operations: KeyAppOperation[] = [];
        for (const one of raw.operations) {
            if (!isRecord(one) || typeof one.id !== 'string' || typeof one.tool !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(one.tool) || typeof one.fingerprint !== 'string' || !isRecord(one.inputSchema)) continue;
            operations.push({
                id: one.id,
                label: text(one.label, 120) || one.id,
                heading: typeof one.heading === 'string' ? one.heading : 'changesThings',
                verified: one.verified === true,
                tool: one.tool,
                fingerprint: one.fingerprint,
                inputSchema: one.inputSchema,
            });
        }
        out.push({
            serverId: raw.serverId,
            connectionId: raw.connectionId,
            name: text(raw.name, 80) || 'App',
            short: text(raw.short, 30) || 'App',
            definitionHash: raw.definitionHash,
            enabled: raw.enabled !== false,
            working: raw.working !== false,
            payments: raw.payments === true,
            operations,
        });
    }
    return out;
}

/**
 * The tools of the Apps that are on and working, and what the call needs to run each. An App whose key stopped working has no tools:
 * the Brick carries on without it, and its owner has been told once in Orbit.
 */
export function keyAppTools(apps: readonly KeyApp[]): { tools: McpToolDefinition[]; entries: Map<string, ToolServerEntry> } {
    const tools: McpToolDefinition[] = [];
    const entries = new Map<string, ToolServerEntry>();
    for (const app of apps) {
        if (!app.enabled || !app.working) continue;
        for (const operation of app.operations) {
            if (entries.has(operation.tool)) continue;
            tools.push({
                type: 'function',
                function: {
                    name: operation.tool,
                    description: `${operation.label}, with the person's ${app.short} App.`,
                    parameters: operation.inputSchema,
                },
            });
            entries.set(operation.tool, {
                serverId: app.serverId,
                // Never a way in: Orbit holds it. Nothing on this side can reach the service.
                serverUrl: '',
                authType: 'none',
                serverName: app.name,
                title: operation.label,
                fingerprint: operation.fingerprint,
                inputSchema: operation.inputSchema,
                connectionId: app.connectionId,
                keyApp: { definitionHash: app.definitionHash, operation: operation.id },
            });
        }
    }
    return { tools, entries };
}

export interface KeyAppUse {
    botId: string;
    /** Who is asking (their game uuid); a key app is only ever for its owner. */
    requesterKey?: string;
    forOwner?: boolean;
    /** This call's id: the same call asked again is the same use and runs once. */
    callId: string;
}

/**
 * Runs one operation through Orbit. Always an answer the model can use, never a thrown error and never a raw answer from the service:
 * Orbit returns only the fields the definition lists. `outcome` says what is proven about whether it ran.
 */
export async function callKeyApp(
    where: { adminApiUrl: string; serviceToken: string },
    entry: ToolServerEntry,
    args: Record<string, unknown>,
    use: KeyAppUse,
    /** The turn's stop signal: a turn that was stopped while it waited sends nothing */
    abortSignal: AbortSignal | undefined,
    /** How long the bot waits for the answer: its Patience, or the same default as for every other tool */
    timeoutMs: number
): Promise<unknown> {
    const base = orbitBase(where.adminApiUrl);
    if (!entry.keyApp || !base || !where.serviceToken) return { error: "That App can't be used right now. This was not done.", outcome: 'not_sent' };
    // Stopped before anything was sent: that is proof it did not run. Stopped after, it is not (see the catch below).
    if (abortSignal?.aborted) return { error: 'The turn was stopped before this was sent. This was not done.', outcome: 'not_sent' };
    const body = {
        callId: use.callId,
        operation: entry.keyApp.operation,
        arguments: args,
        definitionHash: entry.keyApp.definitionHash,
        ...(use.requesterKey ? { requesterKey: use.requesterKey } : {}),
        ...(use.forOwner === true ? { forOwner: true } : {}),
    };
    let response;
    try {
        response = await axios.post(`${base}/api/bots/${encodeURIComponent(use.botId)}/key-apps/${encodeURIComponent(entry.serverId)}/call`, body, {
            headers: { Authorization: `Bearer ${where.serviceToken}`, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
            timeout: timeoutMs,
            maxRedirects: 0,
            validateStatus: () => true,
            ...(abortSignal ? { signal: abortSignal } : {}),
        });
    } catch {
        console.warn('[KeyApps] Could not confirm the App call');
        return uncertain();
    }
    return response ? answerOf(response.status, response.data) : uncertain();
}

const REASONS: readonly AppUseRefusal[] = ['gone', 'off', 'not_owner', 'incomplete', 'paused'];

function uncertain(status?: number) {
    const detail = status ? `The service answered ${status}. ` : '';
    return { error: `${detail}I couldn't tell whether that worked. Do not send it again. Ask the person to check first.`, outcome: 'uncertain' };
}

// A selected field can itself be named error, outcome, or status. Keep the proof
// of success separate from the App's data and out of the model's JSON.
const confirmedAnswers = new WeakSet<object>();

function confirmedAnswer(fields: Record<string, unknown>) {
    const answer = { ...fields };
    confirmedAnswers.add(answer);
    return answer;
}

export function isConfirmedKeyAppAnswer(value: unknown): boolean {
    return isRecord(value) && confirmedAnswers.has(value);
}

/** What the model is told for Orbit's answer, in plain words. Exported for tests. */
export function answerOf(status: number, data: unknown): unknown {
    const body = isRecord(data) ? data : {};
    if (status === 200) {
        const code = body.httpStatus;
        if (body.truncated !== undefined && body.truncated !== false) return uncertain();
        if (body.ok === true) {
            // Older Orbit versions sent a null value on malformed JSON too. Only a
            // confirmed empty response can succeed without the selected fields.
            if (code === 204 || code === 205) return body.data === null ? confirmedAnswer({ done: true }) : uncertain();
            if (code !== undefined && (typeof code !== 'number' || !Number.isInteger(code) || code < 200 || code >= 300 || code === 202 || code === 206)) return uncertain();
            return isRecord(body.data) ? confirmedAnswer(body.data) : uncertain();
        }
        // A downstream error can follow a completed action. Only Orbit's key_rejected
        // response below confirms a rejection. Discard all fields sent with an error.
        if (body.ok === false && typeof code === 'number' && Number.isInteger(code) && code >= 400 && code < 600) return uncertain(code);
        return uncertain();
    }
    if (status === 403 && body.allowed === false) {
        const reason = typeof body.reason === 'string' && (REASONS as readonly string[]).includes(body.reason) ? (body.reason as AppUseRefusal) : 'gone';
        return { error: appNotUsedLine(reason), outcome: 'not_sent' };
    }
    if (status === 404 && (body.code === 'unknown_operation' || body.allowed === false)) {
        return { error: body.code === 'unknown_operation' ? 'That is not something this App can do. This was not done.' : appNotUsedLine('gone'), outcome: 'not_sent' };
    }
    if (status === 409) {
        // already_asked prevents another dispatch but says nothing about how the first one ended.
        if (body.code !== 'changed') return uncertain();
        return { error: 'This App was changed since it was set up for you. This was not done. Tell the person to open Apps and check it.', outcome: 'not_sent' };
    }
    if (status === 400 && body.code === 'bad_arguments') return { error: `${text(body.error, 300) || 'Those details did not fit.'} This was not done. Fix the details and try once more.`, outcome: 'not_sent' };
    if (status === 429 && body.code === 'limit') return { error: 'Too many requests to Apps for now. This was not done. Tell the person to try again in a while.', outcome: 'not_sent' };
    if (status >= 500 && status < 600 && body.code === 'key_rejected' && (body.httpStatus === undefined || body.httpStatus === 401 || body.httpStatus === 403)) {
        return { error: "The service did not accept the key, so it may have stopped working. This was not done. Tell the person to open Apps and tap Replace key.", outcome: 'failed' };
    }
    // Orbit or a proxy may have lost the response after the request was sent.
    return uncertain();
}
