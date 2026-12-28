<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import PanelHeader from "../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { showInBrickChat } from "./BrickChat";
    import {
        brickDidList,
        runMoreTask,
        runOpens,
        runShortLine,
        runStatus,
        runTitle,
        sayRunFacts,
        type DidRun,
    } from "./BrickDid";
    import DidReport from "./DidReport.svelte";
    import {
        IconAlertTriangle,
        IconCheck,
        IconChevronRight,
        IconCircleCheck,
        IconClock,
        IconCopy,
        IconLoader,
        IconMessage,
    } from "@wa-icons";
    import "./BrickGroups.css";

    /**
     * "Everything Brick did" (game #2002; layout approved 23 Dec): every run this Brick made by itself for its owner,
     * newest first, failed runs and quiet checks included. A row says how it ended, the task's first line, a short line
     * of the result and when; a tap opens the full report, and Back returns to the same row. Only reads: nothing here
     * changes a goal; that is on its Goals and tasks.
     */
    export let botId: string;
    export let name: string;
    export let onBack: () => void;

    const list = brickDidList(botId);
    const { runs, state, more, loadingMore } = list;

    let openRun: DidRun | null = null;
    let listBody: HTMLDivElement;
    let listScroll = 0;
    let copied = false;
    let copiedTimer: ReturnType<typeof setTimeout> | undefined;

    onMount(() => {
        list.load().catch((error) => console.error(error));
    });
    onDestroy(() => clearTimeout(copiedTimer));

    function showMore() {
        list.loadMore()
            .then((read) => {
                if (!read) warningMessageStore.addWarningMessage($LL.chat.brick.goals.didLoadFailed({ name }));
            })
            .catch((error) => console.error(error));
    }

    function open(run: DidRun) {
        // The list is put away while a report shows, so where it was scrolled to is kept by hand
        listScroll = listBody.scrollTop;
        copied = false;
        openRun = run;
    }

    async function close() {
        const from = openRun?.runId;
        openRun = null;
        await tick();
        listBody.scrollTop = listScroll;
        const rows = Array.from(listBody.querySelectorAll<HTMLElement>("[data-run]"));
        rows.find((row) => row.dataset.run === from)?.focus({ preventScroll: true });
    }

    async function copy(words: string) {
        const from = openRun?.runId;
        try {
            await navigator.clipboard.writeText(words);
            // Another report may show by now: "Copied" is about the one it was tapped on
            if (openRun?.runId !== from) return;
            copied = true;
            clearTimeout(copiedTimer);
            copiedTimer = setTimeout(() => (copied = false), 2000);
        } catch (error) {
            console.warn("Could not copy a report", error);
            warningMessageStore.addWarningMessage($LL.chat.brick.goals.didCopyFailed());
        }
    }

    // A row's picture says how the run ended
    function iconOf(run: DidRun) {
        if (run.state === "failed") return IconAlertTriangle;
        if (run.state === "claimed") return IconLoader;
        if (run.outcome === "spoke") return IconMessage;
        if (run.outcome === "waiting") return IconClock;
        return IconCircleCheck;
    }

    function seeInChat(run: DidRun) {
        const eventId = run.eventId;
        if (eventId === null) return;
        showInBrickChat(botId, eventId)
            .then((found) => {
                if (!found) warningMessageStore.addWarningMessage($LL.chat.brick.goals.didNotInChat());
            })
            .catch((error) => console.error(error));
    }
</script>

