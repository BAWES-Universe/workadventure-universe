import * as Sentry from "@sentry/svelte";
import Debug from "debug";
import { MapStore, SearchableArrayStore } from "@workadventure/store-utils";
import type { Readable, Writable, Unsubscriber } from "svelte/store";
import { derived, get, writable, readable } from "svelte/store";
import { v4 as uuidv4 } from "uuid";
import { Subject, type Subscription } from "rxjs";
import type { CharacterTextureMessage, SpaceMessageQuote, SpaceMessageReaction } from "@workadventure/messages";
import { AvailabilityStatus, FilterType } from "@workadventure/messages";
import { ChatMessageTypes } from "@workadventure/shared-utils";
import { asError } from "catch-unknown";
import { eventToAbortReason } from "@workadventure/shared-utils/src/Abort/raceAbort";
import { AbortError } from "@workadventure/shared-utils/src/Abort/AbortError";
import type {
    AnyKindOfUser,
    ChatMessage,
    ChatMessageContent,
    ChatMessageReaction,
    ChatMessageType,
    ChatRoom,
    BotTip,
    KeptQuiet,
    NotRead,
    SharedFileInfo,
} from "../ChatConnection";
import { TYPING_STOP_GRACE_MS } from "../ChatConnection";
import LL, { locale } from "../../../../i18n/i18n-svelte";
import { previewLine } from "../../Components/Room/MessageActions/messageActions";
import { iframeListener } from "../../../Api/IframeListener";
import type { SpaceInterface, SpaceUserExtended } from "../../../Space/SpaceInterface";
import type { SpaceRegistryInterface } from "../../../Space/SpaceRegistry/SpaceRegistryInterface";
import { chatVisibilityStore } from "../../../Stores/ChatStore";
import { openChat } from "../../openChat";
import {
    isAChatRoomIsVisible,
    navChat,
    selectedChatMessageToReply,
    shouldRestoreChatStateStore,
} from "../../Stores/ChatStore";
import { selectedRoomStore } from "../../Stores/SelectRoomStore";
import { isBotUser, mapExtendedSpaceUserToChatUser } from "../../UserProvider/ChatUserMapper";
import { parseNoteTranscript, type NoteTranscript } from "../../Bots/BotTranscript";
import { botsToTipAbout } from "../../Bots/BotMentionTip";
import {
    askAgainWords,
    MAX_NEARBY_MENTIONS,
    MentionAlertLimiter,
    shownMentions,
    type MentionCandidate,
    type MentionedPerson,
    type ShownMention,
} from "../../Mentions/Mentions";
import { fileNameOfLink } from "../../../FileViewer/fileKinds";
import { parseBotReplyLimit, type BotReplyLimit } from "../../Bots/BotReplyLimit";
import { parseNearbyToolSignIn, type BotToolSignIn } from "../../Bots/BotToolSignIn";
import { parseNearbyGitHubAccess, type BotGitHubAccess } from "../../Bots/BotGitHubAccess";
import { botAskTapJson, readNearbyBotAsk, type BotAsk, type BotAskTap } from "../../Bots/BotAsk";
import { continuePrivatelyTapJson } from "../../Bots/PrivateAnswer";
import {
    afterTypedSend,
    applyDraftEvent,
    discardDraft,
    editDraft,
    parseBotVoiceDraft,
    sendDraft,
    type BotVoiceDraft,
    type SpokenLine,
} from "../../Bots/BotVoiceDraft";
import { msUntilStale, parseBotSteps, stoppedIfStale, type BotSteps } from "../../Bots/BotSteps";
import {
    clearBotWork,
    cutBotSpeech,
    finishBotReply,
    forgetBotFeelings,
    noteBotError,
    noteBotSteps,
    setBotWriting,
    WAVE_MOOD,
} from "../../Bots/BotMood";
import { isVoiceBotUser, voiceBotCount } from "../../Bots/TwoVoiceBots";
import { gameManager } from "../../../Phaser/Game/GameManager";
import { availabilityStatusStore, requestedCameraState, requestedMicrophoneState } from "../../../Stores/MediaStore";
import { localUserStore } from "../../../Connection/LocalUserStore";
import { MessageNotification } from "../../../Notification/MessageNotification";
import { notificationManager } from "../../../Notification/NotificationManager";
import { blackListManager } from "../../../WebRtc/BlackListManager";
import { isMediaBreakpointUp } from "../../../Utils/BreakpointsUtils";
import { ScriptingOutputAudioStreamManager } from "../../../WebRtc/AudioStream/ScriptingOutputAudioStreamManager";
import { ScriptingInputAudioStreamManager } from "../../../WebRtc/AudioStream/ScriptingInputAudioStreamManager";
import type { MessageUserJoined } from "../../../Connection/ConnexionModels";
import type { RemotePlayersRepository } from "../../../Phaser/Game/RemotePlayersRepository";
import { hideBubbleConfirmationModal } from "../../../Rules/StatusRules/statusChangerFunctions";
import { statusChanger } from "../../../Components/ActionBar/AvailabilityStatus/statusChanger";
import type { GameScene } from "../../../Phaser/Game/GameScene";
import { faviconManager } from "../../../WebRtc/FaviconManager";
import { screenWakeLock } from "../../../Utils/ScreenWakeLock";
import type { PictureStore } from "../../../Stores/PictureStore";
import { CharacterLayerManager } from "../../../Phaser/Entity/CharacterLayerManager";
import { BubbleNotification as BasicNotification } from "../../../Notification/BubbleNotification";
import { formatPeopleNames } from "../../Components/TopRow/TopRowSummary";
import { composerDraftStore } from "../../Stores/ComposerDraftStore";
import {
    isVoiceNoteFileName,
    voiceNoteFromWire,
    voiceNoteToWire,
    type UnsentVoiceNote,
    type VoiceNoteDetails,
} from "../../VoiceNote/VoiceNote";
import { areaChatRooms } from "../../Stores/AreaPresenceStore";
import { rememberProximityChat } from "../../Stores/SayHiCardStore";
import {
    selectedProximitySessionStore,
    stashProximityHistory,
    takeProximityHistory,
    takeLeftWithoutMap,
} from "../../Stores/ProximitySessionStore";
import type { ProximityHistoryStash } from "../../Stores/ProximitySessionStore";
import type { ProximitySession, ProximitySessionMarker } from "./ProximitySessions";
import {
    applyReaction,
    buildQuote,
    isUsableReaction,
    isUsableSharedId,
    quoteContent,
} from "./ProximityMessageRelations";
import {
    DEFAULT_CONTINUATION,
    ROOM_MESSAGES_SESSION_ID,
    buildProximitySessions,
    findNotSentInsertIndex,
    sessionOfStay,
} from "./ProximitySessions";

const debug = Debug("ProximityChatRoom");

// A typing entry expires on its own if no new "typing" event refreshes it, so a lost "stopped typing" event
// can never leave the indicator stuck. The sender says "typing" again every few seconds while keys keep coming.
export const TYPING_EXPIRY_MS = 12000;

/**
 * A bot whose reply words keep coming counts as writing for this long after the last one, so a bot that dies mid-reply
 * can't leave its pen beside the Woka for good. Every new chunk starts it again.
 */
export const BOT_WRITING_EXPIRY_MS = 15000;

/**
 * A person in the space the proximity chat is currently connected to (bubble, meeting or zone).
 * "Yourself" is this tab's own spaceUserId, so other tabs of the same account (clones) are participants.
 */
export interface ProximityChatParticipant {
    readonly id: string;
    readonly name: string;
    readonly pictureStore: PictureStore;
    readonly bot: boolean;
    /** Their chat account, which gives them their colour from People. */
    readonly chatId?: string;
    /** Their account's id, which tells another tab or device of your own account from someone else (a call's walk-up). */
    readonly uuid?: string;
}

/**
 * What the proximity chat is currently connected to:
 * - "none": no space (alone)
 * - "bubble": a proximity bubble
 * - "meeting": a meeting area space, where every member of the space is listed
 * - "stream": a speaker/listener zone, where only the people streaming are listed
 */
export type ProximitySpaceKind = "none" | "bubble" | "meeting" | "stream";

export interface ProximityChatMessageOptions {
    session?: ProximitySessionMarker;
    notSent?: boolean;
    /** The message this one replies to. */
    quotedMessage?: ChatMessage;
    /** Set on the copy of a message shown inside a reply's quote. */
    isQuotedMessage?: boolean;
    /**
     * Sends a reaction on this message to the others and applies it here. Only messages whose id is the same for
     * everyone (sent by this game) get one; without it the message takes no reactions.
     */
    react?: (message: ProximityChatMessage, key: string) => void;
    /** A reply limit the person reached on a bot (#1159): the message is the fixed card. */
    replyLimit?: BotReplyLimit;
    /** A tool's sign-in expired and this person manages the bot (#1819): the message is the Reconnect card. */
    toolSignIn?: BotToolSignIn;
    /** GitHub said no to a bot this person owns (permission card, 7 Dec 2026): the message is that card. */
    githubAccess?: BotGitHubAccess;
    /** A bot's steps line (#1545): the message is that line. */
    steps?: BotSteps;
    /** A card a bot showed this person alone (#1658): the message is that card. */
    ask?: BotAsk;
    /** A reply a bot wrote for this person alone (#1658): it carries "Only you see this reply". */
    privateReply?: boolean;
    /** The line was made from what its sender said out loud to a voice bot (#1664): it carries a small mic mark. */
    spoken?: boolean;
    /** Who sent it, by spaceUserId: what a bot heard in a voice note goes under that sender's note only. */
    fromSpaceUserId?: string;
    /** The line under "{bot} joined the discussion": how to talk to that bot in a bubble with others. */
    botTip?: BotTip;
    /** The message mentions this person: its row is lit for them. */
    mentionsMe?: boolean;
}

/** A steps line still working when this tab leaves stops where it was, so it doesn't spin on (#1545). */
function stopSteps(message: ProximityChatMessage): void {
    message.steps?.update((steps) => (steps?.state === "working" ? { ...steps, state: "stopped" } : steps));
}

/** Bot replies remembered so a voice bot can mark one cut short; a person never talks over one that old. */
const MAX_BOT_REPLIES_KEPT = 64;

/** A note is known by who sent it and the id they chose for it. */
function transcriptKey(senderUserId: string, messageId: string): string {
    return `${senderUserId}|${messageId}`;
}

export class ProximityChatMessage implements ChatMessage {
    isQuotedMessage: boolean | undefined;
    quotedMessage: ChatMessage | undefined;
    isDeleted = writable(false);
    isModified = writable(false);
    canDelete = writable(false);
    canReact = writable(false);
    canReply = writable(false);
    /** Forward is offered on what was said in the conversation, not on a marker, a steps line or a card (nothing is kept, so it can be taken out only). */
    readonly forwardable: boolean;
    reactions: MapStore<string, ChatMessageReaction> = new MapStore();
    /**
     * Set on the local markers written when this tab joins or leaves a group, so the timeline can draw
     * session dividers without ever matching translated text. Local and in memory only.
     */
    session?: ProximitySessionMarker;
    /**
     * Set on a message that was never sent because its conversation ended before its upload finished.
     * Local and in memory only.
     */
    notSent?: boolean;
    /**
     * Set on a bot reply that was still streaming when this tab left the space: the text stops where it was.
     * Local and in memory only.
     */
    stoppedOnLeave?: boolean;
    /** Set on a bot's steps line (#1545): drawn as that line, and replaced as the bot's tools run. */
    steps?: Writable<BotSteps | undefined>;
    /** Set on the fixed card a bot sends one person who reached a reply limit (#1159). Local and in memory only. */
    replyLimit?: BotReplyLimit;
    /** Set on the Reconnect card a bot shows this person alone (#1819). Local and in memory only. */
    toolSignIn?: BotToolSignIn;
    /** Set on the GitHub card a bot shows its owner alone (permission card, 7 Dec 2026). Local and in memory only. */
    githubAccess?: BotGitHubAccess;
    /** Set on a card a bot showed this person alone (#1658): the bot's own events change it as the card ends. */
    ask?: Writable<BotAsk | undefined>;
    /** Set on a reply a bot wrote for this person alone (#1658). Local and in memory only. */
    privateReply?: boolean;
    /** Set on a line made from what its sender said out loud to a voice bot (#1664). */
    spoken?: boolean;
    /** Who sent it, by spaceUserId, when it was sent in this chat: what a bot heard in a note goes under that sender's note only. */
    readonly fromSpaceUserId?: string;
    /** Whether a voice bot's voice stopped part-way through this reply because someone spoke over it (#1665). */
    readonly stoppedBySpeech: Writable<boolean> = writable(false);
    /** Whether a voice bot kept this reply, written for this person alone, from being heard by someone else too (#1993). */
    readonly keptQuiet: Writable<KeptQuiet> = writable("");
    /** Set on a line the game drew under "{bot} joined the discussion": how to talk to that bot. Local and in memory only. */
    botTip?: BotTip;
    /** Set when this message mentions this person: its row is lit for them. */
    mentionsMe?: boolean;
    /** A bot in the bubble told this person it did not read this line of theirs: the note under it, and its Ask / Got it. */
    readonly notRead: Writable<NotRead | undefined> = writable(undefined);
    /** Set on a bot's streamed reply: which reply it is, so its voice can be stopped while it is being heard (round 8). */
    voiceReply?: { responseId: string; botSpaceUserId: string };
    constructor(
        public id: string,
        public sender: AnyKindOfUser,
        public content: Readable<ChatMessageContent>,
        public date: Date,
        public isMyMessage: boolean,
        public type: ChatMessageType,
        private readonly options: ProximityChatMessageOptions = {}
    ) {
        this.session = options.session;
        this.notSent = options.notSent;
        this.replyLimit = options.replyLimit;
        this.toolSignIn = options.toolSignIn;
        this.githubAccess = options.githubAccess;
        this.spoken = options.spoken;
        this.fromSpaceUserId = options.fromSpaceUserId;
        if (options.steps) this.steps = writable(options.steps);
        if (options.ask) this.ask = writable(options.ask);
        this.privateReply = options.privateReply;
        this.botTip = options.botTip;
        this.mentionsMe = options.mentionsMe;
        this.quotedMessage = options.quotedMessage;
        this.isQuotedMessage = options.isQuotedMessage;
        const isConversation =
            !options.session &&
            !options.notSent &&
            !options.isQuotedMessage &&
            !options.replyLimit &&
            !options.toolSignIn &&
            !options.githubAccess &&
            !options.steps &&
            !options.ask &&
            !options.botTip &&
            !options.privateReply;
        const hasContent = type !== "incoming" && type !== "outcoming";
        this.canReact.set(isConversation && hasContent && options.react !== undefined);
        this.canReply.set(isConversation && hasContent);
        this.forwardable = isConversation && hasContent;
    }

    /**
     * The file a picture, video or file message carries, for the chat's "Media, links and files". Its link is in the
     * message itself, so reading it fetches nothing. A gallery lists its files in its content instead.
     */
    get sharedFile(): SharedFileInfo | undefined {
        if (!["image", "video", "file", "audio"].includes(this.type)) return undefined;
        const content = get(this.content);
        if (!content.url) return undefined;
        return {
            name: content.filename || fileNameOfLink(content.url),
            size: undefined,
            voice: content.isVoice === true,
        };
    }

