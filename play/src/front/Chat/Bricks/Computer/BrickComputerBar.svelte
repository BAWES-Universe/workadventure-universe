<script lang="ts">
    // The live card at the end of a Brick's chat while its computer has something to do (the one seamless Brick, board approved
    // 25 Dec; it was a bar above the chat, game #2000): what it is doing, its screen, and Stop and Watch one tap away. Chat answers
    // as fast as ever under it. It only reads: it never wakes a computer, and Watch is only offered for a computer that is working.
    // Its title opens every job on the computer, Stop asks first, and a paused job shows Resume (steering mock, approved 23 Nov).
    import { onDestroy } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { isRested } from "../../Bots/BotComputerLine";
    import { longDay } from "../Brick";
    import { openUsagePage } from "../OpenUsage";
    import { askMyUsageForMore } from "../UsageStore";
    import {
        brickComputerJobAction,
        brickComputers,
        dismissComputerNotice,
        followBrickComputer,
        pendingJobCalls,
    } from "./BrickComputerStore";
    import {
        barJob,
        barState,
        canWatch,
        holdsComputer,
        inLine,
        noticeToTell,
        personHasScreen,
        sentenceStart,
    } from "./BrickComputer";
    import { brickScreenStore, openBrickScreen, type BrickRef } from "./BrickScreenStore";
    import BrickScreenView from "./BrickScreenView.svelte";
    import { refusalWords, stepLine, waitingWhat } from "./ComputerJobWords";
    import { askToEnd, openComputerJobs } from "./OpenComputerJobs";
    import { IconChevronRight, IconDeviceDesktop } from "@wa-icons";

    export let brick: BrickRef;
    /** The job the chat's last computer line put to rest: its card goes, though Orbit still holds the computer for it a moment. */
    export let rested: { jobId: string; steps?: number } | undefined = undefined;

    $: view = $brickComputers.get(brick.id);
    $: job = view?.job ?? null;
    $: state = barState(view) === "working" && job && isRested(job, rested) ? null : barState(view);
    // Only the jobs that start by themselves are "waiting": a paused one waits for the person's Resume
    $: waitingInLine = inLine(view);
    $: queued = waitingInLine.length;
    $: pausedJob = state === "paused" ? barJob(view) : null;
    // Paused because the month is used up, and it still is: it carries on by itself when more arrives, so the card offers asking for
    // more and says when the time is back (the usage screens approved 25 Dec). With time again, the card offers Resume as before.
    $: usedUp = pausedJob?.pausedWhy === "allowance" && view?.month?.out === true;
    $: backOn = usedUp && view?.month ? longDay(view.month.endsAt, $locale) : "";
    $: pausedAt = !pausedJob
        ? ""
        : pausedJob.stepTotal && pausedJob.stepDone
        ? $LL.chat.brick.computer.pausedAtOf({ done: pausedJob.stepDone, total: pausedJob.stepTotal })
        : pausedJob.stepDone
        ? $LL.chat.brick.computer.pausedAt({ done: pausedJob.stepDone })
        : $LL.chat.brick.computer.barPaused();
    // With time back, a job the month paused is only paused: saying the month is used up would no longer be so
    $: pausedWords = usedUp ? pausedAt : $LL.chat.brick.computer.barPaused();
    // Nothing is happening, and the last job ended in a way the person should hear about: said once, until dismissed or a new job starts
    $: notice = state ? null : noticeToTell(view);
    // With one job there is nothing to tell apart: the card says what is being done, not what the job is called
    $: several = (view?.queued.length ?? 0) + (holdsComputer(view?.job) ? 1 : 0) > 1;
    $: noticeLine = !notice
        ? ""
        : notice.how === "unanswered"
        ? $LL.chat.brick.computer.noticeUnanswered({ name: brick.name })
        : $LL.chat.brick.computer.noticeMonth({ name: brick.name });

    $: step = job ? stepLine($LL, job) : "";
    // A job "Do this first" put back in line carries on by itself right after: the bar names it ("· Visa form next")
    $: comesBack = holdsComputer(job) && waitingInLine[0]?.pausedBefore ? waitingInLine[0] : null;
    // The person chose "Restart first" (a program was still running before their take over): the bar says the computer is restarting, under the job's name
    $: restarting = view?.check?.state === "restarting" && !!job;
    $: line =
        restarting && job
            ? $LL.chat.brick.computer.restartingBar({ job: job.title || step })
            : state === "waking"
            ? $LL.chat.brick.computer.wakingUp()
            : state === "waiting"
            ? $LL.chat.brick.computer.barAskYou({ what: waitingWhat($LL, job?.waitingFor ?? null) })
            : state === "working" && job
            ? several && job.title
                ? $LL.chat.brick.computer.barJob({ job: job.title, step })
                : step
            : state === "queued"
            ? waitingInLine[0]?.queuedFor === "allowance"
                ? $LL.chat.brick.computer.barUsedUp()
                : $LL.chat.brick.computer.barInLine()
            : state === "paused" && pausedJob
            ? several && pausedJob.title
                ? $LL.chat.brick.computer.barJob({ job: pausedJob.title, step: pausedWords })
                : sentenceStart(pausedWords)
            : "";
    $: fullLine =
        comesBack && (state === "working" || state === "waiting")
            ? $LL.chat.brick.computer.barNext({ line, title: comesBack.title || $LL.chat.brick.computer.untitledJob() })
            : queued > 0 && (state === "working" || state === "waiting")
            ? $LL.chat.brick.computer.barJobsWaiting({
                  line,
                  queued: $LL.chat.brick.computer.barQueued({ count: queued }),
              })
            : line;

    // Follows the Brick whose chat this is, by its id alone, so a new Brick object with the same id starts nothing again
    let stopFollowing: (() => void) | undefined;
    let followed: string | undefined;
    function follow(id: string) {
        if (id === followed) return;
        stopFollowing?.();
        followed = id;
        stopFollowing = followBrickComputer(id);
    }
    $: brickId = brick.id;
    $: follow(brickId);
    onDestroy(() => stopFollowing?.());

    // Asked from this card: said on the button until the card is opened afresh (the request itself is kept by Orbit, once)
    let asking = false;
    let askedFor: string | undefined;
    function askForMore() {
        const id = pausedJob?.id;
        if (!id || asking) return;
        asking = true;
        void askMyUsageForMore("computer")
            .then((taken) => {
                if (taken) askedFor = id;
                else warningMessageStore.addWarningMessage($LL.chat.brick.computer.failed());
            })
            .finally(() => {
                asking = false;
            });
    }

    let busy = false;
    function dismiss() {
        if (busy || !notice) return;
        busy = true;
        dismissComputerNotice(brick.id, notice.jobId)
            .catch((error) => console.error(error))
            .finally(() => {
                busy = false;
            });
    }
    // Stop ends every job on the computer: it asks first when that is several jobs, and ends a single job at once. Off from the tap until its request is over, so a second tap sends no second Stop
    let stopping = false;
    function stop() {
        if (busy || stopping) return;
        stopping = true;
        void askToEnd(brick, { stop: true }).finally(() => {
            stopping = false;
        });
    }

    // The card's small picture of the screen: closed while the full screen is open, so one person holds one view of it
    $: preview = (state === "working" || state === "waiting") && canWatch(view);

    $: resuming = !!pausedJob && ($pendingJobCalls.get(brick.id)?.has(pausedJob.id) ?? false);
    function resume() {
        if (!pausedJob || resuming) return;
        brickComputerJobAction(brick.id, pausedJob.id, "resume")
            .then((answer) => {
                const words = answer.ok ? null : refusalWords($LL, answer.why);
                if (words) warningMessageStore.addWarningMessage(words);
            })
            .catch((error) => console.error(error));
    }