<div class="dp flex h-full min-h-0 flex-col" data-testid="brickDidPage">
    <PanelHeader
        title={$LL.chat.brick.goals.didRow({ name })}
        onBack={openRun ? close : onBack}
        backLabel={openRun ? $LL.chat.brick.goals.didBackToList() : $LL.chat.brick.goals.didBack({ name })}
        canHide={false}
    />
    {#if openRun}
        {@const status = runStatus(openRun, $LL)}
        {@const task = runMoreTask(openRun, $LL)}
        <div class="body opened select-text" data-testid="brickDidReport">
            <div class="head">
                <div class="headline">
                    <h2 class="title" dir="auto">{runTitle(openRun, $LL)}</h2>
                    <div class="meta">
                        <span class="status {status.tone}">{status.words}</span>
                        <span> · {sayRunFacts(openRun, Date.now(), $LL, $locale, true)}</span>
                    </div>
                </div>
                {#if openRun.result}
                    <button
                        type="button"
                        class="copy"
                        data-testid="brickDidCopy"
                        on:click={() => openRun?.result && copy(openRun.result)}
                    >
                        {#if copied}<IconCheck font-size="16" />{:else}<IconCopy font-size="16" />{/if}
                        <span aria-live="polite"
                            >{copied ? $LL.chat.brick.goals.didCopied() : $LL.chat.brick.goals.didCopy()}</span
                        >
                    </button>
                {/if}
            </div>
            {#if openRun.state === "failed" && openRun.result}
                <div class="label">{$LL.chat.brick.goals.didReason()}</div>
                <div class="words" dir="auto">{openRun.result}</div>
            {:else if openRun.result}
                {#key openRun.runId}
                    <DidReport body={openRun.result} {name} />
                {/key}
            {/if}
            {#if task}
                <div class="label">{$LL.chat.brick.goals.didTask()}</div>
                <div class="words" dir="auto">{task}</div>
            {/if}
            {#if openRun.eventId !== null}
                <div class="see">
                    <PageButton testId="brickDidSeeInChat" on:click={() => openRun && seeInChat(openRun)}
                        >{$LL.chat.brick.goals.didSeeInChat()}</PageButton
                    >
                </div>
            {/if}
        </div>
    {/if}
    <div class="body bkg" bind:this={listBody} style:display={openRun ? "none" : null}>
        {#if $state === "failed"}
            <div class="bkg-retry">
                <p class="bkg-lead" data-testid="brickDidFailed">{$LL.chat.brick.goals.didLoadFailed({ name })}</p>
                <PageButton testId="brickDidRetry" on:click={() => list.load()}
                    >{$LL.chat.brick.goals.retry()}</PageButton
                >
            </div>
        {:else if $state === "loading"}
            <p class="bkg-lead" data-testid="brickDidLoading">{$LL.chat.brick.loading()}</p>
        {:else if $runs.length === 0}
            <p class="bkg-lead" data-testid="brickDidNone">{$LL.chat.brick.goals.didNone({ name })}</p>
        {:else}
            {#each $runs as run (run.runId)}
                {@const status = runStatus(run, $LL)}
                {@const line = runShortLine(run)}
                {@const opens = runOpens(run, $LL)}
                <!-- A button when it opens something, else a plain row, on which the click does nothing -->
                <!-- svelte-ignore a11y-no-static-element-interactions -->
                <svelte:element
                    this={opens ? "button" : "div"}
                    type={opens ? "button" : undefined}
                    class="bkg-tap row"
                    data-testid="brickDidRun"
                    data-run={run.runId}
                    data-state={run.state}
                    on:click={() => opens && open(run)}
                >
                    <span class="bkg-ico {status.tone}">
                        <svelte:component this={iconOf(run)} font-size="20" />
                    </span>
                    <span class="bkg-mtx">
                        <span class="bkg-t clamp" dir="auto">{runTitle(run, $LL)}</span>
                        {#if line}<span class="line clamp" dir="auto">{line}</span>{/if}
                        <span class="bkg-cn">
                            <span class="status {status.tone}">{status.words}</span>
                            · {sayRunFacts(run, Date.now(), $LL, $locale)}
                        </span>
                    </span>
                    {#if opens}
                        <span class="chevron rtl:rotate-180"><IconChevronRight font-size="18" /></span>
                    {/if}
                </svelte:element>
            {/each}
        {/if}
        <!-- Older runs are reached from here even when the first page held none that could be read -->
        {#if $more && $state === "ready"}
            <button
                type="button"
                class="bkg-tap"
                data-testid="brickDidMore"
                disabled={$loadingMore}
                on:click={showMore}
            >
                <span class="bkg-mtx"><span class="bkg-t">{$LL.chat.brick.goals.didMore()}</span></span>
            </button>
        {/if}
    </div>
</div>

<style>
    .dp {
        box-sizing: border-box;
        gap: 10px;
        padding: 12px 14px 14px;
        color: #fff;
    }
    .body {
        min-height: 0;
        overflow-y: auto;
        padding: 0;
    }
    .row {
        align-items: flex-start;
        overflow-wrap: anywhere;
        padding-block: 10px;
    }
    .row .bkg-ico {
        margin-top: 2px;
    }
    .clamp {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
        text-align: start;
    }
    .line {
        font-size: 12.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.86);
    }
    .chevron {
        align-self: center;
        display: inline-flex;
        color: rgba(244, 242, 250, 0.64);
    }
    .status {
        font-weight: 600;
    }
    .status.plain {
        color: inherit;
    }
    .told {
        color: #c4b5fd;
    }
    .needs {
        color: #fcd34d;
    }
    .failed {
        color: #fca5a5;
    }
    .bkg-ico.plain {
        color: rgba(244, 242, 250, 0.64);
    }
    .opened {
        flex: 1;
        padding: 0 8px;
    }
    .head {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding-bottom: 12px;
        margin-bottom: 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.12);
    }
    .headline {
        flex: 1;
        min-width: 0;
    }
    .title {
        margin: 0 0 4px;
        font-size: 17px;
        font-weight: 700;
        line-height: 1.3;
        /* The task's own words, not a heading of ours: the game's headings are capitals */
        text-transform: none;
        overflow-wrap: anywhere;
        text-align: start;
    }
    .meta {
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.64);
    }
    .copy {
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 6px;
        min-height: 36px;
        padding-inline: 12px;
        border: 0;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
    }
    .copy:focus-visible {
        outline: 2px solid #a78bfa;
    }
    .label {
        padding-block: 14px 4px;
        font-size: 12.5px;
        font-weight: 600;
        color: #c4b5fd;
    }
    .words {
        font-size: 14px;
        line-height: 1.45;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        text-align: start;
    }
    .see {
        padding-top: 16px;
    }
</style>
