<script lang="ts">
    import { onDestroy } from "svelte";
    import { openModal } from "svelte-modals";
    import LL from "../../../i18n/i18n-svelte";
    import { followBrickJob } from "./BrickWorkStore";
    import BrickWorkRecordSheet from "./BrickWorkRecordSheet.svelte";
    import { myBricksStore } from "./MyBricksStore";

    /** "Worked with {name}" under the answer or end message of a job (game #2277): a tap shows what was said. */
    export let workId: string;

    const { job: store, release } = followBrickJob(workId);
    onDestroy(release);

    $: job = $store;
    $: helper = job ? ($myBricksStore ?? []).find((brick) => brick.id === job?.toId) : undefined;
</script>

{#if job}
    <button
        type="button"
        class="bww"
        data-testid="brickWorkedWith"
        on:click|stopPropagation={() => openModal(BrickWorkRecordSheet, { workId })}
        >{$LL.chat.brick.work.workedWith({ name: helper?.name ?? job.toName })}</button
    >
{/if}

<style>
    .bww {
        display: block;
        min-height: 36px;
        padding: 0 8px;
        border: 0;
        background: none;
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        text-align: start;
        text-decoration: underline;
        text-underline-offset: 4px;
        color: #c4b5fd;
        cursor: pointer;
    }
    .bww:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
</style>
