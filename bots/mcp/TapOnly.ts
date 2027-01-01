/**
 * What a spoken yes may never approve (the rule of 27 Dec 2026): paying or buying, and deleting for good, always need a tap.
 *
 * Decided here from the held action itself (its name, title, inputs and what its server flags), never from anything the model
 * wrote. It works the other way round from the word lists: a spoken yes counts only for what is positively known to be a send,
 * or harmless to approve aloud (null). Whatever can't be told is tapped: a miss there costs one tap, the other way it costs money
 * or something gone for good.
 *
 * The Brick's computer is the exception (jobWordsTap): a job's words can't be told apart for certain, so a spoken yes does it
 * unless they are words of paying or deleting, or the step pays. Stopping and pausing are never tapped.
 */
import { isBatchTool } from './AppActions';
import { batchCalls } from './AppBatch';
import {
    asksForMoney,
    atMoneyApp,
    atShop,
    besideItsFields,
    cancelsByInputs,
    holdsAnAmount,
    knownLookUp,
    knownPlain,
    makesARequest,
    MONEY_APPS,
    namedAsReading,
    namesAnOperation,
    namesMoney,
    ordersIn,
    overwritesOrReachesOut,
    spendKind,
    spendsMoney,
    takesAway,
    tooBigToRead,
    withoutApp,
    wordsOf,
} from './SaidBack';
import type { ComputerYes } from './SpokenAsk';
import type { OwnArgs } from './OwnActionCard';
import type { ToolHeading } from './ToolCatalog';

/** Why a tap is needed, as it is said: it pays, it deletes, it starts a job told to do either, or the code can't tell. */
export type TapKind = 'pay' | 'delete' | 'start' | 'confirm';

const TAP_LINES: Readonly<Record<TapKind, { en: string; ar: string }>> = {
    pay: { en: 'Tap to pay.', ar: 'اضغط للدفع.' },
    delete: { en: 'Tap to delete.', ar: 'اضغط للحذف.' },
    start: { en: 'Tap to start.', ar: 'اضغط للبدء.' },
    confirm: { en: 'Tap to confirm.', ar: 'اضغط للتأكيد.' },
};

/** The line that says what the tap does: the end of the question, and the whole answer to a spoken yes. */
export const tapLine = (kind: TapKind, arabic: boolean): string => TAP_LINES[kind][arabic ? 'ar' : 'en'];

/** A question that asked for a yes ("… OK?"), asking for the tap instead. */
export const askToTap = (question: string, line: string): string => `${question.replace(/\s*(OK\?|تمام؟)\s*$/u, '')} ${line}`;

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '));

/** Words of taking away that are more than calling something off. */
const DELETING = set('DELETE DELETES REMOVE REMOVES TRASH PURGE WIPE ERASE DESTROY DROP CLEAR EMPTY TRUNCATE');

