/**
 * A Brick changing itself when its owner asks (ai/BrickSelf.ts): what is sent to Orbit, what the card gets, and that nothing
 * changes in a reply that already read words from outside the chat.
 */
import { describe, it, expect, vi } from 'vitest';
import { CHANGE_MYSELF_TOOL, readsOutside, runSelfTool, selfToolDefinition, type SelfToolContext } from '../ai/BrickSelf';
import type { BrickNote } from '../ai/BrickTools';
import { AIService } from '../ai/AIService';
import { runAnswerTool } from '../ai/AnswerTools';

const context = (change = vi.fn(), over: Partial<SelfToolContext> = {}) => {
    const notes: BrickNote[] = [];
    const brickSelfState = vi.fn(async () => {
        const last = notes.find((note) => note.kind === 'changed');
        return { name: last?.kind === 'changed' && last.name ? last.name.after : 'Pixel', characterTextureId: 'brick-orange', chatInstructions: 'Short.' };
    });
    return { change, notes, brickSelfState, ctx: { admin: { changeBrickItself: change, brickSelfState }, botId: 'brick-1', userId: 'uuid-alice', notes, readOutside: false, ...over } };
};

describe('change_myself', () => {
    it('executes an offered change only for a signed-in owner alone in the direct chat', async () => {
        const service = new AIService(null!, null!, '');
        const memory = { userUuid: 'owner', isGuest: false, dmRoomId: 'dm', pendingBricks: [] as BrickNote[], outsideRead: false };
        Object.assign(service, { conversationMemory: { getMemory: () => memory } });
        service.noteBrick('brick', { ownerUuid: 'owner', isDefault: false });
        const admin = {
            isConfigured: () => true,
            brickSelfState: vi.fn(async () => ({ name: 'Brick', characterTextureId: null, chatInstructions: null })),
            changeBrickItself: vi.fn(async () => ({ changed: { name: { before: 'Brick', after: 'Chef' } } })),
        };
        const call = { id: 'call', name: CHANGE_MYSELF_TOOL, arguments: JSON.stringify({ name: 'Chef' }) };
        const send = (channel: 'world' | 'dm', present?: string[], offered = true) => service['executeToolCalls'](
            [call], undefined, admin as never, new Map(), undefined, undefined, 'brick', 4, undefined, null, false,
            'own-key', undefined, present, false, false, false, undefined, channel, undefined, undefined,
            { apps: new Map(), offered: new Set(offered ? [CHANGE_MYSELF_TOOL] : []) }
        );
        await send('world');
        await send('dm', ['another']);
        await send('dm', undefined, false);
        memory.isGuest = true;
        await send('dm');
        memory.isGuest = false;
        memory.userUuid = 'visitor';
        await send('dm');
        memory.userUuid = 'owner';
        memory.outsideRead = true;
        await send('dm');
        expect(admin.brickSelfState).not.toHaveBeenCalled();
        memory.outsideRead = false;
        await send('dm');
        expect(admin.changeBrickItself).toHaveBeenCalledTimes(1);
        expect(memory.pendingBricks).toEqual([{ kind: 'changed', name: { before: 'Brick', after: 'Chef' } }]);
    });

    it('sends what was asked to Orbit and keeps it for the card', async () => {
        const change = vi.fn(async () => ({
            changed: { name: { before: 'Pixel', after: 'Chef' }, characterTextureId: { before: 'brick-orange', after: 'brick-teal' }, chatInstructions: { before: 'Short.', after: 'Short.\n\nBe playful.' } },
        }));
        const { ctx, notes } = context(change);
        const result = await runSelfTool({ name: '  Chef ', look: 'teal', add_personality: 'Be playful.' }, ctx);
        expect(change).toHaveBeenCalledWith('brick-1', 'uuid-alice', { expected: { name: 'Pixel', characterTextureId: 'brick-orange', chatInstructions: 'Short.' }, name: 'Chef', characterTextureId: 'brick-teal', personality: { mode: 'add', text: 'Be playful.' } });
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

    it('does not change any field when the prior value cannot be shown or restored', async () => {
        for (const prior of [
            { name: '' }, { name: ' Pixel ' }, { name: 'a'.repeat(101) }, { characterTextureId: ' invalid ' },
            { chatInstructions: ' x ' }, { chatInstructions: 'a'.repeat(4001) }, { chatInstructions: 'password: hunter2-Secret!9' },
        ]) {
            const { ctx, change, notes, brickSelfState } = context();
            brickSelfState.mockResolvedValueOnce({ name: 'Pixel', characterTextureId: 'brick-orange', chatInstructions: 'Short.', ...prior });
            await runSelfTool({ name: 'Chef', look: 'red', new_personality: 'Be formal.' }, ctx);
            expect(change).not.toHaveBeenCalled();
            expect(notes).toEqual([]);
        }
    });

    it('accepts an addition above a thousand characters when the resulting value fits the settings page', async () => {
        const addition = 'x'.repeat(3992);
        const change = vi.fn(async () => ({ changed: { chatInstructions: { before: 'Short.', after: 'Short.\n\n' + addition } } }));
        const { ctx } = context(change);
        expect(await runSelfTool({ add_personality: addition }, ctx)).toMatchObject({ changed: true });
        expect(change).toHaveBeenCalledWith('brick-1', 'uuid-alice', { expected: { chatInstructions: 'Short.' }, personality: { mode: 'add', text: addition } });
    });

    it('sends the prior value even when it was unset, and keeps the prior look for Undo', async () => {
        const change = vi.fn(async () => ({ changed: {
            characterTextureId: { before: 'woka-old', after: 'brick-teal' }, chatInstructions: { before: null, after: 'Short.' },
        } }));
        const { ctx, notes } = context(change);
        ctx.admin.brickSelfState = async () => ({ name: 'Brick', characterTextureId: 'woka-old', chatInstructions: null });
        await runSelfTool({ look: 'teal', add_personality: 'Short.' }, ctx);
        expect(change).toHaveBeenCalledWith('brick-1', 'uuid-alice', expect.objectContaining({ expected: { characterTextureId: 'woka-old', chatInstructions: null } }));
        expect(notes).toMatchObject([{ look: { before: 'woka-old' }, personality: { before: null } }]);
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

    it('rejects an unrepresentable new value before saving, without shortening it or saving a second field', async () => {
        for (const invalid of [
            { new_personality: 'Sign in with password: hunter2-Secret!9' },
            { new_personality: '語'.repeat(11000) }, { name: 'x'.repeat(101) }, { name: 'password: hunter2-Secret!9' },
            { new_personality: 'x', add_personality: 'y' }, { add_personality: 'a'.repeat(3993) },
        ]) {
            const { ctx, notes, change } = context();
            await runSelfTool({ look: 'green', ...invalid }, ctx);
            expect(change).not.toHaveBeenCalled();
            expect(notes).toEqual([]);
        }
    });
});

describe('how much it says', () => {
    it('keeps answer length on its existing save path', async () => {
        const changeAnswerLength = vi.fn(async () => ({ before: { length: 'match' as const, topics: [] }, after: { length: 'short' as const, topics: [] } }));
        const result = await runAnswerTool({ length: 'short' }, { admin: { changeAnswerLength }, botId: 'b1', userId: 'u1', notes: [] });
        expect(changeAnswerLength).toHaveBeenCalledOnce();
        expect(result.ok).toBe(true);
    });
});
