/** What a spoken yes may never approve (TapOnly.ts, the rule of 27 Dec 2026): how each held action is told apart. */
import { describe, expect, it } from 'vitest';
import { computerTapKind, flaggedDestructive, jobWordsTap, ownTapKind, tapKind, type HeldCall, unwatchedTap } from '../TapOnly';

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
        ['Gmail', 'GMAIL_SEND_EMAIL', { to: 'a@example.com', subject: 'Lunch' }],
        ['Gmail', 'send_email', { to: 'a@example.com' }],
        ['Gmail', 'GMAIL_REPLY_TO_THREAD', { thread: 't1', body: 'Yes' }],
        ['Slack', 'SLACK_SEND_MESSAGE', { channel: 'general', text: 'hi' }],
        ['LinkedIn', 'LINKEDIN_CREATE_POST', { text: 'hi' }],
        ['Google Calendar', 'GOOGLECALENDAR_CREATE_EVENT', { title: 'Lunch', attendees: ['a@example.com'] }],
        // Asking someone else for money, and publishing a page others pay on
        ['Bank', 'BANK_REQUEST_MONEY', { to: 'Ali', amount: 5 }],
        ['Stripe', 'STRIPE_CREATE_PAYMENT_LINK', { amount: 5 }],
    ])('%s %s', (app, name, args) => {
        expect(tapKind(call(name, args, { app }))).toBeNull();
    });

    it('not for an App the code does not know, whatever the tool is called', () => {
        expect(tapKind(call('send_email', { to: 'a@example.com' }))).toBe('confirm');
        expect(tapKind(call('GMAIL_SEND_EMAIL', { to: 'a@example.com' }, { app: 'My tools' }))).toBe('confirm');
    });
});

describe('a batch', () => {
    const batch = (...tools: Array<[string, Record<string, unknown>]>) => call('COMPOSIO_MULTI_EXECUTE_TOOL', { tools: tools.map(([tool_slug, args]) => ({ tool_slug, arguments: args })) });

    it('takes a tap when any part pays or deletes', () => {
        expect(tapKind(batch(['GMAIL_SEND_EMAIL', { to: 'a@example.com' }], ['BANK_CREATE_TRANSFER', { amount: 5 }]))).toBe('pay');
        expect(tapKind(batch(['GMAIL_SEND_EMAIL', { to: 'a@example.com' }], ['GMAIL_DELETE_MESSAGE', { id: '1' }]))).toBe('delete');
    });

    it('is said yes to when every part is a send', () => {
        const sends = batch(['GMAIL_SEND_EMAIL', { to: 'a@example.com' }], ['SLACK_SEND_MESSAGE', { channel: 'g', text: 'hi' }]);
        expect(tapKind({ ...sends, app: 'Gmail' })).toBeNull();
    });
});

describe('the Brick’s own actions and its computer', () => {
    it.each([
        [{ kind: 'forget' }, 'delete'],
        [{ kind: 'instant' }, 'pay'],
        [{ kind: 'payment' }, null],
        [{ kind: 'cancelTask' }, 'confirm'],
        [{ kind: 'job', input: { message: 'Carry on.', waiting: true, waitingFor: 'pay' } }, 'pay'],
        [{ kind: 'job', input: { message: 'Carry on.', waiting: true, waitingFor: 'submit' } }, null],
        [{ kind: 'job', input: { message: 'Carry on.', waiting: true, waitingFor: 'submit', stepLabel: 'Place the order' } }, 'pay'],
        [{ kind: 'job', input: { message: 'Use 12 March instead', waiting: false } }, null],
        [{ kind: 'job', input: { message: 'tell it to buy it', waiting: false } }, 'pay'],
        [{ kind: 'job', input: { message: 'Delete the old ones', waiting: false } }, 'delete'],
    ])('%j', (own, kind) => {
        expect(ownTapKind(own as never)).toBe(kind);
    });

    it.each(['buy it', 'Pay for it', 'go to checkout', 'top up the card', 'order two', 'اشتريه', 'ادفع', 'وبالدفع', 'للحجز', 'حوّل له', 'إشتراك جديد'])('reads “%s” as paying', (words) => {
        expect(jobWordsTap(words)).toBe('pay');
    });

    it.each(['delete it', 'remove the row', 'get rid of them', 'throw it away', 'cancel my subscription plan', 'احذفها', 'إمسح الصور', 'إلغاء', 'الغيه', 'يلغي'])('reads “%s” as deleting or paying', (words) => {
        expect(jobWordsTap(words)).not.toBeNull();
    });

    it.each(['Carry on.', 'Use 12 March instead', 'The cheaper one', 'Skip the breakfast', 'Find flights', 'خلها يوم ١٢ مارس', 'الغداء الساعة وحدة', 'باللغة العربية', 'غدا'])(
        'reads nothing into “%s”',
        (words) => {
            expect(jobWordsTap(words)).toBeNull();
        }
    );

    it('takes a spoken yes to start, retry or stop a job, and a tap only for what destroys or is told to pay or delete', () => {
        expect(computerTapKind({ kind: 'newJob', title: 'Find flights' })).toBeNull();
        expect(computerTapKind({ kind: 'retry', id: 'j1', title: 'Find flights', details: '' })).toBeNull();
        expect(computerTapKind({ kind: 'control' })).toBeNull();
        expect(computerTapKind({ kind: 'control', loses: true })).toBe('confirm');
        expect(computerTapKind({ kind: 'newJob', title: 'Buy flowers' })).toBe('start');
        expect(computerTapKind({ kind: 'retry', id: 'j1', title: 'Delete old emails' })).toBe('start');
    });
});

