<script lang="ts">
    import { onDestroy, onMount } from "svelte";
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
    import WarningCard from "./WarningCard.svelte";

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
    /** How tall the card is, for what starts under it (the room editor's panel on a phone). */
    const HEIGHT_PROPERTY = "--warning-card-height";

    let front: HTMLDivElement | undefined;
    let height = 0;
    let card: HTMLDivElement | undefined;
    /** All of them are on show, each with its own X, until one is left. */
    let open = false;

    // The newest is in front; "all" reads from it down
    $: all = [...$warningMessageStore].reverse();
    $: if (all.length < 2) open = false;
    // The list is a passing look: going into the room editor or "Look around" puts it away, as a tap outside does
    $: closeList($mapEditorToolbarInUseStore, $mapExplorationModeStore);
    $: shown = open ? all : all.slice(0, 1);
    $: stacked = !open && all.length > 1;
    // The list lies over what is under it; only the single card moves anything out of its way
    $: if (!open && height > 0) document.body.style.setProperty(HEIGHT_PROPERTY, `${height}px`);
    // Reading the list: nothing in it clears meanwhile
    $: holdUnlessSeen(open);
    // On a desktop the chat floats over the start side of the game: how far in it reaches.
    $: chatEdge =
        $chatVisibilityStore && !$chatSheetLayoutStore && $chatFloatInsetStore > 0
            ? $chatSidebarWidthStore + $chatFloatInsetStore
            : 0;

    function closeList(..._changes: unknown[]) {
        open = false;
    }

    /** The countdown waits while the list is open, the game is in a tab nobody sees, or something lies over the card. */
    function holdUnlessSeen(reading = open) {
        warningMessageStore.hold(reading || document.visibilityState === "hidden" || isCovered());
    }

    function tapOutside(event: Event) {
        if (open && event.target instanceof Node && !card?.contains(event.target)) open = false;
    }

    function isCovered(): boolean {
        if (!front) return false;
        const { left, top, width, height } = front.getBoundingClientRect();
        return PLACES_TO_LOOK.some(
            ([x, y]) => !front?.contains(document.elementFromPoint(left + width * x, top + height * y))
        );
    }

    function showAll(event: Event) {
        // A tap on the card's own buttons does what they say and nothing more
        if (event.target instanceof Element && event.target.closest("button:not(.warning-stack-more)")) return;
        if (all.length > 1) open = true;
    }

    onMount(() => {
        holdUnlessSeen();
        const timer = setInterval(() => holdUnlessSeen(), LOOK_EVERY_MS);
        return () => {
            clearInterval(timer);
            warningMessageStore.hold(false);
        };
    });

    onDestroy(() => document.body.style.removeProperty(HEIGHT_PROPERTY));
</script>

<svelte:window on:pointerdown|capture={tapOutside} />
<!-- A background tab's timers run late: the countdown is held as the tab goes, not at the next look -->
<svelte:document on:visibilitychange={() => holdUnlessSeen()} />

{#if all.length > 0}
    <div
        bind:this={card}
        bind:offsetHeight={height}
        class="warning-toast"
        class:warning-toast-open={open}
        class:warning-toast-stacked={stacked}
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
        {#each shown as warning, index (warning.id)}
            {#if index === 0}
                <!-- The keyboard's way to the others is the button peeking out under the card -->
                <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
                <div class="warning-front" class:warning-front-tappable={stacked} bind:this={front} on:click={showAll}>
                    <WarningCard {warning} alert />
                </div>
            {:else}
                <WarningCard {warning} />
            {/if}
        {/each}
        {#if stacked}
            <button
                type="button"
                class="warning-stack-more"
                aria-label={$LL.warning.card.showAll({ count: all.length })}
                data-testid="warning-toast-more"
                on:click={showAll}
            />
        {:else if open}
            <button
                type="button"
                class="warning-stack-clear"
                data-testid="warning-toast-clear"
                on:click={() => warningMessageStore.clearAll()}>{$LL.warning.card.clearAll()}</button
            >
        {/if}
    </div>
{/if}
