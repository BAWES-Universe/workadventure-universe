/** Evidence lives for one run. Bind ids to the connection that actually answered, after routing and approval checks. */
import { onlySeen, refOf, type RaisedRef } from './BrickCheckRecords';

/** Same scratch-space bound as the original tell-once guard. An overflow makes the read partial. */
const SEEN_MAX = 600_000;
type Payment = { at: number; state: string };
/** The words for money owed or a payment that did not go through, as a model may put it. */
const OWED = ['bill', 'unpaid', 'due', 'payment_failed', 'failed', 'overdue', 'past_due', 'outstanding', 'declined', 'payment_declined'];
/** The words of an App's row that say where the money stands. */
const KNOWN = ['paid', 'settled', 'reversed', 'failed', 'unpaid', 'due'];
type Read = { source?: string; ids: Set<string>; payments: Map<string, Payment>; lookup: string; complete: boolean };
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
        const date = row.timestamp ?? row.created_at ?? row.date ?? row.at;
        const state = row.payment_status ?? row.status ?? row.state;
        if (typeof ref !== 'string' || typeof date !== 'string' || typeof state !== 'string') continue;
        const at = Date.parse(date);
        if (Number.isFinite(at) && at > (payments.get(ref)?.at ?? -Infinity)) payments.set(ref, { at, state });
    }
    return partial ? 'partial' : 'ok';
}

export class CheckReads {
    private readonly reads: Read[] = [];
    private size = 0;
    incomplete = false;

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

    verify(refs: RaisedRef[]): { original: RaisedRef; actual: RaisedRef }[] {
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
            let latest: Payment | undefined;
            for (const read of hits) {
                if (read.source && read.source !== source) continue;
                const payment = read.payments.get(actual.ref);
                if (payment && (!latest || payment.at > latest.at)) latest = payment;
            }
            // The newest dated row decides, when its word and the model's are both about money. A newer word not known here (a refund, a
            // dispute) leaves the model's: an older row must never speak over it
            if (latest && KNOWN.includes(latest.state) && actual.state && (OWED.includes(actual.state) || KNOWN.includes(actual.state))) actual.state = latest.state;
            return [{ original, actual }];
        });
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
