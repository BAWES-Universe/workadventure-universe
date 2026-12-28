/**
 * "Pay or delete for good": a call that pays (money leaves a card, or credits or a plan are bought) or deletes for good (the App can't
 * bring it back) only ever runs on the tap of the person whose App it is. Never Right away, never a typed or spoken yes, never "allow
 * more", also in a goal.
 *
 * Orbit says which tools those are (`tap` on a tool). This is Orbit's name rule (lib/app-actions/tap.ts there, keep them the same), only
 * for an action Orbit sent no row for: one past the first 500, or one the App's list does not have yet.
 */

const words = (text: string): Set<string> => new Set(text.split(' '));

const DELETES = words('DELETE DELETES DESTROY DESTROYS PURGE PURGES ERASE ERASES WIPE WIPES REMOVE REMOVES TRUNCATE TRUNCATES DELETEPERMANENTLY');
const PAYS = words(
    'PAY PAYS BUY BUYS PURCHASE PURCHASES PAYMENT PAYMENTS PAYOUT PAYOUTS REFUND REFUNDS WITHDRAW WITHDRAWS WITHDRAWAL WITHDRAWALS TRANSFER TRANSFERS CHECKOUT CHECKOUTS SUBSCRIBE SUBSCRIBES TOPUP TOPUPS CHARGE TRADE TRADES SWAP SWAPS DEPOSIT DEPOSITS DONATE'
);
const PAYS_FOR_SURE = words('PAY PAYS BUY BUYS PURCHASE TOPUP WITHDRAW DONATE');
/** These pay only with a word for making one: "CREATE_ORDER" buys, "UPDATE_ORDER" does not. */
const BUYING_VERBS = words('CREATE CREATES PLACE PLACES SUBMIT SUBMITS CONFIRM CONFIRMS CAPTURE CAPTURES UPGRADE UPGRADES');
const BOUGHT = words('ORDER ORDERS CHARGE CHARGES SUBSCRIPTION SUBSCRIPTIONS CREDITS');
const READS = words('GET GETS LIST LISTS SEARCH FETCH FIND RETRIEVE READ VIEW DESCRIBE CHECK QUERY COUNT LOOKUP SHOW DOWNLOAD EXPORT');
const SENDS = words('SEND SENDS REPLY REPLIES FORWARD FORWARDS PUBLISH PUBLISHES SHARE SHARES INVITE INVITES POST TWEET');

