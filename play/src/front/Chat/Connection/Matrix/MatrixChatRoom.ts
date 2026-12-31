import {
    REVIEW_NOTES_FIELD,
    REVIEW_STOP_EVENT,
    reviewLine,
    reviewStopContent,
} from "@workadventure/shared-utils/src/ReviewCard";
import type {
    IContent,
    IPushRule,
    IRoomTimelineData,
    MatrixEvent,
    Room,
    RoomMember,
    RoomState,
    StateEvents,
} from "matrix-js-sdk";
import {
    ConditionKind,
    Direction,
    EventStatus,
    EventType,
    MsgType,
    NotificationCountType,
    PushRuleActionName,
    PushRuleKind,
    ReceiptType,
    RoomEvent,
    RoomStateEvent,
    TimelineWindow,
    EventTimeline,
    MatrixEventEvent,
} from "matrix-js-sdk";
import { KnownMembership } from "matrix-js-sdk/lib/@types/membership";
import type { Readable, Writable } from "svelte/store";
import { derived, get, readable, writable } from "svelte/store";
import type { EncryptedFile, MediaEventContent, MediaEventInfo } from "matrix-js-sdk/lib/@types/media";
import { SearchableArrayStore } from "@workadventure/store-utils";
import { CARD_PICTURES_EVENT } from "@workadventure/shared-utils/src/ReplyCards";
import type { RoomMessageEventContent } from "matrix-js-sdk/lib/@types/events";
import type {
    ChatRoom,
    ChatRoomMember,
    ChatRoomMembership,
    ChatRoomMembershipManagement,
    ChatRoomModeration,
    ChatRoomNotificationControl,
    ChatRoomPins,
    memberTypingInformation,
} from "../ChatConnection";
import { ChatPermissionLevel, InvitationNoLongerAvailableError } from "../ChatConnection";
import type { ReviewedFile } from "../../Bots/openReviewPlace";
import { isAChatRoomIsVisible, navChat, selectedChatMessageToReply, botsChatIds } from "../../Stores/ChatStore";
import { freshenFileLimits, mediaCeiling, sendLimit } from "../../../FileViewer/FileLimits";
import { botIdFromChatId } from "../../Bots/BotChatStatus";
import { UploadFailure } from "../../Components/Room/UploadFailure";
import { readBotSteps } from "../../Bots/BotSteps";
import { readBotReview } from "../../Bots/BotReview";
import { brickAnswersChanged, readBotAnswers } from "../../Bots/BotAnswers";
import { readNoteTranscript, type NoteTranscriptNotice } from "../../Bots/BotTranscript";
import { BOT_ASK_ANSWER_EVENT, botAskAnswerContent, type BotAsk, type BotAskTap } from "../../Bots/BotAsk";
import {
    APP_CONNECTED_EVENT,
    BRICK_MAKE_KEY,
    COMPUTER_NEW_JOB_KEY,
    STARTER_KEY,
    type BrickOffer,
} from "../../Bricks/Brick";
import { selectedRoomStore } from "../../Stores/SelectRoomStore";
import { gameManager } from "../../../Phaser/Game/GameManager";
import { localUserStore } from "../../../Connection/LocalUserStore";
import { MessageNotification } from "../../../Notification/MessageNotification";
import { chatSoundPlayed } from "../../../Notification/ChatSound";
import { notificationManager } from "../../../Notification/NotificationManager";
import type { PictureStore } from "../../../Stores/PictureStore";
import LL from "../../../../i18n/i18n-svelte";
import { previewLine } from "../../Components/Room/MessageActions/messageActions";
import { toMatrixWaveform, VOICE_NOTE_NAME, type VoiceNoteDetails } from "../../VoiceNote/VoiceNote";
import { CARD_PICK_KEY, type CardPick } from "../../Bots/ReplyCards/replyCardsContext";
import {
    FORWARDED_KEY,
    cleanNote,
    forwardTextContent,
    forwardedField,
    wordsTooLong,
    type ForwardMaterial,
    PartialForwardError,
} from "../../Forward/forwardWire";
import { fileFromAddress } from "../../../Artifacts/fileFromAddress";
import { readBrickVisit } from "../../Bricks/BrickVisitField";
import { meetContent, type MeetTap } from "../../Bricks/Meet";
import { DOWNLOAD_MIME_TYPE } from "../../../Utils/InlineMimeType";
import { NotSentOutbox } from "./NotSentOutbox";
import { NotSentRows } from "./NotSentRows";
import { MatrixChatMessage } from "./MatrixChatMessage";
import { readMediaGroup, SEND_GROUP_KEY, SEND_TOTAL_KEY } from "./MatrixMediaGroup";
import { MediaGroupAssembler } from "./MatrixMediaGroupAssembler";
import { MatrixChatMessageReaction } from "./MatrixChatMessageReaction";
import { matrixSecurity } from "./MatrixSecurity";
import { MatrixChatRoomMember } from "./MatrixChatRoomMember";
import { isInvitationGoneError } from "./isInvitationGoneError";
import { sealAttachment, senderPreview } from "./MatrixPreview";
import { changingMatrixAvatarStore, holdMatrixMedia, resolveMatrixMediaUrl, type MatrixMediaHold } from "./MatrixMedia";
import { lastMessageTimestamp } from "./lastMessageTimestamp";
import { currentDeleteState, setDeleteState } from "./MatrixDeleteState";
import { saveDirectRooms } from "./directRooms";
import { rememberRoomToForget, retryForgettingRememberedRooms } from "./roomsToForget";

/** How long leaving waits for pending invitations to be withdrawn before it leaves anyway. */
const INVITE_WITHDRAWAL_DEADLINE_MS = 3000;

/** Events asked from the server per request while loading earlier messages. */
const PREVIOUS_EVENTS_PAGE_SIZE = 30;
/** One load of earlier messages keeps asking until it has this many messages (reactions and deletions don't count). */
const PREVIOUS_MESSAGES_PER_LOAD = 20;

/**
 * An event that reaches this device later than this after it was sent is catch-up (the page was reloaded, or the tab
 * was asleep), not a message arriving now: it goes into the list but makes no sound and opens no chat.
 */
const FRESH_EVENT_MAX_AGE_MS = 2000;

/** After the list is built again, earlier messages are paged back in until it is as long as it was, up to this many. */
const MAX_RESTORED_MESSAGES = 100;

/** How long a pinned list this person sent may take to show in the room's state before the state is trusted again. */
const PINS_ECHO_WAIT_MS = 10000;

function samePins(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((id, index) => id === b[index]);
}

type EventId = string;

type ModerationAction = "ban" | "kick" | "invite" | "redact";

/**
 * A forward that has not gone through yet: the events built to send (made once, so a try again sends the same ones), the id each is sent under
 * (the chat server takes an event it was sent twice under one id as one, so a send that arrived but was reported lost is not sent again), and how many have gone.
 */
interface ForwardProgress {
    contents: Record<string, unknown>[];
    transactionIds: string[];
    sent: number;
}
/** Forwards that have not gone through, by what was forwarded and the chat: tried again, they carry on from there and send nothing twice. */
/**
 * When a later file of a several-file forward fails to go while an earlier one is already in the chat, it is tried again at once, after these waits (milliseconds),
 * before the sheet is told. A Brick that is awake answers a send once, when its last file has come, and answers what came after 90 seconds: so the rest of the send
 * is sent well inside that wait and not left for the person to press Try again.
 */
export const FORWARD_KEEP_TOGETHER_RETRIES_MS: number[] = [2_000, 6_000, 15_000];

const forwardsInProgress = new WeakMap<ForwardMaterial, Map<string, ForwardProgress>>();

/** The id a forwarded event is sent under, made once for it: the same forward tried again is the same id. */
function forwardTransactionId(): string {
    const random =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    return `universe-forward-${random}`;
}

