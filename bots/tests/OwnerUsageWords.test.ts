import { describe, expect, it } from 'vitest';
import { computerToolsNote } from '../ai/ComputerTools';
import { instantToolsNote } from '../ai/InstantTools';

describe('a Brick’s usage notices', () => {
    it('directs questions to the live view without offering to request credit', () => {
        for (const note of [instantToolsNote(), computerToolsNote()]) {
            expect(note).toContain('show_usage');
            expect(note).not.toContain('ask_for_more');
        }
    });
});
