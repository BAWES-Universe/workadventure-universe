<script lang="ts">
    import { onMount } from "svelte";
    import { fly } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import { chatFloatInsetStore, chatSidebarWidthStore } from "../../Chat/ChatSidebarWidthStore";
    import { cameraTilesClearStore } from "../../Stores/CameraTilesClearStore";
    import { chatVisibilityStore } from "../../Stores/ChatStore";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { mapEditorToolbarInUseStore, mapExplorationModeStore } from "../../Stores/MapEditorStore";
    import { mobileLayoutStore } from "../../Stores/MobileLayoutStore";
    import { mapEditorSideBarWidthStore } from "../MapEditor/MapEditorSideBarWidthStore";
    import { IconX } from "@wa-icons";

    // Much of the app can lie over the card on a higher layer (a window, the chat sheet, a ring, a broadcast), so the
    // page is asked what is in front at the middle of the card and near its corners.
    const PLACES_TO_LOOK = [
        [0.5, 0.5],
        [0.1, 0.25],
        [0.9, 0.25],
        [0.1, 0.75],
        [0.9, 0.75],
    ];
    const LOOK_EVERY_MS = 400;

    let card: HTMLDivElement | undefined;

    $: shown = $warningMessageStore[$warningMessageStore.length - 1];
    $: waiting = $warningMessageStore.length - 1;
    // On a desktop the chat floats over the start side of the game: how far in it reaches.
    $: chatEdge =
        $chatVisibilityStore && !$chatSheetLayoutStore && $chatFloatInsetStore > 0
            ? $chatSidebarWidthStore + $chatFloatInsetStore
            : 0;

    function isCovered(): boolean {
        if (!card) return false;
        const { left, top, width, height } = card.getBoundingClientRect();
        return PLACES_TO_LOOK.some(
            ([x, y]) => !card?.contains(document.elementFromPoint(left + width * x, top + height * y))
        );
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
        class:warning-toast-by-chat={chatEdge > 0}
        style="--tiles-clear: {$cameraTilesClearStore}px; --chat-edge: {chatEdge}px; --editor-panel-width: {Math.max(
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
