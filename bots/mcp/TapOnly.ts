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
    knownLookUp,
    knownPlain,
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
const JOB_DELETES_PHRASE = / (?:GET RID|THROW(?: \S+)? (?:AWAY|OUT)|CLEAN(?:S|ED|ING)?(?: \S+){0,3} (?:OUT|UP)|(?:CLOSE|CLOSES|CLOSING|SHUT DOWN)(?: \S+){0,4} ACCOUNTS?) /;
const JOB_DELETES =
    /^(?:DELETING|DELETED|DELETION|DELETIONS|REMOVING|REMOVED|REMOVAL|ERASES|ERASING|ERASED|ERASURE|WIPES|WIPING|WIPED|CLEARS|CLEARING|CLEARED|PURGES|PURGING|TRASHING|EMPTYING|DESTROYS|DESTROYING|DROPPING|UNINSTALL|UNINSTALLS|UNINSTALLING|DISCARD|DISCARDING|CANCEL|CANCELS|CANCELLING|CANCELING|CANCELLATION|UNSUBSCRIBE|UNSUBSCRIBING|DEACTIVATE|DEACTIVATING|TERMINATE|TERMINATING)$/;
/** The same in Arabic, by stem: with what is joined in front ("and", "for the", "will") and behind ("it"). */
const ARABIC_PAYS = /^[وف]?[لب]?(?:ال|ل)?[سح]?(?:[ايتن]?(?:دفع|شتر|شرا|شري|حجز|طلب|سدد|تبرع|جدد)|تحويل|[ايتن]?حول(?:ي|ه|ها|وا|لي|له)?$|فلوس|مبلغ)/;
const ARABIC_DELETES = /^[وف]?[لب]?(?:ال|ل)?(?:تنظيف|[سح]?[ايتن]?(?:حذف|مسح|شيل|ازل|زيل|ازال|تخلص|نظف|نضف)|[سح]?(?:الغ|[ايتن]?لغ)(?:ي|ه|و|ا[ءئو]|$)|امح(?:ي|ه|ها)?$)/;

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
 * known here (`details`): the code can't tell what it would do.
 */
