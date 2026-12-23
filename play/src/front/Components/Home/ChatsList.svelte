<script context="module" lang="ts">
    /** The saved chats were there once: they stay in view while the connection comes back. */
    let everReady = false;
</script>

<script lang="ts">
    import type { Readable } from "svelte/store";
    import { openModal } from "svelte-modals";
    import LL from "../../../i18n/i18n-svelte";
    import { countLocaleStore } from "../../Home/Digits";
    import { groupGoalItems, myGoalsList, sayBrief } from "../../Chat/Bricks/BrickGoals";
    import { myBricksByChatId } from "../../Chat/Bricks/MyBricksStore";
    import NewBrickDialog from "../../Chat/Bricks/NewBrickDialog.svelte";
    import { openGoalsPage } from "../../Chat/Bricks/OpenGoals";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import AreaChatRows from "../../Chat/Components/AreaRow/AreaChatRows.svelte";
    import OneList from "../../Chat/Components/OneList/OneList.svelte";
    import type { OneListEntry } from "../../Chat/Components/OneList/OneListStore";
    import { botChatIdsStore } from "../../Chat/Components/OneList/OneListStore";
    import RefreshChat from "../../Chat/Components/RefreshChat.svelte";
    import RequireConnection from "../../Chat/Components/requireConnection.svelte";
    import ProximityTopRow from "../../Chat/Components/TopRow/ProximityTopRow.svelte";
    import type { ChatMessage } from "../../Chat/Connection/ChatConnection";
    import type { ProximityChatRoom } from "../../Chat/Connection/Proximity/ProximityChatRoom";
    import type { ProximitySession } from "../../Chat/Connection/Proximity/ProximitySessions";
    import { bricksPageOpenStore } from "../../Chat/Stores/ChatStore";
    import { selectedRoomStore } from "../../Chat/Stores/SelectRoomStore";
    import { CHAT_CHIPS, chatChipStore } from "../../Home/ChatChips";
    import { homeUnreadCountStore } from "../../Home/HomeUnread";
    import { internetStore } from "../../Home/Internet";
    import { homePeopleStore } from "../../Home/People";
    import { askedToChatStore, contactRequestsStore } from "../../Home/Requests";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { loginTokenErrorStore } from "../../Stores/ChatStore";
    import AskedRows from "./AskedRows.svelte";
    import FinderButton from "./FinderButton.svelte";
    import FindPeople from "./FindPeople.svelte";
    import PeopleList from "./PeopleList.svelte";
    import PlaceWindows from "./PlaceWindows.svelte";
    import RequestsRow from "./RequestsRow.svelte";
    import { IconChevronRight, IconLadder, IconPlus, IconRefresh, IconSettings, IconWifiOff } from "@wa-icons";

    /**
     * Chats: the one search on top, chips that narrow the list, on a computer the places with people in them, then who
     * asks to write to you and every conversation, the newest first.
     */

    /** The chat with the people nearby, once the room is there. */
    export let proximityChatRoom: ProximityChatRoom | undefined;
    export let extraEntries: Readable<OneListEntry[]>;
    export let onOpenLive: () => void;
    export let onOpenSession: (session: ProximitySession<ChatMessage>) => void;

    const chat = gameManager.chatConnection;
    const status = chat.connectionStatus;
    const shouldRetrySendingEvents = chat.shouldRetrySendingEvents;
    const botChats = botChatIdsStore(chat.directRooms);
    const { items: goals, state: goalsState } = myGoalsList;

    let nearby = false;
    let noChats = false;

    $: words = $LL.home.chips;
    $: if ($status === "ONLINE") everReady = true;
    $: ready = everReady || $status === "ONLINE";
    $: checking = ready && ($status === "CONNECTING" || $status === "ON_ERROR");
    $: chip = $chatChipStore;
    $: if (chip === "bricks") myGoalsList.load().catch((error: unknown) => console.error(error));
    $: running = groupGoalItems($goals).progress;
    $: goalsLine =
        $goalsState !== "ready"
            ? ""
            : $goals.length === 0
            ? words.noGoals()
            : sayBrief($goals, Date.now(), $LL, $countLocaleStore);
    $: waiting = running.filter((goal) => goal.asking !== null).length;
    $: lonely =
        chip === "all" &&
        $status === "ONLINE" &&
        $homePeopleStore.online.length + $homePeopleStore.offline.length + $contactRequestsStore.length === 0 &&
        $askedToChatStore.size === 0;

    function chipsOf(openId: string | undefined, bricks: string[]) {
        return {
            unread: (entry: OneListEntry) => entry.hasUnread || entry.id === openId,
            bricks: (entry: OneListEntry) =>
                entry.kind === "brick" || (entry.kind === "direct" && bricks.includes(entry.id)),
            groups: (entry: OneListEntry) => entry.kind === "room" || entry.kind === "invitation",
            folders: (entry: OneListEntry) => entry.kind === "folder",
        };
    }
    // The chat one reads stays among the unread ones until another is opened.
    $: only = chipsOf($selectedRoomStore?.id, $botChats);
    let noFolders = true;

    function newBrick() {
        openModal(NewBrickDialog);
    }
</script>

