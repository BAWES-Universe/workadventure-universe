import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { bringFailureWhy, copiesLines, continuePrompt, createComputerRunner, jobPrompt, resumedPrompt, runnerOrbitFor, type BringAnswer, type RunnableJob, type RunnerEvent, type RunnerOrbit, type TurnOpened } from '../server/ComputerRunner';

const RELAY = 'https://bot-server.example.test';
const quiet = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
const instantly = async () => undefined;
const FILE_JOB: RunnableJob = { jobId: 'job-1', botId: 'brick-1', title: 'Check the budget', brief: 'Look for mistakes', writes: true, hasTurn: false, files: ['Budget 2019.xlsx'] };
const PATH = 'Inputs/job-1/Budget 2019.xlsx';
const finishWords = (words: string): TurnOpened => ({
    ok: true,
    events: (async function* () {
        const events: RunnerEvent[] = [{ type: 'created', id: 'r', sessionId: 's' }, { type: 'text', text: words }, { type: 'completed', outputText: words, usage: null }];
        for (const event of events) yield event;
    })(),
});

/** An Orbit that answers `bring` as scripted and records what the runner asked. */
function orbitWith(bringAnswers: Array<BringAnswer | Error | ((links?: Record<string, string>) => BringAnswer)>, extra: Partial<RunnerOrbit> = {}) {
    const seen = { turns: [] as string[], brings: [] as Array<Record<string, string> | undefined>, actions: [] as Array<Record<string, unknown>>, prepares: 0 };
    const orbit: RunnerOrbit = {
        running: async () => [FILE_JOB],
        job: async () => ({ status: 'running', control: 'brick' }),
        action: async (_botId, _jobId, body) => {
            seen.actions.push(body);
            return body.action === 'renew' ? { ok: true, renewInSeconds: 240 } : { ok: true };
        },
        prepare: async () => {
            seen.prepares++;
            return { ok: true };
        },
        bring: async (_jobId, more) => {
            seen.brings.push(more?.links);
            const next = bringAnswers.shift();
            if (!next) throw new Error('nobody scripted this bring');
            if (next instanceof Error) throw next;
            return typeof next === 'function' ? next(more?.links) : next;
        },
        turn: async (_jobId, input) => {
            seen.turns.push(input);
            return finishWords('Done. [[done]]');
        },
        stream: async () => finishWords('Done. [[done]]'),
        cancel: async () => undefined,
        ...extra,
    };
    return { orbit, seen };
}

const run = async (orbit: RunnerOrbit, job: RunnableJob = FILE_JOB, fileLink?: (store: { bucket: string; fileId: string } | { url: string }) => Promise<string | null>) => {
    const runner = createComputerRunner({ orbit, relayUrl: RELAY, sleep: instantly, log: quiet, timing: { waitMs: 0, progressMs: 0, reconnectMs: [0, 0], prepareMs: [0, 0] }, ...(fileLink ? { fileLink } : {}) });
    orbit.running = async () => [job];
    await runner.tick();
    await runner.idle();
};
const finishes = (seen: { actions: Array<Record<string, unknown>> }) => seen.actions.filter((a) => a.action === 'finish');

const PENDING: BringAnswer = { ok: true, ready: [], pending: [{ id: 'row1', name: 'Budget 2019.xlsx', bytes: 1000, store: { bucket: 'chat', fileId: 'abc' } }] };
const COPIED: BringAnswer = { ok: true, ready: [{ name: 'Budget 2019.xlsx', path: PATH }], pending: [] };

