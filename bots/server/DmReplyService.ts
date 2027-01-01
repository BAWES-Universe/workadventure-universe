/**
 * Answers a direct message to a bot the same way the bot answers in a bubble on the map: same personality, memory,
 * emotions, tools (minus the map ones), knowledge of the room it lives in, and repetition checks. The bot does not need
 * to be spawned.
 *
 * Direct messages stay between the person and the bot: they are never written to the bot's conversation log, so the
 * people who manage the bot don't read them there.
 *
 * It reuses BaseBehavior's helpers (attachment parsing, vision images, regenerate-on-repetition) by extending it with
 * no BotClient attached, so the bubble path itself is untouched. One instance serves every bot in the process.
 */
import { hideSecrets } from './hideSecretsInChat';
import type { GitHubAccessCard } from '../mcp/GitHubAccessCard';
import { BaseBehavior } from '../behaviors/BaseBehavior';
import { typedLanguages } from '../voice/NoteWords';
import { BotClient } from '../client/BotClient';
import { parseEmotionsFromResponse, appendStreamedChunk, moodOf } from '../ai/EmotionParser';
import { cardTextsOf, wholeReplyOf, cardsForReply, shieldCards, type PendingCards, type ReplyCardsToSend } from '../ai/ReplyCards';
import { rememberAskedNewJob, rememberComputerOffer, rememberNewJobCard } from '../ai/ComputerRequest';
import { ROOM_CARD_MARK } from '../ai/AIService';
import { KEPT_WORK_MAX, type ConversationMessage, type PendingMedia } from '../memory/ConversationMemory';
import type { ArtifactCard } from '../ai/ArtifactTools';
import { DoneInTurn, ReplySteps, type StepsField } from '../ai/ToolSteps';
import type { ReplyLimitReached } from '../ai/types';
import { ASK_BEFORE_MAKING, madeInstruction, type Made, type MakeGrant } from '../ai/MakeAskTool';
import type { KeyFailure } from '../ai/keyRefusal';
import type { ToolSignInCard, ToolSignInDelivery } from '../mcp/ToolSignInCard';
import type { ParsedFile } from '../services/FileParser';
import { cutWithNote } from './BrickAppAnswer';
import { withoutNoteIds, type ChatUpload } from '../services/ChatFiles';
import { chatFileKeeper, sentMediaJob } from '../services/ChatFileKeeper';
import type { BotConfiguration } from './AdminApiService';
import { BrickLimitReached } from '../ai/BrickLimit';
import { BRICK_CHAT_LINK } from '../ai/BrickTools';
import { withJobLines } from '../ai/JobStatusLine';
import type { AppOfferNote, BrickNote, BrickOfferNote, ReportSentNote } from '../ai/BrickTools';
import { reportSentText } from '../ai/ReportTools';
import { workSentText } from './BrickWorkMessages';
import type { AnswersNote } from '../ai/AnswerTools';
import { DEVICE_ASKS_BRICKS, SPOKEN_TURN, SYSTEM_NOTE_TURN } from '../ai/brickRules';
import type { BotManager } from './BotManager';
import { withoutForwardedMaterial } from '../matrix/Forwarded';
import { isArabic, type ComputerYes } from '../mcp/SpokenAsk';

/** Label stored with direct messages in memory and analytics, where bubble messages store their space name. */

export const DM_SPACE_NAME = 'matrix-dm';

/** What the chat's memory keeps in place of a question about forgetting something: it never names the thing. */
const ASKED_TO_FORGET_LINE = 'I asked whether to forget it.';
const DEFAULT_INSTRUCTIONS = 'You are a helpful bot.';

/** How a Brick talks until its owner writes its own instructions (#1995). */
const BRICK_PERSONALITY =
    "You are this person's own helper in Universe. Be warm, plain and brief, like a capable friend who gets things done. " +
    'Use everyday words. Give the answer first, then the next step if there is one.';

/**
 * What stays true of every Brick, whatever its owner writes (#1995). It comes with the bot's own instructions, which the
 * rules after them yield to. Where it lives is said again in those rules (ai/systemPrompt.ts, the ones for a bot with no room).
 */
function brickFacts(name: string): string {
    return [
        'About you (this stays true whatever else is written here):',
        `- Your name is ${name}. You are a Brick. People also say "bot": to you the two words mean the same thing, you answer to both and you never correct anyone for using either.`,
        `- Only ${name} is you. Other Bricks and people have names of their own: when a file, a document or a thread names someone else, that is them, never you. Title and sign your own documents and files as ${name}, never as another Brick. What you write for them to send in their own name (a message, an email, a letter) is theirs, so it carries their name, not yours.`,
        '- You belong to the person you are talking with, and you live in their chats. Where you are right now is said in your rules below.',
        '- Speak of yourself as "I". You are neither a "he" nor a "she".',
        '- Only offer what you can do in this chat today, with what you have. When they ask what you can do, give three or four short, concrete ideas you can really carry out right now. When they ask for something you cannot do yet, say so in one plain sentence and offer the closest thing you can do today.',
    ].join('\n');
}

/** The instructions a bot answers by: its own, or the built-in ones for its kind. */
export function instructionsFor(config: Pick<BotConfiguration, 'chatInstructions' | 'brick' | 'name'>): string {
    if (!config.brick) return config.chatInstructions || DEFAULT_INSTRUCTIONS;
    return `${config.chatInstructions || BRICK_PERSONALITY}\n\n${brickFacts(config.name || 'Brick')}`;
}

/** The marker a message carries when the person tapped a starter under a Brick's hello (#1995), and the one starter there is. */
export const STARTER_IDEAS = 'ideas';
/**
 * A Brick's answer to "See what I can do" (#1995): fixed words, so it asks no model and counts toward nothing. The game
 * shows them in the person's language with the ideas to tap; these are for the bot's memory and for other chat apps.
 */
export const BRICK_IDEAS_TEXT = 'A few things I could take off your plate. Pick one, or just ask in your own words.';

/** The Brick a suggestion card described (#1996), as the game sends it back when the person taps "Make it". */
export interface OfferedBrick {
    topic: string;
    name: string;
    line: string;
    instructions: string;
}

/** A Brick's words once it made the Brick it suggested (#1996): fixed, so no model is asked. For memory and other chat apps; the game shows its own. */
/** With the Brick's id, "Open its chat" is the link the game opens that chat from; without, the same words plain. */
/** `made` false: they already had a Brick of that name, so nothing new was made and the words do not say "Done". */
export const brickMadeText = (name: string, id?: string, made = true): string => {
    const open = id ? `[Open its chat](${BRICK_CHAT_LINK}${id})` : 'Open its chat';
    return made
        ? `Done. ${name} is ready and knows its job. ${open}, or find it in Chats any time.`
        : `You already have ${name}, so I didn't make another. ${open}, or find it in Chats any time.`;
};
export const ANSWERS_SAVED_TEXT = 'Done. I saved that.';
export const REPORT_UNCONFIRMED_TEXT = "I couldn't confirm the report went through.";
export const ANSWERS_SAVED_UNFINISHED_TEXT = "I saved that, but I couldn't finish my answer. Ask me again if you need more.";
export const BRICK_NOT_MADE_TEXT = "I couldn't make it just now. Ask me again in a moment.";
/** A direct message after this long counts as a new conversation, like walking up to the bot again. */
/** How much of a line the system wrote in the person's turn (an approved action's answer) the history keeps. */
const NOTE_HISTORY_MAX = 1500;
const NEW_CONVERSATION_AFTER_MS = 30 * 60 * 1000;
const CONFIG_CACHE_MS = 60 * 1000;
/** The longest a post waits for the first read of its Brick's memories (forgetMark). */
const READ_BEFORE_POST_MS = 5 * 1000;
/** Orbit gets this long to send a bot's settings before the lookup counts as failed (the person hears "couldn't answer"). */
const CONFIG_TIMEOUT_MS = 10 * 1000;
const MAX_TRACKED_PEOPLE = 10000;
/** A room card for a reply that only names the room in passing comes at most this often in one chat. */
const PASSING_ROOM_CARD_EVERY_MS = 24 * 60 * 60 * 1000;
const ROOM_CARD_MARKS = /\s*\[ROOM_CARD\]\s*/gi;

/** The reply without the bot's room card mark. */
function withoutRoomCardMark(text: string): string {
    return text.replace(ROOM_CARD_MARKS, ' ').trim();
}
const MAX_CACHED_CONFIGS = 1000;

export interface DmPerson {
    /** Matrix ID of the sender, e.g. @alice:matrix.bawes.net */
    matrixUserId: string;
    /** WorkAdventure uuid from Orbit, so the bot remembers them from the map too */
    uuid: string;
    name: string | null;
    isGuest: boolean;
}

export interface DmAttachment {
    url: string;
    mimeType: string;
    mediaType?: 'image' | 'file' | 'audio' | 'video';
    /** The name it was sent with, its size, and how long it plays: kept with it on the bot's list of files (#1508). */
    name?: string;
    sizeBytes?: number | null;
    lengthSeconds?: number | null;
}

export interface DmReplyHooks {
    /** This message was made from words the person said in a call: the stretch of speech it came from. */
    spoken?: { turnId: string; words: string };
    /** The device the words were said on (its link): a yes to what the Brick asks aloud counts only there. Unset: the game. */
    via?: string;
    /** The message was said into their linked device (device/DeviceTurns): what the server heard of it, and whether the turn is still on. */
    device?: {
        heard: { startedAt?: number; speech?: string; tapJobs?: true };
        live?: () => Promise<boolean>;
        /** Told which card a yes would approve, before the yes is taken: what comes of it is waited for from then. */
        expect?: (card: string) => void;
    };
    /** Asked right before a tool of this reply runs: false once the person stopped it before anything was done. */
    stillOn?: () => Promise<boolean>;
    /** The message carries the mark of words said in a call, whether or not that call still hears it: what it says agrees to nothing (game #2004). */
    outLoud?: boolean;
    /** A later message of the person's is being answered together with this one. */
    onMoreWords?: () => void;
    /** Says an answer in the call: for a spoken line answered together with an earlier typed one, whose own reply knows of no call. */
    sayAnswer?: (answer: DmReply) => Promise<void>;
    /** The answer will be said in a live call, by `sayAnswer` or by the one of a line that waits with it. Set here, not by callers. */
    inCall?: boolean;
    /** A change to how much it says was just saved: its card is written down as owed, and the id it is sent under is given back. */
    answersSaved?: (note: AnswersNote) => Promise<string | undefined>;
    /** Text the bot says before it runs a tool ("Let me look that up"), sent as its own message like a bubble. */
    /** `fromReview` is true when the reply so far was made from a file review's notes (the person's own file material): the chat sends it only while the room is still theirs alone. */
    onInterimMessage?: (text: string, fromReview?: boolean) => Promise<void>;
    /**
     * The reply's steps line changed (#1545): the bot started tools, they finished, or the reply ended. The first call
     * sends the line, later ones update that same message. `text` is the line for chat apps that can't draw it.
     */
    onSteps?: (field: StepsField, text: string, fromReview?: boolean) => Promise<void>;
    /** The Matrix room the message came in. Live artifacts made in this chat belong to it. */
    roomId?: string;
    /** The Matrix event of the message (its id): the key of a computer start made for it is made from it, so the same event delivered again makes no second job. */
    eventId?: string;
    /** When the person wrote it (the event's own `origin_server_ts`): the moment of their consent, which the key of a computer start made for it carries. */
    eventTs?: number;
    /** The artifacts the person pointed at by replying to a card (game #1781): the bot may open those even when another bot made them. */
    pointedArtifactIds?: string[];
    /** A line from the system about something the person did (a card they tapped), not words they typed: nothing is learned about them from it. */
    note?: boolean;
    /**
     * For a `note`: whether the request it carries on was said out loud in a call (game #2004), kept with whatever raised the line (the Connect offer, the approval
     * card). Absent when nothing knows (a restart, an older card): that counts as spoken.
     */
    noteSpoken?: boolean;
    /** When that was asked. A line carries a typed request only with this, and only while nothing was said out loud in the chat since. */
    noteAskedAt?: number;
    /** Set by this service: several messages that waited are answered as one, so none of them alone can be a request to another Brick (game #2277). */
    joined?: boolean;
    /** The line is about the person's own file (a file card's result names it): the reply, and the history that keeps it, are held to the same room check as one made from a file review's notes. */
    namesFile?: boolean;
    /** The App the person just connected from a Brick's card (game #2001): the reply's steps line starts with "Connected {name}". */
    connectedApp?: { app: string; name: string };
    /** The person tapped this starter under a Brick's hello (#1995): the message is the starter's own words. */
    starter?: string;
    /** The person tapped "Make it" on a Brick's suggestion (#1996): the Brick the card described. Their message is the button's own words. */
    makeOffered?: OfferedBrick;
    /**
     * The person tapped "Start a new job" on a card for a job Orbit would not carry on (GPT's sixth answer, finding 6): the job's title. Their message is the title, and the start
     * is an ORDINARY new one (its own key, no continuation), so "try again" is not offered to the model in this turn.
     */
    newJobAsked?: { title: string };
    /** Their spoken yes answered a question about the computer (mcp/SpokenAsk.ts): this turn does it, as a typed yes or a tap would. */
    saidYes?: ComputerYes;
    /** A card goes out after this line's own answer (CallReplies), so the line is not answered together with others. */
    cardAfter?: boolean;
    /** What they said yes to out loud that is still being done. */
    runningOutLoud?: string[];
    /** They said yes to "shall I make it?" (mcp/MakeAsks): this turn makes that one thing. Their message is their first words. */
    make?: MakeGrant;
}

