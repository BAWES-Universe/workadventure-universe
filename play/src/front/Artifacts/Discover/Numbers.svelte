<script lang="ts">
    // The public numbers: an icon and a number each, no words. The words are for screen readers and on hover.
    // Orbit sends a number only from five, so what is missing is never a zero.
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import { counted } from "./count";
    import { IconEye, IconStarFilled } from "@wa-icons";

    export let stars: number | undefined = undefined;
    export let opened: number | undefined = undefined;
    export let made: number | undefined = undefined;
    export let fresh = false;
    $: words = discoverWords($locale);
    $: numbers = [
        { id: "stars", value: stars, forms: words.starsCount },
        { id: "opened", value: opened, forms: words.openedCount },
        { id: "made", value: made, forms: words.madeCount },
    ];
    $: any = numbers.some((number) => number.value !== undefined);
</script>

{#if any}
    <span class="numbers" data-testid="discoverNumbers">
        {#each numbers as number (number.id)}
            {#if number.value !== undefined}
                <span
                    class="number {number.id}"
                    role="img"
                    aria-label={counted(number.forms, number.value, $locale)}
                    title={counted(number.forms, number.value, $locale)}
                >
                    {#if number.id === "stars"}<IconStarFilled font-size="14" />
                    {:else if number.id === "opened"}<IconEye font-size="15" />
                    {:else}<i class="brick"><b /><b /></i>{/if}
                    {number.value.toLocaleString($locale)}
                </span>
            {/if}
        {/each}
    </span>
{:else if fresh}
    <span class="numbers"><span class="new" data-testid="discoverNew">{words.isNew}</span></span>
{/if}

<style>
    .numbers {
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 20px;
        font-size: 12.5px;
        line-height: 20px;
        color: #e4dff0;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
    }
    .number {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-weight: 650;
    }
    .number :global(svg) {
        color: #b9b2cc;
    }
    .stars :global(svg) {
        color: #f5c542;
    }
    .brick {
        position: relative;
        width: 14px;
        height: 9px;
        margin-top: 3px;
        border-radius: 2px;
        background: #b9b2cc;
    }
    .brick b {
        position: absolute;
        top: -3px;
        left: 2px;
        width: 4px;
        height: 3px;
        border-radius: 1px 1px 0 0;
        background: #b9b2cc;
    }
    .brick b + b {
        left: 8px;
    }
    .new {
        font-size: 11px;
        font-weight: 700;
        line-height: 18px;
        color: #c9f5dc;
        background: #1fc77a2b;
        border-radius: 6px;
        padding: 0 7px;
    }
</style>
