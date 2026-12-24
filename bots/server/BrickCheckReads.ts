/** Evidence lives for one run. Bind ids to the connection that actually answered, after routing and approval checks. */
import { meaning, onlySeen, refOf, type RaisedRef } from './BrickCheckRecords';

/** Same scratch-space bound as the original tell-once guard. An overflow makes the read partial. */
const SEEN_MAX = 600_000;
/** `at` null: the receipt gives no time, or one of those merged did not (`dated`: one did). `tie`: another that cannot be told apart in time says something else, so neither is the later one. */
type Payment = { at: number | null; state: string; tie?: boolean; dated?: boolean };

/** The words a receipt gives a state in. Anything else in a `status` field is not about a payment. */
const RECEIPT_STATES = new Set([
    'paid', 'settled', 'reversed', 'failed', 'payment_failed', 'unpaid', 'due', 'overdue', 'refunded', 'partially_refunded',
    'void', 'voided', 'declined', 'canceled', 'cancelled', 'disputed', 'chargeback', 'charged_back',
]);
/** The only words that say money arrived. Any other word an App gives a thing does not show a payment. */
const PAID_WORDS = new Set(['paid', 'settled', 'succeeded', 'success', 'successful', 'complete', 'completed']);
/** A web page that says in words that a payment did not go through, or came back. */
const MONEY = '(?:payment|invoice|charge|transfer|transaction)';
const TURNED = '(?:reversed|refunded|declined|failed|charged back|disputed|overdue|unpaid|uncollectible)';
const PAGE_TURNED_BACK = new RegExp(`\\b${MONEY}\\b[^.\\n"]{0,60}?\\b(${TURNED})\\b|\\b(${TURNED})\\b[^.\\n"]{0,30}?\\b${MONEY}\\b`, 'i');
/** A called-off thing the person's Brick calls called off too holds nothing against what it says. */
const CALLED_OFF = new Set(['canceled', 'cancelled']);
export const calledOff = (state?: string | null): boolean => !!state && CALLED_OFF.has(state);
/** A reference written out in words: letters, then `_` with a number, or `-` with a long one ("inv_42", "INV-2041"). */
const WRITTEN_ID = /\b[A-Za-z]{2,}(?:_[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*|-[A-Za-z0-9_-]*\d{3}[A-Za-z0-9_-]*)/g;
export const writtenIds = (words: string): string[] => (words.match(WRITTEN_ID) ?? []).map((id) => id.replace(/[-_]+$/, ''));

/** When a receipt says it was: its own words for it, or seconds or milliseconds since 1970. */
const timeOf = (date: unknown): number | null => {
    const at = typeof date === 'string' ? Date.parse(date) : typeof date === 'number' && date > 0 ? (date < 1e12 ? date * 1000 : date) : NaN;
    return Number.isFinite(at) ? at : null;
};
const differs = (a: string, b: string): boolean => (meaning(a) ?? a) !== (meaning(b) ?? b);
/** Every word an App gave a thing, payment or not: the latest ones, or all of them when time does not tell. */
type Standing = { at: number | null; states: Set<string> };
type Read = { source?: string; ids: Set<string>; payments: Map<string, Payment>; standing: Map<string, Standing>; lookup: string; complete: boolean; text: string };
const stands = (held: Standing | undefined, next: Standing): Standing => {
    if (!held) return next;
    if (held.at !== null && next.at !== null && held.at !== next.at) return next.at > held.at ? next : held;
    return { at: held.at === null || next.at === null ? null : held.at, states: new Set([...held.states, ...next.states]) };
};

/** The one of two receipts that counts: the later; of two at one time that disagree, neither. */
const later = (held: Payment | undefined, next: Payment): Payment => {
    if (!held) return next;
    // One with no time cannot be placed before or after any other, now or later
    if (held.at !== null && next.at !== null && held.at !== next.at) return next.at > held.at ? next : held;
    return { ...held, at: held.at === null || next.at === null ? null : held.at, dated: held.dated || next.dated, tie: held.tie || next.tie || differs(held.state, next.state) };
};

/** Whether `ref` stands in `text` on its own, not inside a longer id. */
const namesIn = (written: string, ref: string): boolean => {
    // A read is JSON text: the `n` of an escaped line break is no part of the id after it
    const text = written.replace(/\\[nrt]/g, ' ');
    const part = /[A-Za-z0-9_-]/;
    for (let at = text.indexOf(ref); at >= 0; at = text.indexOf(ref, at + 1)) {
        if (!part.test(text[at - 1] ?? '') && !part.test(text[at + ref.length] ?? '')) return true;
    }
    return false;
};
const ID_FIELD = /^(?:id|ids|ref|uid|(?:invoice|payment|transaction|thread|message|resource|order|alert|event|record|item|issue|task|ticket|external)_?(?:id|ids|ref|number))$/i;

/**
 * Inspect structured answers (including JSON inside App text blocks). Never infer a receipt from a sender,
 * subject or a nearby amount. A later timestamp and the same invoice/payment reference are both required.
 */
function inspect(text: string, { ids, payments, standing }: Read): 'ok' | 'partial' | 'failed' {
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
        const date = row.timestamp ?? row.paid_at ?? row.updated_at ?? row.created_at ?? row.date ?? row.at ?? row.created;
        const said = row.payment_status ?? row.status ?? row.state;
        // "paid" or "succeeded" on a thing marked as given back says nothing about money that stayed
        const state = row.refunded === true ? 'refunded' : row.disputed === true ? 'disputed' : typeof said === 'string' ? said.toLowerCase() : '';
        if (typeof ref !== 'string' || !state) continue;
        const at = timeOf(date);
        standing.set(ref, stands(standing.get(ref), { at, states: new Set([state]) }));
        if (!RECEIPT_STATES.has(state)) continue;
        payments.set(ref, later(payments.get(ref), { at, state, dated: at !== null }));
    }
    return partial ? 'partial' : 'ok';
}