    remove(): void {
        console.info("Function not implemented.");
    }
    edit(newContent: string): Promise<void> {
        console.info("Function not implemented.", newContent);
        return Promise.resolve();
    }
    addReaction(reaction: string): Promise<void> {
        this.options.react?.(this, reaction);
        return Promise.resolve();
    }

    /** What a bot heard in this voice note, shown inside its bubble. Only a voice note takes it. */
    setTranscript(transcript: NoteTranscript | undefined): void {
        if (this.type !== "audio" || !("update" in this.content)) return;
        (this.content as Writable<ChatMessageContent>).update((content) => ({ ...content, transcript }));
    }

    /** No more reactions, for a message carried to the next map: the people it was sent to aren't in its chat. */
    stopReactions(): void {
        this.canReact.set(false);
    }
}

type SoundManager = Pick<GameScene, "playBubbleInSound" | "playBubbleOutSound">;

export class ProximityChatRoom implements ChatRoom {
    id = "proximity";
    name = writable("Proximity Chat");
    type: "direct" | "multiple" = "direct";
    hasUnreadMessages = writable(false);
    unreadNotificationCount = writable(0);
    pictureStore = readable(undefined);
    messages: SearchableArrayStore<string, ChatMessage> = new SearchableArrayStore((item) => item.id);
    messageReactions: MapStore<string, MapStore<string, ChatMessageReaction>> = new MapStore();
    hasPreviousMessage = writable(false);
    isEncrypted = writable(false);
    typingMembers: Writable<Array<{ id: string; name: string | null; pictureStore: PictureStore }>>;
    private _space: SpaceInterface | undefined;
    private _spacePromise: Promise<SpaceInterface | undefined> = Promise.resolve(undefined);
    private spaceMessageSubscription: Subscription | undefined;
    private spaceIsTypingSubscription: Subscription | undefined;
    private spaceMessageReactionSubscription: Subscription | undefined;
    private spaceTranscriptSubscription: Subscription | undefined;
    /**
     * What a bot heard in a note whose message is not here yet (or was sent before it arrived): applied when it comes. Kept by
     * sender and note id together, as the sender chooses the id.
     */
    private readonly pendingTranscripts = new Map<string, NoteTranscript>();
    private spaceReplyLimitSubscription: Subscription | undefined;
    private spaceBotAskSubscription: Subscription | undefined;
    /** The card shown for each card id (#1658), so the bot's next event about it changes that card instead of adding one */
    private askCards = new Map<string, { messageId: string; botSpaceUserId: string }>();
    /** The reply limit card shown for each bot, by bot id, so a newer one replaces it */
    private replyLimitCards = new Map<string, string>();
    /** The Reconnect card each bot showed this person (#1819): the message that holds it, by bot. */
    private toolSignInCards = new Map<string, string>();
    /** The newest word of each bot about its card, kept when it takes the card back so an older one arriving late is ignored */
    private toolSignInRevisions = new Map<string, number>();
    /** The GitHub card each bot showed this person (permission card): the message that holds it, by bot, and its newest word. */
    private gitHubAccessCards = new Map<string, { messageId: string; revision: number }>();
    private spaceVoiceDraftSubscription: Subscription | undefined;
    private spaceVoiceDoneSubscription: Subscription | undefined;
    /**
     * What a voice bot hears this person say (#1664), for them only, above the message box: words filling in, and
     * words that did not come through.
     */
    readonly voiceDrafts: Writable<BotVoiceDraft[]> = writable([]);
    /**
     * Words for the message box, as Edit puts them: what the person was still saying when they sent a typed line.
     * Never sent by themselves.
     */
    readonly voiceWordsForComposer = new Subject<string>();
    // Expiry timers of the typing entries, by spaceUserId of the sender
    private typingExpiryTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
    // Set only while `quoting` runs: the reply the composer took before an upload
    private heldReply: { message: ChatMessage | undefined } | undefined;
    private spaceStreamMessageSubscription: Subscription | undefined;
    // Active stream messages by responseId — updated incrementally as tokens arrive
    private streamMessages: Map<string, ProximityChatMessage> = new Map();
    /** Per reply: the timer that stops a bot's work emoji if its steps line is left working for over an hour. */
    private staleWorkTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
    /** Per bot: the reply its work emoji follows now, so an old reply's timer never clears a newer one's emoji. */
    private workReplyOf: Map<string, string> = new Map();
    // The bots whose reply words are coming in, by spaceUserId, each with the timer that ends it if the words stop
    private botStreaming: Map<string, ReturnType<typeof setTimeout>> = new Map();
    // The last replies of bots, by responseId and the bot that wrote them, kept after they finish so a voice bot can mark one
    private botReplies: Map<string, { message: ProximityChatMessage; sender: string }> = new Map();
    private observeUserJoinedSubscription: Subscription | undefined;
    private observeUserLeftSubscription: Subscription | undefined;
    // Users by spaceUserId
    private users: Map<string, SpaceUserExtended> | undefined;
    private usersUnsubscriber: Unsubscriber | undefined;
    private spaceWatcherUserJoinedObserver: Subscription | undefined;
    private spaceWatcherUserLeftObserver: Subscription | undefined;
    private newChatMessageWritingStatusStreamUnsubscriber: Subscription;
    private hadProximityChatUnsubscriber: Unsubscriber;
    private joinSpaceAbortController: AbortController | undefined;
    areNotificationsMuted = writable(false);
    isRoomFolder = false;
    lastMessageTimestamp = 0;
    hasUserInProximityChat = writable(false);
    private readonly _participants: Writable<ProximityChatParticipant[]> = writable([]);
    /**
     * The other people in the current space, excluding only this tab's own avatar (never by account or uuid).
     */
    public readonly participants: Readable<ProximityChatParticipant[]> = { subscribe: this._participants.subscribe };
    /**
     * Who can be picked from the @ list: the others in the bubble, bots first (a bot only reads a line that mentions it, or starts with
     * its name, when there is company). This tab's own avatar is never listed.
     */
    public readonly mentionables: Readable<MentionCandidate[]> = derived(this._participants, (participants) => {
        const toCandidate = (participant: ProximityChatParticipant): MentionCandidate => ({
            id: participant.id,
            name: participant.name,
            isBot: participant.bot,
            pictureStore: participant.pictureStore,
            chatId: participant.chatId,
        });
        return [
            ...participants.filter((participant) => participant.bot).map(toCandidate),
            ...participants.filter((participant) => !participant.bot).map(toCandidate),
        ];
    });
    /** The bots already told about, in this stay in a bubble: "{bot} joined" is followed by how to talk to it once. */
    private readonly tippedBots = new Set<string>();
    /** The people in the bubble when each of this person's recent lines was sent. */
    private readonly audienceOf = new Map<string, string>();
    /** A mention breaks through a muted chat now and then per sender, never for every line. */
    private readonly mentionAlerts = new MentionAlertLimiter();
    private spaceNotReadSubscription: Subscription | undefined;
    /** Unread messages that mention this person, by session id, next to `_unreadBySession`. */
    private mentionsBySession = new Map<string, number>();
    public readonly unreadMentions: Writable<number> = writable(0);
    private readonly _spaceKind: Writable<ProximitySpaceKind> = writable("none");
    public readonly spaceKind: Readable<ProximitySpaceKind> = { subscribe: this._spaceKind.subscribe };
    private readonly _spaceJoinedAt: Writable<number | undefined> = writable(undefined);
    /**
     * When the current space was joined (ms since epoch), so that a message sent to an earlier group
     * is never shown as the latest message of the current one.
     */
    public readonly spaceJoinedAt: Readable<number | undefined> = { subscribe: this._spaceJoinedAt.subscribe };
    currentMatrixRoom: ChatRoom | undefined;
    currentChatVisibility = false;
    /** The chat state to put back came from the previous map's proximity chat (see stashHistoryForNextScene). */
    private keepCarriedChatState = false;
    /** What this room handed to the next map's proximity chat (see stashHistoryForNextScene). */
    private handedOver: ProximityHistoryStash | undefined;
    /** The end of the stay closed by the hand-over, if one was open: what is written after it goes before it. */
    private handedOverStayEnd: ChatMessage | undefined;
    private _spaceGeneration = 0;
    // The name of the meeting area joined, for its end marker: the display name is reset before leaving.
    private meetingSessionLabel: string | undefined;
    // One id per stay (bubble or meeting), shared by its start and end markers. Undefined when alone.
    private _currentSessionId: string | undefined;
    // Unread messages by session id, in this tab's memory: an ended stay keeps what you didn't read in it.
    private readonly _unreadBySession: Writable<Map<string, number>> = writable(new Map());
    public readonly unreadBySession: Readable<Map<string, number>> = { subscribe: this._unreadBySession.subscribe };
    // Text left in the composer when a stay ended, by session id. Shown as unsent in that stay, never sent on.
    private readonly _unsentDrafts: Writable<Map<string, string>> = writable(new Map());
    // Voice notes recorded for a stay that ended before they were sent, by session id. Same life as the drafts.
    private readonly _unsentVoiceNotes: Writable<Map<string, UnsentVoiceNote>> = writable(new Map());
    /** The timeline split into stays, room messages first, the live one last. */
    public readonly sessions: Readable<ProximitySession<ChatMessage>[]>;

    /** The name of the space this tab is in now (as the bots name it), if any: the chat a nearby artifact card belongs to. */
    public get currentSpaceName(): string | undefined {
        return this._space && !this._space.destroyed ? this._space.getName() : undefined;
    }

    /** The id of the stay this tab is in now, if any. */
    public get currentSessionId(): string | undefined {
        return this._currentSessionId;
    }

    /**
     * Changes every time a space is joined or left. A send captures it at submit time and is dropped
     * if it changed before the send could complete, so a message never goes to a later group.
     */
    public get spaceGeneration(): number {
        return this._spaceGeneration;
    }

    /**
     * True while a message sent now would reach nobody: a space is being joined and is not connected yet, or this map
     * already handed its chats to the next one (the chat stays open while the game gets back in, #958).
     */
    public get isJoiningSpace(): boolean {
        if (this.handedOver) return true;
        return this._space === undefined && this.joinSpaceAbortController !== undefined;
    }

    private unknownUser = {
        chatId: "0",
        uuid: "0",
        availabilityStatus: writable(AvailabilityStatus.ONLINE),
        username: "Unknown",
        pictureStore: readable(undefined),
        roomName: undefined,
        playUri: undefined,
        color: undefined,
        spaceUserId: undefined,
    } as AnyKindOfUser;

    private scriptingOutputAudioStreamManager: ScriptingOutputAudioStreamManager | undefined;
    private scriptingInputAudioStreamManager: ScriptingInputAudioStreamManager | undefined;
    private startListeningToStreamInBubbleStreamUnsubscriber: Subscription;
    private stopListeningToStreamInBubbleStreamUnsubscriber: Subscription;
    private screenWakeRelease: undefined | (() => Promise<void>);

    constructor(
        private _spaceUserId: string,
        private spaceRegistry: SpaceRegistryInterface,
        iframeListenerInstance: Pick<typeof iframeListener, "newChatMessageWritingStatusStream">,
        private remotePlayersRepository: RemotePlayersRepository,
        private soundManager: SoundManager,
        private notifyNewMessage = (message: ProximityChatMessage, mentionsMe = false) => {
            // A mention of this person is told even when the chat is muted (the rule WhatsApp keeps)
            if (!localUserStore.getChatSounds()) return;
            if (get(this.areNotificationsMuted)) {
                // Only a mention of this person is told in a muted chat, and from each person at most once in a while
                const sender = message.sender.spaceUserId ?? message.sender.chatId;
                // A sender that cannot be told apart is not let through a mute: they would hold back everyone else's alerts
                if (!mentionsMe || !sender || !this.mentionAlerts.allow(sender)) return;
            }
            gameManager.getCurrentGameScene().playSound("new-message");
            notificationManager.createNotification(
                new MessageNotification(
                    message.sender.username ?? "unknown",
                    previewLine(message.type, get(message.content), {
                        photo: get(LL).chat.messageActions.photo(),
                        photos: (count) => get(LL).chat.messageActions.photos({ count }),
                        files: (count) => get(LL).chat.messageActions.files({ count }),
                        video: get(LL).chat.messageActions.video(),
                        voice: get(LL).chat.messageActions.voice(),
                        audio: get(LL).chat.messageActions.audio(),
                    }),
                    this.id,
                    get(this.name),
                    mentionsMe ? get(LL).chat.mentions.alert({ name: message.sender.username ?? "unknown" }) : undefined
                )
            );
        }
    ) {
        this.typingMembers = writable([]);
        this.sessions = derived(
            [this.messages, this._spaceJoinedAt, this._unsentDrafts, this._unsentVoiceNotes],
            ([$messages, $spaceJoinedAt, $unsentDrafts, $unsentVoiceNotes]) =>
                buildProximitySessions(
                    Array.from($messages),
                    $spaceJoinedAt,
                    DEFAULT_CONTINUATION,
                    $unsentDrafts,
                    $unsentVoiceNotes
                )
        );
        // The first proximity chat you had is remembered on this device as soon as someone writes in it, whether or not
        // the chat panel is open and before the stay ends: the "Say hi in person" card on the Chats tab never comes back
        // after it. The room messages are not a chat you had, and neither is a stay with only an unsent draft.
        this.hadProximityChatUnsubscriber = this.sessions.subscribe(($sessions) => {
            if ($sessions.some((session) => session.id !== ROOM_MESSAGES_SESSION_ID && session.messages.length > 0)) {
                rememberProximityChat();
            }
        });

        // The chats you had on the previous map, when the scene handed them over.
        const stash = takeProximityHistory();
        const leftWithoutMap = takeLeftWithoutMap();
        if (stash) {
            // Reactions on them would go to this map's bubbles, where nobody has those messages. Replies still quote them.
            for (const message of stash.messages) {
                if (message instanceof ProximityChatMessage) message.stopReactions();
            }
            stash.takenBy = this;
            this.messages.push(...stash.messages);
            this._unreadBySession.set(stash.unreadBySession);
            this.mentionsBySession = new Map(stash.mentionsBySession ?? []);
            this._unsentDrafts.set(stash.unsentDrafts);
            this._unsentVoiceNotes.set(stash.unsentVoiceNotes);
            this.refreshUnreadTotals(stash.unreadBySession);
            const last = stash.messages[stash.messages.length - 1];
            if (last?.date) this.lastMessageTimestamp = last.date.getTime();
            if (stash.chatStateToRestore) {
                this.currentMatrixRoom = stash.chatStateToRestore.proximityChat ? this : stash.chatStateToRestore.room;
                this.currentChatVisibility = stash.chatStateToRestore.visible;
                this.keepCarriedChatState = true;
            }
        }
        // The old map's proximity chat was open: this one takes its place, never a chat that no longer exists.
        // It can also have been opened after the hand-over, while the old map stayed on screen to get back in, even
        // with nothing in it to hand over.
        if (leftWithoutMap) {
            // The game was left: the proximity chat that was open is gone, and nothing opens by itself on the way back.
            if (get(selectedRoomStore) instanceof ProximityChatRoom) selectedRoomStore.set(undefined);
        } else if (stash?.wasSelected || get(selectedRoomStore) instanceof ProximityChatRoom) {
            selectedRoomStore.set(this);
        }

        this.newChatMessageWritingStatusStreamUnsubscriber =
            iframeListenerInstance.newChatMessageWritingStatusStream.subscribe((status) => {
                if (status === ChatMessageTypes.userWriting) {
                    this.startTyping().catch((e) => {
                        console.error("Error while sending typing status", e);
                    });
                } else if (status === ChatMessageTypes.userStopWriting) {
                    this.stopTyping().catch((e) => {
                        console.error("Error while sending typing status", e);
                    });
                }
            });

        this.startListeningToStreamInBubbleStreamUnsubscriber =
            iframeListener.startListeningToStreamInBubbleStream.subscribe((message) => {
                if (!this.scriptingInputAudioStreamManager) {
                    console.error("Trying to start listening to stream in bubble but no bubble has been joined yet");
                    return;
                }
                this.scriptingInputAudioStreamManager.startListeningToAudioStream(message.sampleRate).catch((e) => {
                    console.error("Error while starting listening to streams", e);
                    Sentry.captureException(e);
                });
            });

        this.stopListeningToStreamInBubbleStreamUnsubscriber =
            iframeListener.stopListeningToStreamInBubbleStream.subscribe(() => {
                if (!this.scriptingInputAudioStreamManager) {
                    console.error("Trying to stop listening to stream in bubble but no bubble has been joined yet");
                    return;
                }
                this.scriptingInputAudioStreamManager.stopListeningToAudioStream();
            });
    }

