/**
 * What takes a tap, asked the way production asks it: through the card, with the App's own name as the entry's `serverName` and
 * the tool's title as its `title` (TapOnly.ts, the rule of 27 Dec 2026).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolApprovals } from '../ToolApprovals';
import { FakeOrbit } from './FakeOrbit';
import { ASK_KEY, type AskField } from '../ApprovalCard';
import { alwaysSaidBack, knownLookUp, knownPlain } from '../SaidBack';
import { fileJobArgsOf } from '../ComputerFileCard';
import { computerTapKind, jobWordsTap } from '../TapOnly';
import type { GateDecision } from '../ToolGate';
import type { ToolServerEntry } from '../MCPConnector';

const ROOM = '!dm:matrix.test';
const SARA = { uuid: 'uuid-sara', name: 'Sara', matrixUserId: '@sara:matrix.test', isGuest: false };
const ASK: Extract<GateDecision, { kind: 'ask' }> = { kind: 'ask', heading: 'changesThings', notReviewed: false, policyRevision: 4, fingerprint: 'fp-1' };

/** What a spoken "yes" to this call's question gets: the tap line's kind, or null where the yes itself does it. */
async function spokenYes(app: string, toolName: string, args: Record<string, unknown>, title?: string): Promise<string | null> {
    const entry: ToolServerEntry = { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp-1', serverName: app, ...(title ? { title } : {}) };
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
    const outcome = (await approvals.propose({ botId: 'b1', roomId: ROOM, person: SARA, toolName, ...(title ? { toolTitle: title } : {}), entry, args, decision: ASK, cardOnly: true, spoken: true, askAloud: { arabic: false } })) as { line?: string };
    approvals.questionHeard('b1', ROOM, SARA, outcome.line!);
    clock.now += 1_000;
    const verdict = await approvals.spokenAnswer('b1', ROOM, SARA, 'yes', { startedAt: clock.now });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const card = sent[0].content[ASK_KEY] as AskField & { needsTap?: boolean };
    if (!card.needsTap) return null;
    expect(run).not.toHaveBeenCalled();
    return (verdict as { again: string }).again;
}

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

type Case = [app: string, tool: string, args: Record<string, unknown>, title?: string];

describe('an order to delete inside the inputs takes a tap', () => {
    it.each<Case>([
        ['Airtable', 'update_record', { record: 'r1', delete_record: true }],
        ['Airtable', 'update_record', { record: 'r1', remove_all: 'yes' }],
        ['Google Docs', 'GOOGLEDOCS_UPDATE_EXISTING_DOCUMENT', { document_id: 'd1', editDocs: [{ deleteContentRange: { range: { startIndex: 1, endIndex: 9 } } }] }],
        ['Google Sheets', 'GOOGLESHEETS_BATCH_UPDATE', { spreadsheet_id: 's', requests: [{ deleteSheet: { sheetId: 0 } }] }],
        ['Google Slides', 'GOOGLESLIDES_PRESENTATIONS_BATCH_UPDATE', { presentationId: 'p', requests: '[{"deleteObject":{"objectId":"o1"}}]' }],
        ['Notes', 'manage_note', { note: 'n1', mode: 'delete' }],
        ['Notes', 'manage_note', { note: 'n1', type: 'delete' }],
        ['Notes', 'manage_note', { note: 'n1', event: 'delete' }],
        ['Notes', 'manage_note', { note: 'n1', action_type: 'purge' }],
        ['Gmail', 'GMAIL_ADD_LABEL_TO_EMAIL', { message_id: 'm1', add_label_ids: 'TRASH,UNREAD' }],
        ['Google Drive', 'GOOGLEDRIVE_MOVE_FILE', { file_id: 'f1', to: 'Trash' }],
        ['Files', 'move_file', { path: '/a.txt', destination: '/Trash' }],
    ])('%s %s %j', async (app, tool, args, title) => {
        expect(await spokenYes(app, tool, args, title)).toBe('Tap to delete.');
        // And never unasked
        expect(knownPlain(tool, args)).toBe(false);
        expect(alwaysSaidBack(tool, args)).toBe(true);
    });

    it('is no look-up, whatever heading the tool is filed under', () => {
        expect(knownLookUp('get_record', { record: 'r1', delete_record: true })).toBe(false);
    });
});

describe('an order to buy inside the inputs takes a tap', () => {
    it.each<Case>([
        ['Instacart', 'create_item', { quantity: 2, submit: true }],
        ['Instacart', 'INSTACART_CREATE_ITEM', { item: 'milk', submit: true }],
        ['Shop', 'update_cart', { cart: 'c1', place_order: true }],
        ['Shop', 'update_cart', { cart: 'c1', action_type: 'checkout' }],
    ])('%s %s %j', async (app, tool, args, title) => {
        expect(await spokenYes(app, tool, args, title)).toBe('Tap to pay.');
        expect(knownPlain(tool, args)).toBe(false);
    });

    it('takes a tap for a submit it cannot tell', async () => {
        expect(await spokenYes('Notes', 'create_item', { name: 'x', submit: true })).toBe('Tap to confirm.');
    });
});

describe('words a person writes order nothing', () => {
    it.each<Case>([
        ['Gmail', 'GMAIL_SEND_EMAIL', { recipient_email: 'a@example.com', subject: 'delete', body: '{"delete_record": true, "mode": "purge"}' }],
        ['Slack', 'SLACK_SEND_MESSAGE', { channel: 'general', text: 'please delete the old ones' }],
        ['Google Docs', 'GOOGLEDOCS_CREATE_DOCUMENT', { title: 'Delete', text: 'buy now' }],
        ['Gmail', 'GMAIL_SEND_EMAIL', { recipient_email: 'a@example.com', remove_label_ids: ['TRASH'] }],
        ['Linear', 'LINEAR_UPDATE_ISSUE', { issue_id: 'i1', assignee_id: null }],
    ])('%s %s %j', async (app, tool, args, title) => {
        expect(await spokenYes(app, tool, args, title)).toBeNull();
    });

    it('still runs a plain change unasked, and a look-up filtered by an operation', () => {
        expect(knownPlain('GOOGLEDOCS_UPDATE_DOCUMENT', { requests: [{ deleteParagraphBullets: { range: {} } }], clear_formatting: true })).toBe(true);
        expect(knownPlain('NOTION_UPDATE_PAGE', { page_id: 'p', title: 'Purge', content: 'delete this' })).toBe(true);
        expect(knownLookUp('list_events', { type: 'delete', event_type: 'purge' })).toBe(true);
        expect(knownLookUp('list_files', { trash: true })).toBe(true);
    });
});

describe('the App’s name written again in a tool’s name keeps the spoken yes', () => {
    it.each<Case>([
        ['Slack', 'SLACK_SENDS_A_MESSAGE_TO_A_SLACK_CHANNEL', { channel: 'general', text: 'hi' }, 'Sends a message to a slack channel'],
        ['Slack', 'SLACK_INVITE_USERS_TO_A_SLACK_CHANNEL', { channel: 'general', users: 'U1' }, 'Invite users to a slack channel'],
        ['Reddit', 'REDDIT_CREATE_REDDIT_POST', { subreddit: 'test', title: 'hi', text: 'hello' }, 'Create reddit post'],
        ['Reddit', 'REDDIT_POST_REDDIT_COMMENT', { thing_id: 't3_a', text: 'hi' }, 'Post reddit comment'],
        ['Linear', 'LINEAR_CREATE_LINEAR_COMMENT', { issue_id: 'i1', body: 'hi' }, 'Create linear comment'],
    ])('%s %s', async (app, tool, args, title) => {
        expect(await spokenYes(app, tool, args, title)).toBeNull();
    });
});

describe('what is sent or plain is not left to a tap', () => {
    it.each<Case>([
        ['Todoist', 'TODOIST_UPDATE_TASK', { task_id: '1', assignee_id: '2' }, 'Update task'],
        ['Linear', 'LINEAR_UPDATE_ISSUE', { issue_id: 'i1', assignee_id: 'u1' }, 'Update issue'],
        ['Linear', 'LINEAR_ASSIGN_ISSUE', { issue_id: 'i1', user_id: 'u1' }, 'Assign issue'],
        ['Asana', 'ASANA_UPDATE_A_TASK', { task_gid: '1', assignee: 'me@example.com' }, 'Update a task'],
        ['Slack', 'SLACK_ADD_REACTION_TO_AN_ITEM', { channel: 'C1', name: 'thumbsup', timestamp: '1.2' }, 'Add reaction to an item'],
        ['Slack', 'SLACK_SET_STATUS', { status_text: 'Lunch', status_emoji: ':pizza:' }, 'Set status'],
        ['Slack', 'SLACK_SET_USER_PROFILE', { profile: { status_text: 'Lunch' } }, 'Set user profile'],
        ['Slack', 'SLACK_UPDATES_A_SLACK_MESSAGE', { channel: 'C1', ts: '1.2', text: 'hi' }, 'Updates a slack message'],
        ['WhatsApp', 'WHATSAPP_SEND_CONTACTS', { to_number: '96500000000', contacts: [{ name: 'Ali' }] }, 'Send contacts'],
        ['WhatsApp', 'WHATSAPP_SEND_INTERACTIVE_BUTTONS', { to_number: '96500000000', body_text: 'Lunch?', buttons: [{ type: 'reply', title: 'Yes' }] }, 'Send interactive buttons'],
        ['Telegram', 'TELEGRAM_EDIT_MESSAGE', { chat_id: '1', message_id: 2, text: 'hi' }, 'Edit message'],
        ['Teams', 'MICROSOFT_TEAMS_SEND_MESSAGE', { chat_id: 'c', content: 'hi' }, 'Send message'],
        ['Google Calendar', 'GOOGLECALENDAR_QUICK_ADD', { text: 'Lunch with sara@example.com at 1pm' }, 'Quick add'],
        ['Airtable', 'AIRTABLE_CREATE_RECORD', { baseId: 'b', tableIdOrName: 't', fields: { Name: 'Chair', Price: 25 } }, 'Create record'],
        ['Airtable', 'AIRTABLE_UPDATE_RECORD', { recordId: 'r', fields: { Price: '25 KWD', Total: 50 } }, 'Update record'],
    ])('%s %s %j', async (app, tool, args, title) => {
        expect(await spokenYes(app, tool, args, title)).toBeNull();
    });

    it.each<Case>([
        ['Stripe', 'STRIPE_UPDATE_RECORD', { fields: { amount: 5 } }],
        ['Airtable', 'AIRTABLE_CREATE_ORDER_RECORD', { fields: { Price: 25 } }],
        ['Airtable', 'AIRTABLE_CREATE_RECORD', { amount: 25, fields: { Name: 'x' } }],
        ['Bank', 'BANK_UPDATE_RECORD', { fields: { amount: 5 } }],
    ])('still takes a tap for %s %s %j', async (app, tool, args, title) => {
        expect(await spokenYes(app, tool, args, title)).not.toBeNull();
    });
});

describe('the computer', () => {
    it('reads a file job’s words whatever it says about only reading', async () => {
        const { COMPUTER_FILE_JOB_FINGERPRINT } = await import('../ComputerFileCard');
        const args = { file: 'f1', name: 'bill.pdf', bytes: 100, job: 'Pay the invoice in this file', details: '', writes: false, room: ROOM, archive: false };
        expect(fileJobArgsOf(args)?.writes).toBe(false);
        const approvals = new ToolApprovals({ orbit: new FakeOrbit() as never, cards: { send: async () => '$c', say: async () => undefined }, gate: { decide: async () => ASK } as never, tools: { find: async () => null, run: async () => [] }, followUp: async () => undefined });
        const card = { facts: { action: { toolFingerprint: COMPUTER_FILE_JOB_FINGERPRINT, arguments: args } } };
        expect((approvals as any).tapKindOf(card, {})).toBe('start');
    });

    it.each([
        'clean out my inbox', 'uninstall the app', 'close my X account', 'close my old Netflix account', 'the deletion of my posts', 'erasing the drive', 'wiping the phone',
        'clearing the history', 'نظف الإيميل', 'نظّف الصور', 'تنظيف الملفات',
    ])('reads “%s” as deleting', (words) => {
        expect(jobWordsTap(words)).toBe('delete');
    });

    it.each(['make a reservation', 'settle a bill', 'send 50 KD to Ali', 'send Ali $50 KD'.replace('$', ''), 'send him KD 5', 'reorder the coffee', 'donating to the shelter', 'ارسل ٥٠ دينار لعلي'])(
        'reads “%s” as paying',
        (words) => {
            expect(jobWordsTap(words)).toBe('pay');
        }
    );

    it.each(['send Ali the 3 photos', 'find a clean room', 'close the window', 'عندي بيت نظيف'])('reads nothing into “%s”', (words) => {
        expect(jobWordsTap(words)).toBeNull();
    });

    it('judges a retry by what the job was first told, and takes no yes where that is not known', () => {
        expect(computerTapKind({ kind: 'retry', id: 'j1', title: 'Tidy inbox', details: 'Delete every promotion' })).toBe('start');
        expect(computerTapKind({ kind: 'retry', id: 'j1', title: 'Tidy inbox', details: 'Sort by sender' })).toBeNull();
        expect(computerTapKind({ kind: 'retry', id: 'j1', title: 'Tidy inbox' })).toBe('start');
    });
});
