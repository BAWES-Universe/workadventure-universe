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
 *  - Sending anything else closes the person's waiting cards: a typed "yes" never approves.
 *  - What went out and got no answer is "may have run": it is never sent again, and the person is told to check.
 *
 * The card and where it sits are kept in this process; after a restart the saved action still takes its tap, and the card
 * is shown again as a new notice instead of being edited.
 */
import { isMailTool } from '../server/BrickAppAnswer';
import { askEdit, askNotice, buildAsk, LABEL_MAX, cardTitle, cardWords, outcomeOf, rememberOffer, resultLine, resultText, type AskAnswer, type AskDecision, type AskField, type CardFacts, type ParsedTap } from './ApprovalCard';
import { acceptLine, fallbackLine, nameForLine, WORDS_SYSTEM, wordsPrompt, type Moment } from './NearbyWords';
import type { GateCall, GateDecision, ToolGate } from './ToolGate';
import { WORKFLOW_CARD_LINE, WORKFLOW_NOT_ASKED_LINE, WORKFLOW_UNCHECKED_LINE } from './GitHubWorkflowCheck';
import { pluckGitHubAccess, type GitHubAccessCard } from './GitHubAccessCard';
import type { AskLine } from './ApprovalCard';
import { isBatchTool, toolErrorMayHaveRun } from './AppActions';
import { COMPUTER_FILE_JOB_FINGERPRINT, COMPUTER_FILE_OFF_FINGERPRINT } from './ComputerFileCard';
import type { ToolServerEntry } from './MCPConnector';
import type { Reopen, ReopenAction, ToolHeading } from './ToolCatalog';
import { DEFAULT_CARD_SETTINGS, OrbitActionsUnavailable, type CardSettings, type OrbitActions, type SavedAction } from './OrbitActions';
import { appNotUsedLine, type AppUseCheck, type AskOwner } from './AppUse';
import type { QuestionField } from './QuestionCard';
import { QuestionCards, type Asked, type AskInput } from './QuestionCards';
import { batchWords, MakeCounts, quantityOf, type BatchKind } from './ToolQuantity';

/** How long a remembered approval lasts. Recommended values; the bot server's owner can change them. */
export const GRANT_IDLE_MINUTES = Math.max(1, Number(process.env.BOT_GRANT_IDLE_MINUTES) || 60);
export const GRANT_ABSOLUTE_MINUTES = Math.max(GRANT_IDLE_MINUTES, Number(process.env.BOT_GRANT_ABSOLUTE_MINUTES) || 8 * 60);

const MAX_CARDS = 2000;
/** The longest how a card ended waits for the line that says the bot asks (a reply that never says it must not hold it back). */
const ASK_LINE_WAIT_MS = 20_000;

/**
 * Where the card goes in nearby chat and voice (#1658): to the person who asked and nobody else. What everyone reads, and a
 * voice bot says aloud, is one plain line (`say`); the card, its endings and replies only they need go to them alone.
 */
export interface NearbySurface {
    /** The card, or the card as it ended, to this person alone. Throws when the person is no longer in the bubble. */
    card(botId: string, spaceName: string, person: Asker, ask: AskField | QuestionField): Promise<void>;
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
    run(botId: string, entry: ToolServerEntry, toolName: string, args: Record<string, unknown>, playerUuid: string, use: { heading: ToolHeading; callId: string; afterCard?: (task: () => Promise<void>) => void; approvedAt?: number }): Promise<unknown>;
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
    /** The App's owner approved it on their card, and `person` is who had asked. */
    byOwner?: boolean;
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
    /** Says how it ended in the asker's own chat with the Brick, for someone who asked in a bubble. False when they have no such chat. */
    followUpPrivately?: (outcome: Outcome) => Promise<boolean>;
    /**
     * GitHub said no to an approved call (permission card, 7 Dec 2026): the owner's card, where the card that asked was: to them alone in
     * the bubble, or a notice in their direct chat while it is still only theirs. Never throws.
     */
    gitHubCard?: (place: { botId: string; roomId: string; person: Asker; nearby: boolean }, card: GitHubAccessCard) => Promise<void>;
    now?: () => number;
    /**
     * Orbit's use check, asked before a card for an App shared on a map Brick: whether this person may use it at all, and whether
     * its owner is the one to ask. Without it such a card is not shown and nothing runs.
     */
    appUse?: AppUseCheck;
    /** The owner's direct chat with the Brick, found or made, for the card that asks them. */
    ownerRoom?: (botId: string, matrixUserId: string) => Promise<{ ok: true; roomId: string } | { ok: false }>;
}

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
    /** A remembered approval covers this call: run it now. */
    | { kind: 'run' }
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
    /** When the card was on the person's screen: only what they write or say after that answers or closes it. */
    shownAt?: number;
    /** In a bubble (#1658): the card went to the person alone, and its ending is one line for everyone. */
    nearby: boolean;
    /** A GitHub card from the approved call may be shown to this person (see ProposeInput.ownersCard). */
    ownersCard?: boolean;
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
    /**
     * The card asks the owner of a shared App, in the owner's own chat: who asked and where, so they are told how it ended. Then
     * `person` and `roomId` are the owner's. No `tell` when they asked in a bubble that a restart has since forgotten.
     */
    asker?: { person: Asker; roomId: string; tell: boolean };
}

/** A card of the built-in file actions (a job that uses the person's file, the computer being off for it): its words name the file, the job and the brief. */
const isFileCard = (card: Card): boolean => card.facts.action.toolFingerprint === COMPUTER_FILE_JOB_FINGERPRINT || card.facts.action.toolFingerprint === COMPUTER_FILE_OFF_FINGERPRINT;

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

