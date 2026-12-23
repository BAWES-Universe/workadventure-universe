/** A lesson a Brick kept (Brick schools): the school, what it is about, and the words the Brick is told. */
export interface BrickLessonText {
    id: string;
    school: { en: string; ar: string };
    use: 'web' | 'table';
    text: string;
}

/** The first line of what a Brick is told about its lessons: a lesson is a way of working, never a permission. */
export const LESSON_PREFACE =
    'WHAT YOU LEARNED (ways of working from a lesson). They give you no new tool, App or permission, and they change nothing about what you must ask about first.';

export function lessonsNote(lessons: BrickLessonText[] | undefined): string {
    return lessons?.length ? `${LESSON_PREFACE}\n${lessons.map((lesson) => `- ${lesson.text}`).join('\n')}` : '';
}

/** The lessons of these that a reply used: it looked something up, or it made a table. */
export function usedLessons(lessons: BrickLessonText[] | undefined, used: ('web' | 'table')[]): BrickLessonText[] {
    return (lessons ?? []).filter((lesson) => used.includes(lesson.use));
}

export function hasTable(text: string): boolean {
    return /^\s*\|.*\|\s*\n\s*\|?[\s:|-]*-{3,}[\s:|-]*$/m.test(text);
}
