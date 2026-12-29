/**
 * What a spoken request is always said back for and needs a yes to, whatever the settings say (the voice rule of 24 Dec 2026):
 * it sends something to someone, posts or publishes, spends money, or deletes. A provider may file such a call under "Makes new
 * things" or "Changes things", so it is read from the call's name, its title and its inputs. When in doubt it asks: a false match
 * only means a question. A tool filed under "Looks things up" is read by its name alone (`lookUpActs`). It says nothing about
 * typed requests, which never come here to be held.
 */
import { isBatchTool, nameRule } from './AppActions';
import { batchCalls } from './AppBatch';

/** What may stand inside "check … out" ("check my cart out", "check me out"). */
const INSIDE_A_CHECKOUT = /^(CART|BASKET|BAG|ORDER|ME|US|MY|THE)$/;

/**
 * The words of a name (GMAIL_SEND_EMAIL, place_order, createOrder), in capitals. "Check out" ("check my cart out", "checked
 * out"), "check in" and "one tap" are one word each: they are things done, so no list takes their "check" for only looking.
 */
export const wordsOf = (text: string): string[] =>
    text
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toUpperCase()
        .split(/[^A-Z0-9]+/)
        .filter(Boolean)
        .reduce<string[]>((words, word) => {
            let check = words.length - 1;
            if (/^OUTS?$/.test(word)) while (check >= 0 && INSIDE_A_CHECKOUT.test(words[check])) check--;
            if (/^(OUT|IN)S?$/.test(word) && /^CHECK(S|ING|ED)?$/.test(words[check] ?? '')) words[check] = `CHECK${word}`;
            else if (/^(TAP|CLICK)$/.test(word) && words[words.length - 1] === 'ONE') words[words.length - 1] = `ONE${word}`;
            else words.push(word);
            return words;
        }, []);

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '));
const has = (words: readonly string[], of: ReadonlySet<string>) => words.some((word) => of.has(word));

/* ------------------------------------ inputs ------------------------------------ */

const saysNothing = (value: unknown): boolean =>
    value === undefined || value === null || value === '' || value === '[]' || value === '{}' || (Array.isArray(value) && value.length === 0);

const saysNo = (value: unknown): boolean => value === false || value === 0 || (typeof value === 'string' && ['', 'false', 'none', 'no', '0', 'off', 'never'].includes(value.trim().toLowerCase()));

type Input = [key: string, value: unknown, written: string];

/** How deep, and how many values, a call is read. One that is deeper or bigger is not read whole, so it is asked about. */
const MAX_DEPTH = 64;
const MAX_VALUES = 100_000;

