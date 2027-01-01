import { createHash } from 'crypto';
import { describe, expect, it } from 'vitest';
import { AdminApiService } from '../server/AdminApiService';
import { factHash, isSharedFactTool, sharedFactsNote } from '../ai/SharedFactTools';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

describe('shared facts (universe-ux #135)', () => {
    it('tells two facts apart the way Orbit does: spaces, case and a last full stop do not count', () => {
        // The same as lib/shared-facts.ts in Orbit
        expect(factHash('  Lina   likes SHORT answers. ')).toBe(sha('lina likes short answers'));
        expect(factHash('هل تحب الاختصار؟')).toBe(sha('هل تحب الاختصار'));
    });

    it('does not allow a Brick to remove a saved fact or correction by id', () => {
        expect(isSharedFactTool('forget_shared_fact')).toBe(false);
        expect(AdminApiService.prototype).not.toHaveProperty('forgetSharedFact');
        expect(AdminApiService.prototype).not.toHaveProperty('forgetCorrection');
    });

    it('never throws when Orbit cannot be reached', () => {
        expect(sharedFactsNote(undefined)).toBe('');
    });

    it('puts only the saved list in the instructions', () => {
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
