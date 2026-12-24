/**
 * What the voice worker's speech detector said about each stretch or held clip a person spoke: `heard`, `none` or
 * `unknown`. Kept beside the words the bot remembers (VoiceCalls): a spoken yes counts only where a voice was heard
 * (mcp/SpokenAsk). It holds no words.
 */
import type { SpeechEvidence } from './protocol';

/** What the worker heard of one spoken line, for whoever decides on it (mcp/SpokenAsk). */
export interface SpeechHeard {
    speech?: SpeechEvidence;
    /** The worker says what it heard. An older one never does, and its lines are taken as they were before. */
    speechReported?: boolean;
}

/** As many as the spoken lines that are remembered. Oldest first out, and one that is gone reads as `unknown`. */
const MAX_KEPT = 200;

export class SpokenSpeech {
    private readonly turns = new Map<string, 'heard' | 'none'>();

    /** The worker has been seen to send the field. */
    private reports = false;

    /**
     * `speech`: as the worker sent it. Missing (an older worker) or anything else is `unknown`, which is not kept.
     * `answered`: false when the hearing failed, as such an answer has no field whatever the worker's age.
     */
    note(personId: string, turnId: string, speech: unknown, answered = true): void {
        if (speech !== undefined) this.reports = true;
        else if (answered) this.reports = false;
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

    heard(personId: string, turnId: string): SpeechHeard {
        return { speech: this.of(personId, turnId), speechReported: this.reports };
    }
}
