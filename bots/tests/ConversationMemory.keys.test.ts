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
});
