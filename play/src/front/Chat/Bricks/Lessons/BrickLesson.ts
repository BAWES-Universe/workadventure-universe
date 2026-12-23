import { botIdFromChatId } from "../../Bots/BotChatStatus";

/**
 * Brick schools (approved item 43): what rides on a Brick's messages, and what Orbit answers its owner. Nothing in here talks to a
 * server, so every rule can be unit tested.
 */
export const BRICK_LESSON_KEY = "universe.brick_lesson";
export const BRICK_LESSON_OFFER_KEY = "universe.brick_lesson_offer";
export const BRICK_LEARNED_KEY = "universe.brick_learned";

export interface LessonWords {
    en: string;
    ar: string;
}

export const inLanguage = (words: LessonWords, locale: string): string =>
    locale.startsWith("ar") && words.ar ? words.ar : words.en;

export type LessonStatus = "new" | "offered" | "wanted" | "testing" | "kept" | "not_kept" | "forgotten" | "failed";
const STATUSES: LessonStatus[] = ["new", "offered", "wanted", "testing", "kept", "not_kept", "forgotten", "failed"];

export interface Lesson {
    id: string;
    title: LessonWords;
    school: LessonWords;
    status: LessonStatus;
    before: number | null;
    after: number | null;
    total: number;
    /** Asked for, and waiting for its owner's usage for goals and tasks to be back. */
    waiting?: boolean;
    /** Asked for, and waiting for the Brick's AI (its key is down, say): no test is being taken. */
    aiWaiting?: boolean;
}

export interface Lessons {
    by: "ask" | "itself";
    lessons: Lesson[];
}

export interface LessonResult extends Lesson {
    botId: string;
    status: "kept" | "not_kept" | "failed";
}

export interface LessonOffer {
    botId: string;
    lessonId: string;
    title: LessonWords;
    school: LessonWords;
}

export interface LessonQuestion {
    id: number;
    ask: string;
    before: { right: boolean; answer: string };
    after: { right: boolean; answer: string };
}

const record = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const text = (value: unknown, max = 100): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
const count = (value: unknown): number | null =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100 ? value : null;

function words(value: unknown): LessonWords | undefined {
    const one = record(value);
    const en = text(one?.en);
    return en ? { en, ar: text(one?.ar) } : undefined;
}

function lessonOf(value: unknown): Lesson | undefined {
    const one = record(value);
    const title = words(one?.title);
    const school = words(one?.school);
    const id = text(one?.id ?? one?.lessonId, 40);
    if (!one || !id || !title || !school || !STATUSES.includes(one.status as LessonStatus)) return undefined;
    return {
        id,
        title,
        school,
        status: one.status as LessonStatus,
        before: count(one.before),
        after: count(one.after),
        total: count(one.total) || 10,
        ...(one.waiting === true ? { waiting: true } : {}),
        ...(one.aiWaiting === true ? { aiWaiting: true } : {}),
    };
}

/** Orbit's Skills answer; undefined for anything else. */
export function readLessons(value: unknown): Lessons | undefined {
    const one = record(value);
    if (!one || !Array.isArray(one.lessons)) return undefined;
    return {
        by: one.by === "itself" ? "itself" : "ask",
        lessons: one.lessons.map(lessonOf).filter((lesson): lesson is Lesson => !!lesson),
    };
}

export function readLessonTest(value: unknown): LessonQuestion[] | undefined {
    const list = record(value)?.questions;
    if (!Array.isArray(list)) return undefined;
    const side = (answer: unknown) => ({
        right: record(answer)?.right === true,
        answer: text(record(answer)?.answer, 600),
    });
    return list.flatMap((value) => {
        const one = record(value);
        const id = count(one?.id);
        return one && id !== null && text(one.ask, 400)
            ? [{ id, ask: text(one.ask, 400), before: side(one.before), after: side(one.after) }]
            : [];
    });
}

const fromBrick = (sender: string | null | undefined, content: Record<string, unknown>) =>
    botIdFromChatId(sender) !== undefined && content.msgtype === "m.text";

/** The message a Brick leaves about a lesson it took. Only its own message about itself is read. */
export function readLessonResult(
    sender: string | null | undefined,
    content: Record<string, unknown>
): LessonResult | undefined {
    if (!fromBrick(sender, content)) return undefined;
    const value = record(content[BRICK_LESSON_KEY]);
    const lesson = lessonOf(value);
    const botId = text(value?.botId);
    if (!lesson || botId !== botIdFromChatId(sender)) return undefined;
    const { status } = lesson;
    if (status !== "kept" && status !== "not_kept" && status !== "failed") return undefined;
    return { ...lesson, status, botId };
}

export function readLessonOffer(
    sender: string | null | undefined,
    content: Record<string, unknown>
): LessonOffer | undefined {
    if (!fromBrick(sender, content)) return undefined;
    const value = record(content[BRICK_LESSON_OFFER_KEY]);
    const title = words(value?.title);
    const school = words(value?.school);
    const botId = text(value?.botId);
    const lessonId = text(value?.lessonId, 40);
    return title && school && lessonId && botId === botIdFromChatId(sender)
        ? { botId, lessonId, title, school }
        : undefined;
}

/** The school an answer says it used what it learned from. */
export function readBrickLearned(
    sender: string | null | undefined,
    content: Record<string, unknown>
): LessonWords | undefined {
    if (!fromBrick(sender, content)) return undefined;
    return words(record(content[BRICK_LEARNED_KEY])?.school);
}

/** The cards of the Skills group: what it knows or is learning, then what it can learn next. */
export function splitLessons(lessons: Lesson[]): { known: Lesson[]; next: Lesson[] } {
    const next = lessons.filter((lesson) => ["new", "offered", "forgotten", "failed"].includes(lesson.status));
    return { known: lessons.filter((lesson) => !next.includes(lesson)), next };
}
