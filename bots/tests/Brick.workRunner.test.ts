import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import { BrickWorkRunner, type WorkTask } from '../server/BrickWorkRunner';
import { WorkClient, type WorkCommand, type WorkNotice, type WorkReply, type WorkRun } from '../server/BrickWorkClient';

const route = { source: 'own-key' as const, provider: 'build-key', account: 'fig', model: 'glaze' };
const peer: WorkRun = {
    id: 'work-fig',
    claim: 'run-fig',
    attempt: 1,
    toId: 'build',
    fromId: 'mock',
    userId: 'fig',
    matrixUserId: '@fig:test',
    roomId: '!owner:test',
    ask: 'Check Settings only.',
    files: [{ id: 'brief', name: 'brief.txt', text: 'Avocado' }],
    effects: [],
};
const sent: WorkNotice = {
    id: peer.id,
    claim: 'notice',
    fromId: peer.fromId,
    matrixUserId: peer.matrixUserId,
    roomId: peer.roomId,
    status: 'answered',
    answer: 'Avocado',
    reason: null,
    effects: [],
};
function pending<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
type Round = (task: WorkTask) => ReturnType<ConstructorParameters<typeof BrickWorkRunner>[0]['task']>;
async function reply(input: WorkTask) {
    await input.runTool(input.final, { answer: 'Avocado' });
    return { ended: 'final' as const };
}

function world(round: Round = reply) {
    const state = { run: peer as WorkRun | null, notice: null as WorkNotice | null, live: true, waiting: false };
    const commands: WorkCommand[] = [];
    const command = vi.fn(async (input: WorkCommand): Promise<WorkReply> => {
        commands.push(input);
        switch (input.op) {
            case 'claim':
                return { ok: true, ...state };
            case 'deliver':
                return state.notice && state.live ? { ok: true, notice: state.notice } : { ok: false };
            case 'end':
                state.live = false;
                break;
        }
        return state.live ? { ok: true } : { ok: false };
    });
    const call = vi.fn(async () => {
        state.waiting = true;
        return '{"waiting_for_ok":true}';
    });
    const open = vi.fn(async () => ({ definitions: [], has: (n: string) => n === 'open_pr', call, waiting: () => state.waiting }));
    const say = vi.fn(async (_from: string, _person: string, _text: string, _txn: string, _extra: { room: string }) => ({
        ok: true as const,
        eventId: '$result',
    }));
    const task = vi.fn(round);
    const fault = vi.fn();
    const brick = vi.fn(async (id: string) =>
        id === 'build' ? { name: 'Build', instructions: 'Review one page.', providerId: 'build-key', deleted: false } : null
    );
    const runner = new BrickWorkRunner({
        api: { command },
        brick,
        apps: { open },
        say,
        fault,
        describeEnd: ({ status, reason, effects }) => [status, reason, ...effects].join(' '),
        task: async (input) => ((await input.permit(route)) ? task(input) : { ended: 'not_permitted' }),
    });
    const all = (op: string) => commands.filter((c) => c.op === op);
    const go = async () => {
        await runner.tick();
        await runner.idle();
    };
    return { runner, go, command, commands, all, state, say, task, call, open, fault, brick };
}

afterEach(() => vi.restoreAllMocks());

it('runs the selected peer, scopes an authorized read and records only the actual route', async () => {
    const w = world(async (input) => {
        expect(input.system).toContain('Review one page.');
        expect(input.user).toContain(peer.ask);
        expect(input.user).not.toContain('Avocado');
        expect(input.tools.map((t) => t.function.name)).toEqual(['answer_work', 'read_work_file']);
        expect(await input.runTool('read_work_file', { id: 'brief' })).toContain('Avocado');
        return reply(input);
    });
    await w.go();
    expect(w.brick).toHaveBeenCalledWith('build');
    expect(w.task).toHaveBeenCalledWith(
        expect.objectContaining({
            botId: 'build',
            providerId: 'build-key',
            usage: { userId: 'fig', runId: 'work:work-fig', attempt: 1 },
        })
    );
    expect(w.all('check')).toEqual(
        expect.arrayContaining([
            expect.objectContaining({ action: 'file', fileId: 'brief', claim: 'run-fig', toId: 'build' }),
            expect.objectContaining({ action: 'model', route }),
        ])
    );
    expect(w.all('finish')).toEqual([{ op: 'finish', id: peer.id, toId: peer.toId, claim: peer.claim, answer: 'Avocado', route }]);
    expect(w.say).not.toHaveBeenCalled();
});

