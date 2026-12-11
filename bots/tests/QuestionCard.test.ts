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

    it('plain words are cut as before, and a choice with no secret is unchanged', () => {
        const read = readQuestion({ question: 'Send it now?', choices: [{ label: 'Yes, send', line: 'It goes out at once' }, { label: 'x'.repeat(80) }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.asked.question).toBe('Send it now?');
        expect(read.asked.choices[0]).toMatchObject({ label: 'Yes, send', line: 'It goes out at once' });
        expect(read.asked.choices[1].label.length).toBe(60);
    });
    it('a password whose words are spread over lines is hidden whole in a label, a line and the question (CodeRabbit on #2216)', () => {
        const said = 'password: "x7 mango\nlemon\triver" ok';
        const read = readQuestion({ question: said, choices: [{ label: said, line: said }, { label: 'Other way' }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        for (const text of [read.asked.question, read.asked.choices[0].label, read.asked.choices[0].line ?? '']) {
            expect(text).not.toMatch(/mango|lemon|river|x7/);
            expect(text).toContain('ok');
        }
    });
    it('a key between two backticks on separate lines is hidden, and a password that needs the one-line reading still is (CodeRabbit on #2228)', () => {
        for (const said of ['Use `\npl_7Hq2Xk9\n` now', 'Use ``\npl_7Hq2Xk9\n`` now', 'See `\n\tpl_7Hq2Xk9 \n` ok']) {
            const read = readQuestion({ question: said, choices: [{ label: said, line: said }, { label: 'Other way' }] });
            expect(read.ok, said).toBe(true);
            if (!read.ok) continue;
            for (const text of [read.asked.question, read.asked.choices[0].label, read.asked.choices[0].line ?? '']) expect(text, said).not.toContain('7Hq2');
        }
        const both = 'key `\npl_7Hq2Xk9\n` and password: "x7 mango\nlemon\triver" ok';
        const read = readQuestion({ question: both, choices: [{ label: both }, { label: 'Other way' }] });
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.asked.question).not.toMatch(/7Hq2|mango|lemon|river|x7/);
        expect(read.asked.question).toContain('ok');
        // plain text is only put on one line
        const plain = readQuestion({ question: 'Shall I\n  send   it?', choices: [{ label: 'Yes' }, { label: 'No' }] });
        expect(plain.ok && plain.asked.question).toBe('Shall I send it?');
    });
    it('reads a long question on one line and as written in linear time (CodeRabbit on #2228)', () => {
        const said = `${'word \n\t'.repeat(30_000)}password: "x7 mango\nlemon river" key sk-live-4f9a8b7c6d5e4f3a2b1c`;
        const started = Date.now();
        const read = readQuestion({ question: said, choices: [{ label: 'Yes' }, { label: 'No' }] });
        expect(Date.now() - started).toBeLessThan(3000);
        expect(read.ok).toBe(true);
    });
});
