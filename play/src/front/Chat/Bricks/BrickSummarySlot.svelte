<script lang="ts">
    import type { SummarySlot } from "./BrickSummary";
    import { refreshMyUsage } from "./UsageStore";
    import BrickUsageCard from "./BrickUsageCard.svelte";
    import BrickSearchCard from "./BrickSearchCard.svelte";

    export let summary: SummarySlot;

    // A successful request has its own words already. Read the owner's current balance, never a value from the message.
    $: shouldRefresh = summary.refresh;
    $: refresh(shouldRefresh);
    function refresh(needed: boolean) {
        if (needed) void refreshMyUsage();
    }
</script>

{#if summary.usage}
    <BrickUsageCard />
{/if}
{#if summary.search}
    <BrickSearchCard />
{/if}
