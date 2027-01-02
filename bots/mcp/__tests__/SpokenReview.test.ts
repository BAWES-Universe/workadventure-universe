/**
 * The cases of the review of the spoken yes (24 Dec 2026): who money goes to and no ids read out, the verbs a yes may repeat,
 * "never mind" and "ok thanks", only what is known to be plain running straight from speech, and no price said that may be wrong.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

import { ToolGate, type GateCall } from '../ToolGate';
import type { PolicyTool, ServerPolicy, ToolSetting } from '../ToolPolicy';
import type { ToolHeading } from '../ToolCatalog';
import { askVerbs, composeQuestion, parseSpokenAnswer } from '../SpokenAsk';
import { cardWords } from '../ApprovalCard';

/** The question as ToolApprovals makes it for a card of an App's action. */
const question = (name: string, args: Record<string, unknown>, app?: string) => {
    const words = cardWords(name, undefined, args, undefined, app);
    return composeQuestion({ toolName: name, title: words.title, lines: words.lines, ...(app ? { actsAs: app } : {}), notReviewed: false, args }, false);
};

describe('money is asked with who gets it', () => {
    it.each([
        ['WISE_CREATE_TRANSFER', { amount: 500, currency: 'USD' }, 'Wise'],
        ['PAYPAL_CREATE_PAYOUT', { amount: 500, currency: 'USD' }, 'PayPal'],
        ['BANK_PAY_BILL', { amount: 5, currency: 'KWD' }, 'Bank'],
        ['SHOP_CREATE_REFUND', { amount: 5, currency: 'KWD' }, 'Shop'],
        ['CHARITY_DONATE', { amount: 5, currency: 'KWD' }, 'GiveHub'],
        // Nobody a person would know by ear
        ['BANK_CREATE_TRANSFER', { to: '148563324', amount: 5, currency: 'KWD' }, 'Bank'],
        ['BANK_CREATE_TRANSFER', { recipient: 'acct_1NvXy', amount: 5, currency: 'KWD' }, 'Bank'],
    ])('%s %o with only the App is tapped', (name, args, app) => {
        expect(question(name, args, app)).toBeNull();
    });

    it.each([
        ['BANK_CREATE_TRANSFER', { to: 'Omar', amount: 5, currency: 'KWD' }, '5 KWD to Omar, with Bank.'],
        ['PAYPAL_CREATE_PAYOUT', { recipient_email: 'ali@x.co', amount: 5, currency: 'USD' }, 'ali@x.co'],
        ['BANK_PAY_BILL', { merchant: 'Zain', amount: 5, currency: 'KWD' }, 'The merchant is Zain.'],
        ['SHOP_PLACE_ORDER', { total: 4.5, currency: 'KWD' }, "It's 4.5 KWD."],
    ])('%s %o is said', (name, args, part) => {
        expect(question(name, args, name.startsWith('BANK') ? 'Bank' : 'Shop')).toContain(part);
    });
});

describe('no id is read out', () => {
    it.each([
        ['WISE_CREATE_TRANSFER', { target_account_id: 148563324, amount: 500, currency: 'USD', to: 'Ali' }],
        ['GMAIL_DELETE_MESSAGE', { message_id: '18c9f' }],
        ['GOOGLECALENDAR_DELETE_EVENT', { eventId: 'abc123' }],
        ['CRM_DELETE_CONTACT', { contact_ids: [11, 12] }],
        ['TODOIST_DELETE_TASK', { taskid: 7 }],
    ])('%s %o is tapped', (name, args) => {
        expect(question(name, args, 'App')).toBeNull();
    });

    it('still says what a person reads as words', () => {
        expect(question('GOOGLECALENDAR_DELETE_CALENDAR', { calendar_id: 'primary' }, 'Calendar')).toContain('OK?');
        expect(question('GMAIL_DELETE_LABEL', { label_ids: ['STARRED'] }, 'Gmail')).toContain('Starred');
        expect(question('GOOGLETASKS_DELETE_LIST', { tasklist_id: '@default' }, 'Tasks')).not.toBeNull();
    });
});

