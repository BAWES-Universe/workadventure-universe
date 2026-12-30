<script lang="ts">
    import { onMount } from "svelte";
    import { get } from "svelte/store";
    import type { Readable } from "svelte/store";
    import { openModal } from "svelte-modals";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import PanelHeader from "../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import PageSwitch from "../../external-modules/bots/components/page/PageSwitch.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { bricksPageOpenStore } from "../Stores/ChatStore";
    import { selectedRoomStore } from "../Stores/SelectRoomStore";
    import { leaveChat } from "../ChatBack";
    import { localUserStore } from "../../Connection/LocalUserStore";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import PageGroup from "../../external-modules/bots/components/page/PageGroup.svelte";
    import { openNextOn } from "../../external-modules/bots/components/BotDetailView.svelte";
    import { brickChatId, shortDay, type BrickCard, type DeletedBrickCard } from "./Brick";
    import BrickPage from "./BrickPage.svelte";
    import { openBrickChat } from "./BrickChat";
    import BrickPicture from "./BrickPicture.svelte";
    import BricksNow from "./BricksNow.svelte";
    import DeletedBrickFiles from "./DeletedBrickFiles.svelte";
    import {
        loadMyBricks,
        myBricksListFailed,
        myBricksSettled,
        myBricksStore,
        myDeletedBricksStore,
        setMyBrickEnabled,
        undoMyBrick,
    } from "./MyBricksStore";
    import NewBrickDialog from "./NewBrickDialog.svelte";
    import AppsPage from "./Apps/AppsPage.svelte";
    import { appsRowNames } from "./Apps/Apps";
    import { loadMyApps, myAppsStore } from "./Apps/AppsStore";
    import { appsPageRequest, takeAppsPageRequest } from "./Apps/OpenApps";
    import { brickPageRequest, takeBrickPageRequest } from "./Templates/OpenBrick";
    import UsagePage from "./UsagePage.svelte";
    import { takeUsagePageRequest, usagePageRequest } from "./OpenUsage";
    import { fullAgainWhen } from "./Usage";
    import { loadMyUsage, myUsageStore } from "./UsageStore";
    import { myGoalsList, sayBrief, type GoalItem } from "./BrickGoals";
    import GoalsPage from "./GoalsPage.svelte";
    import GoalDetail from "./GoalDetail.svelte";
    import { onConversationOpened } from "./ConversationOpened";
    import { goalsPageRequest, takeGoalsPageRequest } from "./OpenGoals";
    import { IconApps, IconChartBar, IconChevronDown, IconChevronLeft, IconPlus, IconTargetArrow } from "@wa-icons";

    /**
     * The Bricks page (game #1995): the person's own Bricks, each with its switch. The Bricks button in the Chats footer
     * opens it over the chat list, the way "Find a group" opens. A tap on a Brick opens its own page (#1996), as a tap on a
     * bot opens its page in the map editor, and its chat is in Chats. New Brick on top makes another one (#1996); a
     * deleted Brick waits under Deleted with Undo until the day it is gone for good. Under the list, the Goals and tasks row
     * opens everything the person gave any of their Bricks (#2002), the Apps row the Apps page (#2001), and the Usage row the
     * Usage page (#1999).
     *
     * Above the list, "Needs you" and "Working now" (#2277) show only while there is something in them.
     *
     * Drawn like the bots list of the map editor (BotList and BotRow): the same header, sections, rows and switch.
     *
     * On a wide panel the list stays on the left, and the Brick or goal chosen from it opens on the right.
     */
    type Section = "active" | "inactive";

    /** Set on a wide panel, where the list and what is chosen from it sit side by side. */
    export let beside = false;
    /** Set while the page needs the right side too, so the chat gives it the whole panel (read by the chat). */
    export let takesRight = false;
    /** Set where the panel draws its own close button in the right side's corner: what is chosen then starts under it. */
    export let closeOnTop = false;

    let loading = false;
    // Where each Brick is listed, fixed when it first shows: switching one does not move it from under the finger. It
    // is in the right section the next time the page opens.
    let placement = new Map<string, Section>();
    let switching = new Set<string>();
    let collapsed: Record<Section, boolean> = { active: false, inactive: false };
    // The Brick whose own page is open over the list
    let pageOfId: string | undefined;
    // Opened from the Brick's chat (its profile's Settings row): the page says "Chat with {name}" and Back returns there
    let pageFromChat = false;
    // The chat that stayed open beside the page (a wide panel): while it is still there, Back has no chat to open again
    let pageKeptChatId: string | undefined;
    let undoing = new Set<string>();
    // The Usage page, open over the list. A link in a Brick's answer ("What it used") asks for it, with one receipt open.
    let usageOpen = false;
    let usageReceiptId: string | undefined;
    let usageReceiptRequest = 0;
    // The Apps page, open over the list. A link or a card elsewhere (a Brick's "Connect my apps") asks for it to open.
    let appsOpen = false;
    // The Goals and tasks page, open over the list. A Brick's own page opened from it goes back to it.
    let goalsOpen = false;
    // The goal or task chosen on that page on a wide panel, shown beside the list
    let goalChosenId: string | undefined;
    // A conversation was opened since something was chosen here: on a wide panel it shows, in place of what was chosen
    let chatOnTop = false;
    onMount(() => onConversationOpened(() => (chatOnTop = true)));
    $: if (!$selectedRoomStore) chatOnTop = false;
    $: if (beside && chatOnTop) {
        chatOnTop = false;
        goalChosenId = undefined;
        if (pageOfId !== undefined) appsOpen = false;
        pageOfId = undefined;
    }
    // "Goals and tasks" in a Brick's words, after it set one: the page opens over whatever was open
    $: if ($goalsPageRequest) {
        appsOpen = false;
        usageOpen = false;
        pageOfId = undefined;
        goalsOpen = true;
        takeGoalsPageRequest();
    }
    $: if ($appsPageRequest) {
        goalsOpen = false;
        appsOpen = true;
        takeAppsPageRequest();
    }
    $: if ($usagePageRequest) {
        appsOpen = false;
        goalsOpen = false;
        pageOfId = undefined;
        usageReceiptId = $usagePageRequest.receiptId;
        usageReceiptRequest = $usagePageRequest.request;
        usageOpen = true;
        takeUsagePageRequest();
    }

    // A Brick just made from a template opens on its own page: that is where "Setup required" and "Made from" are
    $: if ($brickPageRequest) {
        appsOpen = false;
        usageOpen = false;
        goalsOpen = false;
        pageOfId = $brickPageRequest;
        chatOnTop = false;
        const taken = takeBrickPageRequest();
        pageFromChat = taken.backToChat;
        pageKeptChatId = taken.chatKept ? get(selectedRoomStore)?.id : undefined;
    }

    $: list = $LL.mapEditor.edit.bots.page.list;
    $: bricks = $myBricksStore;
    $: {
        const next = new Map<string, Section>();
        for (const brick of bricks ?? []) {
            next.set(brick.id, placement.get(brick.id) ?? (brick.enabled ? "active" : "inactive"));
        }
        placement = next;
    }
    $: sections = (["active", "inactive"] as const).map((key) => ({
        key,
        title: key === "active" ? list.active() : list.inactive(),
        bricks: (bricks ?? []).filter((brick) => placement.get(brick.id) === key),
    }));

    $: pageOf = pageOfId ? (bricks ?? []).find((brick) => brick.id === pageOfId) : undefined;
    $: pageBackTitle = pageOf && pageFromChat ? $LL.chat.brick.backToChat({ name: pageOf.name }) : undefined;
    $: deletedBricks = $myDeletedBricksStore;
    // The Usage row says it in a line: the Universe AI bar, in plain words
    $: usageText = $LL.chat.brick.usage;
    $: usageChat = $myUsageStore?.chat;
    $: usageBrief = usageBriefOf(usageChat, $locale);
    // The Apps row says what is connected in a line, or what could be
    $: appsText = $LL.chat.brick.apps;
    $: myApps = $myAppsStore;
    $: appsBrief =
        myApps && myApps.length > 0
            ? appsRowNames(myApps, appsText.and(), (count) => appsText.more({ count }))
            : appsText.rowNone();

    $: brickLooks = Object.fromEntries((bricks ?? []).map((brick) => [brick.id, brick.characterTextureId]));
    $: brickNames = Object.fromEntries((bricks ?? []).map((brick) => [brick.id, brick.name]));
    // The Goals and tasks row says what is going on in a line, across all Bricks
    const { items: myGoals, state: myGoalsState } = myGoalsList;
    $: chosenGoal = goalsOpen && goalChosenId ? $myGoals.find((item) => item.id === goalChosenId) : undefined;
    $: if (!goalsOpen) goalChosenId = undefined;

    // What shows where. On a narrow panel a chosen page takes the list's place. On a wide one the list stays and the
    // choice opens on the right, over an open conversation (kept, unseen) when the page was opened from its chat.
    let detail: "apps" | "usage" | "brick" | "goal" | undefined;
    let listShown = true;
    $: {
        if (beside && pageOf && !usageOpen) {
            detail = appsOpen ? "apps" : "brick";
            listShown = true;
        } else {
            detail = appsOpen ? "apps" : usageOpen ? "usage" : pageOf ? "brick" : chosenGoal ? "goal" : undefined;
            listShown = detail === undefined || (beside && detail === "goal");
        }
    }
    // Nothing chosen and no conversation open: the right side says where the chosen one will show
    $: hint =
        beside && listShown && detail === undefined && $selectedRoomStore === undefined
            ? goalsOpen
                ? $myGoals.length > 0
                    ? "goal"
                    : undefined
                : (bricks?.length ?? 0) > 0
                ? "brick"
                : undefined
            : undefined;
    $: takesRight = beside && listShown && (detail !== undefined || hint !== undefined);
    $: goalsBrief = $myGoalsState === "ready" ? sayBrief($myGoals, Date.now(), $LL, $locale) : "";

    // A Brick's own page can change its goals and tasks (Pause, Mark done, Reopen): reading again when it closes keeps this row's line true
    let hadBrickPage = false;
    $: {
        const has = pageOfId !== undefined;
        if (hadBrickPage && !has) myGoalsList.load().catch((error) => console.error(error));
        hadBrickPage = has;
    }

    /** A goal or task's Brick: its page, open on Goals and tasks. */
    function openGoalOn(brickId: string) {
        openNextOn("goals");
        pageFromChat = false;
        chatOnTop = false;
        appsOpen = false;
        pageOfId = brickId;
    }

    /** A tap on a row of Goals and tasks: beside the list on a wide panel, on its Brick's page on a narrow one. */
    function chooseGoal(item: GoalItem) {
        if (!beside) {
            openGoalOn(item.brickId);
            return;
        }
        chatOnTop = false;
        pageOfId = undefined;
        goalChosenId = item.id;
    }

    function usageBriefOf(chat: typeof usageChat, language: string | undefined): string {
        if (!chat) return usageText.rowUnknown();
        if (chat.unavailable) return usageText.rowUnknown();
        const replies = chat.replies;
        if (replies) {
            // Real counts: what is available out of what the person has, never "plenty"
            if (chat.extra?.noLimit) return usageText.rowNoLimit();
            if (!replies.running) return usageText.rowRepliesIdle({ count: replies.total });
            if (replies.available === 0) {
                const when = fullAgainWhen(chat.fullAgainAt, language);
                return when ? usageText.rowRepliesOut({ when }) : usageText.rowRepliesOutNoTime();
            }
            return usageText.rowReplies({ available: replies.available, total: replies.total });
        }
        if (chat.words === "plenty" || chat.words === "half") return usageText.rowPlenty();
        const when = fullAgainWhen(chat.fullAgainAt, language);
        if (chat.words === "low") return when ? usageText.rowLow({ when }) : usageText.rowLowNoTime();
        return when ? usageText.rowOut({ when }) : usageText.rowOutNoTime();
    }

    async function onUndo(brick: DeletedBrickCard) {
        undoing = new Set([...undoing, brick.id]);
        const back = await undoMyBrick(brick.id);
        undoing = new Set([...undoing].filter((id) => id !== brick.id));
        if (!back) warningMessageStore.addWarningMessage($LL.chat.brick.undoFailed());
    }

    function close() {
        bricksPageOpenStore.set(false);
    }

    function load() {
        loading = true;
        // The Usage row's line; the row works without it
        loadMyUsage().catch((error) => console.error(error));
        // The Apps row's line; the row works without it
        loadMyApps().catch((error) => console.error(error));
        // The Goals and tasks row's line; the row works without it
        myGoalsList.load().catch((error) => console.error(error));
        loadMyBricks()
            .catch((error) => console.error(error))
            .finally(() => (loading = false));
    }

    async function onSwitch(brick: BrickCard, enabled: boolean) {
        switching = new Set([...switching, brick.id]);
        const saved = await setMyBrickEnabled(brick.id, enabled);
        switching = new Set([...switching].filter((id) => id !== brick.id));
        if (!saved) warningMessageStore.addWarningMessage($LL.chat.brick.switchFailed());
    }

    function open(brick: BrickCard) {
        pageFromChat = false;
        chatOnTop = false;
        appsOpen = false;
        pageOfId = brick.id;
    }

    // The rows under the list. Beside an open Brick page or Apps they can still be tapped: that page closes first.
    function openGoals() {
        pageOfId = undefined;
        appsOpen = false;
        goalChosenId = undefined;
        goalsOpen = true;
    }
    function openApps() {
        pageOfId = undefined;
        appsOpen = true;
    }
    function openUsage() {
        pageOfId = undefined;
        appsOpen = false;
        usageReceiptId = undefined;
        usageOpen = true;
    }

    /** Back from a Brick's page: to the Bricks list, or, when it was opened from the Brick's chat, to that chat again. */
    function backFromPage() {
        const brickId = pageOfId;
        pageOfId = undefined;
        if (!pageFromChat || !brickId) return;
        pageFromChat = false;
        bricksPageOpenStore.set(false);
        // Closed meanwhile (‹ on the chat), or another chat stands there now: this one is opened again
        const keptChatId = pageKeptChatId;
        pageKeptChatId = undefined;
        if (keptChatId !== undefined && get(selectedRoomStore)?.id === keptChatId) return;
        openBrickChat(brickId).catch((error) => console.error(error));
    }

    /**
     * The Brick was deleted: its page closes, and so does its chat when that stands open beside the page (a wide panel),
     * as the chat is out of Chats until Undo. Any other chat stays.
     */
    function onBrickDeleted(brickId: string) {
        // Only its own page: beside the list another Brick's may stand there by the time the delete lands
        if (pageOfId === brickId) pageOfId = undefined;
        const open = get(selectedRoomStore);
        const chatId = brickChatId(brickId, localUserStore.getChatId());
        const members = (open as Partial<{ members: Readable<{ id: string }[]> }> | undefined)?.members;
        if (open?.type !== "direct" || !chatId || !members) return;
        if (get(members).some((member) => member.id === chatId)) leaveChat();
    }

    function onRowKey(event: KeyboardEvent, brick: BrickCard) {
        // Only the row itself: Space on the switch inside it switches, and opens nothing.
        if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        open(brick);
    }

    // Read again each time the page opens: a Brick made or switched on another device shows.
    onMount(load);
