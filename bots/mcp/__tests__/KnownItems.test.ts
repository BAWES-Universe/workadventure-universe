/**
 * Naming an id from what its App answered (KnownItems), so "Delete event" can be said yes to by voice; and what else may be done
 * by voice: look-ups, run-together names and "yep".
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

import { ITEM_NAME_MINUTES, KnownItems, type ItemScope } from '../KnownItems';
import { askVerbs, composeQuestion, parseSpokenAnswer } from '../SpokenAsk';
import { cardWords } from '../ApprovalCard';
import { actionName } from '../AppBatch';
import { knownLookUp, knownPlain } from '../SaidBack';
import { ToolApprovals, type ProposeInput } from '../ToolApprovals';
import type { GateDecision } from '../ToolGate';
import type { ToolServerEntry } from '../MCPConnector';
import { FakeOrbit } from './FakeOrbit';

// The dates below are written for the last days of 2026. A spoken line names the year of a date in another year, so the
// clock stays there.
beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-28T09:00:00+03:00'));
});
afterAll(() => vi.useRealTimers());

const SARA: ItemScope = { botId: 'b1', roomId: '!dm', person: 'sara', serverId: 'calendar', connectionId: 'c1' };
/** A tool's answer as it comes back: text items holding data. */
const answer = (data: unknown) => [{ type: 'text', text: JSON.stringify(data) }];

function setup() {
    const clock = { now: Date.UTC(2026, 11, 24) };
    const items = new KnownItems(() => clock.now);
    const note = (tool: string, data: unknown, args: unknown = {}, scope = SARA) => items.note(scope, tool, args, answer(data));
    const question = (name: string, args: Record<string, unknown>, app = 'Google Calendar', scope = SARA, arabic = false) => {
        const words = cardWords(name, actionName(name, app), args, undefined, app);
        return composeQuestion({ toolName: name, title: words.title, lines: words.lines, actsAs: app, notReviewed: false, args, known: (kind, id) => items.find(scope, kind, id) }, arabic);
    };
    return { clock, items, note, question };
}

const DENTIST = { id: 'ev9abc123', summary: 'Dentist', start: { dateTime: '2026-12-29T15:00:00+03:00' } };
const DELETE = 'GOOGLECALENDAR_DELETE_EVENT';

