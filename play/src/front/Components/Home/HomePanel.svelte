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
    import { CHAT_SHEET_CLOSE_DISTANCE, chatSheetRestingHeight } from "../../Chat/ChatSheetSizes";
    import type { HomePanelTab } from "../../Home/HomePanelStore";
    import { homePanelStore, pageSlideMs } from "../../Home/HomePanelStore";
    import { homeSheetSizesStore, phonePageStore } from "../../Home/HomePhone";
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

    /**
     * What the Space, Discover and You tabs open: the same frame as the chat, in the same place and of the same size, so
     * nothing jumps from one tab to the next. A page on an upright phone (HomePhone.ts), a card beside the rail everywhere
     * else.
     */

    const contents = { space: SpaceTab, discover: DiscoverTab, you: YouTab };

    // The panel slides away with what it showed.
    let shown: HomePanelTab | undefined;
    $: if ($homePanelStore) shown = $homePanelStore;

    $: sheet = $chatSheetLayoutStore;
    // Looking in there is no map of your own above the page: it stays where it is, without a handle.
    $: held = $phonePageStore.fixed;
    let dragHeight: number | undefined;
    $: snapHeights = getSnapHeights($windowSize.height, $homeSheetSizesStore);
    $: sheetHeight =
        dragHeight ??
        (held
            ? snapHeights.full
            : chatSheetRestingHeight($chatSheetSnapStore, $windowSize.height, $homeSheetSizesStore));
    $: homeSheetHeightStore.set(sheet && $homePanelStore ? sheetHeight : 0);
    onDestroy(() => homeSheetHeightStore.set(0));

    // Opened again, it is at rest, whatever it was let go at.
    $: if ($homePanelStore === undefined) dragHeight = undefined;

    // Editing a room and the broadcast card need the map: on a phone they would open under the sheet.
    $: if (sheet && ($mapEditorToolbarInUseStore || $broadcastPanelOpenStore)) homePanelStore.set(undefined);

    function onDrag(height: number) {
        dragHeight = clampHeight(height, $windowSize.height, $homeSheetSizesStore, 0);
    }

    function onRelease(height: number) {
        if (height < snapHeights.peek - CHAT_SHEET_CLOSE_DISTANCE) {
            close();
            return;
        }
        dragHeight = undefined;
        keepChatSheetRest(clampHeight(height, $windowSize.height, $homeSheetSizesStore) / $windowSize.height);
    }

    function onTap() {
        keepChatSheetRest(nextSnap(nearestSnap(sheetHeight, $windowSize.height, $homeSheetSizesStore)));
    }

    function close() {
        openHomeTab("map");
    }

    // Escape closes it, unless something over it takes the key first.
    function onKeydown(event: KeyboardEvent) {
        if (event.key !== "Escape" || event.defaultPrevented || !$homePanelStore || sheet) return;
        if (event.target instanceof HTMLInputElement && event.target.value !== "") return;
        event.preventDefault();
        close();
    }

    // The map keeps the player in the middle of what is left of it.
    function reposition() {
        gameManager.tryGetCurrentGameScene()?.reposition();
    }

    $: isRTL = $locale.startsWith("ar") || document.documentElement.dir === "rtl";
    $: slideFrom = ($chatSidebarWidthStore + $chatFloatInsetStore) * (isRTL ? 1 : -1);
</script>

<svelte:window on:keydown={onKeydown} />

{#if $homePanelStore && sheet}
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <section
        class="chatWindow home-panel home-sheet uh u-surface-flat screen-blocker"
        class:dragging={dragHeight !== undefined}
        class:page={held && sheetHeight >= $windowSize.height}
        aria-label={$LL.home.tabs[shown ?? "space"]()}
        data-testid="homePanel"
        style={sheetFrameStyle(sheetHeight, $windowSize.height)}
        on:pointerdown|capture={() => windowInFrontStore.set("chat")}
        in:fly={{ duration: pageSlideMs(), y: sheetHeight }}
        out:fly={{ duration: pageSlideMs(), y: sheetHeight }}
        on:introend={reposition}
        on:outroend={reposition}
    >
        {#if !held}
            <SheetHandle
                {sheetHeight}
                {onDrag}
                {onRelease}
                {onTap}
                label={$LL.home.sheetHandle()}
                testId="homeSheetHandle"
            />
        {/if}
        <div class="home-panel-content">
            {#key shown}
                <svelte:component this={contents[shown ?? "space"]} />
            {/key}
        </div>
    </section>
{:else if $homePanelStore}
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <section
        class="chatWindow home-panel uh u-surface-flat screen-blocker"
        aria-label={$LL.home.tabs[shown ?? "space"]()}
        data-testid="homePanel"
        style="width: {$chatSidebarWidthStore}px; max-width: {$chatSidebarWidthStore}px;"
        on:pointerdown|capture={() => windowInFrontStore.set("chat")}
        in:fly={{ duration: pageSlideMs(), x: slideFrom }}
        out:fly={{ duration: pageSlideMs(), x: slideFrom }}
        on:introend={reposition}
        on:outroend={reposition}
    >
        <div class="home-panel-content">
            {#key shown}
                <svelte:component this={contents[shown ?? "space"]} />
            {/key}
        </div>
    </section>
{/if}

<style lang="scss">
    @use "../../style/bottom-sheet.scss" as *;

    .home-panel {
        display: flex;
        flex-direction: column;
        padding: 0;
        overflow: hidden;
    }
    .home-sheet {
        @include bottom-sheet;
    }
    .home-sheet.page {
        border-radius: 0;
    }
    /* Each tab lays out its own top and what scrolls under it (uh-scroll). */
    .home-panel-content {
        position: relative;
        display: flex;
        flex: 1 1 auto;
        flex-direction: column;
        min-height: 0;
    }
</style>