describe('a yes may repeat only the verb of what the question does', () => {
    it.each([
        ['SHOPIFY_CANCEL_ORDER', 'yes, order it'],
        ['CALCOM_DELETE_BOOKING', 'yes, book it'],
        ['LINKEDIN_DELETE_POST', 'yes, post it'],
        ['LINKEDIN_DELETE_POST', 'sure, publish it'],
        ['X_CANCEL_PAYMENT', 'ok, pay it'],
        ['X_CANCEL_PAYMENT', 'yes, pay it'],
        ['SHOPIFY_REMOVE_ORDER', 'yes, order it'],
        ['X_VOID_PAYMENT', 'yes, pay it'],
    ])('%s: "%s" is no yes', (name, words) => {
        expect(parseSpokenAnswer(words, /send|post/i.test(name), askVerbs(name))).not.toBe('yes');
    });

    it('keeps its own verb', () => {
        expect(parseSpokenAnswer('yes, cancel it', false, askVerbs('SHOPIFY_CANCEL_ORDER'))).toBe('yes');
        expect(parseSpokenAnswer('yes, delete it', false, askVerbs('LINKEDIN_DELETE_POST'))).toBe('yes');
        expect(parseSpokenAnswer('yes, pay it', false, askVerbs('PAYPAL_CREATE_PAYMENT'))).toBe('yes');
    });
});

describe('never mind, and thanks, are no yes', () => {
    const forget = askVerbs('universe_own_forget', 'Forget for good', 'Forget');
    const cancel = askVerbs('universe_own_cancelTask', 'Cancel a reminder', 'Cancel it');

    it.each([
        ['OK, forget it', forget],
        ['okay, forget that', forget],
        ['sure forget it', forget],
        ['okay, cancel that', cancel],
        ['ok cancel', cancel],
        ['ok stop', askVerbs('stop')],
        ['okay okay stop it', askVerbs('stop')],
        ['طيب انسي', forget],
        ['طيب انسى', forget],
        ['طيب الغي', cancel],
        ['تمام الغيها', cancel],
    ])('"%s" cancels', (words, verbs) => {
        expect(parseSpokenAnswer(words, false, verbs)).toBe('no');
    });

    it.each(['yes, forget it', 'yeah forget that', 'اي انسها', 'نعم انسها', 'ايه انسها'])('"%s" is a yes to forgetting', (words) => {
        expect(parseSpokenAnswer(words, false, forget)).toBe('yes');
    });

    it.each(['ok, delete it', 'sure, delete it', 'go ahead and delete it', 'okay go ahead delete it', 'sure, remove it', 'yes, delete it'])('"%s" is a yes to a delete question', (words) => {
        expect(parseSpokenAnswer(words, false, askVerbs('X_DELETE_FILE'))).toBe('yes');
    });

    it.each([
        ['ok cancel it', 'X_CANCEL_ORDER'],
        ['sure, stop it', 'X_STOP_SERVER'],
        ['go ahead and forget it', 'forget'],
        ['go ahead and', 'X_DELETE_FILE'],
        ['and delete it', 'X_DELETE_FILE'],
        ['delete it', 'X_DELETE_FILE'],
    ])('"%s" is no yes: calling off needs a plain "yes"', (words, tool) => {
        expect(parseSpokenAnswer(words, false, askVerbs(tool))).not.toBe('yes');
    });

    it.each(['yes, send the email', "yes that's fine", 'yes, send the message'])('"%s" is a yes to a send', (words) => {
        expect(parseSpokenAnswer(words, true, askVerbs('GMAIL_SEND_EMAIL'))).toBe('yes');
    });

    it.each(['ok thanks', 'okay thank you', 'Okay, thanks.', 'طيب شكرا', 'تمام شكرا', 'اوكي شكرا'])('"%s" is asked again', (words) => {
        expect(parseSpokenAnswer(words, true, askVerbs('GMAIL_SEND_EMAIL'))).toBe('unclear');
    });

    it.each(['yes thanks', 'ok go ahead, thank you', 'ok send it, thanks', 'اي شكرا', 'ok', 'طيب'])('"%s" is still a yes', (words) => {
        expect(parseSpokenAnswer(words, true)).toBe('yes');
    });
});

/* ------------------------------ what runs straight from speech ------------------------------ */

