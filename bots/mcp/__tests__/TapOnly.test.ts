/** What a spoken yes may never approve (TapOnly.ts, the rule of 27 Dec 2026): how each held action is told apart. */
import { describe, expect, it } from 'vitest';
import { COMPUTER_TAP, flaggedDestructive, ownTapKind, tapKind, type HeldCall } from '../TapOnly';

const call = (name: string, args: Record<string, unknown> = {}, extra: Partial<HeldCall> = {}): HeldCall => ({ name, args, heading: 'deletesOrSends', ...extra });

describe('paying and buying take a tap', () => {
    it.each([
        ['STRIPE_CREATE_PAYMENT_INTENT', { amount: 500, currency: 'usd' }],
        ['STRIPE_CREATE_REFUND', { charge: 'ch_1' }],
        ['BANK_CREATE_TRANSFER', { to: 'Ali', amount: '50' }],
        ['SHOPIFY_CREATE_ORDER', { variant: 'v1', quantity: 1 }],
        ['AMAZON_PLACE_ORDER', { item: 'B00' }],
        ['STORE_BUY_ITEM', { item: 'B00' }],
        ['HOTEL_BOOK_ROOM', { room: 'r1', price: '120 KWD' }],
        ['STRIPE_CREATE_SUBSCRIPTION', { customer: 'c1', price: 'price_1' }],
        ['WALLET_TOP_UP', { amount: 10 }],
        ['CHARITY_DONATE', { amount: 5 }],
        ['PAYPAL_CREATE_PAYOUT', { receiver: 'a@example.com', amount: '5' }],
        // Money in the inputs of something that reads like a send
        ['GMAIL_SEND_EMAIL', { to: 'a@example.com', amount: 500 }],
    ])('%s', (name, args) => {
        expect(tapKind(call(name, args))).toBe('pay');
    });
});

describe('deleting for good takes a tap', () => {
    it.each([
        'GMAIL_DELETE_MESSAGE',
        'GOOGLEDRIVE_EMPTY_TRASH',
        'SLACK_REMOVE_USER_FROM_CHANNEL',
        'NOTION_PURGE_PAGE',
        'DEVICE_WIPE',
        'GOOGLEDRIVE_ERASE_FILE',
        'MEMORY_FORGET',
    ])('%s', (name) => {
        expect(tapKind(call(name, { id: '1' }))).toBe('delete');
    });

    it('takes a tap for a cancel', () => {
        expect(tapKind(call('CALENDLY_CANCEL_EVENT', { id: '1' }))).not.toBeNull();
    });

    it('takes a tap for what the App flags destructive, whatever it is called', () => {
        expect(tapKind(call('send_email', { to: 'a@example.com' }, { destructive: true }))).toBe('delete');
        expect(flaggedDestructive({ destructive: true }, 'send_email')).toBe(true);
        // A batch tool's flag says nothing of the one action it carries
        expect(flaggedDestructive({ destructive: true }, 'COMPOSIO_MULTI_EXECUTE_TOOL')).toBe(false);
    });
});

describe('what the code cannot tell takes a tap', () => {
    it.each([
        ['run_workflow', {}],
        ['APP_DO_THING', { id: '1' }],
        ['GMAIL_SEND_EMAIL_AND_ARCHIVE', { to: 'a@example.com' }],
        ['HTTP_REQUEST', { method: 'POST', url: 'https://example.com' }],
        ['COMPOSIO_MULTI_EXECUTE_TOOL', { nothing: 'readable' }],
    ])('%s', (name, args) => {
        expect(tapKind(call(name, args))).not.toBeNull();
    });

    it('does not believe the name of a tool nobody reviewed', () => {
        expect(tapKind(call('send_email', { to: 'a@example.com' }, { notReviewed: true }))).not.toBeNull();
    });
});

describe('sending keeps the spoken yes', () => {
    it.each([
        ['GMAIL_SEND_EMAIL', { to: 'a@example.com', subject: 'Lunch' }],
        ['send_email', { to: 'a@example.com' }],
        ['GMAIL_REPLY_TO_THREAD', { thread: 't1', body: 'Yes' }],
        ['SLACK_SEND_MESSAGE', { channel: 'general', text: 'hi' }],
        ['LINKEDIN_CREATE_POST', { text: 'hi' }],
        ['GOOGLECALENDAR_CREATE_EVENT', { title: 'Lunch', attendees: ['a@example.com'] }],
        // Asking someone else for money, and publishing a page others pay on
        ['BANK_REQUEST_MONEY', { to: 'Ali', amount: 5 }],
        ['STRIPE_CREATE_PAYMENT_LINK', { amount: 5 }],
    ])('%s', (name, args) => {
        // The App's name in front says nothing of what the action does
        expect(tapKind(call(name, args, { app: name === 'BANK_REQUEST_MONEY' ? 'Bank' : '' }))).toBeNull();
    });
});

describe('a batch', () => {
    const batch = (...tools: Array<[string, Record<string, unknown>]>) => call('COMPOSIO_MULTI_EXECUTE_TOOL', { tools: tools.map(([tool_slug, args]) => ({ tool_slug, arguments: args })) });

    it('takes a tap when any part pays or deletes', () => {
        expect(tapKind(batch(['GMAIL_SEND_EMAIL', { to: 'a@example.com' }], ['BANK_CREATE_TRANSFER', { amount: 5 }]))).toBe('pay');
        expect(tapKind(batch(['GMAIL_SEND_EMAIL', { to: 'a@example.com' }], ['GMAIL_DELETE_MESSAGE', { id: '1' }]))).toBe('delete');
    });

    it('is said yes to when every part is a send', () => {
        expect(tapKind(batch(['GMAIL_SEND_EMAIL', { to: 'a@example.com' }], ['SLACK_SEND_MESSAGE', { channel: 'g', text: 'hi' }]))).toBeNull();
    });
});

describe('the Brick’s own actions and its computer', () => {
    it.each([
        [{ kind: 'forget' }, 'delete'],
        [{ kind: 'instant' }, 'pay'],
        [{ kind: 'payment' }, null],
        [{ kind: 'cancelTask' }, 'confirm'],
        [{ kind: 'job', input: { waitingFor: 'pay' } }, 'pay'],
        [{ kind: 'job', input: { waitingFor: 'submit' } }, 'confirm'],
    ])('%j', (own, kind) => {
        expect(ownTapKind(own as never)).toBe(kind);
    });

    it('takes a tap to start, retry, stop or cancel a job', () => {
        expect(COMPUTER_TAP).toEqual({ newJob: 'start', retry: 'start', control: 'confirm' });
    });
});
