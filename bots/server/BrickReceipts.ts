/**
 * Where a delivered message waits for Orbit to keep its receipt. A message that went out with things Orbit could not be told it carried must never be said again
 * or thought again, by this server after a restart or by another one the lease moves to: the event id and the report sit here, beside the run, until Orbit has them.
 * One hash per run, `brick:receipt:<run id>`, holding the record as JSON. It holds ids (the run's, the event's, the source's own ids and states) and the text the message
 * said, nothing else. The 24 hours is a technical safety bound for a record nothing ever settles, never a promise to a person. Without Redis the runner's own memory keeps it.
 */
import type { EvidenceRedis } from './ComputerEvidenceStore';
import type { KeptReport, RunReport } from './BrickRunner';
import { refsOf } from './BrickCheckRecords';

export const RECEIPT_PREFIX = 'brick:receipt:';
export const RECEIPT_TTL_SECONDS = 24 * 60 * 60;

/** What waits: the delivered event and how Orbit is to be told of it, and what is still owed after (the run's report, or the goal's "asked"). */
export interface PendingReceipt {
    eventId: string;
    kept: KeptReport;
    /** The run's report, when it was not reported yet (a message that was said and then handed out again). */
    report?: RunReport;
    /** The run was reported already and only its goal question is left to confirm (no hand-out will come back for it). */
    asked?: boolean;
    receiptKept?: boolean;
    /** When it was first kept (ms): a retry never starts the 24 hours again, and one past them is let go. */
    since?: number;
}

/** Seconds a receipt may still wait, from when it was first kept (at least 1, so the store always has an end for it). */
export function receiptSecondsLeft(receipt: PendingReceipt, now: number): number {
    return Math.max(1, Math.min(RECEIPT_TTL_SECONDS, Math.ceil(((receipt.since ?? now) + RECEIPT_TTL_SECONDS * 1000 - now) / 1000)));
}

export function receiptExpired(receipt: PendingReceipt, now: number): boolean {
    return receipt.since !== undefined && now - receipt.since >= RECEIPT_TTL_SECONDS * 1000;
}

export interface ReceiptStore {
    /** False when the store could not keep it (it then waits in this server's memory, and is put again each round). */
    put(runId: string, receipt: PendingReceipt): Promise<boolean>;
    /** Null only when nothing waits (or there is no store). A store that could not be read THROWS: that is never "nothing waits". */
    get(runId: string): Promise<PendingReceipt | null>;
    delete(runId: string): Promise<void>;
    /** Some of what waits (the store decides which), so a server that did not make them settles them too. */
    some(limit: number): Promise<Array<[string, PendingReceipt]>>;
}

/** A record as it is read back: only the shape this server writes, with nothing else in it. */
export function receiptOf(raw: unknown): PendingReceipt | null {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const one = raw as Record<string, unknown>;
    const kept = one.kept as Record<string, unknown> | undefined;
    if (typeof one.eventId !== 'string' || !one.eventId || one.eventId.length > 255 || typeof kept !== 'object' || kept === null) return null;
    if ((kept.outcome !== 'spoke' && kept.outcome !== 'waiting') || typeof kept.result !== 'string') return null;
    const report = typeof one.report === 'object' && one.report !== null ? (one.report as RunReport) : undefined;
    return {
        eventId: one.eventId,
        kept: { ...(kept as unknown as KeptReport), raised: refsOf(kept.raised), ...(kept.held ? { held: refsOf(kept.held) } : {}) },
        ...(report && typeof report.state === 'string' ? { report } : {}),
        ...(one.asked === true ? { asked: true } : {}),
        ...(one.receiptKept === true ? { receiptKept: true } : {}),
        ...(typeof one.since === 'number' && Number.isFinite(one.since) ? { since: one.since } : {}),
    };
}

export class RedisReceipts implements ReceiptStore {
    constructor(
        private readonly redis: () => EvidenceRedis | null,
        private readonly log: Pick<Console, 'warn'> = console,
        /** Whether there is a store that should answer: then no client means it is down, not that there is none. */
        private readonly expected: () => boolean = () => false
    ) {}

    async put(runId: string, receipt: PendingReceipt): Promise<boolean> {
        const redis = this.redis();
        if (!redis) return !this.expected();
        try {
            const key = RECEIPT_PREFIX + runId;
            await redis.hSet(key, 'v', JSON.stringify(receipt));
            await redis.expire(key, receiptSecondsLeft(receipt, Date.now()));
            return true;
        } catch (error) {
            this.log.warn('[BrickReceipts] Could not keep a receipt waiting:', error instanceof Error ? error.message : error);
            return false;
        }
    }

    async get(runId: string): Promise<PendingReceipt | null> {
        const redis = this.redis();
        if (!redis && this.expected()) throw new Error('The receipt store is down');
        if (!redis) return null;
        const row = await redis.hGetAll(RECEIPT_PREFIX + runId);
        if (!row.v) return null;
        try {
            return receiptOf(JSON.parse(row.v));
        } catch {
            return null;
        }
    }

    async delete(runId: string): Promise<void> {
        const redis = this.redis();
        if (!redis) return;
        try {
            await redis.hDel(RECEIPT_PREFIX + runId, 'v');
        } catch (error) {
            this.log.warn('[BrickReceipts] Could not drop a settled receipt:', error instanceof Error ? error.message : error);
        }
    }

    async some(limit: number): Promise<Array<[string, PendingReceipt]>> {
        const redis = this.redis();
        if (!redis) return [];
        const found: Array<[string, PendingReceipt]> = [];
        try {
            let cursor = 0;
            do {
                const page = await redis.scan(cursor, { MATCH: RECEIPT_PREFIX + '*', COUNT: 50 });
                cursor = page.cursor;
                for (const key of page.keys) {
                    if (found.length >= limit) return found;
                    const runId = key.slice(RECEIPT_PREFIX.length);
                    const receipt = await this.get(runId).catch(() => null);
                    if (receipt) found.push([runId, receipt]);
                }
            } while (cursor !== 0);
        } catch {
            // A store that cannot be listed says nothing: what is in memory still goes on
        }
        return found;
    }
}
