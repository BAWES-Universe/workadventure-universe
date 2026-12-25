<script lang="ts">
    import { onMount, setContext } from "svelte";
    import { derived, readable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import { flip } from "svelte/animate";
    import { fade } from "svelte/transition";
    import LL from "../../../../i18n/i18n-svelte";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import type {
        ChatRoom,
        ChatRoomMembershipManagement,
        ChatRoomModeration,
        ChatRoomNotificationControl,
        RoomFolder as RoomFolderType,
        ChatMessage,
    } from "../../Connection/ChatConnection";
    import type { ProximitySession } from "../../Connection/Proximity/ProximitySessions";
    import { chatSearchBarValue } from "../../Stores/ChatStore";
    import { areaChatRooms } from "../../Stores/AreaPresenceStore";
    import {
        PERSON_COLOUR_CONTEXT,
        NAME_BY_CHAT_ID_CONTEXT,
        WOKA_BY_CHAT_ID_CONTEXT,
        createColourByChatIdStore,
        createNameByChatIdStore,
        createWokaByChatIdStore,
        personColour,
    } from "../../Stores/ChatUserWokaStore";
    import { currentChatPeopleStore } from "../../Stores/ChatPeopleLookup";
    import type { PersonColourOf } from "../../Stores/ChatUserWokaStore";
    import Room from "../Room/Room.svelte";
    import RoomInvitation from "../Room/RoomInvitation.svelte";
    import RoomFolder from "../RoomFolder.svelte";
    import ProximitySessionRow from "../TopRow/ProximitySessionRow.svelte";
    import type { BrickCard } from "../../Bricks/Brick";
    import BrickRow from "../../Bricks/BrickRow.svelte";
    import { myDeletedBrickChatIds, withMyBricks } from "../../Bricks/MyBricksStore";
    import type { OneListEntry } from "./OneListStore";
    import {
        ONE_LIST_FREEZE_CONTEXT,
        OrderFreeze,
        createOneListStore,
        directRoomsWithStore,
        freezeWhileHeld,
    } from "./OneListStore";

    type ManagedRoom = ChatRoom & ChatRoomMembershipManagement & ChatRoomModeration & ChatRoomNotificationControl;

    /** Rows rendered before "Show more": enough for everyday use, light on a phone with hundreds of rooms. */
    const PAGE_SIZE = 50;

    /** The proximity chats you had, as rows, from the parent. */
    export let extraEntries: Readable<OneListEntry[]> = readable([]);
    /** Whether an empty list says so; off while the saved chat is not connected, so guests see no empty text. */
    export let showEmpty = true;
    /** Nothing in the list and nothing typed in the search: the parent can show its own empty state instead. */
    export let isEmpty = false;
    /** Opens a proximity chat you had. */
    export let onOpenSession: (session: ProximitySession<ChatMessage>) => void = () => undefined;
    /** Narrows the list to some of its rows. */
    export let only: ((entry: OneListEntry) => boolean) | undefined = undefined;
    /** What an empty list says, when it is not the usual line. */
    export let emptyText: string | undefined = undefined;
    /** What the list is searched by. */
    export let search: Readable<string> = chatSearchBarValue;
    /** No row shows, whether something is searched for or not. */
    export let hasNone = false;

    const chat = gameManager.chatConnection;
    // Area chat rooms have their own row, and the chat of a Brick its owner deleted waits out of sight for Undo (#1996)
    const deletedBrickRoomIds = directRoomsWithStore(chat.directRooms, myDeletedBrickChatIds, chat.folders);
    const hiddenRoomIds: Readable<ReadonlySet<string>> = derived(
        [areaChatRooms.hiddenRoomIds, deletedBrickRoomIds],
        ([$area, $deleted]) => ($deleted.length === 0 ? $area : new Set([...$area, ...$deleted]))
    );

    const entries = createOneListStore({
        directRooms: chat.directRooms,
        rooms: chat.rooms,
        invitations: chat.invitations,
        folders: chat.folders,
        // Area chat rooms have their own row under the top row and never show here, even while joining or leaving.
        hiddenRoomIds,
        search,
        extraEntries,
    });

    // Nothing reorders while a finger or pointer is down on a row, or while a row menu is open.
    // Per tab and in memory, like everything else in the list.
    const orderFreeze = new OrderFreeze();
    setContext(ONE_LIST_FREEZE_CONTEXT, orderFreeze);
    // One lookup for every row: direct chats show the other person's woka when the room has no picture.
    // People outside the world (a direct chat with someone away) are asked of Orbit and fill in what the world lacks.
    // The person's own Bricks stand in no room: their name and picture come with them (#1995).
    const chatPeople = withMyBricks(currentChatPeopleStore());
    setContext(
        WOKA_BY_CHAT_ID_CONTEXT,
        createWokaByChatIdStore(gameManager.getCurrentGameScene().userProviderMerger, chatPeople)
    );
    // The name each person goes by in Universe, so a rename in the game shows in the chat.
    setContext(
        NAME_BY_CHAT_ID_CONTEXT,
        createNameByChatIdStore(gameManager.getCurrentGameScene().userProviderMerger, chatPeople)
    );
    // A direct chat's row shows the other person's woka on their colour from People, as inside the chat.
    setContext<Readable<PersonColourOf>>(
        PERSON_COLOUR_CONTEXT,
        derived(
            createColourByChatIdStore(gameManager.getCurrentGameScene().userProviderMerger),
            ($colourByChatId) => (chatId: string | undefined, name: string | undefined) =>
                personColour($colourByChatId, chatId, name)
        )
    );
    const displayed = freezeWhileHeld(entries, orderFreeze.held);
    const pointerHolder = {};

    function onPointerDown() {
        orderFreeze.hold(pointerHolder);
    }

    function onPointerUp() {
        orderFreeze.release(pointerHolder);
    }

    let reducedMotion = false;
    onMount(() => {
        window.addEventListener("pointerup", onPointerUp);
        window.addEventListener("pointercancel", onPointerUp);
        window.addEventListener("blur", onPointerUp);

        const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
        const onChange = (event: MediaQueryListEvent) => (reducedMotion = event.matches);
        if (query) {
            reducedMotion = query.matches;
            query.addEventListener("change", onChange);
        }

        return () => {
            window.removeEventListener("pointerup", onPointerUp);
            window.removeEventListener("pointercancel", onPointerUp);
            window.removeEventListener("blur", onPointerUp);
            query?.removeEventListener("change", onChange);
            orderFreeze.release(pointerHolder);
        };
    });

    let showAll = false;

    function asRoom(entry: OneListEntry): ManagedRoom {
        return entry.item as ManagedRoom;
    }

    function asInvitation(entry: OneListEntry): ChatRoom & ChatRoomMembershipManagement {
        return entry.item as ChatRoom & ChatRoomMembershipManagement;
    }

    function asFolder(entry: OneListEntry): RoomFolderType & ChatRoomModeration {
        return entry.item as RoomFolderType & ChatRoomModeration;
    }

    function asSession(entry: OneListEntry): ProximitySession<ChatMessage> {
        return entry.item as ProximitySession<ChatMessage>;
    }

    function asBrick(entry: OneListEntry): BrickCard {
        return entry.item as BrickCard;
    }

    $: duration = reducedMotion ? 0 : 220;
    $: rows = only ? $displayed.filter(only) : $displayed;
    $: visibleEntries = showAll ? rows : rows.slice(0, PAGE_SIZE);
    $: hiddenCount = Math.max(0, rows.length - PAGE_SIZE);
    $: isSearching = $search.trim() !== "";
    $: hasNone = rows.length === 0;
    $: isEmpty = rows.length === 0 && !isSearching;
</script>

<!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
<ul
    class="one-list m-0 p-0 list-none flex flex-col"
    aria-label={$LL.chat.oneList.label()}
    data-testid="oneChatList"
    on:pointerdown={onPointerDown}
>
    {#each visibleEntries as entry (entry.id)}
        <li
            class="one-list-item relative"
            data-testid="oneChatListItem"
            data-kind={entry.kind}
            data-room-id={entry.id}
            animate:flip={{ duration }}
            in:fade={{ duration }}
        >
            {#if entry.kind === "proximity"}
                <ProximitySessionRow
                    session={asSession(entry)}
                    unreadCount={entry.unreadCount}
                    onOpen={() => onOpenSession(asSession(entry))}
                />
            {:else if entry.kind === "brick"}
                <BrickRow brick={asBrick(entry)} />
            {:else if entry.kind === "invitation"}
                <RoomInvitation room={asInvitation(entry)} />
            {:else if entry.kind === "folder"}
                <RoomFolder
                    folder={asFolder(entry)}
                    rootFolder={true}
                    summary={{
                        timestamp: entry.timestamp,
                        unreadCount: entry.unreadCount,
                        hasUnread: entry.hasUnread,
                    }}
                />
            {:else}
                <Room room={asRoom(entry)} />
            {/if}
        </li>
    {/each}
</ul>

{#if hiddenCount > 0}
    <div class="flex justify-center px-2 pt-1 pb-2">
        <button
            class="m-0 h-9 w-full rounded-lg text-sm text-white/60 hover:text-white hover:bg-white/10"
            data-testid="oneChatListShowMore"
            on:click={() => (showAll = !showAll)}
        >
            {showAll ? $LL.chat.showLess() : $LL.chat.showMore({ number: hiddenCount })}
        </button>
    </div>
{/if}

{#if showEmpty && rows.length === 0}
    <p class="m-0 px-4 py-6 text-center text-sm text-white/50" data-testid="oneChatListEmpty">
        {emptyText ?? (isSearching ? $LL.chat.oneList.noResults() : $LL.chat.oneList.empty())}
    </p>
{/if}

<style>
    /* Subtle separators that start after the avatar, like the apps people know. RTL-aware. */
    .one-list-item + .one-list-item::before {
        content: "";
        position: absolute;
        top: 0;
        inset-inline-start: 3.75rem;
        inset-inline-end: 0.5rem;
        height: 1px;
        background: rgb(255 255 255 / 0.06);
        pointer-events: none;
    }
</style>