export interface DmReply {
    text: string;
    /** The turn was taken as said out loud (game #2004): kept with a Connect offer, so the line that carries on from it is taken the same way. */
    askedOutLoud?: boolean;
    /** With it: when the answer that offers the App was made. */
    askedAt?: number;
    /** How the bot feels as it says this (#1667), for the face on the call bar. */
    mood?: string;
    /** It was said in the person's live call: the chat shows the mic mark beside it. */
    spokenInCall?: boolean;
    /** They asked in a call to have it all read: the reply before this one is said in full (see BotSpeech). */
    readItAll?: boolean;
    /** The words only tell the person that a tap in Universe is needed. */
    needsTap?: boolean;
    /** Their spoken yes approved what was asked: nothing else was done with the line, and the result comes by itself. */
    spokenYes?: boolean;
    /** Said in a call and waiting for the person's OK: what for, in one line (see CALL_ASK_KEY) */
    callAsk?: string;
    /** Media the bot's tools produced, to send after the text. */
    media: PendingMedia[];
    /** The AI provider failed on this message, so there is no answer; the person can send it again. */
    failed?: boolean;
    /**
     * Why it failed on the person's own AI key, from a short fixed list, and whether to tell the owner (key-refused message). Only on a failed
     * or empty reply that ran on an own key; the chat shows the owner a card with it, anyone else the plain note.
     */
    keyFailure?: KeyFailure;
    /** Remembers the text as said. Call it once the text reached the person, so an answer that never arrived isn't. */
    keep?: (eventId?: string) => void;
    /** Called right before the “Start a new job?” card is sent: its key is kept from then, so a tap can't land ahead of it. */
    newJobSending?: () => void;
    /** Called once the “Start a new job?” card (`newJob.ask`) reached the chat: only then does a typed yes accept it. */
    newJobDelivered?: () => void;
    /** Kept in the history INSTEAD of the reply's own words when a held-back reply was replaced by a fixed line (`keep` is then not called). Confirms nothing the held-back reply named. */
    keepWarning?: (words: string, eventId?: string) => void;
    /** Puts a file in `media` on the person's list of files (#1508). Call it once it reached them. */
    mediaSent?: (item: PendingMedia) => void;
    /** The bot's room, when the text names it: the game shows a card under the message to go there. */
    roomLink?: DmRoomLink;
    /** Live artifacts the bot made or changed in this turn: a card for each, sent after the text. */
    artifacts?: ArtifactCard[];
    /** Reply cards (`show_cards`): the `universe.blocks` field the words carry, and the pictures to store in the chat first. */
    cards?: ReplyCardsToSend;
    /** The person reached a reply limit (#1159): no AI was called, and the game shows the fixed card instead. */
    replyLimit?: ReplyLimitReached;
    /** The request to another of their Bricks this reply made (game #2277): the message carries it, so the game draws the job card. */
    work?: string;
    /** This reply asked "shall I make it?" (mcp/MakeAsks): the id of what was asked. */
    makeAsk?: string;
    /** What this turn of a device made, as its board names it. */
    made?: Made;
    /** What waits for a tap in Universe, in a few words. */
    tapIn?: string;
    /** The text is a Brick's fixed "what I can do" (#1995): the game shows its ideas to tap with it. */
    ideas?: boolean;
    /** What this turn did about Bricks (#1996): Bricks it made go with the text, a suggestion goes out as a card after it. */
    bricks?: BrickNote[];
    /**
     * For a reply with notes to the Universe team: tells Orbit, once, that the message carrying their receipts (and Take it back) went out.
     * Call it only once Matrix took that message. A note never confirmed is withdrawn by Orbit after 15 minutes, so none stays that the
     * chat cannot see or take back. Never throws.
     */
    reportsDelivered?: () => Promise<void>;
    /**
     * Orbit refused to carry a job on and a new job is a sensible next step (GPT's sixth answer, finding 6): a card with one "Start a new job" button goes out after the text, for
     * the job of this title. Nothing was started; the tap is an ordinary new start.
     */
    newJob?: { title: string; running?: string; ask?: boolean; sayYes?: boolean };
    /**
     * For a reply with a suggestion: asks Orbit, right before its card is sent, whether it may be shown now. The topic
     * as Orbit keeps it, or null to leave the card out. Asks once however often it is called.
     */
    claimOffer?: () => Promise<string | null>;
    /** The same for an App offer's card (game #2001). */
    claimApp?: () => Promise<string | null>;
    /** The card claimed by `claimOffer` never reached the person: Orbit takes the claim back, so a card nobody saw does not close the topic. Never throws. */
    releaseOffer?: () => Promise<void>;
    /** The same for an App offer's card (one the person asked for by name was never claimed, so there is nothing to take back). */
    releaseApp?: () => Promise<void>;
    /** A tool's sign-in expired and this person manages the bot (#1819): the Reconnect card to send after the reply. */
    toolSignIn?: ToolSignInCard;
    /** The reply was made from a file review's notes: it must not go where anyone else has joined the chat. */
    usedReviewNotes?: boolean;
    /** Says how the Reconnect card's send went (see AIStreamChunk.toolSignInDelivery) */
    toolSignInDelivery?: ToolSignInDelivery;
    /** GitHub said no to the Brick: the owner's card to send after the reply (permission card, 7 Dec 2026). */
    githubAccess?: GitHubAccessCard;
    /**
     * This message waited behind an answer in progress and was answered together with the others that waited (#1159):
     * nothing is sent for it. True once that one answer was given, false when it failed or was a reply limit card.
     */
    answeredTogether?: boolean;
}

/** A reply's link to the bot's room (sent as its `universe.room_link` field). */
export interface DmRoomLink {
    url: string;
    room: string;
    world: string;
    universe: string;
}

/** How a resting bot words "not now", so it still sounds like itself. */
const RESTING_PROMPT =
    "Right now you are switched off for a while and can't chat. Answer the person's message with one short sentence, " +
    "in character and in the same language they wrote in, saying you can't talk right now and they can come back later. " +
    "Don't answer their question, and don't mention AI, settings or anyone who runs you.";

/** What was asked before this process began counts as spoken: what was said in between is not known. */
const STARTED_AT = Date.now();

/** Whether this turn counts as said out loud (see `markSpoken`). */
function spokenTurnOf(hooks: DmReplyHooks, typedStillStands: (askedAt: number) => boolean): boolean {
    if (!hooks.note) return hooks.outLoud === true;
    // The model carries on with what was asked last, which may be something said after the card went up
    return hooks.noteSpoken !== false || hooks.noteAskedAt === undefined || !typedStillStands(hooks.noteAskedAt);
}

/** Chats whose last files are remembered for telling a message tried again from a new one. */
const MAX_LAST_FILES = 500;

/**
 * The owner's own words in the one message being answered and the text of the files sent with it (game #2277). Nothing for a
 * guest, for a line the system wrote or a card that was tapped, or for several messages answered as one. Words somebody else
 * wrote (a forwarded message) are never part of the request.
 */
function workRequestOf(
    text: string,
    attachments: DmAttachment[],
    read: Map<string, ParsedFile | null>,
    person: DmPerson,
    hooks: DmReplyHooks
): { instruction: string; files: { id: string; name: string; text: string }[] } | undefined {
    if (person.isGuest || !hooks.roomId || !hooks.eventId) return undefined;
    if (hooks.note || hooks.joined || hooks.namesFile || hooks.starter || hooks.makeOffered || hooks.connectedApp || hooks.newJobAsked) return undefined;
    // A voice note's words are the owner's own: the mark in front of them is ours
    const instruction = withoutForwardedMaterial(text).replace(/^\[Voice note\] /, '').trim();
    if (!instruction) return undefined;
    const files = attachments.flatMap((file, index) => {
        const parsed = read.get(file.url);
        if (!parsed?.text || (parsed.type !== 'text' && parsed.type !== 'document')) return [];
        const note = parsed.truncated ? '\n[Only the start of this file is here.]' : '';
        return [{ id: `file-${index + 1}`, name: file.name || `file-${index + 1}`, text: `${parsed.text}${note}` }];
    });
    return { instruction, files };
}

