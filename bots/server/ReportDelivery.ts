import { getClient } from '@sentry/node';
import type { Event } from '@sentry/core';
import { KINDS, AREAS, REPORT_FAILURES } from '../ai/ReportTools';
import { VERSION, EVENT_KEY, REPORT_TOOLS, reasonsFor } from '../ai/ReportCodes';
import type { EvidenceRedis } from './ComputerEvidenceStore';

interface Diagnostic {
    key: string;
    kind: string;
    area: string;
    tool: string;
    failure: string;
    code: string;
    retried: boolean;
    release?: string;
}

interface FixNotice {
    key: string;
    botId: string;
    address: string;
    release: string;
    idea?: boolean;
    /** The problem's name from Orbit's own fixed list, never words of a report or a chat. */
    title?: { en: string; ar: string };
    /** The language the reader used when they last looked at their report; absent when Orbit does not know it. */
    lang?: 'en' | 'ar';
}

export interface ReportWork {
    diagnostic?: Diagnostic;
    notice?: FixNotice;
}

/** A name fit to stand inside a sentence: one short line. */
const isTitle = (title: unknown): title is string => typeof title === 'string' && /^[^\p{Cc}\u2028\u2029]{1,150}$/u.test(title);

/** What the chat says once the fix is live: in the reader's language alone, or in both when it is not known. */
export function fixNoticeWords({ release, idea, title, lang }: Pick<FixNotice, 'release' | 'idea' | 'title' | 'lang'>): string {
    const named = !idea && title && isTitle(title.en) && isTitle(title.ar) ? title : undefined;
    let en = `A problem you reported is fixed in ${release}.`;
    let ar = `تم إصلاح مشكلة أبلغت عنها في الإصدار ${release}.`;
    if (idea) {
        en = `Your suggestion is now available in ${release}.`;
        ar = `أصبح اقتراحك متاحًا في الإصدار ${release}.`;
    } else if (named) {
        en = `We fixed “${named.en}”. The fix is live in ${release}.`;
        ar = `أصلحنا مشكلة «${named.ar}». الإصلاح متاح الآن في الإصدار ${release}.`;
    }
    if (lang === 'ar') return ar;
    if (lang === 'en') return en;
    return `${en}\n${ar}`;
}

/** Reconstruct the final payload at the transport boundary. Neither the SDK's global scope nor
 * automatic client enrichment (server, request, IP, user, breadcrumbs, stack) can enter it. */
export function diagnosticEvent(row: Diagnostic): Event | undefined {
    if (!EVENT_KEY.test(row.key) || typeof row.key !== 'string' || !REPORT_TOOLS.includes(row.tool) ||
        !(KINDS as readonly string[]).includes(row.kind) || !(AREAS as readonly string[]).includes(row.area) ||
        !(REPORT_FAILURES as readonly string[]).includes(row.failure) || !reasonsFor(row.tool, row.failure).includes(row.code) ||
        typeof row.retried !== 'boolean') return undefined;
    const release = typeof row.release === 'string' && VERSION.test(row.release) ? row.release : undefined;
    return {
        event_id: row.key,
        message: 'brick_report',
        level: 'warning',
        fingerprint: [row.kind, row.area, row.tool, row.failure, row.code],
        tags: {
            'report.kind': row.kind,
            'report.area': row.area,
            'report.tool': row.tool,
            'report.failure': row.failure,
            'report.code': row.code,
            'report.retried': row.retried ? '1' : '0',
        },
        ...(release ? { release } : {}),
    };
}

export async function transmit(event: Event): Promise<boolean> {
    const transport = getClient()?.getTransport();
    if (!transport || !event.event_id) return false;
    const response = await transport.send([{ event_id: event.event_id, sent_at: new Date().toISOString() }, [[{ type: 'event' }, event]]]);
    return response.statusCode !== undefined && response.statusCode >= 200 && response.statusCode < 300;
}

/** How many times this server tries to send one diagnostic. Orbit offers it again after its lease lapses; a server with no Sentry, or with
 * one that keeps refusing it, stops sending after this many tries (until it restarts) instead of trying on every recovery tick for ever. */
export const MAX_SEND_TRIES = 3;
/** The most diagnostics remembered at once. A count is never dropped to make room (that would hand its diagnostic new tries): when
 * this many are waiting, a diagnostic not yet counted is left in Orbit unsent. */
export const REMEMBERED_REPORTS = 10_000;
const tries = new Map<string, number>();
/** Accepted by Sentry, not yet acknowledged by Orbit: only the acknowledgement is tried again. */
const accepted = new Set<string>();

/** The notices the chat already took. Shared between bot servers when there is a shared store, so a notice Orbit offers again (its
 * acknowledgement was lost) is only acknowledged: never said again, whichever server claims it and whatever chat is theirs by then. */
export interface SaidNotices {
    has(key: string): Promise<boolean>;
    add(key: string): Promise<void>;
}

export const SAID_PREFIX = 'brick:report-notice-said:';
const SAID_KEEP_SECONDS = 30 * 24 * 60 * 60;

