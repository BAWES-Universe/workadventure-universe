/**
 * Brick schools (approved item 43): runs a lesson's test on the Brick's own AI and says the result in its owner's chat. Orbit decides
 * what runs (only after a yes), holds the questions and marks the answers; this server only asks them, without the lesson and then with
 * it. A test never touches the person's chat or memory, and each model call is a usage row of its own, like a goal's. Orbit keeps each
 * answer as it comes, so a test that had to wait carries on with the questions still to ask.
 */
import { randomUUID } from 'node:crypto';
import type { AIService } from '../ai/AIService';
import { lessonsNote } from '../ai/BrickLessonNote';
import type { TaskBrick } from './BrickTaskModel';

export const LESSONS_EVERY_MS = 30_000;
/** On the message a Brick leaves about a lesson: the game draws the scores, "See the test" and "Forget it". */
export const BRICK_LESSON_KEY = 'universe.brick_lesson';

interface Words {
    en: string;
    ar: string;
}

export interface LessonWork {
    botId: string;
    lessonId: string;
    lease: string;
    userId: string;
    text: string;
    questions: { id: number; ask: string; page?: string }[];
    /** The questions of each round Orbit already holds an answer for: they are not asked again. */
    done?: Record<'before' | 'after', number[]>;
}

export interface LessonTell {
    botId: string;
    lessonId: string;
    matrixUserId: string;
    key: number;
    title: Words;
    school: Words;
    status: 'kept' | 'not_kept' | 'failed';
    before: number | null;
    after: number | null;
    total: number;
}

export interface LessonDeps {
    orbit<T>(body: Record<string, unknown>): Promise<T>;
    ai: Pick<AIService, 'runBrickTask'>;
    brick(botId: string): Promise<(TaskBrick & { ownerId: string }) | null>;
    say(botId: string, matrixUserId: string, text: string, transactionId: string, content: Record<string, unknown>): Promise<boolean>;
    /** A test finished: every bot server reads again what the Brick keeps, so a copy of it on a map learns it. */
    finished?(botId: string, ownerId: string): void;
}

const SEARCH_TOOL = {
    type: 'function' as const,
    function: {
        name: 'search_web',
        description: 'Search the web and read the page that answers.',
        parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
};

/** The words of the message, for clients that draw no card; the game writes its own from the fields, in the reader's language. */
export function lessonWords(tell: Pick<LessonTell, 'title' | 'status'>): string {
    if (tell.status === 'kept') return `I took a short lesson: ${tell.title.en}.`;
    if (tell.status === 'not_kept') return `I tried a short lesson: ${tell.title.en}. I did no better on the test, so I did not keep it.`;
    return `I could not finish the test for a short lesson: ${tell.title.en}. Nothing changed.`;
}

export class BrickLessons {
    private busy = false;
    private timer: ReturnType<typeof setInterval> | undefined;

    constructor(private readonly deps: LessonDeps) {}

    start(everyMs: number = LESSONS_EVERY_MS): void {
        this.timer = setInterval(() => void this.tick(), everyMs);
        this.timer.unref?.();
    }

    stop(): void {
        clearInterval(this.timer);
    }

    /** One test at a time on this server; a tick that finds one running does nothing. */
    async tick(): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        try {
            const { work, tell } = await this.deps.orbit<{ work: LessonWork | null; tell: LessonTell[] }>({ action: 'claim' });
            for (const one of tell ?? []) await this.tell(one);
            if (work) await this.test(work);
        } catch (error) {
            console.warn('[BrickLessons] Could not ask about lessons:', error instanceof Error ? error.message : error);
        } finally {
            this.busy = false;
        }
    }

    private async tell(tell: LessonTell): Promise<void> {
        const { botId, lessonId, matrixUserId, key, ...shown } = tell;
        const content = { [BRICK_LESSON_KEY]: { botId, lessonId, ...shown } };
        const said = await this.deps.say(botId, matrixUserId, lessonWords(tell), `brick-lesson-${botId}-${lessonId}-${key}`, content).catch(() => false);
        if (said) await this.deps.orbit({ action: 'told', botId, lessonId }).catch(() => undefined);
    }

    private async test(work: LessonWork): Promise<void> {
        const { botId, lessonId, lease } = work;
        const test = { botId, lessonId, lease };
        const putBack = (broke: boolean) => this.deps.orbit({ action: 'put_back', ...test, broke }).catch(() => undefined);
        const brick = await this.deps.brick(botId).catch(() => null);
        if (!brick || brick.deleted || !brick.providerId) return void (await putBack(false));
        for (const [round, name] of (['before', 'after'] as const).entries()) {
            // The Brick as it is (its own instructions), and in the second round with the lesson
            const system = [
                `You are ${brick.name}.`,
                brick.instructions,
                name === 'after' ? lessonsNote([{ id: lessonId, school: { en: '', ar: '' }, use: 'web', text: work.text }]) : '',
                'This is one practice question with made-up places and data. Nobody is chatting with you. Answer it as you would answer the person, briefly.',
                // Orbit's marker reads English, whatever language the Brick's own instructions ask for
                'Answer this practice question in English.',
            ]
                .filter(Boolean)
                .join('\n\n');
            for (const question of work.questions) {
                if (work.done?.[name].includes(question.id)) continue;
                // A question already begun is finished: Orbit is told so, and then asks only whether the lesson is still wanted
                let asked = 0;
                // Each question of each round is a run of its own: its calls are named `round.step`, so every one is counted once
                const runId = randomUUID();
                const permit = async () =>
                    (await this.deps.orbit<{ ok: boolean }>({ action: 'check', ...test, ...(asked++ > 0 ? { begun: true } : {}) }).catch(() => ({ ok: false }))).ok;
                const ended = await this.deps.ai.runBrickTask({
                    // The test is the owner's own: it runs on their key wherever the Brick stands
                    asker: work.userId,
                    botId,
                    providerId: brick.providerId,
                    system,
                    user: question.ask,
                    tools: [SEARCH_TOOL],
                    maxSteps: 3,
                    permit,
                    runTool: async () => JSON.stringify(question.page ? { page: question.page } : { results: [] }),
                    final: 'answer',
                    answerInWords: true,
                    usage: { runId, attempt: round + 1, userId: work.userId },
                }).catch((error: unknown) => {
                    // A run that could not start (the provider answered 400 or 404, say) is a test that broke, never one to wait for
                    console.warn('[BrickLessons] A test could not run:', error instanceof Error ? error.message : error);
                    return { ended: 'failed' as const, said: undefined };
                });
                if (ended.ended === 'resting' || ended.ended === 'not_permitted') return void (await putBack(false));
                if (ended.ended === 'failed') return void (await putBack(true));
                const saved = await this.deps.orbit<{ ok: boolean }>({ action: 'answer', ...test, round: name, id: question.id, answer: (ended.said ?? '').trim().slice(0, 4000) });
                // The test is no longer this server's (forgotten, or handed to another)
                if (!saved.ok) return;
            }
        }
        this.deps.finished?.(botId, brick.ownerId);
    }
}
