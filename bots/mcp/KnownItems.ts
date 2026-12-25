/**
 * The names of things an App itself has answered with, so the spoken question can name what an id stands for ("Delete event.
 * Event: "Dentist", Tue 29 Dec, 3 pm.") instead of leaving it to a tap (the voice rule of 24 Dec 2026: "says exactly what it is
 * about to do").
 *
 * A name is read only from a tool's own result, never from the model's words or a call's arguments, and is kept per Brick,
 * conversation, person, App and connection: one is never used for another. A result is data. What is kept of it is one short
 * line with no control or direction characters and no quote of its own, and it is only ever said inside quotes.
 *
 * Nothing is named (and the card is tapped) when the name is unknown or old, holds a secret or is too long, or when another
 * item of the same kind would sound the same. Kept in memory alone: a restart forgets them.
 */
import { isTimeZone, localToInstant } from '../ai/BrickTime';
import { hideSecrets } from '../server/hideSecretsInChat';
import { batchCalls } from './AppBatch';
import { structuredOf } from './AppUse';
import { holdsAnId } from './SaidBack';

/** How long a name is believed. The bot server's owner can change it. */
export const ITEM_NAME_MINUTES = Math.max(1, Number(process.env.BOT_ITEM_NAME_MINUTES) || 60);

const MAX_NAME_CHARS = 60;
const MAX_KEPT_CHARS = 200;
const MAX_SCOPES = 500;
const MAX_ITEMS = 1000;
const MAX_NODES = 5000;
const MAX_DEPTH = 10;

export interface ItemScope {
    botId: string;
    roomId: string;
    person: string;
    serverId: string;
    connectionId?: string | null;
}

export interface KnownItem {
    name: string;
    /** When it is, as the App wrote it (an ISO date or time). */
    when?: string;
    /** The zone the App gave beside a time that carries none (Outlook's {dateTime, timeZone}). */
    zone?: string;
    /** Who it is from, or to. `received`: mail shown to have reached the person, so a reply goes to this address. */
    who?: { from: boolean; name: string; address?: string; received?: boolean };
    /** The whole of a repeating event or item, not one time of it. */
    repeats?: boolean;
    /** What repeats, when it is not an event. */
    series?: 'task' | 'item';
    /** A folder, with everything in it. */
    folder?: boolean;
}

interface Kept extends KnownItem {
    id: string;
    kind: string;
    /** Which table, base or repository the call that listed it named (`boxOf`): record 1 of one is not record 1 of another. */
    box: string;
    at: number;
    /** One answer gave this id two names. */
    ambiguous?: boolean;
}

/* ------------------------------------ kinds ------------------------------------ */

const KIND_LABELS: Readonly<Record<string, readonly [string, string]>> = {
    event: ['Event', 'الموعد'],
    booking: ['Booking', 'الحجز'],
    message: ['Message', 'الرسالة'],
    thread: ['Thread', 'المحادثة'],
    draft: ['Draft', 'المسودة'],
    task: ['Task', 'المهمة'],
    order: ['Order', 'الطلب'],
    invoice: ['Invoice', 'الفاتورة'],
    subscription: ['Subscription', 'الاشتراك'],
    product: ['Product', 'المنتج'],
    customer: ['Customer', 'العميل'],
    contact: ['Contact', 'جهة الاتصال'],
    user: ['User', 'المستخدم'],
    channel: ['Channel', 'القناة'],
    chat: ['Chat', 'الدردشة'],
    comment: ['Comment', 'التعليق'],
    post: ['Post', 'المنشور'],
    file: ['File', 'الملف'],
    folder: ['Folder', 'المجلد'],
    page: ['Page', 'الصفحة'],
    note: ['Note', 'الملاحظة'],
    issue: ['Issue', 'المشكلة'],
    ticket: ['Ticket', 'التذكرة'],
    card: ['Card', 'البطاقة'],
    board: ['Board', 'اللوحة'],
    project: ['Project', 'المشروع'],
    list: ['List', 'القائمة'],
    calendar: ['Calendar', 'التقويم'],
    label: ['Label', 'التصنيف'],
    deal: ['Deal', 'الصفقة'],
    record: ['Record', 'السجل'],
    playlist: ['Playlist', 'قائمة التشغيل'],
};
/** Other words for the same kind of thing. */
const SAME_KIND: Readonly<Record<string, string>> = {
    meeting: 'event',
    appointment: 'event',
    email: 'message',
    mail: 'message',
    msg: 'message',
    todo: 'task',
    reminder: 'task',
    member: 'user',
    document: 'file',
    doc: 'file',
    spreadsheet: 'file',
    tasklist: 'list',
};

