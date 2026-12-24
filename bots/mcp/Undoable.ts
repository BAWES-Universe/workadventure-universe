/**
 * What a spoken request may do without being asked about (the voice rules of 24 Dec 2026). Off and Asks first hold as they are.
 * Otherwise it runs straight from speech when:
 *  - it looks something up (a reviewed tool);
 *  - the owner set it to Right away themselves, on an action that makes new things or changes things (`ownerChoseRightAway`);
 *  - the owner chose nothing, and it is one of the actions of ready-made Apps listed here, which have a real way back and reach
 *    nobody else.
 * Never, whatever the setting: what nobody reviewed, what deletes or sends, what spends money, and a request that holds any such part.
 */
import { slugKey } from './AppActions';
import type { ToolHeading } from './ToolCatalog';
import type { ToolSetting } from './ToolPolicy';

/**
 * The listed actions, each with the inputs it may carry. Any other input that says something may reach someone else (a guest, an
 * assignee), so the call is then not one of these.
 */
const HAS_A_WAY_BACK: Readonly<Record<string, readonly string[]>> = {
    // A draft is sent to nobody, and can be deleted
    GMAIL_CREATE_EMAIL_DRAFT: ['recipient_email', 'extra_recipients', 'cc', 'bcc', 'subject', 'body', 'is_html', 'user_id', 'thread_id'],
    GOOGLETASKS_INSERT_TASK: ['tasklist_id', 'title', 'notes', 'due', 'status'],
    TODOIST_CREATE_TASK: ['content', 'description', 'project_id', 'section_id', 'parent_id', 'due_string', 'due_date', 'due_datetime', 'due_lang', 'priority', 'labels'],
    // On their own calendar with no guests: with guests it sends invitations
    GOOGLECALENDAR_CREATE_EVENT: ['summary', 'description', 'location', 'start_datetime', 'end_datetime', 'timezone', 'event_duration_hour', 'event_duration_minutes', 'calendar_id', 'create_meeting_room', 'send_updates'],
};

const saysNothing = (value: unknown) => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

/** Whether this call of a ready-made App's action has a real way back. */
export function hasWayBack(slug: string, args: unknown): boolean {
    const key = slugKey(slug);
    const allowed = Object.prototype.hasOwnProperty.call(HAS_A_WAY_BACK, key) ? HAS_A_WAY_BACK[key] : undefined;
    if (!allowed || !args || typeof args !== 'object' || Array.isArray(args)) return false;
    const given = args as Record<string, unknown>;
    if (key === 'GOOGLECALENDAR_CREATE_EVENT' && !saysNothing(given.calendar_id) && given.calendar_id !== 'primary') return false;
    return Object.entries(given).every(([name, value]) => saysNothing(value) || allowed.includes(name));
}

/**
 * Words of a tool's name that say it buys or moves money (Orbit's money words, and a few more: a false match only means a
 * question). Orbit sorts PAY, BUY and PURCHASE under "Deletes or sends out"; the others can sit under a heading set to Right away.
 */
const SPENDS = new Set(
    (
        'PAY PAYS PAYMENT PAYMENTS PAYOUT PAYOUTS PURCHASE PURCHASES BUY BUYS CHARGE CHARGES CHECKOUT CHECKOUTS ORDER ORDERS ' +
        'INVOICE INVOICES REFUND REFUNDS TRANSFER TRANSFERS TRANSACT TRANSACTS TRANSACTION TRANSACTIONS TRADE TRADES SWAP SWAPS ' +
        'WITHDRAW WITHDRAWS WITHDRAWAL WITHDRAWALS CAMPAIGN CAMPAIGNS SUBSCRIBE SUBSCRIPTION SUBSCRIPTIONS BOOK BOOKING BOOKINGS ' +
        'DONATE DONATION TOPUP BID'
    ).split(' ')
);

/** Whether a tool's name (GMAIL_SEND_EMAIL, place_order, createOrder) says it spends money. */
export function spendsMoney(name: string): boolean {
    return name
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toUpperCase()
        .split(/[^A-Z0-9]+/)
        .some((word) => SPENDS.has(word));
}

/**
 * Whether the owner themselves set an action to Right away, as far as Orbit's answer can say. It marks no setting as chosen or
 * default, so this is only what can't be a default:
 *  - an action's own choice (`own`): Universe only ever puts a stricter one there, so a Right away is a person's;
 *  - a "Changes things" heading on Right away: it starts on Asks first. Except GitHub, whose headings Universe starts on Right
 *    away, so there it says nothing.
 * A "Makes new things" heading starts on Right away, so on its own it never counts.
 */
export function ownerChoseRightAway(own: ToolSetting | null | undefined, headingSetting: ToolSetting, heading: ToolHeading, name: string): boolean {
    if (heading !== 'makesNew' && heading !== 'changesThings') return false;
    if (own) return own === 'rightAway';
    return heading === 'changesThings' && headingSetting === 'rightAway' && !/^github_/i.test(name.trim());
}

/** Whether what the gate judged runs from spoken words: a reviewed look-up, or a call the gate marked so. */
export function runsFromSpeech(decision: { kind?: string; heading?: ToolHeading; notReviewed?: boolean; fromSpeech?: boolean }): boolean {
    return decision.notReviewed !== true && (decision.fromSpeech === true || decision.heading === 'looksUp');
}
