/**
 * What can be undone (the voice rule of 24 Dec 2026): asked for aloud, it is just done. Everything else waits for a yes or a tap,
 * whatever the setting says: unknown, unreviewed, sends, buys, deletes, and a request holding any such part.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

import { ToolGate, type GateCall } from '../ToolGate';
import type { PolicyTool, ServerPolicy, ToolSetting } from '../ToolPolicy';
import type { ToolHeading } from '../ToolCatalog';
import { canBeUndone, hasWayBack } from '../Undoable';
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
        expect(canBeUndone({ heading: 'looksUp', notReviewed: true })).toBe(false);
        expect(canBeUndone({ heading: 'makesNew', notReviewed: true, undoable: true })).toBe(false);
        expect(canBeUndone({ heading: 'makesNew' })).toBe(false);
        expect(canBeUndone({})).toBe(false);
    });
});

describe('asked for aloud', () => {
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
            expect(canBeUndone((await g.decide(mixed)) as never)).toBe(false);
            const split = await g.split(mixed);
            expect(split.kind === 'parts' && split.parts.map((part) => part.decision.kind)).toEqual(['run', 'ask']);
        }
    });

    it('keeps the owner’s Asks first and Off', async () => {
        const asks = gate('appActions', APP, { ...OPEN, makesNew: 'asksFirst' });
        const asked = await asks.decide(call('TODOIST_CREATE_TASK', { content: 'milk' }));
        expect(asked).toMatchObject({ kind: 'ask', undoable: true });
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

describe('the Brick’s own tools, asked for aloud', () => {
    it('run only those that read, show or make what can be taken back', () => {
        for (const name of ['get_people_on_map', 'navigate_to', 'read_web_page', 'make_artifact', 'read_artifact', 'send_image', 'find_files', 'set_reminder', 'my_tasks', 'make_brick', 'ask_person', 'universe_show_cards', 'what_i_remember', 'use_computer']) {
            expect(waitsForTyping(name, {}), name).toBe(false);
        }
        for (const name of ['send_to_universe_team', 'forget_memory', 'take_payments_on_page', 'set_briefing', 'set_watch', 'set_goal', 'instant_app_x', 'a_tool_added_later']) {
            expect(waitsForTyping(name, {}), name).toBe(true);
        }
        expect(waitsForTyping('change_task', { action: 'cancel' })).toBe(true);
        expect(waitsForTyping('change_task', { action: 'pause' })).toBe(false);
    });
});
