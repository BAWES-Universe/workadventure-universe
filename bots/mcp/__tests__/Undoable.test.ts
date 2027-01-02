/**
 * What a spoken request may do without being asked (the voice rules of 24 Dec 2026): Off and Asks first hold; the owner's own
 * Right away runs what makes or changes; with nothing chosen only what has a real way back runs; what deletes, sends or spends,
 * and what nobody sorted or reviewed, is always asked about.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

import { ToolGate, type GateCall } from '../ToolGate';
import type { PolicyTool, ServerPolicy, ToolSetting } from '../ToolPolicy';
import type { ToolHeading } from '../ToolCatalog';
import { alwaysSaidBack, spendsMoney } from '../SaidBack';
import { hasWayBack, ownerChoseRightAway, runsFromSpeech } from '../Undoable';
import { waitsForTyping } from '../../ai/SpokenTurn';

const OPEN: Record<ToolHeading, ToolSetting> = { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' };
const BATCH = 'COMPOSIO_MULTI_EXECUTE_TOOL';

function gate(kind: 'tools' | 'appActions', tools: Array<[string, Partial<PolicyTool>]>, settings = OPEN) {
    const served: ServerPolicy = {
        serverId: 's1',
        kind,
        state: 'confirmed',
        policyRevision: 7,
        settings,
        tools: new Map(tools.map(([name, tool]) => [name, { name, fingerprint: 'fp', heading: 'makesNew', suggestedHeading: null, confirmed: true, setting: null, ...tool }])),
    };
    return new ToolGate({ read: async () => served } as never, { check: async () => ({ kind: 'allowed' }) } as never, { canManageBotTools: async () => true });
}

const call = (toolName: string, args: unknown, spoken = true): GateCall => ({ botId: 'b1', toolName, serverId: 's1', fingerprint: 'fp', person: { signedIn: true, identifier: 'sara' }, voice: false, args, ...(spoken ? { spoken: true } : {}) });
const batch = (...tools: Array<[string, Record<string, unknown>]>) => ({ tools: tools.map(([tool_slug, inner]) => ({ tool_slug, arguments: inner })) });

const APP: Array<[string, Partial<PolicyTool>]> = [
    ['GMAIL_CREATE_EMAIL_DRAFT', {}],
    ['GOOGLECALENDAR_CREATE_EVENT', {}],
    ['TODOIST_CREATE_TASK', {}],
    ['GMAIL_SEND_EMAIL', { heading: 'deletesOrSends' }],
    ['SHOP_CREATE_ORDER', {}],
    ['GMAIL_FETCH_EMAILS', { heading: 'looksUp' }],
];

describe('the listed actions with a way back', () => {
    it('holds only the listed actions, and only with inputs that reach nobody else', () => {
        expect(hasWayBack('GMAIL_CREATE_EMAIL_DRAFT', { recipient_email: 'a@x.com', subject: 's', body: 'b' })).toBe(true);
        expect(hasWayBack('googlecalendar_create_event', { summary: 'Gym', start_datetime: '2026-12-25T10:00:00', attendees: [], calendar_id: 'primary' })).toBe(true);
        expect(hasWayBack('GOOGLECALENDAR_CREATE_EVENT', { summary: 'Gym', attendees: ['ali@x.com'] })).toBe(false);
        expect(hasWayBack('GOOGLECALENDAR_CREATE_EVENT', { summary: 'Gym', guests: 'ali@x.com' })).toBe(false);
        expect(hasWayBack('GOOGLECALENDAR_CREATE_EVENT', { summary: 'Gym', calendar_id: 'team@x.com' })).toBe(false);
        expect(hasWayBack('TODOIST_CREATE_TASK', { content: 'milk', assignee_id: '9' })).toBe(false);
        for (const slug of ['GMAIL_SEND_EMAIL', 'GMAIL_SEND_DRAFT', 'SHOP_CREATE_ORDER', 'GOOGLEDRIVE_DELETE_FILE', 'constructor', '__proto__']) expect(hasWayBack(slug, {})).toBe(false);
        expect(hasWayBack('TODOIST_CREATE_TASK', undefined)).toBe(false);
        expect(hasWayBack('TODOIST_CREATE_TASK', 'milk')).toBe(false);
    });

    it('never counts what nobody reviewed', () => {
        expect(runsFromSpeech({ heading: 'looksUp', notReviewed: true })).toBe(false);
        expect(runsFromSpeech({ heading: 'makesNew', notReviewed: true, fromSpeech: true })).toBe(false);
        expect(runsFromSpeech({ heading: 'makesNew' })).toBe(false);
        expect(runsFromSpeech({})).toBe(false);
    });
});

describe('asked for aloud, with nothing chosen by the owner', () => {
    it('just runs a listed action, alone or in a batch of such actions', async () => {
        const g = gate('appActions', APP);
        expect(await g.decide(call('TODOIST_CREATE_TASK', { content: 'milk' }))).toMatchObject({ kind: 'run' });
        const split = await g.split(call(BATCH, batch(['TODOIST_CREATE_TASK', { content: 'milk' }], ['GMAIL_FETCH_EMAILS', {}])));
        expect(split.kind === 'parts' && split.parts.map((part) => part.decision.kind)).toEqual(['run', 'run']);
        expect(await g.decide(call(BATCH, batch(['TODOIST_CREATE_TASK', { content: 'milk' }], ['GMAIL_FETCH_EMAILS', {}])))).toMatchObject({ kind: 'run' });
    });

    it('asks for everything else, also inside a batch beside a listed one', async () => {
        const g = gate('appActions', APP);
        for (const [slug, args] of [
            ['GMAIL_SEND_EMAIL', {}],
            ['SHOP_CREATE_ORDER', {}],
            ['UNKNOWN_DO_THING', {}],
            ['GOOGLECALENDAR_CREATE_EVENT', { summary: 'x', attendees: ['a@x.com'] }],
        ] as const) {
            expect(await g.decide(call(slug, args))).toMatchObject({ kind: 'ask' });
            const mixed = call(BATCH, batch(['TODOIST_CREATE_TASK', { content: 'milk' }], [slug, args]));
            expect(await g.decide(mixed)).toMatchObject({ kind: 'ask' });
            expect(runsFromSpeech((await g.decide(mixed)) as never)).toBe(false);
            const split = await g.split(mixed);
            expect(split.kind === 'parts' && split.parts.map((part) => part.decision.kind)).toEqual(['run', 'ask']);
        }
    });

    it('keeps the owner’s Asks first and Off', async () => {
        const asks = gate('appActions', APP, { ...OPEN, makesNew: 'asksFirst' });
        const asked = await asks.decide(call('TODOIST_CREATE_TASK', { content: 'milk' }));
        expect(asked).toMatchObject({ kind: 'ask', fromSpeech: true });
        const off = gate('appActions', APP, { ...OPEN, makesNew: 'off' });
        expect(await off.decide(call('TODOIST_CREATE_TASK', { content: 'milk' }))).toMatchObject({ kind: 'refuse', why: 'off' });
    });

    it('does not trust the list for a server of the person’s own, whatever its tool is named', async () => {
        const g = gate('tools', [['TODOIST_CREATE_TASK', { heading: 'makesNew' }]]);
        expect(await g.decide(call('TODOIST_CREATE_TASK', { content: 'milk' }))).toMatchObject({ kind: 'ask' });
        expect(await g.decide(call('TODOIST_CREATE_TASK', { content: 'milk' }, false))).toMatchObject({ kind: 'run' });
    });

    it('does not count a listed action the App sorted as deleting or sending', async () => {
        const g = gate('appActions', [['TODOIST_CREATE_TASK', { heading: 'deletesOrSends' }]]);
        expect(await g.decide(call('TODOIST_CREATE_TASK', { content: 'milk' }))).toMatchObject({ kind: 'ask' });
    });
});

/** Orbit's headings as a grant starts: looks and makes Right away, changes and deletes or sends Asks first. */
const STARTS: Record<ToolHeading, ToolSetting> = { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'asksFirst', deletesOrSends: 'asksFirst' };
const chose = (heading: ToolHeading, setting: ToolSetting = 'rightAway'): Partial<PolicyTool> => ({ heading, setting });