/** Words that tell a computer job to pay, as people say them. Some say more than that ("in order"): a wrong hit costs one tap. */
const JOB_PAYS = set(
    'PAY PAYS PAYING PAID PAYMENT PAYMENTS PREPAY REPAY BUY BUYS BUYING BOUGHT PURCHASE PURCHASES PURCHASING ORDER ORDERS ORDERING CHECKOUT ' +
        'REORDER REORDERS REORDERING PREORDER BOOK BOOKS BOOKING BOOKINGS RESERVE RESERVES RESERVING RESERVATION RESERVATIONS RENT HIRE BID ' +
        'CHARGE CHARGES CHARGING SPEND SPENDING SUBSCRIBE SUBSCRIPTION UPGRADE RENEW DONATE DONATES DONATED DONATING DONATION DONATIONS ' +
        'SETTLE SETTLES SETTLING TIP TRANSFER DEPOSIT WIRE REFUND MONEY CARD CREDIT WALLET'
);
const JOB_PAYS_PHRASE = / (?:TOP UP|CHECK OUT) /;
/** An amount that is sent or given to someone ("send 50 KD"). */
const UNIT = '(?:KD|KWD|USD|EUR|GBP|SAR|AED|QAR|BHD|OMR|EGP|INR|DOLLARS?|EUROS?|POUNDS?|DINARS?|RIYALS?|DIRHAMS?|FILS|BUCKS)';
const JOB_SENDS_AMOUNT = new RegExp(` (?:SEND|SENDS|SENDING|GIVE|GIVES|GIVING|MOVE|PASS)(?: \\S+){0,3} (?:\\p{N}+ (?:\\p{N}+ )?${UNIT}|${UNIT} \\p{N}+|\\p{N}+${UNIT}) `, 'u');
const ARABIC_SENDS_AMOUNT = / [وف]?(?:ارسل|رسل|ابعث|ابعت|دز|اعط|عط)\S*(?: \S+){0,3} (?:\p{N}+ )*(?:دينار|دنانير|دك|د ك|ريال|درهم|دولار|يورو|جنيه) /u;
const JOB_DELETES_PHRASE = / (?:GET RID|THROW(?: \S+)? (?:AWAY|OUT)|CLEAN(?:S|ED|ING)?(?: \S+){0,3} (?:OUT|UP)|(?:CLOSE|CLOSES|CLOSING|SHUT DOWN)(?: \S+){0,4} ACCOUNTS?|RECYCLE BIN|(?:TO|IN|INTO) THE BIN) /;
const JOB_DELETES =
    /^(?:DELETING|DELETED|DELETION|DELETIONS|REMOVING|REMOVED|REMOVAL|ERASES|ERASING|ERASED|ERASURE|WIPES|WIPING|WIPED|CLEARS|CLEARING|CLEARED|PURGES|PURGING|TRASHING|EMPTYING|DESTROYS|DESTROYING|DROPPING|UNINSTALL|UNINSTALLS|UNINSTALLING|DISCARD|DISCARDING|CANCEL|CANCELS|CANCELLING|CANCELING|CANCELLATION|UNSUBSCRIBE|UNSUBSCRIBING|DEACTIVATE|DEACTIVATING|TERMINATE|TERMINATING)$/;
/** The same in Arabic, by stem: with what is joined in front ("and", "for the", "will") and behind ("it"). */
const ARABIC_PAYS = /^[وف]?[لب]?(?:ال|ل)?[سح]?(?:[ايتن]?(?:دفع|شتر|شرا|شري|حجز|طلب|سدد|تبرع|جدد)|تحويل|[ايتن]?حول(?:ي|ه|ها|وا|لي|له)?$|فلوس|مبلغ)/;
const ARABIC_DELETES = /^[وف]?[لب]?(?:ال|ل)?(?:تنظيف|[سح]?[ايتن]?(?:حذف|مسح|شيل|ازل|زيل|ازال|تخلص|نظف|نضف)|[سح]?(?:الغ|[ايتن]?لغ)(?:ي|ه|و|ا[ءئو]|$)|امح(?:ي|ه|ها)?$|(?:مهملات|محذوفات)$)/;

/**
 * Whether the words a job is given say to pay or to delete. A note wins over the job's own rules (it stops before it pays, and
 * has none about deleting), so such words are never passed on by a spoken yes. English and Arabic words only: another language,
 * or a roundabout way of saying it ("get them", "the cheaper one"), is not seen.
 */
export function jobWordsTap(words: unknown): 'pay' | 'delete' | null {
    if (typeof words !== 'string') return null;
    // Accents, Arabic vowel marks and the hamza of an alef are dropped
    const plain = words.normalize('NFKD').replace(/[\u0300-\u036f\u0640\u064b-\u065f]/g, '').replace(/\u0671/g, '\u0627');
    const tokens = plain.toUpperCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const said = ` ${tokens.join(' ')} `;
    if (tokens.some((word) => JOB_PAYS.has(word) || ARABIC_PAYS.test(word)) || [JOB_PAYS_PHRASE, JOB_SENDS_AMOUNT, ARABIC_SENDS_AMOUNT].some((phrase) => phrase.test(said))) return 'pay';
    // Calling something off can't be taken back either
    const deletes = (word: string) => DELETING.has(word) || JOB_DELETES.test(word) || ARABIC_DELETES.test(word);
    return tokens.some(deletes) || JOB_DELETES_PHRASE.test(said) ? 'delete' : null;
}

/**
 * The Brick's computer, asked about in a call. A spoken yes starts, retries and stops, as before. Tapped: a cancel of a job that
 * could have carried on (`loses`), a job whose words say to pay or delete, and trying again a job whose first words are not
 * known here (`details`): the code can't tell what it would do. So is a job asked for in a language the words can't be read in.
 */
