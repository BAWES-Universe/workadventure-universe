/**
 * A spoken yes counts only where the code positively knows (TapOnly.ts): the App is one of a list of message, mail, calendar,
 * social, document and task Apps, and the action is a send or a change that can be put back. Everything else is tapped. The first
 * table is what must still be said yes to aloud, so that the rule never grows into asking for a tap on ordinary things.
 */
import { describe, expect, it } from 'vitest';
import { type HeldCall, SPOKEN_APPS, tapKind, unwatchedTap } from '../TapOnly';
import { alwaysSaidBack, atShop, knownLookUp, knownPlain, takesAway } from '../SaidBack';

type Args = Record<string, unknown>;
type Case = [app: string, name: string, args: Args];

const call = (app: string, name: string, args: Args = {}, extra: Partial<HeldCall> = {}): HeldCall => ({ name, args, app, heading: 'deletesOrSends', ...extra });
const spoken = (app: string, name: string, args: Args = {}) => tapKind(call(app, name, args));

const MAIL = { recipient_email: 'ali@example.com', subject: 'Lunch', body: 'At one?' };

describe('ordinary actions still take a spoken yes', () => {
    it.each<Case>([
        ['Gmail', 'GMAIL_SEND_EMAIL', MAIL],
        ['Gmail', 'GMAIL_REPLY_TO_THREAD', { thread_id: 't1', message_body: 'Yes', recipient_email: 'ali@example.com' }],
        ['Gmail', 'GMAIL_FORWARD_MESSAGE', { message_id: 'm1', recipient_email: 'ali@example.com' }],
        ['Gmail', 'GMAIL_CREATE_EMAIL_DRAFT', MAIL],
        ['Gmail', 'GMAIL_SEND_DRAFT', { draft_id: 'd1' }],
        ['Outlook', 'OUTLOOK_SEND_EMAIL', { to_email: 'ali@example.com', subject: 'Lunch', body: 'At one?' }],
        ['Outlook', 'OUTLOOK_OUTLOOK_SEND_EMAIL', { to_email: 'ali@example.com', subject: 'Lunch' }],
        ['Outlook', 'OUTLOOK_REPLY_EMAIL', { message_id: 'm1', comment: 'Yes' }],
        ['Outlook', 'OUTLOOK_CREATE_DRAFT', { subject: 'Lunch', body: 'At one?', to_recipients: ['ali@example.com'] }],
        ['Slack', 'SLACK_SEND_MESSAGE', { channel: 'general', text: 'hi' }],
        ['Slack', 'SLACK_SENDS_A_MESSAGE_TO_A_SLACK_CHANNEL', { channel: 'general', text: 'hi' }],
        ['Slack', 'SLACK_ADD_REACTION_TO_AN_ITEM', { channel: 'general', name: 'tada', timestamp: '1.2' }],
        ['Slack', 'SLACK_INVITE_USERS_TO_A_SLACK_CHANNEL', { channel: 'general', users: 'U1,U2' }],
        ['Slack', 'SLACK_SCHEDULE_MESSAGE', { channel: 'general', text: 'hi', post_at: '1800000000' }],
        ['WhatsApp', 'WHATSAPP_SEND_MESSAGE', { to_number: '96500000000', text: 'hi' }],
        ['WhatsApp', 'WHATSAPP_SEND_TEMPLATE_MESSAGE', { to_number: '96500000000', template_name: 'hello' }],
        ['WhatsApp', 'WHATSAPP_SEND_LOCATION', { to_number: '96500000000', latitude: '29.3', longitude: '47.9' }],
        ['WhatsApp', 'WHATSAPP_SEND_MEDIA', { to_number: '96500000000', media_type: 'image', link: 'https://example.com/a.png' }],
        ['Telegram', 'TELEGRAM_SEND_MESSAGE', { chat_id: '1', text: 'hi' }],
        ['Discord', 'DISCORD_SEND_MESSAGE', { channel_id: '1', content: 'hi' }],
        ['Discord Bot', 'DISCORDBOT_CREATE_MESSAGE', { channel_id: '1', content: 'hi' }],
        ['Microsoft Teams', 'MICROSOFT_TEAMS_SEND_MESSAGE', { chat_id: '1', content: 'hi' }],
        ['LinkedIn', 'LINKEDIN_CREATE_LINKED_IN_POST', { commentary: 'We are hiring', author: 'urn:li:person:1' }],
        ['Twitter', 'TWITTER_CREATION_OF_A_POST', { text: 'hi' }],
        ['X', 'TWITTER_CREATION_OF_A_POST', { text: 'hi' }],
        ['Google Calendar', 'GOOGLECALENDAR_CREATE_EVENT', { summary: 'Lunch', attendees: ['ali@example.com'] }],
        ['Google Calendar', 'GOOGLECALENDAR_UPDATE_EVENT', { event_id: 'e1', attendees: ['ali@example.com'] }],
        ['Outlook', 'OUTLOOK_CALENDAR_CREATE_EVENT', { subject: 'Lunch', attendees_info: [{ email: 'ali@example.com' }] }],
        ['Google Drive', 'GOOGLEDRIVE_ADD_FILE_SHARING_PREFERENCE', { file_id: 'f1', role: 'reader', type: 'user', email_address: 'ali@example.com' }],
        ['Google Drive', 'GOOGLEDRIVE_CREATE_PERMISSION', { file_id: 'f1', role: 'reader', type: 'user', email_address: 'ali@example.com' }],
        ['Notion', 'NOTION_CREATE_COMMENT', { parent_page_id: 'p1', comment: { content: 'Looks good' } }],
        ['Linear', 'LINEAR_CREATE_LINEAR_COMMENT', { issue_id: 'i1', body: 'Looks good' }],
        ['Linear', 'LINEAR_CREATE_LINEAR_ISSUE', { team_id: 't1', title: 'Fix the door' }],
        ['Jira', 'JIRA_ADD_COMMENT', { issue_id_or_key: 'AB-1', comment: 'Looks good' }],
        ['Jira', 'JIRA_CREATE_ISSUE', { project_key: 'AB', summary: 'Fix the door' }],
        ['GitHub', 'GITHUB_CREATE_AN_ISSUE_COMMENT', { owner: 'o', repo: 'r', issue_number: 1, body: 'Looks good' }],
        ['GitHub', 'GITHUB_CREATE_AN_ISSUE', { owner: 'o', repo: 'r', title: 'Fix the door' }],
        ['GitHub', 'GITHUB_CREATE_A_PULL_REQUEST', { owner: 'o', repo: 'r', title: 'Fix', head: 'fix', base: 'main' }],
        ['GitHub', 'GITHUB_REQUEST_REVIEWERS_FOR_A_PULL_REQUEST', { owner: 'o', repo: 'r', pull_number: 1, reviewers: ['ali'] }],
    ])('%s %s', (app, name, args) => {
        expect(spoken(app, name, args)).toBeNull();
    });

    it('takes one for asking someone for money and publishing a payment page in a payment App known here', () => {
        expect(spoken('PayPal', 'PAYPAL_REQUEST_MONEY', { to: 'ali@example.com', amount: 5 })).toBeNull();
        expect(spoken('Stripe', 'STRIPE_CREATE_PAYMENT_LINK', { amount: 5, currency: 'usd' })).toBeNull();
        expect(spoken('Tap Payments', 'TAPPAYMENTS_CREATE_PAYMENT_LINK', { amount: 5 })).toBeNull();
    });
});

