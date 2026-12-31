<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import type { ArtifactOpens } from "../../../pusher/services/ArtifactsService";
    import OpenHereRow from "../../Components/EmbedScreens/OpenHereRow.svelte";
    import { readOpens, type RangeKey, type Selection } from "./opens";
    import { words } from "./words";
    import { IconChevronLeft, IconLink, IconMapPin } from "@wa-icons";

    export let selected: Selection;
    export let back: () => void;

    const ranges: RangeKey[] = ["7", "30", "all"];
    let range: RangeKey = "7";
    let answer: ArtifactOpens | undefined;
    let failed = false;
    let backButton: HTMLButtonElement;
    let request: AbortController | undefined;
    $: copy = words($locale);
    $: view = answer?.ranges[range];
    $: detail = view && !view.small && view.people !== null && view.opened !== null ? view : undefined;
    $: peak = detail?.series?.reduce((largest, point) => Math.max(largest, point.opened), 0) ?? 0;

    // Only make the chart a keyboard stop if it actually scrolls, including after resizing the panel.
    function scrollable(node: HTMLElement, key: RangeKey) {
        const measure = () => {
            node.tabIndex = node.scrollWidth > node.clientWidth ? 0 : -1;
        };
        const showLatest = () => {
            measure();
            // Long ranges open at their newest day. In RTL the inline end is on the left.
            node.scrollLeft = getComputedStyle(node).direction === "rtl" ? -node.scrollWidth : node.scrollWidth;
        };
        const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
        observer?.observe(node);
        showLatest();
        return { update: () => void tick().then(showLatest), destroy: () => observer?.disconnect() };
    }

    function goBack() {
        const button = selected.button;
        back();
        void tick().then(() => button.focus());
    }

    async function load() {
        request?.abort();
        request = new AbortController();
        const { signal } = request;
        failed = false;
        try {
            const result = await readOpens(selected.artifact.id, signal);
            if (signal.aborted) return;
            if (!result) {
                // The entry may have disappeared since the list was read. A fresh list row tries again.
                selected.unavailable();
                goBack();
                return;
            }
            answer = result;
        } catch {
            if (!signal.aborted) failed = true;
        }
    }

    onMount(() => {
        backButton.focus();
        void load();
    });
    onDestroy(() => request?.abort());
</script>

<svelte:window
    on:online={() => {
        if (failed) void load();
    }}
/>

<section
    class="opens"
    dir={copy.dir}
    lang={copy.language}
    aria-label={selected.artifact.title}
    data-testid="opensDetail"