/** The App's actions with the owner's own Right away on every one. */
const ALL_CHOSEN: Array<[string, Partial<PolicyTool>]> = [
    ['CRM_CREATE_CONTACT', chose('makesNew')],
    ['CRM_UPDATE_CONTACT', chose('changesThings')],
    ['GMAIL_SEND_EMAIL', chose('deletesOrSends')],
    ['CRM_DELETE_CONTACT', chose('deletesOrSends')],
    // Sorted as makes or changes, yet they spend: a shop's order, an invoice, a booking
    ['SHOP_CREATE_ORDER', chose('makesNew')],
    ['STRIPE_CREATE_INVOICE', chose('changesThings')],
    ['STRIPE_CREATE_CHARGE', chose('changesThings')],
    ['HOTEL_CREATE_BOOKING', chose('makesNew')],
    ['BANK_CREATE_TRANSFER', chose('changesThings')],
    ['ADS_UPDATE_CAMPAIGN', chose('changesThings')],
];
const SPENDS_OR_SENDS = ALL_CHOSEN.slice(2).map(([name]) => name);

describe('Off and Asks first always win', () => {
    it('holds over the heading’s Right away and over the listed actions', async () => {
        for (const [setting, verdict] of [['off', 'refuse'], ['asksFirst', 'ask']] as const) {
            const own = gate('appActions', [['TODOIST_CREATE_TASK', { setting }], ['CRM_UPDATE_CONTACT', chose('changesThings', setting)]]);
            expect(await own.decide(call('TODOIST_CREATE_TASK', { content: 'milk' }))).toMatchObject({ kind: verdict });
            expect(await own.decide(call('CRM_UPDATE_CONTACT', {}))).toMatchObject({ kind: verdict });
            const heading = gate('appActions', APP, { ...OPEN, makesNew: setting });
            expect(await heading.decide(call('TODOIST_CREATE_TASK', { content: 'milk' }))).toMatchObject({ kind: verdict });
        }
        // Asks first on one that spends: no allow-more may answer for the person
        const spends = await gate('appActions', [['SHOP_CREATE_ORDER', chose('makesNew', 'asksFirst')]]).decide(call('SHOP_CREATE_ORDER', {}));
        expect(runsFromSpeech(spends as never)).toBe(false);
    });
});

