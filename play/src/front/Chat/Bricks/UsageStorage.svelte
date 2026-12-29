<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import PageNote from "../../external-modules/bots/components/page/PageNote.svelte";
    import { storageSize, type MyUsage } from "./Usage";

    export let usage: MyUsage;
    export let stale: boolean;

    $: text = $LL.chat.brick.usage;
    let showFiles = usage.storageBytes === null && usage.computerStorage === undefined;
    $: rows = showFiles ? usage.fileInventory : usage.computerStorage;
    $: incomplete = showFiles && usage.fileInventory?.some((row) => row.unknown);
    $: total = showFiles ? usage.fileInventory?.reduce((sum, row) => sum + row.bytes, 0) : usage.storageBytes;

    async function open(id: string | null) {
        if (!id || stale) return;
        const { openBrickPage } = await import("./Templates/OpenBrick");
        if (!stale && rows?.some((row) => row.id === id)) openBrickPage(id);
    }
</script>

<div class="storage">
    <div class="views">
        <button type="button" aria-pressed={!showFiles} on:click={() => (showFiles = false)}>
            {text.storageKept()}
        </button>
        <button type="button" aria-pressed={showFiles} data-testid="usageFiles" on:click={() => (showFiles = true)}>
            {text.storageFiles()}
        </button>
    </div>
    {#if total != null && (!showFiles || rows?.length)}
        <div class="summary">
            <bdi dir="ltr">{storageSize(total)}</bdi>
            {#if showFiles}
                <span>{text.storageKnown()}</span>
            {:else}
                <span>{usage.storagePaidByUniverse ? text.storagePaidByUniverse() : text.noLimit()}</span>
            {/if}
        </div>
        <PageNote>{showFiles ? text.storageFilesNote() : text.storageNote()}</PageNote>
        {#if incomplete}
            <PageNote>{text.storageSomeUnknown()}</PageNote>
        {/if}
    {/if}
    {#if rows === null}
        <PageNote>{total == null ? text.unavailable() : text.storageBreakdownMissing()}</PageNote>
    {:else if !rows?.length}
        <PageNote>{showFiles ? text.storageEmpty() : text.storageNoComputer()}</PageNote>
    {:else}
        {#each rows as row (row)}
            <div class="brick">
                <div class="heading">
                    <bdi>{row.name ?? text.storageUnassigned()}</bdi>
                    <bdi dir="ltr">{storageSize(row.bytes)}</bdi>
                </div>
                {#if total}
                    <div class="share" aria-hidden="true">
                        <span style:width={`${(row.bytes / total) * 100}%`} />
                    </div>
                {/if}
                {#if "machineBytes" in row}
                    {#if row.machineBytes !== null && row.copyBytes !== null}
                        <div class="parts">
                            <span>{text.storageDisk()} <bdi dir="ltr">{storageSize(row.machineBytes)}</bdi></span>
                            <span>{text.storageCopy()} <bdi dir="ltr">{storageSize(row.copyBytes)}</bdi></span>
                        </div>
                    {:else}
                        <span>{text.storageBreakdownMissing()}</span>
                    {/if}
                    {#if row.state}
                        <span>
                            {row.state === "resting"
                                ? text.storageResting()
                                : row.state === "cold"
                                ? text.storageCold()
                                : text.storageWorking()}
                        </span>
                    {/if}
                    <span>
                        {row.payer === "universe"
                            ? text.paidByUniverse()
                            : row.payer === "person"
                            ? text.storageAccount()
                            : text.storageUnknownPayer()}
                    </span>
                {:else}
                    <div class="parts">
                        <span>{text.storageChat()} <bdi dir="ltr">{storageSize(row.chatBytes)}</bdi></span>
                        <span>{text.storageResults()} <bdi dir="ltr">{storageSize(row.resultBytes)}</bdi></span>
                        <span>{text.storagePages()} <bdi dir="ltr">{storageSize(row.pageBytes)}</bdi></span>
                    </div>
                    {#if row.unknown}<span>{text.storageUnknown()}</span>{/if}
                {/if}
                {#if row.id && !stale}
                    <button type="button" data-testid="usageOpenBrick" on:click={() => open(row.id)}>
                        {text.storageOpen()}
                    </button>
                {/if}
            </div>
        {/each}
    {/if}
</div>

<style>
    .storage,
    .brick {
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    .storage {
        padding: 0 4px 8px;
        color: rgba(244, 242, 250, 0.78);
        font-size: 12.5px;
        line-height: 1.4;
    }
    .views {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        padding: 4px;
        background: rgb(255 255 255 / 0.06);
        border-radius: 12px;
    }
    button {
        padding: 6px 8px;
        border: 0;
        background: transparent;
        color: inherit;
        cursor: pointer;
        border-radius: 8px;
        font: inherit;
        font-weight: 600;
        overflow-wrap: anywhere;
    }
    button[aria-pressed="true"] {
        background: #5940b9;
        color: #fff;
    }
    button:hover,
    button:focus-visible {
        outline: 1px solid currentColor;
    }
    .brick {
        gap: 5px;
        padding: 12px 4px 0;
        border-top: 1px solid rgb(255 255 255 / 0.12);
    }
    .heading,
    .summary,
    .parts {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 4px 12px;
    }
    .summary {
        padding-inline: 4px;
    }
    .summary bdi {
        font-size: 22px;
        font-weight: 700;
        color: #fff;
    }
    .heading {
        color: #fff;
        font-size: 14px;
        font-weight: 600;
        overflow-wrap: anywhere;
    }
    .parts bdi {
        white-space: nowrap;
        color: #fff;
    }
    .share {
        height: 5px;
        margin-block: 3px;
        border-radius: 999px;
        background: rgb(255 255 255 / 0.12);
    }
    .share span {
        display: block;
        height: 100%;
        border-radius: inherit;
        background: linear-gradient(90deg, #a077ff, #667aff);
    }
    .brick button {
        align-self: flex-start;
        margin-top: 2px;
        padding-inline: 12px;
        background: rgb(161 132 255 / 0.15);
        color: #dfd4ff;
    }
</style>
