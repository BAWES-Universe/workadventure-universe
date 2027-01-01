<script lang="ts">
    import { getContext, hasContext } from "svelte";
    import { get, readable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import type { RoomFolder, ChatRoom, ChatRoomModeration } from "../Connection/ChatConnection";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { chatSearchBarValue } from "../Stores/ChatStore";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import { areaChatRooms, withoutAreaChatRooms } from "../Stores/AreaPresenceStore";
    import { myBricksByChatId, myDeletedBrickChatIds } from "../Bricks/MyBricksStore";
    import { NAME_BY_CHAT_ID_CONTEXT } from "../Stores/ChatUserWokaStore";
    import Room from "./Room/Room.svelte";
    import CreateRoomOrFolderOption from "./Room/CreateRoomOrFolderOption.svelte";
    import ShowMore from "./ShowMore.svelte";
    import RoomInvitation from "./Room/RoomInvitation.svelte";
    import RoomSuggested from "./Room/RoomSuggested.svelte";
    import { formatRowTime, formatUnreadCount } from "./OneList/OneListOrder";
    import type { ActivitySummary } from "./OneList/OneListOrder";
    import { minuteClock } from "./OneList/MinuteClock";
    import { botChatIdsStore, directRoomsWithStore, roomMatchesSearch, shownChatNames } from "./OneList/OneListStore";
    import { IconChevronUp, IconFolder } from "@wa-icons";

    export let rootFolder: boolean;
    export let folder: RoomFolder & ChatRoomModeration;
    /** In the one list: the newest message and the unread count across the folder's rooms. */
    export let summary: ActivitySummary | undefined = undefined;
    $: ({ name, folders, invitations, rooms, id, suggestedRooms, joinableRooms } = folder);
    let isOpen: boolean = localUserStore.hasFolderOpened(folder.id) ?? false;
    let joinableRoomsOpen = false;
    const isFoldersOpen: { [key: string]: boolean } = {};

    // Search in an open folder goes by the names its rows show, like the one list
    const nameByChatId: Readable<Map<string, string>> = hasContext(NAME_BY_CHAT_ID_CONTEXT)
        ? getContext(NAME_BY_CHAT_ID_CONTEXT)
        : readable(new Map<string, string>());
    $: shownName = shownChatNames($nameByChatId, new Set($myBricksByChatId.keys()), localUserStore.getChatId());

    // Area chat rooms have their own row under the top row and never show in a folder either.
    const hiddenAreaRoomIds = areaChatRooms.hiddenRoomIds;

    // The chat of a Brick its owner deleted waits out of sight for Undo (#1996), also when someone put it in a folder
    $: deletedBrickRoomIds = directRoomsWithStore(rooms, myDeletedBrickChatIds);
    $: visibleRooms = withoutAreaChatRooms($rooms, $hiddenAreaRoomIds).filter(
        (room) => !$deletedBrickRoomIds.includes(room.id)
    );
    // The chats with a bot, followed with their members: a bot that joins while the folder is open is found by "Bot" or "Brick" then
    $: botChatIds = botChatIdsStore(rooms);
    $: botChatIdSet = new Set($botChatIds);
    $: filteredRoom = visibleRooms
        .filter((room) => roomMatchesSearch(room, shownName(room, get(room.name)), $chatSearchBarValue, botChatIdSet))
        .sort((a: ChatRoom, b: ChatRoom) => (a.lastMessageTimestamp > b.lastMessageTimestamp ? -1 : 1));

    $folders?.forEach((folder) => {
        if (!(folder.id in isFoldersOpen)) {
            isFoldersOpen[folder.id] = false;
        }
    });

    $: filteredJoinableRooms = withoutAreaChatRooms($joinableRooms, $hiddenAreaRoomIds).filter(
        (joinable) => !$suggestedRooms.some((suggested) => suggested.id === joinable.id)
    );
    $: visibleSuggestedRooms = withoutAreaChatRooms($suggestedRooms, $hiddenAreaRoomIds);
    $: visibleInvitations = withoutAreaChatRooms($invitations, $hiddenAreaRoomIds);

    $: timeLabel = summary
        ? formatRowTime(summary.timestamp, $minuteClock, $locale, {
              justNow: $LL.chat.oneList.justNow(),
              minutes: (count) => $LL.chat.oneList.minutesShort({ count }),
              yesterday: $LL.chat.oneList.yesterday(),
          })
        : "";

    function toggleFolder() {
        isOpen = !isOpen;
        if (isOpen) {
            localUserStore.addFolderOpened(id);
        } else {
            localUserStore.removeFolderOpened(id);
        }
    }

    function toggleJoinableRooms() {
        joinableRoomsOpen = !joinableRoomsOpen;
    }
</script>

<div class={`${!rootFolder ? "mx-2 p-1 bg-contrast-300/10 rounded-lg mb-4" : ""}`} data-testid="roomFolder">
    {#if rootFolder}
        <!-- A folder in the one list: a row like the others, expanding in place. -->
        <div
            class="group relative flex items-center gap-1 min-h-14 pe-1 rounded-xl hover:bg-white/10 transition-colors"
            class:mb-1={isOpen}
        >
            <button
                class="flex min-w-0 grow items-center gap-3 m-0 ps-2 py-2 text-start"
                on:click={toggleFolder}
                aria-expanded={isOpen}
            >
                <div
                    class="h-10 w-10 shrink-0 rounded-xl p-[2px] bg-gradient-to-br from-primary/70 to-secondary/70"
                    aria-hidden="true"
                >
                    <div class="h-full w-full rounded-[10px] bg-contrast flex items-center justify-center">
                        <IconFolder font-size="18" class="text-white/85" />
                    </div>
                </div>
                <div class="flex min-w-0 grow flex-col">
                    <div class="flex min-w-0 items-baseline gap-2">
                        <span
                            class="min-w-0 grow truncate text-sm {summary?.hasUnread
                                ? 'text-white font-bold'
                                : 'text-white/85'}">{$name}</span
                        >
                        {#if timeLabel}
                            <span
                                class="shrink-0 text-[11px] {summary?.hasUnread
                                    ? 'text-secondary-400 font-semibold'
                                    : 'text-white/50'}">{timeLabel}</span
                            >
                        {/if}
                    </div>
                    <div class="flex min-w-0 items-center gap-2 text-xs text-white/60">
                        <span class="min-w-0 grow truncate"
                            >{$LL.chat.oneList.folderRooms({ count: visibleRooms.length })}</span
                        >
                        {#if summary?.hasUnread}
                            {#if summary.unreadCount > 0}
                                <span
                                    class="u-badge shrink-0 min-w-5 h-5 px-1.5 rounded-full text-white text-[11px] font-bold flex items-center justify-center"
                                    data-testid="folderUnread"
                                    aria-label={$LL.chat.areaRow.unread({ count: summary.unreadCount })}
                                    >{formatUnreadCount(summary.unreadCount)}</span
                                >
                            {:else}
                                <span class="flex shrink-0 items-center justify-center h-5 w-5 relative">
                                    <span
                                        class="rounded-full bg-secondary-200 h-2 w-2 motion-safe:animate-ping absolute"
                                    />
                                    <span class="rounded-full bg-secondary-200 h-1.5 w-1.5 absolute" />
                                </span>
                            {/if}
                        {/if}
                    </div>
                </div>
            </button>
            <CreateRoomOrFolderOption {folder} parentID={id} parentName={$name} />
            <button
                class="transition-all group-hover:bg-white/10 p-1 m-0 rounded-lg aspect-square flex items-center justify-center text-white"
                data-testid={`toggleFolder${$name}`}
                aria-expanded={isOpen}
                on:click={toggleFolder}
            >
                <IconChevronUp class={`transform transition ${!isOpen ? "" : "rotate-180"}`} />
            </button>
        </div>
    {:else}
        <div
            class="group relative px-3 m-0 rounded-md text-white/75 hover:text-white h-11 hover:bg-contrast-200/10 w-full flex space-x-2 items-center"
            class:mb-2={isOpen}
        >
            <div class="flex items-center space-x-2 grow m-0 p-0">
                <button class="flex items-center space-x-2 grow m-0 p-0" on:click={toggleFolder}>
                    <div class="text-sm font-bold tracking-widest uppercase grow text-start">
                        {$name}
                    </div>
                </button>
                <CreateRoomOrFolderOption {folder} parentID={id} parentName={$name} />
            </div>

            <button
                class="transition-all group-hover:bg-white/10 p-1 rounded-lg aspect-square flex items-center justify-center text-white"
                data-testid={`toggleFolder${$name}`}
                on:click={toggleFolder}
            >
                <IconChevronUp class={`transform transition ${!isOpen ? "" : "rotate-180"}`} />
            </button>
        </div>
    {/if}
    <div
        class="flex flex-col {rootFolder && isOpen
            ? 'ms-7 ps-2 mb-2 border-solid border-0 border-s border-white/10'
            : ''}"
    >
        {#if isOpen}
            <div class="flex flex-col">
                {#if visibleSuggestedRooms.length > 0 || filteredJoinableRooms.length > 0}
                    <div class="mx-2 p-1 bg-secondary/30 rounded-lg mb-4 border border-solid border-secondary/80">
                        <div
                            class="group relative px-3 m-0 rounded-md text-white/75 hover:text-white h-8 hover:bg-contrast-200/10 w-full flex space-x-2 items-center"
                            class:mb-2={joinableRoomsOpen}
                        >
                            <div class="flex items-center space-x-2 grow m-0 p-0">
                                <button
                                    class="flex items-center space-x-2 grow m-0 p-0"
                                    data-testid="openJoinableRooms"
                                    on:click={toggleJoinableRooms}
                                >
                                    <div class="text-sm font-bold tracking-widest uppercase grow text-start">
                                        {$LL.chat.joinableRooms()}
                                    </div>
                                </button>
                            </div>
                            <button
                                class="transition-all group-hover:bg-white/10 p-1 rounded-lg aspect-square flex items-center justify-center text-white"
                                on:click={toggleJoinableRooms}
                            >
                                <IconChevronUp
                                    class={`transform transition ${!joinableRoomsOpen ? "" : "rotate-180"}`}
                                />
                            </button>
                        </div>
                        {#if joinableRoomsOpen}
                            <div class="flex flex-col overflow-auto ps-3 pe-4 pb-3">
                                {#if visibleSuggestedRooms.length > 0}
                                    <div class="bg-white/10 rounded-md">
                                        <span class="text-sm opacity-80 p-2">
                                            {$LL.chat.suggestedRooms()} :
                                        </span>
                                        <ShowMore
                                            items={visibleSuggestedRooms}
                                            maxNumber={8}
                                            idKey="id"
                                            let:item={room}
                                        >
                                            <RoomSuggested roomInformation={room} />
                                        </ShowMore>
                                    </div>
                                {/if}
                                {#if filteredJoinableRooms.length > 0}
                                    <ShowMore items={filteredJoinableRooms} maxNumber={8} idKey="id" let:item={room}>
                                        <RoomSuggested roomInformation={room} />
                                    </ShowMore>
                                {/if}
                            </div>
                        {/if}
                    </div>
                {/if}
            </div>
            <div class="flex flex-col overflow-visible">
                {#if visibleInvitations.length > 0}
                    <div class="flex flex-col overflow-auto ps-3 pe-4 pb-3">
                        <ShowMore items={visibleInvitations} maxNumber={8} idKey="id" let:item={room}>
                            <RoomInvitation {room} />
                        </ShowMore>
                    </div>
                {/if}
                {#each Array.from($folders.values()) as folder (folder.id)}
                    <svelte:self {folder} rootFolder={false} />
                {/each}
                <ShowMore
                    items={filteredRoom}
                    maxNumber={8}
                    idKey="id"
                    let:item={room}
                    showNothingToDisplayMessage={false}
                >
                    <Room {room} />
                </ShowMore>
                {#if visibleRooms.length === 0 && $folders.length === 0 && visibleSuggestedRooms.length === 0}
                    <p
                        class={`${
                            rootFolder
                                ? "self-center text-md text-gray-500"
                                : "py-2 px-3 m-0 text-white/50 italic text-sm"
                        }`}
                    >
                        {$LL.chat.nothingToDisplay()}
                    </p>
                {/if}
            </div>
        {/if}
    </div>
</div>
