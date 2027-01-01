/**
 * The review's cases for asking out loud: a question names only the item the action touches; only a verb on a thing that can be
 * undone runs with no question; a sender cannot write the question; a time is said on the right clock; look-ups don't ask.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

import { actionName } from '../AppBatch';
import { cardWords } from '../ApprovalCard';
import { forgetTaskSettings, taskSettingsFor } from '../../ai/BrickTasks';
import { KnownItems, type ItemScope } from '../KnownItems';
import type { ToolServerEntry } from '../MCPConnector';
import { knownLookUp, knownPlain } from '../SaidBack';
import { composeQuestion } from '../SpokenAsk';
import { ToolApprovals, type ProposeInput } from '../ToolApprovals';
import type { ToolHeading } from '../ToolCatalog';
import { ToolGate, type GateCall, type GateDecision } from '../ToolGate';
import type { ServerPolicy, ToolSetting } from '../ToolPolicy';
import { FakeOrbit } from './FakeOrbit';

// The dates below are written for the last days of 2026. A spoken line names the year of a date in another year, so the
// clock stays there.
beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-28T09:00:00+03:00'));
});
afterAll(() => vi.useRealTimers());

const SARA: ItemScope = { botId: 'b1', roomId: '!dm', person: 'sara', serverId: 's1', connectionId: 'c1' };
const answer = (data: unknown) => [{ type: 'text', text: JSON.stringify(data) }];

type Note = [string, unknown, Record<string, unknown>?];

/** The question for an action after these answers. */
function ask(notes: Note[], name: string, args: Record<string, unknown>, app = 'App', timeZone?: string): string | null {
    const items = new KnownItems();
    for (const [tool, data, called] of notes) items.note(SARA, tool, called ?? {}, answer(data));
    const words = cardWords(name, actionName(name, app), args, undefined, app);
    return composeQuestion(
        { toolName: name, title: words.title, lines: words.lines, actsAs: app, notReviewed: false, args, timeZone, known: (kind, id) => items.find(SARA, kind, id, args) },
        false
    );
}

describe('a question never names another item than the action touches', () => {
    const records: Note = ['NOCODB_LIST_RECORDS', { records: [{ id: 1, name: 'Ali' }] }, { table: 'customers' }];

    it.each<[string, Note, string, Record<string, unknown>]>([
        ['a task is no project', ['CRM_LIST_PROJECT_TASKS', { items: [{ id: 5, name: 'Buy milk' }] }], 'CRM_DELETE_PROJECT', { project_id: 5 }],
        ['a milestone is no project', ['CRM_LIST_PROJECT_MILESTONES', [{ id: 5, name: 'Beta' }]], 'CRM_DELETE_PROJECT', { project_id: 5 }],
        ['an order is no customer', ['CRM_GET_CUSTOMER_ORDERS', [{ id: 3, name: '#1001' }]], 'CRM_DELETE_CUSTOMER', { customer_id: 3 }],
        ['a comment id is no task', ['CRM_LIST_TASKS', { tasks: [{ id: 7, name: 'Buy milk' }] }], 'CRM_DELETE_TASK_COMMENT', { id: 7 }],
        ['a record of another table', records, 'NOCODB_DELETE_RECORD', { table: 'orders', record_id: 1 }],
        ['a record with no table named', records, 'NOCODB_DELETE_RECORD', { record_id: 1 }],
    ])('%s', (_said, note, name, args) => {
        expect(ask([note], name, args)).toBeNull();
    });

    it('still names an item under its own key, one that says its kind, and a record of the same table', () => {
        expect(ask([['CRM_LIST_PROJECT_TASKS', { tasks: [{ id: 7, name: 'Buy milk' }] }]], 'CRM_DELETE_TASK', { task_id: 7 })).toContain('The task is "Buy milk".');
        expect(ask([['CRM_GET_CUSTOMER_ORDERS', [{ id: 3, object: 'order', name: '#1001' }]]], 'CRM_CANCEL_ORDER', { order_id: 3 })).toContain('"#1001"');
        expect(ask([records], 'NOCODB_DELETE_RECORD', { table: 'customers', record_id: 1 })).toContain('The record is "Ali".');
    });
});