    private inferTypeFromUrl(url: string): ChatMessageType | undefined {
        // Strip query string first — presigned URLs have params after ?
        const pathPart = url.split("?")[0];
        const ext = pathPart.split(".").pop()?.toLowerCase();
        switch (ext) {
            case "png":
            case "jpg":
            case "jpeg":
            case "gif":
            case "webp":
            case "bmp":
            case "svg":
                return "image";
            case "mp4":
            case "webm":
            case "ogg":
            case "mov":
            case "avi":
            case "mkv":
                return "video";
            // Voice notes recorded in WebM and Ogg are stored as .weba and .oga, so they are not read as video.
            case "mp3":
            case "wav":
            case "weba":
            case "oga":
            case "aac":
            case "flac":
            case "m4a":
            case "wma":
                return "audio";
            default:
                return undefined;
        }
    }

    /**
     * Words from a Brick's card (GitHub access, "Carry on"): sent only while a bubble is joined. With none there is nobody to hear
     * them, so they are refused and the card keeps offering them, instead of showing as said (CodeRabbit on db226c08).
     */
    readonly sendMessageTracked = (message: string): Promise<void> => {
        if (!this._space || this._space.destroyed)
            return Promise.reject(new Error("No bubble is joined to send this to"));
        this.sendMessage(message);
        return Promise.resolve();
    };

    sendMessage(
        message: string,
        action: ChatMessageType = "proximity",
        broadcast = true,
        url?: string,
        mediaType?: string,
        mimeType?: string,
        galleryUrls?: string[],
        fileName?: string,
        fileNames?: string[],
        spoken?: SpokenLine,
        voice?: VoiceNoteDetails,
        /** The uploader's receipts for the files in this message: for the server alone, which takes them out. */
        uploadReceipts?: (string | undefined)[],
        picked: MentionedPerson[] = []
    ): void {
        const mentions = [...new Map(picked.map((person) => [person.id, person])).values()].slice(
            0,
            MAX_NEARBY_MENTIONS
        );
        // A line the person sends while a voice bot is still hearing them wins: what they were saying stays a draft
        if (broadcast && !spoken) this.voiceDrafts.update(afterTypedSend);
        // Determine message type from media
        let messageType = action;
        const hasGallery = galleryUrls && galleryUrls.length > 0;
        if (url) {
            // Check URL extension first (always authoritative — the file UUID preserves the extension)
            const urlType = this.inferTypeFromUrl(url);
            if (urlType) {
                messageType = urlType;
            } else if (mimeType?.startsWith("image/")) {
                messageType = "image";
            } else if (mimeType?.startsWith("audio/")) {
                messageType = "audio";
            } else if (mimeType?.startsWith("video/")) {
                messageType = "video";
            } else {
                messageType = "file";
            }
        }
        // If gallery URLs are present, override to gallery type
        if (hasGallery) {
            messageType = "gallery";
        }

        // The nearby chat carries no flag with a file: a note is told from an audio file by its name.
        const isVoice = messageType === "audio" && isVoiceNoteFileName(fileName);
        // A note's length and shape go with it, and the sender's own bubble shows them as the others will.
        const voiceOnWire = isVoice && voice ? voiceNoteToWire(voice) : undefined;

        // Create content message
        const newChatMessageContent = {
            body: message,
            url: url,
            urls: galleryUrls,
            filename: fileName,
            fileNames: fileNames,
            isVoice,
            ...(voiceOnWire ? voiceNoteFromWire(voiceOnWire.voiceDurationMs, voiceOnWire.voiceWaveform) : {}),
            // The people this line mentions, drawn as chips for its sender too
            ...(broadcast && mentions.length > 0 ? { mentions: shownMentions(mentions, undefined) } : {}),
        };

        const spaceUser = this.users?.get(this._spaceUserId);
        let chatUser: AnyKindOfUser = this.unknownUser;
        if (spaceUser) {
            chatUser = mapExtendedSpaceUserToChatUser(spaceUser);
        }

        // A reply quotes the message picked in this chat, then the composer stops replying to it.
        const quotedMessage = broadcast
            ? this.heldReply
                ? this.heldReply.message
                : this.takeMessageToReplyTo()
            : undefined;

        // Create message. Its id goes to the others too, so reactions and replies can point at it.
        const newMessage = new ProximityChatMessage(
            uuidv4(),
            chatUser,
            writable(newChatMessageContent),
            new Date(),
            true,
            messageType,
            {
                quotedMessage,
                react: broadcast ? this.reactToMessage : undefined,
                spoken: spoken !== undefined,
                fromSpaceUserId: this._spaceUserId,
            }
        );

        // Add message to the list
        this.messages.push(newMessage);

        this.lastMessageTimestamp = newMessage.date.getTime();

        // Who was in the bubble for this line: "Ask {bot}" repeats it only to the same people
        if (broadcast) this.rememberAudience(newMessage.id);

        // Use the room connection to send the message to other users of the space
        if (broadcast) {
            this._space?.emitPublicMessage({
                $case: "spaceMessage",
                spaceMessage: {
                    message: message,
                    characterTextures: spaceUser?.characterTextures ?? [],
                    name: chatUser.username ?? "unknown",
                    url: url,
                    mediaType: mediaType,
                    mimeType: mimeType,
                    galleryUrls: galleryUrls ?? [],
                    fileName: fileName,
                    fileNames: fileNames ?? [],
                    id: newMessage.id,
                    replyTo: quotedMessage ? buildQuote(quotedMessage, get(quotedMessage.content)) : undefined,
                    // Which voice bot heard it and which stretch of speech it was, so no other bot takes it for a new request
                    spoken: spoken ? { botId: spoken.botId, turnId: spoken.turnId } : undefined,
                    voiceDurationMs: voiceOnWire?.voiceDurationMs,
                    voiceWaveform: voiceOnWire?.voiceWaveform ?? [],
                    uploadReceipts: (uploadReceipts ?? []).filter(
                        (receipt): receipt is string => receipt !== undefined
                    ),
                    provenFileIds: [],
                    // Carried with the line, never guessed from its words: a bot reads a line that mentions it
                    mentions: mentions.map((person) => person.id),
                },
            });
        }

        if (messageType === "proximity") {
            // Send local message to WorkAdventure scripting API
            try {
                iframeListener.sendUserInputChat(message, undefined);
            } catch (e) {
                console.error("Error while sending message to WorkAdventure scripting API", e);
            }
        }
    }

    /**
     * The line under "{bot} joined the discussion" for each bot that now needs it (see botsToTipAbout): how to talk to it in a bubble
     * with others. Local, like the line for someone joining: it is sent to nobody, and everyone in the bubble draws their own.
     */
    private addBotTipLines(users: Iterable<SpaceUserExtended>): void {
        for (const bot of botsToTipAbout(users, this._spaceUserId, this.tippedBots)) {
            const me = this.users?.get(this._spaceUserId);
            const person = { id: bot.spaceUserId, name: bot.name };
            const line = new ProximityChatMessage(
                uuidv4(),
                me ? mapExtendedSpaceUserToChatUser(me) : this.unknownUser,
                writable({
                    body: get(LL).chat.mentions.botTip({ bot: person.name }),
                    url: undefined,
                    urls: undefined,
                    filename: undefined,
                    fileNames: undefined,
                }),
                new Date(),
                true,
                "incoming",
                { botTip: { bot: person } }
            );
            this.messages.push(line);
            this.lastMessageTimestamp = line.date.getTime();
        }
    }

    /**
     * A bot in the bubble told this person it did not read their line: the note goes under it. Only the person's own line takes it, and
     * only from the bot that sent it (the game server already refuses anyone else).
     */
    private showNotRead(note: { messageId: string }, bot: { spaceUserId: string; name: string }): void {
        const message = this.messages.get(note.messageId);
        if (!(message instanceof ProximityChatMessage) || !message.isMyMessage) return;
        message.notRead.set({
            // The name the bubble shows for the bot, never one the bot sent: the note and the resent words use it
            bot: { id: bot.spaceUserId, name: bot.name },
            words: get(message.content).body,
            canAsk: this.audienceSignature() === this.audienceOf.get(note.messageId),
        });
    }

    /** Who is in the bubble besides this person, as one string that changes when anyone comes or goes. */
    private audienceSignature(): string {
        return Array.from(this.users?.keys() ?? [])
            .filter((id) => id !== this._spaceUserId)
            .sort()
            .join(",");
    }

    /**
     * Someone came or left: a note offers "Ask" only while the bubble is the one its line was said to (the click would refuse it
     * otherwise), so it goes away when others come and is back when they leave again.
     */
    private refreshNotReadAsk(): void {
        const now = this.audienceSignature();
        for (const [messageId, audience] of this.audienceOf) {
            const message = this.messages.get(messageId);
            if (!(message instanceof ProximityChatMessage)) continue;
            const note = get(message.notRead);
            const same = audience === now;
            if (note && note.canAsk !== same) message.notRead.set({ ...note, canAsk: same });
        }
    }

    private rememberAudience(messageId: string): void {
        this.audienceOf.set(messageId, this.audienceSignature());
        // Only the latest lines can still be explained: the oldest are forgotten
        if (this.audienceOf.size > 100) {
            const oldest = this.audienceOf.keys().next().value;
            if (oldest !== undefined) this.audienceOf.delete(oldest);
        }
    }

    /** "Ask {bot}" under the note: the same words again, with the bot mentioned, and the note is gone. */
    askAgain(message: ChatMessage): void {
        if (!(message instanceof ProximityChatMessage)) return;
        const note = get(message.notRead);
        if (!note) return;
        // The bubble is not the one the line was said in: it would reach people who never heard it, so nothing is sent
        if (!note.canAsk || this.audienceSignature() !== this.audienceOf.get(message.id)) {
            message.notRead.set({ ...note, canAsk: false });
            return;
        }
        message.notRead.set(undefined);
        if (!this.users?.has(note.bot.id)) return;
        this.sendMentioning(askAgainWords(note.words, note.bot.name), [note.bot]);
    }

    /** "Got it": the note is gone. */
    dismissNotRead(message: ChatMessage): void {
        if (message instanceof ProximityChatMessage) message.notRead.set(undefined);
    }

    /** Words with the people picked from the @ list. */
    sendMentioning(message: string, mentions: MentionedPerson[]): void {
        this.sendMessage(
            message,
            "proximity",
            true,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            mentions
        );
    }

    private addEnteringChatWithUsers(users: SpaceUserExtended[]) {
        let userNames: string;
        if (Intl.ListFormat) {
            const formatter = new Intl.ListFormat(get(locale), { style: "long", type: "conjunction" });
            userNames = formatter.format(users.map((user) => user.name));
        } else {
            // For old browsers
            userNames = users.map((user) => user.name).join(", ");
        }
        const participants = users.map((user) => user.name);
        const label = formatPeopleNames(participants, {
            two: get(LL).chat.topRow.twoNames,
            more: get(LL).chat.topRow.moreNames,
        });
        this.addSessionMarker(get(LL).chat.timeLine.newDiscussion({ userNames }), "incoming", {
            kind: "start",
            label,
            participants,
            participantIds: users.map((user) => user.spaceUserId),
            isArea: false,
            sessionId: this._currentSessionId,
        });
    }

    /**
     * Writes a local session marker (joined or left a group). Never sent over the network.
     */
    private addSessionMarker(body: string, type: "incoming" | "outcoming", session: ProximitySessionMarker): void {
        const marker = this.createSessionMarker(body, type, session);
        this.messages.push(marker);
        this.lastMessageTimestamp = marker.date.getTime();
    }

    private createSessionMarker(
        body: string,
        type: "incoming" | "outcoming",
        session: ProximitySessionMarker
    ): ProximityChatMessage {
        const spaceUser = this.users?.get(this._spaceUserId);
        return new ProximityChatMessage(
            uuidv4(),
            spaceUser ? mapExtendedSpaceUserToChatUser(spaceUser) : this.unknownUser,
            writable({ body, url: undefined, urls: undefined, filename: undefined, fileNames: undefined }),
            new Date(),
            true,
            type,
            { session }
        );
    }

    /**
     * Puts back a message that was never sent because its conversation ended before its upload finished.
     * It goes at the end of the group it was written in, marked as not sent, and is never broadcast.
     */
    public addNotSentMessage(body: string, fileNames: string[], submittedAt: Date): void {
        const spaceUser = this.users?.get(this._spaceUserId);
        const message = new ProximityChatMessage(
            uuidv4(),
            spaceUser ? mapExtendedSpaceUserToChatUser(spaceUser) : this.unknownUser,
            writable({
                body,
                url: undefined,
                urls: undefined,
                filename: undefined,
                fileNames: fileNames.length > 0 ? fileNames : undefined,
            }),
            submittedAt,
            true,
            "proximity",
            { notSent: true }
        );
        if (this.handedOver) {
            // Written after this room handed its chats to the next map: it goes along with them, in the stay it was
            // written in (and shows here too, while this chat is still on screen).
            this.carryNotSentMessage(message, this.handedOverStayEnd);
        }
        // Insert it at the end of its own group, in one update. SearchableArrayStore implements the inserting form
        // of splice, but only declares the removing one.
        const messages = this.messages as unknown as {
            splice(start: number, deleteCount: number, ...items: ChatMessage[]): ChatMessage[];
        };
        messages.splice(findNotSentInsertIndex(get(this.messages), submittedAt), 0, message);
    }

