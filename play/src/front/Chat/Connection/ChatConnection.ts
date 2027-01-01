import type { Readable, Writable } from "svelte/store";
import type { AvailabilityStatus } from "@workadventure/messages";
import type { MapStore } from "@workadventure/store-utils";
import type { StateEvents } from "matrix-js-sdk";
import type { ParsedReply } from "@workadventure/shared-utils/src/ReplyCards";
import type { AnswersCard } from "@workadventure/shared-utils/src/AnswerSetting";
import type { BrickTellCard } from "../Bots/BrickTellCard";
import type { AppOffer, BrickChanged, BrickOffer, GuestChatLine, MadeBrick } from "../Bricks/Brick";
import type { BrickReport } from "../Bricks/BrickReport";
import type { BotHeld } from "../Bots/BotHeld";
import type { BrickWorkNote } from "../Bricks/BrickWork";
import type { BotStatusNote } from "../Bots/BotChatStatus";
import type { BotRoomLink } from "../Bots/BotRoomLink";
import type { BotReplyLimit } from "../Bots/BotReplyLimit";
import type { BotKeyRefused } from "../Bots/BotKeyRefused";
import type { BotToolSignIn } from "../Bots/BotToolSignIn";
import type { BotGitHubAccess } from "../Bots/BotGitHubAccess";
import type { BotCheck } from "../Bots/BotCheck";
import type { BotSteps } from "../Bots/BotSteps";
import type { NoteTranscript } from "../Bots/BotTranscript";
import type { ArtifactCard } from "../../Artifacts/artifactCard";
import type { BotAsk, BotAskTap } from "../Bots/BotAsk";
import type { RoomConnection } from "../../Connection/RoomConnection";
import type { PictureStore } from "../../Stores/PictureStore";
import type { HeldRole } from "../Roles/WorldRoles";
import type { ChatPusher } from "../../Notification/Push/PushChat";
import type { MentionCandidate, MentionedPerson, ShownMention } from "../Mentions/Mentions";

export type memberTypingInformation = { id: string; name: string | null; pictureStore: PictureStore };
/**
 * How long (ms) someone still shows as typing after their "stopped" (#1379): a stop and a start close together never
 * make the dots blink. Their message arriving takes the dots away at once.
 */
export const TYPING_STOP_GRACE_MS = 1500;
export type ChatPresence = "online" | "away" | "offline";

export type ChatUser = {
    chatId: string;
    uuid?: string;
    availabilityStatus: Readable<AvailabilityStatus>;
    /** On a call with a Brick right now (game #2004): a label next to the status, never a status. */
    onACall?: Readable<boolean | undefined>;
    username: string | undefined;
    pictureStore: PictureStore | undefined;
    /** Their saved Woka, drawn only when shown: what a person who is away looks like, until they have a live one. */
    storedWoka?: PictureStore;
    /** The name they go by in Universe (the game's, or the back office's), never the chat account's. */
    gameName?: string;
    roomName: string | undefined;
    playUri: string | undefined;
    isAdmin?: boolean;
    isMember?: boolean;
    /** The roles they hold that Orbit named, highest first (show them with rolesToShow). Member is automatic and not listed. */
    roles?: HeldRole[];
    /** A bot (AI character) rather than a person. */
    isBot?: boolean;
    visitCardUrl?: string;
    color: string | undefined;
    spaceUserId: string | undefined;
};

export type AdminUser = {
    chatId?: string;
    uuid: string;
    availabilityStatus: Readable<AvailabilityStatus>;
    /** On a call with a Brick right now (game #2004): a label next to the status, never a status. */
    onACall?: Readable<boolean | undefined>;
    username: string | undefined;
    pictureStore: PictureStore | undefined;
    /** Their saved Woka, drawn only when shown: what a person who is away looks like, until they have a live one. */
    storedWoka?: PictureStore;
    /** The name they go by in Universe (the game's, or the back office's), never the chat account's. */
    gameName?: string;
    roomName: string | undefined;
    playUri: string | undefined;
    isAdmin?: boolean;
    isMember?: boolean;
    /** The roles they hold that Orbit named, highest first (show them with rolesToShow). Member is automatic and not listed. */
    roles?: HeldRole[];
    /** A bot (AI character) rather than a person. */
    isBot?: boolean;
    visitCardUrl?: string;
    color: string | undefined;
    spaceUserId: string | undefined;
};

