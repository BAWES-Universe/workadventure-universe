/**
 * Relays a voice bot's audio connections between the game and the voice worker.
 *
 * The game opens them: its transport rules (back/src/Model/Strategies) decide who may connect, and tell the bot with
 * a start, signals and a disconnect, the same as for a person. When the game moves the bubble to LiveKit it tells the
 * bot with an invitation (a token for the bot's own identity) and later a disconnect. The bot server only passes this
 * on, with one epoch counter that numbers every path (a connection with a person, or the room) so late messages from
 * an older path can be told apart and dropped: the newest path is the only one that carries audio.
 *
 * Every refusal here ends the same way: the person's browser is told to disconnect, and the bot stays text-only.
 *
 * Who hears and who speaks for a bubble is the bot's maker's choice in Orbit (#1746, `VoiceSettings`). When the bot
 * server has it, a bubble's session is opened with that choice (provider, model, voice and key), and what the worker
 * sends before the session is open waits for it. A bot Orbit says does not speak gets no session at all and stays text-only.
 * Just before each spoken turn Orbit is asked again (`beforeSpeaking`): a bot that no longer speaks answers in text for
 * that turn; one whose settings changed has the bubble's session closed and opened again with the new ones, and the people
 * in it reconnect, as after the worker comes back. The worker reads the settings when it creates a session, so this is
 * the only way a change reaches a bubble.
 *
 * A reply that Universe AI pays for for any part (#1669) is also asked of the Universe AI allowance (`TurnGate`): spoken replies
 * come out of the person's 5-hour window, some always kept for text. When it says no, or the maker's key or provider is not
 * working, the reply stays in text, that person's button shows paused and one fixed line says so (once, until voice speaks for them
 * again). Nothing else changes: the chat, the bubble and everyone else's voice carry on.
 */
import { randomUUID } from 'node:crypto';
import type { PrivateEventPusherToFront, SpaceUser } from '@workadventure/messages';
import { PLAYBACK_VERDICT, SAY_ONLY_FOR } from './protocol';
import { VoiceLanguages } from './VoiceLanguages';
import type { FromWorker, LeaveReason, ListenInfo, ListenReason, ProviderPart, ToWorker, VoiceDraft, VoiceMode, VoiceSignal, VoiceStatus } from './protocol';
import { standaloneStop, type AddressDecision, type AddressInput } from './AddressedSpeech';
import { isGoAhead, isKeepGoing, isSmallTalk, isStopLine } from './LineWords';
import { PlayedWords } from './PlayedWords';
import type { SpeechTurn, TurnDecision } from './BotSpeech';
import type { RepliesLeft, TurnGate } from './VoiceAllowance';
import type { VoiceLink } from './VoiceLink';
import { hearingTerms } from './VoiceTerms';
import type { ListeningBudget } from './VoiceListening';
import { VOICE_BOT_TAG } from './VoiceBotTag';
import { askLine, isAskLine, namedAnswer, namesBot, opensWithName, plainAnswer } from './UnsureAnswer';
import type { ActiveVoice, PartProvider, VoiceSettings } from './VoiceSettings';

/** What the relay needs from the bot's connection to the game. */
export interface GameSide {
    /** The bot's own id in a space ("<room>_<id>"), or undefined when it is not in that space. */
    botSpaceUserId(spaceName: string): string | undefined;
    sendSignal(spaceName: string, receiverUserId: string, signal: string): void;
    sendDisconnect(spaceName: string, receiverUserId: string): void;
    /** Asks a person to make a new offer to the bot, as the game does when it starts a connection. */
    sendStart(spaceName: string, receiverUserId: string): void;
    /** Shows one person, and only them, what the bot hears them say (see handleSpeech). */
    sendDraft(spaceName: string, receiverUserId: string, draft: VoiceDraft): void;
    /**
     * Tells one person where their audio with the bot stands (see VoiceStatus): the game draws its Voice button from it. With
     * `left`, the spoken replies they have left, which the Voice menu says at the bottom (#1669). With `listen`, whether the bot takes
     * their microphone in a group (see ListenState): the game draws the bar and the voice options from it.
     */
    sendStatus(spaceName: string, receiverUserId: string, status: VoiceStatus, left?: RepliesLeft, listen?: ListenInfo): void;
}

interface Call {
    spaceName: string;
    sessionId: string;
    participantId: string;
    epoch: number;
}

interface SpeechCheck extends Call {
    turnId: string;
    speakerUuid: string;
    /** The finished words, so they can be offered back if the worker is lost while they are being judged. */
    text: string;
    /** When the finished line arrived: whether it is for the bot is judged as of then, however long it then waits. */
    heardAt: number;
    abort: AbortController;
    /** Resolves once this turn's decision is over, sent or not: a later turn of the same person is sent after it. */
    done: Promise<void>;
    finish: () => void;
}

interface SpeechReview extends SpeechCheck {
    confirming: boolean;
    /** Takes the words out of memory when nobody answers (REVIEW_TTL_MS). */
    timer: ReturnType<typeof setTimeout>;
    /** Why it waits. Only real doubt is ever asked about out loud, never a late, down or invalid check. */
    reason: ReviewReason;
    namesBot: boolean;
    opensWithName: boolean;
    secondsSinceReply: number | null;
    /** Saying the name and yes sends this one: what the person's game was last told. */
    byVoice?: boolean;
    /** Whether the person's game says they can see its card. Unset: it has not said. */
    cardInView?: boolean;
    asked?: boolean;
    askTimer?: ReturnType<typeof setTimeout>;
    /** The bot asked them a question of its own after this line began to wait: a yes is that question's, this line needs a tap. */
    botAsks?: boolean;
}

type ReviewReason = Extract<AddressDecision, { outcome: 'review' }>['reason'];

/** "Was that for me?", from when it is sent to be said until its answer is over. */
interface Asked {
    reviewId: string;
    segmentId: string;
    spaceName: string;
    personId: string;
    askedAt: number;
    /** When it finished playing: a plain answer counts if it began within ANSWER_MS of this. */
    finishedAt?: number;
    timer?: ReturnType<typeof setTimeout>;
}

/** What came after "name, yes" in the same breath: the line that waited goes first, then this as a line of its own. */
interface SaidAfterYes {
    after: Promise<unknown>;
    /** The whole line as it was heard, which is what the check reads. */
    said: string;
}

type FinishedSpeech = Extract<FromWorker, { type: 'user.turn' }>;

interface Bubble {
    sessionId: string;
    spaceName: string;
    /** What the session was opened with, without the keys (see VoiceSettings). Only for a bot whose voice comes from Orbit. */
    signature?: string;
    /** A provider refused its key: the next turn fetches the keys again by opening the session anew. */
    stale?: boolean;
    /** The names the hearing was last told to expect, once the session is open (see `hearingNames`). */
    terms?: string;
    /**
     * Whether this session's worker sends a reply for one person alone to that person only (#1993), as it said when the
     * session started. Not known until then, and nothing for one person alone is said meanwhile.
     */
    keepsToOne?: boolean;
    /** Whether this session's worker holds a reply until told what the line over it was for (`playback.verdict`). */
    holds?: boolean;
}

/** The bot's LiveKit participant in a bubble, as the worker holds it. */
interface Room {
    spaceName: string;
    sessionId: string;
    epoch: number;
    /** The worker said the bot is in the room. */
    connected?: boolean;
}

/** What the game gave the bot to join a bubble's LiveKit room. Kept while the game says the bubble is there. */
interface Invitation {
    serverUrl: string;
    token: string;
}

/** Setup data bigger than this is not a real offer or candidate. */
const MAX_SIGNAL_CHARS = 60000;
const MAX_ID_CHARS = 128;
const MAX_TOKEN_CHARS = 8192;
const MAX_URL_CHARS = 2048;
/** The most people the worker is told about in one room. */
const MAX_PEOPLE = 500;
/** Spoken lines remembered, so each is taken once and only if the bot heard it. Oldest first out. */
const MAX_SPOKEN = 200;
/** How long an unanswered private review keeps the person's words in memory: then it is cleared, as if they had left. */
export const REVIEW_TTL_MS = 2 * 60_000;
// When the check is not sure (approved 31 December 2026). Starting values, to be set by a test in a real room.
/** How long "name, yes" sends the waiting line while the person can't see its card: as long as the sign on the Voice button shows. */
export const VOICE_SIGN_MS = 20_000;
/** "Was that for me?" is only asked once nothing has been heard for this long, ... */
const ASK_QUIET_MS = 2_000;
/** ... and only while the line it is about ended no longer ago than this. */
const ASK_WITHIN_MS = 8_000;
/** At most once in this long in a bubble. */
const ASK_AGAIN_MS = 60_000;
/** A line without the bot's name is asked about only this soon after the bot's last answer to that person, in seconds. */
const ASK_AFTER_REPLY_S = 10;
const ASK_MAX_MS = 5_000;
/** How long after the question has finished a plain yes or no answers it. */
export const ANSWER_MS = 6_000;
/** A plain yes may be a friend's when something else was heard this recently: then it needs the name. */
const OTHER_TALK_MS = 30_000;
/** "name, yes" said again this soon after it was taken is not a new line. */
const SAME_ANSWER_MS = 5_000;
/** How long a line of a bot that answers everything waits to hear whether that changed. */
const SIDE_TALK_WAIT_MS = 1_000;
/** Said by Orbit when no check is in use after all: the line goes on as if the bot did not check. A check that is down or late is not one of these. */
const NO_DECISION = new Set<string>(['no_live_route', 'uncalibrated']);
/** What is held for a session that is still waiting for Orbit's answer: the setup data of a few connections, no more. */
const MAX_HELD = 100;
/** Sessions whose providers are remembered, so a late report from the worker is still told to Orbit for the right provider. */
const MAX_SESSIONS = 50;
/** The modes a person may choose for themselves (#1666): talk and listen, speak and read, type and listen, text only. */
const PERSON_MODES: readonly VoiceMode[] = ['talk', 'speak_and_read', 'type_and_listen', 'off'];
const DEFAULT_PERSON_MODE: VoiceMode = 'talk';
/** How long the worker has to confirm that a person's microphone is taken, or no longer taken, before the person is told it is not. */
export const LISTEN_CONFIRM_MS = 5000;
/** How many times a stop that is not confirmed is sent again (one wait apart) before the relay only waits. */
const STOP_RESENDS = 6;
const NO_LISTEN: ListenInfo = { state: '', reason: '' };
/**
 * A person's audio connection that the worker lost on its own (it never connected in time, or the network dropped it) is tried
 * again while they stay, after these waits, instead of leaving their voice paused until they walk out and back in. Once
 * these are used up in one visit, it stays paused as before.
 */
export const RECONNECT_DELAYS_MS: readonly number[] = [1500, 4000, 10000];
/** Why a connection ended that is worth trying again: the network, not the person. */
const RECONNECT_REASONS: ReadonlySet<LeaveReason> = new Set<LeaveReason>(['timeout', 'failed']);

/** A person's latest ask to keep listening or to stop, until the worker confirms it. */
interface ListenRequest {
    id: string;
    want: 'keep' | 'stop';
    /** The stop was not confirmed in time: the person is told it may still hear them. */
    late: boolean;
    resends: number;
    timer: ReturnType<typeof setTimeout>;
}

/** Whether the worker takes the microphone of a person in this mode. */
const modeTakesMic = (mode: VoiceMode): boolean => mode === 'talk' || mode === 'speak_and_read';
/** The same mode without the microphone: talking becomes typing (the bot still speaks its answers), speaking and reading becomes text only. */
const withoutMic = (mode: VoiceMode): VoiceMode => (mode === 'talk' ? 'type_and_listen' : mode === 'speak_and_read' ? 'off' : mode);

export interface LinkHandlers {
    onMessage(message: FromWorker): void;
    /** The socket to the worker is open (again). */
    onUp(): void;
    onDown(): void;
}

export interface VoiceCallStats {
    started: number;
    refusedStart: number;
    rejectedFromGame: number;
    staleFromWorker: number;
    connected: number;
    roomsJoined: number;
    roomsConnected: number;
    drafts: number;
    spoken: number;
    /** Finished turns dropped because they were not said to the bot (several people in the bubble). */
    unaddressed: number;
    stoppedBySpeech: number;
    /** Replies for one person alone not said, or stopped, because others would have heard them (#1993). */
    keptQuiet: number;
}

