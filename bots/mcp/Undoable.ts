/**
 * What a spoken request may do without being asked about (the voice rules of 24 Dec 2026). Off and Asks first hold as they are.
 * Otherwise it runs straight from speech when:
 *  - it looks something up (a reviewed tool), and its name doesn't say it sends, spends or deletes;
 *  - the owner set it to Right away themselves, on an action that makes new things or changes things (`ownerChoseRightAway`);
 *  - the owner chose nothing, and it is one of the actions of ready-made Apps listed here, which have a real way back and reach
 *    nobody else.
 * Never, whatever the setting: what nobody reviewed, what deletes, sends, posts or spends money (SaidBack.ts, read from the call's
 * name and inputs as well as its heading), and a request that holds any such part.
 */
import { slugKey } from './AppActions';
import type { ToolHeading } from './ToolCatalog';
import type { ToolSetting } from './ToolPolicy';

/**
 * The listed actions, each with the inputs it may carry. Any other input that says something may reach someone else (a guest, an
 * assignee), so the call is then not one of these.
 */
const HAS_A_WAY_BACK: Readonly<Record<string, readonly string[]>> = {
    // A draft is sent to nobody, and can be deleted
    GMAIL_CREATE_EMAIL_DRAFT: ['recipient_email', 'extra_recipients', 'cc', 'bcc', 'subject', 'body', 'is_html', 'user_id', 'thread_id'],
    GOOGLETASKS_INSERT_TASK: ['tasklist_id', 'title', 'notes', 'due', 'status'],
    TODOIST_CREATE_TASK: ['content', 'description', 'project_id', 'section_id', 'parent_id', 'due_string', 'due_date', 'due_datetime', 'due_lang', 'priority', 'labels'],
    // A new page, row, issue, note or playlist entry can be deleted again; music paused or played is put back
    NOTION_CREATE_NOTION_PAGE: ['parent_id', 'title', 'icon', 'cover'],
    NOTION_CREATE_PAGE: ['parent_id', 'title', 'icon', 'cover', 'content', 'markdown'],
    GOOGLESHEETS_SPREADSHEETS_VALUES_APPEND: ['spreadsheetId', 'spreadsheet_id', 'range', 'values', 'majorDimension', 'valueInputOption', 'value_input_option', 'insertDataOption', 'insert_data_option', 'includeValuesInResponse'],
    SPOTIFY_ADD_ITEMS_TO_PLAYLIST: ['playlist_id', 'uris', 'position'],
    SPOTIFY_ADD_TRACKS_TO_PLAYLIST: ['playlist_id', 'uris', 'position'],
    SPOTIFY_PAUSE_PLAYBACK: ['device_id'],
    SPOTIFY_START_RESUME_PLAYBACK: ['device_id', 'context_uri', 'uris', 'offset', 'position_ms'],
    GOOGLEKEEP_CREATE_NOTE: ['title', 'body', 'text', 'content'],
    EVERNOTE_CREATE_NOTE: ['title', 'content', 'body', 'notebook_guid', 'tag_names'],
    // With no assignee: with one, somebody is told
    LINEAR_CREATE_LINEAR_ISSUE: ['team_id', 'title', 'description', 'project_id', 'priority', 'state_id', 'label_ids', 'estimate', 'due_date', 'parent_id', 'cycle_id'],
    LINEAR_CREATE_ISSUE: ['team_id', 'title', 'description', 'project_id', 'priority', 'state_id', 'label_ids', 'estimate', 'due_date', 'parent_id', 'cycle_id'],
    // On their own calendar with no guests: with guests it sends invitations
    OUTLOOK_CREATE_EVENT: ['subject', 'body', 'is_html', 'start_datetime', 'end_datetime', 'time_zone', 'location', 'is_online_meeting', 'show_as', 'categories', 'user_id'],
    OUTLOOK_CALENDAR_CREATE_EVENT: ['subject', 'body', 'is_html', 'start_datetime', 'end_datetime', 'time_zone', 'location', 'is_online_meeting', 'show_as', 'categories', 'user_id'],
    GOOGLECALENDAR_CREATE_EVENT: ['summary', 'description', 'location', 'start_datetime', 'end_datetime', 'timezone', 'event_duration_hour', 'event_duration_minutes', 'calendar_id', 'create_meeting_room', 'send_updates'],
};

const saysNothing = (value: unknown) => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

/** Whether this call of a ready-made App's action has a real way back. */
export function hasWayBack(slug: string, args: unknown): boolean {
    const key = slugKey(slug);
    const allowed = Object.prototype.hasOwnProperty.call(HAS_A_WAY_BACK, key) ? HAS_A_WAY_BACK[key] : undefined;
    if (!allowed || !args || typeof args !== 'object' || Array.isArray(args)) return false;
    const given = args as Record<string, unknown>;
    if (key === 'GOOGLECALENDAR_CREATE_EVENT' && !saysNothing(given.calendar_id) && given.calendar_id !== 'primary') return false;
    // Another person's calendar is not their own
    if (key.startsWith('OUTLOOK_') && !saysNothing(given.user_id) && given.user_id !== 'me') return false;
    return Object.entries(given).every(([name, value]) => saysNothing(value) || allowed.includes(name));
}

/**
 * Whether the owner themselves set an action to Right away, as far as Orbit's answer can say. It marks no setting as chosen or
 * default, so this is only what can't be a default:
 *  - an action's own choice (`own`): Universe only ever puts a stricter one there, so a Right away is a person's;
 *  - a "Changes things" heading on Right away: it starts on Asks first. Except GitHub, whose headings Universe starts on Right
 *    away, so there it says nothing.
 * A "Makes new things" heading starts on Right away, so on its own it never counts.
 */
export function ownerChoseRightAway(own: ToolSetting | null | undefined, headingSetting: ToolSetting, heading: ToolHeading, name: string): boolean {
    if (heading !== 'makesNew' && heading !== 'changesThings') return false;
    if (own) return own === 'rightAway';
    return heading === 'changesThings' && headingSetting === 'rightAway' && !/^github_/i.test(name.trim());
}

/**
 * Whether what the gate judged runs from spoken words: a reviewed look-up whose name doesn't say it acts (`saidBack`,
 * SaidBack.ts `lookUpActs`), or a call the gate marked so.
 */
export function runsFromSpeech(decision: { kind?: string; heading?: ToolHeading; notReviewed?: boolean; fromSpeech?: boolean; saidBack?: boolean }): boolean {
    return decision.notReviewed !== true && decision.saidBack !== true && (decision.fromSpeech === true || decision.heading === 'looksUp');
}