describe('the words about a file the person brought', () => {
    it('names where the file is, says it is a copy removed at the end, to read and never run it', () => {
        const lines = copiesLines([{ name: 'Budget 2019.xlsx', path: PATH }]).join('\n');
        expect(lines).toContain(PATH);
        expect(lines).toMatch(/copy kept only for this job/);
        expect(lines).toMatch(/removed when the job ends/);
        expect(lines).toMatch(/never run it/);
        expect(copiesLines([{ name: 'a', path: 'Inputs/j/a' }, { name: 'b', path: 'Inputs/j/b' }]).join('\n')).toMatch(/files for this job/);
    });

    it('adds nothing for a job without a file: the first words are exactly what they were', () => {
        expect(copiesLines(undefined)).toEqual([]);
        expect(copiesLines([])).toEqual([]);
        const plain = { jobId: 'job-1', title: 'T', brief: 'B', writes: true };
        expect(jobPrompt({ ...plain, copies: [] })).toBe(jobPrompt(plain));
    });

    it('is in the first words of a new job, of a try again and of a job carried on after a pause', () => {
        const job = { jobId: 'job-1', title: 'T', brief: null, writes: true, copies: [{ name: 'x', path: PATH }] };
        expect(jobPrompt(job)).toContain(PATH);
        expect(continuePrompt({ ...job, continuesJobId: 'job-0' })).toContain(PATH);
        expect(resumedPrompt(job)).toContain(PATH);
    });

    it('says why a file did not get there in plain words, with its name cut to one short line', () => {
        expect(bringFailureWhy('Budget.xlsx', 'gone')).toBe("Budget.xlsx was removed before the job could start. The job didn't start, you weren't charged.");
        expect(bringFailureWhy('Budget.xlsx', 'not_yours')).toContain('no longer yours');
        expect(bringFailureWhy('Budget.xlsx', 'size')).toContain('changed while it was being copied');
        for (const code of ['link', 'machine', 'download', 'folder']) expect(bringFailureWhy('Budget.xlsx', code)).toContain("I couldn't put Budget.xlsx on the computer.");
        const odd = bringFailureWhy('a\nb' + String.fromCharCode(0x2028) + 'c' + 'x'.repeat(200), 'download');
        expect(odd).not.toMatch(new RegExp('[\\n' + String.fromCharCode(0x2028) + ']'));
        expect(odd.length).toBeLessThan(160);
        // direction marks cannot turn the line around
        const marks = bringFailureWhy('a' + String.fromCharCode(0x202e) + 'b' + String.fromCharCode(0x200f) + 'c' + String.fromCharCode(0x2066) + 'd', 'gone');
        expect(marks).not.toMatch(new RegExp('[' + String.fromCharCode(0x202e, 0x200f, 0x2066) + ']'));
        // a job that had begun was stopped, it is never said that it did not start
        expect(bringFailureWhy('a.xlsx', 'gone', true)).toBe('a.xlsx was removed. The job was stopped.');
    });
});