/** What "DROP" loses for good when it is one of these. */
const DATA = words('TABLE TABLES DATABASE DATABASES DB SCHEMA SCHEMAS COLLECTION COLLECTIONS INDEX INDEXES COLUMN COLUMNS VIEW BUCKET KEYSPACE PARTITION NAMESPACE');
/** Money, and things that are money: sending or adding one is paying. */
const MONEY = words('MONEY FUNDS CRYPTO ETH BTC SOL USDC USDT SATS COINS TOKENS TOKEN TRANSACTION GIFT BALANCE CREDITS');
const NOT_MONEY_TOKEN = words('VERIFICATION ACCESS AUTH RESET PUSH DEVICE API REFRESH');
const RENEWABLE = words('DOMAIN DOMAINS SUBSCRIPTION SUBSCRIPTIONS PLAN LICENSE LICENCE MEMBERSHIP');
const BOOKED = words('FLIGHT FLIGHTS HOTEL HOTELS RIDE');
/** Following something is not paying for it. */
const FOLLOWED = words(
    'WEBHOOK WEBHOOKS TOPIC TOPICS THREAD THREADS CHANNEL CHANNELS EVENT EVENTS ISSUE ISSUES NOTIFICATION NOTIFICATIONS FEED MAILING LIST STREAM REPOSITORY REPO CALENDAR'
);
/** What "remove" takes off and can put back: a tag, a member, a reaction, a picture's background. Delete is never one of these. */
const PUT_BACK = words(
    'BACKGROUND BG TAG TAGS MEMBER MEMBERS REACTION REACTIONS LABEL LABELS ASSIGNEE ASSIGNEES COLLABORATOR COLLABORATORS FOLLOWER FOLLOWERS SUBSCRIBER SUBSCRIBERS WATCHER WATCHERS STAR VOTE BOOKMARK PIN FAVORITE FAVORITES FAVOURITE LIKE FILTER FILTERS PARTICIPANT PARTICIPANTS'
);
/** What lives on once taken from where it was: a person from a team, a task from a list. Anything else taken "from" somewhere may be gone. */
const LIVES_ON = words(
    'USER USERS PERSON PEOPLE CONTACT CONTACTS GUEST GUESTS ATTENDEE ATTENDEES INVITEE INVITEES REVIEWER REVIEWERS ADMIN ADMINS OWNER OWNERS TASK TASKS ISSUE ISSUES PRODUCT PRODUCTS TRACK TRACKS SONG SONGS VIDEO VIDEOS PROJECT PROJECTS'
);
/** Places that only point at things: taken out of one, the thing is still there. */
const POINTS_AT = words('CART PLAYLIST QUEUE WATCHLIST COLLECTION FAVORITES FAVOURITES');
/** What is kept nowhere else: taken from anywhere, it is gone. */
const KEPT_HERE = words('ROW ROWS RECORD RECORDS OBJECT OBJECTS FILE FILES MESSAGE MESSAGES COMMENT COMMENTS ENTRY ENTRIES DOCUMENT DOCUMENTS DATA VECTOR VECTORS KEY KEYS');
const HOLDS_DATA = words('TABLE TABLES DATABASE DATABASES DB BUCKET STORAGE');
const PAYROLL = words('PAYROLL PAYROLLS');
const PAYROLL_VERBS = words('RUN RUNS CREATE CREATES SUBMIT SUBMITS APPROVE PROCESS EXECUTE START');
/** A word before "MCP" that says what is done: then nothing before it is only the App's name. */
const DOING = words('REFUND TRANSFER CHECKOUT SUBSCRIBE CHARGE TRADE SWAP DEPOSIT DROP SEND SENDS WIRE ADD LOAD FUND RENEW BOOK UPGRADE EMPTY RUN');

/** Whether "remove" only takes something off that can be put back. `rest` is what follows the word, or what is before it when nothing does. */
function putBack(rest: readonly string[]): boolean {
    const from = rest.indexOf('FROM');
    const what = (from < 0 ? rest : rest.slice(0, from)).filter((word) => word !== 'ID' && word !== 'IDS');
    const by = what.findIndex((word) => word === 'BY' || word === 'FOR' || word === 'WITH' || word === 'WHERE' || word === 'MATCHING');
    const head = (by < 0 ? what : what.slice(0, by)).at(-1);
    if (head && PUT_BACK.has(head)) return true;
    if (from < 0) return false;
    const place = rest.slice(from + 1);
    if (place.some((word) => HOLDS_DATA.has(word)) || (head && KEPT_HERE.has(head))) return false;
    return (!!head && LIVES_ON.has(head)) || place.some((word) => POINTS_AT.has(word));
}

/** Words of a tool's name, camelCase split ("deleteFile" is DELETE, FILE). */
const nameWords = (name: string): string[] =>
    name
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
        .toUpperCase()
        .split(/[^A-Z0-9]+/)
        .filter(Boolean);

/**
 * The words of what the tool does: an App's own "..._MCP_" name left out, and two-word ways of saying a thing read as the one word
 * the lists know.
 */
