<script lang="ts">
    import type { ComponentType } from "svelte";
    import { IconChevronRight } from "@wa-icons";

    /** A line of You: what it opens, and at its end how it stands now. */
    export let icon: ComponentType;
    export let title: string;
    export let hint = "";
    /** The hint stands under the title: for one too long to share the line with it. */
    export let under = false;
    export let testId: string;
</script>

<button type="button" class="uh-row k" data-testid={testId} on:click>
    <span class="icon" aria-hidden="true"><svelte:component this={icon} font-size="22" /></span>
    <span class="uh-grow">
        <span class="uh-t1">{title}</span>
        {#if hint && under}<span class="uh-t2">{hint}</span>{/if}
    </span>
    {#if hint && !under}<span class="uh-mut hint">{hint}</span>{/if}
    <IconChevronRight font-size="18" class="rtl:-scale-x-100" aria-hidden="true" />
</button>

<style>
    .icon {
        display: flex;
        flex: none;
    }
    .uh-t1 {
        font-weight: 500;
        letter-spacing: -0.01em;
    }
    .hint {
        flex: none;
        max-width: 45%;
        margin-inline-end: -6px;
        overflow: hidden;
        text-overflow: ellipsis;
        font-size: 13px;
        white-space: nowrap;
    }
</style>
