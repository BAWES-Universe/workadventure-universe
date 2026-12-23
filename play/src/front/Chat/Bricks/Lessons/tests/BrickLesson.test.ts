import { describe, expect, it } from "vitest";
import {
    BRICK_LEARNED_KEY,
    BRICK_LESSON_KEY,
    BRICK_LESSON_OFFER_KEY,
    inLanguage,
    readBrickLearned,
    readLessonOffer,
    readLessonResult,
    readLessons,
    readLessonTest,
    splitLessons,
} from "../BrickLesson";

const bot = "@bot_b1:universe.test";
const title = { en: "Make a clear table", ar: "إعداد جدول واضح" };
const school = { en: "Universe Academy", ar: "أكاديمية Universe" };
const result = { botId: "b1", lessonId: "clear_table", title, school, status: "kept", before: 4, after: 9, total: 10 };
const content = (key: string, value: unknown) => ({ msgtype: "m.text", body: "x", [key]: value });

describe("Brick lessons on chat messages", () => {
    it("reads a Brick's own result and offer, and nobody else's", () => {
        expect(readLessonResult(bot, content(BRICK_LESSON_KEY, result))).toMatchObject({
            id: "clear_table",
            status: "kept",
            before: 4,
            after: 9,
        });
        expect(readLessonResult("@someone:universe.test", content(BRICK_LESSON_KEY, result))).toBeUndefined();
        // About another Brick than the one that says it
        expect(readLessonResult(bot, content(BRICK_LESSON_KEY, { ...result, botId: "b2" }))).toBeUndefined();
        expect(readLessonResult(bot, content(BRICK_LESSON_KEY, { ...result, status: "offered" }))).toBeUndefined();

        const offer = { botId: "b1", lessonId: "clear_table", title, school };
        expect(readLessonOffer(bot, content(BRICK_LESSON_OFFER_KEY, offer))).toEqual(offer);
        expect(readLessonOffer(bot, content(BRICK_LESSON_OFFER_KEY, { ...offer, botId: "b2" }))).toBeUndefined();
        expect(readBrickLearned(bot, content(BRICK_LEARNED_KEY, { school }))).toEqual(school);
        expect(readBrickLearned(bot, { msgtype: "m.text", body: "x" })).toBeUndefined();
    });

    it("shows names in the reader's language", () => {
        expect(inLanguage(title, "ar-SA")).toBe(title.ar);
        expect(inLanguage(title, "fr-FR")).toBe(title.en);
    });

    it("splits what it knows from what it can learn next", () => {
        const lessons = readLessons({
            by: "ask",
            lessons: [
                { id: "a", title, school, status: "kept", before: 1, after: 2, total: 10 },
                { id: "b", title, school, status: "forgotten", before: null, after: null, total: 10 },
            ],
        });
        const groups = splitLessons(lessons?.lessons ?? []);
        expect(groups.known.map((one) => one.id)).toEqual(["a"]);
        expect(groups.next.map((one) => one.id)).toEqual(["b"]);
        expect(readLessons({ error: "no" })).toBeUndefined();
        const held = { id: "c", title, school, status: "wanted", before: null, after: null, total: 10, waiting: true };
        expect(readLessons({ by: "ask", lessons: [held] })?.lessons[0].waiting).toBe(true);
        expect(lessons?.lessons[0].waiting).toBeUndefined();
        const down = { ...held, waiting: undefined, aiWaiting: true };
        expect(readLessons({ by: "ask", lessons: [down] })?.lessons[0]).toMatchObject({ aiWaiting: true });
        expect(lessons?.lessons[0].aiWaiting).toBeUndefined();
    });

    it("reads the test with its misses", () => {
        const side = { right: false, answer: "Most open." };
        expect(readLessonTest({ questions: [{ id: 3, ask: "Open?", before: side, after: side }] })).toEqual([
            { id: 3, ask: "Open?", before: side, after: side },
        ]);
    });
});