export class VoiceCalls {
    readonly stats: VoiceCallStats = { started: 0, refusedStart: 0, rejectedFromGame: 0, staleFromWorker: 0, connected: 0, roomsJoined: 0, roomsConnected: 0, drafts: 0, spoken: 0, unaddressed: 0, stoppedBySpeech: 0, keptQuiet: 0 };
    private readonly bubbles = new Map<string, Bubble>();
    private readonly calls = new Map<string, Call>();
    private readonly rooms = new Map<string, Room>();
    private readonly invitations = new Map<string, Invitation>();
    /** The people in each bubble the bot may hear: everyone but bots. Kept up to date by the bot's space events. */
    private readonly roster = new Map<string, Map<string, SpaceUser>>();
    /** Connections the worker lost by going away; asked for again when it is back. */
    private readonly lost = new Map<string, { spaceName: string; personId: string }>();
    /** The words each person is in the middle of saying, so they can be offered back if the worker goes away mid-sentence. */
    private readonly live = new Map<string, { spaceName: string; personId: string; turnId: string; text: string }>();
    /** What the bot heard each person say that they may send as their line, by space, person and turn. */
    private readonly spoken = new Map<string, { text: string; used: boolean; reviewed: boolean; heardAt?: number }>();
    /** One current decision per microphone. A resolved id cannot send twice or spend listening twice. */
    private readonly checking = new Map<string, SpeechCheck>();
    private readonly finished = new Set<string>();
    /** A space user id can be reassigned. Even a lost final from the retired connection belongs to the old occupant. */
    private readonly retiredThrough = new Map<string, number>();
    /** A known person may return to the same LiveKit room after the worker has dropped their old turns. */
    private readonly roomReturns = new Map<string, { epoch: number; uuid: string; requestId?: string }>();
    onSpeakerRetired?: (spaceName: string, personId: string) => void;
    /** Worker turns use epoch-sequence ids (Recognition.begin). A recognizer may finish after a later one. */
    private readonly latest = new Map<string, { epoch: number; sequence: number; finished: number }>();
    private readonly reviews = new Map<string, SpeechReview>();
    /** The question each person is being asked out loud, or may still answer with a plain yes or no. */
    private readonly asked = new Map<string, Asked>();
    /** Questions sent to be said whose audio has not been reported over, by segment: one nobody heard is given back. */
    private readonly askSegments = new Map<string, { spaceName: string; turn: SpeechTurn; heard?: boolean }>();
    private readonly lastAsked = new Map<string, number>();
    /** When anything was last heard being said in each space. */
    private readonly voiceAt = new Map<string, number>();
    private readonly turnStarts = new Map<string, number>();
    /** Lines heard lately that were not for the bot, or may not have been. */
    private readonly otherTalk = new Map<string, { at: number; id: string }[]>();
    private readonly answeredByVoice = new Map<string, number>();
    /**
     * Whether a card that asks this person to approve something is waiting for their spoken answer. While it is, no yes is taken
     * for a waiting line and nothing is asked: a yes for one is never taken for the other. The card's own code sets it.
     */
    actionAskStands: (spaceName: string, personId: string) => boolean = () => false;
    /** Whether a reply is being said to this person now. */
    speakingTo: (spaceName: string, personId: string) => boolean = () => false;
    canPostSpeech: (spaceName: string, personId: string) => boolean | Promise<boolean> = () => false;
    checkAddressed: (input: AddressInput, signal: AbortSignal) => AddressDecision | Promise<AddressDecision> =
        () => ({ outcome: 'review', reason: 'unavailable' });
    replyFacts?: (spaceName: string, personId: string) => Pick<AddressInput, 'askedQuestion' | 'secondsSinceReply'>;
    /** Whether this bot checks who a spoken line is for, alone or in a group: what Orbit says is in use. With no Orbit to read from it does not. */
    sideTalkCheck: () => boolean | Promise<boolean> = () => (this.settings ? this.readSideTalkCheck() : false);
    private lastSideTalkCheck?: boolean;
    onAddressDecision?: (reason: AddressDecision['reason'] | 'standalone_stop' | 'not_checked' | 'access_denied' | 'cancelled' | 'asked_aloud' | 'answered_yes' | 'answered_no') => void;
    /** Calls whose audio is connected both ways, and the rooms the bot is in: whether anyone can hear it now. */
    private readonly joined = new Map<string, number>();
    /** Who is speaking to the bot right now in each bubble, and when someone last started. */
    private readonly talking = new Map<string, Set<string>>();
    /** When speech was last heard in each space, whoever it was for (performance.now time). */
    private readonly heardAt = new Map<string, number>();
    /** When a line last went to the bot, a stop included (performance.now time). */
    private readonly lineAt = new Map<string, number>();
    /** When something was last asked of the bot: a line that went to it and was not only a stop, or a typed one (Date time). */
    private readonly askedAt = new Map<string, number>();
    private readonly played = new PlayedWords();
    /** Whether a reply is being said in this space, or one waits to be. */
    replyBusy: (spaceName: string) => boolean = () => false;
    /** "Go ahead": says the reply that waits for quiet. False when none does. */
    onGoAhead?: (spaceName: string) => boolean;
    /** "Keep going": says the rest of the reply that was stopped. False when it can't. */
    onKeepGoing?: (spaceName: string, segmentId: string, rest: string) => boolean;
    /**
     * Whether what someone just said is for this bot. With several people in the bubble it is only what is said to the
     * bot (its name, a summon, or the follow-up right after an answer); without this every turn is the bot's to hear.
     */
    hears?: (spaceName: string, personId: string, text: string, asOf?: number) => boolean;
    /** Called when someone's audio is connected (a call or the room): what was waiting for an audience can be said. */
    onAudience?: (spaceName: string) => void;
    /** What each person's mode is, as they chose it. Missing: the default. Kept so a choice made before the audio connects still applies. */
    private readonly modes = new Map<string, VoiceMode>();
    private readonly languages = new Map<string, VoiceLanguages>();
    /** The mode the worker last got for each person's connection, which is theirs unless the daily listening limit holds it back (#1859). */
    private readonly sentModes = new Map<string, VoiceMode>();
    /** The last status each person was told, so only a change is sent. */
    private readonly told = new Map<string, VoiceStatus>();
    /** What each person has left of their spoken replies, as far as Orbit said (#1669), and what they were last told of it. */
    private readonly left = new Map<string, RepliesLeft>();
    private readonly toldLeft = new Map<string, string>();
    /** People whose count is being asked for, so a person arriving twice asks once. */
    private readonly refreshing = new Map<string, symbol>();
    /** The numeric player id in a space user id, or 0: how a person in this bubble is found among those the bot knows by number. */
    playerIdOf?: (spaceUserId: string) => number;
    /** Where each person's audio really stands, whatever they were told: the button shows paused while another voice bot is here (#1670). */
    private readonly actual = new Map<string, VoiceStatus>();
    /** The other voice bots in each space, by space user id. While there is one, this bot answers in text and says nothing out loud. */
    private readonly otherVoiceBots = new Map<string, Set<string>>();
    /** The names of those voice bots, by space and user: people call them by name, so the hearing is told to expect them (#1864). */
    private readonly voiceBotNames = new Map<string, string>();
    /** The name people call this bot by. Set by whoever makes it; without one the hearing is told no name. */
    botName = '';
    /** Called when a reply's voice stopped part-way because someone spoke over it. */
    onStopped?: (spaceName: string, segmentId: string) => void;
    /**
     * Called when a reply for one person alone was not said, or stopped part-way (`heard`), because the path it would go
     * out on reaches other people too (#1993). It comes before `onUnplayed` for the same segment.
     */
    onKeptQuiet?: (spaceName: string, segmentId: string, heard: boolean) => void;
    /**
     * Whether this person is alone with the bot in this space right now (#1993). Asked only for a worker that cannot send
     * a reply to one person: it then speaks such a reply only while nobody else is there. Not set: never alone.
     */
    aloneWith?: (spaceName: string, personId: string) => boolean;
    /** Called when a reply's segment ended without any of it being heard (see `handlePlayback`). */
    onUnplayed?: (spaceName: string, segmentId: string) => void;
    /** Called when some of a reply's segment has been heard (the worker reports what it played). */
    onHeard?: (spaceName: string, segmentId: string) => void;
    /** Called when a bubble's audio session ends (left, closed, opened again, the worker went away): what it had not yet played will not play. */
    onSessionEnded?: (spaceName: string) => void;
    /** Called when a reply's audio is over, however it ended. */
    onPlayed?: (spaceName: string, segmentId: string) => void;
    /** Orbit's follow-up window for this bot, each time Orbit says the bot speaks and names one (#1857). */
    onFollowUpSeconds?: (seconds: number) => void;
    /** Called when a second voice bot arrives in a space: whatever this bot was saying out loud stops there. */
    onCrowded?: (spaceName: string) => void;
    /**
     * The worker turned someone away because it is full (#1751): one person's connection, the bubble's LiveKit audio,
     * or the whole bubble. Who watches the load counts it; nothing a person said is in it.
     */
    onTurnedAway?: (spaceName: string, what: 'connection' | 'room' | 'bubble') => void;
    /** Sessions waiting for Orbit's answer before they are opened, with what the worker is to get once they are. */
    private readonly opening = new Map<string, ToWorker[]>();
    /** The provider each part of a session runs on, to report how its calls went. */
    private readonly sessions = new Map<string, Record<ProviderPart, PartProvider>>();
    /** Only for a bot whose voice Orbit decides (see VoiceSettings): asked just before a reply is said. */
    readonly beforeSpeaking?: (spaceName: string, turn: SpeechTurn) => Promise<TurnDecision>;
    /** Voice has just been paused for someone in this bubble (the allowance, or a key or provider that isn't working): say so, once. */
    onPaused?: (spaceName: string) => void;
    /** Who is paused by the allowance or a key, by bubble and person: the line is said once, and the button is put back when voice speaks for them again. */
    private readonly pausedFor = new Set<string>();
    /**
     * People whose spoken replies ran out of the Universe AI allowance, by bubble and person, with when their window ends in ms (NaN while
     * Orbit gave no end time). Their microphone is not taken meanwhile (see `modeOf`): what they say out loud becomes a text reply that comes
     * out of the same window, so listening on would spend the replies kept for typing.
     */
    private readonly heldBack = new Map<string, number>();
    private readonly heldTimers = new Map<string, ReturnType<typeof setTimeout>>();
    /**
     * In a group (two or more people in the bubble or meeting room) the bot listens for its name: it takes the microphone of each person
     * whose mode takes one, and only a line that opens with its name (or follows a calling word) is answered; everything else is dropped
     * unread and counts against the bot's daily listening. Each person is shown that it is listening and can stop it for this visit (Stop
     * listening). Alone with the bot nothing changes. Set by whoever makes the relay; without it, everyone's microphone is taken as they chose.
     */
    groupGate = false;
    /**
     * Whether a line spoken in this space can ever be answered. Where it cannot (a meeting room, whose chat is not the bot's) nobody's
     * microphone is taken, so nothing said there leaves for the hearing and no listening is spent on it. Set by whoever makes the relay.
     */
    canAnswerIn: (spaceName: string) => boolean = () => true;
    /** Whether a line not taken was probably meant for the bot: only then is its speaker told to say the name first. */
    likelyMissed: (spaceName: string, personId: string, text: string) => boolean = () => true;
    /** Who stopped this bot listening to them in a group, by space and person: until they ask it to keep listening, choose a mode that takes no microphone, or leave. */
    private readonly declined = new Set<string>();
    /** Closed reasons only. A silent microphone produces no turn and is never sampled to count speech. */
    onGroupDrop?: (reason: 'mic_not_taken' | 'not_addressed') => void;
    /** Each person's latest ask to keep listening or to stop, until the worker confirms it. */
    private readonly listenRequests = new Map<string, ListenRequest>();
    /** Why the bot does not take a person's microphone, when there is something to tell them (see ListenReason). */
    private readonly listenReasons = new Map<string, ListenReason>();
    private listenSeq = 0;
    /**
     * The worker confirmed a person's ask to keep listening: one fresh follow-up window opens for them, as if they had said the bot's
     * name (the tap counts as the name). Only on the confirmation of their latest ask, once.
     */
    onListenGranted?: (spaceName: string, personId: string) => void;
    /** Someone began to speak in a group (a person the bot is listening to): it ends the others' follow-up without the name. */
    onSpoke?: (spaceName: string, personId: string) => void;
    /** Someone here tapped Stop speaking on one of this bot's replies (round 8), by its response id: what is playing of it stops. */
    onStopSpeaking?: (spaceName: string, responseId: string) => void;
    /** How many times each person's lost connection was tried again this visit, and the try that is waiting. */
    private readonly reconnects = new Map<string, number>();
    private readonly reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private epoch = 0;
    private bubbleSeq = 0;

    private readonly link: VoiceLink;

    constructor(
        private readonly botId: string,
        private readonly game: GameSide,
        /** Opens the socket to the worker, wired to this relay. */
        openLink: (handlers: LinkHandlers) => VoiceLink,
        private readonly log: (message: string) => void = () => undefined,
        /** What each bubble hears and speaks with, from Orbit. Without it a bubble gets the worker's built-in test engine. */
        private readonly settings?: VoiceSettings,
        /** Settles a reply that Universe AI pays for against the person's allowance (#1669). Without it nothing is counted. */
        private readonly gate?: TurnGate,
        /** Counts what the bot hears of group chatter against its daily listening limit (#1859). Without it nothing is counted or stopped. */
        private readonly listening?: ListeningBudget
    ) {
        if (settings) this.beforeSpeaking = (spaceName, turn) => this.prepareTurn(spaceName, turn);
        this.link = openLink({
            onMessage: (message) => this.handleWorkerMessage(message),
            onUp: () => this.linkUp(),
            onDown: () => this.linkDown(),
        });
    }

    // ---- from the game ----

    /** A private event the bot received in a space. Anything that is not about an audio connection is ignored. */
    handlePrivateEvent(event: PrivateEventPusherToFront): void {
        const inner = event.spaceEvent?.event;
        if (!inner) return;
        const sender = event.sender;
        switch (inner.$case) {
            case 'webRtcStartMessage':
                if (this.fromAPerson(event, sender) && inner.webRtcStartMessage.userId === sender!.spaceUserId) {
                    this.start(event.spaceName, sender!);
                }
                break;
            case 'webRtcSignal':
                if (this.fromAPerson(event, sender)) this.signalFromPerson(event.spaceName, sender!, inner.webRtcSignal.signal);
                break;
            case 'webRtcDisconnectMessage':
                if (this.fromAPerson(event, sender)) this.end(event.spaceName, sender!.spaceUserId, 'left');
                break;
            case 'voiceModeChoice':
                if (this.fromAPerson(event, sender)) {
                    const { mode, listen, stopSpeaking, confirmVoiceTurn, discardVoiceTurn, cardSeenTurn, cardInView } = inner.voiceModeChoice;
                    if (cardSeenTurn) {
                        this.cardSeen(event.spaceName, sender!, cardSeenTurn, cardInView === true);
                    } else if (confirmVoiceTurn || discardVoiceTurn) {
                        this.answerReview(event.spaceName, sender!, discardVoiceTurn || confirmVoiceTurn!, !discardVoiceTurn);
                    } else this.personChoseMode(event.spaceName, sender!, mode, listen, stopSpeaking, inner.voiceModeChoice.languages);
                }
                break;
            case 'livekitInvitationMessage':
                if (this.fromMyself(event)) this.joinRoom(event.spaceName, inner.livekitInvitationMessage.serverUrl, inner.livekitInvitationMessage.token);
                break;
            case 'livekitDisconnectMessage':
                if (this.fromMyself(event)) this.leaveRoom(event.spaceName);
                break;
            // Screen-sharing connections are not audio connections with the bot: never answered
        }
    }

    /**
     * The game sends a LiveKit invitation or disconnect as a private event from the invited user to itself, so only
     * an event the bot appears to send to itself is one. A person cannot make the game say that: the sender is set by
     * the game server, not the message.
     */
    private fromMyself(event: PrivateEventPusherToFront): boolean {
        const me = this.game.botSpaceUserId(event.spaceName);
        const ok = me !== undefined && event.receiverUserId === me && event.sender?.spaceUserId === me;
        if (!ok) this.stats.rejectedFromGame++;
        return ok;
    }

    /**
     * Only a person, talking to this bot in a space it is in, may open or feed a connection. This is the one check
     * every game event passes: the sender comes from the game server, not from the message.
     */
    private fromAPerson(event: PrivateEventPusherToFront, sender: SpaceUser | undefined): boolean {
        const ok =
            sender !== undefined &&
            sender.spaceUserId.length > 0 &&
            sender.spaceUserId.length <= MAX_ID_CHARS &&
            !isBotUser(sender) &&
            (!this.roster.get(event.spaceName)?.has(sender.spaceUserId) || this.roster.get(event.spaceName)?.get(sender.spaceUserId)?.uuid === sender.uuid) &&
            this.game.botSpaceUserId(event.spaceName) !== undefined &&
            event.receiverUserId === this.game.botSpaceUserId(event.spaceName) &&
            sender.spaceUserId !== event.receiverUserId;
        if (!ok) this.stats.rejectedFromGame++;
        return ok;
    }

    private start(spaceName: string, person: SpaceUser): void {
        const bubble = this.bubbleFor(spaceName);
        if (!bubble) {
            this.refuse(spaceName, person.spaceUserId);
            return;
        }
        const epoch = ++this.epoch;
        const key = callKey(spaceName, person.spaceUserId);
        if (this.rooms.has(spaceName)) this.pathGone(spaceName);
        else this.pathGone(spaceName, person.spaceUserId);
        // The bubble is on peer-to-peer again: the worker closes the room when this newer path opens
        this.rooms.delete(spaceName);
        this.invitations.delete(spaceName);
        this.lost.delete(key);
        // A newer connection replaces the one before it: the worker closes the old path when it opens the new one
        const call: Call = { spaceName, sessionId: bubble.sessionId, participantId: person.spaceUserId, epoch };
        this.calls.set(key, call);
        const mode = this.modeOf(spaceName, person.spaceUserId);
        if (!this.post({ type: 'lane.open', sessionId: bubble.sessionId, participantId: person.spaceUserId, epoch, mode, ...this.hints(key) })) {
            this.calls.delete(key);
            this.refuse(spaceName, person.spaceUserId);
            return;
        }
        this.sentModes.set(key, mode);
        this.stats.started++;
        this.tell(spaceName, person.spaceUserId, 'connecting');
    }

    /**
     * A person chose how they talk with bots. Only a person in this bot's space may (see fromAPerson), and only one
     * of the four modes: anything else is refused. It is kept for their later connections and sent to the worker for
     * the one they have now. Type and listen, and text only, mean the worker takes nothing from their microphone.
     */
    private personChoseMode(spaceName: string, person: SpaceUser, mode: string, listen = '', stopSpeaking = '', languages: string[] = []): void {
        if (!(PERSON_MODES as readonly string[]).includes(mode) || !['', 'keep', 'stop'].includes(listen)) {
            this.stats.rejectedFromGame++;
            return;
        }
        // Stop speaking changes nothing else: not the mode, not who the bot listens to (round 8)
        if (stopSpeaking) {
            if (stopSpeaking.length > 200) {
                this.stats.rejectedFromGame++;
                return;
            }
            this.onStopSpeaking?.(spaceName, stopSpeaking);
            return;
        }
        const key = callKey(spaceName, person.spaceUserId);
        if (!modeTakesMic(mode as VoiceMode) || listen === 'stop') this.withdrawMic(spaceName, person.spaceUserId);
        this.modes.set(key, mode as VoiceMode);
        this.updateLanguages(spaceName, person.spaceUserId, (person) => person.setPreferences(languages));
        // A mode that takes no microphone closes live input for every bot: the ask to keep listening ends with it. Moving between the two
        // modes that take it keeps the ask, and never makes a new one
        if (!modeTakesMic(mode as VoiceMode)) this.endListening(key);
        // A listen request the bot did not take (the group broke up, or the mode takes no microphone) still carries the mode
        // just chosen: it goes to the worker the ordinary way, so the worker never keeps an older one
        if ((listen === 'keep' || listen === 'stop') && this.askedToListen(spaceName, person.spaceUserId, listen === 'keep')) {
            return;
        }
        const effective = this.modeOf(spaceName, person.spaceUserId);
        this.sentModes.set(key, effective);
        this.setMode(spaceName, effective, person.spaceUserId);
        // In a LiveKit room the worker is told by the list of people, which carries each person's mode
        const room = this.rooms.get(spaceName);
        if (room) this.sendPeople(room);
        this.retell(spaceName, person.spaceUserId);
    }

    /** Use only after a typed line is allowed and addressed to this bot. A later visit cannot inherit it. */
    typedLineFor(spaceName: string, personId: string): ((text: string) => void) | undefined {
        const speaker = this.roster.get(spaceName)?.get(personId);
        if (!speaker) return;
        return (text) => {
            if (this.roster.get(spaceName)?.get(personId) !== speaker) return;
            this.askedAt.set(spaceName, Date.now());
            this.updateLanguages(spaceName, personId, (person) => person.learn(text));
        };
    }

    private hints(key: string): { languages?: string[] } {
        const languages = this.languages.get(key)?.codes;
        return languages?.length ? { languages } : {};
    }

    private updateLanguages(spaceName: string, participantId: string, change: (person: VoiceLanguages) => void): void {
        const key = callKey(spaceName, participantId);
        const person = this.languages.get(key) ?? new VoiceLanguages();
        const before = person.codes;
        change(person);
        const languages = person.codes;
        if (languages.length) this.languages.set(key, person);
        else this.languages.delete(key);
        if (before.join() === languages.join()) return;
        const path = this.calls.get(key) ?? this.rooms.get(spaceName);
        if (path) this.post({ type: 'recognition.languages', sessionId: path.sessionId, epoch: path.epoch, participantId, languages });
    }

    // ---- listening in a group (round 8) ----

    /**
     * A person asked this bot to keep listening to them in their group, or to stop. Keep: their microphone is taken for this visit, once the
     * worker confirms it (then one fresh follow-up window opens for them). Stop: it is not taken any more; until the worker confirms that,
     * they are told it may still hear them. Alone with the bot there is nothing to ask: it hears them hands-free as before.
     * Returns false when there was nothing to ask, so the mode the person chose goes out the ordinary way.
     */
    private askedToListen(spaceName: string, personId: string, keep: boolean): boolean {
        const key = callKey(spaceName, personId);
        if (!this.groupGate) return false;
        if (keep) {
            if (!modeTakesMic(this.chosenModeOf(spaceName, personId)) || !this.inGroup(spaceName) || !this.canAnswerIn(spaceName)) return false;
            this.declined.delete(key);
            this.listenReasons.delete(key);
        } else {
            this.declined.add(key);
            this.listenReasons.delete(key);
        }
        this.requestListen(spaceName, personId, keep ? 'keep' : 'stop');
        return true;
    }

