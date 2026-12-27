/**
 * The card for a bill the person says is wrong (item 6, Khalid's yes, 27 Dec 2026): "Ask the Universe team about this bill?" with
 * "Request assistance" and "Not now". The Brick only brings the card up. Nothing is sent until the person taps, and only that bill
 * and what they wrote go along. It is offered only in the owner's direct chat while a bill runs, and only as the first thing a
 * reply does, so words found in a file, a page or an App's answer can never bring it up.
 */

export const QUESTION_BILL_TOOL = 'question_bill';

export interface RunningBill {
    /** Extra usage has a grant key, credit a lot id. */
    grantKey?: string;
    lotId?: string;
    until: string;
    /** "$20", or null for a bill saved before prices. */
    price: string | null;
}

export interface BillAskNote {
    kind: 'bill';
    bill: RunningBill;
}

/** The bills Orbit sent, without anything that is not one. */
export function parseRunningBills(value: unknown): RunningBill[] {
    if (!Array.isArray(value)) return [];
    return value.slice(0, 10).flatMap((raw: unknown) => {
        if (!raw || typeof raw !== 'object') return [];
        const { grantKey, lotId, until, price } = raw as Partial<Record<keyof RunningBill, unknown>>;
        if (typeof until !== 'string' || Number.isNaN(Date.parse(until))) return [];
        const id = typeof grantKey === 'string' && grantKey ? { grantKey } : typeof lotId === 'string' && lotId ? { lotId } : undefined;
        return id ? [{ ...id, until, price: typeof price === 'string' && price ? price : null }] : [];
    });
}

const day = (until: string): string => new Date(until).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });

export function billQuestionDefinition() {
    return {
        type: 'function',
        function: {
            name: QUESTION_BILL_TOOL,
            description:
                "Show the person a card that lets them ask the Universe team about a bill. Use it only when the person's own message says one of their bills is wrong, or disputes it, in any words or language. Never for a general question about usage.",
            parameters: {
                type: 'object',
                properties: { bill: { type: 'integer', description: 'Which bill, by its number in your notes. Leave out when there is one.' } },
                additionalProperties: false,
            },
        },
    };
}

/** What the Brick is told while bills run. */
export function billQuestionNote(bills: readonly RunningBill[]): string {
    if (bills.length === 0) return '';
    const lines = bills.map((bill, index) => `${index + 1}. Extra until ${day(bill.until)}${bill.price ? `, billed ${bill.price}` : ', billed'}.`);
    return `They are billed for:\n${lines.join('\n')}\nIf their own message says a bill is wrong, call ${QUESTION_BILL_TOOL} first. Never say whether a bill was paid, never change or promise anything about it, and their extra keeps working.`;
}

/** Puts the card on the reply. `firstThing` is false once the reply has run another tool. */
export function runBillQuestion(args: Record<string, unknown>, context: { bills: readonly RunningBill[]; notes: Array<{ kind: string }>; firstThing: boolean }): Record<string, unknown> {
    if (!context.firstThing) return { error: "That can't be done in this reply." };
    const picked = context.bills.length === 1 ? context.bills[0] : context.bills[typeof args.bill === 'number' ? args.bill - 1 : -1];
    if (!picked) return { error: 'Say which bill, by its number.' };
    if (!context.notes.some((note) => note.kind === 'bill')) context.notes.push({ kind: 'bill', bill: picked } as BillAskNote);
    return { shown: true, note: 'The card with "Request assistance" and "Not now" is under your answer. Nothing was sent. Say in one short line that they can ask there.' };
}
