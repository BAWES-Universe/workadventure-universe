<script context="module" lang="ts">
    import { writable } from "svelte/store";
    import type { UnsentVoiceNote } from "../../VoiceNote/VoiceNote";
    import { selectedChatMessageToReply } from "../../Stores/ChatStore";
    import type { UploadFailure as VoiceFailure } from "./UploadFailure";

    // The chats that have a message box right now, one entry per box: there are two for one chat while the layout slides
    // between phone and desktop, and the box that goes must not take the reply from the one that stays.
    const openBoxes: {
        roomId: string;
        // Marks the draft a box saves as it goes
        boxId: string;
        holdsWords: () => boolean;
        restoreReply: (messageId: string) => Promise<void>;
    }[] = [];

    // Per chat, two counts that say whether a reply waited for (a lookup, an upload) is still wanted: `touches` goes up
    // when a message is picked to reply to and when the chat's box opens (not for the second one of a slide), `sends` when
    // anything is sent.
    const touches = new Map<string, number>();
    const sends = new Map<string, number>();
    const countUp = (counts: Map<string, number>, chat: string) => counts.set(chat, (counts.get(chat) ?? 0) + 1);
    // Chats that sent something since their draft was last written: the reply that draft still names is over
    const sentSinceSaved = new Set<string>();
    type VoiceNoteNotSent = {
        failure: VoiceFailure;
        // Whether there is still something to send: not once the guest's chat ran out or became another one, nor once
        // the note showed up in the chat after all
        stillToSend?: () => boolean;
        // The message it was a reply to
        replyId?: string;
    };
    type KeptVoiceNote = VoiceNoteNotSent & { draftId: string; note: UnsentVoiceNote };
    // Voice notes that did not go and have no recorder to wait in: each waits, for this page, until its chat (and account)
    // is opened again
    const keptVoiceNotes = writable<KeptVoiceNote[]>([]);
    // Every time a message is picked to reply to, also the same one again. Unlike `touches`, a box opening is not counted
    let picks = 0;
    // Kept for as long as the page: there is nothing to let go of
    // eslint-disable-next-line svelte/no-ignored-unsubscribe
    selectedChatMessageToReply.subscribe((picked) => {
        if (picked) picks += 1;
    });
</script>

