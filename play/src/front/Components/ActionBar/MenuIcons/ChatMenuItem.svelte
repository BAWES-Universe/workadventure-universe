<script lang="ts">
    import { derived, get } from "svelte/store";
    import { createEventDispatcher } from "svelte";
    import { navChat } from "../../../Chat/Stores/ChatStore";
    import { analyticsClient } from "../../../Administration/AnalyticsClient";
    import MessageCircleIcon from "../../Icons/MessageCircleIcon.svelte";
    import ActionBarButton from "../ActionBarButton.svelte";
    import { activeSubMenuStore, menuVisiblilityStore } from "../../../Stores/MenuStore";
    import { chatVisibilityStore, chatZoneLiveStore, requestChatComposerFocus } from "../../../Stores/ChatStore";
    import { openChat } from "../../../Chat/openChat";
    import LL from "../../../../i18n/i18n-svelte";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import { selectedRoomStore } from "../../../Chat/Stores/SelectRoomStore";
    import type { ChatRoom } from "../../../Chat/Connection/ChatConnection";
    import { unopenedBrickCountOf } from "../../../Chat/Bricks/BrickChat";
    import { loadMyBricks, refreshMyChatId } from "../../../Chat/Bricks/MyBricksStore";

    export let last: boolean | undefined = undefined;
    export let chatEnabledInAdmin = false;
    /** The Picture in Picture button: it always ends with the chat open and the cursor in the message box. */
    export let alwaysOpen = false;

    const proximityChatRoom = gameManager.getCurrentGameScene().proximityChatRoom;

    const dispatch = createEventDispatcher<{
        click: void;
    }>();

    function toggleChat() {
        if (!$chatVisibilityStore) {
            menuVisiblilityStore.set(false);
            activeSubMenuStore.activateByIndex(0);
        }

        if ($chatVisibilityStore && !alwaysOpen) {
            chatVisibilityStore.set(false);
        } else if (!$chatVisibilityStore) {
            openChat("button");
        }
        dispatch("click");
    }

    const shortcut = ["c"];

    let chatAvailable = false;
    gameManager
        .getChatConnection()
        .then(() => {
            chatAvailable = true;
        })
        .catch((e: unknown) => {
            console.error("Could not get chat", e);
        });

    // Create derived stores that subscribe to all unreadNotificationCount stores for real-time updates
    const nbUnreadRoomsMessages = derived(
        gameManager.chatConnection.rooms,
        (rooms, set) => {
            // Subscribe to all room unreadNotificationCount stores
            const unsubscribes = rooms.map((room) =>
                room.unreadNotificationCount.subscribe(() => {
                    const total = rooms.reduce((acc: number, r: ChatRoom) => acc + get(r.unreadNotificationCount), 0);
                    set(total);
                })
            );
            // Initial calculation
            const total = rooms.reduce((acc: number, r: ChatRoom) => acc + get(r.unreadNotificationCount), 0);
            set(total);
            // Cleanup function
            return () => unsubscribes.forEach((unsub) => unsub());
        },
        0
    );

    const nbUnreadDirectRoomsMessages = derived(
        gameManager.chatConnection.directRooms,
        (directRooms, set) => {
            // Subscribe to all direct room unreadNotificationCount stores
            const unsubscribes = directRooms.map((room) =>
                room.unreadNotificationCount.subscribe(() => {
                    const total = directRooms.reduce(
                        (acc: number, r: ChatRoom) => acc + get(r.unreadNotificationCount),
                        0
                    );
                    set(total);
                })
            );
            // Initial calculation
            const total = directRooms.reduce((acc: number, r: ChatRoom) => acc + get(r.unreadNotificationCount), 0);
            set(total);
            // Cleanup function
            return () => unsubscribes.forEach((unsub) => unsub());
        },
        0
    );

    const nbUnreadInvitationsMessages = derived(
        gameManager.chatConnection.invitations,
        (invitations, set) => {
            // Subscribe to all invitation unreadNotificationCount stores
            const unsubscribes = invitations.map((room) =>
                room.unreadNotificationCount.subscribe(() => {
                    const total = invitations.reduce(
                        (acc: number, r: ChatRoom) => acc + get(r.unreadNotificationCount),
                        0
                    );
                    set(total);
                })
            );
            // Initial calculation
            const total = invitations.reduce((acc: number, r: ChatRoom) => acc + get(r.unreadNotificationCount), 0);
            set(total);
            // Cleanup function
            return () => unsubscribes.forEach((unsub) => unsub());
        },
        0
    );

    // Proximity chat room is already a store, so we can use it directly
    const nbUnreadProximityChatRoomMessages = proximityChatRoom.unreadNotificationCount;

    // A mention of this person that is still unread, in the nearby chat or in any group chat: the badge is gold with an @
    const nbUnreadMentionsInRooms = derived(
        gameManager.chatConnection.rooms,
        (rooms, set) => {
            const total = () =>
                rooms.reduce((acc: number, r: ChatRoom) => acc + (r.unreadMentions ? get(r.unreadMentions) : 0), 0);
            const unsubscribes = rooms.flatMap((room) =>
                room.unreadMentions ? [room.unreadMentions.subscribe(() => set(total()))] : []
            );
            set(total());
            return () => unsubscribes.forEach((unsub) => unsub());
        },
        0
    );
    const nbUnreadMentionsNearby = proximityChatRoom.unreadMentions;
    $: hasUnreadMention = $nbUnreadMentionsInRooms + $nbUnreadMentionsNearby > 0;

    // A Brick the person never opened counts as one unread message: the same count the Brick's row and the Chats tab carry
    const nbUnopenedBricks = unopenedBrickCountOf(gameManager.chatConnection);
    // The Bricks are listed once the chats are online, so the count is right before the Chats list was ever opened
    const chatStatus = gameManager.chatConnection.connectionStatus;
    $: if ($chatStatus === "ONLINE") {
        refreshMyChatId();
        loadMyBricks().catch((error: unknown) => console.error(error));
    }

    // Calculate total unread count and format it (max 99+)
    $: totalUnreadCount =
        $nbUnopenedBricks +
        $nbUnreadRoomsMessages +
        $nbUnreadDirectRoomsMessages +
        $nbUnreadInvitationsMessages +
        $nbUnreadProximityChatRoomMessages;
    $: displayCount = totalUnreadCount > 99 ? "99+" : totalUnreadCount.toString();
