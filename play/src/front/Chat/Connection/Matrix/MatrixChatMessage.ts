import type { IContent, MatrixEvent, Room } from "matrix-js-sdk";
import { Direction, EventStatus, EventType, MatrixEventEvent, MsgType, RelationType } from "matrix-js-sdk";
import type { Readable, Writable } from "svelte/store";
import { derived, get, writable } from "svelte/store";
import { v4 as uuidv4 } from "uuid";
import { MapStore } from "@workadventure/store-utils";
import {
    ANSWERS_UNDO_EVENT,
    answersUndoContent,
    type AnswersCard,
} from "@workadventure/shared-utils/src/AnswerSetting";
import {
    CARD_PICTURES_EVENT,
    REPLY_BLOCKS_FIELD,
    wordsOutsideCards,
    type ParsedReply,
} from "@workadventure/shared-utils/src/ReplyCards";
import { botIdFromChatId, readBotStatusNote, type BotStatusNote } from "../../Bots/BotChatStatus";
import { readCardPictures, readReplyBlocks } from "../../Bots/ReplyBlocks";
import { readBotRoomLink, type BotRoomLink } from "../../Bots/BotRoomLink";
import { readBotReplyLimit, type BotReplyLimit } from "../../Bots/BotReplyLimit";
import { readBotKeyRefused, type BotKeyRefused } from "../../Bots/BotKeyRefused";
import { readBotToolSignIn, type BotToolSignIn } from "../../Bots/BotToolSignIn";
import { readBotGitHubAccess, type BotGitHubAccess } from "../../Bots/BotGitHubAccess";
import { CARD_PICK_KEY } from "../../Bots/ReplyCards/replyCardsContext";
import { readBotAsk, type BotAsk } from "../../Bots/BotAsk";
import { readAnsweredNearby } from "../../Bots/PrivateAnswer";
import {
    readAppOffer,
    readBrickIdeas,
    readBrickMade,
    readBrickOffer,
    readNewJobOffer,
    readGuestChat,
    type AppOffer,
    type BrickOffer,
    type GuestChatLine,
    type MadeBrick,
} from "../../Bricks/Brick";
import { readBrickReports, readReportUnconfirmed, type BrickReport } from "../../Bricks/BrickReport";
import { readBrickWorkNote, type BrickWorkNote } from "../../Bricks/BrickWork";
import { LL } from "../../../../i18n/i18n-svelte";
import { readArtifactField, type ArtifactCard } from "../../../Artifacts/artifactCard";
import { forwardFallbackBody, readForwarded } from "../../Forward/forwardWire";
import { readBotSteps, type BotSteps } from "../../Bots/BotSteps";
import { readBotAnswers } from "../../Bots/BotAnswers";
import { readNoteTranscript, type NoteTranscript, type NoteTranscriptNotice } from "../../Bots/BotTranscript";
import type {
    ChatMessage,
    ChatMessageContent,
    ChatMessageType,
    ChatUser,
    DeleteState,
    SharedFileInfo,
} from "../ChatConnection";
import { byteLimit } from "../../../FileViewer/preview/preview";
import { canRenderAttachmentInline } from "../../../Utils/InlineMimeType";
import { fromMatrixWaveform, secondsFromMatrixDuration } from "../../VoiceNote/VoiceNote";
import { sharedEmoji } from "../../../../common/CustomEmoji";
import {
    emoticonContent,
    emoticonsAsNames,
    reactionEmojiContent,
    readEmoticons,
    universeEmojisIn,
} from "./MatrixEmoticons";
import type { MessageEmoticon } from "./MatrixEmoticons";
import { chatUserFactory } from "./MatrixChatUser";
import { MatrixChatMessageReaction, reactionEmojiOf } from "./MatrixChatMessageReaction";
import { MatrixChatRelation } from "./MatrixChatRelation";
import type { MatrixMediaHold } from "./MatrixMedia";
import { holdMatrixMedia, matrixPreview } from "./MatrixMedia";
import { readMediaGroup, type MediaGroupTag } from "./MatrixMediaGroup";
import { currentDeleteState, deleteStateOf, setDeleteState } from "./MatrixDeleteState";

/** My reaction with one emoji: what the last click asked for, and the event that is on the server now. */
interface MyReaction {
    want: boolean;
    eventId: string | undefined;
    clicks: number;
    sync: Promise<void> | undefined;
    /** The last click was on the chip: it adds the emoji that chip shows, not one of the same name from here. */
    fromChip: boolean;
}

/** Clicks closer together than this count as one burst: only where the burst ends is sent. */
const REACTION_BURST_MS = 300;

/**
 * A Matrix reply's plain body can start with the quoted lines ("> <@name:server> text", or "> * <@name:server> waves" for an emote), then a blank line,
 * then the reply. Only a user id counts: a reply whose own words start with "> <div>" has no quote in front of it.
 */
const REPLY_FALLBACK_START = /^> (?:\* )?<@[^>\s]+>/;

/**
 * The reply's words when the quoted message is loaded: its own lines are known, so the quote is cut off exactly
 * ("> <name> first line", then "> " in front of each further line), whatever the name says and whatever the reply's own
 * words start with. Nothing when the quote is not found in this exact shape.
 */
function withoutLoadedQuote(body: string, quotedBody: unknown): string | undefined {
    if (typeof quotedBody !== "string") return undefined;
    const quoted = quotedBody.split("\n");
    const lines = body.split("\n");
    if (lines.length < quoted.length) return undefined;
    const head = /^> (?:\* )?<[^>\n]*> /.exec(lines[0]);
    if (!head || lines[0].slice(head[0].length) !== quoted[0]) return undefined;
    for (let i = 1; i < quoted.length; i++) {
        if (lines[i] !== `> ${quoted[i]}` && !(quoted[i] === "" && lines[i] === ">")) return undefined;
    }
    const first = quoted.length;
    // The quote ends at a blank line or at the end of the body: else it is longer than this message's text (it was edited) and is not cut here
    if (first < lines.length && lines[first] !== "") return undefined;
    return lines.slice(first + 1).join("\n");
}

/**
 * Whether a quote that fits only the text before an edit may be of another text than the two we know (the edited text has
 * another number of lines, so the target was changed in between) and what is left of the reply still starts like quoted text (a "> " line, or blank lines a client left inside the
 * quote). Then the lines are most likely the quote's own, and the quote is cut as a block instead.
 */
function quoteMayGoOn(rest: string, originalBody: string, currentBody: unknown): boolean {
    if (typeof currentBody !== "string") return false;
    if (currentBody.split("\n").length === originalBody.split("\n").length) return false;
    return rest.startsWith(">") || rest.startsWith("\n");
}

/**
 * @param quotedBodies the quoted message's text as it reads now, then (when it was edited) its text before the edit
 */
function withoutReplyFallback(body: unknown, quotedBodies: unknown[] = []): string | undefined {
    if (typeof body !== "string") return undefined;
    for (const [index, quotedBody] of quotedBodies.entries()) {
        if (index > 0 && quotedBody === quotedBodies[0]) continue;
        const exact = withoutLoadedQuote(body, quotedBody);
        // The text before an edit can fit only the start of a longer quote (the quote is of a text between two edits, or has the edited text's lines)
        if (exact !== undefined && !(index > 0 && quoteMayGoOn(exact, quotedBody as string, quotedBodies[0])))
            return exact;
    }
    // Only a body that starts like a quote has one: a caption that merely starts with ">" is the sender's own text.
    if (!REPLY_FALLBACK_START.test(body)) return body;
    const lines = body.split("\n");
    let first = 0;
    // Every quoted line, and the blank lines a client leaves between two quoted blocks (the spec prefixes each line, not every client does)
    for (;;) {
        while (first < lines.length && lines[first].startsWith(">")) first++;
        let next = first;
        while (next < lines.length && lines[next] === "") next++;
        if (next > first && next < lines.length && lines[next].startsWith(">")) {
            first = next;
            continue;
        }
        break;
    }
    if (lines[first] === "") first++;
    return lines.slice(first).join("\n");
}

/**
 * What the gallery shows: the files of all its messages once each has its address (or failed), with the words of the
 * first one under them.
 */
