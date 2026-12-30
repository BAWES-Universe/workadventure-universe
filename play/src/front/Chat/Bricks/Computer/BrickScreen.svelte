<script lang="ts">
    // A Brick's computer screen, opened from Watch (game #2000). You see what it is doing, can stop it, or take over the
    // mouse and keyboard and hand back. In control, Brick names what it is ready to put in and where, and one tap fills in
    // exactly that; paying and submitting are always yours. Watching only looks: it never wakes a computer, and a computer
    // that is resting has no screen to show.
    import { onDestroy, onMount } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import PanelHeader from "../../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import {
        brickComputerAction,
        brickComputers,
        brickTakeOver,
        followBrickComputer,
        followJobActivity,
        jobActivities,
        jobBackgrounds,
        jobBackgroundAts,
        jobBackgroundSteps,
        loadBrickComputer,
    } from "./BrickComputerStore";
    import {
        canWatch,
        holdsComputer,
        jobsStopEnds,
        latestStepOf,
        personHasScreen,
        sentenceStart,
    } from "./BrickComputer";
    import { checkStopped, stopTroubleWords } from "./EndComputerJobs";
    import { askToEnd } from "./OpenComputerJobs";
    import type { BrickRef } from "./BrickScreenStore";
    import BrickScreenView from "./BrickScreenView.svelte";
    import {
        IconAlertTriangle,
        IconCircleCheck,
        IconClock,
        IconDeviceDesktopAnalytics,
        IconHandFinger,
        IconId,
        IconLoader2,
    } from "@wa-icons";

    export let brick: BrickRef;
    export let onClose: () => void;

    $: view = $brickComputers.get(brick.id);
    $: job = view?.job ?? null;
    // The honest check before a take over: while Orbit asks (a program is still running) or restarts the computer, the person is still watching
    $: check = view?.check ?? null;
    $: inControl = personHasScreen(view);
    // In control with a program still running (the person chose to take over anyway): said in the header and above the buttons until they hand back
    $: runningHeld = inControl && check?.state === "running";
    $: watching = canWatch(view);
    $: lastStep = job?.waitingFor === "pay" || job?.waitingFor === "submit";

    let busy = false;
    // What the tap that is on its way is: its button says so while it goes ("Getting it ready…"), and a restart shows the screen as restarting at once
    let acting: "take-over" | "anyway" | "restart" | "stop" | null = null;
    // "Not now" on the block: back to watching, the job keeps waiting for the person. The block comes back with the next tap of Take over
    let dismissedFor: string | undefined;
    $: restarting = check?.state === "restarting" || acting === "restart";
    $: blocked = check?.state === "blocked" && !restarting;
    $: if (!blocked || job?.id !== dismissedFor) dismissedFor = undefined;
    $: showBlock = blocked && !dismissedFor;
    // Set when this screen goes away: what an action of it answers after that is nobody's to close or change
    let gone = false;
    onDestroy(() => {
        gone = true;
    });
    // The person tapped "Fill in my details" for what Brick named: once Brick has put it in, the tray says so
    let filledFor: string | undefined;
    // Each new request for details is a round: the first sight of it, or the same words seen again after a gap, or other
    // words. A tap covers the round it was made in, so the next request needs its own tap, even when a read missed the gap
    // between them or the answer to the tap came after it.
    let tappedRound = 0;
    let round = 0;
    let lastKey = "";
    $: readyKey = job?.ready ? `${job.id}\n${job.ready.what}\n${job.ready.where}` : "";
    function noteReady(key: string) {
        if (key && key !== lastKey) round += 1;
        lastKey = key;
    }
    $: noteReady(readyKey);
    $: if (filledFor && (filledFor !== job?.id || (readyKey && tappedRound !== round))) filledFor = undefined;

    // Background activity (game #2170, mock approved 16 Dec): while the job runs and the person only watches, Orbit's Activity says whether the step in hand has
    // no browser page to show (commands, installs, long runs). Then the screen, which would be a blank tab, is covered by the last step the computer reported and
    // when, or by "No current progress." when it reported none. Orbit not saying (an older Orbit or runner) leaves the screen as it always was.
    $: followedJob = watching && !inControl && job?.status === "running" ? job.id : undefined;
    let activityFor: string | undefined;
    let stopActivity: (() => void) | undefined;
    function followActivityOf(jobId: string | undefined) {
        if (jobId === activityFor) return;
        stopActivity?.();
        stopActivity = undefined;
        activityFor = jobId;
        if (jobId) stopActivity = followJobActivity(brick.id, jobId);
    }
    $: followActivityOf(followedJob);
    onDestroy(() => stopActivity?.());
    $: background = followedJob !== undefined && $jobBackgrounds.get(followedJob) === true;
    $: latest = followedJob ? latestStepOf($jobActivities.get(followedJob)) : undefined;
    function timeOf(at: string | null | undefined): string {
        if (!at) return "";
        const when = new Date(at);
        return Number.isNaN(when.getTime())
            ? ""
            : when.toLocaleTimeString($locale || undefined, { hour: "numeric", minute: "2-digit" });
    }
    // The step of the last report, from the same Orbit row as its time: a step line that is late, or never came, cannot pair this time with the step before
    $: latestStep = (followedJob ? $jobBackgroundSteps.get(followedJob) : undefined) ?? latest?.label;
    // The last report, not the last new step: the same terminal step again adds no step, so its own time can be older
    $: latestTime = timeOf((followedJob ? $jobBackgroundAts.get(followedJob) : undefined) ?? latest?.at);

    // The computer's own page opens the screen (see BrickScreenView); this page only follows what the job is doing
    onMount(() => followBrickComputer(brick.id));

    // Take over, take over anyway, or restart first: Orbit asks the person when something is still running, which is no failure
    function takeOverAction(how: "take-over" | "take-over-anyway" | "restart") {
        if (busy) return;
        // Repeating Take over while the screen is returning can take it right back after the return.
        // Refresh the view only. A later, deliberate tap on a settled screen can request control.
        if (how === "take-over" && view?.screenChangingHands) {
            void loadBrickComputer(brick.id);
            return;
        }
        busy = true;
        acting = how === "take-over" ? "take-over" : how === "restart" ? "restart" : "anyway";
        dismissedFor = undefined;
        const brickAtTap = brick.id;
        void brickTakeOver(brick.id, how)
            .then((result) => {
                if (result === "failed") warningMessageStore.addWarningMessage($LL.chat.brick.computer.failed());
                else if (result === "not-ready")
                    warningMessageStore.addWarningMessage($LL.chat.brick.computer.notReady());
                else if (result === "shared")
                    warningMessageStore.addWarningMessage($LL.chat.brick.computer.takeOverShared({ name: brick.name }));
                if (gone || brick.id !== brickAtTap) return;
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
                acting = null;
            });
    }

    // A Stop that is on its way (#2252): the screen says so ("Stopping…") instead of going blank when the job ends under it
    $: stopping = acting === "stop";
    // A Stop that could not be confirmed: the screen stays, says why, and offers to check again. Cleared by the next Stop or a check that finds it stopped
    let stopTrouble: "going" | "unknown" | null = null;
    let checking = false;
    // The jobs the Stop was for, as the person saw them at the tap: what a check looks for
    let stopNamed: string[] = [];
    // Closes once, whichever way it is found out that the jobs are gone (the answer to the tap, a read of the computer, or a check)
    let closed = false;
    function closeStopped(brickAtTap: string) {
        if (closed || gone || brick.id !== brickAtTap) return;
        closed = true;
        onClose();
    }
    // The jobs went while a Stop was on its way, or while its trouble is shown: that is the confirmation, so the screen closes without another tap
    // Judged on the jobs the tap named: other jobs that began since may still run, and they were never part of this Stop
    $: namedLeft = view ? jobsStopEnds(view).filter((each) => stopNamed.includes(each.id)).length : -1;
    $: if (
        (stopping || stopTrouble) &&
        view &&
        (stopNamed.length > 0 ? namedLeft === 0 : jobsStopEnds(view).length === 0)
    )
        closeStopped(brick.id);

    // Counts the Stops tapped on this screen: a check that was started for an earlier Stop says nothing about a newer one
    let stopRun = 0;
    function checkAgain() {
        if (checking) return;
        const brickAtTap = brick.id;
        const runAtTap = stopRun;
        checking = true;
        void checkStopped(brickAtTap, stopNamed)
            .then((result) => {
                if (gone || brick.id !== brickAtTap || runAtTap !== stopRun) return;
                if (result === "stopped") closeStopped(brickAtTap);
                else stopTrouble = result;
            })
            .catch((error) => console.error(error))
            .finally(() => {
                checking = false;
            });
    }

    function act(action: "stop" | "hand-back" | "fill-details") {
        if (busy) return;
        // Stop ends every job on the computer (asking first when that is several): the screen closes once something has ended
        if (action === "stop") {
            const brickAtTap = brick.id;
            // Pending until the request is over, whatever came of it (a question hands the next tap to its sheet): a second tap never sends a second Stop
            busy = true;
            acting = "stop";
            stopRun += 1;
            closed = false;
            stopTrouble = null;
            stopNamed = jobsStopEnds(view).map((each) => each.id);
            // What a Stop (or the sheet it opened, or a check from that sheet) answers later belongs to this tap only: after another tap it says nothing
            const runAtTap = stopRun;
            void askToEnd(
                brick,
                { stop: true },
                () => {
                    if (runAtTap === stopRun) closeStopped(brickAtTap);
                },
                (why) => {
                    // Watch already found the jobs gone and closed: the Stop that came to nothing afterwards has nothing left to tell
                    if (closed) return;
                    if (!gone && brick.id === brickAtTap && runAtTap !== stopRun) return;
                    if (!gone && brick.id === brickAtTap) stopTrouble = why;
                    // The screen went away before the answer: nobody is looking at it, so the person hears it as a notice
                    else warningMessageStore.addWarningMessage(stopTroubleWords($LL, why));
                }
            ).finally(() => {
                busy = false;
                acting = null;
            });
            return;
        }
        busy = true;
        // The tap approves what is on screen: what Brick named is sent back, so Orbit refuses it if Brick named something else since
        const shown =
            action === "fill-details" && job?.ready ? { what: job.ready.what, where: job.ready.where } : undefined;
        // The round the tap was made in, kept now: the answer can come after a read has moved on to another request
        const roundAtTap = round;
        const jobAtTap = job?.id;
        // And the Brick it was made for: an answer after this screen went away, or turned to another Brick, closes nothing there
        const brickAtTap = brick.id;
        brickComputerAction(brick.id, action, shown)
            .then((ok) => {
                if (gone || brick.id !== brickAtTap) {
                    if (!ok) warningMessageStore.addWarningMessage($LL.chat.brick.computer.failed());
                    return;
                }
                if (!ok) warningMessageStore.addWarningMessage($LL.chat.brick.computer.failed());
                else if (job?.id !== jobAtTap) return;
                else if (action === "fill-details") {
                    filledFor = jobAtTap;
                    tappedRound = roundAtTap;
                } else if (action === "hand-back") filledFor = undefined;
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }
</script>

<div class="bs" data-testid="brickScreen">
    <PanelHeader
        title={$LL.chat.brick.computer.machine({ name: brick.name })}
        subtitle={restarting
            ? $LL.chat.brick.computer.restartingHead({ name: brick.name })
            : runningHeld
            ? $LL.chat.brick.computer.screenInControlRunning()
            : inControl
            ? $LL.chat.brick.computer.screenInControl({ name: brick.name })
            : $LL.chat.brick.computer.screenWatching()}
        onBack={onClose}
        backLabel={$LL.chat.brick.computer.screenBack()}
        canHide={false}
    />
    <div class="bs-screen" class:ctl={inControl}>
        {#if restarting}
            <div class="bs-msg" data-testid="brickScreenRestarting">
                <span class="bs-spin"><IconLoader2 font-size="26" /></span>
                <span>{$LL.chat.brick.computer.restartingLine({ name: brick.name })}</span>
            </div>
        {:else if watching}
            <!-- A ticket or frame from a previous attempt cannot supply the new one, even when both have the same title.
                 Keep the outer screen mounted so a Stop still refers to exactly the jobs the person named. -->
            {#key job?.id}
                <BrickScreenView
                    brickId={brick.id}
                    title={$LL.chat.brick.computer.machine({ name: brick.name })}
                    {inControl}
                    active={watching}
                />
            {/key}
            {#if background}
                <div class="bs-bg" role="status" data-testid="brickScreenBackground">
                    <span class="bs-bg-ic"><IconDeviceDesktopAnalytics font-size="30" /></span>
                    <span class="bs-bg-cap">{$LL.chat.brick.computer.screenBackground()}</span>
                    {#if latestStep}
                        <span class="bs-bg-step" data-testid="brickScreenBackgroundStep">{latestStep}</span>
                        {#if latestTime}
                            <span class="bs-bg-at" data-testid="brickScreenBackgroundAt"
                                ><IconClock font-size="14" />{$LL.chat.brick.computer.screenBackgroundAt({
                                    time: latestTime,
                                })}</span
                            >
                        {/if}
                    {:else}
                        <span class="bs-bg-step" data-testid="brickScreenBackgroundNone"
                            >{$LL.chat.brick.computer.screenBackgroundNone()}</span
                        >
                    {/if}
                </div>
            {/if}
        {:else if stopping}
            <!-- The job ended under the Stop that is on its way: never a blank screen, the person is told what is happening -->
            <div class="bs-msg" role="status" data-testid="brickScreenStopping">
                <span class="bs-spin"><IconLoader2 font-size="26" /></span>
                <span>{$LL.chat.brick.computer.stopping()}</span>
            </div>
        {:else}
            <p class="bs-none" data-testid="brickScreenNone">{$LL.chat.brick.computer.screenNone()}</p>
        {/if}
    </div>

    {#if inControl && job?.ready && !filledFor}
        <div class="bs-tray" data-testid="brickScreenReady">
            <span class="bs-ic"><IconId font-size="22" /></span>
            <span class="bs-tx"
                ><span class="bs-h">{$LL.chat.brick.computer.readyFor()}</span><span class="bs-l"
                    >{$LL.chat.brick.computer.readyLine({
                        what: sentenceStart(job.ready.what),
                        where: job.ready.where,
                    })}</span
                ></span
            >
        </div>
        <button
            type="button"
            class="bs-go"
            disabled={busy}
            data-testid="brickScreenFill"
            on:click={() => act("fill-details")}
            >{busy ? $LL.chat.brick.computer.filling() : $LL.chat.brick.computer.fillIn()}</button
        >
    {:else if inControl && lastStep}
        <!-- Paying and submitting are always the person's: that is said before anything of what was filled in -->
        <div class="bs-last" data-testid="brickScreenLast">
            <span class="bs-h">{$LL.chat.brick.computer.lastStepYours()}</span>
            <span class="bs-l">{$LL.chat.brick.computer.lastStepLine({ name: brick.name })}</span>
        </div>
    {:else if inControl && filledFor && !job?.ready}
        <div class="bs-tray" data-testid="brickScreenFilled">
            <span class="bs-ic ok"><IconCircleCheck font-size="22" /></span>
            <span class="bs-tx"
                ><span class="bs-h">{$LL.chat.brick.computer.filledIn()}</span><span class="bs-l"
                    >{$LL.chat.brick.computer.filledLine()}</span
                ></span
            >
        </div>
    {/if}

    {#if showBlock}
        <!-- Something the agent left running could not be closed by Orbit: the person is told what it could do, and chooses -->
        <div class="bs-tray bs-block" data-testid="brickScreenBlock">
            <span class="bs-ic warn"><IconAlertTriangle font-size="22" /></span>
            <span class="bs-tx"
                ><span class="bs-h"
                    >{check?.restartOffered
                        ? $LL.chat.brick.computer.runningTitle()
                        : $LL.chat.brick.computer.runningAgainTitle()}</span
                ><span class="bs-l"
                    >{check?.restartOffered
                        ? $LL.chat.brick.computer.runningLine({ name: brick.name })
                        : $LL.chat.brick.computer.runningAgainLine()}</span
                ></span
            >
        </div>
        <div class="bs-actions block">
            <div class="bs-btns" class:col={check?.restartOffered}>
                {#if check?.restartOffered}
                    <!-- Restart first is the main choice and sits alone on top; "Not now" and "Take over anyway" share the row under it, as on the screen after a restart -->
                    <button
                        type="button"
                        class="bs-go"
                        disabled={busy}
                        data-testid="brickScreenRestart"
                        on:click={() => takeOverAction("restart")}>{$LL.chat.brick.computer.restartFirst()}</button
                    >
                    <div class="bs-btns">
                        <button
                            type="button"
                            class="bs-quiet"
                            disabled={busy}
                            data-testid="brickScreenNotNow"
                            on:click={() => (dismissedFor = job?.id)}>{$LL.chat.brick.computer.notNow()}</button
                        >
                        <button
                            type="button"
                            class="bs-quiet"
                            disabled={busy}
                            data-testid="brickScreenAnyway"
                            on:click={() => takeOverAction("take-over-anyway")}
                            >{$LL.chat.brick.computer.takeOverAnyway()}</button
                        >
                    </div>
                {:else}
                    <button
                        type="button"
                        class="bs-quiet"
                        disabled={busy}
                        data-testid="brickScreenNotNow"
                        on:click={() => (dismissedFor = job?.id)}>{$LL.chat.brick.computer.notNow()}</button
                    >
                    <button
                        type="button"
                        class="bs-quiet"
                        disabled={busy}
                        data-testid="brickScreenAnyway"
                        on:click={() => takeOverAction("take-over-anyway")}
                        >{$LL.chat.brick.computer.takeOverAnyway()}</button
                    >
                {/if}
            </div>
        </div>
    {:else if !restarting}
        <div class="bs-actions" class:watch={!inControl}>
            {#if inControl}
                <p class="bs-note" class:warn={runningHeld} data-testid="brickScreenControlLine">
                    {runningHeld
                        ? $LL.chat.brick.computer.screenControlRunningLine({ name: brick.name })
                        : $LL.chat.brick.computer.screenControlLine({ name: brick.name })}
                </p>
            {/if}
            {#if stopTrouble}
                <!-- The Stop could not be confirmed: the screen stays, says what is known, and offers to check again -->
                <div class="bs-tray bs-block" role="alert" data-testid="brickScreenStopTrouble">
                    <span class="bs-ic warn"><IconAlertTriangle font-size="22" /></span>
                    <span class="bs-tx"
                        ><span class="bs-h"
                            >{stopTrouble === "going"
                                ? $LL.chat.brick.computer.stopGoingTitle()
                                : $LL.chat.brick.computer.stopUnsureTitle()}</span
                        ><span class="bs-l"
                            >{stopTrouble === "going"
                                ? $LL.chat.brick.computer.stopGoingLine()
                                : $LL.chat.brick.computer.stopUnsureLine({ name: brick.name })}</span
                        ></span
                    >
                </div>
                <button
                    type="button"
                    class="bs-quiet"
                    disabled={checking}
                    data-testid="brickScreenStopCheck"
                    on:click={checkAgain}
                    >{checking ? $LL.chat.brick.computer.checking() : $LL.chat.brick.computer.checkAgain()}</button
                >
            {/if}
            {#if stopping && !holdsComputer(job)}
                <div class="bs-now" role="status" data-testid="brickScreenStoppingNow">
                    <span class="bs-spin"><IconLoader2 font-size="22" /></span>
                    <span class="bs-tx"><span class="bs-h">{$LL.chat.brick.computer.stopping()}</span></span>
                </div>
            {/if}
            {#if !inControl && holdsComputer(job)}
                <div class="bs-now" data-testid="brickScreenNow">
                    <span class="bs-spin"><IconLoader2 font-size="22" /></span>
                    <span class="bs-tx"
                        ><span class="bs-h">{job?.stepLabel ?? job?.title}</span><span class="bs-l"
                            >{$LL.chat.brick.computer.screenWatchLine({ name: brick.name })}</span
                        ></span
                    >
                </div>
            {/if}
            <div class="bs-btns">
                {#if inControl}
                    <button
                        type="button"
                        class={lastStep ? "bs-go" : "bs-quiet"}
                        disabled={busy}
                        data-testid="brickScreenHandBack"
                        on:click={() => act("hand-back")}
                        >{$LL.chat.brick.computer.handBack({ name: brick.name })}</button
                    >
                {:else if holdsComputer(job)}
                    <PageButton tall disabled={busy} testId="brickScreenStop" on:click={() => act("stop")}
                        >{stopping
                            ? $LL.chat.brick.computer.stopping()
                            : stopTrouble
                            ? $LL.chat.brick.computer.stopAgain()
                            : $LL.chat.brick.computer.stop()}</PageButton
                    >
                    <button
                        type="button"
                        class="bs-take"
                        disabled={busy}
                        data-testid="brickScreenTakeOver"
                        on:click={() => takeOverAction("take-over")}
                        >{#if acting === "take-over"}{$LL.chat.brick.computer.gettingItReady()}{:else}<IconHandFinger
                                font-size="18"
                            />{$LL.chat.brick.computer.takeOver()}{/if}</button
                    >
                {/if}
            </div>
        </div>
    {/if}
</div>

<style>
    .bs {
        display: flex;
        flex-direction: column;
        gap: 10px;
        height: 100%;
        min-height: 0;
        padding: 14px 12px 12px;
        color: #fff;
    }
    /* The panel that stands in for a screen with no browser page: over the screen, which stays connected under it */
    .bs-bg {
        position: absolute;
        inset: 0;
        z-index: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 6px;
        padding: 16px;
        text-align: center;
        background: rgb(var(--u-ink));
    }
    .bs-bg-ic {
        display: grid;
        place-items: center;
        width: 60px;
        height: 60px;
        margin-bottom: 4px;
        border-radius: 18px;
        background: rgba(255, 255, 255, 0.08);
        color: #c4b5fd;
    }
    .bs-bg-cap {
        font-size: 13px;
        color: rgba(196, 181, 253, 0.9);
    }
    .bs-bg-step {
        max-width: 100%;
        font-size: 20px;
        font-weight: 700;
        line-height: 1.25;
        overflow-wrap: anywhere;
    }
    .bs-bg-at {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 13px;
        color: rgba(244, 242, 250, 0.64);
    }
    .bs-screen {
        position: relative;
        flex: 1;
        min-height: 0;
        overflow: hidden;
        border-radius: 16px;
        background: #0a0814;
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
    }
    /* In control the screen is outlined: it is yours now. */
    .bs-screen.ctl {
        box-shadow: 0 0 0 2px #8629fc, 0 0 18px rgba(134, 41, 252, 0.45);
    }
    .bs-none {
        display: grid;
        place-items: center;
        height: 100%;
        margin: 0;
        padding: 16px;
        text-align: center;
        font-size: 14px;
        color: rgba(244, 242, 250, 0.64);
    }
    .bs-tray,
    .bs-last {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding: 12px;
        border-radius: 14px;
        background: #0a0814;
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
    }
    .bs-last {
        flex-direction: column;
        gap: 2px;
        background: transparent;
        box-shadow: none;
        padding: 0 4px;
    }
    .bs-ic {
        flex: none;
        color: rgba(244, 242, 250, 0.8);
    }
    .bs-ic.ok {
        color: #34d399;
    }
    .bs-ic.warn {
        color: #fbbf24;
    }
    .bs-note {
        margin: 0;
        padding: 0 4px;
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.64);
    }
    .bs-note.warn {
        color: #fbbf24;
    }
    .bs-msg {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 14px;
        height: 100%;
        padding: 24px;
        text-align: center;
        font-size: 14px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.8);
    }
    .bs-msg > span:last-child {
        max-width: 340px;
    }
    .bs-tx {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }
    .bs-h {
        font-size: 15px;
        font-weight: 700;
    }
    .bs-l {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.64);
    }
    .bs-actions {
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    .bs-btns {
        display: flex;
        gap: 10px;
    }
    .bs-btns > :global(*) {
        flex: 1;
    }
    /* Three choices: the main one alone on top, the two quiet ones side by side under it */
    .bs-btns.col {
        flex-direction: column;
    }
    /* With big text or a long translation the two quiet buttons wrap onto two lines (Not now above Take over anyway) instead of cutting their words */
    .bs-btns.col > .bs-btns {
        flex-wrap: wrap;
    }
    .bs-btns.col > .bs-btns > :global(*) {
        flex: 1 1 140px;
    }
    /* In a column "flex: 1" would shrink a button to its words: each keeps its own height */
    .bs-btns.col > :global(*) {
        flex: none;
    }
    .bs-now {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 2px 6px;
    }
    .bs-spin {
        flex: none;
        display: grid;
        place-items: center;
        color: #a78bfa;
        animation: bs-turn 1.4s linear infinite;
    }
    @keyframes bs-turn {
        to {
            transform: rotate(360deg);
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .bs-spin {
            animation: none;
        }
    }
    /* Beside the chat there is room: the line that says what it is doing sits on the left, the two buttons stay compact on the right */
    @media (min-width: 1024px) {
        /* When the screen host is too narrow for both (the chat takes a lot of a 1024 px window), the buttons drop under the words */
        .bs-actions.watch {
            flex-direction: row;
            flex-wrap: wrap;
            align-items: center;
        }
        .bs-actions.watch .bs-now {
            flex: 1 1 200px;
            min-width: 0;
        }
        .bs-actions.watch .bs-btns {
            flex: 0 1 440px;
            max-width: 100%;
        }
        /* In control, the buttons stack at the same compact width on the right, as in the mock */
        .bs > .bs-go {
            align-self: flex-end;
            width: 440px;
            max-width: 100%;
        }
        .bs-actions:not(.watch) {
            align-items: flex-end;
        }
        .bs-actions:not(.watch) .bs-btns {
            width: 440px;
            max-width: 100%;
        }
        /* The choices under the warning line up with the warning card, not 16 px in from its edge */
        .bs-actions.block:not(.watch) {
            align-items: stretch;
        }
        .bs-actions.block:not(.watch) .bs-btns {
            width: 100%;
        }
    }
    .bs-go,
    .bs-quiet,
    .bs-take {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        width: 100%;
        min-height: 48px;
        padding: 6px 16px;
        margin: 0;
        border: 0;
        border-radius: 999px;
        text-align: center;
        font: inherit;
        font-size: 15px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .bs-go,
    .bs-take {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .bs-quiet {
        background: rgba(255, 255, 255, 0.08);
    }
    .bs-go:disabled,
    .bs-quiet:disabled,
    .bs-take:disabled {
        opacity: 0.6;
    }
</style>
