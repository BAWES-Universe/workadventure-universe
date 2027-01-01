import { derived, type Readable } from "svelte/store";
import type { MyApp } from "../Bricks/Apps/Apps";
import { isConnectedApp } from "../Bricks/Apps/Connectable";
import { botIdFromChatId } from "./BotChatStatus";

/**
 * A card a bot's direct message carries when it needs one answer before it changes, deletes or sends something (game
 * #1657, mock 3 approved 4 Nov 2026). It travels in the `universe.ask` field of the bot's notice, whose body says the
 * same in plain words for other chat apps. The bot server edits the same notice as the card ends, so `answer` fills in
 * and the card moves into the chat where it was asked.
 *
 * What the game does with it: pins the oldest waiting card above the message box, shows how each card ended, and sends
 * a tap as a `universe.ask.answer` event with only the card's id and revision (never new content). The bot server owns
 * everything else: what the action is, who may answer, how long a card waits and whether a tap still counts.
 */
export const BOT_ASK_KEY = "universe.ask";
/** The event a tap sends to the room. The bot server reads it; the game never decides what a tap does. */
export const BOT_ASK_ANSWER_EVENT = "universe.ask.answer";

/** What a tap on an option decides, the same three words Orbit keeps (`approve`, `approveAndRemember`, `decline`). */
export type BotAskDecision = "approve" | "approveAndRemember" | "decline";
const DECISIONS: BotAskDecision[] = ["approve", "approveAndRemember", "decline"];

export interface BotAskOption {
    id: BotAskDecision;
    /** In the tool's own words: "Create issue", "Create, and allow more WEB issues in this chat", "Don't create". */
    label: string;
}

export interface BotAskLine {
    label?: string;
    text: string;
}

/** One choice on a question card (#1661): a short name and, under it, one short line. */
export interface BotAskChoice {
    /** What a tap names ("c1".."c4"), never the words. */
    id: string;
    label: string;
    line?: string;
}

/** How a card ended, as the bot server wrote it. A card that is still waiting has none. */
export interface BotAskAnswer {
    /** Which option was tapped. */
    option?: BotAskDecision;
    /** After "allow more": how long it lasts, in words. */
    allowedMore?: string;
    /** After the action ran: what the bot got back. */
    result?: string;
    /** The action went out and no answer came back, so it may have run. */
    unknown?: boolean;
    /** The person typed something else, so nothing was done. */
    typed?: boolean;
    /** A question card: the ids of the choices the person picked. */
    picked?: string[];
    /** A question card: the person answered out loud to a voice bot. */
    spoken?: boolean;
    /** The person closed the card with X, so nothing was done. */
    closed?: boolean;
    /** Beside `closed`: nobody closed it, the App was signed in again since it was asked. */
    signedInAgain?: boolean;
    /** Nobody answered in time, so nothing was done. */
    expired?: boolean;
}

