/**
 * The card a bot shows in a direct message before it changes, deletes or sends something (game #1657, mock 3 approved
 * 4 Nov 2026), as the notice that carries it. Pure: it builds the words and the notice's `universe.ask` field, and reads
 * a tap. Orbit keeps the action; the game draws the card and sends taps back with only the card's id and revision.
 *
 * The field is the one the game reads (`BotAsk.ts`, game #1792). A card ends or changes by editing the same notice with
 * a new revision, so the game redraws it in place. The notice's body says the same in plain words for chat apps that
 * can't draw it.
 */
import type { RememberScope, SavedAction } from './OrbitActions';
import type { ToolHeading } from './ToolCatalog';
import { fitAppAnswer, RUN_ANSWER_MAX } from '../server/BrickAppAnswer';
import { fileCardWords, isBuiltInFileAction } from './ComputerFileCard';
import { isOwnAction, ownCardWords } from './OwnActionCard';
import { priceOf, saysThePrice } from './SaidBack';
import { batchCalls, batchExtras, describeBatch, plainLabel, plainList, plainWords, readsAsWords, withoutProvider } from './AppBatch';

export const ASK_KEY = 'universe.ask';
/** The event a tap sends to the room. */
export const ANSWER_EVENT = 'universe.ask.answer';

export type AskDecision = 'approve' | 'approveAndRemember' | 'decline';

export interface AskLine {
    label?: string;
    text: string;
}

/** How a card ended, as the game reads it. A card still waiting has none. */
export interface AskAnswer {
    option?: AskDecision;
    allowedMore?: string;
    result?: string;
    unknown?: boolean;
    typed?: boolean;
    closed?: boolean;
    expired?: boolean;
    /** Beside `closed`: the App was signed in again since the card was asked, so it could be another account. */
    signedInAgain?: boolean;
}

export const SIGNED_IN_AGAIN_LINE = 'The App was signed in again, so nothing was done.';

export interface AskField {
    v: 1;
    kind: 'approval';
    id: string;
    revision: number;
    title: string;
    actsAs?: string;
    lines: AskLine[];
    options: Array<{ id: AskDecision; label: string }>;
    everyTime?: boolean;
    notReviewed?: boolean;
    /** Drawn open, not folded to its first lines. */
    unfolded?: boolean;
    /** Its question is being asked out loud: a spoken yes answers it as a tap would, and the card says so. */
    sayYes?: boolean;
    /** Asked about out loud, and only a tap does it: paying and deleting are never done by a spoken yes (TapOnly.ts). */
    needsTap?: boolean;
    /** Beside `sayYes` or `needsTap`, for a payment: who is paid and how much, for the one line of a phone's slim bar. `request`: it asks them for it. */
    pay?: { who?: string; amount: string; request?: true };
    checkAt?: { label: string; url: string };
    /** Its lines are for this card alone: they are copied nowhere else (a memory being forgotten). */
    private?: boolean;
    /**
     * A ready-made App's action on the person's own Brick (game "Ask, Do, Ignore" for Bricks): the card links to what the Brick may do
     * with that App. `botId` is the Brick, `serverId` its grant of the App, `name` the App's name. The game shows the link only on
     * the viewer's own Brick.
     */
    app?: { botId: string; serverId: string; name: string };
    /**
     * The Brick's grant of the connected App that would act. The game finds that one App among the VIEWER's own and names its account
     * from there ("From sara@noor.co on Gmail"): the account's address never travels in a card.
     */
    grant?: string;
    /** When the card closes and the time it was written, both on this server's clock: the game counts from when it got it. */
    expiresAt: number;
    now: number;
    waitMinutes: number;
    answer?: AskAnswer;
}

