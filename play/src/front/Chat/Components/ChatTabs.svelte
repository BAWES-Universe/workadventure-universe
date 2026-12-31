<script lang="ts">
    import ChatTabPair from "./ChatTabPair.svelte";
    import { derived } from "svelte/store";
    import type { Readable } from "svelte/store";
    import { navChat } from "../Stores/ChatStore";
    import LL from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { unopenedBrickCountOf } from "../Bricks/BrickChat";
    import { chatCarriesItsCloseStore } from "../ChatSidebarWidthStore";
    import { selectedRoomStore } from "../Stores/SelectRoomStore";
    import { INITIAL_SIDEBAR_WIDTH } from "../../Stores/ChatStore";
    import ChatActionMenu from "./ChatActionMenu.svelte";

    /**
     * The top row of the chat: the Chats and People tabs and, on narrow screens, the close button.
     * It is mounted once, above the lists, so the gradient pill really slides from one tab to the other:
     * mounted inside each list it was re-created on every switch, and the slide never played.
     * The only presence number is on the People tab: everyone online in this world, this tab and its clones
     * included. Nothing here repeats it.
     */
    export let sideBarWidth: number = INITIAL_SIDEBAR_WIDTH;

    const gameScene = gameManager.getChatGameScene();
    const chat = gameManager.chatConnection;
    const hasChatsTab = gameScene.room.isChatEnabled;
    const hasPeopleTab = gameScene.room.isChatOnlineListEnabled || gameScene.room.isChatDisconnectedListEnabled;
    const showPeopleCount = gameScene.room.isChatOnlineListEnabled;
    const worldUserCount = gameScene.worldPeopleCounter;
    const proximityChatRoom = gameScene.proximityChatRoom;
    const proximityUnread = proximityChatRoom.hasUnreadMessages;

    // A dot on the Chats tab when any saved conversation or the proximity chat has something unread.
    const savedUnread: Readable<boolean> = derived(
        [chat.rooms, chat.directRooms],
        ([$rooms, $directRooms], set) => {
            const all = [...$rooms, ...$directRooms];
            if (all.length === 0) {
                set(false);
                return;
            }
            return derived(
                all.map((room) => room.hasUnreadMessages),
                ($flags) => $flags.some(Boolean)
            ).subscribe(set);
        },
        false
    );

    // A Brick the person never opened counts as one unread message, the same count the Brick's row and the chat button carry
    const unopenedBricks = unopenedBrickCountOf(chat);

    $: isInSpecificDiscussion = $selectedRoomStore !== undefined;
    $: hasUnreadChats = $savedUnread || $proximityUnread || $unopenedBricks > 0;
    $: activeTab = $navChat.key === "users" ? "people" : $navChat.key === "chat" ? "chats" : undefined;
</script>

<div class="relative z-40 w-full">
    <div class="flex items-center gap-2 px-4 pt-2 pb-1">
        {#if hasChatsTab && hasPeopleTab}
            <ChatTabPair
                {sideBarWidth}
                second={activeTab === undefined ? undefined : activeTab === "people"}
                onFirst={() => navChat.switchToChat()}
                onSecond={() => navChat.switchToUserList()}
                firstId="chatTabChats"
                secondId="chatTabPeople"
            >
                <svelte:fragment slot="first">
                    <span class="truncate">{$LL.chat.header.tabChats()}</span>
                    {#if hasUnreadChats}
                        <span
                            class="chat-tab-dot h-2 w-2 shrink-0 rounded-full bg-secondary-200"
                            role="img"
                            aria-label={$LL.chat.header.unreadChats()}
                            data-testid="chatTabChatsUnread"
                        />
                    {/if}
                </svelte:fragment>
                <svelte:fragment slot="second">
                    <span class="truncate">{$LL.chat.header.tabPeople()}</span>
                    {#if showPeopleCount && $worldUserCount > 0}
                        <span
                            class="chat-tab-count shrink-0 rounded-full px-1.5 text-[11px] font-bold tabular-nums leading-4"
                            aria-label={$LL.chat.header.peopleOnline({ count: $worldUserCount })}
                            title={$LL.chat.header.peopleOnline({ count: $worldUserCount })}
                            data-testid="chatTabPeopleCount">{$worldUserCount}</span
                        >
                    {/if}
                </svelte:fragment>
            </ChatTabPair>
        {:else}
            <div class="grow min-w-0 px-2 text-md font-bold truncate">
                {#if $navChat.key === "users"}
                    {$LL.chat.header.tabPeople()}
                {:else}
                    {$LL.chat.header.tabChats()}
                {/if}
            </div>
        {/if}
        <div class="relative shrink-0">
            <ChatActionMenu hasCloseChat={$chatCarriesItsCloseStore && !isInSpecificDiscussion} />
        </div>
    </div>
</div>

<style>
    .chat-tab-count {
        background: rgb(255 255 255 / 0.1);
        color: rgb(255 255 255 / 0.85);
        transition: background-color 150ms ease, color 150ms ease;
    }

    :global(.chat-tab.is-active) .chat-tab-count {
        background: #e9c74c;
        color: #1b1233;
    }
</style>
