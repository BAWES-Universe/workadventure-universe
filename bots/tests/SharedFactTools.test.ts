import { createHash } from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AdminApiService } from '../server/AdminApiService';
import { FORGET_SHARED_FACT_TOOL, factHash, runSharedFactTool, sharedFactToolDefinitions, sharedFactsNote, type SharedFacts } from '../ai/SharedFactTools';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

function orbit(shared: SharedFacts | null) {
    return { sharedFactsFor: vi.fn(async () => shared), forgetSharedFact: vi.fn(async (_bot: string, _user: string, id: string) => id === 'f1') };
}

async function run(args: Record<string, unknown>, admin = orbit({ facts: [] })) {
    const result = await runSharedFactTool(args, { admin: admin as unknown as AdminApiService, botId: 'bot-1', userId: 'user-1' });
    return { result, admin };
}

describe('shared facts (universe-ux #135)', () => {
    it('tells two facts apart the way Orbit does: spaces, case and a last full stop do not count', () => {
        // The same as lib/shared-facts.ts in Orbit
        expect(factHash('  Lina   likes SHORT answers. ')).toBe(sha('lina likes short answers'));
        expect(factHash('هل تحب الاختصار؟')).toBe(sha('هل تحب الاختصار'));
    });

    it('forgets one by its id, and says when it is not there', async () => {
        expect((await run({ id: 'f1' })).result.success).toBe(true);
        expect((await run({ id: 'f2' })).result.success).toBe(false);
        expect((await run({})).result.success).toBe(false);
    });

    it('never throws when Orbit cannot be reached', async () => {
        const down = { sharedFactsFor: vi.fn(), forgetSharedFact: vi.fn(async () => Promise.reject(new Error('down'))) };
        expect((await run({ id: 'f1' }, down as never)).result.success).toBe(false);
    });

    it('offers forgetting only when there is something to forget, and puts the list in the instructions', () => {
        // Nothing here can write one: only the person's own tap in the game does
        expect(sharedFactToolDefinitions(false)).toEqual([]);
        expect(sharedFactToolDefinitions(true).map((tool) => tool.function.name)).toEqual([FORGET_SHARED_FACT_TOOL]);
        expect(sharedFactsNote(null)).toBe('');
        expect(sharedFactsNote({ facts: [] })).toBe('');
        expect(sharedFactsNote({ facts: [{ id: 'f1', text: 'Lina likes\nshort answers' }] })).toContain('- Lina likes short answers [id f1]');
    });

    it('tells a Brick made from a handover note what is in it', () => {
        const told = sharedFactsNote({ facts: [], startedFrom: { name: 'Pip', did: ['Planned the picnic.'], learned: ['Lina likes short answers.'], open: [] } });
        expect(told).toContain('you are not Pip');
        expect(told).toContain('- Planned the picnic.');
        expect(told).not.toContain('Left open');
    });
});