/** The game shows at most this many lines, labels and texts of these lengths; more is cut there too. */
const LINES_MAX = 20;
const TEXT_MAX = 2000;
const LABEL_MAX = 80;
const TITLE_MAX = 200;
const RESULT_MAX = 300;

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, Math.max(0, max - 1)).trimEnd()}…` : value);

/** "linear_create_issue" reads "Linear create issue". */
export function tidyName(name: string): string {
    const words = name.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Use a tool';
}

/** The action in the tool's own words: its title when it gave one, else its name tidied. The provider's name never shows in it. */
export function cardTitle(toolName: string, toolTitle?: string): string {
    const words = withoutProvider((toolTitle?.trim() || tidyName(toolName)).replace(/\s+/g, ' '));
    return clip(words || tidyName(''), TITLE_MAX);
}

/* ------------------------------------ lines ------------------------------------ */

const isPlain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** A value as it will run, in plain words: a label in capitals reads as a word ("INBOX" is "Inbox"), a list of words joins with ", ". */
function valueText(key: string, value: unknown): string {
    if (typeof value === 'string') return readsAsWords(key) ? plainWords(value) : value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return plainList(value, key) ?? JSON.stringify(value) ?? '';
}

/** The arguments in the order the tool names its inputs, then any others, each as a labelled line, exactly as they will run. */
function allArgumentLines(args: Record<string, unknown>, inputSchema?: unknown): AskLine[] {
    const declared = isPlain(inputSchema) && isPlain(inputSchema.properties) ? Object.keys(inputSchema.properties) : [];
    const keys = [...declared.filter((key) => key in args), ...Object.keys(args).filter((key) => !declared.includes(key))];
    const lines: AskLine[] = [];
    for (const key of keys) {
        const value = args[key];
        if (value === undefined || value === null) continue;
        const text = valueText(key, value).trim();
        if (!text) continue;
        lines.push({ label: clip(plainLabel(tidyName(key)), LABEL_MAX), text: clip(text, TEXT_MAX) });
    }
    return lines;
}

/** The arguments as lines, at most what the game shows. */
export function argumentLines(args: Record<string, unknown>, inputSchema?: unknown): AskLine[] {
    return capLines(allArgumentLines(args, inputSchema));
}

/** At most the lines the game shows, the last one saying how many more there are. */
function capLines(lines: AskLine[]): AskLine[] {
    if (lines.length <= LINES_MAX) return lines;
    const more = lines.length - (LINES_MAX - 1);
    return [...lines.slice(0, LINES_MAX - 1), { text: `…and ${more} more details` }];
}

/** A tool's arguments for one action of a batch, on one line: "Query newer_than:7d · Max results 25", or that it needs none. */
function inlineArguments(args: Record<string, unknown>): string {
    const parts = allArgumentLines(args)
        .map((line) => (line.label ? `${line.label} ${line.text}` : line.text))
        .filter(Boolean);
    return parts.length ? clip(parts.join(' · '), TEXT_MAX) : 'Nothing to fill in';
}

/** What a card says about a tool call: its title, its lines, and its buttons' words when they are not the title's. */
export interface CardWords {
    title: string;
    lines: AskLine[];
    buttons?: ButtonWords;
    /** The card is drawn open, not folded to its first lines: its lines are what the person decides on (a file going to the computer). */
    unfolded?: boolean;
}

/**
 * A call as its card shows it. A batch call (the App link's "run these tools") is named by what its tools do: one action
 * shows that action's inputs as lines, several show one line each ("Fetch emails": its inputs), then any input of the batch
 * itself that changes what runs. Everything else is the tool's own title and inputs. `appName` is the App's name in Orbit,
 * which is dropped from the front of each action ("GMAIL_FETCH_EMAILS" with "Gmail" is "Fetch emails").
 */
export function cardWords(toolName: string, toolTitle: string | undefined, args: Record<string, unknown>, inputSchema?: unknown, appName?: string, serverId?: string | null): CardWords {
    // The cards of a chat file going to the Brick's computer have their own words (file reading, steps 6 and 7): only when the action is ours (an App's tool of the same name is read as that App's)
    const file = isBuiltInFileAction(toolName, serverId) ? fileCardWords(toolName, args) : null;
    if (file) return file;
    // What a spoken ask waits on for one of the Brick's own actions that has no card of its own
    const spoken = isOwnAction(toolName, serverId) ? ownCardWords(args) : null;
    if (spoken) return spoken;
    const batch = describeBatch(args, appName);
    if (!batch) return { title: cardTitle(toolName, toolTitle), lines: argumentLines(args, inputSchema) };
    const title = clip(batch.title, TITLE_MAX);
    // Every line before the one cap, so the count of hidden details is the true one
    const own = allArgumentLines(batchExtras(args), inputSchema);
    if (batch.calls.length === 1) {
        return { title, lines: capLines([...allArgumentLines(batch.calls[0].args), ...own]) };
    }
    const actions = batch.calls.map((call, index) => ({ label: clip(batch.names[index], LABEL_MAX), text: inlineArguments(call.args) }));
    return {
        title,
        lines: capLines([...actions, ...own]),
        buttons: { approve: batch.calls.length === 2 ? 'Allow both' : 'Allow all', decline: "Don't do it" },
    };
}

/* ------------------------------ what "allow more" keeps ------------------------------ */

/** Fields that are the content of an action (what it says), as opposed to where it goes. */
const CONTENT_FIELD = /^(title|name|subject|summary|description|body|content|text|message|comment|note|notes|details|prompt|query)$/i;
const SECRET_FIELD = /key|token|secret|password|passwd|auth|cookie|session/i;

export interface RememberOffer {
    scope: RememberScope;
    /** The fixed values, in words ("WEB"), for the button. */
    phrase: string;
}

/**
 * What "allow more like this" could remember for this call, or null when it can't be enforced (so the button is not
 * shown). The words (title, description, text…) may be different next time; every other field stays exactly as approved,
 * and must include a place or choice to stay fixed on, so it is never a wildcard. Deleting or sending is never offered,
 * and neither is a tool nobody confirmed.
 */
export function rememberOffer(args: Record<string, unknown>, heading: ToolHeading, notReviewed: boolean): RememberOffer | null {
    if (heading === 'deletesOrSends' || notReviewed) return null;
    // A batch of an App's actions has no fixed place to stay on: "allow more" is per action, on a card that holds one alone
    if (batchCalls(args)) return null;
    const fixed: Record<string, unknown> = {};
    const varies: string[] = [];
    const places: string[] = [];
    for (const [key, value] of Object.entries(args)) {
        if (value === undefined) continue;
        if (SECRET_FIELD.test(key)) return null;
        if (CONTENT_FIELD.test(key) && typeof value === 'string') {
            varies.push(key);
            continue;
        }
        fixed[key] = value;
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') places.push(String(value));
    }
    if (varies.length === 0 || places.length === 0) return null;
    return { scope: { fixed, varies }, phrase: clip(places.join(' · '), 30) };
}

/* ----------------------------------- options ----------------------------------- */

/** "Don't create" from "Create issue"; a title that doesn't start with a verb says "Don't do it". */
function declineLabel(title: string): string {
    const first = title.split(/\s+/)[0] ?? '';
    return /^[A-Za-z]{3,}$/.test(first) && title.split(/\s+/).length > 1 ? `Don't ${first.toLowerCase()}` : "Don't do it";
}