    /**
     * A not-sent message written in the previous map's chat after it handed its chats over: at the end of the stay
     * closed by the hand-over (before its end), or else where it was written, as the previous map's chat shows it.
     */
    public carryNotSentMessage(message: ChatMessage, stayEnd: ChatMessage | undefined) {
        if (this.handedOver) {
            if (this.handedOver.takenBy) this.handedOver.takenBy.carryNotSentMessage(message, stayEnd);
            else this.handedOver.messages.splice(carriedIndex(this.handedOver.messages, stayEnd, message), 0, message);
            return;
        }
        const messages = this.messages as unknown as {
            splice(start: number, deleteCount: number, ...items: ChatMessage[]): ChatMessage[];
        };
        messages.splice(carriedIndex(Array.from(get(this.messages)), stayEnd, message), 0, message);
    }

    private addIncomingUser(spaceUser: SpaceUserExtended): void {
        this.sendMessage(get(LL).chat.timeLine.incoming({ userName: spaceUser.name }), "incoming", false);
        /*const newChatUser = mapExtendedSpaceUserToChatUser(spaceUser);

        //if (userUuid === this._userUuid) return;
        this._connection.connectedUsers.update((users) => {
            users.set(userId, newChatUser);
            return users;
        });
        this.membersId.push(userId.toString());*/
    }

    /** Said once to everyone in the bubble, as the line for someone joining is: it is not sent to anyone. */
    private addTwoVoiceBotsLine(): void {
        this.sendMessage(get(LL).chat.timeLine.twoVoiceBots(), "incoming", false);
    }

    /** Only this person sees it: the bot's wave on its box is what others see (#1670). */
    private addVoiceDoneLine(botName: string): void {
        this.sendMessage(get(LL).chat.timeLine.voiceDone({ botName }), "incoming", false);
    }

    private addOutcomingUser(spaceUser: SpaceUserExtended): void {
        this.noteBotStreaming(spaceUser.spaceUserId, false);
        forgetBotFeelings(spaceUser.spaceUserId);
        this.sendMessage(get(LL).chat.timeLine.outcoming({ userName: spaceUser.name }), "outcoming", false);
        this.removeTypingUserbyID(spaceUser.spaceUserId.toString());

        /*this._connection.connectedUsers.update((users) => {
            users.delete(userId);
            return users;
        });
        this.membersId = this.membersId.filter((id) => id !== userId.toString());*/
    }

    /**
     * Add a message from a remote user to the proximity chat.
     */
    private addNewMessage(
        message: string,
        senderUserId: string,
        characterTextures: CharacterTextureMessage[],
        name: string,
        url?: string | null,
        mediaType?: string | null,
        mimeType?: string | null,
        galleryUrls?: string[] | null,
        fileName?: string | null,
        fileNames?: string[] | null,
        sharedId?: string | null,
        replyTo?: SpaceMessageQuote | null,
        spoken?: boolean,
        voiceDurationMs?: number | null,
        voiceWaveform?: number[] | null,
        mentionedIds?: string[] | null
    ): void {
        // Ignore messages from the current user
        if (senderUserId === this._spaceUserId) {
            return;
        }

        // The same message from the same sender again (a resend) is already here. Someone else reusing that id still
        // gets their message shown, under a local id below, so they can't hide or take over the original.
        if (isUsableSharedId(sharedId)) {
            const existing = this.messages.get(sharedId);
            if (existing?.sender?.spaceUserId === senderUserId) {
                return;
            }
        }

        // Determine message type from media
        let messageType: ChatMessageType = "proximity";
        const hasGallery = galleryUrls && galleryUrls.length > 0;
        if (url) {
            // Check URL extension first (always authoritative — the file UUID preserves the extension)
            const urlType = this.inferTypeFromUrl(url);
            if (urlType) {
                messageType = urlType;
            } else if (mimeType?.startsWith("image/")) {
                messageType = "image";
            } else if (mimeType?.startsWith("audio/")) {
                messageType = "audio";
            } else if (mimeType?.startsWith("video/")) {
                messageType = "video";
            } else {
                messageType = "file";
            }
        }
        // If gallery URLs are present, override to gallery type
        if (hasGallery) {
            messageType = "gallery";
        }

        const isVoice = messageType === "audio" && isVoiceNoteFileName(fileName ?? undefined);

        // Who the line mentions: the people in the bubble it names, with which one is this person
        const mentions: ShownMention[] = [];
        for (const id of mentionedIds ?? []) {
            if (mentions.length >= MAX_NEARBY_MENTIONS) break;
            const name = this.users?.get(id)?.name;
            if (name && !mentions.some((mention) => mention.id === id))
                mentions.push(...shownMentions([{ id, name }], this._spaceUserId));
        }
        const mentionsMe = mentions.some((mention) => mention.me);

        // Create content message
        const newChatMessageContent = {
            body: message,
            url: url ?? undefined,
            urls: galleryUrls ?? undefined,
            filename: fileName ?? undefined,
            fileNames: fileNames ?? undefined,
            isVoice,
            // The length and shape its sender measured; a note without them is read from its file.
            ...(isVoice ? voiceNoteFromWire(voiceDurationMs, voiceWaveform) : {}),
            ...(mentions.length > 0 ? { mentions } : {}),
        };

        const spaceUser = this.users?.get(senderUserId);
        let chatUser: AnyKindOfUser = this.unknownUser;
        if (spaceUser) {
            chatUser = mapExtendedSpaceUserToChatUser(spaceUser);
        }

        if (characterTextures.length > 0) {
            chatUser.pictureStore = readable<string | undefined>(undefined, (set) => {
                CharacterLayerManager.wokaBase64(characterTextures)
                    .then((wokaBase64) => {
                        set(wokaBase64);
                    })
                    .catch((e) => {
                        Sentry.captureException(e);
                        console.warn("Error while getting woka base64", e);
                    });
            });
        }

        if (name) {
            chatUser.username = name;
        }

        // The sender's id is shared by everyone who got the message, so reactions find it. Bots and older games
        // send none: the message then gets a local id and takes no reactions.
        const isShared = isUsableSharedId(sharedId) && !this.messages.has(sharedId);
        const newMessage = new ProximityChatMessage(
            isShared ? sharedId : uuidv4(),
            chatUser,
            writable(newChatMessageContent),
            new Date(),
            false,
            messageType,
            {
                quotedMessage: replyTo ? this.resolveQuote(replyTo) : undefined,
                react: isShared ? this.reactToMessage : undefined,
                spoken,
                fromSpaceUserId: senderUserId,
                mentionsMe,
            }
        );

        // Add message to the list
        this.messages.push(newMessage);
        const noteKey = transcriptKey(senderUserId, newMessage.id);
        const heard = this.pendingTranscripts.get(noteKey);
        if (heard) {
            this.pendingTranscripts.delete(noteKey);
            newMessage.setTranscript(heard);
        }

        this.lastMessageTimestamp = newMessage.date.getTime();

        this.notifyNewMessage(newMessage, mentionsMe);

        this.markUnread(mentionsMe);
        // Send bubble message to WorkAdventure scripting API (text only)
        if (messageType === "proximity") {
            try {
                iframeListener.sendUserInputChat(message, senderUserId);
            } catch (e) {
                console.error("Error while sending message to WorkAdventure scripting API", e);
            }
        }
    }

    /**
     * Sends with a reply the composer took before an upload: that one is quoted (or none), whatever is picked by now.
     * `send` runs at once.
     */
    quoting(reply: ChatMessage | undefined, send: () => void): void {
        this.heldReply = { message: reply };
        try {
            send();
        } finally {
            this.heldReply = undefined;
        }
    }

    /**
     * The message the composer is replying to, when it is one of this chat's, and stops replying to it. A reply picked
     * in another chat stays for that chat.
     */
    takeMessageToReplyTo(): ChatMessage | undefined {
        const selected = get(selectedChatMessageToReply);
        if (!selected || this.messages.get(selected.id) !== selected) return undefined;
        selectedChatMessageToReply.set(null);
        return selected;
    }

    /** The message a received reply quotes: our own copy when we have it, else what the reply says it was. */
    private resolveQuote(quote: SpaceMessageQuote): ChatMessage {
        const original = isUsableSharedId(quote.id) ? this.messages.get(quote.id) : undefined;
        if (original && !(original instanceof ProximityChatMessage && original.session)) return original;

        const isMine = quote.senderUserId !== undefined && quote.senderUserId === this._spaceUserId;
        const spaceUser = quote.senderUserId ? this.users?.get(quote.senderUserId) : undefined;
        const sender: AnyKindOfUser = spaceUser
            ? mapExtendedSpaceUserToChatUser(spaceUser)
            : { ...this.unknownUser, username: quote.name || this.unknownUser.username };
        const content = quoteContent(quote);
        const type: ChatMessageType =
            content.urls !== undefined
                ? "gallery"
                : content.url
                ? this.inferTypeFromUrl(content.url) ?? "file"
                : "proximity";
        return new ProximityChatMessage(quote.id, sender, writable(content), new Date(), isMine, type, {
            isQuotedMessage: true,
        });
    }

    /** Toggles this tab's reaction on a nearby message, here and for the others. */
    private readonly reactToMessage = (message: ProximityChatMessage, key: string): void => {
        if (!isUsableReaction(key) || !get(message.canReact) || this.messages.get(message.id) !== message) return;
        const add = !message.reactions.get(key)?.users.has(this._spaceUserId);
        const spaceUser = this.users?.get(this._spaceUserId);
        const me = spaceUser ? mapExtendedSpaceUserToChatUser(spaceUser) : this.unknownUser;
        if (
            !applyReaction(message.reactions, key, this._spaceUserId, me, add, true, (k) =>
                this.reactToMessage(message, k)
            )
        ) {
            return;
        }
        this._space?.emitPublicMessage({
            $case: "spaceMessageReaction",
            spaceMessageReaction: { messageId: message.id, reaction: key, add },
        });
    };

    /**
     * A bot's steps line (#1545): one line the bot replaces while its tools run, then folds into a summary. Only a
     * bot draws one. It counts nothing as unread and opens nothing: the answer that follows does.
     */
    private showBotSteps(
        senderId: string,
        responseId: string,
        json: string,
        text: string | undefined,
        isFinal: boolean
    ) {
        const spaceUser = this.users?.get(senderId);
        if (!spaceUser || !isBotUser(spaceUser)) return;
        let field: unknown;
        try {
            field = JSON.parse(json);
        } catch {
            return;
        }
        const steps = parseBotSteps(field);
        if (!steps) return;
        // The emoji beside the bot's Woka while it works (#1667): only this nearby chat's steps line drives it
        // A line left "working" for over an hour is stopped (it is drawn so), so the emoji ends with it
        const checked = stoppedIfStale(steps, Date.now());
        noteBotSteps(senderId, responseId, checked.steps);
        this.workReplyOf.set(senderId, responseId);
        const earlier = this.staleWorkTimers.get(responseId);
        if (earlier) clearTimeout(earlier);
        this.staleWorkTimers.delete(responseId);
        const wait = isFinal ? undefined : msUntilStale(steps, Date.now());
        if (wait !== undefined) {
            this.staleWorkTimers.set(
                responseId,
                setTimeout(() => {
                    this.staleWorkTimers.delete(responseId);
                    if (this.workReplyOf.get(senderId) === responseId) clearBotWork(senderId);
                }, wait)
            );
        }
        // The plain text, for wherever the chat names a message in words
        const body = {
            body: text ?? steps.line,
            url: undefined,
            urls: undefined,
            filename: undefined,
            fileNames: undefined,
        };
        const shown = this.streamMessages.get(responseId);
        if (shown?.steps) {
            shown.steps.set(steps);
            (shown.content as Writable<ChatMessageContent>).set(body);
        } else if (!shown) {
            const line = new ProximityChatMessage(
                uuidv4(),
                mapExtendedSpaceUserToChatUser(spaceUser),
                writable(body),
                new Date(),
                false,
                "proximity",
                { steps }
            );
            this.streamMessages.set(responseId, line);
            this.messages.push(line);
            this.lastMessageTimestamp = line.date.getTime();
        }
        if (isFinal) this.streamMessages.delete(responseId);
    }

    /** Ends the timers that stop a bot's work emoji; the emoji itself is reset by whoever calls this. */
    private clearStaleWorkTimers(): void {
        this.staleWorkTimers.forEach((timer) => clearTimeout(timer));
        this.staleWorkTimers.clear();
        this.workReplyOf.clear();
    }

    /**
     * How a bot feels as it says its reply (#1667), or nothing when the reply came without a mood. Its tile also plays
     * what fits the reply once (Living Bricks), from the steps line and the person's mood on the reply.
     */
    private showBotMood(senderId: string, mood: string | undefined): void {
        const spaceUser = this.users?.get(senderId);
        if (!spaceUser || !isBotUser(spaceUser)) return;
        finishBotReply(senderId, mood);
    }

    /** A bot's reply ended in an error: its tile looks concerned, once. */
    private showBotError(senderId: string): void {
        const spaceUser = this.users?.get(senderId);
        if (!spaceUser || !isBotUser(spaceUser)) return;
        noteBotError(senderId);
    }

    /**
     * Whether a bot writes a reply in this nearby chat right now, for the pen beside its Woka: it is typing, or its
     * words are coming in. This covers the writing that has no tool call, which the steps line cannot show. Nothing here
     * is kept for a direct message: that chat never comes through this room.
     */
    private refreshBotWriting(senderId: string): void {
        const typing = get(this.typingMembers).some((member) => member.id === senderId);
        const writing = typing || this.botStreaming.has(senderId);
        if (writing) {
            const spaceUser = this.users?.get(senderId);
            if (!spaceUser || !isBotUser(spaceUser)) return;
        }
        setBotWriting(senderId, writing);
    }

    /** A chunk of a bot's reply came (it is writing), or its last one (it is done): the pen follows. */
    private noteBotStreaming(senderId: string, streaming: boolean): void {
        const timer = this.botStreaming.get(senderId);
        if (timer) clearTimeout(timer);
        if (streaming) {
            this.botStreaming.set(
                senderId,
                setTimeout(() => {
                    this.botStreaming.delete(senderId);
                    this.refreshBotWriting(senderId);
                }, BOT_WRITING_EXPIRY_MS)
            );
        } else {
            this.botStreaming.delete(senderId);
        }
        this.refreshBotWriting(senderId);
    }

    private clearBotStreaming(): void {
        for (const timer of this.botStreaming.values()) clearTimeout(timer);
        this.botStreaming.clear();
    }

    /**
     * A voice bot's voice stopped part-way through one of its replies because someone spoke over it (#1665). Only the bot
     * that wrote the reply can say so: the line is drawn under it, and the text is untouched.
     */
    private markStoppedBySpeech(sender: string, responseId: string): void {
        const reply = this.botReplies.get(responseId);
        if (reply && reply.sender === sender) {
            reply.message.stoppedBySpeech.set(true);
            // The Brick's tile ends its speaking pose at once
            cutBotSpeech(sender);
        }
    }