describe('everything else is tapped', () => {
    it.each<Case>([
        // The App is not one known here, whatever the tool is called
        ['Zapier', 'zapier_gmail_send_email', MAIL],
        ['My tools', 'GMAIL_SEND_EMAIL', MAIL],
        ['Composio', 'SLACK_SEND_MESSAGE', { channel: 'general', text: 'hi' }],
        ['Work mail', 'GMAIL_SEND_EMAIL', MAIL],
        ['Gmail wrapper', 'send_email', MAIL],
        ['', 'send_email', MAIL],
        ['HubSpot', 'HUBSPOT_SEND_EMAIL', MAIL],
        ['Errands', 'send_message', { to: 'Ali', text: 'hi' }],
        ['Acme Bank', 'request_money', { to: 'Ali', amount: 5 }],
        ['Invoices', 'CREATE_PAYMENT_LINK', { amount: 5 }],
        // A look-up asked about on a card
        ['Errands', 'do_it', {}],
    ])('%s %s %j', (app, name, args) => {
        expect(spoken(app, name, args)).not.toBeNull();
    });

    it.each<Case>([
        ['Gmail', 'GMAIL_DELETE_MESSAGE', { message_id: 'm1' }],
        ['Slack', 'SLACK_REMOVE_A_USER_FROM_A_CONVERSATION', { channel: 'general', user: 'U1' }],
        ['Google Drive', 'GOOGLEDRIVE_EMPTY_TRASH', {}],
        ['Stripe', 'STRIPE_CREATE_REFUND', { charge: 'ch_1' }],
        ['PayPal', 'PAYPAL_CREATE_PAYOUT', { receiver: 'ali@example.com', amount: '5' }],
        ['Gmail', 'GMAIL_SEND_EMAIL', { ...MAIL, amount: 500 }],
        ['Shopify', 'SHOPIFY_CREATE_ORDER', { variant: 'v1' }],
    ])('paying or deleting in %s: %s %j', (app, name, args) => {
        expect(['pay', 'delete', 'confirm']).toContain(spoken(app, name, args));
    });

    it('keeps the list to whole names', () => {
        for (const app of ['GMAIL', 'GOOGLECALENDAR', 'MICROSOFTTEAMS']) expect(SPOKEN_APPS.has(app)).toBe(true);
        for (const app of ['ZAPIER', 'COMPOSIO', 'MAIL', 'DRIVE', 'CALENDAR', 'HUBSPOT', 'STRIPE']) expect(SPOKEN_APPS.has(app)).toBe(false);
    });

    it('does not by itself make an unknown App ask when its owner set it to Right away', () => {
        expect(knownPlain('create_note', { text: 'Milk' }, '', 'My tools')).toBe(true);
        expect(alwaysSaidBack('create_note', { text: 'Milk' })).toBe(false);
        expect(unwatchedTap(call('My tools', 'create_note', { text: 'Milk' }))).toBe(false);
    });
});