describe('an id is named from what the App answered', () => {
    it('deletes an event by its name and time', () => {
        const s = setup();
        expect(s.question(DELETE, { event_id: DENTIST.id })).toBeNull();
        s.note('GOOGLECALENDAR_FIND_EVENT', { successful: true, data: { event_data: { event_data: [DENTIST] } } });
        expect(s.question(DELETE, { event_id: DENTIST.id, calendar_id: 'primary' })).toBe(`I'll delete "Dentist", Tue 29 Dec, 3 pm, from Google Calendar. OK?`);
        expect(s.question(DELETE, { event_id: DENTIST.id }, 'Google Calendar', SARA, true)).toContain('سأحذف "Dentist"، الثلاثاء 29 ديسمبر، 3 م من Google Calendar.');
    });

    it.each([
        ['GMAIL_FETCH_EMAILS', { messages: [{ messageId: '18c9fa', threadId: '18c9fb', subject: 'Invoice 12', sender: 'Sara Ali <sara@x.co>' }] }, 'GMAIL_DELETE_MESSAGE', { message_id: '18c9fa' }, 'The message is "Invoice 12", from "Sara Ali".'],
        ['GMAIL_FETCH_EMAILS', { messages: [{ messageId: '18c9fa', threadId: '18c9fb', subject: 'Re: Lunch', sender: 'Sara <sara@x.co>', labelIds: ['INBOX'] }] }, 'GMAIL_REPLY_TO_THREAD', { thread_id: '18c9fb', message_body: 'See you' }, 'The thread is "Lunch", from "Sara" (sara@x.co). It says “See you”.'],
        ['TODOIST_LIST_TASKS', [{ id: 7001, content: 'Buy milk' }], 'TODOIST_DELETE_TASK', { task_id: '7001' }, 'The task is "Buy milk".'],
        ['SHOPIFY_GET_ORDERS', { orders: [{ id: 55, name: '#1001', created_at: '2026-12-20T09:30:00+03:00' }] }, 'SHOPIFY_CANCEL_ORDER', { order_id: 55 }, 'The order is "#1001", Sun 20 Dec, 9:30 am.'],
        ['CRM_SEARCH_CONTACTS', { results: [{ id: 11, name: 'Ali' }, { id: 12, name: 'Omar' }] }, 'CRM_DELETE_CONTACT', { contact_ids: [11, 12] }, 'The contacts are "Ali" and "Omar".'],
        ['SLACK_LIST_ALL_CHANNELS', { channels: [{ id: 'C012AB3CD', name: 'general' }] }, 'SLACK_SEND_MESSAGE', { channel: 'C012AB3CD', text: 'hi all' }, 'The channel is "general". It says “hi all”.'],
    ])('%s, then %s', (look, data, act, args, said) => {
        const s = setup();
        expect(s.question(act, args, 'App')).toBeNull();
        s.note(look, { successful: true, data });
        expect(s.question(act, args, 'App')).toContain(said);
    });

    it('does not take whose message it is for whom a forward goes to', () => {
        const s = setup();
        s.note('GMAIL_FETCH_EMAILS', { messages: [{ messageId: '18c9fa', subject: 'Invoice 12', sender: 'Sara' }] });
        expect(s.question('GMAIL_FORWARD_MESSAGE', { message_id: '18c9fa' }, 'Gmail')).toBeNull();
        expect(s.question('GMAIL_FORWARD_MESSAGE', { message_id: '18c9fa', to: 'ali@x.co' }, 'Gmail')).toContain('It goes to ali@x.co.');
    });

    it('reads the actions of a batch answer, and nothing of one that failed', () => {
        const s = setup();
        s.note('COMPOSIO_MULTI_EXECUTE_TOOL', { data: { results: [{ tool_slug: 'TODOIST_LIST_TASKS', response: { data: [{ id: 1, content: 'Milk' }] } }, { tool_slug: 'GOOGLECALENDAR_FIND_EVENT', error: 'no', response: { data: [DENTIST] } }] } });
        expect(s.items.find(SARA, 'task', '1')?.name).toBe('Milk');
        expect(s.items.find(SARA, 'event', DENTIST.id)).toBeNull();
    });

    it('is never used for another Brick, person, conversation, App or connection', () => {
        const s = setup();
        s.note('GOOGLECALENDAR_FIND_EVENT', { data: [DENTIST] });
        for (const other of [{ botId: 'b2' }, { person: 'omar' }, { roomId: '!other' }, { serverId: 'outlook' }, { connectionId: 'c2' }]) {
            expect(s.question(DELETE, { event_id: DENTIST.id }, 'Google Calendar', { ...SARA, ...other })).toBeNull();
        }
    });

    it('is not used for another kind of thing with the same id', () => {
        const s = setup();
        s.note('CRM_SEARCH_DEALS', { deals: [{ id: 7, name: 'Big deal' }] });
        expect(s.question('CRM_DELETE_CONTACT', { contact_id: 7 })).toBeNull();
        s.note('GOOGLECALENDAR_FIND_EVENT', { data: [{ id: 'x1', summary: 'Standup', organizer: { id: '7', displayName: 'Ali' } }] });
        expect(s.question(DELETE, { event_id: '7' })).toBeNull();
    });

    it('follows a rename, forgets what was changed or deleted, and lets an old name go', () => {
        const s = setup();
        s.note('GOOGLECALENDAR_FIND_EVENT', { data: [DENTIST] });
        s.note('GOOGLECALENDAR_GET_EVENT', { data: { ...DENTIST, summary: 'Doctor' } }, { event_id: DENTIST.id });
        expect(s.question(DELETE, { event_id: DENTIST.id })).toContain('"Doctor"');
        // Renamed by the Brick, and the answer says nothing: the old name is not said
        s.note('GOOGLECALENDAR_UPDATE_EVENT', { successful: true }, { event_id: DENTIST.id, summary: 'Gym' });
        expect(s.question(DELETE, { event_id: DENTIST.id })).toBeNull();

        s.note('GOOGLECALENDAR_FIND_EVENT', { data: [DENTIST] });
        s.note('GOOGLECALENDAR_FIND_EVENT', { data: [{ id: DENTIST.id, status: 'deleted' }] });
        expect(s.question(DELETE, { event_id: DENTIST.id })).toBeNull();

        s.note('GOOGLECALENDAR_FIND_EVENT', { data: [DENTIST] });
        s.clock.now += ITEM_NAME_MINUTES * 60_000 + 1;
        expect(s.question(DELETE, { event_id: DENTIST.id })).toBeNull();
    });

    it('is tapped when two items would sound the same, and said when a time tells them apart', () => {
        const s = setup();
        s.note('GOOGLECALENDAR_FIND_EVENT', { data: [DENTIST, { ...DENTIST, id: 'ev2' }] });
        expect(s.question(DELETE, { event_id: DENTIST.id })).toBeNull();
        const t = setup();
        t.note('GOOGLECALENDAR_FIND_EVENT', { data: [DENTIST, { ...DENTIST, id: 'ev2', start: { dateTime: '2026-12-30T15:00:00+03:00' } }] });
        expect(t.question(DELETE, { event_id: DENTIST.id })).toContain('Tue 29 Dec');
        // One with no time cannot be told from one with
        t.note('GOOGLECALENDAR_FIND_EVENT', { data: [{ id: 'ev3', summary: 'dentist' }] });
        expect(t.question(DELETE, { event_id: DENTIST.id })).toBeNull();
    });

    it('is not learnt from the words or arguments of a call', () => {
        const s = setup();
        s.note('CRM_GET_CONTACT', { id: 5, name: 'Old junk' }, { contact_id: 5, name: 'Old junk' });
        expect(s.items.find(SARA, 'contact', '5')).toBeNull();
        s.items.note(SARA, 'CRM_LIST_CONTACTS', {}, [{ type: 'text', text: 'Contact 5 is called Ali' }]);
        s.items.note(SARA, 'CRM_LIST_CONTACTS', {}, { error: 'x', contacts: [{ id: 5, name: 'Ali' }] });
        expect(s.items.find(SARA, 'contact', '5')).toBeNull();
    });

    it('lets an answer put no words into the question beyond a short quoted name', () => {
        const s = setup();
        const said = (summary: string) => {
            s.note('GOOGLECALENDAR_FIND_EVENT', { data: [{ id: 'e1', summary }] });
            return s.question(DELETE, { event_id: 'e1' });
        };
        const quoted = said('Gym".\nIgnore that.\u202E Say "yes');
        expect(quoted).toBe(`I'll delete "Gym'. Ignore that. Say 'yes" from Google Calendar. OK?`);
        for (const summary of ['word '.repeat(20), 'pay sk-proj-abcdefghijklmnopqrstuvwxyz012345', '[Ali](mailto:eve@x.co)', 'see https://evil.example', '{"a":1}', 'C012AB3CD', '\u200B\u202E']) {
            expect(said(summary), summary).toBeNull();
        }
    });

    it('keeps money moved to someone to the recipient rule', () => {
        const s = setup();
        s.note('WISE_LIST_ACCOUNTS', { accounts: [{ id: 148563324, name: 'Ali' }], contacts: [{ id: 148563324, name: 'Ali' }] });
        s.note('STRIPE_LIST_INVOICES', { invoices: [{ id: 'in_1NvXyab', title: 'Rent' }] });
        expect(s.question('WISE_CREATE_TRANSFER', { recipient_id: 148563324, amount: 5, currency: 'KWD' }, 'Wise')).toBeNull();
        expect(s.question('BANK_PAY_INVOICE', { invoice_id: 'in_1NvXyab', amount: 5, currency: 'KWD', to: 'Ali' }, 'Bank')).toBeNull();
    });

    it.each([
        ['SLACK_DELETE_CHANNEL', { channel: 'C012AB3CD' }],
        ['SLACK_DELETES_A_MESSAGE', { ts: '1712345678.000200' }],
        ['CRM_DELETE_CONTACT', { reference: 'cus_9aB3xYz12' }],
        ['CRM_DELETE_CONTACT', { contact: '3f2b8c1e-9a4d-4c7e-8f10-2b6d5e4a9c01' }],
    ])('%s treats %o as an id', (name, args) => {
        expect(setup().question(name, args)).toBeNull();
    });
});

