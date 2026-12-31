<script lang="ts">
    // How the maker's own work on Discover is doing, for the maker alone. Nobody is named, and a number under five is never
    // sent. An older Orbit has no such page, so nothing is drawn.
    import { onDestroy } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../../i18n/discover";
    import { getStats, type OwnWork } from "../api";
    import Cover from "../Cover.svelte";
    import Numbers from "../Numbers.svelte";
    import { counted } from "../count";
    import Sheet from "./Sheet.svelte";
    import "./saved.css";
    import { IconChevronRight, IconCopy, IconEye, IconShare, IconStarFilled } from "@wa-icons";

    const BAR_PX = 62;
    let items: OwnWork[] = [];
    let shown: string | undefined;
    let shared: "copied" | "failed" | undefined;
    let gone = false;
    // The sheet opens under this on a computer, so it stays inside the panel
    let section: HTMLElement | undefined;
    onDestroy(() => (gone = true));
    getStats()
        .then((answer) => {
            if (!gone) items = answer.items;
        })
        .catch(() => undefined);

    $: words = discoverWords($locale);
    $: lang = $locale.startsWith("ar") ? ("ar" as const) : ("en" as const);
    $: open = items.find((work) => work.card.subjectId === shown);
    $: weeks = open?.weeks ?? [];
    $: thisWeek = weeks[weeks.length - 1]?.people;
    $: most = Math.max(1, ...weeks.map((week) => week.people ?? 0));
    $: drawn = weeks.some((week) => week.people !== undefined);

    const formatOf = (work: OwnWork) =>
        work.card.kind === "brick_template" ? ("brick_template" as const) : work.card.artifactKind ?? "page";
    const template = (work: OwnWork) => work.card.kind === "brick_template";
    const numbered = (work: OwnWork) =>
        work.stars !== undefined || work.opened !== undefined || work.made !== undefined;
    function quiet(work: OwnWork, said: typeof words) {
        if (work.nobody) return template(work) ? said.nobodyMade : said.nobody;
        return work.since ? sinceWords(work.since, said, $locale) : said.fewPeople;
    }
    // "Fewer than 5" is not true of work people saw before counting began: say since when instead
    const sinceWords = (since: string, said: typeof words, language: string) =>
        said.countingSince.replace("{day}", () => day(since, language));
    const value = (n: number | undefined, language: string, under: string) =>
        n === undefined ? under : n.toLocaleString(language);
    const day = (start: string, language: string) =>
        new Date(start).toLocaleDateString(language, { month: "short", day: "numeric" });

    function show(work: OwnWork) {
        shared = undefined;
        shown = work.card.subjectId;
    }
    async function share(work: OwnWork) {
        shared = undefined;
        try {
            const { artifactLink } = await import("../../ArtifactApi");
            const url = artifactLink(work.card.subjectId);
            if (!url) throw new Error("No address");
            if (typeof navigator.share === "function") await navigator.share({ title: work.card.title, url });
            else {
                await navigator.clipboard.writeText(url);
                shared = "copied";
            }
        } catch (error) {
            // Closing the phone's share sheet is not a failure
            if (!(error instanceof DOMException && error.name === "AbortError")) shared = "failed";
        }
    }
</script>

