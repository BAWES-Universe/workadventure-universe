<script lang="ts">
    import { onDestroy } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { brickJobsWords, jobRowWords } from "../../../i18n/brickJobs";
    import { chatTime } from "../Components/Room/MessageTime";
    import { allJobs } from "./Computer/BrickComputer";
    import { brickComputers, followBrickComputer } from "./Computer/BrickComputerStore";
    import type { BrickRef } from "./Computer/BrickScreenStore";
    import { jobTitle, rowLine } from "./Computer/ComputerJobWords";
    import { openComputerJobs } from "./Computer/OpenComputerJobs";

    export let brick: BrickRef;
    export let stamp: number;
    export let live: boolean;

    // The bar and the newest card share the store's one polling loop. A folded card holds no job list.
    let release: (() => void) | undefined;
    function follow(id: string | undefined) {
        release?.();
        release = id ? followBrickComputer(id) : undefined;
    }
    $: watched = live ? brick.id : undefined;
    $: follow(watched);
    onDestroy(() => release?.());

    $: view = watched ? $brickComputers.get(watched) : undefined;
    $: words = brickJobsWords($locale);
    $: rows = jobRowWords($locale, $LL);
</script>

{#if live}
    <div class="jobs-summary" dir={$locale === "ar-SA" ? "rtl" : "ltr"} data-testid="brickJobsCard">
        <div class="jobs-heading">{words.heading}</div>
        {#if view}
            {#each allJobs(view) as job (job.id)}
                <div class="job">
                    <strong><bdi>{jobTitle(rows, job)}</bdi></strong>
                    <div>{rowLine(rows, view, job)}</div>
                </div>
            {/each}
        {/if}
        <button class="jobs-open" type="button" on:click={() => openComputerJobs(brick)}>{words.open}</button>
    </div>
{:else}
    <button
        class="jobs-older"
        type="button"
        dir={$locale === "ar-SA" ? "rtl" : "ltr"}
        on:click={() => openComputerJobs(brick)}
    >
        {words.at(chatTime(new Date(stamp), $locale))} · <span>{words.open}</span>
    </button>
{/if}

<style>
    .jobs-summary {
        box-sizing: border-box;
        display: grid;
        gap: 12px;
        min-width: 0;
        max-width: 100%;
        margin: 4px 16px 10px;
        margin-inline-start: 52px;
        padding: 14px;
        border: 1px solid #3f3c50;
        border-radius: 16px;
        background: #201e2b;
        color: #fff;
        text-align: start;
        line-height: 1.45;
        overflow-wrap: anywhere;
    }
    .jobs-heading {
        font-size: 11px;
        font-weight: 700;
        color: #bbb7cf;
        text-transform: uppercase;
    }
    .jobs-summary[dir="ltr"] .jobs-heading {
        letter-spacing: 0.08em;
    }
    .job {
        min-width: 0;
        font-size: 13px;
        color: #d1ccdd;
    }
    .job strong {
        color: #fff;
        font-size: 14px;
    }
    .jobs-open {
        border: 0;
        border-radius: 10px;
        padding: 8px;
        min-height: 40px;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        background: #6d4bce;
        cursor: pointer;
    }
    .jobs-open:hover {
        background: #7750de;
    }
    .jobs-older {
        margin-block: 6px;
        margin-inline-start: 52px;
        border: 0;
        padding: 0;
        color: #c1bbd4;
        font-size: 13px;
        background: transparent;
        cursor: pointer;
    }
    .jobs-older span {
        color: #d3bdff;
        text-decoration: underline;
    }
    button:focus-visible {
        outline: 2px solid white;
        outline-offset: 2px;
    }
</style>