export type AnyKindOfUser = ChatUser | AdminUser;

export type PartialChatUser = Partial<ChatUser> & { chatId: string };
export type PartialAdminUser = Partial<AdminUser> & { uuid: string };
export type PartialAnyKindOfUser = PartialChatUser | PartialAdminUser;

export type ChatRoomMembership = "ban" | "leave" | "knock" | "join" | "invite" | string;

export enum ChatPermissionLevel {
    USER = "USER",
    MODERATOR = "MODERATOR",
    ADMIN = "ADMIN",
}

export type ModerationAction = "ban" | "kick" | "invite" | "redact";

export interface ChatRoomMember {
    id: string;
    name: Readable<string>;
    membership: Readable<ChatRoomMembership>;
    permissionLevel: Readable<ChatPermissionLevel>;
}
export interface ChatRoom {
    readonly id: string;
    readonly name: Readable<string>;
    readonly type: "direct" | "multiple";
    readonly hasUnreadMessages: Readable<boolean>;
    readonly unreadNotificationCount: Readable<number>;
    readonly pictureStore: PictureStore;
    readonly messages: Readable<readonly ChatMessage[]>;
    readonly sendMessage: (
        message: string,
        type?: ChatMessageType,
        broadcast?: boolean,
        url?: string,
        mediaType?: string,
        mimeType?: string,
        galleryUrls?: string[]
    ) => void;
    /** Where some files went and others did not upload, answers the places (in the list given) of those that did not. */
    readonly sendFiles: (files: FileList) => Promise<number[] | void>;
    /**
     * Who can be picked from the @ list in this chat (nearby chat: the others in the bubble; a group chat: its members).
     * Without it, typing @ opens nothing (a direct chat has only the other person).
     */
    readonly mentionables?: Readable<MentionCandidate[]>;
    /** Sends words with the people picked from the @ list, so each is told it was them (and a bot knows it was asked). */
    readonly sendMentioning?: (message: string, mentions: MentionedPerson[]) => void;
    /** How many messages that mention this person are still unread here: the chat shows an @ beside it until they are read. */
    readonly unreadMentions?: Readable<number>;
    /**
     * Words sent from a Brick's card, answered once the chat server has them (`onNotSent` when they wait on the chat's own Retry).
     * Chats on the chat server have it; a bubble's refuses the words when no bubble is joined (nobody would hear them).
     */
    readonly sendMessageTracked?: (message: string, onNotSent?: () => void) => Promise<void>;
    /** Taps on a bot's card (#1657): sends only the card's id and revision and what was tapped. Direct messages with bots. */
    readonly answerBotAsk?: (ask: Pick<BotAsk, "id" | "revision">, tap: BotAskTap) => Promise<void>;
    readonly setTimelineAsRead: () => void;
    readonly hasPreviousMessage: Readable<boolean>;
    readonly loadMorePreviousMessages: () => Promise<void>;
    /** True while the room is still getting its first messages (so an empty list is not yet "no message"). */
    readonly isLoadingMessages?: Readable<boolean>;
    readonly isEncrypted: Readable<boolean>;
    readonly typingMembers: Readable<Array<{ id: string; name: string | null; pictureStore: PictureStore }>>;
    readonly startTyping: () => Promise<object>;
    readonly stopTyping: () => Promise<object>;
    readonly isRoomFolder: boolean;
    readonly lastMessageTimestamp: number;
    /** For a pending invitation: when the invite was sent (ms), if the invite event carries a time. */
    readonly inviteTimestamp?: number;
    /** For a pending invitation: the display name of whoever sent it, if known. */
    readonly inviterName?: string;
}