function galleryContent(kinds: ChatMessageType[], contents: ChatMessageContent[]): ChatMessageContent {
    const items = kinds.map((type, i) => ({ type, content: contents[i] }));
    const ready = items.filter((item) => item.content.url !== undefined);
    const waiting = contents.filter((content) => content.loadFile);
    const deferredFiles = waiting.length ? waiting : undefined;
    const loading = items.some(
        (item) =>
            item.content.url === undefined &&
            !item.content.loadFile &&
            !item.content.mediaFailed &&
            !item.content.mediaGone
    );
    // A file that could not be fetched, beside files that could or that wait for a tap: it stays in the gallery as a line that says so
    const missing = items
        .filter((item) => item.content.url === undefined && !item.content.loadFile)
        .map((item) => ({
            name: item.content.filename ?? item.content.body ?? "",
            gone: item.content.mediaGone === true,
        }));
    const unavailable = missing.length > 0 ? missing : undefined;
    const first = contents[0];
    // The words of a Matrix file are its body when that is not its name (MSC2530).
    const body = first.body?.trim() && first.body.trim() !== first.filename?.trim() ? first.body : "";
    if (loading || ready.length === 0) {
        return {
            body,
            url: undefined,
            urls: undefined,
            filename: undefined,
            // What the gallery holds is known before its addresses are: a notification or a list line can say it.
            fileNames: items.map((item) => item.content.filename ?? item.content.body ?? ""),
            itemTypes: items.map((item) => galleryItemType(item.type)),
            deferredFiles,
            unavailable: !loading && deferredFiles ? unavailable : undefined,
            mediaFailed: !loading && !deferredFiles && ready.length === 0 ? true : undefined,
            mediaGone:
                !loading && ready.length === 0 && items.every((item) => item.content.mediaGone) ? true : undefined,
            // The send was a forward: its label and note are drawn over the gallery as over any forwarded message.
            forwarded: first.forwarded,
            emoticons: first.emoticons,
        };
    }
    return {
        body,
        url: ready[0].content.url,
        urls: ready.slice(1).map((item) => item.content.url as string),
        filename: undefined,
        fileNames: ready.map((item) => item.content.filename ?? item.content.body ?? ""),
        deferredFiles,
        itemMedia: ready.map(({ content: { thumbnail, fileSize, requestedFile } }) => ({
            thumbnail,
            fileSize,
            requestedFile,
        })),
        itemTypes: ready.map((item) => galleryItemType(item.type)),
        unavailable,
        forwarded: first.forwarded,
        emoticons: first.emoticons,
    };
}

function galleryItemType(type: ChatMessageType): "image" | "video" | "audio" | "file" {
    return type === "image" || type === "video" || type === "audio" ? type : "file";
}

/**
 * The pictures event that was drawn for each Brick reply (by the reply's event id), by chat. Once one was drawn only it counts: this is kept apart from the message
 * so a message that is built again from the timeline (a reset) does not choose another pictures event that is still there after the first was removed.
 * It lives as long as the chat's object does (not across a page reload: then only what the timeline still holds is read).
 */
const acceptedPicturesByRoom = new WeakMap<Room, Map<string, string>>();
function acceptedPicturesOf(room: Room): Map<string, string> {
    let found = acceptedPicturesByRoom.get(room);
    if (!found) {
        found = new Map();
        acceptedPicturesByRoom.set(room, found);
    }
    return found;
}

export class MatrixChatMessage implements ChatMessage {
    id: string;
    content: Writable<ChatMessageContent>;
    sender: ChatUser | undefined;
    isMyMessage: boolean;
    date: Date | null;
    isQuotedMessage: boolean | undefined;
    quotedMessage: ChatMessage | undefined;
    type: ChatMessageType;
    isDeleted: Writable<boolean>;
    /** "Deleting…" while a delete of this message is on its way, "Couldn't delete" (with Try again) when it did not go through. */
    readonly deleteState: Readable<DeleteState | undefined>;
    isModified: Writable<boolean>;
    reactions: MapStore<string, MatrixChatMessageReaction>;
    relations: MatrixChatRelation | undefined;
    readonly canDelete: Writable<boolean>;
    botStatus: BotStatusNote | undefined;
    botStatusAt: number | undefined;
    roomLink: BotRoomLink | undefined;
    replyLimit: BotReplyLimit | undefined;
    keyRefused: BotKeyRefused | undefined;
    toolSignIn: BotToolSignIn | undefined;
    githubAccess: BotGitHubAccess | undefined;
    artifact: ArtifactCard | undefined;
    /**
     * Drawn without anything that asks an outside site for a picture or a page (reply cards, F9): a Brick's message in a direct chat, and the
     * words a tap on its card sent as the person (they carry the card's title, which is the Brick's text). The stricter way is the safe
     * way to be wrong, so the mark on a person's message is only ever read as "draw it quietly".
     */
    brickDirect: boolean;
    /** The cards of a Brick's reply (reply cards), read against its words; undefined when there is nothing to draw. */
    replyCards: ParsedReply | undefined;
    /** Set for a message that carries the cards field, drawn or not: the only words a link preview may come from. */
    wordsOutsideCards: string | undefined;
    answeredNearby: boolean;
    /** A Brick's fixed "what I can do" answer (#1995): shown in the person's language, with its ideas under it. */
    brickIdeas: boolean;
    /** The Bricks a Brick made while writing this answer (#1996). */
    brickMade: MadeBrick[];
    /** The notes a Brick sent to the Universe team with this answer (mock "Brick reports inbox"). */
    brickReports: BrickReport[];
    /** A note the Brick tried to send and could not confirm. */
    brickReportUnconfirmed: boolean;
    brickWork: BrickWorkNote | undefined;
    /** A Brick's suggestion of a Brick for a job that keeps coming back (#1996). */
    brickOffer: BrickOffer | undefined;
    /** A Brick's offer to connect an App (#2001): "Connect your calendar?". */
    appOffer: AppOffer | undefined;
    /** The job Orbit would not carry on (finding 6): the card under the answer offers starting it afresh. */
    newJobOffer: { title: string; ask?: true; running?: string } | undefined;
    /** The chat someone had with the Brick for guests, brought along when they signed in (#1997). */
    guestChat: GuestChatLine[];
    /** A card a bot's notice asks one answer with (#1657): the bot server edits the same notice as the card ends. */
    readonly ask: Writable<BotAsk | undefined>;
    /** A bot's steps line (#1545): the bot server updates this one message while the bot works. */
    readonly steps: Writable<BotSteps | undefined>;
    /** The card of a change to how much a Brick says; the bot server edits it once it is taken back. */
    readonly answers: Writable<AnswersCard | undefined>;
    /** What a bot heard in a voice note, when this message is the notice that carries it (never drawn). */
    readonly transcriptOf: NoteTranscriptNotice | undefined;
    readonly transcriptNotice: boolean;
    /** Set when this message is one of several files sent together (see MatrixMediaGroup). */
    /** The send this file belongs to. Read again when a late decryption shows it (before it, only the cipher is there). */
    groupTag: MediaGroupTag | undefined;
    /** The Matrix id of the sender, which only the same sender's messages can join a send with. */
    readonly senderId: string | undefined;
    /** The messages of the gallery this one opens, this one first (set once it is the gallery of its send). */
    private groupMembers: Writable<MatrixChatMessage[]> | undefined;
    /** This message as the single file it is, inside its gallery: its own type and its own content (the gallery's are the whole send's). */
    private firstFile: MatrixChatMessage | undefined;
    readonly canReact = writable(true);
    readonly canReply = writable(true);
    private isShown = false;
    private previewLoad: AbortController | undefined;
    private mediaHold: MatrixMediaHold | undefined;
    private myReactions = new Map<string, MyReaction>();
    /** The pictures events of a Brick's card reply that were told to this message as they came (the room timeline's own are read when the cards are). */
    private pictureEvents = new Map<string, MatrixEvent>();

