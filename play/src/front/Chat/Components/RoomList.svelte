<script lang="ts">
    import { onMount } from "svelte";
    import { derived, writable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import LL from "../../../i18n/i18n-svelte";
    import { bricksPageOpenStore, chatSearchBarValue, findGroupOpenStore, navChat } from "../Stores/ChatStore";
    import { selectedRoomStore } from "../Stores/SelectRoomStore";
    import { chatBackPeekStore } from "../ChatBack";
    import { INITIAL_SIDEBAR_WIDTH, loginTokenErrorStore } from "../../Stores/ChatStore";
    import { userIsConnected } from "../../Stores/MenuStore";
    import getCloseImg from "../images/get-close.png";
    import ExternalComponents from "../../Components/ExternalModules/ExternalComponents.svelte";
    import { analyticsClient } from "../../Administration/AnalyticsClient";
    import { connectionManager } from "../../Connection/ConnectionManager";
    import type { ChatMessage } from "../Connection/ChatConnection";
    import type { ProximitySession } from "../Connection/Proximity/ProximitySessions";
    import { ROOM_MESSAGES_SESSION_ID, listableSessions } from "../Connection/Proximity/ProximitySessions";
    import WokaFromUserId from "../../Components/Woka/WokaFromUserId.svelte";
    import { readHadProximityChat, shouldShowSayHiCard } from "../Stores/SayHiCardStore";
    import { bricksWithoutChat } from "../Bricks/BrickChat";
    import { loadMyBricks, myBricksByChatId, myBricksSettled, refreshMyChatId } from "../Bricks/MyBricksStore";
    import { guestBrickEntries } from "../Bricks/GuestBrickStore";
    import BricksPage from "../Bricks/BricksPage.svelte";
    import ChatsList from "../../Components/Home/ChatsList.svelte";
    import { homeCardsStore, LIST_CARD_PX } from "../../Home/HomeCards";
    import { homeNavShownStore } from "../../Home/HomePanelStore";
    import RoomTimeline from "./Room/RoomTimeline.svelte";
    import ChatLoader from "./ChatLoader.svelte";
    import ChatError from "./ChatError.svelte";
    import FindGroup from "./FindGroup.svelte";
    import InviteFooter from "./InviteFooter.svelte";
    import RequireConnection from "./requireConnection.svelte";
    import RefreshChat from "./RefreshChat.svelte";
    import ProximityTopRow from "./TopRow/ProximityTopRow.svelte";
    import AreaChatRows from "./AreaRow/AreaChatRows.svelte";
    import OneList from "./OneList/OneList.svelte";
    import { brickEntry, type OneListEntry } from "./OneList/OneListStore";
    import { CHAT_LAYOUT_LIMIT, resolveChatLayout } from "./ChatLayout";
    import {
        IconChevronRight,
        IconCloudLock,
        IconMessage,
        IconRefresh,
        IconTools,
        IconUserCircle,
        IconWorldSearch,
    } from "@wa-icons";

    export let sideBarWidth: number = INITIAL_SIDEBAR_WIDTH;
    // Side by side with a thread, the Chats / People tabs sit over the list column only: the column starts below them.
    export let listTopInset = 0;

    const gameScene = gameManager.getChatGameScene();
    // The nearby chat comes with the room's connection: the saved conversations do not wait for it.
    let proximityChatRoom = gameScene.hasProximityChatRoom ? gameScene.proximityChatRoom : undefined;
    const proximityRoomStore = writable(proximityChatRoom);
    if (!proximityChatRoom) {
        gameScene
            .proximityChatRoomPromise()
            .then((room) => {
                proximityChatRoom = room;
                proximityRoomStore.set(room);
            })
            .catch((error: unknown) => console.error("Could not get the nearby chat", error));
    }
    const proximitySessions = derived<typeof proximityRoomStore, ProximitySession<ChatMessage>[]>(
        proximityRoomStore,
        (room, set) => room?.sessions.subscribe(set),
        []
    );
    const proximityUnread = derived<typeof proximityRoomStore, ReadonlyMap<string, number>>(
        proximityRoomStore,
        (room, set) => room?.unreadBySession.subscribe(set),
        new Map()
    );
    const chat = gameManager.chatConnection;
    const shouldRetrySendingEvents = chat.shouldRetrySendingEvents;
    const hasPeopleTab = gameScene.room.isChatOnlineListEnabled || gameScene.room.isChatDisconnectedListEnabled;

    const chatConnectionStatus = chat.connectionStatus;

    async function initChatConnectionEncryption() {
        try {
            await chat.initEndToEndEncryption();
        } catch (error) {
            console.error("Failed to initChatConnectionEncryption", error);
        }
        analyticsClient.startMatrixEncryptionConfiguration();
    }

    const isEncryptionRequiredAndNotSet = chat.isEncryptionRequiredAndNotSet;
    const isGuest = chat.isGuest;

    function openLiveProximityChat() {
        proximityChatRoom?.open();
    }

    function openSession(session: ProximitySession<ChatMessage>) {
        proximityChatRoom?.open(session.id);
    }

    // The proximity chats you had, one row each, sorted in with the saved conversations by their last message.
    // Only stays where someone wrote something get a row; the room messages get one when no stay is live.
    const proximityEntries: Readable<OneListEntry[]> = derived(
        [proximitySessions, proximityUnread, LL],
        ([$sessions, $unread, $LL]) =>
            listableSessions($sessions).map((session): OneListEntry => {
                // A conversation made of several stays adds up what you didn't read in each of them.
                const unreadCount = session.stayIds.reduce((total, id) => total + ($unread.get(id) ?? 0), 0);
                const title =
                    session.id === ROOM_MESSAGES_SESSION_ID
                        ? $LL.chat.session.roomMessages()
                        : session.isArea
                        ? session.label
                        : session.label || $LL.chat.proximity();
                return {
                    id: `proximity:${session.id}`,
                    kind: "proximity",
                    name: title,
                    timestamp: session.lastMessage?.date?.getTime() ?? session.endedAt ?? session.startedAt ?? 0,
                    unreadCount,
                    hasUnread: unreadCount > 0,
                    item: session,
                    searchNames: session.participants,
                };
            })
    );

    // Your own Brick (#1995) is in Chats from the start: until its chat exists it has a row of its own, sorted in by
    // when the Brick was made, with no unread badge. Read once the list shows, for a signed-in person only.
    onMount(() => {
        loadMyBricks().catch((error) => console.error(error));
    });
    // The chat signs in after the list can show: the Bricks' chat addresses are made from the person's own, known then.
    $: if ($chatConnectionStatus === "ONLINE") refreshMyChatId();
    const brickEntries: Readable<OneListEntry[]> = derived(
        [bricksWithoutChat(chat, myBricksByChatId), chatSearchBarValue],
        ([$bricks, $search]) => $bricks.map((brick) => brickEntry(brick, $search))
    );
    // A Brick's chat is a saved chat: its row shows only while the saved chat is connected. The Brick for guests (#1997)
    // is not a saved chat: its chat is the one the guest's device keeps, so its row shows whatever the connection says.
    const extraEntries: Readable<OneListEntry[]> = derived(
        [proximityEntries, brickEntries, chatConnectionStatus, guestBrickEntries],
        ([$proximity, $bricks, $status, $guestBrick]) => {
            const mine = $status === "ONLINE" && $bricks.length > 0 ? [...$proximity, ...$bricks] : $proximity;
            return $guestBrick.length > 0 ? [...mine, ...$guestBrick] : mine;
        }
    );
    $: hasGuestBrick = $guestBrickEntries.length > 0;
    // Until the Bricks are read, an empty list is not known to be empty: the card for an empty list waits for them.
    $: bricksKnown = !$userIsConnected || $myBricksSettled;

    // The live card shows while you're in a bubble, a meeting or a zone.
    let liveCardVisible = false;
    $: hasProximityHistory = $proximityEntries.length > 0;

    // The "Say hi in person" card is the empty state of this list: it shows to a player with no chats, and never again
    // once they had a proximity chat on this device (proximity history itself is only kept until the page reloads; the
    // proximity chat room remembers the first chat as it ends, and the list's own history covers the rest of this visit).
    const hadProximityChatBefore = readHadProximityChat();
    // Set by the list below, which only exists once the saved chats are loaded. While the chat is connecting or in
    // error the saved chats are not known yet (the loader or the error shows). Offline there are none to list.
    let listEmpty = false;
    $: savedChatsEmpty =
        $chatConnectionStatus === "ONLINE"
            ? bricksKnown
                ? listEmpty
                : undefined
            : $chatConnectionStatus === "OFFLINE" || !$userIsConnected
            ? true
            : undefined;
    $: showSayHiCard = shouldShowSayHiCard({
        liveCardVisible,
        hasProximityHistory,
        hadProximityChatBefore,
        savedChatsEmpty,
    });

    // One rule for both the columns and the list: at 670px and wider, list and thread sit side by side.
    // Below that, an open thread takes the whole panel, and the list (with the Chats / People tabs) hides.
    // A swipe back from a conversation draws all chats under it, in the same place (#1553). The conversation stays on
    // top, above the Chats and People tabs (z-40) that come back with the list.
    $: peekList = $chatBackPeekStore === "list" && sideBarWidth < CHAT_LAYOUT_LIMIT && $selectedRoomStore !== undefined;
    $: layout = resolveChatLayout(sideBarWidth, CHAT_LAYOUT_LIMIT, $selectedRoomStore !== undefined && !peekList);
    $: displayTwoColumnLayout = layout.twoColumns;

    const isMatrixChatEnabled = gameScene.room.isMatrixChatEnabled;
</script>

<div
    class="chat-columns overflow-y-auto overflow-x-hidden h-full grid grid-rows-[1fr_auto] {displayTwoColumnLayout &&
    $navChat.key === 'chat'
        ? 'grid-cols-[auto_1fr]'
        : 'grid-cols-[1fr]'}"
