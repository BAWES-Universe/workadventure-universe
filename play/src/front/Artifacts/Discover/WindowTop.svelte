<script lang="ts">
    import { getContext } from "svelte";
    import { readable, type Readable } from "svelte/store";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import OpenHereCountChip from "../../Components/EmbedScreens/OpenHereCountChip.svelte";
    import { OPEN_HERE_ROW_END, type OpenHereRowEnd } from "../../Components/EmbedScreens/openHereRowEnd";
    import { dailyPublishing } from "../DailyPublishing/mount";
    import { IconX } from "@wa-icons";

    /**
     * The one bar over Discover, Library and Yours: their tabs, or the page opened from them (top.ts). On a phone it ends
     * as every row of the window does, with the "N open" chip and the close; on a computer the window's pill has those.
     */
    const end = getContext<Readable<OpenHereRowEnd | undefined> | undefined>(OPEN_HERE_ROW_END) ?? readable(undefined);
</script>

<header use:dailyPublishing class="window-top" data-testid="openHereRow" dir={$locale.startsWith("ar") ? "rtl" : "ltr"}>
    <div class="tabs-slot" data-top="tabs" />
    <div class="page-slot" data-top="page" />
    {#if $end}
        {#if $end.count > 1}
            <OpenHereCountChip short count={$end.count} open={$end.listOpen} on:click={$end.toggleList} />
        {/if}
        {#if $end.closable}
            <button
                type="button"
                class="close"
                title={$LL.chat.fileViewer.close()}
                aria-label={$LL.chat.fileViewer.close()}
                data-testid="openHereSheetClose"
                on:click={$end.close}
            >
                <IconX font-size="22" />
            </button>
        {/if}
    {/if}
</header>

<style>
    .window-top {
        position: relative;
        z-index: 6;
        display: flex;
        flex: none;
        align-items: center;
        justify-content: flex-end;
        gap: 6px;
        box-sizing: border-box;
        height: 60px;
        padding-inline: 16px 10px;
        border-bottom: 1px solid #ffffff1a;
        container-type: inline-size;
        color: #fff;
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .tabs-slot,
    .page-slot {
        display: flex;
        flex: 1;
        align-self: stretch;
        min-width: 0;
    }
    .page-slot:empty {
        display: none;
    }
    /* A page takes the tabs' place; of two pages open one over the other, the later one has the bar */
    .window-top:global(:has(.page-slot > *)) .tabs-slot,
    .page-slot > :global(:not(:last-child)) {
        display: none;
    }
    .window-top:global(:has(.page-slot > *)) {
        padding-inline-start: 8px;
    }
    /* A page's own big title is on screen: no line under the bar */
    .window-top:global(:has(.page-slot > .quiet:last-child)) {
        border-color: transparent;
        background: #0a0814;
    }
    /* A picture on top: no bar, only the round buttons over it */
    .window-top:global(:has(.page-slot > [data-picture]:last-child)) {
        position: absolute;
        inset-inline: 0;
        top: 0;
        padding-inline: 10px;
        border: 0;
        pointer-events: none;
    }
    .window-top:global(:has(.page-slot > [data-picture]:last-child)) .close {
        background: #0f0d15b8;
    }
    .page-slot > :global(*),
    .close,
    .window-top :global([data-open-chip]) {
        pointer-events: auto;
    }
    .window-top:global(:has(.page-slot > [data-picture]:last-child)) .page-slot > :global(*) {
        pointer-events: none;
    }
    .window-top:global(:has(.page-slot > [data-picture]:last-child)) .page-slot :global(button) {
        pointer-events: auto;
    }
    .close {
        display: grid;
        flex: none;
        place-items: center;
        width: 44px;
        height: 44px;
        margin: 0;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: none;
        color: #fff;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
    }
    .close:focus-visible {
        outline: none;
        box-shadow: inset 0 0 0 2px #fff;
    }
    :global(.your-artifacts:has(> .window-top > .page-slot > [data-picture]:last-child) > .list) {
        padding-top: 0;
    }
</style>
