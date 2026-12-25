<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { artifactBadge } from "../artifactBadge";
    import { artifactKindOf } from "../artifactCard";

    export let title: string;
    export let kind: string;
    export let small = false;
    $: badge = artifactBadge(artifactKindOf(kind), $LL);

    const DRAWINGS = ["days", "bars", "list", "dial"] as const;
    const TONES = 4;
    // The same title always gives the same picture: two Apps side by side are told apart by it.
    $: seed = [...title].reduce((sum, letter) => (sum * 31 + (letter.codePointAt(0) ?? 0)) % 9973, 7);
    $: drawing = DRAWINGS[seed % DRAWINGS.length];
    $: tone = Math.floor(seed / DRAWINGS.length) % TONES;
</script>

<!-- A plain cover from the title and the kind only: a team's page is never loaded to draw a thumbnail -->
<span class="cover {kind} tone-{tone}" class:small aria-hidden="true">
    <span class="kind">{badge.label}</span>
    {#if kind === "app" && drawing === "bars"}
        <span class="bars"><i /><i /><i /></span>
    {:else if kind === "app" && drawing === "list"}
        <span class="list"><i /><i /><i /></span>
    {:else if kind === "app" && drawing === "dial"}
        <span class="dial" />
    {:else if kind === "app"}
        <span class="days">
            {#each [...Array(21).keys()] as n (n)}<i
                    class:a={[3, 9, 10, 17].includes(n)}
                    class:b={[5, 13].includes(n)}
                />{/each}
        </span>
    {:else if kind === "svg"}
        <span class="swatches"><i /><i /><i /><i /></span>
    {:else}
        <bdi>{title}</bdi>
        {#if kind === "markdown"}<span class="lines"><i /><i /><i /></span>{/if}
    {/if}
</span>

<style>
    .cover {
        position: relative;
        display: flex;
        flex-direction: column;
        justify-content: flex-end;
        gap: 4px;
        aspect-ratio: 16 / 11;
        width: 100%;
        padding: 10px;
        box-sizing: border-box;
        border-radius: 12px;
        border: 1px solid #ffffff1a;
        overflow: hidden;
        background: linear-gradient(135deg, #2f5bea, #6a8cff);
        color: #fff;
    }
    .kind {
        position: absolute;
        top: 7px;
        inset-inline-start: 7px;
        padding: 2px 7px;
        border-radius: 6px;
        font: 800 9.5px Inter, system-ui, sans-serif;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        background: #1d3fb8;
        color: #fff;
    }
    bdi {
        font-size: 14px;
        font-weight: 700;
        line-height: 1.2;
        max-height: 2.4em;
        overflow: hidden;
    }
    .markdown {
        background: #f6f3ee;
        color: #1d1a24;
    }
    .markdown .kind {
        background: #0f766e;
    }
    .markdown bdi {
        font-size: 12px;
    }
    .lines {
        display: flex;
        flex-direction: column;
        gap: 4px;
    }
    .lines i {
        height: 4px;
        border-radius: 2px;
        background: #1d1a2433;
    }
    .lines i:last-child {
        width: 60%;
    }
    .cover:not(.markdown, .svg, .app).tone-1 {
        background: linear-gradient(135deg, #0f766e, #2dd4bf);
    }
    .cover:not(.markdown, .svg, .app).tone-2 {
        background: linear-gradient(135deg, #6d28d9, #c084fc);
    }
    .cover:not(.markdown, .svg, .app).tone-3 {
        background: linear-gradient(135deg, #b45309, #fbbf24);
    }
    .app {
        background: #1b1730;
    }
    .app.tone-1 {
        background: #0d3a49;
    }
    .app.tone-2 {
        background: #3a1f14;
    }
    .app.tone-3 {
        background: #12283f;
    }
    .bars,
    .list {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .bars i {
        width: 88%;
        height: 9px;
        border-radius: 5px;
        background: #8b5cf6;
    }
    .bars i:nth-child(2) {
        width: 56%;
        background: #22c55e;
    }
    .bars i:nth-child(3) {
        width: 32%;
        background: #f59e0b;
    }
    .list i {
        position: relative;
        height: 9px;
        margin-inline-start: 16px;
        border-radius: 5px;
        background: #ffffff2e;
    }
    .list i:nth-child(2) {
        width: 60%;
    }
    .list i::before {
        content: "";
        position: absolute;
        inset-inline-start: -16px;
        width: 9px;
        height: 9px;
        border-radius: 3px;
        background: #fbbf24;
    }
    .list i:last-child::before {
        background: #ffffff2e;
    }
    .dial {
        align-self: center;
        width: 42%;
        aspect-ratio: 1;
        border-radius: 50%;
        background: conic-gradient(#fbbf24 0 68%, #ffffff24 68%);
        mask: radial-gradient(circle, transparent 54%, #000 56%);
    }
    .app .kind {
        background: #7c3aed;
    }
    .days {
        display: grid;
        grid-template-columns: repeat(7, 1fr);
        gap: 3px;
    }
    .days i {
        height: 9px;
        border-radius: 2px;
        background: #ffffff1f;
    }
    .days i.a {
        background: #8b5cf6;
    }
    .days i.b {
        background: #22c55e;
    }
    .svg {
        background: #fff;
    }
    .svg .kind {
        background: #be185d;
    }
    .swatches {
        display: flex;
        gap: 5px;
    }
    .swatches i {
        flex: 1;
        height: 26px;
        border-radius: 6px;
        background: #f97316;
    }
    .swatches i:nth-child(2) {
        background: #f43f5e;
    }
    .swatches i:nth-child(3) {
        background: #1d1a24;
    }
    .swatches i:nth-child(4) {
        background: #fde68a;
    }
    .small {
        width: 84px;
        flex: none;
        padding: 6px;
    }
    .small bdi {
        font-size: 10px;
    }
    .small .lines {
        display: none;
    }
</style>