<div class="uh chats-top">
    <FinderButton placeholder={$LL.home.search.placeholder()} testId="chatsSearch" />
    <div class="uh-chips" role="group" aria-label={words.label()}>
        {#each CHAT_CHIPS as kind (kind)}
            <button
                type="button"
                class="uh-chip"
                aria-pressed={chip === kind}
                data-testid="chatChip-{kind}"
                on:click={() => chatChipStore.set(kind)}
            >
                {words[kind]()}
                {#if kind === "unread" && $homeUnreadCountStore > 0}
                    <span class="uh-count">{$homeUnreadCountStore > 99 ? "99+" : $homeUnreadCountStore}</span>
                {/if}
            </button>
        {/each}
    </div>
    {#if !$internetStore}
        <p class="line" role="status"><IconWifiOff font-size="15" aria-hidden="true" />{words.offline()}</p>
    {:else if checking}
        <p class="line" role="status"><span class="uh-spin" />{words.checking()}</p>
    {/if}
</div>

{#if $shouldRetrySendingEvents}
    <RefreshChat />
{/if}

<div class="uh-scroll uh-chats" data-testid="chatsList">
    {#if chip === "people"}
        <div class="uh"><RequestsRow /><AskedRows /></div>
    {/if}
    {#if !$chatSheetLayoutStore}
        <div class="uh places"><PlaceWindows withMine={false} small /></div>
    {/if}

    {#if $loginTokenErrorStore}
        <RequireConnection>
            <span slot="emoji"><IconRefresh font-size="50" /></span>
            <span slot="title">{$LL.chat.loginTokenError()}</span>
            <span slot="button-label">{$LL.chat.reconnect()}</span>
        </RequireConnection>
    {/if}

    {#if chip === "all"}
        <!-- What you're in the middle of: the live chat with the people nearby, then the areas you stand in. -->
        {#if proximityChatRoom}
            <ProximityTopRow {proximityChatRoom} onOpen={onOpenLive} bind:visible={nearby} />
        {/if}
        <AreaChatRows />
        <div class="uh"><RequestsRow /><AskedRows /></div>
    {/if}

    {#if chip === "people"}
        <div class="uh"><PeopleList /></div>
    {:else if !ready}
        {#if $status === "ON_ERROR" || $status === "OFFLINE"}
            <div class="uh uh-none" role="status"><p>{$LL.chat.connectionError()}</p></div>
        {:else}
            <div class="uh" role="status" aria-label={words.checking()}>
                {#each [0, 1, 2, 3, 4] as row (row)}
                    <div class="uh-row" aria-hidden="true">
                        <span class="uh-sk uh-pic" />
                        <span class="uh-grow"><span class="uh-sk bone" /><span class="uh-sk bone long" /></span>
                    </div>
                {/each}
            </div>
        {/if}
    {:else if chip === "all"}
        <OneList {extraEntries} showEmpty={!lonely && !nearby} bind:hasNone={noChats} {onOpenSession} />
        {#if lonely}<div class="uh"><FindPeople /></div>{/if}
    {:else if chip === "unread"}
        <OneList {extraEntries} only={only.unread} emptyText={words.allRead()} {onOpenSession} />
    {:else if chip === "bricks"}
        <OneList {extraEntries} only={only.bricks} showEmpty={false} bind:hasNone={noChats} />
        <div class="uh bricks">
            {#if noChats && $myBricksByChatId.size === 0}
                <div class="uh-none">
                    <h3 class="uh-h">{words.noBricks()}</h3>
                    <p>{words.noBricksHint()}</p>
                </div>
            {:else}
                <div class="uh-box">
                    <button type="button" class="uh-row k" data-testid="chatsGoals" on:click={openGoalsPage}>
                        <span class="ladder" aria-hidden="true"><IconLadder font-size="24" /></span>
                        <span class="uh-grow">
                            <span class="uh-t1">{$LL.chat.brick.goals.title()}</span>
                            {#if goalsLine}<span class="uh-t2">{goalsLine}</span>{/if}
                        </span>
                        {#if waiting > 0}<span class="uh-count">{waiting}</span>{/if}
                        <IconChevronRight font-size="18" class="rtl:-scale-x-100" aria-hidden="true" />
                    </button>
                </div>
            {/if}
            <div class="make">
                <button type="button" class="uh-cta" data-testid="chatsNewBrick" on:click={newBrick}>
                    <IconPlus font-size="20" />{$LL.home.create.brick()}
                </button>
                <button
                    type="button"
                    class="uh-sec"
                    data-testid="chatsManageBricks"
                    on:click={() => bricksPageOpenStore.set(true)}
                >
                    <IconSettings font-size="20" />{words.manageBricks()}
                </button>
            </div>
        </div>
    {:else}
        <OneList only={only.groups} emptyText={words.noGroups()} />
        <div class="uh" hidden={noFolders}>
            <div class="uh-sh"><h3>{words.folders()}</h3></div>
        </div>
        <OneList only={only.folders} showEmpty={false} bind:hasNone={noFolders} />
    {/if}
</div>

<style>
    .chats-top {
        flex: none;
        padding-top: 6px;
    }
    .places {
        margin-bottom: 8px;
    }
    .line {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        min-height: 22px;
        color: var(--uh-mut);
        font-size: 13px;
    }
    .line .uh-spin {
        width: 13px;
        height: 13px;
    }
    .bone {
        display: block;
        width: 46%;
        height: 13px;
    }
    .bone.long {
        width: 72%;
        height: 11px;
        margin-top: 8px;
    }
    .bricks {
        padding-top: 8px;
    }
    .ladder {
        display: flex;
        flex: none;
        color: #e9c74c;
    }
    .make {
        display: grid;
        grid-template-columns: 1.95fr 1fr;
        gap: 8px;
        padding: 12px 16px 0;
    }
    :global(.uh) .make button {
        justify-content: center;
        height: 44px;
        padding: 0 10px;
    }
</style>
