/** Evidence lives for one run. Bind ids to the connection that actually answered, after routing and approval checks. */
import { meaning, onlySeen, refOf, type RaisedRef } from './BrickCheckRecords';

/** Same scratch-space bound as the original tell-once guard. An overflow makes the read partial. */
const SEEN_MAX = 600_000;
/** `at`: the latest time a receipt gives, with the state it has then; null when none gives one. `tie`: two of that time disagree. `untimed`: the states of receipts that give no time. */
type Payment = { at: number | null; state: string; tie?: boolean; untimed: string[] };
type Read = { source?: string; ids: Set<string>; payments: Map<string, Payment>; money: Set<string>; over: Set<string>; lookup: string; next: string[]; pages: Set<string>; rest: Set<string>; complete: boolean };

/** The words a receipt gives a state in. Anything else in a `status` field is not about a payment. */
const RECEIPT_STATES = new Set([
    'paid', 'settled', 'reversed', 'failed', 'payment_failed', 'unpaid', 'due', 'overdue', 'refunded', 'partially_refunded',
    'void', 'voided', 'declined', 'canceled', 'cancelled', 'disputed', 'chargeback', 'charged_back',
]);
/** The states only money is ever in (a thing can be cancelled, overdue or failed without being a payment). */
const MONEY_STATES = new Set(['refunded', 'partially_refunded', 'declined', 'disputed', 'chargeback', 'charged_back']);
/** Other ways to say a thing is over: against a money state that is not paid, they claim what the source does not show. */
const FINISHED = new Set(['resolved', 'succeeded', 'success', 'cleared', 'complete', 'completed', 'processed', 'closed']);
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

const PAGE_ARG = /page|cursor|token|offset|continu|after|next|start/i;

/** The values the arguments of a read gave to a paging argument (page, cursor, token…): only those can follow a page token. */
function pagesOf(args: unknown, depth = 0, found = new Set<string>(), paging = false): Set<string> {
    if (typeof args === 'string' || typeof args === 'number') {
        if (paging) found.add(String(args));
    } else if (args && typeof args === 'object' && depth < 3) {
        for (const [key, value] of Object.entries(args as Record<string, unknown>)) pagesOf(value, depth + 1, found, paging || PAGE_ARG.test(key));
    }
    return found;
}
const APP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** What a read asked for apart from where in the pages it was: a next page is followed only by a read that asks for nothing else. */
function restOf(args: unknown, path = '', found = new Set<string>()): Set<string> {
    if (args && typeof args === 'object') {
        for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
            if (!PAGE_ARG.test(key)) restOf(value, `${path}.${key}`, found);
        }
    } else found.add(`${path}=${String(args)}`);
    return found;
}
/** What a lookup for a later receipt asks about (the reference itself taken out first, so an id that holds a word proves nothing). */
const RECEIPT_WORDS = /(?<![\p{L}\p{N}])(?:receipt|payment|paid|settle|refund|revers|charge|transaction|إيصال|دفع|سداد)/iu;
/** A field only a payment has. */
const MONEY_FIELD = /amount|currency|price|total|balance|invoice|payment|paid|refund|charge|billing/i;
const has = (row: Record<string, unknown>, keys: string[]) => keys.some((key) => row[key] !== undefined && row[key] !== null);
/** A row that holds someone's message (mail, chat, comment, a mail's part): nothing inside it can show that money is fine. */
const isMessage = (row: Record<string, unknown>): boolean =>
    has(row, ['from', 'sender', 'subject', 'snippet']) ||
    (has(row, ['user', 'author']) && (typeof row.text === 'string' || typeof row.body === 'string')) ||
    (typeof row.mimeType === 'string' && has(row, ['body', 'parts']));
/** The only fields an App's wrapper around its own answer has: text holding JSON is read as the answer only from inside one. */
const ENVELOPE_KEYS = new Set(['type', 'text', 'content', 'data', 'result', 'response', 'structuredContent', 'url', 'title', 'truncated', 'partial', 'successful', 'success', 'ok', 'error', 'isError', 'status', 'mimeType', 'annotations', '_meta', 'logId', 'log_id', 'resource', 'uri', 'count', 'total']);
const ID_FIELD = /^(?:id|ids|ref|uid|(?:invoice|payment|transaction|thread|message|resource|order|alert|event|record|item|issue|task|ticket|external)_?(?:id|ids|ref|number))$/i;

/**
 * Inspect structured answers (including JSON inside App text blocks). Never infer a receipt from a sender,
 * subject or a nearby amount. A later timestamp and the same invoice/payment reference are both required.
 */