export interface BotAsk {
    id: string;
    /** Goes up each time the card changes; a tap names the one it saw. */
    revision: number;
    /** The tool's own title: "Create a Linear issue". */
    title: string;
    /** Whose account the bot uses, as the card says it ("Uses {actsAs} account"): the bot sends the App's name. */
    actsAs?: string;
    /** The exact content: team, title, description... */
    lines: BotAskLine[];
    options: BotAskOption[];
    /**
     * A question card (#1661): `title` is the question and these are its choices (2 to 4), with no options and no lines.
     * A choice only picks a direction, so what the person types or says counts as the answer too.
     */
    question?: { choices: BotAskChoice[]; multiple: boolean };
    /** Deletes and sends out: the bot asks every time, so "allow more" is never offered. */
    everyTime?: boolean;
    /** Nobody has confirmed the tool yet: only people who manage the bot get this far. */
    notReviewed?: boolean;
    /** Drawn open, not folded to its first lines: its lines are what the person decides on (a file going to the Brick's computer). */
    unfolded?: boolean;
    /**
     * A list of things the person could do, made by the game itself (a Brick's ways to start and its ideas): nothing waits
     * for an answer. A short chat keeps it to the slim bar with Open. Never read from a message.
     */
    menu?: true;
    /** Its question is being asked out loud: a spoken yes answers it as a tap would, and the card says so. */
    sayYes?: boolean;
    /** Asked about out loud, but only a tap does it: it pays or deletes, and a spoken yes never does. */
    needsTap?: boolean;
    /** When this device got the words the card shows now. */
    receivedAt?: number;
    /**
     * Beside `sayYes` or `needsTap`, for a payment: who is paid and how much, for the slim bar's one line. `request`: the money is asked of
     * them, not sent.
     */
    pay?: { who?: string; amount: string; request?: true };
    /** Where to look when the outcome could not be confirmed. */
    checkAt?: { label: string; url: string };
    /** Only the person who asked sees this card: it came to them alone in nearby chat (#1658), not in a direct message. */
    private?: boolean;
    /**
     * A ready-made App's action (game "Ask, Do, Ignore" for Bricks): the Brick, its grant of the App and the App's name, for the
     * link to what the Brick may do with it. Shown only on the viewer's own Brick, while the card waits.
     */
    app?: BotAskApp;
    /** The Brick's grant of the connected App that would act: how the viewer's own App is found, to name its account. */
    grant?: string;
    /** When the card closes, on THIS device's clock. */
    expiresAt: number;
    /** How long a card waits, for "No answer in 10 min". */
    waitMinutes: number;
    answer?: BotAskAnswer;
}

export interface BotAskApp {
    botId: string;
    serverId: string;
    name: string;
}

const TITLE_MAX = 200;
const TEXT_MAX = 2000;
const LABEL_MAX = 80;
const LINES_MAX = 20;
const ACTS_AS_MAX = 120;
const AMOUNT_MAX = 40;

const clip = (value: unknown, max: number): string | undefined =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;

function parseLines(value: unknown): BotAskLine[] {
    if (!Array.isArray(value)) return [];
    const lines: BotAskLine[] = [];
    for (const raw of value.slice(0, LINES_MAX)) {
        if (!raw || typeof raw !== "object") continue;
        const text = clip((raw as Record<string, unknown>).text, TEXT_MAX);
        if (!text) continue;
        const label = clip((raw as Record<string, unknown>).label, LABEL_MAX);
        lines.push(label ? { label, text } : { text });
    }
    return lines;
}

function parsePay(value: unknown): BotAsk["pay"] {
    if (!value || typeof value !== "object") return undefined;
    const o = value as Record<string, unknown>;
    const amount = clip(o.amount, AMOUNT_MAX);
    if (!amount) return undefined;
    const who = clip(o.who, ACTS_AS_MAX);
    return { ...(who ? { who } : {}), amount, ...(o.request === true ? { request: true as const } : {}) };
}

function parseOptions(value: unknown): BotAskOption[] {
    if (!Array.isArray(value)) return [];
    const options: BotAskOption[] = [];
    for (const raw of value.slice(0, 3)) {
        if (!raw || typeof raw !== "object") continue;
        const { id, label } = raw as Record<string, unknown>;
        const text = clip(label, LABEL_MAX);
        if (!DECISIONS.includes(id as BotAskDecision) || !text) continue;
        if (options.some((option) => option.id === id)) continue;
        options.push({ id: id as BotAskDecision, label: text });
    }
    return options;
}

/** A question has 2 to 4 choices; the card for a full linked device lists its eight apps. */
const CHOICES_MAX = 8;
const CHOICE_LABEL_MAX = 60;
const CHOICE_LINE_MAX = 100;

function parseChoices(value: unknown): BotAskChoice[] {
    if (!Array.isArray(value)) return [];
    const choices: BotAskChoice[] = [];
    for (const raw of value.slice(0, CHOICES_MAX)) {
        if (!raw || typeof raw !== "object") continue;
        const { id, label, line } = raw as Record<string, unknown>;
        const name = clip(label, CHOICE_LABEL_MAX);
        const key = clip(id, 20);
        if (!key || !name || choices.some((choice) => choice.id === key)) continue;
        const text = clip(line, CHOICE_LINE_MAX);
        choices.push(text ? { id: key, label: name, line: text } : { id: key, label: name });
    }
    return choices;
}

