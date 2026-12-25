<script lang="ts">
    import type { ComponentType } from "svelte";
    import { countLocaleStore } from "../../Home/Digits";
    import { IconChevronRight } from "@wa-icons";

    /** One thing to do, on a line of a sheet: what it is, and what comes of it. */
    export let icon: ComponentType;
    export let title: string;
    export let hint: string | undefined = undefined;
    /** Its icon's own colour. */
    export let color: string | undefined = undefined;
    export let danger = false;
    /** How many there are behind it. */
    export let count: number | undefined = undefined;
    export let testId: string | undefined = undefined;
</script>

<button type="button" class="uh-row k" class:uh-red={danger} data-testid={testId} on:click>
    <span class="sheet-action-icon" style={color ? `color: ${color}` : ""} aria-hidden="true">
        <svelte:component this={icon} font-size="24" />
    </span>
    <span class="uh-grow">
        <span class="uh-t1">{title}</span>
        {#if hint}<span class="uh-t2">{hint}</span>{/if}
    </span>
    {#if count !== undefined}<span class="uh-count q">{count.toLocaleString($countLocaleStore)}</span>{/if}
    <IconChevronRight font-size="18" class="rtl:-scale-x-100" aria-hidden="true" />
</button>

<style>
    .sheet-action-icon {
        display: flex;
        flex: none;
    }
    .uh-t2 {
        white-space: normal;
    }
</style>
