<script lang="ts">
    import type { SummarySlot } from "./BrickSummary";
    import { refreshMyUsage } from "./UsageStore";
    import BrickJobsCard from "./BrickJobsCard.svelte";
    import BrickUsageCard from "./BrickUsageCard.svelte";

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
{#if summary.jobs}
    <BrickJobsCard brick={summary.brick} stamp={summary.jobs} live={summary.live} />
{/if}
