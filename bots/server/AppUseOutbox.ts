import { validAppAttemptId, validAppUseId, type AppUseSettle, type OwnUseOutcome } from '../mcp/AppUse';
import { DELETE_IF_UNCHANGED, type EvidenceRedis } from './ComputerEvidenceStore';

export interface AppReceiptRedis extends Pick<EvidenceRedis, 'eval'> {
    hScanIterator(key: string, options: { COUNT: number }): AsyncIterable<{ field: string | Buffer; value: string | Buffer }>;
}

// Only Orbit identifiers and the outcome. No credentials, addresses, tool inputs or App results.
const PENDING = 'bots:app-use:own:pending:v1';
type Ids = [botId: string, serverId: string, callId: string, attemptId?: string];

// A late "unknown" must not replace a confirmed result during a rolling restart.
export const SAVE_APP_RECEIPT = `
local old = redis.call('HGET', KEYS[1], ARGV[1])
if old and old ~= 'unknown' then return old end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
return ARGV[2]
`;

function validIds(ids: unknown, outcome: OwnUseOutcome): ids is Ids {
    if (!Array.isArray(ids) || (ids.length !== 3 && ids.length !== 4)) return false;
    if (!ids.slice(0, 3).every(validAppUseId)) return false;
    // An unacknowledged authorization may be withdrawn only for the attempt that asked for it.
    return ids.length === 3 || (outcome === 'failed' && validAppAttemptId(ids[3]));
}

function idsOf(field: string, outcome: OwnUseOutcome): Ids | null {
    try {
        const ids = JSON.parse(field);
        if (validIds(ids, outcome) && JSON.stringify(ids) === field) return ids;
    } catch {
        // A damaged entry must not prevent delivery of the next one.
    }
    return null;
}

/** Redis survives a Brick restart. Only Orbit's idempotent report is available here, never the App action. */
export class AppUseOutbox {
    private replaying = false;
    // The store can disconnect between authorization and the result. Keep those
    // replies in memory until Redis or Orbit takes them, beyond the short retries.
    private readonly unsaved = new Map<string, OwnUseOutcome>();

    constructor(
        private readonly client: () => AppReceiptRedis | null,
        private readonly send: AppUseSettle,
        private readonly deadlineMs = 3_000
    ) {}

    // As in ComputerEvidenceStore, a connected Redis client may go silent. Late commands remain safe because
    // the scripts compare the stored outcome before changing it.
    private async within<T>(work: Promise<T>): Promise<T> {
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Receipt store did not answer in time')), this.deadlineMs);
            timer.unref?.();
        });
        try {
            return await Promise.race([work, late]);
        } finally {
            clearTimeout(timer);
        }
    }

    readonly settle: AppUseSettle = Object.assign(
        async (...[botId, serverId, callId, settlement]: Parameters<AppUseSettle>) => {
            if (typeof settlement === 'string') return this.send(botId, serverId, callId, settlement);
            const ids: Ids = [botId, serverId, callId];
            if (settlement.attemptId !== undefined) ids.push(settlement.attemptId);
            if (!validIds(ids, settlement.outcome)) return false;
            return this.saveAndSend(ids, settlement.outcome);
        },
        { available: () => !!this.client() }
    );

    private async saveAndSend(ids: Ids, result: OwnUseOutcome): Promise<boolean> {
        const field = JSON.stringify(ids);
        const previous = this.unsaved.get(field);
        const outcome = previous && previous !== 'unknown' ? previous : result;
        this.unsaved.set(field, outcome);
        try {
            const store = this.client();
            if (store) {
                const saved = await this.within(store.eval(SAVE_APP_RECEIPT, { keys: [PENDING], arguments: [field, outcome] }));
                if (saved !== outcome && saved !== 'ok' && saved !== 'failed') throw new Error('Invalid receipt acknowledgement');
                if (this.unsaved.get(field) === outcome) this.unsaved.delete(field);
                if (saved !== outcome) return false;
            }
        } catch {
            console.warn('[Apps] Could not save a receipt. Retaining it for delivery.');
        }
        return this.deliver(ids, field, outcome);
    }

    private async deliver(ids: Ids, field: string, outcome: OwnUseOutcome): Promise<boolean> {
        const [botId, serverId, callId, attemptId] = ids;
        try {
            if (!(await this.send(botId, serverId, callId, { ownUse: true, outcome, ...(attemptId ? { attemptId } : {}) }))) return false;
        } catch {
            return false;
        }
        if (this.unsaved.get(field) === outcome) this.unsaved.delete(field);
        // The receipt is delivered. A delayed cleanup cannot discard a newer final outcome.
        try {
            const store = this.client();
            if (store) await this.within(store.eval(DELETE_IF_UNCHANGED, { keys: [PENDING], arguments: [field, outcome] }));
        } catch {
            console.warn('[Apps] Could not clear a delivered receipt. It may be reported again.');
        }
        return true;
    }

    private async replayStored(store: AppReceiptRedis): Promise<void> {
        const scan = store.hScanIterator(PENDING, { COUNT: 100 })[Symbol.asyncIterator]();
        while (true) {
            const next = await this.within(scan.next());
            if (next.done) return;
            const id = next.value.field.toString();
            const outcome = next.value.value.toString();
            if (outcome !== 'ok' && outcome !== 'failed' && outcome !== 'unknown') continue;
            const ids = idsOf(id, outcome);
            if (ids) await this.deliver(ids, id, outcome);
        }
    }

    async resume(): Promise<void> {
        if (this.replaying) return;
        this.replaying = true;
        try {
            try {
                const store = this.client();
                if (store) await this.replayStored(store);
            } catch {
                console.warn('[Apps] Could not read pending receipts. Will try again.');
            }
            for (const [field, outcome] of [...this.unsaved]) {
                const ids = idsOf(field, outcome);
                if (ids && this.unsaved.get(field) === outcome) await this.saveAndSend(ids, outcome);
            }
        } finally {
            this.replaying = false;
        }
    }
}
