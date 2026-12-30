<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { openModal } from "svelte-modals";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import PanelHeader from "../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import PageSwitch from "../../external-modules/bots/components/page/PageSwitch.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { bricksPageOpenStore } from "../Stores/ChatStore";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import PageGroup from "../../external-modules/bots/components/page/PageGroup.svelte";
    import { openNextOn } from "../../external-modules/bots/components/BotDetailView.svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { shortDay, type BrickCard, type DeletedBrickCard } from "./Brick";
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
        myTeamBricksStore,
        reloadAfterTeamChange,
        setMyBrickEnabled,
        undoMyBrick,
    } from "./MyBricksStore";
    import NewBrickDialog from "./NewBrickDialog.svelte";
    import InviteCard from "./Team/InviteCard.svelte";
    import { teamPanel } from "./Team/TeamView";
    import TeamAppsPage from "./Team/TeamAppsPage.svelte";
    import TeamNotesPage from "./Team/TeamNotesPage.svelte";
    import SharedBrickPage from "./Team/SharedBrickPage.svelte";
    import { openTeamChat } from "./Team/TeamChatStore";
    import { refusalCode, type BrickInvite, type SharedBrickCard } from "./Team/Team";
    import AppsPage from "./Apps/AppsPage.svelte";
    import { appsRowNames } from "./Apps/Apps";
    import { loadMyApps, myAppsStore } from "./Apps/AppsStore";
    import { appsPageRequest, takeAppsPageRequest } from "./Apps/OpenApps";
    import { brickPageRequest, takeBrickPageRequest } from "./Templates/OpenBrick";
    import UsagePage from "./UsagePage.svelte";
    import { takeUsagePageRequest, usagePageRequest } from "./OpenUsage";
    import { fullAgainWhen } from "./Usage";
    import { loadMyUsage, myUsageStore } from "./UsageStore";
    import { myGoalsList, sayBrief } from "./BrickGoals";
    import GoalsPage from "./GoalsPage.svelte";
    import { goalsPageRequest, takeGoalsPageRequest } from "./OpenGoals";
    import { IconApps, IconChartBar, IconChevronDown, IconChevronRight, IconPlus, IconTargetArrow } from "@wa-icons";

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
     */
    type Section = "active" | "inactive" | "mine";

    let loading = false;
    // Where each Brick is listed, fixed when it first shows: switching one does not move it from under the finger. It
    // is in the right section the next time the page opens.
    let placement = new Map<string, Section>();
    let switching = new Set<string>();
    let collapsed: Record<Section, boolean> = { active: false, inactive: false, mine: false };
    // A Brick someone shares with the person, open over the list
    let sharedOfId: string | undefined;
    let answering = new Set<string>();
    // The Brick whose own page is open over the list
    let pageOfId: string | undefined;
    // Opened from the Brick's chat (its profile's Settings row): the page says "Chat with {name}" and Back returns there
    let pageFromChat = false;
    let undoing = new Set<string>();
    // The Usage page, open over the list. A link in a Brick's answer ("What it used") asks for it, with one receipt open.
    let usageOpen = false;
    let usageReceiptId: string | undefined;
    let usageReceiptRequest = 0;
    // The Apps page, open over the list. A link or a card elsewhere (a Brick's "Connect my apps") asks for it to open.
    let appsOpen = false;
    // The Goals and tasks page, open over the list. A Brick's own page opened from it goes back to it.
    let goalsOpen = false;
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
        // A Brick someone shares with them has the shared page, not the owner's
        const shared = $myTeamBricksStore.shared.some((brick) => brick.id === $brickPageRequest);
        sharedOfId = shared ? $brickPageRequest : undefined;
        pageOfId = shared ? undefined : $brickPageRequest;
        pageFromChat = takeBrickPageRequest().backToChat;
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
    // Once anything is shared, the person's own Bricks are told apart from the team's: "Only yours" under them
    $: team = $myTeamBricksStore;
    $: teamText = $LL.chat.brick.team;
    $: ownShared = (bricks ?? []).filter((brick) => team.ownShared.has(brick.id));
    $: sharing = team.shared.length > 0 || ownShared.length > 0;
    $: sections = sharing
        ? [
              {
                  key: "mine" as const,
                  title: teamText.onlyYours(),
                  bricks: (bricks ?? []).filter((brick) => !team.ownShared.has(brick.id)),
              },
          ]
        : (["active", "inactive"] as const).map((key) => ({
              key,
              title: key === "active" ? list.active() : list.inactive(),
              bricks: (bricks ?? []).filter((brick) => placement.get(brick.id) === key),
          }));
    $: sharedOf = sharedOfId ? team.shared.find((brick) => brick.id === sharedOfId) : undefined;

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
    $: goalsBrief = $myGoalsState === "ready" ? sayBrief($myGoals, Date.now(), $LL, $locale) : "";

    // A Brick's own page can change its goals and tasks (Pause, Mark done, Reopen): reading again when it closes keeps this row's line true
    let hadBrickPage = false;
    $: {
        const has = pageOfId !== undefined;
        if (hadBrickPage && !has) myGoalsList.load().catch((error) => console.error(error));
        hadBrickPage = has;
    }

    /** A goal or task tapped on the Goals and tasks page: its Brick's page, open on Goals and tasks. */
    function openGoalOn(brickId: string) {
        openNextOn("goals");
        pageFromChat = false;
        pageOfId = brickId;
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

    async function onAnswer(invite: BrickInvite, join: boolean) {
        if (answering.has(invite.id)) return;
        answering = new Set([...answering, invite.id]);
        try {
            await botApiService.answerBrickInvite(invite.id, join, invite);
            await reloadAfterTeamChange();
        } catch (error) {
            console.warn("Could not answer an invitation to a Brick", error);
            const changed = refusalCode(error) === "changed";
            warningMessageStore.addWarningMessage(changed ? teamText.changedSince() : teamText.saveFailed());
            // Show them what it says now
            if (changed) await reloadAfterTeamChange();
        } finally {
            answering = new Set([...answering].filter((id) => id !== invite.id));
        }
    }

    function sharedLine(brick: SharedBrickCard): string {
        const count = brick.people;
        return brick.part === "runs" ? teamText.youRun({ count }) : teamText.youUse({ count });
    }

    function chatWith(brickId: string) {
        sharedOfId = undefined;
        bricksPageOpenStore.set(false);
        openBrickChat(brickId).catch((error) => console.error(error));
    }

    // A shared Brick's row goes to its team chat (step 2). When that can't be opened, its page opens, as before.
    function openTeam(brickId: string, elsewise: () => void) {
        openTeamChat(brickId)
            .then((opened) => {
                if (!opened) elsewise();
            })
            .catch((error) => console.error(error));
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
        pageOfId = brick.id;
    }

    /** Back from a Brick's page: to the Bricks list, or, when it was opened from the Brick's chat, to that chat again. */
    function backFromPage() {
        const brickId = pageOfId;
        pageOfId = undefined;
        if (!pageFromChat || !brickId) return;
        pageFromChat = false;
        bricksPageOpenStore.set(false);
        openBrickChat(brickId).catch((error) => console.error(error));
    }

    function onRowKey(event: KeyboardEvent, brick: BrickCard) {
        // Only the row itself: Space on the switch inside it switches, and opens nothing.
        if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        open(brick);
    }

    // Read again each time the page opens: a Brick made or switched on another device shows.
    $: activeTeamBrick = sharedOf ?? (pageOf && team.ownShared.has(pageOf.id) ? pageOf : undefined);
    function closePart() {
        teamPanel.set(undefined);
    }
    function noAccess() {
        closePart();
        sharedOfId = undefined;
        pageOfId = undefined;
        void reloadAfterTeamChange();
    }
    onDestroy(closePart);
    onMount(load);
</script>

{#if appsOpen}
    <AppsPage onBack={() => (appsOpen = false)} />
{:else if usageOpen}
    <UsagePage
        onBack={() => (usageOpen = false)}
        receiptId={usageReceiptId}
        receiptRequest={usageReceiptRequest}
        looks={brickLooks}
    />
{:else if activeTeamBrick && $teamPanel?.id === activeTeamBrick.id && $teamPanel.page === "apps"}
    {#key activeTeamBrick.id}
        <TeamAppsPage
            brickId={activeTeamBrick.id}
            name={activeTeamBrick.name}
            ownApps={myApps}
            appId={$teamPanel.appId}
            onBack={closePart}
            onRemoved={noAccess}
        />
    {/key}
{:else if activeTeamBrick && $teamPanel?.id === activeTeamBrick.id && $teamPanel.page === "notes"}
    {#key activeTeamBrick.id}
        <TeamNotesPage
            brickId={activeTeamBrick.id}
            name={activeTeamBrick.name}
            onBack={closePart}
            onRemoved={noAccess}
        />
    {/key}
{:else if pageOf}
    <BrickPage
        brick={pageOf}
        backTitle={pageBackTitle}
        onBack={backFromPage}
        onDeleted={() => (pageOfId = undefined)}
    />
{:else if sharedOf}
    <SharedBrickPage
        brick={sharedOf}
        onBack={() => (sharedOfId = undefined)}
        onChat={() => chatWith(sharedOf?.id ?? "")}
    />
{:else if goalsOpen}
    <GoalsPage onBack={() => (goalsOpen = false)} onOpen={openGoalOn} looks={brickLooks} names={brickNames} />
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
            <button type="button" class="bk-new" data-testid="bricksNew" on:click={() => openModal(NewBrickDialog)}>
                <IconPlus font-size="20" />{$LL.chat.brick.newBrick()}
            </button>
            {#if $myBricksListFailed && !loading}
                <p class="bk-note bk-bad" data-testid="bricksLoadFailed">{$LL.chat.brick.loadFailed()}</p>
                <button type="button" class="bk-pill" data-testid="bricksTryAgain" on:click={load}>
                    {$LL.chat.brick.tryAgain()}
                </button>
            {:else if bricks.length === 0 && deletedBricks.length === 0 && !sharing && team.invites.length === 0}
                <p class="bk-note" data-testid="bricksNone">{$LL.chat.brick.none()}</p>
            {/if}
            <div class="bk-scroll">
                {#each team.invites as invite (invite.id)}
                    <InviteCard
                        {invite}
                        busy={answering.has(invite.id)}
                        onAnswer={(join) => {
                            onAnswer(invite, join).catch((error) => console.error(error));
                        }}
                    />
                {/each}
                <BricksNow />
                {#if sharing}
                    <div class="bk-sec bk-sec-plain" data-testid="bricksSharedTitle">
                        <span>{teamText.sharedTitle()}</span>
                    </div>
                    {#each ownShared as brick (brick.id)}
                        <button
                            type="button"
                            class="bk-row bk-team"
                            data-testid="bricksSharedRow"
                            on:click={() => openTeam(brick.id, () => open(brick))}
                        >
                            <span class="bk-pic"><BrickPicture look={brick.characterTextureId} /></span>
                            <span class="bk-tx">
                                <span class="bk-t">{brick.name}</span>
                                <span class="bk-m">{teamText.youRun({ count: team.ownShared.get(brick.id) ?? 1 })}</span
                                >
                            </span>
                            <span class="bk-go"><IconChevronRight font-size="18" /></span>
                        </button>
                    {/each}
                    {#each team.shared as brick (brick.id)}
                        <button
                            type="button"
                            class="bk-row bk-team"
                            data-testid="bricksSharedRow"
                            on:click={() => openTeam(brick.id, () => (sharedOfId = brick.id))}
                        >
                            <span class="bk-pic"><BrickPicture look={brick.characterTextureId} /></span>
                            <span class="bk-tx">
                                <span class="bk-t">{brick.name}</span>
                                <span class="bk-m">{sharedLine(brick)}</span>
                            </span>
                            <span class="bk-go"><IconChevronRight font-size="18" /></span>
                        </button>
                    {/each}
                {/if}
                {#each sections as section (section.key)}
                    {#if section.bricks.length > 0}
                        <button
                            type="button"
                            class="bk-sec"
                            aria-expanded={!collapsed[section.key]}
                            on:click={() => (collapsed = { ...collapsed, [section.key]: !collapsed[section.key] })}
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
                                    role="button"
                                    tabindex="0"
                                    aria-label={$LL.chat.brick.openPage({ name: brick.name })}
                                    data-testid="bricksRow"
                                    on:click={() => open(brick)}
                                    on:keydown={(event) => onRowKey(event, brick)}
                                >
                                    <span class="bk-pic"><BrickPicture look={brick.characterTextureId} /></span>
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
                                                onSwitch(brick, enabled).catch((error) => console.error(error));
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
                        onToggle={() => (goalsOpen = true)}
                    />
                </div>
                <div data-testid="bricksAppsRow">
                    <PageGroup
                        id="apps"
                        icon={IconApps}
                        title={appsText.title()}
                        brief={appsBrief}
                        link
                        onToggle={() => (appsOpen = true)}
                    />
                </div>
                <div data-testid="bricksUsageRow">
                    <PageGroup
                        id="usage"
                        icon={IconChartBar}
                        title={usageText.title()}
                        brief={usageBrief}
                        link
                        onToggle={() => {
                            usageReceiptId = undefined;
                            usageOpen = true;
                        }}
                    />
                </div>
            </div>
        {/if}
    </div>
{/if}

<style>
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
    .bk-team {
        flex: none;
        width: 100%;
        margin: 0;
        border: 0;
        background: transparent;
        font: inherit;
        text-align: start;
    }
    .bk-go {
        display: grid;
        place-items: center;
        flex: none;
        color: rgba(244, 242, 250, 0.64);
    }
    :global([dir="rtl"]) .bk-go {
        transform: scaleX(-1);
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
