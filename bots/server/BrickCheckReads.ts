/** Evidence lives for one run. Bind ids to the connection that actually answered, after routing and approval checks. */
import { meaning, onlySeen, refOf, type RaisedRef } from './BrickCheckRecords';

/** Same scratch-space bound as the original tell-once guard. An overflow makes the read partial. */
const SEEN_MAX = 600_000;
/** `at`: the latest time a receipt gives, with the state it has then; null when none gives one. `tie`: two of that time disagree. `untimed`: the states of receipts that give no time. */
type Payment = { at: number | null; state: string; tie?: boolean; untimed: string[] };
type Read = { source?: string; ids: Set<string>; payments: Map<string, Payment>; lookup: string; complete: boolean };

/** The words a receipt gives a state in. Anything else in a `status` field is not about a payment. */
const RECEIPT_STATES = new Set([
    'paid', 'settled', 'reversed', 'failed', 'payment_failed', 'unpaid', 'due', 'overdue', 'refunded', 'partially_refunded',
    'void', 'voided', 'declined', 'canceled', 'cancelled', 'disputed', 'chargeback', 'charged_back',
]);
/** When a receipt says it was: its own words for it, or seconds or milliseconds since 1970. */
const timeOf = (date: unknown): number | null => {
    const at = typeof date === 'string' ? Date.parse(date) : typeof date === 'number' && date > 0 ? (date < 1e12 ? date * 1000 : date) : NaN;
    return Number.isFinite(at) ? at : null;
};
const differs = (a: string, b: string): boolean => (meaning(a) ?? a) !== (meaning(b) ?? b);
/** Of the dated receipts the later counts, and of two at one time that disagree, neither. Those with no time are kept beside them. */
const later = (held: Payment | undefined, next: Payment): Payment => {
    if (!held) return next;
    const untimed = [...new Set([...held.untimed, ...next.untimed])];
    if (next.at === null || (held.at !== null && held.at > next.at)) return { ...held, untimed };
    if (held.at === null || next.at > held.at) return { ...next, untimed };
    return { ...held, tie: held.tie || next.tie || differs(held.state, next.state), untimed };
};
const latestOf = (...dates: unknown[]): number | undefined => {
    const times = dates.map(timeOf).filter((at): at is number => at !== null);
    return times.length ? Math.max(...times) : undefined;
};

const ID_FIELD = /^(?:id|ids|ref|uid|(?:invoice|payment|transaction|thread|message|resource|order|alert|event|record|item|issue|task|ticket|external)_?(?:id|ids|ref|number))$/i;

/**
 * Inspect structured answers (including JSON inside App text blocks). Never infer a receipt from a sender,
 * subject or a nearby amount. A later timestamp and the same invoice/payment reference are both required.
 */