/** Words for the two buttons that are not the title: the card before making more than the limit (#1662) says its own. */
export interface ButtonWords {
    approve: string;
    decline: string;
}

export function cardOptions(title: string, offer: RememberOffer | null, words?: ButtonWords): Array<{ id: AskDecision; label: string }> {
    const approve = clip(words?.approve ?? title, LABEL_MAX);
    const options: Array<{ id: AskDecision; label: string }> = [{ id: 'approve', label: approve }];
    if (offer) {
        const withPhrase = offer.phrase ? `${approve}, and allow more with ${offer.phrase} in this chat` : `${approve}, and allow more like this in this chat`;
        options.push({ id: 'approveAndRemember', label: withPhrase.length <= LABEL_MAX ? withPhrase : clip(`${approve}, and allow more like this in this chat`, LABEL_MAX) });
    }
    options.push({ id: 'decline', label: clip(words?.decline ?? declineLabel(title), LABEL_MAX) });
    return options;
}

/* ------------------------------------ the card ------------------------------------ */

export interface CardFacts {
    action: SavedAction;
    title: string;
    actsAs?: string;
    lines: AskLine[];
    offer: RememberOffer | null;
    notReviewed: boolean;
    waitMinutes: number;
    checkAt?: { label: string; url: string };
    /** Its own button words, for the card before a bot makes more than its limit (#1662). */
    buttons?: ButtonWords;
    /** A ready-made App's action: the card links to what the Brick may do with the App. */
    app?: { botId: string; serverId: string; name: string };
    /** See AskField.grant. */
    grant?: string;
    /** Drawn open, not folded to its first lines. */
    unfolded?: boolean;
    /** See AskField.sayYes. */
    sayYes?: boolean;
    /** See AskField.needsTap. */
    needsTap?: boolean;
    /** See AskField.pay. */
    pay?: AskField['pay'];
    /** What the card holds in words kept nowhere (a memory being forgotten): once it no longer waits, these lines are drawn instead. */
    endedLines?: AskLine[];
}

