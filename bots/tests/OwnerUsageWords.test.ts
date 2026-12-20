import { describe, expect, it } from 'vitest';
import { CONTROL_WORDS, lineOf } from '../ai/ComputerControlWords';
import { computerToolsNote } from '../ai/ComputerTools';
import { instantToolsNote } from '../ai/InstantTools';
import { jobLine } from '../ai/JobStatusLine';

describe('a Brick does the work and keeps the owner’s steps', () => {
    it.each([null, 'Sample job'])('does not claim a request before the service answers for %s', (title) => {
        const waiting = jobLine({ state: 'queued', title, queuedFor: 'allowance' });
        const paused = lineOf(CONTROL_WORDS.stillPausedAllowance, title);
        for (const line of [waiting, paused]) {
            expect(line).toMatch(/this month's computer time is used up\.$/);
            expect(line).not.toMatch(/tap|go to|open Usage|asked|show you where/i);
        }
    });
    it('routes usage and cost to the live view without putting amounts in the answer', () => {
        for (const note of [instantToolsNote(), computerToolsNote()]) {
            expect(note).toContain('show_usage');
            expect(note).not.toMatch(/never say how much|their Usage page shows it|tap Ask for more|show you where/i);
        }
    });
});