/** What the model is told when the card went to the App's owner and not to the person talking. */
const WAITING_OWNER_RESULT = {
    status: 'waiting_for_ok',
    message:
        "The owner of this App was asked for their OK. Nothing was done yet. Tell the person in one short line that you asked the owner and nothing is done until they say yes. " +
        'Do not show what you would send, and do not call the tool again.',
};

const OWNER_NOT_ASKED_RESULT = { error: 'The owner of this App could not be asked, so nothing was done. Tell the person in one plain line.' };
const OWNER_BUSY_RESULT = { error: 'Requests are already waiting for the owner of this App, so nothing new was asked. Tell the person in one plain line to wait for an answer.' };
const NOT_THEIR_TAP_LINE = 'Only the person whose App this is can do that, so nothing was done.';
const NOT_THEIR_TAP_RESULT = { error: `${NOT_THEIR_TAP_LINE} Tell the person in one plain line.` };
const OWNER_ONLY_ACCOUNTS_RESULT = { error: 'Only people with an account can do this, so nothing was done. Tell the person in one plain line.' };

/** What the person who asked reads when the owner's card ends without the call running. */
const OWNER_SAID_NO = 'The owner said no, so nothing was done.';
const OWNER_NO_ANSWER = 'The owner did not answer in time, so nothing was done. You can ask me again.';
const ASK_ENDED_LINE = 'You can’t use that App here any more, so I can’t pass anything on about that request.';
// The check could not be made (Orbit not reached, or Apps paused): nothing is passed on, and nobody is told they lost the App
const ASK_UNCHECKED_LINE = 'I can’t check that App right now, so I can’t pass anything on about that request.';

/** How an approved request ended, said to the person who asked: no more than that. */
const ownerSaidYesLine = (state: Outcome['state']): string =>
    state === 'done' ? 'The owner said yes, and it is done.' : state === 'failed' ? 'The owner said yes, but it did not work.' : 'The owner said yes, but I cannot tell whether it worked.';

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
export function withWorkflowLine(lines: AskLine[], coversWorkflows: boolean, unchecked = false, max = CARD_LINES_MAX): AskLine[] {
    // A card that asks about the workflow already says what Orbit found; the other line is for one that could not be checked
    const line = coversWorkflows ? WORKFLOW_CARD_LINE : unchecked ? WORKFLOW_UNCHECKED_LINE : null;
    if (!line) return shortened(lines, max);
    return [...shortened(lines, max - 1), { text: line }];
}

/** At most `max` lines, the last then saying how many details are not shown, counting what an earlier cut already left out. */
function shortened(lines: AskLine[], max: number): AskLine[] {
    if (lines.length <= max) return lines;
    const last = lines[lines.length - 1];
    const earlier = last.label === undefined ? /^…and (\d+) more details$/.exec(last.text) : null;
    const shown = lines.slice(0, max - 1);
    return [...shown, { text: `…and ${lines.length - shown.length + (earlier ? Number(earlier[1]) - 1 : 0)} more details` }];
}

export class ToolApprovals {
    private readonly cards = new Map<string, Card>();
    private readonly dispatching = new Set<string>();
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
    private readonly now: () => number;

    constructor(private readonly deps: ApprovalDeps) {
        this.now = deps.now ?? Date.now;
        this.made = new MakeCounts(this.now);
    }

    /* ------------------------------------ the card ------------------------------------ */

    /** A call the gate says needs an OK: a remembered approval that covers it, or a card. Never throws. */
    async propose(input: ProposeInput): Promise<Proposed> {
        // The same call asked for twice at the same moment (a model repeating itself in one round) is one question
        // The App's grant is part of it: two Apps (or two grants) with the same action and inputs are two questions
        const key = JSON.stringify([input.botId, input.roomId, input.person.uuid, input.entry.serverId, input.toolName, input.args, input.decision.fingerprint, input.decision.heading, input.decision.notReviewed, !!input.cardOnly, input.batch ?? null, input.task?.itemId ?? null, input.task?.work ?? null]);
        const running = this.proposing.get(key);
        if (running) return running;
        const run = this.proposeNow(input).finally(() => {
            if (this.proposing.get(key) === run) this.proposing.delete(key);
        });
        this.proposing.set(key, run);
        return run;
    }