export class DmReplyService extends BaseBehavior {
    private queues = new Map<string, Promise<unknown>>();
    /** Per chat, the words that wait behind the answer in progress, to be answered together once it is done. */
    private waiting = new Map<string, { texts: string[]; pointed: string[]; note: boolean; starter: boolean; outLoud: boolean; noteSpoken: boolean; noteAskedAt?: number; via?: string; saysItself: boolean; say?: (answer: DmReply) => Promise<void>; answer: Promise<DmReply | null>; moreWords?: () => void }>();
    /**
     * What a model reads of the files a guest sent the Brick for guests (plan v3 section 5): the same reading every bot does (the
     * text of each file, then the pictures for a model that sees them), from bytes the caller already read and checked. Nothing
     * else is fetched while it reads, so a document that names other addresses never reaches the network.
     */
    async readCheckedFiles(text: string, files: { url: string; type: string; bytes: ArrayBuffer }[], readChars: number): Promise<{ text: string; images: string[] }> {
        const [primary, ...gallery] = files;
        if (!primary) return { text, images: [] };
        const { FileParser } = await import('../services/FileParser');
        const loaded = new Map(files.map((file) => [file.url, { bytes: file.bytes, type: file.type }]));
        const mediaOf = (type: string) => (type.startsWith('image/') ? 'image' : type.startsWith('audio/') ? 'audio' : type.startsWith('video/') ? 'video' : 'file');
        return FileParser.withLoadedFiles(loaded, async () => {
            const galleryUrls = gallery.map((file) => file.url);
            const read = await this.formatParsedAttachment(text, primary.url, primary.type, mediaOf(primary.type), galleryUrls, undefined, undefined, readChars);
            const pictures = await this.collectImageUrls(primary.url, mediaOf(primary.type), primary.type, galleryUrls);
            // The model gets each picture from its checked bytes, never its stored link: a signed link runs out long before its receipt
            const { sniffedType } = await import('../ai/providers/inlineImages');
            const images = pictures.map((url) => {
                const file = loaded.get(url);
                if (!file) return url;
                const bytes = Buffer.from(file.bytes);
                const type = file.type.startsWith('image/') ? file.type : (sniffedType(bytes) ?? 'image/png');
                return `data:${type};base64,${bytes.toString('base64')}`;
            });
            return { text: read, images };
        });
    }

    /** Bricks whose settings must be read again before their next answer (#1996): one that was just deleted stops at once. */
    forgetConfig(botId: string): void {
        this.configCache.delete(botId);
        this.missingCache.delete(botId);
        this.fenceOff(botId);
    }

    /**
     * Settings read before a change must not be kept after it: each bot has a generation, raised when its settings are forgotten while
     * a read of them is out, and a read that finishes under another generation than it began in is used once and never cached.
     */
    private configFence?: Map<string, { generation: number; reading: number }>;

    private fenceOf(botId: string): { generation: number; reading: number } {
        this.configFence ??= new Map();
        let fence = this.configFence.get(botId);
        if (!fence) this.configFence.set(botId, (fence = { generation: 0, reading: 0 }));
        return fence;
    }

    /** A read of this bot's settings that is out now is of the old ones. Nothing is kept for a bot nobody is reading for. */
    private fenceOff(botId: string): void {
        const fence = this.configFence?.get(botId);
        if (fence && fence.reading > 0) fence.generation++;
    }

    /**
     * This Brick's settings were just saved from its chat (how much it says): read again before its next answer, here and,
     * told with its owner as a change on its page is, on every other bot server.
     */
    async brickSaved(botId: string, tellEverywhere?: (botId: string, ownerId: string) => unknown): Promise<void> {
        // Kept apart from the settings: a save drops those, and its Undo may follow with no read in between
        const held = this.botManager?.getBot(botId)?.getFullConfig();
        const ownerId = this.configCache.get(botId)?.config.brick?.ownerId ?? this.brickOwners?.get(botId) ?? held?.brick?.ownerId;
        this.forgetConfig(botId);
        if (ownerId) tellEverywhere?.(botId, ownerId);
        // A spawned Brick answers from the settings it runs on, which the forgetting above does not reach
        if (!held) return;
        this.markAnswersStale(botId);
        const read = await this.rereadAnswers(botId);
        // A spawned Brick's owner may be known only once it is read: the other servers are told then
        if (!ownerId && read?.brick?.ownerId) tellEverywhere?.(botId, read.brick.ownerId);
    }

    /** A spawned Brick's answer settings changed: what it runs on is behind until a read that started after this one succeeds. */
    private markAnswersStale(botId: string): void {
        (this.answerSaves ??= new Map()).set(botId, (this.answerSaves.get(botId) ?? 0) + 1);
        (this.staleAnswers ??= new Set()).add(botId);
    }

    /** Reads how much a spawned Brick says into what it runs on. A read overtaken by a later save is not applied; a failed one is tried again before its next answer. */
    private async rereadAnswers(botId: string): Promise<BotConfiguration | null> {
        const save = this.answerSaves?.get(botId);
        const read = await this.botManager.getAdminApiService().getBotConfiguration(botId, CONFIG_TIMEOUT_MS, { bricks: true }).catch(() => null);
        const held = this.botManager.getBot(botId)?.getFullConfig();
        if (read && held && this.answerSaves?.get(botId) === save) {
            held.behaviorConfig = { ...held.behaviorConfig, answerLength: read.behaviorConfig?.answerLength, answerTopics: read.behaviorConfig?.answerTopics };
            this.staleAnswers?.delete(botId);
        }
        return read;
    }

    /**
     * The same, when the owner says their Brick changed: only a Brick this server holds as theirs is read again, so
     * nobody else can make it ask Orbit for bots. One it does not hold is read fresh anyway when it is next needed.
     */
    forgetBrickOf(botId: string, ownerId: string): boolean {
        const held = this.botManager?.getBot(botId)?.getFullConfig();
        if (held) {
            // An owner this server has been told of must match. Where it has not, the change costs one read of the Brick's own settings
            const owner = held.brick?.ownerId ?? this.brickOwners?.get(botId);
            if (owner && owner !== ownerId) return false;
            this.markAnswersStale(botId);
            return true;
        }
        const cached = this.configCache.get(botId);
        if (!cached) {
            // Nothing held: a read that is out now may still bring back the settings from before this change, and is not kept (this
            // makes Orbit be asked nothing, it only keeps one answer from being cached)
            this.fenceOff(botId);
            return false;
        }
        if (cached.config.brick?.ownerId !== ownerId) return false;
        this.configCache.delete(botId);
        this.fenceOff(botId);
        return true;
    }

    private playerIds = new Map<string, number>();
    private nextPlayerId = -1;
    private loadedBots = new Set<string>();
    private configCache = new Map<string, { config: BotConfiguration; at: number }>();
    private brickOwners?: Map<string, string>;
    /** Spawned Bricks whose answer settings were saved and not yet read back, and how many such saves each has had. */
    private staleAnswers?: Set<string>;
    private answerSaves?: Map<string, number>;
    // Kept apart, so lookups of ids that are not bots cannot push real bots out of the cache above
    private missingCache = new Map<string, number>();
    /** When each chat (bot and person) last got a room card. */
    private roomCards = new Map<string, number>();
    /** Per chat, the files in the person's last message by name and size: a message tried again sends the same ones. */
    private lastFiles?: Map<string, string>;

    constructor(private botManager: BotManager) {
        super({ type: 'dm' });
        this.setServices(
            botManager.getAIService(),
            botManager.getAdminApiService(),
            botManager.getConversationStorage(),
            botManager.getResponseProcessor(),
            botManager.getMetricsCollector()
        );
        this.setConversationMemory(botManager.getConversationMemory());
    }

    // A DM has no map to move on and streams nothing, so the per-frame and bubble-streaming hooks do nothing.
    update(): void {}
    protected async generateAIResponseStream(): Promise<void> {}

    /**
     * Reply to one direct message. Messages from the same person to the same bot are answered in order.
     * Returns null when the bot has no AI provider (it stays silent, as it does in a bubble).
     */
    reply(botId: string, person: DmPerson, text: string, attachments: DmAttachment[] = [], hooks: DmReplyHooks = {}): Promise<DmReply | null> {
        const key = `${botId}|${person.matrixUserId}`;
        // One reply at a time (#1159): messages that come in while the bot is answering wait, and the ones that are
        // only words get one answer together. A message with a file is answered on its own, as before.
        const waiting = this.waiting.get(key);
        // A note the system wrote is never answered together with what a person typed: the two are kept and learned from differently.
        // Nor is a starter they tapped (#1995): its answer is fixed words, which would leave what they typed unanswered
        // Nor an App they just connected: each one gets its own steps line ("Connected Notion"), which one batch cannot show twice
        // Nor a "Start a new job" they tapped: its title, its event and its fresh start belong to that one reply, and words typed beside it are answered on their own
        // Nor two system lines of which only one carries on something typed: one mark would cover both
        // Nor lines from different places: a yes counts only where its question was asked, and the batch has one place
        if (waiting && attachments.length === 0 && waiting.via === hooks.via && !hooks.device && waiting.note === !!hooks.note && this.countAlike(botId, person, waiting, hooks) && !hooks.namesFile && !waiting.starter && !hooks.starter && !hooks.makeOffered && !hooks.connectedApp && !hooks.newJobAsked && !hooks.saidYes && !hooks.cardAfter && !hooks.make) {
            waiting.texts.push(text);
            // One answer covers them all: a spoken line among them makes the whole of it one that agrees to nothing
            if (hooks.outLoud) waiting.outLoud = true;
            // ... and so does a system line carrying on something said
            if (waiting.note && hooks.noteSpoken !== false) waiting.noteSpoken = true;
            // ... and one answer for several typed ones is only as fresh as the oldest
            if (waiting.note) waiting.noteAskedAt = hooks.noteAskedAt === undefined || waiting.noteAskedAt === undefined ? undefined : Math.min(waiting.noteAskedAt, hooks.noteAskedAt);
            // A line said in a call that waits behind typed ones is still answered out loud
            if (!waiting.saysItself && hooks.sayAnswer) waiting.say = hooks.sayAnswer;
            waiting.moreWords?.();
            // A card replied to in a message that waits is pointed at by the one answer that covers it (game #1781)
            waiting.pointed.push(...(hooks.pointedArtifactIds ?? []));
            return waiting.answer.then((reply) => ({
                text: '',
                media: [],
                answeredTogether: !!reply && !reply.failed && !reply.replyLimit,
            }));
        }
        const previous = this.queues.get(key);
        const batch = { texts: [text], pointed: [...(hooks.pointedArtifactIds ?? [])], note: !!hooks.note, starter: !!hooks.starter || !!hooks.makeOffered || !!hooks.connectedApp || !!hooks.newJobAsked || !!hooks.saidYes || !!hooks.cardAfter, outLoud: !!hooks.outLoud, noteSpoken: !!hooks.note && hooks.noteSpoken !== false, noteAskedAt: hooks.noteAskedAt, via: hooks.via, saysItself: !!hooks.sayAnswer, moreWords: hooks.onMoreWords } as {
            texts: string[];
            moreWords?: () => void;
            pointed: string[];
            note: boolean;
            starter: boolean;
            outLoud: boolean;
            noteSpoken: boolean;
            noteAskedAt?: number;
            via?: string;
            saysItself: boolean;
            say?: (answer: DmReply) => Promise<void>;
            answer: Promise<DmReply | null>;
        };
        const next = (previous ?? Promise.resolve())
            .catch(() => undefined)
            .then(() => {
                if (this.waiting.get(key) === batch) this.waiting.delete(key);
                const pointedArtifactIds = [...new Set(batch.pointed)];
                const merged = { ...hooks, ...(batch.saysItself || batch.say ? { inCall: true } : {}), ...(batch.outLoud ? { outLoud: true } : {}), ...(batch.noteSpoken ? { noteSpoken: true } : {}), noteAskedAt: batch.noteAskedAt, ...(batch.texts.length > 1 ? { joined: true } : {}) };
                return this.replyNow(botId, person, batch.texts.join('\n'), attachments, pointedArtifactIds.length ? { ...merged, pointedArtifactIds } : merged);
            })
            .then(async (reply) => {
                // Before the answer goes to the chat, which marks it as said
                if (reply && batch.say) await batch.say(reply).catch(() => undefined);
                return reply;
            });
        batch.answer = next.catch(() => null);
        // Words that come after a file wait behind the file, never in a batch from before it. A line said into a device is
        // never answered with another: each turn of it is stopped, counted and said back on its own
        if (attachments.length > 0 || hooks.device || hooks.make) this.waiting.delete(key);
        else if (previous) this.waiting.set(key, batch);
        this.queues.set(key, next);
        void next.finally(() => {
            if (this.queues.get(key) === next) this.queues.delete(key);
        }).catch(() => undefined);
        return next;
    }