const has = (of: object, key: string) => Object.prototype.hasOwnProperty.call(of, key);

/** The kind a word names ("Events", "email"), or null. */
function kindOfWord(word: string): string | null {
    const lower = word.toLowerCase();
    for (const one of [lower, lower.replace(/ies$/, 'y'), lower.replace(/es$/, ''), lower.replace(/s$/, '')]) {
        if (has(KIND_LABELS, one)) return one;
        if (has(SAME_KIND, one)) return SAME_KIND[one];
    }
    return null;
}

const wordsOf = (text: string): string[] =>
    text
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);

const VERBS = new Set(
    'get gets list find search fetch read retrieve query check show view lookup delete deletes remove trash cancel update patch edit rename reply send post create add insert move archive complete close reopen forward share set modify mark stop revoke void clear destroy'.split(
        ' '
    )
);
/** The same at the start of a run-together name ("listtasks"). */
const KIND_INSIDE = /(event|meeting|message|email|thread|draft|task|order|invoice|contact|channel|comment|file|folder|page|note|issue|ticket|card|project|label|deal|booking|calendar)s?$/;

/** Words after the thing that only say how ("GET_EVENT_BY_ID", "MARK_TASK_AS_DONE"). */
const TAIL = new Set('by id ids uid all details detail info as done complete completed unread permanently v2 v3'.split(' '));
const EVERY_KIND_INSIDE = new RegExp(KIND_INSIDE.source.replace(/s\?\$$/, ''), 'g');

/**
 * The kind of thing a tool is about, by its name, or null. Only a name that holds one kind, and ends in it, says one: in
 * "LIST_PROJECT_TASKS" or "DELETE_TASK_COMMENT" the other noun is where the thing is, and in "LIST_PROJECT_MILESTONES" what is
 * listed is no project.
 */
function kindOfTool(toolName: string): string | null {
    const words = wordsOf(toolName);
    const verb = words.findIndex((word) => VERBS.has(word));
    const kinds = words.map((word, at) => {
        // "post" in "POST_MESSAGE" is what is done, not a thing
        if (at === verb && at < words.length - 1 && word !== 'list') return null;
        // "list" is mostly the verb ("EVENTS_LIST"); after another verb it is a thing ("DELETE_TASK_LIST"), unless it follows many ("GET_ORDERS_LIST")
        if (word === 'list' && (!words.slice(0, at).some((other) => VERBS.has(other)) || (at === words.length - 1 && /s$/.test(words[at - 1] ?? '') && !!kindOfWord(words[at - 1])))) return null;
        return kindOfWord(word);
    });
    const named = new Set(kinds.filter((kind): kind is string => !!kind));
    if (named.size > 1) return null;
    if (named.size === 0) {
        const inside = new Set(words.flatMap((word) => word.match(EVERY_KIND_INSIDE) ?? []).map((found) => kindOfWord(found)));
        const last = words.map((word) => KIND_INSIDE.exec(word)?.[1]).find((kind) => kind);
        return inside.size === 1 && last ? kindOfWord(last) : null;
    }
    let end = words.length - 1;
    while (end > 0 && !kinds[end] && (VERBS.has(words[end]) || TAIL.has(words[end]))) end--;
    return kinds[end] ?? null;
}

/** The kind of thing an id input points at, by its name ("event_id"), or for a bare "id" by the action's. Null: not known. */
export function kindOfInput(key: string, toolName: string): string | null {
    const words = wordsOf(key);
    if (words[words.length - 1] === 'ts') return words.includes('thread') ? 'thread' : 'message';
    while (words.length && /^(ids?|uuid|guid)$/.test(words[words.length - 1])) words.pop();
    if (words.length === 0) return kindOfTool(toolName);
    const last = words[words.length - 1].replace(/ids?$/, '');
    if (last === 'to' || last === 'recipient' || last === 'recipients' || last === 'assignee' || last === 'assignees') return 'user';
    return kindOfWord(last);
}

/** Whether an input of a call carries an id rather than words. */
export const isIdInput = (key: string, value: unknown): boolean => holdsAnId({ [key]: value });

