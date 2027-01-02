/**
 * The voice worker is its own service with no error reporting of its own, so what goes wrong there is told to Sentry by this server, which
 * is the one that hears of it: a fixed word for what broke. Never anything said, a name or a room.
 */
import * as Sentry from '@sentry/node';

const WHAT = {
    worker_handler_failed: 'The voice worker failed while handling a message',
    worker_refused_message: 'The voice worker refused a message from this server as invalid',
    worker_link_lost: 'The connection to the voice worker dropped',
    room_audio_failed: 'The voice worker could not keep a bot’s audio in a meeting room',
} as const;
export type VoiceFault = keyof typeof WHAT;

/** One report of a kind in this long: a restarted worker drops every bot's connection at once. */
const EVERY_MS = 10 * 60_000;
const lastSent = new Map<VoiceFault, number>();

export function reportVoiceFault(fault: VoiceFault, now = Date.now()): void {
    const last = lastSent.get(fault);
    if (last !== undefined && now - last < EVERY_MS) return;
    lastSent.set(fault, now);
    try {
        Sentry.captureMessage(WHAT[fault], { level: 'error', fingerprint: ['voice-fault', fault], tags: { area: 'voice', step: WHAT[fault], code: fault, report: 'allowlisted' } });
    } catch {
        // Telling Sentry never makes a failure worse
    }
}
