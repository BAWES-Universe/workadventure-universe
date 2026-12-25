/**
 * The line a Brick puts in its direct chat about its computer: the work is done, or what the person pressed. The game reads it
 * from the message's `universe.computer` field and words it in the person's language; `body` is what another client shows.
 */
import type { ComputerMark } from './types';

export const COMPUTER_LINE_KEY = 'universe.computer';

export interface ComputerLine {
    jobId: string;
    what: ComputerMark;
}

export const COMPUTER_LINE_WORDS: Record<ComputerMark, string> = {
    done: 'Computer · Done',
    stopped: 'You stopped this',
    'took over': 'You took over',
    'handed back': 'You handed it back',
};