export function computerTapKind(then: ComputerYes): TapKind | null {
    if (then.kind === 'make') return null;
    if (then.kind === 'control') return then.loses ? 'confirm' : null;
    if (then.unread) return 'start';
    if (then.kind === 'retry') return then.details === undefined || jobWordsTap(`${then.title}. ${then.details}`) ? 'start' : null;
    return jobWordsTap(then.title) ? 'start' : null;
}

/** Whether the server flags this tool as destructive. A batch tool's flag says nothing of the one action it carries. */
export const flaggedDestructive = (entry: { destructive?: boolean; appAction?: unknown }, toolName: string): boolean =>
    entry.destructive === true && !entry.appAction && !isBatchTool(toolName);

export interface HeldCall {
    name: string;
    args: unknown;
    title?: string;
    heading?: ToolHeading;
    /** The App's name, which says nothing about what the action does. */
    app?: string;
    destructive?: boolean;
    /** Nobody reviewed this tool: its name is all there is to go by, and it is not believed. */
    notReviewed?: boolean;
}

/** The ready-made Apps whose own name opens a tool's name, also where the App is listed here under another name. */
const APP_PREFIXES = set(
    'GMAIL OUTLOOK SLACK SLACKBOT DISCORD DISCORDBOT TELEGRAM WHATSAPP TEAMS MSTEAMS GOOGLECHAT LINKEDIN TWITTER X FACEBOOK INSTAGRAM REDDIT ' +
        'GITHUB GITLAB GOOGLECALENDAR GOOGLEDRIVE GOOGLEDOCS GOOGLESHEETS NOTION TRELLO ASANA LINEAR JIRA ZOOM DROPBOX'
);

/**
 * The Apps a spoken yes counts on: message, mail, calendar, social, document and task Apps known here. Matched against the whole
 * of the App's name, punctuation aside: an App of any other name, a renamed one or a connector that wraps others is tapped.
 */
export const SPOKEN_APPS = set(
    'GMAIL OUTLOOK OUTLOOKCALENDAR MICROSOFTOUTLOOK MICROSOFTOUTLOOKCALENDAR SLACK SLACKBOT WHATSAPP WHATSAPPBUSINESS TELEGRAM ' +
        'DISCORD DISCORDBOT TEAMS MSTEAMS MICROSOFTTEAMS GOOGLECHAT GOOGLEMEET MEET ZOOM ' +
        'LINKEDIN X TWITTER XTWITTER TWITTERX FACEBOOK INSTAGRAM REDDIT YOUTUBE TIKTOK THREADS MASTODON BLUESKY PINTEREST ' +
        'GOOGLECALENDAR APPLECALENDAR ICLOUDCALENDAR GOOGLEDRIVE ONEDRIVE DROPBOX GOOGLEDOCS GOOGLESHEETS GOOGLESLIDES EXCEL MICROSOFTEXCEL ' +
        'NOTION AIRTABLE GOOGLEKEEP EVERNOTE LINEAR JIRA GITHUB GITLAB BITBUCKET ASANA TRELLO TODOIST GOOGLETASKS TICKTICK CLICKUP'
);
/** An App's name as these lists write it: "Google Calendar", "google_calendar" and "googlecalendar" are one. */
const slugOf = (app: string): string => app.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();