    /** Sends the person's mode with a request id, and waits for the worker to confirm it (see `listenConfirmed`). */
    private requestListen(spaceName: string, personId: string, want: 'keep' | 'stop'): void {
        const key = callKey(spaceName, personId);
        const old = this.listenRequests.get(key);
        if (old) clearTimeout(old.timer);
        this.listenRequests.delete(key);
        const mode = this.modeOf(spaceName, personId);
        const room = this.rooms.get(spaceName);
        const bubble = this.bubbles.get(spaceName);
        const hasPath = this.calls.has(key) || (!!room && !!this.roster.get(spaceName)?.has(personId));
        if (this.calls.has(key)) this.sentModes.set(key, mode);
        if (room) this.sendPeople(room);
        const id = `l${++this.listenSeq}`;
        if (!bubble || !hasPath || !this.post({ type: 'mode.set', sessionId: bubble.sessionId, mode, participantId: personId, requestId: id })) {
            // Nothing carries their audio now: a stop needs no confirming, and a keep cannot be confirmed (it is not kept)
            if (want === 'keep') {
                this.declined.add(key);
                this.listenReasons.set(key, 'failed');
            }
            this.retell(spaceName, personId);
            return;
        }
        const request: ListenRequest = { id, want, late: false, resends: 0, timer: setTimeout(() => this.listenTimedOut(spaceName, personId, id), LISTEN_CONFIRM_MS) };
        request.timer.unref?.();
        this.listenRequests.set(key, request);
        this.retell(spaceName, personId);
    }

    /**
     * The worker did not confirm in time. A keep is not kept: the microphone stays untaken and the person is told it could not start. A
     * stop is sent again, and the person is told it may still hear them until the worker confirms.
     */
    private listenTimedOut(spaceName: string, personId: string, id: string): void {
        const key = callKey(spaceName, personId);
        const request = this.listenRequests.get(key);
        if (!request || request.id !== id) return;
        if (request.want === 'keep') {
            this.listenRequests.delete(key);
            this.declined.add(key);
            this.listenReasons.set(key, 'failed');
            // Their microphone was never confirmed taken: it is put back to untaken, in case the worker took it late
            this.syncListening(spaceName, true);
            this.retell(spaceName, personId);
            return;
        }
        request.late = true;
        const bubble = this.bubbles.get(spaceName);
        if (bubble && request.resends < STOP_RESENDS) {
            request.resends++;
            this.post({ type: 'mode.set', sessionId: bubble.sessionId, mode: this.modeOf(spaceName, personId), participantId: personId, requestId: id });
            request.timer = setTimeout(() => this.listenTimedOut(spaceName, personId, id), LISTEN_CONFIRM_MS);
            request.timer.unref?.();
        }
        this.retell(spaceName, personId);
    }

    /** The worker applied a mode it was asked to confirm. Only the person's latest ask counts, and only on the path that carries their audio now. */
    private listenConfirmed(message: Extract<FromWorker, { type: 'mode.ack' }>): void {
        const spaceName = this.spaceOfSession(message.sessionId);
        const key = spaceName === undefined ? undefined : callKey(spaceName, message.participantId);
        const returning = key === undefined ? undefined : this.roomReturns.get(key);
        if (key !== undefined && spaceName !== undefined && returning?.requestId && returning.requestId === message.requestId) {
            if (message.path === 'room' && message.epoch === returning.epoch && this.rooms.get(spaceName)?.epoch === returning.epoch
                && this.roster.get(spaceName)?.get(message.participantId)?.uuid === returning.uuid) {
                this.roomReturns.delete(key);
                this.retiredThrough.set(key, returning.epoch - 1);
            } else this.stats.staleFromWorker++;
            return;
        }
        const request = key === undefined ? undefined : this.listenRequests.get(key);
        if (spaceName === undefined || key === undefined || !request || request.id !== message.requestId) {
            this.stats.staleFromWorker++;
            return;
        }
        const call = this.calls.get(key);
        const room = this.rooms.get(spaceName);
        const current =
            message.path === 'lane'
                ? call?.epoch === message.epoch
                : message.path === 'room'
                ? room?.epoch === message.epoch && !call
                : // Nothing carries their audio: a stop is done, a keep is not
                  request.want === 'stop';
        if (!current) {
            this.stats.staleFromWorker++;
            return;
        }
        clearTimeout(request.timer);
        this.listenRequests.delete(key);
        if (request.want === 'keep' && !this.declined.has(key)) this.onListenGranted?.(spaceName, message.participantId);
        this.retell(spaceName, message.participantId);
    }

    /**
     * A bubble's audio session is gone (the worker went away, refused it, or it is opened again): no confirmation can come for what it
     * was asked. A stop needs none now (the next connection gets the person's mode as it is, without their microphone); a keep was never
     * confirmed, so it is not kept. Either way nobody is left told "checking" or "turning on" with nothing to end it.
     */
    private sessionGone(spaceName: string): void {
        this.pathGone(spaceName);
        for (const [key, request] of [...this.listenRequests]) {
            if (!key.startsWith(`${spaceName}\n`)) continue;
            clearTimeout(request.timer);
            this.listenRequests.delete(key);
            if (request.want === 'keep') {
                this.declined.add(key);
                this.listenReasons.set(key, 'failed');
            }
            this.retell(spaceName, key.slice(spaceName.length + 1));
        }
    }

    /** The ask to keep listening ends for this person (they chose a mode without the microphone, or left), with any confirmation it waited for. */
    private endListening(key: string): void {
        this.declined.delete(key);
        this.listenReasons.delete(key);
        const request = this.listenRequests.get(key);
        if (request) clearTimeout(request.timer);
        this.listenRequests.delete(key);
    }

    /**
     * Whether this person's microphone is left untaken in a group: after they stopped the bot listening to them, and always when nothing
     * is set to check that a line is for the bot (`hears`), so a relay without that check never takes a microphone in a group.
     */
    private gated(spaceName: string, personId: string): boolean {
        return this.groupGate && this.inGroup(spaceName) && (!this.hears || this.declined.has(callKey(spaceName, personId)));
    }

    /** What the person is told about the bot taking their microphone in a group (see ListenState). */
    private listenOf(spaceName: string, personId: string): ListenInfo {
        if (!this.groupGate || !this.canAnswerIn(spaceName) || !modeTakesMic(this.chosenModeOf(spaceName, personId))) return NO_LISTEN;
        const key = callKey(spaceName, personId);
        const request = this.listenRequests.get(key);
        if (request) return { state: request.want === 'keep' ? 'pending' : request.late ? 'checking' : 'stopping', reason: '' };
        if (!this.inGroup(spaceName)) return NO_LISTEN;
        const held = this.listening?.isSpent() || this.isHeldBack(spaceName, personId);
        // Listening for its name unless they stopped it; when it cannot for now (the day's listening used) it still says so, and it is theirs to stop
        if (!this.declined.has(key)) return { state: 'on', reason: held ? 'limit' : this.listenReasons.get(key) === 'not_addressed' ? 'not_addressed' : '' };
        return { state: 'off', reason: held ? 'limit' : this.listenReasons.get(key) ?? '' };
    }

    /** Tells the person again, when they have been told anything: what the bot takes of their microphone may have changed. */
    private retell(spaceName: string, personId: string): void {
        const status = this.actual.get(callKey(spaceName, personId));
        if (status) this.tell(spaceName, personId, status);
    }

    /**
     * Tells everyone in a space who has been told anything again, after what the bot takes of their microphone changed for a reason
     * that is not their own ask (the day's listening used up or starting again, a hold put on or taken off). `tell` sends only a change.
     */
    private retellAll(spaceName: string): void {
        for (const personId of this.roster.get(spaceName)?.keys() ?? []) this.retell(spaceName, personId);
    }

    /** The mode a person chose, or the default. */
    private chosenModeOf(spaceName: string, personId: string): VoiceMode {
        return this.modes.get(callKey(spaceName, personId)) ?? DEFAULT_PERSON_MODE;
    }

    /**
     * The mode the worker is given for a person: the one they chose, except that once the bot's daily listening is used (#1859) a
     * person in a group (two or more people in the bubble) is not listened to: talking becomes typing (the bot still speaks its
     * answers) and speaking and reading becomes text only. Someone alone with the bot is never held back.
     */
    private modeOf(spaceName: string, personId: string): VoiceMode {
        const chosen = this.chosenModeOf(spaceName, personId);
        const held = !this.canAnswerIn(spaceName)
            || (this.listening?.isSpent() && this.inGroup(spaceName)) || this.isHeldBack(spaceName, personId) || this.gated(spaceName, personId);
        return held ? withoutMic(chosen) : chosen;
    }

    /** Whether this person's spoken replies are used up, so their microphone is not taken until their window ends or voice speaks for them again. */
    private isHeldBack(spaceName: string, personId: string): boolean {
        const until = this.heldBack.get(callKey(spaceName, personId));
        if (until === undefined) return false;
        return Number.isNaN(until) || until > Date.now();
    }

    /**
     * The allowance for spoken replies is used for this person: what they say out loud would only become text replies that spend the
     * replies kept for typing, so their microphone is left alone (the same as typing and listening) until their window ends. A reply
     * of theirs that speaks again (typed, after the window ended, or after a limit was raised) puts it back (see `resume`).
     */
    private holdBack(spaceName: string, personId: string, resetsAt: string | undefined): void {
        const key = callKey(spaceName, personId);
        const until = resetsAt ? Date.parse(resetsAt) : NaN;
        this.heldBack.set(key, until);
        const old = this.heldTimers.get(key);
        if (old) clearTimeout(old);
        this.heldTimers.delete(key);
        // The window ending puts the microphone back by itself, without waiting for them to type
        const wait = until - Date.now();
        if (!Number.isNaN(wait) && wait > 0) {
            const timer = setTimeout(() => {
                this.heldTimers.delete(key);
                if (this.heldBack.get(key) === until) this.releaseHold(spaceName, personId);
            }, Math.min(wait + 1000, 2 ** 31 - 1));
            timer.unref?.();
            this.heldTimers.set(key, timer);
        }
        this.syncListening(spaceName);
        this.retellAll(spaceName);
    }

    /** Takes the hold off and tells the worker, when there was one. */
    private releaseHold(spaceName: string, personId: string): void {
        const key = callKey(spaceName, personId);
        const timer = this.heldTimers.get(key);
        if (timer) clearTimeout(timer);
        this.heldTimers.delete(key);
        if (this.heldBack.delete(key)) {
            this.syncListening(spaceName);
            this.retellAll(spaceName);
        }
    }

    private forgetHold(key: string): void {
        const timer = this.heldTimers.get(key);
        if (timer) clearTimeout(timer);
        this.heldTimers.delete(key);
        this.heldBack.delete(key);
    }

    /**
     * Several people are in this bubble or meeting room, so what one of them says is not necessarily for the bot: a bubble and a meeting
     * room work the same.
     */
    private inGroup(spaceName: string): boolean {
        return (this.roster.get(spaceName)?.size ?? 0) > 1;
    }

    /**
     * Tells the worker the mode each person in a space should have now, for those it differs for (a group forming or breaking up, the
     * day's listening used up or starting again). Connections the worker already has the right mode for are left alone.
     */
    private syncListening(spaceName: string, always = false): void {
        for (const personId of this.roster.get(spaceName)?.keys() ?? []) {
            const key = callKey(spaceName, personId);
            // A temporary withdrawal also invalidates pending results, including over a shared room connection.
            if (!this.takesMic(spaceName, personId)) this.withdrawMic(spaceName, personId);
            if (!this.calls.has(key)) continue;
            const mode = this.modeOf(spaceName, personId);
            if (this.sentModes.get(key) === mode && !always) continue;
            this.sentModes.set(key, mode);
            this.setMode(spaceName, mode, personId);
        }
        const room = this.rooms.get(spaceName);
        if (room) this.sendPeople(room);
    }

    /**
     * The bot's daily listening was used up, or a new day began or the limit was raised (#1859): every bubble is told its modes again.
     * Called by the listening budget.
     */
    listeningChanged(): void {
        for (const spaceName of this.roster.keys()) {
            this.syncListening(spaceName);
            this.retellAll(spaceName);
        }
    }

    /** Tells one person where their audio stands, once per change. */
    private tell(spaceName: string, personId: string, status: VoiceStatus): void {
        const key = callKey(spaceName, personId);
        this.actual.set(key, status);
        // With two voice bots in the bubble neither speaks: the button shows paused, and what is true comes back with one bot
        const shown = this.crowded(spaceName) ? 'paused' : status;
        const left = this.left.get(key);
        // Two voice bots here: neither speaks, so there is nothing to keep listening for
        const listen = this.crowded(spaceName) ? NO_LISTEN : this.listenOf(spaceName, personId);
        const leftSignature = `${left ? `${left.count}|${left.resetsAt ?? ''}` : ''}|${listen.state}|${listen.reason}`;
        if (this.told.get(key) === shown && (this.toldLeft.get(key) ?? '') === leftSignature) return;
        const arrived = shown === 'on' && this.told.get(key) !== 'on';
        this.told.set(key, shown);
        this.toldLeft.set(key, leftSignature);
        if (listen.state) this.game.sendStatus(spaceName, personId, shown, left, listen);
        else this.game.sendStatus(spaceName, personId, shown, left);
        // Someone whose voice just came on is told what they have left before their first spoken reply
        if (arrived) this.refreshLeft(spaceName, personId);
    }

    /**
     * What a person has left of their spoken replies (#1669) is told along with their status. With `send` false it is only kept, for a
     * status that is about to be sent (voice paused for them).
     */
    private noteLeft(spaceName: string, personId: string, left: RepliesLeft, send: boolean): void {
        const key = callKey(spaceName, personId);
        this.left.set(key, left);
        if (!send || !this.told.has(key)) return;
        this.tell(spaceName, personId, this.actual.get(key) ?? 'connecting');
    }

    /**
     * Asks Orbit what a person has left, when voice comes on for them and after a reply of theirs was given back, counting nothing. Only
     * when Universe AI pays for part of this bot's voice: on the maker's own keys nobody's allowance is used, so there is nothing to say.
     */
    private refreshLeft(spaceName: string, personId: string): void {
        const { gate, settings, playerIdOf } = this;
        if (!gate?.leftForPlayer || !settings || !playerIdOf) return;
        const key = callKey(spaceName, personId);
        if (this.refreshing.has(key)) return;
        const request = Symbol();
        this.refreshing.set(key, request);
        void (async () => {
            try {
                const active = await settings.active();
                if (this.refreshing.get(key) !== request || 'reason' in active || (active.providers.recognition.owner && active.providers.speech.owner)) return;
                const playerId = playerIdOf(personId);
                const left = playerId ? await gate.leftForPlayer?.(playerId) : null;
                // They may have left in the meantime
                if (left && this.told.has(key) && this.refreshing.get(key) === request) this.noteLeft(spaceName, personId, left, true);
            } catch {
                // What is left is a courtesy: the menu just says less
            } finally {
                if (this.refreshing.get(key) === request) this.refreshing.delete(key);
            }
        })();
    }

    /** Whether another voice bot is in this space: two voice bots would talk over each other, so both answer in text (#1670). */
    crowded(spaceName: string): boolean {
        return (this.otherVoiceBots.get(spaceName)?.size ?? 0) > 0;
    }

    /** The voice bots here changed: whoever was told something different is told again, and a bot that was speaking goes quiet. */
    private crowdChanged(spaceName: string, wasCrowded: boolean): void {
        const now = this.crowded(spaceName);
        if (now === wasCrowded) return;
        for (const personId of this.roster.get(spaceName)?.keys() ?? []) this.tell(spaceName, personId, this.actual.get(callKey(spaceName, personId)) ?? 'connecting');
        if (now) this.onCrowded?.(spaceName);
    }

    /** The names the hearing should expect in this space: this bot's own, then the other voice bots' (#1864). */
    private hearingNames(spaceName: string): string[] {
        const others = [...(this.otherVoiceBots.get(spaceName) ?? [])].map((id) => this.voiceBotNames.get(callKey(spaceName, id)) ?? '');
        return hearingTerms(this.botName, others);
    }

    /** Another voice bot came or went: a session that is open is told the new names, for the next stretch of speech. */
    private namesChanged(spaceName: string): void {
        const bubble = this.bubbles.get(spaceName);
        // Not open yet: the names are read when it opens
        if (bubble?.terms === undefined) return;
        const terms = this.hearingNames(spaceName);
        const signature = JSON.stringify(terms);
        if (signature === bubble.terms) return;
        bubble.terms = signature;
        this.post({ type: 'recognition.terms', sessionId: bubble.sessionId, terms });
    }

    /** Whether this user is a voice bot other than this one. */
    private isOtherVoiceBot(spaceName: string, user: SpaceUser): boolean {
        return user.spaceUserId.length > 0 && user.spaceUserId.length <= MAX_ID_CHARS && user.spaceUserId !== this.game.botSpaceUserId(spaceName) && isBotUser(user) && (user.tags?.includes(VOICE_BOT_TAG) ?? false);
    }

    private tellEveryone(spaceName: string, status: VoiceStatus): void {
        for (const personId of this.roster.get(spaceName)?.keys() ?? []) this.tell(spaceName, personId, status);
    }