/* ------------------------------------ what is kept ------------------------------------ */

/** One line of an App's text as it may be quoted: no control, direction or invisible characters, and no quote of its own. */
function cleanName(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const text = value
        .slice(0, MAX_KEPT_CHARS * 4)
        .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
        .replace(/[\p{Cf}\p{Co}\p{Cn}\p{Cs}]/gu, '')
        .replace(/["“”„‟«»＂]/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
    return text ? text.slice(0, MAX_KEPT_CHARS) : undefined;
}

/** Whether a name can be said: short, no secret, and words rather than a code. */
const canSay = (name: string) => name.length <= MAX_NAME_CHARS && hideSecrets(name) === name && !holdsAnId({ reference: name });

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

const idText = (value: unknown): string | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' && value.trim() && value.length <= MAX_KEPT_CHARS ? value.trim() : undefined;

const NAME_KEYS = ['summary', 'title', 'subject', 'name', 'displayName', 'display_name', 'fullName', 'full_name', 'topic'];
const PERSON_NAME_KEYS = ['real_name', 'realName', 'displayName', 'display_name', 'fullName', 'full_name', 'name'];
const TEXT_NAMED = new Set(['task', 'message', 'comment', 'note']);

function nameOf(item: Record<string, unknown>, kind: string): string | undefined {
    const keys = kind === 'user' || kind === 'contact' ? PERSON_NAME_KEYS : [...NAME_KEYS, ...(TEXT_NAMED.has(kind) ? ['content', 'text'] : [])];
    for (const holder of [item, item.fields, item.properties]) {
        if (!isObject(holder)) continue;
        for (const key of keys) {
            const name = cleanName(holder[key]);
            if (name) return name;
        }
    }
    const both = [item.first_name ?? item.firstName, item.last_name ?? item.lastName].filter((part) => typeof part === 'string' && part.trim()).join(' ');
    return cleanName(both);
}

const WHEN_KEYS = ['start', 'start_time', 'startTime', 'start_datetime', 'startDateTime', 'due', 'dueDate', 'due_date', 'messageTimestamp', 'date', 'timestamp', 'sentAt', 'created_at', 'createdAt'];
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s?(Z|[+-]\d{2}:?\d{2})?)?$/;

function whenOf(item: Record<string, unknown>): { when: string; zone?: string } | undefined {
    for (const key of WHEN_KEYS) {
        let value = item[key];
        let zone: unknown;
        if (isObject(value)) {
            zone = value.timeZone ?? value.time_zone ?? value.timezone;
            value = value.dateTime ?? value.datetime ?? value.date_time ?? value.date;
        }
        const found = typeof value === 'string' ? ISO.exec(value.trim()) : null;
        if (!found) continue;
        // A due "date" written as midnight UTC (Google Tasks) is a day, not a time
        const when = (value as string).trim();
        if (key.startsWith('due')) return { when: when.replace(/T00:00(:00(\.0+)?)?Z$/, '') };
        // A time with no offset of its own means nothing without the zone beside it
        return { when, ...(found[4] !== undefined && !found[6] && typeof zone === 'string' && zone.trim() ? { zone: zone.trim() } : {}) };
    }
    return undefined;
}

/** A tool that looks folders up, so what it answers with are folders. One that lists what is in a folder is not. */
const FINDS_FOLDERS = /(^| )((find|search|get) folders?|list folders)( by (id|name|path))?$/;

/** Whether an item says it is a folder: Drive's type, Box's `type`, Dropbox's `.tag`, OneDrive's `folder` object. */
function isFolder(item: Record<string, unknown>): boolean {
    if ((item.mimeType ?? item.mime_type) === 'application/vnd.google-apps.folder') return true;
    if ([item.type, item['.tag']].some((said) => typeof said === 'string' && said.toLowerCase() === 'folder')) return true;
    // Not the folder something is in, which has an id or a name of its own
    const facet = item.folder;
    return isObject(facet) && facet.id === undefined && facet.name === undefined;
}

/** What an item is beyond its name, that changes what deleting or changing it does. */
function wholeOf(item: Record<string, unknown>, kind: string): Pick<KnownItem, 'repeats' | 'folder'> {
    const rule = item.recurrence;
    // A repeating event itself (Google's rules, Outlook's series master), not one time of it; a task whose due date repeats, or that
    // carries a pattern (Microsoft To Do)
    const repeats =
        (kind === 'event' && (item.type === 'seriesMaster' || (Array.isArray(rule) ? rule.length > 0 : !!rule))) ||
        (Array.isArray(item.rrule) ? item.rrule.length > 0 : !!item.rrule) ||
        (kind === 'task' && isObject(rule) && isObject(rule.pattern)) ||
        (isObject(item.due) && item.due.is_recurring === true);
    const folder = isFolder(item);
    return { ...(repeats ? { repeats } : {}), ...(folder ? { folder } : {}) };
}

const ADDRESS = /^[^\s@<>"',;:()[\]]+@[^\s@<>"',;:()[\]]+\.[^\s@<>"',;:()[\].]+$/;
/** What ends a sentence: a name its sender chose must not be able to say a second one inside the question. */
const SENTENCE_MARKS = /[.!?;:…。؟۔]/;

const addressIn = (value: unknown): string | undefined => {
    if (isObject(value)) return addressIn(value.email ?? value.address ?? value.emailAddress);
    if (Array.isArray(value)) return value.length === 1 ? addressIn(value[0]) : undefined;
    if (typeof value !== 'string') return undefined;
    const found = (/<([^<>]*)>\s*$/.exec(value)?.[1] ?? value).trim();
    return found.length <= MAX_NAME_CHARS && ADDRESS.test(found) ? found : undefined;
};

/** Where a reply goes when the mail says it goes elsewhere than to its sender. */
function replyToOf(item: Record<string, unknown>): unknown {
    const headers = isObject(item.payload) && Array.isArray(item.payload.headers) ? item.payload.headers : [];
    const header = headers.find((one) => isObject(one) && String(one.name).toLowerCase() === 'reply-to') as Record<string, unknown> | undefined;
    const given = item.replyTo ?? item.reply_to ?? header?.value;
    return Array.isArray(given) && given.length === 0 ? undefined : given || undefined;
}

/** Whether a mail is shown to have reached this person: their own names nobody a reply would go to. Not shown is not received. */
function receivedBy(item: Record<string, unknown>, address: string | undefined, person: string): boolean {
    const labels = [item.labelIds, item.labels].flatMap((list) => (Array.isArray(list) ? list : [])).map((label) => String(label).toUpperCase());
    const flags = [item.isFromMe, item.is_from_me, item.fromMe, item.from_me, item.isSent, item.is_sent, item.isDraft];
    if (labels.includes('SENT') || labels.includes('DRAFT') || flags.includes(true)) return false;
    if (address && address.toLowerCase() === person.toLowerCase()) return false;
    return labels.includes('INBOX') || [item.isFromMe, item.is_from_me, item.fromMe, item.from_me].includes(false);
}

function whoOf(item: Record<string, unknown>, person: string): KnownItem['who'] {
    for (const [key, from] of [['from', true], ['sender', true], ['to', false], ['recipient', false]] as const) {
        const given: unknown = item[key];
        let value: unknown = given;
        if (isObject(value)) value = value.name ?? value.displayName ?? value.email ?? value.emailAddress;
        if (isObject(value)) value = value.name ?? value.address;
        // "Sara Ali <sara@x.co>" is said by the name
        const written = cleanName(typeof value === 'string' ? value.replace(/^(.*\S)\s*<[^<>]*>\s*$/, '$1').replace(/^['"]+|['"]+$/g, '') : value)?.replace(/[<>]/g, '');
        const address = addressIn(given);
        // A name that reads as a sentence, or as somebody else's address, is not said: the address is, when there is one
        const fits = !!written && canSay(written) && (written === address || (!SENTENCE_MARKS.test(written) && !written.includes('@')));
        const name = fits ? written : address;
        if (!name) continue;
        if (!from) return { from, name };
        const replyTo = replyToOf(item);
        const goesTo = replyTo === undefined ? address : addressIn(replyTo);
        return { from, name, ...(goesTo ? { address: goesTo } : {}), ...(receivedBy(item, address, person) ? { received: true } : {}) };
    }
    return undefined;
}

/** An id of one of these may be given as the other ("file_id" of a folder, "folder_id" of what was listed among files). */
const FILES: ReadonlySet<string> = new Set(['file', 'folder']);

/** Keys of an answer that only wrap what is in it. */
const WRAPPERS = /^(data|response|responsedata|result|results|items|records|list|entries|values|value|content|nodes|edges|node|body|output|payload|resources|matches|hits|response_data)$/;

/** The kind of what is under a key of an answer: a noun's own, the outer one under a wrapper, else none of ours. */
function kindUnder(key: string, outer: string | null): string | null {
    const flat = key.toLowerCase().replace(/[^a-z]/g, '');
    const named = kindOfWord(flat) ?? kindOfWord(flat.replace(/(data|list|items|results|details|info)$/, ''));
    if (named) return named;
    return WRAPPERS.test(flat) || flat === 'responsedata' ? outer : 'other';
}

interface Seen {
    id: string;
    kind: string;
    name?: string;
    when?: string;
    zone?: string;
    who?: KnownItem['who'];
    repeats?: boolean;
    folder?: boolean;
    gone?: boolean;
}

/** The items an answer holds: each object with an id of its own and a name. */
function itemsIn(data: unknown, toolName: string, person: string, found: Seen[]): void {
    let nodes = 0;
    const findsFolders = FINDS_FOLDERS.test(wordsOf(toolName).join(' '));
    // `inside`: under an item already, so it is what that one holds and not what was looked up
    const walk = (value: unknown, kind: string | null, depth: number, inside = false): void => {
        if (depth > MAX_DEPTH || ++nodes > MAX_NODES) return;
        if (Array.isArray(value)) return value.forEach((one) => walk(one, kind, depth + 1, inside));
        if (!isObject(value)) return;
        // One action's part of a batch answer: named by that action, and nothing from one that failed
        if (typeof value.tool_slug === 'string') {
            if (value.error || value.successful === false) return;
            const inner = kindOfTool(value.tool_slug);
            for (const [key, child] of Object.entries(value)) walk(child, kindUnder(key, inner), depth + 1);
            return;
        }
        // Some Apps say what a thing is ("calendar#event")
        const said = typeof value.kind === 'string' ? value.kind.split('#').pop()! : typeof value.object === 'string' ? value.object : '';
        // A folder under a key that names no kind of ours is still one
        const own = kindOfWord(said) ?? (kind === 'other' || !kind ? (isFolder(value) ? 'folder' : kind) : kind);
        let item = false;
        if (own && own !== 'other') {
            const id = idText(value.id ?? value.uid ?? value.gid ?? value[`${own}_id`] ?? value[`${own}Id`] ?? (own === 'message' ? value.ts : undefined));
            const deleted = value.deleted === true || value.trashed === true || /^(deleted|trashed)$/i.test(String(value.status ?? ''));
            const name = nameOf(value, own);
            const when = whenOf(value);
            const who = whoOf(value, person);
            item = !!id && !!name;
            // What a look-up of folders found is a folder, unless it says it is a file
            const lookedUp = findsFolders && !inside && FILES.has(own) && !value.mimeType && !value.mime_type && value.type !== 'file' && value['.tag'] !== 'file';
            if (id && deleted) found.push({ id, kind: own, gone: true });
            else if (id && name) found.push({ id, kind: own, name, ...when, ...(who ? { who } : {}), ...wholeOf(value, own), ...(lookedUp ? { folder: true } : {}) });
            // A message's thread goes by its subject
            const thread = idText(value.threadId ?? value.thread_id);
            const subject = own === 'message' ? cleanName(value.subject)?.replace(/^((re|fwd?|fw)\s*:\s*)+/i, '') : undefined;
            if (thread && subject && !deleted) found.push({ id: thread, kind: 'thread', name: subject, ...(who ? { who } : {}) });
        }
        for (const [key, child] of Object.entries(value)) if (child && typeof child === 'object') walk(child, kindUnder(key, own), depth + 1, inside || item);
    };
    walk(data, kindOfTool(toolName), 0);
}

/** The data of a tool's answer: what its text items hold as JSON. Words around it are never read for names. */
function dataOf(result: unknown): unknown[] {
    const parse = (text: string): unknown => {
        const body = text.trim().replace(/^```[\w-]*\s*/, '').replace(/\s*```$/, '');
        if (!/^[[{]/.test(body) || body.length > 2_000_000) return undefined;
        try {
            return JSON.parse(body) as unknown;
        } catch {
            return undefined;
        }
    };
    if (typeof result === 'string') return [parse(result)];
    if (!Array.isArray(result)) return [result];
    const texts = result.map((item) => (isObject(item) && item.type === 'text' && typeof item.text === 'string' ? parse(item.text) : undefined));
    return texts.some((data) => data !== undefined) ? texts : [structuredOf(result)];
}

/** Every plain value a call was made with, written-as-JSON ones included. */
function valuesOf(value: unknown, found = new Set<string>(), depth = 0): Set<string> {
    if (depth > MAX_DEPTH) return found;
    if (typeof value === 'string') {
        const name = cleanName(value);
        if (name) found.add(name.toLowerCase());
        if (/^\s*[[{]/.test(value)) {
            try {
                valuesOf(JSON.parse(value), found, depth + 1);
            } catch {
                // Words that start like data
            }
        }
    } else if (typeof value === 'number') found.add(String(value));
    else if (value && typeof value === 'object') for (const inner of Object.values(value)) valuesOf(inner, found, depth + 1);
    return found;
}

/** Actions that change or remove what their ids point at: the old name and time are not believed after one. */
const CHANGES = new Set(
    'update patch edit rename modify set delete deletes remove trash destroy purge erase move moves reschedule postpone snooze complete completes uncomplete close reopen'.split(' ')
);

/** Inputs that say where an id belongs. */
const BOXES = new Set('table tables base object sobject repo repository database db collection module entity doctype dataset'.split(' '));

/** The table, base, object, repository or database a call names, as one string. Empty: it names none. */
function boxOf(args: unknown): string {
    const found: Array<[string, string]> = [];
    const owners: Array<[string, string]> = [];
    const walk = (value: unknown, depth: number): void => {
        if (depth > 3 || !isObject(value)) return;
        for (const [key, inner] of Object.entries(value)) {
            if (isObject(inner)) walk(inner, depth + 1);
            else if (inner !== undefined && inner !== null && inner !== '') {
                const words = wordsOf(key);
                const one: [string, string] = [words.join(''), String(inner).toLowerCase()];
                if (words.some((word) => BOXES.has(word))) found.push(one);
                else if (words.join('') === 'owner') owners.push(one);
            }
        }
    };
    walk(args, 0);
    // A repository is its owner's
    if (found.some(([key]) => key.startsWith('repo'))) found.push(...owners);
    return found.length ? JSON.stringify(found.sort()) : '';
}

/** Tools whose answer says what they were asked to say: the model writes the statement or the job, so no name in it is the App's own. */
function answersAsTold(slug: string, args: unknown): boolean {
    if (/universe_code_job|sql/i.test(slug)) return true;
    return isObject(args)
        && Object.entries(args).some(
            ([key, value]) => typeof value === 'string' && !!value.trim() && (/^(sql|statement|code|script|command)$/i.test(key) || (/query$/i.test(key) && /^\s*(select\s|with\s+\w+[\s\S]*\bas\s*\()/i.test(value)))
        );
}

/** Two items a person could tell apart by ear: a part both are said with differs. */
const toldApart = (one: KnownItem, other: KnownItem): boolean =>
    one.name.toLowerCase() !== other.name.toLowerCase() ||
    (!!one.when && !!other.when && (one.when.slice(0, 16) !== other.when.slice(0, 16) || one.zone !== other.zone)) ||
    (!!one.who && !!other.who && one.who.name.toLowerCase() !== other.who.name.toLowerCase());

export class KnownItems {
    private readonly scopes = new Map<string, Map<string, Kept>>();

    constructor(private readonly now: () => number = Date.now) {}

    private static scopeKey(scope: ItemScope): string {
        return JSON.stringify([scope.botId, scope.roomId, scope.person, scope.serverId, scope.connectionId ?? '']);
    }

    /** What a call that ran answered. `args`: what it was called with, so nothing is learnt from the model's own words. Never throws. */
    note(scope: ItemScope, toolName: string, args: unknown, result: unknown): void {
        try {
            const key = KnownItems.scopeKey(scope);
            const items = this.scopes.get(key) ?? new Map<string, Kept>();
            const calls = batchCalls(args) ?? [{ slug: toolName, args: (args ?? {}) as Record<string, unknown> }];
            for (const call of calls) {
                if (!wordsOf(call.slug).some((word) => CHANGES.has(word))) continue;
                for (const [input, value] of Object.entries(call.args ?? {})) {
                    if (!isIdInput(input, value)) continue;
                    const kind = kindOfInput(input, call.slug);
                    // A name that says no kind forgets the id as every kind
                    for (const id of [value].flat()) {
                        for (const [at, kept] of items) if (kept.id === String(id) && (!kind || kept.kind === kind || (FILES.has(kind) && FILES.has(kept.kind)))) items.delete(at);
                    }
                }
            }
            // An error is not an item list
            if (isObject(result) && typeof result.error === 'string') return;
            if (calls.some((call) => answersAsTold(call.slug, call.args))) return;
            // One answer for several actions names no one table: when they differ, nothing is learnt from it
            const [box = '', ...others] = [...new Set(calls.map((call) => boxOf(call.args)))];
            if (others.length) return;
            const found: Seen[] = [];
            for (const data of dataOf(result)) itemsIn(data, batchCalls(args)?.[0]?.slug ?? toolName, scope.person, found);
            const given = valuesOf(args);
            const inThis = new Set<string>();
            for (const one of found) {
                const at = `${one.kind}\n${one.id}`;
                if (one.gone || !one.name) {
                    items.delete(at);
                    continue;
                }
                // An answer that only repeats the id and the name it was given says nothing of its own
                if (given.has(one.id.toLowerCase()) && given.has(one.name.toLowerCase())) continue;
                const earlier = items.get(at);
                const before = inThis.has(at) ? earlier : undefined;
                const kept: Kept = { id: one.id, kind: one.kind, box, name: one.name, at: this.now(), ...(one.when ? { when: one.when } : {}), ...(one.zone ? { zone: one.zone } : {}), ...(one.who ? { who: one.who } : {}) };
                // A later answer that says less never makes a series one event, or a folder a file
                if (one.repeats || earlier?.repeats) kept.repeats = true;
                if (one.folder || earlier?.folder) kept.folder = true;
                if (before) {
                    if (before.name !== kept.name) kept.ambiguous = true;
                    if (before.ambiguous) kept.ambiguous = true;
                    if (before.when !== kept.when || before.zone !== kept.zone) {
                        delete kept.when;
                        delete kept.zone;
                    }
                    if (JSON.stringify(before.who) !== JSON.stringify(kept.who)) delete kept.who;
                }
                inThis.add(at);
                items.delete(at);
                items.set(at, kept);
                if (items.size > MAX_ITEMS) items.delete(items.keys().next().value as string);
            }
            this.scopes.delete(key);
            if (items.size) this.scopes.set(key, items);
            if (this.scopes.size > MAX_SCOPES) this.scopes.delete(this.scopes.keys().next().value as string);
        } catch (error) {
            // A name not learnt is a card that is tapped
            console.warn('[KnownItems] Could not read the names in an answer:', error instanceof Error ? error.name : 'Error');
        }
    }

    /**
     * What this id is called, or null when it can't be said so that the person knows which thing is meant. `args`: the call that
     * acts on it, which must name the same table, base or repository as the one that listed it.
     */
    find(scope: ItemScope, kind: string, id: string, args?: unknown): KnownItem | null {
        const items = this.scopes.get(KnownItems.scopeKey(scope));
        const own = items?.get(`${kind}\n${id}`);
        const other = FILES.has(kind) ? items?.get(`${kind === 'file' ? 'folder' : 'file'}\n${id}`) : undefined;
        // Under the other of the two kinds only what is known to be a folder answers
        const kept = own ?? (other?.folder ? other : undefined);
        if (!items || !kept || kept.ambiguous || kept.box !== boxOf(args) || this.now() - kept.at > ITEM_NAME_MINUTES * 60_000 || !canSay(kept.name)) return null;
        for (const one of items.values()) if (one.kind === kept.kind && one.id !== id && !toldApart(kept, one)) return null;
        return {
            name: kept.name,
            ...(kept.when ? { when: kept.when } : {}),
            ...(kept.zone ? { zone: kept.zone } : {}),
            ...(kept.who ? { who: kept.who } : {}),
            ...(kept.repeats ? { repeats: true, ...(kept.kind !== 'event' ? { series: kept.kind === 'task' ? ('task' as const) : ('item' as const) } : {}) } : {}),
            ...(kept.folder || other?.folder ? { folder: true } : {}),
        };
    }
}

/* ------------------------------------ said ------------------------------------ */

const DAYS = [
    ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
];
const MONTHS = [
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'],
];

/** A zone's name as it can be said ("Europe/London", "Arab Standard Time"). */
const ZONE_NAME = /^[A-Za-z][A-Za-z_ /-]{1,40}$/;
const UTC_ZONE = /^(utc|gmt|z|etc\/utc|coordinated universal time|tzone:\/\/microsoft\/utc)$/i;

/** The wall clock of a moment in a zone, as the parts `ISO` reads. */
function wallIn(at: number, timeZone: string): string[] {
    const parts: Record<string, string> = {};
    for (const part of new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(at))) {
        parts[part.type] = part.value;
    }
    return [parts.year, parts.month, parts.day, parts.hour === '24' ? '00' : parts.hour, parts.minute];
}

/**
 * A date and time as it is said: "Tue 29 Dec, 3 pm". A time in UTC, or in a zone the App named beside it, is said on the person's
 * own clock when that is known (`theirs`), else with its zone, and left out when its zone can't be said. One with an offset of its
 * own is said as written.
 */
function saidWhen(item: Pick<KnownItem, 'when' | 'zone'>, arabic: boolean, now: number, theirs?: string): string | null {
    const found = ISO.exec(item.when ?? '');
    if (!found) return null;
    let [, year, month, day, hour, minute] = found;
    const offset = found[6];
    let suffix = '';
    let timed = hour !== undefined;
    const utc = offset ? /^(Z|[+-]00:?00)$/.test(offset) : !!item.zone && UTC_ZONE.test(item.zone);
    if (timed && (utc || (!offset && item.zone))) {
        const local = `${year}-${month}-${day} ${hour}:${minute}`;
        const zone = utc ? 'UTC' : item.zone!;
        const instant = isTimeZone(zone) ? localToInstant(local, zone) : null;
        if (instant && theirs && isTimeZone(theirs)) [year, month, day, hour, minute] = wallIn(Date.parse(instant), theirs);
        else if (utc) suffix = ' UTC';
        else if (ZONE_NAME.test(zone)) suffix = arabic ? ` (بتوقيت ${zone})` : / time$/i.test(zone) ? ` (${zone})` : ` (${zone} time)`;
        else timed = false;
    }
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    const language = arabic ? 1 : 0;
    const said = [DAYS[language][date.getUTCDay()], Number(day), MONTHS[language][Number(month) - 1], ...(Number(year) === new Date(now).getUTCFullYear() ? [] : [year])].join(' ');
    if (!timed) return said;
    const late = Number(hour) >= 12;
    const clock = `${Number(hour) % 12 || 12}${minute === '00' ? '' : `:${minute}`} ${arabic ? (late ? 'م' : 'ص') : late ? 'pm' : 'am'}`;
    return `${said}${arabic ? '،' : ','} ${clock}${suffix}`;
}

/**
 * One item as it is said: its name in quotes, then when it is and who it is from, that name in quotes too (its sender chose it).
 * `address`: where a reply goes, said when the call names nobody. `timeZone`: the person's own.
 */
export function saidItem(item: KnownItem, arabic: boolean, now: number, { address, timeZone }: { address?: string; timeZone?: string } = {}): string {
    const comma = arabic ? '،' : ',';
    const when = item.when ? saidWhen(item, arabic, now, timeZone) : null;
    const where = address && address !== item.who?.name ? ` (${address})` : '';
    const who = item.who ? `${arabic ? (item.who.from ? 'من' : 'إلى') : item.who.from ? 'from' : 'to'} "${item.who.name}"${where}` : null;
    const [english, inArabic] = item.series === 'task' ? ['task', 'المهمة المتكررة كلها'] : item.series === 'item' ? ['item', 'العنصر المتكرر كله'] : ['event', 'الموعد المتكرر كله'];
    const series = item.repeats ? (arabic ? inArabic : `the whole repeating ${english}`) : null;
    const first = when && series ? `${arabic ? 'أول مرة' : 'first on'} ${when}` : when;
    const contents = item.folder ? (arabic ? 'وكل ما فيه' : 'and everything in it') : null;
    return [`"${item.name}"`, contents, series, first, who].filter(Boolean).join(`${comma} `);
}

/** The label of a line that names items of one kind. */
export function kindLabel(kind: string, many: boolean, arabic: boolean): string {
    const [english, inArabic] = KIND_LABELS[kind];
    return arabic ? inArabic : many ? `${english}s` : english;
}
