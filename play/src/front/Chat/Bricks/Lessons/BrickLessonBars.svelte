<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";

    /** "Before 4 of 10, After 9 of 10": the two scores of a lesson's test. */
    export let before: number;
    export let after: number;
    export let total: number;

    $: rows = [
        { label: $LL.chat.brick.lesson.before(), right: before, better: false },
        { label: $LL.chat.brick.lesson.after(), right: after, better: after > before },
    ];
</script>

<div class="blb" data-testid="brickLessonBars">
    {#each rows as row (row.label)}
        <div class="blb-row">
            <span class="blb-label">{row.label}</span>
            <span class="blb-track" aria-hidden="true">
                <span class="blb-fill" class:better={row.better} style="inline-size: {(row.right / total) * 100}%" />
            </span>
            <span class="blb-score">{$LL.chat.brick.lesson.score({ right: row.right, total })}</span>
        </div>
    {/each}
</div>

<style>
    .blb {
        display: grid;
        grid-template-columns: auto minmax(60px, 1fr) auto;
        align-items: center;
        gap: 8px 10px;
    }
    .blb-row {
        display: contents;
    }
    .blb-label {
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.64);
    }
    .blb-track {
        display: flex;
        height: 6px;
        overflow: hidden;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.1);
    }
    .blb-fill {
        height: 100%;
        border-radius: 999px;
        background: #8d87a6;
    }
    .blb-fill.better {
        background: #6ee77a;
    }
    .blb-score {
        font-size: 14px;
        font-weight: 700;
        text-align: end;
        white-space: nowrap;
    }
</style>