    /**
     * A voice bot did not say one of its replies out loud, or stopped saying it, because it was written for this person
     * alone and someone else would have heard it (#1993). Only the bot that wrote the reply can say so: the line is
     * drawn under it, and the text is untouched. Anything but the two words the bot may send is ignored.
     */
    private markKeptQuiet(sender: string, responseId: string, how: string): void {
        if (how !== "unsaid" && how !== "stopped") return;
        const reply = this.botReplies.get(responseId);
        if (reply && reply.sender === sender) reply.message.keptQuiet.set(how);
    }

    /** What a voice bot says it hears. A finished stretch whose every word came through goes out as this person's own line. */
    private onVoiceDraft(event: NonNullable<ReturnType<typeof parseBotVoiceDraft>>): void {
        const change = applyDraftEvent(get(this.voiceDrafts), event);
        this.voiceDrafts.set(change.drafts);
        if (change.send) this.sendSpokenLine(change.send);
        if (change.toComposer) this.voiceWordsForComposer.next(change.toComposer);
        if (event.kind === "lost" && change.drafts.some((draft) => draft.turnId === event.turnId)) {
            // Words that did not come through wait for a choice: the chat opens if it is closed
            openChat("bubble");
            this.showIfNothingOpen();
        }
    }

    /** What the person said, as their own line in the chat: with the mic mark, and the bot and turn named on it. */
    private sendSpokenLine(line: SpokenLine): void {
        this.sendMessage(
            line.text,
            "proximity",
            true,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            line
        );
    }

    /** Send on a draft offered back: its words go out as their line. */
    sendVoiceDraft(turnId: string): void {
        const change = sendDraft(get(this.voiceDrafts), turnId);
        this.voiceDrafts.set(change.drafts);
        if (change.send) this.sendSpokenLine(change.send);
    }

    /** Discard: the words are gone. */
    discardVoiceDraft(turnId: string): void {
        this.voiceDrafts.set(discardDraft(get(this.voiceDrafts), turnId));
    }

    /** Edit: the words leave the draft, to be put in the message box and sent as typed. Undefined if there is nothing to edit. */
    editVoiceDraft(turnId: string): string | undefined {
        const edited = editDraft(get(this.voiceDrafts), turnId);
        this.voiceDrafts.set(edited.drafts);
        return edited.text;
    }

    /** No more drafts: the person left the bubble, so nothing a bot said there is theirs to send any more. */
    private endVoiceDrafts(): void {
        this.spaceVoiceDraftSubscription?.unsubscribe();
        this.spaceVoiceDoneSubscription?.unsubscribe();
        this.spaceNotReadSubscription?.unsubscribe();
        this.voiceDrafts.set([]);
    }

    /** The fixed reply limit card, in place of the bot's last one, opening the chat if it is closed. */
    private showReplyLimit(replyLimit: BotReplyLimit, senderSpaceUserId: string): void {
        const shown = this.replyLimitCards.get(replyLimit.botId);
        if (shown) this.messages.delete(shown);
        // The sender as this chat knows them (with their picture and status), as for the bot's streamed replies
        const spaceUser = this.users?.get(senderSpaceUserId);
        const card = new ProximityChatMessage(
            uuidv4(),
            spaceUser ? mapExtendedSpaceUserToChatUser(spaceUser) : this.unknownUser,
            writable({ body: "", url: undefined, urls: undefined, filename: undefined, fileNames: undefined }),
            new Date(),
            false,
            "proximity",
            { replyLimit }
        );
        this.replyLimitCards.set(replyLimit.botId, card.id);
        this.removeTypingUserbyID(senderSpaceUserId);
        this.messages.push(card);
        this.lastMessageTimestamp = card.date.getTime();
        // Unread like any message that arrives, so another open room still shows it came
        this.markUnread();
        openChat("bubble");
        this.showIfNothingOpen();
    }

    /**
     * A card a bot shows this person alone, or a reply only they need (#1658). A card the bot sends again with the same id
     * (it ended, or the person came back) changes the card already shown; a card that is new is pinned above the message
     * box while it waits, and stays in the chat as it ended.
     */
    private onBotAsk(
        event: { botId: string; botName: string; kind: string; id: string; revision: number; body: string },
        senderSpaceUserId: string
    ): void {
        if (event.kind === "reply") {
            const body = event.body.trim();
            if (!body) return;
            this.addBotCardMessage(senderSpaceUserId, { privateReply: true }, body, `${event.botId}-reply-${event.id}`);
            return;
        }
        if (event.kind === "signin") {
            this.onToolSignIn(event, senderSpaceUserId);
            return;
        }
        if (event.kind === "github") {
            this.onGitHubAccess(event, senderSpaceUserId);
            return;
        }
        if (event.kind !== "card") return;
        const ask = readNearbyBotAsk(event.body, Date.now());
        if (!ask || ask.id !== event.id) return;
        const shown = this.askCards.get(ask.id);
        const shownMessage = shown ? this.messages.get(shown.messageId) : undefined;
        if (shown && shownMessage instanceof ProximityChatMessage && shownMessage.ask) {
            // A card is the bot's own: another bot that uses the same card id cannot change it or take its taps
            if (shown.messageId !== `${event.botId}-ask-${ask.id}`) return;
            // Only the bot's own newer word changes a card; an older one that arrives late is ignored
            const current = get(shownMessage.ask);
            if (current && ask.revision >= current.revision) shownMessage.ask.set(ask);
            this.askCards.set(ask.id, { messageId: shown.messageId, botSpaceUserId: senderSpaceUserId });
            return;
        }
        const message = this.addBotCardMessage(senderSpaceUserId, { ask }, "", `${event.botId}-ask-${ask.id}`);
        if (message) this.askCards.set(ask.id, { messageId: message.id, botSpaceUserId: senderSpaceUserId });
    }

    /**
     * The Reconnect card a bot shows this person alone when a tool's sign-in expired (#1819): pinned above the message
     * box. The bot's newer word replaces the one shown; an empty list takes the card back (the sign-in is back).
     */
    private onToolSignIn(
        event: { botId: string; botName: string; id: string; revision: number; body: string },
        senderSpaceUserId: string
    ): void {
        const toolSignIn = parseNearbyToolSignIn(event.body, event.botId, event.botName);
        if (!toolSignIn) return;
        const lastRevision = this.toolSignInRevisions.get(toolSignIn.botId);
        // Only the bot's own newer word changes the card (also after it took the card back); an older one that arrives late is ignored
        if (lastRevision !== undefined && event.revision < lastRevision) return;
        this.toolSignInRevisions.set(toolSignIn.botId, event.revision);
        const shown = this.toolSignInCards.get(toolSignIn.botId);
        if (shown) this.messages.delete(shown);
        this.toolSignInCards.delete(toolSignIn.botId);
        if (toolSignIn.lost.length === 0) return;
        const message = this.addBotCardMessage(
            senderSpaceUserId,
            { toolSignIn },
            "",
            `${toolSignIn.botId}-signin-${event.revision}`
        );
        if (message) this.toolSignInCards.set(toolSignIn.botId, message.id);
    }

    /**
     * The card a bot shows its owner alone when GitHub said no to it (permission card, mock approved 7 Dec 2026): pinned above
     * the message box. The bot's newer card replaces the one it showed; an older one that arrives late is ignored.
     */
    private onGitHubAccess(
        event: { botId: string; botName: string; id: string; revision: number; body: string },
        senderSpaceUserId: string
    ): void {
        const githubAccess = parseNearbyGitHubAccess(event.body, event.botId, event.botName);
        if (!githubAccess) return;
        const shown = this.gitHubAccessCards.get(githubAccess.botId);
        if (shown && event.revision <= shown.revision) return;
        if (shown) this.messages.delete(shown.messageId);
        this.gitHubAccessCards.delete(githubAccess.botId);
        const message = this.addBotCardMessage(
            senderSpaceUserId,
            { githubAccess },
            "",
            `${githubAccess.botId}-github-${event.revision}`
        );
        if (message)
            this.gitHubAccessCards.set(githubAccess.botId, { messageId: message.id, revision: event.revision });
    }

    private addBotCardMessage(
        senderSpaceUserId: string,
        options: ProximityChatMessageOptions,
        body: string,
        id: string
    ): ProximityChatMessage | undefined {
        if (this.messages.get(id)) return undefined;
        // The sender as this chat knows them (with their picture and status), as for the bot's streamed replies
        const spaceUser = this.users?.get(senderSpaceUserId);
        const message = new ProximityChatMessage(
            id,
            spaceUser ? mapExtendedSpaceUserToChatUser(spaceUser) : this.unknownUser,
            writable({ body, url: undefined, urls: undefined, filename: undefined, fileNames: undefined }),
            new Date(),
            false,
            "proximity",
            options
        );
        this.removeTypingUserbyID(senderSpaceUserId);
        this.messages.push(message);
        this.lastMessageTimestamp = message.date.getTime();
        // Unread like any message that arrives, so another open room still shows it came
        this.markUnread();
        openChat("bubble");
        this.showIfNothingOpen();
        return message;
    }

    /**
     * A tap on a card in nearby chat (#1658): only the card's id and revision and what was tapped, sent to the bot that
     * showed it and to nobody else. The bot server decides what it means and edits the card.
     */
    async answerBotAsk(ask: Pick<BotAsk, "id" | "revision">, tap: BotAskTap): Promise<void> {
        const shown = this.askCards.get(ask.id);
        const space = this._space;
        if (!shown || !space || space.destroyed) throw new Error("The bot that asked is no longer here");
        space.emitPrivateMessage(
            {
                $case: "botAskAnswer",
                botAskAnswer: { askId: ask.id, revision: ask.revision, tap: botAskTapJson(tap) },
            },
            shown.botSpaceUserId
        );
        return Promise.resolve();
    }

    /**
     * "Continue privately" on a reply a bot wrote for this person alone (#1993): tells that bot, and nobody else, which
     * direct chat they opened with it, so the same answer is there for them to carry on from. Says nothing when the
     * bot is no longer here: the answer then reaches that chat with their next message there.
     */
    continuedPrivately(reply: Pick<ChatMessage, "id" | "sender">, directRoomId: string): void {
        const space = this._space;
        const botSpaceUserId = reply.sender?.spaceUserId;
        if (!space || space.destroyed || !botSpaceUserId || !this.users?.has(botSpaceUserId)) return;
        space.emitPrivateMessage(
            {
                $case: "botAskAnswer",
                botAskAnswer: { askId: reply.id, revision: 0, tap: continuePrivatelyTapJson(directRoomId) },
            },
            botSpaceUserId
        );
    }

    /**
     * A bot's GitHub card is for the stay it came in (CodeRabbit on db226c08): once the bubble ends it goes, so it is never shown in a
     * later bubble, nor does its "Carry on" go to the people of another one.
     */
    private dropGitHubAccessCards(): void {
        for (const shown of this.gitHubAccessCards.values()) this.messages.delete(shown.messageId);
        this.gitHubAccessCards.clear();
    }

    /**
     * This person left the bubble: a card still waiting there can no longer be answered, so it leaves the chat. The bot
     * shows it again if the person comes back before it closes. Cards that ended stay where they were asked.
     */
    private dropWaitingAsks(): void {
        for (const [askId, shown] of this.askCards) {
            const message = this.messages.get(shown.messageId);
            const ask = message instanceof ProximityChatMessage && message.ask ? get(message.ask) : undefined;
            if (ask && !ask.answer) this.messages.delete(shown.messageId);
            if (!ask || !ask.answer) this.askCards.delete(askId);
        }
    }

    /**
     * Shows what a bot heard in a note, or keeps it for a note that is not here yet (the newest state wins). Only the note with
     * that id from that sender takes it: someone who reused another person's note id can't put words under that person's note.
     */
    private applyTranscript(messageId: string, senderUserId: string, transcript: NoteTranscript): void {
        if (!senderUserId) return;
        const message = this.messages.get(messageId);
        if (message instanceof ProximityChatMessage) {
            if (message.fromSpaceUserId === senderUserId) message.setTranscript(transcript);
            return;
        }
        // Few notes at once: what waits for a note that never comes is dropped before it can grow
        if (this.pendingTranscripts.size >= MAX_BOT_REPLIES_KEPT) {
            const oldest = this.pendingTranscripts.keys().next().value;
            if (oldest !== undefined) this.pendingTranscripts.delete(oldest);
        }
        this.pendingTranscripts.set(transcriptKey(senderUserId, messageId), transcript);
    }

    private applyRemoteReaction(senderUserId: string, event: SpaceMessageReaction): void {
        if (!isUsableReaction(event.reaction)) return;
        const message = this.messages.get(event.messageId);
        if (!(message instanceof ProximityChatMessage) || !get(message.canReact)) return;
        const spaceUser = this.users?.get(senderUserId);
        const user: AnyKindOfUser = spaceUser
            ? mapExtendedSpaceUserToChatUser(spaceUser)
            : { ...this.unknownUser, username: event.name || this.unknownUser.username };
        applyReaction(message.reactions, event.reaction, senderUserId, user, event.add, false, (k) =>
            this.reactToMessage(message, k)
        );
    }

    sendFiles(files: FileList): Promise<void> {
        return Promise.resolve();
    }
    /** Marks the stay the thread shows as read (every stay when the whole timeline is shown). */
    setTimelineAsRead(): void {
        const selected = get(selectedProximitySessionStore);
        if (selected === undefined) {
            this._unreadBySession.set(new Map());
            this.mentionsBySession.clear();
            this.refreshUnreadTotals(new Map());
            return;
        }
        this.markSessionRead(selected);
    }

    /**
     * Shows a stay in the thread: the live one by default, an ended one by id, and marks it read.
     * With no live stay and no id, the room messages are shown.
     */
    public open(sessionId: string | undefined = this._currentSessionId): void {
        const target = sessionId ?? ROOM_MESSAGES_SESSION_ID;
        selectedProximitySessionStore.set(target);
        selectedRoomStore.set(this);
        this.markSessionRead(target);
    }

    /** The session (one stay, or the conversation it carried on) a stay belongs to. */
    private sessionOf(stayId: string): ProximitySession<ChatMessage> | undefined {
        return sessionOfStay(get(this.sessions), stayId);
    }

    /** True when the thread shows the session this stay belongs to. */
    private isShowing(stayId: string): boolean {
        if (get(selectedRoomStore) !== this) return false;
        const shown = get(selectedProximitySessionStore);
        if (shown === undefined || shown === stayId) return true;
        // One read of the store: both lookups must land on the same objects.
        const sessions = get(this.sessions);
        const shownSession = sessionOfStay(sessions, shown);
        return shownSession !== undefined && shownSession === sessionOfStay(sessions, stayId);
    }

    /**
     * Shows where new messages land: the live stay, or with none, the whole timeline with its composer (as the
     * proximity chat always opened for a script message), never an older, read-only stay left selected.
     */
    public showLatest(): void {
        selectedProximitySessionStore.set(this._currentSessionId);
        selectedRoomStore.set(this);
        if (this._currentSessionId !== undefined) this.markSessionRead(this._currentSessionId);
    }

    /** Opens the live stay when no conversation is open, as a message arriving always did. */
    private showIfNothingOpen(): void {
        if (get(selectedRoomStore) !== undefined) return;
        this.open();
    }

