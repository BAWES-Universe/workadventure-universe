/**
 * Paying and deleting for good only ever run on a tap (TapRule.ts, ToolGate.ts): never Right away, whatever an older choice said, and an
 * older Orbit's answer (no `tap`) is read as before.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

import { judgeAction } from '../AppActions';
import { paysOrDeletesByName } from '../TapRule';
import { ToolGate, type GateCall } from '../ToolGate';
import { parseServerPolicy, type ServerPolicy } from '../ToolPolicy';

const SETTINGS = { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' } as const;

const served = (tools: object[], extra: object = {}): ServerPolicy =>
    parseServerPolicy('s1', {
        kind: 'tools',
        state: 'confirmed',
        policyRevision: 3,
        settings: SETTINGS,
        tools: tools.map((tool) => ({ fingerprint: 'fp', state: 'confirmed', ...tool })),
        ...extra,
    })!;

const call = (toolName: string, extra: Partial<GateCall> = {}): GateCall => ({
    botId: 'b1',
    toolName,
    serverId: 's1',
    fingerprint: 'fp',
    person: { signedIn: true, identifier: 'sara' },
    voice: false,
    ...extra,
});

const gate = (policy: ServerPolicy) =>
    new ToolGate(
        { read: vi.fn(async () => policy) } as never,
        { check: vi.fn(async () => ({ allowed: true, kind: 'allowed' })) } as never,
        { canManageBotTools: vi.fn(async () => true) },
        () => 1_000
    );

describe('the name rule for an action Orbit sent no row for', () => {
    it.each([
        'GMAIL_DELETE_MESSAGE',
        'deleteProject',
        'STRIPE_CREATE_CHARGE',
        'CREATE_ORDER',
        'BUY_DOMAIN',
        'DRIVE_EMPTY_TRASH',
        'drop_table',
        'truncate_table',
        'send_money',
        'top_up_wallet',
        'topUp',
        'checkOut',
        'check_out',
        'complete_checkout_session',
        'trade',
        'swap',
        'add_credits',
        'renew_domain',
        'COINBASE_WALLET_MCP_SWAP',
    ])('%s is a tap', (name) => {
        expect(paysOrDeletesByName(name)).toBe(true);
    });

    it.each([
        'SEND_EMAIL',
        'GET_PAYMENT',
        'TRASH_MESSAGE',
        'DELETE_LABEL',
        'UPDATE_ORDER',
        'CREATE_PAYMENT_LINK',
        'REMOVE_MEMBER',
        'remove_background',
        'CREATE_PLAN',
        'SUBSCRIBE_WEBHOOK',
        'CASHFREE_PAYMENTS_MCP_GET_ORDER',
        'git_checkout_branch',
    ])('%s is not', (name) => {
        expect(paysOrDeletesByName(name)).toBe(false);
    });
});

describe('a call that pays or deletes for good', () => {
    it('asks on a card even where Orbit’s answer says Right away', async () => {
        const policy = served([{ name: 'delete_file', heading: 'deletesOrSends', setting: 'rightAway', tap: true }]);
        expect(await gate(policy).decide(call('delete_file'))).toMatchObject({ kind: 'ask', tap: true, heading: 'deletesOrSends' });
    });

    it('is refused when it is Never, and leaves a send to its own choice', async () => {
        const policy = served([
            { name: 'delete_file', heading: 'deletesOrSends', setting: 'off', tap: true },
            { name: 'send_email', heading: 'deletesOrSends', setting: null },
        ]);
        expect(await gate(policy).decide(call('delete_file'))).toMatchObject({ kind: 'refuse', why: 'off' });
        expect(await gate(policy).decide(call('send_email'))).toMatchObject({ kind: 'run' });
    });

    it('asks a manager on a card for one nobody confirmed, and on a server nobody checked', async () => {
        const unconfirmed = served([{ name: 'delete_file', suggestedHeading: 'deletesOrSends', heading: null, setting: 'asksFirst', tap: true, state: 'notConfirmedYet' }], {
            state: 'notConfirmedYet',
        });
        expect(await gate(unconfirmed).decide(call('delete_file'))).toMatchObject({ kind: 'ask', tap: true, notReviewed: true });
        const unchecked = served([], { state: 'notCheckedYet' });
        expect(await gate(unchecked).decide(call('delete_file'))).toMatchObject({ kind: 'ask', tap: true, heading: 'deletesOrSends' });
        expect(await gate(unchecked).decide(call('search'))).toEqual({ kind: 'run' });
    });

    it('judges an App action with no row by its name', () => {
        const policy = served([], { kind: 'appActions' });
        expect(judgeAction(policy, 'DRIVE_DELETE_FILE')).toMatchObject({ setting: 'asksFirst', heading: 'deletesOrSends', tap: true });
        expect(judgeAction(policy, 'GMAIL_SEND_EMAIL')).toMatchObject({ setting: 'rightAway', heading: 'deletesOrSends' });
    });

    it('keeps a listed payment or permanent delete on Tap when an older Orbit omitted the field', async () => {
        const rows = [{ name: 'delete_file', heading: 'deletesOrSends', setting: 'rightAway' }];
        const older = served(rows);
        expect(await gate(older).decide(call('delete_file'))).toMatchObject({ kind: 'ask', tap: true });
        expect(await gate(older).decide(call('delete_file', { voice: true }))).toMatchObject({ kind: 'ask', tap: true });
        expect(await gate(served(rows, { state: 'notCheckedYet' })).decide(call('delete_file'))).toMatchObject({ kind: 'ask', tap: true });
        const app = served([{ name: 'PAY_INVOICE', heading: 'deletesOrSends', setting: 'rightAway' }], { kind: 'appActions' });
        expect(judgeAction(app, 'PAY_INVOICE')).toMatchObject({ setting: 'asksFirst', tap: true });
    });

    it('reads an older Orbit’s answer as before', () => {
        const policy = served([{ name: 'delete_file', heading: 'deletesOrSends', setting: null }]);
        expect(policy.tools.get('delete_file')).not.toHaveProperty('tap');
    });
});

describe('names that say what is done before "MCP", and what "remove from" can put back', () => {
    it.each([
        'delete_mcp_server',
        'remove_mcp_server',
        'buy_mcp_credits',
        'remove_rows_from_table',
        'removeObjectFromBucket',
        'remove_message_from_channel',
        'TABLE_ROWS_REMOVE',
        'FILE_REMOVE',
        'REMOVE',
        'REMOVE_FILE_FROM_FOLDER',
        'remove_documents_from_collection',
        'remove_entries_from_database',
        'DEEL_CREATE_ON_DEMAND_PAYROLL',
        'run_payroll',
        'submit_payroll',
    ])('%s is a tap', (name) => {
        expect(paysOrDeletesByName(name)).toBe(true);
    });

    it.each([
        'remove_user_from_team',
        'remove_task_from_list',
        'remove_page_from_collection',
        'REMOVE_ITEM_FROM_CART',
        'remove_reaction_from_message',
        'remove_tags_from_contact',
        'CLAID_AI_BACKGROUND_REMOVE',
        'TEAM_MEMBERS_REMOVE',
        'ISSUE_TAG_REMOVE',
        'ASANA_REMOVE_FOLLOWERS_FOR_PROJECT',
        'create_mcp_server',
        'list_payroll_runs',
        'GET_PAYROLL',
        'import_payroll',
        'COINBASE_WALLET_MCP_GET_BALANCE',
    ])('%s is not', (name) => {
        expect(paysOrDeletesByName(name)).toBe(false);
    });
});

describe('a row kept from voice by the first choice on an older list', () => {
    const held = served([{ name: 'send_email', heading: 'deletesOrSends', notByVoice: true }]);

    it('runs when typed and is refused by voice', async () => {
        expect(await gate(held).decide(call('send_email'))).toMatchObject({ kind: 'run' });
        expect(await gate(held).decide(call('send_email', { voice: true }))).toMatchObject({ kind: 'refuse', why: 'voice_unchecked' });
    });

    it('asks by voice too once its choice is Ask', async () => {
        const policy = served([{ name: 'send_email', heading: 'deletesOrSends', setting: 'asksFirst', notByVoice: true }]);
        expect(await gate(policy).decide(call('send_email', { voice: true }))).toMatchObject({ kind: 'ask' });
    });
});
