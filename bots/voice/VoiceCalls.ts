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
import { HELD_BYTES_PER_MS, type HeldAnswer, type HeldRequest } from './HeldTalk';
import { SpokenSpeech } from './SpokenSpeech';
import type { HeardLine } from '../client/AloudTurn';
import type { PrivateEventPusherToFront, SpaceUser } from '@workadventure/messages';
import { SAY_ONLY_FOR, SESSION_ENDED } from './protocol';
import type { FromWorker, LeaveReason, ListenInfo, ListenReason, ProviderPart, ToWorker, VoiceDraft, VoiceMode, VoiceSignal, VoiceStatus } from './protocol';
import type { SpeechTurn, TurnDecision } from './BotSpeech';
import type { RepliesLeft, TurnGate } from './VoiceAllowance';
import type { VoiceMeter, VoiceWho } from './VoiceMeter';
import type { VoiceLink } from './VoiceLink';
import { hearingTerms } from './VoiceTerms';
import type { ListeningBudget } from './VoiceListening';
import { VOICE_BOT_TAG } from './VoiceBotTag';
import { voiceSpeaks, type ActiveVoice, type PartProvider, type VoiceSettings } from './VoiceSettings';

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
/** How long a bot being switched off waits for the worker's last report of a reply that was still playing. Only a wait for a message, never a limit on use. */
const LAST_REPORT_WAIT_MS = 3000;
/** What is held for a session that is still waiting for Orbit's answer: the setup data of a few connections, no more. */
const MAX_HELD = 100;
/** Sessions whose providers are remembered, so a late report from the worker is still told to Orbit for the right provider. */
const MAX_SESSIONS = 50;
/** The modes a person may choose for themselves (#1666): talk and listen, speak and read, type and listen, text only. */
const PERSON_MODES: readonly VoiceMode[] = ['talk', 'speak_and_read', 'type_and_listen', 'off'];
const DEFAULT_PERSON_MODE: VoiceMode = 'talk';
/** How long the worker has to confirm that a person's microphone is taken, or no longer taken, before the person is told it is not. */
export const LISTEN_CONFIRM_MS = 5000;
/** How far the audio of a person's held clips may run ahead of the clock (clips that arrive together after a slow network). */
const HELD_CLOCK_SLACK_MS = 5000;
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
    private readonly spoken = new Map<string, { text: string; used: boolean; held?: boolean }>();
    /** For a held turn: the latest its clip can have begun, or that the game did not say when it did (no spoken yes from it). */
    private readonly heldStarts = new Map<string, { latestAt: number } | { untimed: true }>();
    /** By space, person and clip: the earliest start told by the small message that goes ahead of a held clip. */
    private readonly heldAhead = new Map<string, number>();
    /** When each stretch of speech began, kept as `spoken` is. */
    private readonly speechStarts = new Map<string, number>();
    /** Whether a voice was heard in each spoken line, by person and turn: read it for a line `acceptSpoken` takes. */
    readonly speech = new SpokenSpeech();
    /** Each person's held clips, heard one after another, by space and person. */
    private readonly holding = new Map<string, Promise<void>>();
    /** How far each person's held audio has got on the clock: nobody can have said more than the time that has passed. */
    private readonly heldClock = new Map<string, number>();
    /** Turns a clip someone recorded by holding the bot's button into words (see HeldTalk). Not set: holding does nothing. */
    hearClip?: (request: HeldRequest) => Promise<HeldAnswer>;
    /** Whether this person may talk with the bot here: asked before their held clip is heard. Not set: anyone may. */
    mayHold?: (spaceName: string, personId: string) => Promise<boolean>;
    /** Whether this person's replies are used up, asked before hearing is paid for them. It shows them the limit card itself. */
    atReplyLimit?: (spaceName: string, personId: string) => Promise<boolean>;
    /** A meeting room's space: there the bot only takes part in the audio, so nothing held is heard. */
    isMeeting?: (spaceName: string) => boolean;
    /** The words of a held turn, for the bot to answer to that person alone. */
    onHeldTurn?: (spaceName: string, personId: string, text: string, heard: HeardLine) => void;
    /** Words of theirs that came through only in part (a live partial, a turn that was lost): never a line, but a no in them counts. */
    onHalfHeard?: (spaceName: string, personId: string, text: string) => void;
    /** Calls whose audio is connected both ways, and the rooms the bot is in: whether anyone can hear it now. */
    private readonly joined = new Map<string, number>();
    /** Who is speaking to the bot right now in each bubble, and when someone last started. */
    private readonly talking = new Map<string, Set<string>>();
    private readonly lastSpeechAt = new Map<string, number>();
    /**
     * Whether what someone just said is for this bot. With several people in the bubble it is only what is said to the
     * bot (its name, a summon, or the follow-up right after an answer); without this every turn is the bot's to hear.
     */
    hears?: (spaceName: string, personId: string, text: string) => boolean;
    /** Called when someone's audio is connected (a call or the room): what was waiting for an audience can be said. */
    onAudience?: (spaceName: string) => void;
    /** What each person's mode is, as they chose it. Missing: the default. Kept so a choice made before the audio connects still applies. */
    private readonly modes = new Map<string, VoiceMode>();
    /** The mode the worker last got for each person's connection, which is theirs unless the daily listening limit holds it back (#1859). */
    private readonly sentModes = new Map<string, VoiceMode>();
    /** The last status each person was told, so only a change is sent. */
    private readonly told = new Map<string, VoiceStatus>();
    /** What each person has left of their spoken replies, as far as Orbit said (#1669), and what they were last told of it. */
    private readonly left = new Map<string, RepliesLeft>();
    private readonly toldLeft = new Map<string, string>();
    /** People whose count is being asked for, so a person arriving twice asks once. */
    private readonly refreshing = new Set<string>();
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
    /**
     * What a live call uses is booked in Orbit (see VoiceMeter): the audio the hearing took for each stretch of speech and the seconds of a reply
     * that were played. Only for a session whose hearing or voice Orbit chose (a bubble on the worker's built-in test engine costs nothing). Not set:
     * nothing is booked.
     */
    meter?: VoiceMeter;
    /** Who a player is, as Orbit counts people: for hearing, the person who spoke. Not set, or null: Orbit names the Brick's maker. */
    talkerOf?: (playerId: number) => VoiceWho | null;
    /** The player a reply that was said as this segment was written for, for the seconds of it that were played. */
    playerOfSegment?: (segmentId: string) => number | undefined;
    /** Called when a reply's segment ended without any of it being heard (see `handlePlayback`). */
    onUnplayed?: (spaceName: string, segmentId: string) => void;
    /** Called when some of a reply's segment has been heard (the worker reports what it played). */
    onHeard?: (spaceName: string, segmentId: string) => void;
    /** Called when a bubble's audio session ends (left, closed, opened again, the worker went away): what it had not yet played will not play. */
    onSessionEnded?: (spaceName: string) => void;
    /**
     * Called when a reply's audio is over, however it ended. `stopped`: it was stopped before its end by something other
     * than the longest a reply may take (someone spoke, the voice was stopped, a failure). `whole`: all of it was played,
     * with nothing cutting it off.
     */
    onPlayed?: (spaceName: string, segmentId: string, stopped: boolean, whole: boolean) => void;
    /** A person left this space, by their player id: a reading they asked for ends. */
    onPersonLeft?: (spaceName: string, player: number) => void;
    /** Someone in the space was heard speaking, or some of a reply was played: something is going on there. */
    onActivity?: (spaceName: string) => void;
    /** A person's Voice choice arrived (or their hold ended): see `takesMicFrom`. */
    onModeChanged?: (spaceName: string, personId: string) => void;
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
    /** Replies sent to the worker whose last report has not come yet (segment -> session). Oldest first out. */
    private readonly unreported = new Map<string, string>();
    /** Sessions whose worker named `session.ended`: it answers their `session.end` last, after the speech and the replies it still had to report. */
    private readonly answersEnd = new Set<string>();
    /** Sessions a shutdown has ended and whose answer has not come yet. */
    private readonly ending = new Set<string>();
    /** Set while a shutdown waits for the last reports: told whenever one comes. */
    private reportArrived?: () => void;
    private shuttingDown = false;
    /** Who each player is for the books, kept from when they were here: a report of what they said or heard can arrive after they left. Oldest first out. */
    private readonly talkers = new Map<number, VoiceWho>();
    /** Only for a bot whose voice Orbit decides (see VoiceSettings): asked just before a reply is said. */
    readonly beforeSpeaking?: (spaceName: string, turn: SpeechTurn) => Promise<TurnDecision>;
    /** Voice has just been paused for someone in this bubble (the allowance, or a key or provider that isn't working): say so, once. */
    onPaused?: (spaceName: string) => void;
    /**
     * A reply that was to be said stays in text: the voice is off now, or Orbit could not settle whether the allowance has it
     * (a paused voice says so with `onPaused`). A call, which is only voice, ends on it (game #2004).
     */
    onStaysText?: (spaceName: string) => void;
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
     * In a group (two or more people in the bubble or meeting room) the bot takes a person's microphone only after they asked it to keep
     * listening, for this visit (round 8): what they say to friends never reaches it otherwise. Alone with the bot nothing changes. Set by
     * whoever makes the relay; without it, everyone's microphone is taken as they chose.
     */
    groupGate = false;
    /** Who asked this bot to keep listening in a group, by space and person: until they stop, choose a mode that takes no microphone, or leave. */
    private readonly granted = new Set<string>();
    /** Each person's latest ask to keep listening or to stop, until the worker confirms it. */
    private readonly listenRequests = new Map<string, ListenRequest>();
    /** Why the bot does not take a person's microphone, when there is something to tell them (see ListenReason). */
    private readonly listenReasons = new Map<string, ListenReason>();
    /** Whether each space was a group when the people in it last changed: a group forming is when people lose the bot's ear. */
    private readonly grouped = new Map<string, boolean>();
    private listenSeq = 0;
    /**
     * The worker confirmed a person's ask to keep listening: one fresh follow-up window opens for them, as if they had said the bot's
     * name (the tap counts as the name). Only on the confirmation of their latest ask, once.
     */
    onListenGranted?: (spaceName: string, personId: string) => void;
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
                if (this.fromAPerson(event, sender)) this.personChoseMode(event.spaceName, sender!, inner.voiceModeChoice.mode, inner.voiceModeChoice.listen, inner.voiceModeChoice.stopSpeaking);
                break;
            case 'voiceHeld':
                if (!this.fromAPerson(event, sender)) break;
                if (inner.voiceHeld.turnId) void this.personSentHeld(event.spaceName, sender!.spaceUserId, inner.voiceHeld.turnId);
                else if (!inner.voiceHeld.audio.length && inner.voiceHeld.clipId) this.holdEnded(event.spaceName, sender!.spaceUserId, inner.voiceHeld.clipId, inner.voiceHeld.startAgeMs);
                else this.personHeld(event.spaceName, sender!, inner.voiceHeld.audio, inner.voiceHeld.startAgeMs, inner.voiceHeld.clipId);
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
            this.game.botSpaceUserId(event.spaceName) !== undefined &&
            event.receiverUserId === this.game.botSpaceUserId(event.spaceName) &&
            sender.spaceUserId !== event.receiverUserId;
        if (!ok) this.stats.rejectedFromGame++;
        return ok;
    }

    /**
     * What a person said while holding the bot's button: theirs to this bot alone, with their call microphone off. The hold is
     * their asking it to listen, so the group's keep-listening ask and the name are not needed. Everything else that keeps the
     * bot from taking their microphone still does, and then they are told nothing was sent.
     */
    private personHeld(spaceName: string, person: SpaceUser, audio: Uint8Array, startAgeMs = 0, clipId = ''): void {
        const personId = person.spaceUserId;
        if (!audio.length || !this.roster.get(spaceName)?.has(personId)) {
            this.stats.rejectedFromGame++;
            return;
        }
        const turnId = `held-${randomUUID()}`;
        const ms = audio.length / HELD_BYTES_PER_MS;
        const now = Date.now();
        const clock = Math.max((this.heldClock.get(person.uuid) ?? 0) + ms, now);
        const refused =
            clock > now + HELD_CLOCK_SLACK_MS ||
            this.isMeeting?.(spaceName) === true ||
            this.crowded(spaceName) ||
            !modeTakesMic(this.chosenModeOf(spaceName, personId)) ||
            this.isHeldBack(spaceName, personId) ||
            (this.listening?.isSpent() === true && this.inGroup(spaceName));
        if (refused || !this.hearClip || !this.settings) {
            this.notHeard(spaceName, personId, turnId);
            return;
        }
        // The clip began at least as long ago as its audio lasts, counted from now. A slow upload makes that too late, and a
        // yes said during a question would pass for one said after it: what the game says of its age can only move it earlier
        const latestAt = now - ms;
        const ahead = heldAheadKey(spaceName, personId, clipId);
        if (startAgeMs > 0) this.noteStart(spaceName, personId, turnId, Math.min(latestAt, now - startAgeMs, this.heldAhead.get(ahead) ?? latestAt));
        this.heldAhead.delete(ahead);
        this.heldStarts.set(spokenKey(spaceName, personId, turnId), startAgeMs > 0 ? { latestAt } : { untimed: true });
        for (const oldest of this.heldStarts.keys()) {
            if (this.heldStarts.size <= MAX_SPOKEN) break;
            this.heldStarts.delete(oldest);
        }
        this.heldClock.delete(person.uuid);
        this.heldClock.set(person.uuid, clock);
        for (const oldest of this.heldClock.keys()) {
            if (this.heldClock.size <= MAX_SPOKEN) break;
            this.heldClock.delete(oldest);
        }
        const key = callKey(spaceName, personId);
        const next = (this.holding.get(key) ?? Promise.resolve())
            .then(() => this.hearHeld(spaceName, personId, turnId, audio))
            .catch(() => this.notHeard(spaceName, personId, turnId))
            .finally(() => {
                if (this.holding.get(key) === next) this.holding.delete(key);
            });
        this.holding.set(key, next);
    }

    /** The message that goes ahead of a held clip: when the hold began, told before the audio has crossed the network. */
    private holdEnded(spaceName: string, personId: string, clipId: string, startAgeMs: number): void {
        if (clipId.length > MAX_ID_CHARS || startAgeMs <= 0 || !this.roster.get(spaceName)?.has(personId)) return;
        this.heldAhead.set(heldAheadKey(spaceName, personId, clipId), Date.now() - startAgeMs);
        for (const oldest of this.heldAhead.keys()) {
            if (this.heldAhead.size <= MAX_SPOKEN) break;
            this.heldAhead.delete(oldest);
        }
    }

    private notHeard(spaceName: string, personId: string, turnId: string): void {
        this.draft(spaceName, personId, { turnId, state: 'lost', text: '', reason: 'provider', onlyYou: true });
    }

    /**
     * Hands the bot the words of a held turn, once: the person is shown their line, which nobody else is sent, and the
     * bot answers them alone.
     */
    private takeHeld(spaceName: string, personId: string, turnId: string): void {
        const heard = this.spoken.get(spokenKey(spaceName, personId, turnId));
        if (!heard?.held || heard.used) return;
        heard.used = true;
        this.draft(spaceName, personId, { turnId, state: 'final', text: heard.text, onlyYou: true });
        this.onHeldTurn?.(spaceName, personId, heard.text, { startedAt: this.startedAt(spaceName, personId, turnId), ...this.heldStarts.get(spokenKey(spaceName, personId, turnId)), ...this.speech.heard(personId, turnId) });
    }

    /** "Send" on words a held turn offered back: they are taken as they were heard, if this person may still ask. */
    private async personSentHeld(spaceName: string, personId: string, turnId: string): Promise<void> {
        if (turnId.length > MAX_ID_CHARS || !this.roster.get(spaceName)?.has(personId)) {
            this.stats.rejectedFromGame++;
            return;
        }
        try {
            if (!this.spoken.get(spokenKey(spaceName, personId, turnId))?.held || (this.mayHold && !(await this.mayHold(spaceName, personId)))) {
                this.notHeard(spaceName, personId, turnId);
                return;
            }
            this.takeHeld(spaceName, personId, turnId);
        } catch {
            this.notHeard(spaceName, personId, turnId);
        }
    }

    private async hearHeld(spaceName: string, personId: string, turnId: string, audio: Uint8Array): Promise<void> {
        const settings = this.settings!;
        // Before anything is heard: hearing costs money, and it is only for people who may talk with the bot
        if (this.mayHold && !(await this.mayHold(spaceName, personId))) {
            this.notHeard(spaceName, personId, turnId);
            return;
        }
        const active = await settings.active();
        const setup = 'reason' in active ? null : await settings.sessionSettings(active);
        if ('reason' in active || !setup) {
            this.notHeard(spaceName, personId, turnId);
            return;
        }
        // Hearing that is not on the owner's own key is paid for them: at their reply limit nothing is heard, as for a voice note
        if (!active.providers.recognition.owner && (await this.atReplyLimit?.(spaceName, personId))) return;
        // Past the longest one stretch of speech may be, the words are offered back, never sent, as in a call
        const most = active.turnSeconds === undefined ? audio.length : active.turnSeconds * 1000 * HELD_BYTES_PER_MS;
        const capped = audio.length > most;
        const clip = capped ? audio.subarray(0, most) : audio;
        const names = this.hearingNames(spaceName);
        const answer = await this.hearClip!({ recognition: names.length ? { ...setup.recognition, terms: names } : setup.recognition, audio: clip });
        // Read after the keys were served: it says which key this clip was heard with, named back with its report
        const { providerId, owner, keyVersion } = active.providers.recognition;
        const version = keyVersion ? [keyVersion] : [];
        // The hearing took this audio whatever came of the words: it is booked as a stretch of speech is. A worker that failed
        // on it (500) may have handed it over, as for a voice note (OwnServerNotes)
        if (answer.ok || answer.provider || answer.sent || answer.http === 500) {
            const player = this.playerIdOf?.(personId) ?? 0;
            if (player) this.noteWho(player);
            this.meter?.add({ part: 'hearing', key: turnId, ms: clip.length / HELD_BYTES_PER_MS, who: player ? this.talkerFor(player) : null, owner });
        }
        if (owner && answer.ok) settings.report(providerId, 'recognition', { ok: true }, ...version);
        if (!answer.ok && answer.provider) {
            const bubble = this.bubbles.get(spaceName);
            if (answer.rejected && bubble) bubble.stale = true;
            if (owner) settings.report(providerId, 'recognition', { ok: false, ...(answer.status !== undefined ? { status: answer.status } : {}), ...(answer.rejected ? { rejected: true } : {}) }, ...version);
        }
        // They left while it was being heard: their words are nobody's to see
        if (!this.roster.get(spaceName)?.has(personId)) return;
        const text = (answer.text ?? '').trim();
        if (answer.ok && !text) {
            if (this.inGroup(spaceName)) this.listening?.add(clip.length / HELD_BYTES_PER_MS);
            this.draft(spaceName, personId, { turnId, state: 'cleared', text: '', onlyYou: true });
            return;
        }
        if (!text) {
            this.notHeard(spaceName, personId, turnId);
            return;
        }
        this.onActivity?.(spaceName);
        this.speech.note(personId, turnId, answer.speech, answer.ok);
        this.remember(spaceName, personId, turnId, text, true);
        if (answer.ok && !capped) this.takeHeld(spaceName, personId, turnId);
        else {
            this.onHalfHeard?.(spaceName, personId, text);
            this.draft(spaceName, personId, { turnId, state: 'lost', text, reason: capped ? 'cap' : 'provider', onlyYou: true });
        }
    }

    private start(spaceName: string, person: SpaceUser): void {
        const bubble = this.bubbleFor(spaceName);
        if (!bubble) {
            this.refuse(spaceName, person.spaceUserId);
            return;
        }
        const epoch = ++this.epoch;
        const key = callKey(spaceName, person.spaceUserId);
        // The bubble is on peer-to-peer again: the worker closes the room when this newer path opens
        this.rooms.delete(spaceName);
        this.invitations.delete(spaceName);
        this.lost.delete(key);
        // A newer connection replaces the one before it: the worker closes the old path when it opens the new one
        const call: Call = { spaceName, sessionId: bubble.sessionId, participantId: person.spaceUserId, epoch };
        this.calls.set(key, call);
        const mode = this.modeOf(spaceName, person.spaceUserId);
        if (!this.post({ type: 'lane.open', sessionId: bubble.sessionId, participantId: person.spaceUserId, epoch, mode })) {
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
    private personChoseMode(spaceName: string, person: SpaceUser, mode: string, listen = '', stopSpeaking = ''): void {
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
        this.modes.set(key, mode as VoiceMode);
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
        this.onModeChanged?.(spaceName, person.spaceUserId);
    }

    /** Whether this person's Voice choice lets the bot take their microphone: not while a call with them is on hold. */
    takesMicFrom(spaceName: string, personId: string): boolean {
        return modeTakesMic(this.chosenModeOf(spaceName, personId));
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
            if (!modeTakesMic(this.chosenModeOf(spaceName, personId)) || !this.inGroup(spaceName)) return false;
            this.granted.add(key);
            this.listenReasons.delete(key);
        } else {
            this.granted.delete(key);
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
                this.granted.delete(key);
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
            this.granted.delete(key);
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
        if (request.want === 'keep' && this.granted.has(key)) this.onListenGranted?.(spaceName, message.participantId);
        this.retell(spaceName, message.participantId);
    }

    /**
     * A bubble's audio session is gone (the worker went away, refused it, or it is opened again): no confirmation can come for what it
     * was asked. A stop needs none now (the next connection gets the person's mode as it is, without their microphone); a keep was never
     * confirmed, so it is not kept. Either way nobody is left told "checking" or "turning on" with nothing to end it.
     */
    private sessionGone(spaceName: string): void {
        for (const [key, request] of [...this.listenRequests]) {
            if (!key.startsWith(`${spaceName}\n`)) continue;
            clearTimeout(request.timer);
            this.listenRequests.delete(key);
            if (request.want === 'keep') {
                this.granted.delete(key);
                this.listenReasons.set(key, 'failed');
            }
            this.retell(spaceName, key.slice(spaceName.length + 1));
        }
    }

    /** The ask to keep listening ends for this person (they chose a mode without the microphone, or left), with any confirmation it waited for. */
    private endListening(key: string): void {
        this.granted.delete(key);
        this.listenReasons.delete(key);
        const request = this.listenRequests.get(key);
        if (request) clearTimeout(request.timer);
        this.listenRequests.delete(key);
    }

    /** Whether the group rule keeps this person's microphone untaken: in a group, a mode that takes it, and no ask to keep listening. */
    private gated(spaceName: string, personId: string): boolean {
        return this.groupGate && this.inGroup(spaceName) && !this.granted.has(callKey(spaceName, personId));
    }

    /** What the person is told about the bot taking their microphone in a group (see ListenState). */
    private listenOf(spaceName: string, personId: string): ListenInfo {
        if (!this.groupGate || !modeTakesMic(this.chosenModeOf(spaceName, personId))) return NO_LISTEN;
        const key = callKey(spaceName, personId);
        const request = this.listenRequests.get(key);
        if (request) return { state: request.want === 'keep' ? 'pending' : request.late ? 'checking' : 'stopping', reason: '' };
        if (!this.inGroup(spaceName)) return NO_LISTEN;
        const held = this.listening?.isSpent() || this.isHeldBack(spaceName, personId);
        // Asked to keep listening, but it cannot for now: still theirs to stop
        if (this.granted.has(key)) return { state: 'on', reason: held ? 'limit' : '' };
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
        const held = (this.listening?.isSpent() && this.inGroup(spaceName)) || this.isHeldBack(spaceName, personId) || this.gated(spaceName, personId);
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
        this.refreshing.add(key);
        void (async () => {
            try {
                const active = await settings.active();
                if ('reason' in active || (active.providers.recognition.owner && active.providers.speech.owner)) return;
                const playerId = playerIdOf(personId);
                const left = playerId ? await gate.leftForPlayer?.(playerId) : null;
                // They may have left in the meantime
                if (left && this.told.has(key)) this.noteLeft(spaceName, personId, left, true);
            } catch {
                // What is left is a courtesy: the menu just says less
            } finally {
                this.refreshing.delete(key);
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
        const call = this.calls.get(callKey(spaceName, personId));
        if (!call) return;
        this.calls.delete(callKey(spaceName, personId));
        this.sentModes.delete(callKey(spaceName, personId));
        this.post({ type: 'lane.close', sessionId: call.sessionId, participantId: call.participantId, epoch: call.epoch, reason });
    }

    /** The bot left a space: its connections there end with it. */
    spaceLeft(spaceName: string): void {
        for (const call of [...this.calls.values()]) if (call.spaceName === spaceName) this.end(spaceName, call.participantId, 'closed');
        const bubble = this.bubbles.get(spaceName);
        if (bubble) {
            this.bubbles.delete(spaceName);
            this.endSession(bubble.sessionId);
            this.onSessionEnded?.(spaceName);
        }
        this.rooms.delete(spaceName);
        this.invitations.delete(spaceName);
        this.roster.delete(spaceName);
        this.otherVoiceBots.delete(spaceName);
        for (const key of this.voiceBotNames.keys()) if (key.startsWith(`${spaceName}\n`)) this.voiceBotNames.delete(key);
        for (const [key, lost] of this.lost) if (lost.spaceName === spaceName) this.lost.delete(key);
        for (const key of [...this.reconnects.keys(), ...this.reconnectTimers.keys()]) if (key.startsWith(`${spaceName}\n`)) this.forgetReconnects(key);
        for (const key of this.spoken.keys()) if (key.startsWith(`${spaceName}\n`)) this.spoken.delete(key);
        for (const key of this.pausedFor) if (key.startsWith(`${spaceName}\n`)) this.pausedFor.delete(key);
        for (const key of [...this.heldBack.keys()]) if (key.startsWith(`${spaceName}\n`)) this.forgetHold(key);
        for (const [key, live] of this.live) if (live.spaceName === spaceName) this.live.delete(key);
        for (const key of this.joined.keys()) if (key.startsWith(`${spaceName}\n`)) this.joined.delete(key);
        for (const key of this.modes.keys()) if (key.startsWith(`${spaceName}\n`)) this.modes.delete(key);
        for (const key of this.told.keys()) if (key.startsWith(`${spaceName}\n`)) this.told.delete(key);
        for (const key of this.left.keys()) if (key.startsWith(`${spaceName}\n`)) this.left.delete(key);
        for (const key of this.toldLeft.keys()) if (key.startsWith(`${spaceName}\n`)) this.toldLeft.delete(key);
        for (const key of this.actual.keys()) if (key.startsWith(`${spaceName}\n`)) this.actual.delete(key);
        for (const key of this.sentModes.keys()) if (key.startsWith(`${spaceName}\n`)) this.sentModes.delete(key);
        for (const key of [...this.granted, ...this.listenRequests.keys(), ...this.listenReasons.keys()]) if (key.startsWith(`${spaceName}\n`)) this.endListening(key);
        this.grouped.delete(spaceName);
        this.talking.delete(spaceName);
        this.lastSpeechAt.delete(spaceName);
    }

    // ---- LiveKit ----

    /** The game moved the bubble to LiveKit: the bot joins the room with its own token, and the room replaces every call. */
    private joinRoom(spaceName: string, serverUrl: string, token: string): void {
        if (!/^wss?:\/\//.test(serverUrl) || serverUrl.length > MAX_URL_CHARS || token.length === 0 || token.length > MAX_TOKEN_CHARS) {
            this.stats.rejectedFromGame++;
            return;
        }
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
        this.invitations.delete(spaceName);
        const room = this.rooms.get(spaceName);
        if (!room) return;
        this.rooms.delete(spaceName);
        this.post({ type: 'room.leave', sessionId: room.sessionId, epoch: room.epoch });
        this.tellEveryone(spaceName, 'paused');
    }

    /** Tells the worker whose microphone it may take from the room: the people in the bubble, never a bot. */
    private sendPeople(room: Room): void {
        const people = [...(this.roster.get(room.spaceName)?.keys() ?? [])].slice(0, MAX_PEOPLE).map((participantId) => ({ participantId, mode: this.modeOf(room.spaceName, participantId) }));
        this.post({ type: 'room.people', sessionId: room.sessionId, epoch: room.epoch, people });
    }

    private rosterChanged(spaceName: string): void {
        const group = this.inGroup(spaceName);
        const wasGroup = this.grouped.get(spaceName) ?? false;
        this.grouped.set(spaceName, group);
        if (this.groupGate && group && !wasGroup) {
            // A group just formed: whoever the bot heard hands-free loses its ear, unless they ask it to keep listening. They are told why, once
            for (const personId of this.roster.get(spaceName)?.keys() ?? []) {
                const key = callKey(spaceName, personId);
                const hadEar = modeTakesMic(this.chosenModeOf(spaceName, personId)) && !this.granted.has(key) && (this.calls.has(key) || this.rooms.has(spaceName)) && this.actual.get(key) === 'on';
                if (hadEar) this.listenReasons.set(key, 'others_joined');
            }
        } else if (!group) {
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
        const before = this.peopleIn(spaceName);
        this.roster.set(spaceName, people);
        this.otherVoiceBots.set(spaceName, voiceBots);
        this.tellWhoLeft(spaceName, before);
        this.rosterChanged(spaceName);
        this.crowdChanged(spaceName, wasCrowded);
        this.namesChanged(spaceName);
    }

    spaceUserJoined(spaceName: string, user: SpaceUser): void {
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
        this.talking.get(spaceName)?.delete(spaceUserId);
        this.joined.delete(callKey(spaceName, spaceUserId));
        this.lost.delete(callKey(spaceName, spaceUserId));
        // A new visit gets its own tries
        this.forgetReconnects(callKey(spaceName, spaceUserId));
        this.live.delete(callKey(spaceName, spaceUserId));
        this.modes.delete(callKey(spaceName, spaceUserId));
        this.sentModes.delete(callKey(spaceName, spaceUserId));
        this.told.delete(callKey(spaceName, spaceUserId));
        this.left.delete(callKey(spaceName, spaceUserId));
        this.toldLeft.delete(callKey(spaceName, spaceUserId));
        this.pausedFor.delete(callKey(spaceName, spaceUserId));
        this.forgetHold(callKey(spaceName, spaceUserId));
        // Leaving ends the visit: an ask to keep listening does not carry over to the next one
        this.endListening(callKey(spaceName, spaceUserId));
        this.actual.delete(callKey(spaceName, spaceUserId));
        const before = this.peopleIn(spaceName);
        if (this.roster.get(spaceName)?.delete(spaceUserId)) {
            this.tellWhoLeft(spaceName, before);
            this.rosterChanged(spaceName);
        }
    }

    private tellWhoLeft(spaceName: string, before: readonly number[]): void {
        for (const player of before) if (this.personIn(spaceName, player) === undefined) this.onPersonLeft?.(spaceName, player);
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
        return this.link.send({ type: 'session.open', sessionId: bubble.sessionId, bubbleId: bubble.spaceName.slice(0, MAX_ID_CHARS), botId: this.botId.slice(0, MAX_ID_CHARS), ...settings });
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
        for (const message of held) if (this.link.send(message)) this.noteSent(message);
    }

    private rememberSession(sessionId: string, providers: Record<ProviderPart, PartProvider>): void {
        this.sessions.set(sessionId, providers);
        // Only sessions no bubble uses any more are forgotten: a long call that outlived fifty newer sessions still books what it uses
        const live = new Set([...this.bubbles.values()].map((bubble) => bubble.sessionId));
        for (const oldest of this.sessions.keys()) {
            if (this.sessions.size <= MAX_SESSIONS) break;
            if (!live.has(oldest) && oldest !== sessionId) this.sessions.delete(oldest);
        }
    }

    /** Sends to the worker, or holds the message when the session it is for is still waiting for Orbit. */
    private post(message: ToWorker): boolean {
        const held = this.opening.get(message.sessionId);
        if (!held) {
            const sent = this.link.send(message);
            if (sent) this.noteSent(message);
            return sent;
        }
        if (held.length >= MAX_HELD) return false;
        held.push(message);
        return true;
    }

    /** A reply on its way to the worker will be reported on when it ends: until then a shutdown has to leave the link open for it. */
    private noteSent(message: ToWorker): void {
        if (message.type === 'bot.say') {
            this.unreported.set(message.segmentId, message.sessionId);
            for (const oldest of this.unreported.keys()) {
                if (this.unreported.size <= MAX_SPOKEN) break;
                this.unreported.delete(oldest);
            }
        }
    }

    private endSession(sessionId: string): void {
        // A call that ends while the bot keeps running: the worker's last report of its replies is booked whenever it comes, and nobody waits
        // for it. Only a shutdown, which closes the link, has to hold on for it
        if (!this.shuttingDown) for (const [segmentId, owner] of [...this.unreported]) if (owner === sessionId) this.unreported.delete(segmentId);
        // A session that was never opened has nothing to end on the worker
        if (this.opening.delete(sessionId)) return;
        // A worker that answers (`session.ended`) says its last word on the session after the stretches of speech it had open and the replies
        // it was playing: a shutdown waits for that
        if (this.link.send({ type: 'session.end', sessionId }) && this.shuttingDown && this.answersEnd.has(sessionId)) this.ending.add(sessionId);
    }

    private refuse(spaceName: string, personId: string): void {
        this.stats.refusedStart++;
        this.log(`voice: no audio connection for ${personId} (worker not available)`);
        this.game.sendDisconnect(spaceName, personId);
        this.tell(spaceName, personId, 'paused');
    }

    /** Ends a call the worker can no longer carry, and tells the person's browser so it does not wait for it. */
    private drop(call: Call, closeOnWorker: boolean): void {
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
                this.noteTalker(call.participantId);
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
                this.rooms.delete(room.spaceName);
                this.invitations.delete(room.spaceName);
                this.log(`voice: LiveKit audio in ${room.spaceName} ended (${message.state})`);
                this.tellEveryone(room.spaceName, 'paused');
            }
        } else if (message.type === 'session.start') {
            // What this session's worker can do: from here on a reply for one person alone can be said, to them only
            const bubble = [...this.bubbles.values()].find((b) => b.sessionId === message.sessionId);
            if (bubble) bubble.keepsToOne = message.features?.includes(SAY_ONLY_FOR) === true;
            if (message.features?.includes(SESSION_ENDED) === true) this.answersEnd.add(message.sessionId);
            for (const oldest of this.answersEnd) {
                if (this.answersEnd.size <= MAX_SESSIONS) break;
                this.answersEnd.delete(oldest);
            }
        } else if (message.type === 'session.ended') {
            // The worker has said everything it had for that session: the last of its hearing and its playback is in
            this.ending.delete(message.sessionId);
            this.answersEnd.delete(message.sessionId);
            this.reportArrived?.();
        } else if (message.type === 'user.speech_started' || message.type === 'user.partial' || message.type === 'user.turn') {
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
        if (message.finished) {
            this.unreported.delete(message.segmentId);
            this.reportArrived?.();
        }
        const bubble = [...this.bubbles.values()].find((b) => b.sessionId === message.sessionId);
        // The last report of a reply cut by the end of its session (left, closed, opened again) arrives after the bubble was forgotten: what was
        // played was still paid for, so it is booked all the same
        if (!bubble) {
            if (message.finished) this.bookSpoken(message);
            return;
        }
        if (message.playedMs > 0) {
            this.onActivity?.(bubble.spaceName);
            this.onHeard?.(bubble.spaceName, message.segmentId);
        }
        if (!message.finished) return;
        this.bookSpoken(message);
        const stopped = message.interrupted && message.reason !== 'limit';
        const whole = !message.interrupted && message.playedMs > 0 && (message.reason === undefined || message.reason === 'completed');
        this.onPlayed?.(bubble.spaceName, message.segmentId, stopped, whole);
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
    private handleSpeech(message: Extract<FromWorker, { type: 'user.speech_started' | 'user.partial' | 'user.turn' }>): void {
        const bubble = [...this.bubbles.values()].find((b) => b.sessionId === message.sessionId);
        if (message.type === 'user.turn') this.speech.note(message.participantId, message.turnId, message.speech);
        // The hearing provider took this audio whatever came of the words, and whether or not the person or the bubble is still here: it is booked first
        if (message.type === 'user.turn') this.bookHeard(message);
        else this.noteTalker(message.participantId);
        // The person must still be in the bubble: the words of someone who left are nobody's to see
        if (!bubble || !this.roster.get(bubble.spaceName)?.has(message.participantId)) {
            this.stats.staleFromWorker++;
            return;
        }
        const spaceName = bubble.spaceName;
        const call = this.calls.get(callKey(spaceName, message.participantId));
        const room = this.rooms.get(spaceName);
        const current = call ? call.epoch === message.epoch : room?.sessionId === message.sessionId && room.epoch === message.epoch;
        const to = message.participantId;
        // When they began, as the worker counted it: the news of it comes later than the voice did, so its arrival is never
        // taken for the start. A worker from before this says nothing, and then no spoken yes counts from its lines
        if (message.type !== 'user.partial' && typeof message.startedMsAgo === 'number' && message.startedMsAgo >= 0) {
            this.noteStart(spaceName, to, message.turnId, Date.now() - message.startedMsAgo);
        }
        // Someone is speaking to the bot: what it was about to say can wait, and what it is saying has been stopped by the worker
        if (current && message.type === 'user.speech_started') {
            this.onActivity?.(spaceName);
            this.lastSpeechAt.set(spaceName, performance.now());
            this.talkingIn(spaceName).add(to);
        } else if (message.type === 'user.turn') {
            this.talking.get(spaceName)?.delete(to);
        }
        if (message.type === 'user.turn' && this.live.get(callKey(spaceName, to))?.turnId === message.turnId) this.live.delete(callKey(spaceName, to));
        // Words coming through are someone speaking too: a long sentence has one start only
        if (current && message.type !== 'user.speech_started' && message.text) this.onActivity?.(spaceName);
        if (message.type === 'user.speech_started') {
            if (!current) this.stats.staleFromWorker++;
        } else if (message.type === 'user.partial') {
            if (!current) {
                this.stats.staleFromWorker++;
            } else if (this.hears && !this.hears(spaceName, to, message.text)) {
                // Others are here and these words so far are not for the bot: they are not put on the person's screen as if they were
            } else {
                this.live.set(callKey(spaceName, to), { spaceName, personId: to, turnId: message.turnId, text: message.text });
                if (message.text) this.onHalfHeard?.(spaceName, to, message.text);
                this.draft(spaceName, to, { turnId: message.turnId, state: 'live', text: message.text });
            }
        } else if (message.outcome === 'cleared' || !message.text) {
            // Sound in a group with no words the bot can use is not for it either: it counts against the daily listening (#1859)
            if (current && this.inGroup(spaceName)) this.listening?.add(message.audioMs);
            this.draft(spaceName, to, { turnId: message.turnId, state: 'cleared', text: '' });
        } else if (this.hears && !this.hears(spaceName, to, message.text)) {
            // Others are in the bubble and this was not said to the bot (#1220): it is not kept, offered back or sent. The
            // same for words that only came through in part (#1858): a person talking to someone else is never offered them.
            // The audio went to the listening provider all the same, so it counts against the bot's daily listening (#1859)
            this.stats.unaddressed++;
            this.listening?.add(message.audioMs);
            this.draft(spaceName, to, { turnId: message.turnId, state: 'cleared', text: '' });
        } else if (message.outcome === 'final' && current) {
            this.remember(spaceName, to, message.turnId, message.text);
            this.draft(spaceName, to, { turnId: message.turnId, state: 'final', text: message.text });
        } else {
            // Lost, or finished on a path that has since been replaced: offered back, never sent
            this.stats.staleFromWorker += message.outcome === 'final' ? 1 : 0;
            this.onHalfHeard?.(spaceName, to, message.text);
            this.remember(spaceName, to, message.turnId, message.text);
            this.draft(spaceName, to, { turnId: message.turnId, state: 'lost', text: message.text, reason: message.outcome === 'final' ? 'path' : message.reason });
        }
    }

    private noteTalker(participantId: string): void {
        const player = this.playerIdOf?.(participantId) ?? 0;
        if (player) this.noteWho(player);
    }

    /**
     * A reply was said for this player: who they are is kept now, so the seconds of it that play are still booked for them when
     * they have gone by the time the worker's last report comes (someone who only listened never spoke, so was never noted before).
     */
    noteRecipient(player: number): void {
        this.noteWho(player);
    }

    private noteWho(player: number): void {
        const who = this.talkerOf?.(player) ?? null;
        if (!who) return;
        this.talkers.delete(player);
        this.talkers.set(player, who);
        for (const oldest of this.talkers.keys()) {
            if (this.talkers.size <= MAX_SPOKEN) break;
            this.talkers.delete(oldest);
        }
    }

    /** Who a player is for the books: as they are now, or as they were when they were last here. */
    private talkerFor(player: number): VoiceWho | null {
        return this.talkerOf?.(player) ?? this.talkers.get(player) ?? null;
    }

    /** The audio the hearing took for one stretch of speech, booked for the person who spoke and whoever paid for the hearing. */
    private bookHeard(message: Extract<FromWorker, { type: 'user.turn' }>): void {
        const owner = this.sessions.get(message.sessionId)?.recognition.owner;
        if (!this.meter || owner === undefined) return;
        const player = this.playerIdOf?.(message.participantId) ?? 0;
        this.meter.add({
            part: 'hearing',
            key: `${message.sessionId}:${message.participantId}:${message.epoch}:${message.turnId}`,
            ms: message.audioMs,
            who: player ? this.talkerFor(player) : null,
            owner,
        });
    }

    /** The seconds of a reply that were played, booked for the person it was written for and whoever paid for the voice. */
    private bookSpoken(message: Extract<FromWorker, { type: 'playback.progress' }>): void {
        const owner = this.sessions.get(message.sessionId)?.speech.owner;
        if (!this.meter || owner === undefined || !(message.playedMs > 0)) return;
        const player = this.playerOfSegment?.(message.segmentId);
        this.meter.add({
            part: 'speaking',
            key: `${message.sessionId}:${message.segmentId}`,
            ms: message.playedMs,
            who: player ? this.talkerFor(player) : null,
            owner,
        });
    }

    private draft(spaceName: string, personId: string, draft: VoiceDraft): void {
        this.stats.drafts++;
        this.game.sendDraft(spaceName, personId, draft);
    }

    private noteStart(spaceName: string, personId: string, turnId: string, at: number): void {
        this.speechStarts.set(spokenKey(spaceName, personId, turnId), at);
        for (const oldest of this.speechStarts.keys()) {
            if (this.speechStarts.size <= MAX_SPOKEN) break;
            this.speechStarts.delete(oldest);
        }
    }

    startedAt(spaceName: string, personId: string, turnId: string): number | undefined {
        return this.speechStarts.get(spokenKey(spaceName, personId, turnId));
    }

    private remember(spaceName: string, personId: string, turnId: string, text: string, held = false): void {
        this.spoken.set(spokenKey(spaceName, personId, turnId), { text, used: false, ...(held ? { held } : {}) });
        for (const oldest of this.spoken.keys()) {
            if (this.spoken.size <= MAX_SPOKEN) break;
            this.spoken.delete(oldest);
        }
    }

    /**
     * A chat line that says it was spoken to this bot. It is taken as a request once, and only when the bot did hear
     * those words from that person: anything else (a turn it never heard, the same turn again, other words) is just
     * an ordinary line from them.
     */
    acceptSpoken(spaceName: string, personId: string, turnId: string, text: string): 'new' | 'duplicate' | 'unknown' {
        const heard = this.spoken.get(spokenKey(spaceName, personId, turnId));
        if (!heard || heard.text !== text.trim()) return 'unknown';
        if (heard.used) return 'duplicate';
        heard.used = true;
        return 'new';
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
            this.onSessionEnded?.(spaceName);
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
        // Everything the worker held is gone: no last report will come for any reply, and no session will be answered
        this.unreported.clear();
        this.ending.clear();
        this.answersEnd.clear();
        this.reportArrived?.();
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
        for (const spaceName of spaces) this.onSessionEnded?.(spaceName);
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
        if (sent) this.stats.spoken++;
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

    /** The player numbers of the people in this space with the bot (other bots are not among them). */
    peopleIn(spaceName: string): number[] {
        return [...(this.roster.get(spaceName)?.keys() ?? [])].map((personId) => this.playerIdOf?.(personId) ?? 0).filter((player) => player > 0);
    }

    personIn(spaceName: string, player: number): string | undefined {
        return [...(this.roster.get(spaceName)?.keys() ?? [])].find((personId) => this.playerIdOf?.(personId) === player);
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

    /** When someone last started speaking to the bot in this bubble (performance.now time), or 0. */
    lastSpokenToAt(spaceName: string): number {
        return this.lastSpeechAt.get(spaceName) ?? 0;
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
            this.onStaysText?.(spaceName);
            return { action: 'text' };
        }
        if (this.bubbles.get(spaceName) !== bubble) return { action: 'text' };
        if ('reason' in active) {
            this.log(`voice: ${spaceName} answers in text this time (${active.reason})`);
            // The maker's key or a provider that isn't working is voice paused for the person; a bot that doesn't speak at all (off) is not
            if (PAUSING_REASONS.has(active.reason)) this.pause(spaceName, turn);
            else this.onStaysText?.(spaceName);
            return { action: 'text' };
        }
        if (active.followUpSeconds !== undefined) this.onFollowUpSeconds?.(active.followUpSeconds);
        // Universe AI pays for hearing or speaking: the reply comes out of the person's allowance, which also keeps some for text.
        // Asked before a session is opened again, so a reply that stays in text does not reconnect anyone
        // A further part of a reply read in parts is not counted while the maker's key speaks: Universe AI pays nothing for it
        const counted = !(turn.extra && active.providers.speech.owner);
        if (counted && this.gate && (!active.providers.recognition.owner || !active.providers.speech.owner)) {
            // A further part that would be counted is never said for someone who cannot be named or has gone
            if (turn.extra && (this.gate.personOf(turn) === undefined || (this.playerIdOf && this.personIn(spaceName, turn.playerId!) === undefined))) return { action: 'text' };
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
                } else this.onStaysText?.(spaceName);
                return { action: 'text' };
            }
        }
        if (active.signature !== bubble.signature || bubble.stale) {
            this.reopen(bubble);
            return { action: 'wait' };
        }
        // A part that was not counted says nothing about the allowance: whoever is held back by it stays so
        if (counted) this.resume(spaceName, turn);
        return { action: 'speak', limits: active.replyLimits, ...(active.whole ? { whole: true } : {}) };
    }

    /**
     * Whether a reply could be read to this person here now: the bot speaks here, their audio is connected, they did not
     * choose Text only, their spoken replies are not used up, and no other voice bot is here.
     */
    readsTo(spaceName: string, player: number): boolean {
        if (!this.bubbles.has(spaceName) || !voiceSpeaks(this.botId) || this.crowded(spaceName)) return false;
        const personId = this.personIn(spaceName, player);
        return personId !== undefined && this.chosenModeOf(spaceName, personId) !== 'off' && !this.isHeldBack(spaceName, personId) && this.hasAudience(spaceName, personId);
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
        this.onSessionEnded?.(spaceName);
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

    /**
     * The bot leaves or is switched off: every connection ends. Answers when what the call used has been sent to Orbit (or Orbit would not
     * take it), so whoever switches the server off can wait for it.
     */
    shutdown(): Promise<void> {
        this.shuttingDown = true;
        for (const call of [...this.calls.values()]) this.game.sendDisconnect(call.spaceName, call.participantId);
        for (const bubble of this.bubbles.values()) {
            this.endSession(bubble.sessionId);
            this.onSessionEnded?.(bubble.spaceName);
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
        this.lastSpeechAt.clear();
        this.modes.clear();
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
        this.granted.clear();
        this.listenReasons.clear();
        this.grouped.clear();
        this.otherVoiceBots.clear();
        this.voiceBotNames.clear();
        // A reply still playing is stopped by the end of its session and the worker reports what was played a moment later: that report is
        // booked before the link goes, and what was booked is sent to Orbit after it
        const finish = (): Promise<void> => {
            this.link.close();
            return this.meter?.shutdown() ?? Promise.resolve();
        };
        // Nothing playing (or no link to hear it on): the link closes at once, as it always did
        if (!this.waitsForReports()) return finish();
        return this.lastReports().then(finish);
    }

    private waitsForReports(): boolean {
        return this.link.isUp() && (this.unreported.size > 0 || this.ending.size > 0);
    }

    /** Answers when the worker has reported on every reply it was playing, or when it cannot (link down) or does not within a short wait. */
    private lastReports(): Promise<void> {
        return new Promise<void>((resolve) => {
            const finish = (): void => {
                clearTimeout(timer);
                this.reportArrived = undefined;
                resolve();
            };
            const timer = setTimeout(finish, LAST_REPORT_WAIT_MS);
            this.reportArrived = () => {
                if ((this.unreported.size === 0 && this.ending.size === 0) || !this.link.isUp()) finish();
            };
        });
    }

    hasCall(spaceName: string, personId: string): boolean {
        return this.calls.has(callKey(spaceName, personId));
    }
}

/** Why a bot that doesn't speak now has voice paused for the person (its maker's key or a provider isn't working), not just off. */
const PAUSING_REASONS: ReadonlySet<string> = new Set(['key-down', 'provider']);

const callKey = (spaceName: string, personId: string): string => `${spaceName}\n${personId}`;
/** A held clip before it has a turn: by the sender's own number for it. */
const heldAheadKey = (spaceName: string, personId: string, clipId: string): string => JSON.stringify([spaceName, personId, clipId]);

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