    /** The stay a message arriving now belongs to. */
    private get arrivalSessionId(): string {
        return this._currentSessionId ?? ROOM_MESSAGES_SESSION_ID;
    }

    /**
     * Counts a message that arrived as unread in its stay, unless that stay is the one open in the thread.
     * Reading one stay never marks another read.
     */
    private markUnread(mentionsMe = false): void {
        const sessionId = this.arrivalSessionId;
        if (this.isShowing(sessionId)) return;
        const unread = new Map(get(this._unreadBySession));
        unread.set(sessionId, (unread.get(sessionId) ?? 0) + 1);
        if (mentionsMe) this.mentionsBySession.set(sessionId, (this.mentionsBySession.get(sessionId) ?? 0) + 1);
        this._unreadBySession.set(unread);
        this.refreshUnreadTotals(unread);
    }

    private markSessionRead(sessionId: string): void {
        const current = get(this._unreadBySession);
        // Reading a conversation reads every stay of it.
        const stayIds = this.sessionOf(sessionId)?.stayIds ?? [sessionId];
        if (!stayIds.some((id) => current.has(id))) return;
        const unread = new Map(current);
        for (const id of stayIds) {
            unread.delete(id);
            this.mentionsBySession.delete(id);
        }
        this._unreadBySession.set(unread);
        this.refreshUnreadTotals(unread);
    }

    /**
     * Hands back the text left in the composer when a stay of this session ended, and forgets it: the composer
     * takes it when you're back with the same people.
     */
    public takeUnsentDraft(session: ProximitySession<ChatMessage>): string | undefined {
        const drafts = new Map(get(this._unsentDrafts));
        let text: string | undefined;
        for (const id of session.stayIds) {
            const draft = drafts.get(id);
            if (draft !== undefined) text = draft;
            drafts.delete(id);
        }
        if (text === undefined) return undefined;
        this.followLiveStay(session);
        this._unsentDrafts.set(drafts);
        return text;
    }

    /**
     * Taking back what was left unsent can leave an earlier stay with nothing in it, and the live stay then no longer
     * carries it on: the thread showing that earlier stay moves to the live one, never to an empty ended chat.
     */
    private followLiveStay(session: ProximitySession<ChatMessage>): void {
        const selected = get(selectedProximitySessionStore);
        if (!session.isLive || this._currentSessionId === undefined || selected === this._currentSessionId) return;
        if (selected !== undefined && session.stayIds.includes(selected)) {
            selectedProximitySessionStore.set(this._currentSessionId);
        }
    }

    /**
     * Hands back the voice note left unsent in this session, and forgets it: it goes back in the recorder when you're
     * back with the same people, or out as a direct message.
     */
    public takeUnsentVoiceNote(session: ProximitySession<ChatMessage>): UnsentVoiceNote | undefined {
        const id = this.unsentVoiceNoteStayId(session);
        if (id === undefined) return undefined;
        const notes = new Map(get(this._unsentVoiceNotes));
        const note = notes.get(id);
        notes.delete(id);
        this.followLiveStay(session);
        this._unsentVoiceNotes.set(notes);
        return note;
    }

    /**
     * The stay that holds the voice note this session shows: the latest one. An earlier stay's note stays kept, and
     * shows once this one is out.
     */
    public unsentVoiceNoteStayId(session: ProximitySession<ChatMessage>): string | undefined {
        const notes = get(this._unsentVoiceNotes);
        return [...session.stayIds].reverse().find((stayId) => notes.has(stayId));
    }

    /** Keeps a voice note recorded for a stay that ended before it was sent, to show it there as unsent. */
    public keepUnsentVoiceNote(sessionId: string | undefined, note: UnsentVoiceNote): void {
        if (sessionId === undefined) return;
        // As for the text: once this room handed its chats to the next map, the note goes along with them.
        if (this.handedOver) {
            if (this.handedOver.takenBy) this.handedOver.takenBy.keepUnsentVoiceNote(sessionId, note);
            else this.handedOver.unsentVoiceNotes.set(sessionId, note);
            return;
        }
        const notes = new Map(get(this._unsentVoiceNotes));
        notes.set(sessionId, note);
        this._unsentVoiceNotes.set(notes);
    }

    private refreshUnreadTotals(unread: Map<string, number>): void {
        let total = 0;
        for (const count of unread.values()) total += count;
        this.hasUnreadMessages.set(total > 0);
        this.unreadNotificationCount.set(total);
        let mentioned = 0;
        for (const [sessionId, count] of this.mentionsBySession) if (unread.has(sessionId)) mentioned += count;
        this.unreadMentions.set(mentioned);
    }

    /** Keeps what the composer still held when its stay ended, to show it there as unsent. */
    public keepUnsentDraft(sessionId: string | undefined, text: string): void {
        if (sessionId === undefined || text.replace(/<br\s*\/?>/gi, "").trim() === "") return;
        // The composer closed after this room handed its chats to the next map (the chat stays open while the game
        // gets back in): the text goes along with them.
        if (this.handedOver) {
            if (this.handedOver.takenBy) this.handedOver.takenBy.keepUnsentDraft(sessionId, text);
            else this.handedOver.unsentDrafts.set(sessionId, text);
            return;
        }
        const drafts = new Map(get(this._unsentDrafts));
        drafts.set(sessionId, text);
        this._unsentDrafts.set(drafts);
    }

    /**
     * Hands the timeline to the proximity chat of the next map, so leaving through a door, or a reconnect, keeps the
     * chats you had. Called by the scene right before it destroys this room.
     *
     * The chat on screen may still show this room while the scene goes away, so nothing it shows changes here: the
     * next map gets a copy, with the stay you were in closed in it.
     */
    public stashHistoryForNextScene(): void {
        // A card still waiting for a pick cannot be answered on the next map (this room's cards stay behind with it), so it
        // is not handed over, as when the person leaves a bubble. Cards that ended go with the chat. A Reconnect card
        // (#1819) belongs to this map's bubble and its bot too: the next map's bot shows its own if it is still needed.
        const messages = Array.from(get(this.messages)).filter(
            (message) =>
                !(message instanceof ProximityChatMessage && message.ask && !get(message.ask)?.answer) &&
                !(message instanceof ProximityChatMessage && message.toolSignIn) &&
                !(message instanceof ProximityChatMessage && message.githubAccess)
        );
        const unsentDrafts = new Map(get(this._unsentDrafts));
        // Leaving the map ends the stay you're in: close it in the copy, so the next map never receives an open
        // stay that its own messages would fall into.
        const openSessionId = this._currentSessionId;
        if (openSessionId !== undefined) {
            const draft = composerDraftStore.load(this.id, this._spaceGeneration);
            if (draft && draft.message.replace(/<br\s*\/?>/gi, "").trim() !== "") {
                composerDraftStore.clear(this.id);
                unsentDrafts.set(openSessionId, draft.message);
            }
            for (const streaming of this.streamMessages.values()) {
                streaming.stoppedOnLeave = true;
                stopSteps(streaming);
            }
            const others = this.users
                ? Array.from(this.users.values()).filter((user) => user.spaceUserId !== this._spaceUserId)
                : [];
            const isArea = this.meetingSessionLabel !== undefined;
            this.handedOverStayEnd = this.createSessionMarker(
                isArea ? get(LL).chat.timeLine.youleftMeetingRoom() : get(LL).chat.timeLine.youLeft(),
                "outcoming",
                {
                    kind: "end",
                    label: isArea ? this.meetingSessionLabel ?? "" : "",
                    participants: isArea ? [] : others.map((user) => user.name),
                    participantIds: isArea ? [] : others.map((user) => user.spaceUserId),
                    isArea,
                    sessionId: openSessionId,
                }
            );
            messages.push(this.handedOverStayEnd);
            this._currentSessionId = undefined;
        }
        this.handedOver = {
            messages,
            unreadBySession: new Map(get(this._unreadBySession)),
            mentionsBySession: new Map(this.mentionsBySession),
            unsentDrafts,
            unsentVoiceNotes: new Map(get(this._unsentVoiceNotes)),
            wasSelected: get(selectedRoomStore) === this,
            // Still in a bubble: leaving it on the next map puts back what was open before it, as it would have here.
            chatStateToRestore: get(shouldRestoreChatStateStore)
                ? {
                      // An area's chat is only for who is in the area: the next map never gets one back.
                      room:
                          this.currentMatrixRoom === this ||
                          (this.currentMatrixRoom && areaChatRooms.isAreaRoom(this.currentMatrixRoom.id))
                              ? undefined
                              : this.currentMatrixRoom,
                      visible: this.currentChatVisibility,
                      proximityChat: this.currentMatrixRoom === this,
                  }
                : undefined,
        };
        stashProximityHistory(this.handedOver);
    }

    loadMorePreviousMessages(): Promise<void> {
        return Promise.resolve();
    }

    addExternalMessage(type: "local" | "bubble", message: string, authorName?: string): void {
        // Create content message
        const newChatMessageContent = {
            body: message,
            url: undefined,
            urls: undefined,
            filename: undefined,
            fileNames: undefined,
        };

        // Create message
        const newMessage = new ProximityChatMessage(
            uuidv4(),
            {
                ...this.unknownUser,
                username: authorName ?? this.unknownUser.username,
            },
            writable(newChatMessageContent),
            new Date(),
            false,
            "proximity"
        );

        // Add message to the list
        this.messages.push(newMessage);

        // If type is bubble, we need to forward the message to the other users
        if (type === "bubble") {
            this._space?.emitPublicMessage({
                $case: "spaceMessage",
                spaceMessage: {
                    message: message,
                    characterTextures: [],
                    galleryUrls: [],
                    fileNames: [],
                    voiceWaveform: [],
                    uploadReceipts: [],
                    provenFileIds: [],
                    mentions: [],
                },
            });
        }
    }

    startTyping(): Promise<object> {
        this._space?.emitPublicMessage({
            $case: "spaceIsTyping",
            spaceIsTyping: {
                isTyping: true,
                characterTextures: [],
            },
        });
        return Promise.resolve({});
    }
    stopTyping(): Promise<object> {
        this._space?.emitPublicMessage({
            $case: "spaceIsTyping",
            spaceIsTyping: {
                isTyping: false,
                characterTextures: [],
            },
        });

        return Promise.resolve({});
    }

    private addTypingUser(
        senderUserId: string,
        characterTextures: CharacterTextureMessage[],
        name: string | undefined
    ): void {
        const existingTimer = this.typingExpiryTimers.get(senderUserId);
        if (existingTimer) clearTimeout(existingTimer);
        this.typingExpiryTimers.set(
            senderUserId,
            setTimeout(() => this.removeTypingUserbyID(senderUserId), TYPING_EXPIRY_MS)
        );

        this.typingMembers.update((typingMembers) => {
            if (typingMembers.find((user) => user.id === senderUserId) == undefined) {
                typingMembers.push({
                    id: senderUserId,
                    name: name ?? null,
                    pictureStore: readable<string | undefined>(undefined, (set) => {
                        CharacterLayerManager.wokaBase64(characterTextures)
                            .then((wokaBase64) => {
                                set(wokaBase64);
                            })
                            .catch((e) => {
                                Sentry.captureException(e);
                                console.warn("Error while getting woka base64", e);
                            });
                    }),
                });
            }
            return typingMembers;
        });
        this.refreshBotWriting(senderUserId);
    }

    /** A "stopped" keeps the dots a moment (TYPING_STOP_GRACE_MS), in case typing starts again right away. */
    private typingStoppedBy(id: string) {
        const timer = this.typingExpiryTimers.get(id);
        if (!timer) return;
        clearTimeout(timer);
        this.typingExpiryTimers.set(
            id,
            setTimeout(() => this.removeTypingUserbyID(id), TYPING_STOP_GRACE_MS)
        );
    }

    private removeTypingUserbyID(id: string) {
        const timer = this.typingExpiryTimers.get(id);
        if (timer) {
            clearTimeout(timer);
            this.typingExpiryTimers.delete(id);
        }
        this.typingMembers.update((typingMembers) => {
            return typingMembers.filter((user) => user.id !== id);
        });
        this.refreshBotWriting(id);
    }

    private clearTypingMembers() {
        const ids = get(this.typingMembers).map((member) => member.id);
        for (const timer of this.typingExpiryTimers.values()) {
            clearTimeout(timer);
        }
        this.typingExpiryTimers.clear();
        this.typingMembers.set([]);
        ids.forEach((id) => this.refreshBotWriting(id));
    }

    addExternalTypingUser(id: string, name: string, avatarUrl: string | null): void {
        this.typingMembers.update((typingMembers) => {
            if (typingMembers.find((user) => user.id === id) == undefined) {
                typingMembers.push({ id, name, pictureStore: readable(avatarUrl ?? undefined) });
            }
            return typingMembers;
        });
    }

    removeExternalTypingUser(id: string) {
        this.typingMembers.update((typingMembers) => {
            return typingMembers.filter((user) => user.id !== id);
        });
    }

    public setDisplayName(displayName: string): void {
        this.name.set(displayName);
    }

