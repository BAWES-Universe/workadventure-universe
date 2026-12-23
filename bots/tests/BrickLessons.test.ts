/**
 * Brick schools (approved item 43): the test is asked without the lesson and then with it, on the Brick's own AI; the result is said once
 * with what the game draws; a lesson is words only.
 */
import { describe, expect, it, vi } from 'vitest';
import { hasTable, lessonsNote, usedLessons, type BrickLessonText } from '../ai/BrickLessonNote';
import { BRICK_LESSON_KEY, BrickLessons, type LessonDeps, type LessonWork } from '../server/BrickLessons';
import { brickChangedEverywhere } from '../server/brickChanges';
import { DmReplyService } from '../server/DmReplyService';
import { BotManager } from '../server/BotManager';

const work: LessonWork = {
    botId: 'brick-1',
    lessonId: 'look_things_up',
    lease: '2026-12-23T10:00:00.000Z',
    userId: 'owner-uuid',
    text: 'LOOK IT UP FIRST.',
    questions: [
        { id: 1, ask: 'Is the harbour museum open on Monday?', page: 'Closed on Mondays.' },
        { id: 2, ask: 'What time is the last ferry?', page: '21:40.' },
    ],
};

type Run = Parameters<LessonDeps['ai']['runBrickTask']>[0];

function lessons(options: { work?: LessonWork | null; tell?: unknown[]; run?: (run: Run) => Promise<{ ended: 'final' | 'failed' | 'resting' | 'not_permitted' | 'steps'; said?: string }>; said?: boolean; kept?: boolean } = {}) {
    const calls: Record<string, unknown>[] = [];
    const runs: Run[] = [];
    const say = vi.fn(async () => options.said ?? true);
    const finished = vi.fn();
    const runner = new BrickLessons({
        orbit: async <T>(body: Record<string, unknown>) => {
            calls.push(body);
            if (body.action === 'claim') return { work: options.work === undefined ? work : options.work, tell: options.tell ?? [] } as T;
            return { ok: body.action === 'answer' ? (options.kept ?? true) : true } as T;
        },
        ai: {
            runBrickTask: async (run) => {
                runs.push(run);
                return options.run ? options.run(run) : { ended: 'final', said: 'Its page says closed.' };
            },
        },
        brick: async () => ({ name: 'Moss', instructions: 'Help me plan trips.', providerId: 'universe-ai', deleted: false, ownerId: 'owner-orbit-id' }),
        say,
        finished,
    });
    return { runner, calls, runs, say, finished };
}