describe('the owner’s own Right away on what makes or changes', () => {
    it('runs a spoken ask: an action’s own choice, on either heading', async () => {
        const g = gate('appActions', ALL_CHOSEN, STARTS);
        for (const name of ['CRM_CREATE_CONTACT', 'CRM_UPDATE_CONTACT']) {
            const decision = await g.decide(call(name, {}));
            expect(decision, name).toMatchObject({ kind: 'run' });
            expect(runsFromSpeech(decision as never)).toBe(true);
        }
        const both = call(BATCH, batch(['CRM_CREATE_CONTACT', {}], ['CRM_UPDATE_CONTACT', {}]));
        expect(await g.decide(both)).toMatchObject({ kind: 'run', fromSpeech: true });
        const split = await g.split(both);
        expect(split.kind === 'parts' && split.parts.map((part) => part.decision.kind)).toEqual(['run', 'run']);
    });

    it('runs a spoken ask: “Changes things” put on Right away, on an App and on a server of their own', async () => {
        const app = gate('appActions', [['CRM_UPDATE_CONTACT', { heading: 'changesThings' }]], OPEN);
        expect(await app.decide(call('CRM_UPDATE_CONTACT', {}))).toMatchObject({ kind: 'run' });
        const own = gate('tools', [['update_contact', { heading: 'changesThings' }]], OPEN);
        expect(await own.decide(call('update_contact', {}))).toMatchObject({ kind: 'run', fromSpeech: true });
    });

    it('cannot tell a chosen Right away from the starting one on “Makes new things”, or on GitHub: the stricter reading asks', async () => {
        expect(await gate('appActions', [['CRM_CREATE_CONTACT', {}]]).decide(call('CRM_CREATE_CONTACT', {}))).toMatchObject({ kind: 'ask' });
        expect(await gate('tools', [['create_contact', {}]]).decide(call('create_contact', {}))).toMatchObject({ kind: 'ask' });
        const github = gate('appActions', [['github_add_labels_to_an_issue', { heading: 'changesThings' }]]);
        expect(await github.decide(call('github_add_labels_to_an_issue', {}))).toMatchObject({ kind: 'ask' });
        const theirs = gate('appActions', [['github_add_labels_to_an_issue', chose('changesThings')]]);
        expect(await theirs.decide(call('github_add_labels_to_an_issue', {}))).toMatchObject({ kind: 'run' });
        expect(ownerChoseRightAway(null, 'rightAway', 'makesNew', 'CRM_CREATE_CONTACT')).toBe(false);
        expect(ownerChoseRightAway(null, 'rightAway', 'changesThings', 'CRM_UPDATE_CONTACT')).toBe(true);
        expect(ownerChoseRightAway('asksFirst', 'rightAway', 'changesThings', 'CRM_UPDATE_CONTACT')).toBe(false);
        expect(ownerChoseRightAway('rightAway', 'rightAway', 'deletesOrSends', 'GMAIL_SEND_EMAIL')).toBe(false);
    });
});