export function computerTapKind(then: ComputerYes): TapKind | null {
    if (then.kind === 'control') return then.loses ? 'confirm' : null;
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
/** Apps that hold or move money: there, only a look-up is harmless. */
const MONEY_APPS = set('STRIPE PAYPAL SQUARE RAZORPAY ADYEN BREX RAMP WISE COINBASE PLAID VENMO BINANCE QUICKBOOKS XERO');

const SEND_VERBS = set('SEND SENDS REPLY FORWARD POST PUBLISH SHARE SHARING INVITE COMMENT TWEET RETWEET REPOST REACT RSVP ANNOUNCE');
const MAKE_VERBS = set('CREATE ADD NEW CREATION SCHEDULE INSERT QUICK UPLOAD');
/** A change tells the guests of an event or a meeting, or those who read a chat message. A change to anything else is not a send (knownPlain judges those). */
const CHANGE_VERBS = set('UPDATE UPDATES PATCH EDIT EDITS MOVE RESCHEDULE');
const GATHERINGS = set('EVENT EVENTS MEETING MEETINGS');
/** What is sent, or made where others are told of it. Nothing that is money, or stands for it. */
const SENT_THINGS = set(
    'EMAIL EMAILS MAIL MESSAGE MESSAGES MSG DM SMS TEXT CHAT REPLY THREAD POST TWEET COMMENT COMMENTS INVITE INVITES INVITATION INVITATIONS ' +
        'NOTIFICATION ANNOUNCEMENT DRAFT REACTION FILE FILES DOCUMENT DOC PHOTO IMAGE VIDEO AUDIO ATTACHMENT LINK LOCATION CONTACT STICKER POLL ' +
        'REPORT REMINDER EVENT EVENTS MEETING MEETINGS PAGE NOTE SHEET FOLDER ISSUE PULL REQUEST DISCUSSION GIST REVIEW CHANNEL USERS USER MEMBER ' +
        'MEMBERS ASSIGNEES ATTENDEES PERMISSION CONTACTS BUTTONS'
);
/** Words that only say which one, or how. */
const FILLERS = set('A AN THE TO IN ON OF WITH FOR FROM ALL MY AS AND OR BY DIRECT LINKED PARTICIPANT EPHEMERAL TEMPLATE MEDIA SCHEDULED PREFERENCE ID V2 INTERACTIVE');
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
    const { words, apps } = withoutAppAnywhere(name, app);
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

/** Apps that keep records: a price or a total written in one is what is noted down, and no money moves. */
const RECORD_APPS = set('AIRTABLE NOTION GOOGLESHEETS EXCEL MONDAY CLICKUP CODA SMARTSHEET HUBSPOT SALESFORCE PIPEDRIVE ZOHO');
const RECORDS = set('RECORD RECORDS ROW ROWS PAGE PAGES DEAL DEALS LEAD LEADS CONTACT CONTACTS ENTRY ENTRIES');
const KEEPING = set('CREATE ADD APPEND INSERT UPDATE UPSERT EDIT PATCH');
/** The inputs that hold a record's own fields. */
const RECORD_DATA = set('fields properties values cells record records rows');

/** A record's inputs without the record's own fields, for the money checks: only for making or changing one in such an App. */
function besideItsFields(name: string, args: unknown, title: string, app: string): unknown {
    const words = [...wordsOf(name), ...wordsOf(title)];
    const keeps = RECORD_APPS.has(wordsOf(app).join('')) || RECORD_APPS.has(wordsOf(name)[0] ?? '');
    if (!keeps || !words.some((word) => KEEPING.has(word)) || !words.some((word) => RECORDS.has(word)) || spendKind(name, title) !== null) return args;
    if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
    return Object.fromEntries(Object.entries(args).filter(([key]) => !RECORD_DATA.has(key.toLowerCase())));
}

/** The only words the name of a call that publishes a payment page may hold: others pay on it later, nothing is paid now. */
const PAGE_WORDS = set('CREATE NEW MAKE PUBLISH SEND SHARE A AN THE PAYMENT LINK LINKS PAGE');

function publishesPayPage(name: string, app: string): boolean {
    let words = withoutApp(name, app);
    if (MONEY_APPS.has(words[0] ?? '')) words = words.slice(1);
    return words.every((word) => PAGE_WORDS.has(word)) && words.includes('PAYMENT') && words.some((word) => ['LINK', 'LINKS', 'PAGE'].includes(word));
}

function oneCall(call: HeldCall): TapKind | null {
    const { name, args, title = '', app = '' } = call;
    if (tooBigToRead(args)) return 'confirm';
    if (call.destructive) return 'delete';
    const words = [...wordsOf(name), ...wordsOf(title)];
    if (takesAway(name, args, title)) {
        return words.some((word) => word === 'CANCEL' || word === 'CANCELS') && !words.some((word) => DELETING.has(word)) ? 'confirm' : 'delete';
    }
    if (words.includes('FORGET')) return 'delete';
    // A record's own fields are what is noted down, not money that moves
    const spent = besideItsFields(name, args, title, app);
    // An order to buy given inside the inputs ("submit" at a shop), whatever the call is named
    const order = ordersIn(name, spent, app);
    if (order === 'pay') return 'pay';
    // Reading is harmless, whatever it reads about ("list payments")
    if (!call.notReviewed && call.heading === 'looksUp' && knownLookUp(name, args, title)) return null;
    // Asking someone else for money, and publishing a page others pay on, are sending
    const asking = asksForMoney(name, args, title, app) || publishesPayPage(name, app);
    if (!asking && (spendsMoney(name, spent, title) || spendKind(name, title) !== null || namesMoney(spent))) return 'pay';
    if (call.notReviewed || order || overwritesOrReachesOut(name, args)) return 'confirm';
    if (asking) return namesAnOperation(args) ? 'confirm' : null;
    if (knownPlain(name, spent, title)) return null;
    if (words.some((word) => MONEY_APPS.has(word))) return 'confirm';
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
 * A step nobody is watching (a goal's, watch's or briefing's run) that would pay, delete, or use a tool its server flags as
 * destructive: it asks on a card, whatever the setting says. A look-up that is known to be one is left alone.
 */
export function unwatchedTap(step: HeldCall): boolean {
    // A ready-made App's action is named inside its batch call, not by the call
    const calls = batchCalls(step.args);
    const names = calls?.map((one) => one.slug) ?? [step.name];
    // A calendar's events are moved and removed as the App's own setting says
    if (names.every((name) => isCalendarEvent(name, step.app))) return false;
    if (step.destructive) return true;
    if (step.heading === 'looksUp' && knownLookUp(step.name, step.args, step.title)) return false;
    const kind = tapKind(step);
    if (kind === 'pay' || kind === 'delete') return true;
    return step.heading !== 'looksUp' && names.some((name) => cancelsForGood(name, step.app));
}

/** An event in a calendar: it can be brought back. A whole calendar is not one. */
function isCalendarEvent(name: string, app = ''): boolean {
    const words = wordsOf(name);
    return /calendar/i.test(`${app} ${name}`) && words.some((word) => word === 'EVENT' || word === 'EVENTS');
}

/** What a cancel ends that costs money or can't be had back. */
const BOUGHT_OR_BOOKED = set(
    'ORDER ORDERS BOOKING BOOKINGS RESERVATION RESERVATIONS APPOINTMENT APPOINTMENTS SUBSCRIPTION SUBSCRIPTIONS MEMBERSHIP PLAN PAYMENT ' +
        'PAYMENTS PAYOUT TRANSFER INVOICE FLIGHT HOTEL RIDE TRIP SHIPMENT FULFILLMENT'
);
/** Apps where what is cancelled is a meeting someone booked. */
const BOOKING_APPS = set('CALENDLY CAL CALCOM');

/** A cancel of an order, a booking, a subscription or the like, though no word of it says delete. */
function cancelsForGood(name: string, app = ''): boolean {
    const words = wordsOf(name);
    if (!words.some((word) => word === 'CANCEL' || word === 'CANCELS')) return false;
    const where = wordsOf(app).join('');
    return words.some((word) => BOUGHT_OR_BOOKED.has(word)) || MONEY_APPS.has(where) || MONEY_APPS.has(words[0] ?? '') || BOOKING_APPS.has(where) || BOOKING_APPS.has(words[0] ?? '');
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
