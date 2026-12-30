import { describe, expect, it, vi } from 'vitest';
import { attachedIds, fileIdsInNotes, fileRefs } from '../ai/ComputerFiles';
import { runComputerTool, type ComputerToolContext, type StartKeyEntry } from '../ai/ComputerTools';
import { newControlState, runComputerControlTool, TELL_JOB_TOOL, type ComputerControlContext } from '../ai/ComputerControlTools';
import { CONTROL_REFUSALS } from '../ai/ComputerControlWords';
import { computerJobsNote, computerJobsNowOf } from '../ai/ComputerJobsNow';

const BRICK = 'brick-1';
const origin = { kind: 'dm' as const, ref: '!dm:matrix.test' };
const attached = (...ids: string[]) => ({ count: ids.length, ids: Promise.resolve(ids) });

describe('the ids of the files they sent', () => {
    it('keeps only well formed ids, each once', () => {
        expect(fileRefs(['f3', 'f3', 'f10', 'f0', 'x', 7, '../f1'])).toEqual(['f3', 'f10']);
        expect(fileRefs('f3')).toEqual(['f3']);
        expect(fileRefs(undefined)).toEqual([]);
    });
    it('reads the last ids of the message’s own file notes', () => {
        expect(fileIdsInNotes('see these\n[file f2 · "a.mp3" · MP3]\n[file f9 · "b.mp3" · MP3]', 1)).toEqual(['f9']);
    });
    it('gives no id for an upload that has none, whatever their words hold', () => {
        const line = 'like [file f9 · "old.pdf" · PDF]\n[file f8 · "older.pdf" · PDF]\n[file · "new.pdf" · PDF]';
        expect(fileIdsInNotes(line, 1)).toEqual([]);
        expect(fileIdsInNotes('[file · "a.pdf" · PDF]\n[file f3 · "b.pdf" · PDF]', 2)).toEqual(['f3']);
    });
    it('does not wait for ever for an id', async () => {
        await expect(attachedIds({ count: 1, ids: new Promise(() => undefined) }, 5)).resolves.toEqual([]);
    });
});

describe('a file goes with a start', () => {
    const run = async (args: Record<string, unknown>, extra: Partial<ComputerToolContext> = {}) => {
        const start = vi.fn().mockResolvedValue({ ok: true, job: { id: 'job-1', status: 'running' }, continued: false });
        const context: ComputerToolContext = { admin: { startComputerJob: start }, botId: BRICK, userId: 'u', origin, ...extra };
        const result = await runComputerTool(args, context);
        return { start, result, context };
    };

    it('takes the file attached to the message without the model naming it, and says which file went', async () => {
        const { start, result } = await run({ job: 'Rave page' }, { attached: attached('f4') });
        expect(start.mock.calls[0][2]).toMatchObject({ files: [{ ref: 'f4' }] });
        expect(String(result.note)).toContain('given f4');
    });
    it('takes a file the model names from earlier in the chat', async () => {
        const { start } = await run({ job: 'Rave page', files: ['f2'] });
        expect(start.mock.calls[0][2]).toMatchObject({ files: [{ ref: 'f2' }] });
    });
    it('says plainly when no file went, so the Brick never claims its computer has one', async () => {
        const { start, result } = await run({ job: 'Rave page' });
        expect(start.mock.calls[0][2]).not.toHaveProperty('files');
        expect(String(result.note)).toContain('No file from this chat was given to this job');
    });
    it('never says the computer has the file when Orbit answered with a job made before that does not have it', async () => {
        const start = vi.fn().mockResolvedValue({ ok: true, job: { id: 'job-1', status: 'running' }, continued: true, fileNotTaken: true });
        const files = attached('f4') as { count: number; ids: Promise<string[]>; given?: Set<string> };
        const context: ComputerToolContext = { admin: { startComputerJob: start }, botId: BRICK, userId: 'u', origin, attached: files };
        const result = await runComputerTool({ job: 'Rave page' }, context);
        expect(String(result.note)).toContain('No file from this chat was given to this job');
        expect(String(result.note)).not.toContain('given f4');
        expect(files.given?.has('f4') ?? false).toBe(false);
    });
    it('names the files that did not go with the start', async () => {
        const { result } = await run({ job: 'Rave page', files: ['f2', 'f3'] });
        expect(String(result.note)).toContain('f3 did not go');
    });
    it('sends no file from outside the direct chat', async () => {
        const { start } = await run({ job: 'Rave page', files: ['f2'] }, { origin: undefined, attached: attached('f4') });
        expect(start.mock.calls[0][2]).not.toHaveProperty('files');
    });
    it.each([
        ['the file has not arrived', { count: 1, ids: Promise.resolve([] as string[]) }],
        ['the file has arrived and the kept words hold none', attached('f4')],
    ])('never sends kept words that hold no file for a message that carries one, when %s', async (_name, files) => {
        const start = vi.fn();
        const held = { key: 'held-key-00000001', at: Date.now(), payload: { title: 'Rave page', origin, checked: true as const }, mine: false };
        const store = { claim: vi.fn().mockResolvedValue(held), delete: vi.fn() };
        const context = { admin: { startComputerJob: start, lookUpComputerStart: vi.fn().mockResolvedValue('none') }, botId: BRICK, userId: 'u', origin, attached: files, startKeys: new Map(), startKeyStore: store } as unknown as ComputerToolContext;
        const result = await runComputerTool({ job: 'Rave page' }, context);
        expect(result.started).toBe(false);
        expect(start).not.toHaveBeenCalled();
        // the key may have gone out before: it stays, to be looked up again
        expect(store.delete).not.toHaveBeenCalled();
    });
    it('starts one job for one message, however many times the model calls', async () => {
        const startKeys = new Map<string, StartKeyEntry>();
        const start = vi.fn().mockResolvedValue({ ok: true, job: { id: 'job-1', status: 'running' }, continued: false });
        const context: ComputerToolContext = { admin: { startComputerJob: start }, botId: BRICK, userId: 'u', origin, startKeys, oneJob: true };
        await runComputerTool({ job: 'Rave page' }, context);
        const second = await runComputerTool({ job: 'Rebuild the rave page' }, context);
        expect(start).toHaveBeenCalledTimes(1);
        expect(String(second.note)).toContain('tell_computer_job');
    });
});