describe('a job started with a file the person brought', () => {
    it('has the file copied onto the computer with a fresh link, and the agent’s first words say where it is', async () => {
        const { orbit, seen } = orbitWith([PENDING, (links) => (links?.row1 ? COPIED : { ok: false, reason: 'failed' })]);
        const link = vi.fn(async () => 'https://files.example.test/signed?x=1&y=2');
        await run(orbit, FILE_JOB, link);
        expect(link).toHaveBeenCalledWith({ bucket: 'chat', fileId: 'abc' });
        // asked once for the list (no links), then once with the link for the row
        expect(seen.brings).toEqual([undefined, { row1: 'https://files.example.test/signed?x=1&y=2' }]);
        expect(seen.turns).toHaveLength(1);
        expect(seen.turns[0]).toContain(PATH);
        expect(seen.turns[0]).toContain('Check the budget');
        // the link is never in the agent's words
        expect(seen.turns[0]).not.toContain('files.example.test');
        expect(finishes(seen)).toMatchObject([{ outcome: 'done' }]);
    });

    it('makes no link when Orbit says the file is already there (the runner took the job up again)', async () => {
        const { orbit, seen } = orbitWith([COPIED]);
        const link = vi.fn(async () => 'https://x.example.test/a');
        await run(orbit, FILE_JOB, link);
        expect(link).not.toHaveBeenCalled();
        expect(seen.brings).toEqual([undefined]);
        expect(seen.turns[0]).toContain(PATH);
    });

    it('never asks about files for a job without one', async () => {
        const { orbit, seen } = orbitWith([]);
        await run(orbit, { ...FILE_JOB, files: undefined });
        expect(seen.brings).toEqual([]);
        expect(seen.turns[0]).not.toContain('Inputs/');
    });

    it('looks again, copies nothing, once the agent has had its first turn (it was told where the file is)', async () => {
        const { orbit, seen } = orbitWith([COPIED]);
        const link = vi.fn(async () => 'https://x.example.test/a');
        await run(orbit, { ...FILE_JOB, hasTurn: true }, link);
        // one look without links, never a link made
        expect(seen.brings).toEqual([undefined]);
        expect(link).not.toHaveBeenCalled();
        expect(finishes(seen)).not.toMatchObject([{ outcome: 'failed' }]);
    });

    it('stops a job that already had a turn when its copy is gone from the computer: nothing is copied, and it is not said that it did not start', async () => {
        const { orbit, seen } = orbitWith([PENDING]);
        const link = vi.fn(async () => 'https://x.example.test/a');
        await run(orbit, { ...FILE_JOB, hasTurn: true }, link);
        expect(link).not.toHaveBeenCalled();
        expect(seen.brings).toEqual([undefined]);
        expect(seen.turns).toEqual([]);
        const [end] = finishes(seen);
        expect(end).toMatchObject({ outcome: 'failed', cause: 'ours' });
        expect(String(end.why)).toContain('The job was stopped.');
        expect(String(end.why)).not.toContain("didn't start");
    });

    it('stops a job that already had a turn when Orbit finds the file removed', async () => {
        const { orbit, seen } = orbitWith([{ ok: false, reason: 'file_failed', file: 'Budget 2019.xlsx', why: 'gone' }]);
        await run(orbit, { ...FILE_JOB, hasTurn: true });
        expect(seen.turns).toEqual([]);
        expect(String(finishes(seen)[0].why)).toBe('Budget 2019.xlsx was removed. The job was stopped.');
    });

    it('waits for a copy that is running (asks without links) and never makes a second copy', async () => {
        const COPYING: BringAnswer = { ok: true, ready: [], pending: [], copying: ['Budget 2019.xlsx'] };
        const { orbit, seen } = orbitWith([PENDING, COPYING, COPYING, COPIED]);
        const link = vi.fn(async () => 'https://x.example.test/a');
        await run(orbit, FILE_JOB, link);
        // the first ask lists the file; the ask with the link answers "copying"; the two after carry no links
        expect(seen.brings).toEqual([undefined, { row1: 'https://x.example.test/a' }, undefined, undefined]);
        expect(link).toHaveBeenCalledTimes(1);
        expect(seen.turns[0]).toContain(PATH);
    });

    it('looks at how the copy went (never sends the links again) when the ask with the links came back as a failure, such as a gateway 504', async () => {
        const { orbit, seen } = orbitWith([PENDING, { ok: false, reason: 'failed' }, COPIED]);
        const link = vi.fn(async () => 'https://x.example.test/a');
        await run(orbit, FILE_JOB, link);
        expect(seen.brings).toEqual([undefined, { row1: 'https://x.example.test/a' }, undefined]);
        expect(link).toHaveBeenCalledTimes(1);
        expect(seen.turns).toHaveLength(1);
        expect(seen.turns[0]).toContain(PATH);
        expect(finishes(seen)).toMatchObject([{ outcome: 'done' }]);
    });

    it('looks at the files again when the job was stopped by a check and the stop was refused as stale (the check is not counted as made)', async () => {
        let refused = false;
        const { orbit, seen } = orbitWith([{ ok: false, reason: 'file_failed', file: 'Budget 2019.xlsx', why: 'gone' }, COPIED], {
            action: async (_botId, _jobId, body) => {
                seen.actions.push(body);
                if (body.action === 'finish' && !refused) {
                    refused = true;
                    return { ok: false, reason: 'stale' };
                }
                return body.action === 'renew' ? { ok: true, renewInSeconds: 240 } : { ok: true };
            },
        });
        await run(orbit, { ...FILE_JOB, hasTurn: true });
        // the check ran twice: no turn went to the agent before a check had succeeded
        expect(seen.brings).toEqual([undefined, undefined]);
        expect(seen.turns).toHaveLength(1);
    });

    it('asks again when Orbit answers `not_running` for a job that is still on (it just took a file off the computer): the job goes on', async () => {
        const { orbit, seen } = orbitWith([{ ok: false, reason: 'not_running' }, COPIED]);
        await run(orbit, { ...FILE_JOB, hasTurn: true });
        expect(seen.brings).toEqual([undefined, undefined]);
        // The job was carried on to its end: the one finish is `done`, nothing failed
        expect(finishes(seen)).toMatchObject([{ outcome: 'done' }]);
    });

    it('does not send the links again when the answer to the ask with them is lost: it asks how the copy went', async () => {
        const { orbit, seen } = orbitWith([PENDING, new Error('timed out'), COPIED]);
        const link = vi.fn(async () => 'https://x.example.test/a');
        await run(orbit, FILE_JOB, link);
        expect(seen.brings).toEqual([undefined, { row1: 'https://x.example.test/a' }, undefined]);
        expect(link).toHaveBeenCalledTimes(1);
        expect(seen.turns[0]).toContain(PATH);
    });

    it('ends the job before it starts when the copy is still not on the computer after the one ask with links', async () => {
        const { orbit, seen } = orbitWith([PENDING, new Error('timed out'), PENDING]);
        await run(orbit, FILE_JOB, async () => 'https://x.example.test/a');
        expect(seen.brings.filter((links) => links)).toHaveLength(1);
        expect(seen.turns).toEqual([]);
        expect(String(finishes(seen)[0].why)).toContain("I couldn't put Budget 2019.xlsx on the computer");
    });

    it('ends the job before it starts when a copy keeps running past the time Orbit gives it', async () => {
        const COPYING: BringAnswer = { ok: true, ready: [], pending: [], copying: ['Budget 2019.xlsx'] };
        const many = Array.from({ length: 50 }, () => COPYING);
        const { orbit, seen } = orbitWith(many);
        const runner = createComputerRunner({ orbit, relayUrl: RELAY, sleep: instantly, log: quiet, timing: { waitMs: 0, progressMs: 0, reconnectMs: [0, 0], prepareMs: [0, 0], bringPollMs: 0, bringWaitMs: 5 } });
        orbit.running = async () => [FILE_JOB];
        await runner.tick();
        await runner.idle();
        expect(seen.turns).toEqual([]);
        expect(String(finishes(seen)[0].why)).toContain("I couldn't put Budget 2019.xlsx on the computer");
    });

    it('names the file the job was started with when Orbit cannot be reached at all', async () => {
        const { orbit, seen } = orbitWith([new Error('down'), new Error('down'), new Error('down')]);
        await run(orbit, FILE_JOB, async () => 'https://x.example.test/a');
        expect(String(finishes(seen)[0].why)).toContain("I couldn't put Budget 2019.xlsx on the computer");
    });

    it('ends the job BEFORE it starts when no link can be made, naming the file; no turn is sent', async () => {
        const { orbit, seen } = orbitWith([PENDING]);
        await run(orbit, FILE_JOB, async () => null);
        expect(seen.turns).toEqual([]);
        const [end] = finishes(seen);
        expect(end).toMatchObject({ outcome: 'failed', cause: 'ours' });
        expect(String(end.why)).toContain("I couldn't put Budget 2019.xlsx on the computer");
        expect(String(end.why)).toContain("you weren't charged");
    });

    it('ends the job before it starts when there is no way to make a link at all', async () => {
        const { orbit, seen } = orbitWith([PENDING]);
        await run(orbit, FILE_JOB);
        expect(seen.turns).toEqual([]);
        expect(finishes(seen)).toMatchObject([{ outcome: 'failed', cause: 'ours' }]);
    });

    it('says the file was removed when Orbit found it gone, and sends no turn', async () => {
        const { orbit, seen } = orbitWith([{ ok: false, reason: 'file_failed', file: 'Budget 2019.xlsx', why: 'gone' }]);
        await run(orbit, FILE_JOB, async () => 'https://x.example.test/a');
        expect(seen.turns).toEqual([]);
        expect(String(finishes(seen)[0].why)).toContain('was removed before the job could start');
    });

    it('ends it with the copy’s own reason when the download failed on the computer', async () => {
        const { orbit, seen } = orbitWith([PENDING, { ok: false, reason: 'file_failed', file: 'Budget 2019.xlsx', why: 'size' }]);
        await run(orbit, FILE_JOB, async () => 'https://x.example.test/a');
        expect(seen.turns).toEqual([]);
        expect(String(finishes(seen)[0].why)).toContain('changed while it was being copied');
    });

    it('tries again when Orbit could not be reached, then goes on', async () => {
        const { orbit, seen } = orbitWith([new Error('down'), PENDING, COPIED]);
        await run(orbit, FILE_JOB, async () => 'https://x.example.test/a');
        expect(seen.turns).toHaveLength(1);
        expect(seen.turns[0]).toContain(PATH);
    });

    it('ends it before it starts when Orbit never answers', async () => {
        const { orbit, seen } = orbitWith([new Error('down'), new Error('down'), new Error('down')]);
        await run(orbit, FILE_JOB, async () => 'https://x.example.test/a');
        expect(seen.turns).toEqual([]);
        expect(finishes(seen)).toMatchObject([{ outcome: 'failed', cause: 'ours' }]);
    });

    it('ends nothing and sends nothing when another worker owns the job', async () => {
        const { orbit, seen } = orbitWith([{ ok: false, reason: 'superseded' }]);
        await run(orbit, FILE_JOB, async () => 'https://x.example.test/a');
        expect(seen.turns).toEqual([]);
        expect(finishes(seen)).toEqual([]);
    });

    it('fails the job (never works without the file) on an Orbit that cannot bring files', async () => {
        const { orbit, seen } = orbitWith([]);
        delete orbit.bring;
        await run(orbit, FILE_JOB, async () => 'https://x.example.test/a');
        expect(seen.turns).toEqual([]);
        expect(finishes(seen)).toMatchObject([{ outcome: 'failed' }]);
    });
});

