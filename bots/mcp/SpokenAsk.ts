/**
 * The spoken yes for a card that waits (the voice rule of 24 Dec 2026), in a call of a direct chat and in a held turn.
 *
 * The Brick asks in words made here from the card's own facts, never by the model, so they name the action that will run: who,
 * what and price. The ask counts only once those words were heard whole, only for a plain yes that began after them, only from
 * the person asked, and once. Anything else runs nothing: it is asked once more, and the card stays to tap.
 *
 * Where the voice worker says what its speech detector (Silero) heard, the yes also needs a voice heard in it. None heard:
 * asked once more. No view of it at all: asking again would bring no more, so the person is told to tap.
 *
 * Asks are kept in memory alone: a restart forgets them, and so never approves.
 */
import { plainWords } from '../ai/ComputerTryAgain';
import { hideSecrets } from '../server/hideSecretsInChat';
import { spokenVersion } from '../voice/SpokenText';
import { argumentLines, type AskLine } from './ApprovalCard';
import { asksForMoney, buysAtAShop, isRequestFlag, mayComeIn, priceOf, saysThePrice, spendKind, spendsMoney, textsOf, tooBigToRead, withoutApp } from './SaidBack';
import { isIdInput, kindLabel, kindOfInput, saidItem, type KnownItem } from './KnownItems';
import { okAsked, saidMoney, saidSentences, type NamedLine } from './SpokenLines';

/* -------------------------------------- the question -------------------------------------- */

/** As many of a card's lines, and as long a question, as can be said and taken in. More than that is read on the card and tapped. */
const MAX_LINES = 5;
const MAX_LINE_CHARS = 200;
const MAX_QUESTION_CHARS = 400;

export interface QuestionFacts {
    toolName: string;
    title: string;
    actsAs?: string;
    /** How the question names what is done and in which App, when the title is written another way ("Exa: Search" on the card). The words only. */
    said?: { action: string; app: string };
    lines: AskLine[];
    notReviewed: boolean;
    /** What the call runs with: the price of a spend is read from these, never from the card's words. */
    args?: unknown;
    /** An Instant App: it uses their credit, and what a run costs is not known before it is done. The question says both. */
    usesCredit?: boolean;
    /** What an id of the call is called, by what its App itself answered in this chat (KnownItems.ts). Absent: ids are tapped. */
    known?: (kind: string, id: string) => KnownItem | null;
    /** The person's own time zone, when the bot knows it: an App's time in UTC or a named zone is then said on their clock. */
    timeZone?: string;
}

interface NamedIds {
    /** The card's lines that only hold ids, which the named ones replace. */
    replaced: AskLine[];
    lines: NamedLine[];
    /** One of them names who is sent to: a channel or a person, or for a reply whose message it answers. */
    someone: boolean;
}

const argsOf = (facts: Pick<QuestionFacts, 'args'>): Record<string, unknown> =>
    facts.args && typeof facts.args === 'object' && !Array.isArray(facts.args) ? (facts.args as Record<string, unknown>) : {};