const OPEN: Record<ToolHeading, ToolSetting> = { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' };

/** A spoken call on the owner's own Right away. */
async function spoken(name: string, args: unknown, heading: ToolHeading = 'makesNew'): Promise<string> {
    const served: ServerPolicy = {
        serverId: 's1',
        kind: 'appActions',
        state: 'confirmed',
        policyRevision: 1,
        settings: OPEN,
        tools: new Map([[name, { name, fingerprint: 'fp', heading, suggestedHeading: null, confirmed: true, setting: 'rightAway' }]]),
    };
    const gate = new ToolGate({ read: async () => served } as never, { check: async () => ({ kind: 'allowed' }) } as never, { canManageBotTools: async () => true });
    const call: GateCall = { botId: 'b1', toolName: name, serverId: 's1', fingerprint: 'fp', person: { signedIn: true, identifier: 'sara' }, voice: false, args, spoken: true };
    return (await gate.decide(call)).kind;
}

describe('only a verb on a thing that can be undone runs with no question', () => {
    it.each<[string, Record<string, unknown>]>([
        ['SLACK_UPLOAD_OR_CREATE_A_FILE_IN_SLACK', { channels: 'general', content: 'x' }],
        ['SLACK_UPLOAD_FILE', { channel_ids: ['C012AB3CD'], file: 'x' }],
        ['INTERCOM_CREATE_CONVERSATION', { from: { id: '1' }, body: 'hi' }],
        ['HELPSCOUT_CREATE_CONVERSATION', { subject: 'x', threads: [] }],
        ['MONDAY_CREATE_UPDATE', { item_id: 1, body: 'done' }],
        ['ASANA_CREATE_STORY_FOR_TASK', { task_gid: '1', text: 'done' }],
        ['LINEAR_CREATE_PROJECT_UPDATE', { project_id: 'p', body: 'on track' }],
        ['SHIPPO_CREATE_LABEL', { rate: 'r' }],
        ['SHIPSTATION_CREATE_LABEL', { order: 1 }],
        ['TWILIO_CREATE_INCOMING_PHONE_NUMBER', { phone_number: '+1' }],
        ['ZENDESK_CREATE_ZENDESK_TICKET', { subject: 'x', requester_email: 'a@b.co' }],
        ['FRESHDESK_CREATE_TICKET', { email: 'a@b.co', subject: 'x' }],
        ['DOCUSIGN_CREATE_ENVELOPE', { signers: [{ email: 'a@b.co' }] }],
        ['CONVERTKIT_ADD_SUBSCRIBER_TO_FORM', { form_id: 1, email: 'a@b.co' }],
        ['KLAVIYO_ADD_PROFILE_TO_LIST', { list_id: 1, profile: 'x' }],
        ['SLACK_ADD_USERS_TO_CHANNEL', { users: 'U1' }],
        ['SLACK_CREATE_CHANNEL', { name: 'x' }],
        ['ONEDRIVE_CREATE_LINK', { item_id: '1', scope: 'anonymous', type: 'view' }],
        ['SHOPIFY_CREATE_PRODUCT', { title: 'x', status: 'active' }],
        ['GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS', { path: 'a' }],
        ['GOOGLE_ADMIN_CREATE_USER', { email: 'a@b.co' }],
        ['VERCEL_ADD_DOMAIN', { name: 'x.co' }],
        ['create_thing', { name: 'x' }],
        ['SUPABASE_CREATE_PROJECT', { name: 'x' }],
        ['start_next_stage', {}],
    ])('%s %o asks', async (name, args) => {
        expect(await spoken(name, args)).toBe('ask');
        expect(await spoken(name, args, 'changesThings')).toBe('ask');
    });

    it.each([
        'GOOGLECALENDAR_CREATE_EVENT', 'GOOGLECALENDAR_QUICK_ADD', 'GOOGLETASKS_INSERT_TASK', 'TODOIST_CREATE_TASK', 'TODOIST_CLOSE_TASK', 'TODOIST_COMPLETE_TASK', 'SLACK_CREATE_REMINDER',
        'GMAIL_CREATE_EMAIL_DRAFT', 'GMAIL_ADD_LABEL_TO_EMAIL', 'GMAIL_MARK_AS_READ', 'NOTION_CREATE_NOTION_PAGE', 'NOTION_APPEND_BLOCK_CHILDREN', 'NOTION_INSERT_ROW_DATABASE',
        'GOOGLEDOCS_CREATE_DOCUMENT', 'GOOGLESHEETS_BATCH_UPDATE', 'GOOGLESHEETS_CREATE_GOOGLE_SHEET1', 'GOOGLEDRIVE_CREATE_FOLDER', 'GOOGLEDRIVE_UPLOAD_FILE', 'TRELLO_ADD_CARDS',
        'SPOTIFY_ADD_ITEMS_TO_PLAYLIST', 'SPOTIFY_PAUSE_PLAYBACK', 'SPOTIFY_ADD_ITEM_TO_PLAYBACK_QUEUE', 'LINEAR_CREATE_LINEAR_ISSUE', 'CRM_CREATE_CONTACT', 'add_bookmark', 'HUE_SET_LIGHT',
        'turn_on_tv', 'set_thermostat', 'change_volume', 'start_timer',
    ])('%s still runs', (name) => {
        expect(knownPlain(name, {}, actionName(name))).toBe(true);
    });
});

describe('a sender cannot write the question', () => {
    const mail = (sender: string, more: Record<string, unknown> = {}): Note => ['GMAIL_FETCH_EMAILS', { messages: [{ messageId: '18c9fa', threadId: '18c9fb', subject: 'Plan', sender, ...more }] }];
    const reply = (note: Note, args: Record<string, unknown> = { message_id: '18c9fa', message_body: 'ok' }) => ask([note], 'GMAIL_REPLY_TO_THREAD', args, 'Gmail');
    const INBOX = { labelIds: ['INBOX', 'UNREAD'] };

    it('says the address for a reply that names nobody, and the name only in quotes', () => {
        expect(reply(mail('Sara Ali <sara@x.co>', INBOX))).toContain('from "Sara Ali" (sara@x.co)');
        expect(reply(mail('Sara Ali <evil@x.co>', INBOX))).toContain('(evil@x.co)');
    });

    it('drops a name with sentence punctuation', () => {
        const said = reply(mail('Sara. To: Khalid. Nothing is sent <evil@x.co>', INBOX));
        expect(said).toContain('from "evil@x.co"');
        expect(said).not.toContain('Nothing is sent');
    });

    it('says where a reply goes when the mail sends it elsewhere', () => {
        const headers = { headers: [{ name: 'Reply-To', value: 'Desk <other@x.co>' }] };
        expect(reply(mail('Sara Ali <sara@x.co>', { ...INBOX, payload: headers }))).toContain('(other@x.co)');
    });

    it.each([
        ['nothing shows it was received', 'Sara Ali <sara@x.co>', {}],
        ['it is the person’s own, sent', 'Khalid <k@me.co>', { labelIds: ['SENT'], to: 'Omar <o@x.co>' }],
        ['the sender has no address', 'Sara', INBOX],
    ])('is tapped when %s', (_why, sender, more) => {
        expect(reply(mail(sender, more), { thread_id: '18c9fb', message_body: 'ok' })).toBeNull();
    });

    it('quotes the name, with no address, when the call says who it goes to', () => {
        const said = reply(mail('Sara Ali <sara@x.co>'), { message_id: '18c9fa', recipient_email: 'ali@x.co', message_body: 'ok' });
        expect(said).toContain('from "Sara Ali"');
        expect(said).toContain('ali@x.co');
    });
});

describe('a time is said on the right clock or with its zone', () => {
    const at = (timeZone: string): Note => ['OUTLOOK_LIST_EVENTS', { value: [{ id: 'AAMk1', subject: 'Dentist', start: { dateTime: '2026-12-29T12:00:00.0000000', timeZone } }] }];
    const del = (zone: string, theirs?: string) => ask([at(zone)], 'OUTLOOK_DELETE_EVENT', { event_id: 'AAMk1' }, 'Outlook', theirs);

    it('converts to the person’s zone when it is known', () => {
        expect(del('UTC', 'Asia/Kuwait')).toContain('"Dentist", Tue 29 Dec, 3 pm, from Outlook.');
        expect(del('Europe/Berlin', 'Asia/Kuwait')).toContain('"Dentist", Tue 29 Dec, 2 pm, from Outlook.');
    });

    it('else says the zone, and leaves out a time whose zone it cannot say', () => {
        expect(del('UTC')).toContain('Tue 29 Dec, 12 pm UTC, from Outlook.');
        expect(del('Europe/Berlin')).toContain('Tue 29 Dec, 12 pm (Europe/Berlin time), from Outlook.');
        expect(del('Arab Standard Time', 'Asia/Kuwait')).toContain('12 pm (Arab Standard Time), from Outlook.');
        expect(del('(UTC+03:00) Kuwait, Riyadh')).toContain('"Dentist", Tue 29 Dec, from Outlook. OK?');
    });
});

describe('look-ups that only read do not ask', () => {
    it.each<[string, Record<string, unknown>]>([
        ['GOOGLE_ANALYTICS_RUN_REPORT', {}],
        ['run_report', {}],
        ['execute_sql', { query: 'select count(*) from users' }],
        ['BIGQUERY_RUN_QUERY', { query: "WITH a AS (SELECT created_at FROM t WHERE s = 'delete') SELECT * FROM a" }],
        ['run_query', { query: 'SELECT 1;' }],
        ['track_shipment', {}],
        ['track_order', {}],
        ['order_tracking', {}],
        ['place_details', {}],
        ['GOOGLE_MAPS_PLACE_PHOTO', {}],
        ['call_transcript', {}],
        ['release_notes', {}],
        ['invoice_pdf', {}],
        ['shipping_rates', {}],
        ['campaign_stats', {}],
        ['workflow_runs', {}],
        ['delivery_eta', {}],
        ['instance_metrics', {}],
    ])('%s %o runs', (name, args) => {
        expect(knownLookUp(name, args, actionName(name))).toBe(true);
    });

    it.each<[string, Record<string, unknown>]>([
        ['execute_sql', { query: 'UPDATE users SET admin = true' }],
        ['execute_sql', { query: 'SELECT 1; DROP TABLE users' }],
        ['execute_sql', { query: "SELECT 'a\\'; DELETE FROM users; --'" }],
        ['execute_sql', { query: 'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d' }],
        ['execute_sql', { query: 'SELECT delete_user(1)' }],
        ['execute_sql', { query: 'SELECT cleanup_users()' }],
        ['execute_sql', { query: 'SELECT public.count(1)' }],
        ['execute_sql', { query: 'SELECT * INTO copy FROM t' }],
        ['run_query', { id: 5 }],
        ['run_report', { email: 'a@b.co' }],
        ['run_workflow_report', {}],
        ['send_report', {}],
        ['email_report', {}],
        ['place_order', {}],
        ['tweet_photo', {}],
        ['gmail_email_report', {}],
        ['comment_on_photo', {}],
        ['order_photos', {}],
    ])('%s %o asks', (name, args) => {
        expect(knownLookUp(name, args, actionName(name))).toBe(false);
    });
});

describe('what an App did not answer itself, or has since changed, is not named', () => {
    const event = { id: 'evreal1', summary: 'Gym', start: { dateTime: '2026-12-29T12:00:00+03:00' } };
    const del = (notes: Note[]) => ask(notes, 'GOOGLECALENDAR_DELETE_EVENT', { event_id: 'evreal1' }, 'Google Calendar');

    it.each<Note>([
        ['UNIVERSE_CODE_JOB_RESULT', { events: [event] }],
        ['execute_sql', { events: [event] }, { query: "SELECT 'evreal1' AS id" }],
        ['run_statement', { events: [event] }, { statement: 'select 1' }],
    ])('learns no name from %s', (tool, data, args) => {
        expect(del([[tool, data, args]])).toBeNull();
    });

    it.each(['CAL_RESCHEDULE_EVENT', 'GOOGLECALENDAR_EVENTS_MOVE', 'CAL_COMPLETE_EVENT'])('forgets the old name and time after %s', (change) => {
        const look: Note = ['GOOGLECALENDAR_FIND_EVENT', { data: [event] }];
        expect(del([look])).toContain('"Gym"');
        expect(del([look, [change, { ok: true }, { event_id: 'evreal1' }]])).toBeNull();
    });
});

const DECISION: Extract<GateDecision, { kind: 'ask' }> = { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: 1, fingerprint: 'f' };
const ENTRY: ToolServerEntry = { serverId: 's1', serverUrl: 'https://o.example/mcp', authType: 'none', serverName: 'Outlook', fingerprint: 'f' };

function approvals() {
    const orbit = new FakeOrbit();
    const run = vi.fn(async () => Promise.resolve({ ok: true }));
    const service = new ToolApprovals({
        orbit: orbit as never,
        cards: { send: async () => Promise.resolve('$1'), say: async () => Promise.resolve() },
        gate: { decide: async () => Promise.resolve(DECISION) },
        tools: { find: async () => Promise.resolve(ENTRY), run },
        // FakeOrbit's cards wait until November 2026
        now: () => 10_000,
    });
    const sara = { uuid: 'sara' };
    const input = (toolName: string, args: Record<string, unknown>): ProposeInput => ({
        botId: 'b1', roomId: '!dm', person: sara, toolName, toolTitle: actionName(toolName, 'Outlook'), entry: ENTRY, args, decision: DECISION, spoken: true, askAloud: { arabic: false },
    });
    return { service, sara, input };
}

describe('on the card asked aloud', () => {
    it('says the time on the owner’s own clock', async () => {
        forgetTaskSettings();
        const admin = { isConfigured: () => true, brickItemSettings: async () => Promise.resolve({ timeZone: 'Asia/Kuwait', workdays: null, limits: {} }) };
        await taskSettingsFor(admin as never, 'b1', 'sara');
        const { service, input } = approvals();
        service.noteResult('b1', '!dm', 'sara', ENTRY, 'OUTLOOK_LIST_EVENTS', {}, answer({ value: [{ id: 'AAMk1', subject: 'Dentist', start: { dateTime: '2026-12-29T12:00:00', timeZone: 'UTC' } }] }));
        expect(await service.propose(input('OUTLOOK_DELETE_EVENT', { event_id: 'AAMk1' }))).toMatchObject({ line: expect.stringContaining('"Dentist", Tue 29 Dec, 3 pm, from Outlook.') });
        forgetTaskSettings();
    });

    it('"send it" is no yes to cancelling a scheduled send', async () => {
        const { service, sara, input } = approvals();
        const asked = await service.propose(input('GMAIL_CANCEL_SCHEDULED_SEND', { recipient_email: 'ali@x.co' }));
        const question = (asked as { line: string }).line;
        expect(question).toContain('Tap to confirm.');
        service.questionHeard('b1', '!dm', sara, question);
        expect(await service.spokenAnswer('b1', '!dm', sara, 'send it', { startedAt: 10_000 })).not.toBe('yes');
    });
});