    /** In a direct chat (isDirect), only the person who sent a message can delete it. */
    constructor(private event: MatrixEvent, private room: Room, isQuotedMessage?: boolean, private isDirect = false) {
        this.id = event.getId() ?? uuidv4();
        this.brickDirect = this.drawsQuietly();
        this.groupTag = readMediaGroup(event.getOriginalContent());
        this.senderId = event.getSender();
        this.type = this.mapMatrixMessageTypeToChatMessage();
        const cards = this.readCards();
        this.botStatus = cards.botStatus;
        this.botStatusAt = cards.botStatusAt;
        this.roomLink = cards.roomLink;
        this.replyCards = cards.replyCards;
        this.wordsOutsideCards = cards.wordsOutsideCards;
        this.replyLimit = cards.replyLimit;
        this.keyRefused = cards.keyRefused;
        this.toolSignIn = cards.toolSignIn;
        this.githubAccess = cards.githubAccess;
        this.artifact = cards.artifact;
        this.answeredNearby = cards.answeredNearby;
        this.brickIdeas = cards.brickIdeas;
        this.brickMade = cards.brickMade;
        this.brickReports = cards.brickReports;
        this.brickReportUnconfirmed = cards.brickReportUnconfirmed;
        this.brickWork = cards.brickWork;
        this.brickOffer = cards.brickOffer;
        this.appOffer = cards.appOffer;
        this.newJobOffer = cards.newJobOffer;
        this.guestChat = cards.guestChat;
        this.steps = writable(readBotSteps(event.getSender(), this.stepsContent()));
        this.answers = writable(readBotAnswers(event.getSender(), this.stepsContent()));
        this.transcriptOf = readNoteTranscript(event.getSender(), this.stepsContent());
        this.transcriptNotice = this.transcriptOf !== undefined;
        this.ask = writable(readBotAsk(event.getSender(), this.stepsContent(), this.latestContentReceivedAt()));
        this.date = event.getDate();
        this.sender = this.getSender();
        this.isMyMessage = this.room.client.getUserId() === event.getSender();
        this.content = this.initMessageContent();
        this.isQuotedMessage = isQuotedMessage;
        this.isDeleted = writable(this.getIsDeleted());
        this.deleteState = deleteStateOf(this.id);
        this.isModified = writable(this.getIsModified());
        this.reactions = new MapStore<string, MatrixChatMessageReaction>();

        const myRoomMember = room.getMember(room.client.getSafeUserId());
        const senderRoomMember = room.getMember(this.sender?.chatId || "");

        let myPowerLevel = 0;
        let senderPowerLevel = 0;

        if (myRoomMember) {
            myPowerLevel = myRoomMember.powerLevelNorm;
        }

        if (senderRoomMember) {
            senderPowerLevel = senderRoomMember.powerLevelNorm;
        }

        const hasSufficientPowerLevel =
            this.room
                .getLiveTimeline()
                .getState(Direction.Backward)
                ?.hasSufficientPowerLevelFor("redact", myPowerLevel) ?? false;

        // In a group, a moderator can delete others' messages. In a DM, whoever started it is admin in Matrix
        // (older DMs), and that must not let them delete what the other person sent.
        this.canDelete = writable(
            this.isMyMessage || (!this.isDirect && hasSufficientPowerLevel && myPowerLevel > senderPowerLevel)
        );

        event.on(MatrixEventEvent.Decrypted, this.onDecrypted);

        this.initReactions();
    }

    /** When it was sent or arrived, on this device's clock. */
    get sentHereAt(): number | undefined {
        return this.event.localTimestamp;
    }

    private getSender() {
        let messageUser;
        const senderUserId = this.event.getSender();
        if (senderUserId) {
            const matrixUser = this.room.client.getUser(senderUserId);
            messageUser = matrixUser ? chatUserFactory(matrixUser, this.room.client) : undefined;
        }
        return messageUser;
    }

    private initMessageContent(): Writable<ChatMessageContent> {
        // The file is only downloaded once the message is shown, and kept while it is.
        return writable(this.getMessageContent(), (set, update) => {
            this.isShown = true;
            this.loadMediaUrl();
            this.loadEmoticons(update);
            return () => {
                this.isShown = false;
                this.releaseMedia();
                this.releaseEmoticons();
                // Its URL may be released from now on: shown again, the message waits for a fresh one.
                update((content) =>
                    content.url === undefined && !content.mediaFailed
                        ? content
                        : { ...content, url: undefined, mediaFailed: undefined }
                );
            };
        });
    }

    /** The same function is added to and removed from the event, which lives on after this message is replaced. */
    private readonly onDecrypted = () => {
        this.updateMessageContentOnDecryptedEvent();
    };

    /**
     * Makes this message the gallery of all the files of its send (it is the first of `members`). It is shown as the same
     * gallery nearby chat uses, with the words of the first file under it; the other messages are kept inside it and not listed on
     * their own. What the gallery holds follows its files: one that is deleted leaves it (`dropFromGroup`), and one that comes late
     * joins it (`joinLateFile`).
     */
    joinGroup(members: MatrixChatMessage[]) {
        if (members.length < 2 || members[0] !== this || this.groupMembers !== undefined) return;
        const list = writable(members);
        this.groupMembers = list;
        const own = this.content;
        // What this message is as a file, before it becomes the gallery
        const ownType = this.type;
        this.firstFile = Object.create(this, {
            type: { value: ownType },
            content: { value: own },
        }) as MatrixChatMessage;
        this.type = "gallery";
        const gallery = derived(
            list,
            ($members, set) =>
                derived([own, ...$members.slice(1).map((member) => member.content)], (contents) =>
                    galleryContent(
                        $members.map((member, index) => (index === 0 ? ownType : member.type)),
                        contents
                    )
                ).subscribe(set),
            // Replaced at once: the inner store sets the real content as soon as the gallery is listened to.
            {
                body: "",
                url: undefined,
                urls: undefined,
                filename: undefined,
                fileNames: undefined,
            } as ChatMessageContent
        );
        // Edits and media loading still change the first file's own content.
        this.content = { subscribe: gallery.subscribe, set: own.set, update: own.update };
    }

    /**
     * A file of this gallery's send that arrived after the gallery was shown: it goes inside. False when it cannot (not this send, the
     * send is whole, or the gallery was deleted by someone else: then the file stands alone, where it can be seen). When this
     * session deleted the gallery, the file is deleted too: the person asked for the whole send to go, and it was not all here yet.
     */
    joinLateFile(member: MatrixChatMessage, willDelete?: (messageId: string) => void): boolean {
        const list = this.groupMembers;
        if (member.groupTag?.id !== this.groupTag?.id || member.senderId !== this.senderId) return false;
        // A first file shown alone (the others were late) is no gallery yet: it holds itself only
        if ((list ? get(list).length : 1) >= (this.groupTag?.total ?? 0)) return false;
        if (this.deletedByThisSession) {
            // Told before the deletion starts: the SDK shows it as deleted at once, and a refusal must find the file again
            willDelete?.(member.id);
            member.remove();
            member.destroy();
            return true;
        }
        if (get(this.isDeleted)) return false;
        if (!list) {
            // It becomes the gallery of its send now: the list is told, so that it is drawn as one
            this.joinGroup([this, member]);
            this.onMembersChanged?.();
            return true;
        }
        // In the order the files were sent (a file shown again after a deletion was undone goes back where it was)
        const sentAt = member.date?.getTime() ?? 0;
        const current = get(list);
        let at = current.length - 1;
        while (at > 0 && (current[at].date?.getTime() ?? 0) > sentAt) at--;
        list.update((members) => [...members.slice(0, at + 1), member, ...members.slice(at + 1)]);
        this.onMembersChanged?.();
        return true;
    }

    /** Whether this gallery was deleted from here: a file that comes late is then deleted as well. */
    private deletedByThisSession = false;

    /** Whether this message was deleted (by anyone, this session included). */
    get isGone(): boolean {
        return this.deletedByThisSession || get(this.isDeleted);
    }

    /**
     * Told when the files a gallery holds changed (one came late, or one was deleted) without the gallery message changing itself.
     * The shared files of the chat are made from the list, which does not change then: the room that holds this message sets it to say so.
     */
    onMembersChanged: (() => void) | undefined;

    /** Whether the room already told of this message (a notification): when it later turns out to belong to a send, the send is not told of twice. */
    notified = false;

    /** How many files this message stands for: one, until it is the gallery of its send. */
    get memberCount(): number {
        return this.groupMembers ? get(this.groupMembers).length : 1;
    }

