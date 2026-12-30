<script lang="ts">
    import { onMount } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { searchAppsWords } from "../../../i18n/searchApps";
    import { usageRowWords } from "../../../i18n/brickUsage";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { openAppsPage } from "./Apps/OpenApps";
    import { askMyUsageForMore, loadMyUsage, myUsageFailed, myUsageStore } from "./UsageStore";

    $: words = searchAppsWords($locale);
    $: text = usageRowWords($locale, $LL.chat.brick.usage);
    $: usage = $myUsageStore;
    // Their own Apps credit, read now: never a figure from the message. Asking is offered while it can be asked, and said once it was
    $: canAsk = !$myUsageFailed && !!usage?.apps?.canAskForMore && !usage.apps.asked && !usage.apps.unavailable;
    $: asked = !!usage?.apps?.asked;
    let busy = false;

    onMount(() => {
        void loadMyUsage();
    });

    async function ask() {
        if (!canAsk || busy) return;
        busy = true;
        const sent = await askMyUsageForMore("apps");
        // eslint-disable-next-line require-atomic-updates
        busy = false;
        if (!sent) warningMessageStore.addWarningMessage(text.askFailed());
    }
</script>

<section class="search-card" data-testid="brickSearchCard" dir={$locale === "ar-SA" ? "rtl" : "ltr"}>
    <p>{words.question}</p>
    <div class="actions">
        <button
            type="button"
            class="primary"
            data-testid="brickSearchOwn"
            on:click={() => openAppsPage({ group: "search" })}>{words.useOwn}</button
        >
        {#if asked}
            <button type="button" disabled data-testid="brickSearchAsked">{words.asked}</button>
        {:else if canAsk}
            <button type="button" disabled={busy} data-testid="brickSearchAsk" on:click={ask}>{words.askForMore}</button
            >
        {/if}
    </div>
</section>

<style>
    .search-card {
        display: grid;
        gap: 10px;
        margin: 4px 16px 10px;
        margin-inline-start: 52px;
        padding: 12px;
        border-radius: 14px;
        border: 1px solid #3f3c50;
        background: #201e2b;
        color: #f9f8ff;
        font-size: 13px;
        line-height: 1.4;
    }
    .search-card[dir="rtl"] {
        margin: 4px 52px 10px 16px;
    }
    p {
        margin: 0;
        color: #c3bfd5;
        font-size: 13px;
    }
    .actions {
        display: grid;
        gap: 8px;
    }
    button {
        min-width: 0;
        min-height: 44px;
        background: #383447;
        border: 0;
        border-radius: 12px;
        color: #fff;
        font: inherit;
        font-weight: 600;
        padding: 8px;
        cursor: pointer;
    }
    button.primary {
        background: #6d4bce;
    }
    button:hover {
        filter: brightness(1.1);
    }
    button:focus-visible {
        outline: 2px solid #c7baff;
        outline-offset: 2px;
    }
    button:disabled {
        opacity: 0.6;
        cursor: default;
    }
</style>
