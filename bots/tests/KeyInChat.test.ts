import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    KEY_REDACTED_FIELD,
    KEY_REMOVED,
    holdsAKey,
    holdsAKeyAnywhere,
    keyInChatReply,
    keyStillInChatReply,
    whichAppReply,
    keyRemovedMark,
    markedLanguage,
    withoutKeys,
} from '../matrix/KeyInChat';

describe('holdsAKey', () => {
    it.each([
        ['sk_', 'live_51Habcdefghijklmnop12345'].join(''),
        ['my key is sk_', 'test_abcdefghijklmnopqrstuvwx ok?'].join(''),
        ['pk_', 'live_abcdefghijklmnop'].join(''),
        ['sk-', 'proj-abcdefghijklmnopqrstuvwxyz0123'].join(''),
        ['gh', 'p_abcdefghijklmnopqrstuvwxyz0123456789'].join(''),
        ['xo', 'xb-1234567890-abcdefghij'].join(''),
        ['AK', 'IAABCDEFGHIJKLMNOP'].join(''),
        'Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345',
        // RFC 6750: a token of letters only is a token
        'Authorization: Bearer abcdefghijklmnopqrstuvwxyzABCD',
        'bearer ABCDEFGHIJKLMNOPQRSTUVWXYZ.',
        ['AI', 'za', 'SyA1234567890abcdefghijklmnopqrstuv'].join(''),
        ['gs', 'k_', 'abcdefghij1234567890abcdefghij1234567890abcdefghij12'].join(''),
        ['xa', 'i-', 'abcdefghij1234567890abcdefghij1234567890'].join(''),
        ['r', '8_', 'abcdefghij1234567890abcdefghij1234567'].join(''),
        // Hugging Face tokens are often letters only
        ['h', 'f_', 'abcdefghijklmnopqrstuvwxyzABCDEFGH'].join(''),
        ['gl', 'pat-', 'abcdefghij1234567890'].join(''),
        ['wh', 'sec_', 'abcdefghij1234567890abcdefgh'].join(''),
        ['-----BEGIN ', 'PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEA'].join(''),
        ['-----BEGIN OPENSSH ', 'PRIVATE KEY-----<br>b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ'].join(''),
        ['sk-', '0123456789abcdef0123456789abcdef'].join(''),
        ['sk-', 'lf-1a2b3c4d-1234-5678-9abc-123456789012'].join(''),
        ['s', 'k_', '0123456789abcdef0123456789abcdef0123456789abcdef'].join(''),
        ['gh', 'r_abcdefghijklmnopqrstuvwxyz0123456789'].join(''),
        ['np', 'm_abcdefghijklmnopqrstuvwxyz0123456789'].join(''),
        ['GOC', 'SPX-abcdefghijklmnopqrstuvwxyz01'].join(''),
        ['ya', '29.a0AfH6SMBabcdefghijklmnopqrstuvwxyz'].join(''),
        ['S', 'G.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ'].join(''),
        ['nt', 'n_123456789012abcdefghijklmnopqrstuvwxyzABCDEF'].join(''),
        ['sec', 'ret_abcdefghij1234567890abcdefghij1234567890abc'].join(''),
        ['lin', '_api_abcdefghijklmnopqrstuvwxyz0123456789ABCD'].join(''),
        ['xa', 'pp-1-A0123456789-1234567890123-abcdef0123456789'].join(''),
        ['AS', 'IAABCDEFGH2JKLMNOP'].join(''),
    ])('catches %s', (words) => {
        expect(holdsAKey(words)).toBe(true);
    });

    it.each([
        'hello',
        'sk_live_ is how Example keys start',
        'what is a key?',
        'the sk-ill is good',
        'bearer of bad news',
        '',
        '.sk-cube-grid-animation-delay-wrapper { color: red }',
        'Authorization: Bearer YOUR_ACCESS_TOKEN_GOES_HERE',
        'send it as Bearer YOUR-ACCESS-TOKEN-GOES-HERE.',
        'the token is refreshToken2',
        'your verification code is 482913',
        'set hf_hub_download_from_the_model_repository to true',
        '-----BEGIN PUBLIC KEY-----',
        'the file starts with -----BEGIN PRIVATE KEY----- and then a long block of letters',
        '.sk-cube-grid-animation-delay-wrapper-2 { color: red }',
        'sk-spinner-wave-rect1-animation-delay',
        'ASIAPACIFICCOUNTRIES',
        'set npm_config_registry and client_secret_value',
    ])('lets %j through', (words) => {
        expect(holdsAKey(words)).toBe(false);
    });

    it('costs a set amount on a long line of look-alikes', () => {
        const started = Date.now();
        expect(holdsAKey('sk-'.repeat(22_000))).toBe(false);
        expect(holdsAKey('-AIza'.repeat(13_000))).toBe(false);
        expect(holdsAKey('-glpat-'.repeat(10_000))).toBe(false);
        expect(Date.now() - started).toBeLessThan(2_000);
    });

    it('holds the same shapes as the message box', () => {
        const shapes = (path: string) =>
            /const KEY_SHAPES[^=]*= \[\n([\s\S]*?)\n\];/.exec(readFileSync(resolve(__dirname, path), 'utf8'))?.[1];
        expect(shapes('../matrix/KeyInChat.ts')).toBeTruthy();
        expect(shapes('../../play/src/front/Chat/Bricks/Apps/KeyShapes.ts')).toBe(shapes('../matrix/KeyInChat.ts'));
    });

    it('answers nothing for no words', () => {
        expect(holdsAKey(undefined)).toBe(false);
        expect(holdsAKey(null)).toBe(false);
    });
});