/** Accepting an invitation failed because it no longer exists (the room was left or the invite withdrawn). */
export class InvitationNoLongerAvailableError extends Error {
    constructor(options?: { cause?: unknown }) {
        super("Invitation no longer available", options);
        this.name = "InvitationNoLongerAvailableError";
    }
}

/** A chat whose messages can be pinned for everyone in it (Matrix keeps the list in the room's state). */
export interface ChatRoomPins {
    /** The pinned messages' ids, the most recently pinned last. */
    readonly pinnedMessageIds: Readable<string[]>;
    /** Whether this person may pin and unpin in this chat (both people in a direct chat; Admins and Moderators in a group). */
    readonly canPinMessages: Readable<boolean>;
    readonly setMessagePinned: (messageId: string, pinned: boolean) => Promise<void>;
    /** A pinned message that is not loaded yet is fetched on its own. */
    readonly getMessageById: (messageId: string) => Promise<ChatMessage | undefined>;
}

export function hasPins(room: ChatRoom | undefined): room is ChatRoom & ChatRoomPins {
    return room !== undefined && "pinnedMessageIds" in room && "setMessagePinned" in room;
}

export interface ChatRoomMembershipManagement {
    readonly name: Readable<string>;
    readonly myMembership: Readable<ChatRoomMembership>;
    readonly members: Readable<ChatRoomMember[]>;
    readonly joinRoom: () => Promise<void>;
    /**
     * Leaves the room. With `forget` it also forgets it, so it is gone from this person's apps for good (a deleted chat),
     * not left behind as an empty room.
     */
    readonly leaveRoom: (options?: { forget?: boolean }) => Promise<void>;
}

export interface ChatRoomNotificationControl {
    readonly areNotificationsMuted: Readable<boolean>;
    readonly unmuteNotification: () => Promise<void>;
    readonly muteNotification: () => Promise<void>;
}

export interface ChatRoomModeration {
    readonly id: string;
    readonly inviteUsers: (userIds: string[]) => Promise<void>;
    readonly hasPermissionTo: (action: ModerationAction, member?: ChatRoomMember) => Readable<boolean>;
    readonly hasPermissionForRoomStateEvent: (eventType: keyof StateEvents) => Readable<boolean>;
    readonly kick: (userID: string) => Promise<void>;
    readonly ban: (userID: string) => Promise<void>;
    readonly unban: (userID: string) => Promise<void>;
    readonly changePermissionLevelFor: (member: ChatRoomMember, permissionLevel: ChatPermissionLevel) => Promise<void>;
    readonly getAllowedRolesToAssign: () => ChatPermissionLevel[];
    readonly canModifyRoleOf: (permissionLevel?: ChatPermissionLevel) => boolean;
}

//Readonly attributes
/**
 * Why a voice bot's reply for one person alone was not heard to its end (#1993): `unsaid` when it was not said out loud
 * at all, `stopped` when its voice stopped part-way. Empty when there is nothing to say about it.
 */
export type KeptQuiet = "" | "unsaid" | "stopped";

/** How to talk to a bot that joined a bubble with others: the line under "{bot} joined", and the person the button mentions. */
export interface BotTip {
    bot: MentionedPerson;
}

/** What a bot told this person about a line of theirs it did not read, so they can ask it again with @ (or leave it). */
export interface NotRead {
    bot: MentionedPerson;
    /** The words of the line, as sent. */
    words: string;
    /** Whether the same people are still in the bubble: only then does Ask repeat the line to the audience it was said to. */
    canAsk: boolean;
}
/**
 * What a delete of a message is doing, when the chat server has not said yet or said no: "Deleting…" while it is on its way (a
 * gallery counts the files that went), "Couldn't delete" with Try again when it was refused or never reached the server.
 */
