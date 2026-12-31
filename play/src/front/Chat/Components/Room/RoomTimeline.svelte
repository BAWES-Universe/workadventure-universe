<script lang="ts" context="module">
    // One report a page load of how the chat stands once the keyboard has closed (see reportAfterKeyboard).
    let keyboardCloseReported = false;
</script>

<script lang="ts">
    import { afterUpdate, beforeUpdate, hasContext, onDestroy, onMount, setContext, tick } from "svelte";
    import * as Sentry from "@sentry/svelte";
    import { derived, get, readable, writable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import { openModal } from "svelte-modals";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import type { ChatMessage, ChatRoom, ChatRoomMembershipManagement } from "../../Connection/ChatConnection";
    import getCloseImg from "../../images/get-close.png";
    import { chatBackPeekStore, leaveChat } from "../../ChatBack";
    import { matrixSecurity } from "../../Connection/Matrix/MatrixSecurity";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { ProximityChatRoom } from "../../Connection/Proximity/ProximityChatRoom";
    import type {
        ProximitySession,
        ProximitySessionMarker,
        TimelineEntry,
    } from "../../Connection/Proximity/ProximitySessions";
    import {
        sessionOfStay,
        ROOM_MESSAGES_SESSION_ID,
        buildTimelineEntries,
    } from "../../Connection/Proximity/ProximitySessions";
    import { selectedProximitySessionStore } from "../../Stores/ProximitySessionStore";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { formatPeopleNames } from "../TopRow/TopRowSummary";
    import { availabilityFromNote, botChatClosed, botHeaderState, botIdFromChatId } from "../../Bots/BotChatStatus";
    import { botCallAccessCache, botHearsCache, botStatusCache } from "../../Bots/BotStatusStore";
    import CallButton from "../../Bricks/Call/CallButton.svelte";
    import CallBarHost from "../../Bricks/Call/CallBarHost.svelte";
    import { botCallStore, callBarInChatStore } from "../../Bricks/Call/CallStore";
    import { startCallWith } from "../../Bricks/Call/startCallWith";
    import { nextReplyLimitExpiry, shownReplyLimitIds } from "../../Bots/BotReplyLimit";
    import BotStatusNoteCard from "../Bots/BotStatusNoteCard.svelte";
    import BotReplyLimitCard from "../Bots/BotReplyLimitCard.svelte";
    import BotKeyRefusedCard from "../Bots/BotKeyRefusedCard.svelte";
    import VoiceDraftCard from "../Bots/VoiceDraftCard.svelte";
    import VoiceListeningRow from "../Bots/VoiceListeningRow.svelte";
    import TeachingInbox from "../../Bricks/Teaching/TeachingInbox.svelte";
    import BotAskCard from "../Bots/BotAskCard.svelte";
    import BotToolSignInCard from "../Bots/BotToolSignInCard.svelte";
    import { closeToolSignIn, isToolSignInClosed } from "../../Bots/BotToolSignIn";
    import BotGitHubAccessCard from "../Bots/BotGitHubAccessCard.svelte";
    import { closeGitHubAccess, isGitHubAccessClosed } from "../../Bots/BotGitHubAccess";
    import {
        askBarFits,
        chatAsks,
        closesSoon,
        isWaiting,
        nextAskChange,
        shownAskPosition,
        type BotAsk,
        type BotAskApp,
        type BotAskMeet,
        type BotAskTap,
    } from "../../Bots/BotAsk";
    import { chatSheetLayoutStore, chatSheetSnapStore } from "../../ChatSheetStore";
    import { cardToShow } from "../../Bots/BotVoiceDraft";
    import {
        PERSON_COLOUR_CONTEXT,
        NAME_BY_CHAT_ID_CONTEXT,
        WOKA_BY_CHAT_ID_CONTEXT,
        createColourByChatIdStore,
        createNameByChatIdStore,
        createWokaByChatIdStore,
        personColour,
    } from "../../Stores/ChatUserWokaStore";
    import type { PersonColourOf } from "../../Stores/ChatUserWokaStore";
    import { currentChatPeople } from "../../Stores/ChatPeopleLookup";
    import Avatar from "../Avatar.svelte";
    import { MatrixChatRoom } from "../../Connection/Matrix/MatrixChatRoom";
    import { openProfileRoomIdStore } from "../../Stores/PartnerProfileStore";
    import {
        openArtifactsListStore,
        openRoomDetailsIdStore,
        openSharedItemsStore,
    } from "../../Stores/ChatDetailsStore";
    import { chatCarriesItsCloseStore, chatSidebarWidthStore } from "../../ChatSidebarWidthStore";
    import { installStrayFileDropGuard, isFileDrag } from "../../../Utils/strayFileDropGuard";
    import { mapEditorToolbarInUseStore } from "../../../Stores/MapEditorStore";
    import { isTouchScreen, SETTLE_CHECKS_MS } from "../../../Utils/ViewportGuard";
    import { ARTIFACT_CHAT_CONTEXT, type ArtifactChatOf } from "../../../Artifacts/artifactChatContext";
    import { REPLY_CARDS_CONTEXT, type ReplyCardsActions } from "../../Bots/ReplyCards/replyCardsContext";
    import PrivateReplyNote from "../../Bots/PrivateReplyNote.svelte";
    import { STARTER_IDEAS, brickChatId } from "../../Bricks/Brick";
    import {
        APP_CONNECT,
        APP_OTHER,
        BRICK_APP_CARD,
        BRICK_NEW_JOB_CARD,
        BRICK_OFFER_CARD,
        BRICK_STARTERS_CARD,
        newJobTap,
        STARTER_APPS,
        STARTER_GOAL,
        STARTER_MAKE,
        OFFER_MAKE,
        brickAppCard,
        brickNewJobCard,
        brickHello,
        brickIdeaWords,
        brickIdeasCard,
        brickOfferCard,
        brickStartersCard,
    } from "../../Bricks/BrickHello";
    import { connectFromCard } from "../../Bricks/Apps/ChatConnect";
    import { connectApp } from "../../Bricks/Apps/ConnectApp";
    import { openAppsPage } from "../../Bricks/Apps/OpenApps";
    import { signInInPopup } from "../../Bricks/Apps/Reconnect";
    import { loadMyApps } from "../../Bricks/Apps/AppsStore";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { visitorInbox } from "../../Bricks/Teaching/visitor";
    import VisitorThanks from "../../Bricks/Teaching/VisitorThanks.svelte";
    import BrickMadeLinks from "../../Bricks/BrickMadeLinks.svelte";
    import BrickVisitNote from "../../Bricks/BrickVisitNote.svelte";
    import GuideOfferCard from "../../../Components/Guide/GuideOfferCard.svelte";
    import BrickPeople from "../../Bricks/BrickPeople.svelte";
    import FriendHello from "../../Bricks/FriendHello.svelte";
    import MeetRequests from "../../Bricks/MeetRequests.svelte";
    import { waitingMeetRequests } from "../../Bricks/MeetStores";
    import { friendsStore } from "../../Stores/FriendsStore";
    import type { PersonProfile } from "../../Bricks/Meet";
    import { openChatWithFriend, sayYesTo } from "../../Bricks/MeetActions";
    import BrickReportLine from "../../Bricks/BrickReportLine.svelte";
    import BrickSkillOfferCard from "../../Bricks/Skills/BrickSkillOfferCard.svelte";
    import { GuestBrickChatRoom } from "../../Bricks/GuestBrickChatRoom";
    import { PendingBrickChatRoom } from "../../Bricks/PendingBrickChat";
    import PendingBrickTitle from "../../Bricks/PendingBrickTitle.svelte";
    import GuestBrickSignIn from "../../Bricks/GuestBrickSignIn.svelte";
    import GuestBrickTitle from "../../Bricks/GuestBrickTitle.svelte";
    import {
        GUEST_BRICK_ID,
        GUEST_KEEP_CARD,
        GUEST_KEEP_YES,
        guestBrickCard,
        guestKeepCard,
        guestStarterWords,
        guestStartersCard,
    } from "../../Bricks/GuestBrick";
    import { guestChatCarrying } from "../../Bricks/GuestBrickCarry";
    import { drawnGuestChats } from "../../Bricks/GuestBrickMessages";
    import { retiredReviews } from "../../Bots/BotReview";
    import { bringGuestChatInto, guestBrickShownAt } from "../../Bricks/GuestBrickStore";
    import { brickChatLinks } from "../../Bricks/BrickChatLink";
    import KeySheetHost from "../../Bricks/Apps/KeySheetHost.svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { brickHelloMessage } from "../../Bricks/BrickHelloMessage";
    import {
        appCardKey,
        newJobCardKey,
        closeBrickCard,
        closedBrickCards,
        ideasCardKey,
        keepCardKey,
        offerCardKey,
        startersCardKey,
    } from "../../Bricks/ClosedBrickCards";
    import {
        loadMyBricksAfterPending,
        myBricksByChatId,
        myBricksStore,
        myTeamBricksStore,
        sharedBricksByChatId,
        formerBricksByChatId,
        withMyBrickNames,
        withMyBricks,
    } from "../../Bricks/MyBricksStore";
    import { someoneElseIn } from "../../Bricks/Team/Team";
    import { openDirectChatRoom } from "../../Utils";
    import BrickChatTabs from "../../Bricks/Team/BrickChatTabs.svelte";
    import TeamChatTitle from "../../Bricks/Team/TeamChatTitle.svelte";
    import { openingTeamChat, openTeamChat, teamChatBricks } from "../../Bricks/Team/TeamChatStore";
    import { openBrickChat } from "../../Bricks/BrickChat";
    import { openBrickPage } from "../../Bricks/Templates/OpenBrick";
    import BrickComputerBar from "../../Bricks/Computer/BrickComputerBar.svelte";
    import Message from "./Message.svelte";
    import { sentAt, withNotSent } from "./withNotSent";
    import StoppedBySpeechNote from "./StoppedBySpeechNote.svelte";
    import KeptQuietNote from "./KeptQuietNote.svelte";
    import {
        firstShowingIndex,
        keyboardClosed,
        listGrewTaller,
        placeAfterMove,
        stillPinnedToBottom,
    } from "./TimelinePin";
    import MessageInputBar from "./MessageInputBar.svelte";
    import DropPickedReply from "./DropPickedReply.svelte";
    import MessageSystem from "./MessageSystem.svelte";
    import CopiedPill from "./MessageActions/CopiedPill.svelte";
    import SessionDivider from "./Thread/SessionDivider.svelte";
    import ProximityThreadTitle from "./Thread/ProximityThreadTitle.svelte";
    import ProximityEndedFooter from "./Thread/ProximityEndedFooter.svelte";
    import { nearbyChatName } from "./Thread/nearbyTitle";
    import RoomMenu from "./RoomMenu/RoomMenu.svelte";
    import DirectChatTitle from "./DirectChat/DirectChatTitle.svelte";
    import PartnerProfilePanel from "./DirectChat/PartnerProfilePanel.svelte";
    import RoomDetailsPanel from "./Details/RoomDetailsPanel.svelte";
    import NearbyDetailsPanel from "./Details/NearbyDetailsPanel.svelte";
    import { endedConversation } from "./Details/NearbyConversation";
    import SharedPanel from "./Details/SharedPanel.svelte";
    import ArtifactsPanel from "./Details/ArtifactsPanel.svelte";
    import PinnedBar from "./Details/PinnedBar.svelte";
    import { DIRECT_PARTNER_CONTEXT, directPartnerStore, type DirectPartner } from "./DirectChat/DirectPartnerStore";
    import { dayLabel, messageRuns, runSenderKey } from "./MessageRuns";
    import { drawnFrom, drawnStart, screenfulCount, onDrawEveryMessage } from "./DrawnMessages";
    import { IconChevronLeft, IconChevronRight, IconLoader, IconLock, IconMailBox } from "@wa-icons";

    export let room: ChatRoom;

    // Messages show the sender's woka when their chat account has no picture (Matrix users).
    if (!hasContext(WOKA_BY_CHAT_ID_CONTEXT)) {
        setContext(
            WOKA_BY_CHAT_ID_CONTEXT,
            createWokaByChatIdStore(
                gameManager.getCurrentGameScene().userProviderMerger,
                withMyBricks(currentChatPeople()?.store)
            )
        );
    }
    // A direct chat names the other person as they go by in Universe (header and profile).
    if (!hasContext(NAME_BY_CHAT_ID_CONTEXT)) {
        setContext(
            NAME_BY_CHAT_ID_CONTEXT,
            withMyBrickNames(
                createNameByChatIdStore(
                    gameManager.getCurrentGameScene().userProviderMerger,
                    withMyBricks(currentChatPeople()?.store)
                )
            )
        );
    }

    // Cards inside messages (a bot's room) act on the other person of a direct chat.
    const partnerForCards = writable<DirectPartner | undefined>(undefined);
    setContext<Readable<DirectPartner | undefined>>(DIRECT_PARTNER_CONTEXT, partnerForCards);

    // An artifact card opens its artifact from the chat it is in, which the game's server checks: the bubble's space,
    // or the Matrix room of a direct chat. Asked when the card is tapped, since a bubble's space changes over time.
    setContext<ArtifactChatOf>(ARTIFACT_CHAT_CONTEXT, () => {
        if (room instanceof ProximityChatRoom) {
            const ref = room.currentSpaceName;
            return ref ? { kind: "nearby", ref } : undefined;
        }
        return room instanceof MatrixChatRoom && room.type === "direct" ? { kind: "dm", ref: room.id } : undefined;
    });

    // The cards of a Brick's reply act in this chat only: a direct chat, for the account it is open for, while that account is in it. A tap
    // sends plain words as the person and touches nothing in the message box (the draft, its files and a voice note stay).
    setContext<ReplyCardsActions>(REPLY_CARDS_CONTEXT, {
        accountId: () => (room instanceof MatrixChatRoom ? room.accountId() : null),
        usable: () => room instanceof MatrixChatRoom && room.type === "direct" && room.stillJoined(),
        send: (words, pick) =>
            room instanceof MatrixChatRoom
                ? room.sendMessageConfirmed(words, pick)
                : Promise.reject(new Error("no chat")),
        pickFiles: () => messageInputBarRef?.openFilePicker(),
        stopReview: (review, cardEventId) =>
            room instanceof MatrixChatRoom
                ? room.stopReview(review, cardEventId)
                : Promise.reject(new Error("no chat")),
        reviewedFile: (name, bytes, cardMessageId, sourceEventId) =>
            room instanceof MatrixChatRoom
                ? room.reviewedFile(name, bytes, cardMessageId, sourceEventId)
                : Promise.resolve(undefined),
        holdPicture: (reference) =>
            room instanceof MatrixChatRoom
                ? room.holdCardPicture(reference)
                : { url: Promise.resolve(undefined), release: () => undefined },
    });

    // In a direct chat and a proximity chat, each person's woka sits on their colour from People (header, profile,
    // messages). Group chats keep the plain circle.
    const showsPeopleColours = writable(false);
    const colourByChatId = createColourByChatIdStore(gameManager.getCurrentGameScene().userProviderMerger);
    setContext<Readable<PersonColourOf>>(
        PERSON_COLOUR_CONTEXT,
        derived([showsPeopleColours, colourByChatId], ([$showsPeopleColours, $colourByChatId]) =>
            $showsPeopleColours
                ? (chatId: string | undefined, name: string | undefined) => personColour($colourByChatId, chatId, name)
                : () => undefined
        )
    );

    let myChatID = localUserStore.getChatId();

    let messageListRef: HTMLDivElement;
    let messageListContentRef: HTMLUListElement;
    let autoScroll = true;
    // True while the reader is at the newest message (see TimelinePin). While it is, the list stays on the newest
    // message whatever changes size: a picture or GIF that finishes loading, older history coming in above, the sheet.
    let pinnedToBottom = true;
    let lastScrollTop = 0;
    // Messages can change height long after they are drawn (pictures, GIFs, link cards, reactions), and none of that
    // re-renders this list, so the sizes are watched instead.
    let resizeObserver: ResizeObserver | undefined;
    // Until when a smooth scroll to the bottom is still sliding (a smooth scroll lasts about this long).
    const SMOOTH_SCROLL_MS = 500;
    let smoothScrollUntil = 0;
    let newestMessageId: string | undefined;
    // My messages that were not sent and were drawn already: each brings the list down once, when it first shows
    const openedAt = Date.now();
    const shownNotSent = new WeakSet<ChatMessage>();
    let childListObserver: MutationObserver | undefined;
    // The list's own height at its last size change and the window's at its last resize, to see them grow (see
    // redrawList).
    let lastListHeight = 0;
    let lastWindowHeight = window.innerHeight;
    const touchScreen = isTouchScreen(window);
    let reportAfterRedraw = false;
    let redrawFrame: number | undefined;
    let redrawTimer: ReturnType<typeof setTimeout> | undefined;
    // Where the list was put back after the last redraw: if it has moved since, a scroll has drawn it again already.
    let placeAfterRedraw: number | undefined;
    // After the keyboard closes, once the page is back in place (ViewportGuard's last check), with a little margin.
    const REDRAW_AFTER_SETTLE_MS = SETTLE_CHECKS_MS[SETTLE_CHECKS_MS.length - 1] + 100;

    // Whether the browser keeps the reader's place by itself when something above changes height (scroll anchoring:
    // Chrome, Firefox, Edge, Safari 27). It does that inside its own scrolling, so a flick on a phone keeps gliding.
    // Older Safari doesn't: there the timeline keeps the place itself (readingPlace).
    const browserKeepsPlace = typeof CSS !== "undefined" && CSS.supports?.("overflow-anchor", "auto") === true;

    // Older Safari: the message the reader is looking at while scrolled up, and where it sits in the list's content.
    // When something above it changes height (a picture loading), the list moves by as much, so the reader stays on it.
    let readingPlace: { id: string; contentTop: number; scrollTop: number } | undefined;

    // The message showing at the top of the list just before the list is drawn again, and how far its bottom is from
    // the list's top (see holdPlaceAfterUpdate).
    let placeBeforeUpdate: { id: string; bottom: number } | undefined;

    let loadingMessagePromise: Promise<void> | undefined = undefined;

    let scrollTimer: ReturnType<typeof setTimeout>;
    let shouldDisplayLoader = false;
    // False until the chat's first messages are in and it sits at the bottom. Until then the list stays hidden
    // (it is still measured) behind a spinner, so the chat opens already filled instead of building up on screen.
    let initialLoadDone = false;

    let messageInputBarRef: MessageInputBar;

    const gameScene = gameManager.getCurrentGameScene();
    const chatRoomsEnableInAdmin = gameScene.room.isChatEnabled;
    const direction = document.documentElement.getAttribute("dir") || "ltr";

    $: messages = room?.messages;
    $: roomName = room?.name;
    $: isEncrypted = room.isEncrypted;
    $: proximityRoom = room instanceof ProximityChatRoom ? room : undefined;
    // What a voice bot hears this person say: above the message box, for them only (#1664)
    $: voiceDrafts = proximityRoom ? proximityRoom.voiceDrafts : readable([]);
    $: voiceDraftCard = cardToShow($voiceDrafts);
    // Words they were still saying when they sent a typed line: into the message box, as Edit does
    let voiceWordsSubscription: { unsubscribe(): void } | undefined;
    $: {
        voiceWordsSubscription?.unsubscribe();
        voiceWordsSubscription = proximityRoom?.voiceWordsForComposer.subscribe((words) =>
            messageInputBarRef?.putText(words)
        );
    }
    onDestroy(() => voiceWordsSubscription?.unsubscribe());
    onDestroy(() => callBarInChatStore.set(false));
    function editVoiceDraft(turnId: string) {
        const words = proximityRoom?.editVoiceDraft(turnId);
        if (words !== undefined) messageInputBarRef?.putText(words);
    }
    $: matrixRoom = room instanceof MatrixChatRoom ? room : undefined;
    // The Brick for guests (#1997): a chat this device keeps, drawn by the same timeline as every chat
    $: guestRoom = room instanceof GuestBrickChatRoom ? room : undefined;
    // What the Brick for guests takes now (plan v3): the same paperclip, GIFs and mic as every bot chat, where its server has them
    $: guestTakes = guestRoom ? guestRoom.takes : readable({ files: false, notes: false });
    $: guestBrick = guestRoom ? guestBrickCard($LL, 0) : undefined;
    // A Brick's chat that is still being made: its screen is the Brick's own, and holds what is written meanwhile
    $: pendingRoom = room instanceof PendingBrickChatRoom ? room : undefined;
    $: pendingBrick = pendingRoom ? pendingRoom.card : readable(undefined);
    // Words the screen was given back (the chat could not be made in time) go into the message box
    $: pendingTextBack = pendingRoom ? pendingRoom.textBack : readable(undefined);
    $: if (pendingRoom && $pendingTextBack !== undefined && messageInputBarRef) {
        const words = $pendingTextBack;
        pendingRoom.clearTextBack();
        messageInputBarRef.putText(words).catch((error: unknown) => console.error(error));
    }
    // What is typed and not sent goes to the real chat's box when it takes this screen's place
    $: pendingRoom?.readTypedFrom(() => messageInputBarRef?.currentText() ?? "");
    // Leaving the screen keeps what is typed and not sent: it is put back when the screen is shown again
    onDestroy(() => pendingRoom?.screenLeft());

    // Counts the chat objects shown here: a chat can be made again under the same id (its type found out later, or a new
    // map), and what is keyed on this is made again with it. A number, so the same chat set again changes nothing.
    let roomInstance = 0;
    let lastRoom: ChatRoom | undefined = room;
    $: if (room !== lastRoom) {
        lastRoom = room;
        roomInstance++;
    }
    // A direct chat knows who the other person is and where they are right now (header, menu, profile).
    $: directPartner = matrixRoom?.type === "direct" ? directPartnerStore(matrixRoom) : undefined;
    $: profileOpen = directPartner !== undefined && $openProfileRoomIdStore === room.id;
    // A group's details, and the page of what a chat shared over either, sit over the conversation like the profile.
    $: roomDetailsOpen = matrixRoom !== undefined && directPartner === undefined && $openRoomDetailsIdStore === room.id;
    $: nearbyDetailsOpen = proximityRoom !== undefined && $openRoomDetailsIdStore === room.id;
    // The nearby chat's details belong to one conversation: a new one starts on the conversation, not over it.
    $: nearbyJoinedAt = proximityRoom?.spaceJoinedAt;
    let seenNearbyJoinedAt: number | undefined;
    let nearbyJoinWatched = false;
    $: watchNearbyJoin($nearbyJoinedAt);
    // Any conversation starting after this timeline opened is a new one, even when there was none before.
    function watchNearbyJoin(joinedAt: number | undefined) {
        if (nearbyJoinWatched && joinedAt !== undefined && joinedAt !== seenNearbyJoinedAt) closeNearbyDetails();
        nearbyJoinWatched = true;
        seenNearbyJoinedAt = joinedAt;
    }
    $: nearbySpaceKind = proximityRoom?.spaceKind;
    $: nearbySpaceName = proximityRoom?.name;

    function closeNearbyDetails() {
        if (!proximityRoom) return;
        if (get(openRoomDetailsIdStore) === room.id) openRoomDetailsIdStore.set(undefined);
        if (get(openSharedItemsStore)?.roomId === room.id) openSharedItemsStore.set(undefined);
        if (get(openArtifactsListStore) === room.id) openArtifactsListStore.set(undefined);
    }
    $: artifactsOpen = (matrixRoom !== undefined || proximityRoom !== undefined) && $openArtifactsListStore === room.id;
    $: sharedOpen =
        (matrixRoom !== undefined || proximityRoom !== undefined) && $openSharedItemsStore?.roomId === room.id
            ? $openSharedItemsStore
            : undefined;
    $: showsPeopleColours.set(directPartner !== undefined || proximityRoom !== undefined);
    $: partnerForCards.set(directPartner ? $directPartner : undefined);
    $: roomMembers = matrixRoom ? matrixRoom.members : readable([]);
    $: memberCount = $roomMembers.length;
    // The proximity chat is one timeline across every stay. The thread shows one stay at a time: the live one,
    // or an ended one from the list (read-only). With no stay selected, the whole timeline shows with dividers,
    // as it always did. Other rooms have no session markers.
    $: spaceJoinedAt = proximityRoom ? proximityRoom.spaceJoinedAt : readable(undefined);
    $: sessions = proximityRoom ? proximityRoom.sessions : readable([] as ProximitySession<ChatMessage>[]);
    $: shownSession = proximityRoom
        ? $selectedProximitySessionStore !== undefined
            ? sessionOfStay($sessions, $selectedProximitySessionStore)
            : undefined
        : undefined;
    $: liveSession = proximityRoom ? $sessions.find((session) => session.isLive) : undefined;
    // An ended conversation's lists are named after it (#1615), the live chat's after the chat. Kept below `sessions`:
    // Svelte would otherwise run `shownSession` before `sessions` is set.
    $: endedNearby = endedConversation(shownSession, (names) =>
        formatPeopleNames(names, { two: $LL.chat.topRow.twoNames, more: $LL.chat.topRow.moreNames })
    );
    $: nearbyName =
        endedNearby?.title ??
        (proximityRoom && $nearbySpaceKind ? nearbyChatName($nearbySpaceKind, $nearbySpaceName ?? "", $LL) : undefined);
    $: isEnded = shownSession !== undefined && !shownSession.isLive;
    $: isRoomMessages = shownSession?.id === ROOM_MESSAGES_SESSION_ID;
    // What a bot heard in a voice note is shown inside that note's bubble: its notice is no message of the chat, so it
    // takes no place in a run (the bot's answer after it keeps its name and picture).
    // The chat a guest brought along when they signed in is drawn as the lines it holds, then the Brick's welcome (#1997)
    // A Matrix chat also draws my messages that were not sent, each where it was sent
    $: notSentMessages = matrixRoom ? matrixRoom.notSentMessages : readable([] as readonly ChatMessage[]);
    $: allMessages = matrixRoom
        ? derived([messages, notSentMessages], ([$listed, $notSent]) => withNotSent($listed, $notSent))
        : messages;
    $: drawnStore = drawnGuestChats(allMessages, LL, () => gameManager.getPlayerName());
    $: drawnMessages = $drawnStore;
    // The card that counted a long file review leaves the chat once its finished card is there
    $: retiredStore = retiredReviews(drawnMessages);
    $: retired = $retiredStore;
    $: timelineEntries = (
        shownSession
            ? (shownSession.entries as TimelineEntry<ChatMessage & { session?: ProximitySessionMarker }>[])
            : buildTimelineEntries(
                  drawnMessages as (ChatMessage & { session?: ProximitySessionMarker })[],
                  $spaceJoinedAt
              )
    ).filter(
        (entry) =>
            !entry.message.transcriptNotice &&
            !entry.message.toolSignIn &&
            !entry.message.githubAccess &&
            !retired.has(entry.message.id)
    );
    function isNoticeEntry(entry: TimelineEntry<ChatMessage & { session?: ProximitySessionMarker }>): boolean {
        return (
            ((entry.role === "start" || entry.role === "resume") && entry.message.session !== undefined) ||
            entry.message.type === "outcoming" ||
            entry.message.type === "incoming"
        );
    }
    // Runs. Dividers and notices (someone joining) end a run.
    $: runs = messageRuns(
        timelineEntries.map((entry) => {
            const message = entry.message;
            const isNotice = isNoticeEntry(entry);
            return {
                id: message.id,
                date: message.date,
                senderKey: isNotice ? undefined : message.isMyMessage ? "me" : runSenderKey(message.sender),
                isReply: message.quotedMessage !== undefined,
                spoken: message.spoken === true,
            };
        })
    );
    // Notices keep the spacing they had before the run labels: room above them after a message (the message row used
    // to end with its own), and nothing added below them.
    $: noticeFlags = timelineEntries.map(isNoticeEntry);
    // A long chat opens on its newest messages (#1591): drawing every message it holds before the first frame took most
    // of a second. What fills the screen is drawn first; the older messages it holds are drawn as the reader scrolls up
    // to them, before any page is asked of the server. The oldest message drawn, or undefined once all are.
    let drawnFromId: string | undefined;
    let firstDrawDone = false;
    // Another stay shown: its own newest messages are drawn first, not every one it holds
    let drawnForStay: string | undefined = undefined;
    $: if (shownSession?.id !== drawnForStay) {
        drawnForStay = shownSession?.id;
        firstDrawDone = false;
        drawnFromId = undefined;
    }
    // A counting card that left was the oldest drawn: drawing starts at the one after it, not back at the top
    $: if (drawnFromId !== undefined && retired.has(drawnFromId)) {
        drawnFromId = drawnMessages[drawnMessages.findIndex((message) => message.id === drawnFromId) + 1]?.id;
    }
    $: entryIds = timelineEntries.map((entry) => entry.message.id);
    $: if (!firstDrawDone && entryIds.length > 0) {
        firstDrawDone = true;
        drawnFromId = drawnFrom(entryIds, undefined, screenfulCount(window.innerHeight));
    }
    $: firstDrawnIndex = drawnStart(entryIds, drawnFromId);
    $: drawnEntries = firstDrawnIndex > 0 ? timelineEntries.slice(firstDrawnIndex) : timelineEntries;

    // Draws `count` more of the older messages the chat holds, above those drawn.
    async function drawMore(count: number): Promise<void> {
        if (drawnFromId === undefined) return;
        drawnFromId = drawnFrom(entryIds, drawnFromId, count);
        await tick();
    }

    async function drawEveryMessage(): Promise<void> {
        if (drawnFromId === undefined) return;
        drawnFromId = undefined;
        await tick();
    }
    const stopDrawingOnRequest = onDrawEveryMessage(drawEveryMessage);
    $: endedTitle = shownSession
        ? isRoomMessages
            ? $LL.chat.session.roomMessages()
            : shownSession.isArea
            ? shownSession.label
            : $LL.chat.proximity()
        : "";
    $: endedSubtitle = (() => {
        if (!shownSession) return "";
        if (isRoomMessages) return $LL.chat.session.roomMessagesHint();
        const parts: string[] = [];
        if (!shownSession.isArea) {
            const names = formatPeopleNames(shownSession.participants, {
                two: $LL.chat.topRow.twoNames,
                more: $LL.chat.topRow.moreNames,
            });
            if (names) parts.push($LL.chat.thread.withPeople({ names }));
        }
        if (shownSession.endedAt) {
            const time = new Date(shownSession.endedAt).toLocaleTimeString($locale, {
                hour: "2-digit",
                minute: "2-digit",
            });
            parts.push($LL.chat.session.endedAt({ time }));
        }
        return parts.join($LL.chat.topRow.separator());
    })();
    // Someone walked up while you were reading an ended stay: your view stays, a small notice offers the live one.
    $: liveElsewhere = isEnded && liveSession !== undefined;
    $: liveNotice = liveSession
        ? liveSession.isArea
            ? $LL.chat.session.liveNowArea({ name: liveSession.label })
            : $LL.chat.session.liveNow({
                  names: formatPeopleNames(liveSession.participants, {
                      two: $LL.chat.topRow.twoNames,
                      more: $LL.chat.topRow.moreNames,
                  }),
              })
        : "";
    $: isEmptyProximityView = shownSession !== undefined && shownSession.messages.length === 0;
    // The proximity chat is in memory: it has nothing to wait for and keeps its own empty states.
    $: isLoadingMessages = room?.isLoadingMessages ?? readable(false);
    $: firstFillPending = !proximityRoom && !initialLoadDone;
    $: showLoading = !proximityRoom && (!initialLoadDone || ($isLoadingMessages && $messages.length === 0));

    function saySignInBlocked() {
        warningMessageStore.addWarningMessage($LL.warning.card.signInBlockedDetail(), {
            title: $LL.warning.card.signInBlocked(),
            icon: "signIn",
            stays: true,
        });
    }

    // A direct chat with a bot shows the bot's state under its name and in the message box. The state comes from the bot
    // server. The bot's account being out of the room does not mean it was deleted: it also leaves when it declines an
    // invite (resting, not ready, no access). So the chat closes only when the state, or the bot's own goodbye note, says
    // it is gone.
    $: members = "members" in room ? (room as ChatRoom & ChatRoomMembershipManagement).members : readable([]);
    $: partner = room.type === "direct" ? $members.find((member) => member.id !== myChatID) : undefined;
    $: partnerBotId = botIdFromChatId(partner?.id);
    // Friends through "Ask to meet": their chat starts with the words that asked
    $: helloFriend =
        partner && $friendsStore.status !== "signedOut"
            ? $friendsStore.list?.friends.find((friend) => friend.chatId === partner.id && friend.hello)
            : undefined;
    $: olderMessages = room.hasPreviousMessage;
    $: friendUuids = new Set(
        $friendsStore.status === "signedOut" ? [] : $friendsStore.list?.friends.map((friend) => friend.uuid) ?? []
    );
    $: partnerMembership = partner?.membership ?? readable(undefined);
    $: botLeft = partnerBotId !== undefined && $partnerMembership === "leave";
    $: botAvailability = partnerBotId ? botStatusCache.store(partnerBotId) : readable(undefined);
    // The mic shows in a bot's chat only when that bot can hear the note
    $: botHears = partnerBotId ? botHearsCache.store(partnerBotId) : readable(false);
    // Call: Orbit's rule says yes and the bot has a voice (#2004). The button is not drawn at all otherwise.
    $: canCall = partnerBotId ? botCallAccessCache.store(partnerBotId) : readable(false);
    $: callHere = !!$botCallStore && partnerBotId !== undefined && $botCallStore.botId === partnerBotId;
    // The profile, details, shared items and artifacts pages sit over the conversation and hide the call bar with it, so
    // then the floating bar carries the call (unless the person is peeking back at the conversation)
    $: panelOverConversation =
        ((profileOpen && matrixRoom && $directPartner) ||
            roomDetailsOpen ||
            nearbyDetailsOpen ||
            sharedOpen ||
            artifactsOpen) &&
        $chatBackPeekStore !== "conversation";
    $: callBarInChatStore.set(callHere && !panelOverConversation);
    $: roomPicture = room.pictureStore;
    $: botState = partnerBotId ? $botAvailability : undefined;
    $: botClosed = botChatClosed(botState);
    $: lastBotMessage = partnerBotId ? [...$messages].reverse().find((message) => !message.isMyMessage) : undefined;
    $: lastBotNote = lastBotMessage?.botStatus;
    // One reply limit card per bot (#1159): the newest, and only until its time is up. The clock moves on when the next
    // card runs out, so it goes away then even when nothing new is said.
    let replyLimitNow = Date.now();
    let replyLimitTimer: ReturnType<typeof setTimeout> | undefined;
    $: shownReplyLimits = shownReplyLimitIds($messages, replyLimitNow);
    $: wakeAtReplyLimitExpiry(nextReplyLimitExpiry($messages, replyLimitNow));
    function wakeAtReplyLimitExpiry(expiry: number | undefined) {
        clearTimeout(replyLimitTimer);
        replyLimitTimer = undefined;
        if (expiry === undefined) return;
        replyLimitTimer = setTimeout(tickReplyLimitClock, Math.min(expiry - Date.now() + 50, 2 ** 31 - 1));
    }
    function tickReplyLimitClock() {
        replyLimitNow = Date.now();
    }
    // A note saying the bot is resting, not ready or gone updates the header at once, unless a lookup that started after
    // the note was written knows better.
    $: lastNoteAvailability = lastBotNote ? availabilityFromNote(lastBotNote.state) : undefined;
    $: noteWrittenAt = lastBotMessage?.botStatusAt ?? lastBotMessage?.date?.getTime();
    $: if (partnerBotId && lastNoteAvailability && noteWrittenAt !== undefined) {
        botStatusCache.learn(partnerBotId, lastNoteAvailability, noteWrittenAt);
    }
    $: shownBotState = botHeaderState(botState, lastBotNote?.state);
    // Cards the bot asks one answer with (#1657), in a direct message with a bot. The oldest waiting card is pinned above the
    // message box until it is answered, closed or runs out; the chat keeps the ones that ended, where they were asked.
    // And in nearby chat (#1658), where a bot shows the card to the person who asked and nobody else.
    // The newest Reconnect card a bot showed this person (#1819), pinned above the message box until they close it. A
    // direct message keeps its cards in the chat: the card checks with Orbit that the sign-in is still lost before it shows.
    let signInClosedCount = 0;
    // Each bot has its newest word only (an empty one is the bot taking its card back); of those, the newest one that was not closed.
    $: dockedSignIn = (() => {
        void signInClosedCount;
        const newestOfBot = new Map<string, ChatMessage>();
        for (const message of $messages ?? []) {
            if (!message.toolSignIn) continue;
            // Deleted first, so the map keeps the bots in the order of their newest word
            newestOfBot.delete(message.toolSignIn.botId);
            newestOfBot.set(message.toolSignIn.botId, message);
        }
        const open = [...newestOfBot.values()].filter(
            (message) => (message.toolSignIn?.lost.length ?? 0) > 0 && !isToolSignInClosed(message.id)
        );
        return open.length > 0 ? open[open.length - 1] : undefined;
    })();
    // The newest GitHub card a Brick showed its owner (permission card, mock approved 7 Dec 2026), pinned above the message box
    // until they close it or it is done. Each bot has its newest card only; the card asks Orbit where the repository stands first.
    let gitHubClosedCount = 0;
    $: dockedGitHub = (() => {
        void gitHubClosedCount;
        const newestOfBot = new Map<string, ChatMessage>();
        for (const message of $messages ?? []) {
            if (!message.githubAccess) continue;
            newestOfBot.delete(message.githubAccess.botId);
            newestOfBot.set(message.githubAccess.botId, message);
        }
        const open = [...newestOfBot.values()].filter((message) => !isGitHubAccessClosed(message.id));
        return open.length > 0 ? open[open.length - 1] : undefined;
    })();
    $: askStore = (partnerBotId || proximityRoom) && messages ? chatAsks(messages) : readable([]);
    let askNow = Date.now();
    let askTimer: ReturnType<typeof setTimeout> | undefined;
    $: waitingAsks = $askStore.filter((entry) => isWaiting(entry.ask, askNow));
    $: askById = new Map($askStore.map((entry) => [entry.message.id, entry.ask]));
    $: wakeAtAskChange(
        nextAskChange(
            $askStore.map((entry) => entry.ask),
            askNow
        )
    );
    function tickAskClock() {
        askNow = Date.now();
    }
    function wakeAtAskChange(at: number | undefined) {
        clearTimeout(askTimer);
        askTimer = undefined;
        if (at === undefined) return;
        askTimer = setTimeout(tickAskClock, Math.min(at - Date.now() + 50, 2 ** 31 - 1));
    }
    // Which waiting card is on show: the oldest, unless the person paged to another
    let pagedToAskId: string | undefined;
    $: shownAskIndex = shownAskPosition(
        waitingAsks.map((entry) => entry.message.id),
        pagedToAskId
    );
    $: shownAsk = waitingAsks[shownAskIndex];
    $: queuedSoonIndex = waitingAsks.findIndex((entry, i) => i !== shownAskIndex && closesSoon(entry.ask, askNow));
    $: askCompact = askBarFits($chatSheetLayoutStore, $chatSheetSnapStore);
    // "What {brick} may do with {app}" on a card of an App action: only on the viewer's own Brick (game "Ask, Do, Ignore")
    $: ownBrickIds = new Set(($myBricksStore ?? []).map((brick) => brick.id));
    function appLinkOf(ask: BotAsk, own: Set<string>): ((app: BotAskApp) => void) | undefined {
        if (!ask.app || !own.has(ask.app.botId)) return undefined;
        return (app) => openAppsPage({ brick: { botId: app.botId, serverId: app.serverId } });
    }
    /** "Ask to meet" under a profile: the person's own words, saying who is meant. The Brick shows the send card. */
    async function askToMeet(person: PersonProfile): Promise<void> {
        await matrixRoom?.sendMeet($LL.chat.meet.askToMeetName({ name: person.name }), {
            uuid: person.uuid,
            name: person.name,
        });
    }
    /** Save on the send card: the new words go as the person's own message, and the Brick shows a card with exactly them. */
    async function editMeet(meet: BotAskMeet): Promise<boolean> {
        if (!matrixRoom) return false;
        try {
            await matrixRoom.sendMeet($LL.chat.meet.changeNote({ name: meet.name, hello: meet.hello }), meet);
            return true;
        } catch (error) {
            console.error("Could not send the new note", error);
            return false;
        }
    }
    function messageFriend(person: { uuid: string }): void {
        openChatWithFriend(person.uuid).catch((error) => console.error("Could not open the chat", error));
    }
    async function tapAsk(ask: BotAsk, tap: BotAskTap): Promise<boolean> {
        if (!room.answerBotAsk) return false;
        try {
            await room.answerBotAsk(ask, tap);
            return true;
        } catch (error) {
            console.error("Could not send the answer to a bot's card", error);
            return false;
        }
    }
    // The person's own Brick (#1995). While its chat is empty the game shows its hello as its first words, with the
    // ways to start on the question card above the message box. Its fixed "what I can do" answer has its ideas there
    // while it is the newest message. All of it is the game's own words: nothing is sent until the person taps or writes.
    $: ownBrick = partner ? $myBricksByChatId.get(partner.id) : pendingRoom ? $pendingBrick : guestBrick;
    // A shared Brick's own chat says that only the person can see it, unless somebody else was brought into it; one they
    // are no longer in says that it is over
    $: someoneElse = someoneElseIn($members, [myChatID, partner?.id]);
    $: teamNote =
        partner &&
        !$someoneElse &&
        ($sharedBricksByChatId.has(partner.id) || (ownBrick && $myTeamBricksStore.ownShared.has(ownBrick.id)))
            ? $LL.chat.brick.team.onlyYouSee()
            : undefined;
    // A shared Brick's two chats (step 2): the person's own with it, and the team chat everyone in it reads
    $: teamBrick = matrixRoom ? $teamChatBricks.get(matrixRoom.id) : undefined;
    $: sharedChatBrickId =
        partner &&
        partnerBotId &&
        ($sharedBricksByChatId.has(partner.id) || $myTeamBricksStore.ownShared.has(partnerBotId))
            ? partnerBotId
            : undefined;
    function showOwnChat() {
        if (teamBrick) openBrickChat(teamBrick.id).catch((error) => console.error(error));
    }
    function showTeamChat() {
        if (sharedChatBrickId) openTeamChat(sharedChatBrickId).catch((error) => console.error(error));
    }
    $: formerBrick = partner ? $formerBricksByChatId.get(partner.id) : undefined;
    $: brickAnswers = botState !== "resting" && botState !== "unready" && !botClosed;
    // A chat that is being brought along from the guest's time says its own words: the hello waits for them
    $: brickChatEmpty =
        ownBrick !== undefined &&
        (matrixRoom !== undefined || guestRoom !== undefined || pendingRoom !== undefined) &&
        !showLoading &&
        // What is written while the chat is made is faded under the hello, which stays above it until the chat takes over
        ($messages.length === 0 || pendingRoom !== undefined) &&
        !$guestChatCarrying;
    // The first time the chat with the person's own Brick is open, the chat they had as a guest is brought into it (#1997)
    $: if (partner && ownBrick && matrixRoom && !showLoading) bringGuestChatInto(ownBrick.id);
    let shownHello: { key: string; message: ChatMessage } | undefined;
    $: showBrickHello(
        brickChatEmpty && ownBrick && (partner || guestRoom || pendingRoom)
            ? {
                  key: `${room.id}|${ownBrick.id}|${ownBrick.name}|${ownBrick.hello ?? ""}|${$locale}`,
                  make: () =>
                      brickHelloMessage(
                          room.id,
                          ownBrick,
                          partner?.id ??
                              (pendingRoom ? brickChatId(ownBrick.id, myChatID) ?? ownBrick.id : GUEST_BRICK_ID),
                          // A guest's hello is the game's own words for someone it does not know yet
                          guestRoom
                              ? $LL.chat.brick.guest.hello()
                              : brickHello(ownBrick.name, $LL, gameManager.getPlayerName(), ownBrick.hello),
                          new Date()
                      ),
              }
            : undefined
    );
    // The hello keeps the time the chat was opened at: it is made once for a chat, a Brick and a language
    function showBrickHello(hello: { key: string; make: () => ChatMessage } | undefined) {
        if (!hello) shownHello = undefined;
        else if (shownHello?.key !== hello.key) shownHello = { key: hello.key, message: hello.make() };
    }
    const noneDeleted = readable(false);
    $: thanksInbox = visitorInbox(
        matrixRoom && !botClosed && !botLeft && !ownBrick && matrixRoom.stillJoined() ? partnerBotId : undefined,
        $messages
    );
    $: newestMessage = $messages.length > 0 ? $messages[$messages.length - 1] : undefined;
    // A deleted message drives no card: its ideas or suggestion went with it
    $: newestDeletedStore = newestMessage?.isDeleted ?? noneDeleted;
    $: newestLive = newestMessage && !$newestDeletedStore ? newestMessage : undefined;
    $: brickCardKey =
        !ownBrick || (pendingRoom && $messages.length > 0)
            ? undefined
            : shownHello
            ? // A guest's chat is empty again after it expires: its starters come back with each visit to the page, not for good
              startersCardKey(guestRoom ? `${room.id}:${guestBrickShownAt}` : room.id)
            : guestRoom
            ? newestLive?.guestKeep
                ? keepCardKey(newestLive.id)
                : undefined
            : newestLive?.brickIdeas
            ? ideasCardKey(newestLive.id)
            : newestLive?.brickOffer
            ? offerCardKey(newestLive.id)
            : newestLive?.appOffer
            ? appCardKey(newestLive.id)
            : newestLive?.newJobOffer
            ? newJobCardKey(newestLive.id)
            : undefined;
    // A Brick's suggestion (#1996) is a card only while it is the newest message: once the person wrote on, tapped
    // or closed it, its question stays in the chat as the Brick's words.
    $: shownOffer = newestLive?.brickOffer && brickCardKey === offerCardKey(newestLive.id) ? newestLive : undefined;
    // A Brick's offer to connect an App (#2001) is a card the same way: only while it is the newest message
    $: shownApp = newestLive?.appOffer && brickCardKey === appCardKey(newestLive.id) ? newestLive : undefined;
    // "Start a new job", after an answer that says Orbit would not carry a job on (finding 6): the same way again
    $: shownNewJob = newestLive?.newJobOffer && brickCardKey === newJobCardKey(newestLive.id) ? newestLive : undefined;
    $: brickCard =
        brickCardKey === undefined || !brickAnswers || shownAsk || $closedBrickCards.has(brickCardKey)
            ? undefined
            : shownHello
            ? guestRoom
                ? guestStartersCard($LL)
                : brickStartersCard($LL)
            : guestRoom
            ? guestKeepCard($LL)
            : shownOffer?.brickOffer
            ? brickOfferCard(shownOffer.brickOffer, $LL)
            : shownApp?.appOffer
            ? brickAppCard(shownApp.appOffer, $LL)
            : shownNewJob?.newJobOffer
            ? brickNewJobCard(shownNewJob.newJobOffer, $LL)
            : brickIdeasCard($LL);
    // The App being connected from the card: the card stays, and a second tap does nothing, until it ends
    let connectingApp = false;
    // A Brick the Brick just made (#1996) is in Chats at once: the list is read again when an answer names one this
    // device does not know yet.
    $: newestMade = newestMessage?.brickMade ?? [];
    $: if (newestMade.some((made) => !($myBricksStore ?? []).some((brick) => brick.id === made.id))) {
        readBricksOnceFor(newestMessage?.id);
    }
    let bricksReadFor: string | undefined;
    function readBricksOnceFor(messageId: string | undefined) {
        if (!messageId || bricksReadFor === messageId) return;
        bricksReadFor = messageId;
        // A read already out may have started before the Brick was made: this one starts after it, and the message counts as
        // read only when that read listed the Bricks (when it could not, the next change asks again)
        loadMyBricksAfterPending()
            .then((listed) => {
                if (!listed && bricksReadFor === messageId) bricksReadFor = undefined;
            })
            .catch((error) => {
                console.error(error);
                if (bricksReadFor === messageId) bricksReadFor = undefined;
            });
    }
    async function tapBrickCard(card: BotAsk, tap: BotAskTap): Promise<boolean> {
        if (tap.action === "close") {
            if (brickCardKey) closeBrickCard(brickCardKey);
            return true;
        }
        if (guestRoom && tap.action === "pick") return tapGuestCard(card, tap.choices);
        if (pendingRoom && tap.action === "pick") return tapPendingCard(card, tap.choices);
        if (tap.action !== "pick" || !matrixRoom) return false;
        try {
            if (card.id === BRICK_APP_CARD) return tapAppCard(tap.choices[0]);
            if (card.id === BRICK_NEW_JOB_CARD) {
                const job = shownNewJob?.newJobOffer;
                // The card that was tapped: a message that arrives meanwhile changes brickCardKey, not which card closes
                const tappedKey = brickCardKey;
                const what = newJobTap(job, tap.choices[0]);
                if (!job || !tappedKey || !what) return false;
                if (what === "close") {
                    // "Not now": nothing is sent and nothing starts; the card closes and the running job goes on
                    closeBrickCard(tappedKey);
                    return true;
                }
                // The person's own words, carrying the job's title: the Brick starts THAT job afresh, with a key of its own
                await matrixRoom.sendNewJob($LL.chat.brick.newJobCard.start(), job);
                closeBrickCard(tappedKey);
                return true;
            }
            if (card.id === BRICK_OFFER_CARD) {
                const offer = shownOffer?.brickOffer;
                // The card that was tapped: a message that arrives meanwhile changes brickCardKey, not which card closes
                const tappedKey = brickCardKey;
                if (!offer || !ownBrick || !tappedKey) return false;
                if (tap.choices[0] === OFFER_MAKE) {
                    // The person's own words, carrying the Brick the card described: it is made without the AI
                    await matrixRoom.sendBrickMake($LL.chat.brick.offerMake({ name: offer.name }), offer);
                } else {
                    // Kept with their account, so the topic is not suggested again anywhere
                    await botApiService.declineBrickOffer(ownBrick.id, offer.topic);
                }
                closeBrickCard(tappedKey);
                return true;
            }
            if (card.id === BRICK_STARTERS_CARD) {
                if (tap.choices[0] === STARTER_APPS) {
                    // Nothing is sent: the Apps page opens, to connect and to choose which Bricks use what
                    openAppsPage();
                    return true;
                }
                if (tap.choices[0] === STARTER_GOAL) {
                    // Plain words from the person: the Brick asks what the goal is, and nothing is set until they say it
                    matrixRoom.sendMessage($LL.chat.brick.giveGoalAsk());
                    return true;
                }
                if (tap.choices[0] === STARTER_MAKE) {
                    // Plain words from the person: the Brick asks what the new one is for, and makes it
                    matrixRoom.sendMessage($LL.chat.brick.makeAnotherAsk());
                    return true;
                }
                // The person's own words, marked as this starter: the Brick answers it with its fixed ideas
                await matrixRoom.sendStarter($LL.chat.brick.whatCanYouDo(), STARTER_IDEAS);
                return true;
            }
            const words = brickIdeaWords(tap.choices[0] ?? "", $LL);
            if (!words) return false;
            matrixRoom.sendMessage(words);
            return true;
        } catch (error) {
            console.error("Could not send a Brick's starter", error);
            return false;
        }
    }
    // A tap on a Brick's offer to connect an App (#2001). Called straight from the tap: the App's sign-in window opens in
    // the same tap, before anything is awaited, so the browser does not block it.
    function tapAppCard(choice: string | undefined): boolean | Promise<boolean> {
        const offer = shownApp?.appOffer;
        const tappedKey = brickCardKey;
        if (!offer || !ownBrick || !tappedKey || !matrixRoom) return false;
        const brickId = ownBrick.id;
        const room = matrixRoom;
        if (choice === APP_OTHER) {
            // Another kind of the same thing: the Apps page opens with the search already filled in
            openAppsPage({ search: offer.other?.search });
            closeBrickCard(tappedKey);
            return true;
        }
        if (choice !== APP_CONNECT) {
            // "Not now": kept with their account when the Brick offered it, so it is not offered again anywhere. One they
            // asked for by name was never offered, so there is nothing to keep.
            closeBrickCard(tappedKey);
            if (!offer.asked) {
                botApiService
                    .declineBrickOffer(brickId, offer.topic)
                    .catch((error) => console.warn("Could not keep Not now", error));
            }
            return true;
        }
        if (connectingApp) return true;
        connectingApp = true;
        const text = $LL.chat.brick.appCard;
        return connectFromCard(offer, brickId, {
            connectListedApp: (key) => botApiService.connectListedApp(key),
            signIn: (makeApp, alreadyConnected) => signInInPopup(makeApp, { alreadyConnected }),
            connectReadyMade: ({ key, name }) =>
                connectApp({ kind: "readyMade", key, name, blurb: "", connectionId: null }),
            isConnected: async (appId) => {
                const answer = (await botApiService.getMyApp(appId)) as { app?: { connected?: unknown } } | undefined;
                return answer?.app?.connected === true;
            },
            letBrickUse: (appId, id) => botApiService.letBrickUseApp(appId, id),
            carryOn: (app) => room.sendAppConnected(app),
            refresh: () => loadMyApps(true),
        })
            .then((result) => {
                if (result === "connected") closeBrickCard(tappedKey);
                // Connected and let use it, but the Brick could not be told to carry on: said, and only that is left to ask
                else if (result === "not_resumed") {
                    warningMessageStore.addWarningMessage($LL.warning.card.appResumeDetail(), {
                        title: $LL.warning.card.appConnected({ name: offer.name }),
                        icon: "app",
                        stays: true,
                    });
                    closeBrickCard(tappedKey);
                } else if (result === "stopped")
                    warningMessageStore.addWarningMessage(text.signInStopped({ name: offer.name }));
                else if (result === "unchecked")
                    warningMessageStore.addWarningMessage(text.signInUnchecked({ name: offer.name }));
                else if (result === "blocked") saySignInBlocked();
                else {
                    warningMessageStore.addWarningMessage($LL.warning.card.appNotLetDetail(), {
                        title: $LL.warning.card.appConnected({ name: offer.name }),
                        icon: "app",
                        // Straight to the App the card names, where the person finishes
                        action: {
                            label: $LL.warning.card.openApps(),
                            run: () => openAppsPage({ search: offer.name }),
                        },
                        stays: true,
                    });
                }
                // Connected but not let: the card goes, the Apps page is where to finish
                if (result === "not_let") closeBrickCard(tappedKey);
                return true;
            })
            .catch((error: unknown) => {
                console.error("Could not connect an App from a card", error);
                saySignInBlocked();
                return true;
            })
            .finally(() => {
                connectingApp = false;
            });
    }
    // A tap on one of the ways to start while the Brick's chat is being made: each says what it says in the person's words,
    // kept with what they wrote and sent once the chat is there (the Apps page opens at once, nothing is sent for it)
    function tapPendingCard(card: BotAsk, choices: string[]): boolean {
        if (!pendingRoom || card.id !== BRICK_STARTERS_CARD) return false;
        const choice = choices[0];
        if (choice === STARTER_APPS) {
            openAppsPage();
            return true;
        }
        if (choice === STARTER_GOAL) pendingRoom.sendMessage($LL.chat.brick.giveGoalAsk());
        else if (choice === STARTER_MAKE) pendingRoom.sendMessage($LL.chat.brick.makeAnotherAsk());
        else pendingRoom.sendStarter($LL.chat.brick.whatCanYouDo(), STARTER_IDEAS);
        return true;
    }
    // A tap on a card of the Brick for guests (#1997): a starter says what it says in the guest's words; "Make Brick mine"
    // opens the sign-in card and "Not now" closes the card.
    function tapGuestCard(card: BotAsk, choices: string[]): boolean {
        const choice = choices[0] ?? "";
        if (card.id === GUEST_KEEP_CARD) {
            if (choice === GUEST_KEEP_YES) openModal(GuestBrickSignIn);
            else if (brickCardKey) closeBrickCard(brickCardKey);
            return true;
        }
        const words = guestStarterWords(choice, $LL);
        if (!words || !guestRoom) return false;
        guestRoom.sendMessage(words);
        return true;
    }
    // "Continue privately" on a reply only this person saw (#1993): the bot's direct messages open, and the bot is
    // told which chat that is, so the same answer is there to carry on from
    async function continuePrivately(reply: ChatMessage) {
        const nearby = proximityRoom;
        const botChatId = reply.sender?.chatId;
        if (!botChatId) return;
        const direct = await openDirectChatRoom(botChatId);
        if (direct) nearby?.continuedPrivately(reply, direct.id);
    }
    $: botPlaceholder = shownAsk
        ? // A question only picks a direction, so what the person types is their answer (#1661); an approval card's is something else
          shownAsk.ask.question
            ? $LL.chat.botAsk.typeYourOwnAnswer()
            : $LL.chat.botAsk.typeSomethingElse()
        : brickCard
        ? $LL.chat.botAsk.typeYourOwnAnswer()
        : botState === "resting"
        ? $LL.chat.botStatus.restingPlaceholder()
        : botState === "unready"
        ? $LL.chat.botStatus.unreadyPlaceholder()
        : undefined;
    // The bot's account is out of the room and the bot is gone: say so once, as for a person leaving.
    $: botLeftLine =
        botLeft && botClosed
            ? {
                  date: null,
                  content: readable({
                      body: $LL.chat.botStatus.left({ name: $roomName }),
                      url: undefined,
                      urls: undefined,
                      filename: undefined,
                      fileNames: undefined,
                  }),
              }
            : undefined;

    onMount(() => {
        installStrayFileDropGuard();
        watchSizes();
        initMessages()
            .catch((error) => console.error(error))
            .finally(() => {
                // The first time, jump to the bottom while the list is still hidden, then show it. Every chat opens
                // on its newest message at once, with no slide, as chat apps do.
                scrollToMessageListBottom();
                // The proximity chat has no first fill.
                if (!proximityRoom) initialLoadDone = true;
            });
    });

    // Resolves once the room has its first messages (at once for a room with nothing to wait for).
    async function waitForRoomToLoad() {
        if (!get(isLoadingMessages)) return;
        let unsubscribe = () => {};
        await new Promise<void>((resolve) => {
            unsubscribe = isLoadingMessages.subscribe((loading) => {
                if (!loading) resolve();
            });
        });
        unsubscribe();
    }

    async function initMessages() {
        if (!messageListRef) return;

        const loadMessages = async () => {
            try {
                if (get(room.isEncrypted) && get(matrixSecurity.isEncryptionRequiredAndNotSet)) {
                    return;
                }

                // The room loads its first messages itself: take what it has, and ask for more only if the screen
                // is not filled yet (a chat that already has enough opens with no request at all). Messages it
                // holds but hasn't drawn yet fill it first.
                await waitForRoomToLoad();
                await tick();
                while (messageListRef && isViewportNotFilled()) {
                    if (drawnFromId !== undefined) {
                        // eslint-disable-next-line no-await-in-loop
                        await drawMore(Math.max(1, entryIds.length - firstDrawnIndex));
                        continue;
                    }
                    if (!get(room.hasPreviousMessage)) break;
                    const messageCount = get(room.messages).length;
                    // eslint-disable-next-line no-await-in-loop
                    await room.loadMorePreviousMessages();
                    // eslint-disable-next-line no-await-in-loop
                    await tick();
                    // Nothing came back: stop rather than ask again and again.
                    if (get(room.messages).length === messageCount) break;
                }
            } catch (error) {
                console.error(`Failed to load messages: ${error}`);
            }
        };

        try {
            await loadMessages();
            scrollToMessageListBottom();
        } catch (error) {
            console.error(`Failed to load messages: ${error}`);
        }
    }

    beforeUpdate(() => {
        if (messageListRef) {
            const scrollableDistance = messageListRef.scrollHeight - messageListRef.offsetHeight;
            autoScroll = pinnedToBottom || messageListRef.scrollTop > scrollableDistance - 20;
            placeBeforeUpdate = autoScroll || firstFillPending ? undefined : topMessagePlace();
        }
    });

    afterUpdate(() => {
        room.setTimelineAsRead();
        const isNewNotSent = showsNewNotSent();
        // While the list is hidden for its first fill, it is scrolled once, when it is done.
        if (firstFillPending) return;
        // A message you just sent always shows, even if you had scrolled up (a GIF alone has no text to report it).
        const newest = $messages[$messages.length - 1];
        const isNewMessage = newest !== undefined && newestMessageId !== undefined && newest.id !== newestMessageId;
        newestMessageId = newest?.id;
        if (autoScroll || isNewNotSent || (isNewMessage && newest?.isMyMessage === true)) {
            // Only a new message slides in. Anything else (older messages coming in above, the list drawn again)
            // keeps the newest message in place before the screen is drawn, so nothing is seen moving.
            scrollToMessageListBottom(isNewMessage || isNewNotSent);
        } else {
            holdPlaceAfterUpdate();
        }
    });

    // Whether a message I sent here just now shows as not sent for the first time. One kept from before the chat was
    // opened comes back at its own place and moves nothing.
    function showsNewNotSent(): boolean {
        const fresh = $notSentMessages.filter((message) => !shownNotSent.has(message));
        fresh.forEach((message) => shownNotSent.add(message));
        return fresh.some((message) => sentAt(message) >= openedAt);
    }

    function isSliding(): boolean {
        return performance.now() < smoothScrollUntil;
    }

    function scrollToMessageListBottom(smooth = false) {
        // Safety check for undefined reference
        // After disposing the component, the reference can be undefined
        if (messageListRef == undefined) return;
        // Going to the newest message (your own message sent, the chat opened): stay there while it grows, too.
        pinnedToBottom = true;
        // A new message is still sliding in: aim that slide at the new bottom instead of cutting it short.
        const slide = smooth || isSliding();
        if (slide) smoothScrollUntil = performance.now() + SMOOTH_SCROLL_MS;
        messageListRef.scroll({ top: messageListRef.scrollHeight, behavior: slide ? "smooth" : "auto" });
    }

    // The message showing at the top of the list.
    function topMessage(listTop: number): Element | undefined {
        const items = messageListContentRef.children;
        const index = firstShowingIndex(items.length, (i) => items[i].getBoundingClientRect().bottom, listTop);
        return index === undefined ? undefined : items[index];
    }

    function topMessagePlace(): { id: string; bottom: number } | undefined {
        if (!messageListRef || !messageListContentRef) return undefined;
        const listTop = messageListRef.getBoundingClientRect().top;
        const item = topMessage(listTop);
        const id = item instanceof HTMLElement ? item.dataset.eventId : undefined;
        return item && id ? { id, bottom: item.getBoundingClientRect().bottom - listTop } : undefined;
    }

    // The list was drawn again while the reader is scrolled up (older messages added above, a message gone): the
    // message they were looking at goes back to where it was on screen. Measured just before and just after, so only
    // what the browser has not already put right is moved, and a scroll of the reader's is never undone. By its bottom:
    // with older messages from the same day and person above it now, it loses its day label and name line at its top.
    // This also covers the very top of the list, where browsers don't keep the place.
    function holdPlaceAfterUpdate() {
        const before = placeBeforeUpdate;
        placeBeforeUpdate = undefined;
        if (before && messageListRef && messageListContentRef) {
            const item = messageListContentRef.querySelector<HTMLElement>(
                `:scope > li[data-event-id="${CSS.escape(before.id)}"]`
            );
            if (item) {
                const moved =
                    item.getBoundingClientRect().bottom - messageListRef.getBoundingClientRect().top - before.bottom;
                if (Math.abs(moved) >= 1) messageListRef.scrollTop += moved;
            }
        }
        if (!browserKeepsPlace) rememberReadingPlace();
    }

    // Remembers the message showing at the top of the list, and where it is in the list's content.
    function rememberReadingPlace() {
        if (!messageListRef || !messageListContentRef) return;
        const listTop = messageListRef.getBoundingClientRect().top;
        const item = topMessage(listTop);
        const id = item instanceof HTMLElement ? item.dataset.eventId : undefined;
        readingPlace =
            item && id
                ? {
                      id,
                      contentTop: item.getBoundingClientRect().top - listTop + messageListRef.scrollTop,
                      scrollTop: messageListRef.scrollTop,
                  }
                : undefined;
    }

    // Older Safari: while the reader is scrolled up, keeps the message they were looking at where it was when something
    // above it changed height.
    function keepReadingPlace() {
        if (!messageListRef || !messageListContentRef) return;
        const item =
            !pinnedToBottom && readingPlace
                ? messageListContentRef.querySelector<HTMLElement>(
                      `:scope > li[data-event-id="${CSS.escape(readingPlace.id)}"]`
                  )
                : null;
        if (item && readingPlace) {
            const listTop = messageListRef.getBoundingClientRect().top;
            const contentTop = item.getBoundingClientRect().top - listTop + messageListRef.scrollTop;
            const moved = contentTop - readingPlace.contentTop;
            if (Math.abs(moved) >= 1) {
                const list = messageListRef;
                list.scrollTop = placeAfterMove(
                    list.scrollTop,
                    readingPlace.scrollTop,
                    list.scrollHeight - list.clientHeight,
                    moved
                );
            }
        }
        rememberReadingPlace();
    }

    function watchSizes() {
        if (typeof ResizeObserver === "undefined" || !messageListRef || !messageListContentRef) return;
        resizeObserver = new ResizeObserver(() => {
            const sliding = isSliding();
            // At the newest message: stay on it, before the screen is drawn. Scrolled up: stay on what is read (the
            // browser does that itself where it can).
            if (pinnedToBottom) scrollToMessageListBottom();
            else if (!browserKeepsPlace) keepReadingPlace();
            const height = messageListRef?.clientHeight ?? 0;
            if (touchScreen && !sliding && listGrewTaller(lastListHeight, height)) redrawAfterGrowing();
            lastListHeight = height;
        });
        // The list itself (the sheet changes height) and each message in it.
        resizeObserver.observe(messageListRef);
        for (const item of Array.from(messageListContentRef.children)) resizeObserver.observe(item);
        childListObserver = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                for (const node of Array.from(mutation.addedNodes)) {
                    if (node instanceof Element) resizeObserver?.observe(node);
                }
                for (const node of Array.from(mutation.removedNodes)) {
                    if (node instanceof Element) resizeObserver?.unobserve(node);
                }
            }
        });
        childListObserver.observe(messageListContentRef, { childList: true });
    }

    // The keyboard closing gives the window its height back (the app resizes itself: ViewportResync).
    function onWindowResize() {
        const height = window.innerHeight;
        const closed = keyboardClosed(lastWindowHeight, height);
        lastWindowHeight = height;
        if (!touchScreen || !closed) return;
        if (!keyboardCloseReported) reportAfterRedraw = true;
        redrawAfterGrowing();
    }

    // Now, and once more after the page has settled from the keyboard.
    function redrawAfterGrowing() {
        redrawList();
        clearTimeout(redrawTimer);
        redrawTimer = setTimeout(() => {
            if (reportAfterRedraw) reportAfterKeyboard();
            // Not under a finger scrolling it: that scroll has drawn it again already.
            if (messageListRef?.scrollTop === placeAfterRedraw) redrawList();
        }, REDRAW_AFTER_SETTLE_MS);
    }

    // iPhone: when the keyboard closes and the sheet gets its height back, the list can stay drawn where it was with
    // the keyboard up: the newest message cut off at the top over an empty band, until a finger scrolls it. Taking
    // its scrolling away for one frame and giving it back makes the phone lay it out and draw it again where it is.
    function redrawList() {
        if (!messageListRef || redrawFrame !== undefined) return;
        const list = messageListRef;
        const place = list.scrollTop;
        list.style.overflow = "hidden";
        redrawFrame = requestAnimationFrame(() => {
            redrawFrame = undefined;
            list.style.overflow = "";
            list.scrollTop = pinnedToBottom ? list.scrollHeight : place;
            placeAfterRedraw = list.scrollTop;
        });
    }

    // Logging over asking for console lines: the real sizes on a phone once the keyboard has closed, so a gap left
    // after it can be told apart (the list laid out too short, or laid out right and drawn at its old place).
    function reportAfterKeyboard() {
        reportAfterRedraw = false;
        if (keyboardCloseReported || !messageListRef) return;
        keyboardCloseReported = true;
        const list = messageListRef.getBoundingClientRect();
        const viewport = window.visualViewport;
        Sentry.captureMessage("Chat sizes after the phone keyboard closed (#1128)", {
            level: "info",
            extra: {
                innerHeight: window.innerHeight,
                viewportHeight: viewport?.height,
                viewportOffsetTop: viewport?.offsetTop,
                pageTop: viewport?.pageTop,
                scrollY: window.scrollY,
                sheetHeight: document.getElementById("chat")?.getBoundingClientRect().height,
                timelineHeight: timelineRef?.getBoundingClientRect().height,
                listTop: list.top,
                listBottom: list.bottom,
                listClientHeight: messageListRef.clientHeight,
                listScrollHeight: messageListRef.scrollHeight,
                listScrollTop: messageListRef.scrollTop,
                messagesBottom: messageListContentRef?.getBoundingClientRect().bottom,
                composerTop: timelineRef?.lastElementChild?.getBoundingClientRect().top,
                pinnedToBottom,
            },
        });
    }

    function updatePinnedToBottom() {
        if (!messageListRef) return;
        pinnedToBottom = stillPinnedToBottom(pinnedToBottom, lastScrollTop, messageListRef);
        lastScrollTop = messageListRef.scrollTop;
    }

    function goBackAndClearSelectedChatMessage() {
        leaveChat();
    }

    function handleScroll() {
        updatePinnedToBottom();
        // Something above may have changed height in this same frame: put that right before taking the new place.
        if (!browserKeepsPlace) keepReadingPlace();
        clearTimeout(scrollTimer);
        scrollTimer = setTimeout(() => {
            loadMorePreviousMessages();
        }, 100);
    }

    function loadMorePreviousMessages() {
        if (loadingMessagePromise) return;
        // Older messages the chat already holds come first, a screen's worth at a time, before any page is asked of the
        // server. Still near the top after that: the next screen's worth.
        if (drawnFromId !== undefined) {
            if (!readingNearTop()) return;
            drawMore(screenfulCount(window.innerHeight))
                .then(() => loadMorePreviousMessages())
                .catch((error) => console.error(error));
            return;
        }
        if (!shouldLoadMoreMessages()) return;

        loadingMessagePromise = new Promise<void>((resolve) => {
            (async () => {
                const loadMessages = async () => {
                    if (messageListRef.scrollTop === 0) {
                        shouldDisplayLoader = true;
                    }
                    await room.loadMorePreviousMessages();

                    if (shouldLoadMoreMessages()) {
                        loadMorePreviousMessages();
                    }
                };

                await loadMessages();
            })()
                .catch((error) => {
                    console.error(`Failed to load messages: ${error}`);
                    throw new Error(`Failed to load messages: ${error}`);
                })
                .finally(() => {
                    if (shouldDisplayLoader) {
                        shouldDisplayLoader = false;
                    }
                    resolve();
                });
        }).finally(() => {
            loadingMessagePromise = undefined;
        });
    }

    function shouldLoadMoreMessages() {
        return readingNearTop() && get(room.hasPreviousMessage);
    }

    function readingNearTop(): boolean {
        const messages = Array.from(messageListRef?.querySelectorAll("li") || []);
        // The first message showing at the top of the list. The list can start halfway down the screen (the phone
        // sheet), so it is measured from the list's own top, not the screen's.
        const listTop = messageListRef?.getBoundingClientRect().top ?? 0;
        const messagesBeforeViewportTop = messages.find((msg) => msg.getBoundingClientRect().top >= listTop);

        return (
            messagesBeforeViewportTop !== undefined &&
            messages.indexOf(messagesBeforeViewportTop) < 10 &&
            messages.indexOf(messagesBeforeViewportTop) !== -1
        );
    }

    function isViewportNotFilled() {
        return messageListRef.scrollHeight <= messageListRef.clientHeight;
    }

    function onUpdateMessageBody(event: CustomEvent) {
        if (firstFillPending) return;
        if (
            pinnedToBottom ||
            (event.detail != undefined &&
                drawnMessages.length > 0 &&
                event.detail.id === drawnMessages[drawnMessages.length - 1].id &&
                drawnMessages[drawnMessages.length - 1].sender?.chatId === myChatID)
        ) {
            // At the newest message, its text showing stays put; from higher up, your own message slides in.
            scrollToMessageListBottom(!pinnedToBottom);
        }
    }

    function onDropFiles(event: DragEvent) {
        endFileDrag();
        if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
            messageInputBarRef?.handleFiles({
                detail: event.dataTransfer.files,
            } as CustomEvent<FileList>);
        }
    }

    // While this conversation is open, a file dropped anywhere in the window goes into its message box, and the
    // conversation lights up while the file is dragged. Whatever takes a drop itself first (the map in edit mode, an
    // upload box) keeps it. Nothing is sent until Send, as with a drop on the conversation itself.
    let timelineRef: HTMLDivElement;
    let fileDragOver = false;
    let fileDragTimer: ReturnType<typeof setTimeout> | undefined;

    function takesFileDrop(event: DragEvent): boolean {
        if (!isFileDrag(event) || isEnded || !messageInputBarRef) return false;
        return !event.defaultPrevented || (event.target instanceof Node && timelineRef?.contains(event.target));
    }

    function endFileDrag() {
        fileDragOver = false;
        clearTimeout(fileDragTimer);
    }

    function onDocumentDragOver(event: DragEvent) {
        if (!takesFileDrop(event)) return;
        acceptFileDrag(event);
    }

    function acceptFileDrag(event: DragEvent) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
        fileDragOver = true;
        // Dragover repeats while a file is held over the window. When it stops coming, the file has gone somewhere
        // that takes it itself, or out of the window.
        clearTimeout(fileDragTimer);
        fileDragTimer = setTimeout(() => (fileDragOver = false), 700);
    }

    // The map takes files only in edit mode. While playing, a file over the map is the chat's: it is caught on the
    // way down, before the map's own drop listener can show its overlay or take it.
    function isOverPlayingMap(event: DragEvent): boolean {
        return (
            event.target instanceof HTMLCanvasElement &&
            event.target.closest("#game") !== null &&
            !get(mapEditorToolbarInUseStore)
        );
    }

    function onMapFileDragCapture(event: DragEvent) {
        if (!isFileDrag(event) || isEnded || !messageInputBarRef || !isOverPlayingMap(event)) return;
        event.stopPropagation();
        if (event.type === "drop") {
            event.preventDefault();
            onDropFiles(event);
        } else {
            acceptFileDrag(event);
        }
    }

    onMount(() => {
        document.addEventListener("dragenter", onMapFileDragCapture, true);
        document.addEventListener("dragover", onMapFileDragCapture, true);
        document.addEventListener("drop", onMapFileDragCapture, true);
    });

    function onDocumentDragLeave(event: DragEvent) {
        // Leaving the window (relatedTarget can't tell: WebKit leaves it empty on every element).
        if (
            event.clientX <= 0 ||
            event.clientY <= 0 ||
            event.clientX >= window.innerWidth ||
            event.clientY >= window.innerHeight
        ) {
            endFileDrag();
        }
    }

    function onDocumentDrop(event: DragEvent) {
        if (!takesFileDrop(event) || event.defaultPrevented) {
            endFileDrag();
            return;
        }
        event.preventDefault();
        onDropFiles(event);
    }

    onDestroy(() => {
        stopDrawingOnRequest();
        resizeObserver?.disconnect();
        childListObserver?.disconnect();
        clearTimeout(redrawTimer);
        if (redrawFrame !== undefined) cancelAnimationFrame(redrawFrame);
        clearTimeout(fileDragTimer);
        clearTimeout(replyLimitTimer);
        clearTimeout(askTimer);
        document.removeEventListener("dragenter", onMapFileDragCapture, true);
        document.removeEventListener("dragover", onMapFileDragCapture, true);
        document.removeEventListener("drop", onMapFileDragCapture, true);
        // However the chat is left (another chat picked, a message opening one), its details close with it: coming
        // back opens on the conversation.
        if (get(openRoomDetailsIdStore) === room.id) openRoomDetailsIdStore.set(undefined);
        if (get(openSharedItemsStore)?.roomId === room.id) openSharedItemsStore.set(undefined);
        if (get(openArtifactsListStore) === room.id) openArtifactsListStore.set(undefined);
    });
