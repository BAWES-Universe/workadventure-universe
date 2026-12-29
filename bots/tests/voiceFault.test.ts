import { describe, expect, it, vi } from 'vitest';
import * as Sentry from '@sentry/node';
import { reportVoiceFault } from '../voice/reportFault';

vi.mock('@sentry/node', () => ({ captureMessage: vi.fn() }));
const sent = Sentry.captureMessage as unknown as ReturnType<typeof vi.fn>;

describe('a voice worker fault told to Sentry', () => {
    it('is one fixed line and word, once in ten minutes for each kind', () => {
        reportVoiceFault('worker_link_lost', 1_000);
        reportVoiceFault('worker_link_lost', 2_000);
        reportVoiceFault('room_audio_failed', 2_000);
        reportVoiceFault('worker_link_lost', 601_000);
        expect(sent.mock.calls.map((call) => call[1].tags.code)).toEqual(['worker_link_lost', 'room_audio_failed', 'worker_link_lost']);
        expect(sent.mock.calls[0][0]).toBe('The connection to the voice worker dropped');
        // The same words go as the step, which is what the report filter keeps
        expect(sent.mock.calls[0][1].tags.step).toBe('The connection to the voice worker dropped');
    });
});