/** A payment's amount and currency as one line ("45 KWD"), where the call holds one price that reads true. Else as they are. */
function withOnePrice(facts: CardFacts): AskLine[] {
    const calls = batchCalls(facts.action.arguments);
    if (calls && calls.length !== 1) return facts.lines;
    const name = calls ? calls[0].slug : facts.action.toolName;
    const args: Record<string, unknown> = (calls ? calls[0].args : facts.action.arguments) ?? {};
    const price = priceOf(name, args, facts.actsAs);
    if (!price) return facts.lines;
    const lineOf = (currency: boolean) => {
        const found = Object.entries(args)
            .filter(([key, value]) => /currency/i.test(key) === currency && saysThePrice(key, value, price))
            .flatMap(([key, value]) => argumentLines({ [key]: value }));
        return found.length === 1 ? facts.lines.find((line) => line.label === found[0].label && line.text === found[0].text) : undefined;
    };
    const amount = lineOf(false);
    const currency = lineOf(true);
    if (!amount || !currency) return facts.lines;
    return facts.lines.filter((line) => line !== currency).map((line) => (line === amount ? { ...line, text: price } : line));
}

/** The `universe.ask` field for an action as it stands. `answer` is set once the card has ended. */
export function buildAsk(facts: CardFacts, now: number, answer?: AskAnswer): AskField {
    const everyTime = facts.action.heading === 'deletesOrSends' || facts.notReviewed;
    return {
        v: 1,
        kind: 'approval',
        id: facts.action.id,
        revision: facts.action.revision,
        title: facts.title,
        ...(facts.actsAs ? { actsAs: clip(facts.actsAs, 120) } : {}),
        lines: facts.endedLines ? (answer || facts.action.status !== 'waiting' ? facts.endedLines : facts.lines) : withOnePrice(facts),
        options: cardOptions(facts.title, everyTime ? null : facts.offer, facts.buttons),
        ...(facts.endedLines ? { private: true } : {}),
        ...(everyTime ? { everyTime: true } : {}),
        ...(facts.notReviewed ? { notReviewed: true } : {}),
        ...(facts.unfolded ? { unfolded: true } : {}),
        ...(facts.sayYes && !answer ? { sayYes: true } : {}),
        ...(facts.needsTap && !answer ? { needsTap: true } : {}),
        ...((facts.sayYes || facts.needsTap) && !answer && facts.pay ? { pay: facts.pay } : {}),
        ...(facts.checkAt ? { checkAt: facts.checkAt } : {}),
        ...(facts.app ? { app: { botId: facts.app.botId, serverId: facts.app.serverId, name: clip(facts.app.name, 120) } } : {}),
        ...(facts.grant ? { grant: facts.grant } : {}),
        // A number the game can count from, whatever Orbit sent: a card without a usable end would be dropped there
        expiresAt: Number.isFinite(Date.parse(facts.action.reviewExpiresAt)) ? Date.parse(facts.action.reviewExpiresAt) : now,
        now,
        waitMinutes: facts.waitMinutes,
        ...(answer ? { answer } : {}),
    };
}

