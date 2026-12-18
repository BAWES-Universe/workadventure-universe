<script lang="ts">
    import { onMount } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { brickUsageWords, usageRowWords } from "../../../i18n/brickUsage";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { openUsagePage } from "./OpenUsage";
    import { askCategory, cardRows } from "./UsageRows";
    import { askMyUsageForMore, loadMyUsage, myUsageFailed, myUsageSettled, myUsageStore } from "./UsageStore";

    $: copy = brickUsageWords($locale);
    $: text = usageRowWords($locale, $LL.chat.brick.usage);
    $: usage = $myUsageStore;
    $: rows = usage ? cardRows(usage, text, $locale) : [];
    $: category = !$myUsageFailed && askCategory(usage);
    let busy = false;

    onMount(() => {
        void loadMyUsage();
    });

    async function ask() {
        if (!category || busy) return;
        busy = true;
        const sent = await askMyUsageForMore(category);
        // eslint-disable-next-line require-atomic-updates
        busy = false;
        if (!sent) warningMessageStore.addWarningMessage(text.askFailed());
    }
</script>

<section class="usage-card" data-testid="brickUsageCard" dir={$locale === "ar-SA" ? "rtl" : "ltr"}>
    <h4>{copy.heading}</h4>
    {#if !usage}
        <p>{$myUsageSettled ? text.unavailable() : text.loading()}</p>
    {:else}
        {#each rows as row (row.label)}
            <div class="balance">
                <div class="top"><strong>{row.label}</strong><span>{row.title}</span></div>
                {#if row.left !== null}
                    <div class="track" aria-hidden="true"><span style:width="{Math.round(row.left * 100)}%" /></div>
                {/if}
                {#if row.count}<p>{row.count}</p>{/if}
                {#if row.hint}<p>{row.hint}</p>{/if}
            </div>
        {/each}
        {#if $myUsageFailed}<p>{text.loadFailed()}</p>{/if}
        {#if !usage.chat.unavailable}<p class="note">{copy.key}</p>{/if}
        {#if usage.computer?.asked || usage.apps?.asked}<p>{text.asked()}</p>{/if}
    {/if}
    <div class="actions">
        <button type="button" class="primary" on:click={() => openUsagePage()}>{copy.open}</button>
        {#if category}
            <button type="button" disabled={busy} on:click={ask}>{text.askForMore()}</button>
        {/if}
    </div>
</section>

<style>
    .usage-card {
        display: grid;
        gap: 14px;
        margin: 4px 16px 10px;
        margin-inline-start: 52px;
        padding: 14px;
        border-radius: 16px;
        border: 1px solid #3f3c50;
        background: #201e2b;
        color: #f9f8ff;
        font-size: 13px;
        line-height: 1.4;
        overflow-wrap: anywhere;
    }
    .usage-card[dir="rtl"] {
        margin: 4px 52px 10px 16px;
    }
    h4,
    p {
        margin: 0;
        color: #c3bfd5;
        font-size: 12px;
        line-height: 1.45;
    }
    h4 {
        font-family: inherit;
        font-size: 11px;
        font-weight: 650;
        letter-spacing: 0.06em;
        text-transform: uppercase;
    }
    .usage-card[dir="rtl"] h4 {
        letter-spacing: normal;
    }
    .balance {
        display: grid;
        gap: 4px;
    }
    .top {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        align-items: baseline;
        gap: 2px 8px;
    }
    .top strong {
        font-size: 14px;
        font-weight: 650;
    }
    .top span {
        color: #e0dcf4;
    }
    .track {
        background: #454153;
        height: 6px;
        border-radius: 999px;
        margin: 2px 0;
    }
    .track span {
        display: block;
        height: 100%;
        background: #a994ff;
        border-radius: inherit;
    }
    .note {
        color: #dfdbec;
    }
    .actions {
        display: flex;
        gap: 8px;
    }
    button {
        min-width: 0;
        min-height: 40px;
        flex: 1;
        background: #383447;
        border: 0;
        border-radius: 10px;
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
        cursor: wait;
    }
</style>
