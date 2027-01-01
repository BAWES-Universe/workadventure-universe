<script lang="ts">
    // Brick's screen as a card at the end of the Brick's own chat (16 Dec mock, approved): while its computer holds a job the card
    // shows the step, a view-only picture of the screen, and Stop + Watch. Tapping the picture or Watch opens the Watch view. It is
    // not a chat message: nothing is sent or stored, and it is not there after a reload. When the job ends as done it becomes one
    // line without the picture; any other ending takes it away (the bar's notice and Brick's own reply say what happened).
    // It reads the same computer the bar follows (one shared loop, no poll of its own).
    import { onDestroy, onMount, tick } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { barJob, latestStepOf } from "./BrickComputer";
    import {
        brickComputers,
        followBrickComputer,
        followJobActivity,
        handBackScreen,
        pendingHandBacks,
        jobActivities,
        jobBackgrounds,
        jobBackgroundAts,
        jobBackgroundSteps,
    } from "./BrickComputerStore";
    import { brickScreenStore, openBrickScreen, type BrickRef } from "./BrickScreenStore";
    import BrickScreenView from "./BrickScreenView.svelte";
    import { stepLine, waitingWhat } from "./ComputerJobWords";
    import {
        cardFrame,
        clockTime,
        hasPicture,
        jobEnd,
        nextCard,
        NO_CARD,
        shouldStream,
        stepKey,
        stillDue,
        stillFrom,
        type CardModel,
    } from "./ComputerPictureCard";
    import { askToEnd, openComputerJobs } from "./OpenComputerJobs";
    import { IconCheck, IconChevronRight, IconDeviceDesktop, IconLoader2 } from "@wa-icons";

    export let brick: BrickRef;
    /** The chat's scroller: the card counts as on screen while any of it shows there. */
    export let root: HTMLElement | undefined = undefined;
    /** A card with Stop and Watch is drawn (not the Done line). */
    export let showing = false;
    /** The card is at least partly on screen in the scroller. */
    export let onScreen = false;

    // The screen of Brick's computer is 1440x900 (Orbit's AGENT37_SCREEN_GEOMETRY), so the picture box is 16:10
    const STILL_FIRST_MS = 800;
    const STILL_STEP_MS = 1500;
    const STILL_TRIES = 5;

    $: view = $brickComputers.get(brick.id);

    // The Brick whose chat this is, by its id alone: another Brick starts a card of its own
    let stopFollowing: (() => void) | undefined;
    let followed: string | undefined;
    let model: CardModel = NO_CARD;
    function follow(id: string) {
        if (id === followed) return;
        stopFollowing?.();
        followed = id;
        model = NO_CARD;
        stopFollowing = followBrickComputer(id);
    }
    $: follow(brick.id);
    onDestroy(() => stopFollowing?.());

    $: model = nextCard(model, view);
    $: jobId = view?.job?.id;
    $: frame = model.kind === "live" ? cardFrame(view, jobId ? $jobBackgrounds.get(jobId) : false) : null;
    $: showing = frame !== null;
    $: job = model.kind === "live" ? view?.job ?? barJob(view) : null;
    $: step = job ? stepLine($LL, job) : "";
    $: line =
        frame === "waking"
            ? $LL.chat.brick.computer.wakingUp()
            : frame === "yours"
            ? job?.title
                ? $LL.chat.brick.computer.barYours({ job: job.title })
                : $LL.chat.brick.computer.barYoursNoJob()
            : frame === "waiting"
            ? $LL.chat.brick.computer.barAskYou({ what: waitingWhat($LL, job?.waitingFor ?? null) })
            : job?.title
            ? $LL.chat.brick.computer.barJob({ job: job.title, step })
            : step;

    // The job the card showed no longer holds the computer: its Activity says if it is done. Read once; a new job in the meantime wins
    const reading = new Set<string>();
    // eslint-disable-next-line svelte/infinite-reactive-loop -- the read ends the "ending" model it started from: it settles on done or none
    $: if (model.kind === "ending" && !reading.has(model.job.id)) void readEnd(model.job);
    /* eslint-disable svelte/infinite-reactive-loop -- one read at a time (`reading`), and only for the job still ending when it comes back */
    async function readEnd(ended: Extract<CardModel, { kind: "ending" }>["job"]) {
        reading.add(ended.id);
        const asked = brick.id;
        let end = jobEnd(undefined);
        try {
            end = jobEnd(await botApiService.getBrickComputerJobActivity(asked, ended.id));
        } catch (error) {
            console.warn("Could not read how a computer job ended", error);
        }
        reading.delete(ended.id);
        if (asked !== brick.id || model.kind !== "ending" || model.job.id !== ended.id) return;
        model = end.kind === "done" ? { kind: "done", job: ended, at: end.at ?? new Date().toISOString() } : NO_CARD;
    }
    /* eslint-enable svelte/infinite-reactive-loop */
    $: doneTime = model.kind === "done" ? clockTime(model.at, $locale) : "";

    // Seen: the screen is asked for only while the card shows in the chat, the tab is seen and Watch is closed. One connection per person
    let tabHidden = false;
    let opening = false;
    $: watchOpen = $brickScreenStore !== undefined;
    $: streaming = !opening && shouldStream({ frame, onScreen, watchOpen, tabHidden });

    // Follow the same Activity as Watch, only while this card is the visible view of a running job.
    $: following =
        (frame === "working" || frame === "background") &&
        job?.status === "running" &&
        onScreen &&
        !watchOpen &&
        !tabHidden
            ? job.id
            : undefined;
    let stopActivity: (() => void) | undefined;
    function followActivity(id: string, current: string | undefined) {
        stopActivity?.();
        stopActivity = current ? followJobActivity(id, current) : undefined;
    }
    $: followActivity(brick.id, following);
    onDestroy(() => stopActivity?.());
    $: latest = jobId ? latestStepOf($jobActivities.get(jobId)) : undefined;
    $: progress = (jobId ? $jobBackgroundSteps.get(jobId) : undefined) ?? latest?.label;
    $: updated = clockTime((jobId ? $jobBackgroundAts.get(jobId) : undefined) ?? latest?.at ?? null, $locale);

    function seen(node: HTMLElement, scroller: HTMLElement | undefined) {
        let observer: IntersectionObserver | undefined;
        const start = (inside: HTMLElement | undefined) => {
            observer?.disconnect();
            // Without IntersectionObserver the card is taken as seen
            if (typeof IntersectionObserver === "undefined") {
                onScreen = true;
                return;
            }
            observer = new IntersectionObserver(
                (entries) => {
                    const last = entries[entries.length - 1];
                    if (last) onScreen = last.isIntersecting;
                },
                { root: inside ?? null }
            );
            observer.observe(node);
        };
        start(scroller);
        return {
            update: start,
            destroy() {
                observer?.disconnect();
                onScreen = false;
            },
        };
    }

    // The picture cannot be reached by pointer, key or reader: the button above it takes every tap
    function sealed(node: HTMLElement) {
        node.inert = true;
        node.setAttribute("inert", "");
    }

    // Reduce motion: a still that changes at each new step, with its time, and no pulse
    let reduced = false;
    let motionQuery: MediaQueryList | undefined;
    const onMotion = (event: MediaQueryListEvent) => (reduced = event.matches);
    const onVisible = () => (tabHidden = document.visibilityState === "hidden");
    let pictureBox: HTMLElement | undefined;
    let screenLive = false;
    let watcher: MutationObserver | undefined;
    onMount(() => {
        motionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
        reduced = motionQuery?.matches ?? false;
        motionQuery?.addEventListener?.("change", onMotion);
        document.addEventListener("visibilitychange", onVisible);
        onVisible();
    });
    onDestroy(() => {
        motionQuery?.removeEventListener?.("change", onMotion);
        document.removeEventListener?.("visibilitychange", onVisible);
        watcher?.disconnect();
        clearTimeout(stillTimer);
    });

    // The screen says when it is live (`data-live`); a still is taken once it is, and again at each new step
    function watchLive(node: HTMLElement) {
        const read = () =>
            (screenLive = node.querySelector('[data-testid="brickScreenView"]')?.getAttribute("data-live") === "yes");
        if (typeof MutationObserver !== "undefined") {
            watcher = new MutationObserver(read);
            watcher.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-live"] });
        }
        read();
        return {
            destroy() {
                watcher?.disconnect();
                screenLive = false;
            },
        };
    }

    let still: string | undefined;
    let stillAt: string | null = null;
    let stillOf: string | null = null;
    let stillTimer: ReturnType<typeof setTimeout> | undefined;
    $: key = stepKey(view?.job);
    $: if (!hasPicture(frame)) {
        still = undefined;
        stillAt = null;
        stillOf = null;
    }
    // eslint-disable-next-line svelte/infinite-reactive-loop -- taking the still sets `stillOf` to this step's key, so it is not due again
    $: if (reduced && screenLive && hasPicture(frame) && stillDue(stillOf, key)) scheduleStill(key, STILL_FIRST_MS, 0);
    /* eslint-disable svelte/infinite-reactive-loop */
    function scheduleStill(forKey: string, wait: number, tries: number) {
        clearTimeout(stillTimer);
        stillTimer = setTimeout(() => {
            const taken = stillFrom(pictureBox?.querySelector("canvas"));
            if (taken) {
                still = taken;
                stillAt = new Date().toISOString();
                stillOf = forKey;
            } else if (tries < STILL_TRIES) scheduleStill(forKey, STILL_STEP_MS, tries + 1);
        }, wait);
    }
    /* eslint-enable svelte/infinite-reactive-loop */
    $: stillTime = clockTime(stillAt, $locale);

    async function handBack() {
        const ok = await handBackScreen(brick.id);
        if (ok === false) warningMessageStore.addWarningMessage($LL.chat.brick.computer.failed());
    }

    // Stop is the bar's own path: it asks first when it would end several jobs; off from the tap until its request is over
    let stopping = false;
    function stop() {
        if (stopping) return;
        stopping = true;
        void askToEnd(brick, { stop: true }).finally(() => {
            stopping = false;
        });
    }

    // Watch takes the one screen connection: the card lets go of its own first
    async function openWatch() {
        if (opening) return;
        opening = true;
        await tick();
        openBrickScreen(brick);
        // eslint-disable-next-line require-atomic-updates -- one at a time: a second tap returned at the top
        opening = false;
    }