    public async joinSpace(
        spaceName: string,
        propertiesToSync: string[],
        isMeetingRoomChat: boolean = false,
        filterType: FilterType = FilterType.ALL_USERS
    ): Promise<void> {
        if (this.joinSpaceAbortController) {
            throw new Error("A space is already being joined");
        }
        if (this._space && !this._space.destroyed) {
            // Let's wait for the previous space to be left before joining a new one
            // This can happen for instance when we leave a bubble to jump right away into a meeting room.
            const space = this._space;
            await new Promise<void>((resolve) => {
                const subscription = space.onLeaveSpace.subscribe(() => {
                    resolve();
                    subscription.unsubscribe();
                });
            });
        }
        this.joinSpaceAbortController = new AbortController();
        this._spaceGeneration++;
        // A stay that ended without leaveSpace() (left through the space registry) leaves no GitHub card behind for the new one
        this.dropGitHubAccessCards();
        this._space = await this.spaceRegistry.joinSpace(
            spaceName,
            filterType,
            propertiesToSync,
            this.joinSpaceAbortController.signal
        );

        // TODO: we need to move that elsewhere.
        // Set up manager of audio streams received by the scripting API (useful for bots)
        // The previous space may have been torn down without going through leaveSpace() (e.g. left directly
        // through the space registry), so release any managers still registered before creating new ones.
        this.closeScriptingAudioStreamManagers();
        this.scriptingOutputAudioStreamManager = new ScriptingOutputAudioStreamManager(this._space);
        this.scriptingInputAudioStreamManager = new ScriptingInputAudioStreamManager(this._space);

        let hasUserInProximityChat = false;

        if (isMeetingRoomChat) {
            this._spaceKind.set(filterType === FilterType.LIVE_STREAMING_USERS ? "stream" : "meeting");
        } else {
            this._spaceKind.set("bubble");
        }
        this._spaceJoinedAt.set(Date.now());
        this._currentSessionId = uuidv4();
        if (isMeetingRoomChat) {
            // A meeting area or zone: the divider names the place (its name was set just before joining).
            this.meetingSessionLabel = get(this.name);
            this.addSessionMarker(get(LL).chat.timeLine.youJoinedMeetingRoom(), "incoming", {
                kind: "start",
                label: this.meetingSessionLabel,
                participants: [],
                participantIds: [],
                isArea: true,
                sessionId: this._currentSessionId,
            });
        }

        this.usersUnsubscriber = this._space.usersStore.subscribe((users) => {
            this.users = users;
            this.refreshNotReadAsk();
            this._participants.set(
                Array.from(users.values())
                    .filter((user) => user.spaceUserId !== this._spaceUserId)
                    .map((user) => ({
                        id: user.spaceUserId,
                        name: user.name,
                        pictureStore: user.pictureStore,
                        bot: isBotUser(user),
                        chatId: user.chatID,
                        uuid: user.uuid,
                    }))
            );
            if (!hasUserInProximityChat && users.size > 1) {
                let name = "unknown";
                // Let's find the first user that is not us
                for (const user of users.values()) {
                    if (user.spaceUserId !== this._spaceUserId) {
                        name = user.name;
                        break;
                    }
                }

                const notificationText = get(LL).notification.discussion({
                    name,
                });
                notificationManager.createNotification(new BasicNotification(notificationText));
            }
            hasUserInProximityChat = users.size > 1;
            this.hasUserInProximityChat.set(users.size > 1);
        });

        const isBlackListed = (sender: string) => {
            const uuid = this.users?.get(sender)?.uuid;
            return uuid && blackListManager.isBlackListed(uuid);
        };

        this.spaceMessageSubscription?.unsubscribe();
        this.spaceStreamMessageSubscription?.unsubscribe();
        this.streamMessages.clear();
        this.botReplies.clear();
        this.tippedBots.clear();
        this.clearStaleWorkTimers();
        this.clearBotStreaming();
        forgetBotFeelings();
        this.spaceMessageSubscription = this._space.observePublicEvent("spaceMessage").subscribe((event) => {
            if (isBlackListed(event.sender)) {
                return;
            }

            // The message has arrived, so its sender is no longer typing it.
            this.removeTypingUserbyID(event.sender);

            this.addNewMessage(
                event.spaceMessage.message,
                event.sender,
                event.spaceMessage.characterTextures ?? [],
                event.spaceMessage.name ?? "",
                event.spaceMessage.url,
                event.spaceMessage.mediaType,
                event.spaceMessage.mimeType,
                event.spaceMessage.galleryUrls,
                event.spaceMessage.fileName,
                event.spaceMessage.fileNames,
                event.spaceMessage.id,
                event.spaceMessage.replyTo,
                event.spaceMessage.spoken !== undefined,
                event.spaceMessage.voiceDurationMs,
                event.spaceMessage.voiceWaveform,
                event.spaceMessage.mentions
            );
            // if the proximity chat is not open, open it to see the message
            openChat("bubble");
            this.showIfNothingOpen();
        });

        this.spaceIsTypingSubscription?.unsubscribe();
        this.spaceIsTypingSubscription = this._space.observePublicEvent("spaceIsTyping").subscribe((event) => {
            if (isBlackListed(event.sender)) {
                return;
            }
            if (event.spaceIsTyping.isTyping) {
                this.addTypingUser(event.sender, event.spaceIsTyping.characterTextures, event.spaceIsTyping.name);
            } else {
                this.typingStoppedBy(event.sender);
            }
        });

        this.spaceMessageReactionSubscription?.unsubscribe();
        this.spaceTranscriptSubscription?.unsubscribe();
        this.spaceMessageReactionSubscription = this._space
            .observePublicEvent("spaceMessageReaction")
            .subscribe((event) => {
                if (isBlackListed(event.sender) || event.sender === this._spaceUserId) {
                    return;
                }
                this.applyRemoteReaction(event.sender, event.spaceMessageReaction);
            });

        // What a bot heard in a voice note, sent to everyone who got the note. Accepted only from a bot.
        this.spaceTranscriptSubscription?.unsubscribe();
        this.spaceTranscriptSubscription = this._space
            .observePublicEvent("spaceMessageTranscript")
            .subscribe((event) => {
                const spaceUser = this.users?.get(event.sender);
                if (!spaceUser || !isBotUser(spaceUser) || isBlackListed(event.sender)) return;
                const heard = parseNoteTranscript({
                    v: 1,
                    for: event.spaceMessageTranscript.messageId,
                    state: event.spaceMessageTranscript.state,
                    text: event.spaceMessageTranscript.text,
                });
                if (heard) {
                    this.applyTranscript(heard.for, event.spaceMessageTranscript.senderUserId, {
                        state: heard.state,
                        text: heard.text,
                        ...(heard.unclear ? { unclear: true } : {}),
                    });
                }
            });

        // A bot's reply limit card (#1159), sent to this person only. The pusher passes it on only from a bot about
        // itself; it is checked here again. A newer card from the same bot takes the place of the last one.
        this.spaceReplyLimitSubscription?.unsubscribe();
        this.spaceReplyLimitSubscription = this._space.observePrivateEvent("botReplyLimit").subscribe((event) => {
            if (!isBotUser(event.sender) || event.sender.uuid !== `bot-${event.botReplyLimit.botId}`) return;
            // A bot this person blocked opens nothing, as with its messages
            if (blackListManager.isBlackListed(event.sender.uuid)) return;
            const replyLimit = parseBotReplyLimit(
                event.botReplyLimit,
                event.botReplyLimit.botId,
                event.botReplyLimit.botName || event.sender.name
            );
            if (!replyLimit) return;
            this.showReplyLimit(replyLimit, event.sender.spaceUserId);
        });

        // The card a bot shows this person alone before it changes, deletes or sends something, and the replies only
        // they need (#1658). The pusher passes them on only from a bot about itself; it is checked here again.
        this.spaceBotAskSubscription?.unsubscribe();
        this.spaceBotAskSubscription = this._space.observePrivateEvent("botAsk").subscribe((event) => {
            if (!isBotUser(event.sender) || event.sender.uuid !== `bot-${event.botAsk.botId}`) return;
            // A bot this person blocked shows nothing, as with its messages
            if (blackListManager.isBlackListed(event.sender.uuid)) return;
            this.onBotAsk(event.botAsk, event.sender.spaceUserId);
        });

        // What a voice bot hears this person say (#1664), sent to them only. The pusher passes it on only from a bot
        // about itself; it is checked here again.
        this.spaceVoiceDraftSubscription?.unsubscribe();
        this.spaceVoiceDraftSubscription = this._space.observePrivateEvent("botVoiceDraft").subscribe((event) => {
            if (!isBotUser(event.sender) || event.sender.uuid !== `bot-${event.botVoiceDraft.botId}`) return;
            // A bot this person blocked shows nothing, as with its messages
            if (blackListManager.isBlackListed(event.sender.uuid)) return;
            const draft = parseBotVoiceDraft(event.botVoiceDraft, event.botVoiceDraft.botName || event.sender.name);
            if (draft) this.onVoiceDraft(draft);
        });

        // A voice bot telling this person it stopped listening to them without its name, because they said they are
        // done (#1670), sent to them only. A line in their own chat, like the one for two voice bots: it is sent to nobody.
        this.spaceVoiceDoneSubscription?.unsubscribe();
        this.spaceVoiceDoneSubscription = this._space.observePrivateEvent("botVoiceDone").subscribe((event) => {
            if (!isBotUser(event.sender) || event.sender.uuid !== `bot-${event.botVoiceDone.botId}`) return;
            if (blackListManager.isBlackListed(event.sender.uuid)) return;
            this.addVoiceDoneLine(event.botVoiceDone.botName || event.sender.name);
        });

        // A bot in the bubble telling this person it did not read a line of theirs (@ mentions), sent to them only. A note under that
        // line, with a way to ask again: it is sent to nobody else.
        this.spaceNotReadSubscription?.unsubscribe();
        this.spaceNotReadSubscription = this._space.observePrivateEvent("botNotRead").subscribe((event) => {
            if (!isBotUser(event.sender) || event.sender.uuid !== `bot-${event.botNotRead.botId}`) return;
            if (blackListManager.isBlackListed(event.sender.uuid)) return;
            this.showNotRead(event.botNotRead, event.sender);
        });

        // Subscribe to streaming bot responses — tokens arrive incrementally
        this.spaceStreamMessageSubscription = this._space
            .observePublicEvent("spaceStreamMessage")
            .subscribe((event) => {
                if (isBlackListed(event.sender)) {
                    return;
                }

                const stream = event.spaceStreamMessage;
                if (stream.stoppedBySpeech) {
                    this.markStoppedBySpeech(event.sender, stream.responseId);
                    return;
                }
                if (stream.keptQuiet !== undefined) {
                    this.markKeptQuiet(event.sender, stream.responseId, stream.keptQuiet);
                    return;
                }
                // Whether a reply is being heard is for its Stop speaking button (see VoiceBots): the chat has nothing to add
                if (stream.speaking !== undefined) return;
                if (stream.isError) this.showBotError(event.sender);
                // A wave comes with no words: the bot's answer to "stop" is its box, not a line (#1670)
                if (
                    stream.isFinal &&
                    !stream.isError &&
                    (stream.finalContent || stream.mood === WAVE_MOOD) &&
                    stream.steps === undefined
                ) {
                    this.showBotMood(event.sender, stream.mood);
                }
                if (stream.steps !== undefined) {
                    this.showBotSteps(
                        event.sender,
                        stream.responseId,
                        stream.steps,
                        stream.finalContent,
                        stream.isFinal
                    );
                    return;
                }
                // The pen beside the bot's Woka while its reply words come in, with or without a tool call. Its last
                // chunk, or an error, ends it.
                this.noteBotStreaming(event.sender, !stream.isFinal && !stream.isError);
                // The reply is over, so the bot is no longer typing it: without this its typing record would keep the pen on
                // until the typing expiry, long after the last chunk
                if (stream.isFinal || stream.isError) this.removeTypingUserbyID(event.sender);
                const existing = this.streamMessages.get(stream.responseId);

                if (stream.reset && existing) {
                    // Regeneration: clear old content so new tokens don't concatenate
                    (existing.content as Writable<ChatMessageContent>).set({
                        body: "",
                        url: undefined,
                        urls: undefined,
                        filename: undefined,
                        fileNames: undefined,
                    });
                    return;
                }

                if (existing) {
                    // Update existing stream message
                    const currentBody = get(existing.content).body;
                    if (stream.isError) {
                        // Error: display error message and finalize
                        (existing.content as Writable<ChatMessageContent>).set({
                            body: stream.errorMessage || get(LL).chat.timeLine.streamError(),
                            url: undefined,
                            urls: undefined,
                            filename: undefined,
                            fileNames: undefined,
                        });
                        this.streamMessages.delete(stream.responseId);
                        return;
                    }
                    if (stream.isFinal) {
                        // Final chunk: replace with complete cleaned content.
                        // Use nullish coalescing so an intentionally empty finalContent
                        // ('') clears accumulated partial/detected text rather than
                        // falling through to currentBody.
                        (existing.content as Writable<ChatMessageContent>).set({
                            body: stream.finalContent ?? currentBody ?? "",
                            url: undefined,
                            urls: undefined,
                            filename: undefined,
                            fileNames: undefined,
                        });
                        // Remove from active streams
                        this.streamMessages.delete(stream.responseId);
                    } else {
                        // Append incremental token
                        (existing.content as Writable<ChatMessageContent>).set({
                            body: currentBody + stream.token,
                            url: undefined,
                            urls: undefined,
                            filename: undefined,
                            fileNames: undefined,
                        });
                    }
                    return;
                }

                if (stream.reset) {
                    // Reset on a non-existent stream — ignore
                    return;
                }

                // First chunk is an error with no prior stream — create message with error text
                if (stream.isError) {
                    const spaceUser = this.users?.get(event.sender);
                    let chatUser: AnyKindOfUser = this.unknownUser;
                    if (spaceUser) {
                        chatUser = mapExtendedSpaceUserToChatUser(spaceUser);
                    }
                    const errorMessage = new ProximityChatMessage(
                        uuidv4(),
                        chatUser,
                        writable({
                            body: stream.errorMessage || get(LL).chat.timeLine.streamError(),
                            url: undefined,
                            urls: undefined,
                            filename: undefined,
                            fileNames: undefined,
                        }),
                        new Date(),
                        false,
                        "proximity"
                    );
                    this.messages.push(errorMessage);
                    this.lastMessageTimestamp = errorMessage.date.getTime();
                    this.notifyNewMessage(errorMessage);
                    openChat("bubble");
                    this.showIfNothingOpen();
                    return;
                }

                // First chunk: create message entry (may also be final if response is very fast)
                const initialBody = stream.isFinal ? stream.finalContent ?? stream.token : stream.token;
                // Emotion-only responses send isFinal=true with empty content — don't show a bubble
                if (stream.isFinal && !initialBody) return;
                const spaceUser = this.users?.get(event.sender);
                let chatUser: AnyKindOfUser = this.unknownUser;
                if (spaceUser) {
                    chatUser = mapExtendedSpaceUserToChatUser(spaceUser);
                }

                const newMessage = new ProximityChatMessage(
                    uuidv4(),
                    chatUser,
                    writable({
                        body: initialBody,
                        url: undefined,
                        urls: undefined,
                        filename: undefined,
                        fileNames: undefined,
                    }),
                    new Date(),
                    false,
                    "proximity"
                );

                newMessage.voiceReply = { responseId: stream.responseId, botSpaceUserId: event.sender };
                this.streamMessages.set(stream.responseId, newMessage);
                this.botReplies.set(stream.responseId, { message: newMessage, sender: event.sender });
                if (this.botReplies.size > MAX_BOT_REPLIES_KEPT)
                    this.botReplies.delete(this.botReplies.keys().next().value!);
                this.messages.push(newMessage);

                this.lastMessageTimestamp = newMessage.date.getTime();
                this.notifyNewMessage(newMessage);

                this.markUnread();

                // If this was also the final chunk, finalize immediately
                if (stream.isFinal) {
                    this.streamMessages.delete(stream.responseId);
                }

                openChat("bubble");
                this.showIfNothingOpen();
            });

        this.saveChatState();

        const actualStatus = get(availabilityStatusStore);
        if (!isAChatRoomIsVisible()) {
            this.open(this._currentSessionId);
            navChat.switchToChat();
            if (
                !get(requestedMicrophoneState) &&
                !get(requestedCameraState) &&
                (actualStatus === AvailabilityStatus.ONLINE || actualStatus === AvailabilityStatus.AWAY)
            ) {
                // If the user is not on the mobile, open the chat
                // The user experience is disrupted by the chat on mobile
                if (!isMediaBreakpointUp("md")) {
                    openChat("bubble");
                }
            }
        }

        if (!isMeetingRoomChat) {
            // Let's wait for the users to be loaded
            let users: SpaceUserExtended[] = [];
            try {
                users = await this.getFirstUsers(this._space, {
                    signal: this.joinSpaceAbortController.signal,
                });
            } catch (e) {
                this._spaceGeneration++;
                this.usersUnsubscriber?.();
                this._participants.set([]);
                this._spaceKind.set("none");
                this._spaceJoinedAt.set(undefined);
                this._currentSessionId = undefined;
                this.spaceMessageSubscription?.unsubscribe();
                this.spaceIsTypingSubscription?.unsubscribe();
                this.spaceMessageReactionSubscription?.unsubscribe();
                this.spaceTranscriptSubscription?.unsubscribe();
                this.spaceReplyLimitSubscription?.unsubscribe();
                this.spaceBotAskSubscription?.unsubscribe();
                this.dropWaitingAsks();
                this.dropGitHubAccessCards();
                this.endVoiceDrafts();
                this.spaceStreamMessageSubscription?.unsubscribe();
                this.streamMessages.clear();
                this.botReplies.clear();
                this.tippedBots.clear();
                this.clearStaleWorkTimers();
                this.clearBotStreaming();
                forgetBotFeelings();
                this.closeScriptingAudioStreamManagers();
                if (this._space) {
                    this.spaceRegistry.leaveSpace(this._space).catch((error) => {
                        console.error("Error leaving space: ", error);
                        Sentry.captureException(error);
                    });
                }
                this._space = undefined;
                throw e;
            }

            const playersInSpace: MessageUserJoined[] = [];

            for (const spaceUser of users.values()) {
                const player = this.getRemotePlayerFromSpaceUserId(spaceUser.spaceUserId);
                if (player) {
                    playersInSpace.push(player);
                }
            }
            iframeListener.sendJoinProximityMeetingEvent(playersInSpace);
            this.soundManager.playBubbleInSound();
            faviconManager.pushNotificationFavicon();
            screenWakeLock
                .requestWakeLock()
                .then((release) => (this.screenWakeRelease = release))
                .catch((error) => console.error(error));

            // Note: by design, if someone comes talk to us, there should be only one new user in the space.
            // So we know for sure that there is only one new user.
            const peer = Array.from(users.values()).find((user) => user.spaceUserId !== this._spaceUserId);

            if (peer) {
                statusChanger.setUserNameInteraction(peer.name ?? "unknown");
                statusChanger.applyInteractionRules();
            }

            this.addEnteringChatWithUsers(users);
            // Walking into a bubble with a bot and other people: how to talk to the bot
            this.addBotTipLines(
                this.users?.values() ??
                    [this.users?.get(this._spaceUserId), ...users].filter((user) => user !== undefined)
            );
            // Walking into a bubble that already has two voice bots: they are answering in text, and the chat says why
            if (voiceBotCount(users, this._spaceUserId) >= 2) this.addTwoVoiceBotsLine();
        }

        this.spaceWatcherUserJoinedObserver = this._space.observeUserJoined.subscribe((spaceUser) => {
            debug("User joined space: ", spaceUser);
            if (spaceUser.spaceUserId === this._spaceUserId) {
                return;
            }
            this.addIncomingUser(spaceUser);
            // A bot arrived into a bubble with others, or the second person arrived beside a bot: how to talk to it
            if (this._space) this.addBotTipLines(get(this._space.usersStore).values());
            // The second voice bot has just arrived: both answer in text now
            if (
                isVoiceBotUser(spaceUser) &&
                this._space &&
                voiceBotCount(get(this._space.usersStore).values(), this._spaceUserId, spaceUser.spaceUserId) === 1
            ) {
                this.addTwoVoiceBotsLine();
            }
        });

        this.spaceWatcherUserLeftObserver = this._space.observeUserLeft.subscribe((spaceUser) => {
            this.addOutcomingUser(spaceUser);
        });

        // Now that we have the complete user list we can listen to incoming and outgoing users
        this.observeUserJoinedSubscription = this._space.observeUserJoined.subscribe((spaceUser) => {
            const player = this.getRemotePlayerFromSpaceUserId(spaceUser.spaceUserId);
            if (player) {
                iframeListener.sendParticipantJoinProximityMeetingEvent(player);
                this.soundManager.playBubbleInSound();
            }
        });

        this.observeUserLeftSubscription = this._space.observeUserLeft.subscribe((spaceUser) => {
            const player = this.getRemotePlayerFromSpaceUserId(spaceUser.spaceUserId);
            if (player) {
                iframeListener.sendParticipantLeaveProximityMeetingEvent(player);
                this.soundManager.playBubbleOutSound();
            }
        });

        this.joinSpaceAbortController = undefined;
    }

