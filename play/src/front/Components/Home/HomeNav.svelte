<script lang="ts">
    import { onDestroy } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { chatBeforeRoomStore } from "../../Home/ChatBeforeRoom";
    import type { HomeTab } from "../../Home/HomePanelStore";
    import { HOME_TABS, homeNavShownStore, homePanelStore, homeTabStore } from "../../Home/HomePanelStore";
    import { pressHomeTab } from "../../Home/HomeTabs";
    import {
        barButtonsWidthStore,
        homeBarHeightStore,
        homeRailWidthStore,
        mapCoveredBelowStore,
    } from "../../Home/HomeNavSize";
    import { homeNavPlaceStore } from "../../Home/HomeNavPlace";
    import { homeUnreadCountStore } from "../../Home/HomeUnread";
    import { tallestSheetHeightStore } from "../../Chat/ChatSheetStore";
    import { chatFloatInsetStore, chatSidebarWidthStore } from "../../Chat/ChatSidebarWidthStore";
    import { loadMyBricks, refreshMyChatId } from "../../Chat/Bricks/MyBricksStore";
    import { windowSize } from "../../Stores/CoWebsiteStore";
    import { orbitAttentionCountStore } from "../../Stores/OrbitAttentionStore";
    import HomeTabButton from "./HomeTabButton.svelte";

    /**
     * The five tabs, always in the same place: a bar at the bottom of an upright phone, a rail down the start side
     * everywhere else. The bar has its own strip of the screen, beside <body> like the installed app's title bar
     * (TitleBar.svelte): the page ends where it starts, so nothing is ever drawn under it. The rail lies over the map.
     */

    // Beside the rail (chat.scss, MainLayout.svelte): the floating card is 76px wide, 16px off the edge.
    const RAIL_WIDTH_PX = { floating: 92, edge: 68, bar: 0 };

    homeNavShownStore.set(true);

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
    $: setRailWidth(place ? RAIL_WIDTH_PX[place] : 0);
    // On a computer a panel opens under the bar, as the chat always did, unless it ends before the bar's buttons: it then
    // has the whole height (chat.scss). 48px: the bar's own edge, and a gap.
    // The bar comes with the room: until then the panel is where it will most likely be, beside a bar of the usual width.
    const USUAL_BUTTONS_PX = 480;
    $: buttonsWidth = $barButtonsWidthStore || ($chatBeforeRoomStore ? USUAL_BUTTONS_PX : 0);
    $: besideBar =
        place === "floating" &&
        buttonsWidth > 0 &&
        $chatFloatInsetStore + $chatSidebarWidthStore + 48 <= $windowSize.width - buttonsWidth;
    $: document.documentElement.classList.toggle("u-panel-beside-bar", besideBar);
    $: mapCoveredBelowStore.set(place === "bar" ? $tallestSheetHeightStore : 0);
    // Measured, so it counts the room it keeps for the phone's home bar.
    let barHeight = 0;
    $: setBarHeight(place === "bar" ? Math.round(barHeight) : 0);

    function setRailWidth(width: number) {
        document.documentElement.style.setProperty("--u-home-rail-w", `${width}px`);
        homeRailWidthStore.set(width);
    }

    function setBarHeight(height: number) {
        if (height === $homeBarHeightStore) return;
        document.documentElement.classList.toggle("u-home-bar", height > 0);
        document.documentElement.style.setProperty("--u-home-bar-h", `${height}px`);
        homeBarHeightStore.set(height);
        // The page changed height without the browser window changing: everything that measures it on resize follows.
        window.dispatchEvent(new Event("resize"));
    }

    onDestroy(() => {
        destroyed = true;
        stopChatStatus?.();
        setBarHeight(0);
        setRailWidth(0);
        mapCoveredBelowStore.set(0);
        document.documentElement.classList.remove("u-panel-beside-bar");
        homePanelStore.set(undefined);
        homeNavShownStore.set(false);
    });

    /** Draws the bar beside <body>, not in it. */
    function besideBody(node: HTMLElement) {
        document.documentElement.appendChild(node);
        return { destroy: () => node.remove() };
    }

    function press(tab: HomeTab) {
        // A phone's keyboard goes with the field it was open for.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        pressHomeTab(tab, place !== "bar");
    }

    function countOf(tab: HomeTab, unread: number, attention: number): number {
        if (tab === "chats") return unread;
        return tab === "you" ? attention : 0;
    }
</script>

{#if place === "bar"}
    <nav
        class="home-bar"
        aria-label={$LL.home.tabs.label()}
        data-testid="homeNav"
        bind:offsetHeight={barHeight}
        use:besideBody
    >
        {#each HOME_TABS as tab (tab)}
            <HomeTabButton
                {tab}
                current={$homeTabStore === tab}
                count={countOf(tab, $homeUnreadCountStore, $orbitAttentionCountStore)}
                on:click={() => press(tab)}
            />
        {/each}
    </nav>
{:else if place}
    <nav
        class="home-rail u-surface-flat screen-blocker {place}"
        aria-label={$LL.home.tabs.label()}
        data-testid="homeNav"
    >
        {#each HOME_TABS as tab (tab)}
            <div class="home-rail-slot" class:end={tab === "you"}>
                <HomeTabButton
                    {tab}
                    current={$homeTabStore === tab}
                    count={countOf(tab, $homeUnreadCountStore, $orbitAttentionCountStore)}
                    on:click={() => press(tab)}
                />
            </div>
        {/each}
    </nav>
{/if}

<style>
    /* The page ends where the bar starts, the way it starts under the installed app's title bar (TitleBar.svelte says
       why each of these is needed). The bar keeps the room for the phone's home bar, so the page has none to keep. */
    :global(html.u-home-bar) {
        --u-dvh: calc(100dvh - var(--u-titlebar-h, 0px) - var(--u-home-bar-h, 0px));
        --u-safe-bottom: 0px;
        background: #14121e;
    }
    :global(html.u-home-bar body) {
        position: fixed;
        inset: var(--u-titlebar-h, 0px) 0 var(--u-home-bar-h, 0px) 0;
        width: auto;
        height: auto;
        contain: layout;
        overflow: clip;
    }
    .home-bar {
        --u-phone-home-bar: env(safe-area-inset-bottom, 0px);
        position: fixed;
        bottom: 0;
        left: 0;
        right: 0;
        z-index: 1;
        display: flex;
        box-sizing: border-box;
        /* The phone's own line is drawn in the last 13px: the tabs keep clear of it without all of the 34px it reports. */
        padding: 3px 6px max(3px, calc(var(--u-phone-home-bar) - 14px));
        background: #14121e;
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        user-select: none;
        -webkit-user-select: none;
        touch-action: manipulation;
    }
    .home-rail {
        position: absolute;
        z-index: 2000;
        display: flex;
        flex-direction: column;
        gap: 6px;
        box-sizing: border-box;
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
        width: 76px;
        padding: 10px 6px;
        border-radius: 24px;
    }
    .home-rail.edge {
        inset-block: 0;
        inset-inline-start: 0;
        width: 68px;
        padding: calc(8px + env(safe-area-inset-top, 0px)) 4px calc(8px + env(safe-area-inset-bottom, 0px));
    }
    .home-rail-slot {
        display: flex;
        flex: none;
    }
    .home-rail-slot.end {
        margin-top: auto;
    }
    /* A phone on its side has room for the five of them, close together. */
    @media (max-height: 420px) {
        .home-rail {
            gap: 0;
        }
    }
</style>