    private signalFromPerson(spaceName: string, person: SpaceUser, raw: string): void {
        const call = this.calls.get(callKey(spaceName, person.spaceUserId));
        const signal = call && parseSignal(raw);
        if (!call || !signal) {
            // No start came first (or it was ended), or this is not setup data
            this.stats.rejectedFromGame++;
            return;
        }
        const sent = this.post({ type: 'lane.signal', sessionId: call.sessionId, participantId: call.participantId, epoch: call.epoch, signal });
        if (!sent) this.drop(call, true);
    }

    private end(spaceName: string, personId: string, reason: 'left' | 'closed'): void {
        this.cancelChecks(spaceName, personId);
        const call = this.calls.get(callKey(spaceName, personId));
        if (!call) return;
        this.calls.delete(callKey(spaceName, personId));
        this.sentModes.delete(callKey(spaceName, personId));
        this.post({ type: 'lane.close', sessionId: call.sessionId, participantId: call.participantId, epoch: call.epoch, reason });
    }

    /** The bot left a space: its connections there end with it. */
    spaceLeft(spaceName: string): void {
        this.cancelChecks(spaceName);
        for (const call of [...this.calls.values()]) if (call.spaceName === spaceName) this.end(spaceName, call.participantId, 'closed');
        const bubble = this.bubbles.get(spaceName);
        if (bubble) {
            this.bubbles.delete(spaceName);
            this.endSession(bubble.sessionId);
            this.sessionEnded(spaceName);
        }
        this.rooms.delete(spaceName);
        this.invitations.delete(spaceName);
        for (const id of this.refreshing.keys()) if (id.startsWith(`${spaceName}\n`)) this.refreshing.delete(id);
        for (const id of this.retiredThrough.keys()) if (id.startsWith(`${spaceName}\n`)) this.retiredThrough.delete(id);
        for (const id of this.roomReturns.keys()) if (id.startsWith(`${spaceName}\n`)) this.roomReturns.delete(id);
        for (const id of this.latest.keys()) if (id.startsWith(`${spaceName}\n`)) this.latest.delete(id);
        for (const id of this.finished) if (id.startsWith(`${spaceName}\n`)) this.finished.delete(id);
        this.roster.delete(spaceName);
        this.lastAsked.delete(spaceName);
        this.voiceAt.delete(spaceName);
        this.otherTalk.delete(spaceName);
        this.otherVoiceBots.delete(spaceName);
        for (const key of this.voiceBotNames.keys()) if (key.startsWith(`${spaceName}\n`)) this.voiceBotNames.delete(key);
        for (const [key, lost] of this.lost) if (lost.spaceName === spaceName) this.lost.delete(key);
        for (const key of [...this.reconnects.keys(), ...this.reconnectTimers.keys()]) if (key.startsWith(`${spaceName}\n`)) this.forgetReconnects(key);
        for (const key of this.spoken.keys()) if (key.startsWith(`${spaceName}\n`)) this.spoken.delete(key);
        for (const key of this.pausedFor) if (key.startsWith(`${spaceName}\n`)) this.pausedFor.delete(key);
        for (const key of [...this.heldBack.keys()]) if (key.startsWith(`${spaceName}\n`)) this.forgetHold(key);
        for (const [key, live] of this.live) if (live.spaceName === spaceName) this.live.delete(key);
        for (const key of this.joined.keys()) if (key.startsWith(`${spaceName}\n`)) this.joined.delete(key);
        for (const key of this.languages.keys()) if (key.startsWith(spaceName + '\n')) this.languages.delete(key);
        for (const key of this.modes.keys()) if (key.startsWith(`${spaceName}\n`)) this.modes.delete(key);
        for (const key of this.told.keys()) if (key.startsWith(`${spaceName}\n`)) this.told.delete(key);
        for (const key of this.left.keys()) if (key.startsWith(`${spaceName}\n`)) this.left.delete(key);
        for (const key of this.toldLeft.keys()) if (key.startsWith(`${spaceName}\n`)) this.toldLeft.delete(key);
        for (const key of this.actual.keys()) if (key.startsWith(`${spaceName}\n`)) this.actual.delete(key);
        for (const key of this.sentModes.keys()) if (key.startsWith(`${spaceName}\n`)) this.sentModes.delete(key);
        for (const key of [...this.declined, ...this.listenRequests.keys(), ...this.listenReasons.keys()]) if (key.startsWith(`${spaceName}\n`)) this.endListening(key);
        this.talking.delete(spaceName);
        this.heardAt.delete(spaceName);
        this.lineAt.delete(spaceName);
        this.askedAt.delete(spaceName);
        this.played.forget(spaceName);
    }

    // ---- LiveKit ----

    /** The game moved the bubble to LiveKit: the bot joins the room with its own token, and the room replaces every call. */
    private joinRoom(spaceName: string, serverUrl: string, token: string): void {
        if (!/^wss?:\/\//.test(serverUrl) || serverUrl.length > MAX_URL_CHARS || token.length === 0 || token.length > MAX_TOKEN_CHARS) {
            this.stats.rejectedFromGame++;
            return;
        }
        this.pathGone(spaceName);
        // Remembered even if the worker is away, so the bot can join when it is back
        this.invitations.set(spaceName, { serverUrl, token });
        const bubble = this.bubbleFor(spaceName);
        if (!bubble) {
            this.log(`voice: no LiveKit audio in ${spaceName} (worker not available)`);
            this.tellEveryone(spaceName, 'paused');
            return;
        }
        // Everything older is replaced by the room: the worker closes the connections with people, and so does this side
        for (const call of [...this.calls.values()]) if (call.spaceName === spaceName) this.calls.delete(callKey(spaceName, call.participantId));
        for (const [key, lost] of this.lost) if (lost.spaceName === spaceName) this.lost.delete(key);
        const room: Room = { spaceName, sessionId: bubble.sessionId, epoch: ++this.epoch };
        if (!this.post({ type: 'room.join', sessionId: room.sessionId, epoch: room.epoch, serverUrl, token })) {
            this.log(`voice: no LiveKit audio in ${spaceName} (worker not available)`);
            this.tellEveryone(spaceName, 'paused');
            return;
        }
        this.rooms.set(spaceName, room);
        this.stats.roomsJoined++;
        this.sendPeople(room);
        this.tellEveryone(spaceName, 'connecting');
    }

    private leaveRoom(spaceName: string): void {
        this.pathGone(spaceName);
        this.invitations.delete(spaceName);
        const room = this.rooms.get(spaceName);
        if (!room) return;
        this.rooms.delete(spaceName);
        this.post({ type: 'room.leave', sessionId: room.sessionId, epoch: room.epoch });
        this.tellEveryone(spaceName, 'paused');
    }

    /** Tells the worker whose microphone it may take from the room: the people in the bubble, never a bot. */
    private sendPeople(room: Room): void {
        const people = [...(this.roster.get(room.spaceName)?.keys() ?? [])].slice(0, MAX_PEOPLE).map((participantId) => ({ participantId, mode: this.modeOf(room.spaceName, participantId), ...this.hints(callKey(room.spaceName, participantId)) }));
        if (!this.post({ type: 'room.people', sessionId: room.sessionId, epoch: room.epoch, people })) return;
        for (const { participantId, mode } of people) {
            const returning = this.roomReturns.get(callKey(room.spaceName, participantId));
            if (!returning || returning.epoch !== room.epoch || returning.requestId) continue;
            if (this.roster.get(room.spaceName)?.get(participantId)?.uuid !== returning.uuid) continue;
            // The worker processes one session in order. Its acknowledgement follows the roster removal that
            // cancelled this person's old recognizers, and any old results already on their way to us.
            const requestId = 'r' + ++this.listenSeq;
            returning.requestId = requestId;
            if (!this.post({ type: 'mode.set', sessionId: room.sessionId, participantId, mode, requestId })) returning.requestId = undefined;
        }
    }

    private rosterChanged(spaceName: string): void {
        const group = this.inGroup(spaceName);
        // Keep everyone else's streams running when the same person returns. A new or unknown identity needs a fresh path.
        const room = this.rooms.get(spaceName);
        const invitation = this.invitations.get(spaceName);
        if (room && invitation && [...(this.roster.get(spaceName) ?? [])].some(([id, person]) => {
            const key = callKey(spaceName, id);
            if (room.epoch > (this.retiredThrough.get(key) ?? -1)) return false;
            const returning = this.roomReturns.get(key);
            return returning?.epoch !== room.epoch || returning.uuid !== person.uuid;
        })) {
            this.joinRoom(spaceName, invitation.serverUrl, invitation.token);
        }
        if (!group) {
            // Alone again: hands-free, nothing to explain
            for (const key of [...this.listenReasons.keys()]) if (key.startsWith(`${spaceName}\n`)) this.listenReasons.delete(key);
        }
        // A group forming or breaking up changes who is listened to (the group rule, and once the day's listening is used)
        this.syncListening(spaceName);
        if (this.groupGate) for (const personId of this.roster.get(spaceName)?.keys() ?? []) this.retell(spaceName, personId);
        // And a group is where the daily listening is asked about, so a day already used (or a limit changed) is known before anyone talks
        if (this.inGroup(spaceName)) void this.listening?.check();
    }

    /** Everyone in a space the bot is in (all of them, replacing what was known). */
    spaceUsers(spaceName: string, users: readonly SpaceUser[]): void {
        const wasCrowded = this.crowded(spaceName);
        const people = new Map<string, SpaceUser>();
        const voiceBots = new Set<string>();
        for (const user of users) {
            if (this.isPerson(spaceName, user)) people.set(user.spaceUserId, user);
            else if (this.isOtherVoiceBot(spaceName, user)) {
                voiceBots.add(user.spaceUserId);
                this.voiceBotNames.set(callKey(spaceName, user.spaceUserId), user.name);
            }
        }
        const reconnect: string[] = [];
        for (const [id, user] of this.roster.get(spaceName) ?? []) {
            if (people.has(id) && people.get(id)?.uuid === user.uuid) continue;
            if (people.has(id) && this.hasCall(spaceName, id)) reconnect.push(id);
            this.replaceSpeaker(spaceName, id);
        }
        this.roster.set(spaceName, people);
        for (const id of reconnect) this.restoreOne(spaceName, id);
        this.otherVoiceBots.set(spaceName, voiceBots);
        this.rosterChanged(spaceName);
        this.crowdChanged(spaceName, wasCrowded);
        this.namesChanged(spaceName);
    }

    spaceUserJoined(spaceName: string, user: SpaceUser): void {
        const previous = this.roster.get(spaceName)?.get(user.spaceUserId);
        const changed = previous && (previous.uuid !== user.uuid || !this.isPerson(spaceName, user));
        const reconnect = changed && this.hasCall(spaceName, user.spaceUserId);
        if (changed) {
            this.replaceSpeaker(spaceName, user.spaceUserId);
            this.roster.get(spaceName)?.delete(user.spaceUserId);
            if (!this.isPerson(spaceName, user)) this.rosterChanged(spaceName);
        }
        if (this.isOtherVoiceBot(spaceName, user)) {
            const wasCrowded = this.crowded(spaceName);
            let bots = this.otherVoiceBots.get(spaceName);
            if (!bots) this.otherVoiceBots.set(spaceName, (bots = new Set()));
            bots.add(user.spaceUserId);
            this.voiceBotNames.set(callKey(spaceName, user.spaceUserId), user.name);
            this.crowdChanged(spaceName, wasCrowded);
            this.namesChanged(spaceName);
            return;
        }
        if (!this.isPerson(spaceName, user)) return;
        let people = this.roster.get(spaceName);
        if (!people) this.roster.set(spaceName, (people = new Map()));
        people.set(user.spaceUserId, user);
        if (reconnect) this.restoreOne(spaceName, user.spaceUserId);
        this.rosterChanged(spaceName);
        // Someone who arrives while the bot is in the room is told where its audio stands
        const room = this.rooms.get(spaceName);
        if (room) this.tell(spaceName, user.spaceUserId, room.connected ? 'on' : 'connecting');
    }

    spaceUserLeft(spaceName: string, spaceUserId: string): void {
        const wasCrowded = this.crowded(spaceName);
        if (this.otherVoiceBots.get(spaceName)?.delete(spaceUserId)) {
            this.voiceBotNames.delete(callKey(spaceName, spaceUserId));
            this.crowdChanged(spaceName, wasCrowded);
            this.namesChanged(spaceName);
        }
        this.replaceSpeaker(spaceName, spaceUserId);
        if (this.roster.get(spaceName)?.delete(spaceUserId)) this.rosterChanged(spaceName);
    }

    /** End all identity-bound state even when the roster replaced someone without first sending a leave. */
    private replaceSpeaker(spaceName: string, personId: string): void {
        const key = callKey(spaceName, personId);
        this.refreshing.delete(key);
        this.answeredByVoice.delete(key);
        this.retiredThrough.set(key, this.epoch);
        const room = this.rooms.get(spaceName);
        const uuid = this.roster.get(spaceName)?.get(personId)?.uuid;
        if (room && uuid) this.roomReturns.set(key, { epoch: room.epoch, uuid });
        else this.roomReturns.delete(key);
        this.latest.delete(key);
        this.withdrawMic(spaceName, personId);
        this.live.delete(key);
        this.languages.delete(key);
        this.end(spaceName, personId, 'left');
        this.onSpeakerRetired?.(spaceName, personId);
        this.talking.get(spaceName)?.delete(personId);
        this.joined.delete(key);
        this.lost.delete(key);
        // A new visit gets its own tries
        this.forgetReconnects(key);
        for (const id of this.spoken.keys()) if (id.startsWith(`${key}\n`)) this.spoken.delete(id);
        this.modes.delete(key);
        this.sentModes.delete(key);
        this.told.delete(key);
        this.left.delete(key);
        this.toldLeft.delete(key);
        this.pausedFor.delete(key);
        this.forgetHold(key);
        // Leaving ends the visit: an ask to keep listening does not carry over to the next one
        this.endListening(key);
        this.actual.delete(key);
    }

    private isPerson(spaceName: string, user: SpaceUser): boolean {
        return user.spaceUserId.length > 0 && user.spaceUserId.length <= MAX_ID_CHARS && !isBotUser(user) && user.spaceUserId !== this.game.botSpaceUserId(spaceName);
    }

    private bubbleFor(spaceName: string): Bubble | undefined {
        const known = this.bubbles.get(spaceName);
        if (known) return known;
        const bubble: Bubble = { sessionId: `${this.botId}.${++this.bubbleSeq}`.slice(0, MAX_ID_CHARS), spaceName };
        if (this.settings) {
            if (!this.link.isUp()) return undefined;
            // Orbit is asked who hears and speaks for this bot: the session opens when it has answered, and what is
            // sent for it meanwhile is held (see post)
            this.opening.set(bubble.sessionId, []);
            this.bubbles.set(spaceName, bubble);
            void this.openSession(bubble, this.settings);
            return bubble;
        }
        if (!this.openMessage(bubble)) return undefined;
        this.bubbles.set(spaceName, bubble);
        return bubble;
    }

    private openMessage(bubble: Bubble, settings: object = {}): boolean {
        return this.link.send({ type: 'session.open', sessionId: bubble.sessionId, bubbleId: bubble.spaceName.slice(0, MAX_ID_CHARS), botId: this.botId.slice(0, MAX_ID_CHARS), judges: true, ...settings });
    }

    /**
     * Opens a bubble's session with what Orbit says the bot hears and speaks with. When the bot does not speak (voice
     * off, universe off, no profile, a provider or key that does not work), or Orbit cannot be asked, there is no session:
     * the people waiting are told to disconnect and the bot stays text-only, as when the worker is away.
     */
    private async openSession(bubble: Bubble, settings: VoiceSettings): Promise<void> {
        let setup: Awaited<ReturnType<VoiceSettings['sessionSettings']>> = null;
        let why = 'not available';
        let providers: Record<ProviderPart, PartProvider> | undefined;
        try {
            const active = await settings.active();
            if ('reason' in active) {
                why = active.reason;
            } else {
                if (active.followUpSeconds !== undefined) this.onFollowUpSeconds?.(active.followUpSeconds);
                bubble.signature = active.signature;
                setup = await settings.sessionSettings(active);
                // Read after the keys were served: it says which ones this session runs on
                providers = active.providers;
                why = 'a provider cannot be used';
            }
        } catch {
            // The settings never throw; if they do, the bot is text-only
        }
        // The bubble ended while Orbit was being asked (the bot left, or the worker went away): nothing to open
        if (this.bubbles.get(bubble.spaceName) !== bubble) return;
        const held = this.opening.get(bubble.sessionId) ?? [];
        this.opening.delete(bubble.sessionId);
        if (!setup || !providers) {
            // Orbit only could not be asked (busy, or a moment of network): the people waiting try again shortly, as a lost connection does
            this.evictBubble(bubble.sessionId, `the bot does not speak: ${why}`, why === 'orbit');
            return;
        }
        this.rememberSession(bubble.sessionId, providers);
        // The names the hearing is asked to expect (a bot that joins later is sent as `recognition.terms`)
        const terms = this.hearingNames(bubble.spaceName);
        bubble.terms = JSON.stringify(terms);
        if (terms.length) setup.recognition = { ...setup.recognition, terms };
        // setup holds the keys: it goes into this one message and nowhere else
        if (!this.openMessage(bubble, setup)) {
            this.evictBubble(bubble.sessionId, 'worker not available');
            return;
        }
        for (const message of held) this.link.send(message);
    }

    private rememberSession(sessionId: string, providers: Record<ProviderPart, PartProvider>): void {
        this.sessions.set(sessionId, providers);
        for (const oldest of this.sessions.keys()) {
            if (this.sessions.size <= MAX_SESSIONS) break;
            this.sessions.delete(oldest);
        }
    }

