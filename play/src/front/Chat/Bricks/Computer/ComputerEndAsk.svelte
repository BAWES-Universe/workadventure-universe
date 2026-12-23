<script lang="ts">
    // The question asked before something ends (the approved steering mock): Stop that would end several jobs names each, with Keep
    // them or Stop all; Cancel of a job that has run names it back first. It reads the computer as it is now, so a job that ended
    // meanwhile is not asked about, and a question with nothing left to ask goes away by itself.
    // Once Stop all is tapped the sheet never goes blank (#2252): it says "Stopping…" while the request is out, closes by itself as soon as the
    // jobs are gone (Orbit's answer, or a read of the computer that finds them gone), and when it cannot be confirmed it says so with a way to check again.
    import { onDestroy } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { brickComputerJobAction, brickComputers } from "./BrickComputerStore";
    import {
        endQuestion,
        holdsComputer,
        isPaused,
        jobsStopEnds,
        type EndQuestion,
        type EndWhat,
    } from "./BrickComputer";
    import { jobTitle, refusalWords } from "./ComputerJobWords";
    import { checkStopped, stopJobs, stopTroubleWords, type StopResult } from "./EndComputerJobs";
    import type { BrickRef } from "./BrickScreenStore";
    import { screenShared } from "./JobOnScreen";
    import { IconLoader2 } from "@wa-icons";

    export let brick: BrickRef;
    export let what: EndWhat;
    /** Called once the question is over: `ended` is true when something was stopped or cancelled, false when kept. */
    export let onDone: (ended: boolean) => void;

    /** A request (or a check of the computer) is on its way: nothing else is sent until it is over. */
    let busy = false;
    let done = false;
    /** Set when this question goes away (the sheet was closed): an answer that comes after that is told as a notice, never into a sheet that is not there. */
    let gone = false;
    onDestroy(() => {
        gone = true;
    });
    /** asking: the question; stopping / checking: a request or a read is on its way; trouble: the Stop could not be confirmed. */
    let phase: "asking" | "stopping" | "checking" | "trouble" = "asking";
    let trouble: "going" | "unknown" = "unknown";
    /** The jobs this question named: what a check of the computer looks for. */
    let named: string[] = [];
    /** The question ends once, whatever ends it: an answer, a tap, or the jobs going away meanwhile. */
    function finish(ended: boolean) {
        if (done) return;
        done = true;
        onDone(ended);
    }

    $: view = $brickComputers.get(brick.id);
    $: asked = endQuestion(view, what);
    /** What was asked, kept while the request is out: the jobs going away from the page must not blank the sheet before the answer. */
    let shown: EndQuestion | null = null;
    $: if (asked) shown = asked;
    // Which of the jobs this question named are still on the computer. A Stop that was tapped is confirmed only when none of them is left: the question
    // vanishing at one job (the other ended by itself) must never close it as stopped while the last one still runs
    $: remaining = view ? jobsStopEnds(view).filter((each) => named.includes(each.id)) : [];
    $: tried = busy || phase !== "asking";
    // Nothing left to ask about: the question goes away by itself
    $: if (view && !asked && !tried) finish(false);
    // A Stop or Cancel that was tapped is confirmed by the jobs it named being gone, whatever else is on the computer now (new jobs began meanwhile and may
    // still ask their own question): independent of whether a question is still being asked
    $: if (view && tried && named.length > 0 && remaining.length === 0) finish(true);
    $: stopping = "stop" in what;
    // Asked from the status pill (`askOne`), no job is named while the person shares their screen
    $: unnamed = "stop" in what && what.askOne === true && $screenShared;

    function troubleLine(why: "going" | "unknown"): string {
        return why === "going"
            ? $LL.chat.brick.computer.stopGoingLine()
            : $LL.chat.brick.computer.stopUnsureLine({ name: brick.name });
    }

    /** Stop all (and Stop again): one request for the jobs the person saw. */
    function stopThem(ids: string[]) {
        if (busy) return;
        busy = true;
        phase = "stopping";
        named = ids;
        stopJobs(brick.id, ids)
            .then((result) => settled(result))
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }

    /** Check again: read the computer; the jobs gone means it stopped. */
    function checkAgain() {
        if (busy) return;
        busy = true;
        phase = "checking";
        checkStopped(brick.id, named)
            .then((result) => settled(result))
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }

    function settled(result: StopResult) {
        if (result === "stopped") {
            finish(true);
            return;
        }
        // The sheet was closed while the request was out: the person hears it as a notice
        if (gone) {
            if (!done) warningMessageStore.addWarningMessage(stopTroubleWords($LL, result));
            return;
        }
        if (done) return;
        trouble = result;
        // The request is over: Check again is drawn enabled, so the keyboard can land on it (a disabled button takes no focus)
        busy = false;
        phase = "trouble";
    }

    function run(call: () => Promise<boolean | string | null>, ended: boolean, ids: string[]) {
        if (busy) return;
        busy = true;
        named = ids;
        call()
            .then((outcome) => {
                if (outcome === true) {
                    finish(ended);
                    return;
                }
                if (typeof outcome === "string") warningMessageStore.addWarningMessage(outcome);
                else if (outcome === false) warningMessageStore.addWarningMessage($LL.chat.brick.computer.failed());
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }

    const cancel = async (jobId: string): Promise<true | string | null> => {
        const answer = await brickComputerJobAction(brick.id, jobId, "cancel");
        return answer.ok ? true : refusalWords($LL, answer.why);
    };

    function end() {
        if (busy) return;
        if (stopping) {
            // The jobs this question named go with the Stop: Orbit ends those, never one that began since (GPT's seventh note D2). Stop again names
            // only the ones still there
            const ids =
                phase === "trouble"
                    ? remaining.map((each) => each.id)
                    : asked?.kind === "all"
                    ? asked.jobs.map((each) => each.id)
                    : asked?.kind === "stop"
                    ? [asked.job.id]
                    : [];
            if (ids.length > 0) stopThem(ids);
        } else if (asked?.kind === "one") {
            const jobId = asked.job.id;
            run(() => cancel(jobId), true, [jobId]);
        }
    }

    /** Puts the keyboard on the button the person needs next when a state appears. */
    function focusFirst(node: HTMLElement) {
        node.focus();
    }
</script>

{#if shown}
    <div
        class="ea"
        role="alertdialog"
        aria-labelledby="computer-end-ask"
        aria-busy={phase === "stopping" || phase === "checking"}
        data-testid="computerEndAsk"
    >
        {#if phase === "stopping" || phase === "checking"}
            <!-- The request is out: the sheet says so instead of going blank, and sends nothing more -->
            <div class="ea-wait" role="status" tabindex="-1" use:focusFirst data-testid="computerEndAskWorking">
                <span class="ea-spin"><IconLoader2 font-size="22" /></span>
                <h2 id="computer-end-ask" class="ea-title ea-title-wait">
                    {phase === "stopping" ? $LL.chat.brick.computer.stopping() : $LL.chat.brick.computer.checking()}
                </h2>
            </div>
            {#if phase === "stopping"}
                <p class="ea-line">{$LL.chat.brick.computer.stoppingLine({ name: brick.name })}</p>
            {/if}
        {:else if phase === "trouble"}
            <h2 id="computer-end-ask" class="ea-title" data-testid="computerEndAskTrouble">
                {trouble === "going"
                    ? $LL.chat.brick.computer.stopGoingTitle()
                    : $LL.chat.brick.computer.stopUnsureTitle()}
            </h2>
            <p class="ea-line" role="alert">{troubleLine(trouble)}</p>
            <div class="ea-btns">
                <button
                    type="button"
                    class="ea-btn"
                    disabled={busy}
                    data-testid="computerEndAskCheck"
                    use:focusFirst
                    on:click={checkAgain}>{$LL.chat.brick.computer.checkAgain()}</button
                >
                <button
                    type="button"
                    class="ea-btn coral"
                    disabled={busy || remaining.length === 0}
                    data-testid="computerEndAskEnd"
                    on:click={end}>{$LL.chat.brick.computer.stopAgain()}</button
                >
            </div>
        {:else if shown.kind === "all"}
            <h2 id="computer-end-ask" class="ea-title">
                {$LL.chat.brick.computer.askStopAll({ count: shown.jobs.length })}
            </h2>
            <ul class="ea-lines">
                {#each shown.jobs as job (job.id)}
                    <li hidden={unnamed}>
                        {holdsComputer(job)
                            ? $LL.chat.brick.computer.askStopsNow({ title: jobTitle($LL, job) })
                            : isPaused(job)
                            ? $LL.chat.brick.computer.askEndsTooPaused({ title: jobTitle($LL, job) })
                            : $LL.chat.brick.computer.askEndsTooWaiting({ title: jobTitle($LL, job) })}
                    </li>
                {/each}
                <li>{$LL.chat.brick.computer.askFilesKept()}</li>
            </ul>
            <p class="ea-note">{$LL.chat.brick.computer.askJustOne({ name: brick.name })}</p>
            <div class="ea-btns">
                <button
                    type="button"
                    class="ea-btn"
                    disabled={busy}
                    data-testid="computerEndAskKeep"
                    on:click={() => finish(false)}>{$LL.chat.brick.computer.keepThem()}</button
                >
                <button
                    type="button"
                    class="ea-btn coral"
                    disabled={busy}
                    data-testid="computerEndAskEnd"
                    on:click={end}>{$LL.chat.brick.computer.stopAll({ count: shown.jobs.length })}</button
                >
            </div>
        {:else if shown.kind === "stop"}
            <h2 id="computer-end-ask" class="ea-title">
                {unnamed || !shown.job.title
                    ? $LL.chat.brickJob.stopAskUnnamed()
                    : $LL.chat.brickJob.stopAsk({ title: shown.job.title })}
            </h2>
            <p class="ea-line">{$LL.chat.brickJob.stopAskLine()}</p>
            <div class="ea-btns">
                <button
                    type="button"
                    class="ea-btn"
                    disabled={busy}
                    data-testid="computerEndAskKeep"
                    on:click={() => finish(false)}>{$LL.chat.brickJob.keepIt()}</button
                >
                <button
                    type="button"
                    class="ea-btn coral"
                    disabled={busy}
                    data-testid="computerEndAskEnd"
                    on:click={end}>{$LL.chat.brickJob.stop()}</button
                >
            </div>
        {:else}
            <h2 id="computer-end-ask" class="ea-title">
                {$LL.chat.brick.computer.askCancelOne({ title: jobTitle($LL, shown.job) })}
            </h2>
            <p class="ea-line">{$LL.chat.brick.computer.askEndsHere()}</p>
            <div class="ea-btns">
                <button
                    type="button"
                    class="ea-btn"
                    disabled={busy}
                    data-testid="computerEndAskKeep"
                    on:click={() => finish(false)}>{$LL.chat.brick.computer.keepIt()}</button
                >
                <button
                    type="button"
                    class="ea-btn coral"
                    disabled={busy}
                    data-testid="computerEndAskEnd"
                    on:click={end}>{$LL.chat.brick.computer.cancelJob()}</button
                >
            </div>
        {/if}
    </div>
{/if}

<style>
    .ea {
        display: flex;
        flex-direction: column;
        gap: 12px;
    }
    .ea-title {
        margin: 0;
        font-family: inherit;
        text-transform: none;
        letter-spacing: normal;
        padding-inline-end: 40px;
        font-size: 1.25rem;
        line-height: 1.2;
        font-weight: 800;
        overflow-wrap: anywhere;
    }
    .ea-lines {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin: 0;
        padding-inline-start: 20px;
        font-size: 14px;
        line-height: 1.4;
        list-style: disc;
    }
    .ea-line {
        margin: 0;
        font-size: 14px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.85);
    }
    .ea-note {
        margin: 0;
        font-size: 13px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
    .ea-btns {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 10px;
        margin-top: 4px;
    }
    .ea-btn {
        height: 44px;
        margin: 0;
        padding: 0 18px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .ea-btn.coral {
        background: #e8664f;
    }
    .ea-wait {
        display: flex;
        align-items: center;
        gap: 10px;
        padding-inline-end: 40px;
    }
    /* The status holds the keyboard while the request is out (the button that was tapped is gone): it is not something to press, so it shows no ring */
    .ea-wait:focus {
        outline: none;
    }
    .ea-title-wait {
        padding-inline-end: 0;
    }
    .ea-spin {
        flex: none;
        display: grid;
        place-items: center;
        color: #a78bfa;
        animation: ea-turn 1.4s linear infinite;
    }
    @keyframes ea-turn {
        to {
            transform: rotate(360deg);
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .ea-spin {
            animation: none;
        }
    }
    .ea-btn:disabled {
        opacity: 0.6;
    }
</style>
