<script lang="ts">
    import { analyticsClient } from "../../Administration/AnalyticsClient";
    import { mapExplorationModeStore } from "../../Stores/MapEditorStore";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { enterExploreTheRoom, leaveExploreTheRoom } from "../../Phaser/Game/MapEditor/ExploreTheRoom";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { roomListActivated } from "../../Stores/MenuStore";
    import { roomListVisibilityStore } from "../../Stores/ModalStore";
    import { universeNameStore } from "../../Stores/ExploreStore";
    import { mobileLayoutStore } from "../../Stores/MobileLayoutStore";
    import { displayName } from "../Exploration/exploreText";
    import { toggleExploreList } from "../Exploration/toggleExploreList";
    import { discoverInFrontStore, toggleDiscover } from "../../Artifacts/Discover/button";
    import { discoverWords } from "../../../i18n/discover";
    import { IconCompass, IconMinus, IconPlanet, IconPlus, IconZoomOutArea } from "@wa-icons";

    function zoomIn() {
        analyticsClient.clickToZoomIn();

        const cameraManager = gameManager.getCurrentGameScene().getCameraManager();
        cameraManager.zoomByFactor(1.2, true);
    }

    function zoomOut() {
        analyticsClient.clickToZoomOut();

        const cameraManager = gameManager.getCurrentGameScene().getCameraManager();
        cameraManager.zoomByFactor(0.8, true);
    }

    // The map button opens "Look around the map" and, while it is open, brings you back: one button, grey while open.
    function toggleLookAround() {
        if ($mapExplorationModeStore) {
            analyticsClient.clickCenterToUser();
            leaveExploreTheRoom();
            return;
        }
        analyticsClient.clickTopOpenMapExplorer();
        enterExploreTheRoom();
    }

    // On a touch screen there is no hover: holding a finger on the map button shows its tip, as a long press does
    // elsewhere on a phone. The tip goes when the finger lifts or moves away, and the press itself does not open.
    let tipHeld = false;
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    let tipShown = false;
    function holdStart() {
        holdTimer = setTimeout(() => {
            tipHeld = true;
            tipShown = true;
        }, 450);
    }
    function holdEnd() {
        if (holdTimer) clearTimeout(holdTimer);
        holdTimer = undefined;
        tipShown = false;
    }
    function tapMap() {
        if (tipHeld) {
            tipHeld = false;
            return;
        }
        toggleLookAround();
    }
</script>