function parseAnswer(value: unknown): BotAskAnswer | undefined {
    if (!value || typeof value !== "object") return undefined;
    const o = value as Record<string, unknown>;
    const answer: BotAskAnswer = {};
    if (Array.isArray(o.picked)) {
        const picked = o.picked.filter(
            (id): id is string => typeof id === "string" && id.length > 0 && id.length <= 20
        );
        if (picked.length > 0) answer.picked = picked.slice(0, CHOICES_MAX);
    }
    if (o.spoken === true) answer.spoken = true;
    if (DECISIONS.includes(o.option as BotAskDecision)) answer.option = o.option as BotAskDecision;
    const allowedMore = clip(o.allowedMore, TEXT_MAX);
    if (allowedMore) answer.allowedMore = allowedMore;
    const result = clip(o.result, TEXT_MAX);
    if (result) answer.result = result;
    if (o.unknown === true) answer.unknown = true;
    if (o.typed === true) answer.typed = true;
    if (o.closed === true) answer.closed = true;
    if (o.signedInAgain === true) answer.signedInAgain = true;
    if (o.expired === true) answer.expired = true;
    // An answer that says nothing still ends the card: the bot server wrote it
    return answer;
}

function parseCheckAt(value: unknown): BotAsk["checkAt"] {
    if (!value || typeof value !== "object") return undefined;
    const label = clip((value as Record<string, unknown>).label, LABEL_MAX);
    const url = clip((value as Record<string, unknown>).url, 2000);
    if (!label || !url) return undefined;
    try {
        // Only a web page opens from a card
        return new URL(url).protocol === "https:" ? { label, url } : undefined;
    } catch {
        return undefined;
    }
}

const ID = /^[\w-]{1,64}$/;

function parseApp(value: unknown): BotAskApp | undefined {
    if (!value || typeof value !== "object") return undefined;
    const o = value as Record<string, unknown>;
    const botId = clip(o.botId, 64);
    const serverId = clip(o.serverId, 64);
    const name = clip(o.name, 120);
    return botId && serverId && name && ID.test(botId) && ID.test(serverId) ? { botId, serverId, name } : undefined;
}

/**
 * The card a bot's notice carries, or undefined when it has none, is not from a bot or is not one we understand.
 * `receivedAt` is when this device got the notice: the bot server's clock can differ from ours, so the card's expiry
 * is measured from the time the notice was written (`now`) to when it closes, and counted from `receivedAt`.
 */
export function readBotAsk(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined,
    receivedAt: number
): BotAsk | undefined {
    if (!content || !botIdFromChatId(sender) || content.msgtype !== "m.notice") return undefined;
    return parseAskField(content[BOT_ASK_KEY], receivedAt);
}

/**
 * The card a bot sent one person in nearby chat (#1658): the same field a direct message's notice carries, as JSON in a
 * private event. Who sent it is checked by the caller (only the bot itself, about itself). Only this person sees it.
 */
export function readNearbyBotAsk(body: string, receivedAt: number): BotAsk | undefined {
    let field: unknown;
    try {
        field = JSON.parse(body);
    } catch {
        return undefined;
    }
    const ask = parseAskField(field, receivedAt);
    return ask ? { ...ask, private: true } : undefined;
}

