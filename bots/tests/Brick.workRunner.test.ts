import { describe, afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import { BrickWorkRunner, type WorkTask } from '../server/BrickWorkRunner';
import { RUN_ANSWER_MAX } from '../server/BrickAppAnswer';
import { MODEL_RUNS_AT_ONCE } from '../server/BrickRunner';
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
    userId: 'fig',
    toName: 'Build',
    ask: 'Check Settings only.',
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
    const state = { run: peer as WorkRun | null, notice: null as WorkNotice | null, live: true, waiting: false, appFault: null as 'unsure' | 'no_chat' | null };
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
    const open = vi.fn(async () => ({ definitions: [], has: (n: string): boolean => n === 'open_pr', call, waiting: () => state.waiting, fault: () => state.appFault }));
    const say = vi.fn(async (_from: string, _person: string, _text: string, _txn: string, _extra: { room: string; work: string }) => ({
        ok: true as const,
        eventId: '$result',
    }));
    const thrown: unknown[] = [];
    // The runner swallows round errors (the job simply fails), so a failed expect inside a round is re-thrown by `go` (other thrown errors are the point of some tests).
    const task = vi.fn(async (input: WorkTask) => {
        try {
            return await round(input);
        } catch (error) {
            if (error instanceof Error && error.name === 'AssertionError') thrown.push(error);
            throw error;
        }
    });
    const fault = vi.fn();
    const keep = vi.fn(async (..._kept: unknown[]) => undefined);
    const forgot = { happened: false, done: vi.fn() };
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
        keep,
        forgets: () => ({ happened: () => forgot.happened, done: forgot.done }),
        task: async (input) => ((await input.permit(route)) ? task(input) : { ended: 'not_permitted' }),
    });
    const all = (op: string) => commands.filter((c) => c.op === op);
    const go = async () => {
        await runner.tick();
        await runner.idle();
        if (thrown.length) throw thrown[0];
    };
    return { runner, go, command, commands, all, state, say, keep, task, call, open, fault, brick, forgot };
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
    ['brick_work_ask', {}, 'second_hop'],
    ['brick_work_stop', {}, 'scope'],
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
    expect(w.all('end')).toEqual([]);
    release.resolve();
    await w.runner.idle();
    expect(w.all('finish')).toEqual([]);
    // Only once the model task has settled: the run gives back its place in the shared AI
    expect(w.all('end')).toEqual([expect.objectContaining({ reason: 'dead_run' })]);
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
    expect(w.keep).not.toHaveBeenCalled();
    await w.go();
    expect(w.say.mock.calls).toEqual(Array(2).fill(['mock', '@fig:test', 'Avocado', 'brick-work:work-fig', { room: '!owner:test', work: 'work-fig' }]));
    expect(w.all('delivered')).toEqual([{ op: 'delivered', id: peer.id, claim: 'notice', eventId: '$result' }]);
    // Kept under the asking Brick and the owner, named by its request so it is kept once
    expect(w.keep.mock.calls[0].slice(0, 4)).toEqual(['mock', '@fig:test', 'fig', 'Avocado']);
    expect(w.keep.mock.calls[0][4]).toMatchObject({ work: peer.id });
    w.state.live = false;
    await w.go();
    expect(w.say).toHaveBeenCalledTimes(2);
});
it('has the answer kept before Orbit takes the receipt, so a worker that stops in between still owes neither', async () => {
    const w = world();
    w.state.run = null;
    w.state.notice = sent;
    const answer = w.command.getMockImplementation()!;
    w.command.mockImplementation(async (input) => (input.op === 'delivered' ? (w.commands.push(input), { ok: false }) : answer(input)));
    await w.go();
    expect(w.say).toHaveBeenCalledOnce();
    expect(w.all('delivered')).toHaveLength(1);
    expect(w.keep).toHaveBeenCalledOnce();
    const receipt = w.command.mock.invocationCallOrder[w.command.mock.calls.findIndex(([input]) => input.op === 'delivered')];
    expect(w.keep.mock.invocationCallOrder[0]).toBeLessThan(receipt);
    // The receipt did not get through: the watch is held for the next try
    expect(w.forgot.done).not.toHaveBeenCalled();
    w.command.mockImplementation(answer);
    await w.go();
    expect(w.forgot.done).toHaveBeenCalledOnce();
});
it('goes on looking for work and Stop while an outcome waits to be kept, and hands it over once', async () => {
    const w = world();
    w.state.run = null;
    w.state.notice = sent;
    const held = pending<undefined>();
    w.keep.mockImplementationOnce(() => held.promise);
    await w.runner.tick();
    await w.runner.tick();
    expect(w.all('claim')).toHaveLength(2);
    expect(w.say).toHaveBeenCalledOnce();
    expect(w.all('delivered')).toEqual([]);
    held.resolve(undefined);
    await w.runner.idle();
    expect(w.all('delivered')).toHaveLength(1);
});
it('sends no receipt for an answer it could not keep, so it is offered again', async () => {
    const w = world();
    w.state.run = null;
    w.state.notice = sent;
    w.keep.mockRejectedValueOnce(new Error('down'));
    await w.go();
    expect(w.all('delivered')).toEqual([]);
    expect(w.forgot.done).not.toHaveBeenCalled();
});
it('does not keep the outcome on a later try when a Forget arrived during an earlier one, or when Orbit says so', async () => {
    const w = world();
    w.state.run = null;
    w.state.notice = sent;
    const forgotten = () => (w.keep.mock.lastCall![4] as { unless: () => boolean }).unless();
    w.keep.mockRejectedValueOnce(new Error('down'));
    await w.go();
    expect(forgotten()).toBe(false);
    w.forgot.happened = true;
    await w.go();
    expect(forgotten()).toBe(true);
    // Another server, which watched nothing: Orbit's own word
    const other = world();
    other.state.run = null;
    other.state.notice = { ...sent, forgotten: true };
    await other.go();
    expect((other.keep.mock.lastCall![4] as { unless: () => boolean }).unless()).toBe(true);
    expect(other.say).toHaveBeenCalledOnce();
});
it('calls off what runs for a chat the owner cleared, and no other chat’s', async () => {
    const held = pending<never>();
    let signal: AbortSignal | undefined;
    const w = world(async (input) => {
        signal = input.signal;
        return held.promise;
    });
    await w.runner.tick();
    await vi.waitFor(() => expect(signal).toBeDefined());
    await w.runner.cleared('mock', '!other:test');
    await w.runner.cleared('build', '!owner:test');
    expect(signal!.aborted).toBe(false);
    await w.runner.cleared('mock', '!owner:test');
    expect(signal!.aborted).toBe(true);
    expect(w.all('cleared').at(-1)).toEqual({ op: 'cleared', fromId: 'mock', roomId: '!owner:test' });
    w.runner.stop();
});
it.each(['origin_gone', 'refused'])('settles an outcome whose chat is gone (%s), and does not offer it for ever', async (reason) => {
    const w = world();
    w.state.run = null;
    w.state.notice = sent;
    w.say.mockResolvedValue({ ok: false, reason } as never);
    await w.go();
    expect(w.all('cleared')).toEqual([{ op: 'cleared', fromId: 'mock', roomId: '!owner:test' }]);
    expect(w.all('delivered')).toEqual([]);
    expect(w.keep).not.toHaveBeenCalled();
    expect(w.fault).not.toHaveBeenCalled();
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
    for (const change of [{ fromId: 'build' }, { roomId: '' }, { roomId: [peer.roomId] }, { matrixUserId: '' }, { matrixUserId: [peer.matrixUserId] }, { files: [...peer.files, ...peer.files] }, { attempt: 0 }, { tries: 0 }]) {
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
it('never sends the service token over plain http to a public host, or to an address it cannot read', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true, run: null, notice: null } });
    for (const base of ['http://orbit.example.com', 'ftp://orbit.example.com', 'orbit', '']) {
        await expect(new WorkClient(base, () => 'fig').command({ op: 'claim' })).rejects.toThrow('Work card service unavailable');
    }
    expect(post).not.toHaveBeenCalled();
    for (const base of ['https://orbit.example.com', 'http://localhost:3000', 'http://admin:3000']) {
        expect(await new WorkClient(base, () => 'fig').command({ op: 'claim' })).toEqual({ ok: true, run: null, notice: null });
    }
    expect(post).toHaveBeenCalledTimes(3);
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
        keep: vi.fn(),
        forgets: () => ({ happened: () => false, done: vi.fn() }),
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
describe('the place in the shared AI of a run Orbit stopped', () => {
    const handBack = [expect.objectContaining({ op: 'end', reason: 'dead_run', claim: 'run-fig', toId: 'build' })];

    it('is given back once the model task has settled, never while it runs', async () => {
        let settle = () => {};
        const w = world(async (input) => {
            await new Promise<void>((resolve) => (settle = resolve));
            expect(input.signal?.aborted).toBe(true);
            return { ended: 'not_permitted' as const };
        });
        await w.runner.tick();
        await vi.waitFor(() => expect(w.task).toHaveBeenCalled());
        w.state.live = false;
        await w.runner.tick();
        expect(w.all('end')).toEqual([]);
        settle();
        await w.runner.idle();
        expect(w.all('end')).toEqual(handBack);
    });

    it('is given back when the answer is refused', async () => {
        const w = world();
        const answered = w.command.getMockImplementation()!;
        w.command.mockImplementation(async (input) => (input.op === 'finish' ? (w.commands.push(input), { ok: false }) : answered(input)));
        await w.go();
        expect(w.all('end')).toEqual(handBack);
    });

    it.each(['the check does not get through', 'this server is stopping'])('is not given back when %s', async (why) => {
        let settle = () => {};
        const w = world(async () => {
            await new Promise<void>((resolve) => (settle = resolve));
            return { ended: 'not_permitted' as const };
        });
        await w.runner.tick();
        await vi.waitFor(() => expect(w.task).toHaveBeenCalled());
        if (why === 'this server is stopping') {
            w.state.live = false;
            await w.runner.tick();
            w.runner.stop();
        } else {
            w.command.mockRejectedValueOnce(new Error('down'));
            await w.runner.tick();
        }
        settle();
        await w.runner.idle();
        expect(w.all('end')).toEqual([]);
    });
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
        keep: vi.fn(),
        forgets: () => ({ happened: () => false, done: vi.fn() }),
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

it('wakes nothing for a Brick that was deleted', async () => {
    const w = world();
    w.brick.mockResolvedValueOnce({ name: 'Build', instructions: 'Review.', providerId: 'build-key', deleted: true });
    await w.go();
    expect(w.task).not.toHaveBeenCalled();
    expect(w.all('end')).toEqual([expect.objectContaining({ reason: 'access' })]);
});

it('hides a secret in a file it reads, in the answer it saves and in the message it delivers', async () => {
    const secret = 'password: synthetic481x';
    const w = world(async (input) => {
        expect(await input.runTool('read_work_file', { id: 'brief' })).not.toContain('synthetic481x');
        await input.runTool(input.final, { answer: 'Done. ' + secret });
        return { ended: 'final' as const };
    });
    w.state.run = { ...peer, files: [{ id: 'brief', name: 'brief.txt', text: 'Notes ' + secret }] };
    await w.go();
    const [finished] = w.all('finish');
    expect(finished).toMatchObject({ op: 'finish' });
    expect(JSON.stringify(finished)).not.toContain('synthetic481x');
    const delivery = world();
    delivery.state.run = null;
    delivery.state.notice = { ...sent, answer: 'Result ' + secret };
    await delivery.go();
    expect(delivery.say.mock.calls[0][2]).not.toContain('synthetic481x');
    expect(delivery.say.mock.calls[0][2]).toContain('Result');
});

it('refuses an answer when Orbit no longer allows it at the moment it is given', async () => {
    let given = '';
    const w = world(async (input) => {
        w.state.live = false;
        given = await input.runTool(input.final, { answer: 'Too late' });
        return { ended: 'final' as const };
    });
    await w.go();
    expect(given).toContain('error');
    expect(w.all('finish')).toEqual([]);
});

it('ends a job whose App call neither asked for an OK nor failed', async () => {
    const w = world(async (input) => {
        expect(await input.runTool('open_pr', {})).toBe('{"ok":true}');
        return reply(input);
    });
    w.call.mockImplementationOnce(async () => '{"ok":true}');
    await w.go();
    expect(w.all('end')).toEqual([expect.objectContaining({ reason: 'scope' })]);
});

it.each([
    ['a chat or card that did not answer', 'unsure' as const, 1, 'retry', undefined],
    ['the same on the last try', 'unsure' as const, 3, 'end', 'dead_run'],
    ['no chat to show the card in', 'no_chat' as const, 1, 'end', 'access'],
])('never calls %s a step outside the ask', async (_case, appFault, attempt, op, reason) => {
    const w = world(async (input) => {
        await input.runTool('open_pr', {});
        expect(await input.permit(route)).toBe(false);
        return { ended: 'not_permitted' as const };
    });
    w.state.run = { ...peer, attempt };
    w.state.appFault = appFault;
    w.call.mockImplementationOnce(async () => '{"error":"not shown"}');
    await w.go();
    const closing = w.commands.filter((c) => c.op === 'end' || c.op === 'retry' || c.op === 'finish');
    expect(closing).toEqual([expect.objectContaining(reason ? { op, reason } : { op })]);
});

it.each([
    ['its first try after the step is tried again', 1, 'retry'],
    ['its last try after the step ends it', 3, 'end'],
])('counts the tries of a job that went on after an approved step from there: %s', async (_case, tries, op) => {
    const w = world(async (input) => {
        await input.runTool('open_pr', {});
        return { ended: 'not_permitted' as const };
    });
    w.state.run = { ...peer, attempt: 3 + tries, tries };
    w.state.appFault = 'unsure';
    w.call.mockImplementationOnce(async () => '{"error":"not shown"}');
    await w.go();
    expect(w.commands.filter((c) => c.op === 'end' || c.op === 'retry' || c.op === 'finish')).toEqual([expect.objectContaining({ op })]);
});

it('goes on after a ready-made App lookup, so the model can ask for the step it found', async () => {
    const w = world(async (input) => {
        expect(await input.runTool('COMPOSIO_SEARCH_TOOLS', {})).toBe('{"tools":[]}');
        return reply(input);
    });
    w.open.mockResolvedValueOnce({ definitions: [], has: () => true, call: vi.fn(async () => '{"tools":[]}'), waiting: () => false, fault: () => null });
    await w.go();
    expect(w.all('end')).toEqual([]);
    expect(w.all('finish')).toHaveLength(1);
});

it('cuts a very long answer to what a chat can carry and says so', async () => {
    const w = world(async (input) => {
        await input.runTool(input.final, { answer: 'x'.repeat(RUN_ANSWER_MAX * 3) });
        return { ended: 'final' as const };
    });
    await w.go();
    const [finished] = w.all('finish');
    const { answer } = finished as { answer: string };
    expect(answer.length).toBeLessThan(RUN_ANSWER_MAX + 400);
    expect(answer).toMatch(/Only the first/);
});

it('claims nothing new while it holds as many jobs as the other Brick runs do, and claims again as one ends', async () => {
    const gates = Array.from({ length: MODEL_RUNS_AT_ONCE + 1 }, () => pending<void>());
    let began = 0;
    const w = world(async (input) => {
        const mine = gates[began++];
        await mine.promise;
        return reply(input);
    });
    for (let i = 0; i < MODEL_RUNS_AT_ONCE; i++) {
        w.state.run = { ...peer, id: 'job-' + i, claim: 'claim-' + i };
        await w.runner.tick();
    }
    await vi.waitFor(() => expect(began).toBe(MODEL_RUNS_AT_ONCE));
    expect(w.all('claim')).toHaveLength(MODEL_RUNS_AT_ONCE);
    // Full: a poll still checks the jobs it holds, but claims nothing
    w.state.run = { ...peer, id: 'job-extra', claim: 'claim-extra' };
    await w.runner.tick();
    await w.runner.tick();
    expect(w.all('claim')).toHaveLength(MODEL_RUNS_AT_ONCE);
    expect(w.all('check').length).toBeGreaterThan(MODEL_RUNS_AT_ONCE);
    expect(began).toBe(MODEL_RUNS_AT_ONCE);
    gates[0].resolve();
    await vi.waitFor(async () => {
        await w.runner.tick();
        expect(began).toBe(MODEL_RUNS_AT_ONCE + 1);
    });
    expect(w.all('claim').length).toBeGreaterThan(MODEL_RUNS_AT_ONCE);
    for (const gate of gates) gate.resolve();
    await w.runner.idle();
    w.runner.stop();
});

it('still reaches a held job with Stop while it is full', async () => {
    const gate = pending<void>();
    let began = 0;
    const signals: AbortSignal[] = [];
    const w = world(async (input) => {
        began++;
        signals.push(input.signal as AbortSignal);
        await gate.promise;
        return reply(input);
    });
    for (let i = 0; i < MODEL_RUNS_AT_ONCE; i++) {
        w.state.run = { ...peer, id: 'job-' + i, claim: 'claim-' + i };
        await w.runner.tick();
    }
    await vi.waitFor(() => expect(began).toBe(MODEL_RUNS_AT_ONCE));
    w.state.live = false;
    await w.runner.tick();
    expect(signals.map((signal) => signal.aborted)).toEqual(Array(MODEL_RUNS_AT_ONCE).fill(true));
    gate.resolve();
    await w.runner.idle();
    expect(w.all('finish')).toEqual([]);
});

it('ends a job whose model cannot use tools instead of retrying it on every lease', async () => {
    for (const refusal of ['model cannot use tools', 'model cannot use tools; fields: tools']) {
        const w = world(async () => ({ ended: 'failed' as const, refusal }));
        await w.go();
        expect(w.all('retry'), refusal).toEqual([]);
        expect(w.all('end'), refusal).toEqual([expect.objectContaining({ reason: 'provider_down' })]);
    }
});

it('tries again after any other failure without a status, whatever refusal text it carries', async () => {
    // A timeout, a dropped connection or a broken stream carries "kind not recognised"; a busy provider says so without a status
    for (const refusal of ['kind not recognised', 'kind not recognised; fields: stream', 'busy or rate limited', 'too long for the model', 'tools not supported', 'key rejected', 'model not found for this key']) {
        const w = world(async () => ({ ended: 'failed' as const, refusal }));
        await w.go();
        expect(w.all('retry'), refusal).toHaveLength(1);
        expect(w.all('end'), refusal).toEqual([]);
    }
    const none = world(async () => ({ ended: 'failed' as const }));
    await none.go();
    expect(none.all('retry')).toHaveLength(1);
    // Only a failure is ended for it: a resting Brick is still tried again
    const resting = world(async () => ({ ended: 'resting' as const, refusal: 'model cannot use tools' }));
    await resting.go();
    expect(resting.all('retry')).toHaveLength(1);
    // A status that can pass is tried again even with the words
    const flaky = world(async () => ({ ended: 'failed' as const, status: 503, refusal: 'model cannot use tools' }));
    await flaky.go();
    expect(flaky.all('retry')).toHaveLength(1);
    expect(flaky.all('end')).toEqual([]);
});

it('never runs a job again when a call of it was not confirmed counted', async () => {
    const w = world(async () => ({ ended: 'uncounted' }));
    await w.go();
    expect(w.all('retry')).toEqual([]);
    expect(w.all('end')).toEqual([expect.objectContaining({ reason: 'dead_run' })]);
});

it('takes the answer of the last reply: giving it asks for no further model call', async () => {
    const w = world(async (input) => {
        expect(await input.beforeTool?.()).toBe(true);
        return reply(input);
    });
    await w.go();
    expect(w.all('check').filter((c) => c.op === 'check' && c.action === 'model')).toHaveLength(1);
    expect(w.all('finish')).toHaveLength(1);
});