</script>

<svelte:window on:resize={onWindowResize} />
<svelte:document on:dragover={onDocumentDragOver} on:dragleave={onDocumentDragLeave} on:drop={onDocumentDrop} />

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div
    bind:this={timelineRef}
    class="relative isolate flex flex-col flex-auto h-full w-full max-w-full"
    class:profile-open={(profileOpen && matrixRoom && $directPartner) ||
        roomDetailsOpen ||
        nearbyDetailsOpen ||
        sharedOpen ||
        artifactsOpen}
    class:shared-open={sharedOpen !== undefined || artifactsOpen}
    class:peek-conversation={$chatBackPeekStore === "conversation"}
    class:peek-panel={$chatBackPeekStore === "panel"}
    on:dragover|preventDefault
    on:drop|preventDefault|stopPropagation={onDropFiles}
>
    {#if fileDragOver}
        <div class="file-drop-target" data-testid="chatFileDropTarget" aria-hidden="true">
            {matrixRoom
                ? $LL.chat.fileAttachment.dropToAdd({ name: $roomName })
                : $LL.chat.fileAttachment.dropToAddHere()}
        </div>
    {/if}
    <!-- Made again when the chat is, so a panel never shows the old one. -->
    {#key roomInstance}
        <!-- "Media, links and files" sits over the details or profile it was opened from, which stay as they were for
             when you come back (and show under it while you swipe back). -->
        {#if profileOpen && matrixRoom && $directPartner}
            <!-- Over the conversation, which stays as it was (draft, files, scroll) for when you come back. Above the
                 message options (z-50) and menus that live in it; "isolate" keeps all of that inside this panel. -->
            <PartnerProfilePanel
                room={matrixRoom}
                partner={$directPartner}
                bot={partnerBotId !== undefined}
                botState={shownBotState}
                botDotState={botState}
                on:close={() => openProfileRoomIdStore.set(undefined)}
            />
        {:else if roomDetailsOpen && matrixRoom}
            <RoomDetailsPanel room={matrixRoom} />
        {:else if nearbyDetailsOpen && proximityRoom}
            <NearbyDetailsPanel room={proximityRoom} />
        {/if}
        {#if sharedOpen}
            <SharedPanel {room} tab={sharedOpen.tab} partnerChatId={$directPartner?.chatId} chatTitle={nearbyName} />
        {:else if artifactsOpen}
            <ArtifactsPanel {room} partnerChatId={$directPartner?.chatId} chatTitle={nearbyName} />
        {/if}
    {/key}
    {#if room !== undefined}
        <div class="flex flex-col gap-2">
            <div
                class="relative p-2 flex items-center gap-1 border border-solid border-x-0 border-b border-t-0 border-white/10"
            >
                {#if chatRoomsEnableInAdmin}
                    <button
                        class="back-roomlist p-3 text-white hover:bg-white/10 rounded-2xl aspect-square w-12 shrink-0"
                        data-testid="chatBackward"
                        on:click={goBackAndClearSelectedChatMessage}
                    >
                        {#if direction === "rtl"}
                            <IconChevronRight font-size="20" />
                        {:else}
                            <IconChevronLeft font-size="20" />
                        {/if}
                    </button>
                {/if}
                <!-- Every chat's title starts right after the back arrow, so the picture never moves with the name. -->
                <div class="flex min-w-0 grow items-center">
                    {#if proximityRoom && isEnded}
                        <!-- The proximity chat's name opens its details, whichever stay is shown. -->
                        <button
                            type="button"
                            class="room-title flex min-w-0 max-w-full flex-col px-2"
                            data-testid="threadNow"
                            data-state="ended"
                            aria-label={$LL.chat.details.open({ name: endedTitle })}
                            on:click={() => openRoomDetailsIdStore.set(room.id)}
                        >
                            <div class="max-w-full truncate text-md font-bold leading-5" data-testid="roomName">
                                {endedTitle}
                            </div>
                            <div class="max-w-full truncate text-xs text-white/60" data-testid="threadNowLabel">
                                {endedSubtitle}
                            </div>
                        </button>
                    {:else if proximityRoom}
                        <ProximityThreadTitle room={proximityRoom} />
                    {:else if guestRoom && guestBrick}
                        <GuestBrickTitle brick={guestBrick} />
                    {:else if pendingRoom && $pendingBrick}
                        <PendingBrickTitle brick={$pendingBrick} />
                    {:else if matrixRoom && teamBrick}
                        <TeamChatTitle
                            brick={teamBrick}
                            members={$roomMembers}
                            onOpen={() => teamBrick && openBrickPage(teamBrick.id)}
                        />
                    {:else if matrixRoom && $directPartner}
                        <DirectChatTitle
                            room={matrixRoom}
                            partner={$directPartner}
                            bot={partnerBotId !== undefined}
                            botState={shownBotState}
                            botDotState={botState}
                            note={teamNote}
                            on:openProfile={() => openProfileRoomIdStore.set(room.id)}
                        />
                    {:else}
                        <!-- A group's name opens its details, as a direct chat's name opens the profile. -->
                        <svelte:element
                            this={matrixRoom ? "button" : "div"}
                            type={matrixRoom ? "button" : undefined}
                            class="room-title flex min-w-0 items-center gap-2.5 px-2"
                            aria-label={matrixRoom ? $LL.chat.details.open({ name: $roomName }) : undefined}
                            data-testid="roomTitleButton"
                            on:click={() => {
                                if (matrixRoom) openRoomDetailsIdStore.set(room.id);
                            }}
                        >
                            <Avatar pictureStore={room.pictureStore} fallbackName={$roomName} size="sm" />
                            <div class="flex min-w-0 flex-col">
                                <div class="flex min-w-0 items-center gap-1.5">
                                    <div class="truncate text-md font-bold leading-5" data-testid="roomName">
                                        {$roomName}
                                    </div>
                                    {#if $isEncrypted}
                                        <span
                                            class="shrink-0 text-white/50"
                                            title={$LL.chat.thread.encrypted()}
                                            data-testid="threadEncryptedLock"
                                        >
                                            <IconLock font-size="14" />
                                            <span class="sr-only">{$LL.chat.thread.encrypted()}</span>
                                        </span>
                                    {/if}
                                </div>
                                {#if memberCount > 0}
                                    <div class="truncate text-xs text-white/60" data-testid="roomMemberCount">
                                        {$LL.chat.directChat.members({ count: memberCount })}
                                    </div>
                                {/if}
                            </div>
                        </svelte:element>
                    {/if}
                </div>
                {#if partnerBotId !== undefined && $canCall && !$botCallStore}
                    <div class="flex h-12 w-12 shrink-0 items-center justify-center">
                        <CallButton onCall={() => void startCallWith(partnerBotId, $roomName)} />
                    </div>
                {/if}
                {#if matrixRoom}
                    <div class="flex h-12 w-12 shrink-0 items-center justify-center">
                        <RoomMenu room={matrixRoom} inHeader />
                    </div>
                {/if}
                <!-- When the chat carries its own close, it sits at this end of the header: keep its place free so
                     it never covers the menu or the name. -->
                {#if $chatCarriesItsCloseStore}
                    <div class="h-12 w-12 shrink-0" aria-hidden="true" />
                {/if}
                {#if shouldDisplayLoader}
                    <!-- Over the empty space at the top of the list, so the messages don't move when it shows. -->
                    <div
                        class="absolute left-0 right-0 top-full z-10 flex justify-center items-center pt-1 pointer-events-none"
                    >
                        <IconLoader class="animate-[spin_2s_linear_infinite]" font-size={25} />
                    </div>
                {/if}
            </div>
            {#if matrixRoom}
                <!-- Made again when the chat is, so it never shows the old one's pins. -->
                {#key roomInstance}
                    <PinnedBar
                        room={matrixRoom}
                        onShowAll={() =>
                            directPartner ? openProfileRoomIdStore.set(room.id) : openRoomDetailsIdStore.set(room.id)}
                    />
                {/key}
            {/if}
            {#if teamBrick || sharedChatBrickId}
                <BrickChatTabs
                    sideBarWidth={$chatSidebarWidthStore}
                    team={teamBrick !== undefined}
                    busy={$openingTeamChat !== undefined}
                    onOwn={showOwnChat}
                    onTeam={showTeamChat}
                />
            {/if}
            {#if teamBrick && !showLoading && $messages.length === 0}
                <p class="m-0 px-4 text-center text-xs text-white/60" data-testid="teamChatHow">
                    {$LL.chat.brick.team.howToAsk({ name: teamBrick.name })}
                </p>
            {/if}
            {#if callHere}
                <!-- The call bar, at the top of this bot's chat (#2004); with another chat open it floats on screen -->
                <CallBarHost picture={$roomPicture} />
            {/if}
            {#if ownBrick}
                <BrickComputerBar brick={ownBrick} />
            {/if}
            {#if liveElsewhere && proximityRoom}
                <div
                    class="mx-2 flex items-center gap-2 rounded-xl bg-success/15 px-3 py-2 text-xs text-white"
                    data-testid="proximityLiveNotice"
                >
                    <span class="h-2 w-2 shrink-0 rounded-full bg-success" aria-hidden="true" />
                    <span class="grow">{liveNotice}</span>
                    <button
                        type="button"
                        class="m-0 rounded-lg bg-white/10 px-2 py-1 text-xs font-bold hover:bg-white/20"
                        data-testid="proximityLiveNoticeOpen"
                        on:click={() => proximityRoom?.open()}
                    >
                        {$LL.chat.session.goToChat()}
                    </button>
                </div>
            {/if}
        </div>
        <div
            bind:this={messageListRef}
            class="flex overflow-auto grow shrink basis-0 min-h-0 justify-center items-end relative"
            on:scroll={handleScroll}
        >
            {#if showLoading}
                <div
                    class="absolute inset-0 flex items-center justify-center pointer-events-none"
                    data-testid="chatMessagesLoading"
                    role="status"
                >
                    <IconLoader class="animate-[spin_2s_linear_infinite]" font-size={25} />
                </div>
            {/if}
            <KeySheetHost />
            <ul
                use:brickChatLinks
                bind:this={messageListContentRef}
                class="list-none p-0 flex-1 flex flex-col max-h-full pt-10 {drawnMessages.length === 0 && !shownHello
                    ? 'items-center justify-center pb-4'
                    : 'max-w-6xl'}"
                class:invisible={firstFillPending}
            >
                <!--{#if room.id === "proximity" && $connectedUsers !== undefined}-->
                <!--    <div class="flex flex-row items-center gap-2">-->
                <!--        {#each [...$connectedUsers] as [userId, user] (userId)}-->
                <!--            <div class="avatar">-->
                <!--                <Avatar avatarUrl={user.avatarUrl} fallbackName={user?.username} color={user?.color} />-->
                <!--            </div>-->
                <!--        {/each}-->
                <!--    </div>-->
                <!--{/if}-->
                {#if shownSession && !isEnded && !isRoomMessages}
                    <li class="px-4 pb-2 text-center text-xs text-white/45" data-testid="proximityExplainer">
                        {$LL.chat.session.explainer()}
                    </li>
                {/if}
                {#if isEmptyProximityView && isEnded}
                    <li class="text-center px-3 py-6 text-sm text-white/50">{$LL.chat.session.empty()}</li>
                {:else if shownSession && shownSession.isLive}
                    <!-- In a bubble with nothing written yet: the explainer above is enough. -->
                {:else if drawnMessages.length === 0 || (shownHello && $messages.length === 0) || isEmptyProximityView}
                    {#if room instanceof ProximityChatRoom}
                        <li class="text-center px-3 max-w-md">
                            <img draggable="false" src={getCloseImg} alt="Discussion bubble" />
                            <div class="text-lg font-bold text-center">{$LL.chat.getCloserTitle()}</div>
                            <div class="text-sm opacity-50 text-center">
                                {$LL.chat.getCloserDesc()}
                            </div>
                        </li>
                    {:else if shownHello}
                        <!-- A person's own Brick says hello in a chat with nothing in it yet (#1995): fixed words, as
                             its first message. They give way to the conversation once anything is written. -->
                        {#key shownHello.key}
                            <li class="run-start last:pb-3" data-testid="brickHello">
                                {#if shownHello.message.date}
                                    <div class="flex justify-center mb-3" data-testid="chatDayLabel">
                                        <span
                                            class="px-3 py-1.5 m-0 text-xs text-center border border-solid border-white/10 rounded-2xl text-white/80"
                                            >{dayLabel(shownHello.message.date, $locale)}</span
                                        >
                                    </div>
                                {/if}
                                <Message message={shownHello.message} plain />
                            </li>
                        {/key}
                    {:else if !showLoading && !helloFriend}
                        <li class="text-center px-3 max-w-md relative">
                            <IconMailBox font-size="40" />
                            <div class="text-lg font-bold text-center">{$LL.chat.noMessage()}</div>
                            <div class="text-sm opacity-50 text-center">{$LL.chat.beFirst()}</div>
                            <div class="absolute w-10 h-10 -bottom-1.5 -left-10">
                                <svg
                                    width="51"
                                    height="45"
                                    viewBox="0 0 51 45"
                                    fill="none"
                                    xmlns="http://www.w3.org/2000/svg"
                                >
                                    <path
                                        d="M7.46934 42.1088C7.31199 42.9222 7.84378 43.7091 8.65713 43.8664C9.47048 44.0238 10.2574 43.492 10.4147 42.6786L7.46934 42.1088ZM48.8329 3.45148C49.6538 3.34051 50.2294 2.58502 50.1184 1.76406C50.0074 0.943102 49.2519 0.367545 48.431 0.47852L48.8329 3.45148ZM3.03603 31.9911C2.60916 31.2811 1.68756 31.0516 0.977578 31.4785C0.267597 31.9053 0.038091 32.8269 0.464962 33.5369L3.03603 31.9911ZM7.22548 41.8701L5.93995 42.643L5.94067 42.6442L7.22548 41.8701ZM10.842 42.9209L10.2291 41.5518L10.2278 41.5524L10.842 42.9209ZM21.7611 39.6758C22.5172 39.3373 22.8557 38.4499 22.5172 37.6938C22.1787 36.9377 21.2913 36.5992 20.5352 36.9377L21.7611 39.6758ZM8.94203 42.3937C10.4147 42.6786 10.4147 42.679 10.4146 42.6792C10.4146 42.6792 10.4146 42.6794 10.4146 42.6794C10.4146 42.6794 10.4146 42.6792 10.4147 42.6786C10.4149 42.6776 10.4153 42.6755 10.416 42.6723C10.4172 42.666 10.4193 42.6556 10.4222 42.641C10.4281 42.612 10.4375 42.5667 10.4504 42.5059C10.4762 42.3842 10.5163 42.2006 10.5721 41.9611C10.6837 41.4819 10.8576 40.7796 11.1039 39.9023C11.5969 38.1466 12.3779 35.6973 13.5261 32.9384C15.8321 27.3978 19.5724 20.7218 25.3326 15.8605L23.3977 13.5678C17.1251 18.8616 13.1538 26.0254 10.7564 31.7857C9.55296 34.6773 8.73434 37.2439 8.21562 39.0914C7.95608 40.0157 7.77112 40.7618 7.6503 41.2807C7.58987 41.5402 7.54545 41.743 7.51573 41.883C7.50087 41.953 7.48968 42.0074 7.48201 42.0452C7.47817 42.0642 7.47521 42.079 7.4731 42.0896C7.47205 42.095 7.47121 42.0992 7.47059 42.1024C7.47027 42.104 7.47001 42.1054 7.46981 42.1064C7.4697 42.107 7.46959 42.1076 7.46953 42.1078C7.46943 42.1084 7.46934 42.1088 8.94203 42.3937ZM25.3326 15.8605C37.1451 5.89135 46.5336 3.76229 48.8329 3.45148L48.431 0.47852C45.5724 0.86493 35.6508 3.2269 23.3977 13.5678L25.3326 15.8605ZM0.464962 33.5369L5.93995 42.643L8.51102 41.0972L3.03603 31.9911L0.464962 33.5369ZM5.94067 42.6442C7.08293 44.54 9.46921 45.1811 11.4562 44.2894L10.2278 41.5524C9.52671 41.8671 8.81489 41.6015 8.51029 41.096L5.94067 42.6442ZM11.4549 44.29L21.7611 39.6758L20.5352 36.9377L10.2291 41.5518L11.4549 44.29Z"
                                        fill="#FAF7F0"
                                    />
                                </svg>
                            </div>
                        </li>
                    {/if}
                {/if}
                {#if pendingRoom && shownHello && $messages.length > 0}
                    <!-- What is written while the chat is made is faded under the hello, which stays above it until the
                         chat takes over -->
                    {#key shownHello.key}
                        <li class="run-start" data-testid="brickHello">
                            {#if shownHello.message.date}
                                <div class="flex justify-center mb-3" data-testid="chatDayLabel">
                                    <span
                                        class="px-3 py-1.5 m-0 text-xs text-center border border-solid border-white/10 rounded-2xl text-white/80"
                                        >{dayLabel(shownHello.message.date, $locale)}</span
                                    >
                                </div>
                            {/if}
                            <Message message={shownHello.message} plain />
                        </li>
                    {/key}
                {/if}
                {#if helloFriend && firstDrawnIndex === 0 && !$olderMessages}
                    <li>
                        <FriendHello name={helloFriend.name} hello={helloFriend.hello} mine={helloFriend.helloFromMe} />
                    </li>
                {/if}
                {#each drawnEntries as entry, drawnIndex (entry.message.id)}
                    {@const index = firstDrawnIndex + drawnIndex}
                    {@const place = runs.get(entry.message.id)}
                    {@const isNotice = noticeFlags[index]}
                    {@const afterNotice = index > 0 && noticeFlags[index - 1]}
                    <li
                        class="last:pb-3"
                        class:run-start={!isNotice && !afterNotice && (place?.runStart ?? true)}
                        class:run-continued={!isNotice && place !== undefined && !place.runStart}
                        class:notice-after-message={isNotice && index > 0 && !afterNotice}
                        data-event-id={entry.message.id}
                    >
                        {#if place?.dayStart && entry.message.date}
                            <!-- The same look as someone joining or leaving (MessageSystem). -->
                            <div class="flex justify-center mb-3" data-testid="chatDayLabel">
                                <span
                                    class="px-3 py-1.5 m-0 text-xs text-center border border-solid border-white/10 rounded-2xl text-white/80"
                                    >{dayLabel(entry.message.date, $locale)}</span
                                >
                            </div>
                        {/if}
                        {#if (entry.role === "start" || entry.role === "resume") && entry.message.session}
                            <SessionDivider
                                marker={entry.message.session}
                                date={entry.message.date}
                                isCurrent={entry.isCurrentSession}
                                resumed={entry.role === "resume"}
                            />
                        {:else if entry.message.type === "outcoming" || entry.message.type === "incoming"}
                            <MessageSystem message={entry.message} />
                        {:else if entry.message.replyLimit}
                            {#if shownReplyLimits.has(entry.message.id)}
                                <BotReplyLimitCard replyLimit={entry.message.replyLimit} cardId={entry.message.id} />
                            {/if}
                        {:else if askById.has(entry.message.id)}
                            <!-- A waiting card is pinned above the message box, so the chat never repeats it. Once it
                                 ended, it moves into the chat where it was asked, as it ended. -->
                            {@const asked = askById.get(entry.message.id)}
                            {#if asked && !waitingAsks.some((waiting) => waiting.message.id === entry.message.id)}
                                <BotAskCard
                                    ask={asked}
                                    botName={entry.message.sender?.username ?? $roomName}
                                    now={askNow}
                                    onTap={tapAsk}
                                    onEditMeet={matrixRoom ? editMeet : undefined}
                                    {friendUuids}
                                    onOpenFriend={(uuid) => messageFriend({ uuid })}
                                    onOpenApp={appLinkOf(asked, ownBrickIds)}
                                />
                            {/if}
                        {:else if (shownOffer?.id === entry.message.id || shownApp?.id === entry.message.id) && brickCard}
                            <!-- A Brick's suggestion (#1996) is the card above the message box while it waits there,
                                 so the chat does not say it twice. -->
                        {:else if entry.message.keyRefused}
                            <BotKeyRefusedCard
                                keyRefused={entry.message.keyRefused}
                                sentAt={entry.message.date ?? undefined}
                                deleted={entry.message.isDeleted}
                            />
                        {:else if entry.message.botStatus}
                            <BotStatusNoteCard note={entry.message.botStatus} />
                        {:else}
                            <!-- A first file shown alone becomes a gallery when the rest of its send comes late: the bubble is drawn again for it,
                                 as it reads what it shows once, when it is made. -->
                            <!-- An offer comes on its own, with no words: only its card is drawn. -->
                            {#if !entry.message.guideOffer || get(entry.message.content).body !== ""}
                                {#key entry.message.type}
                                    <Message
                                        on:updateMessageBody={onUpdateMessageBody}
                                        message={entry.message}
                                        runStart={place?.runStart ?? true}
                                        plain={entry.message.local === true}
                                    />
                                {/key}
                            {/if}
                            {#if entry.message.guideOffer}
                                <GuideOfferCard offer={entry.message.guideOffer} />
                            {/if}
                            {#if entry.message.brickVisit}
                                <BrickVisitNote
                                    messageId={entry.message.id}
                                    visit={entry.message.brickVisit}
                                    name={entry.message.sender?.username ?? $roomName}
                                />
                            {/if}
                            {@const receipt = $thanksInbox.get(entry.message.id)}
                            {#if receipt}
                                <VisitorThanks offer={receipt} language={$locale} deleted={entry.message.isDeleted} />
                            {/if}
                            {#if entry.message.brickMade?.length}
                                <BrickMadeLinks made={entry.message.brickMade} content={entry.message.content} />
                            {/if}
                            {#if entry.message.people?.length && matrixRoom}
                                <BrickPeople
                                    people={entry.message.people}
                                    deleted={entry.message.isDeleted}
                                    onAsk={askToMeet}
                                    onMessage={messageFriend}
                                    onAccept={(person) => sayYesTo(person, messageFriend)}
                                />
                            {/if}
                            {#if entry.message.brickSkillOffer}
                                <BrickSkillOfferCard
                                    offer={entry.message.brickSkillOffer}
                                    messageId={entry.message.id}
                                    deleted={entry.message.isDeleted}
                                />
                            {/if}
                            {#if entry.message.brickReports?.length || entry.message.brickReportUnconfirmed}
                                <BrickReportLine
                                    reports={entry.message.brickReports}
                                    unconfirmed={entry.message.brickReportUnconfirmed}
                                    deleted={entry.message.isDeleted}
                                    messageAt={entry.message.date?.getTime() ?? null}
                                />
                            {/if}
                            {#if entry.message.stoppedBySpeech}
                                <StoppedBySpeechNote stopped={entry.message.stoppedBySpeech} />
                            {/if}
                            {#if entry.message.keptQuiet}
                                <KeptQuietNote keptQuiet={entry.message.keptQuiet} />
                            {/if}
                            {#if "privateReply" in entry.message && entry.message.privateReply}
                                <!-- A reply a bot wrote for this person alone, never said aloud (#1658), and the
                                     way on to their direct messages with it (#1993) -->
                                <PrivateReplyNote
                                    botChatId={entry.message.sender?.chatId}
                                    onContinue={() => continuePrivately(entry.message)}
                                />
                            {/if}
                            {#if entry.message.answeredNearby}
                                <!-- The same answer, once, in the bot's direct messages (#1993) -->
                                <div
                                    class="flex items-center gap-1.5 px-4 pb-2 text-xs text-white/60"
                                    data-testid="botAnsweredNearbyNote"
                                >
                                    <IconLock font-size="14" />{$LL.chat.botAsk.answeredNearby()}
                                </div>
                            {/if}
                            {#if "stoppedOnLeave" in entry.message && entry.message.stoppedOnLeave}
                                <div class="px-4 pb-2 text-xs italic text-white/45" data-testid="proximityStoppedNote">
                                    {$LL.chat.session.stopped()}
                                </div>
                            {/if}
                        {/if}
                    </li>
                {/each}
                {#if matrixRoom && partnerBotId && ownBrick && !botClosed && !botLeft && matrixRoom.stillJoined()}
                    {#key room.id + partnerBotId}
                        <TeachingInbox
                            botId={partnerBotId}
                            name={ownBrick.name}
                            language={$locale}
                            refresh={newestMessage?.id}
                        />
                    {/key}
                {/if}
                {#if botLeftLine}
                    <li class="last:pb-3" data-testid="botLeftLine"><MessageSystem message={botLeftLine} /></li>
                {/if}
            </ul>
        </div>

        <CopiedPill />

        {#if isEnded && shownSession}
            <!-- An ended proximity chat can't receive anything: a way back to the people replaces the composer. -->
            <DropPickedReply />
            <ProximityEndedFooter
                session={shownSession}
                live={liveSession}
                room={proximityRoom}
                onContinue={() => proximityRoom?.open()}
            />
        {:else}
            <!-- One composer per conversation: its draft, files and pending sends belong to this room only.
                 Keyed by id: re-selecting the same room must not remount it (files, focus and uploads are kept). -->
            {#if botClosed}
                <!-- The bot was deleted: nothing can reach it, so the message box gives way to a plain closed bar. -->
                <DropPickedReply />
                <div
                    class="mx-2.5 mb-2.5 mt-1.5 flex min-h-12 items-center justify-center rounded-full border border-dashed border-white/12 bg-white/[0.03] px-3.5 text-sm text-white/50"
                    data-testid="botChatClosed"
                >
                    {$LL.chat.botStatus.closed()}
                </div>
            {:else}
                {#if shownAsk}
                    <BotAskCard
                        docked
                        ask={shownAsk.ask}
                        botName={shownAsk.message.sender?.username ?? $roomName}
                        now={askNow}
                        onOpenApp={appLinkOf(shownAsk.ask, ownBrickIds)}
                        position={{ at: shownAskIndex + 1, total: waitingAsks.length }}
                        queuedClosingSoon={queuedSoonIndex >= 0
                            ? { at: queuedSoonIndex + 1, total: waitingAsks.length }
                            : undefined}
                        compact={askCompact}
                        onTap={tapAsk}
                        onEditMeet={matrixRoom ? editMeet : undefined}
                        {friendUuids}
                        onOpenFriend={(uuid) => messageFriend({ uuid })}
                        onPrevious={() => (pagedToAskId = waitingAsks[Math.max(shownAskIndex - 1, 0)]?.message.id)}
                        onNext={() =>
                            (pagedToAskId =
                                waitingAsks[Math.min(shownAskIndex + 1, waitingAsks.length - 1)]?.message.id)}
                        onShowQueued={() => (pagedToAskId = waitingAsks[queuedSoonIndex]?.message.id)}
                        onOpen={() => chatSheetSnapStore.set("full")}
                    />
                {/if}
                {#if dockedSignIn?.toolSignIn}
                    {@const signInMessageId = dockedSignIn.id}
                    {#key signInMessageId}
                        <BotToolSignInCard
                            signIn={dockedSignIn.toolSignIn}
                            refresh={$messages?.length}
                            onClose={() => {
                                closeToolSignIn(signInMessageId);
                                signInClosedCount += 1;
                            }}
                        />
                    {/key}
                {/if}
                {#if dockedGitHub?.githubAccess}
                    {@const gitHubMessageId = dockedGitHub.id}
                    {#key gitHubMessageId}
                        <BotGitHubAccessCard
                            access={dockedGitHub.githubAccess}
                            refresh={$messages?.length}
                            nearby={!!proximityRoom}
                            messageId={gitHubMessageId}
                            onSay={(words, onNotSent) =>
                                room.sendMessageTracked
                                    ? room.sendMessageTracked(words, onNotSent)
                                    : room.sendMessage(words)}
                            onClose={() => {
                                closeGitHubAccess(gitHubMessageId);
                                gitHubClosedCount += 1;
                            }}
                        />
                    {/key}
                {/if}
                <!-- Someone asked to meet them: it waits in their own first Brick's chat, ahead of its suggestions -->
                {#if ownBrick?.isDefault && matrixRoom}
                    <MeetRequests />
                {/if}
                {#if brickCard && ownBrick && !(ownBrick.isDefault && $waitingMeetRequests.length > 0)}
                    <!-- The Brick's own suggestions (#1995), on the question card: ways to start, then ideas. A tap
                         sends the person's words; X closes the card and it stays closed. -->
                    {#key brickCardKey}
                        <BotAskCard
                            docked
                            ask={brickCard}
                            botName={ownBrick.name}
                            headLine={brickCard.id === BRICK_NEW_JOB_CARD && shownNewJob?.newJobOffer?.ask
                                ? $LL.chat.brick.newJobCard.head({ name: ownBrick.name })
                                : $LL.chat.brick.suggests({ name: ownBrick.name })}
                            compact={askCompact}
                            onTap={tapBrickCard}
                            onOpen={() => chatSheetSnapStore.set("full")}
                        />
                    {/key}
                {/if}
                {#if proximityRoom}
                    <!-- Round 8: while a voice bot takes your microphone in the group, a direct Stop listening -->
                    <VoiceListeningRow />
                {/if}
                {#if voiceDraftCard}
                    <!-- One card at most: with two voice bots in a bubble, the one addressed last -->
                    <VoiceDraftCard
                        draft={voiceDraftCard}
                        onEdit={editVoiceDraft}
                        onSend={(turnId) => proximityRoom?.sendVoiceDraft(turnId)}
                        onDiscard={(turnId) => proximityRoom?.discardVoiceDraft(turnId)}
                    />
                {/if}
                {#if formerBrick}
                    <p class="m-0 px-4 py-2 text-center text-xs text-white/60" data-testid="brickNoLonger">
                        {$LL.chat.brick.team.noLonger({ name: formerBrick.name })}
                    </p>
                {/if}
                {#key room.id}
                    <MessageInputBar
                        {room}
                        partner={$directPartner}
                        inputHint={botPlaceholder}
                        allowVoiceNotes={pendingRoom
                            ? false
                            : guestRoom
                            ? $guestTakes.notes
                            : partnerBotId === undefined || $botHears}
                        textOnly={pendingRoom !== undefined || (guestRoom !== undefined && !$guestTakes.files)}
                        bind:this={messageInputBarRef}
                    />
                {/key}
            {/if}
        {/if}
    {/if}
</div>

<style>
    /* Runs sit close together; a new run gets room for its label. Notices ("With …", joining, leaving) keep their own spacing. */
    li.run-start {
        padding-top: 8px;
    }

    li.run-continued {
        padding-top: 2px;
    }

    li.notice-after-message {
        padding-top: 8px;
    }

    /* Over the whole conversation while a file is dragged anywhere in the window. */
    .file-drop-target {
        position: absolute;
        inset: 6px;
        z-index: 60;
        display: grid;
        place-items: center;
        padding: 12px;
        border: 2px dashed #c4b5fd;
        border-radius: 16px;
        background: rgb(134 41 252 / 0.22);
        color: #fff;
        font-weight: 700;
        text-align: center;
        pointer-events: none;
    }
    /* The profile has no background of its own: it sits on the chat panel's surface, like the conversation. What it
       covers is hidden instead, and keeps its draft, files and scroll for when you come back. A swipe back shows it
       again under the level sliding away (#1553). */
    .profile-open:not(.peek-conversation) > :global(:not([data-chat-layer])) {
        visibility: hidden;
    }
    .shared-open:not(.peek-panel) > :global([data-chat-layer="panel"]) {
        visibility: hidden;
    }
    .room-title {
        margin: 0;
        padding-block: 0.25rem;
        border-radius: 0.75rem;
        color: inherit;
        font: inherit;
        text-align: start;
        background: transparent;
    }
    button.room-title:hover {
        background: rgba(255, 255, 255, 0.08);
    }
    button.room-title:focus-visible {
        outline: 2px solid rgba(196, 181, 253, 0.9);
        outline-offset: -2px;
    }
</style>