    /**
     * An earlier file of this send turned up after this one was shown as its gallery: this message is a plain file again, and the
     * earlier one takes its place. Returns the files this gallery held, this one first.
     */
    stepDown(): MatrixChatMessage[] {
        const list = this.groupMembers;
        const first = this.firstFile;
        if (!list || !first) return [this];
        const members = get(list);
        this.content = first.content;
        this.type = first.type;
        this.groupMembers = undefined;
        this.firstFile = undefined;
        return members;
    }

    /** A later file of this gallery was deleted: the gallery stops showing it. Returns that file. */
    dropFromGroup(messageId: string): MatrixChatMessage | undefined {
        if (this.groupMembers === undefined || messageId === this.id) return undefined;
        const file = get(this.groupMembers).find((member) => member.id === messageId);
        this.groupMembers.update((members) => members.filter((member) => member.id !== messageId));
        if (file) this.onMembersChanged?.();
        return file;
    }

    /** The messages of the gallery this one opens, this one first: each is a file with its own type. Undefined for any other message. */
    get galleryMessages(): readonly MatrixChatMessage[] | undefined {
        if (!this.groupMembers || !this.firstFile) return undefined;
        return get(this.groupMembers).map((member, index) =>
            index === 0 ? (this.firstFile as MatrixChatMessage) : member
        );
    }

    /** The list that held this message is built again: the event no longer calls it, and its media is let go. */
    destroy() {
        this.event.off(MatrixEventEvent.Decrypted, this.onDecrypted);
        if (this.groupMembers) get(this.groupMembers).forEach((member) => member !== this && member.destroy());
        this.releaseMedia();
        this.relations?.destroy();
    }

    /**
     * The cards of a Brick's reply, with the pictures its pictures event brought (the Brick sends ONE event of its own that points at the words and
     * carries only picture references; the words are never edited for it). The first pictures event that passes the rule counts, and from then on only
     * that one does: if it is removed the tiles come back, and no other event is promoted in its place. None that passes leaves the tiles. An edited or
     * removed message draws no card at all.
     */
    /** Which pictures event was drawn for this reply: kept by the chat, so a message built again from the timeline (a reset) still knows it. */
    private get acceptedPictures(): string | undefined {
        return acceptedPicturesOf(this.room).get(this.id);
    }

    private readReplyCards(sender: string | undefined, content: Record<string, unknown>) {
        // Most messages carry no cards: nothing to read, and nothing to look up
        if (!Object.prototype.hasOwnProperty.call(content, REPLY_BLOCKS_FIELD)) return undefined;
        const state = {
            redacted: this.event.isRedacted(),
            direct: this.isDirect,
            homeserver: this.room.client.getDomain(),
        };
        const read = readReplyBlocks(sender, content, {
            ...state,
            edited: this.event.replacingEventId() !== undefined,
        });
        if (!read) return undefined;
        const events = this.picturesEvents();
        for (const update of this.acceptedPictures
            ? events.filter((event) => event.getId() === this.acceptedPictures)
            : events) {
            const withPictures = readCardPictures(
                sender,
                update.getSender(),
                content,
                update.getOriginalContent(),
                state
            );
            if (withPictures) {
                const accepted = update.getId();
                if (accepted) acceptedPicturesOf(this.room).set(this.id, accepted);
                return withPictures;
            }
        }
        return read;
    }

    private readWordsOutsideCards(content: Record<string, unknown>): string | undefined {
        if (!Object.prototype.hasOwnProperty.call(content, REPLY_BLOCKS_FIELD)) return undefined;
        const { body } = content;
        return typeof body === "string" ? wordsOutsideCards(body, content[REPLY_BLOCKS_FIELD]) : "";
    }

    /** The pictures events that point at this message, oldest first: the ones the room timeline holds and the ones told to this message. Removed ones are left out. */
    private picturesEvents(): MatrixEvent[] {
        const found = new Map(this.pictureEvents);
        const related = this.room
            .getUnfilteredTimelineSet()
            .relations.getChildEventsForEvent(this.id, RelationType.Reference, CARD_PICTURES_EVENT);
        for (const event of related?.getRelations() ?? []) {
            const id = event.getId();
            if (id) found.set(id, event);
        }
        return [...found.values()]
            .filter((event) => event.getType() === CARD_PICTURES_EVENT && !event.isRedacted())
            .filter((event) => {
                const relation = event.getRelation();
                return relation?.rel_type === RelationType.Reference && relation.event_id === this.id;
            })
            .sort((a, b) => a.getTs() - b.getTs());
    }

    /**
     * A pictures event for this message arrived. The cards take its pictures when they pass the rule (returns true); anything else changes nothing.
     * The message is never marked as edited for it: the words were not touched.
     */
    public takePicturesEvent(event: MatrixEvent): boolean {
        const id = event.getId();
        if (!id) return false;
        if (!Object.prototype.hasOwnProperty.call(this.event.getOriginalContent(), REPLY_BLOCKS_FIELD)) return false;
        this.pictureEvents.set(id, event);
        return this.refreshPictures();
    }

    /** The cards are read again (a pictures event arrived or was removed). Returns whether they changed. */
    public refreshPictures(): boolean {
        if (!Object.prototype.hasOwnProperty.call(this.event.getOriginalContent(), REPLY_BLOCKS_FIELD)) return false;
        const next = this.readReplyCards(this.event.getSender(), this.event.getOriginalContent());
        if (JSON.stringify(next) === JSON.stringify(this.replyCards)) return false;
        this.replyCards = next;
        this.onCardsChanged?.();
        return true;
    }

    /** A Brick's message in a direct chat, or the words a tap on one of its cards sent (marked with the card pick hint). */
    private drawsQuietly(): boolean {
        if (!this.isDirect) return false;
        if (botIdFromChatId(this.event.getSender()) !== undefined) return true;
        const content = this.event.getOriginalContent();
        return Object.prototype.hasOwnProperty.call(content, CARD_PICK_KEY);
    }

    /**
     * What a bot's message carries besides its text, read from the event's content. Read again once an encrypted message is
     * decrypted: before that the content is only the cipher, so none of it was there to read.
     */
    private readCards() {
        const sender = this.event.getSender();
        const content = this.event.getOriginalContent();
        const botStatus = readBotStatusNote(sender, content);
        return {
            botStatus,
            // The homeserver's clock can differ from ours: the SDK's local timestamp is the send time on our clock.
            botStatusAt: botStatus ? this.event.localTimestamp : undefined,
            roomLink: readBotRoomLink(sender, content, window.location.origin),
            replyCards: this.readReplyCards(sender, content),
            wordsOutsideCards: this.readWordsOutsideCards(content),
            replyLimit: readBotReplyLimit(sender, content, this.room.getMember(sender ?? "")?.name ?? ""),
            keyRefused: readBotKeyRefused(sender, content, this.room.getMember(sender ?? "")?.name ?? ""),
            toolSignIn: readBotToolSignIn(sender, content, this.room.getMember(sender ?? "")?.name ?? ""),
            githubAccess: readBotGitHubAccess(sender, content, this.room.getMember(sender ?? "")?.name ?? ""),
            artifact: readArtifactField(sender, content),
            answeredNearby: readAnsweredNearby(sender, content),
            brickIdeas: readBrickIdeas(sender, content),
            brickMade: readBrickMade(sender, content),
            brickReports: readBrickReports(sender, content),
            brickReportUnconfirmed: readReportUnconfirmed(sender, content),
            brickWork: readBrickWorkNote(sender, content),
            brickOffer: readBrickOffer(sender, content),
            appOffer: readAppOffer(sender, content),
            newJobOffer: readNewJobOffer(sender, content),
            guestChat: readGuestChat(sender, content),
        };
    }

    /**
     * Told when a late decryption changed what the message carries besides its text (ideas, an offer, Bricks made, a guest's chat).
     * The timeline draws those from the list of messages, which does not change when only a field of one does: the room that holds
     * this message sets it to say so to the list.
     */
    onCardsChanged: (() => void) | undefined;

    /** Told when a late decryption shows that this file is one of a send: the room puts it with the rest of its send. */
    onTagged: (() => void) | undefined;

