/**
 * Run locally with node --import tsx scripts/checkChatComparison.ts. No network clients, model, sender or real people.
 * Before #2280 the chat tools could only list and change whole tasks. They had no check-message or item operations.
 */
import { strict as assert } from 'node:assert';
import { withCheckReply } from '../ai/BrickCheckChat';
import { runTaskTool, type TaskToolContext } from '../ai/BrickTasks';
import type { DeliveredCheck } from '../server/AdminApiService';

const botId = '10000000-1111-4222-8333-444455556666';
const userId = 'sample-owner';
const itemId = '20000000-1111-4222-8333-444455556666';
const runId = '30000000-1111-4222-8333-444455556666';
const eventId = '$sample';
const sender = '@brick:universe.test';
const room = '!sample:universe.test';
const at = '2026-12-07T03:58:00.000Z';
const offer = 'Shall I look for the receipt every 6 hours and tell you when it arrives?';
// What the check records in the message itself: a yes can run nothing without it
const recorded = { tool: 'set_watch', text: 'the receipt', detail: 'it arrives', hours: 6 };
const cases = [
    ['One offer', 'yes', '', 'one'],
    ['Two offers', 'yes', '', 'which'],
    ['Pending ask-first card', 'yes', '', 'card'],
    ['Another Brick', 'already paid', 'done', 'refused'],
    ['Keep open', 'I know', 'got_it', 'got_it'],
    ['Settle', 'already paid', 'done', 'done'],
    ['Undo', 'undo', 'undo', 'open'],
    ['Forget', 'Forget this App', 'forget_app', 'forgotten'],
];

async function compare([scenario, words, action, expected]: string[]) {
    const delivery: DeliveredCheck = {
        itemId, runId, deliveredEventId: eventId, deliveredAt: at, current: true, pendingApproval: scenario === 'Pending ask-first card',
        words: 'Check my bills', result: null, raisedCount: 1,
        records: [{
            id: '40000000-1111-4222-8333-444455556666', index: 0, version: 1, toldRunId: runId, toldEventId: eventId,
            settlement: action === 'undo' ? 'done' : 'open', canUndo: action === 'undo', remindAt: null,
            lastActionId: action === 'undo' ? '50000000-1111-4222-8333-444455556666' : null,
        }],
    };
    const context: TaskToolContext = {
        botId, userId,
        admin: {
            isConfigured: () => true,
            brickItemSettings: async () => ({ ok: true, timeZone: 'UTC', limits: {} }),
            deliveredChecks: async () => ({ ok: true, messages: [delivery] }),
            changeCheckRecord: async (_brick: string, _check: string, input: { action: string }) =>
                ({ ok: true, record: { settlement: input.action === 'undo' ? 'open' : input.action, remindAt: null } }),
            forgetCheckRecords: async () => ({ ok: true, forgotten: true }),
        } as unknown as TaskToolContext['admin'],
    };
    const result = await withCheckReply({
        words, botId: scenario === 'Another Brick' ? 'different' : botId, userId, roomId: room, botUserId: sender, replyTo: eventId,
        stillTheirs: () => true,
        read: async () => ({
            type: 'm.room.message', event_id: eventId, room_id: room, sender,
            content: {
                msgtype: 'm.text', 'net.bawes.universe.alone': true, body: scenario === 'Two offers' ? offer + ' Shall I wait?' : offer,
                'universe.check': { v: 1, runId, itemId, items: [{}], offer: recorded },
            },
        }),
    }, async () => {
        const read = await runTaskTool('my_tasks', { read_check: true }, context);
        if (!action) return read.offer ?? read.needs;
        const changed = await runTaskTool('change_task', { action, id: itemId, run_id: runId, item: 1 }, context);
        return changed.forgotten ? 'forgotten' : changed.state ?? 'refused';
    });
    assert.equal(result, expected, scenario);
    return { scenario, before: 'no item operation', now: result };
}

void Promise.all(cases.map(compare)).then((rows) => console.table(rows));
