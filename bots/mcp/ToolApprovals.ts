/**
 * ToolApprovals: the card a bot shows in a direct message before a tool that asks first runs, and what each tap does
 * (game #1657, mock 3 approved 4 Nov 2026; Orbit #739 keeps the action).
 *
 * The tool is not held while the card waits. The gate says "ask", the exact call is saved in Orbit and shown on a card,
 * and the model is told it is waiting for the person's OK, so the reply ends and the chat stays free. A tap names only the
 * card and the revision it saw; Orbit decides who wins. An approval runs the arguments that were saved, once: Orbit's claim
 * lets one dispatcher start it, the gate is asked again right before the call, and how it ended is what Orbit is told.
 *
 *  - "Create" (approve) and "Create, and allow more…" (approve and remember) run it; "Don't create" closes it.
 *  - X closes the card and nothing is done. More time gives it another full wait. Review again makes a fresh card from the
 *    saved call, after the checks run again. Ask me again ends what "allow more" remembered.
 *  - Sending anything else closes the person's waiting cards: a typed "yes" never approves. A spoken one does only as the answer to
 *    the card's own question, heard in a call or a held turn (SpokenAsk).
 *  - What went out and got no answer is "may have run": it is never sent again, and the person is told to check.
 *
 * The card and where it sits are kept in this process; after a restart the saved action still takes its tap, and the card
 * is shown again as a new notice instead of being edited.
 */
import { heldTurn, inTurn, privateTurn, type PrivateTurn } from '../client/PrivateTurn';
import { isMailTool } from '../server/BrickAppAnswer';
import { askEdit, askNotice, buildAsk, cardTitle, cardWords, outcomeOf, rememberOffer, resultLine, resultText, type AskAnswer, type AskDecision, type AskField, type CardFacts, type ParsedTap, SIGNED_IN_AGAIN_LINE } from './ApprovalCard';
import { acceptLine, fallbackLine, nameForLine, WORDS_SYSTEM, wordsPrompt, type Moment } from './NearbyWords';
import type { GateCall, GateDecision, ToolGate } from './ToolGate';
import { WORKFLOW_CARD_LINE, WORKFLOW_NOT_ASKED_LINE, WORKFLOW_UNCHECKED_LINE } from './GitHubWorkflowCheck';
import { pluckGitHubAccess, type GitHubAccessCard } from './GitHubAccessCard';
import type { AskLine } from './ApprovalCard';
import { isBatchTool, toolErrorMayHaveRun } from './AppActions';
import { COMPUTER_FILE_JOB_FINGERPRINT, COMPUTER_FILE_OFF_FINGERPRINT, fileJobArgsOf, fileQuestion } from './ComputerFileCard';
import { OWN_ACTION_FINGERPRINT, ownArgsOf } from './OwnActionCard';
import { askToTap, computerTapKind, flaggedDestructive, jobWordsTap, ownTapKind, tapKind, tapLine, unwatchedTap, type TapKind } from './TapOnly';
import { PRIVATE_WORDS_KEY, PrivateWords, stillShowsLine, type PrivateWordsChat, type PrivateWordsStore } from './PrivateWords';
import type { MakeAsk, MakeAsks } from './MakeAsks';
import { askVerbs, cannotSayLine, closesAsk, composeQuestion, notRecordedLine, payKey, refusesOrChanges, refusesSoFar, sayable, SpokenAsks, takesBack, type AskVerb, type ComputerYes, type Heard, type SpokenVerdict } from './SpokenAsk';
import { batchCalls } from './AppBatch';
import { KnownItems } from './KnownItems';
import { keptTimeZone } from '../ai/BrickTasks';
import { hideSecrets } from '../server/hideSecretsInChat';
import type { ToolServerEntry } from './MCPConnector';
import type { ToolHeading } from './ToolCatalog';
import { DEFAULT_CARD_SETTINGS, OrbitActionsUnavailable, type CardSettings, type OrbitActions, type SavedAction } from './OrbitActions';
import type { QuestionField } from './QuestionCard';
import { voiceYesWaitSeconds } from '../voice/settings';
import { QuestionCards, type Asked, type AskInput } from './QuestionCards';
import { batchWords, MakeCounts, quantityOf, type BatchKind } from './ToolQuantity';

/** How long a remembered approval lasts. Recommended values; the bot server's owner can change them. */
/** On a card whose yes was taken back before it ran. */
const CALLED_OFF_LINE = 'You said no after your yes, so nothing was done.';

export const GRANT_IDLE_MINUTES = Math.max(1, Number(process.env.BOT_GRANT_IDLE_MINUTES) || 60);
export const GRANT_ABSOLUTE_MINUTES = Math.max(GRANT_IDLE_MINUTES, Number(process.env.BOT_GRANT_ABSOLUTE_MINUTES) || 8 * 60);

const MAX_CARDS = 2000;
/** How long after an edit that takes "say yes" off a card failed it is sent again, longer each time, and how often. */
const UNSAY_AGAIN_MS = 5_000;
const UNSAY_TRIES = 5;
/** The longest a question asked again waits for its card's edit before it is said. */
const AGAIN_DRAW_WAIT_MS = 1_000;
/** The longest how a card ended waits for the line that says the bot asks (a reply that never says it must not hold it back). */
const ASK_LINE_WAIT_MS = 20_000;

/**
 * Where the card goes in nearby chat and voice (#1658): to the person who asked and nobody else. What everyone reads, and a
 * voice bot says aloud, is one plain line (`say`); the card, its endings and replies only they need go to them alone.
 */
export interface NearbySurface {
    /** The card, or the card as it ended, to this person alone. Throws when the person is no longer in the bubble. */
    card(botId: string, spaceName: string, person: Asker, ask: AskField | QuestionField): Promise<void>;
    /** The number this person (by uuid) has in the bubble now, which a reload changes; undefined when they are not there. */
    playerNow?(botId: string, spaceName: string, person: Asker): number | undefined;
    /** A reply only this person needs: shown to them alone and never said aloud. Its id is the same each time it is sent again. */
    reply(botId: string, spaceName: string, person: Asker, text: string, id: string): Promise<void>;
    /** One line everyone in the bubble reads, and hears from a voice bot. */
    say(botId: string, spaceName: string, line: string): Promise<void>;
    /** The extra AI reply that words a line from the tool's title and the name only. Null when it fails. */
    write(botId: string, system: string, prompt: string): Promise<string | null>;
}

/** Where the card goes: the person's direct message with the bot. */
export interface CardSurface {
    /** Sends a notice and answers its event id. */
    send(botId: string, roomId: string, content: Record<string, unknown>): Promise<string>;
    /** Says a short plain line in the chat. */
    say(botId: string, roomId: string, text: string): Promise<void>;
}

/** Finding and running the tool a saved action names, the way a reply does. */
export interface ToolRunner {
    /** `serverId`: the server the saved action was made for, so a ready-made App's action on its own card is found in that App. */
    find(botId: string, toolName: string, serverId?: string): Promise<ToolServerEntry | null>;
    /** `use` says which attempt this is and what heading the saved action was under, for the check an App on a connection gets (#2001). */
    run(botId: string, entry: ToolServerEntry, toolName: string, args: Record<string, unknown>, playerUuid: string, use: { heading: ToolHeading; callId: string; approved?: boolean; afterCard?: (task: () => Promise<void>) => void; approvedAt?: number; spoken?: boolean; askedAt?: number }): Promise<unknown>;
}

export interface Asker {
    uuid: string;
    name?: string | null;
    /** Their chat ID and whether they are a guest, when a tap in the chat told us (a reply to them needs both). */
    matrixUserId?: string;
    isGuest?: boolean;
    /** Set when the person is in a bubble with the bot (nearby chat and voice): the card then reaches only them (#1658). */
    playerId?: number;
}

/** What the bot says once an approved action ended, so the person hears what happened in the bot's own words. */
export interface Outcome {
    botId: string;
    roomId: string;
    person: Asker;
    title: string;
    /** done: it ran and answered. unknown: it may have run. failed: it did not work. */
    state: 'done' | 'unknown' | 'failed';
    result?: string;
    /** The title names the person's file (a file card): the reply written about it goes only while the chat is still only theirs, checked right before it is sent. */
    namesFile?: boolean;
    /** Whether the card was asked for by words said out loud (game #2004). False only when known to be typed: a card rebuilt after a restart counts as spoken. */
    spoken?: boolean;
    /** When the card was asked for: something said out loud since makes the line about it one that agrees to nothing. */
    askedAt?: number;
    /** The person's spoken yes approved it, not a tap. */
    saidYes?: boolean;
    /** The card a spoken yes approved, so that what is said of it goes to whoever waits for that one. */
    id?: string;
}

export interface ApprovalDeps {
    orbit: OrbitActions;
    cards: CardSurface;
    /** Nearby chat and voice. Without it a call that asks first in a bubble is not run. */
    nearby?: NearbySurface;
    gate: Pick<ToolGate, 'decide'>;
    tools: ToolRunner;
    /** The question cards (#1661): taps on them, and what the person types or says while one waits, are theirs. */
    questions?: QuestionCards;
    /** Whether a room is still only the bot's and this person's, asked right before a goal's card goes into it (the card shows what the step would do). */
    roomStillTheirs?: (botId: string, roomId: string, matrixUserId: string) => boolean;
    /** Whether a direct chat still holds only the Brick and the person it was made for, by what the Brick was last told: for a card whose asker has no chat id (a card the Brick's own tool asked). */
    roomIsOnlyTheirs?: (botId: string, roomId: string, personUuid: string) => boolean;
    /**
     * Whether this room is the person's own direct message with the bot, where a goal's card went. A tap on a goal's card this process
     * does not hold (it restarted since) is believed only from that room, so a tap from any other room neither runs the saved step nor
     * has the card, with the arguments the step was saved with, drawn there.
     */
    directRoomIs?: (botId: string, roomId: string, matrixUserId: string) => Promise<boolean>;
    /**
     * Remembers, for every bot server and across restarts, a goal's saved step whose card could not be shown and whose saved step could not
     * be closed: any server asked for that step shows the card instead of joining a card nobody has. Without it only this process knows.
     */
    unshownCards?: { mark(actionId: string): Promise<void>; marked(actionId: string): Promise<boolean>; clear(actionId: string): Promise<void> };
    /** The bot tells the person how an approved action ended. Never throws. */
    followUp?: (outcome: Outcome) => Promise<void>;
    /**
     * GitHub said no to an approved call (permission card, 7 Dec 2026): the owner's card, where the card that asked was: to them alone in
     * the bubble, or a notice in their direct chat while it is still only theirs. Never throws.
     */
    gitHubCard?: (place: { botId: string; roomId: string; person: Asker; nearby: boolean }, card: GitHubAccessCard) => Promise<void>;
    /**
     * Whether a bubble card's lines may be said to everyone there, kept for every bot server so that a restart does not
     * forget it. A card with nothing kept (or no store that answers) is its person's alone.
     */
    cardAudience?: { keep(actionId: string, audience: CardAudience): Promise<void>; read(actionId: string): Promise<string | null> };
    /** Where a direct chat's words that must not stay (ProposeInput.unsaved) are taken out again (PrivateWords). */
    privateWords?: { chat: PrivateWordsChat; store?: PrivateWordsStore };
    now?: () => number;
}

/** The "Start a new job?" card as the chat takes it (DmReply.newJob). */
export interface NewJobCard {
    title: string;
    running?: string;
    ask?: boolean;
    sayYes?: boolean;
}

/** `typed`: asked by a typed line while its person was alone; its lines are theirs alone, and the rest is as for any typed card. */
export type CardAudience = 'everyone' | 'alone' | 'typed';

export interface ProposeInput {
    botId: string;
    roomId: string;
    person: Asker;
    toolName: string;
    toolTitle?: string;
    entry: ToolServerEntry;
    args: Record<string, unknown>;
    decision: Extract<GateDecision, { kind: 'ask' }>;
    /** Always show a card, even when a remembered approval covers the call (the person tapped Review again). */
    cardOnly?: boolean;
    /** Asked by words said out loud (game #2004): the card stands even for a tool set to run right away. False when known to be typed; absent: not known. */
    spoken?: boolean;
    /**
     * Asked in a call of a direct chat or in a held turn: the person is asked out loud, in words made from the card, and their
     * spoken yes then approves it (SpokenAsk). The line comes back as `line`.
     */
    /** `unread`: asked for in a language the words of paying and deleting can't be read in: a computer job starts with a tap. */
    askAloud?: { arabic: boolean; via?: string; unread?: true };
    /**
     * Words of this card that are saved nowhere (a memory being forgotten): the lines drawn while it waits, and the question said
     * aloud. Orbit keeps `args` alone, and the card that ended is drawn from those.
     */
    unsaved?: { lines: AskLine[]; say: { en: string | null; ar: string | null } };
    /** When it was first asked for. Only a card asked again passes it; absent: now. */
    askedAt?: number;
    /** In a bubble, asked by holding the Brick's button: every line about the card is for that person alone. */
    alone?: boolean;
    /** The card is the one before making more than the bot's limit (#1662): its own words, and nothing is remembered from it. */
    batch?: BatchKind;
    /**
     * A goal or task puts up this card (#2002): it has its own conversation, `task:{itemId}`, never the chat's, so what the person writes in chat
     * does not touch it. It asks every time (nothing is remembered from it), waits as long as Orbit's "Scheduled card wait", and the same thing
     * asked again on a later check joins the card that waits: no second card, and so no second message.
     */
    task?: { itemId: string; work?: { toId: string; claim: string } };
    /**
     * The Brick's owner asked, for themselves: a GitHub card (permission card, 7 Dec 2026) that comes back from the approved call may be
     * shown to them, as it would be from a direct call. Left out (anyone else asked, or the card was rebuilt after a restart), none is.
     */
    ownersCard?: boolean;
}

export type Proposed =
    /** A remembered approval covers this call: run it now, naming it (`grantId`) so that Orbit's send step can refuse once it has ended. */
    | { kind: 'run'; grantId?: string }
    /** The card is shown. What the model is told; in a bubble also the line everyone reads, for the bot to say as its reply. */
    | { kind: 'waiting'; result: Record<string, unknown>; line?: string; lineId?: string }
    /** The card could not be shown, so nothing was done. What the model is told. */
    | { kind: 'failed'; result: Record<string, unknown> };