describe('what deletes, sends or spends', () => {
    it('is asked about also where the owner set Right away, alone or inside a batch, and no allow-more covers it', async () => {
        const g = gate('appActions', ALL_CHOSEN);
        for (const name of SPENDS_OR_SENDS) {
            const alone = await g.decide(call(name, {}));
            expect(alone, name).toMatchObject({ kind: 'ask' });
            expect(runsFromSpeech(alone as never), name).toBe(false);
            const mixed = call(BATCH, batch(['CRM_UPDATE_CONTACT', {}], [name, {}]));
            const whole = await g.decide(mixed);
            expect(whole, name).toMatchObject({ kind: 'ask' });
            expect(runsFromSpeech(whole as never), name).toBe(false);
            const split = await g.split(mixed);
            expect(split.kind === 'parts' && split.parts.map((part) => part.decision.kind), name).toEqual(['run', 'ask']);
        }
        const own = gate('tools', [['createOrder', { heading: 'changesThings' }], ['send_note', { heading: 'deletesOrSends' }]]);
        expect(await own.decide(call('createOrder', {}))).toMatchObject({ kind: 'ask' });
        expect(await own.decide(call('send_note', {}))).toMatchObject({ kind: 'ask' });
        for (const name of ['GMAIL_CREATE_EMAIL_DRAFT', 'TODOIST_CREATE_TASK', 'GOOGLECALENDAR_CREATE_EVENT', 'CRM_UPDATE_CONTACT']) expect(spendsMoney(name), name).toBe(false);
    });
});

describe('not sorted or not reviewed', () => {
    it('asks, whatever the settings say', async () => {
        // No row on the App, or a row nobody sorted: judged as deletes or sends
        const app = gate('appActions', [['CRM_ARCHIVE', { heading: null, setting: 'rightAway' }]]);
        for (const name of ['CRM_ARCHIVE', 'CRM_NOT_IN_THE_LIST']) expect(await app.decide(call(name, {}))).toMatchObject({ kind: 'ask', heading: 'deletesOrSends' });
        // A tool of their own nobody confirmed, tried by a manager: asked every time. A server never checked is not used at all
        const own = gate('tools', [['update_contact', { heading: 'changesThings', confirmed: false }]]);
        const tried = await own.decide(call('update_contact', {}));
        expect(tried).toMatchObject({ kind: 'ask', notReviewed: true });
        expect(runsFromSpeech(tried as never)).toBe(false);
    });
});

describe('typed', () => {
    it('runs whatever is set to Right away, as before: none of this applies', async () => {
        const g = gate('appActions', ALL_CHOSEN);
        for (const [name] of ALL_CHOSEN) expect(await g.decide(call(name, {}, false)), name).toMatchObject({ kind: 'run' });
    });
});

describe('the Brick’s own tools, asked for aloud', () => {
    it('run only those that read, show or make what can be taken back', () => {
        for (const name of ['get_people_on_map', 'navigate_to', 'read_web_page', 'make_artifact', 'read_artifact', 'send_image', 'find_files', 'set_reminder', 'my_tasks', 'make_brick', 'ask_person', 'universe_show_cards', 'what_i_remember', 'use_computer', 'send_to_universe_team', 'set_briefing', 'set_watch', 'set_goal', 'offer_computer_for_file']) {
            expect(waitsForTyping(name, {}), name).toBe(false);
        }
        for (const name of ['forget_memory', 'take_payments_on_page', 'instant_app_x', 'a_tool_added_later']) {
            expect(waitsForTyping(name, {}), name).toBe(true);
        }
        expect(waitsForTyping('change_task', { action: 'cancel' })).toBe(true);
        expect(waitsForTyping('change_task', { action: 'pause' })).toBe(false);
    });
});