    private updateMessageContentOnDecryptedEvent() {
        // Until it is decrypted, the event's type is m.room.encrypted: an image or file only shows as one now.
        if (this.groupMembers === undefined) this.type = this.mapMatrixMessageTypeToChatMessage();
        const cards = this.readCards();
        // The mark of a tap's words is in the content, which an encrypted message shows only once decrypted
        this.brickDirect = this.drawsQuietly();
        const changed = JSON.stringify(cards) !== JSON.stringify(this.currentCards());
        Object.assign(this, cards);
        this.content.set(this.getMessageContent());
        this.loadMediaUrl();
        // Which emojis the message carries is only known now
        if (this.isShown) this.loadEmoticons((change) => this.content.update(change));
        if (changed) this.onCardsChanged?.();
        if (this.groupTag === undefined && this.groupMembers === undefined) {
            this.groupTag = readMediaGroup(this.event.getOriginalContent());
            if (this.groupTag !== undefined) this.onTagged?.();
        }
    }

    private currentCards() {
        return {
            botStatus: this.botStatus,
            botStatusAt: this.botStatusAt,
            roomLink: this.roomLink,
            replyCards: this.replyCards,
            wordsOutsideCards: this.wordsOutsideCards,
            replyLimit: this.replyLimit,
            keyRefused: this.keyRefused,
            toolSignIn: this.toolSignIn,
            githubAccess: this.githubAccess,
            artifact: this.artifact,
            answeredNearby: this.answeredNearby,
            brickIdeas: this.brickIdeas,
            brickMade: this.brickMade,
            brickReports: this.brickReports,
            brickReportUnconfirmed: this.brickReportUnconfirmed,
            brickWork: this.brickWork,
            brickOffer: this.brickOffer,
            appOffer: this.appOffer,
            newJobOffer: this.newJobOffer,
            guestChat: this.guestChat,
        };
    }

    /** Files need the access token to download (authenticated media): the URL arrives once fetched. */
    private loadMediaUrl(requested = false) {
        this.releaseMedia();
        if (!this.isShown || this.type === "text" || this.event.isDecryptionFailure()) return;
        const content = this.event.getOriginalContent();
        // In an encrypted chat, files sent by other apps (Element) are encrypted too: they come as `file`, not `url`.
        const info: unknown = content.info;
        let mimetype =
            typeof info === "object" && info !== null ? (info as Record<string, unknown>).mimetype : undefined;
        const filename = content.filename ?? content.body;
        if (info && typeof info === "object" && this.type !== "audio" && !/\.html?$/i.test(String(filename))) {
            const hint = info as Record<string, unknown>;
            const source =
                hint.thumbnail_file ?? (content.file || this.event.isEncrypted?.() ? undefined : hint.thumbnail_url);
            if (source) {
                const controller = new AbortController();
                this.previewLoad = controller;
                matrixPreview(this.room.client, source, controller.signal)
                    .then((thumbnail) => {
                        if (thumbnail && !controller.signal.aborted)
                            this.content.update((value) => ({ ...value, thumbnail }));
                    })
                    .catch(() => undefined);
            }
        }
        if (
            !requested &&
            !/\.html?$/i.test(String(filename)) &&
            info &&
            typeof info === "object" &&
            "size" in info &&
            typeof info.size === "number" &&
            info.size > byteLimit()
        ) {
            const loadFile = () => {
                if (!this.isShown || this.mediaHold) return;
                this.content.update((value) => ({ ...value, loadFile: undefined, requestedFile: true }));
                this.loadMediaUrl(true);
            };
            this.content.update((value) => ({ ...value, loadFile, requestedFile: false }));
            return;
        }
        if (mimetype === undefined && typeof filename === "string" && /\.svg$/i.test(filename)) {
            mimetype = "image/svg+xml";
        }
        const hold = holdMatrixMedia(
            this.room.client,
            content.url ?? content.file,
            typeof mimetype === "string" ? mimetype : undefined
        );
        this.mediaHold = hold;
        const failed = () => this.content.update((content) => ({ ...content, mediaFailed: true }));
        hold.url
            .then((url) => {
                if (this.mediaHold !== hold) return;
                if (url === undefined) failed();
                else this.content.update((content) => ({ ...content, url, mediaFailed: undefined }));
            })
            .catch((error) => {
                console.error(error);
                if (this.mediaHold === hold) failed();
            });
    }

    private emoticonHolds: MatrixMediaHold[] = [];
    /** The custom emojis of the words shown now. */
    private emoticons: Record<string, MessageEmoticon> | undefined;

    /** The forward shown now, whose words and note may carry pictures of their own. */
    private shownForward: ChatMessageContent["forwarded"];

    /** Fetches the pictures of the custom emojis the message carries, while it is shown. */
    private loadEmoticons(update: (change: (content: ChatMessageContent) => ChatMessageContent) => void) {
        this.releaseEmoticons();
        this.loadForwardEmojis("wordsEmojis", update);
        this.loadForwardEmojis("noteEmojis", update);
        for (const [name, emoticon] of Object.entries(this.emoticons ?? {})) {
            const hold = holdMatrixMedia(this.room.client, emoticon.mxc, "image/webp");
            this.emoticonHolds.push(hold);
            hold.url
                .then((url) => {
                    if (!url || !this.emoticonHolds.includes(hold)) return;
                    update((content) => {
                        const known = content.emoticons?.[name];
                        return known
                            ? { ...content, emoticons: { ...content.emoticons, [name]: { ...known, url } } }
                            : content;
                    });
                })
                .catch((error) => console.warn(error));
        }
    }

    private loadForwardEmojis(
        part: "wordsEmojis" | "noteEmojis",
        update: (change: (content: ChatMessageContent) => ChatMessageContent) => void
    ) {
        for (const [name, origin] of Object.entries(this.shownForward?.[part] ?? {})) {
            if (!origin.mxc) continue;
            const hold = holdMatrixMedia(this.room.client, origin.mxc, "image/webp");
            this.emoticonHolds.push(hold);
            hold.url
                .then((url) => {
                    if (!url || !this.emoticonHolds.includes(hold)) return;
                    update((content) => {
                        const known = content.forwarded?.[part]?.[name];
                        return content.forwarded && known
                            ? {
                                  ...content,
                                  forwarded: {
                                      ...content.forwarded,
                                      [part]: { ...content.forwarded[part], [name]: { ...known, url } },
                                  },
                              }
                            : content;
                    });
                })
                .catch((error) => console.warn(error));
        }
    }

    private releaseEmoticons() {
        const holds = this.emoticonHolds;
        this.emoticonHolds = [];
        holds.forEach((hold) => hold.release());
    }

    /** From the newest words: an edit's own emojis, never the ones of the words it replaced. */
    private readOwnEmoticons() {
        if (this.event.isDecryptionFailure() || this.event.isRedacted()) return undefined;
        return readEmoticons(this.newestEdit().content ?? this.event.getOriginalContent());
    }

    private releaseMedia() {
        this.previewLoad?.abort();
        this.previewLoad = undefined;
        this.mediaHold?.release();
        this.mediaHold = undefined;
    }

    private getMessageContent(): ChatMessageContent {
        const read = this.readMessageContent();
        const info: unknown = this.event.getOriginalContent().info;
        if (this.type !== "text" && info && typeof info === "object" && "size" in info && typeof info.size === "number")
            read.fileSize = info.size;
        this.emoticons = this.readOwnEmoticons();
        this.shownForward = undefined;
        const content = this.emoticons ? { ...read, emoticons: this.emoticons } : read;
        // Edited since: the edit's words are what it says now, and nothing of the forward is drawn over them
        if (this.event.getUnsigned()["m.relations"]?.["m.replace"] || this.event.isDecryptionFailure()) return content;
        const original = this.event.getOriginalContent();
        const forwarded = readForwarded(original);
        if (!forwarded) return content;
        // The plain words an app that does not know the field shows must be the same words the field says: another app can write a field that says
        // something else, and then two people (one here, one in another app) would read different words from one event. Then only the plain words are shown.
        if (this.type === "text") {
            // Our own forwards carry no HTML form: another app's HTML form would show Element's readers other words than the field says here
            if (
                original.formatted_body !== undefined ||
                original.body !== forwardFallbackBody(forwarded.note, forwarded.words, "")
            ) {
                return content;
            }
        } else if (typeof original.filename === "string" && original.body !== forwarded.note) {
            // A file with a caption: the caption is the note, as it was written. (A file without one, a later file of several or a voice message, shows the note only from the field: its words are not in the Matrix event by design.)
            return content;
        }
        // The forwarded words and the sender's note are drawn from `forwarded`: the body holds none (a file keeps its name,
        // so no caption shows under it as well)
        this.shownForward = forwarded;
        return { ...content, body: this.type === "text" ? "" : content.filename ?? "", forwarded };
    }