</script>

<!-- One row on a wide panel: the list's column, then what is chosen from it -->
<div class="bks" class:split={takesRight}>
    {#if listShown}
        <div class="bks-list">
            {#if goalsOpen}
                <GoalsPage
                    onBack={() => (goalsOpen = false)}
                    onOpen={chooseGoal}
                    chosenId={beside ? goalChosenId : undefined}
                    {beside}
                    looks={brickLooks}
                    names={brickNames}
                />
            {:else}
                <div class="bk flex h-full min-h-0 flex-col" data-testid="bricksPage">
                    <PanelHeader
                        title={$LL.chat.brick.bricks()}
                        onBack={close}
                        backLabel={$LL.chat.brick.backToChats()}
                        canHide={false}
                    />
                    {#if bricks === undefined}
                        {#if loading || !$myBricksSettled}
                            <p class="bk-note" data-testid="bricksLoading">{$LL.chat.brick.loading()}</p>
                        {:else}
                            <p class="bk-note bk-bad" data-testid="bricksLoadFailed">{$LL.chat.brick.loadFailed()}</p>
                            <button type="button" class="bk-pill" data-testid="bricksTryAgain" on:click={load}>
                                {$LL.chat.brick.tryAgain()}
                            </button>
                        {/if}
                    {:else}
                        <button
                            type="button"
                            class="bk-new"
                            data-testid="bricksNew"
                            on:click={() => openModal(NewBrickDialog)}
                        >
                            <IconPlus font-size="20" />{$LL.chat.brick.newBrick()}
                        </button>
                        {#if $myBricksListFailed && !loading}
                            <p class="bk-note bk-bad" data-testid="bricksLoadFailed">{$LL.chat.brick.loadFailed()}</p>
                            <button type="button" class="bk-pill" data-testid="bricksTryAgain" on:click={load}>
                                {$LL.chat.brick.tryAgain()}
                            </button>
                        {:else if bricks.length === 0 && deletedBricks.length === 0}
                            <p class="bk-note" data-testid="bricksNone">{$LL.chat.brick.none()}</p>
                        {/if}
                        <div class="bk-scroll">
                            <BricksNow />
                            {#each sections as section (section.key)}
                                {#if section.bricks.length > 0}
                                    <button
                                        type="button"
                                        class="bk-sec"
                                        aria-expanded={!collapsed[section.key]}
                                        on:click={() =>
                                            (collapsed = { ...collapsed, [section.key]: !collapsed[section.key] })}
                                    >
                                        <span>{section.title} · {section.bricks.length}</span>
                                        <span class="bk-chev" class:closed={collapsed[section.key]}
                                            ><IconChevronDown font-size="16" /></span
                                        >
                                    </button>
                                    {#if !collapsed[section.key]}
                                        {#each section.bricks as brick (brick.id)}
                                            <div
                                                class="bk-row"
                                                class:off={!brick.enabled}
                                                class:chosen={beside && detail === "brick" && pageOfId === brick.id}
                                                aria-current={beside && pageOfId === brick.id ? "true" : undefined}
                                                role="button"
                                                tabindex="0"
                                                aria-label={$LL.chat.brick.openPage({ name: brick.name })}
                                                data-testid="bricksRow"
                                                on:click={() => open(brick)}
                                                on:keydown={(event) => onRowKey(event, brick)}
                                            >
                                                <span class="bk-pic"
                                                    ><BrickPicture look={brick.characterTextureId} /></span
                                                >
                                                <span class="bk-tx">
                                                    <span class="bk-t">{brick.name}</span>
                                                    {#if brick.description}
                                                        <span class="bk-m">{brick.description}</span>
                                                    {/if}
                                                </span>
                                                <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
                                                <span class="bk-sw" on:click|stopPropagation>
                                                    <PageSwitch
                                                        checked={brick.enabled}
                                                        label={$LL.chat.brick.switchOn({ name: brick.name })}
                                                        disabled={switching.has(brick.id)}
                                                        testId="bricksRowSwitch"
                                                        onChange={(enabled) => {
                                                            onSwitch(brick, enabled).catch((error) =>
                                                                console.error(error)
                                                            );
                                                        }}
                                                    />
                                                </span>
                                            </div>
                                        {/each}
                                    {/if}
                                {/if}
                            {/each}
                            {#if deletedBricks.length > 0}
                                <div class="bk-sec bk-sec-plain" data-testid="bricksDeletedTitle">
                                    <span>{$LL.chat.brick.deleted()} · {deletedBricks.length}</span>
                                </div>
                                {#each deletedBricks as brick (brick.id)}
                                    <div class="bk-row bk-gone off" data-testid="bricksDeletedRow">
                                        <span class="bk-pic"><BrickPicture look={brick.characterTextureId} /></span>
                                        <span class="bk-tx">
                                            <span class="bk-t">{brick.name}</span>
                                            <span class="bk-m"
                                                >{$LL.chat.brick.goneOn({ day: shortDay(brick.goneAt, $locale) })}</span
                                            >
                                        </span>
                                        <PageButton
                                            tall
                                            disabled={undoing.has(brick.id)}
                                            testId="bricksUndo"
                                            on:click={() => {
                                                onUndo(brick).catch((error) => console.error(error));
                                            }}>{$LL.chat.brick.undo()}</PageButton
                                        >
                                    </div>
                                {/each}
                            {/if}
                            <DeletedBrickFiles />
                        </div>
                        <div class="bk-use">
                            <div data-testid="bricksGoalsRow">
                                <PageGroup
                                    id="goals"
                                    icon={IconTargetArrow}
                                    title={$LL.chat.brick.goals.title()}
                                    brief={goalsBrief}
                                    link
                                    onToggle={openGoals}
                                />
                            </div>
                            <div data-testid="bricksAppsRow">
                                <PageGroup
                                    id="apps"
                                    icon={IconApps}
                                    title={appsText.title()}
                                    brief={appsBrief}
                                    link
                                    onToggle={openApps}
                                />
                            </div>
                            <div data-testid="bricksUsageRow">
                                <PageGroup
                                    id="usage"
                                    icon={IconChartBar}
                                    title={usageText.title()}
                                    brief={usageBrief}
                                    link
                                    onToggle={openUsage}
                                />
                            </div>
                        </div>
                    {/if}
                </div>
            {/if}
        </div>
    {/if}
    {#if detail || hint}
        <div class="bks-detail" class:side={takesRight} class:clear-close={takesRight && closeOnTop}>
            {#if detail === "apps"}
                <AppsPage onBack={() => (appsOpen = false)} />
            {:else if detail === "usage"}
                <UsagePage
                    onBack={() => (usageOpen = false)}
                    receiptId={usageReceiptId}
                    receiptRequest={usageReceiptRequest}
                    looks={brickLooks}
                />
            {:else if detail === "brick" && pageOf}
                <!-- One page per Brick: what was typed on one is saved to it, never to the next one chosen -->
                {#key pageOf.id}
                    <BrickPage
                        brick={pageOf}
                        beside={takesRight}
                        backTitle={pageBackTitle}
                        onBack={backFromPage}
                        onDeleted={onBrickDeleted}
                    />
                {/key}
            {:else if detail === "goal" && chosenGoal}
                {#key chosenGoal.id}
                    <GoalDetail
                        item={chosenGoal}
                        items={$myGoals}
                        look={brickLooks[chosenGoal.brickId]}
                        name={chosenGoal.brickName || brickNames[chosenGoal.brickId] || ""}
                        onBack={takesRight ? undefined : () => (goalChosenId = undefined)}
                        onOpenBrick={openGoalOn}
                    />
                {/key}
            {:else if hint}
                <p class="bks-hint" data-testid="bricksChoose">
                    <IconChevronLeft class="bks-point" font-size="18" aria-hidden="true" />
                    <span>{hint === "goal" ? $LL.chat.brick.goals.chooseOne() : $LL.chat.brick.chooseBrick()}</span>
                </p>
            {/if}
        </div>
    {/if}
</div>

<style>
    .bks {
        display: flex;
        height: 100%;
        min-height: 0;
    }
    .bks-list,
    .bks-detail {
        flex: 1;
        min-width: 0;
        min-height: 0;
        overflow-y: auto;
    }
    /* Side by side, the list keeps the width of the chat's own list column */
    .split .bks-list {
        flex: 0 0 335px;
        border-inline-end: 1px solid rgb(255 255 255 / 0.1);
    }
    .bks-detail.side {
        position: relative;
    }
    /* Where the panel carries its own close button in that corner, what is chosen starts under it */
    .bks-detail.clear-close {
        padding-top: 44px;
    }
    .bks-hint {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        height: 100%;
        margin: 0;
        padding: 0 24px;
        font-size: 14px;
        text-align: center;
        color: rgba(244, 242, 250, 0.64);
    }
    :global([dir="rtl"]) .bks-hint :global(.bks-point) {
        transform: scaleX(-1);
    }
    /* The page sits in the chat's list column: the header's own inset, then the list. */
    .bk {
        gap: 10px;
        padding: 12px 14px 14px;
        color: #fff;
    }
    .bk-scroll {
        display: flex;
        flex-direction: column;
        gap: 2px;
        flex: 1;
        min-height: 0;
        overflow-y: auto;
    }
    /* The rows that open a page of their own sit under the list, as the bot page's link rows do. */
    .bk-use {
        flex: none;
        padding-top: 6px;
        border-top: 1px solid rgb(255 255 255 / 0.06);
    }
    .bk-use :global(.bp-chev) {
        transform: rotate(-90deg);
    }
    :global([dir="rtl"]) .bk-use :global(.bp-chev) {
        transform: rotate(90deg);
    }
    .bk-sec {
        display: flex;
        align-items: center;
        justify-content: space-between;
        width: 100%;
        min-height: 44px;
        margin: 4px 0 0;
        padding: 0 8px;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: rgba(244, 242, 250, 0.5);
        cursor: pointer;
    }
    .bk-sec:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    .bk-chev {
        display: grid;
        place-items: center;
        transition: transform 0.15s;
    }
    .bk-chev.closed {
        transform: rotate(-90deg);
    }
    :global([dir="rtl"]) .bk-chev.closed {
        transform: rotate(90deg);
    }
    .bk-row {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 56px;
        padding: 6px 8px;
        border-radius: 14px;
        color: #fff;
        cursor: pointer;
    }
    @media (hover: hover) {
        .bk-row:hover {
            background: rgba(255, 255, 255, 0.05);
        }
    }
    .bk-row.chosen {
        background: rgb(134 41 252 / 0.18);
        box-shadow: inset 0 0 0 1px rgb(167 139 250 / 0.45);
    }
    .bk-row:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    .bk-pic {
        display: grid;
        place-items: center;
        flex: none;
        width: 44px;
        height: 44px;
        border-radius: 50%;
        background: radial-gradient(
            circle at 50% 42%,
            rgba(134, 41, 252, 0.35),
            rgba(65, 86, 246, 0.12) 58%,
            rgba(255, 255, 255, 0.03) 72%
        );
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.28);
    }
    .bk-new {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        flex: none;
        width: 100%;
        height: 44px;
        margin: 0;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -10px rgba(134, 41, 252, 0.8);
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .bk-new:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .bk-sec-plain {
        cursor: default;
    }
    .bk-gone {
        cursor: default;
    }
    @media (hover: hover) {
        .bk-row.bk-gone:hover {
            background: transparent;
        }
    }
    .off .bk-pic {
        filter: grayscale(1);
        opacity: 0.6;
    }
    .bk-tx {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
    }
    .bk-t {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 14px;
        font-weight: 600;
    }
    .off .bk-t {
        color: rgba(244, 242, 250, 0.7);
    }
    .bk-m {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
        font-size: 12.5px;
        line-height: 1.3;
        color: rgba(244, 242, 250, 0.64);
    }
    .bk-sw {
        display: grid;
        place-items: center;
        flex: none;
    }
    .bk-note {
        margin: 0;
        padding: 0 8px;
        font-size: 13px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
    .bk-bad {
        color: #ff8a7a;
    }
    .bk-pill {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        align-self: flex-start;
        height: 44px;
        margin: 0 8px;
        padding: 0 18px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font: inherit;
        font-size: 14px;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
    }
    .bk-pill:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
</style>