/** The call's ids, each said by its name. Null when any of them has none that can be said: then the card is tapped. */
function nameIds(facts: QuestionFacts, arabic: boolean): NamedIds | null {
    const found: NamedIds = { replaced: [], lines: [], someone: false };
    const args = argsOf(facts);
    for (const [key, value] of Object.entries(args)) {
        if (!isIdInput(key, value)) continue;
        const values = [value].flat();
        const kind = kindOfInput(key, facts.toolName);
        if (!facts.known || !kind || !values.every((one) => typeof one === 'number' || (typeof one === 'string' && !/^\s*[[{]/.test(one)))) return null;
        const said: string[] = [];
        let folders = 0;
        for (const one of values as Array<string | number>) {
            // A word beside the ids ("STARRED") is said as it is
            if (!isIdInput(key, one)) {
                said.push(String(one));
                continue;
            }
            const thread = kind === 'thread' && /ts$/i.test(key);
            const item = facts.known(kind, String(one)) ?? (thread ? facts.known('message', String(one)) : null);
            if (!item) return null;
            // A reply that names nobody goes to who wrote: their address is said, and only for mail shown to have reached the person
            const name = `${facts.toolName} ${facts.title}`;
            const answering = (kind === 'thread' || kind === 'message') && /reply/i.test(name) && !/reply[_ -]?(to[_ -]?)?all/i.test(name);
            const named = othersLines(facts.lines.map((line) => ({ label: line.label ?? '', text: line.text })), facts.toolName, args).some((line) => WHO_LABEL.test(line.label));
            const address = answering && !named && item.who?.from && item.who.received ? item.who.address : undefined;
            if (address || (!isOwnSide(key, facts.toolName, true) && (kind === 'channel' || kind === 'chat' || kind === 'user' || kind === 'contact'))) found.someone = true;
            if (item.folder) folders++;
            said.push(saidItem(item, arabic, Date.now(), { address, timeZone: facts.timeZone }));
        }
        found.replaced.push(...argumentLines({ [key]: value }));
        const named = folders === said.length ? 'folder' : kind;
        found.lines.push({ kind: named, label: kindLabel(named, values.length > 1, arabic), text: said.join(arabic ? ' و ' : ' and ') });
    }
    return found;
}

export const isArabic = (words: string): boolean => /[\u0600-\u06ff]/.test(words);

/** What is said when who, what or price can't be said from the card. Nothing is armed: only a tap goes ahead. */
export const cannotSayLine = (arabic: boolean): string => (arabic ? 'أحتاج موافقتك. راجع البطاقة واضغط.' : 'I need your OK for this. Check the card and tap.');

/** What is said when their spoken yes could not be recorded: nothing runs from it. */
export const notRecordedLine = (arabic: boolean): string =>
    arabic ? 'ما قدرت أسجل موافقتك، فما سويت شيء. اضغط البطاقة بعد لحظة.' : "I couldn't record your yes, so nothing was done. Tap the card in a moment.";

const SENDS = ['send', 'sends', 'reply', 'forward', 'publish', 'share', 'invite', 'post', 'message'];
const WHO_LABEL = /\b(to|recipients?|attendees?|channel|e-?mails?|phone|users?|chat|contact)\b/i;
/** Who is paid. */
const PAID_LABEL = /\b(merchant|payee|vendor|seller|store|shop|customer|beneficiary|receiver)\b/i;

/** Words that mean the person themselves: they name nobody else. */
const THEMSELVES = /^@?(me|my|myself|self|default|primary)$/i;
/** Labels and inputs of the person's own side: what it is sent from, never who it goes to. */
const OWN_SIDE = /^(from|sender|reply[ _-]?to|my)(?![a-z])|^(from|sender|replyto)/i;

/** A mail App's `user_id` is whose mailbox it is, whatever it says; elsewhere an id there may be who it goes to. */
const isOwnSide = (key: string, toolName: string, isId: boolean): boolean => OWN_SIDE.test(key) || (/^user_?id$/i.test(key) && (!isId || /^(gmail|outlook)_/i.test(toolName)));

/**
 * The lines that can say who something goes to, or who is paid: not the person themselves ("me", "primary"), and nothing of
 * their own side of it (their mailbox, the address it is from).
 */
function othersLines<T extends { label: string; text: string }>(lines: readonly T[], toolName: string, args: Record<string, unknown>): T[] {
    const own = Object.entries(args)
        .filter(([key, value]) => isOwnSide(key, toolName, isIdInput(key, value)))
        .flatMap(([key, value]) => argumentLines({ [key]: value }));
    return lines.filter(
        (line) =>
            !OWN_SIDE.test(line.label) &&
            !own.some((one) => one.label === line.label && one.text === line.text) &&
            !line.text.replace(/[.!؟?]+$/, '').split(',').every((value) => THEMSELVES.test(value.trim()))
    );
}

/** Whether a line says who in words a person can know by ear: a name, an address, a phone number. Not a number or a code. */
function namesSomeone(line: { label: string; text: string }): boolean {
    if (!WHO_LABEL.test(line.label) && !PAID_LABEL.test(line.label)) return false;
    const text = line.text.replace(/[.!؟?]+$/, '');
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) || /^\+\d[\d\s-]{6,}$/.test(text) || (/phone/i.test(line.label) && /^\d[\d\s-]{6,}$/.test(text))) return true;
    if (!/\p{L}{2}/u.test(text)) return false;
    // "acct_1NvXy", "KW81CBKU00000000" and the like are codes
    return !/^[a-z]+_(?=[A-Za-z0-9]*[A-Z0-9])[A-Za-z0-9]{4,}$|^(?=.*\d)[A-Z0-9]{8,}$|^(?=.*\d)[0-9a-f-]{8,}$/.test(text);
}
/** A value that can't be said as it is: an address of a page, data, something cut short, or an id nobody can check by ear. */
const UNSAYABLE = /https?:\/\/|www\.|[{}[\]…]|(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{16,}/;

/**
 * Whether an action takes back what was to be sent ("cancel the scheduled send", "delete message") rather than sending: the first
 * of its words of either is one of undoing, or its name ends in one. "Send it" is then no yes to it.
 */
export function takesBack(toolName: string, title: string): boolean {
    const words = `${toolName} ${title}`.toLowerCase().split(/[^a-z]+/);
    const first = words.find((word) => UNDOING.has(word) || SENDS.includes(word) || /send|publish/.test(word));
    const name = toolName.toLowerCase().split(/[^a-z]+/).filter(Boolean);
    // "SCHEDULED_SEND_CANCEL" takes back; "REPLY_AND_DELETE" still sends
    return (!!first && UNDOING.has(first)) || (!name.includes('and') && ['cancel', 'delete', 'remove'].includes(name[name.length - 1] ?? ''));
}

/** Words of a tool's name that say a post goes to somebody, not to everyone. */
const NOT_FOR_EVERYONE = /(^|_)(dm|message|messages|direct|send|invite|invitation|comment|reply|retweet|schedule|scheduled)(_|$)/i;
/** Inputs that say the same. */
const TO_SOME_ONLY = /^(to$|recipient|participant|dm|conversation|reply_?in|quote|community|group|share_?with|container)/i;

/**
 * A new post on X or LinkedIn for everyone to read, with its words among the inputs: it goes to no one person, so the question
 * that names the App and the whole text says where it goes.
 */
function publicPost(toolName: string, args: Record<string, unknown>): boolean {
    const name = toolName.toLowerCase();
    if (!/^(twitter|linkedin)_/.test(name) || !/(^|_)(post|tweet)(_|$)/.test(name) || !/(^|_)(create|creation|publish|new)(_|$)|^twitter_(post|tweet)/.test(name)) return false;
    if (NOT_FOR_EVERYONE.test(name) || Object.keys(args).some((key) => TO_SOME_ONLY.test(key))) return false;
    // LinkedIn says who posts as a code: the person themselves is left unsaid, a company's page is for a tap
    if (typeof args.author === 'string' && !args.author.startsWith('urn:li:person:')) return false;
    return POST_WORDS.some((key) => typeof args[key] === 'string' && !!(args[key] as string).trim());
}
const POST_WORDS = ['text', 'commentary'];

/* A payment in one sentence: "I'll send 45 KWD to Noor Flowers with <App>." */

/** Labels of the line that says who is paid: money sent to someone, and a purchase (where "to" may be where it is delivered). */
const PAYEE_LABEL = /^(to|to (name|e-?mail|phone)|(recipient|payee|beneficiary|receiver|merchant|vendor|seller)( (name|e-?mail|phone))?)$/i;
const SELLER_LABEL = /^(payee|merchant|vendor|seller|store|shop)( name)?$/i;
/**
 * What may stand beside who and how much in a payment said as one sentence: words that only describe it. Any other input may
 * turn it into something else (a request, a refund, a sale), so with one the question stays the list.
 */
const BESIDE_A_PAYMENT = new Set('note notes message description reference memo fromaccount date item items'.split(' '));
const onlyDescribes = (name: string) => BESIDE_A_PAYMENT.has(name.toLowerCase().replace(/[^a-z0-9]/g, ''));
/** A company or brand page on LinkedIn, anywhere in a call: what is done as it, or to it, is for a tap. */
const COMPANY_URN = /urn:li:(organi[sz]ation(Brand)?|company):/i;
/** The words an action's name may hold and still be said as "send" or "buy". Any other (request, schedule, refund, book…) would be lost. */
const SEND_WORDS = new Set('SEND SENDS PAY PAYS PAYMENT PAYMENTS PAYOUT PAYOUTS TRANSFER TRANSFERS'.split(' '));
const BUY_WORDS = new Set('ORDER ORDERS PURCHASE PURCHASES BUY BUYS CHECKOUT'.split(' '));
const SEND_BESIDE = new Set('CREATE NEW MAKE SUBMIT A AN THE MONEY FUNDS'.split(' '));
const BUY_BESIDE = new Set('CREATE NEW MAKE SUBMIT PLACE A AN THE'.split(' '));
/** The words a request for money may hold and still be said in one sentence: an invoice is named too. */
const ASK_WORDS = new Set([...SEND_WORDS, 'REQUEST', 'REQUESTS']);
/** The only words a name and title may hold for the money to be surely going out. */
const OUT_WORDS = new Set([...SEND_WORDS, ...BUY_WORDS]);
const OUT_BESIDE = new Set([...SEND_BESIDE, ...BUY_BESIDE]);
/** Who is asked for money. */
const ASKED_LABEL = /^(to|to (name|e-?mail|phone)|request(ed)? from|(recipient|customer|requestee|debtor)( (name|e-?mail|phone))?)$/i;

/** Whether a name or title says no more than "send money" (or "buy", or "ask for money"), the App's own name aside. */
function saysOnly(name: string, app: string, verbs: ReadonlySet<string>, beside: ReadonlySet<string>): boolean {
    const words = withoutApp(name, app);
    return words.some((word) => verbs.has(word)) && words.every((word) => verbs.has(word) || beside.has(word));
}

/**
 * Whether the money surely goes out to them: only then does a question say it goes to them or is paid to them. An allow-list:
 * the name and title say no more than send, pay, transfer or buy, and no input says it may be coming in.
 */
const surelyOutgoing = (facts: Pick<QuestionFacts, 'toolName' | 'title' | 'args'>, app: string): boolean =>
    saysOnly(facts.toolName, app, OUT_WORDS, OUT_BESIDE) && saysOnly(facts.title, app, OUT_WORDS, OUT_BESIDE) && !mayComeIn(facts.args);

/** The one line that names who is paid. None when there are several, several names in it, or it is nothing a person knows by ear. */
function payeeOf<T extends { label: string; text: string }>(others: readonly T[], label: RegExp): T | undefined {
    const [line, second] = others.filter((one) => label.test(one.label));
    return line && !second && namesSomeone(line) && !/[,;،؛]/.test(line.text) ? line : undefined;
}

/**
 * Who a payment goes to and how much, from the held call: the slim bar's one line on a phone. None without one price.
 * `request`: it asks them for the money, which the bar says even where the title is cut.
 */
export function payKey(facts: Pick<QuestionFacts, 'toolName' | 'title' | 'actsAs' | 'lines' | 'args'>): { who?: string; amount: string; request?: true } | undefined {
    const app = (facts.actsAs ?? '').replace(/\s+/g, ' ').trim();
    const amount = spendKind(facts.toolName, facts.title) === 'money' ? priceOf(facts.toolName, facts.args, app) : null;
    if (!amount) return undefined;
    const atAShop = buysAtAShop(facts.toolName, facts.title);
    const lines = facts.lines.map((line) => ({ label: line.label ?? '', text: line.text.replace(/\s+/g, ' ').trim() }));
    const request = asksForMoney(facts.toolName, facts.args, facts.title, app);
    // A request names who is asked, as its question does
    const label = request ? ASKED_LABEL : atAShop ? SELLER_LABEL : PAYEE_LABEL;
    const payee = payeeOf(othersLines(lines, facts.toolName, argsOf(facts)), label);
    // The App stands in for the seller only where no line names one, sayable or not
    const seller = lines.some((line) => /\b(merchant|payee|vendor|seller|store|shop)\b/i.test(line.label));
    const who = payee?.text.replace(/[.!؟?]+$/, '') ?? (!request && atAShop && app && !seller ? app : undefined);
    return { ...(who ? { who } : {}), amount, ...(request ? { request: true as const } : {}) };
}

/**
 * The question for a card, or null when it can't be said from the card's own facts: a tool nobody reviewed, a line too long or
 * not sayable, an id whose App has not named it in this chat (KnownItems.ts), a send with no one named, a payment whose call holds no one price with its currency or does not say who is
 * paid (a purchase at a shop may name the App alone), or words the voice would not say exactly as written. A spend whose price
 * nobody knows says so.
 */
export function composeQuestion(facts: QuestionFacts, arabic: boolean): string | null {
    if (facts.notReviewed || facts.lines.length > MAX_LINES) return null;
    if (tooBigToRead(facts.args) || textsOf(facts.args).some((text) => COMPANY_URN.test(text))) return null;
    const ids = nameIds(facts, arabic);
    if (!ids) return null;
    const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();
    const app = oneLine(facts.actsAs ?? '');
    const post = !!app && publicPost(facts.toolName, argsOf(facts));
    const unsaid = [...ids.replaced, ...(post && typeof argsOf(facts).author === 'string' ? argumentLines({ author: argsOf(facts).author }) : [])];
    const postText = post ? POST_WORDS.flatMap((key) => (typeof argsOf(facts)[key] === 'string' ? argumentLines({ [key]: argsOf(facts)[key] }) : [])) : [];
    const lines = facts.lines
        .filter((line) => !unsaid.some((id) => id.label === line.label && id.text === line.text))
        .map((line) => ({ label: oneLine(line.label ?? ''), text: oneLine(line.text) }));
    for (const line of [...lines, ...ids.lines]) {
        // A post's words are said whole, as long as the question itself can hold them
        const longest = postText.some((one) => one.label === line.label) ? MAX_QUESTION_CHARS : MAX_LINE_CHARS;
        if (/\bids?\b/i.test(line.label ?? '') || (line.label ?? '').length + line.text.length > longest) return null;
        if (UNSAYABLE.test(line.label ?? '') || UNSAYABLE.test(line.text)) return null;
    }
    const words = `${facts.toolName} ${facts.title}`.toLowerCase().split(/[^a-z]+/);
    const sends = words.some((word) => SENDS.includes(word)) && !takesBack(facts.toolName, facts.title);
    const others = othersLines(lines, facts.toolName, argsOf(facts));
    if (sends && !post && !ids.someone && !others.some((line) => WHO_LABEL.test(line.label))) return null;
    const title = oneLine(facts.title);
    if (!title || UNSAYABLE.test(title)) return null;
    // An Instant App that reads as moving money is left to the usual rule: with no price and no one named it is tapped. Else no
    // price is read from its inputs: what a run costs is not known, and each input is said as it is
    const kind = spendKind(facts.toolName, facts.title);
    const credit = !!facts.usesCredit && kind !== 'money';
    const spend = credit ? null : kind;
    const price = spend ? priceOf(facts.toolName, facts.args, app) : null;
    const atAShop = buysAtAShop(facts.toolName, facts.title);
    // Money moved to someone: who gets it is in words of the call itself, never a name looked up for an id
    if (spend === 'money' && ids.lines.length > 0 && !atAShop) return null;
    if (spend === 'money' && (!price || (!others.some(namesSomeone) && !(app && atAShop)))) return null;
    // The price is said once: a line that already is it stays, and the lines that only hold its amount or currency go
    const priced = price
        ? Object.entries(argsOf(facts))
              .filter(([key, value]) => saysThePrice(key, value, price))
              .flatMap(([key, value]) => argumentLines({ [key]: value }))
        : [];
    const holdsPrice = (line: { label: string; text: string }) => priced.some((one) => one.label === line.label && one.text === line.text);
    const whole = lines.find((line) => line.text === price && holdsPrice(line));
    let rest = lines.filter((line) => line === whole || !holdsPrice(line));
    // A request for money sends nothing to them and pays them nothing
    const asks = spend === 'money' && asksForMoney(facts.toolName, facts.args, facts.title, app);
    // Unless it is surely a request or surely going out, which way the money goes is not said: who is only named
    const outgoing = !asks && surelyOutgoing(facts, app);
    const unsure = !asks && !outgoing && (spend === 'money' || (!credit && spendsMoney(facts.toolName, facts.args, facts.title)));
    const paysThem = spend === 'money' && outgoing;
    const [verbs, beside] = atAShop ? [BUY_WORDS, BUY_BESIDE] : [SEND_WORDS, SEND_BESIDE];
    // Where who and how much are known, and the action says no more than "send" or "buy", that is one plain sentence
    const payee =
        spend === 'money' &&
        price &&
        !facts.said &&
        saysOnly(facts.toolName, app, verbs, beside) &&
        saysOnly(facts.title, app, verbs, beside) &&
        !asks &&
        !unsure
            ? payeeOf(others, atAShop ? SELLER_LABEL : PAYEE_LABEL)
            : undefined;
    // Every input beside who and how much must only describe it
    const isPayee = (line: { label: string; text: string }) => line.label === payee?.label && line.text === payee.text;
    const plain =
        !!payee &&
        !!price &&
        Object.entries(argsOf(facts)).every(
            ([key, value]) =>
                onlyDescribes(key) || saysThePrice(key, value, price) || value === '' || value === null || argumentLines({ [key]: value }).every((line) => isPayee({ label: oneLine(line.label ?? ''), text: oneLine(line.text) }))
        ) &&
        rest.every((line) => line === whole || isPayee(line) || onlyDescribes(line.label));
    // The price as the voice says it: in Arabic a currency goes by its name
    const cost = price ? saidMoney(price, arabic) : '';
    let sentence: string | undefined;
    if (plain && payee && price) {
        rest = rest.filter((line) => line !== payee && !holdsPrice(line));
        const who = payee.text.replace(/[.!؟?]+$/, '');
        const through = app && app.toLowerCase() !== who.toLowerCase() ? app : '';
        if (arabic) sentence = atAShop ? `سأشتري من ${who} بمبلغ ${cost}${through ? ` عبر ${through}` : ''}.` : `${cost} إلى ${who}${through ? `، عبر ${through}` : ''}.`;
        else sentence = atAShop ? `I'll buy from ${who} for ${cost}${through ? ` with ${through}` : ''}.` : `${cost} to ${who}${through ? `, with ${through}` : ''}.`;
    }
    const asked = asks && price ? payeeOf(others, ASKED_LABEL) : undefined;
    if (asked && price) {
        const isAsked = (line: { label: string; text: string }) => line.label === asked.label && line.text === asked.text;
        const who = asked.text.replace(/[.!؟?]+$/, '');
        const through = app && app.toLowerCase() !== who.toLowerCase() ? app : '';
        // The input that only says it is a request is said by "ask" itself
        const flags = Object.entries(argsOf(facts)).filter(([key, value]) => isRequestFlag(key, value));
        const flagLines = flags.flatMap(([key, value]) => argumentLines({ [key]: value }));
        const isFlag = (line: { label: string; text: string }) => flagLines.some((one) => one.label === line.label && one.text === line.text);
        const alone =
            !facts.said &&
            saysOnly(facts.toolName, app, ASK_WORDS, SEND_BESIDE) &&
            saysOnly(facts.title, app, ASK_WORDS, SEND_BESIDE) &&
            Object.entries(argsOf(facts)).every(
                ([key, value]) =>
                    onlyDescribes(key) || saysThePrice(key, value, price) || value === '' || value === null || flags.some(([flag]) => flag === key) || argumentLines({ [key]: value }).every((line) => isAsked({ label: oneLine(line.label ?? ''), text: oneLine(line.text) }))
            ) &&
            rest.every((line) => line === whole || isAsked(line) || isFlag(line) || onlyDescribes(line.label));
        const inTurn = arabic ? `سأطلب ${cost} من ${who}` : `I'll ask ${who} for ${cost}`;
        if (alone) {
            sentence = `${inTurn}${through ? (arabic ? ` عبر ${through}` : ` with ${through}`) : ''}.`;
            rest = rest.filter((line) => !isAsked(line) && !isFlag(line) && !holdsPrice(line));
        } else {
            // The action is named as the App names it, and who is asked for how much stands where their name was
            rest = rest.map((line) => (isAsked(line) ? { label: '', text: inTurn } : line)).filter((line) => !holdsPrice(line));
        }
    }
    const { action, app: place } = facts.said ?? { action: title, app };
    const price1 = whole && !asked ? { label: '', text: arabic ? `المبلغ ${cost}` : `It's ${cost}` } : null;
    const said = saidSentences(
        // With the payment sentence no action is named here, so none of the other lines is taken into it
        { toolName: facts.toolName, action: sentence ? '' : action, app: place, ids: ids.lines, lines: rest.map((line) => (price1 && line === whole ? price1 : line)), post, usesCredit: credit, money: spend === 'money', asks, unsure, paysThem },
        arabic
    );
    // A payment's one sentence already says the action: only what stands beside who and how much follows it
    const parts = sentence ? [sentence, ...said.slice(1)] : said;
    if (credit) parts.push(arabic ? 'تستهلك من رصيدك، ولا أعرف السعر إلا بعد التنفيذ.' : "It uses your credit, and I won't know the price until it's done.");
    else if (spend && !price) parts.push(arabic ? 'ولا أعرف السعر إلا بعد التنفيذ.' : "I won't know the price until it's done.");
    else if (price && !whole && !sentence && !asked) parts.push(arabic ? `المبلغ ${cost}.` : `It's ${cost}.`);
    return sayable([...parts, okAsked(arabic)].join(' '));
}

/** These words when they can be a question asked out loud, else null. */
export function sayable(question: string): string | null {
    if (question.length > MAX_QUESTION_CHARS) return null;
    // The voice leaves out markup and links: what is heard must be what is written, and no secret is read out
    return spokenVersion(question, MAX_QUESTION_CHARS * 2) === question && hideSecrets(question) === question ? question : null;
}

/* --------------------------------------- the answer --------------------------------------- */

export type SpokenAnswer = 'yes' | 'no' | 'unclear';

/**
 * Words of refusing or changing, as plainWords leaves them (ComputerTryAgain), wherever they stand in a line said out loud. The
 * list is wide on purpose: a card closed once too often only has to be asked again, and nothing runs.
 */
const REFUSING_OR_CHANGING = new RegExp(
    ' (?:' +
        [
            'no|nope|nah|not|never|cancel|stop|abort|wait|hold on|hang on|actually|instead|rather|change|changed|make (?:it|that)|i meant|i mean',
            'forget|scratch|undo|wrong|mistake|later|leave it|drop it|skip|don t|dont|won t|can t|doesn t|isn t|shouldn t',
            '[وف]?(?:لا|مو|مش|مب|بلاش|خلاص|لحظه|لحظة|استني|استنا|انتظر|اصبر|اوقف|وقف|وقفه|وقفها|الغ|الغي|الغه|الغها|الغيه|الغيها|الغاء)',
            '[وف]?(?:انسي|انسه|انسها|انساه|انساها|انسوا)',
            '[وف]?(?:غير|غيره|غيرها|غيري|بدل|بداله|بدالها|بدله|بدلها|خلها|خليها|خله|خليه|قصدي|اقصد|غلط|غلطت|بعدين|لاحقا)',
            '[وف]?ما (?:ابي|ابغي|ابغا|اريد|بدي|ابيه|ابيها|تسوي|ترسل|ترسله|ترسلها|تدفع|تحجز|تشتري)',
        ].join('|') +
        ')(?= )'
);

export const refusesOrChanges = (words: string): boolean => REFUSING_OR_CHANGING.test(plainWords(words));

const YES = ['yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'go ahead', 'do it', 'please do', 'please do it', 'go for it', 'of course', 'yes i do', 'yes do that', 'confirm', 'confirmed', 'approved', 'absolutely', 'نعم', 'ايه', 'اي', 'ايوه', 'ايوا', 'ايوة', 'يب', 'اوكي', 'اوك', 'تمام', 'يلا', 'موافق', 'موافقه', 'موافقة', 'اكيد', 'طيب', 'زين', 'ماشي', 'سوها', 'سويها', 'سوه'];
/** A plain "yes", which alone may be followed by a verb of calling off or taking away. */
const STRONG_YES = new Set(['yes', 'yeah', 'yep', 'نعم', 'اي', 'ايه', 'ايوه', 'ايوا', 'ايوة'].map((word) => plainWords(word).trim()));
/** Verbs that alone would call the whole thing off. Delete and remove are what their question asks to do, so any yes may repeat them. */
const AFTER_A_STRONG_YES: readonly AskVerb[] = ['cancel', 'stop', 'forget'];
/** Words that only take note. With thanks beside them they are as likely "leave it" as a yes, so it is asked again. */
const WEAK_YES = new Set(['ok', 'okay', 'طيب', 'تمام', 'اوكي', 'اوك', 'زين', 'ماشي'].map((word) => plainWords(word).trim()));
const THANKS = new Set(['thanks', 'thank you', 'شكرا'].map((words) => plainWords(words).trim()));
/** A yes only to a question about sending something. */
const YES_SEND = ['send it', 'ارسلها', 'ارسله', 'ارسل'];
/** Words that may stand beside a yes and change nothing. Alone they are not one. */
const POLITE = ['please', 'thanks', 'thank you', 'now', 'sir', "that's fine", 'thats fine', 'that is fine', 'لو سمحت', 'من فضلك', 'شكرا', 'الحين'];
const MAX_YES_WORDS = 6;
/** Whole ways of saying yes that hold a word of refusing. Nothing shorter of them is taken from them. */
const YES_WHOLE = [
    ...['yes', 'yeah', 'ok', 'okay', 'sure'].flatMap((yes) => [`${yes} no problem`, `${yes} why not`]),
    'اي خلاص',
    'ايه خلاص',
];

/** The verb of a question, which a yes may repeat ("yes, cancel it"). Alone it is not a yes, and "cancel it" alone stays a no. */
export type AskVerb = 'cancel' | 'stop' | 'forget' | 'delete' | 'remove' | 'send' | 'pay' | 'buy' | 'order' | 'book' | 'post' | 'publish' | 'start' | 'run' | 'make';

const VERB_PHRASES: Readonly<Record<AskVerb, readonly string[]>> = {
    cancel: ['cancel', 'cancel it', 'cancel that', 'cancel them', 'الغ', 'الغي', 'الغه', 'الغها', 'الغيه', 'الغيها', 'الغهم'],
    stop: ['stop', 'stop it', 'stop that', 'stop them', 'stop all', 'stop everything', 'وقف', 'وقفه', 'وقفها', 'وقفهم', 'اوقف', 'اوقفه', 'اوقفها'],
    forget: ['forget it', 'forget that', 'forget them', 'انسي', 'انسه', 'انسها', 'انساه', 'انساها'],
    delete: ['delete', 'delete it', 'delete that', 'delete them', 'احذف', 'احذفه', 'احذفها', 'امسح', 'امسحه', 'امسحها'],
    remove: ['remove it', 'remove that', 'remove them', 'شيل', 'شيله', 'شيلها'],
    send: ['send it', 'send that', 'send them', 'send the email', 'send the message', 'send the mail', 'send the reply', 'ارسل', 'ارسله', 'ارسلها'],
    pay: ['pay', 'pay it', 'pay for it', 'transfer it', 'ادفع', 'ادفعه', 'ادفعها', 'حول', 'حوله', 'حولها'],
    buy: ['buy it', 'buy that', 'اشتري', 'اشتره', 'اشترها', 'اشتريه', 'اشتريها'],
    order: ['order it', 'order that', 'اطلب', 'اطلبه', 'اطلبها'],
    book: ['book it', 'book that', 'احجز', 'احجزه', 'احجزها'],
    post: ['post it', 'post that', 'انشر', 'انشره', 'انشرها'],
    publish: ['publish it', 'publish that', 'انشره', 'انشرها'],
    start: ['start it', 'start that', 'ابدا', 'شغل', 'شغله', 'شغلها'],
    run: ['run it', 'run that', 'شغله', 'شغلها'],
    make: ['make it', 'make that', 'سويه', 'اصنعه', 'اصنعها'],
};
const PAYING: readonly AskVerb[] = ['pay', 'buy', 'order', 'book'];
/** Money paid across is also "sent". */
const PAYING_ACROSS: readonly AskVerb[] = [...PAYING, 'send'];
/** The verbs a question carries, by the words of the action it names. */
const VERBS_OF: Readonly<Record<string, readonly AskVerb[]>> = {
    cancel: ['cancel'],
    stop: ['stop'],
    forget: ['forget', 'delete'],
    delete: ['delete', 'remove'],
    trash: ['delete', 'remove'],
    erase: ['delete', 'remove'],
    purge: ['delete', 'remove'],
    clear: ['delete', 'remove'],
    wipe: ['delete', 'remove'],
    remove: ['remove', 'delete'],
    send: ['send', 'post'],
    reply: ['send', 'post'],
    forward: ['send'],
    share: ['send'],
    invite: ['send'],
    post: ['post', 'publish', 'send'],
    tweet: ['post', 'publish', 'send'],
    comment: ['post', 'send'],
    publish: ['publish', 'post'],
    pay: PAYING_ACROSS,
    payment: PAYING_ACROSS,
    buy: PAYING,
    purchase: PAYING,
    order: PAYING,
    checkout: PAYING,
    book: PAYING,
    subscribe: PAYING,
    donate: PAYING_ACROSS,
    transfer: PAYING_ACROSS,
    reserve: PAYING,
    start: ['start', 'run'],
    run: ['run', 'start'],
};

/** Words of taking away or calling off. Where an action has one, a yes repeats that and not what it undoes ("yes, order it" is no yes to cancelling an order). */
const UNDOING = new Set(
    'cancel cancels stop stops forget delete deletes remove removes trash erase purge clear clears wipe destroy drop reset empty void revoke unsubscribe terminate archive decline reject discard deactivate disable kill unpublish unfollow leave'.split(
        ' '
    )
);

export function askVerbs(...named: string[]): AskVerb[] {
    const all = named.join(' ').toLowerCase().split(/[^a-z]+/);
    const undoes = all.filter((word) => UNDOING.has(word));
    const words = undoes.length ? undoes : all;
    return [...new Set(words.flatMap((word) => (Object.prototype.hasOwnProperty.call(VERBS_OF, word) ? VERBS_OF[word] : [])))];
}

/** Every word of the line is part of a plain yes: a yes, then perhaps the question's own verb, with polite words beside them. */
function wholeYes(words: string, sends: boolean, verbs: readonly AskVerb[]): boolean {
    const said = plainWords(words).trim().split(' ').filter(Boolean);
    if (said.length === 0 || said.length > MAX_YES_WORDS) return false;
    const phrases = (list: readonly string[], kind: 'yes' | 'verb' | 'guarded' | 'polite' | 'link') => list.map((phrase) => ({ kind, words: plainWords(phrase).trim().split(' ') }));
    const known = [
        // "Make it" alone answers "shall I make it?": anything more ("make it a card game") is a change
        ...phrases([...YES_WHOLE, ...YES, ...(sends ? YES_SEND : []), ...(verbs.includes('make') ? VERB_PHRASES.make : [])], 'yes'),
        ...phrases(verbs.filter((verb) => !AFTER_A_STRONG_YES.includes(verb)).flatMap((verb) => VERB_PHRASES[verb]), 'verb'),
        ...phrases(verbs.filter((verb) => AFTER_A_STRONG_YES.includes(verb)).flatMap((verb) => VERB_PHRASES[verb]), 'guarded'),
        ...phrases(POLITE, 'polite'),
        // "go ahead and delete it": counts only between a yes and the verb
        ...phrases(['and'], 'link'),
    ].sort((a, b) => b.words.length - a.words.length);
    let agreed = false;
    let strong = false;
    let firm = false;
    let thanked = false;
    for (let at = 0; at < said.length; ) {
        // A verb counts only after a yes, and one that calls off or takes away only after a plain "yes"
        const found = known.find((one) => (one.kind !== 'verb' || agreed) && (one.kind !== 'guarded' || strong) && one.words.every((word, i) => said[at + i] === word));
        if (!found) return false;
        if (found.kind === 'link' && (!agreed || at === said.length - 1)) return false;
        if (found.kind === 'yes') {
            agreed = true;
            if (found.words.some((word) => STRONG_YES.has(word))) strong = true;
            if (found.words.length > 1 || !WEAK_YES.has(found.words[0])) firm = true;
        }
        if (found.kind === 'verb' || found.kind === 'guarded') firm = true;
        if (THANKS.has(found.words.join(' '))) thanked = true;
        at += found.words.length;
    }
    // "OK thanks" takes note and ends the matter as often as it agrees
    return agreed && (firm || !thanked);
}

/**
 * What a line said out loud answers: only a whole plain yes is a yes (every word of it, English, Arabic or both), words of
 * refusing or changing are a no, and everything else, a question included, is neither. `verbs`: the question's own, which a yes
 * may repeat.
 */
export function parseSpokenAnswer(words: string, sends = false, verbs: readonly AskVerb[] = ['book', 'pay', 'post']): SpokenAnswer {
    const yes = wholeYes(words, sends, verbs);
    if (yes && !/[?؟]/.test(words)) return 'yes';
    return !yes && refusesOrChanges(words) ? 'no' : 'unclear';
}

/** Whether a line said out loud ends what waits: it refuses or changes something, and is no yes to the question standing. */
export function closesAsk(words: string, ask: Pick<SpokenAskOf, 'sends' | 'verbs'> | undefined): boolean {
    return refusesOrChanges(words) && !(ask && parseSpokenAnswer(words, ask.sends, ask.verbs ?? []) === 'yes');
}

/**
 * The same for words that came through only in part. "Yes, no …" may still become "yes, no problem", so the start of a whole yes
 * is not read as a no.
 */
export function refusesSoFar(words: string, ask: Pick<SpokenAskOf, 'sends' | 'verbs'> | undefined): boolean {
    const said = plainWords(words).trim();
    return closesAsk(words, ask) && !YES_WHOLE.some((whole) => plainWords(whole).trim().startsWith(said));
}

/* ----------------------------------------- the asks ----------------------------------------- */

/**
 * A question about the Brick's computer that is no card of Orbit's: the yes is handed back to the turn, which then does what a typed
 * yes or a tap would. `newJob`: the "Start a new job?" card. `retry`: trying a failed job again (`details`: what that job was first told, when known here). `control`: "Cancel …?", "Stop …?".
 * `unread`: asked for in a language the words of paying and deleting can't be read in, so it starts with a tap.
 */
export type ComputerYes =
    | { kind: 'newJob'; title: string; running?: string; unread?: true }
    | { kind: 'retry'; id: string; title: string; details?: string; unread?: true }
    | { kind: 'control'; loses?: true }
    /** "Shall I make it?" of a device's owner (mcp/MakeAsks): not about the computer, and no card of Orbit's either. */
    | { kind: 'make'; id: string };

/** How a spoken line reached the bot: when it began, and what the worker heard of it being speech. */
export interface Heard {
    startedAt?: number;
    /** Where the start is only known to lie between two times (a held clip): the later one. Absent: `startedAt`. */
    latestAt?: number;
    /** When it began can't be known (a held clip from an older game): no yes of it counts. */
    untimed?: boolean;
    /** True where the worker reports `speech` at all: a line of its without the value is then not taken as heard. An older worker never does. */
    speechReported?: boolean;
    speech?: string;
    /** The caller is seen in a conversation with someone else, so a yes may be theirs, or meant for them. */
    company?: boolean;
    /** The device it was said on (its link). Unset: in the game. A yes counts only where the question was asked. */
    via?: string;
}

export interface SpokenAskOf {
    cardId: string;
    revision: number;
    question: string;
    /** The question is about sending something, so "send it" answers it. */
    sends: boolean;
    /** The question's own verbs: a yes may repeat one ("yes, cancel it"). */
    verbs?: AskVerb[];
    /** The question was asked in Arabic, and so is the line that says to tap. */
    arabic?: boolean;
    /** The device that asks it (its link). Unset: asked in the game. */
    via?: string;
    /** Set for a question about the computer (no card of Orbit's). */
    then?: ComputerYes;
    /** A card of a computer job: as with `then`, a yes counts also where the caller is seen with someone else. */
    ofJob?: boolean;
    /** No spoken yes does this (TapOnly.ts): what a yes is told instead ("Tap to pay."). */
    tap?: string;
    /** Nothing about this card was asked out loud: only the tap line answers a yes, and `question` is never said for it. */
    unsaid?: boolean;
}

interface Ask extends SpokenAskOf {
    preparedAt: number;
    /** When the question was heard whole. Unset: not yet, and no yes counts. */
    heardAt?: number;
    askedAgain: boolean;
    /** The person has said something since it was prepared: a later card's question replaces it. */
    passed: boolean;
    /** A yes to it was already told to tap. */
    told?: boolean;
}

export type SpokenVerdict =
    /** A yes to this ask, which is used up with this answer. */
    | { kind: 'yes'; ask: SpokenAskOf & { preparedAt: number } }
    /** Refused or changed: the ask is gone. */
    | { kind: 'no' }
    /** Nothing runs: the question is asked once more. */
    | { kind: 'again'; question: string; make?: string }
    /** Nothing runs: only a tap does this, or whether a voice said the yes can't be told. */
    | { kind: 'tap'; line: string }
    /** Nothing runs: the line is answered as any other, and the card stays to tap. */
    | { kind: 'dropped' }
    /** Nothing was asked. */
    | { kind: 'none' };

const MAX_ASKS = 500;

export class SpokenAsks {
    /** One per bot, chat and person. */
    private readonly asks = new Map<string, Ask>();

    constructor(private readonly now: () => number = Date.now) {}

    static key(botId: string, roomId: string, person: string): string {
        return JSON.stringify([botId, roomId, person]);
    }

    /**
     * Keeps the question about to be said. False when the question of another card is still on its way in the same turn: a yes
     * could not be told to mean either, so only the first is asked.
     */
    prepare(key: string, ask: SpokenAskOf): boolean {
        const standing = this.asks.get(key);
        if (standing && !standing.unsaid && standing.cardId !== ask.cardId && standing.heardAt === undefined && !standing.passed) return false;
        this.asks.delete(key);
        this.asks.set(key, { ...ask, preparedAt: this.now(), askedAgain: false, passed: false });
        if (this.asks.size > MAX_ASKS) this.asks.delete(this.asks.keys().next().value as string);
        return true;
    }

    get(key: string): (SpokenAskOf & { preparedAt: number; heardAt?: number }) | undefined {
        return this.asks.get(key);
    }

    /** Whether these words hold a question that is being asked (it is then said as it is, never asked of the model again). */
    holds(words: string): boolean {
        return [...this.asks.values()].some((ask) => (!ask.unsaid && words.includes(ask.question)) || (!!ask.told && words === ask.tap));
    }

    /** The question was heard whole. `question`: what was said, so an older question's end never arms a newer card. */
    heardWhole(key: string, question: string): void {
        const ask = this.asks.get(key);
        if (ask && ask.question === question) ask.heardAt = this.now();
    }

    /** The person wrote or said something else: typed words end the ask, spoken ones are judged by `answer`. */
    said(key: string, typed: boolean): void {
        if (typed) return void this.asks.delete(key);
        const ask = this.asks.get(key);
        if (ask) ask.passed = true;
    }

    drop(key: string): void {
        this.asks.delete(key);
    }

    answer(key: string, words: string, heard: Heard, waitMs: number): SpokenVerdict {
        const ask = this.asks.get(key);
        if (!ask) return { kind: 'none' };
        const answer = parseSpokenAnswer(words, ask.sends, ask.verbs ?? []);
        if (answer === 'no') {
            this.asks.delete(key);
            return { kind: 'no' };
        }
        // Asked somewhere else (another device, or the game): nothing was asked here, and the ask waits where it was asked. A no
        // from anywhere still cancels, above
        if (ask.via !== heard.via) return { kind: 'none' };
        // Paying and deleting are never done by voice (TapOnly.ts): a yes is told once to tap, and nothing else is read from it.
        // A card's ask is kept so that a no or a wait, also half heard, still cancels it
        if (ask.tap) {
            if (ask.then) this.asks.delete(key);
            if (answer !== 'yes' || ask.told) return { kind: 'dropped' };
            ask.told = true;
            return { kind: 'tap', line: ask.tap };
        }
        // After the question by the earliest it can have begun, and soon enough by the latest
        const inTime = ask.heardAt !== undefined && heard.startedAt !== undefined && heard.startedAt >= ask.heardAt && (heard.latestAt ?? heard.startedAt) - ask.heardAt <= waitMs;
        if (ask.then?.kind === 'make') {
            // A line about something else is answered as usual: the card waits in the chat, no longer open aloud
            if (answer !== 'yes') {
                this.asks.delete(key);
                return { kind: 'dropped' };
            }
            if (inTime && !heard.untimed && (!heard.speechReported || heard.speech === 'heard')) {
                this.asks.delete(key);
                return { kind: 'yes', ask };
            }
            // A yes that does not count brings the same question back, with its buttons, as often as it is said. A bare yes
            // never reaches the model, which could take it for the words to make something from
            ask.heardAt = undefined;
            return { kind: 'again', question: ask.question, make: ask.then.id };
        }
        // Asking again would bring no better clip from the same game, or take the others away: the card is tapped
        if (answer === 'yes' && (heard.untimed || (heard.company && !ask.then && !ask.ofJob))) {
            this.asks.delete(key);
            return ask.then && ask.then.kind !== 'newJob' ? { kind: 'dropped' } : { kind: 'tap', line: cannotSayLine(ask.arabic === true) };
        }
        if (answer === 'yes' && inTime) {
            // The one place what the worker heard of the voice holds a spoken yes back
            const isSpeech = !heard.speechReported || heard.speech === 'heard';
            if (isSpeech) {
                // Used up before anything is awaited: the same words again find nothing
                this.asks.delete(key);
                return { kind: 'yes', ask };
            }
            // Not `none`: the detector had no view of it (off, failed, too slow, not watching them), so none is promised next time
            if (heard.speech !== 'none') {
                this.asks.delete(key);
                // Only the new job has a card to tap. The others are answered as any line, and can be typed
                return ask.then && ask.then.kind !== 'newJob' ? { kind: 'dropped' } : { kind: 'tap', line: cannotSayLine(ask.arabic === true) };
            }
        }
        if (ask.askedAgain) {
            this.asks.delete(key);
            return { kind: 'dropped' };
        }
        ask.askedAgain = true;
        ask.heardAt = undefined;
        return { kind: 'again', question: ask.question };
    }
}
