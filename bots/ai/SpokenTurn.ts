/**
 * A turn whose words were said out loud (game #2004): speech is misheard and overheard, so nothing said spends or changes
 * anything for the person on the strength of the words alone. A tool that has a card asks on it and waits for the tap:
 *  - computer work asks "Start a new job?" (`ComputerRequest.askBeforeNewJob`), its other controls wait for a typed line;
 *  - an App's tool that makes, changes, deletes or sends asks on its approval card (`ToolGate`).
 * The tools named here have no card, so they are not run at all until the person types it. No word of what was said is read
 * to decide any of this.
 */
import { ANSWER_LENGTH_TOOL } from './AnswerTools';
import { ASK_BRICK_TOOL, CHANGE_TASK_TOOL, SET_BRIEFING_TOOL, SET_GOAL_TOOL, SET_WATCH_TOOL } from './BrickTasks';
import { isInstantTool } from './InstantTools';
import { PAYMENT_TOOL } from './KeyTools';
import { FORGET_MEMORY_TOOL } from './MemoryTools';

export const SPOKEN_NOT_RUN_NOTE =
    'Nothing was run: what is said out loud in a call does not spend or change anything here. Say in one short sentence, in their language, that they can type it in the chat.';

/** Briefings, watches and goals run again and again on a schedule, at a cost each time. */
const RECURRING: readonly string[] = [SET_BRIEFING_TOOL, SET_WATCH_TOOL, SET_GOAL_TOOL];
/** What only quiets or ends something already kept: it spends nothing. Cancel is not one: it deletes, and there is no undo. */
const QUIETING: readonly unknown[] = ['snooze', 'pause', 'close'];

/**
 * Whether one of the Brick's own tools that has no card waits for a typed line: it spends, takes money, starts spending later, deletes
 * for good, or changes a setting of the Brick (how much it says: its card offers Undo, but only after it was saved).
 */
export function waitsForTyping(name: string, args: Record<string, unknown> | null | undefined): boolean {
    // A job handed to another Brick spends the owner's allowance and has no card before it starts
    if (isInstantTool(name) || name === ASK_BRICK_TOOL || name === PAYMENT_TOOL || name === FORGET_MEMORY_TOOL || name === ANSWER_LENGTH_TOOL || RECURRING.includes(name)) return true;
    return name === CHANGE_TASK_TOOL && !QUIETING.includes(args?.action);
}