    /** Sends to the worker, or holds the message when the session it is for is still waiting for Orbit. */
    private post(message: ToWorker): boolean {
        const held = this.opening.get(message.sessionId);
        if (!held) return this.link.send(message);
        if (held.length >= MAX_HELD) return false;
        held.push(message);
        return true;
    }

    private endSession(sessionId: string): void {
        // A session that was never opened has nothing to end on the worker
        if (!this.opening.delete(sessionId)) this.link.send({ type: 'session.end', sessionId });
    }

    private refuse(spaceName: string, personId: string): void {
        this.stats.refusedStart++;
        this.log(`voice: no audio connection for ${personId} (worker not available)`);
        this.game.sendDisconnect(spaceName, personId);
        this.tell(spaceName, personId, 'paused');
    }

    /** Ends a call the worker can no longer carry, and tells the person's browser so it does not wait for it. */
    private drop(call: Call, closeOnWorker: boolean): void {
        this.pathGone(call.spaceName, call.participantId);
        this.calls.delete(callKey(call.spaceName, call.participantId));
        this.sentModes.delete(callKey(call.spaceName, call.participantId));
        if (closeOnWorker) {
            this.post({ type: 'lane.close', sessionId: call.sessionId, participantId: call.participantId, epoch: call.epoch, reason: 'failed' });
        }
        this.game.sendDisconnect(call.spaceName, call.participantId);
        this.tell(call.spaceName, call.participantId, 'paused');
    }

    /**
     * The worker lost a person's connection on its own (`RECONNECT_REASONS`) while they are still here: it is opened again after a short
     * wait, the way connections come back after the worker does (`restore`), and they are told it is connecting, not paused. The game
     * itself never starts a connection twice in one visit, so without this they would stay paused until they walk out and back in.
     * False when it is not tried again (they are not here, or this visit's tries are used): the caller ends it as before.
     */
    private reconnectLater(call: Call, reason: string): boolean {
        const { spaceName, participantId } = call;
        const key = callKey(spaceName, participantId);
        const tries = this.reconnects.get(key) ?? 0;
        if (tries >= RECONNECT_DELAYS_MS.length || !this.roster.get(spaceName)?.has(participantId)) {
            this.log(`voice: the audio connection with ${participantId} in ${spaceName} ended (${reason}); voice paused for them`);
            return false;
        }
        this.pathGone(spaceName, participantId);
        this.reconnects.set(key, tries + 1);
        this.log(`voice: the audio connection with ${participantId} in ${spaceName} ended (${reason}); trying again (${tries + 1} of ${RECONNECT_DELAYS_MS.length})`);
        this.calls.delete(key);
        this.sentModes.delete(key);
        this.joined.delete(key);
        // Their browser closes its side now, so the next start is a fresh connection
        this.game.sendDisconnect(spaceName, participantId);
        this.tell(spaceName, participantId, 'connecting');
        this.lost.set(key, { spaceName, personId: participantId });
        this.clearReconnect(key);
        const timer = setTimeout(() => {
            this.reconnectTimers.delete(key);
            // Gone, started again by the game meanwhile, or waiting for the worker to come back (which restores it then)
            if (!this.lost.has(key) || this.calls.has(key) || !this.link.isUp()) return;
            this.lost.delete(key);
            this.restoreOne(spaceName, participantId);
        }, RECONNECT_DELAYS_MS[tries]);
        timer.unref?.();
        this.reconnectTimers.set(key, timer);
        return true;
    }

    private clearReconnect(key: string): void {
        const timer = this.reconnectTimers.get(key);
        if (timer) clearTimeout(timer);
        this.reconnectTimers.delete(key);
    }

    private forgetReconnects(key: string): void {
        this.clearReconnect(key);
        this.reconnects.delete(key);
    }

    // ---- from the worker ----

    handleWorkerMessage(message: FromWorker): void {
        if (message.type === 'lane.signal' || message.type === 'participant.join' || message.type === 'participant.leave') {
            const call = this.currentCall(message.sessionId, message.participantId, message.epoch);
            if (!call) {
                this.stats.staleFromWorker++;
                return;
            }
            if (message.type === 'lane.signal') {
                this.game.sendSignal(call.spaceName, call.participantId, JSON.stringify(message.signal));
            } else if (message.type === 'participant.join') {
                this.stats.connected++;
                this.joined.set(callKey(call.spaceName, call.participantId), call.epoch);
                this.tell(call.spaceName, call.participantId, 'on');
                this.onAudience?.(call.spaceName);
            } else if (message.type === 'participant.leave') {
                if (RECONNECT_REASONS.has(message.reason)) {
                    if (this.reconnectLater(call, message.reason)) return;
                } else {
                    this.log(`voice: the audio connection with ${call.participantId} in ${call.spaceName} ended (${message.reason}); voice paused for them`);
                }
                this.drop(call, false);
            }
        } else if (message.type === 'room.state') {
            const room = this.currentRoom(message.sessionId, message.epoch);
            if (!room) {
                this.stats.staleFromWorker++;
            } else if (message.state === 'connected') {
                this.stats.roomsConnected++;
                room.connected = true;
                this.tellEveryone(room.spaceName, 'on');
                this.onAudience?.(room.spaceName);
            } else {
                // The worker lost the bot's LiveKit connection, or never made it: the bot stays text-only until the game invites it again
                this.pathGone(room.spaceName);
                this.rooms.delete(room.spaceName);
                this.invitations.delete(room.spaceName);
                this.log(`voice: LiveKit audio in ${room.spaceName} ended (${message.state})`);
                this.tellEveryone(room.spaceName, 'paused');
            }
        } else if (message.type === 'session.start') {
            // What this session's worker can do: from here on a reply for one person alone can be said, to them only
            const bubble = [...this.bubbles.values()].find((b) => b.sessionId === message.sessionId);
            if (bubble) {
                bubble.keepsToOne = message.features?.includes(SAY_ONLY_FOR) === true;
                bubble.holds = message.features?.includes(PLAYBACK_VERDICT) === true;
            }
        } else if (message.type === 'user.speech_started' || message.type === 'user.partial' || message.type === 'user.retracted' || message.type === 'user.turn') {
            this.handleSpeech(message);
        } else if (message.type === 'playback.progress') {
            this.handlePlayback(message);
        } else if (message.type === 'mode.ack') {
            this.listenConfirmed(message);
        } else if (message.type === 'provider.ok' || message.type === 'provider.failed') {
            this.handleProvider(message);
        } else if (message.type === 'error') {
            this.handleWorkerError(message);
        }
    }

    /**
     * How a call to a provider went, told to Orbit for the provider that part of this session runs on. A server's own
     * provider has no health: Orbit says so and it is ignored there. A key a provider refused is fetched again for the
     * next turn, in case it was replaced. Nothing here waits for Orbit, and nothing here carries a key.
     */
    private handleProvider(message: Extract<FromWorker, { type: 'provider.ok' | 'provider.failed' }>): void {
        const provider = this.sessions.get(message.sessionId)?.[message.part];
        if (!this.settings || !provider) return;
        if (message.type === 'provider.failed' && message.rejected) {
            const bubble = [...this.bubbles.values()].find((b) => b.sessionId === message.sessionId);
            if (bubble) bubble.stale = true;
        }
        if (!provider.owner) return;
        const outcome =
            message.type === 'provider.ok'
                ? { ok: true as const }
                : { ok: false as const, ...(message.status !== undefined ? { status: message.status } : {}), ...(message.rejected ? { rejected: true } : {}) };
        this.settings.report(provider.providerId, message.part, outcome, ...(provider.keyVersion ? [provider.keyVersion] : []));
    }

    /**
     * How a reply's audio went. Only one thing is shown to people: that the voice stopped part-way because someone spoke
     * over it. A reply cut before any of it was sent, and every other ending, shows nothing.
     */
    private handlePlayback(message: Extract<FromWorker, { type: 'playback.progress' }>): void {
        const bubble = [...this.bubbles.values()].find((b) => b.sessionId === message.sessionId);
        if (!bubble) return;
        if (this.askSegments.has(message.segmentId)) return this.askPlayback(message);
        this.played.progress(message.segmentId, message.playedMs, message.totalMs, message.finished, message.reason);
        if (message.playedMs > 0) this.onHeard?.(bubble.spaceName, message.segmentId);
        if (!message.finished) return;
        this.onPlayed?.(bubble.spaceName, message.segmentId);
        // It was for one person alone and the worker could not keep it to them: that person is told why they did not hear it
        if (message.reason === 'private') {
            this.stats.keptQuiet++;
            this.onKeptQuiet?.(bubble.spaceName, message.segmentId, message.playedMs > 0);
        }
        // Not a moment of it was heard, however it ended: a reply that was counted is given back
        if (message.playedMs <= 0) {
            this.onUnplayed?.(bubble.spaceName, message.segmentId);
            return;
        }
        if (!message.interrupted || message.reason !== 'barge_in') return;
        this.stats.stoppedBySpeech++;
        this.onStopped?.(bubble.spaceName, message.segmentId);
    }

    /**
     * What the worker heard a person say. It goes back to that person and nobody else: as a private event, drawn above
     * their message box. Only a finished stretch whose every word came through can become a line, and it is the
     * person's own game that sends it (so it is theirs, in the chat, like anything they type); words that did not all
     * come through are only offered back. A result from a path the bot has since replaced never becomes a line either.
     */
    private handleSpeech(message: Extract<FromWorker, { type: 'user.speech_started' | 'user.partial' | 'user.retracted' | 'user.turn' }>): void {
        const bubble = [...this.bubbles.values()].find((b) => b.sessionId === message.sessionId);
        // The person must still be in the bubble: the words of someone who left are nobody's to see
        if (!bubble || !this.roster.get(bubble.spaceName)?.has(message.participantId)) {
            this.stats.staleFromWorker++;
            return;
        }
        const spaceName = bubble.spaceName;
        const call = this.calls.get(callKey(spaceName, message.participantId));
        const room = this.rooms.get(spaceName);
        const current = call ? call.sessionId === message.sessionId && call.epoch === message.epoch : room?.sessionId === message.sessionId && room.epoch === message.epoch;
        const to = message.participantId;
        const key = callKey(spaceName, to);
        if (message.epoch <= (this.retiredThrough.get(key) ?? -1)) {
            if (message.type === 'user.turn') this.verdict(message, false);
            this.stats.staleFromWorker++;
            return;
        }
        const id = spokenKey(spaceName, to, message.turnId);
        if (this.finished.has(id)) return;
        if (message.type === 'user.turn') this.finished.add(id);
        // Remove a withdrawn preview even when Stop or a grant change crossed it in flight.
        if (message.type === 'user.retracted') {
            if (this.live.get(key)?.turnId === message.turnId) this.live.delete(key);
            if (current) this.draft(spaceName, to, { turnId: message.turnId, state: 'retracted', text: '' });
            else this.stats.staleFromWorker++;
            return;
        }
        // A turn can cross a roster change or Stop while in flight. Check the current grant before
        // name matching, showing drafts or remembering text. Never treat a pending Keep as confirmed.
        const group = this.groupGate && this.inGroup(spaceName);
        if (!this.takesMic(spaceName, to)) {
            if (message.type === 'user.turn') {
                this.verdict(message, false);
                this.speechOver(spaceName, to);
                if (this.live.get(key)?.turnId === message.turnId) this.live.delete(key);
                if (current && group && message.text) this.onGroupDrop?.('mic_not_taken');
                this.draft(spaceName, to, { turnId: message.turnId, state: 'cleared', text: '' });
            }
            return;
        }
        // A turn that ends after a later one of the same person has already ended would be posted out of order: it is offered back instead
        let overtaken = false;
        if (current && /^\d+-\d+$/.test(message.turnId)) {
            const sequence = Number(message.turnId.split('-')[1]);
            const known = this.latest.get(key);
            const newest = known?.epoch === message.epoch ? known : { epoch: message.epoch, sequence, finished: -1 };
            const older = newest.sequence > sequence;
            // Words still coming in for an earlier turn never take the place of the later turn's preview
            if (older && message.type !== 'user.turn') return;
            if (message.type === 'user.turn') {
                overtaken = newest.finished > sequence;
                if (message.outcome !== 'cleared' && message.text) newest.finished = Math.max(newest.finished, sequence);
            }
            newest.sequence = Math.max(newest.sequence, sequence);
            this.latest.set(key, newest);
        }
        // Someone is speaking to the bot: what it was about to say can wait, and what it is saying has been stopped by the worker
        if (current && (message.type === 'user.speech_started' || message.type === 'user.turn')) this.voiceAt.set(spaceName, Date.now());
        if (current && message.type === 'user.speech_started') {
            this.turnStarts.set(id, Date.now());
            for (const oldest of this.turnStarts.keys()) {
                if (this.turnStarts.size <= MAX_SPOKEN) break;
                this.turnStarts.delete(oldest);
            }
            this.heardAt.set(spaceName, performance.now());
            this.talkingIn(spaceName).add(to);
            if (group) this.onSpoke?.(spaceName, to);
        } else if (message.type === 'user.turn') {
            this.speechOver(spaceName, to);
        }
        const preview = this.live.get(key)?.turnId === message.turnId;
        if (message.type === 'user.turn' && preview) this.live.delete(key);
        if (message.type === 'user.speech_started') {
            if (!current) this.stats.staleFromWorker++;
        } else if (message.type === 'user.partial') {
            if (!current) {
                this.stats.staleFromWorker++;
            } else if (this.hears && !this.hears(spaceName, to, message.text)) {
                // A revision can take back a name. Do not offer its earlier preview on disconnect.
                if (this.live.get(key)?.turnId === message.turnId) {
                    this.live.delete(key);
                    this.draft(spaceName, to, { turnId: message.turnId, state: 'retracted', text: '' });
                }
            } else {
                this.live.set(callKey(spaceName, to), { spaceName, personId: to, turnId: message.turnId, text: message.text });
                this.draft(spaceName, to, { turnId: message.turnId, state: 'live', text: message.text });
            }
        } else if (message.outcome === 'cleared' || !message.text) {
            // Nothing will ever be sent of it: a reply held for it goes on
            this.verdict(message, false);
            // Sound in a group with no words the bot can use is not for it either: it counts against the daily listening (#1859)
            if (current && this.inGroup(spaceName)) this.listening?.add(message.audioMs);
            this.draft(spaceName, to, { turnId: message.turnId, state: 'cleared', text: '' });
        } else if (message.outcome === 'final' && current && !overtaken && this.played.echo(spaceName, message.text, this.turnStarts.get(id))) {
            // The bot's own voice, heard back: nobody's line, and never a stop
            if (this.inGroup(spaceName)) this.listening?.add(message.audioMs);
            this.setAside(spaceName, message);
        } else if (message.outcome === 'final' && current && !overtaken && this.takeAnswer(spaceName, message, preview)) {
            // A yes or no to a line that waits: read before the check of who a line is for, which would take "yes, Sam" as a new request
        } else if (message.outcome === 'final' && current && !overtaken && this.takeWords(spaceName, message)) {
            // A line read by its words: "go ahead", "keep going", or a small word while the bot has the floor
        } else if (current && this.stops(spaceName, message) && this.hears && !this.hears(spaceName, to, message.text)) {
            // A stop is taken with or without the name; without it, it is not a line for the bot to answer
            this.notAddressed(spaceName, message, current && this.inGroup(spaceName));
        } else if (this.hears && !this.hears(spaceName, to, message.text)) {
            this.notAddressed(spaceName, message, current && this.inGroup(spaceName));
        } else if (message.outcome === 'final' && current && !overtaken) {
            const check = this.startCheck(spaceName, message, message.text);
            void this.decide(check, message, message.text, preview);
        } else {
            // Lost, finished on a path that has since been replaced, or overtaken by a later turn: offered back, never sent
            this.verdict(message, false);
            this.stats.staleFromWorker += message.outcome === 'final' ? 1 : 0;
            this.remember(spaceName, to, message.turnId, message.text);
            this.draft(spaceName, to, { turnId: message.turnId, state: 'lost', text: message.text, reason: message.outcome === 'final' ? 'path' : message.reason });
        }
    }

    /** Tells a worker that holds replies whether this line was for the bot: what it held for it stops, or goes on. */
    private verdict(turn: { sessionId: string; turnId: string }, stop: boolean): void {
        const { sessionId, turnId } = turn;
        if (![...this.bubbles.values()].some((bubble) => bubble.sessionId === sessionId && bubble.holds)) return;
        this.post({ type: 'playback.verdict', sessionId, turnId, verdict: stop ? 'stop' : 'go_on' });
    }

    private speechOver(spaceName: string, personId: string): void {
        if (this.talking.get(spaceName)?.delete(personId)) this.heardAt.set(spaceName, performance.now());
    }

    /** A line went to the bot: a reply that waits is dropped for it. One that is only a stop asks nothing of the bot. */
    private lineToBot(spaceName: string, text: string): void {
        this.lineAt.set(spaceName, performance.now());
        if (!isStopLine(this.botName, text)) this.askedAt.set(spaceName, Date.now());
    }

    /** A stop said as the whole line stops the reply at once, before anything is asked about it. True when it is one. */
    private stops(spaceName: string, message: Extract<FromWorker, { type: 'user.turn' }>): boolean {
        if (message.outcome !== 'final' || !isStopLine(this.botName, message.text!)) return false;
        this.verdict(message, true);
        this.lineAt.set(spaceName, performance.now());
        return true;
    }

    /** A line that goes nowhere: not sent, and a reply held for it goes on. */
    private setAside(spaceName: string, message: FinishedSpeech): void {
        this.verdict(message, false);
        this.draft(spaceName, message.participantId, { turnId: message.turnId, state: 'cleared', text: '' });
    }