describe('money under a plain input name', () => {
    it.each<[Args]>([
        [{ payment: 50 }],
        [{ pay: '50' }],
        [{ money: 50 }],
        [{ gift: '5 KWD' }],
        [{ gift_to_send: 20 }],
        [{ value: '50 k KWD' }],
        [{ deposit: '100' }],
        [{ charge: true }],
        [{ cash: 20 }],
        [{ funds: '2,000' }],
        [{ donation: 5 }],
        [{ refund: true }],
        [{ send_payment: true }],
        [{ value: '50 quid' }],
        [{ extra: '50 quid' }],
        [{ total_value: '1k USD' }],
        [{ price_text: 'USD-50' }],
        [{ sum_to_send: 'USD-50' }],
        [{ amount: '150 pounds' }],
    ])('%j', (args) => {
        // Aloud, with no question, and in a run nobody watches
        expect(spoken('Zapier', 'zapier_send_message', { to: 'Ali', ...args })).toBe('pay');
        expect(knownPlain('create_note', args, '', 'My tools')).toBe(false);
        expect(unwatchedTap(call('My tools', 'create_note', args))).toBe(true);
    });

    it.each<[Args]>([
        [{ payment_id: 'p1' }],
        [{ refund_days: 30 }],
        [{ charge_type: 'standard' }],
        [{ pay: false }],
        [{ money: 0 }],
        [{ gift: true }],
        [{ cash: 'petty cash box' }],
        [{ issue_key: 'SAR-12' }],
    ])('%j is no money', (args) => {
        expect(knownPlain('create_note', args, '', 'My tools')).toBe(true);
    });
});

describe('a shop or a money App named further on in a tool’s name', () => {
    it.each<Case>([
        ['Zapier', 'zapier_doordash_create_list', {}],
        ['Composio', 'composio_talabat_add_items', {}],
        ['Tools', 'mcp_uber_create_event', {}],
        ['Tools', 'mcp_uber_eats_create_list', {}],
        ['Tools', 'zapier_cash_app_create_note', {}],
        ['Rappi', 'create_list', {}],
        ['Trip.com', 'create_list', {}],
        ['Vrbo', 'create_list', {}],
        ['Turo', 'create_list', {}],
    ])('%s %s does not run unasked', (app, name, args) => {
        expect(knownPlain(name, args, '', app)).toBe(false);
    });
});