    /**
     * Whether Forward is offered: on what a person can read or play, not on a bot's steps line, a card that waits for an answer
     * or a button, a status note or a notice, which are controls. Not on a message that has not been decrypted, or was deleted.
     */
    get forwardable(): boolean {
        if (this.event.isDecryptionFailure() || this.event.isRedacted()) return false;
        if (this.event.getOriginalContent().msgtype === "m.notice") return false;
        return !(
            this.botStatus ||
            this.replyLimit ||
            this.toolSignIn ||
            this.brickOffer ||
            this.appOffer ||
            this.newJobOffer ||
            this.guestChat.length > 0 ||
            this.transcriptNotice ||
            get(this.steps) ||
            get(this.answers) ||
            get(this.ask)
        );
    }

    private readMessageContent(): ChatMessageContent {
        const unsigned = this.event.getUnsigned();
        const relation = unsigned["m.relations"];
        if (this.event.isDecryptionFailure()) {
            return {
                body: "🔐 Failed to decrypt",
                url: undefined,
                urls: undefined,
                filename: undefined,
                fileNames: undefined,
            };
        }
        if (relation) {
            if (relation["m.replace"]) {
                const edited = relation["m.replace"].content?.["m.new_content"]?.body;
                return {
                    body: edited,
                    // An edited reply: the quote is not part of its new words (the spec leaves it out of `m.new_content`, but not every client does)
                    plainBody: this.event.replyEventId ? this.withoutQuote(edited) : undefined,
                    url: undefined,
                    urls: undefined,
                    // A file whose words were edited is still the file it was: its name is the original's
                    filename: this.type === "text" ? undefined : this.getMediaFileName(this.event.getOriginalContent()),
                    fileNames: undefined,
                };
            }
        }

        const content = this.event.getOriginalContent();
        const quotedMessage = this.getQuotedMessage();

        if (quotedMessage !== undefined && content.formatted_body) {
            this.quotedMessage = quotedMessage;
            return {
                // A picture's text is plain: the reply fallback comes off its body, and its HTML form is not shown.
                body:
                    this.type === "text"
                        ? emoticonsAsNames(content.formatted_body.replace(/^(<mx-reply>).*(<\/mx-reply>)/, ""))
                        : this.withoutQuote(content.body) ?? "",
                // What Forward sends on: the words without the quoted lines and without HTML
                plainBody: this.type === "text" ? this.withoutQuote(content.body) : undefined,
                url: undefined,
                urls: undefined,
                // A picture sent as a reply still tells its body from its name.
                filename: this.type === "text" ? undefined : this.getMediaFileName(content),
                fileNames: undefined,
                ...this.voiceDetails(content),
            };
        }

        if (this.type !== "text") {
            return {
                // A reply picture whose app sends no HTML form still has the quoted lines in its plain text.
                body: this.withoutQuote(content.body) ?? "",
                // Set by loadMediaUrl once the file is fetched.
                url: undefined,
                urls: undefined,
                // The body of a Matrix file is its name: the blob: URL it loads from has none.
                filename: this.getMediaFileName(content),
                fileNames: undefined,
                ...this.voiceDetails(content),
            };
        }

        return {
            // The fixed answer is the same sentence for everyone: shown in this person's language, like the ideas under
            // it. The words it was sent with stand in while no language is loaded.
            body: (this.brickIdeas && get(LL).chat.brick.ideasLine()) || content.body,
            // A reply whose quoted message is not loaded, or that has no HTML form, still has the earlier sender's quoted lines in its plain text: Forward sends on only the reply's own words
            plainBody: this.event.replyEventId ? this.withoutQuote(content.body) : undefined,
            url: undefined,
            urls: undefined,
            filename: undefined,
            fileNames: undefined,
        };
    }

    /** Whether the message is a voice message, and the length and shape its sender wrote with it (MSC1767). */
    private voiceDetails(content: IContent): Pick<ChatMessageContent, "isVoice" | "voiceDuration" | "voiceWaveform"> {
        const isVoice = this.isVoiceMessage(content);
        if (!isVoice) return { isVoice };
        const audio: unknown = content["org.matrix.msc1767.audio"];
        const details = typeof audio === "object" && audio !== null ? (audio as Record<string, unknown>) : {};
        const info: unknown = content.info;
        const infoDuration = typeof info === "object" && info !== null ? (info as Record<string, unknown>).duration : 0;
        return {
            isVoice,
            voiceDuration: secondsFromMatrixDuration(details.duration) ?? secondsFromMatrixDuration(infoDuration),
            voiceWaveform: fromMatrixWaveform(details.waveform),
        };
    }

    /** A recorded voice message, flagged by Element (MSC3245) as `org.matrix.msc3245.voice`, or `m.voice` once stable. */
    private isVoiceMessage(content: IContent): boolean {
        return (
            this.type === "audio" &&
            (content["org.matrix.msc3245.voice"] !== undefined || content["m.voice"] !== undefined)
        );
    }

    /**
     * The name of the file a media message carries. Without a `filename` field, the body is the name and there is no
     * caption (Matrix, MSC2530): so what we show under a picture is only a body that differs from this name.
     */
    private getMediaFileName(content: IContent): string | undefined {
        if (typeof content.filename === "string") return content.filename;
        // The body is shown without the quoted lines of a reply, so the name is read from it the same way.
        return this.withoutQuote(content.body);
    }

    public initReactions() {
        this.reactions.clear();
        const reactionByKey = this.room
            .getUnfilteredTimelineSet()
            .relations.getChildEventsForEvent(this.id, RelationType.Annotation, EventType.Reaction);
        if (!reactionByKey) return;
        if (!this.relations) {
            this.relations = new MatrixChatRelation(this, reactionByKey);
        }
        const sortedReactionByKey = reactionByKey.getSortedAnnotationsByKey() ?? [];
        sortedReactionByKey.forEach(([reactionKey, events]) => {
            events.forEach((event) => {
                // Everyone who reacted with this emoji, not only the last one: else my own reaction can look missing.
                const reaction = this.reactions.get(reactionKey);
                if (reaction) {
                    reaction.addUser(event.getSender(), event.getId(), reactionEmojiOf(event));
                    return;
                }
                this.reactions.set(
                    reactionKey,
                    new MatrixChatMessageReaction(this.room, event, () => this.toggleReaction(reactionKey, true))
                );
            });
        });
    }

    /** From its first reaction on, the message follows Matrix's own count of them, removals included. */
    public followReactions() {
        if (this.relations === undefined) this.initReactions();
    }

    /**
     * A reply's words without the quote some apps put in front of them. When the quoted message is loaded its own lines
     * are cut off exactly; when it is not, only a quote that starts with a user id is recognised.
     */
    private withoutQuote(body: unknown): string | undefined {
        const replyEventId = this.event.replyEventId;
        const target = replyEventId ? this.room.findEventById(replyEventId) : undefined;
        // Other apps quote the words as they read now (edited), a reply sent before the edit quotes the first ones
        return withoutReplyFallback(body, [target?.getContent()?.body, target?.getOriginalContent()?.body]);
    }

    private getQuotedMessage() {
        const replyEventId = this.event.replyEventId;
        if (replyEventId) {
            const replyToEvent = this.room.findEventById(replyEventId);
            if (replyToEvent) {
                return new MatrixChatMessage(replyToEvent, this.room, true, this.isDirect);
            }
        }
        return;
    }

    private getIsDeleted() {
        return this.event.isRedacted();
    }

    private getIsModified() {
        return this.event.replacingEventId() !== undefined;
    }

