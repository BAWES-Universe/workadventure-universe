<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { appActivity as english } from "../../../i18n/en-US/appActivity";
    import { appActivity as arabic } from "../../../i18n/ar-SA/appActivity";
    import { shareOfMonth, type AppOwner, type AppStep } from "./AppActivity";
    import { IconChevronDown, IconChevronUp, IconSearch } from "@wa-icons";

    export let owner: AppOwner;
    export let rows: AppStep[];
    const { usage, failed } = owner;
    let open = false;
    let checking = false;
    let unavailable = false;
    $: ar = $locale === "ar-SA";
    $: words = ar ? arabic : english;
    $: receipt = rows.find((row) => row.research.receipt && row.state !== "failed")?.research.receipt;
    $: credit = rows.some((row) => row.research.payer === "credit" && row.state !== "failed");
    $: source = rows.find((row) => row.state === "done")?.research.payer;
    $: share = !checking && !$failed && !unavailable ? shareOfMonth($usage, receipt, $locale) : undefined;

    function refresh() {
        if (!receipt || checking) return;
        checking = true;
        unavailable = false;
        void owner
            .refresh()
            .catch(() => (unavailable = true))
            .finally(() => (checking = false));
    }
</script>

<div class="activity" dir={ar ? "rtl" : "ltr"} data-testid="appActivity">
    <button
        class="toggle"
        data-testid="appActivityToggle"
        aria-expanded={open}
        on:click={() => {
            open = !open;
            if (open) void refresh();
        }}
    >
        <IconSearch font-size={16} />
        <span>
            <strong>{rows.map((r) => words[r.research.kind]).join(" · ")}</strong>
            {#if source}<span class="payer">{words[source]}</span>{/if}
            {#if rows.some((r) => r.research.fallback)}
                <small>{words.fallback}</small>
            {:else if !source}
                <small>{rows.some((r) => r.state === "unknown") ? words.uncertain : words.failed}</small>
            {/if}
        </span>
        {#if open}<IconChevronUp font-size={16} />{:else}<IconChevronDown font-size={16} />{/if}
    </button>
    {#if open}
        <div class="detail">
            {#each rows as row, index (index)}
                <div>
                    <b>{words[row.research.kind]}</b>
                    <span>
                        {row.state === "done"
                            ? words[row.research.payer]
                            : row.state === "failed"
                            ? words.failed
                            : words.uncertain}
                    </span>
                </div>
            {/each}
            {#if source === "own"}<p>{words.private}</p>{/if}
            {#if credit}
                <p aria-live="polite">{checking ? words.checking : share ? words.equivalent(share) : words.unknown}</p>
                {#if receipt && !checking && !share}
                    <button class="link" on:click={() => void refresh()}>{words.retry}</button>
                {/if}
                <button class="link" on:click={() => owner.open({ receiptId: receipt })}>{words.open}</button>
                <button class="link" data-testid="appActivityUseOwn" on:click={() => owner.useOwn()}
                    >{words.useOwn}</button
                >
            {/if}
        </div>
    {/if}
</div>

<style>
    .activity {
        color: #f3efff;
        min-width: 0;
        line-height: 1.5;
        overflow-wrap: anywhere;
    }
    button {
        all: unset;
        box-sizing: border-box;
        cursor: pointer;
        border-radius: 8px;
    }
    button:focus-visible {
        outline: 2px solid #c4b5fd;
    }
    .toggle {
        display: grid;
        grid-template-columns: auto 1fr auto;
        gap: 8px;
        width: 100%;
        align-items: center;
        min-height: 44px;
        padding: 6px;
    }
    .toggle:hover {
        background: #ffffff0a;
    }
    .payer {
        color: #c4b5fd;
        display: inline-block;
        margin-inline-start: 10px;
    }
    small,
    p {
        display: block;
        color: #c6c3d4;
        font-size: 13px;
        margin: 2px 0;
    }
    .detail {
        margin-inline-start: 14px;
        padding-inline-start: 14px;
        border-inline-start: 1px solid #605970;
    }
    .detail div {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 12px;
        justify-content: space-between;
        padding-block: 4px;
    }
    .link {
        font-weight: 600;
        margin-inline-end: 14px;
        color: #c4b5fd;
        min-height: 44px;
    }
</style>
