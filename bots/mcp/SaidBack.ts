/**
 * What a spoken request is always said back for and needs a yes to, whatever the settings say (the voice rule of 24 Dec 2026):
 * it sends something to someone, posts or publishes, spends money, or deletes. A provider may file such a call under "Makes new
 * things" or "Changes things", so it is read from the call's name, its title and its inputs. When in doubt it asks: a false match
 * only means a question. It says nothing about typed requests or look-ups, which never come here to be held.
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

/** Every input of a call, nested ones and those written as JSON text included: its name (lower case, letters and digits only) and value. */
function inputsOf(value: unknown, key = '', depth = 0, found: Array<[string, unknown]> = []): Array<[string, unknown]> {
    if (key) found.push([key, value]);
    if (depth > 8) return found;
    if (typeof value === 'string' && /^\s*[[{]/.test(value)) {
        try {
            return inputsOf(JSON.parse(value), '', depth + 1, found);
        } catch {
            return found;
        }
    }
    if (Array.isArray(value)) {
        // The items of a list go by the list's name
        for (const item of value) inputsOf(item, typeof item === 'string' ? key : '', depth + 1, found);
    } else if (value && typeof value === 'object') {
        for (const [name, inner] of Object.entries(value)) inputsOf(inner, name.toLowerCase().replace(/[^a-z0-9]/g, ''), depth + 1, found);
    }
    return found;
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
    return inputs.some(([key, value]) => {
        if (typeof value === 'string' && AT_SOMEONE.test(value)) return true;
        if (saysNothing(value)) return false;
        if (GUEST_INPUTS.has(key) || RECIPIENT_INPUTS.has(key)) return true;
        if (NOTIFY_INPUTS.has(key)) return !saysNo(value) && !tellsNobody;
        if (PUBLIC_FLAGS.has(key)) return !saysNo(value);
        if (PRIVATE_FLAGS.has(key)) return value === false || value === 'false';
        if (typeof value !== 'string') return false;
        if (AUDIENCE_INPUTS.has(key)) return /^(public|publish|published|anyone|everyone|world|unlisted|connections|send|sent)/i.test(value.trim());
        if (VERB_INPUTS.has(key)) return /^(post|put|patch|delete)$/i.test(value.trim()) || wordsOf(value).some((word) => SENDING.has(word) || SENDING_INSIDE.test(word));
        return false;
    });
}

/* ------------------------------------ spending ------------------------------------ */

/** Words that say it buys, moves money, or starts something that is billed. */
const SPENDS = set(
    'PAY PAYS PAYMENT PAYMENTS PAYOUT PAYOUTS PURCHASE PURCHASES BUY BUYS CHARGE CHARGES CHECKOUT CHECKOUTS ORDER ORDERS ' +
        'INVOICE INVOICES REFUND REFUNDS TRANSFER TRANSFERS TRANSACT TRANSACTS TRANSACTION TRANSACTIONS TRADE TRADES SWAP SWAPS ' +
        'WITHDRAW WITHDRAWS WITHDRAWAL WITHDRAWALS CAMPAIGN CAMPAIGNS SUBSCRIBE SUBSCRIPTION SUBSCRIPTIONS BOOK BOOKING BOOKINGS ' +
        'DONATE DONATION TOPUP BID ' +
        // Ads, plans, reservations, shipping labels and paid look-ups: they cost money without saying so
        'AD ADS ADSET ADGROUP GOOGLEADS METAADS BUDGET BOOST PROMOTE SPONSOR RENEW UPGRADE RESERVE RESERVATION RENT HIRE RIDE DEPOSIT ' +
        'PLEDGE TIP REDEEM SETTLE BILL SHIPMENT SHIPPING ENRICH'
);
const SPENDS_INSIDE = /PAYMENT|PAYOUT|PURCHASE|CHECKOUT|CHARGE|REFUND|INVOICE|SUBSCRIPTION|(CREATE|NEW|PLACE|SUBMIT)ORDER/;
const MONEY_INPUTS = set('amount unitamount amountmicros price priceid unitprice totalprice currency budget budgetmicros dailybudget lifetimebudget bid bidamount fee');

/** Made by a paid service: a video, a song, a picture. */
function makesPaidMedia(words: readonly string[]): boolean {
    if (has(words, set('GENERATE RENDER')) && has(words, set('VIDEO VIDEOS AVATAR SONG SONGS MUSIC IMAGE IMAGES AUDIO VOICE SPEECH POSTER POSTERS'))) return true;
    return has(words, set('CREATE MAKE')) && has(words, set('VIDEO VIDEOS AVATAR SONG SONGS MUSIC'));
}

/** Whether a call's name, title or inputs say it spends money. */
export function spendsMoney(name: string, args?: unknown, title = ''): boolean {
    const words = [...wordsOf(name), ...wordsOf(title)];
    if (has(words, SPENDS) || words.some((word) => SPENDS_INSIDE.test(word)) || makesPaidMedia(words)) return true;
    if (words.includes('DOMAIN') && words.includes('REGISTER')) return true;
    return inputsOf(args).some(([key, value]) => MONEY_INPUTS.has(key) && !saysNothing(value));
}

/* ------------------------------------ the check ------------------------------------ */

/** Whether this call is said back and needs a yes when asked for aloud. A batch is when any of its actions is. */
export function alwaysSaidBack(name: string, args?: unknown, title = ''): boolean {
    const calls = batchCalls(args);
    if (calls?.some((call) => alwaysSaidBack(call.slug, call.args))) return true;
    // The batch tool is only what is in it; one whose actions can't be read could hold anything
    if (isBatchTool(name)) return !calls && args !== undefined;
    return nameRule(name) !== null || nameRule(title) !== null || spendsMoney(name, args, title) || sendsSomething(name, title, args);
}