describe('a file goes into a job that is running', () => {
    const job = { id: 'j1', title: 'Rave page', status: 'running', control: 'brick', waitingFor: null, queuedFor: null, stepDone: 0, stepTotal: null, stepLabel: null };
    const tell = async (args: Record<string, unknown>, extra: Partial<ComputerControlContext> = {}, answer: unknown = { ok: true, view: { job, queued: [], on: true } }) => {
        const control = vi.fn(async (_b: string, _u: string, ask: { action: string }) => (ask.action === 'list' ? { ok: true, view: { job, queued: [], on: true } } : answer));
        const context = { admin: { controlComputerJobs: control }, botId: BRICK, userId: 'u', state: newControlState(), inbound: { eventId: '$e' }, ...extra } as unknown as ComputerControlContext;
        const result = await runComputerControlTool(TELL_JOB_TOOL, args, context);
        const asked = control.mock.calls.map((call) => call[2] as { action: string; files?: unknown }).find((ask) => ask.action === 'note');
        return { result, asked };
    };

    it('sends the attached file with their words', async () => {
        const { result, asked } = await tell({ message: 'use this song' }, { attached: attached('f4') });
        expect(asked?.files).toEqual([{ ref: 'f4' }]);
        expect(result.file_given).toBe('f4');
    });
    it('sends their words alone when there is no file', async () => {
        const { asked, result } = await tell({ message: 'use 12 March' });
        expect(asked).not.toHaveProperty('files');
        expect(result.file_given).toBeNull();
    });
    it.each([
        ['file_gone', CONTROL_REFUSALS.fileGone],
        ['file_not_yours', CONTROL_REFUSALS.fileNotHere],
        ['file_not_dm', CONTROL_REFUSALS.fileNotHere],
        ['file_too_big', CONTROL_REFUSALS.fileTooBig],
    ])('says what happened when Orbit answers %s', async (reason, words) => {
        const { result } = await tell({ message: 'use this', files: ['f4'] }, {}, { ok: false, reason });
        expect(JSON.stringify(result)).toContain(JSON.stringify(words).slice(1, -1));
    });

    const running = (extra: Partial<ComputerControlContext>) => {
        const control = vi.fn(async (..._args: unknown[]) => ({ ok: true, view: { job, queued: [], on: true } }));
        const context = { admin: { controlComputerJobs: control }, botId: BRICK, userId: 'u', state: newControlState(), inbound: { eventId: '$e' }, ...extra } as unknown as ComputerControlContext;
        const sent = () => control.mock.calls.map((call) => call[2] as { action: string; files?: unknown }).filter((ask) => ask.action === 'note').map((ask) => ask.files);
        return { context, sent, say: (args: Record<string, unknown>) => runComputerControlTool(TELL_JOB_TOOL, args, context) };
    };

    it('the same words again for a further file the model named are sent with that file, not answered as the first send', async () => {
        const { say, sent } = running({ attached: attached('f3') });
        const first = await say({ message: 'Use both', files: ['f1'] });
        expect(first).toMatchObject({ file_given: 'f3', files_not_given: ['f1'] });
        expect(await say({ message: 'Use both', files: ['f1'] })).toMatchObject({ file_given: 'f1' });
        expect(sent()).toEqual([[{ ref: 'f3' }], [{ ref: 'f1' }]]);
        // and a third time it is the one already sent
        await say({ message: 'Use both', files: ['f1'] });
        expect(sent()).toHaveLength(2);
    });

    it.each([
        ['one of them attached', { attached: attached('f3') }],
        ['none attached', {}],
    ])('the same words naming two files, said again, give the second and then nothing more (%s)', async (_how, extra) => {
        const { say, sent } = running(extra as Partial<ComputerControlContext>);
        expect(await say({ message: 'Use both', files: ['f3', 'f9'] })).toMatchObject({ file_given: 'f3', files_not_given: ['f9'] });
        expect(await say({ message: 'Use both', files: ['f3', 'f9'] })).toMatchObject({ file_given: 'f9' });
        await say({ message: 'Use both', files: ['f3', 'f9'] });
        expect(sent()).toEqual([[{ ref: 'f3' }], [{ ref: 'f9' }]]);
    });

    it('a note that went with a file is told again from its record, when the jobs cannot be read', async () => {
        const { say, context, sent } = running({ attached: attached('f3') });
        const first = await say({ message: 'Use this' });
        const control = context.admin.controlComputerJobs as ReturnType<typeof vi.fn>;
        control.mockImplementation(async () => ({ ok: false, reason: 'failed' }));
        const again = await say({ message: 'Use this' });
        expect(again).toMatchObject({ done: true, file_given: 'f3' });
        expect(again.note).toBe(first.note);
        expect(sent()).toHaveLength(1);
    });

    it('two attached files and the same words twice, naming none, give both; then nothing more is sent', async () => {
        const { say, sent } = running({ attached: attached('f3', 'f4') });
        await say({ message: 'Use both' });
        await say({ message: 'Use both' });
        await say({ message: 'Use both' });
        expect(sent()).toEqual([[{ ref: 'f3' }], [{ ref: 'f4' }]]);
    });

    it.each(['its file ids are awaited', 'their words are checked'])('a call overtaken by a newer message of theirs while %s sends nothing', async (during) => {
        let release!: () => void;
        const waiting = new Promise<void>((resolve) => (release = resolve));
        const slowIds = { count: 1, ids: waiting.then(() => ['f3']) };
        const slowCheck = vi.fn(async () => {
            await waiting;
            return 'yes' as const;
        });
        const { say, sent, context } = running(during === 'its file ids are awaited' ? { attached: slowIds } : { asked: slowCheck });
        const call = say({ message: 'Use this' });
        await new Promise((resolve) => setTimeout(resolve, 10));
        context.state.turn += 1;
        release();
        expect(await call).toMatchObject({ done: false, stale: true });
        expect(sent()).toEqual([]);
    });
});