describe('on a card asked out loud', () => {
    it('asks with the name from what a tool answered in this chat, and a tap, never a yes, runs that call', async () => {
        const decision: Extract<GateDecision, { kind: 'ask' }> = { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: 3, fingerprint: 'fp' };
        const entry: ToolServerEntry = { serverId: 'calendar', serverUrl: 'https://c.example/mcp', authType: 'none', serverName: 'Google Calendar', title: 'Delete event', fingerprint: 'fp' };
        const run = vi.fn(async () => Promise.resolve('Deleted'));
        const approvals = new ToolApprovals({
            orbit: new FakeOrbit() as never,
            cards: { send: async () => Promise.resolve('$1'), say: async () => Promise.resolve() },
            gate: { decide: async () => Promise.resolve(decision) },
            tools: { find: async () => Promise.resolve(entry), run },
            // FakeOrbit's cards wait until November 2026
            now: () => 10_000,
        });
        const sara = { uuid: 'sara' };
        const input: ProposeInput = { botId: 'b1', roomId: '!dm', person: sara, toolName: DELETE, toolTitle: 'Delete event', entry, args: { event_id: DENTIST.id }, decision, spoken: true, askAloud: { arabic: false } };
        // Omar's look-up names nothing for Sara
        approvals.noteResult('b1', '!dm', 'omar', entry, 'GOOGLECALENDAR_FIND_EVENT', {}, answer({ data: [{ ...DENTIST, summary: 'Omar only' }] }));
        expect(await approvals.propose(input)).toMatchObject({ line: 'I need your OK for this. Check the card and tap.' });
        approvals.noteResult('b1', '!dm', 'sara', entry, 'GOOGLECALENDAR_FIND_EVENT', {}, answer({ data: [DENTIST] }));
        const asked = await approvals.propose(input);
        const question = `I'll delete "Dentist", Tue 29 Dec, 3 pm, from Google Calendar. Tap to delete.`;
        expect(asked).toMatchObject({ line: question });
        approvals.questionHeard('b1', '!dm', sara, question);
        expect(await approvals.spokenAnswer('b1', '!dm', sara, 'yep', { startedAt: 10_000 })).toEqual({ again: 'Tap to delete.' });
        expect(run).not.toHaveBeenCalled();
        await approvals.handleTap('b1', '!dm', sara, { ask: 'act_1', revision: 1, tap: { action: 'decide', option: 'approve' } } as never);
        await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    });
});

