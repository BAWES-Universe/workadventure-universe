<script lang="ts">
    // "Look around the map": the simple mode you get by tapping the map button or zooming out past the normal zoom.
    // On first entry a brief hint shows how to drag. The map layer, Places and the place card open from here.
    import { onDestroy, onMount } from "svelte";
    import { LL } from "../../../i18n/i18n-svelte";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { peopleAmongPlayers, playersStore } from "../../Stores/PlayersStore";
    import { mobileLayoutStore } from "../../Stores/MobileLayoutStore";
    import { mapExplorationObjectSelectedStore } from "../../Stores/MapEditorStore";
    import { cameraTilesClearStore } from "../../Stores/CameraTilesClearStore";
    import { lookAroundDraggedStore, takeLookAroundHint } from "../../Stores/LookAroundStore";
    import { leaveExploreTheRoom } from "../../Phaser/Game/MapEditor/ExploreTheRoom";
    import { AreaPreview } from "../../Phaser/Components/MapEditor/AreaPreview";
    import LookAroundMap from "./LookAroundMap.svelte";
    import PlacesPanel from "./PlacesPanel.svelte";
    import PlaceCard from "./PlaceCard.svelte";
    import { IconHandMove, IconMouse } from "@wa-icons";

    let peopleByArea: Map<string, number> = new Map();
    let root: HTMLElement;
    // How far this layer runs under the bar, if it does (the bar is below it in the layout, but a browser that sizes
    // the two differently can slide it underneath): the card, the Places panel and the "You" tab stay above the bar
    // by that much more. Measured, not assumed, so it holds on every phone.
    let barClear = 0;
    let phoneBarHeight = 0;
    let barClearTimer: ReturnType<typeof setInterval> | undefined;

    function measureBarClear() {
        const bar = document.querySelector(".bp-menu");
        if (!root || !bar || !bar.getClientRects().length) {
            phoneBarHeight = 0;
            barClear = 0;
            return;
        }
        const top = bar.getBoundingClientRect().top;
        phoneBarHeight = $mobileLayoutStore ? Math.max(0, window.innerHeight - top) : 0;
        const overlap = root.getBoundingClientRect().bottom - top;
        barClear = Math.max(0, Math.round(overlap));
    }
    onMount(() => {
        measureBarClear();
        barClearTimer = setInterval(measureBarClear, 500);
        window.addEventListener("resize", measureBarClear);
    });
    onDestroy(() => {
        if (barClearTimer) clearInterval(barClearTimer);
        window.removeEventListener("resize", measureBarClear);
    });

    // The room of the map the player is on, not the one the page started in: walking through a portal does not reload it.
    const roomName = gameManager.currentMapRoom.roomName ?? "";
    // People only, bots left out (#1396).
    $: peopleHere = peopleAmongPlayers($playersStore.values()) + 1;
    $: roomLine =
        (roomName ? roomName + " · " : "") +
        (peopleHere === 1
            ? $LL.mapEditor.lookAround.justYou()
            : $LL.mapEditor.lookAround.peopleHere({ count: peopleHere }));
    $: selected = $mapExplorationObjectSelectedStore;
    $: peopleInside = selected instanceof AreaPreview ? peopleByArea.get(selected.getAreaData().id) ?? 0 : 0;
    // Material 3 duration-extra-long4. One drag demonstration, then an equal pause to read the text.
    const hintBeatMs = 1000;
    let hintVisible = false;
    onMount(() => {
        if (selected || $lookAroundDraggedStore || !takeLookAroundHint()) return;
        hintVisible = true;
        const timer = setTimeout(() => (hintVisible = false), 2 * hintBeatMs);
        return () => clearTimeout(timer);
    });
    $: if ($lookAroundDraggedStore || selected) hintVisible = false;

    function backToMe() {
        leaveExploreTheRoom();
    }
</script>

<div
    bind:this={root}
    class="look-around absolute inset-0 pointer-events-none"
    class:phone={$mobileLayoutStore}
    style="--bar-clear: {barClear}px; --tiles-clear: {$cameraTilesClearStore}px"
    data-testid="look-around"
>
    <LookAroundMap bind:peopleByArea />

    {#if hintVisible}
        <div class="la-hint u-surface" style="--hint-beat: {hintBeatMs}ms" data-testid="look-around-hint">
            <span class="la-hint-icon" aria-hidden="true">
                {#if $mobileLayoutStore}<IconHandMove font-size="22" />{:else}<IconMouse font-size="20" />{/if}
            </span>
            <div>
                <div class="la-hint-title">{$LL.mapEditor.lookAround.hintDrag()}</div>
                <div class="la-hint-body">
                    {$mobileLayoutStore ? $LL.mapEditor.lookAround.hintPinch() : $LL.mapEditor.lookAround.hintScroll()}
                </div>
            </div>
        </div>
    {/if}

    <PlacesPanel
        {phoneBarHeight}
        {peopleByArea}
        {roomLine}
        onClose={backToMe}
        hidden={$mobileLayoutStore && Boolean(selected)}
    />

    <PlaceCard {peopleInside} />
</div>

<style>
    /* Above the camera tiles (z 20), below the zoom column and every window. */
    .look-around {
        --places-offset: 92px;
        --places-width: 360px;
        color: #fff;
        z-index: 21;
    }
    /* The phone sheet sits over the map tools. In a call it leaves the bar clear. */
    .look-around.phone {
        z-index: 320;
    }
    /* The hint card, at the top. */
    .la-hint {
        position: absolute;
        top: calc(var(--tiles-clear, 0px) + 12px);
        left: 12px;
        right: calc(var(--places-offset) + var(--places-width) + 12px);
        width: fit-content;
        margin: auto;
        pointer-events: none;
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px 16px;
        border-radius: 24px;
    }
    .phone .la-hint {
        top: calc(max(var(--tiles-clear, 0px), env(safe-area-inset-top, 0px)) + 12px);
        left: 40px;
        right: 40px;
        width: auto;
        padding: 14px;
    }
    .la-hint-icon {
        display: grid;
        place-items: center;
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 6px 16px -6px rgba(134, 41, 252, 0.8);
    }
    .phone .la-hint-icon {
        width: 44px;
        height: 44px;
    }
    @media (prefers-reduced-motion: no-preference) {
        .la-hint-icon {
            animation: la-drag var(--hint-beat) ease-in-out;
        }
    }
    @keyframes la-drag {
        0%,
        15% {
            transform: translate(0, 0);
        }
        55%,
        70% {
            transform: translate(-10px, 6px);
        }
        100% {
            transform: translate(0, 0);
        }
    }
    .la-hint-title {
        font-size: 15px;
        font-weight: 600;
    }
    .la-hint-body {
        font-size: 12.5px;
        line-height: 1.3;
        color: rgba(244, 242, 250, 0.64);
    }
</style>