describe('the bot server’s call to Orbit for a file', () => {
    const adminWith = (status: number, data: Record<string, unknown>) => ({
        computerRunningJobs: vi.fn(),
        getComputerJob: vi.fn(),
        computerJobAction: vi.fn(),
        computerOpenTurn: vi.fn(),
        computerBroker: vi.fn(async () => ({ status, data })),
    });

    it('reads the list of files still to copy and the ones already there', async () => {
        const admin = adminWith(200, { ok: true, ready: [{ name: 'a', path: 'Inputs/j/a' }, { nope: 1 }], pending: [{ id: 'r', name: 'b', bytes: 5, store: { bucket: 'x', fileId: 'y' } }, { id: 'q', name: 'c', bytes: 6, store: { url: 'https://h/z' } }, { id: 3 }] });
        const answer = await runnerOrbitFor(admin as never).bring!('j', { epoch: 2, links: { r: 'https://l' } });
        // the call that carries links waits for Orbit's copy (long limit); one without links has the usual one
        expect(admin.computerBroker).toHaveBeenCalledWith('j', 'bring', { epoch: 2, links: { r: 'https://l' } }, 270_000);
        expect(answer).toEqual({ ok: true, ready: [{ name: 'a', path: 'Inputs/j/a' }], copying: [], pending: [{ id: 'r', name: 'b', bytes: 5, store: { bucket: 'x', fileId: 'y' } }, { id: 'q', name: 'c', bytes: 6, store: { url: 'https://h/z' } }] });
    });

    it('reads the files being copied, and asks without links with the usual wait', async () => {
        const admin = adminWith(200, { ok: true, ready: [], pending: [], copying: ['a.xlsx', 7] });
        const answer = await runnerOrbitFor(admin as never).bring!('j', { epoch: 2 });
        expect(admin.computerBroker).toHaveBeenCalledWith('j', 'bring', { epoch: 2 }, undefined);
        expect(answer).toEqual({ ok: true, ready: [], pending: [], copying: ['a.xlsx'] });
    });

    it('reads a failed copy as an answer, and another worker’s claim as superseded', async () => {
        expect(await runnerOrbitFor(adminWith(200, { ok: false, reason: 'file_failed', file: 'a', why: 'gone' }) as never).bring!('j')).toEqual({ ok: false, reason: 'file_failed', file: 'a', why: 'gone' });
        expect(await runnerOrbitFor(adminWith(409, { reason: 'stale', run: 'superseded' }) as never).bring!('j')).toEqual({ ok: false, reason: 'superseded' });
        expect(await runnerOrbitFor(adminWith(500, {}) as never).bring!('j')).toEqual({ ok: false, reason: 'failed' });
        expect(await runnerOrbitFor(adminWith(409, { reason: 'taken_over' }) as never).bring!('j')).toEqual({ ok: false, reason: 'taken_over' });
    });
});

