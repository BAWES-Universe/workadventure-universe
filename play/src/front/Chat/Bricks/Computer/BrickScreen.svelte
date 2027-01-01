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
    import { brickPictureUrl } from "../Brick";
    import {
        brickComputerAction,
        brickComputers,
        brickTakeOver,
        followBrickComputer,
        followJobActivity,
        handBackScreen,
        pendingHandBacks,
        jobActivities,
        jobBackgrounds,
        jobBackgroundAts,
        jobBackgroundSteps,
        loadBrickComputer,
        readBrowserPage,
        showPhonePage,
        hidePhonePage,
        openPhoneAddress,
    } from "./BrickComputerStore";
    import {
        canWatch,
        holdsComputer,
        isOwnBrowser,
        jobsStopEnds,
        latestStepOf,
        personHasScreen,
        sentenceStart,
        type BrowserPage,
        type PhonePageArea,
    } from "./BrickComputer";
    import { checkStopped, stopTroubleWords } from "./EndComputerJobs";
    import { askToEnd } from "./OpenComputerJobs";
    import type { BrickRef } from "./BrickScreenStore";
    import BrickScreenView from "./BrickScreenView.svelte";
    import {
        ADDRESS_MAX,
        BROWSER_BACK,
        BROWSER_RELOAD,
        KEY_ENTER,
        KEY_ESCAPE,
        KEY_TAB,
        keysForAddress,
        webAddress,
    } from "./screenKeys";
    import { isHandheld, seenHint, markHintSeen, type ScreenHint } from "./screenDevice";
    import {
        IconAlertTriangle,
        IconArrowLeft,
        IconArrowsDiagonal,
        IconArrowsMaximize,
        IconArrowsMinimize,
        IconArrowsVertical,
        IconChevronLeft,
        IconCircleCheck,
        IconCircleDot,
        IconClock,
        IconDeviceDesktopAnalytics,
        IconDeviceDesktop,
        IconDeviceMobile,
        IconDots,
        IconHandFinger,
        IconId,
        IconKeyboard,
        IconLoader2,
        IconLock,
        IconRefresh,
        IconWorld,
        IconX,
        IconZoomIn,
    } from "@wa-icons";

    export let brick: BrickRef;
    export let onClose: () => void;
    /** On a phone: whether the screen fills the window, and the tap that changes it (Expand / Restore, game #2172). Absent where there is nothing to change. */
    export let expansion: { expanded: boolean; toggle: () => void } | undefined = undefined;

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

    // ---------- A phone or tablet (item 53) ----------

    const handheld = isHandheld();
    let screenView: BrickScreenView | undefined;
    // Until the screen is connected, an address or a key would be lost: the browser's row waits for it
    let screenLive = false;
    let keyboardOpen = false;
    // Each hint shows until "Got it" or the screen closes, once on each device
    function seenOnce(node: HTMLElement, hint: ScreenHint) {
        // A phone on its side leaves no room for the words (see the styles): a hint nobody saw is still to be shown
        if (getComputedStyle(node).display !== "none") markHintSeen(hint);
    }
    const watchHintNew = handheld && !seenHint("watch");
    const controlHintNew = handheld && !seenHint("control");
    let watchHintClosed = false;
    let controlHintClosed = false;
    $: watchHint = watchHintNew && !watchHintClosed && !inControl && watching;
    $: controlHint = controlHintNew && !controlHintClosed && inControl && !keyboardOpen;
    // "Open browser" in the chat: one tap opens the screen and takes over. Once, as soon as the job is known
    let takeOverAsked = brick.takeOver === true;
    $: if (takeOverAsked && job) {
        takeOverAsked = false;
        if (!inControl && holdsComputer(job) && !isOwnBrowser(job)) takeOverAction("take-over");
    }

    // ---------- The phone page (items 26 and 27) ----------

    // While the person holds the computer from a phone held upright, its browser lays pages out for a phone, and only that
    // part of the screen is shown. Never while Brick works: the page Brick sees would change under it.
    /** How often the computer is told the page is still wanted; it goes back by itself when nobody says so. */
    const PAGE_KEEP_MS = 30_000;
    /** "Whole screen" says no until "Phone page" is picked again. */
    let pageWanted = true;
    let sideways = false;
    let spaceWide = 0;
    let spaceHigh = 0;
    let phoneArea: PhonePageArea | null = null;
    $: region = phoneArea ? { x: 0, y: phoneArea.top, width: phoneArea.width, height: phoneArea.height } : null;
    $: phonePage = handheld && !sideways && inControl && watching && !restarting && pageWanted;
    // The page this screen has asked for: its size stays for as long as it is shown (the keyboard never resizes it)
    let pageAsked: { brickId: string; width: number; height: number } | undefined;
    let pageRun = 0;
    /** The browser may still fill the screen: from the moment the page is asked for until the computer says its own layout is back. */
    let pageFull = false;
    let pageKeep: ReturnType<typeof setInterval> | undefined;
    // One call at a time, in the order they were made: an "off" is never overtaken by an earlier "on"
    let pageCalls: Promise<unknown> = Promise.resolve();
    $: syncPhonePage(phonePage, brick.id, spaceWide > 0 && spaceHigh > 0);
    function syncPhonePage(on: boolean, brickId: string, measured: boolean) {
        if (pageAsked && (!on || pageAsked.brickId !== brickId)) endPage(inControl);
        if (!on || pageAsked || !measured) return;
        pageAsked = { brickId, width: Math.round(spaceWide), height: Math.round(spaceHigh) };
        pageFull = true;
        const run = ++pageRun;
        keepPage(run);
        pageKeep = setInterval(() => keepPage(run), PAGE_KEEP_MS);
    }
    function keepPage(run: number) {
        const asked = pageAsked;
        if (!asked || run !== pageRun || document.visibilityState === "hidden") return;
        pageCalls = pageCalls.then(async () => {
            if (gone || run !== pageRun) return;
            const area = await showPhonePage(asked.brickId, { width: asked.width, height: asked.height });
            if (gone || run !== pageRun) return;
            if (area) {
                phoneArea = area;
            } else if (!phoneArea) {
                // It could not be shown: the whole screen stays, and the choice says so. A later miss keeps what is shown.
                endPage(inControl);
                pageWanted = false;
                warningMessageStore.addWarningMessage($LL.chat.brick.screenTouch.phonePageFailed());
            }
        });
    }
    /** `tell`: the person still holds the computer, so it is asked for its own layout. A hand back does that by itself. */
    function endPage(tell: boolean) {
        const asked = pageAsked;
        pageAsked = undefined;
        phoneArea = null;
        pageRun += 1;
        if (pageKeep !== undefined) clearInterval(pageKeep);
        // A hand back puts the layout back by itself. Else it counts as filling the screen until the computer says it does not
        if (!tell) pageFull = false;
        const run = pageRun;
        if (asked && tell)
            pageCalls = pageCalls.then(async () => {
                if ((await hidePhonePage(asked.brickId)) && run === pageRun) pageFull = false;
            });
    }
    onMount(() => {
        const turned = handheld ? window.matchMedia?.("(orientation: landscape) and (max-height: 500px)") : undefined;
        const read = () => (sideways = turned?.matches === true);
        read();
        turned?.addEventListener?.("change", read);
        const seen = () => keepPage(pageRun);
        document.addEventListener("visibilitychange", seen);
        return () => {
            turned?.removeEventListener?.("change", read);
            document.removeEventListener("visibilitychange", seen);
            endPage(inControl);
        };
    });
    let menuOpen = false;
    $: if (!inControl) menuOpen = false;
    // Its picture: one of the Brick pictures, or the plain one for a look that has to be drawn
    $: face = brickPictureUrl(brick.characterTextureId);

    // ---------- The owner's own open browser (item 54) ----------

    // Kept after the job goes, so the screen can say the browser is closed rather than that nothing is there
    let browsing = false;
    $: if (job) browsing = isOwnBrowser(job);
    $: ownBrowserInHand = browsing && inControl && watching;
    /** The address row: the own browser anywhere, and on a phone any computer in the person's hands. */
    $: addressShown = (ownBrowserInHand || (handheld && inControl && watching)) && !restarting;

    /** How often the address field is read again while it is shown. */
    const PAGE_POLL_MS = 4000;
    /** How soon after the person goes somewhere the field is read again. */
    const PAGE_AFTER_MS = 1500;
    let page: BrowserPage | null = null;
    let address = "";
    let editing = false;
    $: if (!editing) address = page?.host ?? "";
    function readPage() {
        if (!addressShown || document.visibilityState === "hidden") return;
        const brickAtRead = brick.id;
        void readBrowserPage(brickAtRead).then((read) => {
            if (!gone && brick.id === brickAtRead && read !== undefined) page = read;
        });
    }
    // Read as soon as the browser is theirs, then every few seconds
    $: if (addressShown) readPage();
    let pageSoon: ReturnType<typeof setTimeout> | undefined;
    onMount(() => {
        const poll = setInterval(readPage, PAGE_POLL_MS);
        return () => {
            clearInterval(poll);
            if (pageSoon) clearTimeout(pageSoon);
        };
    });
    function readPageSoon() {
        if (pageSoon) clearTimeout(pageSoon);
        pageSoon = setTimeout(readPage, PAGE_AFTER_MS);
    }
    function browse(strokes: Parameters<BrickScreenView["pressKeys"]>[0]) {
        screenView?.pressKeys(strokes);
        readPageSoon();
    }
    let addressBox: HTMLInputElement | undefined;
    function editAddress() {
        editing = true;
        addressBox?.select();
    }
    /** The phone page fills the screen, where the browser has no address bar for keys to reach: Orbit opens the address. */
    function openOnPhonePage() {
        const typed = address.trim();
        addressBox?.blur();
        if (!typed) return;
        const brickId = brick.id;
        // After the calls already on their way: the phone page is on before it is asked to open something in it
        pageCalls = pageCalls
            .then(async () => {
                // "Whole screen" went unanswered: asked once more, as it may have worked and only the answer was lost
                const run = pageRun;
                if (!pageAsked && pageFull && (await hidePhonePage(brickId)) && run === pageRun) {
                    // Nothing else sets this while this call is waited for: a new page would have raised the run
                    // eslint-disable-next-line require-atomic-updates
                    pageFull = false;
                    if (!gone && brick.id === brickId) typeAddress(typed);
                    return;
                }
                const opened = await openPhoneAddress(brickId, webAddress(typed));
                if (gone) return;
                if (!opened) warningMessageStore.addWarningMessage($LL.chat.brick.browser.openFailed());
                readPageSoon();
            })
            // Whatever goes wrong here, the calls after this one are still made
            .catch((error) => console.warn("Could not open an address on a Brick's computer", error));
    }
    function typeAddress(typed: string) {
        if (!screenLive) return warningMessageStore.addWarningMessage($LL.chat.brick.browser.openFailed());
        const strokes = keysForAddress(typed);
        if (strokes.length > 0) browse(strokes);
    }
    function goToAddress() {
        if (pageFull) return openOnPhonePage();
        // Not connected yet, or the connection dropped: what was typed stays for when it is back
        if (!screenLive) return;
        const strokes = keysForAddress(address);
        addressBox?.blur();
        if (strokes.length > 0) browse(strokes);
    }

    // In control on a phone, and in the person's own browser anywhere, the top of the screen says so in its own colour, with Hand back always there
    $: handBar = (handheld || browsing) && inControl && !restarting;

    // A phone held sideways: the screen fills it, with a narrow row of buttons beside it (picture b-land)
    $: rail = handheld && sideways && watching && !restarting && !showBlock && !stopTrouble;
    // A phone held upright, watching: the header says what Brick is doing and has Take over (picture b-whole)
    $: watchBar = handheld && !inControl && watching && !restarting && !browsing;
    $: canTakeOver = !inControl && holdsComputer(job) && !browsing;

    // The phone's keyboard takes the lower half of the page without the page getting any shorter: the screen and the row of keys
    // are drawn in the part that is still visible, so the row rides above the keyboard
    let root: HTMLDivElement | undefined;
    function fitAboveKeyboard() {
        const visible = window.visualViewport;
        if (!root || !visible) return;
        if (!keyboardOpen) {
            root.style.height = "";
            return;
        }
        const top = root.getBoundingClientRect().top;
        root.style.height = `${Math.max(200, visible.offsetTop + visible.height - top)}px`;
    }
    function keyboardChanged(open: boolean) {
        keyboardOpen = open;
        fitAboveKeyboard();
    }
    onMount(() => {
        const visible = window.visualViewport;
        if (!handheld || !visible) return;
        visible.addEventListener("resize", fitAboveKeyboard);
        visible.addEventListener("scroll", fitAboveKeyboard);
        return () => {
            visible.removeEventListener("resize", fitAboveKeyboard);
            visible.removeEventListener("scroll", fitAboveKeyboard);
        };
    });
    // A tap on a key of the row must not take the text box's place, which would close the keyboard
    const keepKeyboard = (event: Event) => event.preventDefault();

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
        // Returning from the full screen to the card or bar keeps one Hand back in flight.
        const result = action === "hand-back" ? handBackScreen(brick.id) : brickComputerAction(brick.id, action, shown);
        result
            .then((ok) => {
                if (ok === undefined) return;
                if (gone || brick.id !== brickAtTap) {
                    if (!ok) warningMessageStore.addWarningMessage($LL.chat.brick.computer.failed());
                    return;
                }
                if (!ok) warningMessageStore.addWarningMessage($LL.chat.brick.computer.failed());
                // Their own browser closes when it is handed back, and the screen with it
                else if (action === "hand-back" && browsing) onClose();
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

<div class="bs" class:handheld class:rail bind:this={root} data-testid="brickScreen">
    {#if rail}
        <!-- Held sideways: nothing above or below the screen -->
    {:else if handBar}
        <div class="bs-hand" data-testid="brickScreenHandBar">
            <button
                type="button"
                class="bs-hand-back"
                aria-label={$LL.chat.brick.computer.screenBack()}
                on:click={onClose}><IconChevronLeft font-size="20" /></button
            >
            {#if handheld}<img class="bs-face" src={face} alt="" width="32" height="32" />{/if}
            <span class="bs-tx"
                ><span class="bs-h">{$LL.chat.brick.screenTouch.inControlTitle()}</span><span class="bs-l"
                    >{#if runningHeld}{$LL.chat.brick.computer.screenInControlRunning()}{:else if browsing}{#if page}<bdi
                                dir="ltr">{page.host}</bdi
                            >{:else}{$LL.chat.brick.browser.title()}{/if}{:else}{$LL.chat.brick.screenTouch.inControlWaits(
                            { name: brick.name }
                        )}{/if}</span
                ></span
            >
            <!-- Full width, the bar is as the mock has it. Someone who had restored the screen into the chat can still fill the window -->
            {#if expansion && !expansion.expanded}
                <button
                    type="button"
                    class="bs-expand"
                    aria-label={$LL.chat.brick.computer.screenExpand()}
                    title={$LL.chat.brick.computer.screenExpand()}
                    data-testid="brickScreenExpand"
                    on:click={expansion.toggle}
                >
                    <IconArrowsMaximize font-size="18" />
                </button>
            {/if}
            <button
                type="button"
                class="bs-hand-go"
                disabled={busy || $pendingHandBacks.has(brick.id)}
                data-testid="brickScreenHandBack"
                on:click={() => act("hand-back")}>{$LL.chat.brick.screenTouch.handBack()}</button
            >
        </div>
    {:else if watchBar}
        <div class="bs-top" data-testid="brickScreenWatchBar">
            <button
                type="button"
                class="bs-hand-back"
                aria-label={$LL.chat.brick.computer.screenBack()}
                on:click={onClose}><IconChevronLeft font-size="20" /></button
            >
            <img class="bs-face" src={face} alt="" width="32" height="32" />
            <span class="bs-tx" data-testid="brickScreenNow"
                ><span class="bs-h"
                    >{job?.status === "waiting"
                        ? $LL.chat.brick.screenTouch.needsYouTitle({ name: brick.name })
                        : $LL.chat.brick.screenTouch.worksTitle({ name: brick.name })}</span
                ><span class="bs-l">{job?.stepLabel ?? job?.title ?? $LL.chat.brick.computer.screenWatching()}</span
                ></span
            >
            {#if expansion}
                <button
                    type="button"
                    class="bs-expand"
                    aria-label={expansion.expanded
                        ? $LL.chat.brick.computer.screenRestore()
                        : $LL.chat.brick.computer.screenExpand()}
                    title={expansion.expanded
                        ? $LL.chat.brick.computer.screenRestore()
                        : $LL.chat.brick.computer.screenExpand()}
                    data-testid="brickScreenExpand"
                    on:click={expansion.toggle}
                >
                    {#if expansion.expanded}<IconArrowsMinimize font-size="18" />{:else}<IconArrowsMaximize
                            font-size="18"
                        />{/if}
                </button>
            {/if}
            {#if canTakeOver}
                <button
                    type="button"
                    class="bs-over"
                    disabled={busy}
                    data-testid="brickScreenTakeOver"
                    on:click={() => takeOverAction("take-over")}
                    >{acting === "take-over"
                        ? $LL.chat.brick.computer.gettingItReady()
                        : $LL.chat.brick.computer.takeOver()}</button
                >
            {/if}
        </div>
    {:else}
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
        >
            <svelte:fragment slot="trailing">
                {#if expansion}
                    <button
                        type="button"
                        class="bs-expand"
                        aria-label={expansion.expanded
                            ? $LL.chat.brick.computer.screenRestore()
                            : $LL.chat.brick.computer.screenExpand()}
                        title={expansion.expanded
                            ? $LL.chat.brick.computer.screenRestore()
                            : $LL.chat.brick.computer.screenExpand()}
                        data-testid="brickScreenExpand"
                        on:click={expansion.toggle}
                    >
                        {#if expansion.expanded}<IconArrowsMinimize font-size="18" />{:else}<IconArrowsMaximize
                                font-size="18"
                            />{/if}
                    </button>
                {/if}
            </svelte:fragment>
        </PanelHeader>
    {/if}
    {#if browsing && !rail}
        <!-- Said whenever the browser's screen is, the phone's keyboard open or not -->
        <p class="bs-kept" data-testid="brickScreenBrowserKept">
            {$LL.chat.brick.browser.keptHere({ name: brick.name })}
        </p>
    {/if}
    {#if addressShown && !rail}
        <!-- The browser's own back and reload, and its address, for a screen too small to aim at them. On a phone the row is
             the address with reload in it, and the rest is behind "More" (picture b-phone) -->
        <div class="bs-nav" data-testid="brickScreenBrowserRow">
            {#if !handheld}
                <button
                    type="button"
                    class="bs-key"
                    aria-label={$LL.chat.brick.browser.back()}
                    title={$LL.chat.brick.browser.back()}
                    data-testid="brickScreenBrowserBack"
                    disabled={!screenLive}
                    on:click={() => browse(BROWSER_BACK)}
                    ><span class="bs-mirror"><IconArrowLeft font-size="18" /></span></button
                >
                <button
                    type="button"
                    class="bs-key"
                    aria-label={$LL.chat.brick.browser.reload()}
                    title={$LL.chat.brick.browser.reload()}
                    data-testid="brickScreenBrowserReload"
                    disabled={!screenLive}
                    on:click={() => browse(BROWSER_RELOAD)}><IconRefresh font-size="18" /></button
                >
            {/if}
            <!-- An address is read left to right in every language, its lock first, as a browser has it -->
            <form class="bs-address" dir="ltr" on:submit|preventDefault={goToAddress}>
                {#if page?.secure && !editing}
                    <span class="bs-lock" title={$LL.chat.brick.browser.secure()} data-testid="brickScreenBrowserLock"
                        ><IconLock font-size="14" /></span
                    >
                {:else}
                    <span class="bs-lock"><IconWorld font-size="14" /></span>
                {/if}
                <input
                    bind:this={addressBox}
                    bind:value={address}
                    type="text"
                    inputmode="url"
                    enterkeyhint="go"
                    autocapitalize="off"
                    autocorrect="off"
                    autocomplete="off"
                    spellcheck="false"
                    maxlength={ADDRESS_MAX}
                    readonly={!screenLive}
                    aria-label={$LL.chat.brick.browser.address()}
                    placeholder={$LL.chat.brick.browser.addressPlaceholder()}
                    data-testid="brickScreenBrowserAddress"
                    on:focus={editAddress}
                    on:blur={() => (editing = false)}
                />
                {#if handheld}
                    <button
                        type="button"
                        class="bs-reload"
                        aria-label={$LL.chat.brick.browser.reload()}
                        data-testid="brickScreenBrowserReload"
                        disabled={!screenLive}
                        on:click={() => browse(BROWSER_RELOAD)}><IconRefresh font-size="16" /></button
                    >
                {/if}
            </form>
            {#if handheld}
                <button
                    type="button"
                    class="bs-key bs-more"
                    aria-label={$LL.chat.brick.screenTouch.more()}
                    aria-haspopup="true"
                    aria-expanded={menuOpen}
                    data-testid="brickScreenMore"
                    on:click={() => (menuOpen = !menuOpen)}><IconDots font-size="18" /></button
                >
                {#if menuOpen}
                    <div class="bs-menu" data-testid="brickScreenMenu">
                        <button
                            type="button"
                            data-testid="brickScreenBrowserBack"
                            disabled={!screenLive}
                            on:click={() => {
                                menuOpen = false;
                                browse(BROWSER_BACK);
                            }}
                            ><span class="bs-mirror"><IconArrowLeft font-size="18" /></span
                            >{$LL.chat.brick.browser.back()}</button
                        >
                        {#if !sideways && pageWanted}
                            <button
                                type="button"
                                data-testid="brickScreenWholeScreen"
                                on:click={() => {
                                    menuOpen = false;
                                    pageWanted = false;
                                }}
                                ><IconDeviceDesktop font-size="18" />{$LL.chat.brick.screenTouch.wholeScreen()}</button
                            >
                        {/if}
                    </div>
                {/if}
            {/if}
        </div>
    {/if}
    {#if handheld && watching && !rail && !restarting && !sideways && !showBlock && (!inControl || !pageWanted)}
        <div class="bs-seg" role="group" data-testid="brickScreenViewChoice">
            <button
                type="button"
                aria-pressed={inControl && pageWanted}
                disabled={!inControl}
                data-testid="brickScreenPhonePage"
                on:click={() => (pageWanted = true)}
                ><IconDeviceMobile font-size="17" />{$LL.chat.brick.screenTouch.phonePage()}</button
            >
            <button
                type="button"
                aria-pressed={!inControl || !pageWanted}
                data-testid="brickScreenWhole"
                on:click={() => (pageWanted = false)}
                ><IconDeviceDesktop font-size="17" />{$LL.chat.brick.screenTouch.wholeScreen()}</button
            >
        </div>
    {/if}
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
                    bind:this={screenView}
                    brickId={brick.id}
                    title={$LL.chat.brick.computer.machine({ name: brick.name })}
                    {inControl}
                    active={watching}
                    {handheld}
                    brickName={brick.name}
                    {region}
                    onSpace={(width, height) => {
                        spaceWide = width;
                        spaceHigh = height;
                    }}
                    onKeyboard={keyboardChanged}
                    onLive={(isLive) => (screenLive = isLive)}
                >
                    <svelte:fragment slot="under">
                        {#if !rail && !inControl}
                            <p class="bs-turn" data-testid="brickScreenTurnHint">
                                {$LL.chat.brick.screenTouch.turnSideways()}
                                {#if canTakeOver}{$LL.chat.brick.screenTouch.phoneAfterTakeOver()}{/if}
                            </p>
                        {/if}
                        {#if watchHint && !rail}
                            <div class="bs-hint" use:seenOnce={"watch"} data-testid="brickScreenWatchHint">
                                <p>
                                    <IconCircleDot font-size="16" />{$LL.chat.brick.screenTouch.watchNothing({
                                        name: brick.name,
                                    })}
                                </p>
                                <p><IconArrowsDiagonal font-size="16" />{$LL.chat.brick.screenTouch.watchZoom()}</p>
                                <p><IconHandFinger font-size="16" />{$LL.chat.brick.screenTouch.watchTakeOver()}</p>
                                <button type="button" on:click={() => (watchHintClosed = true)}
                                    >{$LL.chat.brick.screenTouch.gotIt()}</button
                                >
                            </div>
                        {/if}
                    </svelte:fragment>
                </BrickScreenView>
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
        {:else if browsing}
            <p class="bs-none" data-testid="brickScreenBrowserClosed">
                {$LL.chat.brick.browser.closed({ name: brick.name })}
            </p>
        {:else}
            <p class="bs-none" data-testid="brickScreenNone">{$LL.chat.brick.computer.screenNone()}</p>
        {/if}
    </div>

    {#if rail}
        <div class="bs-rail" data-testid="brickScreenRail">
            <button type="button" class="bs-round" aria-label={$LL.chat.brick.computer.screenBack()} on:click={onClose}
                ><IconX font-size="20" /></button
            >
            <span class="bs-rail-mid">
                {#if inControl}
                    <button
                        type="button"
                        class="bs-round"
                        aria-label={$LL.chat.brick.screenTouch.keyboard()}
                        aria-pressed={keyboardOpen}
                        data-testid="brickScreenKeyboard"
                        on:pointerdown={keepKeyboard}
                        on:mousedown={keepKeyboard}
                        on:click={() => (keyboardOpen ? screenView?.closeKeyboard() : screenView?.openKeyboard())}
                        ><IconKeyboard font-size="20" /></button
                    >
                {/if}
                <button
                    type="button"
                    class="bs-round"
                    aria-label={$LL.chat.brick.screenTouch.zoom()}
                    data-testid="brickScreenZoom"
                    on:click={() => screenView?.toggleZoom()}><IconZoomIn font-size="20" /></button
                >
            </span>
            {#if inControl}
                <button
                    type="button"
                    class="bs-round bs-hands"
                    aria-label={$LL.chat.brick.screenTouch.handBack()}
                    title={$LL.chat.brick.screenTouch.handBack()}
                    disabled={busy || $pendingHandBacks.has(brick.id)}
                    data-testid="brickScreenHandBack"
                    on:click={() => act("hand-back")}><IconCircleCheck font-size="23" /></button
                >
            {:else if canTakeOver}
                <button
                    type="button"
                    class="bs-round bs-hands"
                    aria-label={$LL.chat.brick.computer.takeOver()}
                    title={$LL.chat.brick.computer.takeOver()}
                    disabled={busy}
                    data-testid="brickScreenTakeOver"
                    on:click={() => takeOverAction("take-over")}><IconHandFinger font-size="23" /></button
                >
            {:else}
                <span />
            {/if}
        </div>
    {:else if handheld && inControl && watching && !showBlock && !restarting}
        <!-- The keys a phone keyboard does not have, and the way to open it -->
        <div class="bs-keys" data-testid="brickScreenKeyRow">
            <button
                type="button"
                class="bs-key wide"
                class:on={keyboardOpen}
                aria-pressed={keyboardOpen}
                data-testid="brickScreenKeyboard"
                on:pointerdown={keepKeyboard}
                on:mousedown={keepKeyboard}
                on:click={() => (keyboardOpen ? screenView?.closeKeyboard() : screenView?.openKeyboard())}
                ><IconKeyboard font-size="18" />{keyboardOpen
                    ? $LL.chat.brick.screenTouch.hide()
                    : $LL.chat.brick.screenTouch.keyboard()}</button
            >
            <button
                type="button"
                class="bs-key"
                dir="ltr"
                on:pointerdown={keepKeyboard}
                on:mousedown={keepKeyboard}
                on:click={() => screenView?.pressKey(KEY_ESCAPE)}>{$LL.chat.brick.screenTouch.esc()}</button
            >
            <button
                type="button"
                class="bs-key"
                dir="ltr"
                on:pointerdown={keepKeyboard}
                on:mousedown={keepKeyboard}
                on:click={() => screenView?.pressKey(KEY_TAB)}>{$LL.chat.brick.screenTouch.tab()}</button
            >
            <button
                type="button"
                class="bs-key"
                dir="ltr"
                on:pointerdown={keepKeyboard}
                on:mousedown={keepKeyboard}
                on:click={() => screenView?.pressKey(KEY_ENTER)}>{$LL.chat.brick.screenTouch.enter()}</button
            >
        </div>
        {#if keyboardOpen}
            <p class="bs-note" data-testid="brickScreenTypingNote">
                {$LL.chat.brick.screenTouch.typingNote({ name: brick.name })}
            </p>
        {/if}
    {/if}

    {#if rail}
        <!-- Nothing below the screen -->
    {:else if inControl && job?.ready && !filledFor}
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
    {:else if !restarting && !rail}
        <div class="bs-actions" class:watch={!inControl}>
            {#if inControl && browsing && !keyboardOpen}
                <p class="bs-note" data-testid="brickScreenBrowserNote">
                    {$LL.chat.brick.browser.typingOn({ name: brick.name })}
                    {$LL.chat.brick.browser.countsNow()}
                </p>
            {:else if inControl && !keyboardOpen}
                <p class="bs-note" class:warn={runningHeld} data-testid="brickScreenControlLine">
                    {runningHeld
                        ? $LL.chat.brick.computer.screenControlRunningLine({ name: brick.name })
                        : $LL.chat.brick.computer.screenControlLine({ name: brick.name })}
                </p>
            {/if}
            {#if controlHint}
                <div class="bs-hint" use:seenOnce={"control"} data-testid="brickScreenControlHint">
                    <p><IconCircleDot font-size="16" />{$LL.chat.brick.screenTouch.hintTap()}</p>
                    <p><IconArrowsVertical font-size="16" />{$LL.chat.brick.screenTouch.hintScroll()}</p>
                    <p><IconKeyboard font-size="16" />{$LL.chat.brick.screenTouch.hintKeyboard()}</p>
                    <button type="button" on:click={() => (controlHintClosed = true)}
                        >{$LL.chat.brick.screenTouch.gotIt()}</button
                    >
                </div>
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
            {#if !inControl && browsing && holdsComputer(job)}
                <div class="bs-now" role="status" data-testid="brickScreenBrowserOpening">
                    <span class="bs-spin"><IconLoader2 font-size="22" /></span>
                    <span class="bs-tx"><span class="bs-h">{$LL.chat.brick.browser.barOpening()}</span></span>
                </div>
            {:else if !inControl && holdsComputer(job) && !watchBar}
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
                {#if inControl && handBar}
                    <!-- Hand back is in the bar at the top -->
                {:else if inControl}
                    <button
                        type="button"
                        class={lastStep ? "bs-go" : "bs-quiet"}
                        disabled={busy || $pendingHandBacks.has(brick.id)}
                        data-testid="brickScreenHandBack"
                        on:click={() => act("hand-back")}
                        >{$LL.chat.brick.computer.handBack({ name: brick.name })}</button
                    >
                {:else if holdsComputer(job) && !browsing}
                    <PageButton tall disabled={busy} testId="brickScreenStop" on:click={() => act("stop")}
                        >{stopping
                            ? $LL.chat.brick.computer.stopping()
                            : stopTrouble
                            ? $LL.chat.brick.computer.stopAgain()
                            : $LL.chat.brick.computer.stop()}</PageButton
                    >
                    {#if !watchBar}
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
                {/if}
            </div>
        </div>
    {/if}
</div>

<style>
    /* In control, and watching on a phone: one bar with the way back, whose screen it is, and the one button */
    .bs-hand,
    .bs-top {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 2px;
    }
    .bs-hand .bs-tx,
    .bs-top .bs-tx {
        flex: 1;
    }
    .bs-face {
        flex: none;
        image-rendering: pixelated;
    }
    .bs-over {
        flex: none;
        min-height: 40px;
        margin: 0;
        padding: 0 16px;
        border: 1px solid rgb(255 255 255 / 0.18);
        border-radius: 999px;
        background: rgb(255 255 255 / 0.08);
        color: #fff;
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
    }
    /* Phone page or the whole screen */
    .bs-seg {
        display: flex;
        padding: 3px;
        border-radius: 999px;
        background: rgb(0 0 0 / 0.35);
    }
    .bs-seg button {
        display: flex;
        flex: 1;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-height: 38px;
        margin: 0;
        padding: 0 12px;
        border: 0;
        border-radius: 999px;
        background: transparent;
        color: rgb(255 255 255 / 0.75);
        font: inherit;
        font-size: 13.5px;
        font-weight: 700;
        cursor: pointer;
    }
    .bs-seg button[aria-pressed="true"] {
        background: linear-gradient(90deg, #8629fc, #4156f6);
        color: #fff;
    }
    .bs-seg button:disabled {
        opacity: 0.45;
        cursor: default;
    }
    .bs-turn {
        margin: 0;
        text-align: center;
        font-size: 13px;
        color: rgb(255 255 255 / 0.65);
    }
    /* A phone held sideways: the screen, and a column of round buttons at its end */
    .bs.rail {
        flex-direction: row;
        align-items: stretch;
        gap: 0;
        padding: 0;
    }
    .bs.rail .bs-screen {
        flex: 1;
        min-width: 0;
        border-radius: 0;
    }
    /* Sideways the screen goes to the phone's edges */
    .bs.rail :global(.bsv-box) {
        border-radius: 0;
    }
    .bs-rail {
        display: flex;
        flex: none;
        flex-direction: column;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        width: 72px;
        padding: 12px 0;
    }
    .bs-rail-mid {
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    .bs-round {
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        margin: 0;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: rgb(255 255 255 / 0.1);
        color: #fff;
        cursor: pointer;
    }
    .bs-round[aria-pressed="true"],
    .bs-hands {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .bs-hands {
        width: 52px;
        height: 52px;
    }
    .bs-hand-back {
        display: grid;
        place-items: center;
        flex: none;
        width: 44px;
        height: 44px;
        margin: -5px 0;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: rgba(255, 255, 255, 0.1);
        color: #fff;
        cursor: pointer;
    }
    :global([dir="rtl"]) .bs-hand-back :global(svg) {
        transform: scaleX(-1);
    }
    .bs-hand-go {
        flex: none;
        min-height: 44px;
        margin: 0;
        padding: 6px 16px;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        color: #fff;
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
    }
    .bs-hand-go:disabled {
        opacity: 0.6;
    }
    .bs.handheld .bs-screen {
        background: transparent;
        box-shadow: none;
        border-radius: 0;
    }
    .bs-keys {
        display: flex;
        gap: 8px;
    }
    .bs-key {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        flex: 0 0 auto;
        min-width: 52px;
        min-height: 44px;
        margin: 0;
        padding: 0 10px;
        border: 0;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
    }
    .bs-nav {
        position: relative;
        display: flex;
        gap: 8px;
    }
    .bs-reload {
        display: grid;
        place-items: center;
        flex: none;
        width: 36px;
        height: 36px;
        margin: 0;
        padding: 0;
        border: 0;
        background: none;
        color: rgb(255 255 255 / 0.75);
        cursor: pointer;
    }
    .bs-nav .bs-more {
        border-radius: 50%;
    }
    .bs-menu {
        position: absolute;
        z-index: 2;
        top: calc(100% + 4px);
        inset-inline-end: 0;
        display: flex;
        flex-direction: column;
        min-width: 190px;
        padding: 6px;
        border-radius: 14px;
        background: #26223a;
        box-shadow: 0 8px 24px rgb(0 0 0 / 0.45);
    }
    .bs-menu button {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 44px;
        margin: 0;
        padding: 0 10px;
        border: 0;
        border-radius: 10px;
        background: none;
        color: #fff;
        font: inherit;
        font-size: 14px;
        text-align: start;
        cursor: pointer;
    }
    .bs-nav .bs-key:disabled,
    .bs-address input:read-only {
        opacity: 0.5;
        cursor: default;
    }
    .bs-nav .bs-key {
        min-width: 44px;
        padding: 0;
    }
    :global([dir="rtl"]) .bs-mirror {
        transform: scaleX(-1);
    }
    .bs-mirror {
        display: grid;
    }
    .bs-address {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 1;
        min-width: 0;
        min-height: 44px;
        margin: 0;
        padding: 0 12px;
        border-radius: 12px;
        background: #0a0814;
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
    }
    .bs-address:focus-within {
        box-shadow: inset 0 0 0 1px #8629fc;
    }
    .bs-lock {
        display: grid;
        flex: none;
        color: rgba(244, 242, 250, 0.64);
    }
    /* 16px: a smaller text box makes a phone zoom the whole page when it is focused */
    .bs-address input {
        flex: 1;
        width: 100%;
        min-width: 0;
        margin: 0;
        padding: 0;
        border: 0;
        outline: 0;
        background: transparent;
        color: #fff;
        font: inherit;
        font-size: 16px;
        text-align: start;
    }
    .bs-key.wide {
        flex: 1;
    }
    .bs-key.on {
        background: rgb(134 41 252 / 0.45);
        box-shadow: inset 0 0 0 1px #8629fc;
    }
    .bs-hint {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 12px 14px;
        border-radius: 14px;
        background: #0a0814;
        box-shadow: inset 0 0 0 1px rgb(134 41 252 / 0.45);
        font-size: 12.5px;
        line-height: 1.4;
    }
    .bs-hint p {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        margin: 0;
    }
    .bs-hint p > :global(svg) {
        flex: none;
        margin-top: 1px;
        color: #b9a2ff;
    }
    .bs-hint button {
        align-self: flex-end;
        min-height: 36px;
        margin: 0;
        padding: 0 8px;
        border: 0;
        background: none;
        color: #b9a2ff;
        font: inherit;
        font-weight: 700;
        cursor: pointer;
    }
    /* The narrowest phones: the four keys stay on one row */
    @media (max-width: 360px) {
        .bs-keys {
            gap: 6px;
        }
        .bs-key {
            min-width: 44px;
            padding: 0 6px;
        }
    }
    /* A phone on its side has little height: the step's words make room for the screen */
    @media (max-height: 500px) {
        .bs.handheld {
            gap: 6px;
            padding-block: 6px;
        }
        .bs.handheld .bs-hint,
        .bs.handheld .bs-note,
        .bs.handheld .bs-now .bs-l {
            display: none;
        }
    }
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
    /* The same 34px circle as the header's back button, drawn on a 44px tap target */
    .bs-expand {
        position: relative;
        display: grid;
        place-items: center;
        flex: none;
        width: 44px;
        height: 44px;
        margin: 0 -5px;
        padding: 0;
        border: 0;
        background: none;
        color: #fff;
        cursor: pointer;
    }
    .bs-expand::before {
        content: "";
        position: absolute;
        inset: 5px;
        border-radius: 50%;
        background: rgba(255, 255, 255, 0.08);
    }
    .bs-expand :global(svg) {
        position: relative;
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
    .bs-kept {
        flex: none;
        margin: 0;
        padding: 0 4px;
        font-size: 12px;
        line-height: 1.3;
        color: rgba(244, 242, 250, 0.72);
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