    public getFormattedBody(): string {
        const content = this.event.getOriginalContent();
        return content.formatted_body;
    }

    get sharedFile(): SharedFileInfo | undefined {
        if (this.type === "text" || this.event.isDecryptionFailure() || this.event.isRedacted()) return undefined;
        const content = this.event.getOriginalContent();
        const info: unknown = content.info;
        const size = typeof info === "object" && info !== null ? (info as Record<string, unknown>).size : undefined;
        return {
            name: this.getMediaFileName(content) ?? "",
            size: typeof size === "number" && Number.isFinite(size) ? size : undefined,
            // A voice message is flagged on its audio event (MSC3245), as for its chat list line.
            voice: this.isVoiceMessage(content),
        };
    }

    public mxcUrlToHttp(url: string) {
        return this.room.client.mxcUrlToHttp(url);
    }
    private mapMatrixMessageTypeToChatMessage() {
        const content = this.event.getOriginalContent();
        const matrixMessageType = content.msgtype;
        // Retyped documents cannot render as media. Show the existing named download card instead of a broken preview.
        if (
            ["m.image", "m.audio", "m.video"].includes(matrixMessageType ?? "") &&
            !canRenderAttachmentInline(content.info?.mimetype, content.filename ?? content.body)
        ) {
            return "file";
        }
        switch (matrixMessageType) {
            case "m.text":
                return "text";
            case "m.image":
                return "image";
            case "m.file":
                return "file";
            case "m.audio":
                return "audio";
            case "m.video":
                return "video";
        }
        return "text";
    }

    remove() {
        // One delete at a time: a second tap while it is on its way would send every deletion again
        if (currentDeleteState(this.id)?.kind === "deleting") return;
        // A gallery is deleted whole: every file of the send goes, not only the first. The first file is sent last: the chat server's
        // queue gives up on all that wait behind a deletion it gave up on, so when some do not go, the first file is among them, and the
        // files that stayed come back inside the gallery, under one line (not each alone beside a deleted tile).
        const ids = this.groupMembers
            ? [...get(this.groupMembers).filter((member) => member !== this), this].map((member) => member.id)
            : [this.id];
        if (this.groupMembers) this.deletedByThisSession = true;
        this.deleteAll(ids).catch((error) => console.error(error));
    }

    /**
     * Sends the deletion of each message and says how it goes: "Deleting…" (a gallery counts the files that went) until the chat
     * server has answered for all of them. A deletion the server refused, or that never reached it, is taken back at once (see
     * `cancelUnsentRedaction`) and the message comes back with "Couldn't delete" and Try again.
     */
    private async deleteAll(ids: string[]): Promise<void> {
        const total = ids.length;
        const failedIds = new Set<string>();
        let done = 0;
        // A new try starts clean: a line left by an earlier try is not shown beside the new one
        for (const id of ids) setDeleteState(id, undefined);
        setDeleteState(this.id, { kind: "deleting", done, total });
        // Every deletion is sent now, in the order of the files (the chat server takes them one after another)
        await Promise.all(
            ids.map(async (id) => {
                try {
                    await this.room.client.redactEvent(this.room.roomId, id);
                    done++;
                    setDeleteState(this.id, { kind: "deleting", done, total });
                } catch (error) {
                    console.error(error);
                    failedIds.add(id);
                    try {
                        this.cancelUnsentRedaction(id);
                    } catch (cancelError) {
                        console.error(cancelError);
                    }
                }
            })
        );
        if (failedIds.size === 0) {
            setDeleteState(this.id, undefined);
            return;
        }
        this.giveUpDeleting(failedIds, total);
    }

    /**
     * The deletion of some files did not go through (each was taken back from the SDK's queue as it failed, see `cancelUnsentRedaction`).
     * The failed line is on the gallery when its first file is one of them (the others come back inside it); otherwise the first file
     * is gone, and each file that is back stands alone with its own line.
     */
    private giveUpDeleting(failedIds: ReadonlySet<string>, total: number) {
        if (failedIds.has(this.id)) {
            setDeleteState(this.id, { kind: "failed", failed: failedIds.size, total });
        } else {
            setDeleteState(this.id, undefined);
            for (const id of failedIds) setDeleteState(id, { kind: "failed", failed: 1, total: 1 });
        }
    }

    /**
     * A refused deletion stays queued as "not sent" and the message stays shown as deleted. Cancelling it makes the SDK show the message
     * again (the room is told by `RedactionCancelled`), as the files whose deletion went through stay deleted. It is done at once, for each
     * file as it fails: a deletion left in the queue would also hold back everything the person sends after it.
     */
    private cancelUnsentRedaction(messageId: string) {
        // A copy: cancelling takes the event out of the list being read
        for (const event of [...this.room.getPendingEvents()]) {
            if (event.status === EventStatus.NOT_SENT && event.isRedaction() && event.getAssociatedId() === messageId) {
                this.room.client.cancelPendingEvent(event);
            }
        }
    }

    async edit(newContent: string): Promise<void> {
        try {
            const emojis = universeEmojisIn(newContent);
            const extra = emojis.length > 0 ? await emoticonContent(this.room.client, newContent, emojis) : undefined;
            await this.room.client.sendEvent(this.room.roomId, EventType.RoomMessage, {
                msgtype: MsgType.Text,
                "m.relates_to": { rel_type: RelationType.Replace, event_id: this.id },
                "m.new_content": { msgtype: MsgType.Text, body: newContent, ...extra },
                body: newContent,
            });
        } catch (error) {
            console.error(error);
            throw error;
        }
    }

    /**
     * The newest edit of this notice, by the time the server gave it: the one bundled with the event, or the one the SDK
     * applied. The SDK merges a stale bundle into a cached event (its IndexedDB store), so a "working" copy bundled long ago
     * can sit beside the "done" edit that came later; the bundle must not win just for being first (game #2131).
     */
    private newestEdit(): { content: Record<string, unknown> | undefined; ts: number | undefined } {
        const bundle: unknown = this.event.getUnsigned()["m.relations"]?.["m.replace"];
        const bundleRecord = bundle && typeof bundle === "object" ? (bundle as Record<string, unknown>) : undefined;
        const bundledNew = (bundleRecord?.content as Record<string, unknown> | undefined)?.["m.new_content"];
        const bundled = {
            content: bundledNew && typeof bundledNew === "object" ? (bundledNew as Record<string, unknown>) : undefined,
            ts: typeof bundleRecord?.origin_server_ts === "number" ? bundleRecord.origin_server_ts : undefined,
        };
        const replacing = this.event.replacingEventId() ? this.event.replacingEvent() : undefined;
        const replacedNew: unknown = replacing?.getOriginalContent()["m.new_content"];
        const replaced = {
            content:
                replacedNew && typeof replacedNew === "object" ? (replacedNew as Record<string, unknown>) : undefined,
            ts: replacing?.getTs(),
        };
        // An edit with nothing readable (redacted, or cleared) never wins on being newer: only readable ones are compared
        const readable = [bundled, replaced].filter((edit) => edit.content);
        if (readable.length === 0) return { content: undefined, ts: undefined };
        if (readable.length === 1) return readable[0];
        // Both are readable: the later one by the server's clock wins, and a bundle with no time is not known to be later
        return bundled.ts !== undefined && (replaced.ts === undefined || bundled.ts >= replaced.ts)
            ? bundled
            : replaced;
    }

    /** A notice as last edited, so a steps line read from history shows where the bot server left it. */
    private stepsContent(): Record<string, unknown> | undefined {
        const original = this.event.getOriginalContent();
        // Only a notice can carry a steps line, so other messages skip the look at their edits
        if (original.msgtype !== "m.notice") return undefined;
        return this.newestEdit().content ?? original;
    }

    /**
     * When, on this device's clock, the notice's latest content arrived: an edit that gave a card more time carries its
     * own times, so they count from when the edit was written, not from the first notice.
     */
    private latestContentReceivedAt(): number {
        const sent = this.event.localTimestamp;
        // Only a notice can be a card, so other messages skip the look at their edits
        if (this.event.getOriginalContent().msgtype !== "m.notice") return sent;
        const editedAt = this.newestEdit().ts;
        if (typeof editedAt !== "number") return sent;
        // The gap between the two clocks is the same for both events: this event's time here against its time there
        return editedAt + (sent - this.event.getTs());
    }

