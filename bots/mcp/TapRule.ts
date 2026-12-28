/**
 * "Pay or delete for good": a call that pays (money leaves a card, or credits or a plan are bought) or deletes for good (the App can't
 * bring it back) only ever runs on the tap of the person whose App it is. Never Right away, never a typed or spoken yes, never "allow
 * more", also in a goal.
 *
 * Orbit says which tools those are (`tap` on a tool). This is Orbit's name rule (lib/app-actions/tap.ts there, keep them the same), only
 * for an action Orbit sent no row for: one past the first 500, or one the App's list does not have yet.
 */

const words = (text: string): Set<string> => new Set(text.split(' '));

const DELETES = words('DELETE DELETES DESTROY DESTROYS PURGE PURGES ERASE ERASES WIPE WIPES REMOVE REMOVES');
const PAYS = words(
    'PAY PAYS BUY BUYS PURCHASE PURCHASES PAYMENT PAYMENTS PAYOUT PAYOUTS REFUND REFUNDS WITHDRAW WITHDRAWS WITHDRAWAL WITHDRAWALS TRANSFER TRANSFERS CHECKOUT CHECKOUTS SUBSCRIBE SUBSCRIBES TOPUP TOPUPS CHARGE'
);
/** These pay only with a word for making one: "CREATE_ORDER" buys, "UPDATE_ORDER" does not. */
const BUYING_VERBS = words('CREATE CREATES PLACE PLACES SUBMIT SUBMITS CONFIRM CONFIRMS CAPTURE CAPTURES UPGRADE UPGRADES');
const BOUGHT = words('ORDER ORDERS CHARGE CHARGES SUBSCRIPTION SUBSCRIPTIONS PLAN CREDITS');
const READS = words('GET GETS LIST LISTS SEARCH FETCH FIND RETRIEVE READ VIEW DESCRIBE CHECK QUERY COUNT LOOKUP SHOW DOWNLOAD EXPORT');
const SENDS = words('SEND SENDS REPLY REPLIES FORWARD FORWARDS PUBLISH PUBLISHES SHARE SHARES INVITE INVITES POST TWEET');

const nameWords = (name: string): string[] =>
    name
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
        .toUpperCase()
        .split(/[^A-Z0-9]+/)
        .filter(Boolean);

/** A look-up by its name: the read verb comes before any paying or deleting word. */
function readsByName(list: readonly string[]): boolean {
    if (list.includes('AND') || list.includes('THEN')) return false;
    for (const word of list) {
        if (READS.has(word)) return true;
        if (DELETES.has(word) || PAYS.has(word) || BUYING_VERBS.has(word)) return false;
    }
    return false;
}

/** Trash and labels can be brought back. */
function takesBack(list: readonly string[]): boolean {
    if (list.some((word) => SENDS.has(word) || PAYS.has(word))) return false;
    if (list.includes('LABEL') || list.includes('LABELS')) return true;
    return list.includes('TRASH') && !list.some((word) => word === 'EMPTY' || word === 'DELETE' || word === 'DELETES' || word === 'PURGE' || word === 'PERMANENTLY');
}

/** A link or page someone else pays on: asking to be paid, not paying. */
const asksToBePaid = (list: readonly string[]): boolean =>
    list.some((word) => word === 'PAYMENT' || word === 'CHECKOUT') &&
    list.some((word) => word === 'LINK' || word === 'PAGE' || word === 'SESSION' || word === 'URL') &&
    !list.some((word) => DELETES.has(word));

export function paysOrDeletesByName(name: string): boolean {
    const list = nameWords(name);
    if (list.includes('TRASH') && list.includes('EMPTY')) return true;
    if (readsByName(list)) return false;
    if (takesBack(list) || asksToBePaid(list)) return false;
    if (list.some((word) => DELETES.has(word) || PAYS.has(word) || word === 'DELETEPERMANENTLY')) return true;
    return list.some((word) => BUYING_VERBS.has(word)) && list.some((word) => BOUGHT.has(word));
}