export class CheckReads {
    private readonly reads: Read[] = [];
    private size = 0;
    incomplete = false;

    /** An error is never evidence, however confidently a model says it finished. */
    add(text: string, source?: string | null, args?: Record<string, unknown>): string {
        const read: Read = { source: source ?? undefined, ids: new Set(), payments: new Map(), standing: new Map(), lookup: JSON.stringify(args ?? {}), complete: false, text };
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
            const latest = this.latest(actual.ref, source, hits);
            // The receipt's word, so a thing is recorded the same way each time; the model's own when two of one time cannot say which is later
            // Only a receipt with a time: one without cannot be told from an older one, so it only holds a goal back (`against`)
            if (latest && !latest.tie && latest.dated && meaning(actual.state)) actual.state = latest.state;
            return [{ original, actual }];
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
     * What the receipts read hold against closing a goal. For a thing listed: a later receipt that means something else than the state
     * given, or, with no state the receipts know, one that is not paid. That goes too for one listed under an App that does not hold it, and
     * for one whose id the records never take (`unrecorded`, judged by the latest receipt any App has for it). For an id only named in the
     * words: a latest receipt that is not paid. `state` is null when two receipts of one time disagree, so none can be called the later.
     * `listed`: the model listed it, not only wrote it.
     */
    against(cited: RaisedRef[], words: string, unrecorded: { ref: string; state?: string }[] = []): { ref: string; state: string | null; listed: boolean }[] {
        const out: { ref: string; state: string | null; listed: boolean }[] = [];
        const judge = (ref: string, latest: Payment, given: string | undefined, listed: boolean) => {
            const said = meaning(given);
            if (!latest.tie && given === latest.state && CALLED_OFF.has(latest.state)) return;
            if (latest.tie) out.push({ ref, state: null, listed });
            else if (said ? said !== meaning(latest.state) : meaning(latest.state) !== 'paid') out.push({ ref, state: latest.state, listed });
        };
        const placed = this.verify(cited);
        for (const { original, actual } of placed) {
            const latest = this.latest(actual.ref, actual.source, this.reads.filter((read) => read.ids.has(actual.ref)));
            if (latest) judge(actual.ref, latest, original.state, true);
        }
        const known = new Set(placed.map((one) => one.original.ref));
        const listed = new Map([...unrecorded, ...cited].map((one) => [one.ref, one.state]));
        for (const ref of new Set(this.reads.flatMap((read) => [...read.payments.keys()]))) {
            if (ref.length < 4 || known.has(ref)) continue;
            // A word with no digit in it ("production") is an ordinary word far more often than a reference
            if (!listed.has(ref) && !(/\d/.test(ref) && namesIn(words, ref))) continue;
            const latest = this.reads.reduce<Payment | undefined>((found, read) => {
                const payment = read.payments.get(ref);
                return payment ? later(found, payment) : found;
            }, undefined);
            if (latest) judge(ref, latest, listed.get(ref), listed.has(ref));
        }
        return out;
    }

    /** Every numbered thing whose latest receipt does not say it is paid. */
    unsettled(): { ref: string; state: string | null }[] {
        return [...new Set(this.reads.flatMap((read) => [...read.payments.keys()]))].filter((ref) => /\d/.test(ref)).flatMap((ref) => {
            const latest = this.reads.reduce<Payment | undefined>((found, read) => {
                const payment = read.payments.get(ref);
                return payment ? later(found, payment) : found;
            }, undefined)!;
            return latest.tie || meaning(latest.state) !== 'paid' ? [{ ref, state: latest.tie ? null : latest.state }] : [];
        });
    }

    /**
     * For a claim that money arrived: which of `refs` an App gives a word that does not say so ("open", "pending", "canceled"). With no
     * `refs`, every numbered thing read.
     */
    notPaid(refs?: string[]): { ref: string; state: string }[] {
        const wanted = refs ?? [...new Set(this.reads.flatMap((read) => [...read.standing.keys()]))].filter((ref) => /\d/.test(ref));
        return [...new Set(wanted)].flatMap((ref) => {
            const latest = this.reads.reduce<Standing | undefined>((found, read) => {
                const one = read.standing.get(ref);
                return one ? stands(found, one) : found;
            }, undefined);
            const state = [...(latest?.states ?? [])].find((word) => !PAID_WORDS.has(word));
            return state ? [{ ref, state }] : [];
        });
    }

    /** The word a web page read uses for a payment that did not go through or came back, or null. */
    pageTurnedBack(): string | null {
        for (const read of this.reads) {
            const found = read.source === undefined ? PAGE_TURNED_BACK.exec(read.text) : null;
            if (found) return (found[1] ?? found[2]).toLowerCase();
        }
        return null;
    }

    /** Whether anything read shows this id, in an id field or in its text (a web page has no id fields). */
    mentions(ref: string): boolean {
        return this.reads.some((read) => read.ids.has(ref) || namesIn(read.text, ref));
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
