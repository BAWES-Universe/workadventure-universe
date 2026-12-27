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
        'BOOK BOOKS BOOKING BOOKINGS RESERVE RESERVING RENT HIRE BID CHARGE CHARGES CHARGING SPEND SPENDING SUBSCRIBE SUBSCRIPTION UPGRADE ' +
        'RENEW DONATE TIP TRANSFER DEPOSIT WIRE REFUND MONEY CARD CREDIT WALLET'
);
const JOB_PAYS_PHRASE = / (?:TOP UP|CHECK OUT) /;
const JOB_DELETES_PHRASE = / (?:GET RID|THROW(?: \S+)? (?:AWAY|OUT)|CLOSE(?: \S+)? ACCOUNT) /;
/** The same in Arabic, by stem: with what is joined in front ("and", "for the", "will") and behind ("it"). */
const ARABIC_PAYS = /^[وف]?[لب]?(?:ال|ل)?[سح]?(?:[ايتن]?(?:دفع|شتر|شرا|شري|حجز|طلب|سدد|تبرع|جدد)|تحويل|[ايتن]?حول(?:ي|ه|ها|وا|لي|له)?$|فلوس|مبلغ)/;
const ARABIC_DELETES = /^[وف]?[لب]?(?:ال|ل)?(?:[سح]?[ايتن]?(?:حذف|مسح|شيل|ازل|زيل|ازال|تخلص)|[سح]?(?:الغ|[ايتن]?لغ)(?:ي|ه|و|ا[ءئو]|$)|امح(?:ي|ه|ها)?$)/;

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
    if (tokens.some((word) => JOB_PAYS.has(word) || ARABIC_PAYS.test(word)) || JOB_PAYS_PHRASE.test(said)) return 'pay';
    // Calling something off can't be taken back either
    const deletes = (word: string) => DELETING.has(word) || /^(?:DELETING|DELETED|REMOVING|DISCARD|CANCEL|CANCELS|CANCELLING|CANCELING|UNSUBSCRIBE|DEACTIVATE|TERMINATE)$/.test(word) || ARABIC_DELETES.test(word);
    return tokens.some(deletes) || JOB_DELETES_PHRASE.test(said) ? 'delete' : null;
}

/**
 * The Brick's computer, asked about in a call. A spoken yes starts, retries and stops, as before. Tapped: a cancel of a job that
 * could have carried on (`loses`), and a job whose words say to pay or delete.
 */
export function computerTapKind(then: ComputerYes): TapKind | null {
    if (then.kind === 'control') return then.loses ? 'confirm' : null;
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
/** A change tells the guests of an event or a meeting. A change to anything else is not a send (knownPlain judges those). */
const CHANGE_VERBS = set('UPDATE PATCH EDIT MOVE RESCHEDULE');
const GATHERINGS = set('EVENT EVENTS MEETING MEETINGS');
/** What is sent, or made where others are told of it. Nothing that is money, or stands for it. */
const SENT_THINGS = set(
    'EMAIL EMAILS MAIL MESSAGE MESSAGES MSG DM SMS TEXT CHAT REPLY THREAD POST TWEET COMMENT COMMENTS INVITE INVITES INVITATION INVITATIONS ' +
        'NOTIFICATION ANNOUNCEMENT DRAFT REACTION FILE FILES DOCUMENT DOC PHOTO IMAGE VIDEO AUDIO ATTACHMENT LINK LOCATION CONTACT STICKER POLL ' +
        'REPORT REMINDER EVENT EVENTS MEETING MEETINGS PAGE NOTE SHEET FOLDER ISSUE PULL REQUEST DISCUSSION GIST REVIEW CHANNEL USERS USER MEMBER ' +
        'MEMBERS ASSIGNEES ATTENDEES PERMISSION'
);
/** Words that only say which one, or how. */
const FILLERS = set('A AN THE TO IN ON OF WITH FOR FROM ALL MY AS AND OR BY DIRECT LINKED PARTICIPANT EPHEMERAL TEMPLATE MEDIA SCHEDULED PREFERENCE ID V2');

/** Whether every word of the name is one of sending something: a word this doesn't know says it may be more than a send. */
function plainSend(name: string, app: string): boolean {
    let words = withoutApp(name, app);
    const first = words[0] ?? '';
    if (APP_PREFIXES.has(first)) words = words.slice(1).filter((word) => word !== first);
    if (!words.every((word) => SEND_VERBS.has(word) || MAKE_VERBS.has(word) || CHANGE_VERBS.has(word) || SENT_THINGS.has(word) || FILLERS.has(word))) return false;
    if (!words.some((word) => SENT_THINGS.has(word))) return false;
    if (words.some((word) => SEND_VERBS.has(word) || MAKE_VERBS.has(word))) return true;
    return words.some((word) => CHANGE_VERBS.has(word)) && words.some((word) => GATHERINGS.has(word));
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
    // Reading is harmless, whatever it reads about ("list payments")
    if (!call.notReviewed && call.heading === 'looksUp' && knownLookUp(name, args, title)) return null;
    // Asking someone else for money, and publishing a page others pay on, are sending
    const asking = asksForMoney(name, args, title, app) || publishesPayPage(name, app);
    if (!asking && (spendsMoney(name, args, title) || spendKind(name, title) !== null || namesMoney(args))) return 'pay';
    if (call.notReviewed || overwritesOrReachesOut(name, args)) return 'confirm';
    if (asking) return namesAnOperation(args) ? 'confirm' : null;
    if (knownPlain(name, args, title)) return null;
    if (words.some((word) => MONEY_APPS.has(word))) return 'confirm';
    return !namesAnOperation(args) && plainSend(name, app) ? null : 'confirm';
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
