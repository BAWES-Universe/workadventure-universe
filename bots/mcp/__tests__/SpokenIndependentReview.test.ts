/**
 * The cases of the independent review of the spoken yes (24 Dec 2026): "me" names nobody, a repeating event and a folder are
 * said as what they are, more of what can really be undone runs straight from speech, a public post is asked with its words,
 * and what is public or risky by another name is asked about.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

import { actionName } from '../AppBatch';
import { cardWords } from '../ApprovalCard';
import { KnownItems, type ItemScope } from '../KnownItems';
import { alwaysSaidBack, knownLookUp, knownPlain } from '../SaidBack';
import { composeQuestion } from '../SpokenAsk';
import { ToolGate, type GateCall } from '../ToolGate';
import type { PolicyTool, ServerPolicy, ToolSetting } from '../ToolPolicy';
import type { ToolHeading } from '../ToolCatalog';

// The dates below are written for the last days of 2026. A spoken line names the year of a date in another year, so the
// clock stays there.
beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-28T09:00:00+03:00'));
});
afterAll(() => vi.useRealTimers());

const SARA: ItemScope = { botId: 'b1', roomId: '!dm', person: 'sara@x.co', serverId: 'app', connectionId: 'c1' };
const answer = (data: unknown) => [{ type: 'text', text: JSON.stringify(data) }];

function setup() {
    const items = new KnownItems(() => Date.UTC(2026, 11, 24));
    const note = (tool: string, data: unknown, args: unknown = {}) => items.note(SARA, tool, args, answer({ successful: true, data }));
    const question = (name: string, args: Record<string, unknown>, app = 'App', arabic = false) => {
        const words = cardWords(name, actionName(name, app), args, undefined, app);
        return composeQuestion({ toolName: name, title: words.title, lines: words.lines, actsAs: app, notReviewed: false, args, known: (kind, id) => items.find(SARA, kind, id) }, arabic);
    };
    return { items, note, question };
}

describe('the person themselves is nobody it goes to', () => {
    const MAIL = { messages: [{ messageId: '18c9fa', threadId: '18c9fb', subject: 'Lunch', sender: 'Sara <sara.ali@x.co>', labelIds: ['INBOX'] }] };

    it('still says where a reply goes', () => {
        const s = setup();
        s.note('GMAIL_FETCH_EMAILS', MAIL);
        expect(s.question('GMAIL_REPLY_TO_THREAD', { thread_id: '18c9fb', message_body: 'See you', user_id: 'me' }, 'Gmail')).toContain('from "Sara" (sara.ali@x.co)');
    });

    it.each([
        { user_id: 'me' },
        { user_id: 'sara@x.co' },
        { from_email: 'sara@x.co' },
        { sender: 'sara@x.co' },
        { to: 'me' },
        { to: ['me', 'self'] },
        { channel: 'default' },
        { chat: 'primary' },
    ])('a send with only %o is tapped', (args) => {
        expect(setup().question('GMAIL_SEND_EMAIL', { subject: 'Lunch', body: 'See you', ...args }, 'Gmail')).toBeNull();
    });

    it('sends a draft that names nobody by a tap', () => {
        const s = setup();
        s.note('GMAIL_LIST_DRAFTS', { drafts: [{ id: 'r-9001', subject: 'Lunch' }] });
        expect(s.question('GMAIL_DELETE_DRAFT', { draft_id: 'r-9001', user_id: 'me' }, 'Gmail')).toContain('I\'ll delete "Lunch" from Gmail.');
        expect(s.question('GMAIL_SEND_DRAFT', { draft_id: 'r-9001', user_id: 'me' }, 'Gmail')).toBeNull();
    });

    it('still says a send that names somebody, and takes their own mailbox for nobody who is paid', () => {
        expect(setup().question('GMAIL_SEND_EMAIL', { recipient_email: 'ali@x.co', subject: 'Lunch', user_id: 'me' }, 'Gmail')).toContain('ali@x.co');
        expect(setup().question('BANK_CREATE_TRANSFER', { amount: 5, currency: 'KWD', user_id: 'sara@x.co' }, 'Bank')).toBeNull();
    });
});

describe('a repeating event is said as all of it', () => {
    const START = { dateTime: '2026-12-29T15:00:00+03:00' };

    it.each([
        ['GOOGLECALENDAR_FIND_EVENT', { id: 'ev1abc234', summary: 'Standup', start: START, recurrence: ['RRULE:FREQ=WEEKLY'] }],
        ['OUTLOOK_LIST_EVENTS', { id: 'ev1abc234', subject: 'Standup', start: START, type: 'seriesMaster' }],
    ])('%s, then delete or change it', (look, event) => {
        const s = setup();
        s.note(look, { events: [event] });
        for (const act of ['GOOGLECALENDAR_DELETE_EVENT', 'GOOGLECALENDAR_PATCH_EVENT']) {
            expect(s.question(act, { event_id: 'ev1abc234' })).toContain('"Standup", the whole repeating event, first on Tue 29 Dec, 3 pm');
        }
        expect(s.question('GOOGLECALENDAR_DELETE_EVENT', { event_id: 'ev1abc234' }, 'App', true)).toContain('الموعد المتكرر كله');
        // A later answer that says less does not make it a single one
        s.note(look, { events: [{ id: 'ev1abc234', summary: 'Standup', start: START }] });
        expect(s.question('GOOGLECALENDAR_DELETE_EVENT', { event_id: 'ev1abc234' })).toContain('the whole repeating event');
    });

    it('says one time of it as a single event', () => {
        const s = setup();
        s.note('GOOGLECALENDAR_FIND_EVENT', { events: [{ id: 'ev1abc234_20261229', summary: 'Standup', start: START, recurringEventId: 'ev1abc234', recurrence: [] }] });
        expect(s.question('GOOGLECALENDAR_DELETE_EVENT', { event_id: 'ev1abc234_20261229' })).not.toContain('repeating');
    });
});

describe('a Drive folder is said as a folder', () => {
    const FOLDER = { id: '1AbCd9', name: 'Taxes', mimeType: 'application/vnd.google-apps.folder' };

    it('says everything in it goes with it', () => {
        const s = setup();
        s.note('GOOGLEDRIVE_FIND_FILE', { files: [FOLDER] });
        expect(s.question('GOOGLEDRIVE_DELETE_FILE', { file_id: '1AbCd9' }, 'Drive')).toContain('The folder is "Taxes", and everything in it.');
        expect(s.question('GOOGLEDRIVE_DELETE_FILE', { file_id: '1AbCd9' }, 'Drive', true)).toContain('المجلد هو "Taxes"، وكل ما فيه.');
    });

    it('says a file as before', () => {
        const s = setup();
        s.note('GOOGLEDRIVE_FIND_FILE', { files: [{ id: '1AbCd9', name: 'Taxes', mimeType: 'application/pdf' }] });
        expect(s.question('GOOGLEDRIVE_DELETE_FILE', { file_id: '1AbCd9' }, 'Drive')).toContain('The file is "Taxes".');
    });
});

const OPEN: Record<ToolHeading, ToolSetting> = { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' };

function gate(name: string, tool: Partial<PolicyTool> = {}, settings = OPEN) {
    const served: ServerPolicy = {
        serverId: 's1',
        kind: 'appActions',
        state: 'confirmed',
        policyRevision: 7,
        settings,
        tools: new Map([[name, { name, fingerprint: 'fp', heading: 'makesNew', suggestedHeading: null, confirmed: true, setting: null, ...tool }]]),
    };
    return new ToolGate({ read: async () => served } as never, { check: async () => ({ kind: 'allowed' }) } as never, { canManageBotTools: async () => true });
}
const call = (toolName: string, args: unknown): GateCall => ({ botId: 'b1', toolName, serverId: 's1', fingerprint: 'fp', person: { signedIn: true, identifier: 'sara' }, voice: false, args, spoken: true });

describe('more of what can really be undone runs with nothing chosen', () => {
    const UNDOABLE: Array<[string, Record<string, unknown>]> = [
        ['NOTION_CREATE_NOTION_PAGE', { parent_id: 'p1', title: 'Trip' }],
        ['NOTION_CREATE_PAGE', { title: 'Trip', content: 'Pack' }],
        ['GOOGLESHEETS_SPREADSHEETS_VALUES_APPEND', { spreadsheetId: 's1', range: 'Sheet1', values: [['milk', 2]], valueInputOption: 'USER_ENTERED' }],
        ['SPOTIFY_ADD_ITEMS_TO_PLAYLIST', { playlist_id: 'p1', uris: ['spotify:track:1'] }],
        ['SPOTIFY_ADD_TRACKS_TO_PLAYLIST', { playlist_id: 'p1', uris: ['spotify:track:1'] }],
        ['LINEAR_CREATE_LINEAR_ISSUE', { team_id: 't1', title: 'Fix the door sign', assignee_id: '' }],
        ['OUTLOOK_CALENDAR_CREATE_EVENT', { subject: 'Gym', start_datetime: '2026-12-25T10:00:00', end_datetime: '2026-12-25T11:00:00', time_zone: 'Asia/Kuwait', attendees_info: [], user_id: 'me' }],
        ['OUTLOOK_CREATE_EVENT', { subject: 'Gym', start_datetime: '2026-12-25T10:00:00' }],
        ['SPOTIFY_PAUSE_PLAYBACK', {}],
        ['SPOTIFY_START_RESUME_PLAYBACK', { context_uri: 'spotify:album:1' }],
        ['GOOGLEKEEP_CREATE_NOTE', { title: 'Idea', body: 'A garden' }],
        ['EVERNOTE_CREATE_NOTE', { title: 'Idea', content: 'A garden' }],
    ];

    it.each(UNDOABLE)('%s runs, and Off and Asks first still win', async (name, args) => {
        expect(await gate(name).decide(call(name, args))).toMatchObject({ kind: 'run' });
        expect(await gate(name, { setting: 'asksFirst' }).decide(call(name, args))).toMatchObject({ kind: 'ask' });
        expect(await gate(name, { setting: 'off' }).decide(call(name, args))).toMatchObject({ kind: 'refuse' });
        expect(await gate(name, {}, { ...OPEN, makesNew: 'asksFirst' }).decide(call(name, args))).toMatchObject({ kind: 'ask' });
    });

    it.each([
        ['LINEAR_CREATE_LINEAR_ISSUE', { title: 'x', team_id: 't1', assignee_id: 'u1' }],
        ['LINEAR_CREATE_LINEAR_ISSUE', { title: 'x', team_id: 't1', subscriber_ids: ['u1'] }],
        ['OUTLOOK_CALENDAR_CREATE_EVENT', { subject: 'Gym', attendees_info: [{ email: 'ali@x.co' }] }],
        ['OUTLOOK_CALENDAR_CREATE_EVENT', { subject: 'Gym', user_id: 'boss@x.co' }],
        ['OUTLOOK_CALENDAR_CREATE_EVENT', { subject: 'Gym', calendar_id: 'team' }],
        ['NOTION_CREATE_NOTION_PAGE', { title: 'x', publish: true }],
    ])('%s %o is asked about', async (name, args) => {
        expect(await gate(name).decide(call(name, args))).toMatchObject({ kind: 'ask' });
    });
});

describe('a public post can take a spoken yes', () => {
    const s = setup();

    it('names the App and the whole text', () => {
        expect(s.question('TWITTER_CREATION_OF_A_POST', { text: 'We open on Sunday' }, 'X')).toBe("I'll post “We open on Sunday” on X. OK?");
        const long = 'We open on Sunday. '.repeat(14).trim();
        expect(s.question('TWITTER_CREATION_OF_A_POST', { text: long }, 'X')).toContain(long.slice(0, -1));
        const linkedin = s.question('LINKEDIN_CREATE_LINKED_IN_POST', { author: 'urn:li:person:Ab12', commentary: 'We are hiring', visibility: 'PUBLIC' }, 'LinkedIn');
        expect(linkedin).toContain('on LinkedIn.');
        expect(linkedin).toContain('“We are hiring”');
        expect(linkedin).not.toContain('urn:');
    });

    it.each([
        ['a text too long for one question', 'TWITTER_CREATION_OF_A_POST', { text: 'word '.repeat(90) }],
        ['a link in it', 'TWITTER_CREATION_OF_A_POST', { text: 'See https://x.co' }],
        ['no text', 'TWITTER_CREATION_OF_A_POST', { media_url: 'a.png' }],
        ['a company page', 'LINKEDIN_CREATE_LINKED_IN_POST', { author: 'urn:li:organization:123', commentary: 'Hello' }],
        ['a direct message', 'TWITTER_SEND_DM_TO_PARTICIPANT', { text: 'Hello' }],
        ['a message on another App', 'SLACK_POST_MESSAGE', { text: 'Hello' }],
    ])('is tapped with %s', (_what, name, args) => {
        expect(s.question(name, args, 'X')).toBeNull();
    });
});

describe('marking mail read in Outlook is plain', () => {
    it.each([
        ['OUTLOOK_UPDATE_EMAIL', { message_id: 'AAMk1', is_read: true, user_id: 'me' }],
        ['OUTLOOK_UPDATE_MESSAGE', { message_id: 'AAMk1', isRead: true }],
        ['OUTLOOK_BATCH_UPDATE_MESSAGES', { updates: [{ message_id: 'AAMk1', patch: { isRead: true } }] }],
    ])('%s %o', (name, args) => {
        expect(knownPlain(name, args)).toBe(true);
        expect(alwaysSaidBack(name, args)).toBe(false);
    });

    it.each([
        ['OUTLOOK_UPDATE_EMAIL', { message_id: 'AAMk1', is_read: true, to_recipients: ['ali@x.co'] }],
        ['OUTLOOK_UPDATE_EMAIL', { message_id: 'AAMk1', subject: 'x' }],
        ['OUTLOOK_UPDATE_EMAIL', { message_id: 'AAMk1' }],
        ['OUTLOOK_BATCH_UPDATE_MESSAGES', { updates: [{ message_id: 'AAMk1', patch: { isRead: true, subject: 'x' } }] }],
    ])('%s %o is not', (name, args) => {
        expect(knownPlain(name, args)).toBe(false);
    });
});

describe('what is public or risky by another name is asked about', () => {
    it.each(['MEETUP_CREATE_EVENT', 'EVENTBRITE_CREATE_EVENT', 'LUMA_CREATE_EVENT', 'LUMA_UPDATE_EVENT'])('%s is never plain', (name) => {
        expect(knownPlain(name, { title: 'Party' })).toBe(false);
    });

    it.each(['sell_shares', 'BROKER_SELL_STOCK', 'remit_funds_home', 'BANK_REMIT', 'request_money', 'PAYPAL_REQUEST_MONEY', 'restart_server', 'reboot_device', 'shutdown_host', 'stop_service', 'suspend_account', 'sell_and_get_receipt'])('%s filed as a look-up asks', (name) => {
        expect(knownLookUp(name, {})).toBe(false);
    });

    it.each(['get_sell_price', 'list_sell_orders', 'server_restart_history', 'GET_BEST_SELLERS', 'current_weather', 'money_rates'])('%s still runs', (name) => {
        expect(knownLookUp(name, {})).toBe(true);
    });
});