describe('a lesson test', () => {
    it('asks every question without the lesson and then with it, on the Brick itself, and saves each answer as it comes', async () => {
        const { runner, calls, runs, finished } = lessons();
        await runner.tick();
        expect(runs).toHaveLength(4);
        expect(runs.map((run) => run.system.includes('LOOK IT UP FIRST.'))).toEqual([false, false, true, true]);
        expect(runs.every((run) => run.system.includes('Help me plan trips.') && run.providerId === 'universe-ai' && run.answerInWords && run.usage.userId === 'owner-uuid')).toBe(true);
        expect(await runs[0].runTool('search_web', { query: 'museum' })).toBe(JSON.stringify({ page: 'Closed on Mondays.' }));
        expect(calls.filter((call) => call.action === 'answer').map((call) => [call.round, call.id, call.lease])).toEqual([
            ['before', 1, work.lease],
            ['before', 2, work.lease],
            ['after', 1, work.lease],
            ['after', 2, work.lease],
        ]);
        expect(finished).toHaveBeenCalledWith('brick-1', 'owner-orbit-id');
        expect(runs.every((run) => run.system.includes('Answer this practice question in English.'))).toBe(true);
    });

    it('reports every model call of both rounds under ids no other call has', async () => {
        const { runner, runs } = lessons();
        await runner.tick();
        // The same test taken up again, as after waiting for usage
        await runner.tick();
        // AIService names each call of a run `attempt.step`, and a question takes up to `maxSteps` calls
        const ids = runs.flatMap((run) => Array.from({ length: run.maxSteps }, (_, step) => `${run.usage.runId}|${run.usage.attempt}.${step + 1}`));
        expect(ids).toHaveLength(24);
        expect(new Set(ids).size).toBe(ids.length);
        // Orbit keeps 36 characters of a run id
        expect(runs.every((run) => run.usage.runId.length <= 36)).toBe(true);
    });

    it('tells every bot server what was learned, as Forget does', async () => {
        const tellBrickChanged = vi.fn(async () => undefined);
        const forget = vi.fn(() => true);
        const { runner, finished } = lessons();
        finished.mockImplementation(brickChangedEverywhere({ tellBrickChanged }, forget));
        await runner.tick();
        await vi.waitFor(() => expect(tellBrickChanged).toHaveBeenCalledWith('brick-1', 'owner-orbit-id'));
        expect(forget).toHaveBeenCalledWith('brick-1', 'owner-orbit-id');
    });

    it('asks only what is still to be answered, and says when a question has begun', async () => {
        const { runner, calls, runs } = lessons({
            work: { ...work, done: { before: [1, 2], after: [1] } },
            run: async (run) => {
                await run.permit();
                await run.permit();
                return { ended: 'final', said: 'At 21:40.' };
            },
        });
        await runner.tick();
        expect(runs.map((run) => [run.user, run.system.includes('LOOK IT UP FIRST.')])).toEqual([[work.questions[1].ask, true]]);
        expect(calls.filter((call) => call.action === 'check').map((call) => call.begun)).toEqual([undefined, true]);
    });

    it('stops asking once the test is no longer its own', async () => {
        const { runner, runs, finished } = lessons({ kept: false });
        await runner.tick();
        expect(runs).toHaveLength(1);
        expect(finished).not.toHaveBeenCalled();
    });

    it('waits, and sends nothing, when the AI is resting, the yes is gone or it breaks', async () => {
        for (const [ended, broke] of [['resting', false], ['not_permitted', false], ['failed', true]] as const) {
            const { runner, calls } = lessons({ run: async () => ({ ended }) });
            await runner.tick();
            expect(calls.at(-1)).toMatchObject({ action: 'put_back', broke });
            expect(calls.some((call) => call.action === 'answer')).toBe(false);
        }
    });

    it('asks for its owner, so the test runs on their key wherever the Brick stands', async () => {
        const { runner, runs } = lessons();
        await runner.tick();
        expect(runs.map((run) => run.asker)).toEqual(Array(4).fill('owner-uuid'));
    });

    it('counts a run that could not start as a test that broke', async () => {
        const { runner, calls } = lessons({
            run: async () => {
                throw new Error('Request failed with status code 400');
            },
        });
        await runner.tick();
        expect(calls.at(-1)).toMatchObject({ action: 'put_back', broke: true });
        expect(calls.some((call) => call.action === 'answer')).toBe(false);
    });

    it('says the result in the owner’s chat with what the card draws, and confirms only what was said', async () => {
        const tell = { botId: 'brick-1', lessonId: 'look_things_up', matrixUserId: '@me:x', key: 7, title: { en: 'Look things up with your computer', ar: 'x' }, school: { en: 'Universe Academy', ar: 'y' }, status: 'kept', before: 4, after: 9, total: 10 };
        const said = lessons({ work: null, tell: [tell] });
        await said.runner.tick();
        expect(said.say).toHaveBeenCalledWith('brick-1', '@me:x', 'I took a short lesson: Look things up with your computer.', 'brick-lesson-brick-1-look_things_up-7', {
            [BRICK_LESSON_KEY]: { botId: 'brick-1', lessonId: 'look_things_up', title: tell.title, school: tell.school, status: 'kept', before: 4, after: 9, total: 10 },
        });
        expect(said.calls.at(-1)).toMatchObject({ action: 'told' });
        const lost = lessons({ work: null, tell: [tell], said: false });
        await lost.runner.tick();
        expect(lost.calls.some((call) => call.action === 'told')).toBe(false);
    });
});

describe('what a Brick is told', () => {
    const lesson: BrickLessonText = { id: 'clear_table', school: { en: 'Universe Academy', ar: 'x' }, use: 'table', text: 'Put units in the header.' };

    it('is words only, and says they give no permission', () => {
        expect(lessonsNote(undefined)).toBe('');
        expect(lessonsNote([lesson])).toContain('no new tool, App or permission');
        expect(lessonsNote([lesson])).toContain('Put units in the header.');
    });

    it('counts a lesson as used only when the reply did what it is about', () => {
        expect(hasTable('| a | b |\n|---|---|\n| 1 | 2 |')).toBe(true);
        expect(hasTable('a | b, and --- that')).toBe(false);
        expect(usedLessons([lesson], ['web'])).toEqual([]);
        expect(usedLessons([lesson], ['table'])).toEqual([lesson]);
    });
});

