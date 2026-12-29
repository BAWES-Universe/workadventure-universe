import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetTaskSettings, MY_TASKS_TOOL, CHANGE_TASK_TOOL, runTaskTool, taskSettingsFor } from '../ai/BrickTasks';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import { BrickRunner, dueRunOf, type BrickRunnerApi } from '../server/BrickRunner';
import { brickSpeaker } from '../server/BrickSpeaker';

const botId = '11111111-1111-4111-8111-111111111111';
const itemId = '22222222-2222-4222-8222-222222222222';
const runId = '33333333-3333-4333-8333-333333333333';
const recordId = '44444444-4444-4444-8444-444444444444';
const userId = '55555555-5555-4555-8555-555555555555';
const bot = `@bot_${botId}:matrix.test`;
const owner = '@sara:matrix.test';
const room = '!checks:matrix.test';
const deliveredAt = '2026-12-07T07:58:00.000Z';
const text = 'The latest invoice is due. Shall I prepare a draft?';
const name = 'Postline invoice';
const raised = [{ source: 'mail', ref: 'inv-4421', state: 'due' }];
const eventId = '$delivered';
const incoming = (words: string, reply = true): MatrixEvent => ({
    event_id: '$owner', type: 'm.room.message', sender: owner, room_id: room,
    content: { msgtype: 'm.text', body: words, ...(reply ? { 'm.relates_to': { 'm.in_reply_to': { event_id: eventId } } } : {}) },
});

function fixture(guest = false) {
    const record = { id: recordId, version: 1, index: 0, toldRunId: runId, toldEventId: eventId, settlement: 'open', lastActionId: null, canUndo: false };
    const delivery = {
        itemId, runId, words: 'Check the inbox', deliveredEventId: eventId, deliveredAt, result: 'The latest…',
        current: true, pendingApproval: false, raisedCount: 1, records: [record],
    };
    const admin = {
        isConfigured: () => true,
        brickItemSettings: vi.fn(async () => ({ ok: true, timeZone: 'Asia/Kuwait' })),
        deliveredChecks: vi.fn(async () => ({ ok: true, messages: [delivery] })),
        changeCheckRecord: vi.fn(async () => ({ ok: true, record: { ...record, settlement: 'done' } })),
    };
    const context = { botId, userId, admin: admin as never };
    let delivered: MatrixEvent | null = null;
    const client = {
        sendMessage: vi.fn(async (sender: string, room_id: string, content: MatrixEvent['content'], _txn: string) => {
            delivered = { sender, room_id, content, event_id: eventId, type: 'm.room.message' };
            return eventId;
        }),
        getJoinedMembers: vi.fn(async () => [owner, bot]),
        getEvent: vi.fn(async () => delivered),
        getRecentMessages: vi.fn(async (): Promise<MatrixEvent[]> => []),
        sendText: vi.fn(async () => '$answer'),
        setTyping: vi.fn(async () => undefined),
        ensureRegistered: vi.fn(async () => undefined),
        setDisplayName: vi.fn(async () => undefined),
    };
    const reply = vi.fn(async (_bot: string, _person: unknown, _words: string) => ({ text: 'OK', media: [] }));
    const deps = {
        getBotConfig: async () => ({ botId, enabled: true, name: 'Brick', aiProviderRef: 'test' }),
        checkAccess: async () => ({ allowed: true, user: { uuid: userId, name: 'Sara', isGuest: guest } }),
        rooms: {
            getDmRoomOf: async () => room,
            getDmRoomBot: async () => botId,
            rememberDmRoom: async () => undefined,
            rememberDmRoomOf: async () => undefined,
        },
        reply,
    };
    const bridge = new MatrixDmBridge({ domain: 'matrix.test', homeserverUrl: 'http://hs', asToken: 'fake', hsToken: 'fake' }, client as never, deps as never);
    const run = dueRunOf({
        runId, itemId, brickId: botId, userId, matrixUserId: owner, kind: 'watch', words: 'Check the inbox',
        timeZone: 'Asia/Kuwait', dueAt: deliveredAt, attempt: 1,
    })!;
    const api: BrickRunnerApi = {
        claimDue: async () => ({ runs: [run], held: [] }),
        checkRun: async () => ({ ok: true }),
        keepDelivered: vi.fn(async () => true),
        report: vi.fn(async () => ({ tellPerson: false })),
        keepTold: async () => true,
        keepHeldTold: async () => true,
    };
    const runner = new BrickRunner(api, brickSpeaker(bridge), { warn: vi.fn() }, {
        run: async () => ({ kind: 'result', result: {
            kind: 'tell', needsYou: false, progress: {}, message: text, names: [name],
            records: { raised, held: [], complete: true },
        } }),
    });
    return { api, client, reply, admin, context, bridge, runner };
}