<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import { slide } from "svelte/transition";
    import { v4 as uuid } from "uuid";
    import * as Sentry from "@sentry/svelte";
    import { get, readable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import { analyticsClient } from "../../../Administration/AnalyticsClient";
    import type { ChatMessage, ChatRoom } from "../../Connection/ChatConnection";
    import type { ProximitySession } from "../../Connection/Proximity/ProximitySessions";
    import LL from "../../../../i18n/i18n-svelte";
    import { GuestBrickChatRoom } from "../../Bricks/GuestBrickChatRoom";
    import { PendingBrickChatRoom } from "../../Bricks/PendingBrickChat";
    import KeyPasteStrip from "../../Bricks/Apps/KeyPasteStrip.svelte";
    import { looksLikeAKeyPastedWords } from "../../Bricks/Apps/KeyShapes";
    import { openAppsPage } from "../../Bricks/Apps/OpenApps";
    import { ProximityChatRoom } from "../../Connection/Proximity/ProximityChatRoom";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import {
        CHAT_COMPOSER_FOCUS_REQUEST_TTL_MS,
        chatComposerFocusRequestStore,
        chatInputFocusStore,
    } from "../../../Stores/ChatStore";

    import {
        showFloatingUi,
        showHideableFloatingUi,
        type HideableFloatingUi,
    } from "../../../Utils/svelte-floatingui-show";
    import { emoteMenuStore } from "../../../Stores/EmoteStore";
    import LazyEmote, { warmEmojiPicker } from "../../../Components/EmoteMenu/LazyEmote.svelte";
    import type { PickedEmoji } from "../../../Components/EmojiPicker/emojiData";
    import { composerDraftStore } from "../../Stores/ComposerDraftStore";
    import { leaveAttachments, takeAttachments } from "../../Stores/CarriedAttachments";
    import { draftMessageService } from "../../Services/DraftMessageService";
    import { GUEST_BRICK_ID } from "../../Bricks/GuestBrick";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { MatrixChatRoom } from "../../Connection/Matrix/MatrixChatRoom";
    import { KLIPY_API_KEY, UPLOADER_URL } from "../../../Enum/EnvironmentVariable";
    import ComposerLinkPreview from "../../LinkPreview/ComposerLinkPreview.svelte";
    import GifPicker from "../../Gif/GifPicker.svelte";
    import { withoutPreview } from "../../LinkPreview/ChatLinks";
    import { isVoiceNoteFileName, type VoiceNoteDetails } from "../../VoiceNote/VoiceNote";
    import { askForNotifications, replyMoment } from "../../../Notification/Push/NotificationAsk";
    import { typingExceptWorkingBots, workingBotIds } from "../../Bots/BotTyping";
    import MentionList from "../../Mentions/MentionList.svelte";
    import {
        MAX_MENTIONS,
        MAX_NEARBY_MENTIONS,
        activeMention,
        filterCandidates,
        insertMention,
        mentionLimitReached,
        mentionKeyAction,
        readComposer,
        withMentionAdded,
        type ActiveMention,
        type MentionCandidate,
        type MentionedPerson,
    } from "../../Mentions/Mentions";
    import { holdsKeys, uploadAvailability } from "./ComposerRules";
    import { appendEmoji } from "./AppendEmoji";
    import { cursorToKeep, insertAtCaret } from "./InsertAtCaret";
    import { withoutBlankEdges } from "./BlankEdges";
    import { withWordsAdded } from "./ComposerWords";
    import { canHover } from "./FocusAfterSend";
    import MessageInput from "./MessageInput.svelte";
    import ReplyPreview from "./MessageActions/ReplyPreview.svelte";
    import { captureSendDestination, isSendDestinationOpen, spaceGenerationOf } from "./SendDestination";
    import { mainUploadFailure, UploadFailure } from "./UploadFailure";
    import { uploadToUploader } from "./UploadToUploader";
    import { TypingSignal } from "./TypingSignal";
    import TypingUsers from "./TypingUsers.svelte";
    import VoiceNoteComposer from "./VoiceNote/VoiceNoteComposer.svelte";
    import type { DirectPartner } from "./DirectChat/DirectPartnerStore";
    import { IconGif, IconMoodSmile, IconPaperclip, IconSend, IconX } from "@wa-icons";

    // Frontend pre-check constants (server enforces the real limits)
    const UPLOAD_MAX_FILESIZE = 10485760; // 10 MB — matches UPLOAD_MAX_FILESIZE env var
    const MAX_FILE_COUNT = 10;
    const UNSAFE_EXTENSIONS = [
        ".exe",
        ".bat",
        ".cmd",
        ".com",
        ".msi",
        ".scr",
        ".jar",
        ".dmg",
        ".pkg",
        ".app",
        ".sh",
        ".bash",
        ".vbs",
        ".ps1",
        ".pl",
        ".py",
        ".rb",
    ];

    export let room: ChatRoom;
    export let disabled = false;
    /** The other one of a direct chat: writing to a bot, or to someone not in Universe, may offer notifications. */
    export let partner: DirectPartner | undefined = undefined;
    /** Replaces "Enter your message..." when the other side can't answer now (a resting bot). */
    export let inputHint: string | undefined = undefined;
    /** Whether the mic shows. A bot's direct messages hide it until bots can hear notes. */
    export let allowVoiceNotes = true;
    /** Words only: no files, GIFs or voice notes. The Brick for guests (#1997) can only read what is written. */
    export let textOnly = false;

    let message = "";
    // Links whose preview was closed above the message box: they are sent without one.
    let closedLinkPreviews: string[] = [];
    let messageInput: HTMLDivElement;
    let messageBarRef: HTMLDivElement;

    // The @ list (bots and people in this chat). Opens when an @ is typed at the start of a word, narrows as the name is typed, and
    // the keys (arrows, Enter or Tab, Esc) are the box's own.
    $: mentionLimit = room instanceof ProximityChatRoom ? MAX_NEARBY_MENTIONS : MAX_MENTIONS;
    $: mentionables = room.mentionables ?? readable<MentionCandidate[]>([]);
    let typedMention: ActiveMention | undefined;
    let mentionActiveRow = 0;
    // Closed with Esc: stays closed for that @ until another is typed
    let dismissedMention: { node: Node; offset: number } | undefined;
    $: shownMentionCandidates = typedMention ? filterCandidates($mentionables, typedMention.query) : [];
    $: if (mentionActiveRow >= shownMentionCandidates.length) mentionActiveRow = 0;
    $: mentionListOpen = shownMentionCandidates.length > 0;

    function refreshMention() {
        if (!messageInput || document.activeElement !== messageInput || $mentionables.length === 0) {
            typedMention = undefined;
            return;
        }
        const found = activeMention(messageInput);
        if (!found) {
            dismissedMention = undefined;
            typedMention = undefined;
            return;
        }
        if (
            dismissedMention &&
            dismissedMention.node === found.range.startContainer &&
            dismissedMention.offset === found.range.startOffset
        ) {
            typedMention = undefined;
            return;
        }
        if (found.query !== typedMention?.query) mentionActiveRow = 0;
        typedMention = found;
    }

    function pickMention(candidate: MentionCandidate | undefined) {
        if (!candidate || !messageInput || !typedMention) return;
        // A message mentions only so many people: nothing is touched and what was typed stays (no new wording for it)
        if (
            insertMention(messageInput, typedMention, { id: candidate.id, name: candidate.name }, mentionLimit) ===
            "limit"
        ) {
            closeMentionList();
            return;
        }
        // The box holds the chip now: what is sent is read from it
        message = messageInput.innerHTML;
        typedMention = undefined;
        onInputHandler();
        messageInput.focus();
    }

    /** Closes the list for this @ (as Esc does): it stays closed until another @ is typed. */
    function closeMentionList() {
        if (typedMention) {
            dismissedMention = {
                node: typedMention.range.startContainer,
                offset: typedMention.range.startOffset,
            };
        }
        typedMention = undefined;
    }

    /** The keys of the @ list while it is open. True when the key was the list's. */
    function mentionListKey(event: KeyboardEvent): boolean {
        if (!mentionListOpen) return false;
        const action = mentionKeyAction(event.key, {
            count: shownMentionCandidates.length,
            active: mentionActiveRow,
            shift: event.shiftKey,
            composing: event.isComposing,
        });
        if (!action) return false;
        if (action.kind === "move") {
            mentionActiveRow = action.active;
        } else if (action.kind === "pick") {
            // What was typed a moment ago may not have reached the list yet (fast typing): the box itself is read again
            refreshMention();
            const rows = typedMention ? filterCandidates($mentionables, typedMention.query) : [];
            // Nothing matches any more: the key is the box's own (Enter sends)
            if (rows.length === 0) return false;
            // Nobody more can be added: the list closes and the key is the box's own (Enter sends the words as typed)
            const row = rows[Math.min(mentionActiveRow, rows.length - 1)];
            if (mentionLimitReached(messageInput, row.id, mentionLimit)) {
                closeMentionList();
                return false;
            }
            pickMention(row);
        } else {
            closeMentionList();
        }
        event.preventDefault();
        event.stopPropagation();
        return true;
    }
    let fileInputElement: HTMLInputElement | undefined;
    let files: { id: string; file: File }[] = [];
    let filesPreview: { id: string; size: number; name: string; type: string; url: FileReader["result"] }[] = [];
    // Who else is typing here: shown on the top edge of the field (#1379). Reactive: the nearby chat can be swapped
    // for a new one with the same id, which keeps this box mounted. A bot whose steps line is working isn't typing.
    $: typingMembers = typingExceptWorkingBots(room.typingMembers, workingBotIds(room.messages));
    // What the others see while this box is being typed in (#1379).
    function typingSignalFor(forRoom: ChatRoom): TypingSignal {
        return new TypingSignal((typing) => {
            (typing ? forRoom.startTyping() : forRoom.stopTyping()).catch((error) => console.error(error));
        });
    }
    let signalRoom = room;
    let typingSignal = typingSignalFor(room);
    // A swapped room gets its own signal: the old one says "stopped" to the room it started in, and the first key in the
    // new room says "typing" at once.
    $: if (room !== signalRoom) {
        typingSignal.stop();
        signalRoom = room;
        typingSignal = typingSignalFor(room);
    }

    let fileAttachementEnabled = false;
    let voiceUploadEnabled = false;
    let isUploading = false;
    // The files being sent right now: never offered again by the next box of this chat.
    let sendingFiles: { id: string; file: File }[] = [];
    let uploadError: string | null = null;
    // The files an upload failed for, each with why, so the line can be rebuilt when one of them is removed.
    let failedFiles: Map<string, UploadFailure> = new Map();

    // The error stays until it is closed, its files are removed or the user sends again: it used to vanish
    // after 5 seconds, before it could be read on a phone.
    function showUploadError(msg: string, failed?: Map<string, UploadFailure>) {
        uploadError = msg;
        failedFiles = failed ?? new Map();
    }

    function clearUploadError() {
        uploadError = null;
        failedFiles = new Map();
    }

    /**
     * After a send: only what went leaves the box. A file attached while it was going up stays, and so does one that did
     * not upload (given by its place in what was sent), with the error line and the reply it was to carry.
     */
    function keepNotUploaded(
        sentFiles: typeof files,
        notUploaded: number[],
        reply: ChatMessage | undefined,
        sentAt: ReturnType<typeof replyCounts>
    ) {
        const failed = notUploaded.map((at) => sentFiles[at]).filter((one) => one !== undefined);
        const keptIds = new Set(failed.map(({ id }) => id));
        const sentIds = new Set(sentFiles.map(({ id }) => id).filter((id) => !keptIds.has(id)));
        files = files.filter(({ id }) => !sentIds.has(id));
        filesPreview = filesPreview.filter(({ id }) => !sentIds.has(id));
        if (failed.length === 0) return;
        keepReplyForFiles(failed, reply, sentAt);
        const failure = new UploadFailure("other", undefined, "matrix-error");
        showUploadError(
            uploadFailureLine(
                failed.map(({ file }) => file),
                [failure]
            ),
            new Map(failed.map(({ id }) => [id, failure]))
        );
        reportUploadFailure([failure], failed.length);
    }

    // Files left to send again after the rest went with a reply, and the pick that gave them that reply back: until
    // something else is picked, the reply ends with them (removed, or gone with this box)
    let keptFilesReply: { ids: Set<string>; pick: number } | undefined;
    // Set as the box leaves
    let goesWithFiles = false;

    function keepReplyForFiles(
        kept: typeof files,
        reply: ChatMessage | undefined,
        sentAt: ReturnType<typeof replyCounts>
    ) {
        // Not once the box is gone: the files went with it, so there is nothing left to send again
        if (destroyed || !reply) return;
        const before = picks;
        giveReplyBack(reply, sentAt);
        if (picks !== before) keptFilesReply = { ids: new Set(kept.map(({ id }) => id)), pick: picks };
    }

    /** One line: what wasn't sent, then the reason the user can act on. */
    function uploadFailureLine(failedFiles: File[], failures: UploadFailure[]): string {
        const main = mainUploadFailure(failures) ?? new UploadFailure("other");
        const count = failedFiles.length;
        const head = failedFiles.every((file) => isVoiceNoteFileName(file.name))
            ? $LL.chat.voiceNote.notSent()
            : failedFiles.every((file) => file.type.startsWith("image/"))
            ? $LL.chat.fileAttachment.photosNotSent({ count })
            : $LL.chat.fileAttachment.filesNotSent({ count });
        switch (main.reason) {
            case "tooBig":
                return `${head} ${$LL.chat.fileAttachment.reasonTooBig({
                    size: Math.round((main.maxFileSize ?? UPLOAD_MAX_FILESIZE) / 1048576),
                })}`;
            case "disabled":
                return `${head} ${$LL.chat.fileAttachment.reasonDisabled()}`;
            case "refused":
                return `${head} ${$LL.chat.fileAttachment.reasonRefused()}`;
            default:
                return `${head} ${$LL.chat.fileAttachment.reasonOther()}`;
        }
    }

    function reportUploadFailure(failures: UploadFailure[], count: number) {
        const main = mainUploadFailure(failures) ?? new UploadFailure("other");
        analyticsClient.chatUploadFailed(main.reason, main.status, count);
        if (main.reason === "other") {
            Sentry.captureMessage(`Chat upload failed: ${main.message}`, "warning");
        }
    }

    let replyMessageId: string | null = null;
    // Until the saved draft is read, this box does not hold what is saved
    let draftRead = false;
    let sentFromHere = false;
    // A message was picked to reply to while this box was here: the reply the saved draft names is then superseded,
    // also when the pick is cancelled again
    let replyPickedHere = false;
    // What had been sent when a draft's reply was taken up to be looked for
    let heldAtSends: number | undefined;
    const replyCounts = () => ({ touches: touches.get(draftRoomId), sends: sends.get(draftRoomId), picks });
    // Drafts are kept per conversation.
    // - Saved rooms and DMs: in IndexedDB, as always, so they survive a reload.
    // - The proximity chat: in this tab's memory only (ComposerDraftStore), tied to the space it was written in,
    //   so clones never share it and it never shows up in a later bubble.
    const draftRoomId = room.id;
    // Asked for as it is needed, so it covers every way words get into or out of a box. A held key is not words to answer
    // A box opening beside another of the same chat is the layout sliding: the same box moving, not the chat opened again,
    // so it marks its drafts the same and a send still going up keeps its claim on the reply
    const beside = openBoxes.find((box) => box.roomId === draftRoomId);
    const boxId = beside?.boxId ?? uuid();
    const thisBox = {
        roomId: draftRoomId,
        boxId,
        holdsWords: () => !keyHeld && !isEmptyMessage(message),
        restoreReply,
    };
    openBoxes.push(thisBox);
    // Words in any box of this chat (two are open while the layout slides): the reply showing is then for them
    const chatHoldsWords = () => openBoxes.some((box) => box.roomId === draftRoomId && box.holdsWords());
    if (!beside) countUp(touches, draftRoomId);
    const draftId = `${room.id}-${localUserStore.getChatId() ?? "0"}`;
    const hasSpaceDrafts = spaceGenerationOf(room) !== undefined;
    // The chat with the Brick for guests is kept on the device for a guest and goes with them: an unsent line is not saved
    // under a key every guest on the device would share, and nothing is left behind when the chat is dropped (#1997).
    // The screen of a Brick's chat being made keeps none either: what is typed there goes to the real chat's box when it takes over.
    const keepsDraft = room.id !== GUEST_BRICK_ID && !(room instanceof PendingBrickChatRoom);
    // The stay the composer opened in: text left when that stay ends is kept there as unsent, never sent on.
    const mountSessionId = room instanceof ProximityChatRoom ? room.currentSessionId : undefined;
    // Back with the same people within a few minutes: what you'd typed before walking away goes back in here.
    const proximitySessions: Readable<ProximitySession<ChatMessage>[]> =
        room instanceof ProximityChatRoom ? room.sessions : readable([]);
    let draftLoaded = false;
    let restoredDraftFor: string | undefined;
    $: restoreContinuedDraft($proximitySessions, draftLoaded);

    function restoreContinuedDraft(sessions: ProximitySession<ChatMessage>[], loaded: boolean) {
        if (!loaded || !(room instanceof ProximityChatRoom)) return;
        const live = sessions.find((session) => session.isLive);
        if (!live) return;
        restoreContinuedVoiceNote(room, live);
        if (live.unsentDraft === undefined || restoredDraftFor === live.id) return;
        // Never over something being typed: the draft then stays with the chat, shown as unsent once it ends.
        if (!isEmptyMessage(message)) return;
        const text = room.takeUnsentDraft(live);
        if (text === undefined) return;
        restoredDraftFor = live.id;
        message = text;
    }

    // The same for a voice note left unsent: back in the recorder, ready to send. Never over something being typed,
    // attached or recorded: it then stays with the chat, shown as unsent once it ends.
    function restoreContinuedVoiceNote(proximityRoom: ProximityChatRoom, live: ProximitySession<ChatMessage>) {
        if (live.unsentVoiceNote === undefined || voiceActive || !voiceComposer?.canLoad()) return;
        if (!isEmptyMessage(message) || files.length !== 0) return;
        const note = proximityRoom.takeUnsentVoiceNote(live);
        if (!note) return;
        voiceComposer.load(note);
        voiceSpaceGeneration = spaceGenerationOf(room);
        voiceForStay = true;
        voiceSessionId = proximityRoom.currentSessionId;
        voiceRestored = true;
    }

    // The picked reply is one value for every chat. It is this chat's only while a box of this chat is here: it goes into
    // the chat's draft when the box goes, and is then let go, so the next chat's box never starts with it.
    let destroyed = false;
    const selectedChatChatMessageToReplyUnsubscriber = selectedChatMessageToReply.subscribe((chatMessage) => {
        replyMessageId = chatMessage?.id ?? null;
        if (chatMessage === null) return;
        replyPickedHere = true;
        countUp(touches, draftRoomId);
        // Also called at once, before the field is drawn: there is nothing to focus yet then
        messageInput?.focus();
    });

    /** Picks again the message this chat's draft was replying to. */
    async function restoreReply(messageId: string) {
        if (get(selectedChatMessageToReply) !== null) return;
        // Held at once: a box left before the message is found still keeps it in the draft
        replyMessageId = messageId;
        const asked = replyCounts();
        heldAtSends = asked.sends;
        let found: ChatMessage | undefined;
        try {
            found =
                room instanceof MatrixChatRoom
                    ? await room.getMessageById(messageId)
                    : room instanceof ProximityChatRoom
                    ? room.messages.get(messageId)
                    : undefined;
        } catch (error) {
            console.warn("Could not find the message a draft was replying to:", error);
            // Offline, say: the draft keeps the reply for the next time the chat is opened. Only a message the server
            // says is not there is let go of.
            if ((error as { errcode?: string } | undefined)?.errcode !== "M_NOT_FOUND") return;
        }
        // By now the box may be gone, another message picked, the chat opened again or something sent without this one
        const now = replyCounts();
        if (destroyed || now.touches !== asked.touches || now.sends !== asked.sends) return;
        if (get(selectedChatMessageToReply) !== null) return;
        if (found) selectedChatMessageToReply.set(found);
        else replyMessageId = null;
    }

    function isEmptyMessage(value: string | undefined): boolean {
        // A message made only of line breaks and spaces is empty: the same blanks sending drops (#1139), so the Send
        // button never shows for a message that would send nothing.
        return value == undefined || withoutBlankEdges(value) === "";
    }

    function stopTypingNow() {
        typingSignal.stop();
    }

    function sendMessageOrEscapeLine(keyDownEvent: KeyboardEvent) {
        // While the @ list is open it takes the arrows, Enter, Tab and Esc
        if (mentionListKey(keyDownEvent)) return;
        if (keyDownEvent.key === "Enter" && keyDownEvent.shiftKey) {
            return;
        }
        if (keyDownEvent.key === "Enter" && !keyDownEvent.shiftKey) {
            keyDownEvent.preventDefault();
        }

        if (keyDownEvent.key === "Enter" && !isUploading && (!isEmptyMessage(message) || files.length !== 0)) {
            // message contains HTML tags. Actually, the only tags we allow are for the new line, ie. <br> tags.
            // We can turn those back into carriage returns.
            const messageToSend = message.replace(/<br>/g, "\n");
            sendMessage(messageToSend).catch((error) => console.error(error));
        }
    }

    // Something that looks like a key, written to a Brick: held here and never sent (game #2044). The server takes it out too.
    // Tracked on its own: a partner that turns out to be a bot after the box opened holds the text too (Sentry on #2048)
    $: keysHeldHere = holdsKeys(partner, room instanceof GuestBrickChatRoom || room instanceof PendingBrickChatRoom);
    $: keyHeld = keysHeldHere && looksLikeAKeyPastedWords(message);

    function clearHeldKey() {
        const held = message;
        message = "";
        composerDraftStore.clearIfUnchanged(draftRoomId, held);
    }

    async function sendMessage(typedMessage: string) {
        if (keyHeld) return;
        // Every send path (Enter, the Send button, files) ends the typing status.
        stopTypingNow();
        // The chips (@ mentions) become "@Name" in the words, and the people picked travel beside them
        const composed = readComposer(typedMessage, mentionLimit);
        const mentions: MentionedPerson[] = composed.mentions;
        let messageToSend = withoutBlankEdges(
            closedLinkPreviews.length > 0 ? withoutPreview(composed.words, closedLinkPreviews) : composed.words
        );

        // Where this message is meant to go, captured now: an upload may finish after the bubble has changed.
        const destination = captureSendDestination(room);
        const submittedAt = new Date();
        const submittedDraft = message;

        const hasSomethingToSend = files.length > 0 || messageToSend.trim().length !== 0;
        // A draft's reply this send goes without: it is this chat's again if nothing goes out
        let unshown: string | undefined;
        if (hasSomethingToSend) {
            unshown = startSend();
            analyticsClient.chatMessageSent(room instanceof ProximityChatRoom ? "proximity" : "matrix");
        }

        const sentAt = replyCounts();

        // Set when this send takes the reply before an upload: its text, sent further down, still carries it
        let takenReply: { reply: ChatMessage | undefined } | undefined;

        // send files
        if (files && files.length > 0) {
            if (destination.room instanceof ProximityChatRoom) {
                // Proximity chat: upload files to uploader, then send URL as message
                const proximityRoom = destination.room;
                const pendingFiles = files;
                const reply = takeReply();
                takenReply = { reply };
                const sendWithReply = (...line: Parameters<ProximityChatRoom["sendMessage"]>) =>
                    proximityRoom.quoting(reply, () => proximityRoom.sendMessage(...line));
                let userToken: string | undefined;
                try {
                    userToken = gameManager.getCurrentGameScene().connection?.userRoomToken;
                    clearUploadError();
                    isUploading = true;
                    // Upload all files, tracking success/failure per file
                    const uploadResults = await Promise.allSettled(
                        pendingFiles.map(({ file }) => uploadToUploader(file, userToken))
                    );
                    if (!isSendDestinationOpen(destination)) {
                        // The conversation ended while uploading: nothing goes to the next bubble.
                        // The message is shown, marked as not sent, at the end of the group it was written in.
                        proximityRoom.addNotSentMessage(
                            messageToSend.trim(),
                            pendingFiles.map(({ file }) => file.name),
                            submittedAt
                        );
                        // eslint-disable-next-line require-atomic-updates
                        files = [];
                        filesPreview = [];
                        clearComposerIfUnchanged(submittedDraft);
                        return;
                    }
                    // Separate successes from failures
                    const succeeded: { location: string; name: string; type: string; receipt?: string }[] = [];
                    const failedIds: string[] = [];
                    const failures = new Map<string, UploadFailure>();
                    for (let i = 0; i < uploadResults.length; i++) {
                        const pendingFile = pendingFiles[i];
                        const result = uploadResults[i];
                        if (result.status === "fulfilled") {
                            succeeded.push(result.value);
                        } else {
                            failedIds.push(pendingFile.id);
                            failures.set(
                                pendingFile.id,
                                result.reason instanceof UploadFailure ? result.reason : new UploadFailure("other")
                            );
                        }
                    }
                    if (failedIds.length > 0) {
                        // Keep only failed files for retry
                        // eslint-disable-next-line require-atomic-updates
                        files = pendingFiles.filter((f) => failedIds.includes(f.id));

                        filesPreview = filesPreview.filter((p) => failedIds.includes(p.id));
                        showUploadError(
                            uploadFailureLine(
                                files.map(({ file }) => file),
                                [...failures.values()]
                            ),
                            failures
                        );
                        reportUploadFailure([...failures.values()], failedIds.length);
                        // The files left to send again keep their reply, when something goes now
                        if (succeeded.length > 0 || messageToSend.trim()) keepReplyForFiles(files, reply, sentAt);
                        // Don't return — still send text and successful uploads below
                    } else {
                        // All succeeded — clear and send messages
                        // eslint-disable-next-line require-atomic-updates
                        files = [];
                        filesPreview = [];
                    }
                    // Send files + text as a SINGLE message to prevent multiple bot responses.
                    // First file goes in the url field (backwards compatible), additional files
                    // go in galleryUrls. User's typed text becomes the message body.
                    const messageText = messageToSend.trim();
                    // Nothing goes out: the message stays picked for the next try
                    if (succeeded.length === 0 && !messageText) giveReplyBack(reply ?? unshown, sentAt);
                    if (succeeded.length === 1 && messageText) {
                        // 1 file + text: merge into one message
                        const first = succeeded[0];
                        sendWithReply(
                            messageText,
                            "proximity",
                            true,
                            first.location,
                            first.type.startsWith("image/") ? "image" : "file",
                            first.type,
                            undefined,
                            first.name,
                            undefined,
                            undefined,
                            undefined,
                            [first.receipt],
                            mentions
                        );
                        messageToSend = "";
                        clearComposerIfUnchanged(submittedDraft);
                    } else if (succeeded.length === 1) {
                        // 1 file, no text: send file with filename only (no duplicate caption)
                        const first = succeeded[0];
                        sendWithReply(
                            "",
                            "proximity",
                            true,
                            first.location,
                            first.type.startsWith("image/") ? "image" : "file",
                            first.type,
                            undefined,
                            first.name,
                            undefined,
                            undefined,
                            undefined,
                            [first.receipt]
                        );
                    } else if (succeeded.length > 1 && messageText) {
                        // Multiple files + text: first file in url, rest in galleryUrls
                        const first = succeeded[0];
                        const extraUrls = succeeded.slice(1).map((f) => f.location);
                        const allNames = succeeded.map((f) => f.name);
                        sendWithReply(
                            messageText,
                            "proximity",
                            true,
                            first.location,
                            first.type.startsWith("image/") ? "image" : "file",
                            first.type,
                            extraUrls,
                            first.name,
                            allNames,
                            undefined,
                            undefined,
                            succeeded.map((f) => f.receipt),
                            mentions
                        );
                        messageToSend = "";
                        clearComposerIfUnchanged(submittedDraft);
                    } else if (succeeded.length > 1) {
                        // Multiple files, no text: gallery message with empty body
                        const first = succeeded[0];
                        const extraUrls = succeeded.slice(1).map((f) => f.location);
                        const allNames = succeeded.map((f) => f.name);
                        sendWithReply(
                            "",
                            "proximity",
                            true,
                            first.location,
                            first.type.startsWith("image/") ? "image" : "file",
                            first.type,
                            extraUrls,
                            first.name,
                            allNames,
                            undefined,
                            undefined,
                            succeeded.map((f) => f.receipt)
                        );
                    }
                } catch (error: unknown) {
                    console.error("Error uploading files:", error);
                    const failure = new UploadFailure("other", undefined, "unexpected-error");
                    const failures = [failure];
                    showUploadError(
                        uploadFailureLine(
                            pendingFiles.map(({ file }) => file),
                            failures
                        ),
                        new Map(pendingFiles.map(({ id }) => [id, failure]))
                    );
                    reportUploadFailure(failures, pendingFiles.length);
                    if (isSendDestinationOpen(destination)) {
                        if (!messageToSend.trim()) giveReplyBack(reply ?? unshown, sentAt);
                        // The words go on below with the reply, and the files left in the box keep it too
                        else keepReplyForFiles(pendingFiles, reply, sentAt);
                    }
                    // Don't return — still send text message below
                } finally {
                    isUploading = false;
                }
            } else {
                const fileList: FileList = files.reduce((fileListAcc, currentFile) => {
                    fileListAcc.items.add(currentFile.file);
                    return fileListAcc;
                }, new DataTransfer()).files;

                const sentFiles = files;
                clearUploadError();
                isUploading = true;
                sendingFiles = sentFiles;
                if (destination.room instanceof MatrixChatRoom && messageToSend.trim().length !== 0) {
                    // Files with words in a chat room (a Brick's chat too): ONE message, the words as the first file's caption.
                    // Sent apart, the Brick would answer the file alone before it ever read the question.
                    // When it fails nothing was sent, so the words and the files stay in the box for another try.
                    let reply: ChatMessage | undefined;
                    try {
                        const sending = destination.room.sendFilesWithWords(fileList, messageToSend);
                        // The room read the picked reply as it was called: this send has it now
                        reply = takeReply();
                        const notUploaded = await sending;
                        // The words went with the first file, so they are cleared whatever else failed
                        keepNotUploaded(sentFiles, notUploaded, reply, sentAt);
                        clearComposerIfUnchanged(submittedDraft);
                        const moment = partner ? replyMoment(partner, get(destination.room.name)) : undefined;
                        if (moment) askForNotifications(moment);
                    } catch (error: unknown) {
                        giveReplyBack(reply ?? unshown, sentAt);
                        console.error("Error sending files with words:", error);
                        const failure =
                            error instanceof UploadFailure
                                ? error
                                : new UploadFailure("other", undefined, "matrix-error");
                        const failures = [failure];
                        showUploadError(
                            uploadFailureLine(
                                sentFiles.map(({ file }) => file),
                                failures
                            ),
                            new Map(sentFiles.map(({ id }) => [id, failure]))
                        );
                        reportUploadFailure(failures, sentFiles.length);
                    } finally {
                        isUploading = false;
                        sendingFiles = [];
                    }
                    // The words went with the file, or stay in the box: either way none is sent on their own below.
                    return;
                }
                const sending = destination.room.sendFiles(fileList);
                // As above: read by the room as it was called
                const reply = takeReply();
                sending
                    .then((notUploaded) => keepNotUploaded(sentFiles, notUploaded ?? [], reply, sentAt))
                    .catch((error) => {
                        giveReplyBack(reply ?? unshown, sentAt);
                        console.error("Error sending files:", error);
                        // The Brick for guests uploads here too: its refusal (too big, turned off) keeps its reason
                        const failure =
                            error instanceof UploadFailure
                                ? error
                                : new UploadFailure("other", undefined, "matrix-error");
                        const failures = [failure];
                        showUploadError(
                            uploadFailureLine(
                                sentFiles.map(({ file }) => file),
                                failures
                            ),
                            new Map(sentFiles.map(({ id }) => [id, failure]))
                        );
                        reportUploadFailure(failures, sentFiles.length);
                    })
                    .finally(() => {
                        isUploading = false;
                        sendingFiles = [];
                    });
            }
        }

        // send message
        if (messageToSend.trim().length !== 0) {
            if (!isSendDestinationOpen(destination)) {
                // Only reachable after an await: the conversation it was written in has ended.
                if (destination.room instanceof ProximityChatRoom) {
                    destination.room.addNotSentMessage(messageToSend.trim(), [], submittedAt);
                }
            } else {
                const target = destination.room;
                const send = () => {
                    if (mentions.length > 0 && target.sendMentioning) {
                        target.sendMentioning(messageToSend, mentions);
                    } else {
                        target.sendMessage(messageToSend);
                    }
                };
                if (target instanceof ProximityChatRoom && takenReply) {
                    target.quoting(takenReply.reply, send);
                } else {
                    send();
                }
                const moment = partner ? replyMoment(partner, get(destination.room.name)) : undefined;
                if (moment) askForNotifications(moment);
            }
            clearComposerIfUnchanged(submittedDraft);
        }
    }

    /**
     * Empties the composer once its message is sent (or dropped), unless something new was typed meanwhile.
     * The composer may already be gone (thread closed during an upload): its saved draft is cleared too.
     */
    function clearComposerIfUnchanged(submittedDraft: string) {
        if (message === submittedDraft) {
            if (messageInput) messageInput.innerText = "";
            message = "";
        }
        composerDraftStore.clearIfUnchanged(draftRoomId, submittedDraft);
        forgetSentDraft(submittedDraft);
    }

    /**
     * The composer may have closed while the message went up, and saved its words as the draft of this chat on the way out:
     * once they are sent, that saved copy must not bring them back. Only a copy that still says what was sent goes; words
     * typed since (here or in a box opened again) stay.
     */
    function forgetSentDraft(sent: string) {
        if (!keepsDraft || hasSpaceDrafts) return;
        draftMessageService
            .deleteDraftIfMessage(draftId, sent)
            .catch((error) => console.error("Could not clear the sent draft:", error));
    }

    function unselectChatMessageToReply() {
        selectedChatMessageToReply.set(null);
        replyMessageId = null;
    }

    /**
     * Takes the picked reply for a send that uploads first: it belongs to that send from the start, so closing this box or
     * picking another message meanwhile neither changes it nor leaves it in the draft.
     */
    function takeReply(): ChatMessage | undefined {
        // The nearby chat quotes only its own messages: it checks that itself
        if (room instanceof ProximityChatRoom) return room.takeMessageToReplyTo();
        const reply = get(selectedChatMessageToReply) ?? undefined;
        if (reply) unselectChatMessageToReply();
        return reply;
    }

    /**
     * Nothing went: the reply taken (or still unshown, given by its id) is this chat's again, unless another message was
     * picked or the chat opened again since: in this box, when it is gone in the one the layout slid to, else in its draft.
     * An unshown one is also over once something else was sent without it.
     */
    function giveReplyBack(reply: ChatMessage | string | undefined, sentAt: ReturnType<typeof replyCounts>) {
        const now = replyCounts();
        // Not once the box left and took the files this reply was kept for: a retry of them that fails later adds nothing
        if (!reply || goesWithFiles || now.touches !== sentAt.touches) return;
        if (typeof reply === "string" && now.sends !== sentAt.sends) return;
        // The box that sent may be gone with the chat still on screen: the layout slid to another box while it uploaded
        const staying = destroyed ? openBoxes.find((box) => box.roomId === draftRoomId) : undefined;
        if (destroyed && !staying) keepReplyInDraft(typeof reply === "string" ? reply : reply.id);
        else if (get(selectedChatMessageToReply) !== null) return;
        else if (typeof reply !== "string") {
            selectedChatMessageToReply.set(reply);
            // A retry of the kept files that failed altogether: the reply is still theirs
            if (keptFilesReply && keptFilesReply.pick === sentAt.picks) keptFilesReply.pick = picks;
        } else (staying ?? thisBox).restoreReply(reply).catch((error) => console.error(error));
    }

    /** Puts the reply into the draft this box saved as it was left, unless that was saved over or deleted since. */
    function keepReplyInDraft(messageId: string) {
        if (!keepsDraft) return;
        sentSinceSaved.delete(draftRoomId);
        if (hasSpaceDrafts) {
            composerDraftStore.addReplyIfSavedBy(draftRoomId, boxId, messageId);
            return;
        }
        draftMessageService
            .addReplyIfSavedBy(draftId, boxId, messageId)
            .catch((error) => console.error("Could not keep the reply with the draft:", error));
    }

    /**
     * Every send is counted, and goes without a draft's reply not looked up (yet): that one is over once
     * something is sent. Returns its id, for a send that may turn out not to go.
     */
    function startSend(): string | undefined {
        sentFromHere = true;
        // The other box of this chat may have sent without it already
        const stillHeld = sends.get(draftRoomId) === heldAtSends;
        countUp(sends, draftRoomId);
        sentSinceSaved.add(draftRoomId);
        if (get(selectedChatMessageToReply) !== null || replyMessageId === null) return undefined;
        const id = replyMessageId;
        replyMessageId = null;
        return stillHeld ? id : undefined;
    }

    // A cleared or sent message box starts again with every preview on.
    $: if (isEmptyMessage(message) && closedLinkPreviews.length > 0) closedLinkPreviews = [];

    function onInputHandler() {
        // The field itself: the bound message can still hold what was there before this key.
        if (isEmptyMessage(messageInput?.innerHTML ?? message)) typingSignal.stop();
        else typingSignal.keyTyped();
    }

    // Something (the Picture in Picture chat button) asked for the cursor to go in the message box.
    // Only a fresh ask counts, so an old one never grabs the focus when the box mounts later.
    function focusOnRequest(requestedAt: number) {
        if (requestedAt === 0 || Date.now() - requestedAt > CHAT_COMPOSER_FOCUS_REQUEST_TTL_MS || !messageInput) return;
        chatComposerFocusRequestStore.set(0);
        focusMessageInputAtEnd();
        // The panel may still be sliding in, so the first focus can miss: try once more on the next frame.
        requestAnimationFrame(() => {
            if (document.activeElement !== messageInput) focusMessageInputAtEnd();
        });
    }
    function focusMessageInputAtEnd() {
        if (!messageInput) return;
        messageInput.focus();
        // A focused box starts the cursor at the beginning: put it after any text already typed.
        const selection = window.getSelection();
        if (!selection) return;
        const range = document.createRange();
        range.selectNodeContents(messageInput);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
    }
    const unsubscribeComposerFocusRequest = chatComposerFocusRequestStore.subscribe(focusOnRequest);

    // Whether files can be sent here. The Brick for guests says what it takes a moment after its chat opens: when that
    // comes after this box, files are checked again, so the paperclip and the mic are not left off.
    let uploadCheck = 0;
    let checkedTextOnly: boolean | undefined;
    async function checkUploads(textOnlyNow: boolean): Promise<void> {
        const ask = ++uploadCheck;
        const roomUploads = gameManager.currentMapRoom.isChatUploadEnabled;
        let uploaderConfigured = true;
        // Check CDN config for proximity chat before enabling the button
        // The nearby chat and the Brick for guests send files through the uploader: only when its bucket is set up
        if ((room instanceof ProximityChatRoom || room instanceof GuestBrickChatRoom) && roomUploads) {
            try {
                const configResponse = await fetch(`${UPLOADER_URL}/config`);
                if (configResponse.ok) {
                    const config = await configResponse.json();
                    uploaderConfigured = config.cdnConfigured;
                } else {
                    uploaderConfigured = false;
                }
            } catch {
                uploaderConfigured = false;
            }
        }
        if (ask !== uploadCheck) return;
        // Voice notes go through the same uploader but are not files: a room that takes notes and no files keeps its mic
        const available = uploadAvailability(textOnlyNow, roomUploads, uploaderConfigured);
        fileAttachementEnabled = available.files;
        voiceUploadEnabled = available.voice;
    }
    $: if (checkedTextOnly !== undefined && textOnly !== checkedTextOnly) {
        checkedTextOnly = textOnly;
        checkUploads(textOnly).catch((error) => console.error(error));
    }

    onMount(async () => {
        // Where the caret is decides whether the @ list is open (typing, arrows, a tap in the box)
        document.addEventListener("selectionchange", refreshMention);
        warmEmojiPicker();
        // A request made before this box existed: the subscription ran before the input did.
        focusOnRequest(get(chatComposerFocusRequestStore));
        // Attached on the conversation screen before the map, and not sent yet
        const carried = takeAttachments(room.id).map((file) => ({ id: uuid(), file }));
        files = [...files, ...carried];
        addToPreviews(carried);
        checkedTextOnly = textOnly;
        // Taken before anything is waited for: the field takes typing from the start
        const typedBeforeRead = message;
        await checkUploads(textOnly);
        // The reply a draft names is over if something was sent since it was written: before this read, or during it
        const sentBeforeRead = sentSinceSaved.has(draftRoomId);
        const sendsBeforeRead = sends.get(draftRoomId);
        let draft:
            | ReturnType<typeof composerDraftStore.load>
            | Awaited<ReturnType<typeof draftMessageService.loadDraft>>;
        try {
            draft = !keepsDraft
                ? undefined
                : hasSpaceDrafts
                ? composerDraftStore.load(draftRoomId, spaceGenerationOf(room))
                : await draftMessageService.loadDraft(draftId);
            draftRead = true;
        } catch (error) {
            // It stays unread, so leaving writes nothing over it that this box does not hold. The box works without it
            console.warn("Could not read the saved draft:", error);
        }
        if (draft) {
            // A draft saved as a lone <br> counts as empty: the hint shows again.
            // A key is never kept as a draft: one saved by an earlier version is written over at once, not when the chat closes
            const draftHoldsAKey = keysHeldHere && looksLikeAKeyPastedWords(draft.message);
            if (draftHoldsAKey) forgetSavedDraft();
            // Never over something typed while the box was getting ready
            if (message === typedBeforeRead) {
                message = isEmptyMessage(draft.message) || draftHoldsAKey ? "" : draft.message;
            }
            const replyIsOver = sentBeforeRead || sends.get(draftRoomId) !== sendsBeforeRead;
            if (draft.replyingToMessageId && !destroyed && !replyIsOver && !replyPickedHere) {
                await restoreReply(draft.replyingToMessageId);
            }
        }
        // The screen of a Brick's chat being made, shown again: what was typed and not sent when it was left comes back
        // Not into a box already gone: what was kept stays for the screen shown next
        if (room instanceof PendingBrickChatRoom && !destroyed) {
            const kept = room.takeLeftTyped();
            // Not worked out from the message as it was before the wait
            // eslint-disable-next-line require-atomic-updates
            if (kept) message = kept;
        }
        draftLoaded = true;
    });

    // Writes an empty draft over the saved one, wherever drafts of this chat are kept
    function forgetSavedDraft() {
        if (hasSpaceDrafts) {
            composerDraftStore.save(draftRoomId, {
                message: "",
                replyingToMessageId: null,
                spaceGeneration: spaceGenerationOf(room),
            });
        } else if (keepsDraft) {
            void draftMessageService.saveDraft({
                id: draftId,
                roomId: room.id,
                userId: localUserStore.getChatId(),
                message: "",
                replyingToMessageId: null,
            });
        }
    }
    // A key held in the box (typed, pasted or restored before the partner was known to be a bot): what was saved before goes now
    $: if (keyHeld && draftLoaded) forgetSavedDraft();

    onDestroy(() => {
        leaveAttachments(
            room.id,
            files.filter((one) => !sendingFiles.includes(one)).map(({ file }) => file)
        );
        document.removeEventListener("selectionchange", refreshMention);
        unsubscribeComposerFocusRequest();
        // Leaving the conversation ends the typing status there.
        typingSignal.stop();
        // The stay ended while a voice note for it was being made: it is kept there as unsent, never sent on. Leaving
        // the map closes the stay without a new space, so the stay's id says it too. A note that was put back in the
        // recorder is kept even while the stay goes on: it goes back in the next time this chat is opened.
        if (
            voiceActive &&
            voiceForStay &&
            !keepVoiceNoteOfEndedStay() &&
            !sendingVoice &&
            room instanceof ProximityChatRoom &&
            voiceSessionId !== undefined &&
            (room.currentSessionId !== voiceSessionId || voiceRestored)
        ) {
            keepVoiceNoteIn(room, voiceSessionId);
        }
        // A note that did not go is not dropped with the box
        const notSent = voiceNotSent;
        if (notSent && voiceActive && !sendingVoice) {
            voiceComposer
                ?.takeNote()
                .then((note) => {
                    if (note) keepVoiceNote(note, notSent);
                })
                .catch((error) => console.error(error));
        }
        // A reply still unshown is over once something was sent without it, also from the other box of this chat
        const stillHeld = get(selectedChatMessageToReply) !== null || sends.get(draftRoomId) === heldAtSends;
        // A key held in the box is never kept as a draft, on screen or on this device (game #2044)
        const draftText = keyHeld ? "" : message;
        // A reply picked again for files left to send goes with them, and they go with this box, unless a line stays
        goesWithFiles =
            !chatHoldsWords() && keptFilesReply?.pick === picks && files.some(({ id }) => keptFilesReply?.ids.has(id));
        const savedReply = stillHeld && !goesWithFiles ? replyMessageId : null;
        // Left before the saved draft was read (a quick switch between chats): only what the box does hold is written
        // over it, and a box that holds nothing writes nothing
        const unread = !draftRead && !keyHeld;
        const untouched =
            unread && isEmptyMessage(draftText) && savedReply === null && !sentFromHere && !replyPickedHere;
        const replyIsOver = sentSinceSaved.has(draftRoomId) || replyPickedHere;
        const over = (saved: { message: string; replyingToMessageId?: string | null } | null | undefined) => ({
            message: unread && isEmptyMessage(draftText) ? saved?.message ?? "" : draftText,
            replyingToMessageId: savedReply ?? (unread && !replyIsOver ? saved?.replyingToMessageId ?? null : null),
            savedBy: boxId,
        });
        if (!untouched) sentSinceSaved.delete(draftRoomId);
        if (
            room instanceof ProximityChatRoom &&
            mountSessionId !== undefined &&
            room.currentSessionId !== mountSessionId
        ) {
            // The stay ended while the composer was open: what it still holds belongs to that stay.
            room.keepUnsentDraft(mountSessionId, draftText);
        } else if (untouched) {
            // The saved draft stays as it is
        } else if (hasSpaceDrafts) {
            // Stamped with the space the composer is in now: while the thread stayed open, the text was visible
            // under that space's "Now" line.
            const generation = spaceGenerationOf(room);
            const saved = unread ? composerDraftStore.load(draftRoomId, generation) : undefined;
            composerDraftStore.save(draftRoomId, { ...over(saved), spaceGeneration: generation });
        } else if (keepsDraft) {
            const where = { id: draftId, roomId: room.id, userId: localUserStore.getChatId() };
            if (unread) {
                draftMessageService
                    .updateDraft(draftId, (saved) => ({ ...where, ...over(saved) }))
                    .catch((error) => console.error("Could not save the draft:", error));
            } else void draftMessageService.saveDraft({ ...where, ...over(undefined) });
        }
        hideGifPicker();
        if (emojiPickerOpen) emoteMenuStore.closeEmoteMenu();
        emojiPicker?.destroy();
        emojiPicker = undefined;
        destroyed = true;
        selectedChatChatMessageToReplyUnsubscriber();
        openBoxes.splice(openBoxes.indexOf(thisBox), 1);
        // A reply that goes with this box's files is not left to another box of the chat either
        const staying = openBoxes.find((box) => box.roomId === draftRoomId);
        if (goesWithFiles || !staying) selectedChatMessageToReply.set(null);
        // A reply not on screen yet (still being looked up) moves to the box that stays, which looks it up itself
        if (staying && savedReply && get(selectedChatMessageToReply) === null) {
            staying.restoreReply(savedReply).catch((error) => console.error(error));
        }
    });

    // The picker is built once and then shown and hidden. Built again on each open, a new picker could find its
    // emoji data closed under it by the one just removed (on iPhones it then stayed empty), and each build was slow.
    let emojiPicker: HideableFloatingUi | undefined = undefined;
    let emojiPickerOpen = false;
    let emojiButton: HTMLButtonElement;

    function openCloseEmojiPicker() {
        if (emojiPickerOpen) {
            hideEmojiPicker();
        } else {
            showEmojiPicker();
        }
    }

    // The GIF picker is built when it opens and removed when it closes: it starts from its first screen each time.
    // Only there when the server has a Klipy key.
    const gifPickerAvailable = KLIPY_API_KEY !== undefined && KLIPY_API_KEY !== "";
    let gifPickerOpen = false;
    let removeGifPicker: (() => void) | undefined;
    let gifButton: HTMLButtonElement;

    function openCloseGifPicker() {
        if (gifPickerOpen) {
            hideGifPicker();
        } else {
            showGifPicker();
        }
    }

    function showGifPicker() {
        hideEmojiPicker();
        gifPickerOpen = true;
        removeGifPicker = showFloatingUi(
            messageBarRef,
            GifPicker,
            {
                // The picker is as wide as the chat panel the message bar sits on.
                anchor: messageBarRef,
                onPick: (url: string) => {
                    hideGifPicker();
                    sendGif(url);
                },
                onClose: (event?: Event) => {
                    // The GIF button opens and closes the picker itself: its click is not a click outside.
                    if (event?.target instanceof Node && gifButton?.contains(event.target)) return;
                    hideGifPicker();
                },
            },
            // On the right of the bar, above the GIF button, like the emoji picker: 8px in from the right edge. On a
            // narrow panel it is as wide as the bar less 8px each side, so it has 8px on both.
            { placement: "top-end" },
            8,
            false,
            8
        );
    }

    function hideGifPicker() {
        if (!gifPickerOpen) return;
        gifPickerOpen = false;
        removeGifPicker?.();
        removeGifPicker = undefined;
    }

    /** A picked GIF goes as its own message, as its link; what is typed in the box stays there. */
    function sendGif(url: string) {
        stopTypingNow();
        const destination = captureSendDestination(room);
        if (!isSendDestinationOpen(destination)) return;
        analyticsClient.chatMessageSent(room instanceof ProximityChatRoom ? "proximity" : "matrix");
        startSend();
        destination.room.sendMessage(url);
        // Only with a mouse: on a phone, focusing the box would open the keyboard after a GIF.
        if (canHover()) messageInput?.focus();
    }

    function showEmojiPicker() {
        hideGifPicker();
        emojiPickerOpen = true;
        if (emojiPicker) {
            emojiPicker.show();
            emoteMenuStore.openEmoteMenu();
            return;
        }
        emojiPicker = showHideableFloatingUi(
            messageBarRef,
            LazyEmote,
            {
                // As wide as the chat panel the message bar sits on, like the GIF picker.
                anchor: messageBarRef,
                onPick: ({ emoji }: PickedEmoji) => putEmoji(emoji),
                onClose: (event?: Event) => {
                    // The emoji button opens and closes the picker itself: its click is not a click outside. The
                    // picker has already marked itself closed for the game's keys, so an open picker says so again.
                    if (event?.target instanceof Node && emojiButton?.contains(event.target)) {
                        if (emojiPickerOpen) emoteMenuStore.openEmoteMenu();
                        return;
                    }
                    hideEmojiPicker();
                },
                isShown: () => emojiPickerOpen,
            },
            {
                placement: "top-end",
            },
            8,
            false,
            8
        );
    }

    // Where the cursor was last in the box: a picked emoji goes there, not to the end.
    let caret: Range | undefined;

    function keepCaret() {
        caret = cursorToKeep(messageInput, caret);
    }

    function putEmoji(emoji: string) {
        if (messageInput && insertAtCaret(messageInput, caret, emoji)) {
            message = messageInput.innerHTML;
        } else {
            message = appendEmoji(message, emoji);
        }
    }

    function hideEmojiPicker() {
        if (!emojiPickerOpen) return;
        emojiPickerOpen = false;
        emojiPicker?.hide();
        emoteMenuStore.closeEmoteMenu();
    }

    /** What is in the box now and not sent: the screen of a Brick's chat being made hands it to the real chat. */
    export function currentText(): string {
        return keyHeld ? "" : message;
    }

    /** Words the person chose to edit (a voice bot's draft, #1664): into the box, after anything already typed, ready to change and send. */
    export async function putText(words: string) {
        message = withWordsAdded(message, words);
        await tick();
        focusMessageInputAtEnd();
    }

    /** A person's chip into the box, after what is typed (the tip under "{bot} joined" has a button for it). */
    export async function putMention(person: MentionedPerson) {
        message = withMentionAdded(message, person, mentionLimit);
        await tick();
        focusMessageInputAtEnd();
        onInputHandler();
    }

    export function handleFiles(event: CustomEvent<FileList>) {
        if (textOnly) return;
        const incoming = [...event.detail];

        // Clear previous upload errors
        clearUploadError();

        // Pre-check: file count (hard rejection — no files added)
        if (files.length + incoming.length > MAX_FILE_COUNT) {
            showUploadError($LL.chat.fileAttachment.maxFileCount({ count: MAX_FILE_COUNT }));
            return;
        }

        // Run all checks per file, collect valid files and rejection reasons
        const valid: File[] = [];
        const reasons: string[] = [];
        for (const file of incoming) {
            const ext = file.name.substring(file.name.lastIndexOf(".")).toLowerCase();
            if (UNSAFE_EXTENSIONS.includes(ext)) {
                reasons.push($LL.chat.fileAttachment.unsafeFileType({ name: file.name }));
                continue;
            }
            if (file.size > UPLOAD_MAX_FILESIZE) {
                reasons.push(
                    $LL.chat.fileAttachment.fileTooLarge({ name: file.name, size: UPLOAD_MAX_FILESIZE / 1048576 })
                );
                continue;
            }
            valid.push(file);
        }

        // Add valid files to preview
        if (valid.length > 0) {
            const newFiles = valid.map((file) => ({ id: uuid(), file }));
            files = [...files, ...newFiles];
            addToPreviews(newFiles);
        }

        // Show error for rejected files
        if (reasons.length > 0) {
            showUploadError(reasons.join(" "));
        }

        // Return focus to the message input so Enter sends the message instead of re-opening the file picker
        messageInput.focus();
    }

    function addToPreviews(files: { id: string; file: File }[]) {
        Array.from(files).forEach((file) => {
            const reader = new FileReader();

            reader.onload = () => {
                filesPreview = [
                    ...filesPreview,
                    {
                        id: file.id,
                        name: file.file.name,
                        type: file.file.type,
                        size: file.file.size,
                        url: reader.result,
                    },
                ];
            };
            reader.readAsDataURL(file.file);
        });
    }

    function deleteFile(id: string) {
        files = files.filter((file) => file.id !== id);
        filesPreview = filesPreview.filter((filePreview) => filePreview.id !== id);
        if (keptFilesReply?.ids.delete(id) && keptFilesReply.ids.size === 0) {
            if (keptFilesReply.pick === picks && !chatHoldsWords()) unselectChatMessageToReply();
            keptFilesReply = undefined;
        }
        if (failedFiles.has(id)) {
            failedFiles.delete(id);
            if (failedFiles.size === 0) {
                // The error was about the files just removed: nothing is left for it to explain.
                clearUploadError();
            } else {
                // Rebuilt for the files still failing, so its count and reason stay true.
                showUploadError(
                    uploadFailureLine(
                        files.filter((file) => failedFiles.has(file.id)).map(({ file }) => file),
                        [...failedFiles.values()]
                    ),
                    failedFiles
                );
            }
        }
    }

    // True from the first tap on the mic until the note is sent or deleted: the message box gives way to the recorder.
    let voiceActive = false;
    $: canRecordVoice =
        allowVoiceNotes &&
        voiceUploadEnabled &&
        !isUploading &&
        !(room instanceof ProximityChatRoom ? false : disabled) &&
        isEmptyMessage(message) &&
        files.length === 0;

    // The nearby chat keeps one room while the people in it change. A note is for the people nearby when it was
    // started: once they are gone it is kept in their ended chat as unsent, never sent on to whoever is nearby next.
    let voiceComposer: VoiceNoteComposer | undefined;
    let voiceSpaceGeneration = spaceGenerationOf(room);
    // False for a note started while alone: the people who arrive later are not people it was left behind by.
    let voiceForStay = false;
    // The stay the note is for, once there is one: where it is kept when that stay ends.
    let voiceSessionId: string | undefined;
    // True while a note is being uploaded.
    let sendingVoice = false;
    // True when the note in the recorder is one kept unsent and put back, not one recorded here.
    let voiceRestored = false;
    // Set while the recorder holds a note the chat did not take: it then stays with its chat until it is sent or deleted.
    // The nearby chat keeps its notes with the stay they were for instead.
    let voiceNotSent: VoiceNoteNotSent | undefined;
    // Only where a note could be recorded now: nothing typed, attached or recorded here, and the chat takes voice notes
    $: loadKeptVoiceNote($keptVoiceNotes, draftLoaded && canRecordVoice && !voiceActive, voiceComposer);
    $: if ($proximitySessions) {
        keepVoiceNoteOfEndedStay();
        // The stay a note started alone is for gets its id once that stay has one (just after the space is joined).
        if (voiceForStay && voiceSessionId === undefined && room instanceof ProximityChatRoom) {
            voiceSessionId = room.currentSessionId;
        }
    }

    function keepVoiceNote(note: UnsentVoiceNote, notSent: VoiceNoteNotSent) {
        keptVoiceNotes.update((kept) => [...kept, { ...notSent, draftId, note }]);
    }

    // Back in the recorder, to send again or delete
    function loadKeptVoiceNote(kept: KeptVoiceNote[], free: boolean, composer: VoiceNoteComposer | undefined) {
        if (destroyed || !free || !composer?.canLoad()) return;
        const next = kept.find((one) => one.draftId === draftId);
        if (!next) return;
        keptVoiceNotes.update((all) => all.filter((one) => one !== next));
        if (next.stillToSend && !next.stillToSend()) return;
        composer.load(next.note);
        voiceNotSent = next;
        showUploadError(uploadFailureLine([next.note.file], [next.failure]), new Map());
    }

    function startVoiceNote() {
        voiceNotSent = undefined;
        voiceRestored = false;
        voiceSpaceGeneration = spaceGenerationOf(room);
        voiceSessionId = room instanceof ProximityChatRoom ? room.currentSessionId : undefined;
        voiceForStay = voiceSessionId !== undefined;
    }

    function keepVoiceNoteOfEndedStay(): boolean {
        if (voiceSpaceGeneration === spaceGenerationOf(room)) return false;
        // Left as is while it uploads: the send keeps it once it can't go, or a failed send leaves it to the next check.
        if (sendingVoice) return true;
        voiceSpaceGeneration = spaceGenerationOf(room);
        if (!voiceForStay) {
            // Someone came into range of a note recorded alone: it is now for them, and ends with their stay.
            voiceForStay = true;
            voiceSessionId = room instanceof ProximityChatRoom ? room.currentSessionId : undefined;
            return false;
        }
        if (!voiceActive || !voiceComposer || !(room instanceof ProximityChatRoom)) return false;
        keepVoiceNoteIn(room, voiceSessionId);
        return true;
    }

    /** Takes the note out of the recorder and keeps it as unsent in the stay it was for. */
    function keepVoiceNoteIn(proximityRoom: ProximityChatRoom, sessionId: string | undefined) {
        voiceComposer
            ?.takeNote()
            .then((note) => {
                if (note) proximityRoom.keepUnsentVoiceNote(sessionId, note);
            })
            .catch((error) => console.error(error));
    }

    /**
     * Sends a recorded note: to the uploader for the nearby chat, into the room for the others, like a file but with the
     * voice flag. Says whether it went; when it did not, the recorder keeps the note and the error line says how to retry.
     */
    async function sendVoiceNote(file: File, details: VoiceNoteDetails): Promise<boolean> {
        stopTypingNow();
        if (keepVoiceNoteOfEndedStay()) return false;
        // Asked again before a retry: saying it went takes it out of the recorder
        const tried = voiceNotSent;
        if (tried?.stillToSend && !tried.stillToSend()) {
            voiceNotSent = undefined;
            clearUploadError();
            if (tried.replyId && get(selectedChatMessageToReply)?.id === tried.replyId) unselectChatMessageToReply();
            return true;
        }
        const destination = captureSendDestination(room);
        const stayId = voiceSessionId;
        clearUploadError();
        const unshown = startSend();
        const sentAt = replyCounts();
        isUploading = true;
        sendingVoice = true;
        // The guest's chat is noted as it is sent: by the time it fails, it may be another one
        const target = destination.room;
        const stillToSend =
            target instanceof GuestBrickChatRoom
                ? tried?.stillToSend ?? target.sameChatCheck()
                : target instanceof MatrixChatRoom
                ? () => !target.voiceNoteArrived(file)
                : undefined;
        voiceNotSent = undefined;
        let reply: ChatMessage | undefined;
        try {
            if (destination.room instanceof ProximityChatRoom) {
                const proximityRoom = destination.room;
                reply = takeReply();
                const userToken = gameManager.getCurrentGameScene().connection?.userRoomToken;
                const uploaded = await uploadToUploader(file, userToken);
                if (!isSendDestinationOpen(destination)) {
                    // The conversation ended while uploading: kept in it as unsent, as when it ends while recording.
                    if (stayId !== undefined) destination.room.keepUnsentVoiceNote(stayId, { file, details });
                    else destination.room.addNotSentMessage("", [file.name], new Date());
                } else {
                    proximityRoom.quoting(reply, () =>
                        proximityRoom.sendMessage(
                            "",
                            "proximity",
                            true,
                            uploaded.location,
                            "file",
                            uploaded.type,
                            undefined,
                            uploaded.name,
                            undefined,
                            undefined,
                            details,
                            [uploaded.receipt]
                        )
                    );
                }
            } else if (destination.room instanceof MatrixChatRoom) {
                const sending = destination.room.sendVoiceNote(file, details);
                // The room read the picked reply as it was called: the note has it, the next message does not
                reply = takeReply();
                await sending;
            } else if (destination.room instanceof GuestBrickChatRoom) {
                await destination.room.sendVoiceNote(file, details);
            } else {
                return false;
            }
            analyticsClient.chatMessageSent(destination.room instanceof ProximityChatRoom ? "proximity" : "matrix");
            return true;
        } catch (error: unknown) {
            if (isSendDestinationOpen(destination)) giveReplyBack(reply ?? unshown, sentAt);
            console.error("Error sending a voice note:", error);
            if (
                destination.room instanceof ProximityChatRoom &&
                stayId !== undefined &&
                !isSendDestinationOpen(destination)
            ) {
                // Its stay ended while it uploaded, and the upload failed: kept there as unsent, to send another way.
                destination.room.keepUnsentVoiceNote(stayId, { file, details });
                return true;
            }
            const failure =
                error instanceof UploadFailure ? error : new UploadFailure("other", undefined, "unexpected-error");
            showUploadError(uploadFailureLine([file], [failure]), new Map());
            reportUploadFailure([failure], 1);
            if (!(destination.room instanceof ProximityChatRoom)) {
                // The box may be gone, and its recorder with it: the note then waits for its chat to be opened again
                const notSent = { failure, stillToSend, replyId: reply?.id };
                if (destroyed) keepVoiceNote({ file, details }, notSent);
                else voiceNotSent = notSent;
            }
            return false;
        } finally {
            sendingVoice = false;
            isUploading = false;
        }
    }

    function formatBytes(bytes: number) {
        if (bytes === 0) return "0 Bytes";
        const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
        const i = Math.floor(Math.log(bytes) / Math.log(1024));
        return (bytes / Math.pow(1024, i)).toFixed(2) + " " + sizes[i];
    }

    function focusin(event: FocusEvent) {
        event.stopImmediatePropagation();
        event.preventDefault();
        chatInputFocusStore.set(true);
    }
    function focusout(event: FocusEvent) {
        event.stopImmediatePropagation();
        event.preventDefault();
        chatInputFocusStore.set(false);
    }
</script>

{#if files.length > 0 || uploadError}
    <div class="w-full p-1">
        <!-- The error sits inside the tray, above the files it is about, and wraps instead of being cut off. -->
        <div class="flex flex-col gap-3 w-full rounded-lg pt-3 px-2.5 pb-2.5 bg-contrast/80">
            {#if uploadError}
                <div
                    class="upload-error flex items-start gap-2 text-[13px] leading-snug"
                    role="alert"
                    data-testid="chatUploadError"
                    transition:slide={{ duration: 150 }}
                >
                    <span class="upload-error-mark" aria-hidden="true">!</span>
                    <span class="flex-1 min-w-0 break-words">{uploadError}</span>
                    <button
                        class="upload-error-close"
                        aria-label={$LL.chat.fileAttachment.dismissError()}
                        on:click={clearUploadError}
                    >
                        <IconX font-size="14" />
                    </button>
                </div>
            {/if}
            {#if filesPreview.length > 0}
                <div class="flex flex-row gap-3.5 w-full overflow-visible no-scroll-bar">
                    {#each filesPreview as preview (preview.id)}
                        <div
                            class="relative content-center {preview.type.includes('image')
                                ? 'w-20'
                                : 'w-28'} h-20 rounded-[12px] {failedFiles.has(preview.id) ? 'upload-failed' : ''}"
                        >
                            <!-- On the top-right corner, partly outside the file, as in Discord. -->
                            <button
                                class="upload-remove {isUploading ? 'hidden' : ''}"
                                aria-label={$LL.chat.fileAttachment.removeFile({ name: preview.name })}
                                data-testid="chatUploadRemove"
                                on:click={() => deleteFile(preview.id)}
                                disabled={isUploading}
                            >
                                <IconX font-size="12" stroke-width="3" />
                            </button>
                            {#if preview.type.includes("image") && typeof preview.url === "string"}
                                <img
                                    draggable="false"
                                    class="w-full h-full object-cover rounded-[12px]"
                                    src={preview.url}
                                    alt={preview.name}
                                />
                            {:else}
                                <div
                                    title={preview.name}
                                    class="flex flex-col items-start overflow-hidden text-ellipsis justify-between p-0.5 bg-contrast/90 ring-1 ring-inset ring-white/15 h-full w-full text-xs rounded-[12px]"
                                >
                                    <span class="line-clamp-2 indent-3 text-xs">
                                        {preview.name}
                                    </span>
                                    <div class="rounded-[6px] bg-white/10 p-0.5 text-xxs m-0.5">
                                        {formatBytes(preview.size)}
                                    </div>
                                </div>
                            {/if}
                            {#if isUploading}
                                <div
                                    class="absolute inset-0 flex items-center justify-center bg-black/40 rounded-[12px]"
                                >
                                    <svg
                                        class="animate-spin h-5 w-5 text-white"
                                        xmlns="http://www.w3.org/2000/svg"
                                        fill="none"
                                        viewBox="0 0 24 24"
                                    >
                                        <circle
                                            class="opacity-25"
                                            cx="12"
                                            cy="12"
                                            r="10"
                                            stroke="currentColor"
                                            stroke-width="4"
                                        />
                                        <path
                                            class="opacity-75"
                                            fill="currentColor"
                                            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                                        />
                                    </svg>
                                </div>
                            {/if}
                        </div>
                    {/each}
                </div>
            {/if}
        </div>
    </div>
{/if}
<svelte:document on:selectionchange={keepCaret} />
<div
    class="message-bar flex w-full flex-none items-center border border-solid border-b-0 border-x-0 border-t-1 border-white/10 bg-contrast/50 relative"
    bind:this={messageBarRef}
>
    <!-- Above the field: who is typing, what the message replies to, then the preview of the link being typed. -->
    <div class="above-field flex flex-col gap-2 p-2 absolute top-0 -translate-y-full w-full pointer-events-none">
        <TypingUsers typingMembers={$typingMembers} />
        {#if $selectedChatMessageToReply !== null}
            <ReplyPreview message={$selectedChatMessageToReply} onClose={unselectChatMessageToReply} />
        {/if}
        {#if keyHeld}
            <KeyPasteStrip onClear={clearHeldKey} onApps={() => openAppsPage()} />
        {/if}
        <!-- A held key can be a link: no preview is asked for while it is held -->
        {#if !keyHeld}
            <ComposerLinkPreview {message} bind:closedLinks={closedLinkPreviews} />
        {/if}
    </div>
    <!-- Who can be mentioned, above the box while an @ is being typed -->
    {#if mentionListOpen && !voiceActive}
        <MentionList
            candidates={shownMentionCandidates}
            active={mentionActiveRow}
            heading={room instanceof ProximityChatRoom ? $LL.chat.mentions.listHeading() : undefined}
            personSubline={room instanceof ProximityChatRoom ? $LL.chat.mentions.personSubline() : undefined}
            onPick={pickMention}
            onHover={(index) => (mentionActiveRow = index)}
        />
    {/if}
    <!-- The field and its buttons give way to the recorder while a voice note is being made. -->
    <div class="contents" class:voice-hidden={voiceActive}>
        <MessageInput
            onKeyDown={sendMessageOrEscapeLine}
            onInput={onInputHandler}
            on:pasteFiles={handleFiles}
            {focusin}
            {focusout}
            bind:message
            bind:messageInput
            disabled={room instanceof ProximityChatRoom ? false : disabled}
            inputClass="message-input flex-grow !m-0 px-5 py-2.5 max-h-36 overflow-auto  h-full rounded-xl wa-searchbar block text-white placeholder:text-base border-light-purple border !bg-transparent resize-none border-none outline-none shadow-none focus:ring-0"
            dataText={inputHint ?? $LL.chat.enter()}
            dataTestid="messageInput"
        />
        {#if textOnly}
            <!-- Words only: nothing to attach -->
        {:else if room instanceof ProximityChatRoom}
            <input
                type="file"
                bind:this={fileInputElement}
                hidden
                multiple
                accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ods,.ppt,.pptx,.txt,.md,.csv,.json,.zip"
                on:change={(e) => {
                    if (fileInputElement?.files) {
                        handleFiles(new CustomEvent("files", { detail: fileInputElement.files }));
                        fileInputElement.value = "";
                    }
                }}
            />
        {:else}
            <input
                type="file"
                bind:this={fileInputElement}
                hidden
                multiple
                on:change={(e) => {
                    if (fileInputElement?.files) {
                        handleFiles(new CustomEvent("files", { detail: fileInputElement.files }));
                        fileInputElement.value = "";
                    }
                }}
            />
        {/if}
        {#if !textOnly}
            <button
                data-testid="quickFileAttachmentButton"
                class="p-0 m-0 h-11 w-11 flex items-center justify-center text-white hover:bg-white/10 rounded-none"
                class:disabled:opacity-30={room instanceof ProximityChatRoom}
                disabled={room instanceof ProximityChatRoom
                    ? !fileAttachementEnabled || isUploading
                    : !fileAttachementEnabled}
                on:click={() => fileInputElement?.click()}
                title={$LL.chat.fileAttachment.title()}
            >
                <IconPaperclip font-size={18} />
            </button>
        {/if}
        {#if gifPickerAvailable && !textOnly}
            <button
                data-testid="gifPickerButton"
                class="p-0 m-0 h-11 w-11 flex items-center justify-center text-white hover:bg-white/10 rounded-none {gifPickerOpen
                    ? 'bg-white/10'
                    : ''}"
                bind:this={gifButton}
                on:click={openCloseGifPicker}
                aria-pressed={gifPickerOpen}
                aria-haspopup="dialog"
                disabled={room instanceof ProximityChatRoom ? false : disabled}
                title={$LL.chat.gifPicker.title()}
                aria-label={$LL.chat.gifPicker.title()}
            >
                <IconGif font-size={20} />
            </button>
        {/if}
        <button
            data-testid="emojiPickerButton"
            class="p-0 m-0 h-11 w-11 flex items-center justify-center text-white hover:bg-white/10 rounded-none {emojiPickerOpen
                ? 'bg-white/10'
                : ''}"
            bind:this={emojiButton}
            on:click={openCloseEmojiPicker}
            aria-pressed={emojiPickerOpen}
        >
            <IconMoodSmile font-size={18} />
        </button>
    </div>
    <VoiceNoteComposer
        bind:this={voiceComposer}
        bind:active={voiceActive}
        onStart={startVoiceNote}
        canRecord={canRecordVoice}
        onSend={sendVoiceNote}
        onError={(text) => showUploadError(text)}
    />
    {#if !voiceActive && (!isEmptyMessage(message) || files.length !== 0)}
        <button
            data-testid="sendMessageButton"
            class="send-button disabled:opacity-30 disabled:!cursor-none text-white py-0 px-3 m-0 h-full rounded-none"
            disabled={isUploading}
            on:click={() => sendMessage(message).catch((error) => console.error(error))}
        >
            <IconSend />
        </button>
    {/if}
</div>

<style>
    /* The message field: a rounded field held off the chat's edges, its buttons round inside it. */
    .message-bar {
        width: auto;
        min-height: 52px;
        margin: 8px 16px 16px;
        padding: 0 6px 0 4px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.05);
    }
    /* Typing in the phone's chat sheet (#1136): the keyboard is up, so the field sits closer to it. With the keyboard
       down the 16px stays: in the installed app the sheet reaches the screen's bottom edge and the field must clear the
       home line. */
    @media (pointer: coarse) {
        :global(.chat-sheet) .message-bar:has(.message-input:focus) {
            margin-bottom: 4px;
        }
    }
    .message-bar > button {
        width: 40px;
        height: 40px;
        padding: 0;
        border-radius: 9999px;
        display: grid;
        place-items: center;
        flex: none;
    }
    /* The field and its buttons, wrapped so the recorder can take their place. */
    .voice-hidden {
        display: none;
    }
    .message-bar > .contents > button {
        width: 40px;
        height: 40px;
        padding: 0;
        border-radius: 9999px;
        display: grid;
        place-items: center;
        flex: none;
    }
    /* Send is the one filled button: the brand gradient, its icon white. */
    .message-bar > .send-button {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .above-field > :global(*) {
        pointer-events: auto;
    }
    .above-field > :global(.typing-users) {
        pointer-events: none;
    }
    .message-bar :global(.message-input) {
        padding: 14px 4px 14px 16px;
    }
    /* The hint stays on one line in a narrow chat, cut with an ellipsis rather than wrapped. */
    .message-bar :global(.message-input:empty::before) {
        display: block;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    /* Upload tray: one wrapped error line, and Discord-style remove buttons on the files' top-right corners. */
    .upload-error {
        color: #ffd3d9;
    }
    .upload-error-mark {
        flex: none;
        width: 16px;
        height: 16px;
        margin-top: 1px;
        border-radius: 9999px;
        background: #f05a6e;
        color: #fff;
        font-weight: 800;
        font-size: 11px;
        line-height: 1;
        display: grid;
        place-items: center;
    }
    .upload-error-close {
        position: relative;
        flex: none;
        width: 20px;
        height: 20px;
        margin: -2px -2px 0 0;
        padding: 0;
        display: grid;
        place-items: center;
        color: #a9a3c2;
        background: none;
        border-radius: 9999px;
    }
    .upload-error-close:hover {
        color: #fff;
    }
    .upload-failed {
        box-shadow: 0 0 0 2px #f05a6e;
    }
    .upload-remove {
        position: absolute;
        top: -8px;
        right: -8px;
        z-index: 1;
        width: 22px;
        height: 22px;
        padding: 0;
        border-radius: 9999px;
        display: grid;
        place-items: center;
        color: #fff;
        background: #2b2840;
        /* The ring in the tray's colour keeps the button apart from the photo under it. */
        box-shadow: 0 0 0 3px hsl(var(--contrast, 250 25% 9%)), inset 0 0 0 1px rgba(167, 139, 250, 0.3);
    }
    .upload-remove:hover {
        background: #3a3656;
    }
    /* A bigger target for fingers than the 22px it shows. */
    .upload-remove::before,
    .upload-error-close::before {
        content: "";
        position: absolute;
        inset: -8px;
    }
    .upload-remove:focus-visible,
    .upload-error-close:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .no-scroll-bar {
        max-width: calc(100% + 15px);
    }
    .no-scroll-bar::-webkit-scrollbar {
        display: none;
    }
    .no-scroll-bar {
        -ms-overflow-style: none;
        scrollbar-width: none;
    }
</style>
