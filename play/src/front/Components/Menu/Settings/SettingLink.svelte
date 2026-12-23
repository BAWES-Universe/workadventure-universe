<script lang="ts">
    import type { ComponentType } from "svelte";
    import { IconChevronRight } from "@wa-icons";

    /** A row that opens a page inside the settings window (Map credits, Report a problem), with how it stands now. */
    export let label: string;
    export let onClick: () => void;
    export let testId: string | undefined = undefined;
    export let icon: ComponentType | undefined = undefined;
    export let value: string | undefined = undefined;
</script>

<button type="button" class="u-set-row u-set-link" data-testid={testId} on:click={onClick}>
    {#if icon}<svelte:component this={icon} font-size="22" aria-hidden="true" />{/if}
    <span class="u-set-text"><span class="u-set-label">{label}</span></span>
    {#if value !== undefined}<span class="u-set-value">{value}</span>{/if}
    <IconChevronRight class="u-set-chevron rtl:-scale-x-100" font-size="16" />
</button>