function actionWords(name: string): string[] {
    let list = nameWords(name);

    const joined: string[] = [];
    for (let at = 0; at < list.length; at += 1) {
        const two = `${list[at]} ${list[at + 1]}`;
        if (two === 'TOP UP') joined.push('TOPUP');
        else if (two === 'CHECK OUT') joined.push('CHECKOUT');
        else {
            joined.push(list[at]!);
            continue;
        }
        at += 1;
    }

    const mcp = joined.indexOf('MCP');
    const does = (word: string) => [DELETES, PAYS_FOR_SURE, BUYING_VERBS, READS, DOING].some((set) => set.has(word));
    if (mcp >= 0 && mcp < joined.length - 1 && !joined.slice(0, mcp).some(does)) joined.splice(0, mcp + 1);
    const has = (set: ReadonlySet<string>) => joined.some((word) => set.has(word));
    return joined.map((word, at) => {
        const rest = joined.slice(at + 1);
        const then = (set: ReadonlySet<string>) => rest.some((next) => set.has(next));
        if (word === 'DROP' && then(DATA)) return 'DELETE';
        // Checking out a branch is not a purchase
        if (word === 'CHECKOUT' && then(words('BRANCH REF COMMIT TAG FILE FILES'))) return 'SWITCH';
        if ((word === 'SEND' || word === 'SENDS' || word === 'WIRE') && then(MONEY) && !(then(words('TOKEN TOKENS')) && has(NOT_MONEY_TOKEN))) return 'PAY';
        if ((word === 'ADD' || word === 'LOAD' || (word === 'FUND' && at === 0)) && (word === 'FUND' || then(words('CREDITS FUNDS BALANCE MONEY')))) return 'PAY';
        if (word === 'RENEW' && then(RENEWABLE)) return 'PAY';
        if (PAYROLL_VERBS.has(word) && has(PAYROLL) && !has(words('IMPORT IMPORTS REPORT REPORTS'))) return 'PAY';
        if (word === 'BOOK' && then(BOOKED)) return 'PAY';
        if (word === 'UPGRADE' && then(words('PLAN'))) return 'PAY';
        if ((word === 'SUBSCRIBE' || word === 'SUBSCRIBES' || word === 'SUBSCRIPTION' || word === 'SUBSCRIPTIONS') && has(FOLLOWED)) return 'FOLLOW';
        if ((word === 'SWAP' || word === 'SWAPS') && then(words('COLUMN COLUMNS ROW ROWS SLIDE SLIDES PAGE PAGES'))) return 'MOVE';
        // "Remove a tag", "remove a file from a folder": it can be put back. Out of the trash, it can't
        if ((word === 'REMOVE' || word === 'REMOVES') && !has(words('TRASH')) && putBack(rest.length > 0 ? rest : joined.slice(Math.max(0, at - 1), at))) return 'TAKE';
        return word;
    });
}

/** A look-up by its name ("LIST_DELETED_FILES", "GOOGLE_CALENDAR_GET_PAYMENT"): the read verb comes before any paying or deleting word. */
function readsByName(list: readonly string[]): boolean {
    if (list.includes('AND') || list.includes('THEN')) return false;
    for (const word of list) {
        if (READS.has(word)) return true;
        if (DELETES.has(word) || PAYS.has(word) || BUYING_VERBS.has(word)) return false;
    }
    return false;
}

/** A link or page someone else pays on ("CREATE_PAYMENT_LINK"): asking to be paid, not paying. Completing a checkout session is paying. */
const asksToBePaid = (list: readonly string[]): boolean =>
    list.some((word) => word === 'PAYMENT' || word === 'CHECKOUT') &&
    list.some((word) => word === 'LINK' || word === 'PAGE' || word === 'SESSION' || word === 'URL') &&
    !list.some((word) => DELETES.has(word) || /^(COMPLETE|CONFIRM|CAPTURE|SUBMIT|EXECUTE|PROCESS|APPROVE|FINALI[SZ]E|PAY|PAYS)$/.test(word));

/** Trash and labels can be brought back: "Change things", not deleting for good. */
function takesBack(list: readonly string[]): boolean {
    if (list.some((word) => SENDS.has(word) || PAYS.has(word))) return false;
    if (list.includes('LABEL') || list.includes('LABELS')) return true;
    return (
        list.includes('TRASH') &&
        !list.some((word) => word === 'EMPTY' || word === 'DELETE' || word === 'DELETES' || word === 'PURGE' || word === 'PERMANENTLY' || word === 'REMOVE' || word === 'REMOVES')
    );
}

export function paysOrDeletesByName(name: string): boolean {
    const list = actionWords(name);
    if (list.includes('TRASH') && list.includes('EMPTY')) return true;
    if (readsByName(list)) return false;
    if (takesBack(list) || asksToBePaid(list)) return false;
    if (list.some((word) => DELETES.has(word) || PAYS.has(word))) return true;
    return list.some((word) => BUYING_VERBS.has(word)) && list.some((word) => BOUGHT.has(word));
}