    /**
     * "Go ahead", "keep going" and the small words, each as the whole line. Never while something waits for approval: the
     * line is then handled like any other, and none of these approves anything.
     */
    private takeWords(spaceName: string, message: FinishedSpeech): boolean {
        const to = message.participantId;
        const text = message.text!;
        if (this.actionAskStands(spaceName, to)) return false;
        if (isGoAhead(this.botName, text) && this.onGoAhead?.(spaceName)) {
            this.setAside(spaceName, message);
            return true;
        }
        if (isKeepGoing(this.botName, text)) {
            const kept = this.played.rest(spaceName, this.askedAt.get(spaceName) ?? 0);
            // While it is still being said, or held, "go on" is only that
            if ((kept && this.onKeepGoing?.(spaceName, kept.segmentId, kept.rest)) || this.replyBusy(spaceName)) {
                this.setAside(spaceName, message);
                return true;
            }
        }
        // After the bot asked something, "yeah" may be its answer
        if (isSmallTalk(text) && this.replyBusy(spaceName) && !this.replyFacts?.(spaceName, to).askedQuestion && !this.played.asks(spaceName)) {
            // Said in a group, it counts against the daily listening like other talk that is not for the bot (#1859)
            if (this.inGroup(spaceName)) this.listening?.add(message.audioMs);
            this.setAside(spaceName, message);
            return true;
        }
        return false;
    }

    private startCheck(spaceName: string, message: FinishedSpeech, text: string): SpeechCheck {
        const to = message.participantId;
        let finish!: () => void;
        const done = new Promise<void>((resolve) => { finish = resolve; });
        const check: SpeechCheck = {
            spaceName, participantId: to, sessionId: message.sessionId, epoch: message.epoch, turnId: message.turnId,
            speakerUuid: this.roster.get(spaceName)!.get(to)!.uuid, text, heardAt: Date.now(), abort: new AbortController(), done, finish,
        };
        this.checking.set(spokenKey(spaceName, to, message.turnId), check);
        return check;
    }

    private withdrawMic(spaceName: string, personId: string): void {
        this.cancelChecks(spaceName, personId);
        const key = callKey(spaceName, personId);
        this.talking.get(spaceName)?.delete(personId);
        const preview = this.live.get(key);
        if (!preview) return;
        this.live.delete(key);
        this.finished.add(spokenKey(spaceName, personId, preview.turnId));
        this.draft(spaceName, personId, { turnId: preview.turnId, state: 'cleared', text: '' });
    }

    private takesMic(spaceName: string, personId: string): boolean {
        return modeTakesMic(this.modeOf(spaceName, personId))
            && !(this.groupGate && this.inGroup(spaceName) && this.listenRequests.has(callKey(spaceName, personId)));
    }

    private notAddressed(spaceName: string, message: FinishedSpeech, charge: boolean): void {
        this.stats.unaddressed++;
        const personId = message.participantId;
        if (message.text) this.noteOtherTalk(spaceName, spokenKey(spaceName, personId, message.turnId));
        if (charge) {
            if (this.groupGate) {
                this.onGroupDrop?.('not_addressed');
                if (this.likelyMissed(spaceName, personId, message.text ?? '')) {
                    this.listenReasons.set(callKey(spaceName, personId), 'not_addressed');
                    this.retell(spaceName, personId);
                }
            }
            this.listening?.add(message.audioMs);
        }
        this.setAside(spaceName, message);
    }

    private currentSpeech(check: SpeechCheck): boolean {
        const { spaceName, sessionId, participantId, epoch } = check;
        const person = this.roster.get(spaceName)?.get(participantId);
        if (check.abort.signal.aborted || !person || person.uuid !== check.speakerUuid || this.bubbles.get(spaceName)?.sessionId !== sessionId) return false;
        const path = this.calls.get(callKey(spaceName, participantId)) ?? this.rooms.get(spaceName);
        return path?.sessionId === sessionId && path.epoch === epoch && this.takesMic(spaceName, participantId);
    }

    private cancelCheck(check: SpeechCheck): void {
        const { spaceName, participantId, turnId } = check;
        const id = spokenKey(spaceName, participantId, turnId);
        if (this.checking.get(id) !== check) return;
        this.endCheck(id, check);
        check.abort.abort();
        this.onAddressDecision?.('cancelled');
        this.verdict(check, false);
        this.draft(spaceName, participantId, { turnId, state: 'cleared', text: '' });
    }

    private endCheck(id: string, check: SpeechCheck): void {
        this.checking.delete(id);
        check.finish();
    }

    /** The same person's turns still being decided that were said before this one. */
    private earlierChecks(check: SpeechCheck): SpeechCheck[] {
        const earlier: SpeechCheck[] = [];
        for (const other of this.checking.values()) {
            if (other === check) break;
            if (other.spaceName === check.spaceName && other.participantId === check.participantId) earlier.push(other);
        }
        return earlier;
    }

    /**
     * Takes a review out of memory, its timers and any question about it with it. Nothing is told about it to the person here.
     * `mark`: tell their game which of the others a spoken yes now sends (not when they are all going).
     */
    private dropReview(id: string, mark = true): SpeechReview | undefined {
        const review = this.reviews.get(id);
        if (!review) return undefined;
        clearTimeout(review.timer);
        clearTimeout(review.askTimer);
        this.reviews.delete(id);
        const key = callKey(review.spaceName, review.participantId);
        if (this.asked.get(key)?.reviewId === id) this.endAsk(key);
        if (mark) this.markVoiceTarget(review.spaceName, review.participantId);
        return review;
    }

    private cancelChecks(spaceName?: string, personId?: string): void {
        const matches = (check: SpeechCheck) => (spaceName === undefined || spaceName === check.spaceName)
            && (personId === undefined || personId === check.participantId);
        for (const check of this.checking.values()) if (matches(check)) this.cancelCheck(check);
        for (const [id, review] of [...this.reviews]) {
            if (!matches(review)) continue;
            this.dropReview(id, false);
            review.abort.abort();
            this.draft(review.spaceName, review.participantId, { turnId: review.turnId, state: 'cleared', text: '' });
        }
    }

    /**
     * The audio path under these lines is going, or being opened again. A finished line still being judged, or one they chose to
     * send while access is asked again, is offered back to whoever said it: never sent by itself, and never just gone. Lines
     * that still wait for a yes end as with `cancelChecks`.
     */
    private pathGone(spaceName?: string, personId?: string): void {
        for (const [id, check] of [...this.checking]) {
            const { participantId, turnId, text } = check;
            if ((spaceName !== undefined && spaceName !== check.spaceName) || (personId !== undefined && personId !== participantId)) continue;
            // Their own words go back to them and to nobody who has their place by now
            if (this.roster.get(check.spaceName)?.get(participantId)?.uuid !== check.speakerUuid) continue;
            this.endCheck(id, check);
            check.abort.abort();
            this.onAddressDecision?.('cancelled');
            this.remember(check.spaceName, participantId, turnId, text);
            this.draft(check.spaceName, participantId, { turnId, state: 'lost', text, reason: 'path' });
        }
        for (const [id, review] of [...this.reviews]) {
            const { participantId, turnId, text } = review;
            if (!review.confirming || (spaceName !== undefined && spaceName !== review.spaceName) || (personId !== undefined && personId !== participantId)) continue;
            if (this.roster.get(review.spaceName)?.get(participantId)?.uuid !== review.speakerUuid) continue;
            this.dropReview(id, false);
            review.abort.abort();
            this.remember(review.spaceName, participantId, turnId, text, true);
            this.draft(review.spaceName, participantId, { turnId, state: 'lost', text, reason: 'path' });
        }
        this.cancelChecks(spaceName, personId);
    }

    // ---- a line that waits because the check was not sure it was for the bot ----

    /** Their game says whether they can see the card of their own waiting line. */
    private cardSeen(spaceName: string, person: SpaceUser, turnId: string, inView: boolean): void {
        if (turnId.length > MAX_ID_CHARS) return;
        const review = this.reviews.get(spokenKey(spaceName, person.spaceUserId, turnId));
        if (review && review.speakerUuid === person.uuid) review.cardInView = inView;
    }

    /** Their microphone stopped: a line that waits for their yes is gone with it. */
    micStopped(spaceName: string, personId: string): void {
        for (const [id, review] of [...this.reviews]) {
            if (review.spaceName !== spaceName || review.participantId !== personId) continue;
            this.dropReview(id, false);
            review.abort.abort();
            this.draft(spaceName, personId, { turnId: review.turnId, state: 'cleared', text: '' });
        }
        this.endAsk(callKey(spaceName, personId));
    }

    private waitingFor(spaceName: string, personId: string): SpeechReview[] {
        const uuid = this.roster.get(spaceName)?.get(personId)?.uuid;
        return [...this.reviews.values()].filter(
            (review) => review.spaceName === spaceName && review.participantId === personId && review.speakerUuid === uuid && !review.confirming
        );
    }

    /**
     * The one line a spoken "name, yes" sends. Nothing is guessed between two, except that while the check is down a newer
     * line that starts with the name is the one meant, so a yes always works without hands.
     */
    private voiceTarget(waiting: readonly SpeechReview[]): SpeechReview | undefined {
        const byVoice = waiting.filter((review) => !review.botAsks);
        const namedWhileDown = byVoice.filter((review) => review.reason !== 'uncertain' && review.opensWithName);
        return namedWhileDown.at(-1) ?? (byVoice.length === 1 ? byVoice[0] : undefined);
    }

    /**
     * The bot has just replied to them (`player`: the number the game knows them by). If it asked something, the lines that
     * already wait can't be sent by a yes any more: the yes is the answer to the bot, and their card says so no longer.
     */
    botReplied(spaceName: string, player: number, askedQuestion: boolean): void {
        const people = new Set<string>();
        for (const review of this.reviews.values()) {
            if (review.spaceName !== spaceName || this.playerIdOf?.(review.participantId) !== player) continue;
            review.botAsks = askedQuestion;
            people.add(review.participantId);
        }
        for (const personId of people) {
            if (askedQuestion) this.endAsk(callKey(spaceName, personId));
            this.markVoiceTarget(spaceName, personId);
        }
    }

    /** Draws the waiting lines that are new, or that a spoken yes now does or no longer sends. */
    private markVoiceTarget(spaceName: string, personId: string): void {
        const waiting = this.waitingFor(spaceName, personId);
        const target = this.voiceTarget(waiting);
        for (const review of waiting) {
            const byVoice = review === target;
            if (review.byVoice === byVoice) continue;
            review.byVoice = byVoice;
            this.draft(spaceName, personId, {
                turnId: review.turnId, state: 'review', text: review.text, byVoice,
                reason: review.reason === 'uncertain' ? 'uncertain' : 'unavailable',
            });
        }
    }

    /**
     * A yes or no to a line that waits. True: the line said was that answer (or a sound while one is awaited), and goes
     * nowhere else. A yes only says the waiting line was for the bot: it approves nothing.
     */
    private takeAnswer(spaceName: string, message: FinishedSpeech, preview: boolean): boolean {
        const to = message.participantId;
        const key = callKey(spaceName, to);
        const text = message.text!;
        const all = this.waitingFor(spaceName, to);
        // A yes after the bot's own question is for that question, not for a line that waited before it
        const waiting = all.filter((review) => !review.botAsks);
        const asked = this.asked.get(key);
        if (!waiting.length && !asked && !this.answeredByVoice.has(key)) return false;
        if (this.actionAskStands(spaceName, to)) {
            this.endAsk(key);
            return false;
        }
        const startedAt = this.turnStarts.get(spokenKey(spaceName, to, message.turnId)) ?? Date.now();
        const consume = () => {
            this.setAside(spaceName, message);
            return true;
        };
        // A yes that sends a line is for the bot: the reply stops for it (see sendReview)
        const taken = () => {
            this.draft(spaceName, to, { turnId: message.turnId, state: 'cleared', text: '' });
            return true;
        };
        const named = namedAnswer(this.botName, text);
        if (named) {
            if (!waiting.length && all.length) return false;
            if (!waiting.length) {
                return !named.rest && Date.now() - (this.answeredByVoice.get(key) ?? -Infinity) < SAME_ANSWER_MS && consume();
            }
            // While its card can be seen; otherwise as long as the sign for it shows
            const open = (review: SpeechReview) => review.cardInView === true || startedAt - review.heardAt <= VOICE_SIGN_MS;
            const target = this.voiceTarget(waiting);
            // Two wait and nothing says which: the name alone picks neither, and more words go on as any line
            if (!target) return !named.rest && waiting.some(open) && consume();
            if (!open(target)) return false;
            const id = spokenKey(spaceName, to, target.turnId);
            if (named.answer === 'no') {
                this.onAddressDecision?.('answered_no');
                this.discardReview(id, target);
                return consume();
            }
            this.onAddressDecision?.('answered_yes');
            this.answeredByVoice.set(key, Date.now());
            const sent = this.sendReview(target, 'voice', message);
            if (!named.rest) return taken();
            const rest = { ...message, text: named.rest };
            void this.decide(this.startCheck(spaceName, rest, named.rest), rest, named.rest, preview, { after: sent, said: text });
            return true;
        }
        if (!asked) return false;
        // Only what began after the question did, and no later than six seconds after it ended
        if (startedAt < asked.askedAt || (asked.finishedAt !== undefined && startedAt - asked.finishedAt > ANSWER_MS)) return false;
        // The question itself, heard back
        if (isAskLine(text)) return consume();
        const answer = plainAnswer(text);
        if (answer === 'filler') return consume();
        this.endAsk(key);
        const review = this.reviews.get(asked.reviewId);
        if (!answer || !review || review.confirming) return false;
        if (answer === 'no') {
            this.onAddressDecision?.('answered_no');
            this.discardReview(asked.reviewId, review);
            return consume();
        }
        // After other talk a plain yes may be a friend's: the line stays, for the name or a tap
        if (this.otherTalkSince(spaceName, asked.reviewId, Date.now() - OTHER_TALK_MS)) return consume();
        this.onAddressDecision?.('answered_yes');
        this.answeredByVoice.set(key, Date.now());
        void this.sendReview(review, 'voice', message);
        return taken();
    }

    private discardReview(id: string, review: SpeechReview): void {
        this.dropReview(id);
        review.abort.abort();
        this.draft(review.spaceName, review.participantId, { turnId: review.turnId, state: 'cleared', text: '' });
    }

    private noteOtherTalk(spaceName: string, id: string): void {
        const recent = (this.otherTalk.get(spaceName) ?? []).filter((talk) => Date.now() - talk.at < OTHER_TALK_MS);
        recent.push({ at: Date.now(), id });
        this.otherTalk.set(spaceName, recent);
    }

    private otherTalkSince(spaceName: string, except: string, since: number): boolean {
        return (this.otherTalk.get(spaceName) ?? []).some((talk) => talk.at >= since && talk.id !== except);
    }

    /** Waits for a quiet moment to ask about a line the person can't see, when they seem to be waiting for the bot. */
    private scheduleAsk(review: SpeechReview): void {
        const { spaceName, participantId, turnId } = review;
        const id = spokenKey(spaceName, participantId, turnId);
        const waitingForBot = review.namesBot || (review.secondsSinceReply !== null && review.secondsSinceReply <= ASK_AFTER_REPLY_S);
        if (review.reason !== 'uncertain' || !waitingForBot || this.reviews.get(id) !== review) return;
        const quietIn = (this.voiceAt.get(spaceName) ?? 0) + ASK_QUIET_MS - Date.now();
        const wait = Math.max(quietIn, this.someoneSpeaking(spaceName) ? 500 : 0, 0);
        if (Date.now() + wait - review.heardAt > ASK_WITHIN_MS) return;
        review.askTimer = setTimeout(() => {
            if (this.reviews.get(id) !== review) return;
            if (this.someoneSpeaking(spaceName) || Date.now() - (this.voiceAt.get(spaceName) ?? 0) < ASK_QUIET_MS) return this.scheduleAsk(review);
            void this.ask(review);
        }, wait);
        review.askTimer.unref?.();
    }

    private mayAsk(review: SpeechReview): boolean {
        const { spaceName, participantId: to } = review;
        return this.reviews.get(spokenKey(spaceName, to, review.turnId)) === review
            && !review.confirming
            // No word from their game about the card: nothing is asked
            && review.cardInView === false
            // With other players here everyone would hear it
            && this.roster.get(spaceName)?.size === 1
            && this.waitingFor(spaceName, to).length === 1
            && !review.botAsks
            // Friends were just talking: the sign only
            && !this.otherTalkSince(spaceName, spokenKey(spaceName, to, review.turnId), Date.now() - OTHER_TALK_MS)
            && this.currentSpeech(review)
            && this.modeOf(spaceName, to) === 'talk'
            && !this.crowded(spaceName)
            && !this.speakingTo(spaceName, to)
            && !this.actionAskStands(spaceName, to)
            && !this.someoneSpeaking(spaceName)
            && Date.now() - (this.voiceAt.get(spaceName) ?? 0) >= ASK_QUIET_MS
            && Date.now() - review.heardAt <= ASK_WITHIN_MS;
    }

