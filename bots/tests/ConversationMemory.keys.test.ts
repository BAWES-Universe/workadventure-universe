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
});