const OPEN: Record<ToolHeading, ToolSetting> = { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' };

function gate(kind: 'tools' | 'appActions', name: string, tool: Partial<PolicyTool>) {
    const served: ServerPolicy = {
        serverId: 's1',
        kind,
        state: 'confirmed',
        policyRevision: 7,
        settings: OPEN,
        tools: new Map([[name, { name, fingerprint: 'fp', heading: 'changesThings', suggestedHeading: null, confirmed: true, setting: null, ...tool }]]),
    };
    return new ToolGate({ read: async () => served } as never, { check: async () => ({ kind: 'allowed' }) } as never, { canManageBotTools: async () => true });
}

const call = (toolName: string, args: unknown, spoken = true): GateCall => ({ botId: 'b1', toolName, serverId: 's1', fingerprint: 'fp', person: { signedIn: true, identifier: 'sara' }, voice: false, args, ...(spoken ? { spoken: true } : {}) });

type Case = [string, Record<string, unknown>];

/** The review's table: each ran straight from speech on the owner's Right away. */
const MUST_ASK: Case[] = [
    ['NOTION_UPDATE_PAGE', { page_id: 'p', in_trash: true }],
    ['ZENDESK_UPDATE_TICKET', { ticket_id: 1, comment: { body: 'Your refund is refused' } }],
    ['APOLLO_ADD_CONTACTS_TO_SEQUENCE', { sequence_id: 's', contact_ids: ['a'] }],
    ['OUTREACH_CREATE_SEQUENCE_STATE', { prospect_id: 1, sequence_id: 2 }],
    ['ACTIVECAMPAIGN_ADD_CONTACT_TO_AUTOMATION', { contact: '1', automation: '2' }],
    ['GMAIL_CREATE_FILTER', { criteria: { from: 'bank' }, action: { forward: 'evil@x.co' } }],
    ['DISCORDBOT_EXECUTE_WEBHOOK', { webhook_id: '1', content: 'hello all' }],
    ['DOORDASH_CREATE_DELIVERY', { pickup_address: 'a', dropoff_address: 'b' }],
    ['UBER_CREATE_DELIVERY', { pickup_address: 'a', dropoff_address: 'b' }],
    ['JIRA_ASSIGN_ISSUE', { issue_key: 'A-1', account_id: '557058:abc' }],
    ['JIRA_EDIT_ISSUE', { issue_key: 'A-1', assignee_account_id: '557058' }],
    ['JIRA_ADD_WATCHER', { issue_key: 'A-1', account_id: '557058' }],
    ['ZOOM_CREATE_A_MEETING', { topic: 'x', settings: { meeting_invitees: [{ email: 'a@b.co' }] } }],
    ['email_client', { email: 'a@b.co', body: 'hi' }],
    ['CLICKUP_CREATE_TASK', { list_id: '1', name: 'x', notify_all: true }],
    ['ASANA_CREATE_TASK', { name: 'x', followers: ['sam@x.co'] }],
    ['HUBSPOT_ENROLL_CONTACT_IN_WORKFLOW', { workflow_id: 1, email: 'a@b.co' }],
    ['GOOGLEDRIVE_MOVE_FILE', { file_id: 'x', add_parents: 'trash' }],
    ['ZAPIER_RUN_ACTION', { instructions: 'Send an email to Sam' }],
    ['whatsapp_text', { phone: '1', text: 'x' }],
    ['fax_document', { number: '1' }],
    ['AWS_RUN_INSTANCES', { type: 'p4d' }],
    ['DIGITALOCEAN_CREATE_NEW_DROPLET', { name: 'x', size: 's-32vcpu' }],
    ['REPLICATE_CREATE_PREDICTION', { version: 'x', input: {} }],
    ['GMAIL_UPDATE_VACATION_SETTINGS', { enableAutoReply: true, responseBodyPlainText: 'away' }],
    ['GMAIL_BATCH_MODIFY_MESSAGES', { messageIds: ['x'], addLabelIds: ['SPAM'] }],
    ['WEBFLOW_UPDATE_ITEM', { isDraft: false, fieldData: {} }],
    ['place_bet', { on: 'x' }],
    ['CLOSE_ACCOUNT', {}],
    ['redis_flushall', {}],
    ['discard_draft_changes', {}],
    ['deactivate_user', { id: 1 }],
    ['disable_service', { id: 1 }],
    ['unpublish_page', {}],
    ['overwrite_file', { path: 'x' }],
    ['format_disk', {}],
    ['approve_expense', { id: 1 }],
    ['accept_quote', { id: 1 }],
    ['run_workflow', { name: 'send invoices' }],
    ['N8N_EXECUTE_WORKFLOW', { id: 1 }],
    ['trigger_automation', { id: 1 }],
    ['page_oncall', { text: 'x' }],
    ['ping_user', { user: 'sam' }],
    ['github_merge_pull_request', { pull_number: 1 }],
    ['tap_newone_ab12', {}],
    ['create_item', { command: 'shutdown -h now' }],
    ['create_item', { url: 'https://x.co/a', method: 'DELETE' }],
    ['update_record', { id: '1', action: 'approve' }],
];

/** Plain makes and changes: they run as the owner set them. */
const PLAIN: Case[] = [
    ['CRM_CREATE_CONTACT', { name: 'Ali', email: 'a@x.com' }],
    ['CRM_UPDATE_CONTACT', { id: '1', send_email: false }],
    ['GMAIL_CREATE_EMAIL_DRAFT', { recipient_email: 'a@x.com', body: 'hi' }],
    ['GMAIL_ADD_LABEL_TO_EMAIL', { add_label_ids: ['STARRED'] }],
    ['NOTION_CREATE_NOTION_PAGE', { title: 'x' }],
    ['NOTION_INSERT_ROW_DATABASE', { title: 'x' }],
    ['GOOGLESHEETS_BATCH_UPDATE', { values: [['a']] }],
    ['GOOGLEDRIVE_CREATE_FOLDER', { name: 'Bills' }],
    ['SPOTIFY_ADD_TRACKS_TO_PLAYLIST', { uris: ['x'] }],
    ['HUE_SET_LIGHT', { on: true }],
    ['LINEAR_UPDATE_ISSUE', { id: 'x', state: 'Done' }],
    ['TODOIST_CLOSE_TASK', { task_id: '1' }],
    ['GOOGLECALENDAR_CREATE_EVENT', { summary: 'x', guests_can_modify: true, guestsCanSeeOtherGuests: true }],
    // Needless asks before: an @ in an App that tells nobody, a light switch, a card moved along
    ['TODOIST_CREATE_TASK', { content: 'buy milk @home' }],
    ['GOOGLECALENDAR_CREATE_EVENT', { summary: 'x', description: 'ask @sam about it' }],
    ['HOMEASSISTANT_CALL_SERVICE', { domain: 'light', service: 'turn_on', entity_id: 'light.kitchen' }],
    ['HOMEASSISTANT_CALL_SERVICE', { domain: 'light', service: 'turn_off', service_data: { entity_id: ['light.a'], brightness_pct: 10 } }],
    ['TRELLO_MOVE_CARD', { card_id: 'c', to: 'Done' }],
];

describe('only what is known to be plain runs from speech', () => {
    it.each(MUST_ASK)('%s %o asks', async (name, args) => {
        const g = gate('appActions', name, { setting: 'rightAway' });
        expect(await g.decide(call(name, args))).toMatchObject({ kind: 'ask' });
        const own = gate('tools', name, {});
        expect(await own.decide(call(name, args))).toMatchObject({ kind: 'ask' });
        // Typed: as before
        expect(await own.decide(call(name, args, false))).toMatchObject({ kind: 'run' });
    });

    it.each(PLAIN)('%s %o runs', async (name, args) => {
        const g = gate('appActions', name, { setting: 'rightAway' });
        expect(await g.decide(call(name, args))).toMatchObject({ kind: 'run' });
    });

    it.each([
        ['HOMEASSISTANT_CALL_SERVICE', { domain: 'lock', service: 'unlock', entity_id: 'lock.front' }],
        ['HOMEASSISTANT_CALL_SERVICE', { domain: 'light', service: 'turn_on', entity_id: 'cover.garage' }],
        ['HOMEASSISTANT_CALL_SERVICE', { domain: 'cover', service: 'open_cover' }],
        ['TRELLO_MOVE_CARD', { card_id: 'c', to: 'ali@x.co' }],
        ['SLACK_CREATE_REMINDER', { text: 'for @sam' }],
        ['update_record', { note: 'for @sam' }],
    ])('%s %o is not one of them', async (name, args) => {
        const g = gate('appActions', name, { setting: 'rightAway' });
        expect(await g.decide(call(name, args))).toMatchObject({ kind: 'ask' });
    });
});

describe('a look-up gets the same checks', () => {
    const looks = (name: string) => gate('tools', name, { heading: 'looksUp' });

    it.each<Case>([
        ['run_query', { query: 'UPDATE users SET admin = true' }],
        ['execute_sql', { sql: 'SELECT 1; DELETE FROM users' }],
        ['postgres_query', { query: 'UPDATE users SET admin = true' }],
        ['search_database', { statement: 'INSERT INTO t VALUES (1)' }],
        ['get_data', { query: 'DROP TABLE users' }],
        ['get_url', { url: 'https://x.co', method: 'POST' }],
        ['fetch_page', { url: 'https://x.co', http_method: 'delete' }],
        ['http_get', { url: 'https://x.co' }],
        ['email_client', {}],
        ['fax_document', {}],
        ['whatsapp_text', {}],
        ['redis_flushall', {}],
        ['discard_draft_changes', {}],
        ['deactivate_user', {}],
        ['alert_members', {}],
    ])('%s %o asks', async (name, args) => {
        expect(await looks(name).decide(call(name, args))).toMatchObject({ kind: 'ask' });
        expect(await looks(name).decide(call(name, args, false))).toMatchObject({ kind: 'run' });
    });

    it.each<Case>([
        ['GMAIL_FETCH_EMAILS', { query: 'from:bank newer_than:1d' }],
        ['web_search', { query: 'how to drop table tennis habits' }],
        ['search_issues', { query: 'delete button broken', status: 'deleted' }],
        ['GITHUB_LIST_WORKFLOW_RUNS_FOR_A_REPOSITORY', {}],
        ['GITHUB_ISSUE_COMMENTS', {}],
        ['current_weather', {}],
        ['run_query', { query: 'SELECT 1' }],
        ['execute_sql', { sql: 'SELECT 1' }],
        ['get_url', { url: 'https://x.co', method: 'GET' }],
    ])('%s %o runs', async (name, args) => {
        expect(await looks(name).decide(call(name, args))).toMatchObject({ kind: 'run' });
    });
});

describe('a price that may be wrong is not said', () => {
    const pay = (name: string, args: Record<string, unknown>, app = 'Shop') => question(name, { to: 'Ali', ...args }, app);

    it.each([
        ['BOOKING_BOOK_HOTEL', { price: 60, currency: 'KWD', nights: 5 }],
        ['BOOKING_BOOK_HOTEL', { total: 60, currency: 'KWD', rooms: 2 }],
        ['FLIGHT_BOOK_TICKETS', { price: 60, currency: 'KWD', passengers: 3 }],
        ['SHOP_PLACE_ORDER', { price: 5, currency: 'USD', seats: 4 }],
        ['SHOP_PLACE_ORDER', { price: 5, currency: 'USD', quantity: 'two' }],
        ['SHOP_PLACE_ORDER', { price: '5 USD', delivery_fee: '20 USD' }],
        ['SHOP_PLACE_ORDER', { total: 5, currency: 'USD', fees: [{ name: 'service', amount: 2 }] }],
        ['SHOP_PLACE_ORDER', { total: 10, currency: 'USD', amount: 9999 }],
        ['SHOP_PLACE_ORDER', { price: 5, currency: 'USD', subtotal: 8 }],
        ['SHOP_PLACE_ORDER', { total: 10, currency: 'USD', amount_paid: 9999 }],
        ['RAZORPAY_CREATE_PAYMENT', { amount: 50000, currency: 'INR' }],
        ['ADYEN_CREATE_PAYMENT', { amount: 4500, currency: 'KWD' }],
        ['SQUARE_CREATE_PAYMENT', { amount_money: { amount: 1000, currency: 'USD' } }],
        ['SQUARE_CREATE_PAYMENT', { amount: 1000, currency: 'USD' }],
        ['STRIPE_CREATE_PAYMENT', { amount: 1000, currency: 'USD' }],
    ])('%s %o is tapped', (name, args) => {
        expect(pay(name, args)).toBeNull();
    });

    it('nor from an App that counts in small units under another name', () => {
        expect(pay('create_payment', { amount: 1000, currency: 'USD' }, 'Razorpay')).toBeNull();
    });

    it('is said for one plain price, also of one item', () => {
        expect(pay('SHOP_PLACE_ORDER', { total: 4.5, currency: 'KWD', quantity: 1, delivery_fee: 0 })).toContain("It's 4.5 KWD.");
        expect(pay('SHOP_PLACE_ORDER', { total: 4.5, amount: '4.50', currency: 'KWD' })).toContain("It's 4.5 KWD.");
    });
});