export type DeleteState =
    | { kind: "deleting"; done: number; total: number }
    | { kind: "failed"; failed: number; total: number };

export interface ChatMessage {
    id: string;
    sender: AnyKindOfUser | undefined;
    content: Readable<ChatMessageContent>;
    isMyMessage: boolean;
    isQuotedMessage: boolean | undefined;
    date: Date | null;
    quotedMessage: ChatMessage | undefined;
    type: ChatMessageType;
    reactions: MapStore<string, ChatMessageReaction>;
    remove: () => void;
    edit: (newContent: string) => Promise<void>;
    isDeleted: Readable<boolean>;
    isModified: Readable<boolean>;
    addReaction: (reaction: string) => Promise<void>;
    canDelete: Readable<boolean>;
    /** Set when a bot left a status note (resting, gone...) instead of an answer: drawn as a card, not a bubble. */
    botStatus?: BotStatusNote;
    /** When a bot's status note was sent, on this device's clock, so it compares with this device's lookups. */
    botStatusAt?: number;
    /** Set on a message that mentions this person (people and bots alike): its row is lit for them alone. */
    mentionsMe?: boolean;
    /** Set on a line the game drew under "{bot} joined the discussion": how to talk to that bot, and a button that puts @{bot} in the box. */
    botTip?: BotTip;
    /** Set on this person's own line that a bot in the bubble did not read: a note under it, with a way to ask again. */
    notRead?: Readable<NotRead | undefined>;
    /** Set when a bot's reply names the room it lives in: a card under the message takes you there. */
    roomLink?: BotRoomLink;
    /** The buttons under something a Brick tells its owner. */
    tellCard?: BrickTellCard;
    /** Set when a bot did not answer because the person reached a reply limit (#1159): drawn as the fixed card. */
    replyLimit?: BotReplyLimit;
    /** Set when a Brick says a goal or task of the person's waits for usage: drawn as its short card. */
    held?: BotHeld;
    /** Set when the owner's own AI key refused a Brick's reply (or three in a row): drawn as the plain-reason card with a way out. */
    keyRefused?: BotKeyRefused;
    /** Set when a bot says a tool's sign-in expired and this person manages it (#1819): drawn as a card pinned above the message box. */
    toolSignIn?: BotToolSignIn;
    /** Set when GitHub said no to a bot and this person owns it (permission card, 7 Dec 2026): drawn pinned above the message box. */
    githubAccess?: BotGitHubAccess;
    /** Set on a nearby line made from what its sender said out loud to a voice bot (#1664): a small mic mark beside its time. */
    spoken?: boolean;
    /** Set on a voice bot's reply whose voice stopped part-way because someone spoke over it (#1665): a quiet line under it. */
    stoppedBySpeech?: Readable<boolean>;
    /**
     * Set on a voice bot's reply written for this person alone (#1993), when its voice would have reached someone else
     * too: it was not said out loud, or it stopped part-way. A quiet line under it says which.
     */
    keptQuiet?: Readable<KeptQuiet>;
    /** Set on a voice bot's reply in nearby chat (round 8): which reply it is, so it can show Stop speaking while it is heard. */
    voiceReply?: { responseId: string; botSpaceUserId: string };
    /** Set when a bot's direct message carries an artifact it made: drawn as a card the person taps to open. */
    artifact?: ArtifactCard;
    /** A Brick's message in a direct chat: its text and link card ask no outside site for anything on their own (reply cards, F9). */
    brickDirect?: boolean;
    /** The cards a Brick's direct-message reply carries (reply cards), when the game draws them and the message is unedited. */
    replyCards?: ParsedReply;
    /** Set for a message that carries the reply cards field, drawn or not: the only words a link preview may come from. */
    wordsOutsideCards?: string;
    /** A delivered check in a direct chat. Only its own event can supply its item names. */
    check?: BotCheck;
    /** Set on a bot's direct message that is the one copy of an answer it gave this person alone in nearby chat (#1993): a quiet line under it says so. */
    answeredNearby?: boolean;
    /** The actual Matrix sender of a saved hello, checked against the direct chat partner. */
    brickHelloFrom?: string;
    /** The UTC renewal attached to this Brick's computer report. */
    computerRenewal?: { from: string; at: string };
    /** Set on a Brick's fixed "what I can do" answer (#1995): while it is the newest message, its ideas show above the message box. */
    brickIdeas?: boolean;
    /** The Bricks a Brick made while writing this answer (#1996): each is one tap from its chat, under the answer. */
    brickMade?: MadeBrick[];
    /** The notes a Brick sent to the Universe team with this answer (mock "Brick reports inbox"): "Sent to the Universe team" under it. */
    brickReports?: BrickReport[];
    /** What a Brick changed about itself with this answer: the card with what it was and Undo. */
    brickChanged?: BrickChanged;
    /** A Brick tried to send a note to the Universe team and never heard back: the line under its answer says so. */
    brickReportUnconfirmed?: boolean;
    /** A Brick's job with another Brick that this message made ("start": the card) or ended ("end": the link). */
    brickWork?: BrickWorkNote;
    /**
     * Set on the one message a Brick leaves when someone signs in with a chat they had with the Brick for guests
     * (#1997): the lines of that chat, which the chat draws as they were said, then the Brick's welcome.
     */
    guestChat?: GuestChatLine[];
    /** Set on a guest Brick's answer that says something needs an account (#1997): while it is the newest message, "Keep Brick?" shows above the message box. */
    guestKeep?: boolean;
    /** Set on a message the game drew itself on this device (#1997): nothing was sent, so there is nothing to react to, reply to, edit or delete. */
    local?: boolean;
    /** When it was sent or arrived on this device's clock, to place a message that was not sent among the others. */
    sentHereAt?: number;
    /** Set on a message of mine that the chat server did not take: "Not sent", with Try again and Delete. */
    unsent?: { eventId: () => string | undefined; retry: () => void; discard: () => void };
    /** Set on a message that is still being sent: drawn faded until the chat server has it, and normal from then on. */
    sending?: Readable<boolean>;
    /** Set while a delete of this message is on its way, or when it did not go through (then `remove` tries again). */
    deleteState?: Readable<DeleteState | undefined>;
    /** Set on a Brick's suggestion of a Brick for a job that keeps coming back (#1996): while it is the newest message
     * it is a card above the message box, afterwards its question stays in the chat. */
    brickOffer?: BrickOffer;
    /** Set on a Brick's offer to connect an App (#2001): while it is the newest message it is a card above the message box. */
    appOffer?: AppOffer;
    /**
     * Set on a Brick's offer of a new computer job, after an answer that says Orbit would not carry one on (GPT's sixth answer, finding 6): while it is the newest message it is a
     * card above the message box with one button, "Start a new job". Nothing was started.
     */
    newJobOffer?: { title: string; ask?: true; running?: string };
    /** Set when a bot's direct message is a card that waits for one answer (#1657): pinned above the message box while
     * it waits, then drawn in the chat as it ended. The bot server edits the same notice. */
    ask?: Readable<BotAsk | undefined>;
    /** Set when a bot's notice is the steps line of its reply (#1545): drawn as a quiet line that updates in place. */
    steps?: Readable<BotSteps | undefined>;
    /** Set when a bot's notice is the card of a change to how much it says: drawn as a slim card with Undo. */
    answers?: Readable<AnswersCard | undefined>;
    /** "Undo" on that card. */
    undoAnswers?: () => Promise<void>;
    /** Set when a bot's notice only carries what it heard in a voice note: never drawn, its words show in the note's bubble. */
    transcriptNotice?: boolean;
    /**
     * Whether Forward is offered on this message: true for words, pictures, files, voice notes and documents; not for a
     * steps line, an App card, a status note or any notice, which are controls and not content.
     */
    readonly forwardable?: boolean;
    /** Whether reactions on this message reach the other people in the chat. */
    canReact: Readable<boolean>;
    /** Whether a reply to this message is sent as a reply (with its quote) to the other people in the chat. */
    canReply: Readable<boolean>;
    /**
     * For a file, picture or video: its name and size as the message gives them, read without fetching the file, so
     * the chat's details can list everything shared without downloading it all.
     */
    readonly sharedFile?: SharedFileInfo;
    /**
     * A gallery made of the messages of one send (several files sent together in a chat that keeps one message per file): those messages,
     * each a file with its own type, the first being this one. Nearby chat's galleries are one message and have none.
     */
    readonly galleryMessages?: readonly ChatMessage[];
}