/**
 * Sending, posting and spending are said back and need a yes also where the provider files them under "makes new things" or
 * "changes things" and the owner set Right away. Each case is [name, inputs].
 */
type Case = [string, Record<string, unknown>];

const GUESTS: Case[] = [
    ['GOOGLECALENDAR_CREATE_EVENT', { summary: 'x', attendees: ['a@x.com'] }],
    ['GOOGLECALENDAR_CREATE_EVENT', { summary: 'x', guests: 'a@x.com' }],
    ['OUTLOOK_CREATE_EVENT', { subject: 'x', attendees_info: [{ email: 'a@x.com' }] }],
    ['calendar_create_event', { resource: '{"attendees":[{"email":"a@x.com"}]}' }],
    ['GOOGLECALENDAR_QUICK_ADD', { text: 'Lunch with ali@x.com tomorrow' }],
    ['GOOGLECALENDAR_UPDATE_EVENT', { event_id: 'e1', start_datetime: '2026-12-25T15:00:00' }],
    ['GOOGLECALENDAR_PATCH_EVENT', { event_id: 'e1', send_updates: 'all' }],
    ['GOOGLECALENDAR_UPDATE_EVENT', { event_id: 'e1', send_updates: 'none', attendees: ['a@x.com'] }],
    ['GOOGLECALENDAR_DELETE_EVENT', { event_id: 'e1' }],
    ['GOOGLECALENDAR_MOVE_EVENT', { event_id: 'e1' }],
];

const SENDS: Case[] = [
    ['TWITTER_CREATION_OF_A_POST', { text: 'hi' }],
    ['LINKEDIN_CREATE_LINKED_IN_POST', { commentary: 'hi' }],
    ['YOUTUBE_UPDATE_VIDEO', { title: 'hi' }],
    ['REDDIT_CREATE_REDDIT_POST', { title: 'hi' }],
    ['GITHUB_CREATE_AN_ISSUE_COMMENT', { body: 'hi' }],
    ['GITHUB_CREATE_AN_ISSUE', { title: 'bug' }],
    ['GITHUB_CREATE_A_PULL_REQUEST', { title: 'fix' }],
    ['GITHUB_CREATE_A_RELEASE', { tag_name: 'v1' }],
    ['GITHUB_CREATE_A_REPOSITORY_FOR_THE_AUTHENTICATED_USER', { name: 'r' }],
    ['LINEAR_CREATE_LINEAR_COMMENT', { body: 'hi' }],
    ['LINEAR_CREATE_LINEAR_ISSUE', { title: 'x', assignee_id: 'u9' }],
    ['NOTION_CREATE_COMMENT', { text: 'hi' }],
    ['NOTION_CREATE_NOTION_PAGE', { title: 'x', content: 'for @Sara' }],
    ['NOTION_UPDATE_PAGE', { page_id: 'p', published: true }],
    ['GOOGLEDRIVE_ADD_FILE_SHARING_PREFERENCE', { file_id: 'f', type: 'anyone' }],
    ['GOOGLEDOCS_UPDATE_DOCUMENT', { document_id: 'd', visibility: 'public' }],
    ['SLACK_CHAT_POST_MESSAGE', { channel: 'general', text: 'hi' }],
    ['SLACK_SCHEDULE_MESSAGE', { text: 'hi' }],
    ['SLACK_ADD_REACTION_TO_AN_ITEM', { name: 'tada' }],
    ['TELEGRAM_SEND_MESSAGE', { chat_id: '1', text: 'hi' }],
    ['TWILIO_CREATE_CALL', {}],
    ['SLACK_INVITE_USERS_TO_A_CHANNEL', { users: 'u1' }],
    ['ZOOM_ADD_A_MEETING_REGISTRANT', { send_email: true }],
    ['createpost', { text: 'hi' }],
    ['update_record', { record_id: '1', notify_users: true }],
    ['update_record', { record_id: '1', recipients: ['a@x.com'] }],
    ['update_record', { record_id: '1', private: false }],
    ['run_request', { method: 'POST' }],
    ['delete_record', { record_id: '1' }],
];