function parseAskField(field: unknown, receivedAt: number): BotAsk | undefined {
    if (!field || typeof field !== "object") return undefined;
    const o = field as Record<string, unknown>;
    if (o.v !== 1 || (o.kind !== "approval" && o.kind !== "question")) return undefined;
    const id = clip(o.id, 200);
    const title = clip(o.title, TITLE_MAX);
    const isQuestion = o.kind === "question";
    const options = isQuestion ? [] : parseOptions(o.options);
    // A question card needs 2 to 4 choices to be a question at all
    const choices = isQuestion ? parseChoices(o.choices) : [];
    if (!id || !title || (isQuestion ? choices.length < 2 : options.length === 0)) return undefined;
    if (typeof o.revision !== "number" || !Number.isInteger(o.revision) || o.revision < 0) return undefined;
    if (typeof o.expiresAt !== "number" || typeof o.now !== "number") return undefined;
    const waitMinutes = typeof o.waitMinutes === "number" && o.waitMinutes > 0 ? Math.round(o.waitMinutes) : 10;
    const everyTime = o.everyTime === true;
    return {
        id,
        revision: o.revision,
        title,
        actsAs: clip(o.actsAs, ACTS_AS_MAX),
        lines: isQuestion ? [] : parseLines(o.lines),
        // "Allow more" is never offered where the bot asks every time
        options: everyTime ? options.filter((option) => option.id !== "approveAndRemember") : options,
        question: isQuestion ? { choices, multiple: o.multiple === true } : undefined,
        everyTime: everyTime || undefined,
        notReviewed: o.notReviewed === true || undefined,
        unfolded: o.unfolded === true || undefined,
        sayYes: o.sayYes === true || undefined,
        needsTap: (!isQuestion && o.needsTap === true) || undefined,
        pay: isQuestion ? undefined : parsePay(o.pay),
        checkAt: parseCheckAt(o.checkAt),
        app: isQuestion ? undefined : parseApp(o.app),
        grant: !isQuestion && typeof o.grant === "string" && ID.test(o.grant) ? o.grant : undefined,
        expiresAt: receivedAt + (o.expiresAt - o.now),
        receivedAt,
        waitMinutes,
        answer: parseAnswer(o.answer),
    };
}

/** A call's start and a card's arrival are read a moment apart. */
const CALL_SLACK_MS = 5_000;

/** Whether words this device got at `receivedAt` were written in the call that began at `callStartedAt` (undefined: on none). */
export function writtenInCall(receivedAt: number | undefined, callStartedAt: number | undefined): boolean {
    return receivedAt !== undefined && callStartedAt !== undefined && receivedAt >= callStartedAt - CALL_SLACK_MS;
}

const unoffered = new WeakMap<BotAsk, BotAsk>();

/** The card without "say yes", and without who and how much. The same copy each time, so a card drawn from it keeps its state. */
export function withoutSayYes(ask: BotAsk): BotAsk {
    if (!ask.sayYes) return ask;
    let copy = unoffered.get(ask);
    if (!copy) unoffered.set(ask, (copy = { ...ask, sayYes: undefined, pay: undefined }));
    return copy;
}

/**
 * The card as it is offered now. A direct chat listens for a yes only in a call, and a bot that restarted has forgotten what it
 * asked: so a card there says a yes answers it only when the bot wrote it during the call that is on. A card in nearby chat
 * (`private`) is left as it is: it stops saying so when its bot leaves.
 */
export function offeredByVoice(ask: BotAsk, callStartedAt: number | undefined): BotAsk {
    return ask.private || writtenInCall(ask.receivedAt, callStartedAt) ? ask : withoutSayYes(ask);
}

/** A card closes this long before its end with a warning and a way to ask for more time. */
export const BOT_ASK_WARNING_MS = 60_000;

/** Waiting: not answered, not closed and not past its time. Whether a card ended is the bot server's word, but a card past
 * its time never takes a tap, so it counts as ended here too. */
export function isWaiting(ask: BotAsk, now: number): boolean {
    return !ask.answer && ask.expiresAt > now;
}

/** The card as it should be drawn now: a card nobody answered and whose time ran out reads as closed for lack of an answer. */
export function endedAsk(ask: BotAsk, now: number): BotAsk {
    if (ask.answer || ask.expiresAt > now) return ask;
    return { ...ask, answer: { expired: true } };
}

/** A minute or less before it closes. */
export function closesSoon(ask: BotAsk, now: number): boolean {
    return isWaiting(ask, now) && ask.expiresAt - now <= BOT_ASK_WARNING_MS;
}

/** The next time the cards' look changes by itself (a warning appears, or a card runs out), or undefined. */
export function nextAskChange(asks: readonly BotAsk[], now: number): number | undefined {
    let next: number | undefined;
    for (const ask of asks) {
        if (ask.answer) continue;
        for (const at of [ask.expiresAt - BOT_ASK_WARNING_MS, ask.expiresAt]) {
            if (at > now && (next === undefined || at < next)) next = at;
        }
    }
    return next;
}