export interface SharedFileInfo {
    name: string;
    /** In bytes, when the message says. */
    size: number | undefined;
    /** A voice message: it stays in the conversation, it is not listed with what the chat shared. */
    voice: boolean;
}

export interface ChatMessageReaction {
    key: string;
    users: MapStore<string, ChatUser>;
    react: () => void;
    reacted: Readable<boolean>;
}

export type ChatMessageType =
    | "proximity"
    | "text"
    | "incoming"
    | "outcoming"
    | "image"
    | "file"
    | "audio"
    | "video"
    | "gallery";
export type ChatMessageContent = {
    thumbnail?: string;
    fileSize?: number;
    /** Oversized attachments are held back until the person asks for the file. */
    loadFile?: () => void;
    requestedFile?: boolean;
    /**
     * The body can contain HTML. It will be run against DOMPurify before being outputted to the user.
     */
    body: string;
    url: string | undefined;
    urls: string[] | undefined;
    filename: string | undefined;
    fileNames: string[] | undefined;
    /** A recorded voice message (Matrix MSC3245), as opposed to an audio file. */
    isVoice?: boolean;
    /** How long a voice message is, in seconds, when its sender wrote it down. */
    voiceDuration?: number;
    /** The shape of a voice message: levels from 0 to 1, when its sender wrote it down. */
    voiceWaveform?: number[];
    /** People explicitly named in this group event, in the order their pills appear. */
    mentions?: ShownMention[];
    /** Highlight this row only for the person the group message mentions. */
    mentionsMe?: boolean;
    /** The file could not be fetched (gone, or the network failed). It is tried again the next time it is shown. */
    mediaFailed?: boolean;
    /** The file no longer exists (a guest's file that did not come along after sign-in): its bubble says it is gone. */
    mediaGone?: boolean;
    /** A gallery's files that could not be fetched (or are gone) while the others could: the gallery says so beside the files it shows. */
    unavailable?: { name: string; gone: boolean }[];
    /**
     * Set on a message its sender forwarded from another chat: drawn with a "Forwarded" label, the forwarded words in a
     * darker block and the sender's own note under it. For such a message `body` holds no words (the note is here).
     */
    forwarded?: { note: string; words: string };
    /**
     * The plain words of a text that is shown from its HTML form (a reply, whose `body` is the HTML): what Forward sends on, so
     * the plain copy another app shows holds no tags.
     */
    plainBody?: string;
    /** What a bot heard in a voice message (shown inside the note's bubble), once it was asked to listen. */
    transcript?: NoteTranscript;
    /**
     * What each file of a gallery is, in the order of `url` then `urls`, when its address cannot tell (a file kept by
     * the chat server has none). Without it the gallery reads the kind from the end of each address.
     */
    deferredFiles?: ChatMessageContent[];
    itemMedia?: Array<Pick<ChatMessageContent, "thumbnail" | "fileSize" | "requestedFile">>;
    itemTypes?: Array<"image" | "video" | "audio" | "file">;
};
export const historyVisibilityOptions = ["joined", "invited", "world_readable"] as const;
export type historyVisibility = (typeof historyVisibilityOptions)[number];

