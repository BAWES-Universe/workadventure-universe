<script lang="ts">
    import { getContext, hasContext, onDestroy } from "svelte";
    import { readable } from "svelte/store";
    import type { Readable } from "svelte/store";
    import { LL } from "../../../i18n/i18n-svelte";
    import { artifactBadge } from "../../Artifacts/artifactBadge";
    import {
        currentStep,
        stepMore,
        stepsClock,
        stoppedIfStale,
        tookWords,
        type BotStep,
        type BotSteps,
    } from "./BotSteps";
    import { BOT_REPLY_CONTEXT, latestBuilds, noteBuild, type BotReplyActions } from "./botReply";
    import BotStepItem from "./BotStepItem.svelte";
    import { IconCheck, IconChevronDown, IconChevronUp, IconClock, IconHelpCircle, IconMinus, IconX } from "@wa-icons";

    /**
     * A bot's steps line (#1545): no bubble, so it never reads as something the bot said. While the bot works it names
     * the step running now, how many are done and a clock, with each finished call listed under it. Once it answers it
     * folds into one summary to tap open; a reply with one call is just that call's row, so nothing shows twice (#1723).
     * While the bot thinks or writes something long it says which, with Stop for the person who asked, and a file written
     * in parts shows how far it got on a card under the line (#2346).
     */
    export let steps: Readable<BotSteps | undefined>;
    /** The bot's name, for the words "Finish it" sends in a bubble. */
    export let botName = "";

    /** Thinking this long adds that it can take a few minutes. */
    const SLOW_MS = 30_000;
    /** A Stop the line has not answered by then is offered again. */
    const STOP_ANSWER_MS = 15_000;
    /** Shorter thinking gets no row of its own. */
    const THOUGHT_ROW_SECS = 3;

    const actions: BotReplyActions | undefined = hasContext(BOT_REPLY_CONTEXT)
        ? getContext<BotReplyActions>(BOT_REPLY_CONTEXT)
        : undefined;
    const composerStops = actions?.composerStops ?? readable(undefined);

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
    $: mine = !!shown && !!actions?.isMine(shown.askedBy);
    $: build = shown?.build;
    $: if (shown && build) noteBuild(build.id, shown.startedAt);
    /** The card of a file not saved yet, on the newest line about it only. */
    $: card =
        shown && build && build.state !== "done" && build.done >= 1
            ? ($latestBuilds.get(build.id) ?? 0) <= shown.startedAt
                ? build
                : undefined
            : undefined;

    $: wait = working ? shown?.now : undefined;
    $: part =
        working && build?.state === "building"
            ? { part: Math.min(build.done + 1, build.total), parts: build.total }
            : undefined;
    /** The long work: the clock goes under the words, and the person who asked may stop it. */
    $: long = !!wait || !!part || (working && !!shown?.making);
    $: liveWords = !shown
        ? ""
        : stopping
        ? $LL.chat.botSteps.stopping()
        : wait?.what === "thinking"
        ? part
            ? $LL.chat.botSteps.thinkingPart(part)
            : $LL.chat.botSteps.thinking()
        : wait
        ? $LL.chat.botSteps.working()
        : part && (!current || shown.making)
        ? $LL.chat.botSteps.writingPart(part)
        : shown.making === "new"
        ? $LL.chat.botSteps.making()
        : shown.making === "change"
        ? $LL.chat.botSteps.changing()
        : shown.line;
    $: since = wait ? wait.since : shown?.startedAt ?? 0;
    $: clockWords = long && since > 0 ? stepsClock((now - since) / 1000) : "";
    $: slow = wait?.what === "thinking" && now - wait.since >= SLOW_MS;

    /** A reply that ended some other way than with what its calls did: said in the game's own words. */
    $: special =
        !shown || working
            ? undefined
            : shown.byPerson
            ? $LL.chat.botSteps.stoppedAfter({ time: time(shown.took ?? 0) })
            : stale
            ? shown.steps.length === 0
                ? $LL.chat.botSteps.stopped()
                : undefined
            : build?.state === "unfinished"
            ? $LL.chat.botSteps.couldNotFinish({ time: time(shown.took ?? 0) })
            : shown.steps.length > 0
            ? undefined
            : shown.state === "stopped"
            ? $LL.chat.botSteps.couldNotFinish({ time: time(shown.took ?? 0) })
            : shown.thought !== undefined
            ? $LL.chat.botSteps.thoughtFor({ time: time(shown.thought) })
            : $LL.chat.botSteps.workedFor({ time: time(shown.took ?? 0) });
    /** What went wrong is coral; what the person chose, and what only stopped being updated, is not. */
    $: specialRed = !!special && !shown?.byPerson && redStop;
    $: specialFailed = !!special && !shown?.byPerson && !stale && (redStop || build?.state === "unfinished");
    $: specialGrey = !!shown?.byPerson || stale;

    let thoughtRow: BotStep | undefined;
    $: thoughtRow =
        shown && !working && shown.thought !== undefined && shown.thought >= THOUGHT_ROW_SECS && shown.steps.length > 0
            ? {
                  doing: $LL.chat.botSteps.thinking(),
                  done: $LL.chat.botSteps.thought(),
                  state: "done",
                  again: false,
                  secs: shown.thought,
              }
            : undefined;
    $: rows = shown ? (thoughtRow ? [thoughtRow, ...shown.steps] : shown.steps) : [];
    $: single = !working && !special && rows.length === 1 ? rows[0] : undefined;

    let box: HTMLElement | undefined;
    let stopping = false;
    let stopFailed = false;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    $: if (!working) settleStop();

    function settleStop() {
        clearTimeout(stopTimer);
        stopping = false;
        stopFailed = false;
    }

    function stopRefused() {
        clearTimeout(stopTimer);
        stopping = false;
        stopFailed = true;
    }

    function stop() {
        const replyId = shown?.replyId;
        if (!actions || !replyId || stopping) return;
        stopping = true;
        stopFailed = false;
        // The button stops answering: focus stays on the line it was about
        box?.focus();
        stopTimer = setTimeout(stopRefused, STOP_ANSWER_MS);
        actions.stop(replyId).catch((error) => {
            console.error(error);
            stopRefused();
        });
    }

    /** "42s", "2m 51s" in the game's language. */
    function time(secs: number): string {
        const whole = Math.max(1, Math.round(secs));
        return whole < 60
            ? $LL.chat.botSteps.timeSeconds({ s: whole })
            : $LL.chat.botSteps.timeMinutes({ m: Math.floor(whole / 60), s: whole % 60 });
    }

    let asked = false;
    function finishIt() {
        if (!actions || !card || asked) return;
        asked = true;
        const title = card.title;
        const words =
            actions.named && botName
                ? $LL.chat.botSteps.finishMessageNamed({ bot: botName, title })
                : $LL.chat.botSteps.finishMessage({ title });
        actions.say(words).catch((error) => {
            console.error(error);
            asked = false;
        });
    }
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

    onDestroy(() => {
        clearInterval(clock);
        clearTimeout(stopTimer);
    });