>
    <OpenHereRow name={selected.artifact.title}>
        <button slot="icon" class="back" type="button" aria-label={copy.back} bind:this={backButton} on:click={goBack}>
            <IconChevronLeft font-size="20" />
        </button>
    </OpenHereRow>
    <div class="body">
        <div class="ranges" role="group" aria-label={copy.opened}>
            {#each ranges as key (key)}
                <button type="button" aria-pressed={key === range} on:click={() => (range = key)}>
                    {copy.ranges[key]}
                </button>
            {/each}
        </div>

        {#if failed}
            <p role="status">{copy.failed}</p>
            <button type="button" class="retry" on:click={load}>{copy.retry}</button>
        {:else if view}
            <dl class="totals" aria-live="polite" aria-atomic="true">
                <div>
                    <dt>{copy.opened}</dt>
                    <dd>{view.opened === null ? copy.hidden : copy.format(view.opened, view.capped)}</dd>
                </div>
                <div>
                    <dt>{copy.people}</dt>
                    <dd>{view.small ? copy.fewer : view.people === null ? copy.hidden : copy.format(view.people)}</dd>
                </div>
            </dl>
            {#if view.small}
                <p>{copy.small}</p>
            {:else if !detail}
                <p>{copy.withheld}</p>
            {:else}
                {#if detail.series?.length}
                    <!-- Let the keyboard scroll long ranges without making each column a tab stop. -->
                    <div class="chart" use:scrollable={range} data-testid="opensChart">
                        <ol aria-label={copy.opened}>
                            {#each detail.series as point (point.date)}
                                <li class:peak={point.opened === peak && peak > 0}>
                                    <div class="plot" aria-hidden="true">
                                        <b>{copy.format(point.opened, view.capped)}</b>
                                        <span style:height={peak ? (point.opened * 100) / peak + "%" : "0%"} />
                                    </div>
                                    <time datetime={point.date} aria-hidden="true">{copy.date(point.date, range)}</time>
                                    <span class="reader"
                                        >{copy.date(point.date, range, true)}, {copy.format(
                                            point.opened,
                                            view.capped
                                        )}</span
                                    >
                                </li>
                            {/each}
                        </ol>
                    </div>
                {/if}
                {#if detail.sources}
                    <h3>{copy.sources}</h3>
                    <dl class="sources" data-testid="opensSources">
                        <div>
                            <dt><span aria-hidden="true"><IconMapPin font-size="20" /></span>{copy.game}</dt>
                            <dd>{copy.format(detail.sources.game, view.capped)}</dd>
                        </div>
                        <div>
                            <dt><span aria-hidden="true"><IconLink font-size="20" /></span>{copy.link}</dt>
                            <dd>{copy.format(detail.sources.public, view.capped)}</dd>
                        </div>
                    </dl>
                {/if}
                {#if !detail.series || !detail.sources}<p>{copy.limited}</p>{/if}
            {/if}
        {:else}
            <p role="status">{copy.loading}</p>
        {/if}

        <footer>
            {#if range === "all" && answer?.since}<p>{copy.since(answer.since)}</p>{/if}
            {#if view?.capped}<p>{copy.capped}</p>{/if}
            <p>{copy.privacy}</p>
        </footer>
    </div>
</section>

<style>
    .opens {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        font: 14px/1.4 "Inter", system-ui, sans-serif;
        text-align: start;
        color: white;
        background: linear-gradient(#252032, #16131e);
    }
    .opens :global(.open-here-row) {
        border: 0;
    }
    .body {
        flex: 1;
        display: flex;
        flex-direction: column;
        min-height: 0;
        padding: 8px 16px 16px;
        gap: 12px;
        overflow-y: auto;
        overscroll-behavior: contain;
    }
    .body > * {
        flex: none;
    }
    .ranges {
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
    }
    /* WCAG 2.5.5 https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html */
    button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-inline-size: 44px;
        min-block-size: 44px;
        margin: 0;
        padding-inline: 14px;
        background: #ffffff14;
        color: white;
        border: 1px solid #ffffff21;
        border-radius: 99px;
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
    }
    button[aria-pressed="true"] {
        background: linear-gradient(115deg, #8129f4, #4649f8);
        border-color: transparent;
    }
    button:focus-visible,
    .chart:focus-visible {
        outline: solid 2px #c4b5fd;
        outline-offset: 2px;
    }
    button:hover {
        filter: brightness(1.2);
    }
    .back {
        padding: 0;
        border: 0;
    }
    [dir="rtl"] .back {
        transform: scaleX(-1);
    }
    p,
    dl,
    dt,
    dd,
    ol,
    h3 {
        margin: 0;
        padding: 0;
    }
    .totals {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
    }
    .totals > div,
    .chart {
        padding: 14px;
        border-radius: 16px;
        background: #ffffff0d;
        border: 1px solid #ffffff16;
    }
    .totals dt,
    time,
    p {
        color: #c2bdcb;
        font-size: 13px;
    }
    .totals dd {
        margin-top: 4px;
        font-size: 22px;
        font-weight: 650;
        line-height: 1.15;
        overflow-wrap: anywhere;
    }
    .chart {
        overflow-x: auto;
        scrollbar-width: thin;
    }
    ol {
        display: flex;
        gap: 8px;
        list-style: none;
    }
    li {
        flex: 1 0 max-content;
        text-align: center;
    }
    .plot {
        display: flex;
        flex-direction: column;
        justify-content: flex-end;
        height: 80px;
        padding-top: 20px;
        box-sizing: content-box;
    }
    .plot b {
        font-size: 11px;
        margin-bottom: 4px;
    }
    .plot span {
        display: block;
        flex-shrink: 0;
        border-radius: 4px 4px 0 0;
        background: #573e8c;
    }
    .peak .plot span {
        background: #8b5cf6;
    }
    time {
        display: block;
        margin-top: 4px;
        font-size: 12px;
        white-space: nowrap;
    }
    .reader {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
    }
    h3 {
        font-size: 13px;
        font-weight: 600;
        color: #c4b5fd;
        margin-top: 8px;
    }
    .sources > div,
    .sources dt,
    .sources span {
        display: flex;
        align-items: center;
        gap: 12px;
        font-weight: 600;
    }
    .sources > div {
        justify-content: space-between;
        padding-block: 10px;
    }
    .sources > div + div {
        border-top: 1px solid #ffffff12;
    }
    .sources span {
        width: 40px;
        height: 40px;
        border-radius: 12px;
        justify-content: center;
        background: #a78bfa1c;
        color: #c4b5fd;
    }
    .sources dd {
        overflow-wrap: anywhere;
        text-align: end;
    }
    footer {
        margin-top: auto;
        padding-top: 20px;
        text-align: center;
    }
    footer p + p {
        margin-top: 4px;
    }
</style>