/** The notice's body: the same card in plain words, for chat apps that can't draw it. */
export function askBody(ask: AskField): string {
    const head = ask.answer ? ask.title : `${ask.title}: waiting for your OK`;
    const details = ask.lines.map((line) => (line.label ? `${line.label}: ${line.text}` : line.text));
    const end = ask.answer ? [endingLine(ask.answer, ask.options)] : [];
    return [head, ...details, ...end].join('\n');
}

function endingLine(answer: AskAnswer, options: AskField['options']): string {
    if (answer.typed) return 'You typed something else, so nothing was done.';
    if (answer.signedInAgain) return SIGNED_IN_AGAIN_LINE;
    if (answer.closed) return 'You closed this card, so nothing was done.';
    if (answer.expired) return 'No answer in time, so nothing was done.';
    const picked = options.find((option) => option.id === answer.option)?.label;
    if (answer.unknown) return `${picked ?? 'Approved'}. No answer came back, so it may or may not have worked. Check before trying again.`;
    if (answer.option === 'decline') return `${picked ?? "You said don't"}. Nothing was done.`;
    return [picked ? `You picked ${picked}.` : 'Approved.', answer.result, answer.allowedMore].filter(Boolean).join(' ');
}

/** The notice that carries the card, new. */
export function askNotice(ask: AskField): Record<string, unknown> {
    return { msgtype: 'm.notice', body: askBody(ask), [ASK_KEY]: ask };
}

/** The same notice edited: the card at its new revision, in place. */
export function askEdit(eventId: string, ask: AskField): Record<string, unknown> {
    const content = askNotice(ask);
    return {
        msgtype: 'm.notice',
        body: `* ${askBody(ask)}`,
        'm.new_content': content,
        'm.relates_to': { rel_type: 'm.replace', event_id: eventId },
    };
}

/* ------------------------------------- results ------------------------------------- */

/** How an MCP tool's answer ended, for Orbit: a result is success, and an error carries what the connector proved. */
export function outcomeOf(result: unknown): 'succeeded' | 'failed' | 'notSent' | 'uncertain' {
    if (isPlain(result) && typeof result.error === 'string') {
        if (result.outcome === 'not_sent') return 'notSent';
        if (result.outcome === 'failed') return 'failed';
        // No proof that it did not run: it may have
        return 'uncertain';
    }
    return 'succeeded';
}

/** Data inside a code fence as the data alone, so it is read as data like the same data without one. Text without a fence as it is, trimmed. */
function withoutFence(text: string): string {
    const body = text.trim();
    const fence = /^```[\w-]*\s*/.exec(body);
    return fence ? body.slice(fence[0].length).replace(/\s*```\s*$/, '').trim() : body;
}

/**
 * Whether text is data that reads as code: JSON that starts with `{` or a list (`[1, 2]`, `[{...}]`, `["a"]`, `[]`), also
 * inside a code fence. A bracketed word before plain text ("[Gmail] Message sent") is a sentence, not data.
 */