const SEND_VERBS = set('SEND SENDS REPLY FORWARD POST PUBLISH SHARE SHARING INVITE COMMENT TWEET RETWEET REPOST REACT RSVP ANNOUNCE');
const MAKE_VERBS = set('CREATE ADD NEW CREATION SCHEDULE INSERT QUICK UPLOAD');
/** A change tells the guests of an event or a meeting, or those who read a chat message. A change to anything else is not a send (knownPlain judges those). */
const CHANGE_VERBS = set('UPDATE UPDATES PATCH EDIT EDITS MOVE RESCHEDULE');
const GATHERINGS = set('EVENT EVENTS MEETING MEETINGS');
/** What is sent, or made where others are told of it. Nothing that is money, or stands for it. */
const SENT_THINGS = set(
    'EMAIL EMAILS MAIL MESSAGE MESSAGES MSG DM SMS TEXT CHAT REPLY THREAD POST TWEET COMMENT COMMENTS INVITE INVITES INVITATION INVITATIONS ' +
        'NOTIFICATION ANNOUNCEMENT DRAFT REACTION FILE FILES DOCUMENT DOC PHOTO IMAGE VIDEO AUDIO ATTACHMENT LINK LOCATION CONTACT STICKER POLL ' +
        'REPORT REMINDER EVENT EVENTS MEETING MEETINGS PAGE NOTE SHEET FOLDER ISSUE PULL DISCUSSION GIST REVIEW CHANNEL USERS USER MEMBER ' +
        'MEMBERS ASSIGNEES ATTENDEES PERMISSION CONTACTS BUTTONS MEDIA REVIEWERS'
);
/** Words that only say which one, or how. */
const FILLERS = set('A AN THE TO IN ON OF WITH FOR FROM ALL MY AS AND OR BY DIRECT LINKED PARTICIPANT EPHEMERAL TEMPLATE MEDIA SCHEDULED PREFERENCE ID V2 INTERACTIVE CALENDAR');
/** Apps where what is written is read by others at once: an edit or a status there is seen as a message is. */
const CHATS = set('SLACK SLACKBOT DISCORD DISCORDBOT TELEGRAM WHATSAPP TEAMS MSTEAMS MICROSOFTTEAMS GOOGLECHAT');
const WORK_ITEMS = set('TASK TASKS SUBTASK SUBTASKS ISSUE ISSUES TICKET TICKETS');
const ASSIGNING = set('ASSIGN ASSIGNS REASSIGN UNASSIGN');
const STATUS_WORDS = set('SET SETS UPDATE STATUS PRESENCE USER USERS PROFILE CUSTOM S');
/** The inputs a status is set with. */
const STATUS_INPUT = /^(status[a-z]*|presence|profile|user|userid)$/;

/** Every input's name, lower case, letters and digits only, however deep. */
function inputNames(value: unknown, found: Array<[string, unknown]> = [], depth = 0): Array<[string, unknown]> {
    if (depth > 8 || !value || typeof value !== 'object') return found;
    for (const [name, inner] of Object.entries(value)) {
        if (!Array.isArray(value)) found.push([name.toLowerCase().replace(/[^a-z0-9]/g, ''), inner]);
        inputNames(inner, found, depth + 1);
    }
    return found;
}

/** A ready-made App's name as a tool's name writes it, without it anywhere ("SLACK_…_SLACK_CHANNEL"), and the App itself. */
function withoutAppAnywhere(name: string, app: string): { words: string[]; apps: string[] } {
    let words = withoutApp(name, app);
    const own = wordsOf(app);
    const apps = own.length ? [own.join('')] : [];
    // The maker's name in front of the App's says nothing ("MICROSOFT_TEAMS_SEND_MESSAGE")
    if ((words[0] === 'MICROSOFT' || words[0] === 'GOOGLE') && APP_PREFIXES.has(words[1] ?? '')) words = words.slice(1);
    const first = words[0] ?? '';
    if (APP_PREFIXES.has(first)) {
        apps.push(first);
        words = words.slice(1);
    }
    // The name of more than one word, wherever it is written again
    for (let at = words.length - own.length; own.length > 1 && at >= 0; at--) {
        if (own.every((word, offset) => words[at + offset] === word)) words.splice(at, own.length);
    }
    return { words: words.filter((word) => !apps.includes(word)), apps };
}

/** Whether every word of the name is one of sending something: a word this doesn't know says it may be more than a send. */
function plainSend(name: string, app: string, args: unknown): boolean {
    const named = withoutAppAnywhere(name, app);
    const { apps } = named;
    // A "request" is something sent only as a pull request: elsewhere it may order a ride or a job
    // Asking people for a review only tells them
    const words = named.words
        .filter((word, at) => !(/^REQUESTS?$/.test(word) && named.words[at - 1] === 'PULL'))
        .map((word, at, all) => (word === 'REQUEST' && all[at + 1] === 'REVIEWERS' ? 'ADD' : word));
    const chat = apps.some((one) => CHATS.has(one));
    const only = (...of: ReadonlyArray<ReadonlySet<string>>) => words.every((word) => of.some((list) => list.has(word)));
    const has = (of: ReadonlySet<string>) => words.some((word) => of.has(word));
    const inputs = inputNames(args);
    // Giving a task or an issue to someone tells them
    if (has(WORK_ITEMS) && only(ASSIGNING, MAKE_VERBS, CHANGE_VERBS, WORK_ITEMS, SENT_THINGS, FILLERS, set('ASSIGNEE'))) {
        if (has(ASSIGNING) || inputs.some(([key]) => key.startsWith('assignee'))) return true;
    }
    // Their own status, which others in the chat see
    if (chat && has(set('SET SETS UPDATE')) && only(STATUS_WORDS, FILLERS)) {
        return has(set('STATUS PRESENCE')) || (inputs.some(([key]) => key.startsWith('status')) && inputs.every(([key]) => STATUS_INPUT.test(key)));
    }
    // One line of text that becomes an event, with whoever it names as guests
    if (has(set('QUICK')) && has(set('ADD')) && only(set('QUICK ADD EVENT'), FILLERS)) return /CALENDAR/i.test(`${name} ${app}`);
    const reaction = has(set('REACTION REACTIONS'));
    if (!only(SEND_VERBS, MAKE_VERBS, CHANGE_VERBS, SENT_THINGS, FILLERS, set(reaction ? 'ITEM EMOJI' : ''))) return false;
    if (!has(SENT_THINGS)) return false;
    if (has(SEND_VERBS) || has(MAKE_VERBS)) return true;
    return has(CHANGE_VERBS) && (has(GATHERINGS) || (chat && has(set('MESSAGE MESSAGES MSG'))));
}