interface Card {
    botId: string;
    roomId: string;
    person: Asker;
    facts: CardFacts;
    /** The notice the card is in; absent when this process did not send it. */
    eventId?: string;
    /** Whether the action still waits for a tap. */
    waiting: boolean;
    /** Whether the card as the chat last took it says a yes answers it. */
    showsYes?: boolean;
    /** When the card was on the person's screen: only what they write or say after that answers or closes it. */
    shownAt?: number;
    /** In a bubble (#1658): the card went to the person alone, and its ending is one line for everyone. */
    nearby: boolean;
    /** A GitHub card from the approved call may be shown to this person (see ProposeInput.ownersCard). */
    ownersCard?: boolean;
    /** Asked by words said out loud (see ProposeInput.spoken): asking again shows a card again. */
    spoken?: boolean;
    /** See Outcome.saidYes. */
    saidYes?: boolean;
    /** Set when an approved run of it began. */
    dispatched?: boolean;
    /** The question in words saved nowhere (ProposeInput.unsaved). */
    unsavedSay?: { en: string | null; ar: string | null };
    /** That question as it is asked, and its language: a chat line that holds it is marked, and redacted when the card ends. */
    privateQuestion?: string;
    arabic?: boolean;
    /** See Outcome.askedAt. */
    askedAt?: number;
    /** See ProposeInput.alone. */
    alone?: boolean;
    /** Asked by a typed line while its person was alone with the Brick: that turn, so its lines reach nobody else. */
    typedTo?: PrivateTurn;
    /** The line for how it ended has been said, so no ending is said twice. */
    said?: boolean;
    /** Says "no answer" for a card nobody answered in a bubble. */
    timer?: ReturnType<typeof setTimeout>;
    /** How the card ended, as it was last drawn. */
    lastAnswer?: AskAnswer;
    /** The line that says the bot asks has not been said yet: how it ended is said after it, never before. */
    askLine?: Promise<void>;
    askLineSaid?: () => void;
    /** The line that says the bot asks has been said (or waited for as long as it will be). */
    askLineDone?: boolean;
    /** The person wrote again and Orbit is being asked to close it: a new call is not folded into it. */
    closing?: boolean;
    /** The card before making more than the limit (#1662), kept so Review again shows the same one. */
    batch?: BatchKind;
    /** What a bubble's lines call this card when its title holds an amount: the tool's own title. */
    lineTitle?: string;
    /** A tap on it is being carried out: the end of that draws the card. */
    running?: boolean;
    /** A slow edit of the waiting card returned meanwhile, so the chat may still show the buttons. */
    overdrawn?: boolean;
}

/** The card as its question out loud leaves it: a spoken yes answers it, or only a tap does, with who and how much either way. */
function withSpoken(facts: CardFacts, aloud: { kept: boolean; tap: boolean; pay?: AskField['pay'] }): CardFacts {
    if (aloud.tap) return { ...facts, sayYes: false, needsTap: true, pay: aloud.pay };
    return aloud.kept ? { ...facts, sayYes: true, needsTap: false, pay: aloud.pay } : facts;
}