</script>

{#if shown}
    <div class="bot-steps" data-testid="botSteps" tabindex="-1" bind:this={box}>
        {#if working}
            <div class="bot-steps-row live" data-testid="botStepsLive">
                <svg class="bot-steps-spin" viewBox="0 0 24 24" aria-hidden="true">
                    <defs>
                        <linearGradient id="bot-steps-go" x1="0" y1="0" x2="1" y2="1">
                            <stop offset="0" stop-color="#8629fc" />
                            <stop offset="1" stop-color="#4156f6" />
                        </linearGradient>
                    </defs>
                    <circle cx="12" cy="12" r="8.5" />
                </svg>
                <span class="bot-steps-words grow">
                    <span class="bot-steps-now" aria-live="polite"><bdi>{liveWords}</bdi></span>
                    {#if current?.detail && !long}
                        <small>{current.detail}</small>
                    {/if}
                    {#if clockWords && !stopping}
                        <small class="bot-steps-clock">
                            <bdi role="timer">{clockWords}</bdi>{#if slow}<span>&nbsp;· </span><bdi
                                    >{$LL.chat.botSteps.takesMinutes()}</bdi
                                >{/if}
                        </small>
                    {/if}
                    {#if stopFailed}
                        <small class="bad" role="alert">{$LL.chat.botSteps.stopFailed()}</small>
                    {/if}
                </span>
                {#if !long && shown.steps.length > 0}
                    <span class="bot-steps-count">
                        {$LL.chat.botSteps.doneCount({ done: finished, total: shown.steps.length })}
                        {#if elapsed}<br />{elapsed}{/if}
                    </span>
                {/if}
                {#if long && mine && shown.replyId && $composerStops !== shown.replyId}
                    <button
                        type="button"
                        class="bot-steps-pill"
                        disabled={stopping}
                        data-testid="botStepsStop"
                        on:click={stop}>{$LL.chat.botSteps.stop()}</button
                    >
                {/if}
            </div>
            {#if endedWhileWorking.length > 0}
                <ol class="bot-steps-list" data-testid="botStepsEnded">
                    {#each endedWhileWorking as step, index (index)}
                        <BotStepItem {step} />
                    {/each}
                </ol>
            {/if}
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
        {:else if special && rows.length === 0}
            <div class="bot-steps-row static" data-testid="botStepsEndedOnly">
                {#if specialFailed}
                    <IconX class="bot-steps-icon bad" font-size={16} />
                {:else if specialGrey}
                    <IconMinus class="bot-steps-icon" font-size={16} />
                {:else}
                    <IconCheck class="bot-steps-icon" font-size={16} />
                {/if}
                <span class="bot-steps-words"><span><bdi>{special}</bdi></span></span>
            </div>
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
                {#if special ? specialFailed || specialRed : failed > 0 || redStop}
                    <IconX class="bot-steps-icon bad" font-size={16} />
                {:else if specialGrey}
                    <IconMinus class="bot-steps-icon" font-size={16} />
                {:else if waiting > 0}
                    <IconClock class="bot-steps-icon" font-size={16} />
                {:else if unknown > 0}
                    <IconHelpCircle class="bot-steps-icon" font-size={16} />
                {:else}
                    <IconCheck class="bot-steps-icon" font-size={16} />
                {/if}
                {#if special}
                    <span class="bot-steps-words"><span><bdi>{special}</bdi></span></span>
                {:else}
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
                {/if}
                {#if open}
                    <IconChevronUp class="bot-steps-chevron" font-size={18} />
                {:else}
                    <IconChevronDown class="bot-steps-chevron" font-size={18} />
                {/if}
            </button>
        {/if}
        {#if open && !working && (rows.length > 1 || (special && rows.length > 0))}
            <ol class="bot-steps-list" data-testid="botStepsList">
                {#each rows as step, index (index)}
                    <BotStepItem {step} />
                {/each}
            </ol>
        {/if}
        {#if card}
            {@const badge = artifactBadge(card.kind, $LL)}
            <div class="bot-build" data-testid="botStepsBuild">
                <span class="bot-build-badge" aria-hidden="true">{badge.label}</span>
                <span class="bot-build-text">
                    <span class="bot-build-name" dir="auto">{card.title}</span>
                    <span class="bot-build-sub">
                        <bdi
                            >{card.state === "building"
                                ? $LL.chat.botSteps.stillBuilding({ done: card.done, parts: card.total })
                                : $LL.chat.botSteps.notFinished({ done: card.done, parts: card.total })}</bdi
                        >
                    </span>
                </span>
            </div>
            {#if card.state === "unfinished" && !working && mine}
                <button
                    type="button"
                    class="bot-steps-pill start"
                    disabled={asked}
                    data-testid="botStepsFinish"
                    on:click={finishIt}>{$LL.chat.botSteps.finishIt()}</button
                >
            {/if}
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
    .bot-steps :global(.bot-steps-words.grow) {
        flex: 1;
    }
    .bot-steps :global(.bot-steps-words small.bot-steps-clock) {
        color: rgb(255 255 255 / 0.6);
        font-variant-numeric: tabular-nums;
    }
    .bot-steps:focus {
        outline: none;
    }
    .bot-steps:focus-visible {
        outline: 2px solid #c4b5fd;
        border-radius: 8px;
    }
    .bot-steps-pill {
        all: unset;
        box-sizing: border-box;
        flex: none;
        min-height: 44px;
        padding: 0 16px;
        display: inline-flex;
        align-items: center;
        border-radius: 999px;
        background: rgb(255 255 255 / 0.1);
        color: white;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
    }
    .bot-steps-pill.start {
        justify-self: start;
        margin-top: 6px;
    }
    .bot-steps-pill:hover {
        background: rgb(255 255 255 / 0.16);
    }
    .bot-steps-pill:focus-visible {
        outline: 2px solid #c4b5fd;
        outline-offset: 2px;
    }
    .bot-steps-pill:disabled {
        opacity: 0.5;
        cursor: default;
    }
    /* The artifact card's look, for a file that can't be opened yet: grey badge, no tap */
    .bot-build {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 230px;
        min-height: 56px;
        box-sizing: border-box;
        padding: 8px;
        border-radius: 8px;
        background: #14121e;
        margin-top: 2px;
    }
    .bot-build-badge {
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: 8px;
        display: grid;
        place-items: center;
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 0.04em;
        color: white;
        background: #5b6b82;
    }
    .bot-build-text {
        display: flex;
        flex-direction: column;
        min-width: 0;
    }
    .bot-build-name {
        font-size: 14px;
        line-height: 20px;
        color: rgb(255 255 255 / 0.9);
        overflow-wrap: anywhere;
    }
    .bot-build-sub {
        font-size: 12px;
        line-height: 16px;
        color: rgb(255 255 255 / 0.6);
        margin-top: 2px;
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
