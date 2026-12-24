/**
 * A turn whose words were said out loud (game #2004): speech is misheard and overheard, so nothing said spends or changes
 * anything for the person on the strength of the words alone. A tool that has a card asks on it and waits for the tap:
 *  - computer work asks "Start a new job?" (`ComputerRequest.askBeforeNewJob`), its other controls wait for a typed line;
 *  - an App's tool asks on its approval card unless it may run from speech (`ToolGate`, `Undoable`).
 * Of the Brick's own tools that have no card, only those listed here run from speech: they read, show, or make what can be
 * taken back. Any other is not run until the person types it. No word of what was said is read to decide any of this.
 */
import { OFFER_APP_TOOL } from './AppTools';
import { isArtifactTool } from './ArtifactTools';
import { CHANGE_TASK_TOOL, KEEP_WORKDAYS_TOOL, MY_TASKS_TOOL, SET_REMINDER_TOOL } from './BrickTasks';
import { isBrickTool } from './BrickTools';
import { isComputerTool } from './ComputerTools';
import { isReviewTool } from './FileReviewTools';
import { isFileTool } from './FileTools';
import { ASK_FOR_KEY_TOOL } from './KeyTools';
import { isMakeFileTool } from './MakeFileTool';
import { WHAT_I_REMEMBER_TOOL } from './MemoryTools';
import { isShowCardsTool } from './ReplyCards';
import { ASK_PERSON_TOOL } from '../mcp/QuestionCard';

export const SPOKEN_NOT_RUN_NOTE =
    'Nothing was run: what is said out loud in a call does not spend or change anything here. Say in one short sentence, in their language, that they can type it in the chat.';

/** What only quiets or ends something already kept: it spends nothing. Cancel is not one: it deletes, and there is no undo. */
const QUIETING: readonly unknown[] = ['snooze', 'pause', 'close'];

/**
 * The Brick's own tools that run from speech: they look or show (the map, the web, files, pictures sent into this chat, a
 * question or an offer put to the person), or make what can be taken back (a page, a reminder, a Brick). Computer tools are
 * here because they keep their own rules for spoken words.
 */
const FROM_SPEECH: readonly string[] = [
    'get_people_on_map', 'get_bot_position', 'get_areas_on_map', 'navigate_to', 'read_web_page',
    'send_image', 'send_file', 'send_audio', 'send_video',
    SET_REMINDER_TOOL, MY_TASKS_TOOL, KEEP_WORKDAYS_TOOL,
    OFFER_APP_TOOL, ASK_FOR_KEY_TOOL, ASK_PERSON_TOOL, WHAT_I_REMEMBER_TOOL,
];

/**
 * Whether one of the Brick's own tools that has no card waits for a typed line: it spends, takes money, starts spending later
 * (a briefing, watch or goal), deletes for good, or sends something out. A tool this list does not know waits too.
 */
export function waitsForTyping(name: string, args: Record<string, unknown> | null | undefined): boolean {
    if (name === CHANGE_TASK_TOOL) return !QUIETING.includes(args?.action);
    return !(
        FROM_SPEECH.includes(name) ||
        isArtifactTool(name) ||
        isFileTool(name) ||
        isReviewTool(name) ||
        isMakeFileTool(name) ||
        isBrickTool(name) ||
        isShowCardsTool(name) ||
        isComputerTool(name)
    );
}