export function saidNotices(redis: () => Pick<EvidenceRedis, 'hGetAll' | 'hSet' | 'expire'> | null = () => null): SaidNotices {
    // This server's own memory too, for while the shared store is away
    const here = new Set<string>();
    const remember = (key: string) => {
        here.add(key);
        if (here.size > REMEMBERED_REPORTS) here.delete(here.values().next().value as string);
    };
    return {
        async has(key) {
            if (here.has(key)) return true;
            const stored = await redis()?.hGetAll(SAID_PREFIX + key).catch(() => undefined);
            if (stored?.at === undefined) return false;
            // Said by another server: kept here too, in case the shared store is away when Orbit offers it again
            remember(key);
            return true;
        },
        async add(key) {
            remember(key);
            const client = redis();
            if (!client) return;
            try {
                await client.hSet(SAID_PREFIX + key, 'at', String(Date.now()));
                await client.expire(SAID_PREFIX + key, SAID_KEEP_SECONDS);
            } catch (error) {
                console.warn('[ReportDelivery] Could not remember a said notice:', error instanceof Error ? error.name : 'Error');
            }
        },
    };
}

const saidHere = saidNotices();

/** For tests: forget what was tried. */
export function forgetReportTries(): void {
    tries.clear();
    accepted.clear();
}

/** Sends one diagnostic within its budget and tells Orbit once Sentry has it. */
async function deliverDiagnostic(event: Event & { event_id: string }, work: (body: object) => Promise<ReportWork>, send: (event: Event) => Promise<boolean>): Promise<void> {
    const id = event.event_id;
    if (!accepted.has(id)) {
        const used = tries.get(id);
        if (used === undefined ? tries.size >= REMEMBERED_REPORTS : used >= MAX_SEND_TRIES) return;
        tries.set(id, (used ?? 0) + 1);
        if (!(await send(event).catch(() => false))) return;
        accepted.add(id);
    }
    const acknowledged = await work({ action: 'event', key: id }).then(
        () => true,
        () => false
    );
    if (!acknowledged) return;
    accepted.delete(id);
    tries.delete(id);
}

/** Reuse the durable-inbox recovery tick. An outage leaves work leased until the next retry.
 * Both destinations use stable transaction identifiers, including after an acknowledgement is lost. */
export async function deliverReports(
    work: (body: object) => Promise<ReportWork>,
    say: (botId: string, address: string, text: string, key: string) => Promise<boolean>,
    send: (event: Event) => Promise<boolean> = transmit,
    live = process.env.RELEASE_VERSION,
    said: SaidNotices = saidHere
): Promise<void> {
    const release = live && VERSION.test(live) && live.startsWith('v') ? live : undefined;
    const batch = await work({ action: 'claim', release }).catch(() => undefined);
    if (!batch) return;
    const { diagnostic, notice } = batch;
    const event = diagnostic && diagnosticEvent(diagnostic);
    if (event?.event_id) await deliverDiagnostic({ ...event, event_id: event.event_id }, work, send);
    if (notice && VERSION.test(notice.release) && /^[0-9a-f]{64}$/.test(notice.key)) {
        const words = fixNoticeWords(notice);
        let done = await said.has(notice.key).catch(() => false);
        if (!done && (await say(notice.botId, notice.address, words, notice.key).catch(() => false))) {
            await said.add(notice.key);
            done = true;
        }
        if (done) await work({ action: 'notice', key: notice.key }).catch(() => undefined);
    }
}

/** A budget warning Orbit has waiting for a super admin: already worded, to be said by their own Brick in their direct chat with it. */
export interface BudgetWarningMessage {
    key: string;
    botId: string;
    address: string;
    text: string;
}

const BUDGET_KEY = /^budget-[0-9a-f]{40}$/;

/**
 * Says the budget warnings Orbit has waiting, on the same recovery tick and by the same rules as a report notice: the chat keeps one
 * message per key, and a warning the chat already took is only reported sent, never said again. Orbit offers one that could not be said
 * (the person has no chat with the Brick yet, the chat did not answer) again later.
 */
export async function deliverBudgetWarnings(
    work: (body: object) => Promise<{ messages?: BudgetWarningMessage[] }>,
    say: (botId: string, address: string, text: string, key: string) => Promise<boolean>,
    said: SaidNotices = saidHere
): Promise<void> {
    const batch = await work({ action: 'claim' }).catch(() => undefined);
    for (const message of Array.isArray(batch?.messages) ? batch.messages : []) {
        if (typeof message?.key !== 'string' || !BUDGET_KEY.test(message.key)) continue;
        if (![message.botId, message.address, message.text].every((part) => typeof part === 'string' && part.trim())) continue;
        let done = await said.has(message.key).catch(() => false);
        if (!done && (await say(message.botId, message.address, message.text, message.key).catch(() => false))) {
            await said.add(message.key);
            done = true;
        }
        if (done) await work({ action: 'sent', key: message.key }).catch(() => undefined);
    }
}