    /** "Was that for me?", to them alone and never with the words heard. It counts as one spoken reply, like the bot's hello. */
    private async ask(review: SpeechReview): Promise<void> {
        const { spaceName, participantId: to } = review;
        if (review.asked || Date.now() - (this.lastAsked.get(spaceName) ?? -Infinity) < ASK_AGAIN_MS || !this.mayAsk(review)) return;
        review.asked = true;
        const player = this.playerIdOf?.(to) ?? 0;
        const segmentId = `voice-ask-${randomUUID()}${player ? `-player-${player}` : ''}`;
        const turn: SpeechTurn = { turnId: segmentId, ...(player ? { playerId: player } : {}) };
        if (this.beforeSpeaking) {
            let decision: TurnDecision;
            try {
                decision = await this.beforeSpeaking(spaceName, turn);
            } catch {
                return;
            }
            // The answer took a moment: everything is looked at again
            if (decision.action !== 'speak' || !this.mayAsk(review)) return this.unspoken(spaceName, turn);
        }
        const key = callKey(spaceName, to);
        this.askSegments.set(segmentId, { spaceName, turn });
        if (!this.say(spaceName, segmentId, askLine(review.text), ASK_MAX_MS, to)) {
            this.askSegments.delete(segmentId);
            return this.unspoken(spaceName, turn);
        }
        this.lastAsked.set(spaceName, Date.now());
        const asked: Asked = { reviewId: spokenKey(spaceName, to, review.turnId), segmentId, spaceName, personId: to, askedAt: Date.now() };
        // A worker that never says it ended must not leave the question open
        asked.timer = setTimeout(() => this.endAsk(key), ASK_MAX_MS + ANSWER_MS);
        asked.timer.unref?.();
        this.asked.set(key, asked);
        this.onAddressDecision?.('asked_aloud');
    }

    private askPlayback(message: Extract<FromWorker, { type: 'playback.progress' }>): void {
        const sent = this.askSegments.get(message.segmentId)!;
        if (message.playedMs > 0) sent.heard = true;
        if (!message.finished) return;
        this.askSegments.delete(message.segmentId);
        const found = [...this.asked].find(([, asked]) => asked.segmentId === message.segmentId);
        if (message.playedMs <= 0) {
            this.unspoken(sent.spaceName, sent.turn);
            if (found) this.endAsk(found[0]);
            return;
        }
        if (!found) return;
        const [key, asked] = found;
        asked.finishedAt = Date.now();
        clearTimeout(asked.timer);
        asked.timer = setTimeout(() => this.askExpired(key, asked), ANSWER_MS);
        asked.timer.unref?.();
    }

    /** A bubble's audio session ended: a question of ours it had not played any of will never be heard, so it is not counted. */
    private sessionEnded(spaceName: string): void {
        for (const [segmentId, sent] of [...this.askSegments]) {
            if (sent.spaceName !== spaceName) continue;
            this.askSegments.delete(segmentId);
            if (!sent.heard) this.unspoken(spaceName, sent.turn);
        }
        this.onSessionEnded?.(spaceName);
    }

    /** No answer: the line is dropped, and not asked about again. */
    private askExpired(key: string, asked: Asked): void {
        if (this.asked.get(key) !== asked) return;
        // Something begun in time is still being said: its words decide
        if (this.talking.get(asked.spaceName)?.has(asked.personId) && Date.now() - asked.finishedAt! < 30_000) {
            asked.timer = setTimeout(() => this.askExpired(key, asked), 500);
            asked.timer.unref?.();
            return;
        }
        this.asked.delete(key);
        const review = this.reviews.get(asked.reviewId);
        if (review && !review.confirming) this.discardReview(asked.reviewId, review);
    }

    private endAsk(key: string): void {
        clearTimeout(this.asked.get(key)?.timer);
        this.asked.delete(key);
    }

