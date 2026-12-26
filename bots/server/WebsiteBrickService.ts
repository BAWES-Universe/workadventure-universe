/**
 * A Brick on its owner's own website, on the bot server: the replies visitors get there, and "Talk to a person".
 *
 * A visitor has no account and no game token; their browser holds a token only Orbit can read. Orbit keeps the chat, the
 * files and the limits. This service asks Orbit before a model runs, runs it with no tool and nothing of the owner's beyond
 * what Orbit hands over for visitors, reports what it took as the owner's usage, and hands a request for a person to the
 * owner's own chat with their Brick, saying "received" only once it is there.
 */
import { randomUUID } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { AIProviderRegistry } from '../ai/AIProviderRegistry';
import { readBotLimits, type AIProviderConfig } from '../ai/types';
import { priceMetadata } from '../ai/pricing/ledger';
import { hideSecrets } from './hideSecretsInChat';
import { GUEST_REPLY_CEILING_MS } from './GuestBrickService';
import { DELETE_IF_UNCHANGED, SET_AND_RENEW } from './ComputerEvidenceStore';
import type { AdminApiService, WebsiteClaim, WebsiteDelivery, WebsiteTurnClaimed } from './AdminApiService';
import type { AttachedFile, ComputerSpoke } from './ComputerReports';

/** What a visitor's bubble sends for one reply. */
export interface WebsiteAsk {
    key: string;
    token: string;
    turnId: string;
    message: string;
    files: string[];
    /** The address the request came from: Orbit counts limits against it (kept there only as a keyed hash). */
    ip: string;
}

export interface WebsiteHandoffAsk {
    key: string;
    token: string;
    requestId: string;
    question: string;
    email: string;
    includeChat: boolean;
    files: string[];
    /** Only a file that did not reach the team, added once more: the send it was in, and which file. */
    again?: { requestId: string; fileId: string };
    ip: string;
}

/** What the bubble is answered: an HTTP status and its body. */
export interface WebsiteAnswer {
    status: number;
    body: Record<string, unknown>;
}

/** Says something in the owner's own chat with their Brick; null where direct messages are off on this server. */
export type WebsiteSay = (botId: string, matrixUserId: string, text: string, transactionId: string, extra?: { files?: AttachedFile[] }) => Promise<ComputerSpoke>;