describe('the Brick knows which files its job has', () => {
    const live = (brought: unknown) => computerJobsNowOf({ live: [{ title: 'Rave page', status: 'running', control: 'brick', ...(brought === undefined ? {} : { brought }) }], ended: [] })!;
    const ended = (extra: object) => computerJobsNowOf({ live: [], ended: [{ title: 'Rave page', status: 'done', files: ['rave.html'], ...extra }] })!;
    it('says a file is on its computer only once it has arrived', () => {
        const note = computerJobsNote(live([{ name: 'song.mp3', state: 'there' }, { name: 'art.png', state: 'copying' }, { name: 'big.zip', state: 'failed' }]), Date.now());
        expect(note).toContain('Files of theirs on its computer: song.mp3.');
        expect(note).toContain('Still being copied to its computer, not there yet: art.png.');
        expect(note).toContain('so its computer does not have: big.zip.');
        const early = computerJobsNote(live([{ name: 'song.mp3', state: 'something new' }]), Date.now());
        expect(early).not.toContain('Files of theirs on its computer');
        expect(early).toContain('not there yet: song.mp3');
    });
    it('says that none was given', () => {
        expect(computerJobsNote(live([]), Date.now())).toContain('No file of theirs was given to it');
    });
    it('says which files an ended job had and which never reached it', () => {
        expect(computerJobsNote(ended({ brought: ['notes.txt'], missed: ['song.mp3'] }), Date.now())).toContain('Files of theirs it had: notes.txt. It never got: song.mp3.');
        expect(computerJobsNote(ended({ brought: [], missed: [] }), Date.now())).toContain('No file of theirs was given to it');
    });
    it('says nothing of files when Orbit does not', () => {
        expect(computerJobsNote(live(undefined), Date.now())).not.toContain('file of theirs');
        expect(computerJobsNote(ended({}), Date.now())).not.toContain('file of theirs');
    });
});

describe('which file a call gives first', () => {
    it('gives what they attached before an older file the model names, picks a named one among several, and reaches another once the attached one has gone', async () => {
        const { filesInOrder } = await import('../ai/ComputerFiles');
        expect(filesInOrder(['f1'], ['f9'])).toEqual(['f1', 'f9']);
        expect(filesInOrder(['f1', 'f2'], [])).toEqual(['f1', 'f2']);
        expect(filesInOrder(['f1', 'f2'], ['f2'], new Set(['f1']))).toEqual(['f2']);
        expect(filesInOrder(['f1', 'f2'], ['f2'])).toEqual(['f2', 'f1']);
        expect(filesInOrder(['f1'], ['f9'], new Set(['f1']))).toEqual(['f9']);
        expect(filesInOrder(['f1'], [], new Set(['f1']))).toEqual([]);
    });
});