afterEach(() => forgetTaskSettings());

describe('a check in its actual direct chat', () => {
    it('carries only names to chat and only references in the report, then resolves an exact reply for one turn', async () => {
        const { api, client, reply, admin, context, bridge, runner } = fixture();
        await runner.tick();
        await runner.idle();
        expect(client.sendMessage).toHaveBeenCalledWith(bot, room, {
            msgtype: 'm.text', body: text, 'net.bawes.universe.alone': true, 'universe.check': { v: 1, itemId, runId, items: [{ name }], told: expect.any(String) },
        }, 'brick-run:' + runId);
        expect(api.keepDelivered).toHaveBeenCalledWith(runId, eventId, expect.objectContaining({ raised, result: text }));
        expect(JSON.stringify([vi.mocked(api.keepDelivered).mock.calls, vi.mocked(api.report).mock.calls])).not.toContain(name);
        expect(admin.deliveredChecks).not.toHaveBeenCalled();

        let seen: unknown;
        let changed: unknown;
        reply.mockImplementation(async () => {
            await taskSettingsFor(context.admin, botId, userId);
            seen = await runTaskTool(MY_TASKS_TOOL, { read_check: true }, context);
            changed = await runTaskTool(CHANGE_TASK_TOOL, { action: 'done', id: itemId, run_id: runId, item: 1 }, context);
            return { text: 'OK', media: [] };
        });
        await bridge.onEvent(incoming(`> <${bot}> ${text}\n\nalready paid`));
        expect(reply).toHaveBeenCalledWith(botId, expect.anything(), 'already paid', [], expect.anything());
        expect(admin.deliveredChecks).toHaveBeenCalledWith(botId, userId, { eventId });
        expect(client.getEvent).toHaveBeenCalledWith(bot, room, eventId);
        expect(seen).toMatchObject({ message: text, may_be_cut: false, items: [{ name, item: 1 }] });
        expect(changed).toMatchObject({ changed: true, state: 'done' });
        expect(admin.changeCheckRecord).toHaveBeenCalledWith(botId, itemId, expect.objectContaining({ userId, recordId, runId, action: 'done' }));
        expect(await runTaskTool(MY_TASKS_TOOL, { read_check: true }, context)).toHaveProperty('error');
        expect(admin.deliveredChecks).toHaveBeenCalledTimes(1);
    });

    it('gives a guest no access to a delivery even if a tool tries to read it', async () => {
        const { bridge, reply, context, admin } = fixture(true);
        reply.mockImplementation(async () => {
            await runTaskTool(MY_TASKS_TOOL, { read_check: true }, context);
            return { text: 'OK', media: [] };
        });
        await bridge.onEvent(incoming('Which one?'));
        expect(reply).toHaveBeenCalled();
        expect(admin.deliveredChecks).not.toHaveBeenCalled();
    });

    it('leaves ordinary messages alone without fetching any checks or events', async () => {
        const { bridge, reply, context, client, admin } = fixture();
        reply.mockImplementation(async () => {
            await taskSettingsFor(context.admin, botId, userId);
            return { text: 'OK', media: [] };
        });
        await bridge.onEvent(incoming('Good morning', false));
        expect(reply).toHaveBeenCalledWith(botId, expect.anything(), 'Good morning', [], expect.anything());
        expect(client.getEvent).not.toHaveBeenCalled();
        expect(admin.deliveredChecks).not.toHaveBeenCalled();
    });

    it.each([[false, 1], [true, 0]])('reads what a yes with no reply answers from the chat (a question asked since: %s)', async (since, reads) => {
        const { bridge, reply, context, client, admin, runner } = fixture();
        await runner.tick();
        await runner.idle();
        const own = incoming('yes', false);
        const post = await client.getEvent();
        client.getRecentMessages.mockResolvedValue([post!, ...(since ? [{ ...post!, event_id: '$since', content: { msgtype: 'm.text', body: 'Call home?' } }] : []), own]);
        reply.mockImplementation(async () => {
            await runTaskTool(CHANGE_TASK_TOOL, { action: 'pause', id: itemId }, context);
            return { text: 'OK', media: [] };
        });
        await bridge.onEvent(own);
        expect(client.getRecentMessages).toHaveBeenCalledWith(bot, room, 20, { types: ['m.room.message'] });
        expect(admin.deliveredChecks).toHaveBeenCalledTimes(reads);
        if (reads) expect(admin.deliveredChecks).toHaveBeenCalledWith(botId, userId, { eventId });
    });
});
