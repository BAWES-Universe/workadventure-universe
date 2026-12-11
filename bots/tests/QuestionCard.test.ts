/**
 * A question card's words are cleaned of keys and codes BEFORE they are cut to length (CodeRabbit on #2207): cut first, a label could be left with the first
 * digits of a code and no word to say it is one.
 */
import { describe, expect, it } from 'vitest';
import { readQuestion } from '../mcp/QuestionCard';

describe('a question card hides a code before it clips the words', () => {
    const filler = 'a'.repeat(43);

    it('a choice label that would be cut inside its code shows no digit of it', () => {
        const read = readQuestion({ question: 'Which one?', choices: [{ label: `${filler} login code: 482913` }, { label: 'Other way' }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.asked.choices[0].label).not.toMatch(/\d/);
    });

    it('a choice line that would be cut inside its code shows no digit of it', () => {
        const read = readQuestion({ question: 'Which one?', choices: [{ label: 'First', line: `${'b'.repeat(84)} login code: 482913` }, { label: 'Second' }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.asked.choices[0].line ?? '').not.toMatch(/\d/);
    });

    it('a question that would be cut inside its code shows no digit of it', () => {
        const read = readQuestion({ question: `${'c'.repeat(182)} login code: 482913`, choices: [{ label: 'Yes' }, { label: 'No' }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.asked.question).not.toMatch(/\d/);
    });

    it('a password written over two lines is hidden whole, not only its first words (CodeRabbit on #2227)', () => {
        const said = 'password: "x7 mango\nlemon river" ok';
        const read = readQuestion({ question: said, choices: [{ label: said, line: said }, { label: 'Other way' }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        for (const text of [read.asked.question, read.asked.choices[0].label, read.asked.choices[0].line ?? '']) {
            expect(text).not.toMatch(/mango|lemon|river|x7/);
        }
    });

    it('a key with an invisible character in it is hidden whole in the question, a label and a line (CodeRabbit on #2236)', () => {
        const said = 'use sk_live_ab\uFEFFc12345 now';
        const read = readQuestion({ question: said, choices: [{ label: said, line: said }, { label: 'Other way' }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        for (const text of [read.asked.question, read.asked.choices[0].label, read.asked.choices[0].line ?? '']) {
            expect(text).not.toMatch(/sk_live|c12345|ab/);
        }
    });

    it('hides both a key with an invisible character and a password over two lines in one text (Opus on #2236)', () => {
        const said = 'sk-proj-abcdefghijklmn\uFEFFopqrstuvwxyz0123456789ABCD and password: "x7 mango\nlemon river" ok';
        const read = readQuestion({ question: said, choices: [{ label: said, line: said }, { label: 'Other way' }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        for (const text of [read.asked.question, read.asked.choices[0].label, read.asked.choices[0].line ?? '']) {
            expect(text).not.toMatch(/mango|lemon|river|x7|opqrst|ABCD|abcdefgh/);
        }
    });

    it('keeps a joiner inside an emoji sequence, which is no part of a key', () => {
        const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
        const read = readQuestion({ question: `Send it ${family}?`, choices: [{ label: 'Yes' }, { label: 'No' }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.asked.question).toBe(`Send it ${family}?`);
    });

    it('a zero-width character between blanks does not cut a password from its label (Opus on #2236)', () => {
        const said = 'password: \u200B hunter2x and API \u200B key: \u200B "Zx81aQ92mLp0Rt5v"';
        const read = readQuestion({ question: said, choices: [{ label: said }, { label: 'Other way' }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        for (const text of [read.asked.question, read.asked.choices[0].label]) expect(text).not.toMatch(/hunter2x|Zx81aQ92mLp0Rt5v/);
    });

    it('a byte order mark between two non-ASCII letters does not cut a password from itself, and a joiner in a Persian label keeps its code hidden (Opus on #2236)', () => {
        const said = 'password: \u043F\u0430\u0440\uFEFF\u043E\u043B\u044C7xyz';
        const persian = '\u0631\u0645\u0632 \u0627\u0644\u062A\u062D\u200C\u0642\u0642 \u0664\u0668\u0662\u0669\u0661\u0663';
        const read = readQuestion({ question: said, choices: [{ label: said, line: persian }, { label: 'Other way' }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        for (const text of [read.asked.question, read.asked.choices[0].label]) expect(text).not.toMatch(/\u043F\u0430\u0440|7xyz/);
        expect(read.asked.choices[0].line ?? '').not.toMatch(/[\u0660-\u0669]{6}/);
    });

    it('plain words are cut as before, and a choice with no secret is unchanged', () => {
        const read = readQuestion({ question: 'Send it now?', choices: [{ label: 'Yes, send', line: 'It goes out at once' }, { label: 'x'.repeat(80) }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.asked.question).toBe('Send it now?');
        expect(read.asked.choices[0]).toMatchObject({ label: 'Yes, send', line: 'It goes out at once' });
        expect(read.asked.choices[1].label.length).toBe(60);
    });
});