/** Whether a call is too deep or too big to be read whole, data written as text included. */
export function tooBigToRead(args: unknown): boolean {
    let left = MAX_VALUES;
    const over = (value: unknown, depth: number): boolean => {
        if (--left < 0 || depth > MAX_DEPTH) return true;
        if (typeof value === 'string') {
            if (!/^\s*[[{]/.test(value)) return false;
            try {
                return over(JSON.parse(value), depth + 1);
            } catch {
                // Words that start like data
                return false;
            }
        }
        return !!value && typeof value === 'object' && Object.values(value).some((inner) => over(inner, depth + 1));
    };
    return over(args, 0);
}

/**
 * Every input of a call, nested ones and those written as JSON text included: its name (lower case, letters and digits only), its
 * value, and the name as written.
 */
function inputsOf(value: unknown, key = '', depth = 0, found: Input[] = [], written = key): Input[] {
    if (key) found.push([key, value, written]);
    if (depth > MAX_DEPTH) return found;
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

/** Every piece of text a call carries, however deep, in lists in lists and in data written as text. */
export function textsOf(value: unknown, found: string[] = [], depth = 0): string[] {
    if (depth > MAX_DEPTH) return found;
    if (typeof value === 'string') {
        found.push(value);
        if (/^\s*[[{]/.test(value)) {
            try {
                textsOf(JSON.parse(value), found, depth + 1);
            } catch {
                // Words that start like data
            }
        }
    } else if (value && typeof value === 'object') for (const inner of Object.values(value)) textsOf(inner, found, depth + 1);
    return found;
}

/** Sheets functions that fetch from, or link to, somewhere outside the sheet: what its cells hold can go there with them. */
const REACHES_OUT = /\b(IMPORT(DATA|XML|HTML|FEED|RANGE)|IMAGE|HYPERLINK)\s*\(/i;
/** A cell that starts as a formula does, alone or in a row written as text, as JSON or not. */
const STARTS_A_FORMULA = /(^|[,;\t\n[{:'])[ \t\r"]*[=+-]/;

/**
 * A Google Sheets append that writes over what is there, or any Sheets call that writes a formula that reaches outside. Other
 * formulas are plain values: they can be seen and undone.
 */
export const overwritesOrReachesOut = (name: string, args: unknown): boolean =>
    /SHEET/i.test(name) &&
    ((/APPEND/i.test(name) && inputsOf(args).some(([key, value]) => key === 'insertdataoption' && typeof value === 'string' && /^\s*overwrite\s*$/i.test(value))) ||
        textsOf(args).some((text) => REACHES_OUT.test(text) && STARTS_A_FORMULA.test(text)));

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
        'PLEDGE TIP REDEEM SETTLE BILL SHIPMENT SHIPPING ENRICH BET BETS WAGER STAKE FUND DELIVERY DELIVERIES ONETAP ONECLICK'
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
        'EMPTY TRUNCATE RESET RESETS TERMINATE TERMINATES REVOKE REVOKES UNSUBSCRIBE CANCEL CANCELS RECYCLE RECYCLES'
);
/** The same inside one run-together word (deletecard, purgequeue). The exceptions are other words: swipe, preset, dropbox, Clearbit. */
const DELETES_INSIDE =
    /DELETE|REMOVE|PURGE|DESTROY|TRASH|TRUNCATE|TERMINATE|REVOKE|UNSUBSCRIBE|ERASE|CANCEL|(?<!S)WIPE|CLEAR(?!BIT|ANCE|ANCING|LY|VIEW|SCOPE|WATER|WAY|IF|INGHOUSE)|^DROP(?!BOX|DOWN|LET|SHIP|SHOT|OFF|IN|CONTACT)|(?<!P)RESET|EMPTY(TRASH|FOLDER|BIN|BUCKET|CART|ALL)/;
/** Inputs that, when set, delete. */
const DELETE_FLAGS = set(
    'trashed deleted istrashed isdeleted trash delete remove purge erase destroy wipe clear clearall permanent permanentlydelete harddelete movetotrash intrash isintrash totrash movetobin ' +
        'recycle recycled movetorecyclebin torecyclebin'
);
const TRASH_PLACE = /^(\[g(oogle ?)?mail\]\/)?(inbox\.)?(the )?(spam|junk( ?e-?mail)?|bin|deleted|البريد (المزعج|العشوائي|غير الهام))$/i;
/** Names that are only ever a bin, so one anywhere in a path says it ("/home/sam/.Trash/a.txt"). "Cop kutusu": accents are dropped. */
const BIN_NAME =
    /^(\[g(oogle ?)?mail\]\/)?(inbox\.)?(the )?(\$?recycle[ ._-]?bin|recycle|recycled|(recycling|rubbish|waste|trash|garbage|dust)[ _-]?(bin|can|folder|basket)|waste[ _-]?paper[ _-]?basket|\.?trash(es)?|rubbish|poubelle|lixeira|cestino|cop kutusu|recently[ _-]?deleted|deleted[ _-]?(items?|files?|messages?|mail|e?mails?)|corbeille|papelera|papierkorb|(سل[ةه] )?(ال)?(مهملات|محذوفات|نفايات|قمام[ةه])|(ال)?(عناصر|رسايل|رسائل|ملفات) ?(ال)?محذوف[ةه]|المحذوف[ةه]?)$/i;

/** Turkish for the bin, read with its accents: without them it is another word. */
const COP = /(^|[\\/])\s*çöp(\s*($|[\\/]))/iu;

/** Whether an input's value names the bin, as a folder or label, or somewhere along a path. Accents and vowel marks are dropped. */
function namesTheBin(value: string): boolean {
    if (COP.test(value.normalize('NFC'))) return true;
    const plain = value.normalize('NFKD').replace(/[\u0300-\u036f\u0640\u064b-\u065f]/g, '').trim();
    const whole = plain.replace(/^[\\/]+|[\\/]+$/g, '');
    return TRASH_PLACE.test(whole) || BIN_NAME.test(whole) || whole.split(/[\\/]+/).some((part) => BIN_NAME.test(part.trim()));
}
const DELETED_STATE = /^(deleted|trash|trashed|cancell?ed|removed|recycled|binned)$/i;
/** Inputs that, when set, call something off ({cancel:true}, {is_cancelled:true}). */
const CANCEL_FLAGS = /^(is|should|to|markas|mark)?(cancel|cancell?ed|cancell?ing|cancellation|void|voided)$|^cancelatperiodend$/;
/** A state that says so ({status:"cancel"}, {state:"void"}). */
const CANCELLED_STATE = /^(cancel|cancell?ed|cancell?ing|cancellation|void|voided)$/i;

/** Whether an input calls something off, whatever the call is named. In a call that only reads it says what to look for. */
export function cancelsByInputs(name: string, args: unknown): boolean {
    if (onlyReads(name)) return false;
    return inputsOf(args).some(([key, value]) => {
        if (CANCEL_FLAGS.test(key)) return !saysNothing(value) && (saysYes(value) || typeof value === 'object');
        return /(status|state)$/.test(key) && typeof value === 'string' && CANCELLED_STATE.test(value.trim());
    });
}

/** Inputs that carry a statement for a database. */
const STATEMENT_INPUTS = set('sql query statement command script code');
const STATEMENT_DELETES = /\bdelete\s+from\b|\bdrop\s+(table|database|schema|view|index|column|constraint|trigger|function|procedure|type|role|user)\b|\btruncate\b/i;

/* ------------------------------------ orders inside the inputs ------------------------------------ */

/** Shops, ride Apps and booking Apps: what is made or "submitted" there is an order. */
const SHOPS = set(
    'INSTACART DOORDASH UBEREATS UBER TALABAT DELIVEROO CAREEM GLOVO GRUBHUB AMAZON SHOPIFY WOOCOMMERCE EBAY NOON OPENTABLE RESY AIRBNB EXPEDIA TICKETMASTER ' +
        'LYFT BOLT INDRIVE GETT CABIFY TASKRABBIT THUMBTACK FIVERR UPWORK POSTMATES SEAMLESS JUSTEAT FOODPANDA SWIGGY ZOMATO HUNGERSTATION JAHEZ KEETA MRSOOL GOPUFF CHOWNOW ' +
        'ETSY ALIEXPRESS ALIBABA WALMART COSTCO BESTBUY NAMSHI OUNASS SHEIN TEMU BOOKINGCOM AGODA KAYAK SKYSCANNER VIATOR KLOOK HOTELSCOM MARRIOTT HILTON SEVENROOMS ' +
        'STUBHUB SEATGEEK VIVIDSEATS FANDANGO TRAINLINE FLIXBUS FLYNAS FLYADEAL RAPPI TRIP TRIPCOM VRBO TURO'
);
/**
 * Words of an App's own name that say it is one of those. Read in the App's name only: in a tool's name they are ordinary words.
 * "Food", "store", "target" and "tickets" are not here: a food diary, a store's inventory and a target tracker are none.
 */
const SHOP_APP_WORDS = set(
    'SHOP SHOPPING MARKETPLACE TAXI TAXIS CAB CABS RIDE RIDES GRAB GROCERY GROCERIES PHARMACY DELIVERY FLIGHT FLIGHTS AIRLINE AIRLINES AIRWAYS HOTEL HOTELS ' +
        'TICKETING BOOKING BOOKINGS RESERVATIONS'
);
/** Apps that hold or move money: there, only a look-up is harmless. */
export const MONEY_APPS = set(
    'STRIPE PAYPAL SQUARE RAZORPAY ADYEN BREX RAMP WISE COINBASE PLAID VENMO BINANCE QUICKBOOKS XERO CASHAPP ZELLE REVOLUT MONZO N26 PAYONEER SKRILL NETELLER TRANSFERWISE ' +
        'WESTERNUNION MONEYGRAM REMITLY APPLEPAY GOOGLEPAY GPAY SAMSUNGPAY STCPAY BENEFITPAY KNET MYFATOORAH TAPPAYMENTS UPAYMENTS HESABE PAYTABS HYPERPAY FAWRY TABBY TAMARA ' +
        'KLARNA AFTERPAY AFFIRM BRAINTREE MOLLIE PADDLE CHARGEBEE PAYSTACK FLUTTERWAVE LEMONSQUEEZY GOCARDLESS DWOLLA SPLITWISE ROBINHOOD KRAKEN METAMASK ALIPAY WECHATPAY ' +
        'MPESA PAYTM PHONEPE PAYPAY MERCADOPAGO BANK WALLET'
);
const MONEY_APP_WORDS = set('CASH PAY PAYMENT PAYMENTS BANK BANKING WALLET MONEY CRYPTO');

/** The names an App goes by: the whole of its name, each word of it, and each two words of it run together. */
function namesOfApp(app: string): string[] {
    const own = wordsOf(app);
    return [own.join(''), ...own, ...own.slice(1).map((word, at) => `${own[at]}${word}`)];
}

/**
 * Whether a call goes to an App of a list: by the App's name, or by any word of the tool's name or two run together, since a
 * connector that wraps other Apps names them further on ("zapier_doordash_…", "mcp_uber_eats_…").
 */
function goesTo(name: string, app: string, apps: ReadonlySet<string>, appWords: ReadonlySet<string>): boolean {
    const own = namesOfApp(app);
    return has(own, apps) || has(own, appWords) || has(namesOfApp(name), apps);
}

export const atShop = (name: string, app = ''): boolean => goesTo(name, app, SHOPS, SHOP_APP_WORDS);
export const atMoneyApp = (name: string, app = ''): boolean => goesTo(name, app, MONEY_APPS, MONEY_APP_WORDS);
/** Words before the verb in an input's name that only say how: "should_delete", "permanently_remove". */
const ORDER_HOW = set('SHOULD DO ALSO FORCE HARD SOFT PERMANENTLY PERMANENT CONFIRM AUTO INSTANT BULK BATCH AND THEN');
const DELETE_ORDERS = set('DELETE REMOVE PURGE ERASE DESTROY WIPE TRASH TRUNCATE CLEAR EMPTY DROP');
/** What is taken off and can be put back as it was: a label, who it is for, how it looks. */
const PUT_BACK = set('LABEL LABELS TAG TAGS ASSIGNEE ASSIGNEES FOLLOWER FOLLOWERS PARENT PARENTS STAR REACTION FORMATTING FORMAT STYLE BACKGROUND NOISE SILENCE WATERMARK WHITESPACE HTML PUNCTUATION');
const BUY_ORDERS = set('BUY PURCHASE PAY CHECKOUT CHARGE ONETAP ONECLICK');
const SENDS_OFF = set('SUBMIT PLACE FINALIZE FINALISE COMPLETE CONFIRM');
const ORDERED = set('ORDER PURCHASE PAYMENT BOOKING CHECKOUT RESERVATION NOW');
/** The last word of an input's name that says which operation is meant: "mode", "action_type", "event". */
const OPERATION_NAMES = set('ACTION OPERATION OP COMMAND METHOD VERB MODE TYPE EVENT INTENT KIND');
/** An operation is one word or one identifier; anything with spaces is words a person wrote. */
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_.:-]{0,40}$/;
const RUN_TOGETHER_ORDER = /^(DELETE|REMOVE|PURGE|ERASE|DESTROY|WIPE|TRASH|CLEAR|EMPTY)(ALL|RECORDS?|ROWS?|ITEMS?|FILES?|IT|FOREVER|PERMANENTLY|TRASH)$/;

/**
 * The inputs that may give an order, however deep and in data written as text. Words a person writes (a message, a title, a
 * document's content) are not read as data.
 */
function orderInputs(value: unknown, written = '', depth = 0, found: Array<[string, unknown]> = []): Array<[string, unknown]> {
    if (written) found.push([written, value]);
    if (depth > MAX_DEPTH) return found;
    if (typeof value === 'string') {
        if (!/^\s*[[{]/.test(value) || WORDS_INPUTS.test(written.toLowerCase().replace(/[^a-z0-9]/g, ''))) return found;
        try {
            orderInputs(JSON.parse(value), '', depth + 1, found);
        } catch {
            // Words that start like data
        }
    } else if (Array.isArray(value)) {
        for (const item of value) orderInputs(item, '', depth + 1, found);
    } else if (value && typeof value === 'object') {
        for (const [name, inner] of Object.entries(value)) orderInputs(inner, name, depth + 1, found);
    }
    return found;
}

const saysYes = (value: unknown): boolean => value === true || value === 1 || (typeof value === 'string' && /^\s*(true|yes|y|1|on|now)\s*$/i.test(value));

type Order = 'delete' | 'pay' | 'confirm';

/** What one input's own name orders: {delete_record:true}, {deleteSheet:{…}}, {place_order:true}, {submit:true}. */
function orderByName(written: string, value: unknown, shop: boolean, reads: boolean): Order | null {
    // A name with a space in it is a label a person gave (a column called "Remove by"), not an input that orders anything
    if (saysNothing(value) || saysNo(value) || /\S\s+\S/.test(written)) return null;
    const words = wordsOf(written).flatMap((word) => RUN_TOGETHER_ORDER.exec(word)?.slice(1) ?? [word]);
    // In a call that only reads, one word alone says which things to show ("trash": true)
    if (reads && words.length === 1) return null;
    const given = saysYes(value) || typeof value === 'object';
    if (given && SENDS_OFF.has(words[0] ?? '') && ORDERED.has(words[1] ?? '')) return 'pay';
    if (given && words[0] === 'ORDER' && words[1] === 'NOW') return 'pay';
    if (saysYes(value) && SENDS_OFF.has(words[0] ?? '') && words.length === 1) {
        if (shop) return 'pay';
        return words[0] === 'SUBMIT' ? 'confirm' : null;
    }
    const at = words.findIndex((word) => !ORDER_HOW.has(word));
    const verb = words[at] ?? '';
    const next = words[at + 1] ?? '';
    if (BUY_ORDERS.has(verb)) return given ? 'pay' : null;
    // "remove_label_ids" or "clear_formatting" takes nothing that can't be put back; bullets are only how a list looks
    if (!DELETE_ORDERS.has(verb) || words.includes('BULLETS') || (/^(REMOVE|CLEAR)$/.test(verb) && words.some((word) => PUT_BACK.has(word)))) return null;
    if (verb === 'EMPTY' && !/^(TRASH|FOLDER|BIN|BUCKET|CART|ALL)$/.test(next)) return null;
    if (verb === 'DROP' && !/^(TABLE|DATABASE|SCHEMA|COLUMN|COLLECTION|INDEX)$/.test(next)) return null;
    return 'delete';
}

/** What the value of an input that names the operation orders: {mode:"delete"}, {action_type:"purge"}. */
function orderByValue(written: string, value: unknown): Order | null {
    if (typeof value !== 'string' || !OPERATION_NAMES.has(wordsOf(written).pop() ?? '') || !IDENTIFIER.test(value.trim())) return null;
    const words = wordsOf(value);
    if (READS.has(words[0] ?? '') || /pay_?pal/i.test(value)) return null;
    if (deletesByWords(words) && !(words.includes('REMOVE') && has(words, PUT_BACK))) return 'delete';
    return has(words, BUY_ORDERS) || (SENDS_OFF.has(words[0] ?? '') && ORDERED.has(words[1] ?? '')) ? 'pay' : null;
}

/** A name that only reads: what its inputs name ("type": "delete") is then what it looks for, not what it does. */
function onlyReads(name: string): boolean {
    const words = wordsOf(name);
    return has(words, READS) && !has(words, ACT_VERBS) && !has(words, PLAIN_VERBS) && !deletesByWords(words);
}

/**
 * An order to delete or to buy given inside a call's inputs, whatever the call is named. 'confirm': something is submitted and
 * the code can't tell what. `app`: the App it goes through.
 */
export function ordersIn(name: string, args: unknown, app = ''): Order | null {
    const shop = atShop(name, app);
    const reads = onlyReads(name);
    const found = new Set(orderInputs(args).map(([written, value]) => orderByName(written, value, shop, reads) ?? (reads ? null : orderByValue(written, value))));
    return found.has('delete') ? 'delete' : found.has('pay') ? 'pay' : found.has('confirm') ? 'confirm' : null;
}

/** Whether these words of a name or an operation say something is taken away. */
function deletesByWords(words: readonly string[]): boolean {
    const makes = has(words, set('CREATE NEW ADD INSERT MAKE'));
    return words.some((word, at) => {
        // "Create an empty sheet" and "create a drop down" take nothing away
        if (makes && word === 'EMPTY') return false;
        if (word === 'DROP' && ['DOWN', 'OFF', 'SHIP'].includes(words[at + 1] ?? '')) return false;
        // "Move to bin" says trash in other words
        if (word === 'BIN' && ['TO', 'INTO'].includes(words[at - 1] === 'THE' ? (words[at - 2] ?? '') : (words[at - 1] ?? ''))) return true;
        return DELETES.has(word) || DELETES_INSIDE.test(word);
    });
}

/** Whether the inputs say so: a trashed flag, the Trash label, a deleted state, a DELETE or DROP statement, or a delete, spend or send operation (`acts` false: deleting alone). */
function inputsDeleteOrAct(name: string, args: unknown, acts = true): boolean {
    const sql = /SQL/i.test(name);
    const moves = has(wordsOf(name), set('MOVE MOVES RENAME RELOCATE'));
    const order = ordersIn(name, args);
    if (order === 'delete' || (acts && order) || cancelsByInputs(name, args)) return true;
    return inputsOf(args).some(([key, value]) => {
        if (DELETE_FLAGS.has(key) && !saysNothing(value) && !saysNo(value)) return true;
        // Notion's "archive" is its bin
        if (key === 'archived' && /^notion/i.test(name) && !saysNo(value) && !saysNothing(value)) return true;
        if (typeof value !== 'string') return false;
        if (sql && /\b(delete|drop|truncate)\b/i.test(value)) return true;
        if (STATEMENT_INPUTS.has(key) && STATEMENT_DELETES.test(value)) return true;
        if ((key === 'status' || key === 'state') && DELETED_STATE.test(value.trim())) return true;
        const place = /label|folder|mailbox|destination|parent/.test(key) || (moves && /^(to|toid|into|target|targetid|targetpath|dest|destid|location|path|newpath|newlocation)$/.test(key));
        // Several labels may be written in one string ("TRASH,UNREAD")
        const places = key.includes('label') ? [value, ...value.split(/[,;\s]+/)] : [value];
        if (place && !key.startsWith('remove') && places.some(namesTheBin)) return true;
        if (!VERB_INPUTS.has(key)) return false;
        const words = wordsOf(value);
        // "list_orders" reads; what it names is not what it does
        return !READS.has(words[0] ?? '') && (deletesByWords(words) || (acts && (has(words, SPENDS) || words.some((word) => SPENDS_INSIDE.test(word)) || nameRule(value) !== null)));
    });
}

/* ------------------------------------ for TapOnly.ts ------------------------------------ */

/** Inputs that hold an amount of money, beside MONEY_INPUTS. */
const MONEY_NAMED = /amount|price|^(total|totalcost|grandtotal|cost|tip|fee|credits?|currencycode|sum|sumtotal|totalsum|amt)$/;

/** Plain words in an input's name that say money moves where what it holds is an amount ({payment:50}, {gift_to_send:"5 KWD"}). */
const PLAIN_MONEY = set('PAYMENT PAYMENTS PAY MONEY GIFT GIFTS DEPOSIT DEPOSITS CHARGE CHARGES CASH FUNDS FUND DONATION DONATIONS REFUND REFUNDS');
/** The ones that, as a plain yes, say money moves ({refund:true}). "gift": true only says what kind of thing it is. */
const MONEY_DONE = set('PAYMENT PAY DEPOSIT CHARGE DONATION REFUND');
/** A last word that makes such a name about something else than an amount ("payment_id", "refund_days"). */
const NOT_AN_AMOUNT_NAME = set('ID IDS UUID KEY METHOD TYPE COUNT DAY DAYS DATE TERMS PERIOD PAGE LIMIT VERSION NUMBER NO INDEX SIZE YEAR MONTH');

const isMoneyName = (written: string): boolean => {
    const words = wordsOf(written);
    return has(words, PLAIN_MONEY) && !NOT_AN_AMOUNT_NAME.has(words[words.length - 1]);
};

const COSTS_WHEN_SET = /paid|boost|promoted|sponsored|seat|^stars$|starcount/;
/** Names that hold those letters and cost nothing: what is still owed, and a disclosure that a post is a partnership. */
const COSTS_NOTHING = /unpaid|partnership/;

/** Whether any input, however deep, is named as money. */
export const namesMoney = (args: unknown): boolean =>
    inputsOf(args).some(([key, value, written]) => {
        if (saysNothing(value) || saysNo(value)) return false;
        if (MONEY_INPUTS.has(key) || MONEY_NAMED.test(key)) return true;
        // Something that costs by being switched on or counted: a paid send, a boost, seats, stars
        // Any value that says neither no nor nothing: a model may write "true" or "yes", or give details
        if (COSTS_WHEN_SET.test(key) && !COSTS_NOTHING.test(key) && value !== 0 && value !== '0') return true;
        if (!isMoneyName(written)) return false;
        const words = wordsOf(written);
        if (value === true) return MONEY_DONE.has(words[0]) || MONEY_DONE.has(words[words.length - 1]);
        return typeof value === 'number' || (typeof value === 'string' && AN_AMOUNT_ALONE.test(value.trim()));
    });

/** Currencies by their codes. "TRY" and "MAD" are words too, so those two count only in capitals. */
const CURRENCY_CODE =
    'KWD|USD|EUR|GBP|SAR|AED|QAR|BHD|OMR|EGP|INR|JOD|LBP|IQD|PKR|CHF|AUD|JPY|CNY|HKD|SGD|NZD|SEK|NOK|DKK|ZAR|NGN|KES|GHS|BRL|MXN|ARS|CLP|COP|RUB|UAH|PLN|CZK|HUF|RON|ILS|THB|MYR|IDR|VND|KRW|TWD|BDT|LKR|NPR|TND|DZD|LYD|SDG|SYP|YER|BTC|ETH|USDT|USDC';
/** Codes and a name that are something else as often as money (a language, a drawing, a weight): money only beside a money-like name. */
const SOFT_CURRENCY = 'PHP|CAD|POUNDS?';
const ONLY_A_CODE = new RegExp(`^(${CURRENCY_CODE}|PHP|CAD|TRY|MAD)$`);
const A_CODE_IN_ANY_CASE = new RegExp(`^(${CURRENCY_CODE}|PHP|CAD|TRY|MAD|KD)$`, 'i');
const A_SOFT_CODE = new RegExp(`^(${SOFT_CURRENCY})$`, 'i');
/** A currency as it is written beside a number: a code, a sign or its name. */
const CURRENCY = `(?:${CURRENCY_CODE}|KD|K\\.D\\.?|DINARS?|DOLLARS?|EUROS?|QUIDS?|RIYALS?|DIRHAMS?|RUPEES?|FILS|BUCKS|BITCOINS?|[$€£¥₹₽₩₺₫₪﷼]|(?:ال)?(?:دينار|دنانير|ريال|ريالات|درهم|دراهم|دولار|دولارات|يورو|جنيه|فلس)|د\\.?\\s?ك\\.?)`;
const NUMBER = '\\p{Nd}+(?:[.,٫٬]\\p{Nd}+)*';
/** Whose money it is, as it is sometimes said between the number and the currency. */
const WHOSE = '(?:(?:KUWAITI|SAUDI|US|BAHRAINI|QATARI|OMANI|EGYPTIAN|JORDANIAN|EMIRATI|BRITISH|CANADIAN|AUSTRALIAN)\\s+)?';
/** A thousand or a million said short ("50 k KWD", "1k USD"). */
const SHORT = '(?:\\s?[km](?![\\p{L}]))?';
/** A currency before or after a number ("USD-50" too), and not a part of a longer word or an id ("a1-aed4-…"). */
const amountWith = (currency: string): string =>
    `(?:(?<![\\p{L}\\p{N}_-])${currency}[\\s-]?${NUMBER}${SHORT}(?![\\p{L}\\p{N}_-])|(?<![\\p{L}_])${NUMBER}${SHORT}\\s?${WHOSE}${currency}(?![\\p{L}\\p{N}_]))`;
const AN_AMOUNT_WITH_A_CURRENCY = new RegExp(amountWith(CURRENCY), 'iu');
const A_SOFT_AMOUNT = new RegExp(amountWith(`(?:${SOFT_CURRENCY})`), 'iu');
/** A value that is an amount and nothing more: a number, with a currency or without. */
const AN_AMOUNT_ALONE = new RegExp(`^(?:(?:${CURRENCY}|${SOFT_CURRENCY})[\\s-]?)?${NUMBER}${SHORT}(?:\\s?(?:${CURRENCY}|${SOFT_CURRENCY}))?$`, 'iu');
/** A name shaped as an issue's or a ticket's, where "SAR-12" is no sum. */
const NAMES_A_REFERENCE = /key|issue|ticket|ref|code|slug|branch|tag|version|sprint/;
const CAPITALS_ONLY_AMOUNT = new RegExp(amountWith('(?:TRY|MAD)'), 'u');
/** An input named after a currency ("kwd", "total_usd", "fils") holds that money. */
const NAMES_A_CURRENCY = new RegExp(`^(${CURRENCY_CODE}|KD|DINARS?|DOLLARS?|EUROS?|RIYALS?|DIRHAMS?|FILS)$`);
/** Inputs that hold what a person writes to someone or about something: a price mentioned there is only said, not paid. */
const WRITTEN_WORDS = /(text|body|message|content|caption|comment|subject|title|name|summary|description|note|notes|prompt|query|instructions|reason|details|commentary|markdown|html)$|^(q|msg|reply)$/;
/** Units that are surely not money, beside a "value". */
const NOT_MONEY_UNIT = /^(°?[cfk]|celsius|fahrenheit|percent|%|kg|g|lbs?|pounds?|km|m|mi|cm|mm|ft|in|l|ml|oz|km\/h|mph|px|pt|em|ms|s|sec|seconds?|min|mins|minutes?|h|hr|hours?|days?|weeks?|months?|years?|degrees?|level|steps?|times|count|pieces?|items?|reps?|sets?|k?cal|calories|cups?|glasses|tbsp|tsp|[kmg]b)$/i;
const isANumber = (value: unknown): boolean => typeof value === 'number' || (typeof value === 'string' && /^\s*\p{Nd}+([.,٫٬]\p{Nd}+)*\s*$/u.test(value));

/** A name beside which "150 pounds" or "PHP 8" is money. */
const moneyLike = (key: string): boolean =>
    MONEY_INPUTS.has(key) || MONEY_NAMED.test(key) || /pay|money|gift|deposit|charge|cash|fund|donat|refund|salary|rent|balance|budget|topup|transfer|tip|send|value|total|sum/.test(key);
/** Names beside which "150 pounds", "PHP 8" or "CAD" is a weight, a language, a drawing or a place. Elsewhere it may be money. */
const NOT_ABOUT_MONEY = /weight|mass|height|lang|version|type|format|runtime|framework|stack|location|venue|place|address|where|gym|draw|design|file|channel|label|tag|topic|project|calendar|flair|skill|categor|repo|list|board|attachment|^(to|recipient|recipients)$/;

/**
 * A short value that reads as an amount of money ("50 KWD", "$5"). A longer one is a sentence, which only mentions it. `key`:
 * the input's name, which says whether pounds, PHP or CAD are money there.
 */
const readsAsMoney = (value: unknown, key = ''): boolean => {
    if (typeof value !== 'string') return false;
    const text = value.trim();
    if (text.length > 40 || text.split(/\s+/).length > 5) return false;
    // "SAR-12" is an issue where the name says so
    if (NAMES_A_REFERENCE.test(key) && /^[A-Za-z]+-\d+$/.test(text)) return false;
    return AN_AMOUNT_WITH_A_CURRENCY.test(text) || CAPITALS_ONLY_AMOUNT.test(text) || (A_SOFT_AMOUNT.test(text) && (moneyLike(key) || !NOT_ABOUT_MONEY.test(key)));
};

/** Whether these inputs, or any inside them, give money under a name that says nothing of it. */
function moneyInside(value: unknown, key = '', depth = 0): boolean {
    if (depth > MAX_DEPTH) return false;
    if (typeof value === 'string') {
        if (/^\s*[[{]/.test(value)) {
            try {
                return moneyInside(JSON.parse(value), key, depth + 1);
            } catch {
                // Words that start like data
            }
        }
        // An id or an address is read by nobody as money
        return !WRITTEN_WORDS.test(key) && !/(ids?|url|uri|path)$/.test(key) && readsAsMoney(value, key);
    }
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some((item) => moneyInside(item, key, depth + 1));
    if (Object.entries(value).some(([name, inner]) => isANumber(inner) && !saysNo(inner) && wordsOf(name).some((word) => NAMES_A_CURRENCY.test(word)))) return true;
    const entries = Object.entries(value).map(([name, inner]) => [name.toLowerCase().replace(/[^a-z0-9]/g, ''), inner] as const);
    const beside = entries.some(([, inner]) => isANumber(inner));
    const unit = entries.find(([name]) => /^(unit|units)$/.test(name))?.[1];
    return entries.some(([name, inner]) => {
        if (typeof inner === 'string' && !WRITTEN_WORDS.test(name)) {
            const code = inner.trim();
            // A unit that is a currency, or a currency's code beside a number
            const isUnit = /^(unit|units|ccy|curr)$/.test(name);
            if (isUnit && (A_CODE_IN_ANY_CASE.test(code) || (!A_SOFT_CODE.test(code) && readsAsMoney(`1 ${code}`)))) return true;
            const money = /code|currency|iso/.test(name);
            if (beside && !(A_SOFT_CODE.test(code) && !money && !isUnit && !moneyLike(name)) && (ONLY_A_CODE.test(code) || (money && A_CODE_IN_ANY_CASE.test(code)))) return true;
        }
        if (name === 'value' && isANumber(inner) && typeof unit === 'string' && !saysNothing(unit) && !NOT_MONEY_UNIT.test(unit.trim())) return true;
        return moneyInside(inner, name, depth + 1);
    });
}

/* ------------------------------------ records ------------------------------------ */

/** Apps that keep records: a price or a total written in one is what is noted down, and no money moves. */
const RECORD_APPS = set('AIRTABLE NOTION GOOGLESHEETS EXCEL MONDAY CLICKUP CODA SMARTSHEET HUBSPOT SALESFORCE PIPEDRIVE ZOHO');
const RECORDS = set('RECORD RECORDS ROW ROWS PAGE PAGES DEAL DEALS LEAD LEADS CONTACT CONTACTS ENTRY ENTRIES');
const KEEPING = set('CREATE ADD APPEND INSERT UPDATE UPSERT EDIT PATCH');
/** The inputs that hold a record's own fields. */
const RECORD_DATA = set('fields properties values cells record records rows');

/** Whether a call makes or changes something in an App that keeps records, and spends nothing by its name or title. */
const keepsRecords = (name: string, title: string, app: string): boolean =>
    (RECORD_APPS.has(wordsOf(app).join('')) || RECORD_APPS.has(wordsOf(name)[0] ?? '')) && has([...wordsOf(name), ...wordsOf(title)], KEEPING) && spendKind(name, title) === null;

const withoutRecordData = (args: unknown): unknown =>
    !args || typeof args !== 'object' || Array.isArray(args) ? args : Object.fromEntries(Object.entries(args).filter(([key]) => !RECORD_DATA.has(key.toLowerCase())));

/** A record's inputs without the record's own fields, for the money checks: only for making or changing one in such an App. */
export const besideItsFields = (name: string, args: unknown, title: string, app: string): unknown =>
    keepsRecords(name, title, app) && has([...wordsOf(name), ...wordsOf(title)], RECORDS) ? withoutRecordData(args) : args;

/**
 * Whether an input gives an amount of money though its name says nothing of money ({value:"50 KWD"}, {unit:"KWD"}). What a
 * person writes to someone is not read for it, nor is what is noted down in a record.
 */
export const holdsAnAmount = (name: string, args: unknown, title = '', app = ''): boolean => moneyInside(keepsRecords(name, title, app) ? withoutRecordData(args) : args);

/** Whether any input says what to run: an operation, an HTTP method, a command or a statement. The name alone then says too little. */
export const namesAnOperation = (args: unknown): boolean =>
    inputsOf(args).some(([key, value]) => (VERB_INPUTS.has(key) || STATEMENT_INPUTS.has(key) || HTTP_INPUTS.has(key)) && !saysNothing(value));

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
const ACT_VERBS = set('SEND DELETE REMOVE PAY BUY PURCHASE CHARGE BOOK PLACE SUBMIT REFUND TRANSFER WITHDRAW DONATE SUBSCRIBE PUBLISH POST CANCEL SHARE INVITE REPLY FORWARD ENRICH PURGE WIPE ERASE DESTROY DROP TRUNCATE TERMINATE REVOKE SELL SELLS REMIT REMITS RESTART RESTARTS REBOOT REBOOTS SHUTDOWN CHECKOUT CHECKIN');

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

/** Things that are looked at ("CALL_TRANSCRIPT", "SHIPPING_RATES", "WORKFLOW_RUNS"), last in a name; "TRACK_ORDER" starts with one. */
const LOOKED_AT = set('TRACK TRACKING TRANSCRIPT TRANSCRIPTS REPORT REPORTS STATS STATISTICS RATES NOTES PDF PHOTO PHOTOS RUNS METRICS ETA');
/** Verbs that do something, beside ACT_VERBS and PLAIN_VERBS: with one of them, a name is not only of a thing looked at. */
const ALSO_DOES = set(
    'APPROVE ACCEPT REJECT DECLINE SIGN DEACTIVATE ACTIVATE DISABLE ENABLE KILL FLUSH DISCARD UNPUBLISH OVERWRITE MERGE ROLLBACK REVERT LAUNCH PROVISION BOOT SPAWN ' +
        'LOCK UNLOCK ARM DISARM PING FOLLOW UNFOLLOW LIKE VOTE APPLY JOIN LEAVE ENROLL ASSIGN UNASSIGN FULFILL STOP START GENERATE SUBMIT RESOLVE CLOSE OPEN CHANGE TURN PAUSE PLAY RESUME SKIP ' +
        'TRIGGER RUN EXECUTE EXEC INVOKE EVAL'
);

/** "PLACE_DETAILS" and "PLACE_PHOTO" are about a place: nothing is placed. */
const placeless = (words: readonly string[]) => words.map((word, at) => (word === 'PLACE' && /^(DETAILS?|PHOTOS?|INFO)$/.test(words[at + 1] ?? '') ? 'PLACES' : word));

/** Words of sending that in such a name say what is looked at ("CALL_TRANSCRIPT", "RELEASE_NOTES"), before a thing made of words or numbers. */
const SENT_THINGS = set('CALL CALLS RELEASE RELEASES REVIEW REVIEWS MEMBER MEMBERS COMMENT COMMENTS DEPLOYMENT DEPLOYMENTS');
const WORDS_OR_NUMBERS = set('TRANSCRIPT TRANSCRIPTS REPORT REPORTS STATS STATISTICS NOTES METRICS RATES');

/** Whether a name is of something looked at, with no verb of doing, sending or deleting in it. */
function looksAt(words: readonly string[]): boolean {
    const last = words[words.length - 1] ?? '';
    const tracks = words.indexOf('TRACK');
    if (!LOOKED_AT.has(last) && !(tracks === 0 || tracks === 1)) return false;
    // "ORDER_PHOTOS" buys prints
    if (words.includes('ORDER') && /^PHOTOS?$/.test(last)) return false;
    if (deletesByWords(words)) return false;
    return !words.some(
        (word) =>
            ACT_VERBS.has(word) ||
            PLAIN_VERBS.has(word) ||
            ALSO_DOES.has(word) ||
            REACHES.has(word) ||
            word === 'SMS' ||
            word === 'DM' ||
            word === 'DIAL' ||
            ((SENDING.has(word) || SENDING_INSIDE.test(word)) && !(SENT_THINGS.has(word) && WORDS_OR_NUMBERS.has(last)))
    );
}

/** "GET_RIDE" hails one, whatever "get" says elsewhere; "GET_RIDE_STATUS" and "GET_RIDES" only read. */
function hailsARide(text: string): boolean {
    const words = wordsOf(text);
    const at = words.lastIndexOf('GET');
    if (at < 0) return false;
    let next = at + 1;
    while (/^(A|AN|ME)$/.test(words[next] ?? '')) next++;
    return /^(RIDE|CAB|TAXI)$/.test(words[next] ?? '') && words.slice(next + 1).every((word) => word === 'NOW');
}

function namesAnAct(text: string): boolean {
    const words = placeless(wordsOf(text));
    if (!words.length) return false;
    // Buying in one tap, also after "get"
    if (hailsARide(text) || words.some((word) => word === 'ONETAP' || word === 'ONECLICK')) return true;
    const read = words.findIndex((word) => READS.has(word) || READS_AT_THE_START.test(word));
    if (read >= 0) {
        // Acting before the reading, or "and" then an act ("FIND_AND_DELETE")
        return has(words.slice(0, read), ACT_VERBS) || words.some((word, at) => ['AND', 'THEN', 'OR'].includes(word) && ACT_VERBS.has(words[at + 1] ?? ''));
    }
    if (looksAt(words) || (ABOUT.has(words[words.length - 1]) && !ACT_VERBS.has(words[0]))) return false;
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
    if (hailsARide(name) || hailsARide(title) || spendsByWords([...wordsOf(name), ...wordsOf(title)])) return true;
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
    if (hailsARide(name) || hailsARide(title)) return 'other';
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

/** Inputs that may say a payment asks for money rather than sends it. */
const REQUEST_INPUTS = /^(paymenttype|transactiontype|type|kind|action|operation|mode|intent|direction|paymentdirection|side|request|isrequest)$/;
/** A value of one that is a request word and nothing more: "request", "money_request", "Request payment". */
const REQUEST_WORD = /^((money|payment) )?request( (money|payment))?$/;

/** Whether an input only says, in so many words, that the call is a request. */
export function isRequestFlag(key: string, value: unknown): boolean {
    const name = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!REQUEST_INPUTS.test(name)) return false;
    if ((name === 'request' || name === 'isrequest') && (value === true || (typeof value === 'string' && /^(true|yes|1)$/i.test(value.trim())))) return true;
    return typeof value === 'string' && REQUEST_WORD.test(value.toLowerCase().replace(/[^a-z]+/g, ' ').trim());
}

/** A name's words without the App's own name in front. */
export function withoutApp(name: string, app: string): string[] {
    const words = wordsOf(name);
    const own = wordsOf(app);
    if (own.length && own.every((word, at) => words[at] === word)) return words.slice(own.length);
    return own.length && words[0] === own.join('') ? words.slice(1) : words;
}

/** The only words a name or title may hold for the call to be said as asking them for money. */
const ASKING_WORDS = set('REQUEST REQUESTS INVOICE INVOICES MONEY PAYMENT PAYMENTS FUNDS CREATE NEW MAKE SUBMIT SEND SENDS A AN THE');
/** A word, in a name or in any input, that says it may be something else: paying a request, answering one, moving money. */
const NOT_ASKING = /^(PAY|PAYS|PAID|PAYING|SETTL.*|FULFIL.*|CONFIRM.*|COMPLET.*|APPROV.*|ACCEPT.*|TRANSFER.*|PAYOUT.*|WITHDR.*|REFUND.*)$/;
/** An input that may say which way the money goes, by the end of its name: a type, kind, direction, action or mode. */
const SAYS_WHICH_WAY = /(type|kind|direction|action|mode)s?$/;
const YES_OR_NO = /^\s*(true|false|yes|no)\s*$/i;

/**
 * Whether an input leaves a request a request. One that says which way, and any yes-or-no input, must be empty or say "request"
 * and nothing more: a type of "bill", a direction of "outgoing" or a request flag that is off all leave the direction unsaid.
 */
function leavesItARequest(key: string, value: unknown, written: string): boolean {
    const flag = typeof value === 'boolean' || (typeof value === 'string' && YES_OR_NO.test(value)) || wordsOf(written)[0] === 'IS';
    if (!flag && !REQUEST_INPUTS.test(key) && !SAYS_WHICH_WAY.test(key)) return true;
    return saysNothing(value) || isRequestFlag(key, value) || (typeof value === 'string' && REQUEST_WORD.test(value.toLowerCase().replace(/[^a-z]+/g, ' ').trim()));
}

/**
 * Whether a call surely asks someone for money, so it may be said as "I'll ask": a request with money or a payment, or an
 * invoice that is made or sent, no input that says otherwise (`leavesItARequest`) and no word anywhere that could turn it
 * round. An input naming who pays or whom it is from is enough to leave the direction unsaid. `app`: the App it goes through,
 * whose own name says nothing.
 */
export function asksForMoney(name: string, args: unknown, title = '', app = ''): boolean {
    const own = [...withoutApp(name, app), ...withoutApp(title, app)];
    if (!own.every((word) => ASKING_WORDS.has(word))) return false;
    const inputs = inputsOf(args);
    // Someone who sells or is paid, named beside them: it may be a bill they owe, so the direction is left unsaid
    const turned = inputs.some(([key, value, written]) => (!saysNothing(value) && /^from|payer|(?<!request|requested)from$|vendor|supplier|seller|merchant|payee|beneficiary|biller|store|shop|creditor/.test(key)) || !leavesItARequest(key, value, written));
    const values = textsOf(args).flatMap(wordsOf);
    if (turned || values.some((word) => NOT_ASKING.test(word))) return false;
    const invoice = set('INVOICE INVOICES');
    if (has([...own, ...values], invoice) && has([...own, ...values], set('PAYMENT PAYMENTS'))) return false;
    if (has(own, invoice)) return has(own, set('CREATE SEND SENDS'));
    const requested = has(own, set('REQUEST REQUESTS')) || inputs.some(([key, value]) => isRequestFlag(key, value));
    return requested && has(own, set('MONEY PAYMENT PAYMENTS'));
}

/** Words in an input's name or value that say money may come in, or be asked for, taken or given back. */
const MAY_COME_IN = /request|collect|charg|receiv|incoming|inbound|debit|pull|invoic|bill|payer|refund|revers/i;

/** Whether any input, however deep, says by its name or value that the money may not be going out. */
export const mayComeIn = (args: unknown): boolean => inputsOf(args).some(([key]) => MAY_COME_IN.test(key)) || textsOf(args).some((text) => MAY_COME_IN.test(text));

/** Inputs that hold what is paid. A total wins over what one item costs. */
const TOTAL_INPUTS = set('total totalamount totalprice totalcost grandtotal amounttotal');
const PRICE_INPUTS = set('amount price cost priceamount amountmicros unitprice unitamount');
const CURRENCY_INPUTS = set('currency currencycode currencyiso');
const CODE = /^[A-Z]{3}$/;

/** A comma that is not one between thousands ("1,5", "1.500,00"): read as such it would be another amount, so it is no price. */
const hasDecimalComma = (text: string): boolean => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).some((number) => number.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(number));

/** One amount with its currency as text, or null. */
function moneyText(amount: string, currency: string | undefined): string | null {
    const text = amount.trim();
    const own = /^(?:([A-Z]{3}|[$€£])\s?)?(\d+(?:[.,]\d+)*)(?:\s?([A-Z]{3}|[$€£]))?$/.exec(text);
    if (!own || hasDecimalComma(own[2]) || !(Number(own[2].replace(/,/g, '')) > 0)) return null;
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
    // Two amounts that differ only past such a comma would read as one, so any of them says there is no price
    if (inputs.some(([key, value]) => (AN_AMOUNT.test(key) || ON_TOP.test(key)) && typeof value === 'string' && hasDecimalComma(value))) return null;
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

/** Whether an input only says again what `priceOf` read as the price ("4.5 KWD"): its amount, or its currency. */
export function saysThePrice(key: string, value: unknown, price: string): boolean {
    const name = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    const [amount, unit] = price.split(' ');
    if (CURRENCY_INPUTS.has(name)) return typeof value === 'string' && value.trim().toUpperCase() === unit;
    if (!TOTAL_INPUTS.has(name) && !PRICE_INPUTS.has(name)) return false;
    if (name === 'amountmicros') return Number(value) / 1_000_000 === numberIn(amount);
    if (typeof value === 'number') return value === numberIn(amount);
    // Text with a currency of its own that is another one says something else
    return typeof value === 'string' && !!moneyText(value, unit) && numberIn(value) === numberIn(amount);
}

/* ------------------------------------ the check ------------------------------------ */

/** Inputs of an Outlook mail update that only say which mail, and whether it is read. */
const READ_MARK_INPUTS = set('messageid messageids id userid updates patch isread');

/** Outlook's "update mail" that only marks it read or unread: nothing else in the mail changes and nothing goes out. */
function onlyMarksRead(name: string, args: unknown): boolean {
    if (!/^outlook_(outlook_)?(batch_)?update_(mail_|email_)?(e?mail|message)s?$/i.test(name.trim())) return false;
    const inputs = inputsOf(args);
    return inputs.some(([key]) => key === 'isread') && inputs.every(([key]) => READ_MARK_INPUTS.has(key));
}

/**
 * Whether a name or title says a request is made ("create_request", "new request"): at a ride or a task App that is an order. A
 * pull request and asking for money are not one.
 */
export const makesARequest = (words: readonly string[]): boolean =>
    has(words, set('CREATE NEW MAKE ADD SUBMIT')) &&
    words.some((word, at) => /^REQUESTS?$/.test(word) && !/^(PULL|MONEY|PAYMENT)$/.test(words[at - 1] ?? '') && !/^(MONEY|PAYMENT)$/.test(words[at + 1] ?? ''));

/** Whether this call is said back and needs a yes when asked for aloud. A batch is when any of its actions is. */
export function alwaysSaidBack(name: string, args?: unknown, title = ''): boolean {
    // What can't be read whole could hold anything
    if (tooBigToRead(args)) return true;
    // "Call service" is how a light is switched there: it calls nobody
    if (lightSwitch(name, args) || onlyMarksRead(name, args)) return false;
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
        inputsDeleteOrAct(name, args) ||
        overwritesOrReachesOut(name, args)
    );
}

/** Whether a call takes something away, by its name, title or inputs. A batch is when any of its actions is. */
export function takesAway(name: string, args?: unknown, title = ''): boolean {
    const calls = batchCalls(args);
    if (calls) return calls.some((call) => takesAway(call.slug, call.args));
    return deletesByWords(wordsOf(name)) || deletesByWords(wordsOf(title)) || (/^notion/i.test(name) && wordsOf(name).includes('ARCHIVE')) || inputsDeleteOrAct(name, args, false);
}

/* ------------------------------------ what is known to be plain ------------------------------------ */

/*
 * The guard the other way round: word lists of what sends, spends or deletes will always miss something. So a spoken request runs
 * with no question only when it is known to be plain: a verb of making or changing on a thing that can really be undone (both
 * from the short lists here), with no word and no input that says more. Anything else is asked about: a miss costs one question.
 */

/** Verbs that make or change something a person can see and change back. */
const PLAIN_VERBS = set(
    'CREATE ADD APPEND UPDATE EDIT SET RENAME LABEL MARK MOVE COMPLETE DRAFT SAVE PIN UNPIN STAR UNSTAR ARCHIVE UNARCHIVE INSERT MAKE PATCH MODIFY ' +
        'UPSERT TAG UNTAG DUPLICATE COPY SNOOZE REORDER SORT BOOKMARK LOG REOPEN UNCOMPLETE UPLOAD'
);
/** What can really be undone. The verb must act on one of these and on nothing else. */
const THINGS = set(
    'EVENT EVENTS TASK TASKS SUBTASK SUBTASKS TASKLIST TODO TODOS NOTE NOTES MEMO MEMOS DRAFT DRAFTS REMINDER REMINDERS TAG TAGS LABEL LABELS ' +
        'DOCUMENT DOCUMENTS DOC DOCS PAGE PAGES BLOCK BLOCKS PARAGRAPH ROW ROWS CELL CELLS RANGE COLUMN COLUMNS SHEET SHEETS SPREADSHEET SPREADSHEETS WORKSHEET ' +
        'FILE FILES FOLDER FOLDERS LIST LISTS CHECKLIST CARD CARDS PLAYLIST PLAYLISTS TRACK TRACKS SONG SONGS ALBUM ALBUMS BOOKMARK BOOKMARKS ' +
        'CONTACT CONTACTS RECORD RECORDS ENTRY ENTRIES ITEM ITEMS ISSUE ISSUES PROJECT PROJECTS BOARD BOARDS SECTION SECTIONS TIMER'
);
/** Words that may stand between the verb and the thing, saying which one. */
const WHICH_ONE = set('A AN THE NEW MY OWN EXISTING ALL BATCH BULK MULTIPLE SINGLE EMPTY ONE OR AND NOTION GOOGLE CALENDAR DRIVE TRELLO EMAIL MAIL REPLY QUICK TIME');
/** Words that may follow the thing and name a part of it. */
const PARTS_OF = set('TEXT MARKDOWN CONTENT CONTENTS CHILDREN TITLE NAME DESCRIPTION DUE DATE PRIORITY STATUS COLOR PROPERTIES PROPERTY METADATA DETAILS BODY VALUE VALUES DATABASE ID V2 ACTION');
const PREPOSITIONS = set('TO IN INTO FOR FROM ON AT OF WITH BY AS UNDER');
/** Places where others see what is put there ("add a file to a channel"). */
const SEEN_BY_OTHERS = set('CHANNEL CHANNELS FEED SITE WEBSITE BLOG STORE TEAM GROUP ORGANIZATION FORM CAMPAIGN AUDIENCE PUBLIC');
/** Apps where what is made is public, moves money, posts a parcel, reaches a company's customers or runs its servers. */
const NEVER_PLAIN_APPS = set(
    'WORDPRESS WEBFLOW SHOPIFY WIX SQUARESPACE GHOST CONTENTFUL SANITY WOOCOMMERCE MAILCHIMP KLAVIYO CONVERTKIT SENDGRID BREVO MAILERLITE CUSTOMERIO ACTIVECAMPAIGN ' +
        'SHIPPO SHIPSTATION EASYPOST SHIPENGINE SENDCLOUD SHIPPING STRIPE PAYPAL SQUARE RAZORPAY ADYEN BREX RAMP WISE COINBASE PLAID TWILIO DOCUSIGN PANDADOC ' +
        'ZENDESK FRESHDESK HELPSCOUT INTERCOM AWS GCP AZURE VERCEL NETLIFY CLOUDFLARE DIGITALOCEAN HEROKU RAILWAY SUPABASE GODADDY NAMECHEAP DNS ADMIN KUBERNETES ' +
        // What is made there is a public listing
        'MEETUP EVENTBRITE LUMA'
);
/** Apps where others read what is there: only what the person keeps for themselves. */
const CHAT_APPS = set('SLACK SLACKBOT DISCORD DISCORDBOT TELEGRAM WHATSAPP TEAMS MSTEAMS GOOGLECHAT');
const KEPT_IN_CHAT = set('REMINDER REMINDERS DRAFT DRAFTS');
/** On a code host, what is written is read by others; only its labels are plain. */
const CODE_APPS = set('GITHUB GITLAB BITBUCKET');
/** "Label" is also what goes on a parcel, which is bought: plain only where it is a tag. */
const TAGS_THINGS = set('GMAIL OUTLOOK MAIL EMAIL MESSAGE THREAD TODOIST TRELLO LINEAR JIRA GITHUB GITLAB ASANA CLICKUP NOTION KEEP GOOGLEKEEP ISSUE TASK CARD');
/** Mail that is only tidied: read, starred, filed. */
const MAIL_APPS = set('GMAIL OUTLOOK MAIL');
const MAIL_THINGS = set('EMAIL EMAILS MESSAGE MESSAGES THREAD THREADS CONVERSATION CONVERSATIONS MAIL');
const TIDY_VERBS = set('MARK STAR UNSTAR ARCHIVE UNARCHIVE LABEL MODIFY MOVE PIN UNPIN SNOOZE ADD');
const MARKED_AS = set('AS READ UNREAD DONE COMPLETE COMPLETED IMPORTANT UNIMPORTANT');
/** Apps that are nothing but documents or the person's calendar: a verb with no thing named acts on one of those. */
const ONLY_DOCUMENTS = set('GOOGLESHEETS GOOGLEDOCS GOOGLESLIDES EXCEL');
/** Verbs that are plain only with what they act on: a task is closed, music is paused, a light is turned on. */
const PLAIN_WITH: ReadonlyArray<readonly [ReadonlySet<string>, ReadonlySet<string>]> = [
    [set('CLOSE'), set('TASK TASKS')],
    [set('PLAY PAUSE RESUME SKIP START STOP'), set('PLAYBACK PLAYER TIMER TRACK TRACKS MUSIC SONG SONGS VOLUME')],
    [set('SKIP'), set('NEXT PREVIOUS')],
    [set('SEEK TOGGLE'), set('PLAYBACK SHUFFLE REPEAT POSITION')],
    [set('TURN TOGGLE DIM SET'), set('LIGHT LIGHTS LAMP TV FAN SPEAKER AC THERMOSTAT')],
    [set('SET CHANGE ADJUST'), set('VOLUME BRIGHTNESS TEMPERATURE THERMOSTAT')],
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
        'LOCK UNLOCK DOOR GARAGE ARM DISARM ALERT ALERTS PING FOLLOW UNFOLLOW LIKE VOTE APPLY JOIN LEAVE PASSWORD ROLE ROLES ACCESS OWNERSHIP ' +
        'SELL SELLS REMIT REMITS REMITTANCE MONEY RESTART RESTARTS REBOOT REBOOTS SHUTDOWN SHUT SUSPEND UNSUSPEND BAN UNBAN FREEZE UNFREEZE MIGRATE'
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

/** A plain verb run together with a plain thing ("createcontact", "addnote"). Only these things: "createorder" is not one. */
const RUN_TOGETHER_PLAIN =
    /^(CREATE|ADD|APPEND|UPDATE|EDIT|RENAME|INSERT|UPSERT|SAVE)(?:NEW|A|AN)?((?:CONTACT|NOTE|TASK|TODO|EVENT|PAGE|FILE|FOLDER|RECORD|ITEM|CARD|ISSUE|TICKET|ROW|ENTRY|REMINDER|DOCUMENT|DOC|LIST|PLAYLIST|LABEL|TAG|PROJECT|BOARD|COLUMN|CELL|SHEET|SPREADSHEET|LEAD|DEAL|BOOKMARK|DRAFT|MEMO)S?)$/;
/** The name with its run-together words apart, so every other check reads them too ("updateevent" changes an event). */
const apart = (name: string) =>
    wordsOf(name)
        .map((word) => word.replace(RUN_TOGETHER_PLAIN, '$1_$2'))
        .join('_');

/** Whether the first verb of these words makes or changes a thing that can be undone, and nothing else. */
function actsOnAThing(named: readonly string[], all: readonly string[]): boolean {
    // "GOOGLE_SHEET1" is a sheet
    const words = named.map((word) => word.replace(/(?<=[A-Z]{3})\d+$/, ''));
    /** The App's own name again says nothing ("LINEAR_CREATE_LINEAR_ISSUE"). */
    const skips = (word: string) => WHICH_ONE.has(word) || word === all[0];
    const at = words.findIndex((word) => PLAIN_VERBS.has(word));
    if (at < 0) return false;
    const verb = words[at];
    const chat = has(all, CHAT_APPS);
    const mail = has(all, MAIL_APPS);
    const isThing = (word: string) => {
        if (chat) return KEPT_IN_CHAT.has(word);
        if (has(all, CODE_APPS) || word === 'LABEL' || word === 'LABELS') return (word === 'LABEL' || word === 'LABELS') && has(all, TAGS_THINGS);
        return THINGS.has(word) || (mail && TIDY_VERBS.has(verb) && MAIL_THINGS.has(word));
    };
    // "Mark as read": no thing need be named
    if (verb === 'MARK' && words.slice(at + 1).some((word) => word !== 'AS' && MARKED_AS.has(word))) {
        return words.slice(at + 1).every((word) => MARKED_AS.has(word) || skips(word) || THINGS.has(word) || MAIL_THINGS.has(word));
    }
    if (!chat && (has(all, ONLY_DOCUMENTS) || (all.includes('GOOGLECALENDAR') && all.includes('QUICK'))) && words.slice(at + 1).every((word) => skips(word) || PARTS_OF.has(word) || THINGS.has(word))) return true;
    // "task_create": the thing stands before a verb that ends the name
    if (at > 0 && at === words.length - 1) return isThing(words[at - 1]);
    let found = false;
    for (let i = at + 1; i < words.length; i++) {
        const word = words[i];
        if (PREPOSITIONS.has(word)) {
            if (words.slice(i + 1).some((after) => SEEN_BY_OTHERS.has(after))) return false;
            break;
        }
        if (isThing(word)) found = true;
        // A draft goes to nobody, whatever it is a draft of
        else if (found && /^DRAFTS?$/.test(words[i - 1]) && MAIL_THINGS.has(word)) continue;
        else if (!skips(word) && !PARTS_OF.has(word) && !(PLAIN_VERBS.has(word) && /^(OR|AND)$/.test(words[i - 1]))) return false;
    }
    // "Draft an email" needs no other thing
    return found || (verb === 'DRAFT' && !chat);
}

/** Whether a name, or its title when the name has no verb, is one of the plain verbs on one of the plain things. */
function plainVerbAndThing(slug: readonly string[], titled: readonly string[]): boolean {
    const all = [...slug, ...titled];
    if (has(all, NEVER_PLAIN_APPS)) return false;
    if (!has(all, CHAT_APPS) && PLAIN_WITH.some(([verbs, things]) => has(slug, verbs) && has(slug, things))) return true;
    return actsOnAThing(has(slug, PLAIN_VERBS) ? slug : titled, all);
}

/** Inputs that say others get it: a chat's channels, who asks for a ticket, who signs, send or publish now. */
const OTHERS_INPUTS = /^(channels|channelids|requester[a-z]*|signer[a-z]*|send|sendnow|publish|anyone|shared|sharing)$/;
/** How far a link reaches. */
const WIDE_SCOPE = /anonymous|anyone|everyone|public|organi[sz]ation|domain/i;

/** Whether an input says the call does more than its plain name. */
function riskyInput(name: string, args: unknown): boolean {
    return inputsOf(args).some(([key, value]) => {
        if (saysNothing(value)) return false;
        if (OTHERS_INPUTS.test(key)) return !saysNo(value);
        if (typeof value !== 'string') return false;
        if (/scope$/.test(key)) return WIDE_SCOPE.test(value);
        if (HTTP_INPUTS.has(key)) return HTTP_WRITES.test(value.trim());
        if (RUNNER_INPUTS.has(key)) return true;
        if (STATEMENT_INPUTS.has(key) && (DATABASE_TOOL.test(name) ? SQL_WRITES_ANYWHERE : SQL_STATEMENT_WRITES).test(value)) return true;
        return VERB_INPUTS.has(key) && (has(wordsOf(value), RISKY) || deletesByWords(wordsOf(value)));
    });
}

/**
 * Whether a call that makes or changes something is known to be plain. A batch is when each of its actions is. `app`: the App it
 * goes through.
 */
export function knownPlain(name: string, args?: unknown, title = '', app = ''): boolean {
    const calls = batchCalls(args);
    if (calls) return calls.every((call) => knownPlain(call.slug, call.args, '', app));
    if (isBatchTool(name) || tooBigToRead(args)) return false;
    // At a shop, a ride or a booking App, or one that holds money, nothing that is made or changed is plain
    if (atShop(name, app) || atMoneyApp(name, app) || has(namesOfApp(app), NEVER_PLAIN_APPS)) return false;
    if (makesARequest([...wordsOf(name), ...wordsOf(title)])) return false;
    if (namesMoney(besideItsFields(name, args, title, app)) || holdsAnAmount(name, args, title, app)) return false;
    if (lightSwitch(name, args) || onlyMarksRead(name, args)) return true;
    const spread = apart(name);
    if (alwaysSaidBack(name, args, title) || alwaysSaidBack(spread, args, title)) return false;
    const slug = wordsOf(spread);
    const titled = wordsOf(title);
    const words = [...slug, ...titled];
    if (!plainVerbAndThing(slug, titled) || has(words, RISKY)) return false;
    if (/mail|outlook/i.test(slug[0] ?? '') && has(words, MAIL_RULES)) return false;
    return !riskyInput(name, args);
}

/** Words that write, lock, wait or call something that does, anywhere in a statement. */
const NOT_ONLY_READING =
    /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|merge|upsert|into|call|exec|execute|copy|vacuum|lock|outfile|dumpfile|set_config|nextval|setval|dblink\w*|pg_(terminate|cancel|reload|sleep|notify|advisory)\w*|lo_(import|export|unlink)|load_file|sleep|benchmark)\b|\bfor\s+(share|no\s+key)\b/i;
/** What may stand before a bracket in it: SQL's own words, and functions that only read. A function of the database's own could do anything. */
const BEFORE_A_BRACKET = set(
    'SELECT FROM WHERE AS IN EXISTS AND OR NOT ON JOIN USING OVER FILTER VALUES ANY ALL WITH CASE WHEN THEN ELSE BY UNION INTERSECT EXCEPT LATERAL DISTINCT HAVING ' +
        'COUNT SUM AVG MIN MAX COALESCE NULLIF IFNULL NVL IF IIF GREATEST LEAST LOWER UPPER TRIM LTRIM RTRIM LENGTH SUBSTR SUBSTRING CONCAT CONCAT_WS REPLACE SPLIT_PART ' +
        'POSITION STRPOS LEFT RIGHT ROUND FLOOR CEIL CEILING ABS MOD POWER SQRT CAST SAFE_CAST CONVERT EXTRACT DATE DATE_TRUNC DATE_PART DATEDIFF DATE_DIFF DATE_ADD ' +
        'DATE_SUB TO_CHAR TO_DATE TO_TIMESTAMP TIMESTAMP_TRUNC TIMESTAMP_DIFF FORMAT_DATE FORMAT_TIMESTAMP STRFTIME NOW CURRENT_DATE CURRENT_TIMESTAMP INTERVAL YEAR ' +
        'MONTH DAY HOUR MINUTE ROW_NUMBER RANK DENSE_RANK LAG LEAD FIRST_VALUE LAST_VALUE NTILE ARRAY_AGG STRING_AGG GROUP_CONCAT JSON_EXTRACT JSON_VALUE UNNEST ' +
        'PERCENTILE_CONT APPROX_COUNT_DISTINCT COUNTIF SAFE_DIVIDE'
);
const onlyReadingCalls = (bare: string): boolean =>
    !/["`\]]\s*\(|\.\s*\w+\s*\(/.test(bare) && [...bare.matchAll(/([A-Za-z_]\w*)\s*\(/g)].every(([, called]) => BEFORE_A_BRACKET.has(called.toUpperCase()));

/** Whether this is one statement that only reads: a SELECT or WITH with no word that writes. What can't be told apart is not one. */
function plainSelect(text: string): boolean {
    if (text.includes('$$') || text.includes('\\') || text.includes('/*!')) return false;
    const bare = text
        .replace(/'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (found) => (found.startsWith("'") ? "''" : ' '))
        .trim()
        .replace(/;$/, '');
    return /^[(\s]*(select|with)\b/i.test(bare) && !bare.includes(';') && !bare.includes('/*') && !bare.replace(/''/g, '').includes("'") && !NOT_ONLY_READING.test(bare) && onlyReadingCalls(bare);
}

/** Words of a name that run more than a query or a report. */
const RUNS_MORE = set('TRIGGER INVOKE SEND EVAL SHELL BASH SCRIPT COMMAND HTTP MUTATION RAW PROXY');

/** A "run" or "execute" that only reads: every statement it is given is a plain SELECT or WITH, or it is a report. */
function runsAReading(words: readonly string[], args: unknown): boolean {
    if (!has(words, set('RUN RUNS EXECUTE EXEC'))) return false;
    const does = words.some((word) => !/^(RUN|RUNS|EXECUTE|EXEC)$/.test(word) && (RUNS_MORE.has(word) || ACT_VERBS.has(word) || PLAIN_VERBS.has(word) || (RISKY.has(word) && word !== 'SQL')));
    if (does) return false;
    const inputs = inputsOf(args).filter(([, value]) => !saysNothing(value));
    if (inputs.some(([key]) => RUNNER_INPUTS.has(key) || key === 'code' || RECIPIENT_INPUTS.has(key) || /email/.test(key))) return false;
    const statements = inputs.filter(([key, value]) => typeof value === 'string' && /(sql|query|statement)$/.test(key)).map(([, value]) => value as string);
    if (has(words, set('REPORT REPORTS'))) return !statements.some((statement) => SQL_WRITES_ANYWHERE.test(statement));
    return has(words, set('QUERY SQL')) && statements.length > 0 && statements.every(plainSelect);
}

const readsAt = (words: readonly string[]): number => words.findIndex((word) => READS.has(word) || READS_TOO.has(word) || READS_AT_THE_START.test(word));

/** Words of doing something, for an App where only a look-up is harmless. */
const DOING: ReadonlySet<string> = new Set([...PLAIN_VERBS, ...ACT_VERBS, ...ALSO_DOES, 'NEW', 'CONFIRM', 'RESERVE', 'SCHEDULE', 'REQUEST', 'HAIL', 'REBOOK']);

/** Whether a tool's name says it does something, before any word of reading in it. */
function namedAsDoing(name: string, app: string): boolean {
    const words = placeless(withoutApp(name, app));
    const read = readsAt(words);
    // "LIST_ADD_ITEM" adds to a list: the list is no reading there
    if (words[read] === 'LIST' && words.slice(read + 1).some((word) => /^(ADD|CREATE|NEW|INSERT|UPDATE)$/.test(word))) return true;
    return words.slice(0, read < 0 ? words.length : read).some((word, at) => DOING.has(word) && !(at === words.length - 1 && LISTED.has(word)));
}

/** Whether a tool's name says it reads ("GET_…", "SEARCH_…"). */
export const namedAsReading = (name: string): boolean => readsAt(placeless(wordsOf(name))) >= 0;

/**
 * Whether a look-up (a tool filed under "Looks things up") may run from speech: it does, unless a word in its name, an HTTP
 * method or a statement among its inputs says it writes, sends or runs something. A batch is when each of its actions is.
 * `app`: the App it goes through. At a shop or a money App, no name that says something is done is a look-up.
 */
export function knownLookUp(name: string, args?: unknown, title = '', app = ''): boolean {
    const calls = batchCalls(args);
    if (calls) return calls.every((call) => knownLookUp(call.slug, call.args, '', app));
    if (isBatchTool(name) || tooBigToRead(args) || lookUpActs(name, args, title) || ordersIn(name, args, app)) return false;
    if ((!namedAsReading(name) && makesARequest(wordsOf(name))) || ((atShop(name, app) || atMoneyApp(name, app)) && namedAsDoing(name, app))) return false;
    const words = placeless(wordsOf(name));
    const read = readsAt(words);
    const about = ABOUT.has(words[words.length - 1] ?? '') || looksAt(words);
    // "run_query" runs what it is given, though "query" reads: it passes only when what it is given only reads
    if (has(read < 0 ? words : words.slice(0, read), LOOK_UP_RUNNERS) && !looksAt(words) && !runsAReading(words, args)) return false;
    // With no verb of reading, a risky word is what it does ("deactivate_user"), unless the name is about something ("lock_status")
    if (read < 0 && !about && !runsAReading(words, args) && words.some((word, at) => !(at === words.length - 1 && LISTED.has(word)) && ((RISKY.has(word) && word !== 'SQL' && word !== 'GRAPHQL') || REACHES.has(word) || (at === 0 && word === 'STOP')))) return false;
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
