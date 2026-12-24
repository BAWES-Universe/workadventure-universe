/**
 * What a spoken request is always said back for and needs a yes to, whatever the settings say (the voice rule of 24 Dec 2026):
 * it sends something to someone, posts or publishes, spends money, or deletes. A provider may file such a call under "Makes new
 * things" or "Changes things", so it is read from the call's name, its title and its inputs. When in doubt it asks: a false match
 * only means a question. A tool filed under "Looks things up" is read by its name alone (`lookUpActs`). It says nothing about
 * typed requests, which never come here to be held.
 */
import { isBatchTool, nameRule } from './AppActions';
import { batchCalls } from './AppBatch';

/** The words of a name (GMAIL_SEND_EMAIL, place_order, createOrder), in capitals. */
const wordsOf = (text: string): string[] =>
    text
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toUpperCase()
        .split(/[^A-Z0-9]+/)
        .filter(Boolean);

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '));
const has = (words: readonly string[], of: ReadonlySet<string>) => words.some((word) => of.has(word));

/* ------------------------------------ inputs ------------------------------------ */

const saysNothing = (value: unknown): boolean =>
    value === undefined || value === null || value === '' || value === '[]' || value === '{}' || (Array.isArray(value) && value.length === 0);

const saysNo = (value: unknown): boolean => value === false || value === 0 || (typeof value === 'string' && ['', 'false', 'none', 'no', '0', 'off', 'never'].includes(value.trim().toLowerCase()));

type Input = [key: string, value: unknown, written: string];

/**
 * Every input of a call, nested ones and those written as JSON text included: its name (lower case, letters and digits only), its
 * value, and the name as written.
 */