function sendGroupId(): string {
    return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** Files of one send carry the same mark and their number (when there are several), so the other side can tell them from a file sent on its own a moment after. */
function markAsOneSend(contents: Record<string, unknown>[]): void {
    if (contents.length < 2) return;
    const group = sendGroupId();
    for (const content of contents)
        Object.assign(content, { [SEND_GROUP_KEY]: group, [SEND_TOTAL_KEY]: contents.length });
}

// The uploaded content of each voice note: one tried again is the same message, not a new upload, and it tells a note that got
// through although its send failed
const voiceNoteUploads = new WeakMap<File, Awaited<ReturnType<MatrixChatRoom["fileContent"]>>>();

export class MatrixChatRoom
    implements ChatRoom, ChatRoomMembershipManagement, ChatRoomModeration, ChatRoomNotificationControl, ChatRoomPins
{
    readonly id: string;
    readonly name: Writable<string>;
    readonly type: "multiple" | "direct";
    readonly hasUnreadMessages: Writable<boolean>;
    readonly unreadNotificationCount: Writable<number>;
    pictureStore: PictureStore;
    private readonly pictureMxc: Writable<string | undefined>;
    messages: SearchableArrayStore<string, MatrixChatMessage>;
    members: Writable<MatrixChatRoomMember[]>;
    myMembership: Writable<ChatRoomMembership>;
    hasPreviousMessage: Writable<boolean>;
    /** True from the start until the room's first messages are loaded (also when loading failed). */
    readonly isLoadingMessages: Writable<boolean> = writable(true);
    timelineWindow: TimelineWindow;
    inMemoryEventsContent: Map<EventId, IContent>;
    isEncrypted!: Writable<boolean>;
    typingMembers: Readable<Array<{ id: string; name: string | null; pictureStore: PictureStore }>>;
    isRoomFolder = false;
    areNotificationsMuted = writable(false);
    currentRoomMember: Readable<MatrixChatRoomMember>;
    readonly pinnedMessageIds: Writable<string[]>;
    // Messages read on their own, outside the loaded conversation (an older pin): kept to be told when deleted.
    private readonly detachedMessages = new Map<string, MatrixChatMessage>();
    /** The files of one send arrive as several messages: they are joined into one gallery (see MatrixMediaGroup). */
    /** Set when the room is let go: work that was waiting (a decryption) must not put anything back in it. */
    private destroyed = false;

    private readonly mediaGroups = new MediaGroupAssembler(
        (lead, isFresh) => this.showLiveMessage(lead, isFresh),
        undefined,
        undefined,
        (file) => this.filesNotSent(file)
    );
    // The pinned list this person sent last, until the room's state shows it.
    private pinsAwaitingEcho: string[] | undefined;
    private pinsEchoTimeout: ReturnType<typeof setTimeout> | undefined;
    readonly canPinMessages: Writable<boolean>;
    /** What the chat server did not take (see NotSentOutbox): it outlives this object, the rows drawn for it do not. */
    private readonly outbox: NotSentOutbox;
    private readonly notSentRows: NotSentRows;
    /** What `sendOrDrop` could not send, by its content, for when the caller tries the same again. */
    private readonly refusedSends = new Map<string, MatrixEvent>();
    /** My messages that were not sent, drawn among `messages` at the place they were sent. */
    readonly notSentMessages: NotSentRows["messages"];

    /** The first load of the room's messages, which later loads of earlier messages wait for. */
    private readonly initialLoad: Promise<void>;
    /**
     * Whatever changes the list of messages (an event arriving, the list built again after a gap) runs one after the
     * other through this, so a message is never added to a list that is being replaced.
     */
    private listWork: Promise<void>;
    /** The load of earlier messages under way, shared by everyone who asks meanwhile (one window, one pagination). */
    private previousMessagesLoad: Promise<void> | undefined;

    private handleRoomTimeline = this.onRoomTimeline.bind(this);
    private handleRoomTimelineReset = this.onRoomTimelineReset.bind(this);
    private handleRoomName = this.onRoomName.bind(this);
    private handleRoomRedaction = this.onRoomRedaction.bind(this);
    private handleRoomRedactionCancelled = this.onRoomRedactionCancelled.bind(this);
    private handleStateEvent = this.onRoomStateEvent.bind(this);
    private handleNewMember = this.onRoomNewMember.bind(this);
    private handleMyMembership = this.onRoomMyMembership.bind(this);

    constructor(
        private matrixRoom: Room,
        private notifyNewMessage = (message: MatrixChatMessage) => {
            if (!localUserStore.getChatSounds() || get(this.areNotificationsMuted)) return;
            if (gameManager.getCurrentGameScene().playSound("new-message")) chatSoundPlayed(this.id);
            notificationManager.createNotification(
                new MessageNotification(
                    message.sender?.username ?? "unknown",
                    previewLine(message.type, get(message.content), {
                        photo: get(LL).chat.messageActions.photo(),
                        photos: (count) => get(LL).chat.messageActions.photos({ count }),
                        files: (count) => get(LL).chat.messageActions.files({ count }),
                        video: get(LL).chat.messageActions.video(),
                        voice: get(LL).chat.messageActions.voice(),
                        audio: get(LL).chat.messageActions.audio(),
                    }),
                    this.id,
                    get(this.name)
                )
            );
        },
        /**
         * True for a chat this page has just made as a direct chat: it is direct from the start, while the account's list
         * of direct chats (`m.direct`) can still be on its way. Without it the chat would show as a group until that list arrives.
         */
        private readonly knownDirect = false
    ) {
        this.id = matrixRoom.roomId;
        this.name = writable(matrixRoom.name);
        this.type = this.getMatrixRoomType();
        this.hasUnreadMessages = writable(matrixRoom.getUnreadNotificationCount() > 0);
        this.unreadNotificationCount = writable(matrixRoom.getUnreadNotificationCount());
        // The room's own picture, or for a direct chat the other person's (their woka, which Universe saves there).
        // It follows changes: a new room picture, or the other person saving a new woka.
        this.pictureMxc = writable(this.currentPictureMxc());
        this.pictureStore = changingMatrixAvatarStore(matrixRoom.client, this.pictureMxc, 96);
        this.messages = new SearchableArrayStore((item: MatrixChatMessage) => item.id);
        this.sendMessage = this.sendMessage.bind(this);
        this.myMembership = writable(matrixRoom.getMyMembership());

        this.members = writable([
            ...matrixRoom.getMembers().map((member) => new MatrixChatRoomMember(member, this.matrixRoom.client)),
        ]);

        this.hasPreviousMessage = writable(false);
        this.pinnedMessageIds = writable(this.readPinnedMessageIds());
        this.canPinMessages = writable(this.mayPinMessages());

        this.currentRoomMember = derived(
            this.members,
            (members) => members.filter((member) => member.id === this.matrixRoom.myUserId)[0]
        );

        this.timelineWindow = new TimelineWindow(matrixRoom.client, matrixRoom.getLiveTimeline().getTimelineSet());
        this.isEncrypted = writable(matrixRoom.hasEncryptionStateEvent());

        this.typingMembers = derived(
            get(this.members).map((member) => member.isTypingInformation),
            (membersInformation) => {
                return membersInformation.filter(
                    (member) => member !== null && member.id !== this.matrixRoom.client.getUserId()
                ) as memberTypingInformation[];
            }
        );
        this.isRoomFolder = matrixRoom.isSpaceRoom();
        this.inMemoryEventsContent = new Map<EventId, MatrixEvent>();

        this.areNotificationsMuted.set(
            this.matrixRoom.client
                .getAccountData("m.push_rules")
                ?.getContent()
                .global.override.some((rule: IPushRule) => {
                    if (rule.actions.includes(PushRuleActionName.DontNotify) && rule.rule_id === this.id) {
                        return true;
                    }
                    return false;
                })
        );

        const outbox = NotSentOutbox.of(matrixRoom);
        this.outbox = outbox;
        this.notSentRows = new NotSentRows(
            outbox,
            (event) => new MatrixChatMessage(event, this.matrixRoom, false, this.type === "direct")
        );
        this.notSentMessages = this.notSentRows.messages;

        this.initialLoad = (async () => {
            await matrixSecurity.restoreRoomsMessages();
            await outbox.ready;
        })()
            .catch((error) => {
                console.error("Failed to init client crypto configuration", error);
            })
            .then(async () => {
                await this.initMatrixRoomMessagesAndReactions();
            })
            .catch((error) => {
                console.error("Failed to init Matrix room messages:", error);
            })
            .finally(() => {
                this.isLoadingMessages.set(false);
            });

        this.listWork = this.initialLoad;

        //Necessary to keep matrix event content for local event deletions after initialization
        this.startHandlingChatRoomEvents();

        outbox.onLeftover = () => this.resendUnsentEvents();
        this.resendUnsentEvents();
    }

    /** How many files of a send of mine were not sent: the ones that went are a gallery without waiting for them. */
    private filesNotSent(file: MatrixChatMessage): number {
        if (file.senderId !== this.matrixRoom.client.getUserId()) return 0;
        return (this.outbox?.contents() ?? []).filter((content) => readMediaGroup(content)?.id === file.groupTag?.id)
            .length;
    }

    /**
     * What was left unsent (the page was closed before it went) is sent again. A deletion among them says "Deleting…" while it is sent,
     * and when that fails the message comes back with "Couldn't delete" and Try again, like any deletion that fails now. The files of a
     * gallery that are among them are counted on the gallery, as one deletion ("Deleting… 1 of 3").
     */
    private resendUnsentEvents() {
        const deletions = new Set<string>();
        const settled = new Set<string>();
        // The galleries that were told "Deleting…": one that no longer holds a deletion (the server's echo took its file out first) is let go
        const told = new Set<MatrixChatMessage>();
        // The gallery each deletion was counted on: kept when the echo takes a file out of its gallery, so the count stays "2 of 3"
        const countedOn = new Map<string, MatrixChatMessage>();
        // Said once the list is built, which tells which of the files are kept inside a gallery
        const showProgress = () =>
            this.enqueueListWork(() => {
                const galleries = new Map<MatrixChatMessage, { total: number; done: number }>();
                for (const id of deletions) {
                    const gallery = countedOn.get(id) ?? this.galleryContaining(id);
                    if (gallery) countedOn.set(id, gallery);
                    // A file that has gone keeps no line of its own (a gallery's first file has the gallery's)
                    if (settled.has(id) && gallery?.id !== id && currentDeleteState(id)?.kind === "deleting") {
                        setDeleteState(id, undefined);
                    }
                    if (!gallery) continue;
                    const count = galleries.get(gallery) ?? { total: 0, done: 0 };
                    count.total += 1;
                    if (settled.has(id)) count.done += 1;
                    galleries.set(gallery, count);
                }
                told.forEach((gallery) => {
                    if (!galleries.has(gallery) && currentDeleteState(gallery.id)?.kind === "deleting") {
                        setDeleteState(gallery.id, undefined);
                    }
                });
                galleries.forEach(({ total, done }, gallery) => {
                    const current = currentDeleteState(gallery.id);
                    // A line that says some files failed stays; the gallery's own "Deleting…" goes when every file has settled
                    if (current?.kind === "failed") return;
                    if (done < total) {
                        told.add(gallery);
                        setDeleteState(gallery.id, { kind: "deleting", done, total });
                    } else if (current?.kind === "deleting") {
                        setDeleteState(gallery.id, undefined);
                    }
                });
                return Promise.resolve();
            });

        const unsent = this.matrixRoom
            .getPendingEvents()
            .filter((ev: MatrixEvent) => ev.status === EventStatus.NOT_SENT)
            .filter((ev) => !this.outbox?.dropStray(ev));
        unsent.forEach((event) => {
            const deleted = event.isRedaction() ? event.getAssociatedId() : undefined;
            if (deleted !== undefined) {
                deletions.add(deleted);
                setDeleteState(deleted, { kind: "deleting", done: 0, total: 1 });
            }
        });
        if (deletions.size > 0) showProgress();
        unsent.forEach((event) => {
            const deleted = event.isRedaction() ? event.getAssociatedId() : undefined;
            // A message is kept as not sent when it fails again, instead of being dropped
            if (this.outbox?.recover(event)) return;
            this.matrixRoom.client
                .resendEvent(event, this.matrixRoom)
                .then(() => {
                    if (deleted === undefined) return;
                    settled.add(deleted);
                    showProgress();
                })
                .catch((error) => {
                    if (deleted !== undefined) {
                        this.showDeleteFailed(deleted);
                        settled.add(deleted);
                        showProgress();
                    }
                    // The outbox has cancelled it already, as it does every refused event it does not keep
                    if (event.status === EventStatus.NOT_SENT) this.matrixRoom.client.cancelPendingEvent(event);
                    console.error(error);
                });
        });
    }

    /** The gallery a file is part of: the one that keeps it inside it, or the file itself when it is the gallery's first file. */
    private galleryContaining(messageId: string): MatrixChatMessage | undefined {
        const listed = this.messages.get(messageId);
        return this.mediaGroups.galleryOf(messageId) ?? (listed?.galleryMessages ? listed : undefined);
    }

    /**
     * A deletion that could not be sent again after a reload: the file says so. A file that is kept inside a gallery is not drawn on its
     * own, so the gallery says it (once the list is built, which tells whether the file is inside one).
     */
    private showDeleteFailed(messageId: string) {
        this.enqueueListWork(() => {
            // The gallery's first file is the gallery itself: its failure counts with the others (it is sent last, so it fails last)
            const holder = this.galleryContaining(messageId);
            // A gallery whose first file was deleted is drawn as deleted, and would hide the failure: the failure stays on the file, which
            // is taken out of that gallery and shown on its own when its deletion is cancelled (`onRoomRedactionCancelled`)
            const gallery = holder && !get(holder.isDeleted) ? holder : undefined;
            if (gallery) {
                // Several files of one gallery can fail one after the other: the line counts them all
                const before = currentDeleteState(gallery.id);
                setDeleteState(gallery.id, {
                    kind: "failed",
                    failed: (before?.kind === "failed" ? before.failed : 0) + 1,
                    total: gallery.galleryMessages?.length ?? 1,
                });
                if (gallery.id !== messageId) setDeleteState(messageId, undefined);
            } else {
                setDeleteState(messageId, { kind: "failed", failed: 1, total: 1 });
            }
            return Promise.resolve();
        });
    }

    private async initMatrixRoomMessagesAndReactions() {
        if (this.matrixRoom.hasEncryptionStateEvent()) {
            await this.matrixRoom.decryptAllEvents();
        }
        await this.timelineWindow.load();
        const events = this.timelineWindow.getEvents();

        const decryptMessagesPromises: Promise<MatrixChatMessage | undefined>[] = [];

        events.forEach((event) => {
            decryptMessagesPromises.push(this.readEventsToAddMessagesAndReactions(event, this.messages));
        });

        const result = await Promise.all(decryptMessagesPromises);
        const messages = result.filter((message) => message !== undefined);
        this.messages.push(...this.mediaGroups.joinHistory(messages));
        this.hasPreviousMessage.set(this.timelineWindow.canPaginate(Direction.Backward));

        // The first events of a room can all be reactions or deletions: older history holds its latest message,
        // which the chat list shows. Fetch it now rather than when the chat is first opened.
        if (
            this.messages.length === 0 &&
            !this.isRoomFolder &&
            this.matrixRoom.getMyMembership() === KnownMembership.Join &&
            get(this.hasPreviousMessage)
        ) {
            await this.loadPreviousMessages();
        }
    }

    private async readEventsToAddMessagesAndReactions(
        event: MatrixEvent,
        messages: SearchableArrayStore<string, MatrixChatMessage>
    ): Promise<MatrixChatMessage | undefined> {
        if (event.isEncrypted()) {
            await this.matrixRoom.client.decryptEventIfNeeded(event).catch(() => {
                console.error("Failed to decrypt");
            });
        }
        if (event.getType() === "m.room.message" && !this.isEventReplacingExistingOne(event)) {
            this.outbox?.seen(event);
            this.addEventContentInMemory(event);
            const message = new MatrixChatMessage(event, this.matrixRoom, false, this.type === "direct");
            this.trackTranscript(message);
            return message;
        }
        if (event.getType() === "m.reaction") {
            this.handleNewMessageReaction(event, messages);
            this.addEventContentInMemory(event);
        }
        return undefined;
    }

    private startHandlingChatRoomEvents() {
        this.matrixRoom.on(RoomEvent.Timeline, this.handleRoomTimeline);
        this.matrixRoom.on(RoomEvent.TimelineReset, this.handleRoomTimelineReset);
        this.matrixRoom.on(RoomEvent.Name, this.handleRoomName);
        this.matrixRoom.on(RoomEvent.Redaction, this.handleRoomRedaction);
        this.matrixRoom.on(RoomEvent.RedactionCancelled, this.handleRoomRedactionCancelled);
        this.matrixRoom.on(RoomStateEvent.Events, this.handleStateEvent);
        this.matrixRoom.on(RoomEvent.MyMembership, this.handleMyMembership);
        this.matrixRoom.on(RoomStateEvent.NewMember, this.handleNewMember);
    }

    protected onRoomMyMembership(room: Room) {
        this.myMembership.set(room.getMyMembership());
    }

    private onRoomNewMember(event: MatrixEvent, state: RoomState, member: RoomMember) {
        this.members.update((members) => [...members, new MatrixChatRoomMember(member, this.matrixRoom.client)]);
    }
    private currentPictureMxc(): string | undefined {
        return (
            this.matrixRoom.getMxcAvatarUrl() ??
            this.matrixRoom.getAvatarFallbackMember()?.getMxcAvatarUrl() ??
            undefined
        );
    }

    private onRoomStateEvent(event: MatrixEvent, state: RoomState, lastStateEvent: MatrixEvent | null) {
        const eventType = event.getType();
        if (eventType === EventType.RoomPinnedEvents) {
            const pinned = this.readPinnedMessageIds();
            if (this.pinsAwaitingEcho) {
                // An older pin of ours coming back: the list we sent last is still on its way.
                if (!samePins(pinned, this.pinsAwaitingEcho)) return;
                this.stopAwaitingPinsEcho();
            }
            this.pinnedMessageIds.set(pinned);
        }
        if (eventType === EventType.RoomPowerLevels || eventType === EventType.RoomMember) {
            this.canPinMessages.set(this.mayPinMessages());
        }
        if (eventType === EventType.RoomAvatar || eventType === EventType.RoomMember) {
            const mxc = this.currentPictureMxc();
            if (mxc !== get(this.pictureMxc)) this.pictureMxc.set(mxc);
            if (eventType === EventType.RoomMember) {
                const userId = event.getStateKey();
                get(this.members)
                    .find((member) => member.id === userId)
                    ?.refreshPicture();
            }
        }
        if (get(this.isEncrypted)) return;
        const isEncrypted = !!state.getStateEvents(EventType.RoomEncryption)[0];
        if (isEncrypted) this.isEncrypted.set(isEncrypted);
    }
    private onRoomTimeline(
        event: MatrixEvent,
        room: Room | undefined,
        toStartOfTimeline: boolean | undefined,
        _: boolean,
        data: IRoomTimelineData
    ) {
        // Catch-up events (the first sync after a reload, or after the tab slept) are older than this when they
        // arrive. They still belong in the list; they just must not ring like a new message.
        const ageOfEvent = event.getAge();
        const isFresh = !ageOfEvent || ageOfEvent < FRESH_EVENT_MAX_AGE_MS;

        //Only get realtime event
        if (toStartOfTimeline || !data || !data.liveEvent) {
            return;
        }

        if (room === undefined) return;

        // The list is changed one thing at a time: an event that arrives while the first load, or the list being built
        // again after a gap, is under way is added after it, in the order it came.
        this.enqueueListWork(async () => {
            if (event.isEncrypted()) {
                await this.matrixRoom.client.decryptEventIfNeeded(event);
            }
            // The room was let go while it decrypted: nothing is added to a room nobody shows any more
            if (this.destroyed) return;
            this.hasUnreadMessages.set(room.getUnreadNotificationCount() > 0);
            this.unreadNotificationCount.set(room.getUnreadNotificationCount());
            if (event.getType() === "m.room.message") {
                if (this.isEventReplacingExistingOne(event)) {
                    this.handleMessageModification(event);
                } else {
                    this.handleNewMessage(event, isFresh);
                    this.comeIfAsked(event, isFresh);
                }
            }
            if (event.getType() === "m.reaction") {
                this.handleNewMessageReaction(event, this.messages);
            }
            // The pictures of a Brick's card reply: an event of its own that points at the words (never an edit of them). A message
            // read from history finds its own in the timeline's relations when it is built
            if (event.getType() === CARD_PICTURES_EVENT) this.handleCardPictures(event);
        });
    }

    /** Whether the newest message the person wrote in this chat was sent from this tab. */
    private wroteFromHere = false;

    /**
     * A Brick answering that it comes (game #2406) is brought along by the game, and only by the tab the person wrote
     * from: a message sent here carries its transaction id, one from another device or tab does not.
     */
    private comeIfAsked(event: MatrixEvent, isFresh: boolean): void {
        const sender = event.getSender();
        const eventId = event.getId();
        if (!sender || !eventId) return;
        if (sender === this.matrixRoom.client.getSafeUserId()) {
            this.wroteFromHere = event.getTxnId() !== undefined;
            return;
        }
        if (!isFresh || !this.wroteFromHere) return;
        const visit = readBrickVisit(sender, event.getOriginalContent());
        if (!visit) return;
        const members = get(this.members).map((member) => member.id);
        // Loaded when needed: it brings the bot server's client with it, which the chat itself does not need
        import("../../Bricks/BrickVisitLine")
            .then(({ comeFromChat }) => comeFromChat(eventId, sender, visit, members))
            .catch((error) => console.error(error));
    }

    /** A pictures event of a Brick's card reply came in live: the message it points at (if the list holds it) takes it when it passes the rule. */
    private handleCardPictures(event: MatrixEvent) {
        // The message checks the kind of relation itself, and that the event is its Brick's own
        const target = event.getRelation()?.event_id;
        if (target) this.messages.get(target)?.takePicturesEvent(event);
    }

    private enqueueListWork(work: () => Promise<void>): void {
        this.listWork = this.listWork.then(work).catch((error) => console.error(error));
    }

    /**
     * The sdk started a new live timeline because the sync skipped events (a long time away, or more events than one
     * sync returns). The list we built sits before that gap, so it is built again from the new live end, and the
     * earlier messages, gap included, are paged in behind it until the list is as long as it was.
     */
    private onRoomTimelineReset(): void {
        this.enqueueListWork(async () => {
            // A page of earlier messages under way belongs to the window being replaced.
            await this.previousMessagesLoad?.catch(() => {});
            const depth = Math.min(this.messages.length, MAX_RESTORED_MESSAGES);
            const previousWindow = this.timelineWindow;
            const previousMessages: MatrixChatMessage[] = [];
            this.messages.forEach((message) => previousMessages.push(message));
            this.timelineWindow = new TimelineWindow(
                this.matrixRoom.client,
                this.matrixRoom.getLiveTimeline().getTimelineSet()
            );
            this.messages.clear();
            const previousGroups = this.mediaGroups.detach();
            try {
                await this.initMatrixRoomMessagesAndReactions();
            } catch (error) {
                // The chat keeps what the person had rather than turning empty; the next reset tries again.
                this.messages.forEach((message) => message.destroy());
                this.messages.clear();
                this.timelineWindow = previousWindow;
                previousMessages.forEach((message) => this.messages.push(message));
                // The galleries it shows keep what they held, so a file of one can still be deleted or edited
                this.mediaGroups.restore(previousGroups);
                throw error;
            }
            this.mediaGroups.discard(previousGroups);
            previousMessages.forEach((message) => message.destroy());
            // A change to how much a Brick says may sit in the gap, where no live card told of it
            brickAnswersChanged.update((count) => count + 1);
            // The new end holds only what the last sync brought: read on behind it, across the gap, for a full screen
            // or as much history as the person had loaded.
            const wanted = Math.max(depth, PREVIOUS_MESSAGES_PER_LOAD);
            while (this.messages.length < wanted && get(this.hasPreviousMessage)) {
                const lengthBefore = this.messages.length;
                // eslint-disable-next-line no-await-in-loop
                await this.loadPreviousMessages();
                if (this.messages.length <= lengthBefore) break;
            }
        });
    }

    private onRoomName(room: Room) {
        this.name.set(room.name);
    }

    private onRoomRedaction(event: MatrixEvent) {
        this.handleDeletion(event);
    }

    /**
     * The server refused a deletion: the SDK shows the message again, so this does too. Of a gallery whose files were deleted together
     * (a file at a time) the ones that failed come back and the ones that went stay gone.
     */
    private onRoomRedactionCancelled(redactionEvent: MatrixEvent) {
        const id = redactionEvent.getAssociatedId();
        if (id === undefined) return;
        const listed = this.messages.get(id);
        if (listed) {
            listed.markAsRestored();
            return;
        }
        this.detachedMessages.get(id)?.markAsRestored();
        // A file kept inside a gallery whose first file was deleted is not drawn at all (the gallery is drawn as deleted), so a file that
        // could not be deleted would stay hidden while it is still in the chat: it is taken out of that gallery and shown on its own
        const holder = this.mediaGroups.galleryOf(id);
        if (holder && get(holder.isDeleted)) this.mediaGroups.forget(id);
        if (!this.mediaGroups.undoForget(id)) return;
        // A file taken out of its send: built again from its event and put back with the others
        const event = this.matrixRoom.findEventById(id);
        if (!event) return;
        this.enqueueListWork(() => {
            const file = new MatrixChatMessage(event, this.matrixRoom, false, this.type === "direct");
            this.trackTranscript(file);
            this.addEventContentInMemory(event);
            const shown = this.mediaGroups.addRestored(file);
            if (shown) this.showRestored(shown);
            return Promise.resolve();
        });
    }

    private handleNewMessage(event: MatrixEvent, isFresh = true) {
        // The list built again after a gap can already hold it: it is never added twice. A file kept inside a gallery (or held for
        // one) comes again as an event already seen.
        const eventId = event.getId();
        if (eventId && this.mediaGroups.hasJoined(eventId)) return;
        const existing = eventId ? this.messages.get(eventId) : undefined;
        const message = existing ?? new MatrixChatMessage(event, this.matrixRoom, false, this.type === "direct");
        // The files of one send arrive one by one: the gallery is shown once its last file is here (or after a short wait for it)
        const shown = existing ?? this.mediaGroups.addLive(message, isFresh);
        this.trackTranscript(message);
        const senderID = event.getSender();
        if (!senderID || !get(botsChatIds).includes(senderID)) this.addEventContentInMemory(event);
        // A gallery is told about when any of its files was fresh (the first file alone does not decide it)
        if (shown) this.showLiveMessage(shown, this.mediaGroups.takeFresh(shown) ?? isFresh, !existing, event);
    }

    /**
     * A message that comes back (its deletion was refused) goes where it was sent, among the messages that are loaded, not at the end of the
     * chat like a new one. When it was sent before all of them and older messages can still be loaded, its place is among those, which are
     * not here: it goes at the end then, where it can be seen.
     */
    private showRestored(message: MatrixChatMessage) {
        if (this.messages.has(message.id)) return;
        const sentAt = message.date?.getTime() ?? Number.POSITIVE_INFINITY;
        let at = this.messages.length;
        while (at > 0 && (this.messages[at - 1].date?.getTime() ?? Number.NEGATIVE_INFINITY) > sentAt) at--;
        if (at === 0 && get(this.hasPreviousMessage)) at = this.messages.length;
        if (at === this.messages.length) {
            this.messages.push(message);
        } else {
            this.messages.splice(at, 0, message);
        }
    }

    /**
     * A new message (or a finished gallery) goes in the list, and its sender stops typing and may be notified. `event` is the one that
     * brought it, when it is one message: a gallery is told about once, whole.
     */
    private showLiveMessage(message: MatrixChatMessage, isFresh: boolean, isNew = true, event?: MatrixEvent) {
        if (isNew && !this.messages.has(message.id)) this.messages.push(message);
        const senderID = event?.getSender() ?? message.senderId;
        // The message has arrived, so its sender is no longer typing it.
        if (senderID)
            get(this.members)
                .find((member) => member.id === senderID)
                ?.stoppedTyping();
        // How much a Brick says was just changed in this chat: its page, if it is open, reads it again
        // Also one that arrives late: an open page still shows what was there before it
        if (readBotAnswers(senderID, event?.getContent())) brickAnswersChanged.update((count) => count + 1);
        if (senderID && get(botsChatIds).includes(senderID)) return;
        if (isFresh && senderID !== this.matrixRoom.client.getSafeUserId() && !get(this.areNotificationsMuted)) {
            // A bot's steps line ("Using Generate music…") is not a message to be told about, nor one to open the chat
            // on: its answer follows (#1646). (Only a notice can be one: a gallery of files never is.) A file review's
            // cards and its notes file are parts of an answer too: the answer's words are what is told.
            const content = event?.getContent();
            // A finished review that came with no words of the Brick's is the answer itself: it is told
            const review = readBotReview(senderID, content);
            const partOfAnAnswer =
                content !== undefined &&
                Boolean(
                    readBotSteps(senderID, content) ||
                        readNoteTranscript(senderID, content) ||
                        readBotAnswers(senderID, content) ||
                        (review && !review.alone) ||
                        (content[REVIEW_NOTES_FIELD] === true && botIdFromChatId(senderID))
                );
            if (!partOfAnAnswer) {
                this.notifyNewMessage(message);
                message.notified = true;
                if (!isAChatRoomIsVisible() && get(selectedRoomStore)?.id !== "proximity") {
                    selectedRoomStore.set(this);
                    navChat.switchToChat();
                }
            }
        }
    }

    private handleNewMessageReaction(event: MatrixEvent, messages: SearchableArrayStore<string, MatrixChatMessage>) {
        const reactionEvent = this.getReactionEvent(event);

        if (reactionEvent !== undefined) {
            this.addEventContentInMemory(event);
            const { messageId, reactionKey } = reactionEvent;
            const existingMessageWithReactions = messages.get(messageId) ?? this.mediaGroups.find(messageId);
            if (existingMessageWithReactions) {
                existingMessageWithReactions.followReactions();
                const existingMessageReaction = existingMessageWithReactions.reactions.get(reactionKey);
                if (existingMessageReaction) {
                    existingMessageReaction.addUser(event.getSender(), event.getId());
                    return;
                }
                existingMessageWithReactions.reactions.set(
                    reactionKey,
                    new MatrixChatMessageReaction(this.matrixRoom, event, () =>
                        existingMessageWithReactions.toggleReaction(reactionKey)
                    )
                );
                return;
            }
            //TODO : voir si reaction arrive avant le message
            // const newMessageReactionMap = new MapStore<string, MatrixChatMessageReaction>();
            // newMessageReactionMap.set(reactionKey, new MatrixChatMessageReaction(this.matrixRoom, event));
            // messages.reactions.set(messageId, newMessageReactionMap);
        }
    }

    /** A voice note and what a bot heard in it reach us as two messages, in either order: each is kept until the other is here. */
    private readonly noteBubbles = new Map<string, MatrixChatMessage>();
    private readonly noteTranscripts = new Map<string, Pick<NoteTranscriptNotice, "state" | "text">>();

    /** A late decryption that changes the cards of a message tells the list, which the timeline draws them from. */
    private keepListCurrent(message: MatrixChatMessage) {
        message.onCardsChanged = () => {
            if (this.messages.get(message.id) === message) this.messages.update(message);
        };
        // The files a gallery holds changed (one came late, or was deleted): what is made from the list (the shared files) is told
        message.onMembersChanged = message.onCardsChanged;
        // A file that was decrypted late turned out to be one of a send: it goes with the others
        message.onTagged = () => {
            if (this.messages.get(message.id) !== message) return;
            this.mediaGroups.reconcile(message, (left) => {
                this.messages.delete(left.id);
            });
        };
    }

    private trackTranscript(message: MatrixChatMessage) {
        this.keepListCurrent(message);
        if (message.transcriptOf) {
            this.applyTranscript(message.transcriptOf);
        } else if (message.type === "audio") {
            this.noteBubbles.set(message.id, message);
            const known = this.noteTranscripts.get(message.id);
            if (known) message.setTranscript(known);
        }
    }

    private applyTranscript(notice: NoteTranscriptNotice) {
        const { for: noteId, ...transcript } = notice;
        this.noteTranscripts.set(noteId, transcript);
        this.noteBubbles.get(noteId)?.setTranscript(transcript);
    }

    private handleMessageModification(event: MatrixEvent) {
        const eventRelation = event.getRelation();
        if (eventRelation) {
            const event_id = eventRelation.event_id;
            if (event_id) {
                const newContent = event.getOriginalContent()["m.new_content"];
                // Only the sender of a message can edit it (a gallery's files and the files waiting for one included)
                const editor = event.getSender();
                const target =
                    this.messages.get(event_id) ??
                    this.mediaGroups.find(event_id) ??
                    this.detachedMessages.get(event_id);
                if (target !== undefined && target.senderId !== editor) return;
                const newBody = newContent.body;
                // A file held for its gallery, or kept inside one, is edited too: it is shown with the edit when the gallery is
                const edited = this.messages.get(event_id) ?? this.mediaGroups.find(event_id);
                // The words of a file message (a gallery, one of its files, a file held for one) change; the file itself stays
                if (edited && ["image", "file", "audio", "video", "gallery"].includes(edited.type))
                    edited.modifyWords(newBody);
                else edited?.modifyContent(newBody);
                // A bot's steps line (#1545) is one notice the bot server keeps updating
                this.messages.get(event_id)?.modifySteps(event.getSender(), newContent);
                this.messages.get(event_id)?.modifyReview(event.getSender(), newContent);
                this.messages.get(event_id)?.modifyAnswers(event.getSender(), newContent);
                if (readBotAnswers(event.getSender(), newContent)) brickAnswersChanged.update((count) => count + 1);
                this.messages.get(event_id)?.modifyAsk(event.getSender(), newContent, event.localTimestamp);
                // What a bot heard in a voice note: the notice that points at it is edited as the hearing goes
                const notice = this.messages.get(event_id);
                const heard = notice ? readNoteTranscript(event.getSender(), newContent) : undefined;
                if (heard && event.getSender() === notice?.sender?.chatId) this.applyTranscript(heard);
                // A pinned message loaded on its own, outside the loaded conversation, gets the edit too.
                this.detachedMessages.get(event_id)?.modifyContent(newBody);
            }
        }
    }

    private handleDeletion(redactionEvent: MatrixEvent) {
        const sourceEventId = redactionEvent.getAssociatedId();
        if (sourceEventId !== undefined) {
            this.detachedMessages.get(sourceEventId)?.markAsRemoved();
            const sourceEvent = this.matrixRoom.findEventById(sourceEventId);
            if (sourceEvent !== undefined) {
                const sourceEventType = sourceEvent.getType();
                switch (sourceEventType) {
                    case "m.room.message":
                        this.handleMessageDeletion(sourceEventId);
                        break;
                    case "m.reaction":
                        this.handleReactionDeletion(redactionEvent, sourceEventId);
                        break;
                    case CARD_PICTURES_EVENT:
                        // A removed pictures event has no content left to say which message it was for: the cards that hold one read again
                        this.messages.forEach((message) => message.refreshPictures());
                        break;
                }
            }
        }
    }

    private handleMessageDeletion(deletedMessageId: string) {
        const messageToUpdate = this.messages.get(deletedMessageId);
        if (messageToUpdate !== undefined) {
            messageToUpdate.markAsRemoved();
            this.removeEventContentInMemory(deletedMessageId);
            return;
        }
        // A later file of a gallery (it is not in the list on its own): the gallery stops showing it
        const file = this.mediaGroups.forget(deletedMessageId);
        if (file !== undefined) {
            file.markAsRemoved();
            this.removeEventContentInMemory(deletedMessageId);
        }
    }

    private handleReactionDeletion(redactionEvent: MatrixEvent, reactionEventId: string) {
        const reactionEventContent = this.inMemoryEventsContent.get(reactionEventId);
        const sender = redactionEvent.getSender();
        if (sender === undefined) {
            console.error("Redaction sender is undefined");
            return;
        }

        if (reactionEventContent === undefined) {
            console.error("No reaction event in memory to proceed deletion");
            return;
        }
        const relation = reactionEventContent["m.relates_to"];
        if (relation === undefined) {
            console.error("The event has no relation content,");
            return;
        }
        const reactionKey = relation.key;
        const reactionSourceMessageId = relation.event_id;
        if (reactionKey === undefined || reactionSourceMessageId === undefined) {
            console.error("Reaction (emoji) is undefined or event_id (message_id) is undefined");
            return;
        }

        const messageReaction = (
            this.messages.get(reactionSourceMessageId) ?? this.mediaGroups.find(reactionSourceMessageId)
        )?.reactions;
        if (messageReaction === undefined) {
            console.error("Unable to find the message reaction");
            return;
        }
        const chatReaction = messageReaction.get(reactionKey);
        if (chatReaction === undefined) {
            console.error("Unable to find the chat reaction");
            return;
        }
        chatReaction.removeUser(sender);
        this.inMemoryEventsContent.delete(reactionEventId);
    }

    private isEventReplacingExistingOne(event: MatrixEvent): boolean {
        const eventRelation = event.getRelation();
        return eventRelation?.rel_type === "m.replace";
    }

    /** Loads earlier messages (about a screen of them), after the room's first load. */
    async loadMorePreviousMessages() {
        // Not while the list is being built again.
        await this.listWork;
        await this.loadPreviousMessages();
    }

    private loadPreviousMessages(): Promise<void> {
        // Two callers (the first load of the room, a chat being opened) must not paginate the same window at once.
        if (this.previousMessagesLoad) return this.previousMessagesLoad;
        if (!get(this.hasPreviousMessage)) return Promise.resolve();

        const load = this.paginatePreviousMessages().finally(() => {
            if (this.previousMessagesLoad === load) this.previousMessagesLoad = undefined;
        });
        this.previousMessagesLoad = load;
        return load;
    }

    /**
     * Asks for earlier events, in big pages, until there are enough earlier messages or the history runs out, then
     * adds them all to the list at once.
     */
    private async paginatePreviousMessages(): Promise<void> {
        // The oldest page comes last, and goes first in the list.
        const pages: MatrixChatMessage[][] = [];
        let collected = 0;
        try {
            while (collected < PREVIOUS_MESSAGES_PER_LOAD && this.timelineWindow.canPaginate(Direction.Backward)) {
                const eventCountBefore = this.timelineWindow.getEvents().length;
                // Each page depends on the one before (what is already read is dropped from the window).
                // eslint-disable-next-line no-await-in-loop
                await this.timelineWindow.paginate(Direction.Backward, PREVIOUS_EVENTS_PAGE_SIZE);
                if (this.timelineWindow.getEvents().length <= eventCountBefore) break;
                // Drop what was read already (from the newer end): the window now holds only the new page.
                this.timelineWindow.unpaginate(eventCountBefore, false);

                // eslint-disable-next-line no-await-in-loop
                const result = await Promise.all(
                    this.timelineWindow
                        .getEvents()
                        .map((event) => this.readEventsToAddMessagesAndReactions(event, this.messages))
                );
                const messages = result.filter((message) => message !== undefined);
                pages.unshift(messages);
                collected += messages.length;
            }
        } finally {
            // What was read stays, even when a later request failed: the window has moved past those events.
            this.hasPreviousMessage.set(this.timelineWindow.canPaginate(Direction.Backward));
            const messages = pages.flat();
            if (messages.length > 0) this.messages.unshift(...this.mediaGroups.joinHistory(messages));
        }
    }

    private getReactionEvent(event: MatrixEvent) {
        const relation = event.getRelation();
        if (relation) {
            if (relation.rel_type === "m.annotation") {
                const targetEventId = relation.event_id;
                const reactionKey = relation.key;
                if (targetEventId !== undefined && reactionKey !== undefined) {
                    return { messageId: targetEventId, reactionKey };
                }
            }
        }
        return;
    }

    setTimelineAsRead() {
        this.matrixRoom.setUnreadNotificationCount(NotificationCountType.Highlight, 0);
        this.matrixRoom.setUnreadNotificationCount(NotificationCountType.Total, 0);
        this.hasUnreadMessages.set(false);
        this.unreadNotificationCount.set(0);
        //TODO check doc with liveEvent
        this.matrixRoom.client
            .sendReadReceipt(this.matrixRoom.getLastLiveEvent() ?? null, ReceiptType.Read)
            .catch((error) => console.error(error));
    }

    /**
     * A tap on a bot's card (#1657). The event names the card and the revision the person saw, never new content: the bot
     * server checks both and keeps the one decision a double tap or a second device can make.
     */
    async answerBotAsk(ask: Pick<BotAsk, "id" | "revision">, tap: BotAskTap): Promise<void> {
        await this.matrixRoom.client.sendEvent(
            this.matrixRoom.roomId,
            BOT_ASK_ANSWER_EVENT as never,
            botAskAnswerContent(ask, tap) as never
        );
    }

    /** "Stop" on a review's card: only the review and the card are sent; the bot server checks who tapped. */
    async stopReview(review: string, cardEventId: string): Promise<void> {
        await this.matrixRoom.client.sendEvent(
            this.matrixRoom.roomId,
            REVIEW_STOP_EVENT as never,
            reviewStopContent(review, cardEventId) as never
        );
    }

    /**
     * The file a review card's links read, ready to open: the message the card names. A card that names none is matched by
     * name AND size among the files that were there when it came, and only when a single file matches. Undefined when it is
     * not among the messages loaded here, or the card itself is not (then "was there when the card came" cannot be told).
     */
    async reviewedFile(
        name: string,
        bytes: number,
        cardMessageId?: string,
        sourceEventId?: string
    ): Promise<ReviewedFile | undefined> {
        // The stretch of the chat that holds the card: after a gap in syncing, an older card is not in the live one
        const holding = cardMessageId
            ? this.matrixRoom.getUnfilteredTimelineSet().getTimelineForEvent(cardMessageId)
            : undefined;
        let events = (holding ?? this.matrixRoom.getLiveTimeline()).getEvents();
        // The file can sit in an earlier stretch that is linked to the card's: scrolling up loads into that one
        for (
            let before = holding?.getNeighbouringTimeline(Direction.Backward);
            before;
            before = before.getNeighbouringTimeline(Direction.Backward)
        ) {
            events = [...before.getEvents(), ...events];
        }
        const card = cardMessageId ? events.find((event) => event.getId() === cardMessageId) : undefined;
        if (cardMessageId && !card) return undefined;
        const isFile = (event: MatrixEvent): boolean => {
            if (event.getType() !== "m.room.message" || event.isRedacted()) return false;
            const content = event.getOriginalContent();
            return Boolean(content.url || content.file);
        };
        const matches = (event: MatrixEvent): boolean => {
            if (!isFile(event) || (card && event.getTs() > card.getTs())) return false;
            const content = event.getOriginalContent();
            const filename: unknown = content.filename ?? content.body;
            return content.info?.size === bytes && typeof filename === "string" && reviewLine(filename) === name;
        };
        let found: MatrixEvent | undefined;
        if (sourceEventId) {
            // The card says which message it was: that one or none, never another of the same name
            const source =
                events.find((event) => event.getId() === sourceEventId) ?? this.matrixRoom.findEventById(sourceEventId);
            found = source && isFile(source) ? source : undefined;
        } else {
            // With only the name and size to go by, two different files that share them cannot be told apart
            const same = events.filter(matches);
            const links = new Set(
                same.map((event) =>
                    JSON.stringify(event.getOriginalContent().url ?? event.getOriginalContent().file?.url)
                )
            );
            found = links.size === 1 ? same[same.length - 1] : undefined;
        }
        if (!found) return undefined;
        const content = found.getOriginalContent();
        const url = await resolveMatrixMediaUrl(this.matrixRoom.client, content.url ?? content.file);
        if (!url) return undefined;
        const sender = found.getSender();
        const filename: unknown = content.filename ?? content.body;
        return {
            url,
            // Its whole name: the card's is cut to fit, and the viewer goes by the ending
            ...(typeof filename === "string" ? { name: filename } : {}),
            sentByMe: sender === this.matrixRoom.client.getUserId(),
            senderName: sender ? this.matrixRoom.getMember(sender)?.name : undefined,
        };
    }

    /**
     * A tap on one of a Brick's ways to start (#1995): the words go as the person's own message, and the event says which
     * starter it was, so the bot server answers that one with its fixed words instead of asking the AI.
     */
    async sendStarter(message: string, starter: string): Promise<void> {
        await this.sendOrDrop({
            body: message,
            msgtype: MsgType.Text,
            formatted_body: message,
            [STARTER_KEY]: starter,
        } as RoomMessageEventContent);
    }

    /**
     * A tap on "Make it" on a Brick's suggestion (#1996): the words go as the person's own message, and the event
     * carries the Brick the card described, so the bot server makes exactly that one without asking the AI.
     */
    async sendBrickMake(message: string, offer: BrickOffer): Promise<void> {
        const { topic, name, line, instructions } = offer;
        await this.sendOrDrop({
            body: message,
            msgtype: MsgType.Text,
            formatted_body: message,
            [BRICK_MAKE_KEY]: { topic, name, line, instructions },
        } as RoomMessageEventContent);
    }

    /**
     * "Ask to meet" under a profile, or Save on the send card: the words go as the person's own message, and the event
     * says who is meant (and their own note), so the Brick shows the send card for exactly that.
     */
    async sendMeet(message: string, tap: MeetTap): Promise<void> {
        // A send that fails leaves no hidden copy behind, so Save and "Ask to meet" can be tried again
        await this.sendOrDrop({
            body: message,
            msgtype: MsgType.Text,
            formatted_body: message,
            ...meetContent(tap),
        } as RoomMessageEventContent);
    }

    /**
     * A tap on "Start a new job" on the card for a job Orbit would not carry on (GPT's sixth answer, finding 6): the button's
     * words go as the person's own message, and the event carries the job's title, so the Brick starts THAT job afresh.
     */
    async sendNewJob(message: string, job: { title: string }): Promise<void> {
        await this.sendOrDrop({
            body: message,
            msgtype: MsgType.Text,
            formatted_body: message,
            [COMPUTER_NEW_JOB_KEY]: { title: job.title },
        } as RoomMessageEventContent);
    }

    /**
     * The person connected an App from a Brick's card (#2001). No message of theirs goes with it: the event only tells the
     * Brick to carry on with what they asked, and to say what it may do with the App.
     */
    async sendAppConnected(app: { app: string; name: string }): Promise<void> {
        await this.matrixRoom.client.sendEvent(
            this.matrixRoom.roomId,
            APP_CONNECTED_EVENT as never,
            {
                app: app.app,
                name: app.name,
            } as never
        );
    }

    sendMessage(message: string) {
        const content = this.getMessageContent(message);
        // The reply is this message's from now on. Let go when the server answers, it would stay in the draft of a chat
        // left meanwhile, and the answer would clear a reply picked since in another chat.
        if (content["m.relates_to"]) selectedChatMessageToReply.set(null);
        this.matrixRoom.client.sendMessage(this.matrixRoom.roomId, content).catch((error) => {
            console.error(error);
        });
    }

    /** The account this chat is open for: a card acts only for the account it was drawn for. */
    accountId(): string | null {
        return this.matrixRoom.client.getUserId();
    }

    /** Whether this account is still in the chat (not left, not removed): what a card's button needs before it sends. */
    stillJoined(): boolean {
        return this.matrixRoom.getMyMembership() === "join";
    }

    /** A picture a Brick's card names (a media reference on this chat's own server), held while it is shown. */
    holdCardPicture(reference: string): MatrixMediaHold {
        return holdMatrixMedia(this.matrixRoom.client, reference, "image/jpeg");
    }

    /**
     * Sends the words and answers once the chat server has them; rejects when it did not. For words written while a Brick's
     * chat was still being made, which must go once and in order, and show as sent only when they did.
     */
    async sendMessageConfirmed(message: string, pick?: CardPick): Promise<void> {
        // Plain words: a reply picked in another chat (the composer's reply target is global) is not this message's
        await this.sendOrDrop({
            body: message,
            msgtype: MsgType.Text,
            formatted_body: message,
            // A tap on a card says which card and item it was about (the words are all the person saw and said)
            ...(pick ? { [CARD_PICK_KEY]: { v: 1, ...pick } } : {}),
        });
    }

    /**
     * Sends one message and rejects when the chat server did not take it: the caller tells the person, so it is not also shown as a
     * not-sent message. When the caller sends the very same thing again it goes as the same event under the same transaction id, so
     * one whose answer was lost does not arrive twice. `once`: the content is of one thing (a recording), never sent a second time on
     * purpose, so it is not sent again either when it turned out to have arrived.
     */
    private async sendOrDrop(content: RoomMessageEventContent, once = false): Promise<void> {
        const { client, roomId } = this.matrixRoom;
        const key = JSON.stringify(content);
        const earlier = this.refusedSends.get(key);
        this.refusedSends.delete(key);
        const again = earlier?.status === EventStatus.NOT_SENT ? earlier : undefined;
        if (earlier && !again && once) return;
        const txnId = again?.getTxnId() ?? client.makeTxnId();
        this.outbox?.own(txnId, "keep");
        // The local copy, seen while the request is out: the server can take it (its copy comes back by sync) before the
        // request itself fails, and then it was sent, not lost
        let local = again;
        const onEcho = (event: MatrixEvent) => {
            if (event.getTxnId() === txnId) local = event;
        };
        this.matrixRoom.on(RoomEvent.LocalEchoUpdated, onEcho);
        try {
            if (again) await client.resendEvent(again, this.matrixRoom);
            else await client.sendMessage(roomId, content, txnId);
        } catch (error) {
            // The server's copy replaced the local one (or says sent): it went, so this is not a failure
            if (local && (local.status === null || local.status === EventStatus.SENT)) return;
            if (local) this.refusedSends.set(key, local);
            throw error;
        } finally {
            this.matrixRoom.off(RoomEvent.LocalEchoUpdated, onEcho);
        }
    }

    /**
     * Words the person sends from a Brick's card, answered once the chat server has them. When the first send fails they stay in
     * the chat as not sent, with Try again and Delete, and no second copy is made here: `onNotSent` says so, and the answer waits
     * for that. It resolves once the words went, and rejects when the person deletes them.
     */
    async sendMessageTracked(message: string, onNotSent?: () => void): Promise<void> {
        const client = this.matrixRoom.client;
        const txnId = client.makeTxnId();
        // The local copy of these words, seen while the request is out: the server can take them (its copy comes back by sync) before the
        // request itself fails, and then they are sent, not waiting
        let local: MatrixEvent | undefined;
        const onEcho = (event: MatrixEvent) => {
            if (event.getTxnId() === txnId) local = event;
        };
        this.matrixRoom.on(RoomEvent.LocalEchoUpdated, onEcho);
        try {
            // Plain words: a reply picked in another chat (the composer's reply target is global) is not this message's
            await client.sendMessage(
                this.matrixRoom.roomId,
                { body: message, msgtype: MsgType.Text, formatted_body: message },
                txnId
            );
            return;
        } catch (error) {
            const kept = this.matrixRoom.getEventForTxnId(txnId);
            if (kept?.status !== EventStatus.NOT_SENT) {
                // Already sent: the server's copy replaced the local one (status null) or it says sent
                if (local && (local.status === null || local.status === EventStatus.SENT)) return;
                throw error;
            }
            onNotSent?.();
            await new Promise<void>((resolve, reject) => {
                const onStatus = (_event: MatrixEvent, status: EventStatus | null) => {
                    // SENT, or null once the server's copy replaced the local one: the words went
                    if (status === EventStatus.SENT || status === null) {
                        kept.off(MatrixEventEvent.Status, onStatus);
                        resolve();
                    } else if (status === EventStatus.CANCELLED) {
                        kept.off(MatrixEventEvent.Status, onStatus);
                        reject(error instanceof Error ? error : new Error(String(error)));
                    }
                };
                kept.on(MatrixEventEvent.Status, onStatus);
            });
        } finally {
            this.matrixRoom.off(RoomEvent.LocalEchoUpdated, onEcho);
        }
    }

    private getMessageContent(message: string): RoomMessageEventContent {
        const content: RoomMessageEventContent = { body: message, msgtype: MsgType.Text, formatted_body: message };
        this.applyReplyContentIfReplyTo(content);
        return content;
    }

    private applyReplyContentIfReplyTo(content: IContent) {
        const selectedChatMessageIDToReply = get(selectedChatMessageToReply)?.id;
        if (selectedChatMessageIDToReply !== undefined) {
            content["m.relates_to"] = { "m.in_reply_to": { event_id: selectedChatMessageIDToReply } };
        }
    }

    async joinRoom(): Promise<void> {
        // Read before joining: the invite carries the direct flag, which the joined room may lose later.
        const dmInviter = this.matrixRoom.getDMInviter();
        try {
            await this.matrixRoom.client.joinRoom(this.id);
            if (dmInviter) {
                // The person who started the chat listed it; the one who accepts lists it too, or the chat turns into a group.
                saveDirectRooms(this.matrixRoom.client, [{ userId: dmInviter, roomId: this.id }]).catch(
                    (error: unknown) => console.warn("Unable to list the chat as a direct chat", error)
                );
            }
            return;
        } catch (error) {
            console.error("Unable to join", error);
            // The server refused the invite for good (the room is empty because everyone left, or the invite
            // was withdrawn): reject it so the stale Accept/Decline row goes away instead of failing forever.
            if (this.matrixRoom.getMyMembership() === KnownMembership.Invite && isInvitationGoneError(error)) {
                await this.matrixRoom.client.leave(this.id).catch((leaveError) => {
                    console.error("Unable to reject the stale invitation", leaveError);
                });
                throw new InvitationNoLongerAvailableError({ cause: error });
            }
            throw new Error("Failed to join room", { cause: error });
        }
    }

    async leaveRoom(options: { forget?: boolean } = {}): Promise<void> {
        try {
            if (this.matrixRoom.getMyMembership() === KnownMembership.Join) {
                // Bounded: a slow member load or kick must not keep the user in the room.
                let deadline: ReturnType<typeof setTimeout> | undefined;
                await Promise.race([
                    this.withdrawPendingInvitesIfLastMember().catch((error) => {
                        console.warn("Unable to withdraw the pending invitations", error);
                    }),
                    new Promise<void>((resolve) => {
                        deadline = setTimeout(resolve, INVITE_WITHDRAWAL_DEADLINE_MS);
                    }),
                ]);
                clearTimeout(deadline);
            }
            await this.matrixRoom.client.leave(this.id);
        } catch (error) {
            console.error("Unable to leave", error);
            throw new Error("Failed to leave room", { cause: error });
        }
        if (!options.forget) return;
        // Left already: forgetting is what removes the room from every app for good. A failure here must not undo the
        // leave, so the chat is still deleted for this person; the room is written down and forgotten again soon, and
        // at the next start, so it does not stay in Element as an empty room.
        const client = this.matrixRoom.client;
        await client.forget(this.id).catch((error: unknown) => {
            console.warn("Left the room but could not forget it, trying again later", error);
            const userId = client.getSafeUserId();
            rememberRoomToForget(userId, this.id);
            // Tried again soon, with a growing wait, for as long as the room stays written down (and at every start).
            retryForgettingRememberedRooms(client, userId);
        });
    }

    /**
     * Leaving a room nobody else has joined strands its pending invites: the invitees still see Accept, but no
     * server can let them in anymore. The last joined member withdraws them first, so they disappear for the
     * invitees too. Best effort: a missing power level or a network error must not block leaving.
     */
    private async withdrawPendingInvitesIfLastMember(): Promise<void> {
        // The count comes from the room summary, so it holds even when members are lazily loaded.
        if (this.matrixRoom.getJoinedMemberCount() > 1) return;

        await this.matrixRoom.loadMembersIfNeeded().catch((error) => {
            console.warn("Unable to load the room members", error);
        });
        const invited = this.matrixRoom.getMembersWithMembership(KnownMembership.Invite);
        await Promise.all(
            invited.map((member) =>
                this.matrixRoom.client.kick(this.id, member.userId).catch((error) => {
                    console.warn("Unable to withdraw the invitation of", member.userId, error);
                })
            )
        );
    }

    async inviteUsers(userIds: string[]): Promise<void> {
        const userInvitationPromises = userIds.map((userId) => this.matrixRoom.client.invite(this.id, userId));
        try {
            await Promise.all(userInvitationPromises);
        } catch (error) {
            console.error(error);
            throw error;
        }
        return;
    }

    /**
     * Whether the chat now looks different from the type it was created with. The type is decided once, in the
     * constructor, but the account's list of direct chats (`m.direct`) can arrive after the room does.
     */
    hasOutdatedType(): boolean {
        return this.getMatrixRoomType() !== this.type;
    }

    private getMatrixRoomType(): "direct" | "multiple" {
        const dmInviter = this.matrixRoom.getDMInviter();
        if (dmInviter) {
            return "direct";
        }

        const members = this.matrixRoom.getMembers();
        const isDirectBasedOnInviter = members.some((member) => member.getDMInviter() !== undefined);
        if (isDirectBasedOnInviter) {
            return "direct";
        }

        if (members.length > 2) {
            // Confirmed people in it: a chat made as a direct chat that others have since joined is a group, whatever it was made as
            return "multiple";
        }

        if (this.knownDirect) {
            return "direct";
        }

        // The list names the chat itself, so it does not matter whether the other person's membership has loaded yet
        // (a new chat has no members for a moment, and its name is then the empty-room name).
        const directRoomsPerUsers: Record<string, string[] | undefined> | undefined = this.matrixRoom.client
            .getAccountData(EventType.Direct)
            ?.getContent();

        const isDirectBasedOnRoomData = Object.values(directRoomsPerUsers ?? {}).some((roomIds) =>
            roomIds?.includes(this.id)
        );

        if (isDirectBasedOnRoomData) {
            return "direct";
        }

        return "multiple";
    }

    /**
     * Files sent with no words. As for files sent with words, every file is uploaded FIRST (together), and only then are the messages sent,
     * back to back and in the order the files were picked, each with the same send mark and the number of files: the other side gets the
     * send whole and in order (a Brick answers it once, and our chat draws it as one gallery). A file that does not upload is left out (the
     * number is of the ones that did) and its place in the list is answered; one that the chat server refuses is logged, as before.
     */
    async sendFiles(files: FileList) {
        const list = Array.from(files);
        // The message being replied to is taken now, before any upload: the composer's reply target is global
        const replyTo = get(selectedChatMessageToReply)?.id;
        await this.refuseOverLimit(list);
        const built = await Promise.allSettled(list.map((file) => this.fileContent(file, undefined, undefined, true)));
        const contents: Record<string, unknown>[] = [];
        const failedToUpload: number[] = [];
        built.forEach((result, at) => {
            if (result.status === "fulfilled") {
                contents.push(result.value);
            } else {
                console.error(result.reason);
                failedToUpload.push(at);
            }
        });
        // Not one file uploaded, so nothing is in the chat: the composer is told, and keeps the files and the reply
        if (built[0]?.status === "rejected" && contents.length === 0) throw built[0].reason;
        try {
            if (replyTo !== undefined) {
                for (const content of contents)
                    Object.assign(content, { "m.relates_to": { "m.in_reply_to": { event_id: replyTo } } });
            }
            markAsOneSend(contents);
            await this.sendInOrder(contents);
        } catch (error) {
            console.error(error);
        }
        return failedToUpload;
    }

    /** One after the other, in the order given. A refused one is logged and the rest still go. */
    private async sendInOrder(contents: Record<string, unknown>[]): Promise<void> {
        for (const content of contents) {
            try {
                // The messages must go one after the other, in the order picked
                // eslint-disable-next-line no-await-in-loop
                await this.matrixRoom.client.sendMessage(
                    this.matrixRoom.roomId,
                    content as unknown as RoomMessageEventContent
                );
            } catch (error) {
                console.error(error);
            }
        }
    }

    private async refuseOverLimit(list: File[]): Promise<void> {
        freshenFileLimits();
        const limit = sendLimit(this.includesBrick(), await this.mediaUploadCeiling());
        if (list.some((file) => file.size > limit.bytes))
            throw new UploadFailure("tooBig", 413, "file-too-big", limit.bytes);
        if (list.length > limit.count) throw new UploadFailure("refused", 400, "too-many-files");
    }

    /** The chat server's own upload ceiling, as last read. */
    knownMediaCeiling: number | undefined;

    /** Answers with the last one read, and reads it again behind: a send waits only for the first. */
    async mediaUploadCeiling(): Promise<number | undefined> {
        const read = mediaCeiling(() => this.matrixRoom.client.getMediaConfig()).then((ceiling) => {
            this.knownMediaCeiling = ceiling ?? this.knownMediaCeiling;
            return this.knownMediaCeiling;
        });
        return this.knownMediaCeiling ?? read;
    }

    includesBrick(): boolean {
        return (
            !!this.members &&
            get(this.members).some(
                (member) =>
                    botIdFromChatId(member.id) !== undefined && ["join", "invite"].includes(get(member.membership))
            )
        );
    }

    /**
     * Files sent with words typed beside them. The first file carries the words as its caption (Matrix v1.10: `body` is the
     * words, `filename` the name), so the other side gets ONE message: a Brick then answers the picture and the question
     * together, not the picture alone first. Any other files follow as their own messages, sent right after, in the order picked, once
     * every file has uploaded (each carries the same send mark and the number of files, so a Brick answers the whole send once).
     * Unlike `sendFiles` it fails loudly when the first file does not UPLOAD: nothing is in the chat then, so the composer
     * keeps the words and the files and sending again never doubles anything. Once the upload is done the message is the
     * chat's own, like typed words: when the chat server refuses it, it stays in the chat as not sent with Try again and Delete
     * (see NotSentOutbox), so the composer must not also keep it, or a second send would double it.
     * Answers the places (in the list given) of the OTHER files that did not upload: the words are already sent, so only those
     * files are kept in the composer, with the error line.
     */
    async sendFilesWithWords(files: FileList, words: string): Promise<number[]> {
        const list = Array.from(files);
        if (list[0] === undefined) return [];
        const caption = words.trim();
        // The message being replied to is taken now, before any upload: the composer's reply target is global, and a chat opened while a big file uploads must not give this send its target
        const replyTo = get(selectedChatMessageToReply)?.id;
        // A limit or the membership may have changed since the files appeared in the tray.
        await this.refuseOverLimit(list);
        // Every file is uploaded FIRST (together), and only then are the messages sent, back to back and in the order the files were picked.
        // So a send of several files reaches the other side within a moment and in order, and the number written on each file is exact:
        // a Brick that answers once for the whole send knows when the last file has come (the bot server reads `universe.send_total`)
        const built = await Promise.allSettled(
            list.map((file, at) =>
                this.fileContent(file, undefined, at === 0 && caption !== "" ? caption : undefined, true)
            )
        );
        const first = built[0];
        // The first file (it carries the words) must have uploaded: nothing is in the chat otherwise, so the composer keeps the words and
        // every file, and sending again never doubles anything
        if (first.status === "rejected") throw first.reason;
        const failedToUpload: number[] = [];
        const contents: (typeof first.value)[] = [];
        built.forEach((result, at) => {
            if (result.status === "fulfilled") {
                contents.push(result.value);
            } else {
                console.error(result.reason);
                failedToUpload.push(at);
            }
        });
        if (replyTo !== undefined) {
            for (const content of contents)
                Object.assign(content, { "m.relates_to": { "m.in_reply_to": { event_id: replyTo } } });
        }
        // Files of one send carry the same mark and their number, so the bot server can tell the files of THIS send from a file sent on its own
        // a moment after, and our chat can draw them as one gallery. The number is of the files that uploaded: the ones that did not are kept in the composer
        markAsOneSend(contents);
        // One after the other, in the order picked. A refused send is the chat's own message once uploaded, with Try again like any message
        // that was refused: it stays in the chat, so the composer must not also keep it
        await this.sendInOrder(contents);
        return failedToUpload;
    }

    /**
     * Sends one file the way `sendFiles` does, but says when it did not go: "Send to…" (a document's file, or a file passed on
     * from another chat) tells the person so instead of leaving them to find out. No reply target comes with it.
     */
    async sendFileOrThrow(file: File): Promise<void> {
        // Plain: a reply picked in another chat (the composer's reply target is global) is not this file's
        await this.postFile(file, undefined, true);
    }

    /** Whether the person may post in this chat now (a chat only some may write in says no): Forward does not offer such a chat. */
    canForwardInto(): boolean {
        try {
            return this.matrixRoom.maySendMessage();
        } catch {
            // Its power levels are not known yet: the chat is offered, and a refusal is reported when it comes
            return true;
        }
    }

    /**
     * Forward: what a message said goes into this chat as the person's own message, marked as forwarded, with their note inside the
     * same event (so a Brick answers once). Words are one event. Files are read and uploaded again as fresh files first (a copy, never
     * a link back to the original), so a file that cannot be read sends nothing at all; several files go as one send, the note on the
     * first. It is never a reply and never an edit. Rejects when something did not go.
     */
    async sendForwardOrThrow(material: ForwardMaterial, noteText: string): Promise<void> {
        if (wordsTooLong(material, noteText)) throw new Error("These words and the note are too long to forward");
        const note = cleanNote(noteText);
        const { roomId } = this.matrixRoom;
        // A forward that did not go through is carried on when it is tried again, and it is the same forward: what is already in the chat is not sent a second time (the chat server
        // takes an event sent twice under one id as one, and a several-file send carries on from the file where it stopped, with the same send group, so a Brick still hears of one send).
        // Its note is the one it was first sent with: the note is on the first event, which may already be there.
        const inRooms = forwardsInProgress.get(material) ?? new Map<string, ForwardProgress>();
        forwardsInProgress.set(material, inRooms);
        let progress = inRooms.get(roomId);
        if (!progress) {
            const contents: Record<string, unknown>[] = [];
            if (material.files.length === 0) {
                contents.push(forwardTextContent(material, note));
            } else {
                const field = forwardedField(note, material.words);
                for (const [index, copy] of material.files.entries()) {
                    // Read and uploaded one after the other, before anything is sent
                    // eslint-disable-next-line no-await-in-loop
                    const file = await fileFromAddress(copy.url, copy.name);
                    const voice =
                        index === 0 && material.voice
                            ? { duration: material.voice.duration, waveform: material.voice.waveform ?? [] }
                            : undefined;
                    // eslint-disable-next-line no-await-in-loop
                    const content = await this.fileContent(
                        file,
                        voice,
                        index === 0 && note !== "" ? note : undefined,
                        true,
                        true
                    );
                    // Nobody is mentioned by words that were forwarded: no old push rule (a name, @room) runs on the plain copy
                    Object.assign(content, { [FORWARDED_KEY]: field, "m.mentions": {} });
                    contents.push(content);
                }
                markAsOneSend(contents);
            }
            progress = { contents, transactionIds: contents.map(() => forwardTransactionId()), sent: 0 };
            inRooms.set(roomId, progress);
        }
        while (progress.sent < progress.contents.length) {
            try {
                // The messages must go one after the other, in the order they were in
                // eslint-disable-next-line no-await-in-loop
                await this.sendForwardEventKeepingTogether(
                    progress.contents[progress.sent] as unknown as RoomMessageEventContent,
                    progress.transactionIds[progress.sent],
                    progress.sent > 0
                );
            } catch (error) {
                // Some of it is in the chat: the sheet says so, and sending again carries on with the rest
                if (progress.sent > 0) throw new PartialForwardError(error);
                throw error;
            }
            progress.sent += 1;
        }
        inRooms.delete(roomId);
    }

    /** Sends one event; when part of its send is already in the chat (`started`), a failure is tried again a few times first, so the send stays whole for a Brick. */
    private async sendForwardEventKeepingTogether(
        content: RoomMessageEventContent,
        transactionId: string,
        started: boolean
    ): Promise<void> {
        for (let attempt = 0; ; attempt += 1) {
            try {
                // eslint-disable-next-line no-await-in-loop
                await this.sendForwardEvent(content, transactionId);
                return;
            } catch (error) {
                const wait = started ? FORWARD_KEEP_TOGETHER_RETRIES_MS[attempt] : undefined;
                if (wait === undefined) throw error;
                console.warn("A file of a forward did not go; trying again", error);
                // eslint-disable-next-line no-await-in-loop
                await new Promise<void>((resolve) => {
                    setTimeout(resolve, wait);
                });
            }
        }
    }

    /**
     * Sends one forwarded event under the id it was made for. The SDK refuses a second event under an id it knows, so one that failed
     * before is sent again as it is. The forward says it failed itself, so it is not kept as a not-sent message.
     */
    private async sendForwardEvent(content: RoomMessageEventContent, transactionId: string): Promise<void> {
        const { client, roomId } = this.matrixRoom;
        this.outbox?.own(transactionId, "keep");
        const earlier = this.matrixRoom.getEventForTxnId(transactionId);
        if (earlier?.status === EventStatus.NOT_SENT) {
            await client.resendEvent(earlier, this.matrixRoom);
            return;
        }
        // The server took it, though the request said otherwise
        if (earlier?.status === EventStatus.SENT) return;
        await client.sendMessage(roomId, content, transactionId);
    }

    /**
     * Sends a recorded voice note as an audio message with Element's voice flag, so Element shows it as a voice message
     * (and draws its shape) as it does ours. Unlike `sendFiles` it fails loudly, also when the chat server refuses the message:
     * the composer keeps the note, the only copy, to retry, and the retry is the same message (see `sendOrDrop`).
     */
    async sendVoiceNote(file: File, details: VoiceNoteDetails): Promise<void> {
        // Taken now, before the upload: the composer's reply target is global, and may be gone or another chat's after it
        const replyTo = get(selectedChatMessageToReply)?.id;
        const uploaded = voiceNoteUploads.get(file) ?? (await this.fileContent(file, details, undefined, true));
        voiceNoteUploads.set(file, uploaded);
        const content =
            replyTo === undefined
                ? uploaded
                : { ...uploaded, "m.relates_to": { "m.in_reply_to": { event_id: replyTo } } };
        await this.sendOrDrop(content as unknown as RoomMessageEventContent, true);
    }

    /** Whether a note whose send failed is in the chat after all: the answer was lost, and sync has shown it since. */
    voiceNoteArrived(file: File): boolean {
        const uploaded = voiceNoteUploads.get(file);
        const url = uploaded?.file?.url ?? uploaded?.url;
        if (url === undefined) return false;
        return this.matrixRoom
            .getLiveTimeline()
            .getEvents()
            .some((event) => {
                const content = event.getContent();
                return !event.status && (content.file?.url ?? content.url) === url;
            });
    }

    private async postFile(file: File, voice?: VoiceNoteDetails, plain = false) {
        const content = await this.fileContent(file, voice, undefined, plain);
        const txnId = this.matrixRoom.client.makeTxnId();
        this.outbox?.own(txnId, "drop");
        return this.matrixRoom.client.sendMessage(this.matrixRoom.roomId, content, txnId);
    }

    /** In an encrypted chat the file is locked before it leaves the browser, and its name and type are not told to the chat server. */
    private async uploadFile(file: File): Promise<Pick<MediaEventContent, "url" | "file">> {
        const { client } = this.matrixRoom;
        if (!this.matrixRoom.hasEncryptionStateEvent()) return { url: (await client.uploadContent(file)).content_uri };
        const { encrypted, fields } = await sealAttachment(await file.arrayBuffer());
        const { content_uri: url } = await client.uploadContent(new Blob([encrypted]), {
            includeFilename: false,
            type: "application/octet-stream",
        });
        return { file: { ...fields, url } as EncryptedFile };
    }

    /** Uploads the file and builds the message that carries it. Rejects when the upload does. */
    private async fileContent(
        file: File,
        voice?: VoiceNoteDetails,
        caption?: string,
        plain = false,
        forwarded = false
    ) {
        const uploaded = await this.uploadFile(file);
        const content: Omit<MediaEventContent, "info"> & {
            info: Partial<MediaEventInfo>;
            formatted_body?: string;
            "m.new_content"?: never;
            "m.relates_to"?: never;
        } = {
            body: file.name,
            formatted_body: file.name,
            info: {
                size: file.size,
                // The chat server cannot tell what a locked file is, so the message says it (a generic type says nothing)
                ...(uploaded.file && file.type && file.type !== DOWNLOAD_MIME_TYPE ? { mimetype: file.type } : {}),
            },
            msgtype: this.getMessageTypeFromFile(file),
            ...uploaded,

            // set more specifically later
        };
        if (caption !== undefined) {
            // The words travel with the file: `filename` is its name, `body` is the caption (Matrix v1.10)
            content.body = caption;
            content.formatted_body = caption;
            Object.assign(content, { filename: file.name });
        }
        if (voice) {
            // What Element X and Element Web write for a voice message (MSC3245 flag, MSC1767 length and shape). A caption (a forward's note) stays the body.
            content.body = caption ?? VOICE_NOTE_NAME;
            delete content.formatted_body;
            Object.assign(content, {
                info: {
                    size: file.size,
                    mimetype: file.type,
                    duration: Math.round(voice.duration * 1000),
                },
                "org.matrix.msc1767.audio": {
                    duration: Math.round(voice.duration * 1000),
                    waveform: toMatrixWaveform(voice.waveform),
                },
                "org.matrix.msc3245.voice": {},
            });
        }
        if (!voice && !forwarded) {
            const preview = await senderPreview(
                this.matrixRoom,
                file,
                () => !!this.isEncrypted && !get(this.isEncrypted)
            );
            if (preview) Object.assign(content.info, preview);
        }
        if (!plain) this.applyReplyContentIfReplyTo(content);
        return content;
    }

    private getMessageTypeFromFile(file: File) {
        if (file.type.startsWith("image/")) {
            return MsgType.Image;
        } else if (file.type.indexOf("audio/") === 0) {
            return MsgType.Audio;
        } else if (file.type.indexOf("video/") === 0) {
            return MsgType.Video;
        } else {
            return MsgType.File;
        }
    }

    private addEventContentInMemory(event: MatrixEvent) {
        this.inMemoryEventsContent.set(event.getId() ?? "", structuredClone(event.getContent()));
    }

    private removeEventContentInMemory(eventId: string) {
        this.inMemoryEventsContent.delete(eventId);
    }
    setNotificationSilent(isSilent: boolean) {
        if (get(this.areNotificationsMuted) === isSilent) return;
        this.areNotificationsMuted.set(isSilent);
    }

    async muteNotification() {
        try {
            const roomRule = this.matrixRoom.client.getRoomPushRule("global", this.id);
            if (roomRule) {
                await this.matrixRoom.client.deletePushRule("global", PushRuleKind.RoomSpecific, this.id);
            }

            await this.matrixRoom.client.addPushRule("global", PushRuleKind.Override, this.id, {
                conditions: [
                    {
                        kind: ConditionKind.EventMatch,
                        key: "room_id",
                        pattern: this.id,
                    },
                ],
                actions: [PushRuleActionName.DontNotify],
            });
            this.areNotificationsMuted.set(true);
        } catch (error) {
            console.error("failed to mute notification", error);
        }
    }

    async unmuteNotification() {
        try {
            const overrideMuteRule = this.matrixRoom.client.pushRules?.global.override?.find(
                (rule) => rule.rule_id === this.id
            );
            if (overrideMuteRule) {
                await this.matrixRoom.client.deletePushRule("global", PushRuleKind.Override, overrideMuteRule.rule_id);
            }
            this.areNotificationsMuted.set(false);
        } catch (error) {
            console.error("failed to mute notification", error);
        }
    }

    destroy() {
        this.destroyed = true;
        this.matrixRoom.off(RoomEvent.Timeline, this.handleRoomTimeline);
        this.matrixRoom.off(RoomEvent.TimelineReset, this.handleRoomTimelineReset);
        this.matrixRoom.off(RoomEvent.Name, this.handleRoomName);
        this.matrixRoom.off(RoomEvent.Redaction, this.handleRoomRedaction);
        this.matrixRoom.off(RoomEvent.RedactionCancelled, this.handleRoomRedactionCancelled);
        this.matrixRoom.off(RoomStateEvent.Events, this.handleStateEvent);
        this.matrixRoom.off(RoomEvent.MyMembership, this.handleMyMembership);
        this.matrixRoom.off(RoomStateEvent.NewMember, this.handleNewMember);
        clearTimeout(this.pinsEchoTimeout);
        // Files held for a gallery that never came whole are let go too
        this.mediaGroups?.dispose();
        this.notSentRows?.destroy();
        if (this.outbox) this.outbox.onLeftover = undefined;
        get(this.members).forEach((member) => {
            member.destroy();
        });
        this.messages.forEach((message) => {
            message.destroy();
        });
        this.detachedMessages.forEach((message) => message.destroy());
        this.detachedMessages.clear();
    }

    startTyping(): Promise<object> {
        const isTypingTime = 30000;
        return this.matrixRoom.client.sendTyping(this.id, true, isTypingTime);
    }

    stopTyping(): Promise<object> {
        const isTypingTime = 30000;
        return this.matrixRoom.client.sendTyping(this.id, false, isTypingTime);
    }

    /** The last message's time, not the last event's: a new name or picture of a member doesn't move the chat. */
    public get lastMessageTimestamp(): number {
        const newestLoadedMessage = this.messages[this.messages.length - 1];
        return lastMessageTimestamp(
            this.matrixRoom.getLiveTimeline().getEvents(),
            newestLoadedMessage?.date?.getTime(),
            this.matrixRoom.currentState.getStateEvents("m.room.create", "")?.getTs()
        );
    }

    /** This account's pending invite event in this room, if there is one. */
    private getMyInviteEvent(): MatrixEvent | undefined {
        const myUserId = this.matrixRoom.myUserId;
        const event = this.matrixRoom.getMember(myUserId)?.events.member;
        if (!event || event.getContent().membership !== "invite") return undefined;
        return event;
    }

    public get inviteTimestamp(): number | undefined {
        const timestamp = this.getMyInviteEvent()?.getTs();
        return timestamp !== undefined && Number.isFinite(timestamp) && timestamp > 0 ? timestamp : undefined;
    }

    public get inviterName(): string | undefined {
        const sender = this.getMyInviteEvent()?.getSender();
        if (!sender) return undefined;
        const name = this.matrixRoom.getMember(sender)?.name;
        if (name) return name;
        // "@omar:example.org" -> "omar"
        return sender.replace(/^@/, "").split(":")[0] || undefined;
    }

    public hasPermissionTo(action: ModerationAction, member?: ChatRoomMember): Readable<boolean> {
        const otherUserPermissionLevel = member ? member.permissionLevel : readable(ChatPermissionLevel.USER);

        return derived(
            [get(this.currentRoomMember).permissionLevel, otherUserPermissionLevel],
            ([$currentRoomPermission, $otherUserPermission]) => {
                if (!$currentRoomPermission) return false;

                const currentRoomMemberPowerLevel = MatrixChatRoomMember.getPowerLevel($currentRoomPermission);
                const otherUserPowerLevel = MatrixChatRoomMember.getPowerLevel($otherUserPermission);

                const hasSufficientPowerLevel =
                    this.matrixRoom
                        .getLiveTimeline()
                        .getState(Direction.Backward)
                        ?.hasSufficientPowerLevelFor(action, currentRoomMemberPowerLevel) ?? false;

                return hasSufficientPowerLevel && currentRoomMemberPowerLevel > otherUserPowerLevel;
            }
        );
    }

    /** The ids in the room's pinned messages state, in its order (the most recently pinned last). */
    private readPinnedMessageIds(): string[] {
        const pinned: unknown = this.matrixRoom.currentState
            ?.getStateEvents(EventType.RoomPinnedEvents, "")
            ?.getContent()?.pinned;
        return Array.isArray(pinned) ? pinned.filter((id): id is string => typeof id === "string") : [];
    }

    private mayPinMessages(): boolean {
        return (
            this.matrixRoom.currentState?.maySendStateEvent(
                EventType.RoomPinnedEvents,
                this.matrixRoom.client.getSafeUserId()
            ) ?? false
        );
    }

    /** Pins or unpins a message for everyone in the chat. A message pinned again moves to the end (the newest pin). */
    public async setMessagePinned(messageId: string, pinned: boolean): Promise<void> {
        // A pin made right after another builds on it, even before the room's state has caught up.
        const current = this.pinsAwaitingEcho ?? this.readPinnedMessageIds();
        const others = current.filter((id) => id !== messageId);
        const next = pinned ? [...others, messageId] : others;
        if (samePins(next, current)) return;
        this.pinsAwaitingEcho = next;
        clearTimeout(this.pinsEchoTimeout);
        this.pinsEchoTimeout = setTimeout(() => {
            this.stopAwaitingPinsEcho();
            this.pinnedMessageIds.set(this.readPinnedMessageIds());
        }, PINS_ECHO_WAIT_MS);
        this.pinnedMessageIds.set(next);
        try {
            await this.matrixRoom.client.sendStateEvent(this.id, EventType.RoomPinnedEvents, { pinned: next }, "");
        } catch (error) {
            if (this.pinsAwaitingEcho === next) {
                this.stopAwaitingPinsEcho();
                this.pinnedMessageIds.set(this.readPinnedMessageIds());
            }
            throw error;
        }
    }

    private stopAwaitingPinsEcho(): void {
        this.pinsAwaitingEcho = undefined;
        clearTimeout(this.pinsEchoTimeout);
        this.pinsEchoTimeout = undefined;
    }

    public hasPermissionForRoomStateEvent(eventType: keyof StateEvents): Readable<boolean> {
        return derived([get(this.currentRoomMember).permissionLevel], () => {
            return (
                this.matrixRoom
                    .getLiveTimeline()
                    .getState(EventTimeline.FORWARDS)
                    ?.maySendStateEvent(eventType, this.matrixRoom.client.getSafeUserId()) ?? false
            );
        });
    }

    public async changePermissionLevelFor(member: ChatRoomMember, permissionLevel: ChatPermissionLevel): Promise<void> {
        try {
            await this.matrixRoom.refreshLiveTimeline();

            const roomPowerLevelsState = this.matrixRoom
                .getLiveTimeline()
                .getState(Direction.Backward)
                ?.getStateEvents(EventType.RoomPowerLevels);

            if (!roomPowerLevelsState || roomPowerLevelsState.length === 0) {
                console.error("No room power levels state found");
                return;
            }

            const currentContent = roomPowerLevelsState[0].getContent();
            const newRoomPowerLevelsState = {
                ...currentContent,
                users: {
                    ...currentContent.users,
                    [member.id]: MatrixChatRoomMember.getPowerLevel(permissionLevel),
                },
            };

            await this.matrixRoom.client.sendStateEvent(this.id, EventType.RoomPowerLevels, newRoomPowerLevelsState);
        } catch (e) {
            console.error("Failed to change permission level : " + e);
        }
    }

    public getAllowedRolesToAssign(): ChatPermissionLevel[] {
        const allowedRolesToAssign: ChatPermissionLevel[] = [];

        const currentRoomMemberPermissionLevel = get(get(this.currentRoomMember).permissionLevel);

        const currentRoomMemberPowerLevel = MatrixChatRoomMember.getPowerLevel(currentRoomMemberPermissionLevel);

        for (const permissionLevel of Object.values(ChatPermissionLevel)) {
            const permissionLevelPower = MatrixChatRoomMember.getPowerLevel(permissionLevel as ChatPermissionLevel);

            if (currentRoomMemberPowerLevel >= permissionLevelPower) {
                allowedRolesToAssign.push(permissionLevel as ChatPermissionLevel);
            }
        }

        return allowedRolesToAssign;
    }

    public canModifyRoleOf(permissionLevel?: ChatPermissionLevel): boolean {
        const currentRoomMemberPermissionLevel = get(get(this.currentRoomMember).permissionLevel);
        const currentRoomMemberPowerLevel = MatrixChatRoomMember.getPowerLevel(currentRoomMemberPermissionLevel);
        const memberPowerLevel = permissionLevel ? MatrixChatRoomMember.getPowerLevel(permissionLevel) : 0;

        const canModifyRoleOfThisMember = currentRoomMemberPowerLevel > memberPowerLevel;

        return canModifyRoleOfThisMember && currentRoomMemberPermissionLevel === ChatPermissionLevel.ADMIN;
    }

    public async kick(userID: string, reason?: string): Promise<void> {
        await this.matrixRoom.client.kick(this.id, userID, reason);
    }
    public async ban(userID: string, reason?: string): Promise<void> {
        await this.matrixRoom.client.ban(this.id, userID, reason);
    }
    public async unban(userID: string): Promise<void> {
        await this.matrixRoom.client.unban(this.id, userID);
    }

    public async getMessageById(messageId: string): Promise<MatrixChatMessage | undefined> {
        const message = this.messages.get(messageId);
        if (message) {
            return message;
        }
        const timeline = await this.matrixRoom.client.getEventTimeline(
            this.matrixRoom.getUnfilteredTimelineSet(),
            messageId
        );
        const event = timeline?.getEvents().find((ev) => ev.getId() === messageId);
        if (!event) return;
        // Read once decrypted, so it is known as an image or a file from the start.
        if (event.isEncrypted()) {
            await this.matrixRoom.client.decryptEventIfNeeded(event).catch(() => {
                console.error("Failed to decrypt");
            });
        }
        const loaded = this.messages.get(messageId) ?? this.detachedMessages.get(messageId);
        if (loaded) return loaded;
        const detached = new MatrixChatMessage(event, this.matrixRoom, false, this.type === "direct");
        this.detachedMessages.set(messageId, detached);
        return detached;
    }
}