/** The only words the name of a call that publishes a payment page may hold: others pay on it later, nothing is paid now. */
const PAGE_WORDS = set('CREATE NEW MAKE PUBLISH SEND SHARE A AN THE PAYMENT LINK LINKS PAGE');

function publishesPayPage(name: string, app: string): boolean {
    let words = withoutApp(name, app);
    if (MONEY_APPS.has(words[0] ?? '')) words = words.slice(1);
    return words.every((word) => PAGE_WORDS.has(word)) && words.includes('PAYMENT') && words.some((word) => ['LINK', 'LINKS', 'PAGE'].includes(word));
}

/** Whether one call pays or buys: an order inside its inputs, its name or title, or money named or written in its inputs. */
function pays(call: HeldCall): boolean {
    const { name, args, title = '', app = '' } = call;
    // A record's own fields are what is noted down, not money that moves
    const spent = besideItsFields(name, args, title, app);
    // An order to buy given inside the inputs ("submit" at a shop), whatever the call is named
    if (ordersIn(name, spent, app) === 'pay') return true;
    // Asking someone else for money, and publishing a page others pay on, are sending
    if (asksForMoney(name, args, title, app) || publishesPayPage(name, app)) return false;
    return spendsMoney(name, spent, title) || spendKind(name, title) !== null || namesMoney(spent) || holdsAnAmount(name, args, title, app);
}

/** A reviewed look-up whose name and inputs say nothing else. */
const isLookUp = ({ name, args, title, app, heading, notReviewed }: HeldCall): boolean => !notReviewed && heading === 'looksUp' && knownLookUp(name, args, title, app);

function oneCall(call: HeldCall): TapKind | null {
    const { name, args, title = '', app = '' } = call;
    if (tooBigToRead(args)) return 'confirm';
    if (call.destructive) return 'delete';
    const words = [...wordsOf(name), ...wordsOf(title)];
    // Notion's "archive" is its bin, also where only the App's name says it is Notion
    if (takesAway(slugOf(app) === 'NOTION' ? `NOTION_${name}` : name, args, title)) {
        const cancels = words.some((word) => word === 'CANCEL' || word === 'CANCELS') || cancelsByInputs(name, args);
        return cancels && !words.some((word) => DELETING.has(word)) && ordersIn(name, args, app) !== 'delete' ? 'confirm' : 'delete';
    }
    if (words.includes('FORGET')) return 'delete';
    const spent = besideItsFields(name, args, title, app);
    const order = ordersIn(name, spent, app);
    if (order === 'pay') return 'pay';
    // A spoken yes counts only where the App is one known here
    const known = SPOKEN_APPS.has(slugOf(app));
    // Reading is harmless, whatever it reads about ("list payments")
    if (isLookUp(call)) return known ? null : 'confirm';
    if (pays(call)) return 'pay';
    // At a shop, a ride or a booking App anything else may order or book, and so may a request that is made anywhere
    if (call.notReviewed || order || overwritesOrReachesOut(name, args) || atShop(name, app) || makesARequest(words)) return 'confirm';
    // Asking someone else for money, and publishing a page others pay on, are sending: in a payment App known here
    if (asksForMoney(name, args, title, app) || publishesPayPage(name, app)) return MONEY_APPS.has(slugOf(app)) && !namesAnOperation(args) ? null : 'confirm';
    if (!known) return 'confirm';
    if (knownPlain(name, spent, title, app)) return null;
    if (atMoneyApp(name, app) || words.some((word) => MONEY_APPS.has(word))) return 'confirm';
    return !namesAnOperation(args) && plainSend(name, app, args) ? null : 'confirm';
}

