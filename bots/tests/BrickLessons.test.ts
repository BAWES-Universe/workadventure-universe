/**
 * Brick schools (approved item 43): the test is asked without the lesson and then with it, on the Brick's own AI; the result is said once
 * with what the game draws; a lesson is words only.
 */
import { describe, expect, it, vi } from 'vitest';
import { hasTable, lessonsNote, usedLessons, type BrickLessonText } from '../ai/BrickLessonNote';
import { BRICK_LESSON_KEY, BrickLessons, type LessonDeps, type LessonWork } from '../server/BrickLessons';
import { DmReplyService } from '../server/DmReplyService';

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

function lessons(options: { work?: LessonWork | null; tell?: unknown[]; run?: (run: Run) => Promise<{ ended: 'final' | 'failed' | 'resting' | 'not_permitted' | 'steps'; said?: string }>; said?: boolean } = {}) {
    const calls: Record<string, unknown>[] = [];
    const runs: Run[] = [];
    const say = vi.fn(async () => options.said ?? true);
    const runner = new BrickLessons({
        orbit: async <T>(body: Record<string, unknown>) => {
            calls.push(body);
            if (body.action === 'claim') return { work: options.work === undefined ? work : options.work, tell: options.tell ?? [] } as T;
            return { ok: true } as T;
        },
        ai: {
            runBrickTask: async (run) => {
                runs.push(run);
                return options.run ? options.run(run) : { ended: 'final', said: 'Its page says closed.' };
            },
        },
        brick: async () => ({ name: 'Moss', instructions: 'Help me plan trips.', providerId: 'universe-ai', deleted: false }),
        say,
    });
    return { runner, calls, runs, say };
}

describe('a lesson test', () => {
    it('asks every question without the lesson and then with it, on the Brick itself, and sends both', async () => {
        const { runner, calls, runs } = lessons();
        await runner.tick();
        expect(runs).toHaveLength(4);
        expect(runs.map((run) => run.system.includes('LOOK IT UP FIRST.'))).toEqual([false, false, true, true]);
        expect(runs.every((run) => run.system.includes('Help me plan trips.') && run.providerId === 'universe-ai' && run.answerInWords && run.usage.userId === 'owner-uuid')).toBe(true);
        expect(await runs[0].runTool('search_web', { query: 'museum' })).toBe(JSON.stringify({ page: 'Closed on Mondays.' }));
        expect(calls.at(-1)).toMatchObject({ action: 'answers', botId: 'brick-1', lease: work.lease, before: [{ id: 1 }, { id: 2 }], after: [{ id: 1 }, { id: 2 }] });
    });

    it('waits, and sends nothing, when the AI is resting, the yes is gone or it breaks', async () => {
        for (const [ended, broke] of [['resting', false], ['not_permitted', false], ['failed', true]] as const) {
            const { runner, calls } = lessons({ run: async () => ({ ended }) });
            await runner.tick();
            expect(calls.at(-1)).toMatchObject({ action: 'put_back', broke });
            expect(calls.some((call) => call.action === 'answers')).toBe(false);
        }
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