    /**
     * Whether an "allow more" this person gave in this chat covers this call now, without showing any card. For a ready-made App's
     * batch that holds several actions that ask first: each is looked up on its own. Never throws: not knowing is a no.
     */
    async remembered(input: Pick<ProposeInput, 'botId' | 'roomId' | 'person' | 'toolName' | 'entry' | 'args' | 'decision'>): Promise<boolean> {
        const { decision } = input;
        // A workflow change is asked about every time: no "allow more" covers it
        if (decision.tap || decision.notReviewed || decision.heading === 'deletesOrSends' || decision.coversWorkflows) return false;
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
            return !!grant;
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
        // An App shared on a map Brick: whether this person may use it, and whether its owner is the one to ask
        if (entry.sharedByOwner && !task) {
            const owners = await this.askOwnerFirst(input);
            if (owners) return owners;
            // A guest is never the App's owner, so they never get a card of their own on it
            if (person.isGuest) return { kind: 'failed', result: OWNER_ONLY_ACCOUNTS_RESULT };
        }
        // Paying or deleting for good: a card only for the person whose App it is, since only their tap counts
        if (decision.tap && !(await this.tapIsTheirs(task?.work?.toId ?? botId, entry, person.uuid))) {
            // A lent App: the person who lent it gets the card. A goal's step asks nobody else
            const lender = task || !entry.connectionId ? null : await this.askLenderFirst(input);
            return lender ?? { kind: 'failed', result: NOT_THEIR_TAP_RESULT };
        }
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
            const sameCard = this.findWaiting(botId, roomId, person.uuid, entry.serverId, toolName, args, decision, base.conversationKey);
            if (sameCard) {
                // The same call asked twice can get different checks: when this one could not finish its check, the waiting card says so too
                if (decision.workflowUnchecked && !decision.coversWorkflows && !this.dispatching.has(sameCard.facts.action.id) && sameCard.waiting && !sameCard.closing && !sameCard.facts.lines.some((line) => line.text === WORKFLOW_UNCHECKED_LINE)) {
                    sameCard.facts = { ...sameCard.facts, lines: withWorkflowLine(sameCard.facts.lines, false, true) };
                    await this.redraw(sameCard.facts.action.id, sameCard, undefined);
                    // A tap that settled the card while this edit was on its way: the chat may have taken the edit last, so it shows the card's real state again.
                    // Not while the tool is still running: the end of that run draws the card, and no answer is known yet
                    if (!sameCard.waiting && !this.dispatching.has(sameCard.facts.action.id)) await this.redraw(sameCard.facts.action.id, sameCard, undefined, sameCard.lastAnswer).catch(() => undefined);
                }
                return { kind: 'waiting', result: task ? ALREADY_ASKED_TASK_RESULT : nearby ? WAITING_NEARBY_RESULT : WAITING_RESULT };
            }
            // Making more than the limit is asked every time: nothing allowed before covers it. A goal's step asks every time too.
            if (!task && !input.cardOnly && !input.batch && !decision.tap && !decision.notReviewed && !decision.coversWorkflows && decision.heading !== 'deletesOrSends') {
                const grant = await this.deps.orbit.findGrant(botId, base);
                if (grant) return { kind: 'run' };
            }
            const offer = input.batch || task || decision.tap || decision.coversWorkflows ? null : rememberOffer(args, decision.heading, decision.notReviewed);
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
                lines: withWorkflowLine([...(words?.lines ?? []), ...said.lines], decision.coversWorkflows === true, decision.workflowUnchecked === true),
                offer,
                notReviewed: decision.notReviewed,
                waitMinutes: wait,
                ...(words ? { buttons: { approve: words.approve, decline: words.decline } } : said.buttons ? { buttons: said.buttons } : {}),
                ...(said.unfolded ? { unfolded: true } : {}),
                ...appOf(entry, task?.work?.toId ?? botId),
            };
            const card: Card = {
                botId,
                roomId,
                person,
                facts,
                waiting: true,
                nearby,
                ...(input.ownersCard ? { ownersCard: true } : {}),
                ...(input.batch ? { batch: input.batch, lineTitle: cardTitle(toolName, input.toolTitle) } : {}),
            };
            if (nearby) {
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
            try {
                // Someone may have joined the room while Orbit saved the card: then it goes nowhere, and the saved step is closed below
                if (task?.work && (action.work?.toId !== task.work.toId || action.work.roomId !== roomId || action.work.matrixUserId !== person.matrixUserId)) throw new Error('Work origin changed');
                if (task && person.matrixUserId && this.deps.roomStillTheirs && !this.deps.roomStillTheirs(botId, roomId, person.matrixUserId)) throw new Error('The chat is not only theirs any more');
                card.eventId = await this.sendCard(card, buildAsk(facts, this.now()), false);
                card.shownAt = this.now();
                // Held before anything is awaited again: the person may tap it at once, and the tap must find this card, not make another
                this.keep(action.id, card);
                if (task) await this.cardShown(action.id);
            } catch (error) {
                // No card, no OK: the saved action is closed so a tap can never find it
                console.warn(`[ToolApprovals] Could not show the card for ${toolName}:`, errorText(error));
                const closed = await this.deps.orbit.cancel(botId, action.id, { actorKey: person.uuid, revision: action.revision }).then(
                    () => true,
                    () => false
                );
                // Still waiting at Orbit with no card: the same step asked again must show it, not join it
                if (task && !closed) await this.cardNotShown(action.id);
                else if (task) await this.cardShown(action.id);
                return { kind: 'failed', result: NO_CARD_RESULT };
            }
            if (!nearby) return { kind: 'waiting', result: task ? WAITING_TASK_RESULT : WAITING_RESULT };
            this.scheduleExpiry(action.id, card);
            // One line for everyone: the bot needs an OK, or it changed what it asks (the person said something else)
            const moment: Moment = this.takeChange(botId, roomId, person.uuid, toolName) ? 'changed' : 'ask';
            return { kind: 'waiting', result: WAITING_NEARBY_RESULT, line: await this.lineFor(card, moment), lineId: action.id };
        } catch (error) {
            console.warn(`[ToolApprovals] Could not ask for an OK for ${toolName}:`, errorText(error));
            return { kind: 'failed', result: NO_CARD_RESULT };
        }
    }

    /** Orbit checks the current owner for the App or the Brick’s own server. Without that check no tap counts. */
    private async tapIsTheirs(botId: string, entry: ToolServerEntry, requesterKey: string): Promise<boolean> {
        if (!requesterKey || !this.deps.appUse) return false;
        try {
            return (await this.deps.appUse(botId, entry.serverId, { requesterKey, callId: randomKey(), tapCheck: true })).allowed;
        } catch (error) {
            console.warn(`[ToolApprovals] Could not check whose tap ${entry.serverId} takes:`, errorText(error));
            return false;
        }
    }

    /** The card for a lent App's lender, or null when there is no lender to ask. Fails closed: anything unsure shows no card. */
    private async askLenderFirst(input: ProposeInput): Promise<Proposed | null> {
        const { botId, entry, person, decision } = input;
        try {
            const use = await this.deps.appUse?.(botId, entry.serverId, { requesterKey: person.uuid, callId: randomKey(), heading: decision.heading, askLender: true });
            return use?.allowed && use.askOwner ? await this.proposeToOwner(input, use.askOwner) : null;
        } catch (error) {
            console.warn(`[ToolApprovals] Could not ask an App's lender about ${input.toolName}:`, errorText(error));
            return { kind: 'failed', result: error instanceof OrbitActionsUnavailable && error.status === 429 ? OWNER_BUSY_RESULT : OWNER_NOT_ASKED_RESULT };
        }
    }

    /** Null when the person talking is the App's owner, who is asked as usual. Fails closed: anything unsure shows no card. */
    private async askOwnerFirst(input: ProposeInput): Promise<Proposed | null> {
        const { botId, entry, person, decision } = input;
        try {
            if (!this.deps.appUse) return { kind: 'failed', result: OWNER_NOT_ASKED_RESULT };
            const use = await this.deps.appUse(botId, entry.serverId, { requesterKey: person.uuid, callId: randomKey(), heading: decision.heading });
            if (!use.allowed) return { kind: 'failed', result: { error: appNotUsedLine(use.reason ?? 'gone') } };
            return use.askOwner ? await this.proposeToOwner(input, use.askOwner) : null;
        } catch (error) {
            console.warn(`[ToolApprovals] Could not ask an App's owner about ${input.toolName}:`, errorText(error));
            return { kind: 'failed', result: error instanceof OrbitActionsUnavailable && error.status === 429 ? OWNER_BUSY_RESULT : OWNER_NOT_ASKED_RESULT };
        }
    }

    /** The card goes into the owner's own chat with the Brick, where only their tap counts, and waits as a goal's card does. */
    private async proposeToOwner(input: ProposeInput, ask: AskOwner): Promise<Proposed> {
        const { botId, roomId, person, entry, toolName, args, decision } = input;
        const failed: Proposed = { kind: 'failed', result: OWNER_NOT_ASKED_RESULT };
        if (!ask.ownerMatrixUserId || !this.deps.ownerRoom) return failed;
        const room = await this.deps.ownerRoom(botId, ask.ownerMatrixUserId);
        if (!room.ok) return failed;
        const saved = await this.deps.orbit.createOrJoin(botId, {
            proposalKey: randomKey(),
            requesterKey: ask.ownerUuid,
            conversationKey: `owner:${person.uuid}`,
            connectionRef: entry.serverId,
            toolName,
            heading: decision.heading,
            toolFingerprint: decision.fingerprint,
            policyRevision: decision.policyRevision,
            arguments: args,
            rememberScope: null,
            askedByKey: person.uuid,
            askedIn: conversationKeyOf(roomId, person.playerId !== undefined),
            ...(decision.coversWorkflows ? { coversWorkflows: true as const } : {}),
        });
        // The same thing asked again while the card waits: it is that card, and the owner is not told twice. One that was never shown is shown now
        if (!saved.created && !(await this.noCardShown(saved.action.id))) return { kind: 'waiting', result: WAITING_OWNER_RESULT };
        const { action } = saved;
        const said = cardWords(toolName, input.toolTitle, args, entry.inputSchema, entry.serverName, entry.serverId);
        const facts: CardFacts = {
            action,
            title: said.title,
            ...(entry.serverName ? { actsAs: entry.serverName } : {}),
            appPrompt: { kind: 'owner', name: ask.askerLabel, place: ask.place },
            lines: ownerLines(ask.askerLabel, ask.place, said.lines, decision.coversWorkflows === true, decision.workflowUnchecked === true),
            offer: null,
            notReviewed: decision.notReviewed,
            waitMinutes: Math.max(1, Math.round((Date.parse(action.reviewExpiresAt) - this.now()) / 60_000)),
            buttons: OWNER_BUTTONS,
            ...(said.unfolded ? { unfolded: true } : {}),
            ...appOf(entry, botId),
        };
        const card: Card = {
            botId,
            roomId: room.roomId,
            person: { uuid: ask.ownerUuid, matrixUserId: ask.ownerMatrixUserId, isGuest: false },
            facts,
            waiting: true,
            nearby: false,
            ownersCard: true,
            asker: { person, roomId, tell: true },
        };
        try {
            card.eventId = await this.sendCard(card, buildAsk(facts, this.now()), false);
        } catch (error) {
            console.warn(`[ToolApprovals] Could not show the owner's card for ${toolName}:`, errorText(error));
            const closed = await this.deps.orbit.cancel(botId, action.id, { actorKey: ask.ownerUuid, revision: action.revision }).then(
                () => true,
                () => false
            );
            // Still waiting at Orbit with no card: the same thing asked again must show it, not join it
            if (!closed) await this.cardNotShown(action.id);
            else if (!saved.created) await this.cardShown(action.id);
            return failed;
        }
        card.shownAt = this.now();
        this.keep(action.id, card);
        this.scheduleExpiry(action.id, card);
        if (!saved.created) await this.cardShown(action.id);
        return { kind: 'waiting', result: WAITING_OWNER_RESULT };
    }

    /**
     * An App's actions that visitors used closed because the App changed them: one card in the direct chat of whoever opened them,
     * several actions on the one card. "Open it again" opens exactly what it shows. Never throws.
     */
    async askToReopen(botId: string, serverId: string, reopen: Reopen): Promise<void> {
        try {
            const room = await this.deps.ownerRoom?.(botId, reopen.matrixUserId);
            if (!room?.ok) return;
            const { action, created } = await this.deps.orbit.createOrJoin(botId, {
                proposalKey: randomKey(),
                requesterKey: reopen.personKey,
                conversationKey: `${REOPEN_KEY}${serverId}`,
                connectionRef: serverId,
                toolName: REOPEN_TOOL,
                heading: 'changesThings',
                toolFingerprint: 'reopen',
                policyRevision: 1,
                arguments: { appName: reopen.appName, place: reopen.place, actions: reopen.actions.slice(0, REOPEN_CARD_MAX) },
                rememberScope: null,
            });
            if (!created) {
                // The same card still waits. This server showed it and Orbit was not told: it is told now
                if (this.cards.has(action.id)) await this.deps.orbit.reopenShown(botId, action.id);
                return;
            }
            const facts = reopenFacts(action, this.now());
            const card: Card = {
                botId,
                roomId: room.roomId,
                person: { uuid: reopen.personKey, matrixUserId: reopen.matrixUserId, isGuest: false },
                facts,
                waiting: true,
                nearby: false,
            };
            try {
                card.eventId = await this.sendCard(card, buildAsk(facts, this.now()), false);
            } catch (error) {
                await this.deps.orbit.cancel(botId, action.id, { actorKey: reopen.personKey, revision: action.revision }).catch(() => undefined);
                throw error;
            }
            card.shownAt = this.now();
            this.keep(action.id, card);
            // Not recorded: Orbit asks for the card again at a later read
            await this.deps.orbit.reopenShown(botId, action.id);
        } catch (error) {
            // The actions stay closed and wait on the App's page
            console.warn(`[ToolApprovals] Could not ask about an App's changed actions on ${serverId}:`, errorText(error));
        }
    }

    /** One plain line to the person who asked for what the owner's card was about. Never throws. */
    private async tellAsker(card: Card, line: string): Promise<void> {
        const asker = card.asker;
        if (!asker?.tell) return;
        await this.tell(card.botId, asker.roomId, asker.person, line).catch((error) => console.warn(`[ToolApprovals] Could not tell who asked in ${asker.roomId}:`, errorText(error)));
    }

    /**
     * Whether the person a card was asked for may still ask this owner for this App, read afresh: their role, or who the App is
     * shared with, can change while the card waits or while it runs. Null when they may; else the line they are told, which only
     * says they lost the App when Orbit said so. A check that cannot be made is not passed.
     */
    private async askerEndedLine(card: Card): Promise<string | null> {
        if (!card.asker) return null;
        const { connectionRef, heading } = card.facts.action;
        if (!this.deps.appUse || !connectionRef) return ASK_ENDED_LINE;
        try {
            // askLender: on a lent App this answers who is asked without counting a use; on a shared one it changes nothing
            const use = await this.deps.appUse(card.botId, connectionRef, { requesterKey: card.asker.person.uuid, callId: randomKey(), heading, askLender: true });
            if (!use.allowed && (use.reason === 'unavailable' || use.reason === 'paused')) return ASK_UNCHECKED_LINE;
            return use.allowed && use.askOwner?.ownerUuid === card.person.uuid ? null : ASK_ENDED_LINE;
        } catch (error) {
            console.warn(`[ToolApprovals] Could not check who asked for ${card.facts.action.id}:`, errorText(error));
            return ASK_UNCHECKED_LINE;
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
        if (action) card.facts = { ...card.facts, action };
        // What it ended with, for a person who comes back to the bubble (#1658)
        card.lastAnswer = answer;
        const ask: AskField = buildAsk(card.facts, this.now(), answer);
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
            if (answer !== undefined && card.eventId && !card.nearby) {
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
        const workCard = action && isWork(action);
        // Work runs on the other Brick and stays bound to the original room. A task, a shared App or a reopening uses the owner's direct chat.
        const elsewhere = !workCard && !nearby && !!action && (taskItemOf(action.conversationKey) !== null || !!action.asked || isReopen(action));
        const own = workCard ? await this.workHere(action, botId, roomId, person) :
            elsewhere || (!action?.asked && action?.conversationKey === conversationKeyOf(roomId, nearby));
        if (!action || action.requesterKey !== person.uuid || !own) return null;
        // A goal's card went to the person's own direct message only: a tap from any other room is not on this card
        if (elsewhere && this.deps.directRoomIs) {
            const theirs = person.matrixUserId ? await this.deps.directRoomIs(botId, roomId, person.matrixUserId).catch(() => false) : false;
            if (!theirs) return null;
        }
        if (isReopen(action)) {
            const reopened: Card = { botId, roomId, person, facts: reopenFacts(action, this.now()), waiting: action.status === 'waiting', nearby };
            this.keep(id, reopened);
            return { card: reopened, action };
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
                      .then((verdict) => ({ tap: verdict.kind === 'ask' && verdict.tap, notReviewed: verdict.kind === 'ask' && verdict.notReviewed, unchecked: verdict.kind === 'ask' && verdict.workflowUnchecked === true }))
                      .catch(() => ({ tap: false, notReviewed: false, unchecked: false }))
                : { tap: false, notReviewed: false, unchecked: false };
        const notReviewed = again.notReviewed;
        const said = cardWords(action.toolName, entry?.title, action.arguments, entry?.inputSchema, entry?.serverName, entry?.serverId ?? action.connectionRef);
        const facts: CardFacts = {
            action,
            title: said.title,
            ...(entry?.serverName ? { actsAs: entry.serverName } : {}),
            lines: action.asked ? ownerLines(action.asked.label, action.asked.place, said.lines, action.coversWorkflows === true, again.unchecked) : withWorkflowLine(said.lines, action.coversWorkflows === true, again.unchecked),
            ...(action.asked ? { buttons: OWNER_BUTTONS, appPrompt: { kind: 'owner' as const, name: action.asked.label, place: action.asked.place } } : said.buttons ? { buttons: said.buttons } : {}),
            ...(said.unfolded ? { unfolded: true } : {}),
            offer: !again.tap && action.rememberScope ? { scope: action.rememberScope, phrase: '' } : null,
            notReviewed,
            waitMinutes: wait,
            ...(entry ? appOf(entry, executionId) : {}),
        };
        const card: Card = { botId, roomId, person, facts, waiting: action.status === 'waiting', nearby, ...(action.asked ? { asker: askerOf(action.asked), ownersCard: true } : {}) };
        this.keep(id, card);
        return { card, action };
    }

    /* -------------------------------------- taps -------------------------------------- */

    /**
     * One tap from the person in this chat. Orbit says who wins; what the card then shows follows Orbit's answer. Never
     * throws. A tap on a card of someone else's, or of another chat, does nothing.
     */
    async handleTap(botId: string, roomId: string, person: Asker, tap: ParsedTap): Promise<void> {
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
            const actorKey = person.uuid;
            const { orbit } = this.deps;
            const id = tap.ask;

            switch (tap.tap.action) {
                case 'decide': {
                    const option: AskDecision = tap.tap.option;
                    // "Allow more" lasts as this bot's own setting says; the server's own times only when Orbit can't be read
                    const times = option === 'approveAndRemember' ? allowMoreTimesOf(await this.settings(botId)) : undefined;
                    const answer = await orbit.decide(botId, id, {
                        actorKey,
                        revision: tap.revision,
                        decision: option,
                        ...(times ? { idleMinutes: times.idleMinutes, absoluteMinutes: times.absoluteMinutes } : {}),
                    });
                    // A 409 that is not an answer about this action (no action in it) is a tap that did not count
                    if (!answer.action) return void (await this.tell(botId, roomId, person, "I couldn't record that. Tap again in a moment."));
                    if (answer.outcome === 'already_decided' && answer.action.status === 'approved' && option !== 'decline') {
                        // Approved, but nobody started it: the answer to an earlier tap was lost, or this server restarted in between.
                        // Orbit lets one dispatcher win, so starting it here again can't run it twice.
                        card.waiting = false;
                        void this.dispatch(id, card, answer.action, 'approve');
                        return;
                    }
                    if (answer.outcome !== 'decided') return void (await this.redrawFor(id, card, answer.action));
                    card.waiting = false;
                    if (option === 'decline') {
                        await this.redraw(id, card, answer.action, { option: 'decline' });
                        await this.tellAsker(card, OWNER_SAID_NO);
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
                        await this.tellAsker(card, OWNER_SAID_NO);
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
                    else if (answer.action) await this.redrawFor(id, card, answer.action);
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
        } catch (error) {
            console.warn(`[ToolApprovals] Could not take the tap on ${tap.ask}:`, errorText(error));
            if (error instanceof OrbitActionsUnavailable) {
                await this.tell(botId, roomId, person, "I couldn't record that. Tap again in a moment.").catch(() => undefined);
            }
        }
    }

    /** A card whose tap lost: it shows what the action is now. */
    private async redrawFor(id: string, card: Card, action: SavedAction): Promise<void> {
        card.waiting = action.status === 'waiting';
        await this.redraw(id, card, action, action.status === 'waiting' ? undefined : answerFor(action));
    }

    /** "Review again": a fresh card from the saved call, once the checks pass again. */
    private async reviewAgain(id: string, card: Card): Promise<void> {
        const { botId, roomId, person } = card;
        const action = await this.deps.orbit.read(botId, id);
        if (!action || action.requesterKey !== person.uuid || action.status !== 'closed' || action.closedReason === 'declined') return;
        if (isReopen(action)) {
            // The same actions again: what changed since is left out when it is opened
            const shown = action.arguments as ReopenShown;
            if (!person.matrixUserId || !action.connectionRef) return;
            return void (await this.askToReopen(botId, action.connectionRef, { ...shown, personKey: person.uuid, matrixUserId: person.matrixUserId }));
        }
        const entry = await this.deps.tools.find(botId, action.toolName, action.connectionRef ?? undefined);
        const stale = !entry || entry.fingerprint !== action.toolFingerprint;
        // A card that asked the App's owner asks again for the person who wanted it, so they are still told how it ends
        const forPerson = card.asker?.tell ? card.asker.person : person;
        const forRoom = card.asker?.tell ? card.asker.roomId : roomId;
        const checked = stale ? null : await this.deps.gate.decide(gateCall(botId, action.toolName, entry, forPerson, action.arguments));
        // A card before making more than the limit comes from a tool that runs right away: it asks again as it did
        // A goal's card for a step that makes, sends or deletes asks again too: its run never does those by itself
        const taskCard = !!taskItemOf(action.conversationKey);
        const decision: GateDecision | null =
            checked?.kind === 'run' && checked.policyRevision !== undefined && checked.fingerprint && (card.batch ? checked.heading === 'makesNew' : taskCard && TASK_ALWAYS_ASK.includes(checked.heading))
                ? { kind: 'ask', heading: checked.heading, notReviewed: false, policyRevision: checked.policyRevision, fingerprint: checked.fingerprint }
                : checked;
        if (!entry || !decision || decision.kind !== 'ask') {
            const why = decision?.kind === 'refuse' ? decision.line : 'That changed since, so I need you to ask me again.';
            await this.tell(botId, roomId, person, why);
            return;
        }
        const proposed = await this.propose({
            botId,
            roomId: forRoom,
            person: forPerson,
            toolName: action.toolName,
            toolTitle: entry.title,
            entry,
            args: action.arguments,
            decision,
            cardOnly: true,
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
        if (this.dispatching.has(id)) return;
        this.dispatching.add(id);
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
                if (claim.action) await this.redrawFor(id, card, claim.action);
                // Orbit closed it because the person it was for may no longer ask: they are told, not left waiting
                const ended = claim.action?.status === 'closed' ? await this.askerEndedLine(card) : null;
                if (ended) await this.tellAsker(card, ended);
                return;
            }
            const action = claim.action;
            attempt = { attemptId: claim.attemptId, action };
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
                if (followUp) await this.afterRun(card, { botId, roomId, person, title, state: followUp, ...(result ? { result } : {}) });
            };

            if (isReopen(action)) {
                const done = await this.deps.orbit.reopen(botId, id).catch((error) => {
                    console.warn(`[ToolApprovals] Could not open an App's actions again for ${id}:`, errorText(error));
                    return null;
                });
                if (!done) return void (await finish('notSent', { result: 'That didn’t work. You can open it on the App’s page.' }));
                if (done.stayed === 0) return void (await finish('succeeded', { result: 'Open again.' }));
                if (done.opened > 0) return void (await finish('succeeded', { result: 'Open again, apart from what changed once more since. That is on the App’s page.' }));
                return void (await finish('notSent', { result: 'It changed again since, so nothing was opened. See the App’s page.' }));
            }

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

            // Paying or deleting for good runs only on the tap of the person whose App it is, read again now (a lend may have ended)
            if (verdict.kind === 'ask' && verdict.tap && !(await this.tapIsTheirs(executionId, entry, person.uuid))) {
                return void (await finish('notSent', { result: NOT_THEIR_TAP_LINE }, 'failed'));
            }

            // The tool runs as the owner, so whoever they said yes to is checked here too, as the very last thing before it
            const ended = await this.askerEndedLine(card);
            if (ended) {
                // The line about why is for the person who asked; the owner's card says only that nothing was done
                await finish('notSent', { result: 'Nothing was done.' });
                return void (await this.tellAsker(card, ended));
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
            started = true;
            // The request this tap belongs to, taken before the tool runs: a person who writes again meanwhile starts a new one
            const requestEpoch = this.made.epochOf(this.countKey(botId, roomId, person));
            const result = await this.deps.tools.run(executionId, entry, action.toolName, action.arguments, person.uuid, { heading: action.heading, callId: claim.attemptId, afterCard: (task) => void afterCard.push(task), ...(approvedAtOf(action) !== undefined ? { approvedAt: approvedAtOf(action) } : {}) });
            // GitHub's card is taken out first, so no line the card or the bot reads holds it; it goes to the owner once the run is told
            const access = pluckGitHubAccess(result);
            if (!work && access && card.ownersCard && this.deps.gitHubCard) {
                const place = { botId, roomId, person, nearby: card.nearby };
                showAccess = () => this.deps.gitHubCard!(place, access).catch(() => undefined);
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
            if (showAccess) await showAccess();
        }
    }

    /* ------------------------------- nearby chat and voice ------------------------------- */

    /** Shows the card, or the card as it ended: in a direct message the notice, in a bubble the person alone (#1658). */
    private async sendCard(card: Card, ask: AskField, edit: boolean): Promise<string> {
        // A card that names the person's own file, job or brief goes into a direct chat only while it is still only theirs and the Brick's, asked again right
        // before EVERY send of it (the first, a change, how it ended, and the new notice after a failed change): someone who joined meanwhile reads none of it
        if (!card.nearby && (isFileCard(card) || isWork(card.facts.action)) && !this.fileRoomIsTheirs(card)) {
            throw new Error('The chat is not only theirs any more: a card that names their file is not sent');
        }
        if (card.nearby) {
            if (!this.deps.nearby) throw new Error('Nearby cards are not set up');
            await this.deps.nearby.card(card.botId, card.roomId, card.person, ask);
            // The game changes the card it has by its id, so the id is all that says it was sent
            return ask.id;
        }
        const content = edit && card.eventId ? askEdit(card.eventId, ask) : askNotice(ask);
        const sent = await this.deps.cards.send(card.botId, card.roomId, content);
        // The chat can answer without an event id (nothing was accepted): that is not a card shown, and nothing that waits for the card to show (a confirmation that the person was told) may go
        if (typeof sent !== 'string' || sent === '') throw new Error('The chat did not take the card');
        return sent;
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

    /** One line everyone in the bubble reads and, from a voice bot, hears. Never throws. */
    private async say(card: Card, line: string): Promise<void> {
        try {
            await this.deps.nearby?.say(card.botId, card.roomId, line);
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
        // The owner's card shows the owner how it went; the person who asked hears it in their own chat
        if (card.asker) {
            const { person, roomId, tell } = card.asker;
            if (!tell) return;
            // Checked once more before anything of the run goes back: someone who may no longer ask hears only that
            const ended = await this.askerEndedLine(card);
            // When the check cannot be made they still hear how it ended, and nothing of what came back: otherwise they may ask again and have it done twice
            if (ended === ASK_UNCHECKED_LINE) return void (await this.tellAsker(card, ownerSaidYesLine(outcome.state)));
            if (ended) return void (await this.tellAsker(card, ended));
            const theirs: Outcome = { ...outcome, roomId, person, byOwner: true };
            if (person.playerId === undefined) return void (await this.deps.followUp?.(theirs).catch(() => undefined));
            // In a bubble the line is private but says no more than how it ended: what came back goes to their own chat, when they have one
            const inChat = (await this.deps.followUpPrivately?.(theirs).catch(() => false)) === true;
            const line = ownerSaidYesLine(outcome.state);
            return void (await this.tellAsker(card, inChat ? `${line} The details are in our chat.` : line));
        }
        // The follow-up reply is told the card's title, which names the file: for a file card it goes only while the chat is still only theirs
        if (!card.nearby && isFileCard(card) && !this.fileRoomIsTheirs(card)) return;
        if (!card.nearby) return void (await this.deps.followUp?.(isFileCard(card) ? { ...outcome, namesFile: true } : outcome).catch(() => undefined));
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
        if (!card.nearby && !card.asker) return;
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
            await this.tellAsker(card, OWNER_NO_ANSWER);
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
        return this.deps.questions.ask(input);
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
                if (!waiting && !ask.answer) continue;
                card.person = { ...card.person, playerId: person.playerId };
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
     * Never throws.
     */
    async onPersonMessage(botId: string, roomId: string, person: Asker): Promise<void> {
        // A question card waiting for them is answered by what they wrote (#1661); their message goes on to the bot as it is
        await this.deps.questions?.onPersonMessage(botId, roomId, person, 'typed');
        // The new message started a new request (`newRequest`) before this, by whoever got the message: it is not done here,
        // where a slow card redraw would clear the count of a reply that has already begun (#1662)
        const nearby = person.playerId !== undefined;
        const conversationKey = conversationKeyOf(roomId, nearby);
        void this.deps.orbit.touchGrants(botId, { requesterKey: person.uuid, conversationKey }).catch(() => undefined);
        const waiting = [...this.cards.entries()].filter(([, card]) => card.waiting && !card.asker && card.botId === botId && card.roomId === roomId && card.person.uuid === person.uuid);
        for (const [, card] of waiting) card.closing = true;
        try {
            // Orbit closes every card of theirs still waiting here, also ones this server no longer holds (after a restart)
            const closed = new Set(await this.deps.orbit.supersede(botId, { requesterKey: person.uuid, conversationKey }));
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

const OWNER_BUTTONS = { approve: 'Allow once', decline: 'No' };

/** The card about an App's changed actions (Orbit lib/tool-reopen.ts): never a tool of a server, only an action in a `reopen:` conversation. */
const REOPEN_TOOL = 'universe.reopen';
const REOPEN_KEY = 'reopen:';
const isReopen = (action: SavedAction) => action.toolName === REOPEN_TOOL && action.conversationKey.startsWith(REOPEN_KEY);
type ReopenShown = { appName: string; place: string; actions: ReopenAction[] };

/**
 * The most actions one card can name, after its first line (Orbit hands out no more, and refuses more). One tap opens only
 * what its card names, so what is saved with a card is what its lines are made from.
 */
const REOPEN_CARD_MAX = CARD_LINES_MAX - 1;

/** The card as it is made from what was saved, so it reads the same after a restart. */
function reopenFacts(action: SavedAction, now: number): CardFacts {
    const { appName, place, actions } = action.arguments as ReopenShown;
    const one = actions.length === 1;
    return {
        action,
        appPrompt: { kind: 'reopen', name: appName, place },
        title: `${appName} changed ${one ? 'an action' : `${actions.length} actions`}`,
        lines: [
            { text: `People in ${place} can't use ${one ? 'it' : 'them'} until you open ${one ? 'it' : 'them'} again` },
            // A name too long for a line's label goes into its text, so the game never cuts it short
            ...actions.map((changed) => (changed.title.length > LABEL_MAX ? { text: `${changed.title}: ${changed.line}` } : { label: changed.title, text: changed.line })),
        ],
        buttons: { approve: one ? 'Open it again' : 'Open them again', decline: 'Not now' },
        offer: null,
        notReviewed: false,
        waitMinutes: Math.max(1, Math.round((Date.parse(action.reviewExpiresAt) - now) / 60_000)),
        // Every name is in view before the button: folded, the game shows three lines
        unfolded: true,
    };
}

/** The owner's card says first who asked and where, then what would be done. */
function ownerLines(label: string, place: string, lines: AskLine[], coversWorkflows: boolean, unchecked: boolean): AskLine[] {
    // The line about who asked takes its place first, so what is cut is details, never the workflow line
    return [{ text: `${label} asked in ${place}` }, ...withWorkflowLine(lines, coversWorkflows, unchecked, CARD_LINES_MAX - 1)];
}

/** Who asked, read back from the saved card. A bubble is gone after a restart, so nobody there is told. */
function askerOf(asked: { key: string; in: string }): { person: Asker; roomId: string; tell: boolean } {
    const split = asked.in.indexOf(':');
    return { person: { uuid: asked.key }, roomId: asked.in.slice(split + 1), tell: asked.in.startsWith('dm:') };
}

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
