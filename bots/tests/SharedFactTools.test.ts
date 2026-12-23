import { createHash } from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AdminApiService } from '../server/AdminApiService';
import type { BrickNote } from '../ai/BrickTools';
import { FORGET_SHARED_FACT_TOOL, SUGGEST_FACT_TOOL, factHash, runSharedFactTool, sharedFactToolDefinitions, sharedFactsNote, type SharedFacts } from '../ai/SharedFactTools';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

function orbit(shared: SharedFacts | null) {
    return { sharedFactsFor: vi.fn(async () => shared), forgetSharedFact: vi.fn(async (_bot: string, _user: string, id: string) => id === 'f1') };
}

async function run(name: string, args: Record<string, unknown>, admin = orbit({ facts: [], declined: [] }), notes: BrickNote[] = []) {
    const result = await runSharedFactTool(name, args, { admin: admin as unknown as AdminApiService, botId: 'bot-1', userId: 'user-1', notes });
    return { result, notes, admin };
}

describe('shared facts (universe-ux #135)', () => {
    it('tells two facts apart the way Orbit does: spaces, case and a last full stop do not count', () => {
        // The same as lib/shared-facts.ts in Orbit
        expect(factHash('  Lina   likes SHORT answers. ')).toBe(sha('lina likes short answers'));
        expect(factHash('هل تحب الاختصار؟')).toBe(sha('هل تحب الاختصار'));
    });

    it('only asks: a suggestion is a card under the answer, and nothing is written', async () => {
        const { result, notes, admin } = await run(SUGGEST_FACT_TOOL, { fact: 'Lina likes short answers.' });
        expect(result.success).toBe(true);
        expect(notes).toEqual([{ kind: 'fact', offerId: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/), fact: 'Lina likes short answers.' }]);
        expect(Object.keys(admin)).toEqual(['sharedFactsFor', 'forgetSharedFact']);
        expect(admin.forgetSharedFact).not.toHaveBeenCalled();
    });

    it('does not ask again about what is saved or was answered Not now', async () => {
        const saved = await run(SUGGEST_FACT_TOOL, { fact: 'lina likes short answers' }, orbit({ facts: [{ id: 'f1', text: 'Lina likes short answers.' }], declined: [] }));
        expect(saved.notes).toEqual([]);
        const declined = await run(SUGGEST_FACT_TOOL, { fact: 'Lina likes short answers.' }, orbit({ facts: [], declined: [sha('lina likes short answers')] }));
        expect(declined.notes).toEqual([]);
        expect(declined.result.success).toBe(false);
    });

    it('shows one card in an answer, refuses passwords and keys, and nothing for someone who is not the owner', async () => {
        const notes: BrickNote[] = [];
        await run(SUGGEST_FACT_TOOL, { fact: 'They like tea' }, undefined, notes);
        await run(SUGGEST_FACT_TOOL, { fact: 'They write in Arabic' }, undefined, notes);
        expect(notes).toHaveLength(1);
        expect(notes[0]).toMatchObject({ fact: 'They write in Arabic' });

        const fakeKey = ['sk', 'proj', 'abcdefghijklmnopqrstuvwxyz0123456789ABCD'].join('-');
        const secret = await run(SUGGEST_FACT_TOOL, { fact: `Their key is ${fakeKey}` });
        expect(secret.notes).toEqual([]);
        expect(secret.admin.sharedFactsFor).not.toHaveBeenCalled();

        const visitor = await run(SUGGEST_FACT_TOOL, { fact: 'They like tea' }, orbit(null));
        expect(visitor.notes).toEqual([]);
        expect((await run(SUGGEST_FACT_TOOL, { fact: 'x'.repeat(201) })).notes).toEqual([]);
    });

    it('forgets one by its id, and says when it is not there', async () => {
        expect((await run(FORGET_SHARED_FACT_TOOL, { id: 'f1' })).result.success).toBe(true);
        expect((await run(FORGET_SHARED_FACT_TOOL, { id: 'f2' })).result.success).toBe(false);
    });

    it('never throws when Orbit cannot be reached', async () => {
        const down = { sharedFactsFor: vi.fn(async () => Promise.reject(new Error('down'))), forgetSharedFact: vi.fn() };
        const { result } = await run(SUGGEST_FACT_TOOL, { fact: 'They like tea' }, down as never);
        expect(result.success).toBe(false);
    });

    it('offers forgetting only when there is something to forget, and puts the list in the instructions', () => {
        expect(sharedFactToolDefinitions(false).map((tool) => tool.function.name)).toEqual([SUGGEST_FACT_TOOL]);
        expect(sharedFactToolDefinitions(true).map((tool) => tool.function.name)).toEqual([SUGGEST_FACT_TOOL, FORGET_SHARED_FACT_TOOL]);
        expect(sharedFactsNote(null)).toBe('');
        expect(sharedFactsNote({ facts: [], declined: [] })).toBe('');
        expect(sharedFactsNote({ facts: [{ id: 'f1', text: 'Lina likes\nshort answers' }], declined: [] })).toContain('- Lina likes short answers [id f1]');
    });

    it('tells a Brick made from a handover note what is in it, and offers again only when they ask', async () => {
        const startedFrom = { name: 'Pip', did: ['Planned the picnic.'], learned: ['Lina likes short answers.'], open: [] };
        const told = sharedFactsNote({ facts: [], declined: [], startedFrom });
        expect(told).toContain('you are not Pip');
        expect(told).toContain('- Planned the picnic.');
        expect(told).not.toContain('Left open');
        const no = orbit({ facts: [], declined: [sha('lina likes short answers')] });
        expect((await run(SUGGEST_FACT_TOOL, { fact: 'Lina likes short answers.', they_asked: true }, no)).notes).toHaveLength(1);
    });
});