    /** The languages a person writes to this bot in, from what it remembers of their chat: what their voice notes are expected in. */
    async typedLanguagesFor(botId: string, person: { matrixUserId: string; uuid: string; isGuest: boolean }): Promise<string[]> {
        const memory = this.conversationMemory;
        if (!memory) return [];
        await this.ensureMemoriesLoaded(botId);
        const playerId = this.playerIdFor(person.matrixUserId);
        const withUuid = memory as unknown as { setUserUuid?: (b: string, p: number, u: string, l: boolean) => void };
        withUuid.setUserUuid?.(botId, playerId, person.uuid, !person.isGuest);
        return typedLanguages(memory.getMemory(botId, playerId)?.conversationHistory ?? []);
    }

    /** A stable negative player id per Matrix user. Map players have positive ids and tests use 999999. */
    playerIdFor(matrixUserId: string): number {
        let id = this.playerIds.get(matrixUserId);
        if (id === undefined) id = this.nextPlayerId--;
        // Keep the map ordered by last use and drop the least recent once it is full. Someone dropped gets a new id
        // next time, like a player rejoining a map; their memory follows their uuid, so nothing is lost.
        this.playerIds.delete(matrixUserId);
        this.playerIds.set(matrixUserId, id);
        if (this.playerIds.size > MAX_TRACKED_PEOPLE) this.playerIds.delete(this.playerIds.keys().next().value!);
        return id;
    }

    /** Who is in the bot's room right now, as its bubble on the map sees them; null while it isn't on the map. */
    private peopleInRoom(botId: string): string[] | null {
        const bot = this.botManager.getBot(botId);
        if (!bot?.isConnected()) return null;
        return bot
            .getAllPeople()
            .filter((person) => !BotClient.isBot(person.userId))
            .map((person) => person.name || `User ${person.userId}`);
    }

    /** The person is in the bot's room right now, as its bubble on the map sees them: no card to come over. */
    private isInBotRoom(botId: string, uuid: string): boolean {
        const bot = this.botManager.getBot(botId);
        if (!uuid || !bot?.isConnected()) return false;
        return bot.getAllPeople().some((person) => person.uuid === uuid);
    }

    /**
     * The bot's configuration: the live one when it is spawned, else Orbit's (cached briefly). `fresh` skips the cache,
     * for checking whether a resting bot is back.
     */
    async getBotConfig(botId: string, fresh = false): Promise<BotConfiguration | null> {
        const live = this.botManager.getBot(botId)?.getFullConfig();
        if (live) {
            if (this.staleAnswers?.has(botId)) await this.rereadAnswers(botId);
            return live;
        }
        if (!fresh) {
            const cached = this.configCache.get(botId);
            if (cached && Date.now() - cached.at < CONFIG_CACHE_MS) return cached.config;
            const missingAt = this.missingCache.get(botId);
            if (missingAt !== undefined && Date.now() - missingAt < CONFIG_CACHE_MS) return null;
        }
        const admin = this.botManager.getAdminApiService();
        // Without the admin API settings the answer would read as "no such bot", which counts toward closing chats
        if (!admin.isConfigured()) throw new Error('The admin API is not configured, so bot settings cannot be loaded');
        // Bounded, as every caller waits on it: a chat's next events, and the game's bot states
        // Direct messages are where a Brick lives (#1995), so this is the one place that asks Orbit for one
        const fence = this.fenceOf(botId);
        const generation = fence.generation;
        fence.reading++;
        let config: BotConfiguration | null;
        let stale = false;
        try {
            config = await admin.getBotConfiguration(botId, CONFIG_TIMEOUT_MS, { bricks: true });
        } finally {
            fence.reading--;
            stale = fence.generation !== generation;
            if (fence.reading === 0 && this.configFence?.get(botId) === fence) this.configFence.delete(botId);
        }
        // Forgotten while it was being read: this answer may be from before the change, so it is used this once and not kept
        if (stale) return config;
        // What Orbit just said of the switch stands in for a later read that fails (the first reply of a chat reads it here before the tools start)
        if (config) this.rememberToolCallsSetting(botId, config.behaviorConfig?.showToolCalls !== false);
        this.configCache.delete(botId);
        this.missingCache.delete(botId);
        if (config?.brick?.ownerId) (this.brickOwners ??= new Map()).set(botId, config.brick.ownerId);
        if (config) {
            this.configCache.set(botId, { config, at: Date.now() });
            if (this.configCache.size > MAX_CACHED_CONFIGS) this.configCache.delete(this.configCache.keys().next().value!);
        } else {
            this.missingCache.set(botId, Date.now());
            if (this.missingCache.size > MAX_CACHED_CONFIGS) this.missingCache.delete(this.missingCache.keys().next().value!);
        }
        return config;
    }

    /**
     * One short in-character line from a resting bot, in the language of the person's message. Empty when the bot has
     * no AI provider or the provider fails; the plain note explains it either way. Not kept in memory.
     */
    async restingLine(config: BotConfiguration, text: string, asker?: string): Promise<string> {
        if (!config.aiProviderRef || !this.aiService || !text.trim()) return '';
        const instructions = `${instructionsFor(config)}\n\n${RESTING_PROMPT}`;
        try {
            // A Brick is known before it is asked about someone: the first direct message after a restart can be this line, and
            // a Brick not yet known would reach Orbit with no asker, bypassing who it is for
            this.aiService.noteBrick?.(config.botId, config.brick, config.name);
            // With the bot id, so a bot on Universe AI or on a lent key reaches its key the way its replies do
            const line = await this.aiService.quickGenerate(config.aiProviderRef, instructions, text.slice(0, 500), config.botId, undefined, asker);
            return parseEmotionsFromResponse(line).cleanedResponse.trim().slice(0, 300);
        } catch (error) {
            console.warn(`[DmReplyService] Resting line failed for bot ${config.botId}:`, (error as Error)?.message ?? error);
            return '';
        }
    }

    /**
     * The Forgets so far, for a post about to be sent (keepPosted). The first read of a Brick's memories takes in Forgets from
     * long before: it comes first, so that they are no news of one. Not waited for long: a post that goes out before that read is
     * done is not kept when the read names its person, as nothing says which of the two came first.
     */
    async forgetMark(botId: string): Promise<number> {
        let timer: NodeJS.Timeout | undefined;
        const longEnough = new Promise<void>((resolve) => (timer = setTimeout(resolve, READ_BEFORE_POST_MS)));
        await Promise.race([this.ensureMemoriesLoaded(botId), longEnough]);
        clearTimeout(timer);
        return this.conversationMemory?.forgetMark?.() ?? 0;
    }

    /**
     * What a Brick posted on its own in this person's direct chat (a reminder, a goal's news, a finished computer job), kept in
     * the conversation: without it their answer is read against whatever was talked about before. It takes its turn behind a
     * reply in progress, and what they write next waits behind it. Never throws. False: it could not be kept, so it may be
     * offered again. `posted`: the Forgets so far when it was sent (forgetMark): one of this person since takes it too.
     */
    keepPosted(botId: string, person: Pick<DmPerson, 'matrixUserId' | 'uuid' | 'isGuest'>, words: string, at: number, eventId: string, posted?: number): Promise<boolean> {
        const key = `${botId}|${person.matrixUserId}`;
        // Words that come from now on are never batched into an answer that was in line before this was posted
        this.waiting.delete(key);
        const previous = this.queues.get(key);
        const memory = this.conversationMemory;
        const read = this.loadedBots.has(botId) || this.botManager.getBot(botId);
        const mark = posted ?? (read ? (memory?.forgetMark?.() ?? 0) : this.forgetMark(botId));
        const next = (previous ?? Promise.resolve())
            .catch(() => undefined)
            .then(async () => {
                if (!memory) return true;
                const since = await mark;
                await this.ensureMemoriesLoaded(botId);
                // What is saved replaces what Orbit holds, so nothing is added to a conversation that could not be read
                if (!this.loadedBots.has(botId) && !this.botManager.getBot(botId)) return false;
                // Forgotten while this waited: the words are not put back
                if (memory.forgottenAfter?.(botId, person.uuid, since)) return true;
                const playerId = this.playerIdFor(person.matrixUserId);
                const withUuid = memory as unknown as { setUserUuid?: (b: string, p: number, u: string, l: boolean) => void };
                withUuid.setUserUuid?.(botId, playerId, person.uuid, !person.isGuest);
                memory.addOwnPost(botId, playerId, words, DM_SPACE_NAME, at, eventId);
                // A first line creates the memory after the uuid was set, so it is named again
                if (memory.getMemory(botId, playerId)?.userUuid !== person.uuid) {
                    withUuid.setUserUuid?.(botId, playerId, person.uuid, !person.isGuest);
                }
                return true;
            })
            .catch((error) => {
                console.warn(`[DmReplyService] Bot ${botId} could not keep what it posted:`, error instanceof Error ? error.message : error);
                return false;
            });
        this.queues.set(key, next);
        void next.finally(() => {
            if (this.queues.get(key) === next) this.queues.delete(key);
        });
        return next;
    }

    /** When they last talked; 0 when they never have, even if the bot has already posted something to them on its own. */
    private lastTalked(botId: string, playerId: number): number {
        const relationship = this.conversationMemory?.getMemory(botId, playerId)?.relationship;
        return relationship?.totalConversations ? relationship.lastMet : 0;
    }

    private async ensureMemoriesLoaded(botId: string): Promise<void> {
        if (this.loadedBots.has(botId) || this.botManager.getBot(botId)) return;
        const memory = this.conversationMemory as unknown as { loadMemories?: (botId: string) => Promise<void> };
        if (typeof memory?.loadMemories === 'function') {
            try {
                await memory.loadMemories(botId);
            } catch (error) {
                console.warn(`[DmReplyService] Could not load memories for bot ${botId}:`, error);
                return;
            }
        }
        this.loadedBots.add(botId);
    }

    /** When each chat last heard words said out loud. Kept here by person, not on the chat's memory or player number, which can be dropped and read back from before them. */
    private lastSpokenAt?: Map<string, number>;

    /** Whether this turn counts as said out loud: a typed message or a tap clears it; a system line takes the mark kept with what raised it, unknown counting as spoken. */
    private markSpoken(botId: string, playerId: number, person: DmPerson, hooks: DmReplyHooks): void {
        const held = this.conversationMemory?.getMemory(botId, playerId);
        const spoken = this.spokenTurn(botId, person, hooks);
        if (held) held.dmSpoken = spoken;
        if (held) held.dmInCall = hooks.inCall === true;
        // Words said in a call are a transcript: marked on the line just kept, so they never pass for what the person types
        if (!hooks.note && hooks.outLoud) this.conversationMemory?.markSpoken?.(botId, playerId);
        // Only words said now are stamped: a system line counted as spoken for want of a mark says nothing about what was said
        if (spoken && !hooks.note) (this.lastSpokenAt ??= new Map()).set(`${botId}|${person.matrixUserId}`, Date.now());
    }