</script>

{#if frame !== null || model.kind === "done"}
    <li class="cpc-li" data-testid="brickComputerCardItem" use:seen={root}>
        {#if frame !== null}
            <div class="cpc" data-testid="brickComputerCard" data-frame={frame}>
                <div class="cpc-hd">
                    <span class="cpc-ic"><IconDeviceDesktop font-size="18" /></span>
                    <span class="cpc-tx">
                        <b>{$LL.chat.brick.computer.machine({ name: brick.name })}</b>
                        <span
                            class="cpc-l"
                            class:cpc-ask={frame === "waiting" || frame === "yours"}
                            data-testid="brickComputerCardLine">{line}</span
                        >
                    </span>
                    {#if hasPicture(frame) && (!reduced || stillTime)}
                        <span class="cpc-live" data-testid="brickComputerCardBadge">
                            {#if reduced}
                                {$LL.chat.brick.computerCard.stillAt({ time: stillTime })}
                            {:else}
                                <i class="cpc-dot" aria-hidden="true" />{$LL.chat.brick.computerCard.live()}
                            {/if}
                        </span>
                    {/if}
                </div>
                <!-- ph-no-capture: the picture (the live screen and the still copied from it) is private, so session replay never records it -->
                <div
                    class="cpc-pic ph-no-capture"
                    class:cpc-screen={hasPicture(frame)}
                    data-testid="brickComputerCardPicture"
                >
                    {#if hasPicture(frame)}
                        <div
                            class="cpc-view"
                            class:cpc-hidden={reduced}
                            aria-hidden="true"
                            bind:this={pictureBox}
                            use:sealed
                            use:watchLive
                        >
                            <BrickScreenView
                                brickId={brick.id}
                                title={$LL.chat.brick.computer.machine({ name: brick.name })}
                                inControl={false}
                                active={streaming}
                            />
                        </div>
                        {#if reduced}
                            {#if still}
                                <img
                                    class="cpc-still"
                                    src={still}
                                    alt=""
                                    aria-hidden="true"
                                    data-testid="brickComputerCardStill"
                                />
                            {:else}
                                <div class="cpc-wait"><IconLoader2 font-size="22" class="cpc-spin" /></div>
                            {/if}
                        {/if}
                        <button
                            type="button"
                            class="cpc-tap"
                            aria-label={$LL.chat.brick.computerCard.screenLabel({ name: brick.name, step: line })}
                            data-testid="brickComputerCardOpen"
                            on:click={openWatch}
                        />
                    {:else if frame === "background"}
                        <div class="cpc-background" role="status" data-testid="brickComputerCardBackground">
                            <IconDeviceDesktop font-size="26" />
                            <b>{$LL.chat.brick.computer.screenBackground()}</b>
                            <span>{progress || $LL.chat.brick.computer.screenBackgroundNone()}</span>
                            {#if progress && updated}
                                <small>{$LL.chat.brick.computer.screenBackgroundAt({ time: updated })}</small>
                            {/if}
                        </div>
                    {:else}
                        <div class="cpc-wait" data-testid="brickScreenConnecting">
                            <IconLoader2 font-size="22" class="cpc-spin" />
                        </div>
                    {/if}
                </div>
                <div class="cpc-acts">
                    <button
                        type="button"
                        class="cpc-quiet"
                        disabled={stopping}
                        data-testid="brickComputerCardStop"
                        on:click={stop}>{$LL.chat.brick.computer.stop()}</button
                    >
                    {#if frame === "yours"}
                        <button
                            type="button"
                            class="cpc-go"
                            data-testid="brickComputerCardHandBack"
                            disabled={$pendingHandBacks.has(brick.id)}
                            on:click={handBack}>{$LL.chat.brick.computer.barHandBack()}</button
                        >
                    {:else if frame !== "waking"}
                        <button type="button" class="cpc-go" data-testid="brickComputerCardWatch" on:click={openWatch}
                            >{frame === "waiting"
                                ? $LL.chat.brick.computer.takeOver()
                                : $LL.chat.brick.computer.watch()}</button
                        >
                    {/if}
                </div>
            </div>
        {:else if model.kind === "done"}
            <div class="cpc-done" data-testid="brickComputerCardDone">
                <span class="cpc-ok"><IconCheck font-size="16" /></span>
                <span class="cpc-dt">{$LL.chat.brick.computerCard.doneAt({ name: brick.name, time: doneTime })}</span>
                <button
                    type="button"
                    class="cpc-more"
                    data-testid="brickComputerCardActivity"
                    on:click={() => model.kind === "done" && openComputerJobs(brick, model.job)}
                    >{$LL.chat.brick.computerCard.activity()}<IconChevronRight class="cpc-cv" font-size="14" /></button
                >
            </div>
        {/if}
    </li>
{/if}

<style>
    .cpc-li {
        list-style: none;
        padding: 4px 8px 8px;
    }
    .cpc {
        padding: 10px;
        border-radius: 18px;
        background: rgba(10, 9, 24, 0.72);
        box-shadow: inset 0 0 0 1px rgba(167, 139, 250, 0.3), 0 0 22px rgba(134, 41, 252, 0.16);
        color: #fff;
    }
    .cpc-hd {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 8px;
    }
    .cpc-ic {
        flex: none;
        display: grid;
        place-items: center;
        width: 30px;
        height: 30px;
        border-radius: 10px;
        background: rgba(167, 139, 250, 0.16);
        color: #c9b6ff;
    }
    .cpc-tx {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
        line-height: 1.3;
        text-align: start;
    }
    .cpc-tx b {
        font-size: 14px;
    }
    .cpc-l {
        font-size: 12px;
        color: rgba(244, 242, 250, 0.66);
    }
    .cpc-ask {
        color: #ffd28a;
    }
    .cpc-live {
        flex: none;
        display: flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        font-weight: 700;
        color: #c9b6ff;
    }
    .cpc-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #a78bfa;
        box-shadow: 0 0 0 3px rgba(167, 139, 250, 0.25);
        animation: cpc-pulse 1.6s ease-in-out infinite;
    }
    @keyframes cpc-pulse {
        50% {
            box-shadow: 0 0 0 6px rgba(167, 139, 250, 0);
        }
    }
    /* The picture keeps the screen's own shape (1440x900) whatever the width of the chat */
    .cpc-pic {
        position: relative;
        aspect-ratio: 16 / 10;
        overflow: hidden;
        border-radius: 11px;
        background: rgb(var(--u-ink));
    }
    .cpc-background {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        padding: 12px;
        gap: 6px;
        font-size: 13px;
        color: #c9b6ff;
    }
    .cpc-background span {
        color: #fff;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        overflow-wrap: anywhere;
    }
    .cpc-screen {
        /* The picture itself is never mirrored */
        direction: ltr;
    }
    .cpc-view {
        position: absolute;
        inset: 0;
    }
    .cpc-hidden {
        visibility: hidden;
    }
    .cpc-still {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: contain;
    }
    .cpc-wait {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        color: rgb(255 255 255 / 0.6);
        pointer-events: none;
    }
    :global(.cpc-spin) {
        animation: cpc-turn 1s linear infinite;
    }
    @keyframes cpc-turn {
        to {
            transform: rotate(360deg);
        }
    }
    /* Every tap on the picture opens Watch; nothing reaches the screen under it */
    .cpc-tap {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
        cursor: pointer;
    }
    .cpc-acts {
        display: flex;
        gap: 6px;
        margin-top: 8px;
    }
    .cpc-quiet,
    .cpc-go {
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
    .cpc-quiet {
        background: rgba(255, 255, 255, 0.1);
    }
    .cpc-go {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .cpc-quiet:disabled {
        opacity: 0.6;
    }
    .cpc-done {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 10px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.06);
        font-size: 12px;
        color: #f4f2fa;
    }
    .cpc-ok {
        flex: none;
        display: grid;
        place-items: center;
        color: #8be0a4;
    }
    .cpc-dt {
        flex: 1;
        min-width: 0;
    }
    .cpc-more {
        flex: none;
        display: inline-flex;
        align-items: center;
        min-height: 44px;
        margin: 0;
        padding: 0 4px;
        border: 0;
        background: none;
        font: inherit;
        font-weight: 700;
        color: #c9b6ff;
        cursor: pointer;
    }
    .cpc-more :global(.cpc-cv) {
        margin-inline-start: 2px;
    }
    :global([dir="rtl"]) .cpc-more :global(.cpc-cv) {
        transform: scaleX(-1);
    }
    @media (prefers-reduced-motion: reduce) {
        .cpc-dot,
        :global(.cpc-spin) {
            animation: none;
        }
    }
</style>
