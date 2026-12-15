/**
 * What a bot said is kept without a key, even one that only comes together when the cleaning takes a tool marker out of it (CodeRabbit on #2207).
 */
import { describe, expect, it } from 'vitest';
import { ConversationMemory } from '../memory/ConversationMemory';

describe('ConversationMemory keeps no key from a bot message', () => {
    const KEY = 're_XWcA8Yvo1234abcd';

    it.each([
        ['a login code', 'The login code is 48[END_TOOL_REQUEST]2913 ok', '482913'],
        ['a key', 'key sk-ab[END_TOOL_REQUEST]cdefghijkl1234567890', 'sk-abcdefghijkl'],
        ['a provider key', 'AIzaSyD4abcd[END_TOOL_REQUEST]efghijklmnopqrstuvw', 'efghijklmnop'],
    ])('hides %s whose halves are apart until the cleaning joins them', (_what, said, leak) => {
        const mem = new ConversationMemory();
        mem.addMessage('bot-1', 1, said, 'bot', 'space');
        const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
        expect(kept).not.toContain(leak);
    });

    it('hides a password whose words have a tool marker in them on the private-reply path too, which has no earlier read (CodeRabbit on #2227)', () => {
        const mem = new ConversationMemory();
        // The marker ("[get_2]") takes its digit with it: afterwards the words have no digit left to show they were a password
        mem.addPrivateReply('bot-1', 1, 'The password: "mango [get_2] lemon river" is set', 'space');
        const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
        expect(kept).not.toMatch(/mango|lemon|river/);
    });

    it('hides both a key cut by a tool marker and a password with a marker in it, in one line (Opus on #2236)', () => {
        const mem = new ConversationMemory();
        mem.addPrivateReply('bot-1', 1, 'key sk-proj-abcdefghij[get_2]klmnopqrstuvwxyzABCD and The password: "mango [get_3] lemon river" is set', 'space');
        const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
        expect(kept).not.toMatch(/mango|lemon|river|klmnop|abcdefghij/);
        // What is not a secret stays
        expect(kept).toMatch(/is set/);
    });

    it('hides a key cut by several tool markers whole, beside a password with a marker in it (CodeRabbit on #2236)', () => {
        const mem = new ConversationMemory();
        mem.addPrivateReply('bot-1', 1, 'key sk-proj-abcdefghij[get_2]abcdef[get_3]tail and The password: "mango [get_4] lemon river" is set', 'space');
        const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
        expect(kept).not.toMatch(/mango|lemon|river|abcdef|tail/);
        expect(kept).toMatch(/is set/);
    });

    it('does not take a word beside a tool marker out of a line that hides nothing', () => {
        const mem = new ConversationMemory();
        mem.addMessage('bot-1', 1, 'Done[get_2] thanks for waiting', 'bot', 'space');
        expect(mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n')).toBe('Done thanks for waiting');
    });

    it('keeps an ordinary bot message as it was said, and the person words as they are', () => {
        const mem = new ConversationMemory();
        mem.addMessage('bot-1', 1, 'Done, the file is ready', 'bot', 'space');
        mem.addMessage('bot-1', 1, `my key is ${KEY}`, 'person', 'space');
        const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message);
        expect(kept[0]).toBe('Done, the file is ready');
        expect(kept[1]).toContain(KEY);
    });
    it('hides a password whose only digit is in a tool marker the cleaning takes out (CodeRabbit on #2216)', () => {
        for (const said of ['password: "mango [get_2] lemon river" ok', 'The password is "[get_2]mango lemon river" ok']) {
            const mem = new ConversationMemory();
            mem.addMessage('bot-1', 1, said, 'bot', 'space');
            const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
            expect(kept, said).not.toContain('lemon');
            expect(kept, said).not.toContain('mango');
            expect(kept).toContain('ok');
        }
    });
    it('hides a code next to a numbered tool marker also when the same message holds another key, and keeps no digit of the marker (Opus on #2228)', () => {
        const K = 'sk-live-4f9a8b7c6d5e4f3a2b1c';
        for (const said of [
            `${K} ok. Your code is [get_7]123456`,
            `${K} ok. Your code is 123456[get_7]`,
            `${K} ok. Your code is 123[get_7]456`,
            `${K} ok. Your code is 123 456[get_7] ok`,
            `Your code is [get_7]123456 and key ${K}`,
            `${K} ok, code[get_1]: 123456`,
            `${K} ok, your code is [get_12]482913`,
        ]) {
            const mem = new ConversationMemory();
            mem.addMessage('bot-1', 1, said, 'bot', 'space');
            const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
            expect(kept, said).not.toMatch(/\d{3}/);
            expect(kept, said).not.toContain('sk-live');
        }
        // the marker's digits are never left in what is kept
        for (const [said, want] of [
            [`${K} and later [get_3] text`, '[hidden] and later  text'],
            ['Done [get_5] and [get_6] again', 'Done  and  again'],
        ] as const) {
            const mem = new ConversationMemory();
            mem.addMessage('bot-1', 1, said, 'bot', 'space');
            const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
            if (want !== undefined) expect(kept, said).toBe(want);
            expect(kept, said).not.toMatch(/[\ue000\ue001]/);
            expect(kept, said).not.toMatch(/\[get_/);
        }
        // (a four-digit PIN is shown as it was before this change: the marker's digit is not part of it)
        const pin = new ConversationMemory();
        pin.addMessage('bot-1', 1, 'PIN: [get_1]4821', 'bot', 'space');
        expect(pin.getConversationHistory('bot-1', 1)[0].message).toBe('PIN: 4821');
    });

    it('reads a long bot message with a think block or a People marker that never closes in linear time (Opus on #2228)', () => {
        for (const said of [`<think>${'a '.repeat(35_000)}`, `[People on map: ${'b '.repeat(37_000)}`]) {
            const mem = new ConversationMemory();
            const started = Date.now();
            mem.addMessage('bot-1', 1, said, 'bot', 'space');
            expect(Date.now() - started).toBeLessThan(4000);
        }
    });
    it('hides both a key split by a numbered tool marker and a password whose only digit is in another marker, in either order (Dev desk on #2228)', () => {
        const key = 'sk-ant-api03-[get_4]AAAAbbbbCCCCddddEEEEffff';
        const pass = 'password: "mango lemon[get_2] river" ok';
        for (const said of [`${key} then ${pass}`, `${pass} then ${key}`, `${key}\n${pass}`, `${pass}\n${key}`]) {
            const mem = new ConversationMemory();
            mem.addMessage('bot-1', 1, said, 'bot', 'space');
            const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
            expect(kept, said).not.toContain('AAAA');
            expect(kept, said).not.toContain('bbbb');
            expect(kept, said).not.toContain('mango');
            expect(kept, said).not.toContain('lemon');
            expect(kept, said).not.toContain('river');
            expect(kept, said).not.toMatch(/\[get_|[\ue000\ue001]/);
            expect(kept, said).toContain('ok');
        }
    });
    it('reads the union of both readings of a long message with many markers quickly', () => {
        const said = `${'word [get_1] '.repeat(3000)}password: "mango lemon[get_2] river" ok sk-ant-api03-[get_4]AAAAbbbbCCCCddddEEEEffff`;
        const mem = new ConversationMemory();
        const started = Date.now();
        mem.addMessage('bot-1', 1, said, 'bot', 'space');
        expect(Date.now() - started).toBeLessThan(4000);
        const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
        expect(kept).not.toContain('AAAA');
        expect(kept).not.toContain('mango');
    });
    it('hides both secrets in each of the six shapes Opus found, a marker with no digit stood in for no longer switching on a second reading (Opus on #2228)', () => {
        const rows: [string, string[]][] = [
            ['key sk-live-4f9a8b7c[get_x]6d5e4f3a2b1c99 and password: "mango [get_2] lemon river" ok', ['6d5e', 'mango', 'lemon', 'river']],
            ['key sk-live-4f9a8b7c[get_3]6d5e4f3a2b1c99 and password: "mango [get_2] lemon river" ok', ['6d5e', 'mango', 'lemon', 'river']],
            ['AKIAIOSFODNN7[get_y]EXAMPLE and password: "mango [get_2] lemon river" ok', ['EXAMPLE', 'mango', 'lemon', 'river']],
            ['key sk-live-4f9a8[get_5]b7c6d5e4f3a2b1c and password: "mango [get_2] lemon river" ok', ['b7c6', 'mango', 'lemon', 'river']],
            ['token ghp_ABCDEFGHIJ[get_q]KLMNOPQRSTUVWXYZ0123456789ab and password: "[get_2]mango lemon river" ok', ['KLMNOP', 'mango', 'lemon', 'river']],
            ['sk-ant-api03-[get_a]AAAAbbbbCCCCdddd1111eeee and password: "mango [get_2] lemon river" ok', ['AAAAbbbb', 'mango', 'lemon', 'river']],
        ];
        for (const [said, leaks] of rows) {
            for (const text of [said, `${said}\n${said.split(' and ').reverse().join(' and ')}`]) {
                const mem = new ConversationMemory();
                mem.addMessage('bot-1', 1, text, 'bot', 'space');
                const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
                for (const leak of leaks) expect(kept, `${text} -> ${leak}`).not.toContain(leak);
                expect(kept, text).not.toMatch(/\[get_|[\ue000\ue001]/);
            }
        }
    });
    it('keeps the digits next to a private-use character the bot itself wrote (Opus on #2228)', () => {
        const mem = new ConversationMemory();
        mem.addMessage('bot-1', 1, 'Your code is \ue000482913 ok', 'bot', 'space');
        expect(mem.getConversationHistory('bot-1', 1)[0].message).not.toMatch(/[\ue000\ue001]/);
        expect(mem.getConversationHistory('bot-1', 1)[0].message).toContain('ok');
        const plain = new ConversationMemory();
        plain.addMessage('bot-1', 1, 'Order \ue000482913 shipped \ue001', 'bot', 'space');
        expect(plain.getConversationHistory('bot-1', 1)[0].message).toBe('Order 482913 shipped');
    });
    it('reads many unclosed think and People openers in linear time and as the regexes did (Opus on #2228)', () => {
        for (const said of ['<think>'.repeat(140_000), '[People on map: '.repeat(60_000), `${'<THINK> a [People on map: b\n'.repeat(20_000)}end`]) {
            const mem = new ConversationMemory();
            const started = Date.now();
            mem.addMessage('bot-1', 1, said, 'bot', 'space');
            expect(Date.now() - started).toBeLessThan(2500);
        }
        const same = [
            'a <think>x</think> b <think>y</think>c',
            'a <think>x <think>y</think> z</think> b',
            'a <THINK>x</Think>b</think>c <think>never',
            'p [People on map: a] q [People on map: b\nc] r [People on map: d] s',
            'no markers at all',
        ];
        for (const said of same) {
            const mem = new ConversationMemory();
            mem.addMessage('bot-1', 1, said, 'bot', 'space');
            const want = said
                .replace(/<think>[\s\S]*?<\/think>/gi, '')
                .replace(/\[People on map:.*?\]/g, '')
                .replace(/\n{3,}/g, '\n\n')
                .trim();
            expect(mem.getConversationHistory('bot-1', 1)[0].message, said).toBe(want);
        }
    });
    it('hides both secrets in a message over 60,000 characters, with a "[hidden]" of the bot\'s own, or with a text the hider rewrites (Opus on #2228)', () => {
        const core = 'key sk-live-4f9a8b7c[get_3]6d5e4f3a2b1c99 and password: "mango [get_2] lemon river" ok';
        const aws = 'AKIAIOSFODNN7[get_y]EXAMPLE and password: "mango [get_2] lemon river" ok';
        const rows: string[] = [
            `${'filler words go here '.repeat(3100)}${core}`,
            `${core} ${'filler words go here '.repeat(3100)}`,
            `${'filler words go here '.repeat(3100)}${aws}`,
            `As I said, the old one was [hidden]. ${core}`,
            `${core} then [hidden] and [hidden] again`,
            `As I said, [hidden]. ${aws}`,
            `${core} zw\u200bx`,
            `${core} word\u200b`,
            `${core} ab\\-cd`,
            `${aws} zw\u200bx`,
            `ab\\-cd ${aws}`,
            `${core} sk\\_test\\_abc zw\u200bx [hidden]`,
        ];
        for (const said of rows) {
            const mem = new ConversationMemory();
            mem.addMessage('bot-1', 1, said, 'bot', 'space');
            const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
            for (const leak of ['6d5e', 'c99', 'EXAMPLE', 'mango', 'lemon', 'river']) expect(kept, `${said.slice(-90)} -> ${leak}`).not.toContain(leak);
            expect(kept, said.slice(-90)).not.toMatch(/\[get_|[\ue000-\ue002]/);
        }
        // a "[hidden]" the bot wrote is kept as it was where nothing needs hiding
        const own = new ConversationMemory();
        own.addMessage('bot-1', 1, 'Done [get_3] and the old one was [hidden].', 'bot', 'space');
        expect(own.getConversationHistory('bot-1', 1)[0].message).toBe('Done  and the old one was [hidden].');
    });
    it('hides a key the bot\'s own "[hidden]" holds apart, with and without a numbered marker or a rewrite in the same message (Opus on #2228)', () => {
        const rows: [string, string[]][] = [
            ['key sk-live-4f9a8b7c[hidden]6d5e4f3a2b1c99 ok', ['6d5e', 'c99']],
            ['AKIAIOSFODNN7[hidden]EXAMPLE ok', ['EXAMPLE']],
            ['sk-ant-api03-[hidden]AAAAbbbbCCCCdddd1111eeee ok', ['AAAAbbbb']],
            ['key sk-live-4f9a8b7c[hidden]6d5e4f3a2b1c99 and password: "mango [get_2] lemon river" ok', ['6d5e', 'mango', 'lemon', 'river']],
            ['password: "mango [get_2] lemon river" and key sk-live-4f9a8b7c[hidden]6d5e4f3a2b1c99 ok', ['6d5e', 'mango', 'lemon', 'river']],
            ['key sk-live-4f9a8b7c[hidden]6d5e4f3a2b1c99 zw\u200bx ok', ['6d5e']],
            ['key sk-live-4f9a8b7c[hidden]6d5e4f3a2b1c99 ok [hidden] and key sk-live-4f9a8b7c[get_3]6d5e4f3a2b1c99', ['6d5e']],
            [`${'filler words go here '.repeat(3100)}key sk-live-4f9a8b7c[hidden]6d5e4f3a2b1c99 ok`, ['6d5e']],
        ];
        for (const [said, leaks] of rows) {
            const mem = new ConversationMemory();
            mem.addMessage('bot-1', 1, said, 'bot', 'space');
            const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
            for (const leak of leaks) expect(kept, `${said.slice(-90)} -> ${leak}`).not.toContain(leak);
            expect(kept, said.slice(-90)).not.toMatch(/\[get_|[\ue000-\ue002]/);
            expect(kept, said.slice(-90)).toContain('ok');
        }
        // nothing to hide: the bot's own "[hidden]" and the text around it stay as they were
        const calm = new ConversationMemory();
        calm.addMessage('bot-1', 1, 'It was [hidden], the file[hidden]name stays [get_4]', 'bot', 'space');
        expect(calm.getConversationHistory('bot-1', 1)[0].message).toBe('It was [hidden], the file[hidden]name stays');
    });
    it('hides a key or a code that a tool marker cut open by another marker, or by an invisible character, holds apart (Opus on #2228)', () => {
        const rows: [string, string[]][] = [
            ['key sk-ab[END_[get_2]TOOL_REQUEST]cdefghijkl1234567890', ['cdefghijkl', '1234567890']],
            ['The login code is 48[E[get_x]ND_TOOL_REQUEST]2913 ok', ['2913', '482913']],
            ['Your key is sk-proj-abcdefghij[END_TO\u200bOL_REQUEST]klmnopqrstuvwxyzABCD ok', ['klmnopqr']],
            ['token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd[get_[get_1]2]efghijklmnopqrstuvwxyz', ['efghijkl', 'abcd']],
            ['key sk-ab[END_[END_[get_2]TOOL_REQUEST]TOOL_REQUEST]cdefghijkl1234567890', ['cdefghijkl']],
            ['key sk-ab[END_[get_2]TOOL_REQUEST]cdefghijkl1234567890 and password: "mango [get_2] lemon river" ok', ['cdefghijkl', 'mango', 'lemon', 'river']],
        ];
        for (const [said, leaks] of rows) {
            const mem = new ConversationMemory();
            mem.addMessage('bot-1', 1, said, 'bot', 'space');
            const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
            for (const leak of leaks) expect(kept, `${said} -> ${leak}`).not.toContain(leak);
            expect(kept, said).not.toMatch(/\[get_|\[END_|[\ue000-\ue002]/);
        }
        // markers cut open by markers are gone from what is kept, and the text round them is kept
        const calm = new ConversationMemory();
        calm.addMessage('bot-1', 1, 'Done [END_[get_2]TOOL_REQUEST] and [get_[get_1]2] again', 'bot', 'space');
        expect(calm.getConversationHistory('bot-1', 1)[0].message).toBe('Done  and  again');
    });
    it('takes nested and unclosed brackets out of a long bot message in linear time (Opus on #2228)', () => {
        for (const said of ['['.repeat(60_000) + ']'.repeat(60_000), `[${'a'.repeat(60_000)}${']'.repeat(60_000)}`, '[get_'.repeat(30_000) + '1' + ']'.repeat(30_000), '[get_1]['.repeat(20_000)]) {
            const mem = new ConversationMemory();
            const started = Date.now();
            mem.addMessage('bot-1', 1, said, 'bot', 'space');
            expect(Date.now() - started).toBeLessThan(3000);
        }
    });
    it('takes out a People marker that a numbered marker held apart, and keeps none from either reading (CodeRabbit on #2240)', () => {
        const rows: [string, string][] = [
            ['Hello [Peo[get_1]ple on map: Sam] there', 'Hello  there'],
            ['Hello [Peo[get_x]ple on map: Sam] there', 'Hello  there'],
            ['Hello [People on map: Sam, [get_2]Ana] there', 'Hello  there'],
            ['Hello [Pe[get_1]ople on [get_22]map: Sam, Ana] there [get_3]', 'Hello  there'],
            ['Hello [People on map: Sam\nAna] there', 'Hello [People on map: Sam\nAna] there'],
        ];
        for (const [said, want] of rows) {
            const mem = new ConversationMemory();
            mem.addMessage('bot-1', 1, said, 'bot', 'space');
            expect(mem.getConversationHistory('bot-1', 1)[0].message, said).toBe(want);
        }
        // together with a key held apart by a marker in the same message, neither reading brings the marker back
        const both = new ConversationMemory();
        both.addMessage('bot-1', 1, 'Hi [Peo[get_1]ple on map: Sam] key sk-live-4f9a8b7c[get_3]6d5e4f3a2b1c99 and password: "mango [get_2] lemon river" ok', 'bot', 'space');
        const kept = both.getConversationHistory('bot-1', 1)[0].message;
        expect(kept).not.toMatch(/People|Sam|6d5e|mango|lemon|river|\[get_/);
        expect(kept).toContain('ok');
    });

    it.each([
        'GitHub_tokenはghp_1234567890abcdefghijABCDEFGHIJ1234 です',
        'OPENAI_API_KEYはsk-proj-abcdefghijklmnopqrstuvwxyzABCD',
        'API_KEY_VALUE是sk_live_abcdefghij1234',
        'mykey123کلیدsk-proj-abcdefghijklmnopqrstuvwxyzABCD',
        'contraseñare_XWcA8Yvo1234abcd',
    ])('keeps no key from a line where it follows an ASCII word and a few non-ASCII letters: %s (Opus H1 on #2244)', (said) => {
        for (const add of ['addMessage', 'addPrivateReply'] as const) {
            const mem = new ConversationMemory();
            if (add === 'addMessage') mem.addMessage('bot-1', 1, said, 'bot', 'space');
            else mem.addPrivateReply('bot-1', 1, said, 'space');
            const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
            expect(kept, add).not.toMatch(/ghp_1234|sk-proj-abcd|sk_live_abcd|re_XWcA/);
        }
    });
});

describe('ConversationMemory: a tool marker the bot\'s own "[hidden]" holds open (Opus L1 on #2244)', () => {
    it('keeps no tail of a key broken by Indic letters and a marker that a "[hidden]" splits', () => {
        for (const add of ['addMessage', 'addPrivateReply'] as const) {
            const mem = new ConversationMemory();
            const said = 'ghp_123456क्‍ष7890abc[ge[hidden]t_2]defghijABCDEFGHIJ1234';
            if (add === 'addMessage') mem.addMessage('bot-1', 1, said, 'bot', 'space');
            else mem.addPrivateReply('bot-1', 1, said, 'space');
            const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
            expect(kept, add).not.toMatch(/defghij|ABCDEFGHIJ|7890abc/);
        }
    });

    it.each(['\ue000', '\ue001', '\ue000\ue001', '\ue002'])('keeps no key from a line where a private-use character sits between a word and the key (Opus on #2245)', (glyph) => {
        for (const said of [`token${glyph}ghp_1234567890abcdefghijABCDEFGHIJ1234`, `It was 2${glyph}sk-proj-abcdefghijklmnopqrstuvwxyzABCD`, `token${glyph}Authorization = Bearer abcdefghijklmnop12345`]) {
            for (const add of ['addMessage', 'addPrivateReply'] as const) {
                const mem = new ConversationMemory();
                if (add === 'addMessage') mem.addMessage('bot-1', 1, said, 'bot', 'space');
                else mem.addPrivateReply('bot-1', 1, said, 'space');
                const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
                expect(kept, JSON.stringify(said)).not.toMatch(/ghp_1234|sk-proj-abcd|abcdefghijklmnop12345/);
            }
        }
    });

    it.each(['\ue000', '\ue001', '\ue002'])('keeps no key or password from a line a private-use character sits inside or in front of (Opus on #2245)', (glyph) => {
        for (const said of [`gh${glyph}p_1234567890abcdefghijABCDEFGHIJ1234`, `ghp_abcde[get_${glyph}2]fghijABCDEFGHIJ1234567890abcd`, `password: hunter${glyph}2x`, `password: hun${glyph}ter2x`, `token${glyph}gh${glyph}p_1234567890abcdefghijABCDEFGHIJ1234`, `token${glyph}ghp_1234567890abcdefghijABCDEFGHIJ1234`]) {
            for (const add of ['addMessage', 'addPrivateReply'] as const) {
                const mem = new ConversationMemory();
                if (add === 'addMessage') mem.addMessage('bot-1', 1, said, 'bot', 'space');
                else mem.addPrivateReply('bot-1', 1, said, 'space');
                const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
                expect(kept, JSON.stringify(said)).not.toMatch(/ghp_|1234567890|abcdefghij|hunter|fghijABC|\b2x/);
            }
        }
    });

    it.each(['\ue000', '\ue001', '\ue002'])('keeps no secret from a line that already holds a "[hidden]" beside it and a glyph in it (Opus N1 on #2245)', (glyph) => {
        for (const said of [`password: hunter2x[hidden]`, `password: hunter${glyph}2x[hidden]`, `ghp_123456${glyph}7890abc[ge[hidden]t_2]defghijABCDEFGHIJ1234`, `Authorization: Bearer sk-proj-abcdefghijklmnopqrstuvwxyzAB${glyph}CD[hidden]`]) {
            for (const add of ['addMessage', 'addPrivateReply'] as const) {
                const mem = new ConversationMemory();
                if (add === 'addMessage') mem.addMessage('bot-1', 1, said, 'bot', 'space');
                else mem.addPrivateReply('bot-1', 1, said, 'space');
                const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
                expect(kept, JSON.stringify(said)).not.toMatch(/hunter|\b2x|sk-proj|abcdefghij|defghij/);
            }
        }
    });

    it.each(['\ue000', '\ue002'])('keeps the words after a marker the readings disagree about, with no [hidden] where there is no secret (CodeRabbit on #2240)', (glyph) => {
        for (const said of [`Hello [get_${glyph}2] there`, `Hello [get_${glyph}2] there and more words`]) {
            for (const add of ['addMessage', 'addPrivateReply'] as const) {
                const mem = new ConversationMemory();
                if (add === 'addMessage') mem.addMessage('bot-1', 1, said, 'bot', 'space');
                else mem.addPrivateReply('bot-1', 1, said, 'space');
                const kept = mem.getConversationHistory('bot-1', 1).map((m) => m.message).join('\n');
                expect(kept, add).not.toContain('[hidden]');
                expect(kept, add).toContain('there');
            }
        }
    });
});