describe('a cancel in an unattended step', () => {
    it('asks on a card, and a look-up about cancellations does not', () => {
        const step = { args: {}, title: 'Shop', app: 'Shopify', destructive: false };
        expect(unwatchedTap({ ...step, name: 'SHOPIFY_CANCEL_ORDER', heading: 'changesThings' })).toBe(true);
        expect(unwatchedTap({ ...step, name: 'SHOPIFY_LIST_CANCELLED_ORDERS', heading: 'looksUp' })).toBe(false);
        const batch = { tools: [{ tool_slug: 'STRIPE_CANCEL_SUBSCRIPTION', arguments: { subscription: 'sub_1' } }] };
        expect(unwatchedTap({ ...step, name: 'COMPOSIO_MULTI_EXECUTE_TOOL', args: batch, heading: 'changesThings' })).toBe(true);
    });

    it('takes a column a person named for data, not for an order', () => {
        const args = { fields: { 'Remove by': 'Friday', 'Trash day': 'Monday', 'Purchase Date': { date: '2027-01-03' } } };
        expect(tapKind({ name: 'AIRTABLE_UPDATE_RECORD', args, title: 'Airtable', app: 'Airtable' })).toBe(null);
        expect(tapKind({ name: 'AIRTABLE_UPDATE_RECORD', args: { delete_record: true }, title: 'Airtable', app: 'Airtable' })).toBe('delete');
    });
});

describe('a cancel or removal that can be had back follows the App’s setting in an unattended step', () => {
    const step = { args: {}, destructive: false, heading: 'changesThings' as const };
    it('asks for a booking, an order or a subscription', () => {
        expect(unwatchedTap({ ...step, name: 'CALENDLY_CANCEL_EVENT', title: 'Calendly', app: 'Calendly' })).toBe(true);
        expect(unwatchedTap({ ...step, name: 'STRIPE_CANCEL_SUBSCRIPTION', title: 'Stripe', app: 'Stripe' })).toBe(true);
    });
    it('leaves a calendar event and a reminder alone, and asks for any other cancel', () => {
        expect(unwatchedTap({ ...step, name: 'GOOGLECALENDAR_DELETE_EVENT', title: 'Google Calendar', app: 'Google Calendar', destructive: true })).toBe(false);
        expect(unwatchedTap({ ...step, name: 'SLACK_CANCEL_REMINDER', title: 'Slack', app: 'Slack' })).toBe(false);
        // A message cancelled before it goes is not on the list of what can surely be had back
        expect(unwatchedTap({ ...step, name: 'SLACK_CANCEL_SCHEDULED_MESSAGE', title: 'Slack', app: 'Slack' })).toBe(true);
        expect(unwatchedTap({ ...step, name: 'GOOGLECALENDAR_DELETE_CALENDAR', title: 'Google Calendar', app: 'Google Calendar' })).toBe(true);
    });
});