const COSTS: Case[] = [
    ['GOOGLEADS_CREATE_AD_GROUP', { name: 'x' }],
    ['METAADS_UPDATE_AD_SET', { daily_budget: 500 }],
    ['shop_update_listing', { price: 12 }],
    ['CRM_UPDATE_DEAL', { amount: 1000, currency: 'USD' }],
    ['tap_createcharge_ab12', {}],
    ['gateway_makepaymentlink', {}],
    ['UBER_REQUEST_RIDE', {}],
    ['DOMAINS_REGISTER_DOMAIN', { domain: 'x.com' }],
    ['suno_generate_song', { prompt: 'x' }],
    ['HEYGEN_CREATE_AVATAR_VIDEO', { script: 'x' }],
    ['poster_generate_image', { prompt: 'x' }],
];

/** What stays as the owner set it: nobody is told and nothing is paid. */
const QUIET: Case[] = [
    ['CRM_CREATE_CONTACT', { name: 'Ali', email: 'a@x.com' }],
    ['CRM_UPDATE_CONTACT', { id: '1', phone_number: '1', send_email: false }],
    ['GMAIL_CREATE_EMAIL_DRAFT', { recipient_email: 'a@x.com', cc: ['b@x.com'], body: 'hi' }],
    ['GMAIL_ARCHIVE_MESSAGE', { message_id: 'm' }],
    ['GOOGLECALENDAR_CREATE_EVENT', { summary: 'Gym', attendees: [], send_updates: true }],
    ['GOOGLECALENDAR_UPDATE_EVENT', { event_id: 'e1', send_updates: 'none' }],
    ['LINEAR_CREATE_LINEAR_ISSUE', { title: 'x' }],
    ['NOTION_CREATE_NOTION_PAGE', { title: 'x', visibility: 'private' }],
    ['GITHUB_ADD_LABELS_TO_AN_ISSUE', { labels: ['bug'] }],
    ['TODOIST_CREATE_TASK', { content: 'write to bob@x.com' }],
    ['SHAREPOINT_CREATE_FOLDER', { name: 'x' }],
];

describe.each([
    ['calendar events that tell guests', GUESTS],
    ['what posts, publishes or messages people', SENDS],
    ['what spends without saying pay or buy', COSTS],
])('said back and confirmed: %s', (_what, cases) => {
    it.each(cases)('%s %o', async (name, args) => {
        expect(alwaysSaidBack(name, args)).toBe(true);
        for (const heading of ['makesNew', 'changesThings'] as const) {
            // A ready-made App's action, alone and in a batch, and a tool server's tool
            const app = gate('appActions', [[name, chose(heading)], ['CRM_UPDATE_CONTACT', chose('changesThings')]]);
            const alone = await app.decide(call(name, args));
            expect(alone).toMatchObject({ kind: 'ask' });
            expect(runsFromSpeech(alone as never)).toBe(false);
            const mixed = call(BATCH, batch(['CRM_UPDATE_CONTACT', {}], [name, args]));
            const whole = await app.decide(mixed);
            expect(whole).toMatchObject({ kind: 'ask' });
            expect(runsFromSpeech(whole as never)).toBe(false);
            const split = await app.split(mixed);
            expect(split.kind === 'parts' && split.parts.map((part) => part.decision.kind)).toEqual(['run', 'ask']);

            const own = gate('tools', [[name, chose(heading)], [BATCH, chose(heading)]]);
            expect(await own.decide(call(name, args))).toMatchObject({ kind: 'ask' });
            // A batch tool judged as one call is read by the actions in it
            expect(await own.decide(mixed)).toMatchObject({ kind: 'ask' });
            // Typed: as before
            expect(await app.decide(call(name, args, false))).toMatchObject({ kind: 'run' });
            expect(await own.decide(call(name, args, false))).toMatchObject({ kind: 'run' });
        }
        // A look-up never asks for its inputs, unless they say it writes (an HTTP method)
        expect(await gate('appActions', [['X_LOOK', { heading: 'looksUp' }]]).decide(call('X_LOOK', args))).toMatchObject({ kind: 'method' in args ? 'ask' : 'run' });
    });
});

