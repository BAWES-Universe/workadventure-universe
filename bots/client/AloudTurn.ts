/**
 * Whether the words a turn is answering were said out loud: a spoken line near the bot, or a voice note it heard. It goes with
 * the turn through every await and queued line, as PrivateTurn does, and is never worked out from how long ago someone spoke,
 * so a turn that waited or ran long is still a spoken one when it acts. A held turn (hold to talk) is spoken by what it is.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { SpeechHeard } from '../voice/SpokenSpeech';

/** How the line being answered was heard, when the voice path knows it (see SpokenAsk). Lost for a line that waited in line. */
export interface HeardLine extends SpeechHeard {
    startedAt?: number;
    /** A held clip: the latest it can have begun, where `startedAt` is the earliest. Absent: they are the same. */
    latestAt?: number;
    /** A held clip from a game that does not say when it began: no spoken yes is taken from it. */
    untimed?: boolean;
}

const turns = new AsyncLocalStorage<{ aloud: boolean; heard?: HeardLine }>();

/** Runs `work` as the answering of words that were said out loud (`aloud`) or typed. */
export function inAloudTurn<T>(aloud: boolean, work: () => T, heard: HeardLine | undefined = turns.getStore()?.heard): T {
    return turns.run({ aloud, ...(aloud && heard ? { heard } : {}) }, work);
}

/** Whether the running work answers words that were said out loud. */
export function turnSaidAloud(): boolean {
    return turns.getStore()?.aloud === true;
}

export function turnHeard(): HeardLine {
    return turns.getStore()?.heard ?? {};
}
