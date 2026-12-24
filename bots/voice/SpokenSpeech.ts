/**
 * What the voice worker's speech detector said about each stretch or held clip a person spoke: `heard`, `none` or
 * `unknown`. Kept beside the words the bot remembers (VoiceCalls), for a later step to read; nothing decides on it here.
 * It holds no words.
 */
import type { SpeechEvidence } from './protocol';

/** As many as the spoken lines that are remembered. Oldest first out, and one that is gone reads as `unknown`. */
const MAX_KEPT = 200;

export class SpokenSpeech {
    private readonly turns = new Map<string, 'heard' | 'none'>();

    /** `speech`: as the worker sent it. Missing (an older worker) or anything else is `unknown`, which is not kept. */
    note(personId: string, turnId: string, speech: unknown): void {
        const key = `${personId}\n${turnId}`;
        this.turns.delete(key);
        if (speech !== 'heard' && speech !== 'none') return;
        this.turns.set(key, speech);
        for (const oldest of this.turns.keys()) {
            if (this.turns.size <= MAX_KEPT) break;
            this.turns.delete(oldest);
        }
    }

    of(personId: string, turnId: string): SpeechEvidence {
        return this.turns.get(`${personId}\n${turnId}`) ?? 'unknown';
    }
}