describe('a file the person gave a job that is already running', () => {
    const NOTED: RunnableJob = { ...FILE_JOB, files: undefined };
    const withNote = (bringAnswers: Parameters<typeof orbitWith>[0]) =>
        orbitWith(bringAnswers, { job: async () => ({ status: 'running', control: 'brick', notes: [{ seq: 1, text: 'use this song' }] }) });
    const ADDED_PENDING: BringAnswer = { ok: true, ready: [], pending: [{ id: 'row2', name: 'song.mp3', bytes: 5, store: { bucket: 'chat', fileId: 'song' }, added: true }] };
    const ADDED_COPIED: BringAnswer = { ok: true, ready: [{ name: 'song.mp3', path: 'Inputs/job-1/song.mp3' }], pending: [] };
    const link = async () => 'https://files.example.test/signed';

    it('is on the computer before the agent reads the message, and the agent is told where', async () => {
        const { orbit, seen } = withNote([ADDED_PENDING, ADDED_COPIED]);
        await run(orbit, NOTED, link);
        expect(seen.brings).toEqual([undefined, { row2: 'https://files.example.test/signed' }]);
        expect(seen.turns[0]).toContain('use this song');
        expect(seen.turns[0]).toContain('Inputs/job-1/song.mp3');
        expect(finishes(seen)).toMatchObject([{ outcome: 'done' }]);
    });

    it('that cannot be copied is left out: the job goes on and the agent is told it does not have it', async () => {
        const { orbit, seen } = withNote([{ ok: false, reason: 'file_failed', file: 'song.mp3', why: 'gone', added: true }, { ok: true, ready: [], pending: [] }]);
        await run(orbit, NOTED, link);
        expect(seen.turns[0]).toContain('could not be put on the computer (song.mp3)');
        expect(seen.turns[0]).toContain('use this song');
        expect(finishes(seen)).toMatchObject([{ outcome: 'done' }]);
    });

    it('with no link for it is left out the same way, never ending the job', async () => {
        const { orbit, seen } = withNote([ADDED_PENDING]);
        await run(orbit, NOTED, async () => null);
        expect(seen.turns[0]).toContain('could not be put on the computer (song.mp3)');
        expect(finishes(seen)).toMatchObject([{ outcome: 'done' }]);
    });

    it('when Orbit cannot say what files the job has, the job goes on and the agent is told one may be missing', async () => {
        const { orbit, seen } = withNote([{ ok: false, reason: 'failed' }]);
        await run(orbit, NOTED, link);
        expect(seen.turns[0]).toContain('could not be put on the computer');
        expect(finishes(seen)).toMatchObject([{ outcome: 'done' }]);
    });

    it('is copied even for a job that already had a turn (only a lost starting file stops it)', async () => {
        const { orbit, seen } = withNote([{ ok: true, ready: [], pending: [] }, ADDED_PENDING, ADDED_COPIED]);
        await run(orbit, { ...NOTED, hasTurn: true, files: ['old.txt'] }, link);
        expect(seen.turns.join('\n')).toContain('Inputs/job-1/song.mp3');
    });

    it('whose copy is still running when the time is up is left out: the job goes on', async () => {
        const COPYING: BringAnswer = { ok: true, ready: [], pending: [], copying: ['song.mp3'], copyingAdded: ['song.mp3'] };
        const { orbit, seen } = withNote([COPYING]);
        const runner = createComputerRunner({ orbit, relayUrl: RELAY, sleep: instantly, log: quiet, timing: { waitMs: 0, progressMs: 0, reconnectMs: [0, 0], prepareMs: [0, 0], bringPollMs: 0, bringWaitMs: 0 } });
        orbit.running = async () => [NOTED];
        await runner.tick();
        await runner.idle();
        expect(seen.turns[0]).toContain('could not be put on the computer (song.mp3)');
        expect(finishes(seen)).toMatchObject([{ outcome: 'done' }]);
    });

    it('that Orbit names as never copied is told to the agent (an answer that was lost loses nothing)', async () => {
        const { orbit, seen } = withNote([{ ok: true, ready: [], pending: [], skipped: ['song.mp3'] }]);
        await run(orbit, NOTED, link);
        expect(seen.turns[0]).toContain('could not be put on the computer (song.mp3)');
    });

    it('copied by the look a job taken up again makes: its place goes with the next words', async () => {
        const HEARD: BringAnswer = { ok: true, ready: [{ name: 'song.mp3', path: 'Inputs/job-1/song.mp3', added: true }], pending: [] };
        const { orbit, seen } = withNote([ADDED_PENDING, HEARD, HEARD]);
        await run(orbit, { ...NOTED, hasTurn: true, files: ['song.mp3'] }, link);
        expect(seen.turns.join('\n').split('Inputs/job-1/song.mp3')).toHaveLength(2);
    });

    it('a file whose one ask with a link did not copy it is not linked again for the next batch, and is named', async () => {
        const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: `${id}.txt`, bytes: 1, store: { bucket: 'chat', fileId: id }, added: true as const }));
        const left = (ids: string[]): BringAnswer => ({ ok: true, ready: rows.filter((row) => !ids.includes(row.id)).map((row) => ({ name: row.name, path: `Inputs/job-1/${row.name}`, added: true })), pending: rows.filter((row) => ids.includes(row.id)) });
        const { orbit, seen } = withNote([{ ok: true, ready: [], pending: rows }, left(['a', 'e']), left(['a', 'e']), left(['a'])]);
        await run(orbit, NOTED, link);
        expect(seen.brings.filter(Boolean).map((links) => Object.keys(links!))).toEqual([['a', 'b', 'c', 'd'], ['e']]);
        expect(seen.turns[0]).toContain('could not be put on the computer (a.txt)');
    });

    it('a worker that did not copy it does not tell the agent again of a file that was left out', async () => {
        const mark = createHash('sha256').update('job-1\nout:song.mp3').digest('hex');
        const toldStore = { read: vi.fn(async () => [mark]), add: vi.fn(async () => undefined), drop: vi.fn(async () => undefined) };
        const { orbit, seen } = withNote([{ ok: true, ready: [], pending: [], skipped: ['song.mp3'] }]);
        const runner = createComputerRunner({ orbit, relayUrl: RELAY, sleep: instantly, log: quiet, toldStore, timing: { waitMs: 0, progressMs: 0, reconnectMs: [0, 0], prepareMs: [0, 0] } });
        orbit.running = async () => [NOTED];
        await runner.tick();
        await runner.idle();
        expect(toldStore.read).toHaveBeenCalledWith('job-1');
        expect(seen.turns[0]).toContain('use this song');
        expect(seen.turns[0]).not.toContain('could not be put on the computer');
    });

    it.each([
        ['that has no link', 'out:song.mp3', [ADDED_PENDING] as BringAnswer[], {}],
        ['that is on the computer', 'at:Inputs/job-1/song.mp3', [{ ok: true, ready: [], pending: [] }, { ok: true, ready: [{ name: 'song.mp3', path: 'Inputs/job-1/song.mp3', added: true }], pending: [] }] as BringAnswer[], { hasTurn: true, files: ['old.txt'] }],
    ])('a file %s is not told again to an agent that already heard of it', async (_name, said, answers, job) => {
        const mark = createHash('sha256').update(`job-1\n${said}`).digest('hex');
        const toldStore = { read: vi.fn(async () => [mark]), add: vi.fn(async () => undefined), drop: vi.fn(async () => undefined) };
        const { orbit, seen } = withNote(answers);
        const runner = createComputerRunner({ orbit, relayUrl: RELAY, sleep: instantly, log: quiet, toldStore, fileLink: async () => null, timing: { waitMs: 0, progressMs: 0, reconnectMs: [0, 0], prepareMs: [0, 0] } });
        orbit.running = async () => [{ ...NOTED, ...job }];
        await runner.tick();
        await runner.idle();
        expect(seen.turns[0]).toContain('use this song');
        expect(seen.turns[0]).not.toContain('song.mp3)');
        expect(seen.turns[0]).not.toContain('Inputs/job-1/song.mp3');
    });

    it('a file whose copy was tried again and failed is said again, though that name was said before', async () => {
        const mark = createHash('sha256').update('job-1\nout:song.mp3').digest('hex');
        const toldStore = { read: vi.fn(async () => [mark]), add: vi.fn(async () => undefined), drop: vi.fn(async () => undefined) };
        const { orbit, seen } = withNote([{ ok: false, reason: 'file_failed', file: 'song.mp3', why: 'download', added: true }, { ok: true, ready: [], pending: [], skipped: ['song.mp3'] }]);
        const runner = createComputerRunner({ orbit, relayUrl: RELAY, sleep: instantly, log: quiet, toldStore, timing: { waitMs: 0, progressMs: 0, reconnectMs: [0, 0], prepareMs: [0, 0] } });
        orbit.running = async () => [NOTED];
        await runner.tick();
        await runner.idle();
        expect(seen.turns[0]).toContain('could not be put on the computer (song.mp3)');
    });

    it('a worker that takes the job up again reads what another process told the agent meanwhile', async () => {
        const mark = createHash('sha256').update('job-1\nout:song.mp3').digest('hex');
        const toldStore = { read: vi.fn(async () => [] as string[]), add: vi.fn(async () => undefined), drop: vi.fn(async () => undefined) };
        const { orbit, seen } = withNote([{ ok: false, reason: 'superseded' }, { ok: true, ready: [], pending: [], skipped: ['song.mp3'] }]);
        const runner = createComputerRunner({ orbit, relayUrl: RELAY, sleep: instantly, log: quiet, toldStore, timing: { waitMs: 0, progressMs: 0, reconnectMs: [0, 0], prepareMs: [0, 0] } });
        orbit.running = async () => [NOTED];
        await runner.tick();
        await runner.idle();
        expect(seen.turns).toHaveLength(0);
        toldStore.read.mockResolvedValue([mark]);
        await runner.tick();
        await runner.idle();
        expect(toldStore.read).toHaveBeenCalledTimes(2);
        expect(seen.turns[0]).toContain('use this song');
        expect(seen.turns[0]).not.toContain('could not be put on the computer');
    });

    it('keeps what was told where the next worker reads it', async () => {
        const toldStore = { read: vi.fn(async () => []), add: vi.fn(async (_jobId: string, _marks: string[]) => undefined), drop: vi.fn(async () => undefined) };
        const { orbit } = withNote([{ ok: true, ready: [], pending: [], skipped: ['song.mp3'] }]);
        const runner = createComputerRunner({ orbit, relayUrl: RELAY, sleep: instantly, log: quiet, toldStore, timing: { waitMs: 0, progressMs: 0, reconnectMs: [0, 0], prepareMs: [0, 0] } });
        orbit.running = async () => [NOTED];
        await runner.tick();
        await runner.idle();
        expect(toldStore.add).toHaveBeenCalledWith('job-1', [expect.stringMatching(/^[0-9a-f]{64}$/)]);
        // no name of the person's file is kept, and the mark goes when the job ends
        expect(JSON.stringify(toldStore.add.mock.calls)).not.toContain('song');
        expect(toldStore.drop).toHaveBeenCalledWith('job-1');
    });

    it('a file named in first words the agent never took is named again with the next words, and only then counts as told', async () => {
        const toldStore = { read: vi.fn(async () => []), add: vi.fn(async (_jobId: string, _marks: string[]) => undefined), drop: vi.fn(async () => undefined) };
        const turns: string[] = [];
        const marksWhenBusy: number[] = [];
        const { orbit } = orbitWith([PENDING, COPIED], {
            turn: async (_jobId, input) => {
                turns.push(input);
                if (turns.length === 1) {
                    marksWhenBusy.push(toldStore.add.mock.calls.length);
                    return { ok: false, reason: 'busy' } as TurnOpened;
                }
                return finishWords('Done. [[done]]');
            },
            stream: async () => finishWords('Still looking.'),
        });
        const runner = createComputerRunner({ orbit, relayUrl: RELAY, sleep: instantly, log: quiet, toldStore, fileLink: async () => 'https://x.example.test/a', timing: { waitMs: 0, progressMs: 0, reconnectMs: [0, 0], prepareMs: [0, 0] } });
        orbit.running = async () => [FILE_JOB];
        await runner.tick();
        await runner.idle();
        expect(marksWhenBusy).toEqual([0]);
        expect(turns.length).toBeGreaterThan(1);
        expect(turns[1]).toContain(PATH);
        expect(toldStore.add).toHaveBeenCalled();
    });

    it('many files are brought a few links at a time', async () => {
        const rows = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, name: `${id}.txt`, bytes: 1, store: { bucket: 'chat', fileId: id }, added: true as const }));
        const copied = (names: typeof rows): BringAnswer => ({ ok: true, ready: names.map((row) => ({ name: row.name, path: `Inputs/job-1/${row.name}`, added: true })), pending: rows.filter((row) => !names.includes(row)) });
        const { orbit, seen } = withNote([{ ok: true, ready: [], pending: rows }, copied(rows.slice(0, 4)), copied(rows.slice(0, 4)), copied(rows)]);
        await run(orbit, NOTED, link);
        expect(seen.brings.filter(Boolean).map((links) => Object.keys(links!))).toEqual([['a', 'b', 'c', 'd'], ['e', 'f']]);
        for (const row of rows) expect(seen.turns[0]).toContain(`Inputs/job-1/${row.name}`);
        expect(seen.turns[0]).not.toContain('could not be put on the computer');
    });
});