/** The part of the shared store that keeps what Orbit has not taken yet, across restarts. */
export interface WebsiteKept {
    hGetAll(key: string): Promise<Record<string, string>>;
    hDel(key: string, field: string): Promise<unknown>;
    eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

export const UNREPORTED_KEY = 'website:unreported';
export const UNCLOSED_KEY = 'website:unclosed';
/** How long what Orbit has not taken is kept: it holds a reply's words, so it never stays for good. */
export const WEBSITE_KEPT_MS = 3 * 24 * 60 * 60 * 1000;
/** Past a call's own deadline, how long before the record of its start is taken to be all there will ever be. */
const STARTED_MARGIN_MS = 60_000;
/** How long a reply waits for the shared store before going on with what it holds in memory. */
const STORE_WAIT_MS = 1000;

export interface WebsiteBrickDeps {
    /** The shared store while it is up; without one, what is waiting lasts as long as this server does. */
    store?: () => WebsiteKept | null;
    /** Whether this server has a shared store to speak of: one that is expected and does not answer is down, not missing. Without this, expected. */
    storeExpected?: () => boolean;
    say: WebsiteSay | null;
    /** The text every bot reads for files, from bytes already in hand, and the pictures for a model that sees them. */
    readFiles(text: string, files: { url: string; type: string; bytes: ArrayBuffer }[], readChars: number): Promise<{ text: string; images: string[] }>;
    providers?: Pick<AIProviderRegistry, 'getOrCreateProvider'>;
    clock?: () => Date;
    /** How many visitors' turns with files this server takes at once; one more is "busy", never queued. */
    uploadsAtOnce?: number;
}

type Orbit = Pick<
    AdminApiService,
    'claimWebsiteTurn' | 'finishWebsiteTurn' | 'askWebsitePerson' | 'reportWebsiteDelivery' | 'websiteFile' | 'websiteOutbox' | 'keepWebsiteOwnerTold' | 'trackAIUsage'
>;

const AI_FAILED = 'The AI did not answer';
/** The most of each thing kept to be told again, while Orbit cannot be told: replies to close, usage to record, files already in a chat. */
const UNCLOSED_MAX = 500;
/** The most memory holds of what the shared store did not take, so has nowhere else to be: past this the oldest is given up. */
const UNHELD_MAX = 5000;
const ARRIVED_KEY = 'website:arrived';
const FAILED: WebsiteAnswer = { status: 502, body: { error: 'Could not answer just now' } };

type ReplyResult = { failed: boolean; text: string; called: boolean; attempt?: string };
type UsageReport = Parameters<AdminApiService['trackAIUsage']>[0];
type Unclosed = { turnId: string; result: ReplyResult };
/**
 * One thing Orbit has not taken, with when it was first written down. `text` is what was last sent to the shared store for it,
 * `held` says the store surely took that, and `before` is the record it was written over, which may still be there.
 */
type Waiting<T> = { at: number; value: T; text?: string; held?: boolean; before?: string };

/** Said to the owner for files a visitor sent that will not reach their chat: the visitor's own chat asks for them again. */
export function notThroughText(names: string[], lang: 'en' | 'ar' = 'en'): string {
    const one = names.length === 1;
    if (lang === 'ar') return `لم يصل ${names.join(' و')}. تطلب محادثتهم ${one ? 'إضافته' : 'إضافتها'} مرة أخرى.`;
    const listed = one ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    return `${listed} didn’t come through. Their chat asks them to add ${one ? 'it' : 'them'} again.`;
}

/** Sets one entry and drops the oldest past the bound. */
function keepBounded<T>(map: Map<string, T>, key: string, value: T): void {
    map.set(key, value);
    if (map.size > UNCLOSED_MAX) map.delete(map.keys().next().value!);
}

/**
 * Holds one thing to be told again. Past the bound, memory lets go first of one the shared store surely holds, which is read
 * back once there is room. What the store did not take has a larger bound of its own; past it the oldest is given up, by name.
 */
function wait<T>(map: Map<string, Waiting<T>>, id: string, one: Waiting<T>): void {
    map.set(id, one);
    if (map.size <= UNCLOSED_MAX) return;
    for (const [oldest, other] of map) {
        if (!other.held) continue;
        map.delete(oldest);
        return;
    }
    if (map.size <= UNHELD_MAX) return;
    const oldest = map.keys().next().value!;
    map.delete(oldest);
    console.warn('[WebsiteBrick] Too much is waiting with no shared store to hold it; gave up on:', oldest);
}

export class WebsiteBrickService {
    private withUploads = 0;
    private readonly uploadsAtOnce: number;
    private readonly providers: Pick<AIProviderRegistry, 'getOrCreateProvider'>;
    private readonly clock: () => Date;
    private timer: ReturnType<typeof setInterval> | undefined;
    private ticking = false;
    /** Turns under way, which shutting down waits for. */
    private readonly answering = new Set<Promise<unknown>>();
    /** Shutting down: no new turn is taken. */
    private stopping = false;
    /** The record written when each call under way began, by list and name: what replaces it takes it along. */
    private readonly starts = new Map<string, string>();
    /** What came of replies Orbit could not be told about yet, by attempt: closing one twice changes nothing there. */
    private readonly unclosed = new Map<string, Waiting<Unclosed>>();
    /** Usage Orbit did not acknowledge, under the report's own id: Orbit records one id once, however often it is sent. */
    private readonly unreported = new Map<string, Waiting<UsageReport>>();
    /**
     * The files of a request already in the owner's chat, by request, each with the chat it is in, so another try neither
     * fetches nor misses them. Written to the shared store too, until Orbit has what became of the request.
     */
    private readonly arrived = new Map<string, Set<string>>();

    constructor(
        private readonly admin: Orbit,
        private readonly deps: WebsiteBrickDeps
    ) {
        this.providers = deps.providers ?? new AIProviderRegistry();
        this.clock = deps.clock ?? (() => new Date());
        this.uploadsAtOnce = Math.max(1, deps.uploadsAtOnce ?? Math.max(4, 2 * availableParallelism()));
    }