const WORST_FIRST: readonly TapKind[] = ['pay', 'delete', 'start', 'confirm'];

/** Whether an App's or tool server's call needs a tap, and why. A batch does when any of its actions does. */
export function tapKind(call: HeldCall): TapKind | null {
    const calls = batchCalls(call.args);
    if (calls?.length) {
        const kinds = calls.map((one) => oneCall({ ...call, name: one.slug, args: one.args, title: '' }));
        return WORST_FIRST.find((kind) => kinds.includes(kind)) ?? null;
    }
    // A batch whose actions can't be read could hold anything
    return isBatchTool(call.name) ? 'confirm' : oneCall(call);
}

/**
 * A step nobody is watching (a goal's, watch's or briefing's run) that would pay, delete, cancel something that can't be had
 * back, use a tool its server flags as destructive, or do anything the code can't tell about at a shop or a money App: it asks
 * on a card, whatever the setting says. A look-up that is known to be one is left alone.
 */
export function unwatchedTap(step: HeldCall): boolean {
    // A ready-made App's action is named inside its batch call, not by the call
    const calls = batchCalls(step.args);
    if (calls?.length) return calls.some((one) => asksUnwatched({ ...step, name: one.slug, args: one.args, title: '' }));
    // A batch whose actions can't be read could hold anything
    return (isBatchTool(step.name) && step.heading !== 'looksUp') || asksUnwatched(step);
}

function asksUnwatched(step: HeldCall): boolean {
    const { name, args, title = '', app = '' } = step;
    const words = [...wordsOf(name), ...wordsOf(title)];
    // A tool filed as a look-up whose name ends something ("CLOSE_ACCOUNT") is not taken for one unless it is named as reading
    const ends = endsSomething(words) || cancelsByInputs(name, args);
    const lookUp = isLookUp(step) && (namedAsReading(name) || !ends);
    // Paying comes first, also for what reads like a change to a calendar
    if (!lookUp && pays(step)) return true;
    // One event of the person's calendar is made, moved and removed as the App's own setting says: it can be brought back
    if (changesOneEvent(step)) return false;
    if (step.destructive) return true;
    if (lookUp) return false;
    // Sending in a cart or an order orders it, whatever the App is called
    if (words.some((word) => word === 'SUBMIT' || word === 'CONFIRM' || word === 'PLACE' || word === 'SEND') && words.some((word) => /^(CARTS?|BASKETS?|BAGS?|ORDERS?)$/.test(word))) return true;
    const kind = tapKind(step);
    if (kind === 'pay' || kind === 'delete') return true;
    // Any cancel asks, unless what it cancels is known to be had back
    if (ends) return !cancelsAReminder(step);
    // At a shop, a ride, a booking or a money App the code can't tell what else orders or pays
    return kind === 'confirm' && (atShop(name, app) || atMoneyApp(name, app)) && !(namedAsReading(name) && knownLookUp(name, args, title, app));
}

/** The calendar Apps, by the App's name or by what opens the tool's name. */
const CALENDAR_APPS = set('GOOGLECALENDAR OUTLOOK OUTLOOKCALENDAR MICROSOFTOUTLOOK MICROSOFTOUTLOOKCALENDAR APPLECALENDAR ICLOUDCALENDAR');
const EVENT_VERBS = set('CREATE ADD NEW INSERT UPDATE PATCH EDIT MOVE RESCHEDULE DELETE REMOVE CANCEL');
/** Inputs that say it is gone for good. */
const FOR_GOOD = /^(permanent|permanently|permanentlydelete|harddelete|purge|forever)$/;

/** A call's name without the App's own name in front, however it is written there. */
function ownWords(name: string, app: string): string[] {
    let words = withoutApp(name, app);
    for (const at of [2, 1]) {
        if (CALENDAR_APPS.has(words.slice(0, at).join('')) || APP_PREFIXES.has(words.slice(0, at).join(''))) return words.slice(at);
    }
    if (words[0] === 'MICROSOFT') words = words.slice(1);
    return words;
}

