import type { BrickNote } from '../ai/BrickTools';

/**
 * A marker for a live view, never a snapshot. Project the fields explicitly so a tool cannot
 * accidentally publish its answer, the owner's identity, a balance or a job name.
 */
export function ownerCardFields(notes: readonly BrickNote[] | undefined): Record<string, { at: number }> {
    const fields: Record<string, { at: number }> = {};
    for (const note of notes ?? []) {
        if (note.kind !== 'usage' && note.kind !== 'jobs') continue;
        if (!Number.isSafeInteger(note.at) || note.at <= 0) continue;
        fields[note.kind === 'usage' ? 'universe.brick_usage' : 'universe.brick_jobs'] = { at: note.at };
    }
    return fields;
}