export function looksLikeData(text: string): boolean {
    let body = text.trim();
    const fence = /^```[\w-]*\s*/.exec(body);
    if (fence) body = body.slice(fence[0].length).replace(/\s*```\s*$/, '').trim();
    if (body.startsWith('{')) return true;
    if (!body.startsWith('[')) return false;
    try {
        JSON.parse(body);
        return true;
    } catch {
        // Not whole JSON (cut short, or a fence after it): a list still starts with `[{`, `[[`, `["`, `[]` or a value and a comma, while "[1] emails found" or "[2024-05-01] Sent" is a sentence
        return /^\[\s*(?:[[{"\]]|-?\d+(?:\.\d+)?\s*,|(?:true|false|null)\s*,)/.test(body);
    }
}

/**
 * What a tool gave back, as the bot is told it after the person approved the action: the whole answer, made to fit the room a chat
 * reply has (the same limit a goal's run reads an App's answer in, game #2130), never cut at a fixed few hundred characters. A plain
 * answer is one line; an answer that is data is read as data, so what nobody reads (an encoded body, raw HTML, a mail's routing
 * headers when `mail`) is taken out, whole items go before half of one, and a cut always says so. It is data for the bot, never an
 * instruction. Nothing when the tool gave back no text and no data.
 */
export function resultText(result: unknown, mail = false, max: number = RUN_ANSWER_MAX): string | undefined {
    const items = Array.isArray(result) ? result : [result];
    const texts: string[] = [];
    for (const item of items) {
        const text = typeof item === 'string' ? item : isPlain(item) && item.type === 'text' && typeof item.text === 'string' ? item.text : undefined;
        if (!text?.trim()) continue;
        texts.push(looksLikeData(text) ? withoutFence(text) : text.replace(/\s+/g, ' ').trim());
    }
    try {
        if (texts.length > 0) return fitAppAnswer(texts.length === 1 ? texts[0] : texts, max, mail);
        // An answer that is data and not a list of content blocks (a block has a `type`: an image or a file is not read as words)
        if (isPlain(result) && typeof result.type !== 'string') return fitAppAnswer(result, max, mail);
    } catch {
        // An answer that cannot be written as text: the bot is told nothing came back in words
    }
    return undefined;
}

/**
 * What the tool gave back, on one short line for the card: its first text in words, or nothing. An answer that is data
 * is never a line on the card: it reads as code, and the bot says what came back in its own words (it is still told what
 * came back, see `resultText`).
 */
export function resultLine(result: unknown): string | undefined {
    const items = Array.isArray(result) ? result : [result];
    for (const item of items) {
        const text = typeof item === 'string' ? item : isPlain(item) && item.type === 'text' && typeof item.text === 'string' ? item.text : undefined;
        const line = text?.replace(/\s+/g, ' ').trim();
        if (!line || looksLikeData(line)) continue;
        return clip(line, RESULT_MAX);
    }
    return undefined;
}

/* --------------------------------------- taps --------------------------------------- */

export type Tap =
    | { action: 'decide'; option: AskDecision }
    /** A pick on a question card (#1661): the ids of the choices tapped, never their words. */
    | { action: 'pick'; choices: string[] }
    | { action: 'close' }
    | { action: 'moreTime' }
    | { action: 'reviewAgain' }
    | { action: 'askAgain' };

export interface ParsedTap {
    ask: string;
    revision: number;
    tap: Tap;
}

const DECISIONS: AskDecision[] = ['approve', 'approveAndRemember', 'decline'];

/** The ids of a pick on a question card: one to four distinct "c1".."c8" (only a full device's card has more than four). Anything else is not a pick. */
export function readPick(value: unknown): string[] | null {
    if (!Array.isArray(value) || value.length < 1 || value.length > 4) return null;
    if (!value.every((item) => typeof item === 'string' && /^c[1-8]$/.test(item))) return null;
    return new Set(value).size === value.length ? (value as string[]) : null;
}

/** A `universe.ask.answer` event's content, or null when it isn't one. Only the card's id and revision come in: never content. */
export function parseTap(content: unknown): ParsedTap | null {
    if (!isPlain(content) || content.v !== 1) return null;
    if (typeof content.ask !== 'string' || !content.ask || content.ask.length > 200) return null;
    if (typeof content.revision !== 'number' || !Number.isInteger(content.revision) || content.revision < 0) return null;
    switch (content.action) {
        case 'decide':
            return DECISIONS.includes(content.option as AskDecision)
                ? { ask: content.ask, revision: content.revision, tap: { action: 'decide', option: content.option as AskDecision } }
                : null;
        case 'pick': {
            const choices = readPick(content.choices);
            return choices ? { ask: content.ask, revision: content.revision, tap: { action: 'pick', choices } } : null;
        }
        case 'close':
        case 'moreTime':
        case 'reviewAgain':
        case 'askAgain':
            return { ask: content.ask, revision: content.revision, tap: { action: content.action } };
        default:
            return null;
    }
}