describe('what tells nobody and costs nothing', () => {
    it.each(QUIET)('%s %o runs on the owner’s own Right away', async (name, args) => {
        expect(alwaysSaidBack(name, args)).toBe(false);
        const g = gate('appActions', [[name, chose('changesThings')]]);
        expect(await g.decide(call(name, args))).toMatchObject({ kind: 'run' });
    });

    it('reads a tool’s title too, as a key App names its operation there', async () => {
        const g = gate('tools', [['tap_newone_ab12', chose('makesNew')]]);
        // Its name says nothing plain, so on its own it asks
        expect(await g.decide(call('tap_newone_ab12', {}))).toMatchObject({ kind: 'ask' });
        expect(await g.decide({ ...call('tap_newone_ab12', {}), toolTitle: 'Create a note' })).toMatchObject({ kind: 'run' });
        expect(await g.decide({ ...call('tap_newone_ab12', {}), toolTitle: 'Create a charge' })).toMatchObject({ kind: 'ask' });
        expect(await g.decide({ ...call('tap_newone_ab12', {}), toolTitle: 'Send the receipt' })).toMatchObject({ kind: 'ask' });
    });

    it('asks for a batch it cannot read', () => {
        expect(alwaysSaidBack(BATCH, { tools: 'oops' })).toBe(true);
    });
});

/** What deletes, wipes or undoes, however the provider filed it and wherever it says so. */
const DELETES_FOR_GOOD: Case[] = [
    ['GOOGLECALENDAR_CLEAR_CALENDAR', { calendar_id: 'primary' }],
    ['GOOGLESHEETS_CLEAR_VALUES', { range: 'A1:Z' }],
    ['GMAIL_ADD_LABEL_TO_EMAIL', { add_label_ids: ['TRASH'] }],
    ['GMAIL_BATCH_MODIFY_MESSAGES', { addLabelIds: ['TRASH'] }],
    ['GMAIL_MODIFY_THREAD_LABELS', { add_label_ids: '["TRASH"]' }],
    ['GOOGLEDRIVE_UPDATE_FILE', { file_id: 'f', trashed: true }],
    ['DRIVE_UPDATE_FILE_METADATA', { metadata: { trashed: 'true' } }],
    ['CRM_UPDATE_CONTACT', { id: '1', deleted: true }],
    ['CRM_UPDATE_CONTACT', { id: '1', status: 'deleted' }],
    ['manage_tasks', { action: 'delete_task', id: 'x' }],
    ['manage_tasks', { action: 'remove', id: 'x' }],
    ['manage_tasks', { action: 'purchase' }],
    ['manage_tasks', { operation: 'pay' }],
    ['manage_tasks', { method: 'sendMessage' }],
    ['shell_exec', { command: 'rm -rf /data' }],
    ['purge_records', {}],
    ['wipe_table', {}],
    ['erase_file', {}],
    ['destroy_droplet', {}],
    ['drop_table', {}],
    ['reset_database', {}],
    ['terminate_instance', {}],
    ['revoke_key', {}],
    ['unsubscribe', {}],
    ['cancel_reservation', {}],
    ['empty_trash', {}],
    ['deletecard', {}],
    ['removeitem', {}],
    ['cleardata', {}],
    ['purgequeue', {}],
    ['execute_sql', { query: 'DELETE FROM users' }],
    ['execute_sql', { sql: 'delete u from users u' }],
    ['run_query', { query: 'DROP TABLE users' }],
    ['postgres_run_statement', { statement: 'TRUNCATE orders' }],
    ['supabase_runsql', { q: 'truncate table x' }],
    ['NOTION_ARCHIVE_PAGE', { page_id: 'p' }],
];

/** Plain creates and changes that take nothing away: they stay as the owner set them. */
const KEEPS_EVERYTHING: Case[] = [
    ['NOTION_CREATE_PAGE', { title: 'How to delete files', content: 'drop it, clear it, cancel it' }],
    ['GOOGLEDOCS_CREATE_DOCUMENT', { title: 'x', text: 'delete from the list' }],
    ['GOOGLESHEETS_CREATE_EMPTY_SPREADSHEET', { title: 'x' }],
    ['GOOGLESHEETS_CREATE_DROPDOWN', { range: 'A1' }],
    ['GOOGLESHEETS_CREATE_DROP_DOWN', { range: 'A1' }],
    ['DROPBOX_CREATE_FOLDER', { path: '/x' }],
    ['SLIDES_CREATE_PRESET', { name: 'x' }],
    ['CLEARBIT_CREATE_LIST', { name: 'x' }],
    ['CRM_UPDATE_CONTACT', { id: '1', deleted: false, trashed: 'false', include_deleted: true, status: 'open' }],
    ['GMAIL_ADD_LABEL_TO_EMAIL', { add_label_ids: ['STARRED'], remove_label_ids: ['UNREAD'] }],
    ['manage_tasks', { action: 'create_task', title: 'x' }],
    ['manage_tasks', { action: 'list_orders' }],
    ['manage_tasks', { operation: 'get_payment_status' }],
    ['TODOIST_CREATE_TASK', { content: 'cancel the gym' }],
    ['run_query', { query: 'SELECT * FROM orders' }],
];

