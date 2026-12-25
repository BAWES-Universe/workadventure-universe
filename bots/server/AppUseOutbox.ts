import { validAppAttemptId, validAppUseId, type AppUseSettle, type OwnUseOutcome } from '../mcp/AppUse';
import { DELETE_IF_UNCHANGED, type EvidenceRedis } from './ComputerEvidenceStore';

export interface AppReceiptRedis extends Pick<EvidenceRedis, 'eval'> {
    hScanIterator(key: string, options: { COUNT: number }): AsyncIterable<{ field: string | Buffer; value: string | Buffer }>;
}

// Only Orbit identifiers and the outcome. No credentials, addresses, tool inputs or App results.
const PENDING = 'bots:app-use:own:pending:v1';
const PREPARED = 'prepared:';
const PREPARE_MS = 30_000;
type Ids = [botId: string, serverId: string, callId: string, attemptId?: string];
type Attempt = Required<Ids>;

// The four-ID intent shares a hash with the three-ID receipt so Redis serializes
// dispatch and recovery across replicas. Keep the intent past its deadline until
// it becomes a withdrawal. Expiring the field itself would lose crash recovery.
export const APP_USE_INTENT = `
local field, mode, arg = ARGV[1], ARGV[2], ARGV[3]
local prefix = '${PREPARED}'
local old = redis.call('HGET', KEYS[1], field)
if mode == 'prepare' then
    if old or redis.call('HEXISTS', KEYS[1], arg) == 1 then return 0 end
elseif not old or string.sub(old, 1, #prefix) ~= prefix then
    return 0
end
if mode == 'cancel' then return redis.call('HDEL', KEYS[1], field) end
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
if mode == 'prepare' then
    return redis.call('HSETNX', KEYS[1], field, prefix .. (now + ${PREPARE_MS}))
end
local deadline = tonumber(string.sub(old, #prefix + 1))
if not deadline then return 0 end
if mode == 'dispatch' and now < deadline then
    if redis.call('HSETNX', KEYS[1], arg, 'unknown') == 0 then return 0 end
    return redis.call('HDEL', KEYS[1], field)
end
if mode == 'expire' and old == arg and now >= deadline then
    redis.call('HSET', KEYS[1], field, 'failed')
    return 1
end
return 0
`;

// A late "unknown" must not replace a confirmed result during a rolling restart.
export const SAVE_APP_RECEIPT = `
local old = redis.call('HGET', KEYS[1], ARGV[1])
local prefix = '${PREPARED}'
local withdrawal = ARGV[2] == 'failed' and old and string.sub(old, 1, #prefix) == prefix
if old and old ~= 'unknown' and not withdrawal then return old end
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
            if (ids[3]) ids[3] = ids[3].toLowerCase();
            return this.saveAndSend(ids, settlement.outcome);
        },
        {
            available: () => !!this.client(),
            prepare: (...ids: Attempt) => this.intent('prepare', ids),
            dispatch: (...ids: Attempt) => this.intent('dispatch', ids),
            cancel: async (...ids: Attempt) => { await this.intent('cancel', ids); },
        }
    );

    private async intent(mode: 'prepare' | 'dispatch' | 'cancel', ids: Attempt): Promise<boolean> {
        if (ids.length !== 4 || !validIds(ids, 'failed')) return false;
        // Orbit binds UUIDs case-insensitively. A second spelling must never
        // leave a separate intent that could expire after the first dispatched.
        ids[3] = ids[3].toLowerCase();
        const field = JSON.stringify(ids);
        if (this.unsaved.has(field)) return false;
        try {
            const store = this.client();
            if (!store) return false;
            return await this.within(store.eval(APP_USE_INTENT, {
                keys: [PENDING],
                arguments: [field, mode, JSON.stringify(ids.slice(0, 3))],
            })) === 1;
        } catch {
            // A timeout may have committed. Only an acknowledged dispatch lets the App run.
            console.warn('[Apps] Could not confirm a change to an App authorization intent.');
            return false;
        }
    }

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
                if (ids.length === 4) await this.dropLeftover(store, ids);
            }
        } catch {
            console.warn('[Apps] Could not save a receipt. Retaining it for delivery.');
        }
        return this.deliver(ids, field, outcome);
    }

    /**
     * A withdrawal says no App call happened for this attempt. Saving it already stops any later dispatch (the intent is no longer
     * "prepared"). A dispatch whose answer was late may have committed before that: its `unknown` receipt is left over, and sent
     * before the withdrawal it would keep Orbit's hold pending for an action that never ran. Take it away, only while it still says
     * `unknown`, so a confirmed result is never touched.
     */
    private async dropLeftover(store: AppReceiptRedis, ids: Ids): Promise<void> {
        try {
            await this.within(store.eval(DELETE_IF_UNCHANGED, { keys: [PENDING], arguments: [JSON.stringify(ids.slice(0, 3)), 'unknown'] }));
        } catch {
            // The withdrawal itself is saved; only the order of two reports to Orbit is at stake, never a charge
            console.warn('[Apps] Could not clear a leftover receipt of a withdrawn attempt.');
        }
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
            if (outcome.startsWith(PREPARED)) {
                const ids = idsOf(id, 'failed');
                if (!ids || ids.length !== 4) continue;
                // HSCAN may have seen an intent since dispatched or cancelled by another replica.
                try {
                    const expired = await this.within(store.eval(APP_USE_INTENT, {
                        keys: [PENDING],
                        arguments: [id, 'expire', outcome],
                    }));
                    if (expired !== 1) continue;
                } catch {
                    // A late reply can leave either an intent or a durable withdrawal for the next scan.
                    console.warn('[Apps] Could not check an authorization deadline. Will try again.');
                    continue;
                }
                await this.deliver(ids, id, 'failed');
                continue;
            }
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
