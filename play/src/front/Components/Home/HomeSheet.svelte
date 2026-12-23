<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import { fade, fly } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { homeSheetIsDeepStore, homeSheetStore } from "../../Home/HomeSheets";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import { IconArrowLeft, IconX } from "@wa-icons";

    /** The frame of what opens over everything: a sheet from the bottom of an upright phone, a dialog anywhere else. */

    /** What it is about, read out when it opens. */
    export let label: string;
    /** Shown at its top, or the "title" slot is. Without either, the content has its own head and leaves room for the button. */
    export let title: string | undefined = undefined;
    /** A whole page on an upright phone. */
    export let page = false;
    /** How big a page is beside the map: a list of rows, of places, or as high as what is in it. */
    export let size: "md" | "lg" | "fit" = "md";
    /** Its top is the content's own, with a way out of it. */
    export let ownTop = false;
    /** Where the way back goes, for a page that is not one of the sheets (Menu.svelte). */
    export let onBack: () => void = () => homeSheetStore.back();

    $: upright = $chatSheetLayoutStore;
    $: goesBack = $homeSheetIsDeepStore || page;

    let frame: HTMLElement;
    let before: Element | null = null;

    onMount(() => {
        before = document.activeElement;
        // A field that wants the keyboard has it already.
        if (!frame.contains(document.activeElement)) frame.focus({ preventScroll: true });
    });
    onDestroy(() => {
        if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    });

    function onKeydown(event: KeyboardEvent) {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onBack();
            return;
        }
        if (event.key !== "Tab") return;
        const stops = [
            ...frame.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input, select, textarea"),
        ].filter((element) => element.offsetParent !== null);
        const first = stops[0];
        const last = stops.at(-1);
        if (!first || !last) return;
        const at = document.activeElement;
        if (event.shiftKey ? at === first || at === frame : at === last) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
        }
    }
</script>

<!-- svelte-ignore a11y-no-noninteractive-element-interactions a11y-no-noninteractive-tabindex -->
<div
    class="uh uh-sheet {upright ? 'up' : 'mid'} {size}"
    class:page
    role="dialog"
    aria-modal="true"
    aria-label={label}
    tabindex="-1"
    data-testid="homeSheet"
    bind:this={frame}
    on:keydown={onKeydown}
    in:fly={{ y: upright ? 240 : 0, duration: 220 }}
    out:fade={{ duration: 120 }}
>
    {#if upright && !page}<div class="uh-grab" />{/if}
    {#if !ownTop}
        <div class="uh-hd" class:bare={title === undefined && !$$slots.title}>
            {#if goesBack}
                <button
                    type="button"
                    class="uh-ib g"
                    aria-label={$LL.home.back()}
                    data-testid="homeSheetBack"
                    on:click={onBack}
                >
                    <IconArrowLeft font-size="20" class="rtl:-scale-x-100" />
                </button>
            {/if}
            {#if $$slots.title}
                <slot name="title" />
            {:else}
                <h2 class="uh-h uh-grow">{title ?? ""}</h2>
            {/if}
            <slot name="head" />
            {#if !goesBack}
                <button
                    type="button"
                    class="uh-ib g"
                    aria-label={$LL.home.close()}
                    data-testid="homeSheetClose"
                    on:click={() => homeSheetStore.set(undefined)}
                >
                    <IconX font-size="20" />
                </button>
            {/if}
        </div>
    {/if}
    <slot />
</div>

<style>
    .uh-sheet:focus {
        outline: none;
    }
    /* A longer title takes a second line, so a narrow phone still says what it is about. */
    .uh-hd > h2 {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        white-space: normal;
        overflow-wrap: anywhere;
    }
    /* The content starts beside the button, not under it. */
    .bare {
        position: absolute;
        top: 6px;
        inset-inline: 0;
        z-index: 2;
        pointer-events: none;
    }
    .bare :global(button) {
        pointer-events: auto;
    }
</style>