export interface RoomFolder extends ChatRoom, ChatRoomMembershipManagement, ChatRoomModeration {
    id: string;
    name: Readable<string>;
    rooms: Readable<ChatRoom[]>;
    folders: Readable<RoomFolder[]>;
    invitations: Readable<ChatRoom[]>;
    suggestedRooms: Readable<{ name: string; id: string; avatarUrl: string }[]>;
    joinableRooms: Readable<{ name: string; id: string; avatarUrl: string }[]>;
    hasChildRoomsError: Writable<boolean>;
}

export interface CreateRoomOptions {
    name?: string;
    visibility?: "private" | "public" | "restricted";
    is_direct?: boolean;
    historyVisibility?: historyVisibility;
    invite?: { value: string; label: string }[];
    preset?: "private_chat" | "public_chat" | "trusted_private_chat";
    encrypt?: boolean;
    parentSpaceID?: string;
    description?: string;
    suggested?: boolean;
}

export type ConnectionStatus = "ONLINE" | "ON_ERROR" | "CONNECTING" | "OFFLINE";

export type userId = number;
export type ChatId = string & { __chatIdBrand: never };
export type UserUuid = string & { __userUuidBrand: never };
export type ChatSpaceRoom = ChatRoom;
export interface ChatConnectionInterface {
    connectionStatus: Readable<ConnectionStatus>;
    directRooms: Readable<ChatRoom[]>;
    rooms: Readable<(ChatRoom & ChatRoomMembershipManagement)[]>;
    invitations: Readable<ChatRoom[]>;
    folders: Readable<RoomFolder[]>;
    createRoom: (roomOptions: CreateRoomOptions) => Promise<{ room_id: string }>;
    createFolder: (roomOptions: CreateRoomOptions) => Promise<{ room_id: string }>;
    createDirectRoom(userChatId: string): Promise<(ChatRoom & ChatRoomMembershipManagement) | undefined>;
    roomCreationInProgress: Readable<boolean>;
    getDirectRoomFor(userChatId: string): (ChatRoom & ChatRoomMembershipManagement) | undefined;
    /**
     * The people this account lists a direct chat with on the chat server, shared by every device (Matrix `m.direct`);
     * a person stays in it after the chat was left or cleared. Undefined until the chats are loaded. A connection that
     * has no such list leaves it out.
     */
    directChatPartners?: Readable<ReadonlySet<string> | undefined>;
    searchAccessibleRooms(searchText: string): Promise<
        {
            id: string;
            name: string | undefined;
        }[]
    >;

