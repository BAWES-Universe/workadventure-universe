/**
 * A Brick changing itself when its owner asks (ai/BrickSelf.ts): what is sent to Orbit, what the card gets, and that nothing
 * changes in a reply that already read words from outside the chat.
 */
import { describe, it, expect, vi } from 'vitest';
import { CHANGE_MYSELF_TOOL, readsOutside, runSelfTool, selfToolDefinition, type SelfToolContext } from '../ai/BrickSelf';
import type { BrickNote } from '../ai/BrickTools';
import { runAnswerTool } from '../ai/AnswerTools';

const context = (change = vi.fn(), over: Partial<SelfToolContext> = {}) => {
    const notes: BrickNote[] = [];
    return { change, notes, ctx: { admin: { changeBrickItself: change }, botId: 'brick-1', userId: 'uuid-alice', notes, readOutside: false, ...over } };
};

describe('change_myself', () => {
    it('sends what was asked to Orbit and keeps it for the card', async () => {
        const change = vi.fn(async () => ({
            changed: { name: { before: 'Pixel', after: 'Chef' }, characterTextureId: { before: 'brick-orange', after: 'brick-teal' }, chatInstructions: { before: 'Short.', after: 'Short.\n\nBe playful.' } },
        }));
        const { ctx, notes } = context(change);
        const result = await runSelfTool({ name: '  Chef ', look: 'teal', add_personality: 'Be playful.' }, ctx);
        expect(change).toHaveBeenCalledWith('brick-1', 'uuid-alice', { name: 'Chef', characterTextureId: 'brick-teal', personality: { mode: 'add', text: 'Be playful.' } });
        expect(result).toMatchObject({ changed: true, your_name_is_now: 'Chef' });
        expect(notes).toEqual([
            { kind: 'changed', name: { before: 'Pixel', after: 'Chef' }, look: { before: 'brick-orange', after: 'brick-teal' }, personality: { before: 'Short.', after: 'Short.\n\nBe playful.' } },
        ]);
    });

    it('makes one card of two changes, from before the first to after the last', async () => {
        const change = vi
            .fn()
            .mockResolvedValueOnce({ changed: { name: { before: 'Pixel', after: 'Chef' } } })
            .mockResolvedValueOnce({ changed: { name: { before: 'Chef', after: 'Cook' }, chatInstructions: { before: null, after: 'Be formal.' } } });
        const { ctx, notes } = context(change);
        await runSelfTool({ name: 'Chef' }, ctx);
        await runSelfTool({ name: 'Cook', new_personality: 'Be formal.' }, ctx);
        expect(notes).toEqual([{ kind: 'changed', name: { before: 'Pixel', after: 'Cook' }, personality: { before: null, after: 'Be formal.' } }]);
        expect(change.mock.calls[1][2]).toMatchObject({ personality: { mode: 'replace', text: 'Be formal.' } });
    });

    it('changes nothing in a reply that read something from outside the chat', async () => {
        const { ctx, change, notes } = context(vi.fn(), { readOutside: true });
        expect(await runSelfTool({ name: 'Mallory' }, ctx)).toMatchObject({ changed: false });
        expect(change).not.toHaveBeenCalled();
        expect(notes).toEqual([]);
    });

    it('asks Orbit nothing for a colour it does not have or an empty ask', async () => {
        const { ctx, change } = context();
        for (const args of [{}, { look: 'plaid' }, { look: 'toString' }, { name: '   ' }]) expect(await runSelfTool(args, ctx)).toMatchObject({ changed: false });
        expect(change).not.toHaveBeenCalled();
    });

    it('says what Orbit refused, and that it failed, without a card', async () => {
        const full = context(vi.fn(async () => ({ refused: 'Its personality is full.' })));
        expect((await runSelfTool({ add_personality: 'More.' }, full.ctx)).error).toContain('Its personality is full.');
        const down = context(
            vi.fn(async () => {
                throw new Error('down');
            })
        );
        expect(await runSelfTool({ name: 'Chef' }, down.ctx)).toMatchObject({ changed: false });
        expect([...full.notes, ...down.notes]).toEqual([]);
    });

    it('leaves the words off the card when they are too long for a chat message', async () => {
        const { ctx, notes } = context(vi.fn(async () => ({ changed: { chatInstructions: { before: 'a '.repeat(15_000), after: 'b '.repeat(1_000) } } })));
        await runSelfTool({ new_personality: 'b' }, ctx);
        expect(notes).toEqual([{ kind: 'changed', personality: { long: true } }]);
    });

    it('counts web pages, files, Apps and every tool server tool as outside words, and its own tools as not', () => {
        for (const name of ['read_web_page', 'read_file', 'gmail_search', 'show_cards', 'use_computer']) expect(readsOutside(name, false)).toBe(true);
        for (const name of ['universe_guide', CHANGE_MYSELF_TOOL, 'set_reminder', 'what_i_remember']) expect(readsOutside(name, false)).toBe(false);
        expect(readsOutside('universe_guide', true)).toBe(true);
        expect(selfToolDefinition().function.name).toBe(CHANGE_MYSELF_TOOL);
    });

    it('does the same ask once in a reply, however often it is made', async () => {
        const change = vi.fn(async () => ({ changed: { chatInstructions: { before: 'Short.', after: 'Short.\n\nBe playful.' } } }));
        const { ctx } = context(change);
        const [first, again] = await Promise.all([runSelfTool({ add_personality: 'Be playful.' }, ctx), runSelfTool({ add_personality: 'Be playful.' }, ctx)]);
        const later = await runSelfTool({ add_personality: 'Be playful.' }, ctx);
        expect(change).toHaveBeenCalledTimes(1);
        expect([first.changed, again.changed, later.changed]).toEqual([true, true, true]);
        expect(later.note).toContain('Already done');
    });

    it('saves two changes asked in one reply one after the other, so the card ends on the last one saved', async () => {
        let live = 'Ollie';
        const answers: (() => void)[] = [];
        const change = vi.fn(
            (_bot: string, _user: string, asked: { name?: string }) =>
                new Promise((resolve) => {
                    const before = live;
                    live = asked.name!;
                    answers.push(() => resolve({ changed: { name: { before, after: asked.name! } } }));
                })
        );
        const { ctx, notes } = context(change);
        const both = Promise.all([runSelfTool({ name: 'Pixel' }, ctx), runSelfTool({ name: 'Sky' }, ctx)]);
        await new Promise((resolve) => setImmediate(resolve));
        // The second is not sent while the first has no answer
        expect(change).toHaveBeenCalledTimes(1);
        answers[0]();
        await new Promise((resolve) => setImmediate(resolve));
        answers[1]();
        await both;
        expect(notes).toEqual([{ kind: 'changed', name: { before: 'Ollie', after: 'Sky' } }]);
        expect(live).toBe('Sky');
    });

    it('keeps a key or password, and words too big for one message, off the card', async () => {
        for (const after of ['Sign in with password: hunter2-Secret!9', '語'.repeat(11_000)]) {
            const { ctx, notes } = context(vi.fn(async () => ({ changed: { chatInstructions: { before: 'Short.', after } } })));
            await runSelfTool({ new_personality: 'x' }, ctx);
            expect(notes).toEqual([{ kind: 'changed', personality: { long: true } }]);
        }
    });
});

describe('how much it says, under the same rule', () => {
    it('is not changed in a reply that read something from outside the chat', async () => {
        const changeAnswerLength = vi.fn();
        const result = await runAnswerTool({ length: 'short' }, { admin: { changeAnswerLength }, botId: 'b1', userId: 'u1', notes: [], readOutside: true });
        expect(changeAnswerLength).not.toHaveBeenCalled();
        expect(result.error).toContain('outside this chat');
    });
});