describe('a cancel given in the inputs', () => {
    it.each<[Args]>([[{ status: 'cancel' }], [{ cancel: true }], [{ is_cancelled: true }], [{ state: 'void' }], [{ order_status: 'Cancelled' }], [{ cancel_at_period_end: true }]])('%j', (args) => {
        const inputs = { id: '1', ...args };
        expect(unwatchedTap(call('Asana', 'update_task', inputs))).toBe(true);
        expect(knownPlain('update_task', inputs, '', 'Asana')).toBe(false);
        expect(takesAway('update_task', inputs)).toBe(true);
        expect(spoken('Asana', 'update_task', inputs)).toBe('confirm');
    });

    it('says nothing when it is off, or only looked for', () => {
        expect(unwatchedTap(call('Asana', 'update_task', { id: '1', cancel: false }))).toBe(false);
        expect(knownPlain('update_task', { id: '1', cancelled: false }, '', 'Asana')).toBe(true);
        expect(unwatchedTap(call('Asana', 'list_tasks', { status: 'cancelled' }, { heading: 'looksUp' }))).toBe(false);
    });
});

describe('look-up names that buy', () => {
    it.each(['CHECK_CART_OUT', 'CHECK_ME_OUT', 'CHECKED_OUT', 'GET_RIDE', 'GET_A_RIDE_NOW', 'one_tap', 'one_click_order'])('%s', (name) => {
        expect(knownLookUp(name, {}, '', 'Tools')).toBe(false);
        expect(alwaysSaidBack(name, {})).toBe(true);
        expect(tapKind(call('Tools', name, {}, { heading: 'looksUp' }))).toBe('pay');
    });

    it.each(['GET_RIDE_STATUS', 'GET_RIDES', 'LIST_RIDES', 'CHECK_AVAILABILITY'])('%s only looks', (name) => {
        expect(knownLookUp(name, {}, '', 'Tools')).toBe(true);
    });
});

describe('several events named in one delete', () => {
    const remove = (args: Args) => unwatchedTap(call('Google Calendar', 'GOOGLECALENDAR_DELETE_EVENT', args));

    it.each<[Args]>([[{ event_ids: 'a,b' }], [{ event_id: 'a; b' }], [{ ids: 'a b' }], [{ event_ids: '["a","b"]' }], [{ event_ids: ['a', 'b'] }]])('%j asks', (args) => {
        expect(remove(args)).toBe(true);
    });

    it.each<[Args]>([[{ event_id: 'a' }], [{ event_ids: 'a' }], [{ event_ids: '["a"]' }], [{ event: 'Lunch with Sara' }]])('%j is one', (args) => {
        expect(remove(args)).toBe(false);
    });
});

describe('the bin in other languages', () => {
    it.each(['Poubelle', 'Lixeira', 'Cestino', 'Çöp', 'Çöp Kutusu'])('moving to %s takes a tap to delete', (place) => {
        expect(spoken('Google Drive', 'MOVE_FILE', { file_id: 'f1', to: place })).toBe('delete');
    });
});

describe('ordinary words that are not a shop or money', () => {
    it.each<Case>([
        ['Food Diary', 'add_entry', { text: 'Soup' }],
        ['Store Inventory', 'update_item', { id: '1', name: 'Chairs' }],
        ['Target Tracker', 'add_note', { text: 'Ten a day' }],
        ['Tickets', 'update_issue', { id: '1', title: 'Door' }],
        ['Tools', 'add_entry', { value: 150, unit: 'pounds' }],
        ['Tools', 'add_entry', { weight: '150 pounds' }],
        ['Tools', 'add_note', { language: 'PHP 8' }],
        ['Tools', 'add_note', { drawing: 'CAD 2' }],
    ])('%s %s %j runs as it is set to', (app, name, args) => {
        expect(atShop(name, app)).toBe(false);
        expect(knownPlain(name, args, '', app)).toBe(true);
        expect(unwatchedTap(call(app, name, args))).toBe(false);
    });

    it.each<[Args]>([[{ price: '150 pounds' }], [{ salary: 'PHP 8000' }], [{ amount: 50, currency: 'CAD' }], [{ total: '20 CAD' }]])('%j is money beside its name', (args) => {
        expect(knownPlain('add_note', args, '', 'Tools')).toBe(false);
    });
});
