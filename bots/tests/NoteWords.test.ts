/**
 * What a voice note is expected to sound like (the languages the person types in), when its words are too unsure to act on, and
 * how long a Brick is told to answer.
 */
import { describe, expect, it } from 'vitest';
import { answersShort, SHORT_ANSWERS_RULE } from '../ai/answerLength';
import { buildSystemPrompt } from '../ai/systemPrompt';
import { UNCLEAR_LOG_PROBABILITY, askAgainLine, averageLogProbability, mainLanguage, typedLanguages } from '../voice/NoteWords';

const person = (message: string) => ({ sender: 'person', message });
const brick = (message: string) => ({ sender: 'bot', message });

describe('the languages a person writes to a bot in', () => {
    it("reads what they typed, newest first, and never the bot's own lines", () => {
        expect(
            typedLanguages([person('the meeting is at nine tomorrow'), brick('حسنا'), person('شلونك اليوم؟ كلمني عن المطعم')])
        ).toEqual(['ar', 'en']);
    });

    it("never takes a voice note's words, or the server's own notes, as the person's language", () => {
        expect(typedLanguages([person('[Voice note] bore da sut mae pawb heddiw')])).toEqual([]);
        expect(typedLanguages([person('[sent a file: the report of the year.pdf]')])).toEqual([]);
        expect(
            typedLanguages([person('شوف هذا الملف لو سمحت [They forwarded a voice note] the quarterly numbers are here')])
        ).toEqual(['ar']);
    });

    it('is empty for someone who never typed to it', () => {
        expect(typedLanguages([])).toEqual([]);
    });
});

describe('how sure the hearing was', () => {
    it("averages the log of each word token's confidence", () => {
        expect(
            averageLogProbability([
                { text: 'a', confidence: 1 },
                { text: 'b', confidence: 1 },
            ])
        ).toBe(0);
        expect(
            averageLogProbability([
                { text: 'a', confidence: 0.2 },
                { text: 'b', confidence: 0.2 },
            ])!
        ).toBeLessThan(UNCLEAR_LOG_PROBABILITY);
        expect(
            averageLogProbability([
                { text: 'a', confidence: 0.9 },
                { text: ' ', confidence: 0.01 },
            ])!
        ).toBeGreaterThan(UNCLEAR_LOG_PROBABILITY);
    });

    it('says nothing when the provider gave no confidence', () => {
        expect(averageLogProbability([])).toBeUndefined();
        expect(averageLogProbability(undefined)).toBeUndefined();
        expect(averageLogProbability([{ text: 'a' }])).toBeUndefined();
    });

    it('names the language most of the words were taken for', () => {
        expect(mainLanguage([{ language: 'cy' }, { language: 'ar' }, { language: 'ar' }])).toBe('ar');
        expect(mainLanguage([{ text: 'a' }])).toBeUndefined();
    });

    it('asks again in Arabic of someone who writes Arabic, or for a note that sounded Arabic', () => {
        expect(askAgainLine(['en', 'ar'])).toBe('ما سمعت المقطع زين. ممكن تعيده أو تكتبه؟');
        expect(askAgainLine([], 'ar')).toBe('ما سمعت المقطع زين. ممكن تعيده أو تكتبه؟');
        expect(askAgainLine(['en'], 'cy')).toBe("I didn't hear it well. Can you say it again or type it?");
    });
});

describe('answer length, a setting of the Brick', () => {
    it('is short only when the Brick says so: a Brick without the setting answers as before', () => {
        expect(answersShort({ answerLength: 'short' })).toBe(true);
        for (const config of [undefined, null, {}, { answerLength: 'any' }, { answerLength: true }])
            expect(answersShort(config)).toBe(false);
    });

    it('adds its rule after the fixed rules, and nothing at all to a Brick without it', () => {
        const base = {
            chatInstructions: 'You are Zed. Answer at length.',
            now: new Date('2026-10-24T11:30:00Z'),
        };
        const before = buildSystemPrompt(base);
        expect(buildSystemPrompt({ ...base, shortAnswers: false })).toBe(before);
        const short = buildSystemPrompt({ ...base, shortAnswers: true });
        expect(short).toContain(SHORT_ANSWERS_RULE);
        expect(short.replace(SHORT_ANSWERS_RULE, '')).toBe(before);
        // The Brick's own instructions come first and win; warnings, costs and asking for a yes are never cut
        expect(SHORT_ANSWERS_RULE).toContain(
            'When your own instructions at the top say how long or how detailed to answer, follow them instead'
        );
        expect(SHORT_ANSWERS_RULE).toContain('Never leave out or trim a warning, a price or cost');
    });
});
