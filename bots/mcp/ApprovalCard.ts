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
    /** Only fixed card messages have a translation key. Leave the App's own text as it was sent. */
    resultKind?: 'worked' | 'failed' | 'notSent' | 'ownChat';
    unknown?: boolean;
    typed?: boolean;
    closed?: boolean;
    expired?: boolean;
}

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
    checkAt?: { label: string; url: string };
    /**
     * A ready-made App's action on the person's own Brick (game "Ask, Do, Ignore" for Bricks): the card links to what the Brick may do
     * with that App. `botId` is the Brick, `serverId` its grant of the App, `name` the App's name. The game shows the link only on
     * the viewer's own Brick.
     */
    app?: { botId: string; serverId: string; name: string };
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

/**
 * First words that make a title an order ("Create issue"), so it can be the Yes button and lend its verb to the No button.
 * An App names its actions as it likes ("Account and plan" gave "Don't account"), so only words that are clearly verbs are
 * here: one that is as often a name ("Order history", "Release notes", "Call logs") is left out, and gets the plain words.
 */
const ACTION_VERBS = new Set(
    (
        'accept add apply approve archive ask assign attach book browse buy cancel change check clear clone close commit ' +
        'complete compose configure confirm connect continue convert create deactivate decline delegate delete deploy describe ' +
        'disable disconnect dismiss download duplicate edit enable execute export fetch fill find forget forward generate get ' +
        'give grant import insert invite join list lock make mark merge modify move mute navigate open pause pay ' +
        'post publish purchase push read rebase refresh refund register reject remember remove rename render reopen replace reply ' +
        'rerun reschedule reset resolve restart restore resume retrieve retry revoke run save schedule search see select send ' +
        'set share show skip snooze start stop submit subscribe summarize summon sync take transfer translate trash unarchive ' +
        'unassign unlink unlock unpin unpublish unshare unstar unsubscribe update upload upsert use validate verify walk write'
    ).split(' ')
);

function startsWithVerb(title: string): boolean {
    return ACTION_VERBS.has(title.split(/\s+/)[0]?.toLowerCase() ?? '');
}

/** "Don't create" from "Create issue"; a verb on its own says "Don't do it". */
function declineLabel(title: string): string {
    const [first, ...rest] = title.split(/\s+/);
    return rest.length ? `Don't ${first.toLowerCase()}` : "Don't do it";
}

/** Words for the two buttons that are not the title: the card before making more than the limit (#1662) says its own. */
export interface ButtonWords {
    approve: string;
    decline: string;
}

export function cardOptions(title: string, offer: RememberOffer | null, words?: ButtonWords): Array<{ id: AskDecision; label: string }> {
    // A title that is not clearly an order stays the card's heading, and the buttons say Allow and Don't allow
    const plain = !words && !startsWithVerb(title);
    const approve = plain ? 'Allow' : clip(words?.approve ?? title, LABEL_MAX);
    const options: Array<{ id: AskDecision; label: string }> = [{ id: 'approve', label: approve }];
    if (offer) {
        const withPhrase = offer.phrase ? `${approve}, and allow more with ${offer.phrase} in this chat` : `${approve}, and allow more like this in this chat`;
        options.push({ id: 'approveAndRemember', label: withPhrase.length <= LABEL_MAX ? withPhrase : clip(`${approve}, and allow more like this in this chat`, LABEL_MAX) });
    }
    options.push({ id: 'decline', label: clip(words?.decline ?? (plain ? "Don't allow" : declineLabel(title)), LABEL_MAX) });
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
    /** Drawn open, not folded to its first lines. */
    unfolded?: boolean;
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
        lines: facts.lines,
        options: cardOptions(facts.title, everyTime ? null : facts.offer, facts.buttons),
        ...(everyTime ? { everyTime: true } : {}),
        ...(facts.notReviewed ? { notReviewed: true } : {}),
        ...(facts.unfolded ? { unfolded: true } : {}),
        ...(facts.checkAt ? { checkAt: facts.checkAt } : {}),
        ...(facts.app ? { app: { botId: facts.app.botId, serverId: facts.app.serverId, name: clip(facts.app.name, 120) } } : {}),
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

/** The result and any words that introduce it share the same space on a card. */
export function cardResult(line: string): string {
    return clip(line, RESULT_MAX);
}

/**
 * Whether an App's text reads as something said to a person. An App writes its answers for the model, so one with data in
 * it, or names from its code ("next_cursor", "call create_song directly"), is not. Addresses, handles ("@sara_k") and file
 * names ("Budget_2026.xlsx") are left out of the check.
 */
export function readsForPeople(text: string): boolean {
    const words = text.replace(/\S+(?:@|:\/\/)\S+|(?<!\S)[(“"']?@\w+|\S+\.[a-z0-9]{2,5}(?!\w)/gi, ' ');
    return !looksLikeData(text) && !/[{}`]|<\/?[a-z][^<>]*>|[a-z0-9]_[a-z0-9]/i.test(words);
}

/** The tool's texts, each on one line. */
function textLines(result: unknown): string[] {
    const items = Array.isArray(result) ? result : [result];
    return items.flatMap((item) => {
        const text = typeof item === 'string' ? item : isPlain(item) && item.type === 'text' && typeof item.text === 'string' ? item.text : undefined;
        const line = text?.replace(/\s+/g, ' ').trim();
        return line ? [line] : [];
    });
}

/**
 * What the tool gave back, on one short line for the card: its first text that is short and reads for people, or nothing.
 * Anything else is never a line on the card: the bot says what came back in its own words (it is still told what came
 * back, see `resultText`).
 */
export function resultLine(result: unknown): string | undefined {
    // The length first: `readsForPeople` is slow on a very long text, and the bot does nothing else meanwhile
    return textLines(result).find((line) => line.length <= RESULT_MAX && readsForPeople(line));
}

/**
 * A look-up's answer for a card in a bubble, the one place the asker reads it (there the bot says only the title): the
 * first text whose shown part reads for people, cut when it is long. What is cut away is not checked: nobody sees it, and
 * `readsForPeople` is slow on a very long text.
 */
export function answerLine(result: unknown): string | undefined {
    for (const line of textLines(result)) {
        let checked = line;
        if (line.length > RESULT_MAX) {
            const shown = line.slice(0, RESULT_MAX - 1);
            // Without the word the cut goes through: half a file name would read as a name from code
            const whole = /\S/.test(line.charAt(RESULT_MAX - 1)) ? shown.replace(/\S+$/, '') : shown;
            checked = whole.trim() ? whole : shown;
        }
        if (readsForPeople(checked)) return cardResult(line);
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

/** The ids of a pick on a question card: one to four distinct "c1".."c4". Anything else is not a pick. */
export function readPick(value: unknown): string[] | null {
    if (!Array.isArray(value) || value.length < 1 || value.length > 4) return null;
    if (!value.every((item) => typeof item === 'string' && /^c[1-4]$/.test(item))) return null;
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
