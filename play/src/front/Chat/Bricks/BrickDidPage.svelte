<script lang="ts">
    import { onMount } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import PanelHeader from "../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { showInBrickChat } from "./BrickChat";
    import { brickDidList, sayRun, sayRunDay, type DidRun } from "./BrickDid";
    import {
        IconAlertCircle,
        IconBell,
        IconCalendarRepeat,
        IconChevronDown,
        IconRadar,
        IconTargetArrow,
    } from "@wa-icons";
    import "./BrickGroups.css";

    /**
     * "Everything Brick did" (game #2002, mock t-5-closed): every run this Brick made by itself for its owner, newest
     * first, failed runs and quiet checks included. Opened from the row under Done on its Goals and tasks. Only reads:
     * nothing here changes a goal; that is on its Goals and tasks.
     */
    export let botId: string;
    export let name: string;
    export let onBack: () => void;

    const list = brickDidList(botId);
    const { runs, state, more, loadingMore } = list;

    onMount(() => {
        list.load().catch((error) => console.error(error));
    });

    function showMore() {
        list.loadMore()
            .then((read) => {
                if (!read) warningMessageStore.addWarningMessage($LL.chat.brick.goals.didLoadFailed({ name }));
            })
            .catch((error) => console.error(error));
    }

    // What ran, by its kind; a run that did not work says so first
    const KIND_ICONS = { reminder: IconBell, schedule: IconCalendarRepeat, watch: IconRadar, goal: IconTargetArrow };
    const iconOf = (run: DidRun) => (run.state === "failed" ? IconAlertCircle : KIND_ICONS[run.kind]);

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
        {onBack}
        backLabel={$LL.chat.brick.goals.didBack({ name })}
        canHide={false}
    />
    <div class="body bkg">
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
            <p class="bkg-lead lead" data-testid="brickDidLead">{$LL.chat.brick.goals.didLead({ name })}</p>
            {#each $runs as run, index (run.runId)}
                {@const day = sayRunDay(run, Date.now(), $LL, $locale)}
                {#if index === 0 || day !== sayRunDay($runs[index - 1], Date.now(), $LL, $locale)}
                    <div class="bkg-cap day" data-testid="brickDidDay">{day}</div>
                {/if}
                <details data-testid="brickDidRun" data-state={run.state}>
                    <summary class="bkg-tap">
                        <span class="bkg-ico" class:bad={run.state === "failed"}>
                            <svelte:component this={iconOf(run)} font-size="20" />
                        </span>
                        <span class="bkg-mtx">
                            <span class="bkg-t"
                                ><bdi>{run.title ?? $LL.chat.brick.goals.didTitles[run.kind]()}</bdi></span
                            >
                            <span class="bkg-cn" class:bad={run.state === "failed"}
                                >{sayRun(run, Date.now(), $LL, $locale)}</span
                            >
                        </span>
                        <IconChevronDown font-size="18" />
                    </summary>
                    <div class="report select-text">
                        {#if run.result}
                            <div class="label">
                                {run.state === "failed"
                                    ? $LL.chat.brick.goals.didReason()
                                    : $LL.chat.brick.goals.didResult()}
                            </div>
                            <div dir="auto">{run.result}</div>
                        {/if}
                        {#if run.words}
                            <div class="label">{$LL.chat.brick.goals.didTask()}</div>
                            <div dir="auto">{run.words}</div>
                        {:else if !run.result}
                            <div>{$LL.chat.brick.goals.didNoDetails()}</div>
                        {/if}
                        {#if run.eventId !== null}
                            <div class="see">
                                <PageButton testId="brickDidSeeInChat" on:click={() => seeInChat(run)}
                                    >{$LL.chat.brick.goals.didSeeInChat()}</PageButton
                                >
                            </div>
                        {/if}
                    </div>
                </details>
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
    /* The list scrolls. Never shrink an entry below the height of its text to fit the column. */
    details {
        flex: none;
        min-width: 0;
        overflow-wrap: anywhere;
        border-radius: 14px;
    }
    summary {
        cursor: pointer;
        list-style: none;
    }
    summary::-webkit-details-marker {
        display: none;
    }
    summary:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: -2px;
    }
    details:not([open]) .bkg-t {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }
    details[open] {
        background: rgba(255, 255, 255, 0.05);
    }
    details[open] summary > :global(svg) {
        transform: rotate(180deg);
    }
    .report {
        padding: 0 14px 14px;
        font-size: 14px;
        line-height: 1.45;
    }
    .label {
        padding-block: 10px 4px;
        font-size: 12.5px;
        font-weight: 600;
        color: #c4b5fd;
    }
    .report [dir="auto"] {
        white-space: pre-wrap;
        text-align: start;
    }
    .lead {
        margin: 0;
        padding: 0 8px;
    }
    .day {
        flex: none;
        padding-inline: 8px;
    }
    .bkg-ico.bad {
        color: #fcd34d;
    }
    .bkg-cn.bad {
        color: rgba(252, 211, 77, 0.9);
    }
    .see {
        padding-top: 12px;
    }
</style>
