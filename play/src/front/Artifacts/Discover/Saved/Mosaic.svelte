<script lang="ts">
    import Cover from "../Cover.svelte";
    import type { Entry } from "./api";

    export let entries: Entry[];
    /* The first four covers there are: an unavailable item has no title to draw one from. */
    $: shown = entries.filter((entry) => !entry.unavailable).slice(0, 4);
</script>

<span class="mosaic" aria-hidden="true">
    {#each shown as entry (entry.kind + entry.subjectId)}
        <span class="tile">
            <Cover
                passive
                compact
                item={entry}
                format={entry.kind === "brick_template" ? entry.kind : entry.artifactKind ?? "page"}
            />
        </span>
    {/each}
</span>

<style>
    .mosaic {
        display: grid;
        grid-template-columns: 1fr 1fr;
        grid-auto-rows: 1fr;
        gap: 2px;
        flex: none;
        width: var(--size, 98px);
        height: var(--size, 98px);
        border-radius: 18px;
        overflow: hidden;
        background: #26233a;
    }
    .tile {
        min-width: 0;
        min-height: 0;
        overflow: hidden;
    }
    .tile:only-child {
        grid-area: 1 / 1 / 3 / 3;
    }
    .tile :global(.cover) {
        height: 100%;
        aspect-ratio: auto;
        border-radius: 0;
    }
</style>