function inspect(text: string, { source, ids, payments, money, over, next }: Read): 'ok' | 'partial' | 'failed' {
    if (!text.trim() || text.trim() === 'null') return 'failed';
    let partial = /Only the first [\d,]+ of [\d,]+ characters fit|left out because the whole answer was too long/.test(text);
    // `quoted`: inside someone's message
    const pending: { value: unknown; quoted: boolean }[] = [{ value: text, quoted: false }];
    while (pending.length) {
        const { value, quoted } = pending.pop()!;
        if (typeof value === 'string' && /^[\s]*[\[{]/.test(value)) {
            try {
                pending.push({ value: JSON.parse(value), quoted });
            } catch {
                // A text answer may start with a bracket. Cuts from our tools are recognised above.
            }
        }
        if (value === null || typeof value !== 'object') continue;
        const row = value as Record<string, unknown>;
        if (row.error || row.permission === 'denied' || row.access === 'denied' || row.isError === true || row.success === false || row.successful === false || row.ok === false ||
            row.status === 'denied' || row.status === 'forbidden' || row.status === 'permission_denied' || (row.url && row.summary && !row.content)) return 'failed';
        if (row.truncated === true || row.partial === true) partial = true;
        // A page token is a continuation, not a failure: it is pending until a later read of the same App follows it
        let followable = false;
        for (const token of [row.nextPageToken, row.next_page_token]) {
            if (!token) continue;
            if (typeof token === 'string' && token.length <= 2000) {
                next.push(token);
                followable = true;
            } else partial = true;
        }
        // "There is more" with a token to follow it is pending like any page token; with none it can never be read
        if ((row.has_more === true || row.hasMore === true) && !followable) partial = true;
        for (const [key, nested] of Object.entries(row)) {
            // Never mine message bodies, arbitrary substrings, titles or senders for identifiers.
            if (ID_FIELD.test(key)) {
                for (const id of Array.isArray(nested) ? nested : [nested]) {
                    if (typeof id === 'string' || Number.isSafeInteger(id)) ids.add(String(id));
                }
            }
            // Text holding JSON is read as the answer it is only from the App's own wrapper (anyone can write a message that says "paid").
            // `content` only for a web page, where the reader puts the page's text
            const inside = quoted || isMessage(row);
            const wrapped = !inside && Object.keys(row).every((one) => ENVELOPE_KEYS.has(one)) && ['text', 'data', 'result'].includes(key);
            if (typeof nested === 'object' || (typeof nested === 'string' && (wrapped || (key === 'content' && source === undefined)))) pending.push({ value: nested, quoted: inside });
        }
        const ref = row.invoiceId ?? row.invoice_id ?? row.paymentId ?? row.payment_id ?? row.id;
        const said = row.payment_status ?? row.status ?? row.state;
        // "paid" or "succeeded" on a thing marked as given back says nothing about money that stayed
        const state = row.refunded === true ? 'refunded' : row.disputed === true ? 'disputed' : typeof said === 'string' ? said.toLowerCase() : '';
        if ((typeof ref === 'string' || Number.isSafeInteger(ref)) && Object.keys(row).some((key) => MONEY_FIELD.test(key))) money.add(String(ref));
        // A thing the App itself shows as over, in any of its status fields: the model saying so is not its own claim
        if (typeof ref === 'string' && [row.payment_status, row.status, row.state].some((word) => typeof word === 'string' && FINISHED.has(word.toLowerCase()))) over.add(ref);
        // "Paid" said inside someone's message is their words, not the App's record; anything that asks for more care still counts
        if (typeof ref !== 'string' || !RECEIPT_STATES.has(state) || (quoted && meaning(state) === 'paid')) continue;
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
    private broken = false;
    /** Page tokens an App handed out that no later read of the same App has followed yet (source, token). */
    private readonly continuing = new Map<string, Set<string>>();
    /** The Apps that answered a read of this run: only they can be named as where a thing was found. */
    private readonly apps = new Set<string>();

    /** Whether anything was left unread: a failed or cut read, or a page token nobody followed. */
    get incomplete(): boolean {
        return this.broken || this.continuing.size > 0;
    }

    set incomplete(value: boolean) {
        this.broken = value;
    }

    /** An error is never evidence, however confidently a model says it finished. */
    add(text: string, source?: string | null, args?: Record<string, unknown>): string {
        const read: Read = { source: source ?? undefined, ids: new Set(), payments: new Map(), money: new Set(), over: new Set(), lookup: JSON.stringify(args ?? {}), next: [], pages: pagesOf(args), rest: restOf(args ?? {}), complete: false };
        const status = inspect(text, read);
        // A cut or paged answer proves nothing about what it does not show: only a whole one can say there is no later receipt
        read.complete = status === 'ok' && read.next.length === 0;
        this.size += text.length + read.lookup.length;
        if (status !== 'ok') this.broken = true;
        if (this.size > SEEN_MAX) this.broken = true;
        // A read that worked follows the tokens it was asked with; its own token, if any, is the next one pending
        if (status !== 'failed') {
            for (const [key, asked] of [...this.continuing]) {
                const [from, token] = key.split('\u0000');
                if (from === (read.source ?? '') && read.pages.has(token) && [...read.rest].every((one) => asked.has(one))) this.continuing.delete(key);
            }
            for (const token of read.next) this.continuing.set(`${read.source ?? ''}\u0000${token}`, read.rest);
        }
        if (source) this.apps.add(source);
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
            // A thing found only on a web page was not found by an App: naming an App (one that answered a read, or an App's own id shape) for it is a claim nothing shows
            if (sources.size === 1 && sources.has(undefined) && (this.apps.has(original.source) || APP_ID.test(original.source))) return [];
            const source = sources.size === 1 ? hits[0].source ?? original.source : original.source;
            const actual = refOf({ ...original, source });
            if (!actual) return [];
            const latest = this.latest(actual.ref, source, hits);
            // The receipt's word, so a thing is recorded the same way each time; the model's own when two of one time cannot say which is later
            // Only a receipt with a time. One without cannot be placed before or after it, so when they disagree the dated one never calls the
            // money fine, and news against it is never held back. Either way the check has not settled it
            const conflicted = !!latest && (latest.tie || (latest.at !== null && latest.untimed.some((state) => differs(latest.state, state))));
            // "Resolved" and the like, when nothing the App showed says this thing is over
            const finished = !!actual.state && FINISHED.has(actual.state) && !hits.some((read) => read.over.has(actual.ref));
            if (latest && latest.at !== null && !latest.tie && (!conflicted || meaning(latest.state) !== 'paid') && (meaning(actual.state) || (finished && meaning(latest.state) !== 'paid'))) actual.state = latest.state;
            // No dated receipt at all: the one payment state the source shows stands over the model's word, but never to call the money fine
            const shown = latest && latest.at === null && latest.untimed.length === 1 ? latest.untimed[0] : undefined;
            // Only between words that are about money on both sides (or against a claim that it was paid): a cancelled order or a failed build is not a payment
            const money = !!shown && (!!meaning(shown) || MONEY_STATES.has(shown));
            if (shown && meaning(shown) !== 'paid' && (meaning(actual.state) === 'paid' || (money && meaning(actual.state)) || ((money || shown === 'overdue') && finished))) actual.state = shown;
            return [{ original, actual, conflicted }];
        });
    }

    private latest(ref: string, source: string | undefined, hits: Read[]): Payment | undefined {
        return hits.reduce<Payment | undefined>((found, read) => {
            if (read.source && read.source !== source) return found;
            const payment = read.payments.get(ref);
            // A web page never shows that an App's bill is paid
            if (!read.source && payment && meaning(payment.state) === 'paid' && hits.some((hit) => hit.source && hit.source === source)) return found;
            return payment ? later(found, payment) : found;
        }, undefined);
    }

    /**
     * A bill found in an inbox needs a later same-source lookup made for THAT reference (its id is in the lookup's own arguments, and the lookup
     * is not the first one again) or an already visible dated settlement. The id turning up once more in a list proves no receipt was asked for.
     * The lookup asks about receipts or payments, or its answer gives that very thing's state now. "failed" is also what a build or a job does:
     * where nothing the App showed marks the thing as money, a different second look that names it is enough.
     */
    needsReceiptLookup(refs: RaisedRef[]): boolean {
        return this.lookupOwed(refs) !== undefined;
    }

    /** The first reference still owed its lookup, so the model can be told what to search for. */
    lookupOwed(refs: RaisedRef[]): string | undefined {
        return this.verify(refs).find(({ actual }) => {
            if (!actual.state || !['bill', 'unpaid', 'due', 'payment_failed', 'failed'].includes(actual.state)) return false;
            const same = this.reads.filter((read) => read.source === actual.source);
            const first = same.findIndex((read) => read.ids.has(actual.ref));
            if (first < 0) return false;
            const after = same.slice(first + 1);
            const isMoney = MONEY_FIELD.test(actual.ref) || MONEY_FIELD.test(same[first].lookup) || same.some((read) => read.money.has(actual.ref));
            if (actual.state === 'failed' && !isMoney) {
                return !after.some((read) => read.complete && read.lookup !== same[first].lookup && onlySeen([actual], read.lookup).length > 0);
            }
            // A later read that names the thing AND asks about receipts or payment status, or answers with its state: any other lookup shows no later receipt
            return !after.some((read) => read.complete && read.lookup !== same[first].lookup && onlySeen([actual], read.lookup).length > 0 &&
                (read.payments.has(actual.ref) || RECEIPT_WORDS.test(read.lookup.split(actual.ref).join(' '))));
        })?.actual.ref;
    }
}