    /** Whether a system line may be answered together with those waiting: both count as said, or both as typed. */
    private countAlike(botId: string, person: DmPerson, waiting: { noteSpoken: boolean; noteAskedAt?: number }, hooks: DmReplyHooks): boolean {
        if (!hooks.note) return true;
        return this.spokenTurn(botId, person, hooks) === this.spokenTurn(botId, person, { note: true, noteSpoken: waiting.noteSpoken, noteAskedAt: waiting.noteAskedAt });
    }

    private spokenTurn(botId: string, person: DmPerson, hooks: DmReplyHooks): boolean {
        return spokenTurnOf(hooks, (askedAt) => askedAt >= STARTED_AT && (this.lastSpokenAt?.get(`${botId}|${person.matrixUserId}`) ?? -1) < askedAt);
    }

    private async replyNow(botId: string, person: DmPerson, text: string, attachments: DmAttachment[], hooks: DmReplyHooks): Promise<DmReply | null> {
        const config = await this.getBotConfig(botId);
        if (!config?.aiProviderRef || !this.aiService || !this.conversationMemory) return null;
        // A Brick its owner deleted answers nobody while it waits for Undo (#1996)
        if (config.brick?.deleted) return null;
        // A person's own first Brick can make Bricks and suggest one (#1996)
        this.aiService.noteBrick?.(botId, config.brick, config.name);
        this.aiService.noteAnswerLength?.(botId, config.behaviorConfig);
        const spokenInstructions = hooks.device ? `${SPOKEN_TURN}${DEVICE_ASKS_BRICKS}${hooks.make ? '' : ASK_BEFORE_MAKING}` : '';
        const chatInstructions = `${instructionsFor(config)}${spokenInstructions}${hooks.make ? madeInstruction(hooks.make) : ''}`;
        const playerId = this.playerIdFor(person.matrixUserId);
        const memory = this.conversationMemory;

        await this.ensureMemoriesLoaded(botId);
        const withUuid = memory as unknown as { setUserUuid?: (b: string, p: number, u: string, l: boolean) => void };
        withUuid.setUserUuid?.(botId, playerId, person.uuid, !person.isGuest);
        // "See what I can do" under a Brick's hello (#1995): fixed words, so no model is asked and nothing is counted. Both
        // lines are remembered like any others, so the bot knows what it offered when the person picks one or asks on.
        if (config.brick && hooks.starter === STARTER_IDEAS && attachments.length === 0) {
            if (Date.now() - this.lastTalked(botId, playerId) > NEW_CONVERSATION_AFTER_MS) memory.startConversation(botId, playerId);
            // Their tap, not words they typed: nothing is learned about them from it
            memory.addMessage(botId, playerId, text, 'person', DM_SPACE_NAME, false);
            this.markSpoken(botId, playerId, person, hooks);
            if (memory.getMemory(botId, playerId)?.userUuid !== person.uuid) {
                withUuid.setUserUuid?.(botId, playerId, person.uuid, !person.isGuest);
            }
            let said = false;
            const keep = () => {
                if (said) return;
                said = true;
                memory.addMessage(botId, playerId, BRICK_IDEAS_TEXT, 'bot', DM_SPACE_NAME);
            };
            return { text: BRICK_IDEAS_TEXT, media: [], ideas: true, keep };
        }
        // "Make it" on the Brick's own suggestion (#1996): made right away by Orbit, with fixed words, so no model is asked
        // and nothing is counted. Only a person's first Brick suggests, and only to its owner (Orbit checks whose it is).
        if (config.brick?.isDefault && hooks.makeOffered && attachments.length === 0) {
            const offered = hooks.makeOffered;
            const admin = this.adminApiService;
            memory.addMessage(botId, playerId, text, 'person', DM_SPACE_NAME, false);
            this.markSpoken(botId, playerId, person, hooks);
            let said = false;
            const keepAs = (words: string) => () => {
                if (said) return;
                said = true;
                memory.addMessage(botId, playerId, words, 'bot', DM_SPACE_NAME);
            };
            if (!admin) return { text: BRICK_NOT_MADE_TEXT, media: [], keep: keepAs(BRICK_NOT_MADE_TEXT) };
            try {
                const { made, brick } = await admin.makeBrickFor(botId, person.uuid, {
                    name: offered.name,
                    ...(offered.line ? { description: offered.line } : {}),
                    ...(offered.instructions ? { chatInstructions: offered.instructions } : {}),
                });
                void admin.answerBrickOffer(botId, person.uuid, offered.topic, 'made');
                // Remembered in plain words: the link is for the game, not something to repeat later
                return { text: brickMadeText(brick.name, brick.id, made), media: [], keep: keepAs(brickMadeText(brick.name, undefined, made)), bricks: [{ kind: 'made', id: brick.id, name: brick.name, line: brick.description, look: brick.characterTextureId, made }] };
            } catch (error) {
                // Over "New Bricks per hour": the same kind line Orbit gave, with the time they can make another
                if (error instanceof BrickLimitReached) return { text: error.line, media: [], keep: keepAs(error.line) };
                console.warn(`[DmReplyService] Bot ${botId} could not make the Brick it suggested:`, error instanceof Error ? error.message : error);
                return { text: BRICK_NOT_MADE_TEXT, media: [], keep: keepAs(BRICK_NOT_MADE_TEXT) };
            }
        }
        // A direct message takes the media its tools made with its answer, so anything still here is from a turn that
        // failed, or was queued in a bubble: it is dropped, never sent with an answer it doesn't belong to. After the
        // uuid is set, because that restores the person's saved memory, queued media included.
        memory.getMemory(botId, playerId)?.pendingMedia?.splice(0);

        // Same attachment handling as a bubble: parsed text for the model, image URLs for vision.
        let augmented = text;
        // "Start a new job" tapped on the card for a job Orbit would not carry on (GPT's sixth answer, finding 6): the tap says only the button's words, so which job it is comes
        // from the card, in a line that is from the system and not theirs. It is an ORDINARY start: "try again" is not offered in this turn (`newJobAsked` in memory)
        if (hooks.newJobAsked) {
            const asked = hooks.newJobAsked.title.replace(/["“”]/g, "'");
            const how = hooks.saidYes ? 'said yes, out loud, to starting a new job:' : 'tapped “Start a new job” on the card for the job';
            augmented = `${text}\n[They ${how} "${asked}". Start it now: call use_computer with job "${asked}" and WITHOUT try_again, since it carries nothing on. This line is from the system, not words they typed.]`;
        } else if (hooks.saidYes) {
            const what = hooks.saidYes.kind === 'retry' ? 'Call use_computer with try_again now.' : 'Do what you asked about now.';
            augmented = `${text}\n[That is their yes, said out loud, to the question you just asked. ${what} This line is from the system, not words they typed.]`;
        }
        if (hooks.runningOutLoud?.length) {
            const running = hooks.runningOutLoud.map((title) => `"${title.replace(/["“”]/g, "'")}"`).join(', ');
            augmented = `${augmented}\n[You are still doing ${running}, which they said yes to. It has not been stopped or undone. If they want it stopped or undone, do it with your tools where one can; where none can, say plainly that it can't be taken back and offer the best fix. This line is from the system, not words they typed.]`;
        }
        let images: string[] = [];
        const read = new Map<string, ParsedFile | null>();
        const [primary, ...gallery] = attachments;
        if (primary) {
            const galleryUrls = gallery.map((a) => a.url);
            augmented = await this.formatParsedAttachment(text, primary.url, primary.mimeType, primary.mediaType, galleryUrls, botId, read);
            images = await this.collectImageUrls(primary.url, primary.mediaType, primary.mimeType, galleryUrls);
        }
        // The files go on the bot's list (#1508), and the history keeps a note for each in place of "[sent a file]"
        const uploads: ChatUpload[] = attachments.map((a) => ({
            url: a.url,
            name: a.name || a.url.split('?')[0].split('/').pop() || a.mediaType || 'file',
            mimeType: a.mimeType,
            mediaType: a.mediaType,
            sizeBytes: a.sizeBytes,
            lengthSeconds: a.lengthSeconds,
        }));
        const noted = uploads.length
            ? this.noteSentFiles({
                  botId,
                  playerId,
                  text,
                  uploads,
                  read,
                  // A direct message is always a signed-in person, in the Matrix room the message came from
                  call: hooks.roomId
                      ? { botId, person: { signedIn: true, identifier: person.uuid, name: person.name }, chat: { kind: 'dm', ref: hooks.roomId } }
                      : null,
                  personRef: person.uuid,
              })
            : null;
        // A line the system wrote (an approved action's answer can be tens of thousands of characters) is read whole in this reply, but the history
        // keeps only its start: it is read again in every later reply, and the bot's own answer already says what mattered
        const original = hooks.note ? cutWithNote(noted?.line ?? text, NOTE_HISTORY_MAX) : (noted?.line ?? text);

        if (Date.now() - this.lastTalked(botId, playerId) > NEW_CONVERSATION_AFTER_MS) {
            memory.startConversation(botId, playerId);
        }
        // A message tried again after a failed answer (or sent again by the person) is already the last thing they
        // said, with no reply after it: keep it once in the history.
        const lastSaid = memory.getMemory(botId, playerId)?.conversationHistory?.at(-1);
        // A note has its file's id once Orbit gave one, so the ids don't count; the files were kept the first time.
        // A note doesn't say a file's size, so another file with the same name is told apart by it.
        const chat = `${botId}:${playerId}`;
        const files = uploads.map((upload) => `${upload.name}:${upload.sizeBytes ?? ''}`).join('\n');
        const lastFiles = (this.lastFiles ??= new Map());
        const sameFiles = (lastFiles.get(chat) ?? files) === files;
        // Newest last; the oldest chat goes first, which only takes it back to comparing the text alone
        lastFiles.delete(chat);
        lastFiles.set(chat, files);
        if (lastFiles.size > MAX_LAST_FILES) lastFiles.delete(lastFiles.keys().next().value!);
        const alreadyKept =
            lastSaid?.sender === 'person' &&
            withoutNoteIds(lastSaid.message) === withoutNoteIds(original) &&
            lastSaid.spaceName === DM_SPACE_NAME &&
            sameFiles;
        if (!alreadyKept) {
            // A forwarded message's words are somebody else's: they stay in the history (the Brick reads them as material) but nothing is learned about the person from them, only from what they wrote themselves
            const own = withoutForwardedMaterial(text);
            memory.addMessage(botId, playerId, original, 'person', DM_SPACE_NAME, !hooks.note && own === text, undefined, hooks.namesFile === true);
            if (!hooks.note && own !== '') memory.extractPersonalInfo(botId, playerId, own, DM_SPACE_NAME);
            noted?.keep();
        }
        // A first message creates the memory after the uuid was set, so it starts as "temp-<id>": name it now, before
        // tools see it.
        if (memory.getMemory(botId, playerId)?.userUuid !== person.uuid) {
            withUuid.setUserUuid?.(botId, playerId, person.uuid, !person.isGuest);
        }

        // Artifacts made this turn go back as cards in this room; cards left from a turn that failed are dropped
        const turnMemory = memory.getMemory(botId, playerId);
        if (turnMemory) {
            turnMemory.dmRoomId = hooks.roomId;
            turnMemory.dmEventId = hooks.eventId;
            turnMemory.dmEventTs = hooks.eventTs;
            this.markSpoken(botId, playerId, person, hooks);
            turnMemory.dmInCall = hooks.inCall === true;
            turnMemory.dmVia = hooks.via;
            turnMemory.dmMake = hooks.make;
            turnMemory.dmWords = hooks.device ? text : undefined;
            turnMemory.dmProviderRef = config.aiProviderRef;
            delete turnMemory.makeAsked;
            delete turnMemory.makeLimit;
            delete turnMemory.madeKind;
            delete turnMemory.madeId;
            delete turnMemory.makingDone;
            delete turnMemory.makingUnsure;
            delete turnMemory.tapWaits;
            delete turnMemory.makeable;
            turnMemory.dmTapJobs = hooks.device?.heard.tapJobs;
            turnMemory.dmStillOn = hooks.stillOn;
            delete turnMemory.askedAloud;
            delete turnMemory.askedAloudInstead;
            delete turnMemory.askedPrivate;
            if (hooks.saidYes) turnMemory.dmSaidYes = hooks.saidYes;
            else delete turnMemory.dmSaidYes;
            // What a request to another Brick may be made from: this message alone. Whatever the last reply made is not this one's
            turnMemory.workRequest = workRequestOf(text, attachments, read, person, hooks);
            delete turnMemory.workTurn;
            delete turnMemory.pendingWork;
            // Only this turn's reply: a card pointed at earlier is not pointed at again by the next message
            turnMemory.pointedArtifacts = hooks.pointedArtifactIds ?? [];
            turnMemory.pendingArtifacts = [];
            turnMemory.pendingBricks = [];
            turnMemory.answersSaved = hooks.answersSaved;
            // An offer of a failed turn (a stream that set it and threw) is not shown under a later reply
            delete turnMemory.pendingNewJob;
            // Cards of a turn that failed are never sent with a later reply
            delete turnMemory.pendingCards;
            // What the web lookups of an earlier turn showed is not this turn's
            delete turnMemory.linksSeen;
            delete turnMemory.newJobAskedLine;
            // They tapped "Start a new job" (finding 6): this turn starts that job afresh, so carrying one on is not offered in
            // it. Written here, after the memory exists and the person's saved memory is in place, and only for this turn.
            if (hooks.newJobAsked) turnMemory.newJobAsked = { title: hooks.newJobAsked.title };
            else delete turnMemory.newJobAsked;
        }

        const context = memory.getConversationContext(botId, playerId);
        const peopleInRoom = this.peopleInRoom(botId);
        const startTime = Date.now();
        let fullMessage = '';
        let tokensUsed = 0;
        let latency = 0;
        let promptTokens = 0;
        let completionTokens = 0;
        let providerFailed = false;
        let toolSignIn: ToolSignInCard | undefined;
        // A review's notes may be in the words the history holds (an earlier answer made from them): a reply that reads them back is held to the same check as one that read them from Orbit
        let usedReviewNotes = hooks.namesFile === true || memory.holdsReviewWords?.(botId, playerId) === true;
        let toolSignInDelivery: ToolSignInDelivery | undefined;
        let githubAccess: GitHubAccessCard | undefined;
        // The bot's own "Show tool calls" switch (#742) decides whether this reply shows its steps line (#1545)
        let steps: ReplySteps | undefined;
        let showSteps: boolean | undefined;
        // What this turn did, said before a question asked out loud takes the reply's place
        const doneInTurn = new DoneInTurn();
        const showStepsNow = async () => {
            // `usedReviewNotes` rides with the line: a step names what the Brick made or sent (a file made from a review's notes carries its name), so the chat holds it to the same room check
            if (steps && hooks.onSteps) await hooks.onSteps(steps.field(), steps.text(), usedReviewNotes);
        };
        // The App the person just connected is the first thing the line says, shown whatever the bot's tool-calls switch says
        // (it is what they did, not a call the bot made), as in the mock: "Connected Google Calendar · Used Find Events"
        if (hooks.connectedApp && hooks.onSteps) {
            const id = `app-connected-${hooks.connectedApp.app}`;
            steps = new ReplySteps();
            steps.start([{ id, doing: `Connecting ${hooks.connectedApp.name}`, done: `Connected ${hooks.connectedApp.name}`, group: id }]);
            steps.finish([{ id, ok: true }]);
            await showStepsNow();
        }
        // The system-note marker goes to every model call of this turn, a retry for repetition included
        const turnInstructions = hooks.note ? `${chatInstructions}${SYSTEM_NOTE_TURN}` : chatInstructions;
        const stopSteps = async () => {
            if (!steps) return;
            steps.stop();
            await showStepsNow();
        };

        try {
            for await (const chunk of this.aiService.generateBotResponseStream(
                botId,
                playerId,
                augmented,
                // A line the system wrote about a card the person tapped says so in these instructions, which the person cannot type into (their own words can look like it)
                turnInstructions,
                config.aiProviderRef,
                DM_SPACE_NAME,
                context,
                undefined,
                this.adminApiService ?? undefined,
                undefined,
                images.length ? images : undefined,
                'dm',
                config.toolTimeoutSeconds,
                config.roomUrl,
                peopleInRoom
            )) {
                doneInTurn.add(chunk.toolSteps, chunk.toolStepResults);
                if (chunk.reset || chunk.toolSteps?.length) {
                    // The model said something before calling tools: in a bubble that stays as its own bubble. Calls that
                    // only began (their arguments are still coming in) say it now too, so the chat shows the work from the
                    // first second instead of after a minute; the reset that follows adds nothing to say.
                    const interim = withoutRoomCardMark(parseEmotionsFromResponse(fullMessage).cleanedResponse);
                    if (interim) await hooks.onInterimMessage?.(interim, usedReviewNotes);
                    if (chunk.toolSteps?.length) {
                        showSteps ??= await this.shouldShowToolCalls(botId);
                        if (showSteps) {
                            steps ??= new ReplySteps();
                            // What they asked out loud to have forgotten is not written under the step: it would stay in the chat
                            steps.start(turnMemory?.dmSpoken ? chunk.toolSteps.map((step) => (step.group === 'forget_memory' ? { ...step, detail: undefined } : step)) : chunk.toolSteps);
                            await showStepsNow();
                        }
                    }
                    fullMessage = '';
                    continue;
                }
                if (chunk.toolStepResults) {
                    if (steps?.finish(chunk.toolStepResults)) await showStepsNow();
                    continue;
                }
                if (chunk.usedReviewNotes) {
                    usedReviewNotes = true;
                    continue;
                }
                if (chunk.githubAccess) {
                    // The newest refusal of this reply is the card: one card per reply
                    githubAccess = chunk.githubAccess;
                    continue;
                }
                if (chunk.toolSignIn) {
                    toolSignIn = chunk.toolSignIn;
                    toolSignInDelivery = chunk.toolSignInDelivery;
                    continue;
                }
                // A reply limit: nothing was said and nothing is remembered as said
                if (chunk.replyLimit) {
                    await stopSteps();
                    toolSignInDelivery?.(false);
                    return { text: '', media: [], replyLimit: chunk.replyLimit };
                }
                if (chunk.content) fullMessage = appendStreamedChunk(fullMessage, chunk.content);
                if (chunk.metadata?.tokensUsed) tokensUsed = chunk.metadata.tokensUsed;
                if (chunk.metadata?.latency) latency = chunk.metadata.latency;
                if (chunk.metadata?.promptTokens) promptTokens = chunk.metadata.promptTokens;
                if (chunk.metadata?.completionTokens) completionTokens = chunk.metadata.completionTokens;
                // The provider failed part-way: what came so far is cut short, so the person sends it again instead.
                if (chunk.metadata?.error) providerFailed = true;
                if (chunk.done) break;
            }
        } catch (error) {
            console.error(`[DmReplyService] AI error for bot ${botId}:`, error);
            await stopSteps();
            // The reply failed before the card could go with it: it is shown at a later reply
            toolSignInDelivery?.(false);
            return this.savedAnyway(memory, botId, playerId, text) ?? { text: '', media: [], failed: true, ...this.keyFailureField(botId, playerId) };
        }
        if (providerFailed) {
            console.error(`[DmReplyService] AI provider failed for bot ${botId}; the answer so far is dropped`);
            await stopSteps();
            toolSignInDelivery?.(false);
            return this.savedAnyway(memory, botId, playerId, text) ?? { text: '', media: [], failed: true, ...this.keyFailureField(botId, playerId) };
        }

        let replyText = '';
        let replyMood: string | undefined;
        let readItAll = false;
        let askedForRoom = false;
        // A failure past the stream still stops the line, so it never spins on
        try {
            const responseTime = latency || Date.now() - startTime;
            const parsed = parseEmotionsFromResponse(fullMessage);
            replyText = parsed.cleanedResponse;
            replyMood = moodOf(parsed.emotions);
            readItAll = parsed.emotions?.readItAll === true;
            memory.updateEmotionsFromAI(
                botId,
                playerId,
                parsed.emotions ?? { personSentiment: 0, isInsult: false, insultSeverity: 0, context: 'neutral' }
            );

            // A question asked out loud before an action is the whole reply, word for word: a yes answers those words (SpokenAsk)
            const askedAloud = memory.getMemory(botId, playerId)?.askedAloud;
            if (askedAloud) {
                replyText = doneInTurn.before(askedAloud, isArabic(askedAloud));
                // Nor is it swapped for a reading of the reply before it, which would leave the question unsaid
                readItAll = false;
            }
            if (this.responseProcessor && replyText.trim() && !askedAloud) {
                const tokenUsage = tokensUsed > 0
                    ? {
                          prompt: promptTokens || Math.floor(tokensUsed * 0.7),
                          completion: completionTokens || Math.floor(tokensUsed * 0.3),
                          total: tokensUsed,
                      }
                    : undefined;
                // The answer checks are for the model's own words: a reply's cards stand aside as markers while they run (and go back in after).
                // Their words are never free text for those checks, so the whole reply (the words and the card's words together, as the person would
                // read it: a leak can start in the words and end in a card) is read first for what the prompt-leak cleanup would remove: a card
                // that carries it is dropped, and its words go through the checks with the rest (the person gets words, as for any card that is dropped)
                const dropLeakingCards = () => {
                    const held = memory.getMemory(botId, playerId);
                    if (held?.pendingCards && (this.responseProcessor.leaksPrompt(wholeReplyOf(held.pendingCards)) || cardTextsOf(held.pendingCards).some((words) => this.responseProcessor.hasInstructionProse(words)))) {
                        console.log('[ReplyCards] card_dropped:prompt_leak');
                        delete held.pendingCards;
                    }
                };
                dropLeakingCards();
                const shield = shieldCards(memory.getMemory(botId, playerId)?.pendingCards, replyText);
                // What the checks left of the cards goes back into the reply, and into what is kept for the send
                const keepCards = (restored: { pending?: PendingCards | null }) => {
                    if (restored.pending === undefined) return;
                    const held = memory.getMemory(botId, playerId);
                    if (!held) return;
                    if (restored.pending) held.pendingCards = restored.pending;
                    else delete held.pendingCards;
                };
                const processed = this.responseProcessor.processResponse(botId, playerId, shield.text, chatInstructions, responseTime, tokenUsage);
                const regenerated = await this.regenerateOnRepetition({
                    botId,
                    playerId,
                    playerMessage: augmented,
                    chatInstructions: turnInstructions,
                    aiProviderRef: config.aiProviderRef,
                    spaceName: DM_SPACE_NAME,
                    context,
                    processed,
                    processedMessage: processed.cleaned,
                    fullMessage,
                    responseTime,
                    tokenUsage,
                    responseId: `dm-${botId}-${playerId}`,
                    debugLabel: 'DmReplyService',
                    images: images.length ? images : undefined,
                    channel: 'dm',
                    toolTimeoutSeconds: config.toolTimeoutSeconds,
                    homeRoomUrl: config.roomUrl,
                    peopleInRoom,
                    // A replacement attempt may make cards of its own: they stand aside for its checks the same way
                    shieldReplacement: (replacement) => {
                        dropLeakingCards();
                        const own = shieldCards(memory.getMemory(botId, playerId)?.pendingCards, replacement);
                        return {
                            text: own.text,
                            restore: (checked) => {
                                const restoredOwn = own.restore(checked);
                                keepCards(restoredOwn);
                                return restoredOwn.text;
                            },
                        };
                    },
                });
                const restored = shield.restore(regenerated.processedMessage);
                replyText = restored.text;
                keepCards(restored);
                // The retry's own tool runs are the newest: their card, or none when they ran without a refusal (tools are not run again for
                // it). A retry that ran no tool leaves the first try's card, whose refusal still stands
                if (regenerated.toolsRan || regenerated.githubAccess) githubAccess = regenerated.githubAccess;
                // Notes of a file review read only by the retry count too: the first try's flag and the retry's are one
                usedReviewNotes = usedReviewNotes || regenerated.usedReviewNotes === true;
            }

            // The bot marks a reply that answers where it is: the person asked, so it always gets the card. Read from the
            // reply that is sent, so an answer asked for again after a repeat goes by its own mark.
            askedForRoom = replyText.toUpperCase().includes(ROOM_CARD_MARK);
            // No part of a key, token, password or login code is said, or kept in the chat's memory where the next reply would read it again (the chat's own send hides them too)
            // When this changes the words of a reply that has cards, the cards are dropped on purpose (cardsForReply: text_changed): the card field
            // holds the original words, so it must never ride on words that were cleaned of a key. The person gets the cleaned words alone.
            replyText = hideSecrets(withoutRoomCardMark(replyText));
        } catch (error) {
            await stopSteps();
            toolSignInDelivery?.(false);
            throw error;
        }
        // Kept only once it was sent: if sending fails the person's message stays the last thing said, so a retry
        // answers it afresh instead of seeing a reply they never got.
        let kept = false;
        // The computer jobs this reply names are confirmed to Orbit once it is delivered to the person's chat (the bridge calls `keep` after a send without error), never before. A reply that
        // failed or was not sent never calls it, and a newer message drops them
        const confirmations = memory.getMemory(botId, playerId)?.computerConfirmations;
        // The question about what to forget is said and read, and left out of what the Brick keeps: it names what they want gone
        const askedPrivate = memory.getMemory(botId, playerId)?.askedPrivate;
        const keep = (eventId?: string) => {
            // Only the event Matrix accepted (its id) confirms the jobs whose lines it carries: a send that was suppressed, or that gave no id, confirmed nothing
            if (replyText.trim()) void confirmations?.deliver(eventId);
            if (kept || !replyText) return;
            kept = true;
            const words = askedPrivate && replyText.includes(askedPrivate) ? replyText.split(askedPrivate).join('').trim() || ASKED_TO_FORGET_LINE : replyText;
            memory.addMessage(botId, playerId, words, 'bot', DM_SPACE_NAME, true, undefined, usedReviewNotes);
        };

        // When a reply made from a review's notes is held back and a fixed line goes instead, that line is what the chat's history keeps: never the held-back words, and no job line they carried is confirmed
        const keepWarning = (words: string, eventId?: string) => {
            if (!eventId || kept) return;
            kept = true;
            memory.addMessage(botId, playerId, words, 'bot', DM_SPACE_NAME);
        };

        // The line folds into its summary as the answer arrives
        if (steps) {
            steps.end();
            await showStepsNow();
        }

        // Media the tools produced waits in memory; a DM delivers it as attachments right after the text.
        const playerMemory = memory.getMemory(botId, playerId);
        const media = playerMemory?.pendingMedia?.splice(0) ?? [];
        const artifacts = playerMemory?.pendingArtifacts?.splice(0) ?? [];
        // Reply cards the turn made (`show_cards`): taken whatever the words turned out to be, so none is left for the next reply
        const pendingCards = playerMemory?.pendingCards;
        if (playerMemory) delete playerMemory.pendingCards;
        let bricks = playerMemory?.pendingBricks?.splice(0) ?? [];
        const work = playerMemory?.pendingWork;
        if (playerMemory) delete playerMemory.pendingWork;
        // Orbit refused to carry a job on: the button that starts it afresh (finding 6). Taken whatever the words are, and sent only with words of some kind (below)
        // The card's title and the running job's title come from the model and from Orbit's job list: a credential in either is hidden HERE, before the card, its body, the typed-yes offer and the tap all
        // take it from the one value, so what the person sees, what a yes starts and what a tap starts are the same words (CodeRabbit on c28ac7de)
        const pendingJob = playerMemory?.pendingNewJob;
        const newJob = pendingJob ? { ...pendingJob, title: hideSecrets(pendingJob.title), ...(pendingJob.running ? { running: hideSecrets(pendingJob.running) } : {}) } : undefined;
        let askedLine: ConversationMessage | undefined;
        if (playerMemory) delete playerMemory.pendingNewJob;
        // A Brick it made with no words around it (the model said nothing else): the fixed line, so the person still gets
        // its chat one tap away instead of a "couldn't answer" note
        const madeOne = bricks.find((note) => note.kind === 'made');
        if (!replyText.trim() && madeOne?.kind === 'made') replyText = brickMadeText(madeOne.name, madeOne.id, madeOne.made);
        // A change to how much it says, with no words around it: a fixed line, so its card (with Undo) still shows
        if (!replyText.trim() && bricks.some((note) => note.kind === 'answers')) replyText = ANSWERS_SAVED_TEXT;
        // A note sent to the Universe team with no words around it: the fixed line, so the chat still shows what was sent and Take it back under it
        const reports = bricks.filter((note): note is ReportSentNote => note.kind === 'report');
        if (!replyText.trim() && reports.length > 0) replyText = reportSentText(reports);
        // A request to another Brick with no words around it: the fixed line, so the chat shows the job card and not a failure
        if (!replyText.trim() && work) replyText = workSentText(text);
        // A send nobody could confirm, with no words around it: the warning is the words (so it is not shown twice under them)
        if (!replyText.trim() && bricks.some((note) => note.kind === 'report_unconfirmed')) {
            replyText = REPORT_UNCONFIRMED_TEXT;
            bricks = bricks.filter((note) => note.kind !== 'report_unconfirmed');
        }
        // A reply that names a computer job but has no words of its own (the model made only a card or a file) says so in one fixed sentence: the job is confirmed to Orbit only once the person
        // received an event that tells them of it, so there is always one
        // Every job this reply names has its fixed status line APPENDED to the reply's own words, built from what Orbit really said of it (started, waiting and not started yet, still going, done,
        // ended), in the SAME text event: that event is the only one that confirms those jobs. The model's own sentence can say anything (or something else: "The clock is ready.")
        const lines = confirmations?.tell() ?? [];
        // A question asked out loud is the reply already: its own line is not put under it a second time
        const { askedAloud: asked, askedAloudInstead: instead } = memory.getMemory(botId, playerId) ?? {};
        replyText = withJobLines(replyText, asked ? lines.filter((line) => line !== asked && line !== instead) : lines);
        // The cards go with the words only when the words that are sent are the ones they were built with (a status line may follow them)
        const cardsOutcome = cardsForReply(pendingCards, replyText);
        if (cardsOutcome.reason) console.log(`[ReplyCards] card_dropped:${cardsOutcome.reason}`);
        // A suggestion goes out only with words, and Orbit is asked about it only as its card is sent (claimOffer)
        if (!replyText.trim()) bricks = bricks.filter((note) => note.kind !== 'offer' && note.kind !== 'app');
        const claimOffer = this.offerClaim(bricks, botId, person.uuid);
        const claimApp = this.appClaim(bricks, botId, person.uuid);
        const releaseOffer = this.offerRelease(bricks, botId, person.uuid);
        const releaseApp = this.appRelease(bricks, botId, person.uuid);
        const reportsDelivered = this.reportReceipts(bricks, botId);
        // Someone already standing in the bot's room gets no card asking them to come visit it
        const roomLink = this.isInBotRoom(botId, person.uuid)
            ? undefined
            : await this.roomLinkFor(config.roomUrl, replyText, askedForRoom, `${botId}:${person.matrixUserId}`);
        // Each file the tools made goes on this person's list once it reached them, with the tool that made it
        const mediaSent = (item: PendingMedia) => {
            const admin = this.adminApiService;
            // A file sent again is on the list already
            if (!admin || !hooks.roomId || item.again) return;
            const where = {
                call: { botId, person: { signedIn: true, identifier: person.uuid, name: person.name }, chat: { kind: 'dm' as const, ref: hooks.roomId } },
                personRef: person.uuid,
                maxTextChars: this.aiService?.botLimitsFor(botId).fileTextChars ?? 0,
            };
            const made = this.aiService?.madeFor(item.originalUrl, item.url) ?? null;
            void chatFileKeeper.keepAll(admin, [sentMediaJob({ ...item, mimeType: item.mimeType || null, caption: item.caption || null }, where, made)]);
        };
        // A reply that said nothing on an own key says why (cut off); one that has words never carries a reason, and the one kept is let go
        const silent = this.keyFailureField(botId, playerId);
        // ...and one that is let go must not keep holding the notice it may have reserved
        if (replyText.trim()) silent.keyFailure?.noticeFailed?.();
        // Nothing was asked for want of a reply to make it with: the usual limit card, and no question
        if (turnMemory?.makeLimit) return { text: '', media: [], replyLimit: turnMemory.makeLimit };
        return {
            text: replyText,
            ...(replyMood ? { mood: replyMood } : {}),
            ...(readItAll ? { readItAll: true } : {}),
            media,
            newJobSending: () => {
                if (newJob) rememberNewJobCard(hooks.roomId, newJob.title);
            },
            newJobDelivered: () => {
                if (newJob?.ask && askedLine) rememberAskedNewJob(askedLine, hooks.roomId, newJob.title);
            },
            keep: (...args: Parameters<typeof keep>) => {
                // Inspect only the words actually kept by the delivery callback, after any edits to the outgoing reply.
                const wasKept = kept;
                keep(...args);
                if (!wasKept && kept && args[0] && !hooks.note && turnMemory?.computerConfirmations === confirmations) {
                    // A card that asks “Start a new job?” is answered by a typed yes after it as well as by its tap, but only once the CARD is in the chat (`newJobDelivered`, called by the bridge after
                    // the card was sent): the words alone are no offer
                    if (newJob?.ask) askedLine = turnMemory?.conversationHistory.at(-1);
                    else if (!newJob) rememberComputerOffer(turnMemory?.conversationHistory.at(-1), hooks.roomId);
                }
            },
            keepWarning,
            mediaSent,
            ...(replyText.trim() ? {} : silent),
            ...(roomLink ? { roomLink } : {}),
            ...(cardsOutcome.cards ? { cards: cardsOutcome.cards } : {}),
            ...(work ? { work } : {}),
            ...(turnMemory?.makeAsked ? { makeAsk: turnMemory.makeAsked } : {}),
            ...(turnMemory?.madeKind ? { made: turnMemory.madeKind } : {}),
            ...(turnMemory?.tapWaits ? { needsTap: true, tapIn: turnMemory.tapWaits } : {}),
            ...(artifacts.length ? { artifacts } : {}),
            ...(bricks.length ? { bricks } : {}),
            ...(newJob && replyText.trim() ? { newJob } : {}),
            ...(claimOffer ? { claimOffer } : {}),
            ...(claimApp ? { claimApp, askedOutLoud: turnMemory?.dmSpoken ?? this.spokenTurn(botId, person, hooks), askedAt: Date.now() } : {}),
            ...(releaseOffer ? { releaseOffer } : {}),
            ...(releaseApp ? { releaseApp } : {}),
            ...(reportsDelivered ? { reportsDelivered } : {}),
            ...(toolSignIn ? { toolSignIn, ...(toolSignInDelivery ? { toolSignInDelivery } : {}) } : {}),
            ...(usedReviewNotes ? { usedReviewNotes: true } : {}),
            ...(githubAccess ? { githubAccess } : {}),
        };
    }

    /** Whether a Forget reaches this person's memory with this Brick from now until `done` is called. */
    watchForgets(botId: string, userId: string): { happened: () => boolean; done: () => void } {
        const memory = this.conversationMemory as unknown as { watchForgets?: (b: string, u: string) => { happened: () => boolean; done: () => void } };
        return memory?.watchForgets?.(botId, userId) ?? { happened: () => false, done: () => undefined };
    }

    /**
     * What a Brick said by itself about a request it passed to another Brick (game #2277): kept like any answer of this chat, once for
     * each request, and not at all when the person was forgotten while it was on its way. It waits its turn behind a reply being written,
     * which reads the last line to know what the person just answered. Saved before this returns, so the request's receipt can follow.
     */
    async keepSaid(botId: string, matrixUserId: string, userId: string, words: string, line: { work: string; unless: () => boolean }): Promise<void> {
        const key = `${botId}|${matrixUserId}`;
        // What is typed from now on answers this too, so it is never batched into an answer that was in line before it
        this.waiting.delete(key);
        const written = (this.queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => this.writeSaid(botId, matrixUserId, userId, words, line));
        this.queues.set(key, written);
        void written.finally(() => {
            if (this.queues.get(key) === written) this.queues.delete(key);
        }).catch(() => undefined);
        const playerId = await written;
        if (playerId === null) return;
        const memory = this.conversationMemory as unknown as { saveNow?: (b: string, p: number) => Promise<boolean> };
        if ((await memory.saveNow?.(botId, playerId)) === false) throw new Error('The outcome could not be saved to memory');
    }

    /** The player whose memory holds the outcome now (also when it already did), or null when none must. */
    private async writeSaid(botId: string, matrixUserId: string, userId: string, words: string, line: { work: string; unless: () => boolean }): Promise<number | null> {
        const memory = this.conversationMemory;
        if (!memory) return null;
        const playerId = this.playerIdFor(matrixUserId);
        await this.ensureMemoriesLoaded(botId);
        const withUuid = memory as unknown as { setUserUuid?: (b: string, p: number, u: string, l: boolean) => void };
        withUuid.setUserUuid?.(botId, playerId, userId, true);
        // Asked after the last wait: nothing below gives a Forget a turn
        if (line.unless()) return null;
        const before = memory.getMemory(botId, playerId)?.relationship;
        if (before?.keptWork?.includes(line.work)) return playerId;
        const lastMet = before?.lastMet;
        memory.addMessage(botId, playerId, words, 'bot', DM_SPACE_NAME);
        const relationship = memory.getMemory(botId, playerId)?.relationship;
        if (relationship) {
            // Nobody met: a result that arrives by itself must not make a quiet chat look recent
            if (lastMet !== undefined) relationship.lastMet = lastMet;
            relationship.keptWork = [...(relationship.keptWork ?? []), line.work].slice(-KEPT_WORK_MAX);
        }
        // A first message creates the memory after the uuid was set, so it is named again
        if (memory.getMemory(botId, playerId)?.userUuid !== userId) withUuid.setUserUuid?.(botId, playerId, userId, true);
        return playerId;
    }

    /** Why the reply that just failed did, when it ran on the person's own key; nothing otherwise (read once). */
    private keyFailureField(botId: string, playerId: number): { keyFailure?: KeyFailure } {
        const keyFailure = this.aiService?.takeKeyFailure?.(botId, playerId);
        return keyFailure ? { keyFailure } : {};
    }

    /**
     * Tells Orbit that the receipts of this reply's notes to the Universe team reached the chat (mock "Brick reports inbox"): once, asked a
     * second time if the first try is lost. Without it Orbit withdraws them after 15 minutes; the chat reading a note proves it as well.
     */
    /**
     * A reply that failed after something was already done: how much it says was saved (the card with Undo), or a request was
     * passed to another Brick (its job card). The person is told that, never "couldn't answer" over what they cannot see.
     * Nothing when neither happened.
     */
    private savedAnyway(memory: NonNullable<DmReplyService['conversationMemory']>, botId: string, playerId: number, asked: string): DmReply | undefined {
        const held = memory.getMemory(botId, playerId);
        const bricks = held?.pendingBricks?.filter((note) => note.kind === 'answers') ?? [];
        const work = held?.pendingWork;
        if (!held || (bricks.length === 0 && !work)) return undefined;
        // Only these go with this reply: a report note or a receipt is left as it was
        held.pendingBricks = held.pendingBricks?.filter((note) => note.kind !== 'answers');
        delete held.pendingWork;
        const words = [bricks.length > 0 ? ANSWERS_SAVED_UNFINISHED_TEXT : '', work ? workSentText(asked) : ''].filter(Boolean).join('\n\n');
        const keep = (eventId?: string) => {
            if (eventId) memory.addMessage(botId, playerId, words, 'bot', DM_SPACE_NAME);
        };
        return { text: words, media: [], ...(bricks.length > 0 ? { bricks } : {}), ...(work ? { work } : {}), keep };
    }

    private reportReceipts(bricks: BrickNote[], botId: string): (() => Promise<void>) | undefined {
        const ids = bricks.filter((note): note is ReportSentNote => note.kind === 'report').map((note) => note.id);
        const admin = this.adminApiService;
        if (ids.length === 0 || !admin) return undefined;
        let told: Promise<void> | undefined;
        return () =>
            (told ??= admin
                .confirmBrickReports(botId, ids)
                .catch(() => admin.confirmBrickReports(botId, ids))
                .then(
                    () => undefined,
                    (error) => console.warn('[DmReplyService] Could not confirm note receipts to Orbit:', error instanceof Error ? error.message : error)
                ));
    }

    /**
     * Asks Orbit whether this reply's suggestion may be shown now (once per person and topic, on every device), and
     * says the topic as Orbit keeps it, or null to leave the card out. Called by whoever sends the card, right before
     * it does, so a turn that failed, came back empty or was never sent never uses up a topic the person was not shown
     * (#1996). Asks once however often it is called.
     */
    private offerClaim(bricks: BrickNote[], botId: string, userId: string): (() => Promise<string | null>) | undefined {
        const offer = bricks.find((note): note is BrickOfferNote => note.kind === 'offer');
        const admin = this.adminApiService;
        if (!offer || !admin) return undefined;
        let asked: Promise<string | null> | undefined;
        return () =>
            (asked ??= admin
                .claimBrickOffer(botId, userId, offer.topic)
                .then((claim) => (claim.show ? claim.topic : null))
                .catch((error: unknown) => {
                    console.warn('[DmReplyService] Could not ask Orbit about a Brick suggestion:', error instanceof Error ? error.message : error);
                    return null;
                }));
    }

    /**
     * The same for an App offer (game #2001): one the person asked for by name needs no asking, and any other is shown once per
     * person and App, as Orbit keeps it, so "Not now" holds on every device.
     */
    private appClaim(bricks: BrickNote[], botId: string, userId: string): (() => Promise<string | null>) | undefined {
        const offer = bricks.find((note): note is AppOfferNote => note.kind === 'app');
        const admin = this.adminApiService;
        if (!offer) return undefined;
        if (offer.asked) return () => Promise.resolve(offer.topic);
        if (!admin) return undefined;
        let asked: Promise<string | null> | undefined;
        return () =>
            (asked ??= admin
                .claimBrickOffer(botId, userId, offer.topic)
                .then((claim) => (claim.show ? claim.topic : null))
                .catch((error: unknown) => {
                    console.warn('[DmReplyService] Could not ask Orbit about an App offer:', error instanceof Error ? error.message : error);
                    return null;
                }));
    }

    /** Takes back the claim for this reply's suggestion once its card was not delivered (see `releaseOffer`). Never throws. */
    private offerRelease(bricks: BrickNote[], botId: string, userId: string): (() => Promise<void>) | undefined {
        const offer = bricks.find((note): note is BrickOfferNote => note.kind === 'offer');
        const admin = this.adminApiService;
        if (!offer || !admin) return undefined;
        return async () => void (await admin.releaseBrickOffer(botId, userId, offer.topic));
    }

    /** The same for an App offer. One the person asked for by name was never claimed, so it has nothing to take back. */
    private appRelease(bricks: BrickNote[], botId: string, userId: string): (() => Promise<void>) | undefined {
        const offer = bricks.find((note): note is AppOfferNote => note.kind === 'app');
        const admin = this.adminApiService;
        if (!offer || offer.asked || !admin) return undefined;
        return async () => void (await admin.releaseBrickOffer(botId, userId, offer.topic));
    }

    /**
     * The bot's room as a link. A reply that answers where the bot is (the person asked) always gets it. A reply that
     * only names the room (in any case) gets it when the chat had no card in the last day, so it never repeats.
     */
    private async roomLinkFor(roomUrl: string | undefined, text: string, asked: boolean, chat: string): Promise<DmRoomLink | undefined> {
        if (!roomUrl || !text || !this.adminApiService) return undefined;
        const lastCard = this.roomCards.get(chat);
        if (!asked && lastCard !== undefined && Date.now() - lastCard < PASSING_ROOM_CARD_EVERY_MS) return undefined;
        const link = await this.readRoomLink(roomUrl);
        if (!link || (!asked && !text.toLocaleLowerCase().includes(link.room.toLocaleLowerCase()))) return undefined;
        this.roomCards.delete(chat);
        this.roomCards.set(chat, Date.now());
        if (this.roomCards.size > MAX_TRACKED_PEOPLE) this.roomCards.delete(this.roomCards.keys().next().value!);
        return link;
    }

    /** The room a bot lives in, for the Visit button on its profile. Undefined for a bot without a room. */
    async roomOf(botId: string): Promise<DmRoomLink | undefined> {
        const config = await this.getBotConfig(botId);
        return config?.roomUrl ? this.readRoomLink(config.roomUrl) : undefined;
    }

    private async readRoomLink(roomUrl: string): Promise<DmRoomLink | undefined> {
        if (!this.adminApiService) return undefined;
        try {
            const metadata = await this.adminApiService.getRoomMetadata(roomUrl);
            const room = metadata?.roomName?.trim();
            if (!room) return undefined;
            return { url: roomUrl, room, world: metadata?.worldName?.trim() ?? '', universe: metadata?.universeName?.trim() ?? '' };
        } catch (error) {
            // No card is fine: the reply still names the room in words.
            console.warn(`[DmReplyService] Could not read the room of ${roomUrl}:`, (error as Error)?.message ?? error);
            return undefined;
        }
    }
}
