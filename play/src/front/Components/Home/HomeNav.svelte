<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { fade } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { chatBeforeRoomStore } from "../../Home/ChatBeforeRoom";
    import { followContactNews } from "../../Home/ContactNews";
    import type { HomeTab } from "../../Home/HomePanelStore";
    import { HOME_TABS, homeNavShownStore, homePanelStore, homeTabStore } from "../../Home/HomePanelStore";
    import { pressHomeTab } from "../../Home/PressHomeTab";
    import { backDepthStore, goBackOne } from "../../Home/HomeBack";
    import {
        barButtonsWidthStore,
        pillBesidePanel,
        roomPillWidthStore,
        homeBarSpaceStore,
        homeRailWidthStore,
        mapCoveredBelowStore,
    } from "../../Home/HomeNavSize";
    import { homeNavPlaceStore } from "../../Home/HomeNavPlace";
    import { homeBarAwayStore, phonePageStore, STRIP_BAR_PX } from "../../Home/HomePhone";
    import { homePlaceStore } from "../../Home/HomePlace";
    import { safeSideStore } from "../../Home/SafeArea";
    import { homeUnreadCountStore } from "../../Home/HomeUnread";
    import { lookingInStore } from "../../Home/LookIn";
    import { installChatHistory } from "../../Chat/ChatHistory";
    import { restSheetsAs, tallestSheetHeightStore } from "../../Chat/ChatSheetStore";
    import { chatFloatInsetStore, chatSidebarWidthStore } from "../../Chat/ChatSidebarWidthStore";
    import { loadMyBricks, refreshMyChatId } from "../../Chat/Bricks/MyBricksStore";
    import { windowSize } from "../../Stores/CoWebsiteStore";
    import { modalVisibilityStore } from "../../Stores/ModalStore";
    import { menuVisiblilityStore } from "../../Stores/MenuStore";
    import { orbitAttentionCountStore } from "../../Stores/OrbitAttentionStore";
    import { orbitHoldsHistoryStore } from "../../Stores/OrbitHistoryStore";
    import { isIOS } from "../../WebRtc/DeviceUtils";
    import HomeTabButton from "./HomeTabButton.svelte";

    /**
     * The five tabs, always in the same place: a rounded bar that floats at the bottom of an upright phone, a rail that
     * floats down the start side everywhere else. The page goes on under both: --u-home-bar-space and --u-home-rail-w
     * say what they take, for what must stay in reach.
     */

    // Beside the rail (chat.scss, MainLayout.svelte): a computer's is 84px wide, 16px off the edge, and what is beside it
    // starts 12px further on (CHAT_FLOAT_INSET adds the 16px everything floats off the edge by). The compact one is 66px
    // wide, with 8px around it (COMPACT_INSET_PX).
    const RAIL_WIDTH_PX = { floating: 96, compact: 74, bar: 0 };
    // The gap kept above the floating bar.
    const BAR_GAP_PX = 10;
    // The microphone and camera float over the map just above the bar: the player's own avatar stays clear of them.
    const CONTROLS_OVER_MAP_PX = 60;

    homeNavShownStore.set(true);
    onMount(() => restSheetsAs("home"));
    onMount(followContactNews);

    let destroyed = false;
    let stopChatStatus: (() => void) | undefined;
    // The chats go online, and the Bricks are listed, before the Chats tab is ever opened: its count is right at once.
    gameManager
        .getChatConnection()
        .then((connection) => {
            stopChatStatus = connection.connectionStatus.subscribe((status) => {
                if (status !== "ONLINE") return;
                refreshMyChatId();
                loadMyBricks().catch((error: unknown) => console.error(error));
            });
            if (destroyed) stopChatStatus();
        })
        .catch((error: unknown) => console.error("Could not get the chats", error));

    $: place = $homeNavPlaceStore;
    $: compact = place === "compact";
    $: document.documentElement.classList.toggle("u-home-compact", compact);
    $: setRailWidth(place ? RAIL_WIDTH_PX[place] + (compact ? $safeSideStore : 0) : 0);
    // On a computer a panel opens under the bar, as the chat always did, unless it ends before the bar's buttons: it then
    // has the whole height (chat.scss), and the room's pill is as wide as what is left.
    // The bar comes with the room: until then the panel is where it will most likely be, beside a bar of the usual width.
    const USUAL_BUTTONS_PX = 480;
    $: buttonsWidth = $barButtonsWidthStore || ($chatBeforeRoomStore ? USUAL_BUTTONS_PX : 0);
    $: pillRoom =
        place === "floating"
            ? pillBesidePanel({
                  windowWidth: $windowSize.width,
                  panelEnd: $chatFloatInsetStore + $chatSidebarWidthStore,
                  buttonsWidth,
                  pillWidth: $roomPillWidthStore,
              })
            : undefined;
    $: document.documentElement.classList.toggle("u-panel-beside-bar", pillRoom !== undefined);
    $: setPillRoom(pillRoom);

    function setPillRoom(room: number | undefined) {
        if (room === undefined) document.documentElement.style.removeProperty("--u-room-pill-max");
        else document.documentElement.style.setProperty("--u-room-pill-max", `${Math.floor(room)}px`);
        document.documentElement.classList.toggle("u-room-pill-short", room !== undefined && room < 380);
    }

    // The floating bar. Its place is read from the styles, so it counts what a phone keeps for its own home bar.
    let bar: HTMLElement | undefined;
    $: away = $homeBarAwayStore;
    $: setBarSpace(place === "bar" && bar && !away ? $windowSize.height - bar.offsetTop + BAR_GAP_PX : 0);
    // Where the player's avatar is kept in view: above an open page and the strip's own bar, or above the controls.
    $: mapCoveredBelowStore.set(
        place !== "bar"
            ? 0
            : $tallestSheetHeightStore > 0
            ? $tallestSheetHeightStore + ($phonePageStore.fixed ? 0 : STRIP_BAR_PX - 18)
            : $homeBarSpaceStore + CONTROLS_OVER_MAP_PX
    );
    // A window (settings, Orbit) ends above the bar: what is around the bar is then its own ink, not the map.
    $: backed = $modalVisibilityStore || $menuVisiblilityStore;

    function setRailWidth(width: number) {
        document.documentElement.style.setProperty("--u-home-rail-w", `${width}px`);
        homeRailWidthStore.set(width);
    }

    function setBarSpace(space: number) {
        if (space === $homeBarSpaceStore) return;
        document.documentElement.style.setProperty("--u-home-bar-space", `${space}px`);
        homeBarSpaceStore.set(space);
        // What is laid out above the bar changed height without the browser window changing: everything that measures it
        // on resize follows.
        window.dispatchEvent(new Event("resize"));
    }

    // Also before the chat is opened, which has it without the tabs.
    installChatHistory(isIOS(), backDepthStore, goBackOne, orbitHoldsHistoryStore);

    onDestroy(() => {
        destroyed = true;
        stopChatStatus?.();
        setBarSpace(0);
        setRailWidth(0);
        mapCoveredBelowStore.set(0);
        document.documentElement.classList.remove("u-panel-beside-bar", "u-home-compact");
        setPillRoom(undefined);
        homePanelStore.set(undefined);
        homeNavShownStore.set(false);
        restSheetsAs("chat");
    });

    function press(tab: HomeTab) {
        // A phone's keyboard goes with the field it was open for. Any other focus stays, on the tab that was pressed.
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && (focused.matches("input, textarea") || focused.isContentEditable)) {
            focused.blur();
        }
        pressHomeTab(tab, place !== "bar");
    }

    function countOf(tab: HomeTab, unread: number, attention: number): number {
        if (tab === "chats") return unread;
        return tab === "you" ? attention : 0;
    }