function inputsOf(value: unknown, key = '', depth = 0, found: Input[] = [], written = key): Input[] {
    if (key) found.push([key, value, written]);
    if (depth > 8) return found;
    if (typeof value === 'string' && /^\s*[[{]/.test(value)) {
        try {
            const parsed = JSON.parse(value) as unknown;
            // A list written as text goes by the same name as a list
            return inputsOf(parsed, Array.isArray(parsed) ? key : '', depth + 1, found, written);
        } catch {
            return found;
        }
    }
    if (Array.isArray(value)) {
        // The items of a list go by the list's name
        for (const item of value) inputsOf(item, typeof item === 'string' ? key : '', depth + 1, found, written);
    } else if (value && typeof value === 'object') {
        for (const [name, inner] of Object.entries(value)) inputsOf(inner, name.toLowerCase().replace(/[^a-z0-9]/g, ''), depth + 1, found, name);
    }
    return found;
}

/** A name run together that names an id ("taskid"), where the words can't be told apart. */
const RUN_TOGETHER_ID =
    /^(account|user|chat|channel|message|msg|event|file|task|order|page|document|doc|customer|recipient|payment|transfer|target|source|list|board|card|project|thread|item|contact|company|deal|ticket|issue|record|post|video|team|org|workspace|folder|sheet|spreadsheet|calendar|invoice|subscription|product|price|charge|refund|payout|destination|profile|member|group|guild|server|repo|object|entity|booking)ids?$/;
/** Values of an id input that are words a person knows: their own, the main one, an address. */
const PLAIN_ID_VALUE = /^(me|primary|@?default|self|[^\s@]+@[^\s@]+\.[^\s@]+)$/i;
const isAnId = (value: unknown, label: boolean): boolean => {
    if (typeof value === 'number') return true;
    if (Array.isArray(value)) return value.some((item) => isAnId(item, label));
    // Gmail's own labels are names ("STARRED")
    return typeof value === 'string' && !!value.trim() && !PLAIN_ID_VALUE.test(value.trim()) && !(label && /^[A-Z_]+$/.test(value.trim()));
};

/** Values that are ids by their look, under any name: a Slack channel or message, a UUID, a long hex or a prefixed code. */
const ID_SHAPE =
    /^(?:[CDGUWTB](?=[A-Z0-9]*\d)[A-Z0-9]{8,}|\d{10}\.\d{3,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{10,}|[a-z]{2,8}_(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{5,})$/;
/** Inputs that hold the person's words, never a reference to something. */
const WORDS_INPUTS = /^([a-z]*(title|name|subject|summary|description|body|content|text|comment|note|notes|prompt|query)|message|details|q|value|values|instructions|reason)$/;

/**
 * Whether an input carries an id, judged by its name as written or by the look of its value: nobody can check one by ear, so it
 * is never read out.
 */
export function holdsAnId(args: unknown): boolean {
    return inputsOf(args).some(([key, value, written]) => {
        const words = wordsOf(written);
        const named = ['ID', 'IDS', 'UUID', 'GUID'].includes(words[words.length - 1] ?? '') || RUN_TOGETHER_ID.test(key);
        if (named) return isAnId(value, key.includes('label'));
        return !WORDS_INPUTS.test(key) && [value].flat().some((one) => typeof one === 'string' && ID_SHAPE.test(one.trim()));
    });
}

/* ------------------------------------ sending ------------------------------------ */

/** Words that say something goes to people or out in public. */
const SENDING = set(
    'POST POSTS TWEET TWEETS RETWEET REPOST COMMENT COMMENTS REACTION REACTIONS REACT REVIEW REVIEWS RELEASE RELEASES DEPLOY DEPLOYMENT ' +
        'ANNOUNCE ANNOUNCEMENT ANNOUNCEMENTS RSVP RESPOND MENTION DISPATCH SUBMIT SMS DM DMS CALL CALLS DIAL INVITATION INVITATIONS INVITEE ' +
        'INVITEES SHARING PERMISSION PERMISSIONS ACL COLLABORATOR COLLABORATORS MEMBER MEMBERS REGISTRANT REGISTRANTS'
);
/** The same inside one run-together word (sendmessage, createcomment). */
const SENDING_INSIDE = /SEND|PUBLISH|INVIT|COMMENT|REPLY|TWEET|BROADCAST|NOTIFY|SHARE(?!POINT)|(CREATE|NEW|ADD|SCHEDULE)POST/;
/** A message or chat, unless the action only tidies what the person already has. */
const MESSAGING = set('MESSAGE MESSAGES MSG CHAT NOTIFICATION NOTIFICATIONS');
const TIDYING = set('MARK ARCHIVE UNARCHIVE LABEL LABELS MOVE STAR UNSTAR SNOOZE MODIFY');
/** Apps where whatever is written is seen in public. */
const SOCIAL_APPS = set('TWITTER X LINKEDIN FACEBOOK INSTAGRAM REDDIT TIKTOK YOUTUBE THREADS MASTODON BLUESKY PINTEREST BUFFER HOOTSUITE AYRSHARE');

/** Inputs that name who it goes to. */
const GUEST_INPUTS = set('attendees attendeeemails attendeesinfo guests guestemails invitees inviteeemails participants');
const RECIPIENT_INPUTS = set(
    'to torecipients recipient recipients recipientemail recipientemails extrarecipients cc ccemails bcc bccemails toemail toemails tonumber ' +
        'assignee assignees assigneeid assigneeids reviewers teamreviewers mentions sharewith sharedwith channel channelid chatid'
);
/** Inputs that say people are told. */
const NOTIFY_INPUTS = set(
    'sendupdates sendnotification sendnotifications sendnotificationemail sendinvites sendinvitation sendinvitations sendemail notify notifyusers ' +
        'notifysubscribers notifyguests notifyattendees emailnotification'
);
const AUDIENCE_INPUTS = set('visibility privacy privacystatus access accesslevel audience type status state');
const PUBLIC_FLAGS = set('public ispublic publish published ispublished');
const PRIVATE_FLAGS = set('private isprivate');
/** Inputs of a general tool that say what it does. */
const VERB_INPUTS = set('action operation command method');

const EVENT = set('EVENT EVENTS MEETING MEETINGS');
const EVENT_CHANGE = set('UPDATE PATCH EDIT MOVE RESCHEDULE CANCEL DELETE REMOVE');
const EVENT_MAKE = set('CREATE INSERT ADD QUICK');

/** An @name in the text tells that person. */
const AT_SOMEONE = /(^|[\s(<])@[\p{L}\p{N}_]|<![a-z]+>/u;
/** Apps that tell nobody for an @name: there it is a place or a note of their own ("buy milk @home"). */
const QUIET_APPS = set('TODOIST GOOGLETASKS GOOGLECALENDAR HOMEASSISTANT GOOGLEKEEP APPLENOTES EVERNOTE TICKTICK');
/** Inputs that name people who then hear of it, however the App spells them. A yes-or-no flag is not one. */
const PEOPLE_INPUTS = /^(assignee[a-z]*|followers?[a-z]*|watchers?[a-z]*|subscribers?[a-z]*|[a-z]*invitees?[a-z]*|attendees?[a-z]*|guests|guestemails|members?(ids?|emails?)?|collaborators?(ids?|emails?)?|participants?[a-z]*)$/;
/** Inputs that write to others: a comment, a reply, a forward, an automatic answer, an address that is called. */
const WRITES_INPUTS = /^(comments?|reply|replytext|replymessage|replybody|forward[a-z]*|enableautoreply)$|webhook|callbackurl/;
/** Things moved along: "to" is then the place they go, not a person. */
const MOVED_THINGS = set('CARD CARDS TASK TASKS ISSUE ISSUES TICKET TICKETS FILE FILES PAGE PAGES ITEM ITEMS');

function sendsSomething(name: string, title: string, args: unknown): boolean {
    const slug = wordsOf(name);
    const words = [...slug, ...wordsOf(title)];
    const inputs = inputsOf(args);
    const guests = inputs.some(([key, value]) => GUEST_INPUTS.has(key) && !saysNothing(value));
    const event = has(words, EVENT);
    // A change to an event that is already there: it may have guests, so it is asked unless the call says nobody is told
    if (event && has(words, EVENT_CHANGE)) {
        const quiet = inputs.some(([key, value]) => NOTIFY_INPUTS.has(key) && !saysNothing(value) && saysNo(value));
        if (guests || !quiet) return true;
    }
    // A draft goes to nobody until it is sent
    if (has(words, set('DRAFT DRAFTS')) && !words.some((word) => /SEND|PUBLISH/.test(word))) return false;
    if (has(words, SENDING) || words.some((word) => SENDING_INSIDE.test(word))) return true;
    if (has(words, MESSAGING) && !has(words, TIDYING)) return true;
    if (SOCIAL_APPS.has(slug[0] ?? '')) return true;
    // On GitHub these are posted for others to read; a new or forked repository is public unless said otherwise
    if (slug[0] === 'GITHUB' && has(words, set('ISSUE PULL DISCUSSION GIST')) && has(words, set('CREATE OPEN UPDATE EDIT')) && !has(words, set('LABEL LABELS'))) return true;
    if (has(words, set('REPO REPOSITORY')) && has(words, set('CREATE FORK')) && !inputs.some(([key, value]) => PRIVATE_FLAGS.has(key) && (value === true || value === 'true'))) return true;
    // Quick add reads guests out of its one line of text
    if (words.includes('QUICK') && words.includes('ADD') && (event || /CALENDAR/.test(name.toUpperCase())) && inputs.some(([, value]) => typeof value === 'string' && /\S@\S/.test(value))) return true;
    // An event made with no guests tells nobody, whatever it says about updates
    const tellsNobody = event && !guests && has(words, EVENT_MAKE);
    const quiet = QUIET_APPS.has(slug[0] ?? '');
    const moves = words.includes('MOVE') && has(words, MOVED_THINGS) && !has(words, SPENDS) && !has(words, MESSAGING);
    return inputs.some(([key, value]) => {
        if (!quiet && typeof value === 'string' && AT_SOMEONE.test(value)) return true;
        // A draft taken off "draft" goes out
        if ((key === 'isdraft' || key === 'draft') && (value === false || value === 'false')) return true;
        if (saysNothing(value)) return false;
        if (moves && key === 'to' && typeof value === 'string' && !/@|\d{5}/.test(value)) return false;
        if (GUEST_INPUTS.has(key) || RECIPIENT_INPUTS.has(key)) return true;
        if (PEOPLE_INPUTS.test(key) && typeof value !== 'boolean') return !saysNo(value);
        if (WRITES_INPUTS.test(key)) return !saysNo(value);
        if (NOTIFY_INPUTS.has(key) || (key.includes('notify') && !/^(dont|donot|disable|suppress|skip|nonotif)/.test(key))) return !saysNo(value) && !tellsNobody;
        if (PUBLIC_FLAGS.has(key)) return !saysNo(value);
        if (PRIVATE_FLAGS.has(key)) return value === false || value === 'false';
        if (typeof value !== 'string') return false;
        if (AUDIENCE_INPUTS.has(key)) return /^(public|publish|published|anyone|everyone|world|unlisted|connections|send|sent)/i.test(value.trim());
        if (VERB_INPUTS.has(key)) return /^(post|put|patch|delete)$/i.test(value.trim()) || wordsOf(value).some((word) => SENDING.has(word) || SENDING_INSIDE.test(word));
        return false;
    });
}

/* ------------------------------------ spending ------------------------------------ */

/** Words that say it buys, moves money, or starts something that is billed. The spoken question reads the same list (SpokenAsk.ts). */
export const SPENDS = set(
    'PAY PAYS PAYMENT PAYMENTS PAYOUT PAYOUTS PURCHASE PURCHASES BUY BUYS CHARGE CHARGES CHECKOUT CHECKOUTS ORDER ORDERS ' +
        'INVOICE INVOICES REFUND REFUNDS TRANSFER TRANSFERS TRANSACT TRANSACTS TRANSACTION TRANSACTIONS TRADE TRADES SWAP SWAPS ' +
        'WITHDRAW WITHDRAWS WITHDRAWAL WITHDRAWALS CAMPAIGN CAMPAIGNS SUBSCRIBE SUBSCRIPTION SUBSCRIPTIONS BOOK BOOKING BOOKINGS ' +
        'DONATE DONATION TOPUP BID ' +
        // Ads, plans, reservations, shipping labels and paid look-ups: they cost money without saying so
        'AD ADS ADSET ADGROUP GOOGLEADS METAADS BUDGET BOOST PROMOTE SPONSOR RENEW UPGRADE RESERVE RESERVATION RENT HIRE RIDE DEPOSIT ' +
        'PLEDGE TIP REDEEM SETTLE BILL SHIPMENT SHIPPING ENRICH BET BETS WAGER STAKE FUND DELIVERY DELIVERIES'
);
const SPENDS_INSIDE = /PAYMENT|PAYOUT|PURCHASE|CHECKOUT|CHARGE|REFUND|INVOICE|SUBSCRIPTION|(CREATE|NEW|PLACE|SUBMIT)ORDER/;
const MONEY_INPUTS = set('amount unitamount amountmicros price priceid unitprice totalprice currency budget budgetmicros dailybudget lifetimebudget bid bidamount fee');

/** Made by a paid service: a video, a song, a picture. */
function makesPaidMedia(words: readonly string[]): boolean {
    if (has(words, set('GENERATE RENDER')) && has(words, set('VIDEO VIDEOS AVATAR SONG SONGS MUSIC IMAGE IMAGES AUDIO VOICE SPEECH POSTER POSTERS'))) return true;
    return has(words, set('CREATE MAKE')) && has(words, set('VIDEO VIDEOS AVATAR SONG SONGS MUSIC'));
}

/* ------------------------------------ deleting ------------------------------------ */

/** Words that say something is taken away, undone or ended. */
const DELETES = set(
    'DELETE DELETES DEL REMOVE REMOVES RM RMDIR TRASH CLEAR CLEARS PURGE PURGES WIPE WIPES ERASE ERASES DESTROY DESTROYS DROP DROPS ' +
        'EMPTY TRUNCATE RESET RESETS TERMINATE TERMINATES REVOKE REVOKES UNSUBSCRIBE CANCEL CANCELS'
);
/** The same inside one run-together word (deletecard, purgequeue). The exceptions are other words: swipe, preset, dropbox, Clearbit. */
const DELETES_INSIDE =
    /DELETE|REMOVE|PURGE|DESTROY|TRASH|TRUNCATE|TERMINATE|REVOKE|UNSUBSCRIBE|ERASE|CANCEL|(?<!S)WIPE|CLEAR(?!BIT|ANCE|ANCING|LY|VIEW|SCOPE|WATER|WAY|IF|INGHOUSE)|^DROP(?!BOX|DOWN|LET|SHIP|SHOT|OFF|IN|CONTACT)|(?<!P)RESET|EMPTY(TRASH|FOLDER|BIN|BUCKET|CART|ALL)/;
/** Inputs that, when set, delete. */
const DELETE_FLAGS = set('trashed deleted istrashed isdeleted trash delete remove purge erase destroy wipe clear clearall permanent permanentlydelete harddelete movetotrash intrash isintrash totrash movetobin');
const TRASH_PLACE = /^(\[gmail\]\/)?(trash|spam|junk( ?e-?mail)?|deleted ?items?|bin)$/i;
const DELETED_STATE = /^(deleted|trash|trashed|cancell?ed|removed)$/i;
/** Inputs that carry a statement for a database. */
const STATEMENT_INPUTS = set('sql query statement command script code');
const STATEMENT_DELETES = /\bdelete\s+from\b|\bdrop\s+(table|database|schema|view|index|column|constraint|trigger|function|procedure|type|role|user)\b|\btruncate\b/i;

/** Whether these words of a name or an operation say something is taken away. */
function deletesByWords(words: readonly string[]): boolean {
    const makes = has(words, set('CREATE NEW ADD INSERT MAKE'));
    return words.some((word, at) => {
        // "Create an empty sheet" and "create a drop down" take nothing away
        if (makes && word === 'EMPTY') return false;
        if (word === 'DROP' && ['DOWN', 'OFF', 'SHIP'].includes(words[at + 1] ?? '')) return false;
        return DELETES.has(word) || DELETES_INSIDE.test(word);
    });
}

/** Whether the inputs say so: a trashed flag, the Trash label, a deleted state, a DELETE or DROP statement, or a delete, spend or send operation. */
function inputsDeleteOrAct(name: string, args: unknown): boolean {
    const sql = /SQL/i.test(name);
    return inputsOf(args).some(([key, value]) => {
        if (DELETE_FLAGS.has(key) && !saysNothing(value) && !saysNo(value)) return true;
        // Notion's "archive" is its bin
        if (key === 'archived' && /^notion/i.test(name) && !saysNo(value) && !saysNothing(value)) return true;
        if (typeof value !== 'string') return false;
        if (sql && /\b(delete|drop|truncate)\b/i.test(value)) return true;
        if (STATEMENT_INPUTS.has(key) && STATEMENT_DELETES.test(value)) return true;
        if ((key === 'status' || key === 'state') && DELETED_STATE.test(value.trim())) return true;
        if (/label|folder|mailbox|destination|parent/.test(key) && !key.startsWith('remove') && TRASH_PLACE.test(value.trim())) return true;
        if (!VERB_INPUTS.has(key)) return false;
        const words = wordsOf(value);
        // "list_orders" reads; what it names is not what it does
        return !READS.has(words[0] ?? '') && (deletesByWords(words) || has(words, SPENDS) || words.some((word) => SPENDS_INSIDE.test(word)) || nameRule(value) !== null);
    });
}

/* ------------------------------------ look-ups ------------------------------------ */

/** Words that say a call only reads. */
const READS = set(
    'GET GETS LIST LISTS SEARCH SEARCHES FIND FINDS FETCH FETCHES READ READS LOOKUP LOOK QUERY CHECK CHECKS SHOW VIEW VIEWS COUNT DESCRIBE ' +
        'RETRIEVE BROWSE SCAN SUMMARIZE SUMMARISE ANALYZE ANALYSE VALIDATE VERIFY PREVIEW ESTIMATE COMPARE DOWNLOAD'
);
const READS_AT_THE_START = /^(GET|LIST(?!EN|ING)|SEARCH|FIND|FETCH|READ|LOOKUP|QUERY|CHECK(?!OUT|IN)|RETRIEVE|COUNT|DESCRIBE|VIEW|SHOW)/;
/** A trailing word that makes a name about something that exists ("ORDER_STATUS"). */
const ABOUT = set('HISTORY STATUS DETAIL DETAILS INFO INFORMATION SUMMARY');
/** Things that are listed: as the last word of a look-up they name what is read ("LINEAR_COMMENTS"), not what is done. */
const LISTED = set(
    'COMMENTS INVITES INVITATIONS REPLIES POSTS TWEETS REVIEWS MEMBERS REACTIONS MESSAGES NOTIFICATIONS PERMISSIONS PAYMENTS CHARGES ' +
        'INVOICES ORDERS PAYOUTS PURCHASES SUBSCRIPTIONS BOOKINGS REFUNDS TRANSFERS TRANSACTIONS CALLS FOLLOWERS WATCHERS WEBHOOKS WORKFLOWS ALERTS ROLES INSTANCES DELIVERIES'
);
/** What it does, as a verb: these win over a word further on that says reading ("PAY_AND_GET_RECEIPT"). */
const ACT_VERBS = set('SEND DELETE REMOVE PAY BUY PURCHASE CHARGE BOOK PLACE SUBMIT REFUND TRANSFER WITHDRAW DONATE SUBSCRIBE PUBLISH POST CANCEL SHARE INVITE REPLY FORWARD ENRICH PURGE WIPE ERASE DESTROY DROP TRUNCATE TERMINATE REVOKE');

/** Whether words with no read verb among them say the call sends, spends or deletes. */
const actsByWords = (words: readonly string[]): boolean => {
    const acting = words.filter((word, at) => !(at === words.length - 1 && LISTED.has(word)));
    return (
        has(acting, ACT_VERBS) ||
        has(acting, SPENDS) ||
        has(acting, SENDING) ||
        acting.some((word) => SENDING_INSIDE.test(word) || SPENDS_INSIDE.test(word)) ||
        deletesByWords(acting) ||
        makesPaidMedia(acting)
    );
};

function namesAnAct(text: string): boolean {
    const words = wordsOf(text);
    if (!words.length) return false;
    const read = words.findIndex((word) => READS.has(word) || READS_AT_THE_START.test(word));
    if (read >= 0) {
        // Acting before the reading, or "and" then an act ("FIND_AND_DELETE")
        return has(words.slice(0, read), ACT_VERBS) || words.some((word, at) => ['AND', 'THEN', 'OR'].includes(word) && ACT_VERBS.has(words[at + 1] ?? ''));
    }
    if (ABOUT.has(words[words.length - 1]) && !ACT_VERBS.has(words[0])) return false;
    return actsByWords(words);
}

/**
 * Whether a tool filed under "Looks things up" is named as one that sends, spends or deletes (`place_order`, `send_sms`): said out
 * loud, it is then asked about like any other. A batch is when any of its actions is.
 */
export function lookUpActs(name: string, args?: unknown, title = ''): boolean {
    if (batchCalls(args)?.some((call) => lookUpActs(call.slug, call.args))) return true;
    return !isBatchTool(name) && (namesAnAct(name) || namesAnAct(title));
}

/** The words alone say it spends: the one list for asking (here) and for what the question must then say (SpokenAsk.ts). */
const spendsByWords = (words: readonly string[]): boolean =>
    has(words, SPENDS) || words.some((word) => SPENDS_INSIDE.test(word)) || makesPaidMedia(words) || (words.includes('DOMAIN') && words.includes('REGISTER'));

/** Whether a call's name, title or inputs say it spends money. */
export function spendsMoney(name: string, args?: unknown, title = ''): boolean {
    if (spendsByWords([...wordsOf(name), ...wordsOf(title)])) return true;
    return inputsOf(args).some(([key, value]) => MONEY_INPUTS.has(key) && !saysNothing(value));
}

/** Spends that move an amount of money: the question must name that amount. Other spends may have a price nobody knows yet. */
const MOVES_MONEY = set(
    'PAY PAYS PAYMENT PAYMENTS PAYOUT PAYOUTS PURCHASE PURCHASES BUY BUYS ORDER ORDERS CHECKOUT CHECKOUTS CHARGE CHARGES INVOICE INVOICES ' +
        'REFUND REFUNDS TRANSFER TRANSFERS TRANSACT TRANSACTS TRANSACTION TRANSACTIONS TRADE TRADES SWAP SWAPS WITHDRAW WITHDRAWS WITHDRAWAL ' +
        'WITHDRAWALS DONATE DONATION TOPUP BID TIP DEPOSIT PLEDGE SETTLE BILL BOOK BOOKING BOOKINGS SUBSCRIBE SUBSCRIPTION SUBSCRIPTIONS REDEEM MONEY FUNDS BET BETS WAGER STAKE FUND'
);
/** Ending or removing something spends nothing ("cancel the subscription"), and neither does reading about it. */
const UNDOES = set('CANCEL CANCELS DELETE DELETES REMOVE REMOVES TRASH VOID UNSUBSCRIBE ARCHIVE');

/** What a call spends, by its name and title: `money` moves an amount, `other` is billed some other way, null spends nothing. */
export function spendKind(name: string, title = ''): 'money' | 'other' | null {
    const words = [...wordsOf(name), ...wordsOf(title)];
    if (has(words, UNDOES) || (has(words, READS) && !has(words, ACT_VERBS))) return null;
    if (has(words, MOVES_MONEY) || words.some((word) => SPENDS_INSIDE.test(word))) return 'money';
    return spendsByWords(words) ? 'other' : null;
}

/** Buying at a shop, where the App it goes through says who is paid. */
const PURCHASING = set('ORDER ORDERS PURCHASE PURCHASES BUY BUYS CHECKOUT CHECKOUTS BOOK BOOKING BOOKINGS SUBSCRIBE SUBSCRIPTION SUBSCRIPTIONS');
/** Money that goes to someone, who must then be named. */
const TO_SOMEONE = set('PAY PAYS PAYOUT PAYOUTS TRANSFER TRANSFERS REFUND REFUNDS DONATE DONATION WITHDRAW WITHDRAWS WITHDRAWAL WITHDRAWALS TIP DEPOSIT PLEDGE SETTLE BILL SEND TOPUP INVOICE INVOICES CHARGE CHARGES MONEY FUND FUNDS');

export function buysAtAShop(name: string, title = ''): boolean {
    const words = [...wordsOf(name), ...wordsOf(title)];
    return has(words, PURCHASING) && !has(words, TO_SOMEONE);
}

/** Inputs that hold what is paid. A total wins over what one item costs. */
const TOTAL_INPUTS = set('total totalamount totalprice totalcost grandtotal amounttotal');
const PRICE_INPUTS = set('amount price cost priceamount amountmicros unitprice unitamount');
const CURRENCY_INPUTS = set('currency currencycode currencyiso');
const CODE = /^[A-Z]{3}$/;

/** One amount with its currency as text, or null. */
function moneyText(amount: string, currency: string | undefined): string | null {
    const text = amount.trim();
    const own = /^(?:([A-Z]{3}|[$€£])\s?)?(\d+(?:[.,]\d+)*)(?:\s?([A-Z]{3}|[$€£]))?$/.exec(text);
    if (!own || !(Number(own[2].replace(/,/g, '')) > 0)) return null;
    const written = own[1] ?? own[3];
    // Two currencies that don't agree are no price
    if (written && currency && written !== currency) return null;
    const unit = written ?? currency;
    return unit ? `${own[2]} ${unit}` : null;
}

/** Counts that multiply a price: nights, people, items. More than one, or one that isn't a number, and the price isn't the whole. */
const COUNTS = /^(items|nights?|rooms|passengers|seats|guests|adults|tickets|travell?ers|people|pax|units|copies)$|quantity$|qty$|^(number|num)of|(?<!dis|ac)count$/;
/** Charged on top, and only said by the one who sells. */
const ON_TOP = /(?<!cof|tof)fees?($|amount|total|price|cost)|surcharge|tax(es)?($|amount|total)|^vat|(shipping|delivery|service)(cost|price|amount|fee|charge)/;
/** Any input that holds an amount of money. */
const AN_AMOUNT = /amount|price|cost|total/;
/** Providers that count money in small units (cents, paise, fils), under their own name or the App's. */
const SMALL_UNITS = /stripe|razorpay|adyen|square|paystack|chargebee|paddle|lemon ?_?squeezy|mollie_?minor/i;

/** The number in an amount as written, or null. */
const numberIn = (value: unknown): number | null => {
    if (typeof value === 'number') return value;
    const found = typeof value === 'string' ? /\d+(?:,\d{3})*(?:\.\d+)?/.exec(value) : null;
    return found ? Number(found[0].replace(/,/g, '')) : null;
};

/** Whether something beside the price changes what is paid: a count, a fee, or another amount that disagrees. */
function moreThanOnePrice(inputs: readonly Input[]): boolean {
    const amounts = new Set<number>();
    for (const [key, value, written] of inputs) {
        // A price's id is no amount ("amount_paid" is one)
        if (saysNothing(value) || /^IDS?$/.test(wordsOf(written).pop() ?? '') || /(price|amount|total|cost|fee)ids?$/.test(key)) continue;
        if (/^(children|infants)$/.test(key) && !saysNo(value) && Number(value) !== 0) return true;
        if (COUNTS.test(key)) {
            if (Array.isArray(value) ? value.length > 1 : typeof value !== 'object' && !(Number(value) <= 1)) return true;
            continue;
        }
        if (typeof value === 'object') {
            if (ON_TOP.test(key)) return true;
            continue;
        }
        if (ON_TOP.test(key)) {
            if (numberIn(value) !== 0 && !saysNo(value)) return true;
            continue;
        }
        if (!AN_AMOUNT.test(key)) continue;
        const amount = numberIn(value);
        if (amount !== null) amounts.add(amount);
    }
    return amounts.size > 1;
}

/**
 * The price a call pays, read from the call's own inputs: one amount with its currency ("4.5 KWD"). Null when there is none, when
 * there are several or they disagree, when a count or a fee may change it, or when it may be in small units. `app`: the App it
 * goes through.
 */
export function priceOf(name: string, args: unknown, app = ''): string | null {
    const inputs = inputsOf(args);
    const currencies = new Set(
        inputs
            .filter(([key, value]) => CURRENCY_INPUTS.has(key) && typeof value === 'string' && CODE.test(value.trim().toUpperCase()))
            .map(([, value]) => (value as string).trim().toUpperCase())
    );
    if (currencies.size > 1 || moreThanOnePrice(inputs)) return null;
    const [currency] = currencies;
    const totals = inputs.filter(([key, value]) => TOTAL_INPUTS.has(key) && !saysNothing(value));
    const found = totals.length ? totals : inputs.filter(([key, value]) => PRICE_INPUTS.has(key) && !saysNothing(value));
    if (!found.length || (!totals.length && found.length !== 1) || totals.length > 1) return null;
    const [key, value] = found[0];
    // Small units and "unit amount", and nothing says how many of them make one
    if (SMALL_UNITS.test(name) || SMALL_UNITS.test(app) || key === 'unitamount' || inputs.some(([other]) => /cents|minorunits?|amountmoney/.test(other))) return null;
    if (key === 'amountmicros') return Number(value) > 0 ? moneyText(String(Number(value) / 1_000_000), currency) : null;
    if (typeof value === 'number') return moneyText(String(value), currency);
    return typeof value === 'string' ? moneyText(value, currency) : null;
}

/* ------------------------------------ the check ------------------------------------ */

/** Whether this call is said back and needs a yes when asked for aloud. A batch is when any of its actions is. */
export function alwaysSaidBack(name: string, args?: unknown, title = ''): boolean {
    // "Call service" is how a light is switched there: it calls nobody
    if (lightSwitch(name, args)) return false;
    const calls = batchCalls(args);
    if (calls?.some((call) => alwaysSaidBack(call.slug, call.args))) return true;
    // The batch tool is only what is in it; one whose actions can't be read could hold anything
    if (isBatchTool(name)) return !calls && args !== undefined;
    return (
        nameRule(name) !== null ||
        nameRule(title) !== null ||
        spendsMoney(name, args, title) ||
        sendsSomething(name, title, args) ||
        deletesByWords(wordsOf(name)) ||
        deletesByWords(wordsOf(title)) ||
        (/^notion/i.test(name) && wordsOf(name).includes('ARCHIVE')) ||
        inputsDeleteOrAct(name, args)
    );
}

/* ------------------------------------ what is known to be plain ------------------------------------ */

/*
 * The guard the other way round: word lists of what sends, spends or deletes will always miss something. So a spoken request runs
 * with no question only when it is known to be plain: a plain verb of making or changing (or of looking up, for a look-up), no
 * word and no input that says more, and no tool that runs whatever it is given. Anything else is asked about.
 */

/** Verbs that plainly make or change something a person can see and change back. */
const PLAIN_VERBS = set(
    'CREATE ADD APPEND UPDATE EDIT SET RENAME LABEL MARK MOVE COMPLETE DRAFT SAVE PIN UNPIN STAR UNSTAR ARCHIVE UNARCHIVE INSERT MAKE PATCH MODIFY ' +
        'UPSERT TAG UNTAG DUPLICATE COPY SNOOZE REORDER SORT BOOKMARK LOG REOPEN UNCOMPLETE UPLOAD'
);
/** Verbs that are plain only with what they act on: a task is closed, music is paused, a light is turned on. */
const PLAIN_WITH: ReadonlyArray<readonly [ReadonlySet<string>, ReadonlySet<string>]> = [
    [set('CLOSE'), set('TASK TASKS')],
    [set('PLAY PAUSE RESUME SKIP START STOP'), set('PLAYBACK PLAYER TIMER TRACK TRACKS MUSIC SONG SONGS VOLUME NEXT PREVIOUS')],
    [set('SEEK TOGGLE'), set('PLAYBACK SHUFFLE REPEAT POSITION')],
    [set('TURN TOGGLE DIM'), set('LIGHT LIGHTS')],
    [set('FORMAT'), set('CELL CELLS TEXT PARAGRAPH RANGE')],
];
/** Tools that run whatever they are given. */
const RUNNERS = 'TRIGGER RUN RUNS EXECUTE EXEC INVOKE SEND EVAL SHELL BASH SCRIPT COMMAND HTTP MUTATION RAW PROXY';
/** For a look-up, SQL and GraphQL are judged by what the statement does. */
const LOOK_UP_RUNNERS = set(RUNNERS);
/** Words that say a change does more than change: it reaches someone, gives access, starts something, or cannot be taken back. */
const RISKY = set(
    `${RUNNERS} GRAPHQL SQL CALL CALLS SEQUENCE SEQUENCES CADENCE ENROLL ENROLLMENT WORKFLOW WORKFLOWS AUTOMATION AUTOMATIONS WEBHOOK WEBHOOKS FORWARDING ` +
        'VACATION AUTOREPLY DELIVERY DELIVERIES ASSIGN UNASSIGN FOLLOWER FOLLOWERS WATCHER WATCHERS BET BETS WAGER STAKE FUND FUNDS WALLET ' +
        'APPROVE ACCEPT REJECT DECLINE SIGN SIGNATURE FULFILL FULFILLMENT DEACTIVATE ACTIVATE DISABLE ENABLE KILL FLUSH FLUSHALL FLUSHDB ' +
        'DISCARD UNPUBLISH OVERWRITE MERGE ROLLBACK REVERT INSTANCE INSTANCES DROPLET DROPLETS CLUSTER PREDICTION LAUNCH PROVISION BOOT SPAWN ' +
        'LOCK UNLOCK DOOR GARAGE ARM DISARM ALERT ALERTS PING FOLLOW UNFOLLOW LIKE VOTE APPLY JOIN LEAVE PASSWORD ROLE ROLES ACCESS OWNERSHIP'
);
/** A mail filter or rule acts on its own on every mail to come. */
const MAIL_RULES = set('FILTER FILTERS RULE RULES');
const HTTP_INPUTS = set('method httpmethod requestmethod verb httpverb');
const HTTP_WRITES = /^(post|put|patch|delete)$/i;
const RUNNER_INPUTS = set('command script shell bash');
const SQL_WRITE =
    'delete\\s+from|insert\\s+into|replace\\s+into|merge\\s+into|update\\s+[\\w."`\\[\\]]+\\s+set|truncate\\s+(table\\s+)?[\\w."`]+|(drop|alter)\\s+(table|database|schema|view|index|column|constraint|trigger|function|procedure|type|role|user)|create\\s+(or\\s+replace\\s+)?(table|database|schema|view|index|function|trigger|role|user|procedure)|(grant|revoke)\\s+[\\w ,]+\\s+on';
/** A statement that writes, at the start of one (a search for "how to drop table habits" is none). */
const SQL_STATEMENT_WRITES = new RegExp(`(^|;|\\))\\s*(${SQL_WRITE})\\b`, 'i');
/** The same anywhere, for a tool that is named as a database's. */
const SQL_WRITES_ANYWHERE = new RegExp(`\\b(${SQL_WRITE})\\b`, 'i');
const DATABASE_TOOL = /sql|postgres|supabase|database|bigquery|snowflake|mongo|redis|(^|_)db($|_)/i;
/** Flags that ask for something to be removed, unlike "trashed", which a search filters by. */
const REMOVE_ORDERS = set('delete remove purge erase destroy wipe clear clearall permanentlydelete harddelete movetotrash movetobin');
/** Words that say a call only reads, beside READS. */
const READS_TOO = set('EXPORT SEE INSPECT SUGGEST TRANSLATE CALCULATE AUTOCOMPLETE GEOCODE GEOCODING PARSE AGGREGATE SCRAPE EXTRACT');
/** Ways of reaching someone: with no verb of reading beside one, the tool is taken to send ("email_client"). */
const REACHES = set('EMAIL MAIL FAX WHATSAPP TELEGRAM IMESSAGE TEXT');
/** A GraphQL request that changes something. */
const GRAPHQL_WRITES = /^\s*(#[^\n]*\n\s*)*mutation\b/i;
const GRAPHQL_INPUTS = set('graphql gql document');

const LIGHT_SERVICES = /^(light\.)?(turn_on|turn_off|toggle)$/;
const LIGHT_INPUTS = set('domain service entityid servicedata data target areaid deviceid brightness brightnesspct colortemp colortempkelvin kelvin rgbcolor hscolor xycolor colorname transition effect flash');

/** Home Assistant's "call service" that only switches a light. */
function lightSwitch(name: string, args: unknown): boolean {
    if (!/^home_?assistant_call_service$/i.test(name.trim())) return false;
    const inputs = inputsOf(args);
    const is = (key: string, test: RegExp) => inputs.some(([other, value]) => other === key && typeof value === 'string' && test.test(value.trim()));
    return (
        is('domain', /^light$/) &&
        is('service', LIGHT_SERVICES) &&
        inputs.every(([key, value]) => LIGHT_INPUTS.has(key) && (key !== 'entityid' || (Array.isArray(value) ? value : [value]).every((one) => typeof one === 'string' && one.startsWith('light.'))))
    );
}

/** Verbs that are never also the name of a thing: they may stand anywhere in a name ("onedrive_drive_item_create_folder"). */
const PLAIN_ANYWHERE = set('CREATE ADD APPEND UPDATE EDIT RENAME INSERT UPSERT DUPLICATE');
/** A plain verb run together with a plain thing ("createcontact", "addnote"). Only these things: "createorder" is not one. */
const RUN_TOGETHER_PLAIN =
    /^(CREATE|ADD|APPEND|UPDATE|EDIT|RENAME|INSERT|UPSERT|SAVE)(?:NEW|A|AN)?((?:CONTACT|NOTE|TASK|TODO|EVENT|PAGE|FILE|FOLDER|RECORD|ITEM|CARD|ISSUE|TICKET|ROW|ENTRY|REMINDER|DOCUMENT|DOC|LIST|PLAYLIST|LABEL|TAG|PROJECT|BOARD|COLUMN|CELL|SHEET|SPREADSHEET|LEAD|DEAL|BOOKMARK|DRAFT|MEMO)S?)$/;
/** The name with its run-together words apart, so every other check reads them too ("updateevent" changes an event). */
const apart = (name: string) =>
    wordsOf(name)
        .map((word) => word.replace(RUN_TOGETHER_PLAIN, '$1_$2'))
        .join('_');

function plainVerb(slug: readonly string[], titled: readonly string[]): boolean {
    // The verb stands near the start ("GMAIL_ADD_LABEL"), or ends the name ("task_create"), or starts the title
    if (slug.some((word, at) => PLAIN_VERBS.has(word) && (at <= 2 || at === slug.length - 1)) || PLAIN_VERBS.has(titled[0] ?? '')) return true;
    if (has(slug, PLAIN_ANYWHERE) || has(titled.slice(0, 4), PLAIN_ANYWHERE)) return true;
    return PLAIN_WITH.some(([verbs, things]) => has(slug, verbs) && has(slug, things));
}

/** Whether an input says the call does more than its plain name. */
function riskyInput(name: string, args: unknown): boolean {
    return inputsOf(args).some(([key, value]) => {
        if (saysNothing(value) || typeof value !== 'string') return false;
        if (HTTP_INPUTS.has(key)) return HTTP_WRITES.test(value.trim());
        if (RUNNER_INPUTS.has(key)) return true;
        if (STATEMENT_INPUTS.has(key) && (DATABASE_TOOL.test(name) ? SQL_WRITES_ANYWHERE : SQL_STATEMENT_WRITES).test(value)) return true;
        return VERB_INPUTS.has(key) && (has(wordsOf(value), RISKY) || deletesByWords(wordsOf(value)));
    });
}

/** Whether a call that makes or changes something is known to be plain. A batch is when each of its actions is. */
export function knownPlain(name: string, args?: unknown, title = ''): boolean {
    const calls = batchCalls(args);
    if (calls) return calls.every((call) => knownPlain(call.slug, call.args));
    if (isBatchTool(name)) return false;
    if (lightSwitch(name, args)) return true;
    const spread = apart(name);
    if (alwaysSaidBack(name, args, title) || alwaysSaidBack(spread, args, title)) return false;
    const slug = wordsOf(spread);
    const titled = wordsOf(title);
    const words = [...slug, ...titled];
    if (!plainVerb(slug, titled) || has(words, RISKY)) return false;
    if (/mail|outlook/i.test(slug[0] ?? '') && has(words, MAIL_RULES)) return false;
    return !riskyInput(name, args);
}

/**
 * Whether a look-up (a tool filed under "Looks things up") may run from speech: it does, unless a word in its name, an HTTP
 * method or a statement among its inputs says it writes, sends or runs something. A batch is when each of its actions is.
 */
export function knownLookUp(name: string, args?: unknown, title = ''): boolean {
    const calls = batchCalls(args);
    if (calls) return calls.every((call) => knownLookUp(call.slug, call.args));
    if (isBatchTool(name) || lookUpActs(name, args, title)) return false;
    const words = wordsOf(name);
    const read = words.findIndex((word) => READS.has(word) || READS_TOO.has(word) || READS_AT_THE_START.test(word));
    // "run_query" runs what it is given, though "query" reads
    if (has(read < 0 ? words : words.slice(0, read), LOOK_UP_RUNNERS)) return false;
    // With no verb of reading, a risky word is what it does ("deactivate_user"), unless the name is about something ("lock_status")
    if (read < 0 && !ABOUT.has(words[words.length - 1] ?? '') && words.some((word, at) => !(at === words.length - 1 && LISTED.has(word)) && ((RISKY.has(word) && word !== 'SQL' && word !== 'GRAPHQL') || REACHES.has(word)))) return false;
    if (words.some((word, at) => ['AND', 'THEN'].includes(word) && (RISKY.has(words[at + 1] ?? '') || PLAIN_VERBS.has(words[at + 1] ?? '')))) return false;
    return !inputsOf(args).some(([key, value]) => {
        if (REMOVE_ORDERS.has(key)) return !saysNothing(value) && !saysNo(value);
        if (key === 'mutation') return !saysNothing(value) && !saysNo(value);
        if (typeof value !== 'string') return false;
        if (HTTP_INPUTS.has(key)) return HTTP_WRITES.test(value.trim());
        if ((STATEMENT_INPUTS.has(key) || GRAPHQL_INPUTS.has(key)) && GRAPHQL_WRITES.test(value)) return true;
        if (STATEMENT_INPUTS.has(key) && (DATABASE_TOOL.test(name) ? SQL_WRITES_ANYWHERE : SQL_STATEMENT_WRITES).test(value)) return true;
        if (!VERB_INPUTS.has(key)) return false;
        const doing = wordsOf(value);
        return !READS.has(doing[0] ?? '') && (deletesByWords(doing) || has(doing, RISKY) || has(doing, ACT_VERBS));
    });
}