function inspect(text: string, { ids, payments }: Read): 'ok' | 'partial' | 'failed' {
    if (!text.trim() || text.trim() === 'null') return 'failed';
    let partial = /Only the first [\d,]+ of [\d,]+ characters fit|left out because the whole answer was too long/.test(text);
    const pending: unknown[] = [text];
    while (pending.length) {
        const value = pending.pop();
        if (typeof value === 'string' && /^[\s]*[\[{]/.test(value)) {
            try {
                pending.push(JSON.parse(value));
            } catch {
                // A text answer may start with a bracket. Cuts from our tools are recognised above.
            }
        }
        if (value === null || typeof value !== 'object') continue;
        const row = value as Record<string, unknown>;
        if (row.error || row.permission === 'denied' || row.access === 'denied' || row.isError === true || row.success === false || row.successful === false || row.ok === false ||
            row.status === 'denied' || row.status === 'forbidden' || row.status === 'permission_denied' || (row.url && row.summary && !row.content)) return 'failed';
        if (row.truncated === true || row.partial === true || row.has_more === true || row.hasMore === true || row.nextPageToken || row.next_page_token) partial = true;
        for (const [key, nested] of Object.entries(row)) {
            // Never mine message bodies, arbitrary substrings, titles or senders for identifiers.
            if (ID_FIELD.test(key)) {
                for (const id of Array.isArray(nested) ? nested : [nested]) {
                    if (typeof id === 'string' || Number.isSafeInteger(id)) ids.add(String(id));
                }
            }
            if (typeof nested === 'object' || (typeof nested === 'string' && ['text', 'data', 'result'].includes(key))) pending.push(nested);
        }
        const ref = row.invoiceId ?? row.invoice_id ?? row.paymentId ?? row.payment_id ?? row.id;
        const said = row.payment_status ?? row.status ?? row.state;
        // "paid" or "succeeded" on a thing marked as given back says nothing about money that stayed
        const state = row.refunded === true ? 'refunded' : row.disputed === true ? 'disputed' : typeof said === 'string' ? said.toLowerCase() : '';
        if (typeof ref !== 'string' || !RECEIPT_STATES.has(state)) continue;
        // When it came to be in this state: `paid_at` says that of a payment that stayed. A later state has its own time, and a `paid_at` kept
        // from before must not stand in for it
        const changed = state === 'paid' || state === 'settled' ? row.paid_at ?? row.updated_at ?? row.created_at : row.updated_at ?? latestOf(row.created_at, row.paid_at);
        const at = timeOf(row.timestamp ?? changed ?? row.date ?? row.at ?? row.created);
        payments.set(ref, later(payments.get(ref), at === null ? { at, state: '', untimed: [state] } : { at, state, untimed: [] }));
    }
    return partial ? 'partial' : 'ok';
}

export class CheckReads {
    private readonly reads: Read[] = [];
    private size = 0;
    incomplete = false;
    /** A read the check asked for was never run, for want of a step. Said under a briefing even while a card waits. */
    skipped = false;

    /** An error is never evidence, however confidently a model says it finished. */
    add(text: string, source?: string | null, args?: Record<string, unknown>): string {
        const read: Read = { source: source ?? undefined, ids: new Set(), payments: new Map(), lookup: JSON.stringify(args ?? {}), complete: false };
        const status = inspect(text, read);
        // A cut or paged answer proves nothing about what it does not show: only a whole one can say there is no later receipt
        read.complete = status === 'ok';
        this.size += text.length + read.lookup.length;
        if (status !== 'ok' || this.size > SEEN_MAX) this.incomplete = true;
        // A null source denotes an App catalogue lookup. A web read is undefined.
        if (source !== null && status !== 'failed' && this.size <= SEEN_MAX) this.reads.push(read);
        return text;
    }

    get readAnything(): boolean {
        return this.reads.length > 0;
    }

    verify(refs: RaisedRef[]): { original: RaisedRef; actual: RaisedRef; conflicted: boolean }[] {
        return refs.flatMap((original) => {
            if (original.ref.length < 4) return [];
            const hits = this.reads.filter((read) => read.ids.has(original.ref));
            if (!hits.length) return [];
            const sources = new Set(hits.map((read) => read.source));
            // Two Apps can use the same id. Require an exact source match when ambiguous.
            if (sources.size > 1 && !sources.has(original.source)) return [];
            const source = sources.size === 1 ? hits[0].source ?? original.source : original.source;
            const actual = refOf({ ...original, source });
            if (!actual) return [];
            const latest = this.latest(actual.ref, source, hits);
            // The receipt's word, so a thing is recorded the same way each time; the model's own when two of one time cannot say which is later
            // Only a receipt with a time. One without cannot be placed before or after it, so when they disagree the dated one never calls the
            // money fine, and news against it is never held back. Either way the check has not settled it
            const conflicted = !!latest && (latest.tie || (latest.at !== null && latest.untimed.some((state) => differs(latest.state, state))));
            if (latest && latest.at !== null && !latest.tie && (!conflicted || meaning(latest.state) !== 'paid') && meaning(actual.state)) actual.state = latest.state;
            return [{ original, actual, conflicted }];
        });
    }

    private latest(ref: string, source: string | undefined, hits: Read[]): Payment | undefined {
        return hits.reduce<Payment | undefined>((found, read) => {
            if (read.source && read.source !== source) return found;
            const payment = read.payments.get(ref);
            return payment ? later(found, payment) : found;
        }, undefined);
    }

    /**
     * A bill found in an inbox needs a second same-source lookup or an already visible dated settlement. A lookup that only asks, with
     * nothing in its answer, counts when that answer was whole: a partial empty answer has not shown there is no later receipt.
     */
    needsReceiptLookup(refs: RaisedRef[]): boolean {
        return this.verify(refs).some(({ actual }) => {
            if (!actual.state || !['bill', 'unpaid', 'due', 'payment_failed', 'failed'].includes(actual.state)) return false;
            const same = this.reads.filter((read) => read.source === actual.source);
            const first = same.findIndex((read) => read.ids.has(actual.ref));
            return first >= 0 && !same.slice(first + 1).some((read) => read.ids.has(actual.ref) || (read.complete && onlySeen([actual], read.lookup).length > 0));
        });
    }
}