describe('a delete said aloud is asked about, however it is named or written', () => {
    it.each(DELETES_FOR_GOOD)('%s %o asks', async (name, args) => {
        expect(alwaysSaidBack(name, args)).toBe(true);
        const g = gate('tools', [[name, chose('changesThings')]]);
        expect(await g.decide(call(name, args))).toMatchObject({ kind: 'ask' });
        // Typed: as before
        expect(await g.decide(call(name, args, false))).toMatchObject({ kind: 'run' });
    });

    it.each(KEEPS_EVERYTHING)('%s %o does not', (name, args) => {
        expect(alwaysSaidBack(name, args)).toBe(false);
    });
});

/** Filed under "Looks things up", yet its name says it sends, spends or deletes. */
const ACTING_LOOK_UPS = ['place_order', 'send_sms', 'APOLLO_PEOPLE_ENRICH', 'SHOP_PLACE_ORDER', 'delete_record', 'find_and_delete', 'search_flights_and_book', 'pay_invoice', 'createcharge', 'order_pizza', 'purgequeue', 'GMAIL_SEND_EMAIL'];
/** Ordinary look-ups, which only read. */
const PLAIN_LOOK_UPS = [
    'GMAIL_FETCH_EMAILS',
    'list_orders',
    'ORDER_STATUS',
    'STRIPE_LIST_CHARGES',
    'STRIPE_RETRIEVE_BALANCE',
    'SHOPIFY_GET_ORDERS',
    'LINEAR_LIST_COMMENTS',
    'BOOKING_COM_SEARCH',
    'searchorders',
    'getinvoice',
    'GITHUB_ISSUE_COMMENTS',
    'current_weather',
    'CRM_SEARCH_DELETED_CONTACTS',
    'GOOGLEADS_SEARCH_STREAM',
    'check_order',
    'get_cancellation_policy',
];

describe('a look-up by name that acts is asked about when spoken', () => {
    it.each(ACTING_LOOK_UPS)('%s asks, on an App and on a tool server, alone and in a batch', async (name) => {
        const app = gate('appActions', [[name, { heading: 'looksUp' }], ['GMAIL_FETCH_EMAILS', { heading: 'looksUp' }]]);
        const alone = await app.decide(call(name, {}));
        expect(alone).toMatchObject({ kind: 'ask' });
        expect(runsFromSpeech(alone as never)).toBe(false);
        const mixed = call(BATCH, batch(['GMAIL_FETCH_EMAILS', {}], [name, {}]));
        const whole = await app.decide(mixed);
        expect(runsFromSpeech(whole as never)).toBe(false);
        const split = await app.split(mixed);
        expect(split.kind === 'parts' && split.parts.map((part) => part.decision.kind)).toEqual(['run', 'ask']);
        const own = gate('tools', [[name, { heading: 'looksUp' }]]);
        const spoken = await own.decide(call(name, {}));
        expect(spoken).toMatchObject({ kind: 'ask' });
        expect(runsFromSpeech(spoken as never)).toBe(false);
        // Typed: as before
        expect(await own.decide(call(name, {}, false))).toMatchObject({ kind: 'run' });
        expect(await app.decide(call(name, {}, false))).toMatchObject({ kind: 'run' });
    });

    it.each(PLAIN_LOOK_UPS)('%s just runs', async (name) => {
        const app = gate('appActions', [[name, { heading: 'looksUp' }]]);
        expect(await app.decide(call(name, {}))).toMatchObject({ kind: 'run' });
        const own = gate('tools', [[name, { heading: 'looksUp' }]]);
        expect(await own.decide(call(name, {}))).toMatchObject({ kind: 'run' });
    });
});
