/**
 * Whether the words a turn is answering were said out loud: a spoken line near the bot, or a voice note it heard. It goes with
 * the turn through every await and queued line, as PrivateTurn does, and is never worked out from how long ago someone spoke,
 * so a turn that waited or ran long is still a spoken one when it acts. A held turn (hold to talk) is spoken by what it is.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const turns = new AsyncLocalStorage<{ aloud: boolean }>();

/** Runs `work` as the answering of words that were said out loud (`aloud`) or typed. */
export function inAloudTurn<T>(aloud: boolean, work: () => T): T {
    return turns.run({ aloud }, work);
}

/** Whether the running work answers words that were said out loud. */
export function turnSaidAloud(): boolean {
    return turns.getStore()?.aloud === true;
}
