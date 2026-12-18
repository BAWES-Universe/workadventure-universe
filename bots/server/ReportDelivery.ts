import { getClient } from '@sentry/node';
import type { Event } from '@sentry/core';
import { KINDS, AREAS, REPORT_FAILURES } from '../ai/ReportTools';
import { VERSION, EVENT_KEY, REPORT_TOOLS, reasonsFor } from '../ai/ReportCodes';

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

export interface ReportWork {
    diagnostic?: Diagnostic;
    notice?: { key: string; botId: string; address: string; release: string };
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
const tries = new Map<string, number>();
const REMEMBERED = 500;

/** For tests: forget what was tried. */
export function forgetReportTries(): void {
    tries.clear();
}

/** Reuse the durable-inbox recovery tick. An outage leaves work leased until the next retry.
 * Both destinations use stable transaction identifiers, including after an acknowledgement is lost. */
export async function deliverReports(
    work: (body: object) => Promise<ReportWork>,
    say: (botId: string, address: string, text: string, key: string) => Promise<boolean>,
    send: (event: Event) => Promise<boolean> = transmit,
    live = process.env.RELEASE_VERSION
): Promise<void> {
    const release = live && VERSION.test(live) && live.startsWith('v') ? live : undefined;
    const batch = await work({ action: 'claim', release }).catch(() => undefined);
    if (!batch) return;
    const { diagnostic, notice } = batch;
    const event = diagnostic && diagnosticEvent(diagnostic);
    if (event && event.event_id && (tries.get(event.event_id) ?? 0) < MAX_SEND_TRIES) {
        if (await send(event).catch(() => false)) {
            tries.delete(event.event_id);
            await work({ action: 'event', key: event.event_id }).catch(() => undefined);
        } else {
            if (tries.size >= REMEMBERED) tries.delete(tries.keys().next().value as string);
            tries.set(event.event_id, (tries.get(event.event_id) ?? 0) + 1);
        }
    }
    if (notice && VERSION.test(notice.release) && /^[0-9a-f]{64}$/.test(notice.key)) {
        const words = 'A problem you reported is fixed in ' + notice.release + '.\nتم إصلاح مشكلة أبلغت عنها في الإصدار ' + notice.release + '.';
        if (await say(notice.botId, notice.address, words, notice.key).catch(() => false)) {
            await work({ action: 'notice', key: notice.key }).catch(() => undefined);
        }
    }
}