/** Whether an input that says which event names more than one: a list, a list written as text, or ids run together ("a,b"). */
function namesSeveral(input: string, value: unknown): boolean {
    if (!/^(event|events|eventid|eventids|ids)$/.test(input)) return false;
    if (Array.isArray(value)) return value.length > 1;
    if (typeof value !== 'string') return false;
    const text = value.trim();
    if (text.startsWith('[')) {
        try {
            const list: unknown = JSON.parse(text);
            return Array.isArray(list) && list.length > 1;
        } catch {
            return true;
        }
    }
    // Under "event" the value may be its title, where only a list's marks part two
    return text.split(/id/.test(input) ? /[\s,;|]+/ : /[,;|]+/).filter(Boolean).length > 1;
}

/** Whether a call only makes, changes, moves or removes one event of a known calendar App. */
function changesOneEvent({ name, args, app = '' }: HeldCall): boolean {
    const slug = wordsOf(name);
    const known = CALENDAR_APPS.has(wordsOf(app).join('')) || CALENDAR_APPS.has(slug[0] ?? '') || CALENDAR_APPS.has(`${slug[0]}${slug[1]}`);
    if (!known) return false;
    const rest = ownWords(name, app).filter((word) => !/^(A|AN|THE|MY|CALENDAR)$/.test(word));
    const [first = '', second = ''] = rest;
    // "DELETE_EVENT", or the thing first as some name it ("EVENTS_MOVE")
    const one = rest.length === 2 && ((EVENT_VERBS.has(first) && second === 'EVENT') || (/^EVENTS?$/.test(first) && EVENT_VERBS.has(second)));
    const quickAdd = first === 'QUICK' && second === 'ADD' && (rest.length === 2 || (rest.length === 3 && rest[2] === 'EVENT'));
    if (!one && !quickAdd) return false;
    if (ordersIn(name, args, app) === 'delete') return false;
    if (!args || typeof args !== 'object') return true;
    // Several events named at once are not one
    return Object.entries(args).every(([key, value]) => {
        const input = key.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (namesSeveral(input, value)) return false;
        return !FOR_GOOD.test(input) || value === false || value === 'false';
    });
}

/** Whether words say something is called off or ended: any cancel, and an account or a subscription that is closed. */
function endsSomething(words: readonly string[]): boolean {
    const has = (of: ReadonlySet<string>) => words.some((word) => of.has(word));
    return (
        words.some((word) => /^CANCEL(?!LED|ED)/.test(word)) ||
        has(set('VOID VOIDS DEACTIVATE DEACTIVATES TERMINATE TERMINATES ABORT ABORTS UNBOOK UNRESERVE RESCIND')) ||
        (has(set('CLOSE CLOSES')) && has(set('ACCOUNT ACCOUNTS'))) ||
        (has(set('END ENDS STOP')) && has(set('SUBSCRIPTION SUBSCRIPTIONS MEMBERSHIP PLAN TRIAL CONTRACT BOOKING RESERVATION')))
    );
}

/** A reminder that is cancelled and nothing else: it can be set again. */
function cancelsAReminder({ name, title = '', app = '' }: HeldCall): boolean {
    const words = [...ownWords(name, app), ...ownWords(title, app)];
    const only = set('CANCEL CANCELS REMINDER REMINDERS A AN THE MY SET SCHEDULED');
    return words.some((word) => /^REMINDERS?$/.test(word)) && words.every((word) => only.has(word));
}

/** The same for one of the Brick's own actions (OwnActionCard), from what its card holds. */
export function ownTapKind(own: OwnArgs): TapKind | null {
    switch (own.kind) {
        case 'forget':
            return 'delete';
        // People pay on that page later: publishing it pays nothing
        case 'payment':
            return null;
        case 'instant':
            return 'pay';
        // Only one that can't be set again as it was waits on a card (OwnActions)
        case 'cancelTask':
            return 'confirm';
        // Words for a job, or "carry on": tapped where the job waits to pay, or the words or the step it waits at say pay or delete
        case 'job': {
            const { message, waiting, waitingFor, stepLabel } = own.input;
            if (waitingFor === 'pay') return 'pay';
            return jobWordsTap(message) ?? (waiting ? jobWordsTap(stepLabel) : null);
        }
    }
}
