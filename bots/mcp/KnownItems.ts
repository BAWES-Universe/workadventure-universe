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
    /** Who it is from, or to. */
    who?: { from: boolean; name: string };
}

interface Kept extends KnownItem {
    id: string;
    kind: string;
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

/** The kind of thing a tool is about, by its name: the noun after its verb ("REPLY_TO_THREAD"), else its last noun. */
function kindOfTool(toolName: string): string | null {
    const words = wordsOf(toolName);
    // "list" is mostly the verb ("EVENTS_LIST"); it is the thing only at the end of a name that has another verb
    const kinds = words.map((word, at) => (word === 'list' && !(at === words.length - 1 && words.slice(0, at).some((other) => VERBS.has(other))) ? null : kindOfWord(word)));
    const verb = words.findIndex((word) => VERBS.has(word));
    const after = verb >= 0 ? kinds.slice(verb + 1).find((kind) => kind) : undefined;
    if (after) return after;
    const last = [...kinds].reverse().find((kind) => kind);
    if (last) return last;
    const inside = words.map((word) => KIND_INSIDE.exec(word)?.[1]).find((kind) => kind);
    return inside ? kindOfWord(inside) : null;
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

function whenOf(item: Record<string, unknown>): string | undefined {
    for (const key of WHEN_KEYS) {
        let value = item[key];
        if (isObject(value)) value = value.dateTime ?? value.datetime ?? value.date_time ?? value.date;
        // A due "date" written as midnight UTC (Google Tasks) is a day, not a time
        if (typeof value === 'string' && ISO.test(value.trim())) return key.startsWith('due') ? value.trim().replace(/T00:00(:00(\.0+)?)?Z$/, '') : value.trim();
    }
    return undefined;
}

function whoOf(item: Record<string, unknown>): KnownItem['who'] {
    for (const [key, from] of [['from', true], ['sender', true], ['to', false], ['recipient', false]] as const) {
        let value: unknown = item[key];
        if (isObject(value)) value = value.name ?? value.displayName ?? value.email ?? value.emailAddress;
        if (isObject(value)) value = value.name ?? value.address;
        // "Sara Ali <sara@x.co>" is said by the name
        const name = cleanName(typeof value === 'string' ? value.replace(/^(.*\S)\s*<[^<>]*>\s*$/, '$1').replace(/^['"]+|['"]+$/g, '') : value);
        if (name && canSay(name.replace(/[<>]/g, ''))) return { from, name: name.replace(/[<>]/g, '') };
    }
    return undefined;
}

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
    who?: KnownItem['who'];
    gone?: boolean;
}

/** The items an answer holds: each object with an id of its own and a name. */
function itemsIn(data: unknown, toolName: string, found: Seen[]): void {
    let nodes = 0;
    const walk = (value: unknown, kind: string | null, depth: number): void => {
        if (depth > MAX_DEPTH || ++nodes > MAX_NODES) return;
        if (Array.isArray(value)) return value.forEach((one) => walk(one, kind, depth + 1));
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
        const own = kindOfWord(said) ?? kind;
        if (own && own !== 'other') {
            const id = idText(value.id ?? value.uid ?? value.gid ?? value[`${own}_id`] ?? value[`${own}Id`] ?? (own === 'message' ? value.ts : undefined));
            const deleted = value.deleted === true || value.trashed === true || /^(deleted|trashed)$/i.test(String(value.status ?? ''));
            const name = nameOf(value, own);
            const when = whenOf(value);
            const who = whoOf(value);
            if (id && deleted) found.push({ id, kind: own, gone: true });
            else if (id && name) found.push({ id, kind: own, name, ...(when ? { when } : {}), ...(who ? { who } : {}) });
            // A message's thread goes by its subject
            const thread = idText(value.threadId ?? value.thread_id);
            const subject = own === 'message' ? cleanName(value.subject)?.replace(/^((re|fwd?|fw)\s*:\s*)+/i, '') : undefined;
            if (thread && subject && !deleted) found.push({ id: thread, kind: 'thread', name: subject, ...(who ? { who } : {}) });
        }
        for (const [key, child] of Object.entries(value)) if (child && typeof child === 'object') walk(child, kindUnder(key, own), depth + 1);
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

/** Actions that rename or remove what their ids point at: the old name is not believed after one. */
const CHANGES = new Set(['update', 'patch', 'edit', 'rename', 'modify', 'set', 'delete', 'deletes', 'remove', 'trash', 'destroy', 'purge', 'erase']);

/** Two items a person could tell apart by ear: a part both are said with differs. */
const toldApart = (one: KnownItem, other: KnownItem): boolean =>
    one.name.toLowerCase() !== other.name.toLowerCase() ||
    (!!one.when && !!other.when && one.when.slice(0, 16) !== other.when.slice(0, 16)) ||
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
            for (const call of batchCalls(args) ?? [{ slug: toolName, args: (args ?? {}) as Record<string, unknown> }]) {
                if (!wordsOf(call.slug).some((word) => CHANGES.has(word))) continue;
                for (const [input, value] of Object.entries(call.args ?? {})) {
                    if (!isIdInput(input, value)) continue;
                    const kind = kindOfInput(input, call.slug);
                    for (const id of [value].flat()) if (kind) items.delete(`${kind}\n${String(id)}`);
                }
            }
            // An error is not an item list
            if (isObject(result) && typeof result.error === 'string') return;
            const found: Seen[] = [];
            for (const data of dataOf(result)) itemsIn(data, batchCalls(args)?.[0]?.slug ?? toolName, found);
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
                const before = inThis.has(at) ? items.get(at) : undefined;
                const kept: Kept = { id: one.id, kind: one.kind, name: one.name, at: this.now(), ...(one.when ? { when: one.when } : {}), ...(one.who ? { who: one.who } : {}) };
                if (before) {
                    if (before.name !== kept.name) kept.ambiguous = true;
                    if (before.ambiguous) kept.ambiguous = true;
                    if (before.when !== kept.when) delete kept.when;
                    if (before.who?.name !== kept.who?.name) delete kept.who;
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

    /** What this id is called, or null when it can't be said so that the person knows which thing is meant. */
    find(scope: ItemScope, kind: string, id: string): KnownItem | null {
        const items = this.scopes.get(KnownItems.scopeKey(scope));
        const kept = items?.get(`${kind}\n${id}`);
        if (!items || !kept || kept.ambiguous || this.now() - kept.at > ITEM_NAME_MINUTES * 60_000 || !canSay(kept.name)) return null;
        for (const other of items.values()) if (other.kind === kind && other.id !== id && !toldApart(kept, other)) return null;
        return { name: kept.name, ...(kept.when ? { when: kept.when } : {}), ...(kept.who ? { who: kept.who } : {}) };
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

/** The App's own date and time, as written there (no zone is guessed): "Tue 29 Dec, 3 pm". */
function saidWhen(when: string, arabic: boolean, now: number): string | null {
    const found = ISO.exec(when);
    if (!found) return null;
    const [, year, month, day, hour, minute, zone] = found;
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    const language = arabic ? 1 : 0;
    const said = [DAYS[language][date.getUTCDay()], Number(day), MONTHS[language][Number(month) - 1], ...(Number(year) === new Date(now).getUTCFullYear() ? [] : [year])].join(' ');
    if (hour === undefined) return said;
    const late = Number(hour) >= 12;
    const clock = `${Number(hour) % 12 || 12}${minute === '00' ? '' : `:${minute}`} ${arabic ? (late ? 'م' : 'ص') : late ? 'pm' : 'am'}`;
    const utc = zone && /^(Z|[+-]00:?00)$/.test(zone) ? ' UTC' : '';
    return `${said}${arabic ? '،' : ','} ${clock}${utc}`;
}

/** One item as it is said: its name in quotes, then when it is and who it is from. */
export function saidItem(item: KnownItem, arabic: boolean, now: number): string {
    const comma = arabic ? '،' : ',';
    const when = item.when ? saidWhen(item.when, arabic, now) : null;
    const who = item.who ? `${arabic ? (item.who.from ? 'من' : 'إلى') : item.who.from ? 'from' : 'to'} ${item.who.name}` : null;
    return [`"${item.name}"`, when, who].filter(Boolean).join(`${comma} `);
}

/** The label of a line that names items of one kind. */
export function kindLabel(kind: string, many: boolean, arabic: boolean): string {
    const [english, inArabic] = KIND_LABELS[kind];
    return arabic ? inArabic : many ? `${english}s` : english;
}
