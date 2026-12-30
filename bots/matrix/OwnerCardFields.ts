import type { BrickNote } from '../ai/BrickTools';

/**
 * A marker for a live view, never a snapshot. Project the fields explicitly so a tool cannot
 * accidentally publish its answer, the owner's identity, a balance or a job name.
 */
export function ownerCardFields(notes: readonly BrickNote[] | undefined): Record<string, { at: number; category?: 'apps' | 'computer' }> {
    const fields: Record<string, { at: number; category?: 'apps' | 'computer' }> = {};
    for (const note of notes ?? []) {
        if (note.kind !== 'usage' && note.kind !== 'jobs' && note.kind !== 'asked' && note.kind !== 'search') continue;
        if (!Number.isSafeInteger(note.at) || note.at <= 0) continue;
        if (note.kind === 'asked') {
            if (note.category === 'computer' || note.category === 'apps') fields['universe.brick_asked'] = { at: note.at, category: note.category };
        } else {
            fields[note.kind === 'usage' ? 'universe.brick_usage' : note.kind === 'search' ? 'universe.brick_search' : 'universe.brick_jobs'] = { at: note.at };
        }
    }
    return fields;
}
