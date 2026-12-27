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
    it('keeps the words after a header whose rewrite makes the two readings differ in form only (CodeRabbit on #2240)', () => {
        for (const said of ['Authorization = Bearer abcdefghijklmnop12345 continue', 'Send Authorization = Bearer abcdefghijklmnop12345 and continue now']) {
            const read = readQuestion({ question: said, choices: [{ label: said }, { label: 'Other way' }] });
            expect(read.ok).toBe(true);
            if (!read.ok) continue;
            for (const text of [read.asked.question, read.asked.choices[0].label]) {
                expect(text, said).not.toContain('abcdefghijklmnop');
                expect(text, said).toMatch(/continue/);
            }
        }
    });
    it('a key broken by Indic or Persian letters with a joiner is hidden whole on the card, never shown more than before (Opus on #2244)', () => {
        for (const said of ['ghp_123456क्‍ष7890abcdefghijABCDEFGHIJ1234', 'ghp_123456ক্‌ষ7890abcdefghijABCDEFGHIJ1234', 'AIzaSyD4abcdمی‌خefghijklmnopqrstuvw1234']) {
            const read = readQuestion({ question: said, choices: [{ label: said, line: said }, { label: 'No' }] });
            expect(read.ok).toBe(true);
            if (!read.ok) continue;
            for (const text of [read.asked.question, read.asked.choices[0].label, read.asked.choices[0].line ?? '']) expect(text, said).toBe('[hidden]');
        }
    });
    it('a key broken by a longer gap, a dot, a short tail or a tool marker is hidden whole on the card (Opus Low B on #2244)', () => {
        for (const said of [
            'sk-live-4f9a8b7c漢字かなカタカ6d5e4f3a2b1c99xyz',
            'key: eyJhbGciOiJIUzI1NiJ9क्‍ष.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwxyz0123',
            're_XWcA8Yvo123क्‍ष4abcd',
            'ghp_123456क्‍ष7890abc[get_2]defghijABCDEFGHIJ1234',
        ]) {
            const read = readQuestion({ question: said, choices: [{ label: said }, { label: 'No' }] });
            expect(read.ok).toBe(true);
            if (!read.ok) continue;
            for (const text of [read.asked.question, read.asked.choices[0].label]) expect(text, said).not.toMatch(/6d5e4f3a|eyJzdWIi|4abcd|defghij/);
        }
    });
    it('a key glued to an ASCII word and a few non-ASCII letters is hidden on the card (Opus H1 on #2244)', () => {
        for (const said of ['GitHub_tokenはghp_1234567890abcdefghijABCDEFGHIJ1234 です', 'access_tokenはsk-proj-abcdefghijklmnopqrstuvwxyzABCD です', 'mykey123کلیدsk-proj-abcdefghijklmnopqrstuvwxyzABCD', 'contraseñare_XWcA8Yvo1234abcd']) {
            const read = readQuestion({ question: said, choices: [{ label: said, line: said }, { label: 'No' }] });
            expect(read.ok).toBe(true);
            if (!read.ok) continue;
            for (const text of [read.asked.question, read.asked.choices[0].label, read.asked.choices[0].line ?? '']) expect(text, said).not.toMatch(/ghp_1234|sk-proj-abcd|re_XWcA/);
        }
    });
    it('hides a password whose only digit is in a tool marker, in the question, a label and a line (CodeRabbit on #2240)', () => {
        for (const said of ['password: "[get_2]mango lemon river" ok', 'The password: "mango [get_2] lemon river" is set', 'password: "[END_TOOL_REQUEST]mango[get_3] lemon river" ok']) {
            const asQuestion = readQuestion({ question: said, choices: [{ label: 'Yes' }, { label: 'No' }] });
            const asLabel = readQuestion({ question: 'Which?', choices: [{ label: said }, { label: 'No' }] });
            const asLine = readQuestion({ question: 'Which?', choices: [{ label: 'Yes', line: said }, { label: 'No' }] });
            expect(asQuestion.ok && asLabel.ok && asLine.ok).toBe(true);
            if (!asQuestion.ok || !asLabel.ok || !asLine.ok) continue;
            for (const text of [asQuestion.asked.question, asLabel.asked.choices[0].label, asLine.asked.choices[0].line ?? '']) expect(text, said).not.toMatch(/mango|lemon|river/);
        }
    });
    it('still hides a key a marker holds apart, and leaves plain words with a marker in them alone (CodeRabbit on #2240)', () => {
        const key = readQuestion({ question: 'ghp_123456[get_2]7890abcdefghijABCDEFGHIJ1234 ok', choices: [{ label: 'Yes' }, { label: 'No' }] });
        expect(key.ok && key.asked.question).toBe('[hidden] ok');
        const plain = readQuestion({ question: 'Pick [get_2] one thing, or [get_3] another', choices: [{ label: 'Yes' }, { label: 'No' }] });
        expect(plain.ok && plain.asked.question).toBe('Pick one thing, or another');
    });
    it('hides a key after a private-use character (an icon-font glyph) however it is placed, on the question, a label and a line (Opus on #2245)', () => {
        const keys = [
            'ghp_1234567890abcdefghijABCDEFGHIJ1234',
            'sk-proj-abcdefghijklmnopqrstuvwxyzABCD',
            'AKIAIOSFODNN7EXAMPLE',
            'xoxb-demoteamidxyz-abcdefghijklmn',
            'Authorization = Bearer abcdefghijklmnop12345',
        ];
        const secret = /ghp_1234|sk-proj-abcd|AKIAIOSF|xoxb-demo|abcdefghijklmnop12345/;
        for (const glyph of ['\ue000', '\ue001', '\ue000\ue001', '\ue002']) {
            for (const lead of ['token', 'It was 2']) {
                for (const key of keys) {
                    const said = `${lead}${glyph}${key}`;
                    const asQuestion = readQuestion({ question: said, choices: [{ label: 'Yes' }, { label: 'No' }] });
                    const asLabel = readQuestion({ question: 'Which?', choices: [{ label: said }, { label: 'No' }] });
                    const asLine = readQuestion({ question: 'Which?', choices: [{ label: 'Yes', line: said }, { label: 'No' }] });
                    expect(asQuestion.ok && asLabel.ok && asLine.ok, said).toBe(true);
                    if (!asQuestion.ok || !asLabel.ok || !asLine.ok) continue;
                    for (const text of [asQuestion.asked.question, asLabel.asked.choices[0].label, asLine.asked.choices[0].line ?? '']) expect(text, JSON.stringify(said)).not.toMatch(secret);
                }
            }
        }
    });
    it('hides a key or a password a private-use character sits inside, as well as one it is glued in front of (Opus on #2245)', () => {
        const secret = /ghp_|1234567890|abcdefghij|hunter|fghijABC|\b2x/;
        for (const glyph of ['\ue000', '\ue001', '\ue002']) {
            for (const said of [`gh${glyph}p_1234567890abcdefghijABCDEFGHIJ1234`, `ghp_abcde[get_${glyph}2]fghijABCDEFGHIJ1234567890abcd`, `password: hunter${glyph}2x`, `password: hun${glyph}ter2x`, `token${glyph}ghp_1234567890abcdefghijABCDEFGHIJ1234 and gh${glyph}p_1234567890abcdefghijABCDEFGHIJ1234`, `token${glyph}gh${glyph}p_1234567890abcdefghijABCDEFGHIJ1234`]) {
                const asQuestion = readQuestion({ question: said, choices: [{ label: 'Yes' }, { label: 'No' }] });
                const asLabel = readQuestion({ question: 'Which?', choices: [{ label: said }, { label: 'No' }] });
                const asLine = readQuestion({ question: 'Which?', choices: [{ label: 'Yes', line: said }, { label: 'No' }] });
                expect(asQuestion.ok && asLabel.ok && asLine.ok, said).toBe(true);
                if (!asQuestion.ok || !asLabel.ok || !asLine.ok) continue;
                for (const text of [asQuestion.asked.question, asLabel.asked.choices[0].label, asLine.asked.choices[0].line ?? '']) expect(text, JSON.stringify(said)).not.toMatch(secret);
            }
        }
    });
    it('leaves words alone that have an icon-font glyph between them and no key', () => {
        const read = readQuestion({ question: 'branch\ue0a0main and \ue000 Order \ue001482913 shipped', choices: [{ label: 'Yes' }, { label: 'No' }] });
        expect(read.ok && read.asked.question).toBe('branch\ue0a0main and Order 482913 shipped');
    });
    it('hides a password or a key a glyph sits in when the text already holds a "[hidden]" beside it, and keeps the words around (Opus N1 on #2245)', () => {
        for (const glyph of ['\ue000', '\ue001', '\ue002']) {
            for (const said of [`password: hunter2x[hidden]`, `password: hunter${glyph}2x[hidden]`, `password: hun${glyph}ter2x [hidden] thanks`, `Authorization: Bearer sk-proj-abcdefghijklmnopqrstuvwxyzAB${glyph}CD[hidden]`]) {
                const asQuestion = readQuestion({ question: said, choices: [{ label: 'Yes' }, { label: 'No' }] });
                const asLabel = readQuestion({ question: 'Which?', choices: [{ label: said }, { label: 'No' }] });
                const asLine = readQuestion({ question: 'Which?', choices: [{ label: 'Yes', line: said }, { label: 'No' }] });
                expect(asQuestion.ok && asLabel.ok && asLine.ok, said).toBe(true);
                if (!asQuestion.ok || !asLabel.ok || !asLine.ok) continue;
                for (const text of [asQuestion.asked.question, asLabel.asked.choices[0].label, asLine.asked.choices[0].line ?? '']) expect(text, JSON.stringify(said)).not.toMatch(/hunter|2x|sk-proj|abcdefghij/);
            }
        }
    });
    it('keeps the words between a glyph and a secret, and reads a glyph-dense text in time (Opus N2 on #2245)', () => {
        const read = readQuestion({ question: 'Order\ue000 482913 shipped, keep this whole sentence. password: hunter\ue0022x', choices: [{ label: 'Yes' }, { label: 'No' }] });
        expect(read.ok && read.asked.question).toBe('Order 482913 shipped, keep this whole sentence. password: [hidden]');
        // (about 0.2 s each here; with the glue list searched for every glyph and a reading for each one the first took 7 s)
        for (const text of ['a\ue000'.repeat(125_000), 'gh\ue002p_1234567890abcdefghijABCDEFGHIJ1234 '.repeat(4000)]) {
            const started = Date.now();
            readQuestion({ question: text, choices: [{ label: text }, { label: 'No' }] });
            expect(Date.now() - started).toBeLessThan(1500);
        }
    });
    it('hides a key a glyph sits inside and another is glued in front of, in a text with many glue glyphs or a long one (Opus L1 on #2245)', () => {
        const key = 'ghp_1234567890abcdefghijABCDEFGHIJ1234';
        const inside = `${key.slice(0, 5)}\ue002${key.slice(5)}`;
        const many = Array.from({ length: 9 }, (_, i) => `w${i}\ue002v`).join(' ');
        // (the key comes first, so the cut to the card's size keeps it; what makes the text hard to read is what follows)
        for (const said of [`token\ue000${inside} ${many}`, `token\ue001${inside} ${many}`, `token\ue000${inside} ${'Some words here. '.repeat(1300)}`]) {
            const asQuestion = readQuestion({ question: said, choices: [{ label: 'Yes' }, { label: 'No' }] });
            const asLabel = readQuestion({ question: 'Which?', choices: [{ label: said }, { label: 'No' }] });
            const asLine = readQuestion({ question: 'Which?', choices: [{ label: 'Yes', line: said }, { label: 'No' }] });
            expect(asQuestion.ok && asLabel.ok && asLine.ok).toBe(true);
            if (!asQuestion.ok || !asLabel.ok || !asLine.ok) continue;
            for (const text of [asQuestion.asked.question, asLabel.asked.choices[0].label, asLine.asked.choices[0].line ?? '']) expect(text, JSON.stringify(said.slice(0, 60))).not.toMatch(/ghp_|12 ?34567890|abcdefghij/);
        }
    });
    it('keeps the words after a marker the readings disagree about, with no [hidden] where there is no secret (CodeRabbit on #2240)', () => {
        for (const glyph of ['\ue000', '\ue002']) {
            for (const said of [`Hello [get_${glyph}2] there`, `Hello [get_${glyph}2] there and more words`]) {
                const asQuestion = readQuestion({ question: said, choices: [{ label: 'Yes' }, { label: 'No' }] });
                const asLabel = readQuestion({ question: 'Which?', choices: [{ label: said }, { label: 'No' }] });
                const asLine = readQuestion({ question: 'Which?', choices: [{ label: 'Yes', line: said }, { label: 'No' }] });
                expect(asQuestion.ok && asLabel.ok && asLine.ok, said).toBe(true);
                if (!asQuestion.ok || !asLabel.ok || !asLine.ok) continue;
                for (const text of [asQuestion.asked.question, asLabel.asked.choices[0].label, asLine.asked.choices[0].line ?? '']) {
                    expect(text, JSON.stringify(said)).not.toContain('[hidden]');
                    expect(text, JSON.stringify(said)).toContain('there');
                }
            }
        }
    });
});
