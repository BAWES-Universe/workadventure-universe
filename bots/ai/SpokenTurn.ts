/**
 * A turn whose words were said out loud (game #2004): speech is misheard and overheard. The rule (24 Dec 2026): what can be undone
 * is just done; what can't (it spends, sends or deletes for good) is asked about and done on their yes:
 *  - computer work asks "Start a new job?" (`ComputerRequest.askBeforeNewJob`), and words for a job are always asked about;
 *    carrying a job on and doing one first run as typed ones do, except on a job that waits (`OwnActions`);
 *  - an App's tool asks on its approval card unless it may run from speech (`ToolGate`, `Undoable`);
 *  - the Brick's own tools that have no card when typed and can't be undone get one (`OwnActions`).
 * Of the Brick's own tools, those listed here run from speech: they read, show, or make what can be taken back (a goal's steps
 * that send or delete ask on their own cards). Any other is not run here. No word of what was said is read to decide any of this.
 */
import { OFFER_APP_TOOL } from './AppTools';
import { isArtifactTool } from './ArtifactTools';
import { CHANGE_TASK_TOOL, KEEP_WORKDAYS_TOOL, LIST_BRICK_WORK_TOOL, MY_TASKS_TOOL, STOP_BRICK_WORK_TOOL, SET_BRIEFING_TOOL, SET_GOAL_TOOL, SET_REMINDER_TOOL, SET_WATCH_TOOL } from './BrickTasks';
import { isBrickTool } from './BrickTools';
import { isComputerTool } from './ComputerTools';
import { isReviewTool } from './FileReviewTools';
import { isFileTool } from './FileTools';
import { ASK_FOR_KEY_TOOL } from './KeyTools';
import { ASK_TO_MAKE_TOOL } from './MakeAskTool';
import { isMakeFileTool } from './MakeFileTool';
import { WHAT_I_REMEMBER_TOOL } from './MemoryTools';
import { isShowCardsTool } from './ReplyCards';
import { REPORT_TOOL } from './ReportTools';
import { OFFER_FILE_TOOL } from '../mcp/ComputerFileCard';
import { ASK_PERSON_TOOL } from '../mcp/QuestionCard';

export const SPOKEN_NOT_RUN_NOTE =
    'Nothing was run: what is said out loud in a call does not spend or change anything here. Say in one short sentence, in their language, that they can type it in the chat.';

/**
 * The Brick's own tools that run from speech: they look or show (the map, the web, files, pictures sent into this chat, a
 * question or an offer put to the person), or make what can be taken back (a page, a reminder, a Brick). Computer tools are
 * here because they keep their own rules for spoken words.
 */
const FROM_SPEECH: readonly string[] = [
    'get_people_on_map', 'get_bot_position', 'get_areas_on_map', 'navigate_to', 'read_web_page',
    'send_image', 'send_file', 'send_audio', 'send_video',
    SET_REMINDER_TOOL, MY_TASKS_TOOL, KEEP_WORKDAYS_TOOL,
    // Work handed to another Brick can be looked at and stopped. Handing it over spends, so that waits for a typed line
    LIST_BRICK_WORK_TOOL, STOP_BRICK_WORK_TOOL,
    OFFER_APP_TOOL, ASK_FOR_KEY_TOOL, ASK_PERSON_TOOL, WHAT_I_REMEMBER_TOOL,
    // Only asks, and makes nothing
    ASK_TO_MAKE_TOOL,
    // The first three can be stopped afterwards. A note to the Universe team (ReportTools) goes with the Brick's own words about
    // the product, with “Take it back” under it in the chat for 24 hours; their own words never go without their Send. The file
    // offer only shows a card
    SET_BRIEFING_TOOL, SET_WATCH_TOOL, SET_GOAL_TOOL, REPORT_TOOL, OFFER_FILE_TOOL,
];

/**
 * Whether one of the Brick's own tools is not run straight from speech: it takes money, spends, deletes for good, sends
 * something out, or changes a setting of the Brick (how much it says: its card offers Undo, but only after it was saved).
 * A tool this list does not know waits too. Cancel is the one change to a kept thing that can't be undone.
 */
export function waitsForTyping(name: string, args: Record<string, unknown> | null | undefined): boolean {
    if (name === CHANGE_TASK_TOOL) return args?.action === 'cancel';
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