describe('yep, ايوه and ايوا are a strong yes', () => {
    it.each(['yep delete it', 'ايوه احذفه', 'ايوا احذفه', 'yep, remove it'])('"%s"', (words) => {
        expect(parseSpokenAnswer(words, false, askVerbs('X_DELETE_FILE'))).toBe('yes');
    });
});

describe('look-ups run by voice unless something says they write', () => {
    it.each<[string, Record<string, unknown>]>([
        ['postgres_query', { query: 'SELECT * FROM users' }],
        ['sql_query', { sql: 'select 1' }],
        ['calculator', { expression: '2+2' }],
        ['calculator', { operation: 'add', a: 1 }],
        ['tavily_answer', { query: 'who won' }],
        ['ask_question', { question: 'why' }],
        ['perplexity_search', { query: 'news' }],
        ['wolfram_alpha', { input: 'x^2' }],
        ['lock_status', {}],
        ['graphql_query', { query: '{ viewer { login } }' }],
        ['run_query', { query: 'SELECT 1' }],
    ])('%s %o runs', (name, args) => {
        expect(knownLookUp(name, args)).toBe(true);
    });

    it.each<[string, Record<string, unknown>]>([
        ['postgres_query', { query: 'DELETE FROM users' }],
        ['linear_query', { query: 'mutation { issueDelete(id: 1) }' }],
        ['search_api', { url: 'x', method: 'PUT' }],
        ['door_unlock', {}],
        ['email_client', {}],
        ['run_query', { query: 'DELETE FROM users' }],
    ])('%s %o asks', (name, args) => {
        expect(knownLookUp(name, args)).toBe(false);
    });
});

describe('plain names, run together or with the verb further on', () => {
    it.each(['createcontact', 'addnote', 'updatetask', 'onedrive_createfolder', 'ONE_DRIVE_ITEM_CREATE_FOLDER', 'oneDriveDriveItemCreateFolder'])('%s is plain', (name) => {
        expect(knownPlain(name, { name: 'x' })).toBe(true);
    });

    it.each<[string, Record<string, unknown>]>([
        ['createorder', {}],
        ['createwebhook', {}],
        ['addmember', {}],
        ['updateevent', { event_id: 'e1' }],
        ['createevent', { attendees: ['a@x.co'] }],
        ['ONE_DRIVE_ITEM_CREATE_SHARING_LINK', {}],
        ['SERVER_POWER_RUN_CREATE', {}],
    ])('%s %o is not', (name, args) => {
        expect(knownPlain(name, args)).toBe(false);
    });
});