it.each([
    ['ask_brick', {}, 'second_hop'],
    ['stop_brick_work', {}, 'scope'],
    ['run_command', {}, 'scope'],
    ['read_work_file', { id: 'unshared' }, 'scope'],
    ['read_work_file', { id: 'brief', other: 'bad' }, 'scope'],
    ['answer_work', { answer: 'no', route: 'typed' }, 'scope'],
] as const)('ends forbidden %s before a further model call', async (name, args, reason) => {
    const w = world(async (input) => {
        expect(await input.runTool(name, args)).toContain('error');
        expect(await input.permit(route)).toBe(false);
        return reply(input);
    });
    await w.go();
    expect(w.all('end')).toEqual([expect.objectContaining({ reason })]);
    expect(w.fault).toHaveBeenCalledWith(reason);
    expect(w.all('finish')).toEqual([]);
    expect(w.call).not.toHaveBeenCalled();
});

it.each(['no_tool', 'steps', 'final'] as const)('ends a run without an answer (%s)', async (ended) => {
    const w = world(async () => ({ ended }));
    await w.go();
    expect(w.all('end')).toEqual([expect.objectContaining({ reason: 'no_answer' })]);
});

it('rejects self as peer and a deleted target before model admission', async () => {
    const w = world();
    w.state.run = { ...peer, toId: peer.fromId };
    await w.go();
    expect(w.all('end')).toEqual([expect.objectContaining({ reason: 'second_hop' })]);
    expect(w.brick).not.toHaveBeenCalled();
    const gone = world();
    gone.brick.mockResolvedValueOnce(null);
    await gone.go();
    expect(gone.task).not.toHaveBeenCalled();
    expect(gone.all('end')).toEqual([expect.objectContaining({ reason: 'access' })]);
});
it('does not wake after lost access or an inconclusive permission read', async () => {
    const w = world();
    w.state.live = false;
    await w.go();
    expect(w.brick).not.toHaveBeenCalled();
    expect(w.task).not.toHaveBeenCalled();
    w.command.mockResolvedValueOnce({ ok: true, run: peer, notice: null }).mockRejectedValueOnce(new Error('private'));
    await w.go();
    expect(w.fault).toHaveBeenCalledWith('unavailable');
    expect(w.task).not.toHaveBeenCalled();
});
it('checks again after tool discovery and before a late answer can commit', async () => {
    const w = world();
    w.open.mockImplementationOnce(async () => {
        w.state.live = false;
        return null;
    });
    await w.go();
    expect(w.all('check')).toEqual(Array(2).fill(expect.objectContaining({action: 'answer'})));
    expect(w.task).not.toHaveBeenCalled();
    const late = world(async (i) => {
        const result = await reply(i);
        late.state.live = false;
        return result;
    });
    await late.go();
    expect(late.all('finish')).toEqual([]);
});
it('cancels a woken job during Stop, withholds the late answer and ignores repeat claims', async () => {
    const begun = pending<WorkTask>();
    const release = pending<void>();
    const w = world(async (input) => {
        begun.resolve(input);
        await release.promise;
        return reply(input);
    });
    await w.runner.tick();
    const task = await begun.promise;
    await w.runner.tick();
    expect(w.task).toHaveBeenCalledOnce();
    expect(task.signal?.aborted).toBe(false);
    w.state.live = false;
    w.state.run = null;
    await w.runner.tick();
    expect(task.signal?.aborted).toBe(true);
    release.resolve();
    await w.runner.idle();
    expect(w.all('finish')).toEqual([]);
    expect(w.all('end')).toEqual([]);
});
it('holds an OK, stops the round and never asks the App twice', async () => {
    const w = world(async (task) => {
        await task.runTool('open_pr', {});
        expect(await task.permit(route)).toBe(false);
        await task.runTool('open_pr', {});
        return reply(task);
    });
    await w.go();
    expect(w.call).toHaveBeenCalledOnce();
    expect(w.all('check').filter(c => c.op === 'check' && c.action === 'model')).toHaveLength(1);
    expect(w.all('finish')).toEqual([]);
    expect(w.all('end')).toEqual([]);
    const continuation = world();
    continuation.state.run = { ...peer, effects: ['done'] };
    await continuation.go();
    expect(continuation.open).not.toHaveBeenCalled();
    expect(continuation.task.mock.calls[0][0].user).toContain('done');
});
it('refuses a revoked App or file at use time', async () => {
    const w = world(async (task) => {
        w.state.live = false;
        expect(await task.runTool('open_pr', {})).toContain('error');
        return reply(task);
    });
    await w.go();
    expect(w.call).not.toHaveBeenCalled();
    const file = world(async (task) => {
        file.state.live = false;
        expect(await task.runTool('read_work_file', { id: 'brief' })).toContain('error');
        return reply(task);
    });
    await file.go();
    expect(file.all('finish')).toEqual([]);
});
it('leaves temporary provider failure to Orbit and does not choose another key', async () => {
    for (const ended of ['failed', 'resting'] as const) {
        const w = world(async () => ({ ended, status: 503 }));
        await w.go();
        expect(w.all('retry')).toHaveLength(1);
        expect(w.task).toHaveBeenCalledOnce();
    }
    const permanent = world(async () => ({ ended: 'failed', status: 403 }));
    await permanent.go();
    expect(permanent.all('end')).toEqual([expect.objectContaining({ reason: 'provider_down' })]);
    expect(permanent.all('retry')).toEqual([]);
});
it('redelivers with one Matrix transaction in the starting DM only, checking the receipt every time', async () => {
    const w = world();
    w.state.run = null;
    w.state.notice = sent;
    w.say.mockRejectedValueOnce(new Error('lost acknowledgment'));
    await w.go();
    expect(w.all('delivered')).toHaveLength(0);
    await w.go();
    expect(w.say.mock.calls).toEqual(Array(2).fill(['mock', '@fig:test', 'Avocado', 'brick-work:work-fig', { room: '!owner:test' }]));
    expect(w.all('delivered')).toEqual([{ op: 'delivered', id: peer.id, claim: 'notice', eventId: '$result' }]);
    w.state.live = false;
    await w.go();
    expect(w.say).toHaveBeenCalledTimes(2);
});
it('never delivers a result to a changed target and uses the fresh decision when access changed', async () => {
    const w = world();
    w.state.run = null;
    w.state.notice = sent;
    for (const change of [{ id: 'x' }, { claim: 'x' }, { fromId: 'build' }, { roomId: '!other:test' }, { matrixUserId: '@other:test' }]) {
        w.command.mockResolvedValueOnce({ ok: true, run: null, notice: sent }).mockResolvedValueOnce({ ok: true, notice: { ...sent, ...change } });
        await w.go();
    }
    expect(w.say).not.toHaveBeenCalled();
    w.command
        .mockResolvedValueOnce({ ok: true, run: null, notice: sent })
        .mockResolvedValueOnce({ ok: true, notice: { ...sent, answer: null, reason: 'access', status: 'ended' } });
    await w.go();
    expect(w.say.mock.calls[0][2]).toBe('ended access');
    w.state.notice = { ...sent, answer: null, status: 'stopped', reason: 'stopped', effects: ['uncertain'] };
    await w.go();
    expect(w.say.mock.calls[1][2]).toBe('stopped stopped uncertain');
});
it('only accepts complete service responses and never forwards a rejected request body', async () => {
    const api = new WorkClient('https://orbit.test/', () => 'fig');
    const post = vi.spyOn(axios, 'post');
    for (const change of [{ fromId: 'build' }, { roomId: '' }, { roomId: [peer.roomId] }, { matrixUserId: '' }, { matrixUserId: [peer.matrixUserId] }, { files: [...peer.files, ...peer.files] }, { attempt: 0 }]) {
        post.mockResolvedValueOnce({ status: 200, data: { ok: true, run: { ...peer, ...change }, notice: null } });
        await expect(api.command({ op: 'claim' })).rejects.toThrow('unavailable');
    }
    post.mockResolvedValueOnce({ status: 409, data: { ok: true } });
    expect(await api.command({ op: 'claim' })).toEqual({ ok: false });
    post.mockRejectedValueOnce(new Error('secret'));
    await expect(api.command({ op: 'claim' })).rejects.toThrow('Work card service unavailable');
    post.mockResolvedValueOnce({ status: 200, data: { ok: true, run: peer, notice: sent } });
    expect(await api.command({ op: 'claim' })).toEqual({ ok: true, run: peer, notice: sent });
    expect(post).toHaveBeenCalledWith(
        'https://orbit.test/api/bricks/work-cards',
        { op: 'claim' },
        expect.objectContaining({ maxRedirects: 0, headers: expect.objectContaining({ Authorization: 'Bearer fig' }) })
    );
});
it('does not infer provenance if a worker offers no serving route', async () => {
    const command = vi.fn(async (input: WorkCommand) => (input.op === 'claim' ? { ok: true as const, run: peer, notice: null } : { ok: true as const }));
    const task = vi.fn(async (input: WorkTask) => {
        const allowed = await input.permit();
        return { ended: allowed ? ('final' as const) : ('not_permitted' as const) };
    });
    const fault = vi.fn();
    const runner = new BrickWorkRunner({
        api: { command },
        task,
        brick: async () => ({ name: 'Build', instructions: 'Check', providerId: 'declared', deleted: false }),
        apps: { open: async () => null },
        say: vi.fn(),
        describeEnd: vi.fn(),
        fault,
    });
    await runner.tick();
    await runner.idle();
    expect(fault).toHaveBeenCalledWith('missing_route');
    expect(command).toHaveBeenCalledWith(expect.objectContaining({ op: 'end', reason: 'dead_run' }));
    expect(command).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'model' }));
});
it('ends a thrown run and never promotes an earlier tool result to a reply', async () => {
    const w = world(async (input) => {
        await reply(input);
        throw Error('private');
    });
    await w.go();
    expect(w.all('end')).toEqual([expect.objectContaining({ reason: 'dead_run' })]);
    expect(w.all('finish')).toEqual([]);
});
it('uses the already authorized alternate when the platform resolved it', async () => {
    const alternate = { provider: 'shared', account: 'universe-ai', model: 'fennel', source: 'universe-ai' as const };
    const commands: WorkCommand[] = [];
    const runner = new BrickWorkRunner({
        api: {
            command: async (c) => {
                commands.push(c);
                return c.op === 'claim' ? { ok: true, run: peer, notice: null } : { ok: true };
            },
        },
        brick: async () => ({ name: 'Build', instructions: 'Check', providerId: 'personal', deleted: false }),
        apps: { open: async () => null },
        say: vi.fn(),
        describeEnd: vi.fn(),
        fault: vi.fn(),
        task: async (input) => {
            const served = { ...alternate, apiKeyEncrypted: 'private' };
            if (!(await input.permit(served))) throw Error();
            return reply(input);
        },
    });
    await runner.tick();
    await runner.idle();
    expect(commands.filter((c) => c.op === 'finish')).toEqual([expect.objectContaining({ route: alternate })]);
    expect(JSON.stringify(commands)).not.toContain('private');
});
