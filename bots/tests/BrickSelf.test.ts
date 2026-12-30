/**
 * A Brick changing itself when its owner asks (ai/BrickSelf.ts): what is sent to Orbit, what the card gets, and that nothing
 * changes in a reply that already read words from outside the chat.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';
import { CHANGE_MYSELF_TOOL, VOICES_FOR_ME_TOOL, isSelfTool, readsOutside, runSelfTool, runVoicesTool, selfToolDefinition, voicesToolDefinition, type SelfToolContext } from '../ai/BrickSelf';
import type { BrickNote } from '../ai/BrickTools';
import { AdminApiService } from '../server/AdminApiService';
import { runAnswerTool } from '../ai/AnswerTools';

const context = (change = vi.fn(), over: Partial<SelfToolContext> = {}) => {
    const notes: BrickNote[] = [];
    return { change, notes, ctx: { admin: { changeBrickItself: change, voicesForBrick: vi.fn() }, botId: 'brick-1', userId: 'uuid-alice', notes, readOutside: false, ...over } };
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

describe('changing its voice', () => {
    const voiceNow = (over: Partial<{ name: string | null; on: boolean }> = {}) => ({ changed: { voice: { name: 'Lily', on: true, ...over } } });

    it('sends only the voice settings asked for, and says the way back since there is no card', async () => {
        const change = vi.fn(async () => voiceNow());
        const { ctx, notes } = context(change);
        const result = await runSelfTool({ voice_id: ' v-soft ', voice_language: 'ar', voice_style: 'restrained' }, ctx);
        expect(change).toHaveBeenCalledWith('brick-1', 'uuid-alice', { voice: { voiceId: 'v-soft', language: 'ar', expression: 'restrained' } });
        expect(result).toMatchObject({ changed: true, your_voice_is_now: 'Lily', your_voice_is_on: true });
        expect(result.note).toContain('end by asking how it sounds');
        // No stock undo line tacked onto the reply
        expect(result.note).not.toContain('talk like before');
        expect(result.note).not.toContain('card under your reply');
        expect(notes).toEqual([{ kind: 'changed', voice: true, voiceOn: true }]);
    });

    it('says only they can turn voice on when it is off, and asking never sends it on', async () => {
        const change = vi.fn(async () => voiceNow({ on: false }));
        const result = await runSelfTool({ voice_id: 'v-soft' }, context(change).ctx);
        expect(result.note).toContain('only they can');
        // Whatever a model makes up, nothing that means "on" reaches Orbit
        const none = context();
        for (const args of [{ voice_off: false }, { voice_switch: 'on' }, { voice_on: true }, { voice: { on: true } }, { on: true }]) {
            const refused = await runSelfTool(args, none.ctx);
            expect(refused.error).toContain('only they can');
        }
        expect(none.change).not.toHaveBeenCalled();
        await runSelfTool({ voice_style: 'natural', voice_switch: 'on', voice_off: false, on: true }, context(change).ctx);
        expect(change).toHaveBeenLastCalledWith('brick-1', 'uuid-alice', { voice: { expression: 'natural' } });
    });

    it('turns voice off when asked, without asking to turn it on again, and says a language the voice does not list', async () => {
        const change = vi.fn(async () => voiceNow({ on: false }));
        const off = await runSelfTool({ voice_off: true }, context(change).ctx);
        expect(change).toHaveBeenCalledWith('brick-1', 'uuid-alice', { voice: { on: false } });
        // Going back never turns it on, so it is not offered as the way to undo this
        expect(off.note).not.toContain('talk like before');
        expect(off.note).toContain('only they can');
        const other = await runSelfTool({ voice_language: 'ar' }, context(vi.fn(async () => ({ changed: { voice: { name: 'Lily', on: true, speaksLanguage: false as const } } }))).ctx);
        expect(other.note).toContain('does not list that language');
    });

    it('goes back with nothing else, and ignores a language or style it does not know', async () => {
        const change = vi.fn(async () => voiceNow());
        await runSelfTool({ voice_back: true, voice_id: 'v-soft' }, context(change).ctx);
        expect(change).toHaveBeenLastCalledWith('brick-1', 'uuid-alice', { voice: { back: true } });
        const none = context();
        expect(await runSelfTool({ voice_language: 'plain english', voice_style: 'loud', voice_off: 'yes' }, none.ctx)).toMatchObject({ changed: false });
        expect(none.change).not.toHaveBeenCalled();
    });

    it('never changes the voice in a reply that read something from outside the chat', async () => {
        const { ctx, change } = context(vi.fn(), { readOutside: true });
        expect(await runSelfTool({ voice_id: 'v-soft' }, ctx)).toMatchObject({ changed: false });
        expect(change).not.toHaveBeenCalled();
    });

    it('lists the voices for the wish, and listing them does not stop the change that follows', async () => {
        const voicesForBrick = vi.fn(async () => ({
            voice: { name: 'Rachel', on: false },
            canPick: true,
            languageListed: true,
            voices: [{ voiceId: 'v-soft', name: 'Lily', description: 'soft calm female voice', languages: ['en'] }],
        }));
        const result = await runVoicesTool({ wish: 'calm woman', language: 'en' }, { admin: { voicesForBrick, changeBrickItself: vi.fn() }, botId: 'brick-1', userId: 'uuid-alice' });
        expect(voicesForBrick).toHaveBeenCalledWith('brick-1', 'uuid-alice', { wish: 'calm woman', language: 'en' });
        expect(result).toMatchObject({ voice_now: 'Rachel', voice_is_on: false, voices: [{ voice_id: 'v-soft', name: 'Lily' }] });
        expect(readsOutside(VOICES_FOR_ME_TOOL, false)).toBe(false);
        expect(isSelfTool(VOICES_FOR_ME_TOOL)).toBe(true);
        expect(voicesToolDefinition().function.name).toBe(VOICES_FOR_ME_TOOL);
    });

    it('says why the voices cannot be read', async () => {
        const run = (voicesForBrick: SelfToolContext['admin']['voicesForBrick']) =>
            runVoicesTool({}, { admin: { voicesForBrick, changeBrickItself: vi.fn() }, botId: 'brick-1', userId: 'uuid-alice' });
        expect((await run(vi.fn(async () => ({ refused: 'Its voice company is off right now.' })))).error).toContain('Its voice company is off right now.');
        expect(
            (
                await run(
                    vi.fn(async () => {
                        throw new Error('down');
                    })
                )
            ).error
        ).toContain('could not be read');
    });
});

describe('the calls to Orbit about its voice', () => {
    let server: http.Server;
    let service: AdminApiService;
    let answer: { status: number; body: unknown };
    let asked: { method?: string; url?: string; body?: unknown };

    beforeAll(async () => {
        process.env.BOT_SERVICE_TOKEN = 'service-token';
        server = http.createServer((request, response) => {
            let body = '';
            request.on('data', (chunk) => (body += chunk));
            request.on('end', () => {
                asked = { method: request.method, url: request.url, body: body ? JSON.parse(body) : undefined };
                response.statusCode = answer.status;
                response.setHeader('content-type', 'application/json');
                response.end(JSON.stringify(answer.body));
            });
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        service = new AdminApiService(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'admin-token');
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('sends the voice change and reads what it is now', async () => {
        const before = { revision: null, name: null, language: 'follow', expression: 'natural', on: false };
        answer = { status: 200, body: { changed: { voice: { before, after: { ...before, revision: 1, name: 'Lily' } } } } };
        expect(await service.changeBrickItself('brick 1', 'uuid-alice', { voice: { voiceId: 'v-soft' } })).toEqual({ changed: { voice: { name: 'Lily', on: false } } });
        expect(asked).toMatchObject({ method: 'POST', url: '/api/bots/brick%201/self', body: { userId: 'uuid-alice', voice: { voiceId: 'v-soft' } } });
        for (const status of [400, 409, 502]) {
            answer = { status, body: { error: 'Its voice company did not answer.' } };
            expect(await service.changeBrickItself('brick-1', 'uuid-alice', { voice: { back: true } })).toEqual({ refused: 'Its voice company did not answer.' });
        }
        answer = { status: 500, body: { error: 'Internal server error' } };
        await expect(service.changeBrickItself('brick-1', 'uuid-alice', { voice: { back: true } })).rejects.toThrow();
    });

    it('reads at most six voices, with their words cut short and on one line', async () => {
        const voices = Array.from({ length: 8 }, (_, at) => ({ voiceId: `v${at}`, name: 'N', description: `one\n${'x'.repeat(400)}`, languages: ['en'] }));
        answer = { status: 200, body: { voice: { name: 'Rachel', language: 'follow', expression: 'natural', on: true }, canPick: true, languageListed: false, currentSpeaks: false, voices } };
        const read = await service.voicesForBrick('brick-1', 'uuid-alice', { wish: 'calm', language: 'ar' });
        // Their words go in the body, never in the address
        expect(asked).toEqual({ method: 'POST', url: '/api/bots/brick-1/self/voices', body: { userId: 'uuid-alice', wish: 'calm', language: 'ar' } });
        if ('refused' in read) throw new Error(read.refused);
        expect(read).toMatchObject({ voice: { name: 'Rachel', on: true }, canPick: true, languageListed: false, currentSpeaks: false });
        expect(read.voices).toHaveLength(6);
        expect(read.voices[0].languages).toEqual(['en']);
        expect(read.voices[0].description).toHaveLength(160);
        expect(read.voices[0].description.startsWith('one x')).toBe(true);
        answer = { status: 409, body: { error: 'There is no voice set up here yet.' } };
        expect(await service.voicesForBrick('brick-1', 'uuid-alice', {})).toEqual({ refused: 'There is no voice set up here yet.' });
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