<!-- The zoom column, in the bar's ink: + and − (desktops and tablets; phones pinch), then the map overview. It is always
     quieter than Express below it, so Express stays the main button. On a phone it holds Discover and Rooms on top,
     which have no room in the phone's bar, each button with its word under the icon; it goes while the room list is open,
     which covers that side. Tooltips show on hover and keyboard focus, to the left. -->
{#if !($mobileLayoutStore && $roomListVisibilityStore)}
    <div class="explorer-pill pointer-events-auto" class:worded={$mobileLayoutStore} data-testid="actions-explorer">
        {#if $mobileLayoutStore}
            <button
                type="button"
                class="explorer-btn group"
                class:open={$discoverInFrontStore}
                aria-pressed={$discoverInFrontStore}
                data-testid="discover-tile"
                on:click={toggleDiscover}
            >
                <IconCompass font-size="20" />
                <span class="explorer-word">{discoverWords($locale).title}</span>
            </button>
            <span class="explorer-divider" aria-hidden="true" />
        {/if}
        {#if $mobileLayoutStore && $roomListActivated}
            <button
                type="button"
                class="explorer-btn group"
                class:open={$roomListVisibilityStore}
                aria-label={$universeNameStore
                    ? $LL.actionbar.explore.button({ universe: displayName($universeNameStore) })
                    : $LL.actionbar.explore.buttonWithoutName()}
                aria-pressed={$roomListVisibilityStore}
                data-testid="explore-tile"
                on:click={toggleExploreList}
            >
                <IconPlanet font-size="20" />
                <span class="explorer-word" aria-hidden="true">{$LL.actionbar.explore.buttonWithoutName()}</span>
            </button>
            <span class="explorer-divider" aria-hidden="true" />
        {/if}
        {#if !$mobileLayoutStore}
            <button
                type="button"
                class="explorer-btn group"
                aria-label={$LL.mapEditor.explorer.zoomIn()}
                on:click={zoomIn}
            >
                <IconPlus font-size="20" />
                <span class="explorer-tip" aria-hidden="true">{$LL.mapEditor.explorer.zoomIn()}</span>
            </button>
            <button
                type="button"
                class="explorer-btn group"
                aria-label={$LL.mapEditor.explorer.zoomOut()}
                on:click={zoomOut}
            >
                <IconMinus font-size="20" />
                <span class="explorer-tip" aria-hidden="true">{$LL.mapEditor.explorer.zoomOut()}</span>
            </button>
            <span class="explorer-divider" aria-hidden="true" />
        {/if}
        <span class="explorer-map">
            <button
                type="button"
                class="explorer-btn group"
                class:open={$mapExplorationModeStore}
                aria-label={$mapExplorationModeStore
                    ? $LL.mapEditor.explorer.showMyLocation()
                    : $LL.mapEditor.lookAround.title()}
                aria-pressed={$mapExplorationModeStore}
                data-testid="map-overview-button"
                on:click={tapMap}
                on:touchstart={holdStart}
                on:touchend={holdEnd}
                on:touchmove={holdEnd}
                on:touchcancel={holdEnd}
                on:contextmenu|preventDefault
            >
                <IconZoomOutArea font-size="20" />
                {#if $mobileLayoutStore}
                    <span class="explorer-word" aria-hidden="true">{$LL.mapEditor.explorer.map()}</span>
                {/if}
                <span class="explorer-tip" class:shown={tipShown} aria-hidden="true"
                    >{$mapExplorationModeStore
                        ? $LL.mapEditor.explorer.showMyLocation()
                        : $LL.mapEditor.lookAround.title()}</span
                >
            </button>
        </span>
    </div>
{/if}

<style>
    /* The bar's ink pill (u-surface-flat), round, with its violet edge. It is sized from Express below it, on every
       screen: the buttons are 5/8 of Express and the pill 3/4, so Express always stays the bigger, main button.
       Express is 64px, 56px between 640px and 1280px wide on a computer, and 64px on any touch screen. */
    .explorer-pill {
        --explorer-btn: 40px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 2px;
        padding: 4px;
        /* Held 8px further up off Express than the column's gap. */
        margin-bottom: 8px;
        border-radius: 9999px;
        background: linear-gradient(180deg, rgb(31 28 47 / 0.92), rgb(20 18 30 / 0.94));
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.18);
        backdrop-filter: blur(18px) saturate(140%);
        -webkit-backdrop-filter: blur(18px) saturate(140%);
    }
    @media (min-width: 640px) and (max-width: 1279.98px) {
        .explorer-pill {
            --explorer-btn: 35px;
        }
    }
    @media (pointer: coarse) {
        .explorer-pill {
            --explorer-btn: 40px;
        }
    }
    .explorer-btn {
        position: relative;
        display: grid;
        place-items: center;
        width: var(--explorer-btn);
        height: var(--explorer-btn);
        padding: 0;
        border: 0;
        border-radius: 9999px;
        background: transparent;
        color: #fff;
        cursor: pointer;
        transition: background-color 150ms ease;
        -webkit-tap-highlight-color: transparent;
    }
    .explorer-btn :global(svg) {
        width: 18px;
        height: 18px;
    }
    @media (hover: hover) {
        .explorer-btn:hover {
            background-color: rgba(255, 255, 255, 0.08);
        }
    }
    .explorer-btn:active {
        background-color: rgba(255, 255, 255, 0.12);
    }
    .explorer-btn.open {
        background-color: rgba(255, 255, 255, 0.14);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
    }
    .explorer-btn:focus-visible {
        outline: none;
        box-shadow: inset 0 0 0 2px #fff;
    }
    /* A phone's column: each button says what it is, and is a finger's size (44px at the least). */
    .worded {
        border-radius: 26px;
    }
    .worded .explorer-btn {
        align-content: center;
        gap: 4px;
        width: auto;
        min-width: 52px;
        height: 48px;
        padding: 0 4px;
        border-radius: 20px;
    }
    .worded .explorer-btn :global(svg) {
        width: 20px;
        height: 20px;
    }
    .explorer-word {
        font-size: 10.5px;
        font-weight: 600;
        line-height: 1.1;
        white-space: nowrap;
    }
    /* A phone on its side has little height: the column keeps its words and gives up the air around them. */
    @media (max-height: 480px) {
        .worded {
            gap: 0;
        }
        .worded .explorer-btn {
            height: 44px;
        }
        .worded .explorer-divider {
            margin: 0;
        }
    }
    .explorer-map {
        position: relative;
        display: block;
    }
    .explorer-divider {
        width: 22px;
        height: 1px;
        margin: 2px 0;
        background: rgba(255, 255, 255, 0.1);
    }
    /* The ink tooltip, to the left of the button. */
    .explorer-tip {
        position: absolute;
        top: 50%;
        right: calc(var(--explorer-btn) + 12px);
        transform: translateY(-50%);
        padding: 6px 10px;
        border-radius: 10px;
        background: linear-gradient(180deg, rgb(31 28 47 / 0.96), rgb(20 18 30 / 0.97));
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.18);
        color: #fff;
        font-size: 0.875rem;
        font-weight: 600;
        white-space: nowrap;
        pointer-events: none;
        user-select: none;
        opacity: 0;
        transition: opacity 150ms ease;
    }
    @media (hover: hover) {
        .explorer-btn:hover .explorer-tip {
            opacity: 1;
        }
    }
    .explorer-btn:focus-visible .explorer-tip,
    .explorer-tip.shown {
        opacity: 1;
    }
</style>
