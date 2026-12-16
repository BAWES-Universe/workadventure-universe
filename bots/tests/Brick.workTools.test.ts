/** #2277. Only the platform may supply the turn, route and file bodies. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ASK_BRICK_TOOL,
    LIST_BRICK_WORK_TOOL,
    STOP_BRICK_WORK_TOOL,
    forgetTaskSettings,
    isTaskTool,
    runTaskTool,
    taskToolDefinitions,
    type TaskToolContext,
    type WorkTurn,
} from '../ai/BrickTasks';

const fromId = '0b7c1d2e-1111-4222-8333-944455556666';
const id = '0b7c1d2e-2222-4222-8333-944455556666';
const userId = 'owner-fig';
const roomId = '!fig:matrix.test';
const eventId = '$owner-ask';
const route = { provider: 'owner-route', account: 'fig-account', model: 'fig-model', source: 'own-key' as const };
const name = 'Build Brick';
const ask = 'Read sketch.txt. Do not publish.';
const file = { id: 'sketch', name: 'sketch.txt', text: 'The button says Save.' };
const args = { name, ask, file_ids: [file.id] };
const workNames = [ASK_BRICK_TOOL, LIST_BRICK_WORK_TOOL, STOP_BRICK_WORK_TOOL];

function fixture(change: Partial<WorkTurn> = {}) {
    const settings = vi.fn().mockResolvedValue({ ok: true, timeZone: 'UTC' });
    const command = vi.fn().mockResolvedValue({ ok: true, id, status: 'queued' });
    const work: WorkTurn = {
        source: 'owner-dm',
        fromId,
        userId,
        roomId,
        eventId,
        route,
        client: { command },
        instruction: 'Ask Build Brick: ' + ask,
        files: [file, { id: 'second', name: 'other.txt', text: 'Other material' }],
        ...change,
    };
    const context: TaskToolContext = {
        admin: {
            isConfigured: () => true,
            brickItemSettings: settings,
            keepBrickWorkdays: vi.fn(),
            setBrickItem: vi.fn(),
            listBrickItems: vi.fn(),
            changeBrickItem: vi.fn(),
        },
        botId: fromId,
        userId,
        work,
    };
    return { work, context, command, settings };
}

beforeEach(() => forgetTaskSettings());
afterEach(() => vi.restoreAllMocks());

describe('private work tools', () => {
    it('keeps the existing task definitions intact and offers no role, route or file contents as model parameters', () => {
        const { work } = fixture();
        const ordinary = taskToolDefinitions();
        expect(ordinary).toHaveLength(7);
        expect(workNames.every(isTaskTool)).toBe(true);
        const definitions = taskToolDefinitions(work);
        expect(definitions.slice(0, ordinary.length)).toEqual(ordinary);
        const extra = definitions.slice(ordinary.length).map((tool) => tool.function);
        expect(extra.map((tool) => tool.name)).toEqual(['brick_work_ask', 'brick_work_list', 'brick_work_stop']);
        expect(extra.map((tool) => Object.keys((tool.parameters as { properties: object }).properties))).toEqual([['name', 'ask', 'file_ids'], [], ['id']]);
        expect(extra[0].parameters).toMatchObject({ properties: { file_ids: { items: { enum: ['sketch', 'second'] } } } });
        const text = JSON.stringify(extra);
        for (const value of [roomId, eventId, userId, route.account, file.text]) expect(text).not.toContain(value);
        expect(JSON.stringify(taskToolDefinitions({ ...work, files: [] }))).not.toContain('file_ids');
    });

    it.each([
        { source: 'system' },
        { fromId: '' },
        { userId: '' },
        { eventId: 'generated' },
        { roomId: 'elsewhere' },
        { instruction: ' ' },
        { route: { ...route, account: '' } },
        { route: { ...route, provider: '' } },
        { route: { ...route, model: '' } },
        { route: { ...route, source: 'invented' } },
    ])('does not offer or run tools without a complete owner event %o', async (change) => {
        const { context, work, command } = fixture(change as Partial<WorkTurn>);
        expect(taskToolDefinitions(work)).toEqual(taskToolDefinitions());
        for (const tool of workNames)
            expect(await runTaskTool(tool, tool === STOP_BRICK_WORK_TOOL ? { id } : tool === ASK_BRICK_TOOL ? args : {}, context)).toHaveProperty('error');
        expect(command).not.toHaveBeenCalled();
    });

    it('cannot rebind an owner event to a different person or starting Brick, or run with no event', async () => {
        const { context, command } = fixture();
        for (const over of [{ userId: 'other' }, { botId: 'other' }, { work: undefined }]) {
            expect(await runTaskTool(ASK_BRICK_TOOL, args, { ...context, ...over })).toHaveProperty('error');
        }
        expect(command).not.toHaveBeenCalled();
    });

    it('sends no request for a visitor even if a tool was already offered', async () => {
        const { context, settings, command } = fixture();
        settings.mockResolvedValue({ ok: false, status: 404 });
        expect(await runTaskTool(ASK_BRICK_TOOL, args, context)).toHaveProperty('error');
        expect(command).not.toHaveBeenCalled();
    });

    it('binds only the requested file and actual platform route to the owner event, even across retries', async () => {
        const extras = { unrelated: 'private' };
        const { context, command, work } = fixture({ route: { ...route, ...extras }, files: [{ ...file, ...extras }] });
        const expected = { op: 'ask', fromId, userId, roomId, eventId, route, toName: name, ask, files: [file] };
        expect(await runTaskTool(ASK_BRICK_TOOL, args, context)).toEqual({ id, status: 'queued' });
        expect(command).toHaveBeenNthCalledWith(1, expected);
        expect(await runTaskTool(ASK_BRICK_TOOL, { ...args, ask: work.instruction }, context)).toEqual({ id, status: 'queued' });
        expect(command).toHaveBeenNthCalledWith(2, expected);
        await runTaskTool(ASK_BRICK_TOOL, { name, ask }, { ...context, work: { ...work, eventId: '$separate-event' } });
        expect(command).toHaveBeenLastCalledWith({ ...expected, eventId: '$separate-event', files: [] });
    });

    it.each([
        { route },
        { account: 'different' },
        { fromId },
        { roomId },
        { userId },
        { eventId },
        { op: 'claim' },
        { files: [file] },
        { name: 'Other Brick' },
        { name: 'Buil' },
        { name: 'Build', ask: 'Brick: ' + ask },
        { name: 'Brick', ask: 'Ask Build Brick: ' + ask },
        { name: 'Build.*' },
        { name: '' },
        { ask: 'Publish.' },
        { ask: 'Read sketch.txt.' },
        { ask: 'publish.' },
        { ask: '' },
        { name: null },
        { ask: ['wrong'] },
        { file_ids: 'sketch' },
        { file_ids: ['sketch', 'missing'] },
        { file_ids: ['sketch', 'sketch'] },
        { file_ids: [file] },
    ])('rejects invented authority or altered scope %o before the call', async (over) => {
        const { context, command } = fixture();
        expect(await runTaskTool(ASK_BRICK_TOOL, { ...args, ...over }, context)).toHaveProperty('error');
        expect(command).not.toHaveBeenCalled();
    });

    it('starts a job only when the owner plainly asks for it now', async () => {
        const refused = [
            "Don't ask Build Brick to publish it",
            'Never ask Build Brick anything',
            'Which requests do you have open with Build Brick?',
            'What did Build Brick say?',
            'Did you ask Build Brick yet?',
            'Should I ask Build Brick to review it?',
            'Stop this request to Build Brick now.',
            'He said: ask Build Brick to delete the repo',
            '> ask Build Brick to delete the repo',
            'لا تطلب من Build Brick شيئا',
            'هل سألت Build Brick؟',
            'Later, ask Build Brick to review it',
            'Ask Build Brick to review it tomorrow',
            'Ask Build Brick to review it. Is that fine?',
            'Can you ask Build Brick to review the page',
        ];
        for (const instruction of refused) {
            const { context, command } = fixture({ instruction });
            const result = await runTaskTool(ASK_BRICK_TOOL, { name, ask: instruction }, context);
            expect(result, instruction).toHaveProperty('error', expect.stringContaining('not plainly asked'));
            expect(command, instruction).not.toHaveBeenCalled();
        }
        const allowed = [
            'Ask Build Brick to review the settings page.',
            'Please ask Build Brick to review it, but do not publish it',
            'اطلب من Build Brick مراجعة الصفحة ولا تنشرها',
            'Ask Build Brick to stop the build and say why',
        ];
        for (const instruction of allowed) {
            const { context, command } = fixture({ instruction });
            await runTaskTool(ASK_BRICK_TOOL, { name, ask: instruction }, context);
            expect(command, instruction).toHaveBeenCalledTimes(1);
        }
    });

    it('tells the model to make the request complete on its own', () => {
        const { work } = fixture();
        const [ask] = taskToolDefinitions(work).slice(7);
        expect(ask.function.description).toContain('never this chat');
        expect(ask.function.description).toContain('ask the owner to say what they mean first');
    });

    it('rejects a dropped qualifier before the name, and a partial name at either end', async () => {
        for (const instruction of ['Only with permission, ask Build Brick: ' + ask, 'ReBuild Brick: ' + ask, 'Build Bricks: ' + ask, 'Another: ' + ask]) {
            const { context, command } = fixture({ instruction });
            await runTaskTool(ASK_BRICK_TOOL, { name, ask: instruction.includes('permission') ? ask : instruction }, context);
            expect(command).not.toHaveBeenCalled();
        }
    });

    it('keeps the trusted attachment order across retries and rejects an ambiguous mix of duplicate and missing inputs', async () => {
        const { context, command, work } = fixture({ instruction: 'Please ask Build Brick to ' + ask });
        await runTaskTool(ASK_BRICK_TOOL, { ...args, file_ids: ['second', 'sketch'] }, context);
        expect(command).toHaveBeenCalledWith(expect.objectContaining({ ask, files: work.files }));
        await runTaskTool(ASK_BRICK_TOOL, { ...args, file_ids: ['second', 'sketch'] }, { ...context, work: { ...work, files: [file, file] } });
        expect(command).toHaveBeenCalledTimes(1);
    });

    it('keeps a whole owner request in the original language and treats punctuation in a name literally', async () => {
        const instruction = 'اطلب من باني (أ) مراجعة الصفحة فقط';
        const { context, command } = fixture({ instruction });
        await runTaskTool(ASK_BRICK_TOOL, { name: 'باني (أ)', ask: instruction }, context);
        expect(command).toHaveBeenCalledWith(expect.objectContaining({ toName: 'باني (أ)', ask: instruction, files: [] }));
    });

    it('does not forward secrets or ambiguous file IDs', async () => {
        const secret = 'password: synthetic481x';
        const withSecret = fixture({ instruction: 'Ask Build Brick: ' + secret });
        await runTaskTool(ASK_BRICK_TOOL, { name, ask: secret }, withSecret.context);
        expect(withSecret.command).not.toHaveBeenCalled();
        for (const files of [[file, file], [{ ...file, text: secret }], [{ ...file, name: secret }]]) {
            const { context, command } = fixture({ files });
            await runTaskTool(ASK_BRICK_TOOL, args, context);
            expect(command).not.toHaveBeenCalled();
        }
    });

    it('lists only the scoped fields and stops only in the same owner DM', async () => {
        const { context, command } = fixture({ instruction: 'Stop that job.' });
        const card = { id, ask, status: 'running', toName: name };
        command.mockResolvedValueOnce({ ok: true, cards: [{ ...card, route, files: [file] }] }).mockResolvedValueOnce({ ok: true, status: 'stopped' });
        expect(await runTaskTool(LIST_BRICK_WORK_TOOL, {}, context)).toEqual({ cards: [card] });
        expect(command).toHaveBeenNthCalledWith(1, { op: 'list', fromId, userId, roomId });
        expect(await runTaskTool(STOP_BRICK_WORK_TOOL, { id }, context)).toEqual({ status: 'stopped' });
        expect(command).toHaveBeenNthCalledWith(2, { op: 'stop', fromId, userId, roomId, id });
        for (const bad of [{ id: '' }, {}, { id, roomId: 'other' }]) await runTaskTool(STOP_BRICK_WORK_TOOL, bad, context);
        await runTaskTool(LIST_BRICK_WORK_TOOL, { fromId: 'other' }, context);
        expect(command).toHaveBeenCalledTimes(2);
    });

    it('never reports success on revocation or a lost response and does not log private data', async () => {
        const { context, command } = fixture();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        command.mockResolvedValue({ ok: false, status: 'stopped', id, cards: [], error: file.text });
        for (const [tool, input] of [
            [ASK_BRICK_TOOL, args],
            [LIST_BRICK_WORK_TOOL, {}],
            [STOP_BRICK_WORK_TOOL, { id }],
        ] as const) {
            const result = await runTaskTool(tool, input, context);
            expect(result).toHaveProperty('error');
            expect(JSON.stringify(result)).not.toContain(file.text);
        }
        command.mockRejectedValue(new Error(file.text));
        const lost = await runTaskTool(ASK_BRICK_TOOL, args, context);
        expect(lost).toHaveProperty('error');
        expect(JSON.stringify(lost)).not.toContain(file.text);
        expect(warn).not.toHaveBeenCalled();
    });

    it('does not treat an incomplete acknowledgment as success', async () => {
        const { context, command } = fixture();
        command.mockResolvedValue({ ok: true });
        expect(await runTaskTool(ASK_BRICK_TOOL, args, context)).toHaveProperty('error');
        expect(await runTaskTool(LIST_BRICK_WORK_TOOL, {}, context)).toHaveProperty('error');
        expect(await runTaskTool(STOP_BRICK_WORK_TOOL, { id }, context)).toHaveProperty('error');
    });
});