    joinRoom(roomId: string): Promise<ChatRoom | undefined>;

    destroy(): Promise<void>;
    searchChatUsers(searchText: string): Promise<{ id: string; name: string | undefined }[] | undefined>;
    isEncryptionRequiredAndNotSet: Readable<boolean>;
    initEndToEndEncryption(): Promise<void>;
    isGuest: Readable<boolean>;
    hasUnreadMessages: Readable<boolean>;
    clearListener: () => void;
    directRoomsUsers: Readable<ChatUser[]>;
    isUserExist: (address: string) => Promise<boolean>;
    getRoomByID(roomId: string): ChatRoom;
    /** Whether someone is online on chat, from any app (the game, Element...). */
    userPresence(userChatId: string): Readable<ChatPresence>;
    /** People you blocked in chat: their messages are hidden on every device. */
    ignoredUsers: Readable<string[]>;
    setUserIgnored(userChatId: string, ignored: boolean): Promise<void>;
    /**
     * Sends this account's notifications for one device to a push gateway while Universe is closed (#863). False when
     * this connection has nowhere to set it: no chat here, or a guest.
     */
    setPusher(pusher: ChatPusher): Promise<boolean>;
}

export type Connection = Pick<RoomConnection, "queryChatMembers" | "emitPlayerChatID" | "emitBanPlayerMessage">;