    /**
     * Wait for some users (that are not us) to be in the space, and return them.
     */
    private async getFirstUsers(space: SpaceInterface, options: { signal: AbortSignal }): Promise<SpaceUserExtended[]> {
        const users = await space.getUsers({ signal: options.signal });

        const otherUsers = Array.from(users.values()).filter((user) => user.spaceUserId !== this._spaceUserId);
        if (otherUsers.length > 0) {
            return otherUsers;
        }

        return new Promise<SpaceUserExtended[]>((resolve, reject) => {
            const onAbort = (event: Event) => {
                reject(asError(eventToAbortReason(event)));
            };
            const subscription = space.observeUserJoined.subscribe((user) => {
                if (user.spaceUserId !== this._spaceUserId) {
                    resolve([user]);
                    subscription.unsubscribe();
                    options.signal.removeEventListener("abort", onAbort);
                }
            });
            options.signal.addEventListener(
                "abort",
                (event: Event) => {
                    subscription.unsubscribe();
                    reject(asError(eventToAbortReason(event)));
                },
                { once: true }
            );
        });
    }

    private getRemotePlayerFromSpaceUserId(spaceUserId: string) {
        const { /*roomUrl,*/ userId } = this.extractUserIdAndRoomUrlFromSpaceId(spaceUserId);
        // Technically, we should check the roomUrl is the same as the current one.
        // In practice, all users in this space are in the same room.
        return this.remotePlayersRepository.getPlayers().get(userId);
    }

    private extractUserIdAndRoomUrlFromSpaceId(spaceId: string): { roomUrl: string; userId: number } {
        const lastUnderscoreIndex = spaceId.lastIndexOf("_");
        if (lastUnderscoreIndex === -1) {
            throw new Error("Invalid spaceId format: no underscore found");
        }
        const userId = parseInt(spaceId.substring(lastUnderscoreIndex + 1));
        if (isNaN(userId)) {
            throw new Error("Invalid userId format: not a number");
        }
        const roomUrl = spaceId.substring(0, lastUnderscoreIndex);
        return { roomUrl, userId };
    }

    public async leaveSpace(spaceName: string, isMeetingRoomChat: boolean = false): Promise<void> {
        if (this.joinSpaceAbortController) {
            this.joinSpaceAbortController.abort(new AbortError("Leave space called while joining a space"));
            this.joinSpaceAbortController = undefined;

            if (!this._space) {
                // We aborted the join before it completed, so we are done.
                return;
            }
        }
        const space = this._space;
        if (!space) {
            console.error("Trying to leave a space that is not joined");
            return;
        }
        if (space.getName() !== spaceName) {
            console.error("Trying to leave a space different from the one joined");
            return;
        }
        this._space = undefined;
        const endedSessionId = this._currentSessionId;
        // The composer's text for this stay, when the thread is closed: it stays with the stay, as unsent.
        const draft = composerDraftStore.load(this.id, this._spaceGeneration);
        if (draft) {
            composerDraftStore.clear(this.id);
            this.keepUnsentDraft(endedSessionId, draft.message);
        }
        this._spaceGeneration++;

        hideBubbleConfirmationModal();
        iframeListener.sendLeaveProximityMeetingEvent();
        faviconManager.pushOriginalFavicon();
        this.soundManager.playBubbleOutSound();
        if (this.screenWakeRelease) {
            this.screenWakeRelease().catch((error) => console.error(error));
            this.screenWakeRelease = undefined;
        }

        // A bot reply still streaming stops where it is: nothing can reach this stay any more.
        for (const streaming of this.streamMessages.values()) {
            streaming.stoppedOnLeave = true;
            stopSteps(streaming);
        }

        // Always one end marker, even when you were alone in a meeting: it closes the stay.
        const others = this.users
            ? Array.from(this.users.values()).filter((user) => user.spaceUserId !== this._spaceUserId)
            : [];
        const leftPeople = others.map((user) => user.name);
        const endMarker: ProximitySessionMarker = {
            kind: "end",
            label: isMeetingRoomChat
                ? this.meetingSessionLabel ?? get(this.name)
                : formatPeopleNames(leftPeople, {
                      two: get(LL).chat.topRow.twoNames,
                      more: get(LL).chat.topRow.moreNames,
                  }),
            participants: isMeetingRoomChat ? [] : leftPeople,
            participantIds: isMeetingRoomChat ? [] : others.map((user) => user.spaceUserId),
            isArea: isMeetingRoomChat,
            sessionId: endedSessionId,
        };
        let endBody: string;
        if (isMeetingRoomChat) {
            endBody = get(LL).chat.timeLine.youleftMeetingRoom();
        } else if (others.length === 1) {
            endBody = get(LL).chat.timeLine.outcoming({ userName: others[0].name });
        } else {
            endBody = get(LL).chat.timeLine.youLeft();
        }
        this.addSessionMarker(endBody, "outcoming", endMarker);
        this._currentSessionId = undefined;
        this.meetingSessionLabel = undefined;
        this.clearTypingMembers();
        this.hasUserInProximityChat.set(false);
        this._participants.set([]);
        this._spaceKind.set("none");
        this._spaceJoinedAt.set(undefined);

        this.restoreChatState();

        this.spaceWatcherUserJoinedObserver?.unsubscribe();
        this.spaceWatcherUserLeftObserver?.unsubscribe();
        this.spaceWatcherUserJoinedObserver = undefined;
        this.spaceWatcherUserLeftObserver = undefined;
        this.observeUserJoinedSubscription?.unsubscribe();
        this.observeUserLeftSubscription?.unsubscribe();
        this.observeUserJoinedSubscription = undefined;
        this.observeUserLeftSubscription = undefined;
        if (this.usersUnsubscriber) {
            this.usersUnsubscriber();
        }
        this.users = undefined;

        this.spaceMessageSubscription?.unsubscribe();
        this.spaceIsTypingSubscription?.unsubscribe();
        this.spaceMessageReactionSubscription?.unsubscribe();
        this.spaceTranscriptSubscription?.unsubscribe();
        this.spaceReplyLimitSubscription?.unsubscribe();
        this.spaceBotAskSubscription?.unsubscribe();
        this.dropWaitingAsks();
        this.dropGitHubAccessCards();
        this.endVoiceDrafts();
        this.spaceStreamMessageSubscription?.unsubscribe();
        this.streamMessages.clear();
        this.botReplies.clear();
        this.tippedBots.clear();
        this.clearStaleWorkTimers();
        this.clearBotStreaming();
        forgetBotFeelings();

        this.closeScriptingAudioStreamManagers();

        try {
            await this.spaceRegistry.leaveSpace(space);
        } catch (error) {
            console.error("Error leaving space: ", error);
            Sentry.captureException(error);
        }
        return undefined;
    }

    /**
     * Releases the scripting audio stream managers. Closing the output manager unregisters its iframe answerers,
     * which must happen before a new manager registers them again.
     */
    private closeScriptingAudioStreamManagers(): void {
        this.scriptingOutputAudioStreamManager?.close();
        this.scriptingInputAudioStreamManager?.close();
        this.scriptingOutputAudioStreamManager = undefined;
        this.scriptingInputAudioStreamManager = undefined;
    }

    private restoreChatState() {
        if (get(selectedRoomStore) == this && get(shouldRestoreChatStateStore)) {
            selectedRoomStore.set(this.chatToPutBack());
        }

        chatVisibilityStore.set(this.currentChatVisibility);
        shouldRestoreChatStateStore.set(false);
    }

    /**
     * The chat open before the bubble, if it can still be shown: an area's chat only while you're still in that area
     * (its access follows your presence there).
     */
    private chatToPutBack(): ChatRoom | undefined {
        const room = this.currentMatrixRoom;
        if (room && room !== this && areaChatRooms.isAreaRoom(room.id) && !areaChatRooms.hasActiveRoom(room.id)) {
            return undefined;
        }
        return room;
    }

    private saveChatState() {
        // Back in the bubble after a reconnect: what to put back is still the chat open before the bubble.
        if (this.keepCarriedChatState) {
            this.keepCarriedChatState = false;
            if (get(selectedRoomStore) === this) {
                shouldRestoreChatStateStore.set(true);
                return;
            }
        }
        const currentChatVisibility = get(chatVisibilityStore);
        const currentRoom = get(selectedRoomStore);
        this.currentChatVisibility = currentChatVisibility;
        this.currentMatrixRoom = currentRoom;
        shouldRestoreChatStateStore.set(true);
    }

    public dispatchSound(url: URL): Promise<void> {
        if (!this._space) {
            console.error("Trying to dispatch sound in a space that is not joined");
            return Promise.resolve();
        }
        return this._space.dispatchSound(url);
    }

    public destroy(): void {
        this.newChatMessageWritingStatusStreamUnsubscriber.unsubscribe();
        this.hadProximityChatUnsubscriber();
        this.startListeningToStreamInBubbleStreamUnsubscriber.unsubscribe();
        this.stopListeningToStreamInBubbleStreamUnsubscriber.unsubscribe();
        this.spaceMessageSubscription?.unsubscribe();
        this.spaceIsTypingSubscription?.unsubscribe();
        this.spaceMessageReactionSubscription?.unsubscribe();
        this.spaceTranscriptSubscription?.unsubscribe();
        this.spaceReplyLimitSubscription?.unsubscribe();
        this.spaceBotAskSubscription?.unsubscribe();
        this.dropWaitingAsks();
        this.dropGitHubAccessCards();
        this.endVoiceDrafts();
        this.spaceStreamMessageSubscription?.unsubscribe();
        this.streamMessages.clear();
        this.botReplies.clear();
        this.tippedBots.clear();
        this.clearStaleWorkTimers();
        this.clearBotStreaming();
        forgetBotFeelings();
        this.clearTypingMembers();

        this.closeScriptingAudioStreamManagers();
        this.spaceWatcherUserJoinedObserver?.unsubscribe();
        this.spaceWatcherUserLeftObserver?.unsubscribe();
        this.observeUserJoinedSubscription?.unsubscribe();
        this.observeUserLeftSubscription?.unsubscribe();
        if (this.usersUnsubscriber) {
            this.usersUnsubscriber();
        }
    }
}

/**
 * Where a not-sent message carried from the previous map goes: before the end of the stay the hand-over closed, or
 * else by when it was written, as in the previous map's chat (inside a stay that had already ended, for instance).
 */
function carriedIndex(messages: readonly ChatMessage[], stayEnd: ChatMessage | undefined, message: ChatMessage) {
    // Only a message written after the hand-over closed its stay belongs before that stay's end. One written earlier
    // goes in its own stay, found by when it was written.
    const writtenAt = message.date ?? new Date();
    const writtenAfterHandOver = stayEnd?.date ? writtenAt.getTime() >= stayEnd.date.getTime() : false;
    const end = stayEnd !== undefined && writtenAfterHandOver ? messages.indexOf(stayEnd) : -1;
    if (end >= 0) return end;
    return findNotSentInsertIndex(messages, writtenAt);
}