    /** What a bot heard in this voice note (from the notice that points at it), shown inside its bubble. */
    public setTranscript(transcript: NoteTranscript | undefined) {
        if (this.type !== "audio") return;
        this.content.update((content) => ({ ...content, transcript }));
    }

    /** An update of a bot's steps line: only its own sender can change it. */
    public modifySteps(sender: string | undefined, newContent: Record<string, unknown> | undefined) {
        if (!sender || sender !== this.event.getSender()) return;
        const steps = readBotSteps(sender, newContent);
        if (steps) this.steps.set(steps);
    }

    /** An update of the card of a change to how much a Brick says: only its own sender can change it. */
    public modifyAnswers(sender: string | undefined, newContent: Record<string, unknown> | undefined) {
        if (!sender || sender !== this.event.getSender()) return;
        const answers = readBotAnswers(sender, newContent);
        if (answers) this.answers.set(answers);
    }

    /** "Undo" on that card: the event names the card and nothing else; the bot server reads what to put back from it. */
    async undoAnswers(): Promise<void> {
        await this.room.client.sendEvent(
            this.room.roomId,
            ANSWERS_UNDO_EVENT as never,
            answersUndoContent(this.id) as never
        );
    }

    /**
     * An update of a bot's card (#1657): only its own sender can change it. `receivedAt` is when the edit reached this
     * device, so an edit caught up on after a sleep does not give a card time it no longer has.
     */
    public modifyAsk(sender: string | undefined, newContent: Record<string, unknown> | undefined, receivedAt: number) {
        if (!sender || sender !== this.event.getSender()) return;
        const ask = readBotAsk(sender, newContent, receivedAt);
        if (ask) this.ask.set(ask);
    }

    /** `edit` is the content of a live edit, which may carry custom emojis of its own. */
    public modifyContent(newContent: string, edit?: Record<string, unknown>) {
        this.emoticons = edit ? readEmoticons(edit) : undefined;
        this.shownForward = undefined;
        this.content.set({
            body: newContent,
            // A live edit of a reply: Forward sends on its own words, as it does after a reload
            plainBody: this.event.replyEventId ? this.withoutQuote(newContent) : undefined,
            url: undefined,
            urls: undefined,
            filename: undefined,
            fileNames: undefined,
            ...(this.emoticons ? { emoticons: this.emoticons } : {}),
        });
        if (this.isShown) this.loadEmoticons((change) => this.content.update(change));
        this.isModified.set(true);
    }

    /**
     * The words of a file message are edited: its file stays as it is (an edit of a gallery's file must not make it, and with it every
     * other file of the gallery, load again).
     */
    public modifyWords(newContent: string, edit?: Record<string, unknown>) {
        this.emoticons = edit ? readEmoticons(edit) : undefined;
        // A forwarded label is not kept: the edited event has none, as when the chat is opened again
        this.shownForward = undefined;
        this.content.update((content) => ({
            ...content,
            body: newContent,
            forwarded: undefined,
            emoticons: this.emoticons,
        }));
        if (this.isShown) this.loadEmoticons((change) => this.content.update(change));
        this.isModified.set(true);
    }

    /** A deletion the server refused is undone (the SDK shows the message again): it is deleted only if its event still says so. */
    public markAsRestored() {
        const redacted = this.event.isRedacted();
        this.isDeleted.set(redacted);
        if (!redacted) this.deletedByThisSession = false;
    }

    public markAsRemoved() {
        this.isDeleted.set(true);
        // The deletion went through after all (the chat server took it though the app said it could not, or someone else deleted this too):
        // there is nothing left to try again. A deletion on its way keeps its "Deleting…".
        if (currentDeleteState(this.id)?.kind === "failed") setDeleteState(this.id, undefined);
        // A removed card is no longer asking anything, so it leaves the waiting list at once
        this.ask.set(undefined);
    }

    addReaction(reaction: string): Promise<void> {
        return this.toggleReaction(reaction);
    }

    /**
     * Turns my reaction with this emoji on or off. Clicks made while one is still on its way only change what the
     * last click asked for, so quick clicks end where the last one says and nothing is sent twice: the server refuses
     * a second identical reaction, and a refused event holds back everything sent after it in the room.
     */
    toggleReaction(key: string, fromChip = false): Promise<void> {
        const current = this.myReactions.get(key);
        if (current?.sync) {
            current.fromChip = fromChip;
            current.want = !current.want;
            current.clicks++;
            return current.sync;
        }
        const eventId = this.myReactionEventId(key, current?.eventId);
        const mine: MyReaction = {
            want: eventId === undefined,
            eventId,
            clicks: 0,
            sync: undefined,
            fromChip,
        };
        this.myReactions.set(key, mine);
        mine.sync = this.syncMyReaction(key, mine).finally(() => (mine.sync = undefined));
        return mine.sync;
    }

    private myReactionEventId(key: string, lastSentId: string | undefined): string | undefined {
        const known = this.reactions.get(key)?.users.get(this.room.myUserId)?.eventId;
        // A "~" id is a local echo, never confirmed by the server.
        if (known !== undefined && !known.startsWith("~") && !this.isRemoved(known)) return known;
        // Sent from here and maybe not back from sync yet.
        return lastSentId !== undefined && !this.isRemoved(lastSentId) ? lastSentId : undefined;
    }

    private isRemoved(eventId: string): boolean {
        const event = this.room.findEventById(eventId);
        return event !== undefined && (event.isRedacted() || event.localRedactionEvent() !== null);
    }

    private async syncMyReaction(key: string, mine: MyReaction): Promise<void> {
        try {
            // The first click is sent at once. Clicks after it only change mine.want until they stop, then one send
            // or removal brings the server to the last one: the chat server slows down anyone sending many events.
            // One request at a time on purpose, and only this loop writes mine.eventId.
            for (;;) {
                if (mine.want !== (mine.eventId !== undefined)) {
                    if (mine.eventId === undefined) {
                        const chip = mine.fromChip ? this.reactions.get(key) : undefined;
                        const meant = chip
                            ? sharedEmoji(Array.from(get(chip.users).values(), (user) => user.emoji))
                            : undefined;
                        const extra = reactionEmojiContent(this.room.client, key, meant);
                        // eslint-disable-next-line no-await-in-loop
                        const emoji = extra instanceof Promise ? await extra : extra;
                        // eslint-disable-next-line no-await-in-loop
                        const { event_id } = await this.room.client.sendEvent(this.room.roomId, EventType.Reaction, {
                            "m.relates_to": { key, rel_type: RelationType.Annotation, event_id: this.id },
                            ...emoji,
                        });
                        // eslint-disable-next-line require-atomic-updates
                        mine.eventId = event_id;
                    } else {
                        // eslint-disable-next-line no-await-in-loop
                        await this.room.client.redactEvent(this.room.roomId, mine.eventId);
                        // eslint-disable-next-line require-atomic-updates
                        mine.eventId = undefined;
                    }
                }
                // Wait for the clicks to stop.
                let clicks: number;
                do {
                    clicks = mine.clicks;
                    // eslint-disable-next-line no-await-in-loop
                    await new Promise<void>((resolve) => {
                        setTimeout(resolve, REACTION_BURST_MS);
                    });
                } while (mine.clicks !== clicks);
                if (mine.want === (mine.eventId !== undefined)) return;
            }
        } catch (error) {
            console.error(error);
            mine.want = mine.eventId !== undefined;
            this.dropUnsentReactions();
        }
    }

    /** A refused reaction stays queued as "not sent", and the room then holds back every later message too. */
    private dropUnsentReactions() {
        for (const event of this.room.getPendingEvents()) {
            if (event.status !== EventStatus.NOT_SENT) continue;
            const target = event.isRedaction() ? event.getAssociatedId() : undefined;
            const isReaction =
                event.getType() === EventType.Reaction ||
                (target !== undefined &&
                    (this.room.findEventById(target) ?? this.room.getPendingEvent(target))?.getType() ===
                        EventType.Reaction);
            if (isReaction) this.room.client.cancelPendingEvent(event);
        }
    }
}