describe('keyStillInChatReply', () => {
    it('opens like the short line and also says to delete the written message, in every language', () => {
        expect(keyStillInChatReply('en')).toBe(
            "That looks like a key, so I didn't use it. The message is still in this chat, though: please delete it and change that key, because anyone who saw or heard it could use it. Keys don't go in chat. Ask me to connect the app and I'll give you a safe form for the new one."
        );
        for (const language of ['en', 'ar', 'ca', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'pt', 'zh'] as const) {
            const opening = keyInChatReply(language).split(/(?<=[.。])/)[0];
            expect(keyStillInChatReply(language).startsWith(opening)).toBe(true);
            expect(keyStillInChatReply(language).length).toBeGreaterThan(keyInChatReply(language).length);
        }
    });
});

describe('keyInChatReply', () => {
    it('speaks every language the notes do, and never repeats a key', () => {
        for (const language of ['en', 'ar', 'ca', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'pt', 'zh'] as const) {
            expect(keyInChatReply(language).length).toBeGreaterThan(10);
        }
    });

    it('says it did not use the key and to change it, in every language, and promises nothing a spoken key makes untrue', () => {
        expect(keyInChatReply('en')).toBe(
            "That looks like a key, so I didn't use it. Please change that key, because anyone who saw or heard it could use it. Keys don't go in chat."
        );
        const seen = new Set<string>([keyInChatReply('en')]);
        for (const language of ['ar', 'ca', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'pt', 'zh'] as const) {
            const words = keyInChatReply(language);
            expect(seen.has(words)).toBe(false);
            seen.add(words);
        }
    });
});

describe('whichAppReply', () => {
    it("asks in the game's language, and in English for one it does not know", () => {
        expect(whichAppReply('fr-FR')).toBe('Pour quelle app est cette clé ?');
        expect(whichAppReply('ar-SA')).toMatch(/المفتاح/);
        for (const unknown of ['dsb-DE', 'constructor', '', undefined, 7]) {
            expect(whichAppReply(unknown)).toBe('Which app is this key for?');
        }
    });
});

describe('the mark kept for a voice note', () => {
    it('keeps the language and nothing else of the words', () => {
        for (const language of ['ar', 'ca', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'pt', 'zh'] as const) {
            const mark = keyRemovedMark(language);
            expect(holdsAKey(mark)).toBe(true);
            expect(markedLanguage(mark)).toBe(language);
        }
        expect(keyRemovedMark('en')).toBe(KEY_REMOVED);
        expect(markedLanguage(KEY_REMOVED)).toBeUndefined();
        expect(markedLanguage('see you (ja)')).toBeUndefined();
    });
});

