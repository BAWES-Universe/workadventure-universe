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
});
