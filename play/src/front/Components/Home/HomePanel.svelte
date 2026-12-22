<script lang="ts">
    import { onDestroy } from "svelte";
    import { fly } from "svelte/transition";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { chatFloatInsetStore, chatSidebarWidthStore } from "../../Chat/ChatSidebarWidthStore";
    import {
        chatSheetLayoutStore,
        chatSheetSnapStore,
        homeSheetHeightStore,
        keepChatSheetRest,
    } from "../../Chat/ChatSheetStore";
    import { CHAT_SHEET_CLOSE_DISTANCE, CHAT_SHEET_SIZES, chatSheetRestingHeight } from "../../Chat/ChatSheetSizes";
    import type { HomePanelTab } from "../../Home/HomePanelStore";
    import { homePanelStore } from "../../Home/HomePanelStore";
    import { openHomeTab } from "../../Home/HomeTabs";
    import { broadcastPanelOpenStore } from "../../Stores/BroadcastStore";
    import { windowSize } from "../../Stores/CoWebsiteStore";
    import { mapEditorToolbarInUseStore } from "../../Stores/MapEditorStore";
    import { windowInFrontStore } from "../../Stores/WindowInFrontStore";
    import { clampHeight, getSnapHeights, nearestSnap, nextSnap, sheetFrameStyle } from "../Sheet/BottomSheet";
    import SheetHandle from "../Sheet/SheetHandle.svelte";
    import SpaceTab from "./SpaceTab.svelte";
    import DiscoverTab from "./DiscoverTab.svelte";
    import YouTab from "./YouTab.svelte";
    import { IconX } from "@wa-icons";

    /**
     * What the Space, Discover and You tabs open: the same frame as the chat, in the same place and of the same size, so
     * nothing jumps from one tab to the next. A sheet from the bottom on an upright phone, a panel beside the rail
     * everywhere else.
     */

    const contents = { space: SpaceTab, discover: DiscoverTab, you: YouTab };

    // The panel slides away with what it showed.
    let shown: HomePanelTab | undefined;
    $: if ($homePanelStore) shown = $homePanelStore;

    $: sheet = $chatSheetLayoutStore;
    let dragHeight: number | undefined;
    $: snapHeights = getSnapHeights($windowSize.height, CHAT_SHEET_SIZES);
    $: sheetHeight = dragHeight ?? chatSheetRestingHeight($chatSheetSnapStore, $windowSize.height);
    $: homeSheetHeightStore.set(sheet && $homePanelStore ? sheetHeight : 0);
    onDestroy(() => homeSheetHeightStore.set(0));

    // Opened again, it is at rest, whatever it was let go at.
    $: if ($homePanelStore === undefined) dragHeight = undefined;

    // Editing a room and the broadcast card need the map: on a phone they would open under the sheet.
    $: if (sheet && ($mapEditorToolbarInUseStore || $broadcastPanelOpenStore)) homePanelStore.set(undefined);

    function onDrag(height: number) {
        dragHeight = clampHeight(height, $windowSize.height, CHAT_SHEET_SIZES, 0);
    }

    function onRelease(height: number) {
        if (height < snapHeights.peek - CHAT_SHEET_CLOSE_DISTANCE) {
            close();
            return;
        }
        dragHeight = undefined;
        keepChatSheetRest(clampHeight(height, $windowSize.height, CHAT_SHEET_SIZES) / $windowSize.height);
    }

    function onTap() {
        keepChatSheetRest(nextSnap(nearestSnap(sheetHeight, $windowSize.height, CHAT_SHEET_SIZES)));
    }

    function close() {
        openHomeTab("map");
    }

    // Escape closes it, unless something over it takes the key first.
    function onKeydown(event: KeyboardEvent) {
        if (event.key !== "Escape" || event.defaultPrevented || !$homePanelStore) return;
        if (event.target instanceof HTMLInputElement && event.target.value !== "") return;
        event.preventDefault();
        close();
    }

    // The map keeps the player in the middle of what is left of it.
    function reposition() {
        gameManager.tryGetCurrentGameScene()?.reposition();
    }

    $: isRTL = $locale.startsWith("ar") || document.documentElement.dir === "rtl";
</script>

<svelte:window on:keydown={onKeydown} />

{#if $homePanelStore && sheet}
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <section
        class="chatWindow home-panel home-sheet u-surface-flat screen-blocker"
        class:dragging={dragHeight !== undefined}
        aria-label={$LL.home.tabs[shown ?? "space"]()}
        data-testid="homePanel"
        style={sheetFrameStyle(sheetHeight, $windowSize.height)}
        on:pointerdown|capture={() => windowInFrontStore.set("chat")}
        transition:fly={{ duration: 200, y: sheetHeight }}
        on:introend={reposition}
        on:outroend={reposition}
    >
        <SheetHandle
            {sheetHeight}
            {onDrag}
            {onRelease}
            {onTap}
            label={$LL.home.sheetHandle()}
            testId="homeSheetHandle"
        />
        <div class="home-panel-content">
            {#key shown}
                <svelte:component this={contents[shown ?? "space"]} />
            {/key}
        </div>
    </section>
{:else if $homePanelStore}
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <section
        class="chatWindow home-panel u-surface-flat screen-blocker"
        aria-label={$LL.home.tabs[shown ?? "space"]()}
        data-testid="homePanel"
        style="width: {$chatSidebarWidthStore}px; max-width: {$chatSidebarWidthStore}px;"
        on:pointerdown|capture={() => windowInFrontStore.set("chat")}
        transition:fly={{
            duration: 200,
            x: ($chatSidebarWidthStore + $chatFloatInsetStore) * (isRTL ? 1 : -1),
        }}
        on:introend={reposition}
        on:outroend={reposition}
    >
        <div class="home-panel-content side">
            {#key shown}
                <svelte:component this={contents[shown ?? "space"]} />
            {/key}
        </div>
        <button
            type="button"
            class="u-close home-panel-close"
            aria-label={$LL.home.close()}
            title={$LL.home.close()}
            data-testid="closeHomePanel"
            on:click={close}
        >
            <IconX font-size="20" />
        </button>
    </section>
{/if}

<style lang="scss">
    @use "../../style/bottom-sheet.scss" as *;

    .home-panel {
        padding: 0;
        overflow: hidden;
    }
    .home-sheet {
        @include bottom-sheet;
    }
    .home-panel-content {
        position: relative;
        flex: 1 1 auto;
        min-height: 0;
        height: 100%;
        overflow-y: auto;
        overscroll-behavior: contain;
        -webkit-overflow-scrolling: touch;
        padding-bottom: calc(16px + env(safe-area-inset-bottom, 0px));
        box-sizing: border-box;
    }
    .home-panel-content.side {
        /* What a tab puts on its first line stops before the close button. */
        --home-panel-close-room: 58px;
        padding-top: 14px;
    }
    .home-panel-close {
        position: absolute;
        top: calc(12px + env(safe-area-inset-top, 0px));
        inset-inline-end: 10px;
    }
    @media (min-width: 1024px) {
        .home-panel-close {
            top: 12px;
        }
    }
</style>