{#if items.length}
    <section class="doing" bind:this={section} aria-label={words.doing} data-testid="makerStats">
        <div class="between">
            <h3>{words.doing}</h3>
            <small>{words.onlyYou}</small>
        </div>
        <div class="stack">
            {#each items as work (work.card.kind + work.card.subjectId)}
                <button type="button" class="row" data-testid="makerStatsRow" on:click={() => show(work)}>
                    <span class="thumb"><Cover compact title={work.card.title} format={formatOf(work)} /></span>
                    <span class="grow">
                        <strong><bdi>{work.card.title}</bdi></strong>
                        {#if numbered(work)}
                            <Numbers stars={work.stars} opened={work.opened} made={work.made} />
                        {:else}<small>{quiet(work, words)}</small>{/if}
                    </span>
                    <span class="flip"><IconChevronRight font-size="20" /></span>
                </button>
            {/each}
        </div>
    </section>
{/if}

{#if open}
    <Sheet label={open.card.title} close={() => (shown = undefined)} anchor={section}>
        <div class="top">
            <span class="thumb"><Cover compact title={open.card.title} format={formatOf(open)} /></span>
            <span class="grow">
                <h2><bdi>{open.card.title}</bdi></h2>
                <small>{words.onlyYou}</small>
            </span>
        </div>
        {#if open.nobody}
            <div class="hero none" data-testid="makerStatsNobody">
                <strong>{template(open) ? words.nobodyMade : words.nobody}</strong>
                {#if open.fresh}<span>{words.inFresh}</span>{/if}
            </div>
            {#if !template(open)}
                <button type="button" class="primary share" data-testid="makerStatsShare" on:click={() => share(open)}>
                    <IconShare font-size="18" />{words.shareIt}
                </button>
                {#if shared}
                    <p role="status">{shared === "copied" ? words.copied : words.linkFailed}</p>
                {/if}
            {/if}
        {:else}
            {#if !template(open)}
                {#if thisWeek !== undefined}
                    <div class="hero">
                        <b>{thisWeek.toLocaleString($locale)}</b>
                        <span>{counted(words.openedWeek, thisWeek, $locale)}</span>
                    </div>
                {:else}
                    <div class="hero none" data-testid="makerStatsFewWeek">
                        <strong>{open.since ? sinceWords(open.since, words, $locale) : words.fewWeek}</strong>
                    </div>
                {/if}
                {#if drawn}
                    <ol class="bars">
                        {#each weeks as week, i (week.start)}
                            <li class:now={i === weeks.length - 1}>
                                <em>{week.people === undefined ? "" : week.people.toLocaleString($locale)}</em>
                                <i style="height: {Math.max(3, ((week.people ?? 0) / most) * BAR_PX)}px" />
                                <small>{i === weeks.length - 1 ? words.now : day(week.start, $locale)}</small>
                            </li>
                        {/each}
                    </ol>
                {/if}
            {/if}
            <div class="boxes">
                <span>
                    <small class="gold"><IconStarFilled font-size="14" />{words.statStars}</small>
                    <b>{value(open.stars, $locale, words.underFive)}</b>
                </span>
                {#if template(open)}
                    <span>
                        <small>{words.statMade}</small>
                        <b>{value(open.made, $locale, words.underFive)}</b>
                    </span>
                {:else}
                    <span>
                        <small><IconEye font-size="15" />{words.statOpened}</small>
                        <b>{value(open.opened, $locale, words.underFive)}</b>
                    </span>
                    <span>
                        <small><IconCopy font-size="14" />{words.statCopies}</small>
                        <b>{value(open.copies, $locale, words.underFive)}</b>
                    </span>
                {/if}
            </div>
            {#if open.usual !== undefined || open.ahead || open.place}
                <div class="box how">
                    {#if open.usual !== undefined}
                        <span>
                            {#if open.better}
                                <strong>{words.better}</strong>
                                <small>{counted(words.usualWeek, open.usual, $locale)}</small>
                            {:else}
                                <strong>{counted(words.usualWeek, open.usual, $locale)}</strong>
                            {/if}
                        </span>
                    {/if}
                    {#if open.ahead}
                        <span>
                            <strong
                                >{words.ahead
                                    .replace("{n}", () => open?.ahead?.tenths.toLocaleString($locale) ?? "")
                                    .replace("{category}", () => open?.ahead?.label[lang] ?? "")}</strong
                            >
                            <small>{words.aheadOf}</small>
                        </span>
                    {/if}
                    {#if open.place}
                        <span>
                            <strong
                                >{words.placeIn
                                    .replace("{rank}", () => open?.place?.rank.toLocaleString($locale) ?? "")
                                    .replace("{category}", () => open?.place?.label[lang] ?? "")}</strong
                            >
                            <small>{words.placeSeen}</small>
                        </span>
                    {/if}
                </div>
            {/if}
        {/if}
        <small>{words.noNames}</small>
    </Sheet>
{/if}

<style>
    .doing {
        display: grid;
        gap: 10px;
        margin-block: 4px 14px;
    }
    .thumb {
        width: 54px;
        flex: none;
        display: block !important;
    }
    .grow {
        flex: 1;
        display: grid;
        min-width: 0;
    }
    .flip {
        flex: none;
    }
    .flip:dir(rtl) {
        transform: scaleX(-1);
    }
    .top {
        display: flex;
        gap: 12px;
        align-items: center;
    }
    .hero {
        display: flex;
        align-items: baseline;
        flex-wrap: wrap;
        gap: 9px;
    }
    .hero b {
        font-size: 40px;
        line-height: 1.1;
        font-weight: 750;
    }
    .hero span {
        font-size: 15px;
        color: #d9d4e6;
    }
    .hero.none {
        flex-direction: column;
        align-items: flex-start;
        gap: 2px;
    }
    .hero.none strong {
        font-size: 18px;
    }
    .share {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        width: 100%;
    }
    .bars {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        align-items: end;
        gap: 8px;
        margin: 0;
        padding: 0;
        list-style: none;
    }
    .bars li {
        display: grid;
        justify-items: center;
        align-content: end;
        gap: 3px;
    }
    .bars i {
        display: block;
        width: 100%;
        border-radius: 6px 6px 2px 2px;
        background: #ffffff24;
    }
    .bars .now i {
        background: linear-gradient(180deg, #9b5cff, #5a55f5);
    }
    .bars em {
        font-style: normal;
        font-size: 12px;
        min-height: 18px;
        color: #c2bed0;
    }
    .bars .now em {
        color: #fff;
        font-weight: 700;
    }
    .bars small {
        font-size: 11.5px !important;
        white-space: nowrap;
    }
    .boxes {
        display: grid;
        grid-auto-flow: column;
        grid-auto-columns: minmax(0, 1fr);
        gap: 8px;
    }
    .boxes span {
        display: grid;
        align-content: start;
        padding: 9px 11px;
        border-radius: 14px;
        background: #ffffff0d;
    }
    .boxes small {
        display: inline-flex;
        align-items: center;
        gap: 5px;
    }
    .boxes .gold :global(svg) {
        color: #f5c542;
    }
    .boxes b {
        font-size: 18px;
    }
    .how {
        display: grid;
        gap: 11px;
    }
    .how span {
        display: grid;
    }
</style>