</script>

{#if state}
    <li class="cb-row">
        <div class="cb" data-testid="brickComputerBar">
            <div class="cb-hd">
                <span class="cb-ic"><IconDeviceDesktop font-size="20" /></span>
                <div class="cb-col">
                    <button
                        type="button"
                        class="cb-tx"
                        aria-label={$LL.chat.brick.computer.jobsOpen({ name: brick.name })}
                        data-testid="brickComputerBarOpen"
                        on:click={() => openComputerJobs(brick)}
                        ><span class="cb-h"
                            >{$LL.chat.brick.computer.machine({ name: brick.name })}<IconChevronRight
                                class="cb-cv"
                                font-size="15"
                            /></span
                        ><span class="cb-l">{fullLine}</span></button
                    >
                    <!-- Its own row, as a link: a tap opens Usage, which says what counts -->
                    {#if state === "waking" || state === "working" || (state === "waiting" && personHasScreen(view))}
                        <button
                            type="button"
                            class="cb-l cb-whose"
                            data-testid="brickComputerWhoseTime"
                            on:click={() => openUsagePage()}
                            ><span class="cb-u">{$LL.chat.brick.computer.usesYourTime()}</span><IconChevronRight
                                class="cb-cv"
                                font-size="13"
                            /></button
                        >
                    {/if}
                </div>
                {#if state === "working"}
                    <span class="cb-live" data-testid="brickComputerLive"
                        ><i aria-hidden="true" />{$LL.chat.brick.computer.live()}</span
                    >
                {:else if usedUp}
                    <span class="cb-live cb-held" data-testid="brickComputerPaused"
                        ><i aria-hidden="true" />{$LL.chat.brick.computer.pausedPill()}</span
                    >
                {/if}
            </div>
            {#if preview}
                <button
                    type="button"
                    class="cb-screen"
                    aria-label={$LL.chat.brick.computer.watch()}
                    data-testid="brickComputerPreview"
                    on:click={() => openBrickScreen(brick)}
                >
                    {#if !$brickScreenStore}
                        <span class="cb-picture" aria-hidden="true">
                            <BrickScreenView
                                brickId={brick.id}
                                title={$LL.chat.brick.computer.machine({ name: brick.name })}
                                inControl={false}
                                active={true}
                            />
                        </span>
                    {/if}
                </button>
            {/if}
            <div class="cb-btns">
                <button
                    type="button"
                    class="cb-quiet"
                    disabled={busy || stopping}
                    data-testid="brickComputerBarStop"
                    on:click={stop}>{$LL.chat.brick.computer.stop()}</button
                >
                {#if usedUp && pausedJob}
                    <button
                        type="button"
                        class="cb-go"
                        disabled={asking || askedFor === pausedJob.id}
                        data-testid="brickComputerBarAsk"
                        on:click={askForMore}
                        >{askedFor === pausedJob.id
                            ? $LL.chat.brick.computer.askedForMore()
                            : $LL.chat.brick.computer.askForMore()}</button
                    >
                {:else if state === "paused" && pausedJob}
                    <button
                        type="button"
                        class="cb-go"
                        disabled={resuming}
                        data-testid="brickComputerBarResume"
                        on:click={resume}>{$LL.chat.brick.computer.resume()}</button
                    >
                {:else if canWatch(view)}
                    <button
                        type="button"
                        class="cb-go"
                        data-testid="brickComputerBarWatch"
                        on:click={() => openBrickScreen(brick)}
                        >{state === "waiting"
                            ? $LL.chat.brick.computer.takeOver()
                            : $LL.chat.brick.computer.watch()}</button
                    >
                {/if}
            </div>
            {#if backOn}
                <span class="cb-l cb-back" data-testid="brickComputerBackOn"
                    >{$LL.chat.brick.computer.backOn({ day: backOn })}</span
                >
            {/if}
        </div>
    </li>
{:else if notice}
    <li class="cb-row">
        <div class="cb" data-testid="brickComputerBarNotice">
            <div class="cb-hd">
                <span class="cb-ic"><IconDeviceDesktop font-size="20" /></span>
                <span class="cb-tx"><span class="cb-l cb-n">{noticeLine}</span></span>
            </div>
            <div class="cb-btns">
                <button
                    type="button"
                    class="cb-quiet"
                    disabled={busy}
                    data-testid="brickComputerBarNoticeDismiss"
                    on:click={dismiss}>{$LL.chat.brick.computer.noticeDismiss()}</button
                >
            </div>
        </div>
    </li>
{/if}

<style>
    .cb-row {
        list-style: none;
        padding: 10px 8px 8px;
    }
    .cb {
        display: flex;
        flex-direction: column;
        gap: 10px;
        max-width: 480px;
        padding: 12px;
        border-radius: 18px;
        background: rgba(10, 9, 24, 0.72);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.3), 0 0 22px rgba(134, 41, 252, 0.16);
        color: #fff;
    }
    .cb-hd {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    .cb-ic {
        flex: none;
        display: grid;
        place-items: center;
        width: 36px;
        height: 36px;
        border-radius: 10px;
        background: rgba(134, 41, 252, 0.22);
        color: #c4b5fd;
    }
    /* The bar's words, and under them the link to Usage */
    .cb-col {
        display: flex;
        flex: 1;
        flex-direction: column;
        align-items: stretch;
        min-width: 0;
    }
    .cb-tx {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 1px;
        min-width: 0;
        min-height: 44px;
        justify-content: center;
        margin: 0;
        padding: 0;
        border: 0;
        background: none;
        color: inherit;
        font: inherit;
        text-align: start;
        cursor: pointer;
    }
    /* With the link under it, the words sit on it: the spare height of the tap target goes above them */
    .cb-tx:not(:only-child) {
        justify-content: flex-end;
    }
    /* The notice is a sentence, not a way into the jobs */
    span.cb-tx {
        cursor: default;
    }
    .cb-h :global(.cb-cv) {
        vertical-align: -3px;
        margin-inline-start: 2px;
        color: rgba(244, 242, 250, 0.8);
    }
    :global([dir="rtl"]) .cb-h :global(.cb-cv) {
        transform: scaleX(-1);
    }
    .cb-h {
        font-size: 14px;
        font-weight: 700;
    }
    .cb-l {
        font-size: 12px;
        line-height: 1.3;
        color: rgba(244, 242, 250, 0.64);
    }
    /* A notice is a sentence, not a title and a line: it reads as the main text */
    .cb-n {
        font-size: 13px;
        color: rgba(244, 242, 250, 0.9);
    }
    .cb-live {
        display: flex;
        flex: none;
        align-items: center;
        align-self: flex-start;
        gap: 5px;
        font-size: 12px;
        font-weight: 700;
        color: #c4b5fd;
    }
    .cb-live i {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #a78bfa;
    }
    .cb-held {
        color: #fbbf24;
    }
    .cb-held i {
        background: #fbbf24;
    }
    .cb-whose {
        display: flex;
        align-self: flex-start;
        align-items: center;
        gap: 1px;
        min-height: 24px;
        margin: 0;
        padding: 0;
        border: 0;
        background: none;
        font-family: inherit;
        color: rgba(244, 242, 250, 0.82);
        cursor: pointer;
    }
    .cb-u {
        text-decoration: underline;
        text-underline-offset: 2px;
    }
    :global([dir="rtl"]) .cb-whose :global(.cb-cv) {
        transform: scaleX(-1);
    }
    /* Under "Ask for more", the right-hand button (the left-hand one in a right-to-left page) */
    .cb-back {
        align-self: flex-end;
        width: calc(50% - 5px);
        margin-top: -4px;
        text-align: center;
    }
    .cb-screen {
        display: block;
        width: 100%;
        /* The computer's screen is 1440x900 (Orbit AGENT37_SCREEN_GEOMETRY), so the picture has no bars */
        aspect-ratio: 16 / 10;
        margin: 0;
        padding: 0;
        overflow: hidden;
        border: 0;
        border-radius: 12px;
        background: rgb(var(--u-ink));
        cursor: pointer;
    }
    /* A picture, not the screen itself: a tap opens the screen */
    .cb-picture {
        display: block;
        width: 100%;
        height: 100%;
        pointer-events: none;
    }
    .cb-btns {
        display: flex;
        gap: 10px;
    }
    .cb-quiet,
    .cb-go {
        flex: 1;
        height: 44px;
        margin: 0;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .cb-quiet {
        background: rgba(255, 255, 255, 0.1);
    }
    .cb-go {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .cb-quiet:disabled,
    .cb-go:disabled {
        opacity: 0.6;
    }
</style>
