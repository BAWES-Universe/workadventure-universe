import type { AppUseSettle, OwnUseOutcome } from '../mcp/AppUse';
import { DELETE_IF_UNCHANGED, type EvidenceRedis } from './ComputerEvidenceStore';

export interface AppReceiptRedis extends Pick<EvidenceRedis, 'eval'> {
    hScanIterator(key: string, options: { COUNT: number }): AsyncIterable<{ field: string | Buffer; value: string | Buffer }>;
}

// Only Orbit identifiers and the outcome. No credentials, addresses, tool inputs or App results.
const PENDING = 'bots:app-use:own:pending:v1';
type Ids = [botId: string, serverId: string, callId: string];

// A late "unknown" must not replace a confirmed result during a rolling restart.
export const SAVE_APP_RECEIPT = `
local old = redis.call('HGET', KEYS[1], ARGV[1])
if old and old ~= 'unknown' then return old end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
return ARGV[2]
`;

function idsOf(field: string): Ids | null {
    try {
        const ids = JSON.parse(field);
        if (Array.isArray(ids) && ids.length === 3 && ids.every((id) => typeof id === 'string' && id.trim() && id.length <= 200)
            && JSON.stringify(ids) === field) return ids as Ids;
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

    constructor(private readonly client: () => AppReceiptRedis | null, private readonly send: AppUseSettle) {}

    readonly settle: AppUseSettle = Object.assign(
        async (...[botId, serverId, callId, settlement]: Parameters<AppUseSettle>) => {
            if (typeof settlement === 'string') return this.send(botId, serverId, callId, settlement);
            return this.saveAndSend([botId, serverId, callId], settlement.outcome);
        },
        { available: () => !!this.client() }
    );

    private async saveAndSend(ids: Ids, result: OwnUseOutcome): Promise<boolean> {
        const field = JSON.stringify(ids);
        const previous = this.unsaved.get(field);
        const outcome = previous && previous !== 'unknown' ? previous : result;
        this.unsaved.set(field, outcome);
        const store = this.client();
        if (store) {
            try {
                const saved = await store.eval(SAVE_APP_RECEIPT, { keys: [PENDING], arguments: [field, outcome] });
                if (this.unsaved.get(field) === outcome) this.unsaved.delete(field);
                if (saved !== outcome) return false;
            } catch {
                console.warn('[Apps] Could not save a receipt. Retaining it for delivery.');
            }
        }
        return this.deliver(ids, field, outcome);
    }

    private async deliver(ids: Ids, field: string, outcome: OwnUseOutcome): Promise<boolean> {
        try {
            if (!(await this.send(...ids, { ownUse: true, outcome }))) return false;
            if (this.unsaved.get(field) === outcome) this.unsaved.delete(field);
            // A delayed acknowledgement for "unknown" cannot discard a newer final outcome.
            await this.client()?.eval(DELETE_IF_UNCHANGED, { keys: [PENDING], arguments: [field, outcome] });
            return true;
        } catch {
            return false;
        }
    }

    async resume(): Promise<void> {
        if (this.replaying) return;
        this.replaying = true;
        try {
            const store = this.client();
            if (store) {
                for await (const { field, value } of store.hScanIterator(PENDING, { COUNT: 100 })) {
                    const id = field.toString();
                    const ids = idsOf(id);
                    const outcome = value.toString();
                    if (ids && (outcome === 'ok' || outcome === 'failed' || outcome === 'unknown')) {
                        await this.deliver(ids, id, outcome);
                    }
                }
            }
        } catch {
            console.warn('[Apps] Could not read pending receipts. Will try again.');
        } finally {
            for (const [field, outcome] of this.unsaved) {
                const ids = idsOf(field);
                if (ids) await this.saveAndSend(ids, outcome);
            }
            this.replaying = false;
        }
    }
}
