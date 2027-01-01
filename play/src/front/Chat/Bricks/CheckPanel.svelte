<script lang="ts">
    import { get, readable } from "svelte/store";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { belongsTo, checkList, checkTime, checkState, type CheckView, type CheckRecord } from "./CheckRecords";

    export let brickId: string;
    export let itemId: string;
    let expanded = false;
    const closed = readable<CheckView>({ records: [], failed: false, messages: [] });
    $: list = expanded ? checkList(brickId, itemId) : undefined;
    $: shown = list ?? closed;

    function nameInChat(view: CheckView, row: CheckRecord, brick: string, item: string) {
        const message = view.messages.find((one) => one.id === row.toldEventId);
        const check = message?.check;
        if (
            !check ||
            !message ||
            get(message.isDeleted) ||
            get(message.isModified) ||
            get(message.content)?.forwarded ||
            check.brickId !== brick ||
            check.itemId !== item ||
            !belongsTo(row, check, message.id)
        )
            return;
        return check.names[row.index];
    }
</script>

<details bind:open={expanded} data-testid="checkPanel">
    <summary>{$LL.chat.brick.check.keeps()}</summary>
    {#if expanded}
        {#if $shown.failed}
            <button type="button" on:click={() => list?.reload()}>{$LL.chat.brick.check.retry()}</button>
        {:else}
            {#each $shown.records as row (row.id)}
                <div class="kept">
                    <bdi
                        >{nameInChat($shown, row, brickId, itemId) ||
                            $LL.chat.brick.check.item({ when: checkTime(row.toldAt, $locale) })}</bdi
                    >
                    <span
                        >{$LL.chat.brick.check.since({
                            state: checkState(row, $LL, $locale),
                            when: checkTime(row.since, $locale),
                        })}</span
                    >
                </div>
            {/each}
        {/if}
        <p>{$LL.chat.brick.check.note()}</p>
    {/if}
</details>

<style>
    details {
        padding: 0 10px;
        border-radius: 12px;
        background: rgb(10 8 20 / 0.45);
        color: white;
        font-size: 13px;
        line-height: 1.4;
    }
    summary,
    button {
        cursor: pointer;
        color: #d6c9ff;
        font-size: 13px;
        font-weight: 600;
        padding: 10px 0;
        background: transparent;
        border: 0;
    }
    summary:focus-visible,
    button:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .kept {
        display: flex;
        gap: 2px 8px;
        flex-wrap: wrap;
        justify-content: space-between;
        padding: 7px 0;
        border-top: 1px solid rgb(255 255 255 / 0.12);
        overflow-wrap: anywhere;
    }
    bdi {
        font-weight: 600;
    }
    span,
    p {
        color: rgb(244 242 250 / 0.78);
        font-size: 12px;
    }
    p {
        margin: 0;
        padding: 6px 0 10px;
    }
</style>