>
    {#if layout.showList}
        <div
            data-chat-layer="list"
            class="w-full flex flex-col border border-solid border-y-0 border-l-0 border-white/10 relative overflow-y-auto overflow-x-none"
            style={displayTwoColumnLayout
                ? `width:${$homeCardsStore ? LIST_CARD_PX : 335}px ;flex : 0 0 auto; margin-top: ${listTopInset}px`
                : peekList
                ? `grid-area: 1 / 1; margin-top: ${listTopInset}px`
                : ``}
        >
            {#if $findGroupOpenStore && $chatConnectionStatus === "ONLINE"}
                <FindGroup />
            {:else if $bricksPageOpenStore && $userIsConnected}
                <BricksPage />
            {:else if $homeNavShownStore}
                <ChatsList
                    {proximityChatRoom}
                    {extraEntries}
                    onOpenLive={openLiveProximityChat}
                    onOpenSession={openSession}
                />
            {:else}
                {#if $shouldRetrySendingEvents}
                    <RefreshChat />
                {/if}
                <!-- Only the list scrolls, as on the People tab: the tabs above and the footer below (Invite, search, "+") stay
                     put, and the footer sits under the last row instead of over it (often on a phone's chat sheet). -->
                <div class="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto pt-1" data-testid="chatsList">
                    {#if $chatConnectionStatus === "CONNECTING" && $userIsConnected}
                        <ChatLoader label={$LL.chat.connecting()} />
                    {/if}
                    {#if $chatConnectionStatus === "ON_ERROR" && $userIsConnected}
                        <ChatError />
                    {/if}

                    {#if $loginTokenErrorStore && !(!$userIsConnected && isMatrixChatEnabled)}
                        <RequireConnection>
                            <span slot="emoji">
                                <IconRefresh font-size="50" />
                            </span>
                            <span slot="title">
                                {$LL.chat.loginTokenError()}
                            </span>
                            <span slot="button-label">
                                {$LL.chat.reconnect()}
                            </span>
                        </RequireConnection>
                    {/if}

                    <!-- What you're in the middle of: the live proximity chat, then the area chats you stand in. -->
                    <div class="flex flex-col px-2 pb-1 empty:hidden">
                        {#if proximityChatRoom}
                            <ProximityTopRow
                                {proximityChatRoom}
                                onOpen={openLiveProximityChat}
                                bind:visible={liveCardVisible}
                            />
                        {/if}
                        <AreaChatRows />
                    </div>
                    {#if showSayHiCard}
                        <!-- Nothing yet: say how it starts, and offer the People tab. -->
                        <section class="u-glass-warm mx-4 mb-2 rounded-2xl p-4" data-testid="nearbyHint">
                            <div class="flex items-start gap-3">
                                <div class="flex h-11 w-11 shrink-0 items-end justify-center" aria-hidden="true">
                                    <WokaFromUserId userId={-1} customWidth="40px" placeholderSrc="" />
                                </div>
                                <div class="flex min-w-0 flex-col gap-0.5">
                                    <h3 class="u-text-gradient m-0 text-base font-bold leading-6">
                                        {$LL.chat.here.title()}
                                    </h3>
                                    <p class="m-0 text-sm leading-5 text-white/75">{$LL.chat.here.hint()}</p>
                                </div>
                            </div>
                            {#if hasPeopleTab}
                                <button
                                    type="button"
                                    class="u-cta mt-3 flex h-11 w-full items-center justify-center gap-1.5 rounded-xl px-4 text-sm font-bold"
                                    data-testid="nearbyHintPeople"
                                    on:click={() => navChat.switchToUserList()}
                                >
                                    {$LL.chat.here.seeWhoIsHere()}
                                    <IconChevronRight font-size="16" class="rtl:-scale-x-100" aria-hidden="true" />
                                </button>
                            {/if}
                        </section>
                    {/if}
                    {#if $chatConnectionStatus === "ONLINE" || hasProximityHistory || hasGuestBrick}
                        <!-- One list: proximity chats you had, DMs, groups, invitations and folders, newest first. -->
                        <div class="px-2 pb-2">
                            <OneList
                                {extraEntries}
                                showEmpty={$chatConnectionStatus === "ONLINE" && !showSayHiCard}
                                bind:isEmpty={listEmpty}
                                onOpenSession={openSession}
                            />
                        </div>
                    {/if}
                    {#if !$userIsConnected && isMatrixChatEnabled}
                        <!-- Guests: under the conversations, so what you had stays together at the top. -->
                        <section
                            class="u-glass mx-4 mb-2 rounded-2xl px-4 pt-4 pb-4 text-sm text-white/80"
                            aria-labelledby="chatGuestTitle"
                            data-testid="chatGuestCard"
                        >
                            <span class="u-eyebrow">{$LL.chat.guest.eyebrow()}</span>
                            <h3 id="chatGuestTitle" class="u-text-gradient m-0 mt-1.5 text-base font-bold leading-6">
                                {$LL.chat.guest.title()}
                            </h3>
                            <p class="m-0 mt-1 text-xs leading-5 text-white/60">{$LL.chat.guest.intro()}</p>
                            <ul class="m-0 mt-3 flex list-none flex-col gap-2.5 p-0 text-[13px] leading-5">
                                <li class="flex items-start gap-3">
                                    <span class="guest-tile" aria-hidden="true"><IconTools font-size="18" /></span>
                                    <span>{$LL.chat.guest.build()}</span>
                                </li>
                                <li class="flex items-start gap-3">
                                    <span class="guest-tile" aria-hidden="true"><IconWorldSearch font-size="18" /></span
                                    >
                                    <span>{$LL.chat.guest.orbit()}</span>
                                </li>
                                <li class="flex items-start gap-3">
                                    <span class="guest-tile" aria-hidden="true"><IconMessage font-size="18" /></span>
                                    <span>{$LL.chat.guest.messageAnyone()}</span>
                                </li>
                                <li class="flex items-start gap-3">
                                    <span class="guest-tile" aria-hidden="true"><IconUserCircle font-size="18" /></span>
                                    <span>{$LL.chat.guest.keepWoka()}</span>
                                </li>
                            </ul>
                            <a
                                class="u-cta mt-4 flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-4 text-sm font-bold no-underline hover:no-underline"
                                href="/login"
                                data-testid="chatGuestSignIn"
                                on:click|preventDefault={() => {
                                    analyticsClient.login();
                                    connectionManager.goToSignIn();
                                }}
                            >
                                <span>{$LL.chat.guest.action()}</span>
                                <IconChevronRight font-size="16" class="shrink-0 rtl:-scale-x-100" aria-hidden="true" />
                            </a>
                        </section>
                    {/if}
                </div>
                <InviteFooter />
            {/if}
        </div>
    {/if}
    {#if $selectedRoomStore !== undefined}
        <div
            class="overflow-y-auto"
            data-chat-layer="thread"
            style={peekList ? "grid-area: 1 / 1; position: relative; z-index: 41;" : undefined}
        >
            {#key $selectedRoomStore.id}
                <RoomTimeline room={$selectedRoomStore} besideList={displayTwoColumnLayout} />
            {/key}
        </div>
    {:else if $selectedRoomStore === undefined && sideBarWidth >= CHAT_LAYOUT_LIMIT}
        <div class="flex flex-col flex-1 ps-4 items-center pt-8">
            <div class="text-center px-3 max-w-md">
                <img src={getCloseImg} alt="Discussion bubble" draggable="false" />
                <div class="text-lg font-bold text-center">{$LL.chat.noRoomOpen()}</div>
                <div class="text-sm opacity-50 text-center">
                    {$LL.chat.noRoomOpenDescription()}
                </div>
            </div>
        </div>
    {/if}

    <div class="w-full flex flex-col col-span-2 h-fit">
        <ExternalComponents zone="chatBand" />
        {#if $isEncryptionRequiredAndNotSet === true && $isGuest === false}
            <div class="w-full">
                <button
                    data-testid="restoreEncryptionButton"
                    on:click|stopPropagation={initChatConnectionEncryption}
                    class="text-white flex gap-2 justify-center w-full bg-neutral hover:bg-neutral-600 hover:brightness-100 m-0 rounded-none py-2 px-3 appearance-none"
                >
                    <IconCloudLock font-size="20" />
                    <div class="text-sm font-bold grow text-start">
                        {$LL.chat.e2ee.encryptionNotConfigured()}
                    </div>
                    <div class="text-xs rounded border border-solid border-white py-0.5 px-1.5 group-hover:bg-white/10">
                        {$LL.chat.e2ee.configure()}
                    </div>
                </button>
            </div>
        {/if}
    </div>
</div>

<style>
    /* The guest card's icons: plain white, with no box behind them, like the game menu's. */
    .guest-tile {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 1.25rem;
        height: 1.25rem;
        flex-shrink: 0;
        color: #fff;
    }
</style>