    private async readSideTalkCheck(): Promise<boolean> {
        const settings = this.settings!;
        const last = settings.lastSideTalkCheck?.() ?? this.lastSideTalkCheck;
        const asked = (async () => (settings.sideTalkCheck ? settings.sideTalkCheck() : (await settings.active()).sideTalkCheck))().catch(() => undefined);
        // A bot that answered everything a moment ago does not hold its lines for a slow Orbit
        let timer: ReturnType<typeof setTimeout> | undefined;
        const value = last === false
            ? await Promise.race([asked, new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), SIDE_TALK_WAIT_MS); timer.unref?.(); })])
            : await asked;
        clearTimeout(timer);
        if (value !== undefined) this.lastSideTalkCheck = value;
        // What Orbit said last still holds when it can't be asked. Never heard from: a check that is down, so the line is asked about
        // (the check itself says when none is in use, and the line goes on as before)
        return value ?? last ?? true;
    }

    /** Access and attention are checked again after each wait. An old result never completes a new turn. */
    private async decide(check: SpeechCheck, message: FinishedSpeech, text: string, preview: boolean, yes?: SaidAfterYes): Promise<void> {
        const { spaceName, participantId: to, turnId } = check;
        const key = callKey(spaceName, to);
        const id = spokenKey(spaceName, to, turnId);
        const group = this.inGroup(spaceName);
        const eligible = () => {
            if (this.checking.get(id) !== check) return false;
            // What followed "name, yes" was said to the bot
            if (this.currentSpeech(check) && (yes || !this.hears || this.hears(spaceName, to, text, check.heardAt))) return true;
            this.cancelCheck(check);
            return false;
        };
        const denied = () => {
            if (this.checking.get(id) !== check) return;
            this.endCheck(id, check);
            this.onAddressDecision?.('access_denied');
            this.verdict(check, false);
            this.draft(spaceName, to, { turnId, state: 'cleared', text: '' });
        };
        try {
            // A preview that is already in front of the person stays there while the access check and the decision run: it never vanishes and
            // never claims the line was sent. While the check of who it is for runs it says so, quieter and with no caret ("checking"). No words
            // are sent in this event: nothing of the line leaves before access is known. With no preview only the turn is held open, so a line
            // typed meanwhile still wins.
            let held = false;
            const hold = () => {
                if (held || preview) return;
                held = true;
                this.draft(spaceName, to, { turnId, state: 'retracted', text: '' });
            };
            if (yes) {
                // The line that waited is posted first
                hold();
                await yes.after;
                if (!eligible()) return;
            }
            let access = this.canPostSpeech(spaceName, to);
            if (access instanceof Promise) {
                // Even a final with no live preview must yield to a typed send during the wait.
                hold();
                access = await access;
                if (!eligible()) return;
            }
            if (!access) return denied();
            let decision: AddressDecision;
            const stop = standaloneStop(text);
            // Asked for one person too: others in the same room or car can be heard through their microphone without being in the game
            let asks = false;
            if (!stop) {
                const chosen = this.sideTalkCheck();
                if (chosen instanceof Promise) {
                    hold();
                    asks = await chosen;
                    if (!eligible()) return;
                    // Asked again after the wait, whether or not this bot checks: chat access may have been taken away meanwhile
                    const accessNow = this.canPostSpeech(spaceName, to);
                    if (!(accessNow instanceof Promise ? await accessNow : accessNow)) return denied();
                    if (!eligible()) return;
                } else asks = chosen;
            }
            const facts = this.replyFacts?.(spaceName, to);
            const said = yes?.said ?? text;
            if (!asks) decision = { outcome: 'send', reason: 'addressed' };
            else {
                const input: AddressInput = {
                    line: said, brickName: this.botName, people: this.roster.get(spaceName)!.size,
                    askedQuestion: facts?.askedQuestion ?? false, secondsSinceReply: facts?.secondsSinceReply ?? null,
                };
                let waited = false;
                try {
                    const result = this.checkAddressed(input, check.abort.signal);
                    if (result instanceof Promise) {
                        waited = true;
                        if (preview) this.draft(spaceName, to, { turnId, state: 'checking', text: '' });
                        else hold();
                        decision = await result;
                    } else decision = result;
                } catch {
                    decision = { outcome: 'review', reason: 'unavailable' };
                }
                if (waited) {
                    if (!eligible()) return;
                    const accessNow = this.canPostSpeech(spaceName, to);
                    if (!(accessNow instanceof Promise ? await accessNow : accessNow)) return denied();
                    if (!eligible()) return;
                }
            }
            // A turn is posted after the ones said before it, however long their decision takes
            const earlier = this.earlierChecks(check);
            if (earlier.length) {
                hold();
                await Promise.all(earlier.map((other) => other.done));
                if (!eligible()) return;
                const accessNow = this.canPostSpeech(spaceName, to);
                if (!(accessNow instanceof Promise ? await accessNow : accessNow)) return denied();
                if (!eligible()) return;
            }
            this.endCheck(id, check);
            this.onAddressDecision?.(stop ? 'standalone_stop' : !asks ? 'not_checked' : decision.reason);
            if (decision.outcome === 'clear') return this.notAddressed(spaceName, message, group);
            // Unsure, late or down never sends by itself: the speaker is asked. Only "there is no check in use" sends as before (NO_DECISION).
            if (decision.outcome === 'review' && !NO_DECISION.has(decision.reason)) {
                const timer = setTimeout(() => {
                    const old = this.dropReview(id);
                    if (!old) return;
                    old.abort.abort();
                    this.draft(old.spaceName, old.participantId, { turnId: old.turnId, state: 'cleared', text: '' });
                }, REVIEW_TTL_MS);
                timer.unref?.();
                const review: SpeechReview = {
                    ...check, text, confirming: false, timer, reason: decision.reason,
                    namesBot: namesBot(this.botName, said), opensWithName: opensWithName(this.botName, said),
                    secondsSinceReply: facts?.secondsSinceReply ?? null,
                };
                this.reviews.set(id, review);
                // Not sent unless they say yes: meanwhile a reply held for it goes on
                this.verdict(check, false);
                this.noteOtherTalk(spaceName, id);
                if (this.reviews.size > MAX_SPOKEN) {
                    const oldest = this.reviews.keys().next().value;
                    const old = oldest === undefined ? undefined : this.dropReview(oldest);
                    if (old) {
                        old.abort.abort();
                        this.draft(old.spaceName, old.participantId, { turnId: old.turnId, state: 'cleared', text: '' });
                    }
                }
                this.markVoiceTarget(spaceName, to);
                this.scheduleAsk(review);
                return;
            }
            if (this.listenReasons.get(key) === 'not_addressed') {
                this.listenReasons.delete(key);
                this.retell(spaceName, to);
            }
            this.verdict(check, true);
            this.lineToBot(spaceName, text);
            this.remember(spaceName, to, turnId, text, !!yes, check.heardAt);
            this.draft(spaceName, to, { turnId, state: 'final', text });
        } catch {
            denied();
        }
    }

    /** A private Send is fresh intent for this one exact turn, even after the follow-up expired. */
    private async answerReview(spaceName: string, person: SpaceUser, turnId: string, confirm: boolean): Promise<void> {
        const to = person.spaceUserId;
        if (turnId.length > MAX_ID_CHARS) return;
        const id = spokenKey(spaceName, to, turnId);
        const review = this.reviews.get(id);
        if (!review || review.speakerUuid !== person.uuid) {
            if (confirm) this.draft(spaceName, to, { turnId, state: 'cleared', text: '' });
            return;
        }
        if (!confirm) {
            this.dropReview(id);
            review.abort.abort();
            return;
        }
        if (!review.confirming) await this.sendReview(review);
    }

    /** Posts a line that waited, after access is checked again. `by`: they said yes out loud, so their game has not been tapped. */
    private async sendReview(review: SpeechReview, by?: 'voice', answer?: FinishedSpeech): Promise<void> {
        const { spaceName, participantId: to, turnId } = review;
        const id = spokenKey(spaceName, to, turnId);
        review.confirming = true;
        // They chose to send it, so it no longer expires. The access check has its own time limit, and every way out drops it.
        clearTimeout(review.timer);
        clearTimeout(review.askTimer);
        const key = callKey(spaceName, to);
        if (this.asked.get(key)?.reviewId === id) this.endAsk(key);
        let allowed = false;
        try {
            allowed = this.currentSpeech(review) && await this.canPostSpeech(spaceName, to);
        } catch {
            // Access unavailable: keep this line private.
        }
        if (this.reviews.get(id) !== review) {
            if (answer) this.verdict(answer, false);
            return;
        }
        this.dropReview(id);
        if (!allowed || !this.currentSpeech(review)) {
            if (answer) this.verdict(answer, false);
            this.draft(spaceName, to, { turnId, state: 'cleared', text: '' });
            return;
        }
        // The line goes to the bot now, so what is being said over it stops: the one it was heard over, or the yes was
        this.verdict(review, true);
        if (answer) this.verdict(answer, true);
        this.lineToBot(spaceName, review.text);
        this.remember(spaceName, to, turnId, review.text, true);
        this.draft(spaceName, to, { turnId, state: 'confirmed', text: '', ...(by ? { reason: by } : {}) });
    }

    private draft(spaceName: string, personId: string, draft: VoiceDraft): void {
        this.stats.drafts++;
        this.game.sendDraft(spaceName, personId, draft);
    }

    private remember(spaceName: string, personId: string, turnId: string, text: string, reviewed = false, heardAt?: number): void {
        this.spoken.set(spokenKey(spaceName, personId, turnId), { text: text.trim(), used: false, reviewed, heardAt });
        for (const oldest of this.spoken.keys()) {
            if (this.spoken.size <= MAX_SPOKEN) break;
            this.spoken.delete(oldest);
        }
    }

    /** When a line the bot posted by itself arrived: it was for the bot as of then. Unset for one offered back and sent later. */
    spokenHeardAt(spaceName: string, personId: string, turnId: string): number | undefined {
        return this.spoken.get(spokenKey(spaceName, personId, turnId))?.heardAt;
    }

    /**
     * A chat line that says it was spoken to this bot. It is taken as a request once, and only when the bot did hear
     * those words from that person: anything else (a turn it never heard, the same turn again, other words) is just
     * an ordinary line from them.
     */
    acceptSpoken(spaceName: string, personId: string, turnId: string, text: string): 'new' | 'reviewed' | 'duplicate' | 'unknown' {
        const heard = this.spoken.get(spokenKey(spaceName, personId, turnId));
        if (!heard || heard.text !== text.trim()) return 'unknown';
        if (heard.used) return 'duplicate';
        heard.used = true;
        return heard.reviewed ? 'reviewed' : 'new';
    }

    private handleWorkerError(message: Extract<FromWorker, { type: 'error' }>): void {
        if (message.participantId !== undefined && message.epoch !== undefined) {
            // The worker refused this connection (for example, no room for it): the bot stays text-only
            const call = this.currentCall(message.sessionId, message.participantId, message.epoch);
            if (call && message.code === 'at_capacity') {
                this.drop(call, false);
                this.onTurnedAway?.(call.spaceName, 'connection');
            } else if (!call) this.stats.staleFromWorker++;
        } else if (message.epoch !== undefined) {
            // About the room (no person is named)
            const room = this.currentRoom(message.sessionId, message.epoch);
            if (room && message.code === 'at_capacity') {
                this.pathGone(room.spaceName);
                this.rooms.delete(room.spaceName);
                this.invitations.delete(room.spaceName);
                this.log(`voice: no LiveKit audio in ${room.spaceName} (worker is full)`);
                this.tellEveryone(room.spaceName, 'paused');
                this.onTurnedAway?.(room.spaceName, 'room');
            } else if (!room) {
                this.stats.staleFromWorker++;
            }
        } else if (message.code === 'at_capacity' || message.code === 'no_session') {
            // About the whole bubble: the worker has no such session (it was refused, or it forgot it)
            const spaceName = this.spaceOfSession(message.sessionId);
            this.evictBubble(message.sessionId);
            if (message.code === 'at_capacity' && spaceName !== undefined) this.onTurnedAway?.(spaceName, 'bubble');
        }
    }

    private spaceOfSession(sessionId: string): string | undefined {
        for (const [spaceName, bubble] of this.bubbles) if (bubble.sessionId === sessionId) return spaceName;
        return undefined;
    }

    /**
     * Forgets a bubble the worker does not hold, so the next start opens a new one instead of reusing a dead one.
     * Whoever was waiting on it is told to disconnect and stays text-only, unless `tryAgain` (see `reconnectLater`).
     */
    private evictBubble(sessionId: string, reason = 'worker refused it', tryAgain = false): void {
        for (const [spaceName, bubble] of this.bubbles) {
            if (bubble.sessionId !== sessionId) continue;
            this.bubbles.delete(spaceName);
            this.opening.delete(sessionId);
            this.sessionEnded(spaceName);
            this.sessionGone(spaceName);
            this.log(`voice: no audio session for ${spaceName} (${reason})`);
            for (const call of [...this.calls.values()]) if (call.sessionId === sessionId && !(tryAgain && this.reconnectLater(call, reason))) this.drop(call, false);
            const room = this.rooms.get(spaceName);
            if (room?.sessionId === sessionId) {
                this.rooms.delete(spaceName);
                this.invitations.delete(spaceName);
                this.tellEveryone(spaceName, 'paused');
            }
        }
    }

    private currentRoom(sessionId: string, epoch: number): Room | undefined {
        for (const room of this.rooms.values()) if (room.sessionId === sessionId) return room.epoch === epoch ? room : undefined;
        return undefined;
    }

    private currentCall(sessionId: string, participantId: string, epoch: number): Call | undefined {
        for (const call of this.calls.values()) {
            if (call.sessionId === sessionId && call.participantId === participantId) return call.epoch === epoch ? call : undefined;
        }
        return undefined;
    }

    /** The worker went away: it holds none of this any more. People are told, so nobody waits on a silent call. */
    linkDown(): void {
        // A finished line that is still being judged is offered back too, and not gone with the worker
        this.pathGone();
        // Whoever was mid-sentence gets their words back to decide on: nothing is sent for them
        for (const { spaceName, personId, turnId, text } of [...this.live.values()]) {
            this.remember(spaceName, personId, turnId, text);
            this.draft(spaceName, personId, { turnId, state: 'lost', text, reason: 'path' });
        }
        this.live.clear();
        for (const call of [...this.calls.values()]) {
            this.lost.set(callKey(call.spaceName, call.participantId), { spaceName: call.spaceName, personId: call.participantId });
            this.game.sendDisconnect(call.spaceName, call.participantId);
            this.tell(call.spaceName, call.participantId, 'paused');
        }
        for (const spaceName of [...this.rooms.keys()]) this.tellEveryone(spaceName, 'paused');
        this.calls.clear();
        const spaces = [...this.bubbles.keys()];
        for (const spaceName of spaces) this.sessionEnded(spaceName);
        this.bubbles.clear();
        this.opening.clear();
        this.joined.clear();
        this.talking.clear();
        // The invitations stay: they are the game's, and still say where the bubble is
        this.rooms.clear();
        for (const spaceName of spaces) this.sessionGone(spaceName);
    }

    /**
     * The worker is back (or reached for the first time). It holds nothing from before, so what the game still says
     * should exist is built again: the people who were connected are asked for a new offer, and a bubble that is on
     * LiveKit gets the bot back in its room. Anyone who is gone by now is simply not asked.
     */
    linkUp(): void {
        this.restore();
    }

    /** Asks the people who lost their connection for a new offer, and puts the bot back in the room of a bubble that is on LiveKit. */
    private restore(onlySpace?: string): void {
        const lost = [...this.lost.values()].filter((l) => onlySpace === undefined || l.spaceName === onlySpace);
        for (const { spaceName, personId } of lost) {
            this.lost.delete(callKey(spaceName, personId));
            this.clearReconnect(callKey(spaceName, personId));
            this.restoreOne(spaceName, personId);
        }
        for (const [spaceName, invitation] of [...this.invitations]) {
            if (onlySpace !== undefined && spaceName !== onlySpace) continue;
            if (!this.rooms.has(spaceName) && this.game.botSpaceUserId(spaceName) !== undefined) this.joinRoom(spaceName, invitation.serverUrl, invitation.token);
        }
    }

    /** Opens a lost connection with one person again, and asks their browser for a new offer, when they and the bot are still here. */
    private restoreOne(spaceName: string, personId: string): void {
        const person = this.roster.get(spaceName)?.get(personId);
        if (!person || this.invitations.has(spaceName) || this.game.botSpaceUserId(spaceName) === undefined) return;
        this.start(spaceName, person);
        if (this.calls.has(callKey(spaceName, personId))) this.game.sendStart(spaceName, personId);
    }

    // ---- for what comes next (recognition, speaking): the controls of a bubble's audio ----

    /**
     * Says committed text in the bot's voice, for at most `maxMs`. False when there is no audio session to say it in.
     *
     * `onlyFor`: the reply is for this person alone (#1993). The worker then sends its audio to them and nobody else, also
     * when someone walks up while it plays. A worker that cannot do that speaks to the whole bubble, so it is given the
     * reply only while that person is alone with the bot; otherwise the reply is not said (false), and stays in their chat.
     */
    say(spaceName: string, segmentId: string, text: string, maxMs?: number, onlyFor?: string): boolean {
        // Never out loud while another voice bot is here
        if (this.crowded(spaceName)) return false;
        const bubble = this.bubbles.get(spaceName);
        if (!bubble) return false;
        if (onlyFor !== undefined && !this.keepsToOne(spaceName) && !this.mayShare(spaceName, onlyFor)) return false;
        const to = onlyFor !== undefined && bubble.keepsToOne ? { onlyFor } : {};
        const sent = this.post({ type: 'bot.say', sessionId: bubble.sessionId, segmentId, text, committed: true, ...(maxMs ? { maxMs } : {}), ...to });
        if (sent) {
            this.stats.spoken++;
            this.played.said(spaceName, segmentId, text);
        }
        return sent;
    }

    /** Whether this bubble's worker sends a reply for one person alone to that person only. Undefined: no session, or it has not said yet. */
    keepsToOne(spaceName: string): boolean | undefined {
        return this.bubbles.get(spaceName)?.keepsToOne;
    }

    /** With a worker that speaks to the whole bubble: whether a reply for this person alone may be said now, because nobody else is there. */
    private mayShare(spaceName: string, onlyFor: string): boolean {
        return this.bubbles.get(spaceName)?.keepsToOne === false && this.aloneWith?.(spaceName, onlyFor) === true;
    }

    /**
     * Whether a reply for this person alone would be heard by others if it were said now (#1993): the bubble's worker
     * speaks to everyone in it, and someone else is there. Such a reply is not said.
     */
    sharedWith(spaceName: string, onlyFor: string): boolean {
        return this.bubbles.get(spaceName)?.keepsToOne === false && this.aloneWith?.(spaceName, onlyFor) !== true;
    }

    /**
     * Whether anyone's audio is connected in this bubble, so that what the bot says is heard. With `onlyFor`: whether that
     * person's is (a room carries the audio of everyone who is in the bubble, and of nobody who has left it).
     */
    hasAudience(spaceName: string, onlyFor?: string): boolean {
        for (const call of this.calls.values()) {
            if (onlyFor !== undefined && call.participantId !== onlyFor) continue;
            if (call.spaceName === spaceName && this.joined.get(callKey(spaceName, call.participantId)) === call.epoch) return true;
        }
        if (this.rooms.get(spaceName)?.connected !== true) return false;
        // A room carries the audio of everyone in the bubble, so that person's is there only while they are
        return onlyFor === undefined || this.roster.get(spaceName)?.has(onlyFor) === true;
    }

    /** Whether someone is in the middle of speaking to the bot in this bubble. */
    someoneSpeaking(spaceName: string): boolean {
        return (this.talking.get(spaceName)?.size ?? 0) > 0;
    }

    /** When a line last went to the bot in this bubble (performance.now time), or 0. */
    lastSpokenToAt(spaceName: string): number {
        return this.lineAt.get(spaceName) ?? 0;
    }

    /** How long since anyone was heard here: 0 while someone speaks, or a finished line is still being judged. */
    quietMs(spaceName: string): number {
        if (this.someoneSpeaking(spaceName) || [...this.checking.values()].some((check) => check.spaceName === spaceName)) return 0;
        return performance.now() - (this.heardAt.get(spaceName) ?? -Infinity);
    }

    private talkingIn(spaceName: string): Set<string> {
        let people = this.talking.get(spaceName);
        if (!people) this.talking.set(spaceName, (people = new Set()));
        return people;
    }

    /**
     * Asked just before a reply is said (see BotSpeech): Orbit is read again. A bot that does not speak now answers in
     * text for this turn and its session is left alone (its people can still talk to it, and the next turn asks again).
     * One whose settings changed gets its session closed and opened again, so the reply waits for the people to
     * reconnect. Orbit cannot be asked: text.
     */
    private async prepareTurn(spaceName: string, turn: SpeechTurn): Promise<TurnDecision> {
        const bubble = this.bubbles.get(spaceName);
        if (!this.settings || !bubble || this.opening.has(bubble.sessionId)) return { action: 'text' };
        // A person who chose text only gets no bot voice at all: a reply (a greeting included) for them stays in the chat, and nothing is
        // counted for a spoken reply they would never hear. Decided before Orbit is asked anything, so it also reconnects no one
        if (this.chosenTextOnly(spaceName, turn)) return { action: 'text' };
        let active: ActiveVoice;
        try {
            active = await this.settings.active();
        } catch {
            return { action: 'text' };
        }
        if (this.bubbles.get(spaceName) !== bubble) return { action: 'text' };
        if ('reason' in active) {
            this.log(`voice: ${spaceName} answers in text this time (${active.reason})`);
            // The maker's key or a provider that isn't working is voice paused for the person; a bot that doesn't speak at all (off) is not
            if (PAUSING_REASONS.has(active.reason)) this.pause(spaceName, turn);
            return { action: 'text' };
        }
        if (active.followUpSeconds !== undefined) this.onFollowUpSeconds?.(active.followUpSeconds);
        // Universe AI pays for hearing or speaking: the reply comes out of the person's allowance, which also keeps some for text.
        // Asked before a session is opened again, so a reply that stays in text does not reconnect anyone
        if (this.gate && (!active.providers.recognition.owner || !active.providers.speech.owner)) {
            let verdict: Awaited<ReturnType<TurnGate['mayUniverseAiSpeak']>> = 'unknown';
            try {
                verdict = await this.gate.mayUniverseAiSpeak(turn);
            } catch {
                // The gate never throws; if it does, the reply stays in text
            }
            if (this.bubbles.get(spaceName) !== bubble) return { action: 'text' };
            // What Orbit said is left goes with the status the person is about to get (paused, or back on)
            const left = this.gate.leftOf?.(turn);
            const who = this.spaceUserFor(spaceName, turn).personId;
            if (left && who) this.noteLeft(spaceName, who, left, verdict === 'yes');
            if (verdict !== 'yes') {
                this.log(`voice: ${spaceName} answers in text this time (${verdict === 'no' ? 'the allowance for spoken replies is used' : 'the allowance could not be settled'})`);
                if (verdict === 'no') {
                    this.pause(spaceName, turn);
                    if (who) this.holdBack(spaceName, who, left?.resetsAt);
                }
                return { action: 'text' };
            }
        }
        if (active.signature !== bubble.signature || bubble.stale) {
            this.reopen(bubble);
            return { action: 'wait' };
        }
        this.resume(spaceName, turn);
        return { action: 'speak', limits: active.replyLimits };
    }

    /** Whether the person this turn is for chose "Text only" (no bot voice for them). A turn for nobody the bot can name is not one. */
    private chosenTextOnly(spaceName: string, turn: SpeechTurn): boolean {
        const { personId } = this.spaceUserFor(spaceName, turn);
        return personId !== undefined && this.chosenModeOf(spaceName, personId) === 'off';
    }

    /** A reply that was allowed will not be spoken after all (see BotSpeech): what was counted for it is given back, in the background. */
    unspoken(spaceName: string, turn: SpeechTurn): void {
        const gate = this.gate;
        if (!gate) return;
        const who = this.spaceUserFor(spaceName, turn).personId;
        // The place given back is told to the person once it is
        void gate
            .release(turn)
            .then((released) => (released && who && this.told.has(callKey(spaceName, who)) ? this.refreshLeftAfterRelease(spaceName, who) : undefined))
            .catch(() => undefined);
    }

    private refreshLeftAfterRelease(spaceName: string, personId: string): void {
        // Only a person who was counted has a count to correct
        if (this.left.has(callKey(spaceName, personId))) this.refreshLeft(spaceName, personId);
    }

    /** The person a turn is for, in the bubble's roster, when the bot knows who it is and they are still there. */
    private spaceUserFor(spaceName: string, turn: SpeechTurn): { key: string; personId?: string } {
        const uuid = this.gate?.personOf(turn);
        let personId: string | undefined;
        if (uuid) for (const user of this.roster.get(spaceName)?.values() ?? []) if (user.uuid === uuid) personId = user.spaceUserId;
        return { key: personId ? callKey(spaceName, personId) : `${spaceName}\n?${uuid ?? ''}`, personId };
    }

    /** Voice is paused for the person this turn is for: their button shows it, and one line says so, once until it speaks for them again. */
    private pause(spaceName: string, turn: SpeechTurn): void {
        const { key, personId } = this.spaceUserFor(spaceName, turn);
        // The button is put to paused every time (a reconnect since may have set it to on; `tell` sends only a change), the line once
        if (personId) this.tell(spaceName, personId, 'paused');
        if (this.pausedFor.has(key)) return;
        this.pausedFor.add(key);
        this.onPaused?.(spaceName);
    }

    /** Voice speaks for the person again (on a later turn, by itself): their button is put back. */
    private resume(spaceName: string, turn: SpeechTurn): void {
        if (this.pausedFor.size === 0 && this.heldBack.size === 0) return;
        const { key, personId } = this.spaceUserFor(spaceName, turn);
        if (personId) this.releaseHold(spaceName, personId);
        if (!this.pausedFor.delete(key)) return;
        if (personId && (this.joined.has(key) || this.rooms.get(spaceName)?.connected)) this.tell(spaceName, personId, 'on');
    }

    /** Closes a bubble's session and opens it again with the settings Orbit has now: the people in it reconnect, as after the worker comes back. */
    private reopen(bubble: Bubble): void {
        const { spaceName } = bubble;
        const people = [...this.calls.values()].filter((call) => call.spaceName === spaceName);
        const inRoom = this.rooms.has(spaceName);
        this.bubbles.delete(spaceName);
        this.endSession(bubble.sessionId);
        this.sessionEnded(spaceName);
        this.rooms.delete(spaceName);
        this.sessionGone(spaceName);
        // Whoever was mid-sentence gets their words back to decide on, as when the worker goes away
        for (const [key, live] of [...this.live]) {
            if (live.spaceName !== spaceName) continue;
            this.live.delete(key);
            this.remember(spaceName, live.personId, live.turnId, live.text);
            this.draft(spaceName, live.personId, { turnId: live.turnId, state: 'lost', text: live.text, reason: 'path' });
        }
        this.talking.delete(spaceName);
        for (const call of people) {
            const key = callKey(spaceName, call.participantId);
            this.calls.delete(key);
            this.joined.delete(key);
            this.lost.set(key, { spaceName, personId: call.participantId });
            this.game.sendDisconnect(spaceName, call.participantId);
            this.tell(spaceName, call.participantId, 'paused');
        }
        if (inRoom) this.tellEveryone(spaceName, 'paused');
        this.log(`voice: ${spaceName} reconnects with the bot's new voice settings`);
        this.restore(spaceName);
    }

    /** Takes back a reply's audio: what is playing stops, what is queued is dropped. */
    retract(spaceName: string, segmentId: string): void {
        const bubble = this.bubbles.get(spaceName);
        if (bubble) this.post({ type: 'bot.retract', sessionId: bubble.sessionId, segmentId });
    }

    setMode(spaceName: string, mode: VoiceMode, personId?: string): boolean {
        const bubble = this.bubbles.get(spaceName);
        return !!bubble && this.post({ type: 'mode.set', sessionId: bubble.sessionId, mode, participantId: personId });
    }

    /** The bot leaves or is switched off: every connection ends. */
    shutdown(): void {
        this.cancelChecks();
        this.finished.clear();
        this.latest.clear();
        this.refreshing.clear();
        this.retiredThrough.clear();
        this.roomReturns.clear();
        for (const call of [...this.calls.values()]) this.game.sendDisconnect(call.spaceName, call.participantId);
        for (const bubble of this.bubbles.values()) {
            this.endSession(bubble.sessionId);
            this.sessionEnded(bubble.spaceName);
        }
        this.calls.clear();
        this.bubbles.clear();
        this.opening.clear();
        this.rooms.clear();
        this.invitations.clear();
        this.roster.clear();
        this.lost.clear();
        for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
        this.reconnectTimers.clear();
        this.reconnects.clear();
        this.spoken.clear();
        this.live.clear();
        this.joined.clear();
        this.talking.clear();
        this.heardAt.clear();
        this.lineAt.clear();
        this.askedAt.clear();
        this.played.forget();
        this.modes.clear();
        this.retiredThrough.clear();
        this.roomReturns.clear();
        this.refreshing.clear();
        this.languages.clear();
        this.sentModes.clear();
        this.listening?.shutdown();
        this.told.clear();
        this.left.clear();
        this.toldLeft.clear();
        this.pausedFor.clear();
        for (const timer of this.heldTimers.values()) clearTimeout(timer);
        this.heldTimers.clear();
        this.heldBack.clear();
        this.actual.clear();
        for (const request of this.listenRequests.values()) clearTimeout(request.timer);
        this.listenRequests.clear();
        this.declined.clear();
        this.listenReasons.clear();
        this.otherVoiceBots.clear();
        this.voiceBotNames.clear();
        this.link.close();
    }

    hasCall(spaceName: string, personId: string): boolean {
        return this.calls.has(callKey(spaceName, personId));
    }
}

/** Why a bot that doesn't speak now has voice paused for the person (its maker's key or a provider isn't working), not just off. */
const PAUSING_REASONS: ReadonlySet<string> = new Set(['key-down', 'provider']);

const callKey = (spaceName: string, personId: string): string => `${spaceName}\n${personId}`;
const spokenKey = (spaceName: string, personId: string, turnId: string): string => `${spaceName}\n${personId}\n${turnId}`;

/** Bots are known by the tag or by the uuid prefix their token gives them (the same test the game server uses). */
function isBotUser(user: SpaceUser): boolean {
    return user.tags?.includes('bot') || user.uuid?.startsWith('bot-') || false;
}

/** The setup data of a call as a browser's simple-peer sends it: an offer or an ICE candidate. Nothing else is passed on. */
export function parseSignal(raw: string): VoiceSignal | null {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_SIGNAL_CHARS) return null;
    let data: any;
    try {
        data = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!data || typeof data !== 'object') return null;
    if (data.type === 'offer' && typeof data.sdp === 'string' && data.sdp.length > 0) return { type: 'offer', sdp: data.sdp };
    if (data.type === 'candidate' && data.candidate && typeof data.candidate.candidate === 'string' && data.candidate.candidate.length <= 2048) {
        const { candidate, sdpMLineIndex, sdpMid } = data.candidate;
        return {
            type: 'candidate',
            candidate: {
                candidate,
                sdpMLineIndex: Number.isInteger(sdpMLineIndex) && sdpMLineIndex >= 0 ? sdpMLineIndex : null,
                sdpMid: typeof sdpMid === 'string' && sdpMid.length <= 64 ? sdpMid : null,
            },
        };
    }
    return null;
}
