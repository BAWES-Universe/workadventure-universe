<script lang="ts">
    import { getContext, onDestroy } from "svelte";
    import { readable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import { LL } from "../../../i18n/i18n-svelte";
    import AppActivity from "./AppActivity.svelte";
    import { APP_OWNER, appSteps, type AppOwner } from "./AppActivity";
    import { currentStep, stepMore, stepsClock, stoppedIfStale, tookWords, type BotSteps } from "./BotSteps";
    import BotStepItem from "./BotStepItem.svelte";
    import { IconCheck, IconChevronDown, IconChevronUp, IconClock, IconHelpCircle, IconMinus, IconX } from "@wa-icons";

    /**
     * A bot's steps line (#1545): no bubble, so it never reads as something the bot said. While the bot works it names
     * the step running now, how many are done and a clock, with each finished call listed under it. Once it answers it
     * folds into one summary to tap open; a reply with one call is just that call's row, so nothing shows twice (#1723).
     */
    export let steps: Readable<BotSteps | undefined>;

    const owner = getContext<AppOwner | undefined>(APP_OWNER);
    const sender = owner?.sender ?? readable(undefined);
    $: research = shown && !working && $sender && shown.sender === $sender ? appSteps(shown.steps) : [];
    let open = false;
    let now = Date.now();
    let clock: ReturnType<typeof setInterval> | undefined;

    /** A line still working an hour after it began is shown as stopped: no spinner, no clock, and grey, not red (game #2131). */
    $: checked = $steps ? stoppedIfStale($steps, now) : undefined;
    $: shown = checked?.steps;
    $: stale = checked?.stale ?? false;
    /** The reply failed part-way (the coral), as opposed to a line that only stopped being updated (grey). */
    $: redStop = shown?.state === "stopped" && !stale;
    $: working = shown?.state === "working";
    $: current = shown && working ? currentStep(shown) : undefined;
    /** The calls that already ended, listed under the live line so you see what it did while it still works. */
    $: endedWhileWorking = shown && working ? shown.steps.filter((step) => step.state !== "running") : [];
    $: single = shown && !working && shown.steps.length === 1 ? shown.steps[0] : undefined;
    $: finished = shown?.steps.filter((step) => step.state !== "running").length ?? 0;
    $: failed = shown?.steps.filter((step) => step.state === "failed").length ?? 0;
    $: unknown = shown?.steps.filter((step) => step.state === "unknown").length ?? 0;
    $: waiting = shown?.steps.filter((step) => step.state === "waiting").length ?? 0;
    $: elapsed = shown && shown.startedAt > 0 ? stepsClock((now - shown.startedAt) / 1000) : "";
    $: tick(working);

    function tick(on: boolean) {
        if (on && !clock) {
            now = Date.now();
            clock = setInterval(() => (now = Date.now()), 1000);
        } else if (!on && clock) {
            clearInterval(clock);
            clock = undefined;
        }
    }

    onDestroy(() => clearInterval(clock));
</script>

{#if shown}
    <div class="bot-steps" data-testid="botSteps">
        {#if owner && research.length}
            <AppActivity {owner} rows={research} />
        {/if}
        {#if working}
            <div class="bot-steps-row live" data-testid="botStepsLive" aria-live="polite">
                <svg class="bot-steps-spin" viewBox="0 0 24 24" aria-hidden="true">
                    <defs>
                        <linearGradient id="bot-steps-go" x1="0" y1="0" x2="1" y2="1">
                            <stop offset="0" stop-color="#8629fc" />
                            <stop offset="1" stop-color="#4156f6" />
                        </linearGradient>
                    </defs>
                    <circle cx="12" cy="12" r="8.5" />
                </svg>
                <span class="bot-steps-words">
                    <span class="bot-steps-now">{shown.line}</span>
                    {#if current?.detail}
                        <small>{current.detail}</small>
                    {/if}
                </span>
                <span class="bot-steps-count">
                    {$LL.chat.botSteps.doneCount({ done: finished, total: shown.steps.length })}
                    {#if elapsed}<br />{elapsed}{/if}
                </span>
            </div>
            {#if endedWhileWorking.length > 0}
                <ol class="bot-steps-list" data-testid="botStepsEnded">
                    {#each endedWhileWorking as step, index (index)}
                        <BotStepItem {step} />
                    {/each}
                </ol>
            {/if}
        {:else if research.length && research.length === shown.steps.length && shown.state === "done"}
            <!-- The private activity above is the complete line for a search-only reply. -->
        {:else if single && single.shows?.length}
            <!-- A lone step that sent something still opens to say what it did (#2061), also when the reply was stopped: what it sent stays reachable -->
            <ol class="bot-steps-list alone" data-testid="botStepsSingleOpen">
                <BotStepItem step={single} iconSize={16} />
            </ol>
            {#if shown.state === "stopped"}
                <div class="bot-steps-row static" data-testid="botStepsStopped">
                    {#if stale}
                        <IconMinus class="bot-steps-icon" font-size={16} />
                    {:else}
                        <IconX class="bot-steps-icon bad" font-size={16} />
                    {/if}
                    <span class="bot-steps-words"><span class:bad={!stale}>{$LL.chat.botSteps.stopped()}</span></span>
                </div>
            {/if}
        {:else if single}
            <div class="bot-steps-row static" data-testid="botStepsSingle">
                {#if single.state === "failed" || redStop}
                    <IconX class="bot-steps-icon bad" font-size={16} />
                {:else if single.state === "unknown"}
                    <IconHelpCircle class="bot-steps-icon" font-size={16} />
                {:else if single.state === "waiting"}
                    <IconClock class="bot-steps-icon" font-size={16} />
                {:else if single.state === "running"}
                    <IconMinus class="bot-steps-icon" font-size={16} />
                {:else}
                    <IconCheck class="bot-steps-icon" font-size={16} />
                {/if}
                <span class="bot-steps-words">
                    <span
                        >{single.done}{#if single.secs !== undefined && single.state !== "waiting"}<span
                                >&nbsp;· {tookWords(single.secs)}</span
                            >{/if}{#if shown.state === "stopped"}<span>&nbsp;· </span><span class:bad={!stale}
                                >{$LL.chat.botSteps.stopped()}</span
                            >{/if}</span
                    >
                    {#if stepMore(single)}
                        <small>{stepMore(single)}</small>
                    {/if}
                </span>
            </div>
        {:else}
            <button
                class="bot-steps-row"
                aria-expanded={open}
                aria-label={open ? $LL.chat.botSteps.hide() : $LL.chat.botSteps.show()}
                on:click={() => (open = !open)}
                data-testid="botStepsSummary"
            >
                {#if failed > 0 || redStop}
                    <IconX class="bot-steps-icon bad" font-size={16} />
                {:else if waiting > 0}
                    <IconClock class="bot-steps-icon" font-size={16} />
                {:else if unknown > 0}
                    <IconHelpCircle class="bot-steps-icon" font-size={16} />
                {:else if stale}
                    <IconMinus class="bot-steps-icon" font-size={16} />
                {:else}
                    <IconCheck class="bot-steps-icon" font-size={16} />
                {/if}
                <span class="bot-steps-words">
                    <span
                        >{shown.line ||
                            $LL.chat.botSteps.doneCount({
                                done: finished,
                                total: shown.steps.length,
                            })}{#if shown.took !== undefined}<span>&nbsp;· {tookWords(shown.took)}</span
                            >{/if}{#if failed > 0}<span>&nbsp;· </span><span class="bad"
                                >{$LL.chat.botSteps.failed({ count: failed })}</span
                            >{/if}{#if unknown > 0}<span>&nbsp;· </span><span class="unknown"
                                >{$LL.chat.botSteps.noAnswer({ count: unknown })}</span
                            >{/if}{#if waiting > 0}<span>&nbsp;· </span><span class="unknown"
                                >{$LL.chat.botSteps.waiting({ count: waiting })}</span
                            >{/if}{#if shown.state === "stopped"}<span>&nbsp;· </span><span class:bad={!stale}
                                >{$LL.chat.botSteps.stopped()}</span
                            >{/if}</span
                    >
                </span>
                {#if open}
                    <IconChevronUp class="bot-steps-chevron" font-size={18} />
                {:else}
                    <IconChevronDown class="bot-steps-chevron" font-size={18} />
                {/if}
            </button>
        {/if}
        {#if open && !working && shown.steps.length > 1}
            <ol class="bot-steps-list" data-testid="botStepsList">
                {#each shown.steps as step, index (index)}
                    <BotStepItem {step} />
                {/each}
            </ol>
        {/if}
    </div>
{/if}

<style lang="scss">
    .bot-steps {
        display: grid;
        min-width: 0;
        max-width: 100%;
        color: rgb(255 255 255 / 0.78);
        font-size: 13px;
    }
    .bot-steps-row {
        all: unset;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 44px;
        padding: 4px 6px;
        min-width: 0;
        max-width: 100%;
        cursor: pointer;
        border-radius: 8px;
    }
    button.bot-steps-row:focus-visible {
        outline: 2px solid #c4b5fd;
        outline-offset: 1px;
    }
    .bot-steps-row.live,
    .bot-steps-row.static {
        cursor: default;
    }
    .bot-steps :global(.bot-steps-words) {
        display: grid;
        min-width: 0;
        line-height: 1.35;
    }
    /* What a call was about wraps like any text: it is cut only by the bot server's own short limit, never to a line */
    .bot-steps :global(.bot-steps-words small) {
        font-size: 12px;
        color: rgb(255 255 255 / 0.5);
        overflow-wrap: anywhere;
    }
    .bot-steps-now {
        color: white;
        font-weight: 600;
    }
    .bot-steps-count {
        margin-left: auto;
        flex: none;
        font-size: 11px;
        line-height: 1.35;
        text-align: right;
        color: rgb(255 255 255 / 0.5);
        font-variant-numeric: tabular-nums;
    }
    .bot-steps :global(.bot-steps-icon) {
        flex: none;
        color: rgb(255 255 255 / 0.7);
    }
    .bot-steps :global(.bot-steps-chevron) {
        flex: none;
        color: rgb(255 255 255 / 0.6);
    }
    /* The game's coral, the colour it uses for ending and for what went wrong */
    .bad,
    .bot-steps :global(.bot-steps-icon.bad) {
        color: #e96d51;
    }
    /* A call that may have run (#1692): not a failure, so not the coral */
    .bot-steps :global(.bot-steps-words .unknown) {
        white-space: nowrap;
        color: white;
    }
    .bot-steps :global(.bot-steps-words .bad) {
        white-space: nowrap;
    }
    .bot-steps-spin {
        flex: none;
        width: 16px;
        height: 16px;
        fill: none;
        stroke: url(#bot-steps-go);
        stroke-width: 3;
        stroke-linecap: round;
        stroke-dasharray: 36 60;
        animation: bot-steps-spin 1s linear infinite;
    }
    @keyframes bot-steps-spin {
        to {
            transform: rotate(360deg);
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .bot-steps-spin {
            animation: none;
        }
    }
    .bot-steps-list {
        list-style: none;
        margin: 0 0 4px 13px;
        padding: 2px 0 2px 14px;
        border-left: 1px solid rgb(255 255 255 / 0.12);
        display: grid;
        gap: 2px;
        min-width: 0;
    }
    .bot-steps-list.alone {
        margin: 0;
        padding: 0;
        border-left: none;
    }
    .bot-steps-list :global(li) {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 40px;
        min-width: 0;
        color: rgb(255 255 255 / 0.85);
    }
    .bot-steps-list :global(em) {
        margin-left: auto;
        flex: none;
        font-style: normal;
        font-size: 11px;
        color: #c4b5fd;
    }
</style>