    async reply(ask: WebsiteAsk): Promise<WebsiteAnswer> {
        const uploads = ask.files.length > 0;
        if (this.stopping) return { status: 200, body: { busy: true } };
        if (uploads && this.withUploads >= this.uploadsAtOnce) return { status: 200, body: { busy: true } };
        if (uploads) this.withUploads++;
        const turn = this.turn(ask);
        this.answering.add(turn);
        try {
            return await turn;
        } finally {
            this.answering.delete(turn);
            if (uploads) this.withUploads--;
        }
    }

    private async turn(ask: WebsiteAsk): Promise<WebsiteAnswer> {
        let claim: WebsiteClaim;
        try {
            claim = await this.admin.claimWebsiteTurn(ask);
        } catch (error) {
            console.warn('[WebsiteBrick] Could not ask Orbit:', error instanceof Error ? error.message : error);
            return FAILED;
        }
        // Orbit turned the request down (the chat is gone, files are off): its own answer goes back as it is
        if ('refused' in claim) return claim.refused;
        const answer = claim.claim;
        if (answer.allowed === false) {
            if ('limit' in answer) return { status: 200, body: { limit: answer.limit } };
            if ('answered' in answer) return { status: 200, body: { reply: answer.answered } };
            return { status: 200, body: { busy: true } };
        }
        let called = false;
        // Names this attempt at the try, so a late close of an earlier one never closes this one
        const attempt = answer.attempt ? { attempt: answer.attempt } : {};
        try {
            const reply = await this.generate(answer, () => (called = true));
            await this.close(answer.turnId, { failed: false, text: reply, called, ...attempt });
            return { status: 200, body: { reply } };
        } catch (error) {
            console.warn('[WebsiteBrick] The reply failed:', error instanceof Error ? error.message : error);
            // The visitor can send the same try again. It stops counting only if the AI was never called
            await this.close(answer.turnId, { failed: true, text: '', called, ...attempt });
            return FAILED;
        }
    }

    private async close(turnId: string, result: ReplyResult): Promise<void> {
        const id = result.attempt ?? turnId;
        const waiting: Waiting<Unclosed> = { at: this.clock().getTime(), value: { turnId, result }, before: this.startOf(UNCLOSED_KEY, id) };
        // Written down before it is sent: a restart in between sends it again, and closing twice changes nothing
        await this.keep(UNCLOSED_KEY, id, waiting);
        if ((await this.admin.finishWebsiteTurn(turnId, result)) !== false) return this.taken(UNCLOSED_KEY, id, waiting);
        wait(this.unclosed, id, waiting);
    }

    /** One report; kept to be sent again, under the same id, until Orbit says it has it. */
    private async record(report: UsageReport): Promise<void> {
        const id = report.eventId!;
        const waiting: Waiting<UsageReport> = { at: this.clock().getTime(), value: report, before: this.startOf(UNREPORTED_KEY, id) };
        await this.keep(UNREPORTED_KEY, id, waiting);
        if ((await this.admin.trackAIUsage(report)) !== false) return this.taken(UNREPORTED_KEY, id, waiting);
        wait(this.unreported, id, waiting);
    }

    private startOf(key: string, id: string): string | undefined {
        const name = `${key} ${id}`;
        const text = this.starts.get(name);
        this.starts.delete(name);
        return text;
    }

    /** Writes one thing down, and sets when the whole list expires, in one step. `after` holds it back until then. */
    private async keep<T>(key: string, id: string, waiting: Waiting<T>, after?: number): Promise<boolean> {
        const text = JSON.stringify({ at: waiting.at, value: waiting.value, ...(after ? { after } : {}) });
        const seconds = String(Math.round(WEBSITE_KEPT_MS / 1000));
        waiting.text = text;
        waiting.held = await this.written((store) => store.eval(SET_AND_RENEW, { keys: [key], arguments: [id, text, seconds] }));
        return waiting.held;
    }