/**
 * Which waiting card is on show: the one the person paged to while it still waits, otherwise the one on show because it was
 * asked aloud (`heldId`, see `askPin`), otherwise the newest one asked out loud (`saysYes`, in the same order: a yes answers
 * it, or it says to tap),
 * since that is what was just asked, otherwise the oldest. Kept by the card, not its place in the line, so a card that ends
 * never leaves the next one that arrives in the wrong place.
 */
export function shownAskPosition(
    waitingIds: readonly string[],
    pagedToId: string | undefined,
    saysYes: readonly boolean[] = [],
    heldId?: string
): number {
    for (const id of [pagedToId, heldId]) {
        const at = id === undefined ? -1 : waitingIds.indexOf(id);
        if (at >= 0) return at;
    }
    return Math.max(saysYes.lastIndexOf(true), 0);
}

/**
 * `shownAskPosition` for one timeline, remembering the card it shows because it was asked aloud: it stays on show when it no
 * longer says so ("Check the card and tap"), so it never gives way under the person's finger to another one. It gives way
 * when it ends, when the person pages away, and to a card that is asked aloud after it: one that starts to say yes, or that
 * the bot wrote again saying so (`writtenAt`, in the same order). That one takes over from a card the person paged to as
 * well, and `unpage` is told to forget the paging.
 */
export function askPin(
    unpage: () => void = () => undefined
): (
    waitingIds: readonly string[],
    pagedToId: string | undefined,
    saysYes: readonly boolean[],
    writtenAt?: readonly (number | undefined)[]
) => number {
    let held: string | undefined;
    let saidYes = new Set<string>();
    return (waitingIds, pagedToId, saysYes, writtenAt = []) => {
        const saying = waitingIds.flatMap((id, i) =>
            saysYes[i] ? [{ id, asked: `${writtenAt[i] ?? ""} ${id}` }] : []
        );
        const askedNow = saying.filter(({ asked }) => !saidYes.has(asked)).pop()?.id;
        saidYes = new Set(saying.map(({ asked }) => asked));
        if (askedNow !== undefined) {
            held = askedNow;
            if (pagedToId !== undefined) unpage();
            pagedToId = undefined;
        }
        const paged = pagedToId !== undefined && waitingIds.includes(pagedToId);
        const at = shownAskPosition(waitingIds, pagedToId, saysYes, held);
        held = !paged && (saysYes[at] || waitingIds[at] === held) ? waitingIds[at] : undefined;
        return at;
    };
}

/** A phone's chat sheet that does not cover the screen: a small card instead of the whole one. */
export function askBarFits(sheetLayout: boolean, rest: "peek" | "half" | "full" | number): boolean {
    if (!sheetLayout) return false;
    return typeof rest === "number" ? rest < 0.85 : rest !== "full";
}

/** A line's label that says who gets it or how much ("To", "Recipient email", "Amount", "Price"): never cut. */
const WHO_OR_HOW_MUCH =
    /(^|[^a-z])(to|cc|bcc|recipients?|receivers?|payee|payer|beneficiary|vendor|merchant|seller|supplier|biller|creditor|store|shop|customers?|amount|price|total|currency|cost|fee|sum|quantity|destination|account|iban|phone|e-?mails?|attendees|invitees|channel)($|[^a-z])/i;

/** A label, letters only, of a line that the pay line can say: how much, its currency, who is paid or asked. */
const AMOUNT_LINE =
    /^(total|totalamount|totalprice|totalcost|grandtotal|amounttotal|amount|price|cost|priceamount|unitprice|unitamount)$/;
const CURRENCY_LINE = /^currency(code|iso)?$/;
const PAYEE_LINE =
    /^(to(name|email|phone)?|(recipient|payee|beneficiary|receiver|merchant|vendor|seller|store|shop|customer|requestee|debtor)(name|email|phone)?|request(ed)?from)$/;

