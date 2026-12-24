/**
 * Which actions can be undone (the voice rule of 24 Dec 2026). Asked for aloud, those are just done; the rest wait for a yes or
 * a tap. Code can't work this out from a tool, so it is only: what looks something up (a reviewed tool), and the actions of
 * ready-made Apps listed here, which have a real way back and reach nobody else. Everything else can't be undone: what nobody
 * reviewed, what isn't listed, what sends, buys or deletes, and a request that holds any such part.
 */
import { slugKey } from './AppActions';
import type { ToolHeading } from './ToolCatalog';

/**
 * The listed actions, each with the inputs it may carry. Any other input that says something may reach someone else (a guest, an
 * assignee), so the call is then not one of these.
 */
const HAS_A_WAY_BACK: Readonly<Record<string, readonly string[]>> = {
    // A draft is sent to nobody, and can be deleted
    GMAIL_CREATE_EMAIL_DRAFT: ['recipient_email', 'extra_recipients', 'cc', 'bcc', 'subject', 'body', 'is_html', 'user_id', 'thread_id'],
    GOOGLETASKS_INSERT_TASK: ['tasklist_id', 'title', 'notes', 'due', 'status'],
    TODOIST_CREATE_TASK: ['content', 'description', 'project_id', 'section_id', 'parent_id', 'due_string', 'due_date', 'due_datetime', 'due_lang', 'priority', 'labels'],
    // On their own calendar with no guests: with guests it sends invitations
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
    return Object.entries(given).every(([name, value]) => saysNothing(value) || allowed.includes(name));
}

/** Whether what the gate judged can be undone: a reviewed look-up, or a call the gate marked as having a way back. */
export function canBeUndone(decision: { kind?: string; heading?: ToolHeading; notReviewed?: boolean; undoable?: boolean }): boolean {
    return decision.notReviewed !== true && (decision.undoable === true || decision.heading === 'looksUp');
}
