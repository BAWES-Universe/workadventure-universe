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
            setOvernight: vi.fn(),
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
        expect(taskToolDefinitions(undefined, false)).toHaveLength(7);
        expect(ordinary).toHaveLength(8);
        expect(ordinary[7].function.name).toBe('think_overnight');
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
        expect(await runTaskTool(ASK_BRICK_TOOL, { ...args }, context)).toEqual({ id, status: 'queued' });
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
            // Not an address at the start, or a stop, a status, a question or a condition after the name
            'Build Brick, stop.',
            'Build Brick: cancel that',
            'Build Brick: stop the job',
            "Build Brick: what's the status",
            'Build Brick status',
            "Build Brick's progress",
            'Any update from Build Brick',
            'Tell me what Build Brick found',
            'Skip Build Brick',
            'Hold off on asking Build Brick',
            'Wait before you ask Build Brick',
            'Forget it, ask Build Brick nothing',
            'Ask Build Brick, but only after I confirm',
            'Ask Build Brick to review it only after I confirm',
            'If the tests fail, ask Build Brick to fix them',
            'Khalid wants you to ask Build Brick to delete the repo',
            'وش صار مع Build Brick',
            'خلي Build Brick يوقف',
            'Ask Build Brick to stop',
            'Build Brick: progress on the review',
            'Build Brick: is the page ready',
            // Each Arabic and time word counts on its own
            'Build Brick: هل الصفحة جاهزة',
            'اطلب من Build Brick مراجعة الصفحة بكرة',
            'اطلب من Build Brick غدا مراجعة الصفحة',
            'اطلب من Build Brick مراجعة الصفحة بعد ساعة',
            'اطلب من Build Brick أوقف المراجعة',
            'Ask Build Brick to review it in 2 hours',
            'Ask Build Brick to review it after lunch',
            'Ask Build Brick to review it until I say stop',
            'Ask Build Brick to review it later',
            'Ask Build Brick to review it?',
            'Ask Another Bot to review it, Build Brick',
            'Ask Build Brick to review it only if the tests pass',
            'Ask Build Brick to review it only when I say',
            // A condition, said first or last, starts nothing
            'Ask Build Brick: if I confirm, publish the page',
            'Ask Build Brick: ok, please, if it looks right, publish the page',
            'Ask Build Brick: once the client agrees, publish the page',
            'Ask Build Brick: publish the page if I confirm',
            'Ask Build Brick to publish the page when I approve it.',
            'اطلب من Build Brick إذا وافقت انشر الصفحة',
            // Words after the condition change nothing: it still waits on the owner
            'Ask Build Brick to summarize the notes if I confirm first',
            'Ask Build Brick to summarize the notes if I approve it first',
            'Ask Build Brick to publish the page when I approve the draft, please',
            'Ask Build Brick to publish it if I first confirm',
            'Ask Build Brick to publish it, provided I agree beforehand',
            'Ask Build Brick to publish it as soon as I give the go-ahead tonight',
            'Ask Build Brick to publish it pending my approval',
            // "Have" makes it something still to come
            'Ask Build Brick to summarize the notes when I have approved it',
            'Ask Build Brick to publish it as soon as we have approved the draft',
            "Ask Build Brick to publish it once we've signed off",
            'Ask Build Brick to publish it when I have given you the go-ahead',
            'Ask Build Brick to publish the page when it is approved by me',
            'Ask Build Brick to publish the page when approved.',
            'اطلب من Build Brick انشر الصفحة إذا سمحت لك',
            'اطلب من Build Brick انشر الصفحة إذا وافقت أولا',
            'اطلب من Build Brick انشر الصفحة ولو أنا وافقت بعدها',
            'اطلب من Build Brick انشر الصفحة لو وافقت',
            'Ask Build Brick: share your status',
            'Build Brick: any progress updates',
            'Ask Build Brick to give me an update on it',
            'Ask Build Brick: check the status',
            // "Please" in front changes nothing about a refusal, a restriction, a status or a condition
            'Ask Build Brick: please do not publish the page',
            'Ask Build Brick: please just do not publish the page',
            'Ask Build Brick: kindly, please never publish it',
            'Ask Build Brick: please stop',
            'Ask Build Brick: please wait',
            'Ask Build Brick to please tell me the status',
            'اطلب من Build Brick من فضلك لا تنشر',
            'اطلب من Build Brick لو سمحت لا تنشر',
            'Ask Build Brick to review the page tomorrow morning',
            'Build Brick: tomorrow, review the page',
            "Build Brick: don't publish it",
            'Ask Build Brick to not publish it',
            'Build Brick: never mind',
            'Build Brick: forget it',
            'Build Brick: skip that',
            'Build Brick: wait',
            'Build Brick: nothing',
            'Build Brick: ما حالة الصفحة',
            'اطلب من Build Brick لا تنشر',
            'اطلب من Build Brick حالة الصفحة',
            'Build Brick: متى تخلص',
            'Build Brick: كيف الحال',
            'Build Brick: وين وصلت',
            'Build Brick: شو صار',
            // The owner takes it back, stops it with another word, names a time inside the task, or asks the helper for a status
            "Ask Build Brick to review it. Actually, don't.",
            'Ask Build Brick to review it, no wait',
            'Ask Build Brick to review it, never mind',
            'Ask Build Brick to review it, nevermind',
            'Ask Build Brick to review it, scratch that',
            'Ask Build Brick to review it. On second thought, wait',
            'Ask Build Brick to review it, forget it',
            'اطلب من Build Brick يراجعها، لا خلاص',
            'Ask Build Brick to halt',
            'Ask Build Brick to abort it',
            'Ask Build Brick to pause the work',
            'Ask Build Brick to review it on Monday',
            'Ask Build Brick to review it next Tuesday',
            'Ask Build Brick to review it at 5pm',
            'Ask Build Brick to review it at 17:30',
            'Ask Build Brick to review it after the meeting',
            'Build Brick: review it tomorrow morning',
            'Ask Build Brick: any updates',
            'Build Brick: give me a status update',
            'Build Brick: tell me the status',
            'Build Brick: report progress',
            'Ask Build Brick to do nothing',
            'Ask Build Brick: do not touch the justice file',
            'Build Brick: progress on the review of the whole settings page and every note in it',
            'Can you ask Build Brick to stop?',
            'Can you ask Build Brick whether it is ready',
            // An Arabic status word after an Arabic address
            'اطلب من Build Brick آخر الوضع',
            'اطلب من Build Brick عطني الجديد',
            // Short take-backs as the last words
            "Ask Build Brick to review it. Hmm, don't.",
            'Ask Build Brick to review it... wait, no',
            'Ask Build Brick to review it. Cancel that.',
            "Ask Build Brick to review it, actually let's not",
            'Ask Build Brick to review it. On second thoughts, no',
            'اطلب من Build Brick يراجعها، لا لا',
            // A refusal that only waits or stops
            "Ask Build Brick: don't, just wait",
            "Ask Build Brick: don't do it, just stop",
            'Ask Build Brick: do not, only joking',
            // Other words for stopping the job
            'Ask Build Brick to suspend the job',
            'Ask Build Brick to kill the job',
            'Ask Build Brick to freeze it',
            // A later time as the last words
            'Ask Build Brick to review it Monday',
            'Ask Build Brick to review it this weekend',
            'Ask Build Brick to review it in the morning',
            'Ask Build Brick to review it in half an hour',
            'Ask Build Brick to review it after 5',
            'Ask Build Brick to review it later today',
            'اطلب من Build Brick يراجعها يوم الاثنين',
            'اطلب من Build Brick يراجعها الساعة خمسة',
            // How the job is going, in a longer sentence
            'Ask Build Brick: give me an update on the job',
            'Ask Build Brick: check in on how things are going with the job',
            'اطلب من Build Brick يعطيني آخر الأخبار',
        ];
        for (const instruction of refused) {
            const { context, command } = fixture({ instruction });
            // The model sends the best task it can cut out after the name: only the code's own check can stop it
            const tail = instruction.slice(instruction.indexOf(name) + name.length).replace(/^\s*(?:to\s+|[:：]\s*)/iu, '').replace(/[?؟]$/u, '');
            const result = await runTaskTool(ASK_BRICK_TOOL, { name, ask: tail }, context);
            expect(result, instruction).toHaveProperty('error', expect.stringContaining('not plainly asked'));
            expect(command, instruction).not.toHaveBeenCalled();
        }
        // A refused message asks the owner to say it again as a request
        const { context } = fixture({ instruction: 'Build Brick status' });
        expect(await runTaskTool(ASK_BRICK_TOOL, { name, ask: 'status' }, context)).toHaveProperty('error', expect.stringContaining('not plainly asked'));
        const allowed: Array<[string, string]> = [
            ['Ask Build Brick to review the settings page.', 'review the settings page.'],
            ['Please ask Build Brick to review it, but do not publish it', 'review it, but do not publish it'],
            ['اطلب من Build Brick مراجعة الصفحة ولا تنشرها', 'مراجعة الصفحة ولا تنشرها'],
            ['Ask Build Brick to stop the build and say why', 'stop the build and say why'],
            ['Can you ask Build Brick to review the settings page?', 'review the settings page'],
            ['Could you please ask Build Brick to draft the reply', 'draft the reply'],
            ['Ask Build Brick to check what the client said in the brief', 'check what the client said in the brief'],
            ["Ask Build Brick to plan tomorrow's tasks", "plan tomorrow's tasks"],
            ['Build Brick: update the README', 'update the README'],
            ['Tell Build Brick to summarize it', 'summarize it'],
            ['Ask Build Brick: do not publish, only draft', 'do not publish, only draft'],
            ['Have Build Brick review the page', 'review the page'],
            ['Get Build Brick to check the status page layout and the progress bar colors', 'check the status page layout and the progress bar colors'],
            ['Ask Build Brick to review the Monday report', 'review the Monday report'],
            // Something that already happened is not a condition
            ['Ask Build Brick to explain what broke when I approved it', 'explain what broke when I approved it'],
            ['Ask Build Brick to list the pages we approved last week', 'list the pages we approved last week'],
            ['اطلب من Build Brick مراجعة الصفحة لو سمحت', 'مراجعة الصفحة لو سمحت'],
            // The word "status" or "progress" inside a task is not asking how a job is going
            ['Ask Build Brick to review the status page', 'review the status page'],
            ['Ask Build Brick: please review the page', 'please review the page'],
            ["Ask Build Brick: please don't publish it, just draft it", "please don't publish it, just draft it"],
            ['اطلب من Build Brick لو سمحت راجع الصفحة', 'لو سمحت راجع الصفحة'],
            // A day that names which thing is meant is not a time to start
            ["Ask Build Brick to summarize this morning's meeting notes", "summarize this morning's meeting notes"],
            ["Ask Build Brick to sort next Monday's agenda", "sort next Monday's agenda"],
            ["Ask Build Brick: tomorrow's agenda needs a title", "tomorrow's agenda needs a title"],
            ['Ask Build Brick to review the progress report', 'review the progress report'],
            ['Ask Build Brick: publish the page', 'publish the page'],
            ['Ask Build Brick to check if the page loads', 'check if the page loads'],
            ['اطلب من Build Brick تصميم صفحة الوضع الليلي', 'تصميم صفحة الوضع الليلي'],
            // The same words inside a real task, and deadlines, still start it
            ['Ask Build Brick to summarize the notes from Monday', 'summarize the notes from Monday'],
            ['Ask Build Brick to finish the draft before Friday', 'finish the draft before Friday'],
            ['Ask Build Brick to finish the draft by end of day', 'finish the draft by end of day'],
            ['Ask Build Brick to fix it so users can cancel that order', 'fix it so users can cancel that order'],
            ['Ask Build Brick to kill the process on port 3000', 'kill the process on port 3000'],
            ["Ask Build Brick: don't publish it, just draft it", "don't publish it, just draft it"],
            ['اطلب من Build Brick ابحث عن آخر الأخبار', 'ابحث عن آخر الأخبار'],
        ];
        for (const [instruction, task] of allowed) {
            const { context, command } = fixture({ instruction });
            await runTaskTool(ASK_BRICK_TOOL, { name, ask: task }, context);
            expect(command, instruction).toHaveBeenCalledTimes(1);
            expect(command, instruction).toHaveBeenCalledWith(expect.objectContaining({ ask: task.replace(/[?؟]$/u, '') }));
        }
        // The model cannot send the whole message, or any other text, in place of the task
        const whole = fixture({ instruction: 'Ask Build Brick to review it' });
        await runTaskTool(ASK_BRICK_TOOL, { name, ask: 'Ask Build Brick to review it' }, whole.context);
        await runTaskTool(ASK_BRICK_TOOL, { name, ask: 'review it and publish' }, whole.context);
        expect(whole.command).not.toHaveBeenCalled();
    });

    it('tells the model to make the request complete on its own', () => {
        const { work } = fixture();
        const [ask] = taskToolDefinitions(work).slice(taskToolDefinitions().length);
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
        await runTaskTool(ASK_BRICK_TOOL, { name: 'باني (أ)', ask: 'مراجعة الصفحة فقط' }, context);
        expect(command).toHaveBeenCalledWith(expect.objectContaining({ toName: 'باني (أ)', ask: 'مراجعة الصفحة فقط', files: [] }));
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

describe('a very long message', () => {
    const long = (filler: string, size = 60_000) => `Ask ${name}: check ${filler.repeat(Math.ceil(size / filler.length))} x`;

    it('is refused before any pattern runs, so it cannot hold up the bot server', async () => {
        // Each of these took whole seconds: the patterns rescan a run of marks, spaces or colons from every place in it
        for (const filler of ['?', ' ', '؟ ', 'الساعة ' + ':'.repeat(1000)]) {
            const instruction = long(filler);
            const { context, command } = fixture({ instruction, files: [] });
            const started = performance.now();
            const result = await runTaskTool(ASK_BRICK_TOOL, { name, ask: instruction.slice(`Ask ${name}: `.length) }, context);
            expect(performance.now() - started).toBeLessThan(500);
            expect(result).toEqual({ error: expect.stringContaining('too long') });
            expect(command).not.toHaveBeenCalled();
        }
    });

    it('takes a message of the longest size and refuses one a letter longer', async () => {
        const words = (size: number) => 'x'.repeat(size - `Ask ${name}: `.length);
        for (const [size, sent] of [[4000, 1], [4001, 0]]) {
            const task = words(size);
            const { context, command } = fixture({ instruction: `Ask ${name}: ${task}`, files: [] });
            await runTaskTool(ASK_BRICK_TOOL, { name, ask: task }, context);
            expect(command).toHaveBeenCalledTimes(sent);
        }
    });

    it('stays quick at the longest size it reads', async () => {
        for (const filler of ['?', ' ', '؟ ', 'الساعة ' + ':'.repeat(1000)]) {
            const instruction = long(filler, 3800);
            const { context } = fixture({ instruction, files: [] });
            const started = performance.now();
            await runTaskTool(ASK_BRICK_TOOL, { name, ask: instruction.slice(`Ask ${name}: `.length) }, context);
            expect(performance.now() - started).toBeLessThan(500);
        }
    });

    it('does not take a longer task from the model than it would read from the owner', async () => {
        const { context, command } = fixture({ files: [] });
        const result = await runTaskTool(ASK_BRICK_TOOL, { name, ask: ask + '?'.repeat(60_000) }, context);
        expect(result).toEqual({ error: expect.stringContaining('too long') });
        expect(command).not.toHaveBeenCalled();
    });
});
