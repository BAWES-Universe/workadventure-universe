/**
 * Lines that wait behind an answer are answered together only when they come from the same place: a spoken yes counts only
 * where its question was asked, and one batch has one place.
 */
import { describe, expect, it, vi } from 'vitest';
import { DmReplyService, type DmPerson, type DmReply, type DmReplyHooks } from '../server/DmReplyService';

const person: DmPerson = { matrixUserId: '@sam:example.test', uuid: 'uuid-1', name: 'Sam', isGuest: false };

/** A service whose first answer is held until `release`, so what follows waits behind it. */
function setup() {
    const turns: Array<{ text: string; via?: string }> = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const service = Object.create(DmReplyService.prototype) as DmReplyService;
    Object.assign(service, {
        queues: new Map(),
        waiting: new Map(),
        replyNow: vi.fn(async (_bot: string, _person: DmPerson, text: string, _files: unknown, hooks: DmReplyHooks): Promise<DmReply> => {
            turns.push({ text, ...(hooks.via ? { via: hooks.via } : {}) });
            if (turns.length === 1) await held;
            return { text: 'ok', media: [] };
        }),
    });
    const say = (text: string, via?: string) => service.reply('b1', person, text, [], { outLoud: true, ...(via ? { via } : {}) });
    return { say, turns, release: () => release() };
}

describe('lines that wait behind an answer', () => {
    it.each([
        ['the game and then a device', undefined, 'watch'],
        ['a device and then the game', 'watch', undefined],
        ['one device and then another', 'watch', 'speaker'],
    ])('are not merged from %s', async (_what, first, second) => {
        const t = setup();
        const replies = [t.say('hello'), t.say('send it', first), t.say('yes', second)];
        t.release();
        await Promise.all(replies);
        expect(t.turns).toEqual([{ text: 'hello' }, { text: 'send it', ...(first ? { via: first } : {}) }, { text: 'yes', ...(second ? { via: second } : {}) }]);
    });

    it.each([[undefined], ['watch']])('are merged from one place (%s)', async (via) => {
        const t = setup();
        const replies = [t.say('hello'), t.say('send it', via), t.say('to Ali', via)];
        t.release();
        await Promise.all(replies);
        expect(t.turns).toEqual([{ text: 'hello' }, { text: 'send it\nto Ali', ...(via ? { via } : {}) }]);
    });
});