/** What a phone's small card shows of a card's facts. */
export interface BotAskGlance {
    pay?: BotAsk["pay"];
    /** `whole`: says who or how much, so it shows in full; the others keep to one row. */
    lines: Array<BotAskLine & { whole: boolean }>;
    /** Some of the card's lines are not among these. */
    more: boolean;
    /**
     * It says who gets it, how much or whose account (not the person's only one): where that can't show whole, the full
     * card opens by itself.
     */
    essential: boolean;
}

/** How many lines the small card starts with; lines that say who or how much all show, however many. */
const GLANCE_LINES = 3;

const appName = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Whether the person's own list of Apps shows for sure that the card's account is the only one they have of that App, so
 * the phone's small card need not say whose it uses. Any doubt is false: the list not read, the card's App not found on
 * this Brick, a name the person typed (a link they added could be any App), or another App that reads as the same one.
 */
export function knowsOneAccount(ask: BotAsk, botId: string | undefined, apps: MyApp[] | undefined): boolean {
    const brickId = ask.app?.botId ?? botId;
    if (!apps || !ask.actsAs || !brickId) return false;
    // The App this Brick holds under the card's name; a card of a ready-made App also names the Brick's own grant of it
    const held = apps.filter(
        (app) =>
            app.name === ask.actsAs &&
            app.bricks.some((brick) => brick.botId === brickId && (!ask.app || brick.serverId === ask.app.serverId))
    );
    if (held.length !== 1) return false;
    const [used] = held;
    const name = appName(used.name);
    if (used.source === "link" || !name) return false;
    // A sign-in that was never finished is no account yet
    return apps.filter(isConnectedApp).every((other) => {
        if (other.id === used.id) return true;
        const theirs = appName(other.name);
        if (other.source === "link" || !theirs || (used.logo && other.logo === used.logo)) return false;
        return !theirs.includes(name) && !name.includes(theirs);
    });
}

/** The grant a card names, of the Brick that asks: from a bot server that does not send `grant`, the ready-made App's. */
export const askGrant = (ask: BotAsk): string | undefined => ask.grant ?? ask.app?.serverId;

/**
 * The address of the account the card would use ("From sara@noor.co on Gmail"), from the VIEWER's own Apps and never from
 * the card: the one App of theirs whose grant to this Brick the card names, signed in and working. Undefined, and the card
 * keeps the App's name, for anyone else's account, an App that gives no address and a card that names no grant.
 */
export function cardAccount(ask: BotAsk, botId: string | undefined, apps: MyApp[] | undefined): string | undefined {
    const brickId = ask.app?.botId ?? botId;
    const grant = askGrant(ask);
    if (!apps || !ask.actsAs || !brickId || !grant) return undefined;
    const used = apps.find((app) => app.bricks.some((brick) => brick.botId === brickId && brick.serverId === grant));
    return used && used.name === ask.actsAs && used.connected && !used.reconnectRequired ? used.account : undefined;
}

/** `oneAccount`: the card's account is the only one of its App (`knowsOneAccount`), so the small card leaves it out. */
export function askGlance(ask: BotAsk, oneAccount = false): BotAskGlance {
    const pay = ask.sayYes || ask.needsTap ? ask.pay : undefined;
    const plain = (text: string) =>
        text
            .replace(/\s+/g, " ")
            .trim()
            .replace(/[.!؟?]+$/, "");
    // The pay line already says the amount, its currency and the payee where it has one. Any other line stays, also one
    // that only reads the same ("Fee 45 KWD")
    const said = (line: BotAskLine) => {
        if (!pay) return false;
        const label = (line.label ?? "").toLowerCase().replace(/[^a-z]/g, "");
        const text = plain(line.text);
        const [number, currency] = pay.amount.split(" ");
        if (CURRENCY_LINE.test(label)) return text.toUpperCase() === currency;
        if (AMOUNT_LINE.test(label)) {
            const bare = currency ? text.replace(currency, "") : text;
            return text === pay.amount || Number(bare.replace(/,/g, "")) === Number(number.replace(/,/g, ""));
        }
        return PAYEE_LINE.test(label) && pay.who !== undefined && text === plain(pay.who);
    };
    const rest = ask.lines.filter((line) => !said(line));
    // With who and how much both said, the other lines wait behind "See all"
    if (pay?.who) return { pay, lines: [], more: rest.length > 0, essential: true };
    const whole = rest.map((line) => WHO_OR_HOW_MUCH.test(line.label ?? ""));
    let room = GLANCE_LINES - whole.filter(Boolean).length;
    const lines = rest.flatMap((line, i) => (whole[i] || room-- > 0 ? [{ ...line, whole: whole[i] }] : []));
    const essential = !!pay || (!!ask.actsAs && !oneAccount) || whole.includes(true);
    return { pay, lines, more: lines.length < rest.length, essential };
}