describe('what a reply says about lessons', () => {
    const school = { en: 'Universe Academy', ar: 'x' };
    const offer = { id: 'clear_table', title: { en: 'Make a clear table', ar: 'x' }, school };
    const table = '| a | b |\n|---|---|\n| 1 | 2 |';
    const lookedUp = { id: 'look_things_up', school, use: 'web', text: 'x' };

    async function notes(person: { uuid: string; isGuest: boolean }, text: string, usedWeb: boolean) {
        const lessonCall = vi.fn(async () => ({ offer }));
        const lessonNotes = (DmReplyService.prototype as unknown as { lessonNotes: (...args: unknown[]) => Promise<unknown> }).lessonNotes;
        const answer = await lessonNotes.call({ adminApiService: { lessonCall } }, { botId: 'b1', brick: { ownerUuid: 'me', lessons: [lookedUp] } }, person, text, usedWeb);
        return { answer, lessonCall };
    }

    it('says so when it used a lesson, and offers only its owner one about what it did', async () => {
        expect((await notes({ uuid: 'me', isGuest: false }, 'It opens at 9.', true)).answer).toEqual({ learned: { school } });
        const made = await notes({ uuid: 'me', isGuest: false }, table, false);
        expect(made.answer).toEqual({ lessonOffer: { botId: 'b1', lessonId: 'clear_table', title: offer.title, school } });
        expect(made.lessonCall).toHaveBeenCalledWith({ action: 'offer', botId: 'b1', userId: 'me', used: ['table'] });
        for (const person of [{ uuid: 'someone', isGuest: false }, { uuid: 'me', isGuest: true }]) {
            const other = await notes(person, table, false);
            expect(other.answer).toEqual({});
            expect(other.lessonCall).not.toHaveBeenCalled();
        }
        expect((await notes({ uuid: 'me', isGuest: false }, 'Hello.', false)).answer).toEqual({});
    });
});

describe('a Brick standing on a map', () => {
    const lesson: BrickLessonText = { id: 'clear_table', school: { en: 'Universe Academy', ar: 'x' }, use: 'table', text: 'Put units in the header.' };

    function manager(read: () => Promise<unknown>) {
        const told: (BrickLessonText[] | undefined)[] = [];
        const running = {
            config: { botId: 'b1', brick: { ownerId: 'o1', lessons: [lesson] as BrickLessonText[] | undefined, visiting: { ownerUuid: 'me' } } },
            client: { setFullConfig: (config: { brick: { lessons?: BrickLessonText[] } }) => told.push(config.brick.lessons) },
        };
        const self = { bots: new Map([['b1', running]]), lessonReads: new Map(), adminApiService: { getBotConfiguration: read } };
        return { refresh: (ownerId?: string) => BotManager.prototype.refreshBrickLessons.call(self as never, 'b1', ownerId), told, running: () => self.bots.get('b1')! };
    }

    it('is told only what it keeps after Forget, and stays beside its owner', async () => {
        const forgot = manager(async () => ({ brick: {} }));
        await forgot.refresh('o1');
        expect(forgot.told).toEqual([undefined, undefined]);
        expect(forgot.running().config.brick).toMatchObject({ visiting: { ownerUuid: 'me' } });
        const down = manager(async () => Promise.reject(new Error('down')));
        await down.refresh('o1');
        expect(down.running().config.brick.lessons).toBeUndefined();
        const learned = manager(async () => ({ brick: { lessons: [lesson] } }));
        await learned.refresh();
        expect(learned.running().config.brick.lessons).toEqual([lesson]);
    });

    it('is left alone when someone else says it changed', async () => {
        const read = vi.fn(async () => ({ brick: {} }));
        const other = manager(read);
        await other.refresh('o2');
        expect(read).not.toHaveBeenCalled();
        expect(other.told).toEqual([]);
    });

    it('offers its owner a lesson while it walks with them or lives in a room', async () => {
        const offer = { id: 'clear_table', title: { en: 'Make a clear table', ar: 'x' }, school: lesson.school };
        const lessonNotes = (DmReplyService.prototype as unknown as { lessonNotes: (...args: unknown[]) => Promise<unknown> }).lessonNotes;
        for (const where of ['visiting', 'home']) {
            const lessonCall = vi.fn(async () => ({ offer }));
            const config = { botId: 'b1', brick: { [where]: { ownerUuid: 'me' } } };
            const answer = await lessonNotes.call({ adminApiService: { lessonCall } }, config, { uuid: 'me', isGuest: false }, '| a | b |\n|---|---|\n| 1 | 2 |', false);
            expect(answer).toMatchObject({ lessonOffer: { lessonId: 'clear_table' } });
        }
    });
});
