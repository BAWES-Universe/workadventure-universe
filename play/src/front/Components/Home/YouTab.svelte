<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { openYourArtifacts } from "../../Artifacts/openYourArtifacts";
    import { leaveChat } from "../../Chat/ChatBack";
    import { bricksPageOpenStore, inviteCardRequestStore } from "../../Chat/Stores/ChatStore";
    import { canOpenOrbit, openOrbitPage } from "../../external-modules/admin-api/index";
    import { homeNavPlaceStore } from "../../Home/HomeNavPlace";
    import { openHomeTab } from "../../Home/HomeTabs";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { gameSceneIsLoadedStore } from "../../Stores/GameSceneStore";
    import { availabilityStatusStore } from "../../Stores/MediaStore";
    import {
        adminDashboardActivatedStore,
        barItemsInMenuStore,
        inviteUserActivated,
        rightActionBarMenuItems,
    } from "../../Stores/MenuStore";
    import { orbitAttentionCountStore } from "../../Stores/OrbitAttentionStore";
    import { getColorHexOfStatus, getStatusLabel } from "../../Utils/AvailabilityStatus";
    import ProfileMenuContent from "../ActionBar/MenuIcons/ProfileMenuContent.svelte";
    import WokaFromUserId from "../Woka/WokaFromUserId.svelte";
    import { IconAppWindow, IconId, IconRobot, IconUserPlus } from "@wa-icons";

    /** You: who you are here, what is yours, and every row of the profile menu, with the bar's buttons that have no room. */

    const name = gameManager.getPlayerName() ?? "";
    $: orbit = $adminDashboardActivatedStore && canOpenOrbit();

    // A computer's bar is always in view. Anywhere else a panel hides it, or it only holds the room: its buttons are here.
    $: barInView = $homeNavPlaceStore === "floating";
    $: barItems = (barInView ? $barItemsInMenuStore : $rightActionBarMenuItems).filter((item) => item.id !== "explore");

    function openBricks() {
        leaveChat();
        openHomeTab("chats");
        bricksPageOpenStore.set(true);
    }

    function invite() {
        leaveChat();
        openHomeTab("chats");
        inviteCardRequestStore.set(true);
    }

    // What a row opened shows over the map, which this panel covers on a small screen.
    function stepAside() {
        if (!barInView) openHomeTab("map");
    }
</script>

<div data-testid="youTab">
    <div class="who">
        <span class="who-avatar"><WokaFromUserId userId={-1} placeholderSrc="" customWidth="56px" /></span>
        <div class="who-text">
            <h2>{name}</h2>
            <p>
                <span class="who-dot" style="background: {getColorHexOfStatus($availabilityStatusStore)}" />
                {getStatusLabel($availabilityStatusStore)}
            </p>
        </div>
    </div>

    <div class="tiles">
        <button type="button" class="tile" data-testid="youBricks" on:click={openBricks}>
            <IconRobot font-size="22" />
            <span>{$LL.home.you.yourBricks()}</span>
        </button>
        <button type="button" class="tile" data-testid="youArtifacts" on:click={openYourArtifacts}>
            <IconAppWindow font-size="22" />
            <span>{$LL.home.you.thingsYouMade()}</span>
        </button>
        {#if orbit}
            <button type="button" class="tile" data-testid="youPage" on:click={() => openOrbitPage("/admin/you")}>
                <IconId font-size="22" />
                <span>{$LL.home.you.yourPage()}</span>
                {#if $orbitAttentionCountStore > 0}
                    <span class="u-badge tile-count">{$orbitAttentionCountStore}</span>
                {/if}
            </button>
        {/if}
        {#if $inviteUserActivated}
            <button type="button" class="tile" data-testid="youInvite" on:click={invite}>
                <IconUserPlus font-size="22" />
                <span>{$LL.home.you.invite()}</span>
            </button>
        {/if}
    </div>

    {#if $gameSceneIsLoadedStore}
        <div class="rows">
            <ProfileMenuContent {barItems} contextualItems={!barInView} on:close={stepAside} />
        </div>
    {/if}
</div>

<style>
    .who {
        display: flex;
        align-items: center;
        gap: 14px;
        padding: 4px 16px 0;
    }
    .who-avatar {
        display: flex;
        flex: none;
        align-items: center;
        justify-content: center;
        width: 72px;
        height: 72px;
        overflow: hidden;
        border-radius: 20px;
        background: rgba(255, 255, 255, 0.07);
    }
    .who-text {
        min-width: 0;
    }
    .who h2 {
        margin: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: inherit;
        font-size: 22px;
        font-weight: 700;
        line-height: 28px;
        text-transform: none;
        letter-spacing: -0.01em;
        color: #fff;
    }
    .who p {
        display: flex;
        align-items: center;
        gap: 7px;
        margin: 0;
        font-size: 14px;
        line-height: 20px;
        color: rgba(255, 255, 255, 0.72);
    }
    .who-dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
    }
    .tiles {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
        padding: 16px 16px 8px;
    }
    .tile {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
        margin: 0;
        padding: 12px 14px;
        border-radius: 16px;
        background: rgba(255, 255, 255, 0.07);
        color: #fff;
        font-size: 14px;
        font-weight: 600;
        line-height: 18px;
        text-align: start;
        cursor: pointer;
    }
    .tile > span:not(.tile-count) {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .tile-count {
        position: absolute;
        top: 10px;
        inset-inline-end: 12px;
        min-width: 20px;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 12px;
        text-align: center;
    }
    .tile:focus-visible {
        outline: none;
        box-shadow: 0 0 0 2px #fff;
    }
    @media (hover: hover) {
        .tile:hover {
            background: rgba(255, 255, 255, 0.12);
        }
    }
    .rows {
        padding: 0 8px;
    }
</style>
