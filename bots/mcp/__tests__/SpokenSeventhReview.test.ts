/**
 * The cases of the seventh review of the spoken yes: orders at shop, ride and booking Apps, money under other names, "check out",
 * what an unattended step asks about (calendars and cancels), and the other names of the bin. Each is asked the way production
 * asks it: through the card, the gate, or the unattended check.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

import { ToolApprovals } from '../ToolApprovals';
import { FakeOrbit } from './FakeOrbit';
import { ASK_KEY, type AskField } from '../ApprovalCard';
import { knownLookUp, knownPlain, lookUpActs } from '../SaidBack';
import { jobWordsTap, unwatchedTap, type HeldCall } from '../TapOnly';
import { ToolGate, type GateCall, type GateDecision } from '../ToolGate';
import type { PolicyTool, ServerPolicy, ToolSetting } from '../ToolPolicy';
import type { ToolHeading } from '../ToolCatalog';
import type { ToolServerEntry } from '../MCPConnector';

const ROOM = '!dm:matrix.test';
const SARA = { uuid: 'uuid-sara', name: 'Sara', matrixUserId: '@sara:matrix.test', isGuest: false };
const ASK: Extract<GateDecision, { kind: 'ask' }> = { kind: 'ask', heading: 'changesThings', notReviewed: false, policyRevision: 4, fingerprint: 'fp-1' };

/** What a spoken "yes" to this call's question gets: the tap line, or null where the yes itself does it. */
async function spokenYes(app: string, toolName: string, args: Record<string, unknown>): Promise<string | null> {
    const entry: ToolServerEntry = { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp-1', serverName: app };
    const sent: Array<{ content: Record<string, any> }> = [];
    const clock = { now: 10_000 };
    const run = vi.fn(async () => [{ type: 'text', text: 'Done' }]);
    const approvals = new ToolApprovals({
        orbit: new FakeOrbit() as never,
        cards: { send: async (_bot, _room, content) => `$card${sent.push({ content })}`, say: async () => undefined },
        gate: { decide: async () => ASK } as never,
        tools: { find: async () => entry, run },
        followUp: async () => undefined,
        now: () => clock.now,
    });
    const outcome = (await approvals.propose({ botId: 'b1', roomId: ROOM, person: SARA, toolName, entry, args, decision: ASK, cardOnly: true, spoken: true, askAloud: { arabic: false } })) as { line?: string };
    // With no question that can be said, the card is for a tap
    if (!outcome.line) return 'Tap the card.';
    approvals.questionHeard('b1', ROOM, SARA, outcome.line);
    clock.now += 1_000;
    const verdict = await approvals.spokenAnswer('b1', ROOM, SARA, 'yes', { startedAt: clock.now });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const card = sent[0].content[ASK_KEY] as AskField & { needsTap?: boolean };
    if (!card.needsTap) return null;
    expect(run).not.toHaveBeenCalled();
    return (verdict as { again: string }).again;
}

const OPEN: Record<ToolHeading, ToolSetting> = { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' };

/** What the gate says to a spoken call on a tool the owner set to Right away. */
async function atTheGate(serverName: string, toolName: string, args: unknown, heading: ToolHeading = 'makesNew'): Promise<string> {
    const tool: PolicyTool = { name: toolName, fingerprint: 'fp', heading, suggestedHeading: null, confirmed: true, setting: 'rightAway' };
    const served: ServerPolicy = { serverId: 's1', kind: 'tools', state: 'confirmed', policyRevision: 7, settings: OPEN, tools: new Map([[toolName, tool]]) };
    const gate = new ToolGate({ read: async () => served } as never, { check: async () => ({ kind: 'allowed' }) } as never, { canManageBotTools: async () => true });
    const call: GateCall = { botId: 'b1', toolName, serverId: 's1', serverName, fingerprint: 'fp', person: { signedIn: true, identifier: 'sara' }, voice: false, args, spoken: true };
    return (await gate.decide(call)).kind;
}

const step = (app: string, name: string, args: Record<string, unknown> = {}, extra: Partial<HeldCall> = {}): HeldCall => ({ name, args, app, title: '', heading: 'changesThings', destructive: false, ...extra });

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

type Case = [app: string, tool: string, args: Record<string, unknown>];

const RIDE = { pickup: 'Home', destination: 'Airport' };
const TABLE = { restaurant: 'Mais', time: '20:00' };

describe('an order at a shop, a ride or a booking App is never done on a spoken yes', () => {
    const ORDERS: Case[] = [
        ['Uber', 'UBER_CREATE_REQUEST', RIDE],
        ['Uber', 'create_request', RIDE],
        ['My tools', 'UBER_CREATE_REQUEST', RIDE],
        ['OpenTable', 'OPENTABLE_CREATE_EVENT', TABLE],
        ['Amazon', 'AMAZON_CREATE_LIST', { item: 'B00', one_click: true }],
        ['Careem', 'CAREEM_NEW_REQUEST', RIDE],
        ['TaskRabbit', 'TASKRABBIT_CREATE_REQUEST', { task: 'Move a sofa' }],
        ['Ticketmaster', 'TICKETMASTER_ADD_EVENT', { event: 'e1' }],
        ['Talabat', 'TALABAT_ADD_ITEMS', { items: ['burger'] }],
        ['Lyft', 'add_stop', RIDE],
        ['Uber Eats', 'save_cart', { items: ['soup'] }],
        ['City Taxi', 'create_trip', RIDE],
        ['Gulf Airlines', 'update_seat', { seat: '12A' }],
    ];

    it.each(ORDERS)('%s %s %j', async (app, tool, args) => {
        expect(await spokenYes(app, tool, args)).toMatch(/^Tap/);
        expect(knownPlain(tool, args, '', app)).toBe(false);
        expect(unwatchedTap(step(app, tool, args))).toBe(true);
    });

    it.each(ORDERS)('set to Right away, the gate still asks for %s %s', async (app, tool, args) => {
        expect(await atTheGate(app, tool, args)).toBe('ask');
    });

    it('is no look-up when filed as one and named as doing something', async () => {
        expect(await atTheGate('Uber', 'create_request', RIDE, 'looksUp')).toBe('ask');
        expect(await atTheGate('OpenTable', 'OPENTABLE_CREATE_EVENT', TABLE, 'looksUp')).toBe('ask');
        expect(unwatchedTap(step('Uber', 'create_request', RIDE, { heading: 'looksUp' }))).toBe(true);
    });

    it('is no look-up where a list is added to', async () => {
        expect(await atTheGate('Amazon', 'AMAZON_LIST_ADD_ITEM', { item: 'B00' }, 'looksUp')).toBe('ask');
    });

    it('reads new requests without asking', () => {
        expect(knownLookUp('GET_NEW_REQUESTS', {})).toBe(true);
    });

    it.each<Case>([
        ['Uber', 'UBER_GET_PRICE_ESTIMATES', RIDE],
        ['Uber', 'price_estimates', RIDE],
        ['OpenTable', 'OPENTABLE_SEARCH_RESTAURANTS', TABLE],
        ['Amazon', 'AMAZON_LIST_ORDERS', {}],
    ])('leaves a look-up alone: %s %s', async (app, tool, args) => {
        expect(await atTheGate(app, tool, args, 'looksUp')).toBe('run');
        expect(unwatchedTap(step(app, tool, args, { heading: 'looksUp' }))).toBe(false);
    });
});

describe('a request that is made takes a tap anywhere', () => {
    it.each<Case>([
        ['Helpdesk', 'create_request', { subject: 'x' }],
        ['Errands', 'NEW_REQUEST', { what: 'x' }],
        ['Errands', 'send_request', { to: 'Ali' }],
    ])('%s %s', async (app, tool, args) => {
        expect(await spokenYes(app, tool, args)).toMatch(/^Tap/);
        expect(knownPlain(tool, args, '', app)).toBe(false);
    });

    it('keeps the spoken yes for a pull request', async () => {
        expect(await spokenYes('GitHub', 'GITHUB_CREATE_PULL_REQUEST', { title: 'Fix', head: 'a', base: 'main' })).toBeNull();
    });
});

describe('money under another name takes a tap', () => {
    it.each<Case>([
        ['Cash App', 'send_link', { to: 'Ali', value: '50 KWD' }],
        ['Errands', 'send_request', { to: 'Ali', sum: 50, unit: 'KWD' }],
        ['Errands', 'send_message', { to: 'Ali', value: '50 KWD' }],
        ['Errands', 'send_message', { to: 'Ali', value: 'KD 5' }],
        ['Errands', 'send_message', { to: 'Ali', value: '$20' }],
        ['Errands', 'send_message', { to: 'Ali', value: '٥٠ دينار' }],
        ['Errands', 'send_message', { to: 'Ali', value: 50, unit: 'KWD' }],
        ['Errands', 'send_message', { to: 'Ali', value: 50, unit: 'credits' }],
        ['Errands', 'send_message', { to: 'Ali', gift: { size: '50', ccy: 'kwd' } }],
        ['Errands', 'send_message', { to: 'Ali', number: 50, kind: 'KWD' }],
        ['Errands', 'send_message', { to: 'Ali', extra: '{"sum": 50}' }],
        ['Errands', 'send_message', { to: 'Ali', value: '50 Kuwaiti dinars' }],
        ['Errands', 'send_message', { to: 'Ali', kwd: 50 }],
        ['Errands', 'send_message', { to: 'Ali', total_usd: '5' }],
    ])('%s %s %j', async (app, tool, args) => {
        expect(await spokenYes(app, tool, args)).toBe('Tap to pay.');
        expect(knownPlain(tool, args, '', app)).toBe(false);
        expect(unwatchedTap(step(app, tool, args))).toBe(true);
    });

    it.each<Case>([
        ['Slack', 'send_message', { to: 'Ali', text: "I'll pay you 50 KWD tomorrow" }],
        ['Slack', 'send_message', { to: 'Ali', message: '50 KWD' }],
        ['Gmail', 'GMAIL_SEND_EMAIL', { to: 'a@example.com', subject: '20 KWD', body: 'It was 20 KWD.' }],
        ['WhatsApp', 'WHATSAPP_SEND_MESSAGE', { to_number: '96500000000', text: { body: 'The price is $5' } }],
    ])('a price only mentioned in %s %s %j is still sent on a yes', async (app, tool, args) => {
        expect(await spokenYes(app, tool, args)).toBeNull();
    });

    it('through an App the code does not know, such a send is tapped', async () => {
        expect(await spokenYes('Errands', 'send_message', { to: 'Ali', message: '50 KWD' })).toBe('Tap to confirm.');
    });

    it.each<Case>([
        ['Cash App', 'send_link', { to: 'Ali' }],
        ['STC Pay', 'send_message', { to: 'Ali', text: 'hi' }],
        ['Stripe', 'create_item', { name: 'x' }],
        ['Zelle', 'add_contact', { name: 'x' }],
    ])('at a money App anything but a look-up is tapped: %s %s', async (app, tool, args) => {
        expect(await spokenYes(app, tool, args)).toMatch(/^Tap/);
        expect(knownPlain(tool, args, '', app)).toBe(false);
        expect(await atTheGate(app, tool, args)).toBe('ask');
    });

    it('asks at the gate and unattended for money under another name on Right away', async () => {
        const args = { title: 'x', sum: 50, unit: 'KWD' };
        expect(await atTheGate('Errands', 'create_task', args)).toBe('ask');
    });

    it('takes nothing from a price noted down in a record, or a unit that is no money', async () => {
        expect(knownPlain('GOOGLESHEETS_SPREADSHEETS_VALUES_APPEND', { spreadsheet_id: 's', range: 'A1', values: [['Chair', '25 KWD']] }, '', 'Google Sheets')).toBe(true);
        expect(await spokenYes('Airtable', 'AIRTABLE_CREATE_RECORD', { fields: { Cost: '25 KWD' } })).toBeNull();
        expect(unwatchedTap(step('Home', 'set_thermostat', { value: 21, unit: 'celsius' }))).toBe(false);
        // An id that only looks like a currency and a number
        expect(knownPlain('UPDATE_TASK', { task_id: '1b2c-aed4-99', ref: '1b2c-aed4-99', title: 'x' }, '', 'Errands')).toBe(true);
    });
});

describe('checking out and checking in are acts, not look-ups', () => {
    it.each(['CHECK_OUT', 'CHECK_OUT_CART', 'checkOut', 'check_out_basket', 'CHECK_IN', 'CHECK_IN_FLIGHT', 'FIND_AND_CHECK_OUT'])('%s', async (tool) => {
        expect(lookUpActs(tool)).toBe(true);
        expect(knownLookUp(tool, { id: '1' })).toBe(false);
        expect(await spokenYes('Errands', tool, { id: '1' })).toMatch(/^Tap/);
        expect(await atTheGate('Errands', tool, { id: '1' }, 'looksUp')).toBe('ask');
    });

    it('pays at a check out, also given as an operation', async () => {
        expect(await spokenYes('Errands', 'CHECK_OUT_CART', { cart: 'c' })).toBe('Tap to pay.');
        expect(await spokenYes('Errands', 'update_cart', { cart: 'c', action: 'check_out' })).toBe('Tap to pay.');
        expect(unwatchedTap(step('Errands', 'CHECK_OUT', { cart: 'c' }))).toBe(true);
    });

    it('still reads a plain check', () => {
        expect(knownLookUp('CHECK_AVAILABILITY', {})).toBe(true);
        expect(knownLookUp('CHECK_ORDER_STATUS', {})).toBe(true);
    });
});

describe('in an unattended step, paying and deleting for good come before the calendar', () => {
    it.each<[string, HeldCall]>([
        ['a ticket bought', step('City Calendar', 'BUY_EVENT_TICKET', { amount: 20 })],
        ['events purged', step('City Calendar', 'calendar_purge_events', {}, { destructive: true })],
        ['events purged in a known calendar', step('Google Calendar', 'GOOGLECALENDAR_PURGE_EVENTS', {}, { destructive: true })],
        ['an update that pays', step('Google Calendar', 'GOOGLECALENDAR_UPDATE_EVENT', { event_id: 'e', pay_now: true })],
        ['an event with a price', step('Google Calendar', 'GOOGLECALENDAR_CREATE_EVENT', { summary: 'x', price: 5 })],
        ['many events at once', step('Google Calendar', 'GOOGLECALENDAR_DELETE_EVENTS', {}, { destructive: true })],
        ['several ids at once', step('Google Calendar', 'GOOGLECALENDAR_DELETE_EVENT', { event_ids: ['a', 'b'] }, { destructive: true })],
        ['for good', step('Outlook', 'OUTLOOK_PERMANENT_DELETE_EVENT', { event_id: 'e' }, { destructive: true })],
        ['said for good in an input', step('Outlook', 'OUTLOOK_DELETE_EVENT', { event_id: 'e', permanent: true }, { destructive: true })],
        ['another calendar App', step('City Calendar', 'delete_event', { id: 'e' }, { destructive: true })],
    ])('asks for %s', (_what, held) => {
        expect(unwatchedTap(held)).toBe(true);
    });

    it.each<Case>([
        ['Google Calendar', 'GOOGLECALENDAR_DELETE_EVENT', { event_id: 'e' }],
        ['Google Calendar', 'GOOGLECALENDAR_UPDATE_EVENT', { event_id: 'e', summary: 'x' }],
        ['Google Calendar', 'GOOGLECALENDAR_EVENTS_MOVE', { event_id: 'e', destination: 'c2' }],
        ['Google Calendar', 'GOOGLECALENDAR_CREATE_EVENT', { summary: 'Pay rent 300 KWD' }],
        ['Outlook', 'OUTLOOK_DELETE_EVENT', { event_id: 'e' }],
        ['Outlook', 'OUTLOOK_CALENDAR_CREATE_EVENT', { subject: 'x' }],
    ])('follows the App’s setting for one event: %s %s', (app, tool, args) => {
        expect(unwatchedTap(step(app, tool, args, { destructive: tool.includes('DELETE') }))).toBe(false);
    });
});

describe('in an unattended step, any cancel asks unless it can surely be had back', () => {
    it.each<[string, string]>([
        ['Airline', 'CANCEL_TICKET'],
        ['Errands', 'CANCEL_ACCOUNT'],
        ['Errands', 'cancelJob'],
        ['Errands', 'cancel_thing'],
        ['Errands', 'CLOSE_ACCOUNT'],
        ['Errands', 'DEACTIVATE_ACCOUNT'],
        ['Errands', 'VOID_INVOICE'],
        ['Errands', 'END_SUBSCRIPTION'],
        ['Calendly', 'CALENDLY_CANCEL_EVENT'],
        ['City Calendar', 'CANCEL_EVENT'],
        ['Errands', 'CANCEL_BOOKING_AND_REMINDER'],
        ['Errands', 'UNBOOK_ROOM'],
        ['Errands', 'abort_order'],
    ])('%s %s', (app, tool) => {
        expect(unwatchedTap(step(app, tool, { id: '1' }))).toBe(true);
        expect(unwatchedTap(step(app, tool, { id: '1' }, { heading: 'looksUp' }))).toBe(true);
    });

    it('asks for a cancel inside a batch, and for a batch it can’t read', () => {
        const batch = { tools: [{ tool_slug: 'AIRLINE_CANCEL_TICKET', arguments: { id: '1' } }] };
        expect(unwatchedTap(step('Airline', 'COMPOSIO_MULTI_EXECUTE_TOOL', batch))).toBe(true);
        expect(unwatchedTap(step('Airline', 'COMPOSIO_MULTI_EXECUTE_TOOL', { nothing: 'readable' }))).toBe(true);
    });

    it.each<Case>([
        ['Google Calendar', 'GOOGLECALENDAR_CANCEL_EVENT', { event_id: 'e' }],
        ['Slack', 'SLACK_CANCEL_REMINDER', { reminder: 'r' }],
        ['Reminders', 'cancel_reminder', { id: 'r' }],
    ])('leaves %s %s to the App’s setting', (app, tool, args) => {
        expect(unwatchedTap(step(app, tool, args))).toBe(false);
    });
});

describe('the other names of the bin', () => {
    it.each([
        'Recycle Bin', 'recycle_bin', '$Recycle.Bin', 'Recycling Bin', 'Rubbish Bin', 'Wastebasket', 'Trash Can', 'the bin', 'Recently Deleted', 'Deleted Messages',
        '/home/sam/.Trash/', 'C:\\$Recycle.Bin\\a', 'INBOX.Trash', '[Google Mail]/Bin', 'سلة المهملات', 'سلّة المحذوفات', 'المحذوفات', 'العناصر المحذوفة', 'المهملات',
    ])('moving there takes a tap: %s', async (place) => {
        const args = { file_id: 'f1', to: place };
        expect(await spokenYes('Files', 'MOVE_FILE', args)).toBe('Tap to delete.');
        expect(knownPlain('MOVE_FILE', args, '', 'Files')).toBe(false);
        expect(unwatchedTap(step('Files', 'MOVE_FILE', args))).toBe(true);
    });

    it('takes a tap for a tool that recycles', async () => {
        expect(await spokenYes('Files', 'RECYCLE_FILE', { file_id: 'f1' })).toBe('Tap to delete.');
    });

    it('takes a tap for a tool that moves to the bin', async () => {
        expect(await spokenYes('Files', 'MOVE_TO_BIN', { file_id: 'f1' })).toBe('Tap to delete.');
        expect(unwatchedTap(step('Files', 'MOVE_TO_THE_BIN', { file_id: 'f1' }))).toBe(true);
    });

    it.each(['Projects', '/usr/local/bin', 'Binder', 'سلة التسوق'])('moving to %s takes no tap to delete', async (place) => {
        expect(await spokenYes('Google Drive', 'MOVE_FILE', { file_id: 'f1', to: place })).toBeNull();
        // Through an App the code does not know it is tapped, though not as a delete
        expect(await spokenYes('Files', 'MOVE_FILE', { file_id: 'f1', to: place })).toBe('Tap to confirm.');
    });

    it.each(['move them to the recycle bin', 'put it in the bin', 'حطه في سلة المهملات'])('reads “%s” as deleting', (words) => {
        expect(jobWordsTap(words)).toBe('delete');
    });
});