/** What a tap sends: only which card and which revision it saw, and what was tapped. */
export type BotAskTap =
    | { action: "decide"; option: BotAskDecision }
    /** A pick on a question card: the ids of the choices, never their words. */
    | { action: "pick"; choices: string[] }
    | { action: "close" }
    | { action: "moreTime" }
    | { action: "reviewAgain" }
    | { action: "askAgain" };

/** A tap as the private event to a bot in nearby chat carries it (#1658): the same words, as JSON. */
export function botAskTapJson(tap: BotAskTap): string {
    return JSON.stringify(tap);
}

export function botAskAnswerContent(ask: Pick<BotAsk, "id" | "revision">, tap: BotAskTap): Record<string, unknown> {
    return { v: 1, ask: ask.id, revision: ask.revision, ...tap };
}

/** A message that may carry a card, as the chat list holds it. */
interface MessageWithAsk {
    id: string;
    ask?: Readable<BotAsk | undefined>;
}

export interface AskedMessage<M> {
    message: M;
    ask: BotAsk;
}

/** Every card in the chat, oldest first, kept up to date as the bot server changes them. */
export function chatAsks<M extends MessageWithAsk>(messages: Readable<readonly M[]>): Readable<Array<AskedMessage<M>>> {
    // The store is passed as a list of one: nearby chat's messages are an array that is also a store, and `derived` would
    // take a bare one for a list of stores and subscribe to each message.
    return derived(
        [messages],
        ([$messages], set: (value: Array<AskedMessage<M>>) => void) => {
            const withAsk = $messages.filter(
                (message): message is M & { ask: Readable<BotAsk | undefined> } => !!message.ask
            );
            if (withAsk.length === 0) {
                set([]);
                return;
            }
            return derived(
                withAsk.map((message) => message.ask),
                ($asks) =>
                    $asks.flatMap((ask, index) => (ask ? [{ message: withAsk[index], ask } as AskedMessage<M>] : []))
            ).subscribe(set);
        },
        [] as Array<AskedMessage<M>>
    );
}

/**
 * An answer that is data reads as code and is never drawn: JSON that starts with `{` or a list (`[1, 2]`, `[{...}]`,
 * `["a"]`, `[]`), also inside a code fence. A bracketed word before plain text ("[Gmail] Message sent") is a sentence and
 * stays. Cards already in people's chats may carry one from before the bot server stopped sending them (game #2131).
 */
export function looksLikeData(text: string): boolean {
    let body = text.trim();
    const fence = /^```[\w-]*\s*/.exec(body);
    if (fence)
        body = body
            .slice(fence[0].length)
            .replace(/\s*```\s*$/, "")
            .trim();
    if (body.startsWith("{")) return true;
    if (!body.startsWith("[")) return false;
    try {
        JSON.parse(body);
        return true;
    } catch {
        // Not whole JSON (cut short, or a fence after it): a list still starts with `[{`, `[[`, `["`, `[]` or a value and a comma, while "[1] emails found" or "[2024-05-01] Sent" is a sentence
        return /^\[\s*(?:[[{"\]]|-?\d+(?:\.\d+)?\s*,|(?:true|false|null)\s*,)/.test(body);
    }
}

/** A name inside a line of the interface's language, marked to keep its own direction (BotAskWords.svelte). */
export const isolate = (name: string): string => `\u2068${name}\u2069`;