</script>

{#if place === "bar"}
    {#if !away && (backed || $tallestSheetHeightStore > 0)}
        <div class="home-bar-back" class:page={!backed} aria-hidden="true" transition:fade={{ duration: 160 }} />
    {/if}
    <nav
        class="home-bar uh uh-surf screen-blocker"
        class:away
        aria-label={$LL.home.tabs.label()}
        data-testid="homeNav"
        inert={away ? true : undefined}
        bind:this={bar}
    >
        {#each HOME_TABS as tab (tab)}
            <HomeTabButton
                {tab}
                current={$homeTabStore === tab}
                count={countOf(tab, $homeUnreadCountStore, $orbitAttentionCountStore)}
                place={$homePlaceStore}
                inPlace={!$lookingInStore}
                on:click={() => press(tab)}
            />
        {/each}
    </nav>
{:else if place}
    <nav class="home-rail uh uh-surf screen-blocker {place}" aria-label={$LL.home.tabs.label()} data-testid="homeNav">
        {#each HOME_TABS as tab (tab)}
            <div class="home-rail-slot" class:end={tab === "you"}>
                <HomeTabButton
                    {tab}
                    current={$homeTabStore === tab}
                    count={countOf(tab, $homeUnreadCountStore, $orbitAttentionCountStore)}
                    place={$homePlaceStore}
                    inPlace={!$lookingInStore}
                    on:click={() => press(tab)}
                />
            </div>
        {/each}
    </nav>
{/if}

<style>
    .home-bar {
        /* The phone's own line is drawn in the last 13px: the bar keeps clear of it without all of the 34px it reports. */
        --bar-bottom: max(10px, calc(env(safe-area-inset-bottom, 0px) - 12px));
        position: absolute;
        inset-inline: 8px;
        bottom: var(--bar-bottom);
        /* Over the chat and the panels (2000), which run under it. */
        z-index: 2001;
        display: flex;
        height: 68px;
        padding: 0 6px;
        border-radius: 34px;
        background: linear-gradient(160deg, #1f1c2f, #14121e);
        pointer-events: auto;
        user-select: none;
        -webkit-user-select: none;
        touch-action: manipulation;
        transition: transform 280ms cubic-bezier(0.22, 0.9, 0.3, 1), visibility 280ms;
    }
    .home-bar.away {
        transform: translateY(calc(100% + var(--bar-bottom) + 8px));
        visibility: hidden;
    }
    .home-bar-back {
        position: absolute;
        inset-inline: 0;
        bottom: 0;
        z-index: 2001;
        height: var(--u-home-bar-space, 0px);
        background: var(--uh-ink);
        pointer-events: none;
    }
    /* A page scrolls under the bar and is gone there: no half words around it. */
    .home-bar-back.page {
        background: linear-gradient(transparent, var(--uh-ink) 55%);
    }
    .home-rail {
        position: absolute;
        z-index: 2000;
        display: flex;
        flex-direction: column;
        gap: 6px;
        overflow-y: auto;
        scrollbar-width: none;
        pointer-events: auto;
        user-select: none;
        -webkit-user-select: none;
    }
    .home-rail::-webkit-scrollbar {
        display: none;
    }
    .home-rail.floating {
        inset-block: calc(16px + env(safe-area-inset-top, 0px)) 16px;
        inset-inline-start: 16px;
        width: 84px;
        padding: 12px 6px;
        border-radius: 26px;
    }
    .home-rail.compact {
        inset-block: calc(8px + env(safe-area-inset-top, 0px)) 8px;
        inset-inline-start: calc(var(--u-home-rail-w) - 66px);
        width: 66px;
        padding: 8px 2px;
        border-radius: 22px;
    }
    .home-rail-slot {
        display: flex;
        flex: none;
        height: 66px;
    }
    .home-rail-slot :global(.home-tab) {
        --tab-icon-w: 54px;
        --tab-icon-h: 34px;
        font-size: 12px;
    }
    .home-rail-slot :global(.home-tab-place) {
        border-radius: 17px;
    }
    .home-rail-slot.end {
        margin-top: auto;
    }
    /* A phone on its side has room for the five of them, close together. */
    @media (max-height: 420px) {
        .home-rail {
            gap: 0;
        }
        .home-rail-slot {
            height: 60px;
        }
    }
</style>