/** Waits for `work`, but no longer than `ms`: it goes on by itself after that. */
async function waitAtMost(work: Promise<unknown>, ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([work, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
    clearTimeout(timer);
}

/** A card of the built-in file actions (a job that uses the person's file, the computer being off for it): its words name the file, the job and the brief. */
const isFileCard = (card: Card): boolean => card.facts.action.toolFingerprint === COMPUTER_FILE_JOB_FINGERPRINT || card.facts.action.toolFingerprint === COMPUTER_FILE_OFF_FINGERPRINT;

/** What the model is told of a card whose question the person is being asked out loud. */
const ASKED_ALOUD_RESULT = {
    status: 'waiting_for_ok',
    message:
        'A card shows them what will happen, and they are asked out loud whether to go ahead: their yes, or a tap on the card, does it. ' +
        'Nothing was done yet. Write nothing more and do not call the tool again.',
};
/** The same where no spoken yes does it (TapOnly.ts). */
const ASKED_TO_TAP_RESULT = {
    status: 'waiting_for_ok',
    message:
        'A card shows them what will happen, and they are told out loud that it needs a tap. Only their tap on the card does it: ' +
        'nothing they say does. Nothing was done yet. Write nothing more and do not call the tool again.',
};

const WAITING_RESULT = {
    status: 'waiting_for_ok',
    message:
        "A card asking for the person's OK was shown in this chat. Nothing was done yet. Say in one short line what you asked them to confirm, " +
        'and do not ask again or call the tool again: wait for them to tap. If they type something else instead, the card closes and nothing is done.',
};

/** What a run is told when a card for its step was put in the person's chat: the card is the message, so the run only ends. */
const WAITING_TASK_RESULT = {
    status: 'waiting_for_ok',
    message:
        "A card asking for the person's OK was put in their chat. Nothing was done yet, and you do not tell them about it yourself: the card does. " +
        'Do not call this tool again. End this check now with finish_check, and say in waiting_for what you wait for.',
};

/** The same, when the person was already asked this very thing on an earlier check and the card still waits. */
const ALREADY_ASKED_TASK_RESULT = {
    status: 'waiting_for_ok',
    message:
        'The person was already asked this, and the card still waits for them. Nothing was done, and nothing new is said to them. ' +
        'Do not call this tool again. End this check now with finish_check, and say in waiting_for what you wait for.',
};

/** The same, in a bubble: the line everyone reads is the bot's whole reply, and nothing from the card goes in it. */
const WAITING_NEARBY_RESULT = {
    status: 'waiting_for_ok',
    message:
        "A card asking for the person's OK was shown to them alone, and the chat was told in one line. Nothing was done yet. " +
        'Write nothing more about it: other people can read this chat, and the card is private. Do not call the tool again.',
};

/** What the model is told when a card could not be shown: no OK, no action. */
/** Headings a goal's or task's run never does by itself: it asks for this occurrence on a card, whatever the setting says. */
export const TASK_ALWAYS_ASK: readonly ToolHeading[] = ['makesNew', 'deletesOrSends'];

const NO_CARD_RESULT = { error: "The card asking for the person's OK could not be shown, so this was not done. Tell them to try again in a moment." };

/** The game shows at most this many lines on a card (ApprovalCard LINES_MAX). */
const CARD_LINES_MAX = 20;

/**
 * A card that also asks about changing a GitHub Actions workflow ends with that line, always shown: when the call's own lines fill the card,
 * the last of them makes room for it.
 */
export function withWorkflowLine(lines: AskLine[], coversWorkflows: boolean, unchecked = false): AskLine[] {
    // A card that asks about the workflow already says what Orbit found; the other line is for one that could not be checked
    const line = coversWorkflows ? WORKFLOW_CARD_LINE : unchecked ? WORKFLOW_UNCHECKED_LINE : null;
    if (!line) return lines;
    const kept = lines.length < CARD_LINES_MAX ? lines : [...lines.slice(0, CARD_LINES_MAX - 2), { text: `…and ${lines.length - (CARD_LINES_MAX - 2)} more details` }];
    return [...kept, { text: line }];
}

export class ToolApprovals {
    private readonly cards = new Map<string, Card>();
    private readonly dispatching = new Set<string>();
    /** Who is waiting to hear how what a spoken yes to a card set off ended (onYesEnded). */
    private readonly yesEnds = new Map<string, (state: Outcome['state']) => void>();
    private readonly proposing = new Map<string, Promise<Proposed>>();
    /** A goal's saved step whose card could not be shown and whose saved step could not be closed: the next ask for it shows the card instead of joining a card nobody has. */
    private readonly unshown = new Set<string>();
    /** Of those, the ones whose note could not be written to the shared store: only this process knows, so only its note counts. */
    private readonly unshownHereOnly = new Set<string>();
    /** Steps whose card was shown but whose "no card" marker could not be cleared in the shared store: the marker there is out of date, and is cleared again. */
    private readonly staleMarks = new Set<string>();
    private staleTimer: ReturnType<typeof setTimeout> | undefined;
    /** A person's card in a bubble that closed because they said something else: a new card for the same tool is a change (#1658). */
    private readonly changing = new Map<string, number>();
    /** The replies only a person saw in a bubble, kept a while so they come back with the person after a reload (#1658). */
    private readonly replies = new Map<string, Array<{ id: string; text: string; at: number }>>();
    private replyCount = 0;
    /** People who allowed more in a bubble, so their messages there keep it alive without asking Orbit every time. */
    private readonly remembering = new Set<string>();
    /** How many things each request has made so far (#1662). */
    private readonly made: MakeCounts;
    private readonly spokenAsks: SpokenAsks;
    /** What each App has named in each person's chat, so a spoken question can say which thing an id is (KnownItems). */
    private readonly items: KnownItems;
    /** Who said no or wait after their last spoken yes (by SpokenAsks.key): what that yes has not started yet is not started. */
    private readonly calledOffSince = new Set<string>();
    /** The "Start a new job?" cards in direct chats that still say a yes starts it, by SpokenAsks.key. `takeBack`: the edit that stops one saying so. */
    private readonly jobCards = new Map<string, { cardId: string; takeBack: Record<string, unknown>; offer?: NewJobCard }>();
    private readonly words?: PrivateWords;
    /** How long after the question a yes may begin. */
    private readonly yesWaitMs: number;
    private readonly now: () => number;

    constructor(private readonly deps: ApprovalDeps) {
        this.now = deps.now ?? Date.now;
        this.made = new MakeCounts(this.now);
        this.spokenAsks = new SpokenAsks(this.now);
        this.items = new KnownItems(this.now);
        this.yesWaitMs = voiceYesWaitSeconds() * 1000;
        const words = deps.privateWords;
        if (words) this.words = new PrivateWords(words.chat, words.store, (record) => deps.cards.say(record.botId, record.roomId, stillShowsLine(record.arabic)), this.now);
    }

    /** At start-up: the words a card from before a restart left in a chat are taken out once it has expired. */
    clearPrivateWords(): void {
        this.words?.start();
    }

    /** A line about to go into this chat holds a question whose words must not stay: the mark it is sent with, and that question. */
    privateQuestionIn(botId: string, roomId: string, text: string): { mark: Record<string, unknown>; question: string; id: string } | undefined {
        if (!this.words) return undefined;
        const holding = [...this.cards].filter(([, card]) => card.botId === botId && card.roomId === roomId && !!card.privateQuestion && text.includes(card.privateQuestion));
        // The same words can have been asked before: the card that waits now, else the newest
        const found = holding.find(([, card]) => card.waiting) ?? holding.at(-1);
        return found ? { mark: { [PRIVATE_WORDS_KEY]: found[0] }, question: found[1].privateQuestion!, id: found[0] } : undefined;
    }

    /** That line reached the chat: when its card has ended meanwhile, it is taken out now. */
    privateLineSent(id: string): void {
        void this.words?.sent(id);
    }

    /* ------------------------------------ the card ------------------------------------ */

    /** A call the gate says needs an OK: a remembered approval that covers it, or a card. Never throws. */
    async propose(input: ProposeInput): Promise<Proposed> {
        // The same call asked for twice at the same moment (a model repeating itself in one round) is one question
        // The App's grant is part of it: two Apps (or two grants) with the same action and inputs are two questions
        const key = JSON.stringify([input.botId, input.roomId, input.person.uuid, input.entry.serverId, input.toolName, input.args, input.decision.fingerprint, input.decision.heading, input.decision.notReviewed, !!input.cardOnly, input.batch ?? null, input.task?.itemId ?? null, input.task?.work ?? null]);
        const running = this.proposing.get(key);
        // Asked in a held turn while the same card is being made: that card is its person's alone from now on
        if (running) {
            if (!this.askedAlone(input)) return running;
            return running.then(async (proposed) => {
                const same = this.findWaiting(input.botId, input.roomId, input.person.uuid, input.entry.serverId, input.toolName, input.args, input.decision, input.task ? taskKeyOf(input.task.itemId) : conversationKeyOf(input.roomId, input.person.playerId !== undefined));
                if (same) await this.madeAlone(same);
                return proposed;
            });
        }
        const run = this.proposeNow(input)
            // Its question, or the card alone, may have taken the yes away from another card
            .then(async (proposed) => (await this.unsay(input.botId, input.roomId, input.person), proposed))
            .finally(() => {
                if (this.proposing.get(key) === run) this.proposing.delete(key);
            });
        this.proposing.set(key, run);
        return run;
    }

    /** Whether this call is asked in a bubble by holding the Brick's button, or by what carries on from that. */
    private askedAlone(input: ProposeInput): boolean {
        return !input.task && input.person.playerId !== undefined && (input.alone === true || heldTurn()?.playerId === input.person.playerId);
    }

    private async madeAlone(card: Card): Promise<void> {
        card.alone = true;
        await this.keepAudience(card.facts.action.id, 'alone');
    }

    private async keepAudience(actionId: string, audience: CardAudience): Promise<void> {
        // Not kept is not public: a card read back with nothing kept is its person's alone
        await this.deps.cardAudience?.keep(actionId, audience).catch((error) => console.warn(`[ToolApprovals] Could not keep who ${actionId} is for:`, errorText(error)));
    }

    /** A tool answered in this person's chat: the names in its answer may be said when an id of theirs is asked about. */
    noteResult(botId: string, roomId: string, personUuid: string, entry: ToolServerEntry, toolName: string, args: unknown, result: unknown): void {
        this.items.note({ botId, roomId, person: personUuid, serverId: entry.serverId, connectionId: entry.connectionId }, toolName, args, result);
    }

    /**
     * Whether an "allow more" this person gave in this chat covers this call now, without showing any card. For a ready-made App's
     * batch that holds several actions that ask first: each is looked up on its own. Answers that approval's id. Never throws: not knowing is a no.
     */
    async remembered(input: Pick<ProposeInput, 'botId' | 'roomId' | 'person' | 'toolName' | 'entry' | 'args' | 'decision'>): Promise<string | false> {
        const { decision } = input;
        // A workflow change is asked about every time: no "allow more" covers it
        if (decision.notReviewed || decision.heading === 'deletesOrSends' || decision.coversWorkflows) return false;
        try {
            const nearby = input.person.playerId !== undefined;
            const grant = await this.deps.orbit.findGrant(input.botId, {
                requesterKey: input.person.uuid,
                conversationKey: conversationKeyOf(input.roomId, nearby),
                connectionRef: input.entry.serverId,
                toolName: input.toolName,
                heading: decision.heading,
                toolFingerprint: decision.fingerprint,
                policyRevision: decision.policyRevision,
                arguments: input.args,
            });
            return grant?.grantId ?? false;
        } catch {
            return false;
        }
    }

    private async proposeNow(input: ProposeInput): Promise<Proposed> {
        const { botId, roomId, person, entry, toolName, args, decision } = input;
        const task = input.task;
        // A goal's card goes to the person's own direct message, never to a bubble
        const nearby = task ? false : person.playerId !== undefined;
        if (nearby && !this.deps.nearby) return { kind: 'failed', result: NO_CARD_RESULT };
        const base = {
            requesterKey: person.uuid,
            conversationKey: task?.work ? `work:${task.itemId}` : task ? taskKeyOf(task.itemId) : conversationKeyOf(roomId, nearby),
            ...(task?.work ? { work: { ...task.work, roomId } } : {}),
            connectionRef: entry.serverId,
            toolName,
            heading: decision.heading,
            toolFingerprint: decision.fingerprint,
            policyRevision: decision.policyRevision,
            arguments: args,
            ...(decision.coversWorkflows ? { coversWorkflows: true as const } : {}),
        };
        try {
            // The same call asked for again while its card still waits (a turn asked again, or the model repeating itself)
            // is that card: no second card, so one tap can never run it twice
            let sameCard = this.findWaiting(botId, roomId, person.uuid, entry.serverId, toolName, args, decision, base.conversationKey);
            // Unless the App was signed in again since: that card can no longer be answered, so it is shown closed and a new one is asked
            const kept = sameCard ? await this.deps.orbit.read(botId, sameCard.facts.action.id).catch(() => null) : null;
            if (sameCard && kept && endedBySignIn(kept)) {
                await this.redrawFor(sameCard.facts.action.id, sameCard, kept);
                sameCard = undefined;
            }
            if (sameCard) {
                if (input.unsaved) sameCard.unsavedSay = input.unsaved.say;
                if (input.askAloud) sameCard.arabic = input.askAloud.arabic;
                // Asked out loud again, or for the first time: the card says a yes answers it
                const again = task ? undefined : this.askAloud(sameCard, input);
                if (again) sameCard.facts = withSpoken(sameCard.facts, again);
                // Asked for again by voice: what carries on from its tap is taken as said. Never the other way round: a
                // typed turn that asks again may be the model repeating what was said, which cannot be told apart here
                if (input.spoken) sameCard.spoken = true;
                if (this.askedAlone(input)) await this.madeAlone(sameCard);
                else {
                    // Asked for again by typing while alone with the Brick: how it ends is for that person only from now on
                    const typedAgain = privateTurn();
                    if (nearby && !task && !sameCard.alone && typedAgain?.typed && typedAgain.playerId === person.playerId) {
                        sameCard.typedTo = typedAgain;
                        await this.keepAudience(sameCard.facts.action.id, 'typed');
                    }
                }
                // The same call asked twice can get different checks: when this one could not finish its check, the waiting card says so too
                if (decision.workflowUnchecked && !decision.coversWorkflows && !this.dispatching.has(sameCard.facts.action.id) && sameCard.waiting && !sameCard.closing && !sameCard.facts.lines.some((line) => line.text === WORKFLOW_UNCHECKED_LINE)) {
                    sameCard.facts = { ...sameCard.facts, lines: withWorkflowLine(sameCard.facts.lines, false, true) };
                    await this.redraw(sameCard.facts.action.id, sameCard, undefined);
                }
                // Drawn again each time it is asked aloud: a game offers "say yes" only on a card written during the call it is in
                if ((again?.kept || again?.tap) && sameCard.waiting && !sameCard.closing && !this.dispatching.has(sameCard.facts.action.id)) await this.redraw(sameCard.facts.action.id, sameCard, undefined);
                if (again) return { kind: 'waiting', result: again.result, line: again.line, lineId: sameCard.facts.action.id };
                return { kind: 'waiting', result: task ? ALREADY_ASKED_TASK_RESULT : nearby ? WAITING_NEARBY_RESULT : WAITING_RESULT };
            }
            // Making more than the limit is asked every time: nothing allowed before covers it. A goal's step asks every time too.
            if (!task && !input.cardOnly && !input.batch && !decision.notReviewed && !decision.coversWorkflows && decision.heading !== 'deletesOrSends') {
                const grant = await this.deps.orbit.findGrant(botId, base);
                if (grant) return { kind: 'run', grantId: grant.grantId };
            }
            const offer = input.batch || task || decision.coversWorkflows ? null : rememberOffer(args, decision.heading, decision.notReviewed);
            const words = input.batch ? batchWords(input.batch) : null;
            let action: SavedAction;
            let wait: number;
            if (task) {
                // Orbit sets the wait of a goal's card (a super admin's "Scheduled card wait"), and says when it is the card already waiting
                const saved = await this.deps.orbit.createOrJoin(botId, { ...base, proposalKey: randomKey(), rememberScope: null });
                if (!saved.created && !(await this.noCardShown(saved.action.id))) return { kind: 'waiting', result: ALREADY_ASKED_TASK_RESULT };
                action = saved.action;
                wait = Math.max(1, Math.round((Date.parse(action.reviewExpiresAt) - this.now()) / 60_000));
            } else {
                wait = (await this.deps.orbit.cardSettings(botId)).cardWaitMinutes;
                action = await this.deps.orbit.create(botId, {
                    ...base,
                    proposalKey: randomKey(),
                    rememberScope: offer?.scope ?? null,
                    reviewMinutes: wait,
                });
            }
            // A batch call of the App link ("run these tools") is named by what its tools do. The card before making more than the
            // limit keeps its own title and buttons.
            const said = cardWords(toolName, words ? words.title : input.toolTitle, args, entry.inputSchema, entry.serverName, entry.serverId);
            const facts: CardFacts = {
                action,
                title: words ? cardTitle(toolName, words.title) : said.title,
                ...(entry.serverName ? { actsAs: entry.serverName } : {}),
                lines: input.unsaved ? input.unsaved.lines : withWorkflowLine([...(words?.lines ?? []), ...said.lines], decision.coversWorkflows === true, decision.workflowUnchecked === true),
                ...(input.unsaved ? { endedLines: said.lines } : {}),
                offer,
                notReviewed: decision.notReviewed,
                waitMinutes: wait,
                ...(words ? { buttons: { approve: words.approve, decline: words.decline } } : said.buttons ? { buttons: said.buttons } : {}),
                ...(said.unfolded ? { unfolded: true } : {}),
                ...appOf(entry, task?.work?.toId ?? botId),
                ...grantOf(entry),
            };
            const typed = privateTurn();
            const card: Card = {
                botId,
                roomId,
                person,
                facts,
                waiting: true,
                nearby,
                ...(input.unsaved ? { unsavedSay: input.unsaved.say } : {}),
                ...(input.askAloud ? { arabic: input.askAloud.arabic } : {}),
                ...(nearby && !task && typed?.typed && typed.playerId === person.playerId ? { typedTo: typed } : {}),
                ...(input.ownersCard ? { ownersCard: true } : {}),
                ...(input.spoken !== undefined ? { spoken: input.spoken } : {}),
                ...(this.askedAlone(input) ? { alone: true } : {}),
                // A goal's card is raised by a check, not asked for in the chat: with no time, what carries on from it counts as spoken
                ...(task ? {} : { askedAt: input.askedAt ?? Date.now() }),
                ...(input.batch ? { batch: input.batch, lineTitle: cardTitle(toolName, input.toolTitle) } : {}),
            };
            if (nearby) {
                // Kept before the card can be tapped, so a restart knows whom its lines are for
                await this.keepAudience(action.id, card.alone ? 'alone' : card.typedTo ? 'typed' : 'everyone');
                // Said before the card can be tapped: how it ends is never said ahead of the line that asks
                card.askLine = new Promise<void>((resolve) => {
                    const done = () => {
                        card.askLineDone = true;
                        resolve();
                    };
                    card.askLineSaid = done;
                    const timer = setTimeout(done, ASK_LINE_WAIT_MS);
                    timer.unref?.();
                });
            }
            // Worked out before the card goes out, so the card can say that a yes answers it. It counts only once heard
            const aloud = task ? undefined : this.askAloud(card, input);
            if (aloud) card.facts = withSpoken(card.facts, aloud);
            try {
                // Someone may have joined the room while Orbit saved the card: then it goes nowhere, and the saved step is closed below
                if (task?.work && (action.work?.toId !== task.work.toId || action.work.roomId !== roomId || action.work.matrixUserId !== person.matrixUserId)) throw new Error('Work origin changed');
                if (task && person.matrixUserId && this.deps.roomStillTheirs && !this.deps.roomStillTheirs(botId, roomId, person.matrixUserId)) throw new Error('The chat is not only theirs any more');
                card.eventId = await this.sendCard(card, buildAsk(card.facts, this.now()), false);
                card.shownAt = this.now();
                // Held before anything is awaited again: the person may tap it at once, and the tap must find this card, not make another
                this.keep(action.id, card);
                if (task) await this.cardShown(action.id);
            } catch (error) {
                // No card, no OK: the saved action is closed so a tap can never find it
                const key = SpokenAsks.key(botId, roomId, person.uuid);
                if (aloud && this.spokenAsks.get(key)?.cardId === action.id) this.spokenAsks.drop(key);
                console.warn(`[ToolApprovals] Could not show the card for ${toolName}:`, errorText(error));
                const closed = await this.deps.orbit.cancel(botId, action.id, { actorKey: person.uuid, revision: action.revision }).then(
                    () => true,
                    () => false
                );
                // Still waiting at Orbit with no card: the same step asked again must show it, not join it
                if (task && !closed) await this.cardNotShown(action.id);
                else if (task) await this.cardShown(action.id);
                // The words may have reached the chat all the same
                void this.words?.end(action.id);
                return { kind: 'failed', result: NO_CARD_RESULT };
            }
            const asked = aloud ? { result: aloud.result, line: aloud.line } : undefined;
            // A card with words that must not stay ends on its own too, so they are taken out
            if (!nearby && card.facts.endedLines) this.scheduleExpiry(action.id, card);
            if (!nearby) return asked ? { kind: 'waiting', ...asked, lineId: action.id } : { kind: 'waiting', result: task ? WAITING_TASK_RESULT : WAITING_RESULT };
            this.scheduleExpiry(action.id, card);
            // One line for everyone: the bot needs an OK, or it changed what it asks (the person said something else)
            const moment: Moment = this.takeChange(botId, roomId, person.uuid, toolName) ? 'changed' : 'ask';
            if (asked) return { kind: 'waiting', ...asked, lineId: action.id };
            return { kind: 'waiting', result: WAITING_NEARBY_RESULT, line: await this.lineFor(card, moment), lineId: action.id };
        } catch (error) {
            console.warn(`[ToolApprovals] Could not ask for an OK for ${toolName}:`, errorText(error));
            return { kind: 'failed', result: NO_CARD_RESULT };
        }
    }

    /**
     * Whether this saved step of a goal is known to have no card. When the shared store can be read it is the answer: another bot server may
     * have shown the card since this one failed to, and this process's own note is then out of date. Only a note that never reached the store,
     * or a store that cannot be read, is believed here alone.
     */
    private async noCardShown(actionId: string): Promise<boolean> {
        const store = this.deps.unshownCards;
        // The card was shown here, and the marker that said otherwise could not be cleared: it is out of date, whatever the store still holds
        if (this.staleMarks.has(actionId)) {
            if (store) {
                await store.clear(actionId).then(
                    () => this.staleMarks.delete(actionId),
                    () => undefined
                );
            }
            return false;
        }
        if (this.unshown.has(actionId)) {
            if (!store || this.unshownHereOnly.has(actionId)) return true;
            try {
                if (await store.marked(actionId)) return true;
            } catch {
                return true;
            }
            this.unshown.delete(actionId);
            return false;
        }
        return (await store?.marked(actionId).catch(() => false)) ?? false;
    }

    private async cardNotShown(actionId: string): Promise<void> {
        this.staleMarks.delete(actionId);
        this.unshown.add(actionId);
        await this.deps.unshownCards?.mark(actionId).then(
            () => this.unshownHereOnly.delete(actionId),
            () => void this.unshownHereOnly.add(actionId)
        );
    }

    private async cardShown(actionId: string): Promise<void> {
        this.unshown.delete(actionId);
        this.unshownHereOnly.delete(actionId);
        // A clear that fails (the store is down) is kept, and tried again, or another bot server would find the old marker and take the shown card for a missing one
        await this.deps.unshownCards?.clear(actionId).then(
            () => this.staleMarks.delete(actionId),
            () => {
                this.staleMarks.add(actionId);
                // A safety limit: a step that is never asked again leaves its entry here, so the oldest go
                if (this.staleMarks.size > 500) this.staleMarks.delete(this.staleMarks.keys().next().value as string);
                this.retryStaleMarks();
            }
        );
    }

    /** Clears the markers that could not be cleared, every half minute, until the store takes them: no bot server should find a marker for a card that is shown. */
    private retryStaleMarks(): void {
        if (this.staleTimer || this.staleMarks.size === 0 || !this.deps.unshownCards) return;
        this.staleTimer = setTimeout(() => {
            this.staleTimer = undefined;
            const store = this.deps.unshownCards;
            if (!store) return;
            void Promise.all(
                [...this.staleMarks].map((id) =>
                    store.clear(id).then(
                        () => void this.staleMarks.delete(id),
                        () => undefined
                    )
                )
            ).then(() => this.retryStaleMarks());
        }, 30_000);
        this.staleTimer.unref?.();
    }

    /* ------------------------------------- asked out loud ------------------------------------- */

    /**
     * The words that ask the person about this card out loud, and what the model is told. A question only from the card's own
     * facts; one that can't be said so says to tap. Undefined when not asked aloud, or when another card's question is on its way.
     */
    private askAloud(card: Card, input: ProposeInput): { result: Record<string, unknown>; line: string; kept: boolean; tap: boolean; pay?: AskField['pay'] } | undefined {
        if (!input.askAloud) return undefined;
        const { facts } = card;
        const { arabic } = input.askAloud;
        const [first, second] = batchCalls(facts.action.arguments) ?? [];
        const own = facts.action.toolFingerprint === OWN_ACTION_FINGERPRINT ? ownArgsOf(facts.action.arguments) : null;
        // Paying and deleting are never done by a spoken yes, whatever the question says (TapOnly.ts)
        const kind = this.tapKindOf(card, input);
        const tap = kind ? tapLine(kind, arabic) : undefined;
        const only = first && !second ? first : { slug: facts.action.toolName, args: facts.action.arguments };
        const pay = own ? undefined : payKey({ toolName: only.slug, title: facts.title, actsAs: facts.actsAs, lines: facts.lines, args: only.args });
        const key = SpokenAsks.key(card.botId, card.roomId, card.person.uuid);
        const ask = { cardId: facts.action.id, revision: facts.action.revision, arabic, via: input.askAloud.via, ...(isFileCard(card) || own?.kind === 'job' ? { ofJob: true } : {}) };
        const composed = this.questionFor(card, input, arabic);
        const question = composed && tap ? sayable(askToTap(composed, tap)) : composed;
        if (!question) {
            // A yes to "check the card and tap" is still told what the tap does
            if (tap) this.spokenAsks.prepare(key, { ...ask, question: cannotSayLine(arabic), sends: false, tap, unsaid: true });
            return { result: WAITING_RESULT, line: cannotSayLine(arabic), kept: false, tap: !!tap, pay };
        }
        const acting = first && !second ? first.slug : facts.action.toolName;
        const sends = /send|reply|forward|share|publish|invite|post/i.test(`${acting} ${facts.title}`) && !takesBack(acting, facts.title);
        const verbs = askVerbs(facts.action.toolName, facts.title, own?.approve ?? '', ...(batchCalls(facts.action.arguments)?.map((call) => call.slug) ?? []));
        const kept = this.spokenAsks.prepare(key, { ...ask, question, sends, verbs, ...(tap ? { tap } : {}) });
        if (kept && card.unsavedSay) card.privateQuestion = question;
        return kept ? { result: tap ? ASKED_TO_TAP_RESULT : ASKED_ALOUD_RESULT, line: question, kept, tap: !!tap, pay } : undefined;
    }

    /** Whether this card is one only a tap may answer, and why, from what it holds (TapOnly.ts). */
    private tapKindOf(card: Card, input: ProposeInput): TapKind | null {
        const { facts } = card;
        // Starting a job on a file: as any job, tapped where its words say to pay or delete
        if (isFileCard(card)) {
            const file = fileJobArgsOf(facts.action.arguments);
            // Its own "only reads" flag is the model's word, so the words are read whatever it says
            return input.askAloud?.unread || (file && jobWordsTap(`${file.job}. ${file.details}`)) ? 'start' : null;
        }
        if (facts.action.toolFingerprint === OWN_ACTION_FINGERPRINT) {
            const own = ownArgsOf(facts.action.arguments);
            return own ? ownTapKind(own) ?? (own.kind === 'job' && input.askAloud?.unread ? 'start' : null) : 'confirm';
        }
        return tapKind({
            name: facts.action.toolName,
            args: facts.action.arguments,
            title: facts.title,
            heading: input.decision.heading,
            ...(facts.actsAs ? { app: facts.actsAs } : {}),
            destructive: flaggedDestructive(input.entry, facts.action.toolName),
            notReviewed: input.decision.notReviewed || input.decision.coversWorkflows === true,
        });
    }

    /** The card's question from its own facts, or null when it can't be said from them. */
    private questionFor(card: Card, input: ProposeInput, arabic: boolean): string | null {
        const { facts } = card;
        // Our own two kinds of card: the question is made from what they were saved with, which is what runs
        if (isFileCard(card)) return fileQuestion(facts.action.toolName, facts.action.arguments, arabic);
        if (facts.action.toolFingerprint === OWN_ACTION_FINGERPRINT) {
            const own = ownArgsOf(facts.action.arguments);
            const say = card.unsavedSay ?? own?.say;
            const words = own && say ? (arabic ? say.ar : say.en) : null;
            return words ? sayable(words) : null;
        }
        const calls = batchCalls(facts.action.arguments);
        if ((calls?.length ?? 0) > 1 || input.decision.coversWorkflows) return null;
        // A batch of one is the action in it: its name and inputs say what is spent
        const [only] = calls ?? [{ slug: facts.action.toolName, args: facts.action.arguments }];
        const scope = { botId: card.botId, roomId: card.roomId, person: card.person.uuid, serverId: input.entry.serverId, connectionId: input.entry.connectionId };
        return composeQuestion(
            {
                toolName: only.slug,
                title: facts.title,
                ...(facts.actsAs ? { actsAs: facts.actsAs } : {}),
                lines: facts.lines,
                notReviewed: facts.notReviewed,
                args: only.args,
                known: (kind, id) => this.items.find(scope, kind, id, only.args),
                timeZone: keptTimeZone(card.botId, card.person.uuid),
            },
            arabic
        );
    }

    /**
     * A question about the computer, said in the turn's own words: a plain yes to it is handed back to the turn. False when the
     * words can't be said as written, or another question is on its way.
     */
    askComputer(botId: string, roomId: string, person: Asker, ask: { question: string; then: ComputerYes; arabic?: boolean; via?: string; verbs?: AskVerb[]; tap?: string }): boolean {
        if (!sayable(ask.question)) return false;
        const verbs: AskVerb[] = ask.then.kind === 'control' ? [] : ask.then.kind === 'make' ? ['make'] : ['start', 'run'];
        // Whether only a tap does it is TapOnly.ts's to say, whatever the caller passes
        const kind = computerTapKind(ask.then);
        const tap = kind ? ask.tap ?? tapLine(kind, ask.arabic === true) : undefined;
        const kept = this.spokenAsks.prepare(SpokenAsks.key(botId, roomId, person.uuid), { cardId: `computer:${randomKey()}`, revision: 0, sends: false, verbs, ...ask, tap });
        if (kept) void this.unsay(botId, roomId, person);
        return kept;
    }

    /** What this person said yes to out loud that is still being done: it must not be called stopped or undone. */
    runningOutLoud(botId: string, roomId: string, person: Asker): string[] {
        return [...this.cards]
            .filter(([id, card]) => card.saidYes && this.dispatching.has(id) && card.botId === botId && card.roomId === roomId && card.person.uuid === person.uuid)
            .map(([, card]) => card.facts.title);
    }

    /** The "shall I make it?" questions of linked devices' owners: set once at start, as it asks through this class too. */
    private makes?: MakeAsks;

    useMakes(makes: MakeAsks): void {
        this.makes = makes;
    }

    /** Their spoken yes to making it: what was asked about, or nothing when it was answered or closed since. */
    takeMake(id: string): MakeAsk | undefined {
        return this.makes?.yes(id, 'spoken');
    }

    /** The question this person is being asked out loud here, if any. */
    spokenQuestion(botId: string, roomId: string, person: Asker): string | undefined {
        return this.spokenAsks.get(SpokenAsks.key(botId, roomId, person.uuid))?.question;
    }

    /** The card a yes to the question asked out loud here would approve. */
    spokenCard(botId: string, roomId: string, person: Asker): string | undefined {
        return this.spokenAsks.get(SpokenAsks.key(botId, roomId, person.uuid))?.cardId;
    }

    /**
     * Told once, when what a spoken yes to this card set off is over, however it went: run and said, refused, never started,
     * or not known. `unknown`: whether it was done can't be told. Returns what stops the telling.
     */
    onYesEnded(cardId: string, listener: (state: Outcome['state']) => void): () => void {
        this.yesEnds.set(cardId, listener);
        return () => {
            if (this.yesEnds.get(cardId) === listener) this.yesEnds.delete(cardId);
        };
    }

    private yesEnded(cardId: string, state: Outcome['state']): void {
        const listener = this.yesEnds.get(cardId);
        this.yesEnds.delete(cardId);
        listener?.(state);
    }

    /** The question asked out loud here is about something only a tap does (paying, deleting for good). */
    spokenQuestionNeedsTap(botId: string, roomId: string, person: Asker): boolean {
        return !!this.spokenAsks.get(SpokenAsks.key(botId, roomId, person.uuid))?.tap;
    }

    /** The question asked out loud here is no longer open (their device moved on to another Brick): its card can still be tapped. */
    dropSpokenQuestion(botId: string, roomId: string, person: Asker): void {
        const key = SpokenAsks.key(botId, roomId, person.uuid);
        if (!this.spokenAsks.get(key)) return;
        this.spokenAsks.drop(key);
        void this.unsay(botId, roomId, person);
    }

    /** These words hold a question that is being asked: they are said as they are. */
    isSpokenQuestion(words: string): boolean {
        return this.spokenAsks.holds(words);
    }

    /** The question was heard whole: from now a plain yes of theirs answers it. */
    questionHeard(botId: string, roomId: string, person: Asker, question: string): void {
        this.spokenAsks.heardWhole(SpokenAsks.key(botId, roomId, person.uuid), question);
    }

    /**
     * A line this person said out loud while they are asked about a card. `yes`: it approves that card, as their tap would, once.
     * The card must be the one asked about, unchanged and still waiting, with none shown to them since they heard the question.
     * `again`: the words to say back instead, the question once more or that they should tap. `newJob`: the "Start a new job?" card
     * to send after those words. `newJobAgain`: that card, to send after the answer their line gets. Never throws.
     */
    async spokenAnswer(botId: string, roomId: string, person: Asker, words: string, heard: Heard): Promise<SpokenVerdict['kind'] | { again: string; newJob?: NewJobCard; make?: string } | { newJobAgain: NewJobCard } | { computer: ComputerYes }> {
        const key = SpokenAsks.key(botId, roomId, person.uuid);
        const asked = this.spokenAsks.get(key);
        if (!asked) return 'none';
        const card = this.cards.get(asked.cardId);
        const since = asked.heardAt;
        const cardStands =
            !!card &&
            card.waiting &&
            !card.closing &&
            Date.parse(card.facts.action.reviewExpiresAt) > this.now() &&
            card.botId === botId &&
            card.roomId === roomId &&
            card.person.uuid === person.uuid &&
            card.facts.action.revision === asked.revision;
        const stands = (asked.then !== undefined || cardStands) && (since === undefined || !this.shownAfter(asked.cardId, botId, roomId, person, since));
        if (!stands) {
            this.spokenAsks.drop(key);
            await this.unsay(botId, roomId, person);
            return 'none';
        }
        // The new job card that asks this, read before anything takes "say yes" off it
        const sent = this.jobCards.get(key);
        const offer = sent?.cardId === asked.cardId ? sent.offer : undefined;
        const verdict = this.spokenAsks.answer(key, words, heard, this.yesWaitMs);
        // A no, or a change ("make it a card game"), closes what would have been made, in the chat too
        if (verdict.kind === 'no' && asked.then?.kind === 'make') this.makes?.no(asked.then.id, 'spoken');
        // A new yes: a no said before it was about something else
        if (verdict.kind === 'yes') this.calledOffSince.delete(key);
        if (asked.then && verdict.kind === 'yes') {
            void this.unsay(botId, roomId, person);
            return { computer: asked.then };
        }
        // No yes counts for this card any more, so it stops saying that one does
        if (verdict.kind === 'no' || verdict.kind === 'tap' || verdict.kind === 'dropped') await this.unsay(botId, roomId, person);
        if (verdict.kind === 'again') {
            // Written again: a game offers "say yes" only on a card written during the call that is on, which may be a new one.
            // The words are not held on a slow edit
            if (card?.facts.sayYes) await waitAtMost(this.redraw(asked.cardId, card, undefined), AGAIN_DRAW_WAIT_MS);
            // A tap or a typed line may have ended it meanwhile: what is done or declined is not asked about again
            const open = this.spokenAsks.get(key)?.cardId === asked.cardId && (!card || (card.waiting && !card.closing && !this.dispatching.has(asked.cardId)));
            if (!open) {
                if (this.spokenAsks.get(key)?.cardId === asked.cardId) this.spokenAsks.drop(key);
                return 'none';
            }
            const job = this.jobCards.get(key);
            if (!job?.offer || job.cardId !== asked.cardId) return { again: verdict.question, ...(verdict.make ? { make: verdict.make } : {}) };
            // The game shows the new job card only while it is the newest message, so it goes out again after the words, and the
            // one before stops saying that a yes starts it
            this.jobCards.delete(key);
            void this.sendTakeBack(botId, roomId, job.takeBack);
            return { again: verdict.question, newJob: { ...job.offer, sayYes: true } };
        }
        // Left to a tap: the game shows the new job card only while it is the newest message, so it goes out again, without "say
        // yes". It is the same offer, and starts under the same key as the first (ComputerRequest.newJobCard)
        // Also for one that never said a yes starts it (TapOnly.ts): the card is made again from what was asked
        const asksJob = asked.then?.kind === 'newJob' ? asked.then : undefined;
        const toTap = offer
            ? { ...offer, sayYes: undefined }
            : asksJob && { title: hideSecrets(asksJob.title), ask: true, ...(asksJob.running ? { running: hideSecrets(asksJob.running) } : {}) };
        if (verdict.kind === 'tap') return { again: verdict.line, ...(toTap ? { newJob: toTap } : {}) };
        if (verdict.kind === 'dropped' && toTap) return { newJobAgain: toTap };
        if (verdict.kind === 'yes') {
            card.saidYes = true;
            card.dispatched = false;
            const taken = await this.handleTap(botId, roomId, person, { ask: asked.cardId, revision: asked.revision, tap: { action: 'decide', option: 'approve' } }, true);
            // Orbit could not be told: it is said aloud, never taken as done
            if (taken === 'unrecorded') {
                card.saidYes = false;
                card.facts = { ...card.facts, sayYes: false, pay: undefined };
                await this.redraw(asked.cardId, card, undefined);
                return { again: notRecordedLine(asked.arabic === true) };
            }
            // The yes started nothing (the card had changed or ended meanwhile): nothing more will come of it
            if (!card.dispatched) this.yesEnded(asked.cardId, 'unknown');
        }
        return verdict.kind;
    }

    /** Whether another card of theirs, to approve or to answer, was shown here after that moment: a yes then means neither. */
    private shownAfter(cardId: string, botId: string, roomId: string, person: Asker, since: number): boolean {
        return (
            [...this.cards].some(([id, other]) => id !== cardId && other.waiting && other.botId === botId && other.roomId === roomId && other.person.uuid === person.uuid && (other.shownAt ?? 0) > since) ||
            this.deps.questions?.shownSince(botId, roomId, person, since + 1) === true
        );
    }

    /**
     * A "Start a new job?" card went into a direct chat saying a yes starts the job it names (`title`, as on the card). It is kept
     * to be taken back with `takeBack` once no yes does, at once when none does already. `offer`: the card, sent again when its
     * question is asked again. Never throws.
     */
    async jobCardSaysYes(botId: string, roomId: string, person: Asker, title: string, takeBack: Record<string, unknown>, offer?: NewJobCard): Promise<void> {
        const key = SpokenAsks.key(botId, roomId, person.uuid);
        const ask = this.spokenAsks.get(key);
        const cardId = ask?.then?.kind === 'newJob' && hideSecrets(ask.then.title) === title ? ask.cardId : '';
        this.jobCards.set(key, { cardId, takeBack, ...(offer ? { offer } : {}) });
        if (this.jobCards.size > MAX_CARDS) this.jobCards.delete(this.jobCards.keys().next().value as string);
        await this.unsay(botId, roomId, person);
    }

    /** Whether a spoken yes can still answer this card: the question asked of its person is about it, as it is now. */
    private yesCounts(id: string, revision: number, botId: string, roomId: string, person: Asker): boolean {
        const ask = this.spokenAsks.get(SpokenAsks.key(botId, roomId, person.uuid));
        return !!ask && ask.cardId === id && ask.revision === revision && (ask.heardAt === undefined || !this.shownAfter(id, botId, roomId, person, ask.heardAt));
    }

    /**
     * A card says a yes answers it only while one does. Each card of theirs here that says so and no longer can (its question was
     * dropped or replaced) is drawn again without it, and without who and how much. Never throws.
     */
    private async unsay(botId: string, roomId: string, person: Asker): Promise<void> {
        const key = SpokenAsks.key(botId, roomId, person.uuid);
        const job = this.jobCards.get(key);
        if (job && !this.yesCounts(job.cardId, 0, botId, roomId, person)) {
            this.jobCards.delete(key);
            if (this.spokenAsks.get(key)?.cardId === job.cardId) this.spokenAsks.drop(key);
            await this.sendTakeBack(botId, roomId, job.takeBack);
        }
        for (const [id, card] of [...this.cards]) {
            if (!card.facts.sayYes || !card.waiting || card.closing || card.saidYes || this.dispatching.has(id)) continue;
            if (card.botId !== botId || card.roomId !== roomId || card.person.uuid !== person.uuid || this.yesCounts(id, card.facts.action.revision, botId, roomId, person)) continue;
            if (this.spokenAsks.get(key)?.cardId === id) this.spokenAsks.drop(key);
            await this.redraw(id, card, undefined);
        }
    }

    /** Sends the edit that takes "say yes" off a "Start a new job?" card, and again a while later when it fails. Never throws. */
    private async sendTakeBack(botId: string, roomId: string, takeBack: Record<string, unknown>, tries = 1): Promise<void> {
        try {
            if (!(await this.deps.cards.send(botId, roomId, takeBack))) throw new Error('The chat did not take it');
        } catch (error) {
            console.warn(`[ToolApprovals] Could not take "say yes" off a new job card:`, errorText(error));
            if (tries < UNSAY_TRIES) setTimeout(() => void this.sendTakeBack(botId, roomId, takeBack, tries + 1), UNSAY_AGAIN_MS * tries).unref?.();
        }
    }

    /**
     * The edit that should take "say yes" off a card failed, so the chat still shows it: the card is drawn again a while later, from
     * what this process holds of it. Not when it was asked again or has ended meanwhile: what draws it then says what is right.
     */
    private unsayAgain(id: string, card: Card, tries = 1): void {
        setTimeout(() => {
            if (this.cards.get(id) !== card || !card.waiting || !card.showsYes || card.facts.sayYes || this.dispatching.has(id)) return;
            void this.draw(id, card, undefined).then((shown) => {
                if (!shown && tries < UNSAY_TRIES) this.unsayAgain(id, card, tries + 1);
            });
        }, UNSAY_AGAIN_MS * tries).unref?.();
    }

    private findWaiting(
        botId: string,
        roomId: string,
        requesterKey: string,
        serverId: string,
        toolName: string,
        args: Record<string, unknown>,
        decision: Extract<GateDecision, { kind: 'ask' }>,
        conversationKey: string
    ): Card | undefined {
        const wanted = JSON.stringify(args);
        for (const card of this.cards.values()) {
            const action = card.facts.action;
            if (!card.waiting || card.closing || card.botId !== botId || card.roomId !== roomId || card.person.uuid !== requesterKey) continue;
            // The same chat room holds the chat's cards and each goal's own: only the same conversation's card is the same card
            if (action.conversationKey !== conversationKey) continue;
            // Another App's (or grant's) card is not this one, even for the same action
            if (action.connectionRef && action.connectionRef !== serverId) continue;
            if (action.toolName !== toolName || action.toolFingerprint !== decision.fingerprint || action.heading !== decision.heading || card.facts.notReviewed !== decision.notReviewed) continue;
            // A card that did not ask about a workflow is not the card for a call that changes one (nor the other way round)
            if ((action.coversWorkflows === true) !== (decision.coversWorkflows === true)) continue;
            if (!(Date.parse(action.reviewExpiresAt) > this.now())) continue;
            if (JSON.stringify(action.arguments) === wanted) return card;
        }
        return undefined;
    }

    private keep(id: string, card: Card): void {
        this.cards.delete(id);
        this.cards.set(id, card);
        while (this.cards.size > MAX_CARDS) {
            const oldest = this.cards.keys().next().value;
            if (oldest === undefined) break;
            this.cards.delete(oldest);
        }
    }

    /** Redraws the card at the action's revision with how it ended (or none, while it waits). */
    /** True when the card now shows its words (sent or changed); false when it could not be sent. */
    private async redraw(id: string, card: Card, action: SavedAction | undefined, answer?: AskAnswer): Promise<boolean> {
        const shown = await this.draw(id, card, action, answer);
        if (!shown && !answer && card.showsYes && !card.facts.sayYes) this.unsayAgain(id, card);
        // It ended: what must not stay in the chat is taken out, and an ending that did not get there is drawn again
        if (answer && card.facts.action.toolFingerprint === OWN_ACTION_FINGERPRINT) void this.words?.end(id, shown ? undefined : () => this.draw(id, card, undefined, answer));
        return shown;
    }

    private async draw(id: string, card: Card, action: SavedAction | undefined, answer?: AskAnswer): Promise<boolean> {
        if (action) card.facts = { ...card.facts, action };
        // Drawn while it waits: it never says a yes answers it when none would (more time was given, another card came)
        if (!answer && card.facts.sayYes && !card.saidYes && !this.yesCounts(id, card.facts.action.revision, card.botId, card.roomId, card.person)) card.facts = { ...card.facts, sayYes: false, pay: undefined };
        // What it ended with, for a person who comes back to the bubble (#1658)
        card.lastAnswer = answer;
        // This ending goes out after any waiting edit that has returned
        if (answer) card.overdrawn = false;
        const shown = await this.put(id, card, buildAsk(card.facts, this.now(), answer), answer !== undefined);
        // A tap settled the card while this edit of the waiting card was on its way: the chat may have taken it last, so the
        // ending is drawn again. With no ending drawn yet, the one still to come follows this edit. While a tap is being carried
        // out it waits for the end of it
        if (!answer && !card.waiting && card.lastAnswer) {
            if (card.running) card.overdrawn = true;
            else await this.redraw(id, card, undefined, card.lastAnswer);
        }
        return shown;
    }

    private async put(id: string, card: Card, ask: AskField, ended: boolean): Promise<boolean> {
        try {
            if (card.eventId) {
                await this.sendCard(card, ask, true);
            } else {
                // This process did not send the card (it restarted since): the ended card goes in as a new notice
                card.eventId = await this.sendCard(card, ask, false);
            }
            return true;
        } catch (error) {
            console.warn(`[ToolApprovals] Could not update the card ${id}:`, errorText(error));
            // How it ended is still owed to the person: when only the edit failed, it goes in the same private chat as a new notice. Taken as shown only once the chat gives back an event id for it
            if (ended && card.eventId && !card.nearby) {
                try {
                    card.eventId = await this.sendCard(card, ask, false);
                    return true;
                } catch (again) {
                    console.warn(`[ToolApprovals] Could not send how ${id} ended as a new notice:`, errorText(again));
                }
            }
            return false;
        }
    }

    /** Orbit owns the work binding. A chat tap cannot name the acting Brick or change rooms. */
    private async workHere(action: SavedAction, botId: string, roomId: string, person: Asker): Promise<boolean> {
        const work = action.work;
        return !!work && !!work.toId && work.toId !== botId && action.botId === botId && action.requesterKey === person.uuid &&
            !person.isGuest && person.playerId === undefined && !!person.matrixUserId && person.matrixUserId === work.matrixUserId &&
            roomId === work.roomId && (await this.deps.directRoomIs?.(botId, roomId, person.matrixUserId)) === true;
    }

    /** The card for an action this process has not seen, from what Orbit saved. */
    private async rebuild(botId: string, roomId: string, person: Asker, id: string): Promise<{ card: Card; action: SavedAction } | null> {
        const action = await this.deps.orbit.read(botId, id);
        const nearby = person.playerId !== undefined;
        // A card of a goal or task is in that goal's own conversation, and is tapped in the person's direct message all the same
        const workCard = action && isWork(action);
        const own = workCard ? await this.workHere(action, botId, roomId, person) :
            action?.conversationKey === conversationKeyOf(roomId, nearby) || (!nearby && !!action && taskItemOf(action.conversationKey) !== null);
        if (!action || action.requesterKey !== person.uuid || !own) return null;
        // A goal's card went to the person's own direct message only: a tap from any other room is not on this card
        if (!nearby && taskItemOf(action.conversationKey) !== null && this.deps.directRoomIs) {
            const theirs = person.matrixUserId ? await this.deps.directRoomIs(botId, roomId, person.matrixUserId).catch(() => false) : false;
            if (!theirs) return null;
        }
        const executionId = workCard ? action.work!.toId : botId;
        const wait = (await this.deps.orbit.cardSettings(botId)).cardWaitMinutes;
        const entry = await this.deps.tools.find(executionId, action.toolName, action.connectionRef ?? undefined).catch(() => null);
        // Whether the tool was never checked is not saved with the action: ask the gate again for a card that still waits,
        // so its warning survives a restart. Whatever it can't tell, the card shows without the warning (as before).
        const again =
            action.status === 'waiting' && entry && entry.fingerprint === action.toolFingerprint
                ? await this.deps.gate
                      .decide(gateCall(executionId, action.toolName, entry, person, action.arguments))
                      .then((verdict) => ({ notReviewed: verdict.kind === 'ask' && verdict.notReviewed, unchecked: verdict.kind === 'ask' && verdict.workflowUnchecked === true }))
                      .catch(() => ({ notReviewed: false, unchecked: false }))
                : { notReviewed: false, unchecked: false };
        const notReviewed = again.notReviewed;
        const said = cardWords(action.toolName, entry?.title, action.arguments, entry?.inputSchema, entry?.serverName, entry?.serverId ?? action.connectionRef);
        const facts: CardFacts = {
            action,
            title: said.title,
            ...(entry?.serverName ? { actsAs: entry.serverName } : {}),
            lines: withWorkflowLine(said.lines, action.coversWorkflows === true, again.unchecked),
            ...(said.buttons ? { buttons: said.buttons } : {}),
            ...(said.unfolded ? { unfolded: true } : {}),
            offer: action.rememberScope ? { scope: action.rememberScope, phrase: '' } : null,
            notReviewed,
            waitMinutes: wait,
            ...(entry ? appOf(entry, executionId) : {}),
            ...(entry ? grantOf(entry) : {}),
        };
        // Read back, not guessed: only a card kept as everyone's is (the Brick may have restarted since a held turn asked)
        const audience = nearby ? await this.deps.cardAudience?.read(id).catch(() => null) : null;
        const alone = nearby && audience !== 'everyone' && audience !== 'typed';
        const typedTo: PrivateTurn | undefined = audience === 'typed' && person.playerId !== undefined ? { playerId: person.playerId, spaceName: roomId, typed: true } : undefined;
        // A card whose words were taken out of the chat since keeps its place there
        const eventId = !nearby && action.toolFingerprint === OWN_ACTION_FINGERPRINT ? await this.words?.cardEvent(id) : undefined;
        const card: Card = { botId, roomId, person, facts, waiting: action.status === 'waiting', nearby, ...(eventId ? { eventId } : {}), ...(alone ? { alone: true } : {}), ...(typedTo ? { typedTo } : {}) };
        this.keep(id, card);
        return { card, action };
    }

    /* -------------------------------------- taps -------------------------------------- */

    /**
     * One tap from the person in this chat. Orbit says who wins; what the card then shows follows Orbit's answer. Never
     * throws. A tap on a card of someone else's, or of another chat, does nothing.
     */
    async handleTap(botId: string, roomId: string, person: Asker, tap: ParsedTap, spoken = false): Promise<'unrecorded' | void> {
        try {
            // A question card is not an action Orbit keeps: its taps are the question cards' own (#1661)
            if (await this.deps.questions?.handleTap(botId, roomId, person, tap)) return;
            // A question card this process no longer holds (it restarted, or dropped it) is not an approval Orbit can read: the
            // person is told, and only that
            if (QuestionCards.isQuestionId(tap.ask)) {
                return void (await this.tell(botId, roomId, person, 'That question is no longer open. Ask me again.'));
            }
            // A pick belongs to a question card, never to an approval
            if (tap.tap.action === 'pick') return;
            let card = this.cards.get(tap.ask);
            if (card && (card.botId !== botId || card.roomId !== roomId || card.person.uuid !== person.uuid)) return;
            if (!card) {
                const rebuilt = await this.rebuild(botId, roomId, person, tap.ask);
                if (!rebuilt) return;
                card = rebuilt.card;
            }
            if (isWork(card.facts.action)) {
                // Neither review-again nor allow-more may detach a work action from its card.
                if (tap.tap.action === 'reviewAgain' || tap.tap.action === 'askAgain' ||
                    (tap.tap.action === 'decide' && tap.tap.option === 'approveAndRemember')) return;
                const checked = await this.deps.orbit.read(botId, tap.ask);
                if (!checked || !isWork(checked) || !(await this.workHere(checked, botId, roomId, person))) return;
                card.facts = { ...card.facts, action: checked };
            }
            // Who tapped, as the chat knows them: the bot's words afterwards go to them
            card.person = person;
            // What comes of a tap on a held turn's card is private as that turn was: what runs, what it sends, a card asked again
            const found = card;
            const turn = this.turnOf(found) ?? privateTurn();
            return await inTurn(turn, () => this.actOnTap(botId, roomId, person, found, tap, spoken));
        } catch (error) {
            console.warn(`[ToolApprovals] Could not take the tap on ${tap.ask}:`, errorText(error));
            // A spoken yes is answered aloud by its caller, in its own words, whatever went wrong: never with silence
            if (spoken) return 'unrecorded';
            if (error instanceof OrbitActionsUnavailable) {
                await this.tell(botId, roomId, person, "I couldn't record that. Tap again in a moment.").catch(() => undefined);
            }
        }
    }

    private async actOnTap(botId: string, roomId: string, person: Asker, card: Card, tap: ParsedTap, spoken = false): Promise<'unrecorded' | void> {
        const actorKey = person.uuid;
        const { orbit } = this.deps;
        const id = tap.ask;

        switch (tap.tap.action) {
            case 'decide': {
                const option: AskDecision = tap.tap.option;
                // “Don’t” right after a yes said out loud: what that yes allowed and has not started stays unstarted
                if (option === 'decline' && card.saidYes) this.callOff(SpokenAsks.key(botId, roomId, person.uuid));
                // "Allow more" lasts as this bot's own setting says; the server's own times only when Orbit can't be read
                const times = option === 'approveAndRemember' ? allowMoreTimesOf(await this.settings(botId)) : undefined;
                const answer = await orbit.decide(botId, id, {
                    actorKey,
                    revision: tap.revision,
                    decision: option,
                    ...(times ? { idleMinutes: times.idleMinutes, absoluteMinutes: times.absoluteMinutes } : {}),
                });
                // A 409 that is not an answer about this action (no action in it) is a tap that did not count
                if (!answer.action) return spoken ? 'unrecorded' : void (await this.tell(botId, roomId, person, "I couldn't record that. Tap again in a moment."));
                if (answer.outcome === 'already_decided' && answer.action.status === 'approved' && option !== 'decline') {
                    // Approved, but nobody started it: the answer to an earlier tap was lost, or this server restarted in between.
                    // Orbit lets one dispatcher win, so starting it here again can't run it twice.
                    card.waiting = false;
                    void this.dispatch(id, card, answer.action, 'approve');
                    return;
                }
                if (answer.outcome !== 'decided') {
                    await this.redrawFor(id, card, answer.action);
                    if (option !== 'decline') await this.askAfterSignIn(id, card, answer.action, spoken);
                    return;
                }
                card.waiting = false;
                if (option === 'decline') {
                    await this.redraw(id, card, answer.action, { option: 'decline' });
                    return void (await this.endLine(card, 'notDone'));
                }
                const allowedMore = option === 'approveAndRemember' && answer.grantId ? allowedMoreLine(times) : undefined;
                if (allowedMore && card.nearby) this.remembering.add(JSON.stringify([botId, roomId, person.uuid]));
                // The tap is recorded; running it takes as long as the tool does, so it does not hold the chat
                void this.dispatch(id, card, answer.action, option, allowedMore);
                return;
            }
            case 'close': {
                const answer = await orbit.cancel(botId, id, { actorKey, revision: tap.revision });
                card.waiting = false;
                if (answer.outcome === 'changed') {
                    await this.redraw(id, card, answer.action, { closed: true });
                    await this.endLine(card, 'notDone');
                } else if (answer.action) await this.redrawFor(id, card, answer.action);
                return;
            }
            case 'moreTime': {
                const wait = (await orbit.cardSettings(botId)).cardWaitMinutes;
                const answer = await orbit.extend(botId, id, { actorKey, revision: tap.revision, reviewMinutes: wait });
                if (answer.outcome === 'changed') {
                    await this.redraw(id, card, answer.action);
                    this.scheduleExpiry(id, card);
                } else if (answer.outcome === 'no_more_time') await this.tell(botId, roomId, person, 'This card cannot wait any longer. Tap Review again, or ask me again.');
                else if (answer.action) {
                    await this.redrawFor(id, card, answer.action);
                    await this.askAfterSignIn(id, card, answer.action, spoken);
                }
                return;
            }
            case 'reviewAgain':
                return void (await this.reviewAgain(id, card));
            case 'askAgain': {
                await orbit.revokeGrants(botId, { requesterKey: actorKey, conversationKey: card.facts.action.conversationKey, reason: 'ask_again' });
                const action = card.facts.action;
                // Same card, without "allow more": the next call asks again
                await this.redraw(id, card, { ...action, revision: action.revision + 1 }, { option: 'approveAndRemember' });
                return;
            }
        }
    }

    /** A card whose tap lost: it shows what the action is now. */
    private async redrawFor(id: string, card: Card, action: SavedAction): Promise<void> {
        card.waiting = action.status === 'waiting';
        await this.redraw(id, card, action, action.status === 'waiting' ? undefined : answerFor(action));
    }

    /** A card that was answered after the App was signed in again did nothing: the same call is put to the person again. Never throws. */
    private async askAfterSignIn(id: string, card: Card, action: SavedAction, spoken = false): Promise<void> {
        if (!endedBySignIn(action)) return;
        try {
            // A yes said out loud is answered out loud, never with silence
            if (spoken) await this.tell(card.botId, card.roomId, card.person, SIGNED_IN_AGAIN_LINE);
            await this.reviewAgain(id, card);
        } catch (error) {
            // The old card says what happened and offers "Review again"
            console.warn(`[ToolApprovals] Could not ask again about ${id}:`, errorText(error));
        }
    }

    /** "Review again": a fresh card from the saved call, once the checks pass again. */
    private async reviewAgain(id: string, card: Card): Promise<void> {
        const { botId, roomId, person } = card;
        const action = await this.deps.orbit.read(botId, id);
        if (!action || action.requesterKey !== person.uuid || action.status !== 'closed' || action.closedReason === 'declined') return;
        // A new card would lose whose work it was and run as this Brick
        if (isWork(action)) return void (await this.tell(botId, roomId, person, 'That changed since, so I need you to ask me again.'));
        // What would be forgotten was not saved with the card, so a new one could not say it
        if (action.toolFingerprint === OWN_ACTION_FINGERPRINT && ownArgsOf(action.arguments)?.kind === 'forget') {
            return void (await this.tell(botId, roomId, person, 'Ask me again, so I can say what would be forgotten.'));
        }
        const entry = await this.deps.tools.find(botId, action.toolName, action.connectionRef ?? undefined);
        const stale = !entry || entry.fingerprint !== action.toolFingerprint;
        const checked = stale ? null : await this.deps.gate.decide(gateCall(botId, action.toolName, entry, person, action.arguments));
        // A card before making more than the limit comes from a tool that runs right away: it asks again as it did
        // A goal's card for a step that makes, sends, deletes or pays asks again too: its run never does those by itself
        const taskCard = !!taskItemOf(action.conversationKey);
        const decision: GateDecision | null =
            checked?.kind === 'run' && checked.policyRevision !== undefined && checked.fingerprint && (card.spoken || (card.batch ? checked.heading === 'makesNew' : taskCard && (TASK_ALWAYS_ASK.includes(checked.heading) || (!!entry && unwatchedTap({ name: action.toolName, args: action.arguments, title: entry.title, heading: checked.heading, app: entry.serverName, destructive: flaggedDestructive(entry, action.toolName) })))))
                ? { kind: 'ask', heading: checked.heading, notReviewed: false, policyRevision: checked.policyRevision, fingerprint: checked.fingerprint }
                : checked;
        if (!entry || !decision || decision.kind !== 'ask') {
            const why = decision?.kind === 'refuse' ? decision.line : 'That changed since, so I need you to ask me again.';
            await this.tell(botId, roomId, person, why);
            return;
        }
        const proposed = await this.propose({
            botId,
            roomId,
            person,
            toolName: action.toolName,
            toolTitle: entry.title,
            entry,
            args: action.arguments,
            decision,
            cardOnly: true,
            ...(card.spoken !== undefined ? { spoken: card.spoken } : {}),
            askedAt: card.askedAt ?? 0,
            ...(card.alone ? { alone: true } : {}),
            ...(card.batch ? { batch: card.batch } : {}),
            ...(taskItemOf(action.conversationKey) ? { task: { itemId: taskItemOf(action.conversationKey)! } } : {}),
            // The card it replaces could show GitHub's card to this person, so the new one can too (a card rebuilt after a restart never can)
            ...(card.ownersCard ? { ownersCard: true } : {}),
        });
        if (proposed.kind === 'failed') await this.tell(botId, roomId, person, "I couldn't show the card. Try again in a moment.");
        // In a bubble there is no reply to carry the line, so it is said here
        else if (proposed.kind === 'waiting' && proposed.line) {
            await this.say(card, proposed.line);
            // This is the line that asks, so what comes after it may be said
            if (proposed.lineId) this.askLineSaid([proposed.lineId]);
        }
    }

    /* ------------------------------------- running ------------------------------------- */

    /** Runs an approved action once: claim, check again, call the tool, say how it ended. Never throws. */
    private async dispatch(id: string, card: Card, approved: SavedAction, option: AskDecision, allowedMore?: string): Promise<void> {
        card.dispatched = true;
        if (this.dispatching.has(id)) return;
        this.dispatching.add(id);
        // How it ended, for whoever waits on a spoken yes to it
        let ended: Outcome['state'] = 'unknown';
        const { botId, roomId, person } = card;
        const picked: AskAnswer = { option, ...(allowedMore ? { allowedMore } : {}) };
        const title = card.facts.title;
        // Set right before the tool is called: until then, whatever stops this run, the tool did not run
        let started = false;
        let attempt: { attemptId: string; action: SavedAction } | null = null;
        // Set once Orbit has recorded how this attempt ended, so the catch below does not record it a second time
        let recorded = false;
        // The GitHub card an approved call came back with, shown after the run is told
        let showAccess: (() => Promise<void>) | undefined;
        // What a tool asks to be done once the card SHOWS how its run ended (a confirmation that the person was told); never done when the card could not be shown
        const afterCard: Array<() => Promise<void>> = [];
        try {
            const claim = await this.deps.orbit.claim(botId, id);
            if (!claim.claimed) {
                // Nobody started it in time (or another dispatcher did): the card shows what it is now
                if (claim.action) {
                    await this.redrawFor(id, card, claim.action);
                    await this.askAfterSignIn(id, card, claim.action, card.saidYes === true);
                }
                return;
            }
            const action = claim.action;
            attempt = { attemptId: claim.attemptId, action };
            card.running = true;
            // The person has answered: the card they tapped shows their pick now, not only once the tool is done, so the game takes
            // it off the waiting cards and brings the next one forward while this runs. The end of the run adds how it went. (A card
            // this process never sent, after a restart, still gets one new notice, at the end.)
            // A work card keeps the work binding it was saved with: Orbit owns it, and the claim's answer may leave it out
            if (card.eventId) await this.redraw(id, card, isWork(action) ? { ...action, work: card.facts.action.work } : action, picked);
            const finish = async (outcome: Parameters<OrbitActions['finish']>[2]['outcome'], answer: AskAnswer, followUp?: Outcome['state'], result?: string) => {
                const done = await this.deps.orbit.finish(botId, id, { attemptId: claim.attemptId, outcome }).catch((error) => {
                    console.warn(`[ToolApprovals] Could not tell Orbit how ${id} ended:`, errorText(error));
                    return null;
                });
                recorded = done !== null;
                // Stop, revocation and a lost action lease fence the result, including its card edit.
                if (isWork(action) && (!done || done.status === 'running')) return;
                const shown = await this.redraw(id, card, done ?? action, { ...picked, ...answer });
                if (shown) for (const task of afterCard.splice(0)) await task().catch(() => undefined);
                if (followUp) {
                    ended = followUp;
                    await this.afterRun(card, { botId, roomId, person, title, state: followUp, ...(result ? { result } : {}) });
                }
            };

            // The checks that count are the ones right before the call: the tool, the person and the settings as they are now
            const work = isWork(action);
            const executionId = work ? card.facts.action.work?.toId : botId;
            if (!executionId || work !== isWork(card.facts.action)) return void (await finish('notSent', {}, 'failed'));
            const entry = await this.deps.tools.find(executionId, action.toolName, action.connectionRef ?? undefined).catch(() => null);
            const verdict = entry && entry.fingerprint === action.toolFingerprint ? await this.deps.gate.decide(gateCall(executionId, action.toolName, entry, person, action.arguments)) : null;
            if (!entry || !verdict) return void (await finish('notSent', { result: 'The tool changed since, so nothing was done.' }, 'failed'));
            if (verdict.kind === 'refuse') return void (await finish('notSent', { result: verdict.line }, 'failed'));
            // A card before making more than the limit comes from a tool that runs right away, so its verdict is a run
            // (read from the saved action, so a card this process rebuilt after a restart is held to it too)
            const madeNew = action.heading === 'makesNew' && verdict.kind === 'run';
            const judged = verdict.kind === 'ask' ? verdict.policyRevision : madeNew ? verdict.policyRevision : undefined;
            if (judged !== undefined && judged !== action.policyRevision) {
                return void (await finish('notSent', { result: 'The settings changed since, so nothing was done.' }, 'failed'));
            }

            // The card asked about the call as it was; if the check now finds it changes a workflow, this card did not ask about that (the check was
            // unfinished when it was shown, or the call changed): nothing runs, and asking again shows the whole question
            if (verdict.kind === 'ask' && verdict.coversWorkflows === true && action.coversWorkflows !== true) {
                return void (await finish('notSent', { result: WORKFLOW_NOT_ASKED_LINE }, 'failed'));
            }

            if (work) {
                // The App may have been disconnected or the job stopped while the gate was checking.
                const current = await this.workHere(card.facts.action, botId, roomId, person) ? await this.deps.orbit.read(botId, id) : null;
                if (current?.status !== 'running' || current.revision !== action.revision || current.work?.toId !== executionId ||
                    current.conversationKey !== action.conversationKey || entry.serverId !== action.connectionRef ||
                    verdict.heading !== action.heading || verdict.policyRevision !== action.policyRevision || verdict.fingerprint !== action.toolFingerprint ||
                    (verdict.kind === 'ask' && verdict.notReviewed) || current.work.roomId !== roomId || current.work.matrixUserId !== person.matrixUserId ||
                    !this.deps.roomStillTheirs?.(botId, roomId, person.matrixUserId!)) {
                    return void (await finish('notSent', {}, 'failed'));
                }
            }
            // They said no or wait after their yes: this is the last moment it can be held back
            if (card.saidYes && this.calledOff(botId, roomId, person)) {
                return void (await finish('notSent', { result: CALLED_OFF_LINE }, 'failed', CALLED_OFF_LINE));
            }

            started = true;
            // The request this tap belongs to, taken before the tool runs: a person who writes again meanwhile starts a new one
            const requestEpoch = this.made.epochOf(this.countKey(botId, roomId, person));
            const result = await this.deps.tools.run(executionId, entry, action.toolName, action.arguments, person.uuid, { heading: action.heading, callId: claim.attemptId, approved: true, afterCard: (task) => void afterCard.push(task), ...(card.spoken !== undefined ? { spoken: card.spoken } : {}), ...(card.askedAt !== undefined ? { askedAt: card.askedAt } : {}), ...(approvedAtOf(action) !== undefined ? { approvedAt: approvedAtOf(action) } : {}) });
            // GitHub's card is taken out first, so no line the card or the bot reads holds it; it goes to the owner once the run is told
            const access = pluckGitHubAccess(result);
            this.noteResult(botId, roomId, person.uuid, entry, action.toolName, action.arguments, result);
            if (!work && access && card.ownersCard && this.deps.gitHubCard) {
                const place = { botId, roomId, person, nearby: card.nearby };
                showAccess = () => inTurn(this.turnOf(card) ?? privateTurn(), () => this.deps.gitHubCard!({ ...place, person: card.person }, access)).catch(() => undefined);
            }
            // A batch of actions whose tool answered with its own error may have run some of them: not sure, never "nothing was done"
            // (a single action of an App is run through that batch tool underneath: its card names the action, its entry the batch tool)
            const outcome = (isBatchTool(action.toolName) || entry.appAction !== undefined) && toolErrorMayHaveRun(result) ? 'uncertain' : outcomeOf(result);
            // What this tap let be made counts in the request, so a later step doesn't ask again for the same ones. A call that
            // proved it made nothing counts for nothing.
            if (madeNew && (outcome === 'succeeded' || outcome === 'uncertain')) {
                const quantity = quantityOf(action.toolName, entry.title, action.arguments, entry.inputSchema);
                if (quantity.known) this.made.add(this.countKey(botId, roomId, person), quantity.count, requestEpoch);
            }
            if (outcome === 'succeeded') {
                // The card shows words only; the bot is still told whatever came back (as data), so it can say it in its own words
                const line = resultLine(result);
                return void (await finish('succeeded', line ? { result: line } : {}, 'done', resultText(result, isMailTool(action.toolName, entry.serverName))));
            }
            if (outcome === 'uncertain') return void (await finish('uncertain', { unknown: true }, 'unknown'));
            const why = errorLine(result);
            return void (await finish(outcome, { result: why }, 'failed', why));
        } catch (error) {
            console.warn(`[ToolApprovals] Running ${id} stopped:`, errorText(error));
            if (!started) {
                // Stopped before the tool was called: nothing was done, and Orbit is told if it had handed the call out
                const claimed = attempt as { attemptId: string; action: SavedAction } | null;
                const done = claimed ? await this.deps.orbit.finish(botId, id, { attemptId: claimed.attemptId, outcome: 'notSent' }).catch(() => null) : null;
                // A work card is redrawn only with an outcome Orbit recorded: Stop, revocation and a lost lease fence it here too
                if (isWork(claimed?.action ?? card.facts.action) && (!done || done.status === 'running')) return;
                await this.redraw(id, card, done ?? claimed?.action, { ...picked, result: "I couldn't start this, so nothing was done. Ask me again." }).catch(() => undefined);
                ended = 'failed';
                await this.afterRun(card, { botId, roomId, person, title, state: 'failed', result: "It couldn't be started, so nothing was done." });
                return;
            }
            // It may have started: never send it again, and tell the person to check. Orbit is told it is not known how it ended
            // (unless it already has an outcome), so the attempt is not left open and the person gets the follow-up
            const claimed = attempt as { attemptId: string; action: SavedAction } | null;
            const tell = claimed !== null && !recorded;
            const done = tell ? await this.deps.orbit.finish(botId, id, { attemptId: claimed.attemptId, outcome: 'uncertain' }).catch(() => null) : null;
            if (tell && isWork(claimed.action) && (!done || done.status === 'running')) return;
            await this.redraw(id, card, done ?? undefined, { ...picked, unknown: true }).catch(() => undefined);
            if (tell) await this.afterRun(card, { botId, roomId, person, title, state: 'unknown' }).catch(() => undefined);
        } finally {
            this.dispatching.delete(id);
            card.waiting = false;
            card.running = false;
            // Nothing drew the card since that edit (the outcome was not Orbit's to show): put back what it showed last
            if (card.overdrawn && card.lastAnswer) await this.redraw(id, card, undefined, card.lastAnswer);
            this.yesEnded(id, ended);
            if (showAccess) await showAccess();
        }
    }

    /* ------------------------------- nearby chat and voice ------------------------------- */

    /** Shows the card, or the card as it ended: in a direct message the notice, in a bubble the person alone (#1658). */
    private async sendCard(card: Card, ask: AskField, edit: boolean): Promise<string> {
        const eventId = await this.postCard(card, ask, edit);
        card.showsYes = ask.sayYes === true;
        return eventId;
    }

    private async postCard(card: Card, ask: AskField, edit: boolean): Promise<string> {
        // A card that names the person's own file, job or brief goes into a direct chat only while it is still only theirs and the Brick's, asked again right
        // before EVERY send of it (the first, a change, how it ended, and the new notice after a failed change): someone who joined meanwhile reads none of it
        if (!card.nearby && (isFileCard(card) || isWork(card.facts.action)) && !this.fileRoomIsTheirs(card)) {
            throw new Error('The chat is not only theirs any more: a card that names their file is not sent');
        }
        if (card.nearby) {
            if (!this.deps.nearby) throw new Error('Nearby cards are not set up');
            // A private card goes in its person's turn as they are now, not in that of a tap from before they reloaded
            await inTurn(this.turnOf(card) ?? privateTurn(), async () => this.deps.nearby?.card(card.botId, card.roomId, card.person, ask));
            // The game changes the card it has by its id, so the id is all that says it was sent
            return ask.id;
        }
        // Words that must not stay (ask.lines while it waits) never go in the notice itself, only in a change to it: the
        // notice stays in its place when they are redacted
        const { endedLines } = card.facts;
        if (endedLines && ask.lines !== endedLines) return this.sendPrivate(card, ask, edit ? card.eventId : undefined);
        return this.sendNotice(card, edit && card.eventId ? askEdit(card.eventId, ask) : askNotice(ask));
    }

    private async sendNotice(card: Card, content: Record<string, unknown>): Promise<string> {
        const sent = await this.deps.cards.send(card.botId, card.roomId, content);
        // The chat can answer without an event id (nothing was accepted): that is not a card shown, and nothing that waits for the card to show (a confirmation that the person was told) may go
        if (typeof sent !== 'string' || sent === '') throw new Error('The chat did not take the card');
        return sent;
    }

    /** Sends a waiting card's words as a marked change to the notice `eventId`, made first when there is none. Answers the notice's id. */
    private async sendPrivate(card: Card, ask: AskField, eventId: string | undefined): Promise<string> {
        const notice = eventId ?? (await this.sendNotice(card, askNotice({ ...ask, lines: card.facts.endedLines! })));
        card.eventId = notice;
        const id = card.facts.action.id;
        await this.words?.open({ id, botId: card.botId, roomId: card.roomId, cardEvent: notice, arabic: card.arabic === true, until: ask.expiresAt });
        const change = askEdit(notice, ask);
        const content = change['m.new_content'] as Record<string, unknown>;
        await this.sendNotice(card, { ...change, [PRIVATE_WORDS_KEY]: id, 'm.new_content': { ...content, [PRIVATE_WORDS_KEY]: id } });
        this.privateLineSent(id);
        return notice;
    }

    /**
     * The private turn of a card whose person it is alone (asked by holding the button, or by a line typed while alone), else
     * undefined. Under the number that person has now, since a reload gives them another: `card.person` only ever takes the
     * number of someone with their uuid, and the turn names that uuid, so whoever else has a number by then is sent nothing.
     */
    private turnOf(card: Card): PrivateTurn | undefined {
        if ((!card.alone && !card.typedTo) || card.person.playerId === undefined) return card.typedTo;
        return { playerId: card.person.playerId, spaceName: card.roomId, who: card.person.uuid, ...(card.alone ? {} : { typed: true }) };
    }

    /** A short plain line to the person alone: in a direct message in the chat, in a bubble a reply only they see. */
    private async tell(botId: string, roomId: string, person: Asker, text: string): Promise<void> {
        if (person.playerId !== undefined) {
            const id = `r${Date.now().toString(36)}${(this.replyCount++).toString(36)}`;
            const key = JSON.stringify([botId, roomId, person.uuid]);
            const kept = (this.replies.get(key) ?? []).filter((reply) => this.now() - reply.at <= REPLY_KEPT_MS).slice(-(REPLIES_KEPT - 1));
            this.replies.set(key, [...kept, { id, text, at: this.now() }]);
            if (this.replies.size > MAX_CARDS) this.replies.delete(this.replies.keys().next().value as string);
            return void (await this.deps.nearby?.reply(botId, roomId, person, text, id));
        }
        await this.deps.cards.say(botId, roomId, text);
    }

    /** One line everyone in the bubble reads and, from a voice bot, hears; for a held turn's card, or one typed while alone, its person alone. Never throws. */
    private async say(card: Card, line: string): Promise<void> {
        try {
            // Said in the private turn the card came from, whoever's timer or tap brings the line
            await inTurn(this.turnOf(card) ?? privateTurn(), async () => (card.alone ? this.tell(card.botId, card.roomId, card.person, line) : this.deps.nearby?.say(card.botId, card.roomId, line)));
        } catch (error) {
            console.warn(`[ToolApprovals] Could not say a line in ${card.roomId}:`, errorText(error));
        }
    }

    /** The line for a moment: worded by one short extra AI reply that gets only the title and the name, else the title as it is. */
    private async lineFor(card: Card, moment: Moment): Promise<string> {
        const name = nameForLine(card.person.name);
        const title = card.lineTitle ?? card.facts.title;
        let written: string | null = null;
        try {
            written = acceptLine(await this.deps.nearby?.write(card.botId, WORDS_SYSTEM, wordsPrompt(moment, name, title)), name, card.facts.lines.map((line) => line.text), title);
        } catch {
            written = null;
        }
        return written ?? fallbackLine(moment, name, title);
    }

    /** How a card ended, for everyone in the bubble, once. The card itself already says it to the person who asked. */
    private async endLine(card: Card, moment: Extract<Moment, 'sent' | 'notDone'>): Promise<void> {
        if (!card.nearby || card.said) return;
        card.said = true;
        clearTimeout(card.timer);
        const sayIt = async () => this.say(card, await this.lineFor(card, moment));
        // Never ahead of the line that says the bot asks: if that is not said yet, this follows it and the tap is not held up
        if (card.askLine && !card.askLineDone) {
            void card.askLine.then(sayIt).catch(() => undefined);
            return;
        }
        await sayIt();
    }

    /** After an approved action ran: a direct message's bot says how it ended in its own words; a bubble gets one plain line. */
    /** Whether a file card's chat is still only theirs: by their chat id when the card has one, else by the person the chat was made for. A check that cannot be made is not passed. */
    private fileRoomIsTheirs(card: Card): boolean {
        const { botId, roomId, person } = card;
        if (person.matrixUserId) return this.deps.roomStillTheirs?.(botId, roomId, person.matrixUserId) === true;
        return this.deps.roomIsOnlyTheirs?.(botId, roomId, person.uuid) === true;
    }

    private async afterRun(card: Card, outcome: Outcome): Promise<void> {
        // Orbit resumes only the pending work. A synthetic DM would run an unrelated turn.
        if (isWork(card.facts.action)) return;
        // The follow-up reply is told the card's title, which names the file: for a file card it goes only while the chat is still only theirs
        if (!card.nearby && isFileCard(card) && !this.fileRoomIsTheirs(card)) return;
        if (!card.nearby) return void (await this.deps.followUp?.({ ...outcome, ...(isFileCard(card) ? { namesFile: true } : {}), ...(card.saidYes ? { saidYes: true, id: card.facts.action.id } : {}), spoken: card.spoken !== false, ...(card.askedAt !== undefined ? { askedAt: card.askedAt } : {}) }).catch(() => undefined));
        // What the tool said stays on the card: the line holds only the title. A call that may have run says nothing it can't know.
        if (outcome.state === 'done') await this.endLine(card, 'sent');
        else if (outcome.state === 'failed') await this.endLine(card, 'notDone');
    }

    /** The line that says the bot asks was said: what comes after it may be said now. */
    askLineSaid(ids: readonly string[]): void {
        for (const id of ids) this.cards.get(id)?.askLineSaid?.();
    }

    private takeChange(botId: string, roomId: string, personUuid: string, toolName: string): boolean {
        const key = changeKey(botId, roomId, personUuid, toolName);
        const at = this.changing.get(key);
        this.changing.delete(key);
        return at !== undefined && this.now() - at <= CHANGE_WINDOW_MS;
    }

    /** A card nobody answers in a bubble ends on its own: the card says so, and everyone reads one line. */
    private scheduleExpiry(id: string, card: Card): void {
        if (!card.nearby && !card.facts.endedLines) return;
        clearTimeout(card.timer);
        const wait = Date.parse(card.facts.action.reviewExpiresAt) - this.now() + 1500;
        const timer = setTimeout(() => void this.expire(id, card), Math.min(Math.max(wait, 1000), 2 ** 31 - 1));
        timer.unref?.();
        card.timer = timer;
    }

    private async expire(id: string, card: Card): Promise<void> {
        if (!card.waiting) return;
        try {
            const action = await this.deps.orbit.read(card.botId, id);
            if (!action) return;
            if (action.status === 'waiting' && Date.parse(action.reviewExpiresAt) > this.now()) {
                // More time was given (from another device, or after a restart)
                card.facts = { ...card.facts, action };
                this.scheduleExpiry(id, card);
                return;
            }
            if (action.status !== 'waiting' && action.closedReason !== 'expired') {
                // Someone answered it meanwhile: the card shows what it is now
                await this.redrawFor(id, card, action);
                return;
            }
            card.waiting = false;
            await this.redraw(id, card, { ...action, revision: action.revision + 1 }, { expired: true });
            await this.endLine(card, 'notDone');
        } catch (error) {
            console.warn(`[ToolApprovals] Could not end the card ${id} that nobody answered:`, errorText(error));
        }
    }

    /**
     * The person said something in a bubble while a card waits for them (#1658): the label of its main button when what
     * they said is a yes, which never sends (only the tap does), else nothing. Nothing to answer when no card waits.
     */
    waitingLabel(botId: string, roomId: string, person: Asker): string | undefined {
        const card = this.waitingOf(botId, roomId, person)[0];
        return card?.facts.title ? cardOptionLabel(card) : undefined;
    }

    /** The cards of this person that still wait in this bubble, oldest first. */
    private waitingOf(botId: string, roomId: string, person: Asker): Card[] {
        return [...this.cards.values()].filter(
            (card) => card.nearby && card.waiting && card.botId === botId && card.roomId === roomId && card.person.uuid === person.uuid && Date.parse(card.facts.action.reviewExpiresAt) > this.now()
        );
    }

    /** The bot's own settings for cards (how it asks, and when): read once in a while, never throws, the recommended ones when Orbit can't be asked. */
    settings(botId: string): Promise<CardSettings> {
        return this.deps.orbit.cardSettings(botId).catch(() => ({ ...DEFAULT_CARD_SETTINGS }));
    }

    /* ----------------------------- how many a request has made (#1662) ----------------------------- */

    private countKey(botId: string, roomId: string, person: Asker): string {
        return JSON.stringify([botId, conversationKeyOf(roomId, person.playerId !== undefined), person.uuid]);
    }

    /** Whether `count` more fit under the limit for this person's request; if so they are counted now. Otherwise how many were made so far. */
    reserveMake(botId: string, roomId: string, person: Asker, count: number, limit: number): { ok: true; epoch: number } | { ok: false; soFar: number } {
        return this.made.reserve(this.countKey(botId, roomId, person), count, limit);
    }

    /** Takes back a reservation for things that proved not to be made. */
    releaseMake(botId: string, roomId: string, person: Asker, count: number, epoch?: number): void {
        this.made.release(this.countKey(botId, roomId, person), count, epoch);
    }

    /** How many things this person's request has made so far. */
    madeSoFar(botId: string, roomId: string, person: Asker): number {
        return this.made.soFar(this.countKey(botId, roomId, person));
    }

    /** The person asked for something new: what the last request made is not counted against this one. */
    newRequest(botId: string, roomId: string, person: Asker): void {
        this.made.reset(this.countKey(botId, roomId, person));
    }

    /** Whether question cards are set up here at all. */
    get asksQuestions(): boolean {
        return !!this.deps.questions;
    }

    /** Shows a question card for the person (#1661). Never throws. */
    async askQuestion(input: AskInput): Promise<Asked> {
        if (!this.deps.questions) return { kind: 'failed', result: { error: 'The question card could not be shown, so nothing was asked. Ask in one short sentence in words instead.' } };
        const asked = await this.deps.questions.ask(input);
        await this.unsay(input.botId, input.roomId, input.person);
        return asked;
    }

    /**
     * The person said or typed something in a bubble (#1661): a question card waiting for them is answered by it, "out
     * loud" for a voice bot they spoke to. True when a card ended that way. Never throws.
     */
    async answerQuestionByMessage(botId: string, roomId: string, person: Asker, how: 'typed' | 'spoken'): Promise<boolean> {
        return ((await this.deps.questions?.onPersonMessage(botId, roomId, person, how)) ?? 0) > 0;
    }

    /**
     * Whether a card waiting for this person here, asking for an OK or a question, was shown at or after this time (#1661).
     * A line they wrote before it appeared, and that waited behind the bot's answer, is not their answer to it.
     */
    shownSince(botId: string, roomId: string, person: Asker, at: number): boolean {
        const waiting = [...this.cards.values()].some(
            (card) => card.waiting && card.botId === botId && card.roomId === roomId && card.person.uuid === person.uuid && (card.shownAt ?? 0) >= at
        );
        return waiting || !!this.deps.questions?.shownSince(botId, roomId, person, at);
    }

    /** A reply only this person needs, never said aloud: the answer to a yes that never sends. Never throws. */
    async replyPrivately(botId: string, roomId: string, person: Asker, text: string): Promise<void> {
        try {
            await this.tell(botId, roomId, person, text);
        } catch (error) {
            console.warn(`[ToolApprovals] Could not reply privately in ${roomId}:`, errorText(error));
        }
    }

    /** The person wrote in a bubble where they allowed more: what they allowed lasts another stretch. Quiet when they allowed nothing. */
    touch(botId: string, roomId: string, person: Asker): void {
        if (!this.remembering.has(JSON.stringify([botId, roomId, person.uuid]))) return;
        void this.deps.orbit.touchGrants(botId, { requesterKey: person.uuid, conversationKey: conversationKeyOf(roomId, true) }).catch(() => undefined);
    }

    /**
     * The person is in the bubble again (they reloaded, or walked back): the cards that wait for them, the ones that ended
     * and the replies only they saw come back on their screen, in the order they were made (#1658). Never throws.
     */
    async personBack(botId: string, roomId: string, person: Asker): Promise<void> {
        await this.deps.questions?.personBack(botId, roomId, person);
        const key = JSON.stringify([botId, roomId, person.uuid]);
        for (const reply of (this.replies.get(key) ?? []).filter((kept) => this.now() - kept.at <= REPLY_KEPT_MS)) {
            await this.deps.nearby?.reply(botId, roomId, person, reply.text, reply.id).catch(() => undefined);
        }
        const mine = [...this.cards.entries()].filter(([, card]) => card.nearby && card.botId === botId && card.roomId === roomId && card.person.uuid === person.uuid);
        for (const [id, card] of mine) {
            try {
                const waiting = card.waiting && Date.parse(card.facts.action.reviewExpiresAt) > this.now();
                const ask = buildAsk(card.facts, this.now(), waiting ? undefined : card.lastAnswer ?? (card.waiting ? { expired: true } : undefined));
                // Also for one still running, with nothing to show yet: how it ends is for them under this number
                card.person = { ...card.person, playerId: person.playerId };
                if (!waiting && !ask.answer) continue;
                await this.deps.nearby?.card(botId, roomId, card.person, ask);
            } catch (error) {
                console.warn(`[ToolApprovals] Could not show the card ${id} again:`, errorText(error));
            }
        }
    }

    /* ------------------------------ the person writes again ------------------------------ */

    /**
     * The person sent a message to the bot in this chat: their remembered approvals last another stretch, and a card still
     * waiting for them closes ("You typed something else, so nothing was done"). Another person's message never calls this.
     * `spoken`: the words of a message said in a call (game #2004). A question card is answered by them as by any words.
     * An approval card is tapped, never answered out loud: speech is picked up by the way, so it stays open, unless the
     * words refuse or change something, which closes it (nothing runs then).
     * Never throws.
     */
    async onPersonMessage(botId: string, roomId: string, person: Asker, spoken?: string): Promise<void> {
        const asked = SpokenAsks.key(botId, roomId, person.uuid);
        // A yes that repeats the question's verb ("yes, cancel it") refuses nothing
        const closes = spoken === undefined || closesAsk(spoken, this.spokenAsks.get(asked));
        // Typed words end a question being asked out loud; spoken ones are judged by spokenAnswer
        if (spoken !== undefined && closes) this.callOff(asked);
        if (closes) this.spokenAsks.drop(asked);
        else this.spokenAsks.said(asked, false);
        // A question card waiting for them is answered by what they wrote or said (#1661); their message goes on to the bot as it is
        await this.deps.questions?.onPersonMessage(botId, roomId, person, spoken === undefined ? 'typed' : 'spoken');
        // The new message started a new request (`newRequest`) before this, by whoever got the message: it is not done here,
        // where a slow card redraw would clear the count of a reply that has already begun (#1662)
        const nearby = person.playerId !== undefined;
        const conversationKey = conversationKeyOf(roomId, nearby);
        void this.deps.orbit.touchGrants(botId, { requesterKey: person.uuid, conversationKey }).catch(() => undefined);
        if (!closes) return;
        await this.closeWaiting(botId, roomId, person);
        // One that could not be closed still waits, but its question is gone
        await this.unsay(botId, roomId, person);
    }

    /**
     * Words of theirs that came through only in part (a live partial, a turn that was lost): a no or a wait in them cancels what is
     * asked, as a whole one does. Nothing else is read from them. Never throws.
     */
    async halfHeard(botId: string, roomId: string, person: Asker, words: string): Promise<void> {
        const key = SpokenAsks.key(botId, roomId, person.uuid);
        const asked = this.spokenAsks.get(key);
        if (!refusesSoFar(words, asked)) return;
        this.callOff(key);
        if (!asked) return;
        if (asked.then?.kind === 'make') this.makes?.no(asked.then.id, 'spoken');
        this.spokenAsks.drop(key);
        await this.closeWaiting(botId, roomId, person);
        await this.unsay(botId, roomId, person);
    }

    /** A typed line of theirs: a no or a wait in it also holds back what their last spoken yes has not started yet. */
    typedWords(botId: string, roomId: string, person: Asker, words: string): void {
        const key = SpokenAsks.key(botId, roomId, person.uuid);
        if (closesAsk(words, this.spokenAsks.get(key))) this.callOff(key);
        this.makes?.typed(botId, roomId, person.uuid, words);
    }

    /** Whether they said no or wait after their last spoken yes: asked right before what that yes allowed is started. */
    calledOff(botId: string, roomId: string, person: Asker): boolean {
        return this.calledOffSince.has(SpokenAsks.key(botId, roomId, person.uuid));
    }

    private callOff(key: string): void {
        this.calledOffSince.add(key);
        if (this.calledOffSince.size > MAX_CARDS) this.calledOffSince.delete(this.calledOffSince.values().next().value as string);
    }

    /** Every card still waiting for this person here closes: nothing runs from them. */
    private async closeWaiting(botId: string, roomId: string, person: Asker): Promise<void> {
        const nearby = person.playerId !== undefined;
        const conversationKey = conversationKeyOf(roomId, nearby);
        const waiting = [...this.cards.entries()].filter(([, card]) => card.waiting && card.botId === botId && card.roomId === roomId && card.person.uuid === person.uuid);
        for (const [, card] of waiting) card.closing = true;
        try {
            // Orbit closes every card of theirs still waiting here, also ones this server no longer holds (after a restart)
            const closed = new Set(await this.deps.orbit.supersede(botId, { requesterKey: person.uuid, conversationKey }));
            for (const id of closed) if (!waiting.some(([held]) => held === id)) void this.words?.end(id);
            for (const [id, card] of waiting) {
                if (!closed.has(id)) {
                    card.closing = false;
                    continue;
                }
                card.waiting = false;
                // In a bubble, a new card for the same tool soon after is a change, and everyone reads it as one (#1658)
                if (nearby) this.changing.set(changeKey(botId, roomId, person.uuid, card.facts.action.toolName), this.now());
                await this.redraw(id, card, { ...card.facts.action, status: 'closed', closedReason: 'superseded', revision: card.facts.action.revision + 1 }, { typed: true });
            }
        } catch (error) {
            // Not closed as far as anyone knows: these cards still wait
            for (const [, card] of waiting) card.closing = false;
            console.warn(`[ToolApprovals] Could not close the waiting cards in ${roomId}:`, errorText(error));
        }
    }
}

/* -------------------------------------- helpers -------------------------------------- */

/** A direct message's room, or a bubble's space: a card belongs to one or the other, never both. */
const conversationKeyOf = (roomId: string, nearby = false) => `${nearby ? 'near' : 'dm'}:${roomId}`;

/** A goal's or task's own conversation (Orbit's `taskConversationKey`), and the goal or task a conversation key names, if it is one. */
const isWork = (action: SavedAction) => action.conversationKey.startsWith('work:');
const taskKeyOf = (itemId: string) => `task:${itemId}`;
const taskItemOf = (conversationKey: string): string | null => /^task:([0-9a-f-]{36})$/i.exec(conversationKey)?.[1] ?? null;

const changeKey = (botId: string, roomId: string, personUuid: string, toolName: string) => JSON.stringify([botId, roomId, personUuid, toolName]);

/** The replies only a person saw come back with them after a reload for this long, and this many. */
const REPLY_KEPT_MS = 2 * 60 * 60_000;
const REPLIES_KEPT = 10;

/** The words on a card's main button: what the person taps to go ahead. */
function cardOptionLabel(card: Card): string | undefined {
    return buildAsk(card.facts, Date.now()).options.find((option) => option.id === 'approve')?.label;
}

/** How long after a person said something else a new card for the same tool still reads as a change. */
const CHANGE_WINDOW_MS = 5 * 60_000;

function randomKey(): string {
    return `card-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function errorLine(result: unknown): string {
    const text = result && typeof result === 'object' ? (result as { error?: unknown }).error : undefined;
    return typeof text === 'string' && text ? text.slice(0, 300) : 'It did not work, so nothing was done.';
}

/** A ready-made App's card links to what the Brick may do with that App (game "Ask, Do, Ignore" for Bricks). */
/** The moment the person's tap was saved, as Orbit kept it (ms), or undefined when Orbit did not say. */
const approvedAtOf = (action: SavedAction): number | undefined => {
    const at = action.approvedAt ? Date.parse(action.approvedAt) : NaN;
    return Number.isFinite(at) ? at : undefined;
};

const appOf = (entry: ToolServerEntry, botId: string): { app?: { botId: string; serverId: string; name: string } } =>
    entry.readyMade && entry.serverName ? { app: { botId, serverId: entry.serverId, name: entry.serverName } } : {};

/** Which of the Brick's Apps would act, for a connected one (a Brick's own server is nobody's account to name). */
const grantOf = (entry: ToolServerEntry): { grant?: string } => (entry.connectionId ? { grant: entry.serverId } : {});

/** The gate's question for a saved call: the same person, in a direct message, with the tool as it is now. */
function gateCall(botId: string, toolName: string, entry: ToolServerEntry, person: Asker, args?: Record<string, unknown>): GateCall {
    return {
        botId,
        toolName,
        ...(entry.title ? { toolTitle: entry.title } : {}),
        serverId: entry.serverId,
        ...(entry.fingerprint ? { fingerprint: entry.fingerprint } : {}),
        person: { signedIn: true, identifier: person.uuid },
        voice: false,
        // A card that holds several actions of a ready-made App is judged again by each of them (game "Ask, Do, Ignore" for Bricks)
        ...(args !== undefined ? { args } : {}),
        ...(entry.serverName ? { serverName: entry.serverName } : {}),
        ...(entry.readyMade && entry.serverName ? { appName: entry.serverName } : {}),
    };
}

/** How long "allow more" lasts for this bot: its own setting, else the server's. */
export function allowMoreTimesOf(settings: CardSettings): { idleMinutes: number; absoluteMinutes: number } {
    const idleMinutes = settings.allowMoreIdleMinutes ?? GRANT_IDLE_MINUTES;
    return { idleMinutes, absoluteMinutes: Math.max(idleMinutes, settings.allowMoreMaxMinutes ?? GRANT_ABSOLUTE_MINUTES) };
}

/** How long "allow more" lasts, in words. */
export function allowedMoreLine(times: { idleMinutes: number; absoluteMinutes: number } = { idleMinutes: GRANT_IDLE_MINUTES, absoluteMinutes: GRANT_ABSOLUTE_MINUTES }): string {
    const { idleMinutes, absoluteMinutes } = times;
    const hours = (minutes: number) => (minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? '' : 's'}` : `${minutes} minutes`);
    return `Lasts until you stop writing for ${hours(idleMinutes)}, or ${hours(absoluteMinutes)} at most. Ask me again ends it.`;
}

const endedBySignIn = (action: SavedAction): boolean => action.status === 'closed' && action.closedReason === 'signed_in_again';

/** What a card shows for an action that is already past waiting, from Orbit's own record of it. */
export function answerFor(action: SavedAction): AskAnswer {
    switch (action.status) {
        case 'closed':
            switch (action.closedReason) {
                case 'declined':
                    return { option: 'decline' };
                case 'cancelled':
                    return { closed: true };
                case 'superseded':
                    return { typed: true };
                case 'signed_in_again':
                    return { closed: true, signedInAgain: true };
                default:
                    return { expired: true };
            }
        case 'couldntConfirm':
            return { option: 'approve', unknown: true };
        case 'failed':
            return { option: 'approve', result: 'It did not work, so nothing was done.' };
        default:
            // approved, running or done: someone's tap got there first
            return { option: 'approve' };
    }
}
