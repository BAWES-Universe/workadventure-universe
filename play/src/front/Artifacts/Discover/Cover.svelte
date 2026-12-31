<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import type { Format } from "./api";

    export let title: string;
    export let format: Format;
    export let compact = false;
    $: words = discoverWords($locale);
    // A plain cover uses only the title approved for this card. Never load the app or its draft as a thumbnail.
    $: tone = Array.from(title).reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 5, 0);
</script>

<span class="cover tone-{tone}" class:compact aria-hidden="true">
    {#if !compact}
        <span class="kind">{format === "brick_template" ? words.brick : words[format]}</span>
    {/if}
    {#if format === "brick_template"}
        <span class="brick"><i /><i /></span>
    {:else if format === "app"}
        <span class="pixels">
            {#each [0, 1, 2, 3, 4, 5, 6, 7] as index (index)}
                <i class:lit={index === tone + 2} />
            {/each}
        </span>
    {:else if compact}
        <!-- A page's cover is its title, which a small tile has no room for: a few lines of writing stand for it -->
        <span class="lines"><i /><i /><i /></span>
    {/if}
    {#if !compact}<bdi>{title}</bdi>{/if}
</span>

<style>
    .cover {
        --base: #21174d;
        --ink: #ff88cd;
        --tile: #6350de;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 8%;
        width: 100%;
        aspect-ratio: 1.5;
        position: relative;
        overflow: hidden;
        border-radius: 12px;
        background: radial-gradient(circle, #ffffff12 1px, transparent 1px) 0 0 / 9px 9px, var(--base);
        box-shadow: inset 0 0 0 1px #ffffff24;
        color: var(--ink);
        container-type: inline-size;
    }
    .compact {
        border-radius: 8px;
    }
    .tone-1 {
        --base: #083d5a;
        --ink: #b3e5ff;
        --tile: #48a5d1;
    }
    .tone-2 {
        --base: #fff1c5;
        --ink: #2b1825;
        --tile: #b34c21;
    }
    .tone-3 {
        --base: #4a103b;
        --ink: #ffd7fa;
        --tile: #ee6daa;
    }
    .tone-4 {
        --base: #17162e;
        --ink: #a3ffdf;
        --tile: #8d5eec;
    }
    .kind {
        position: absolute;
        inset-block-start: 7px;
        inset-inline-start: 7px;
        border-radius: 6px;
        padding: 2px 7px;
        font: 700 10px/1.4 Inter, system-ui, sans-serif;
        text-transform: uppercase;
        max-width: calc(100% - 48px);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: white;
        background: #0a0814ba;
    }
    bdi {
        width: 88%;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        font: bold clamp(12px, 9cqi, 24px) / 1.25 monospace;
    }
    .lines {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        width: 62%;
    }
    .lines i {
        width: 100%;
        aspect-ratio: auto;
        height: 4px;
    }
    .lines i:nth-child(2) {
        width: 82%;
    }
    .lines i:nth-child(3) {
        width: 64%;
    }
    .pixels {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 3px;
        width: 88%;
        margin-top: 21%;
    }
    .compact .pixels {
        margin-top: 0;
    }
    i {
        background: var(--tile);
        aspect-ratio: 3;
        border-radius: 2px;
    }
    .lit {
        background: #17c77a;
    }
    .brick {
        display: flex;
        align-items: center;
        justify-content: space-evenly;
        /* Sized by the cover's height, so that the title under it keeps its room on a narrow card */
        width: 27%;
        height: 42%;
        flex: none;
        background: var(--tile);
        box-shadow: inset 0 9cqi #ffffff38, inset 0 -4cqi #0002, 0 4px 6px #0004;
        margin-top: 5%;
    }
    .compact .brick {
        width: 35%;
        height: auto;
        aspect-ratio: 1.2;
        margin-top: 0;
    }
    .brick i {
        background: #211a33;
        width: 6%;
        aspect-ratio: 0.4;
        margin-top: 20%;
    }
</style>
