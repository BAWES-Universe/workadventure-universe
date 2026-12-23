<script lang="ts">
    import { onMount } from "svelte";
    import { fly } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { cameraTilesClearStore } from "../../Stores/CameraTilesClearStore";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { mapEditorToolbarInUseStore, mapExplorationModeStore } from "../../Stores/MapEditorStore";
    import { mobileLayoutStore } from "../../Stores/MobileLayoutStore";
    import { mapEditorSideBarWidthStore } from "../MapEditor/MapEditorSideBarWidthStore";
    import { IconX } from "@wa-icons";

    // What can lie over the card on a higher layer: rings and their lines, received broadcasts, the Live pill where it
    // floats over the map and, on a phone, the Places list of "Look around the map" (on a computer the card is over it).
    const OVER_THE_CARD = [
        '[data-testid="ringOverlay"] > *',
        '[data-testid="broadcast-inbox"] > *',
        '.fixed[data-testid="broadcast-live-pill"]',
    ].join();
    const OVER_THE_CARD_ON_A_PHONE = `${OVER_THE_CARD},[data-testid="look-around-places"]`;
    const LOOK_EVERY_MS = 400;

    let card: HTMLDivElement | undefined;

    $: shown = $warningMessageStore[$warningMessageStore.length - 1];
    $: waiting = $warningMessageStore.length - 1;

    function isCovered(): boolean {
        if (!card) return false;
        const mine = card.getBoundingClientRect();
        const over = $mobileLayoutStore ? OVER_THE_CARD_ON_A_PHONE : OVER_THE_CARD;
        return [...document.querySelectorAll(over)].some((element) => {
            const other = element.getBoundingClientRect();
            return (
                other.left < mine.right && other.right > mine.left && other.top < mine.bottom && other.bottom > mine.top
            );
        });
    }

    onMount(() => {
        const look = () => warningMessageStore.hold(isCovered());
        const timer = setInterval(look, LOOK_EVERY_MS);
        return () => {
            clearInterval(timer);
            warningMessageStore.hold(false);
        };
    });
</script>

{#if shown}
    <div
        bind:this={card}
        class="warning-toast"
        class:warning-toast-phone={$mobileLayoutStore}
        class:warning-toast-editing={$mapEditorToolbarInUseStore}
        class:warning-toast-looking={$mapExplorationModeStore}
        style="--tiles-clear: {$cameraTilesClearStore}px; --editor-panel-width: {Math.max(
            300,
            $mapEditorSideBarWidthStore
        )}px"
        transition:fly={{ y: -80, duration: 300 }}
        data-testid="warning-toast"
    >
        <span class="warning-toast-icon" aria-hidden="true">⚠️</span>
        <div class="warning-toast-message" role="alert" data-testid="warning-toast-message">{shown.message}</div>
        {#if waiting > 0}
            <span class="warning-toast-count" dir="ltr" data-testid="warning-toast-count">+{waiting}</span>
        {/if}
        <button
            type="button"
            class="warning-toast-close"
            aria-label={$LL.actionbar.close()}
            data-testid="warning-toast-close"
            on:click={() => shown && warningMessageStore.close(shown.id)}
        >
            <IconX font-size="18" aria-hidden="true" />
        </button>
    </div>
{/if}