</script>

<ActionBarButton
    on:click={() => {
        toggleChat();
        navChat.switchToChat();
        if (!chatEnabledInAdmin) {
            selectedRoomStore.set(proximityChatRoom);
            proximityChatRoom.hasUnreadMessages.set(false);
            proximityChatRoom.unreadNotificationCount.set(0);
        }
        if (alwaysOpen) requestChatComposerFocus();
        analyticsClient.openedChat();
    }}
    classList="group/btn-message-circle rounded-e-xl pe-2 {last ? '' : '@sm/actions:rounded-e-none @sm/actions:pe-0'}"
    tooltipTitle={$LL.actionbar.help.chat.title()}
    desc={$LL.actionbar.help.chat.desc()}
    media="./static/Videos/Chat.mp4"
    tooltipShortcuts={shortcut}
    dataTestId="chat-btn"
    state={chatAvailable ? "normal" : "disabled"}
    {last}
    disabledHelp={false}
>
    <MessageCircleIcon />
</ActionBarButton>
{#if $chatZoneLiveStore || totalUnreadCount > 0 || hasUnreadMention}
    <div>
        <span class="w-4 h-4 block rounded-full absolute -top-1 start-1 animate-ping bg-white" />
        <span class="w-3 h-3 block rounded-full absolute -top-0.5 start-1.5 bg-white" />
    </div>
{/if}
{#if totalUnreadCount > 0 || hasUnreadMention}
    <div
        class="{hasUnreadMention
            ? 'chat-mention-badge'
            : 'u-badge'} chat-unread-badge absolute -top-2 start-0 flex min-w-5 h-5 px-1 items-center justify-center text-sm font-bold leading-none tabular-nums rounded-full z-10"
        data-testid="chatUnreadBadge"
        data-mention={hasUnreadMention ? "true" : undefined}
        aria-label={hasUnreadMention ? $LL.chat.mentions.unreadMention() : undefined}
    >
        {hasUnreadMention ? "@" : displayCount}
    </div>
{/if}

<style>
    /* A mention of this person waits: the badge is gold and says @ */
    .chat-mention-badge {
        background: #f2b632;
        color: #1a1400;
    }
    /* A thin ink ring keeps the count apart from the chat button it sits on. */
    .chat-unread-badge {
        box-shadow: 0 0 0 2px #0a0814, 0 2px 8px -2px rgba(134, 41, 252, 0.8);
    }
</style>