// CodeRabbit on #2114 (review of d098522a): what the durable inbox may keep
describe('withoutKeys: nothing that holds a key, in a value or in a name, and nothing unchecked, is kept', () => {
    const KEY = ['sk_', 'live_51Habcdefghijklmnop12345'].join('');
    const nested = (levels: number, leaf: unknown): unknown => {
        let value = leaf;
        for (let i = 0; i < levels; i++) value = { next: value };
        return value;
    };

    it('a property NAME that holds a key is left out with its value, and the content says one was there', () => {
        const clean = withoutKeys({ type: 'm.room.message', content: { body: 'hi', [KEY]: 'x', fine: { [`Bearer ${'a'.repeat(30)}`]: 1, ok: 2 } } }) as { content: Record<string, unknown> };
        const text = JSON.stringify(clean);
        expect(text).not.toContain(KEY);
        expect(text).not.toContain('a'.repeat(30));
        expect(clean.content.body).toBe('hi');
        expect(clean.content.fine).toEqual({ ok: 2 });
        expect(clean.content[KEY_REDACTED_FIELD]).toBe(true);
    });

    it('ordinary property names are kept, and an event with no key is returned as it is', () => {
        const event = { type: 'm.room.message', content: { msgtype: 'm.text', body: 'hello', 'm.relates_to': { rel_type: 'x' } } };
        expect(withoutKeys(event)).toBe(event);
    });

    it('a name like __proto__ is data: it is kept as its own property and changes no prototype', () => {
        const event = JSON.parse('{"content":{"body":"hi","__proto__":{"polluted":true}}}');
        const clean = withoutKeys({ ...event, extra: KEY }) as { content: Record<string, unknown> };
        expect(Object.prototype.hasOwnProperty.call(clean.content, '__proto__')).toBe(true);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect((clean.content as { polluted?: unknown }).polluted).toBeUndefined();
    });

    it('a subtree below the depth limit is never kept unchecked: a key hidden down there does not reach the store, and a very deep event cannot blow the stack', () => {
        const deep = { type: 'm.room.message', content: { body: 'hi', extra: nested(20, `here: ${KEY}`) } };
        const clean = withoutKeys(deep);
        expect(JSON.stringify(clean)).not.toContain(KEY);
        // the rest of the event is as it was
        expect((clean as typeof deep).content.body).toBe('hi');
        // a deep subtree with no key in it is left out too (nothing deeper than the limit is kept), and the content is not marked as holding a key
        const quiet = withoutKeys({ type: 'm.room.message', content: { body: 'hi', extra: nested(20, 'plain') } }) as { content: Record<string, unknown> };
        expect(JSON.stringify(quiet)).not.toContain('plain');
        expect(quiet.content[KEY_REDACTED_FIELD]).toBeUndefined();
        // a nesting no real event has
        const huge = nested(100_000, KEY) as object;
        expect(() => withoutKeys({ content: { body: 'x', huge } })).not.toThrow();
        expect(JSON.stringify(withoutKeys({ content: { body: 'x', huge } }))).not.toContain(KEY);
    });

    // CodeRabbit on 27ab3385: the cut subtree is looked at (iteratively), so a key down there still sets the refusal mark
    it('a key below the depth limit sets the refusal mark; clean deep content does not; a key in a deep property NAME or very deep chain is found too', () => {
        const marked = withoutKeys({ type: 'm.room.message', content: { body: 'hi', extra: nested(20, `here: ${KEY}`) } }) as { content: Record<string, unknown> };
        expect(marked.content[KEY_REDACTED_FIELD]).toBe(true);
        expect(marked.content.body).toBe('hi');
        const named = withoutKeys({ type: 'm.room.message', content: { body: 'hi', extra: nested(20, { [KEY]: 1 }) } }) as { content: Record<string, unknown> };
        expect(named.content[KEY_REDACTED_FIELD]).toBe(true);
        const huge = withoutKeys({ type: 'm.room.message', content: { body: 'hi', huge: nested(100_000, KEY) } }) as { content: Record<string, unknown> };
        expect(huge.content[KEY_REDACTED_FIELD]).toBe(true);
        const quiet = withoutKeys({ type: 'm.room.message', content: { body: 'hi', extra: nested(20, 'plain') } }) as { content: Record<string, unknown> };
        expect(quiet.content[KEY_REDACTED_FIELD]).toBeUndefined();
        expect(holdsAKeyAnywhere(nested(50, KEY))).toBe(true);
        expect(holdsAKeyAnywhere(nested(50, 'plain'))).toBe(false);
        // a value too large to be looked at whole is refused (no real event is that large), never passed as clean
        expect(holdsAKeyAnywhere(new Array(250_000).fill(0))).toBe(true);
    });

    it('a list below the limit is cut the same way', () => {
        const list = (levels: number, leaf: unknown): unknown => (levels === 0 ? leaf : [list(levels - 1, leaf)]);
        const clean = withoutKeys({ content: { body: 'x', deep: list(20, KEY) } });
        expect(JSON.stringify(clean)).not.toContain(KEY);
    });
});