    /**
     * Removes what was written down, and the record it was written over should that still be there. Only those: something
     * else written under the same name since is not Orbit's yet, and stays.
     */
    private async taken(key: string, id: string, waiting: Waiting<unknown>): Promise<void> {
        const pairs = [waiting.text, waiting.before].flatMap((text) => (text === undefined ? [] : [id, text]));
        if (pairs.length === 0) return;
        await this.written((store) => store.eval(DELETE_IF_UNCHANGED, { keys: [key], arguments: pairs }));
    }

    /**
     * One write to the shared store, and whether it surely happened. A store that is away or silent never holds a reply up
     * for longer than the wait: what waits stays in memory.
     */
    private async written(write: (store: WebsiteKept) => Promise<unknown>): Promise<boolean> {
        const store = this.deps.store?.();
        if (!store) return false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const done = write(store).then(() => true);
            done.catch(() => undefined);
            return await Promise.race([done, new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), STORE_WAIT_MS)))]);
        } catch (error) {
            console.warn('[WebsiteBrick] Could not write down what is waiting:', error instanceof Error ? error.message : error);
            return false;
        } finally {
            clearTimeout(timer);
        }
    }

    private tooOld(waiting: Waiting<unknown>): boolean {
        return !(this.clock().getTime() - waiting.at < WEBSITE_KEPT_MS);
    }

    /** What an earlier run of this server wrote down and Orbit never took. */
    private async restore<T>(key: string, waiting: Map<string, Waiting<T>>): Promise<void> {
        const dropped: string[] = [];
        await this.written(async (store) => {
            for (const [id, text] of Object.entries(await store.hGetAll(key))) {
                if (waiting.has(id) || waiting.size >= UNCLOSED_MAX) continue;
                let kept: (Waiting<T> & { after?: number }) | undefined;
                try {
                    kept = JSON.parse(text) as Waiting<T> & { after?: number };
                } catch {
                    kept = undefined;
                }
                if (!kept?.value || this.tooOld(kept)) {
                    dropped.push(id);
                    await store.eval(DELETE_IF_UNCHANGED, { keys: [key], arguments: [id, text] });
                }
                // The record of a call's start: its server may still be waiting for the answer. One held in memory since the
                // list was read is newer than what was read, and stays
                else if ((!kept.after || kept.after <= this.clock().getTime()) && !waiting.has(id)) waiting.set(id, { at: kept.at, value: kept.value, text, held: true });
            }
        });
        this.sayDropped(key, dropped);
    }

    /** What was given up on, by name only: never its words. */
    private sayDropped(key: string, ids: string[]): void {
        if (ids.length) console.warn(`[WebsiteBrick] Gave up on ${ids.length} kept in ${key}, too old or unreadable:`, ids.slice(0, 50).join(', '));
    }

    /** What Orbit could not be told: every one is tried, unless several in a row fail, which means Orbit is away. */
    private async retry<T>(key: string, waiting: Map<string, Waiting<T>>, send: (one: T) => Promise<boolean | void>): Promise<void> {
        await this.restore(key, waiting);
        const old = [...waiting].filter(([, one]) => this.tooOld(one));
        for (const [id, one] of old) {
            waiting.delete(id);
            await this.taken(key, id, one);
        }
        this.sayDropped(
            key,
            old.map(([id]) => id)
        );
        let failed = 0;
        for (const [id, one] of [...waiting]) {
            const told = await send(one.value);
            // One written again while this was on its way is newer: it stays where it is
            const current = waiting.get(id) === one;
            if (current) waiting.delete(id);
            if (told === false) {
                // To the back, behind the others
                if (current) waiting.set(id, one);
                if (++failed >= 3) return;
            } else {
                failed = 0;
                await this.taken(key, id, one);
            }
        }
    }

    private async generate(claim: WebsiteTurnClaimed, calling: () => void): Promise<string> {
        const { credentials } = claim;
        const limits = readBotLimits(credentials.limits);
        const config = {
            ...credentials,
            maxTokens: typeof credentials.maxTokens === 'number' ? credentials.maxTokens : limits.replyTokens,
            settings: { ...(credentials.settings ?? {}), timeout: Math.min(limits.waitSeconds * 1000, GUEST_REPLY_CEILING_MS) },
            limits,
            // A person's own key is called through the address guard unless Orbit says they did not type its address
            ...(credentials.source === 'own-key' ? { ownKey: { addressTyped: credentials.keyAddressTyped !== false } } : {}),
        } as unknown as AIProviderConfig;

        let message = claim.message;
        let images: string[] = [];
        if (claim.files.length > 0) {
            const files: { url: string; type: string; bytes: ArrayBuffer }[] = [];
            for (const file of claim.files) {
                const bytes = await this.admin.websiteFile(file.id);
                if (!bytes) throw new Error('A file of this message is gone');
                files.push({
                    // A name for the reader only: nothing is ever fetched from it
                    url: `https://website-file.invalid/${file.id}/${encodeURIComponent(file.name)}`,
                    type: file.type,
                    bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
                });
            }
            const read = await this.deps.readFiles(message, files, limits.readChars);
            message = read.text;
            images = read.images;
        }

        const before = claim.history.map((line) => `${line.from === 'visitor' ? 'Visitor' : 'You'}: ${line.text}`).join('\n');
        const turn = before ? `The chat so far:\n${before}\n\nThe visitor now writes:\n${message}` : message;
        const sentAt = this.clock();
        const provider = this.providers.getOrCreateProvider(config);
        if (!provider.isReady()) throw new Error(AI_FAILED);
        // The owner pays, from their allowance or their own key, so the usage of every call is theirs, answered or not.
        // Told before the turn is closed, so the next claim already sees it.
        // Named after the attempt, so Orbit can tell a closed reply whose usage it has from one whose report is still on its way
        const eventId = `web:${claim.attempt ?? randomUUID()}`;
        const reportOf = (
            used: { tokensUsed: number; latency: number; failed: boolean },
            metadata: Parameters<typeof priceMetadata>[1]
        ) => {
            const priced = priceMetadata(config, metadata, sentAt);
            const report: UsageReport = {
                eventId,
                timestamp: this.clock().toISOString(),
                botId: claim.botId,
                providerId: credentials.providerId,
                tokensUsed: used.tokensUsed,
                latency: used.latency,
                price: {
                    ...priced.usage,
                    costMicros: priced.cost.micros,
                    costBasis: priced.cost.basis,
                    priceSource: priced.cost.source,
                    priceVersion: priced.cost.version,
                },
                channel: 'website',
                userId: claim.usageUserId,
                isGuest: false,
                ...(used.failed ? { error: true } : {}),
            };
            return report;
        };
        const report = (...call: Parameters<typeof reportOf>) => this.record(reportOf(...call));
        // Written down before the call: a server stopped while the AI answers still leaves the call to be counted and the try to be closed
        const timeout = (config.settings as { timeout: number }).timeout;
        const started = this.clock().getTime();
        const after = started + timeout + STARTED_MARGIN_MS;
        const attempt = claim.attempt ? { attempt: claim.attempt } : {};
        const unanswered = { turnId: claim.turnId, result: { failed: true, text: '', called: true, ...attempt } };
        const startedReport: Waiting<UsageReport> = { at: started, value: reportOf({ tokensUsed: 0, latency: 0, failed: true }, {}) };
        const startedTurn: Waiting<Unclosed> = { at: started, value: unanswered };
        const startedId = claim.attempt ?? claim.turnId;
        const noted = await Promise.all([this.keep(UNREPORTED_KEY, eventId, startedReport, after), this.keep(UNCLOSED_KEY, startedId, startedTurn, after)]);
        // A shared store that did not take the record of the start: no call is made, since a server stopped before Orbit
        // answers would leave no trace of it. The try does not count, and the visitor sends it again
        if (this.deps.store && (this.deps.storeExpected?.() ?? true) && noted.includes(false)) {
            await Promise.all([this.taken(UNREPORTED_KEY, eventId, startedReport), this.taken(UNCLOSED_KEY, startedId, startedTurn)]);
            throw new Error('The record of this call could not be written down');
        }
        this.starts.set(`${UNREPORTED_KEY} ${eventId}`, startedReport.text!);
        this.starts.set(`${UNCLOSED_KEY} ${startedId}`, startedTurn.text!);
        calling();
        // One deadline for the whole call: a provider's own timer can stop at the headers and leave the answer's body unbounded
        const deadline = new AbortController();
        const timer = setTimeout(() => deadline.abort(), timeout);
        const late = new Promise<never>((_, reject) => deadline.signal.addEventListener('abort', () => reject(new Error(AI_FAILED))));
        let response;
        try {
            response = await Promise.race([
                images.length
                    ? provider.generate(claim.system, turn, config, undefined, deadline.signal, images)
                    : provider.generate(claim.system, turn, config, undefined, deadline.signal),
                late,
            ]);
        } catch (error) {
            // A call that ran out of time may still have been billed: it is kept with its cost not known, never as free
            await report({ tokensUsed: 0, latency: this.clock().getTime() - sentAt.getTime(), failed: true }, {});
            throw error;
        } finally {
            clearTimeout(timer);
        }
        const failed = Boolean(response.error) || !response.content?.trim();
        await report(
            { tokensUsed: response.tokensUsed, latency: response.latency, failed },
            {
                tokensUsed: response.tokensUsed,
                promptTokens: response.usage?.promptTokens,
                completionTokens: response.usage?.completionTokens,
                cachedPromptTokens: response.usage?.cachedPromptTokens,
                cacheWriteTokens: response.usage?.cacheWriteTokens,
                reasoningTokens: response.usage?.reasoningTokens,
                costUsd: response.usage?.costUsd,
                error: response.error,
                costUnknown: response.costUnknown,
            }
        );
        // What a visitor reads is cleaned like any chat: no part of a key, token or login code
        const said = failed ? '' : hideSecrets(response.content).trim();
        if (!said) throw new Error(AI_FAILED);
        return said;
    }

    /** "Talk to a person": Orbit records the request once, and it is received only when the owner's chat has it. */
    async handoff(ask: WebsiteHandoffAsk): Promise<WebsiteAnswer> {
        let answer;
        try {
            answer = await this.admin.askWebsitePerson(ask);
        } catch (error) {
            console.warn('[WebsiteBrick] Could not ask Orbit:', error instanceof Error ? error.message : error);
            // Orbit may have recorded it: the bubble says it is not sure, and asks again with the same request
            return { status: 502, body: { state: 'pending' } };
        }
        if ('refused' in answer) return answer.refused;
        if (answer.handoff.state !== 'deliver') return { status: 200, body: { state: answer.handoff.state } };
        return { status: 200, body: { state: await this.deliver(answer.handoff.delivery) } };
    }

    private async deliver(delivery: WebsiteDelivery): Promise<'received' | 'refused' | 'pending'> {
        let outcome: 'sent' | 'refused' | 'unsure';
        let eventId: string | undefined;
        /** The files that will not get there on this send: the visitor's chat says which. */
        let notThere: { id: string; why: 'too_big' | 'not_sent' }[] = [];
        if (!this.deps.say) outcome = 'refused';
        else {
            const there = delivery.files.length > 0 ? await this.arrivedFor(delivery.requestId) : new Set<string>();
            const spoke = await this.deps.say(delivery.botId, delivery.matrixUserId, delivery.text, delivery.transactionId, {
                files: delivery.files.map((file) => ({
                    id: file.id,
                    name: file.name,
                    mime: file.type,
                    bytes: 0,
                    load: () => this.admin.websiteFile(file.id),
                    // Per chat: a request that now goes to another chat takes its files there too
                    alreadyIn: (roomId: string) => there.has(`${roomId} ${file.id}`),
                    delivered: async (roomId = '') => {
                        keepBounded(this.arrived, delivery.requestId, there.add(`${roomId} ${file.id}`));
                        await this.keep(ARRIVED_KEY, delivery.requestId, { at: this.clock().getTime(), value: [...there] });
                    },
                })),
            });
            if (spoke.ok === true) {
                // A file that may still go is tried again with the same ids, so nothing already there goes twice
                const missed = spoke.files?.missed ?? [];
                outcome = missed.some((file) => file.again) ? 'unsure' : 'sent';
                eventId = spoke.eventId;
                // One that will never go is said once, so the owner knows something of the request is not there
                if (outcome === 'sent' && missed.length > 0) {
                    notThere = missed.map((file) => ({ id: file.id, why: file.tooBig ? 'too_big' : 'not_sent' }));
                    const noted = await this.deps.say(delivery.botId, delivery.matrixUserId, notThroughText(missed.map((file) => file.name), delivery.lang), `${delivery.transactionId}:missed`);
                    if (noted.ok === false && noted.reason === 'unsure') outcome = 'unsure';
                }
            } else outcome = spoke.reason === 'unsure' ? 'unsure' : 'refused';
        }
        try {
            await this.admin.reportWebsiteDelivery(delivery.requestId, { outcome, attempt: delivery.attempt, ...(eventId ? { eventId } : {}), ...(outcome === 'sent' && notThere.length > 0 ? { missed: notThere } : {}) });
        } catch (error) {
            console.warn('[WebsiteBrick] Could not tell Orbit what became of a request:', error instanceof Error ? error.message : error);
            // Not kept yet: asked again, the same message under the same id is the one already there
            return 'pending';
        }
        if (outcome !== 'unsure') {
            this.arrived.delete(delivery.requestId);
            if (delivery.files.length > 0) await this.written((store) => store.hDel(ARRIVED_KEY, delivery.requestId));
        }
        return outcome === 'sent' ? 'received' : outcome === 'refused' ? 'refused' : 'pending';
    }

    /** What of a request's files is already in a chat, as this server or an earlier one saw it. */
    private async arrivedFor(requestId: string): Promise<Set<string>> {
        let found: string[] = [];
        await this.written(async (store) => {
            for (const [id, text] of Object.entries(await store.hGetAll(ARRIVED_KEY))) {
                let kept: Waiting<string[]> | undefined;
                try {
                    kept = JSON.parse(text) as Waiting<string[]>;
                } catch {
                    kept = undefined;
                }
                if (!Array.isArray(kept?.value) || this.tooOld(kept!)) await store.hDel(ARRIVED_KEY, id);
                else if (id === requestId) found = kept!.value;
            }
        });
        // Looked up after the read: another try of the same request may have added to it meanwhile
        const there = this.arrived.get(requestId) ?? new Set<string>();
        for (const one of found) there.add(one);
        return there;
    }

    /** What is still to be said: requests whose first send never finished, and owners whose extra replies were added. */
    async tick(): Promise<void> {
        if (this.ticking) return;
        this.ticking = true;
        try {
            await this.retry(UNREPORTED_KEY, this.unreported, (report) => this.admin.trackAIUsage(report));
            await this.retry(UNCLOSED_KEY, this.unclosed, ({ turnId, result }) => this.admin.finishWebsiteTurn(turnId, result));
            if (!this.deps.say) return;
            const outbox = await this.admin.websiteOutbox();
            for (const delivery of outbox.handoffs) await this.deliver(delivery);
            for (const note of outbox.told) {
                const spoke = await this.deps.say(note.botId, note.matrixUserId, note.text, note.transactionId);
                if (spoke.ok === true || (spoke.ok === false && (spoke.reason === 'refused' || spoke.reason === 'not_allowed'))) await this.admin.keepWebsiteOwnerTold(note.botId, note.requestId);
            }
        } catch (error) {
            console.warn('[WebsiteBrick] Could not send what is waiting:', error instanceof Error ? error.message : error);
        } finally {
            this.ticking = false;
        }
    }

    start(everyMs: number): void {
        this.timer = setInterval(() => void this.tick(), everyMs);
        this.timer.unref?.();
    }

    /** Stops the rounds, takes no new turn, and waits, up to the grace, for the ones under way to be written down and told. */
    async stop(graceMs = 0): Promise<void> {
        this.stopping = true;
        if (this.timer) clearInterval(this.timer);
        if (!this.answering.size) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.allSettled([...this.answering]), new Promise((resolve) => (timer = setTimeout(resolve, graceMs)))]);
        clearTimeout(timer);
    }
}
