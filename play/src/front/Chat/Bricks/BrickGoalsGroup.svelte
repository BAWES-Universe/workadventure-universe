<script lang="ts">
    import { onMount } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import type { TranslationFunctions } from "../../../i18n/i18n-types";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import PageGroup from "../../external-modules/bots/components/page/PageGroup.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { openBrickChat, typeInBrickChat } from "./BrickChat";
    import {
        brickGoalsList,
        groupGoalItems,
        isHeld,
        isPausedWithGoal,
        sayBrief,
        sayDone,
        sayScheduled,
        sayStatus,
        sayTapProblem,
        type GoalItem,
        type GoalTap,
    } from "./BrickGoals";
    import {
        IconBell,
        IconCalendarRepeat,
        IconChevronRight,
        IconCircleCheck,
        IconHistory,
        IconRadar,
        IconSparkles,
        IconTargetArrow,
    } from "@wa-icons";
    import "./BrickGroups.css";

    /**
     * Goals and tasks on a Brick's page (game #2002): what this Brick keeps for its owner, in three plain parts the way
     * a person's profile has them: In progress, Scheduled and Done. A goal is said in chat; here the person sees it,
     * changes it (in the chat, in their own words: there is no form), pauses it or closes it. Buttons say what they
     * do. Only the owner's own list: Orbit shows it to nobody else.
     */
    export let botId: string;
    export let name: string;
    export let open = false;
    export let onToggle: (id: string) => void;
    /** Opens "Everything Brick did"; without it the row is not shown. */
    export let onOpenDid: (() => void) | undefined = undefined;

    /** The first Done rows before "See all": a person who has finished many does not scroll past them. */
    const FIRST_DONE = 5;

    const list = brickGoalsList(botId);
    const { items, state } = list;
    let allDone = false;
    // The rows a tap is in flight for, so a second tap on the same row does nothing more
    let busy = new Set<string>();
    // The rows Run now just started: the row itself does not change, so its button says so for a moment
    let started = new Set<string>();
    const STARTED_FOR_MS = 4000;

    $: parts = groupGoalItems($items);
    $: shownDone = allDone ? parts.done : parts.done.slice(0, FIRST_DONE);
    $: brief = $state === "ready" ? sayBrief($items, Date.now(), $LL, $locale) : "";

    onMount(() => {
        list.load().catch((error) => console.error(error));
    });

    function tap(item: GoalItem, action: GoalTap) {
        if (busy.has(item.id)) return;
        busy = new Set([...busy, item.id]);
        list.tap(item.id, action)
            .then((result) => {
                const problem = sayTapProblem(result, $LL);
                if (problem !== null) warningMessageStore.addWarningMessage(problem);
                if (result === "started") {
                    started = new Set([...started, item.id]);
                    setTimeout(() => {
                        started = new Set([...started].filter((id) => id !== item.id));
                    }, STARTED_FOR_MS);
                }
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = new Set([...busy].filter((id) => id !== item.id));
            });
    }

    function openChat() {
        openBrickChat(botId).catch((error) => console.error(error));
    }

    /** "Change" opens this Brick's chat with the message begun: the person says what to change, and sends it themselves. */
    function change(item: GoalItem) {
        typeInBrickChat(botId, $LL.chat.brick.goals.changeAsk({ words: item.words })).catch((error) =>
            console.error(error)
        );
    }

    /** A check that keeps to hours says more, so its buttons go under its words. */
    const keepsHours = (item: GoalItem) => item.cadence.type === "every" && item.cadence.from !== undefined;

    /** What it asked in the chat, with the question the buttons answer. */
    const askedLine = (item: GoalItem, ll: TranslationFunctions) => {
        const g = ll.chat.brick.goals;
        if (item.asked === null) {
            return item.asking === "unsure" ? g.askUnsure({ name }) : g.askDatePassed();
        }
        const asked = g.askedInChat({ asked: item.asked });
        if (/[?؟]$/.test(item.asked)) return asked;
        return `${asked} ${item.asking === "unsure" ? g.askIsItDone() : g.askCloseOrKeep()}`;
    };

    const stepClass = (step: string) => (step === "done" ? "done" : step === "doing" ? "now" : "todo");
    // $LL and $locale are passed in from the markup, so a change of language redraws these lines
    const by = (item: GoalItem, ll: TranslationFunctions) =>
        item.setBy === "brick" ? ll.chat.brick.goals.byBrick({ name }) : ll.chat.brick.goals.byYou();
</script>

<PageGroup id="goals" icon={IconTargetArrow} title={$LL.chat.brick.goals.title()} {brief} {open} {onToggle}>
    <div class="bkg" data-testid="brickGoals">
        {#if $state === "failed"}
            <div class="bkg-retry">
                <p class="bkg-lead">{$LL.chat.brick.goals.loadFailed({ name })}</p>
                <PageButton testId="goalsRetry" on:click={() => list.load()}>{$LL.chat.brick.goals.retry()}</PageButton>
            </div>
        {:else if $state === "ready" && $items.length === 0}
            <p class="bkg-lead" data-testid="goalsEmpty">{$LL.chat.brick.goals.lead({ name })}</p>
            <div class="bkg-cap">{$LL.chat.brick.goals.forTitle()}</div>
            <div class="bkg-tap">
                <span class="bkg-ico"><IconTargetArrow font-size="20" /></span>
                <span class="bkg-mtx"
                    ><span class="bkg-t">{$LL.chat.brick.goals.goalTitle()}</span><span class="bkg-cn"
                        >{$LL.chat.brick.goals.goalExample()}</span
                    ></span
                >
            </div>
            <div class="bkg-tap">
                <span class="bkg-ico"><IconRadar font-size="20" /></span>
                <span class="bkg-mtx"
                    ><span class="bkg-t">{$LL.chat.brick.goals.watchTitle()}</span><span class="bkg-cn"
                        >{$LL.chat.brick.goals.watchExample()}</span
                    ></span
                >
            </div>
            <div class="bkg-tap">
                <span class="bkg-ico"><IconCalendarRepeat font-size="20" /></span>
                <span class="bkg-mtx"
                    ><span class="bkg-t">{$LL.chat.brick.goals.scheduleTitle()}</span><span class="bkg-cn"
                        >{$LL.chat.brick.goals.scheduleExample()}</span
                    ></span
                >
            </div>
            <div class="bkg-tap">
                <span class="bkg-ico"><IconBell font-size="20" /></span>
                <span class="bkg-mtx"
                    ><span class="bkg-t">{$LL.chat.brick.goals.reminderTitle()}</span><span class="bkg-cn"
                        >{$LL.chat.brick.goals.reminderExample()}</span
                    ></span
                >
            </div>
            <button type="button" class="bkg-go-btn" data-testid="goalsGive" on:click={openChat}
                >{$LL.chat.brick.goals.giveGoal({ name })}</button
            >
            <p class="bkg-note">
                <IconSparkles font-size="14" /><span>{$LL.chat.brick.goals.giveNote({ name })}</span>
            </p>
        {:else if $state === "ready"}
            {#if parts.progress.length > 0}
                <div class="bkg-cap">{$LL.chat.brick.goals.inProgress()}</div>
                {#each parts.progress as item (item.id)}
                    <div class="goal" data-testid="goalCard">
                        <div class="bkg-mtx">
                            <span class="bkg-cap">{$LL.chat.brick.goals.yourGoal()}</span>
                            <span class="mid" data-testid="goalWords">{item.words}</span>
                            <span
                                class="bkg-cn"
                                class:needs={item.asking && item.state === "on"}
                                data-testid="goalStatus">{sayStatus(item, $LL, $locale, $items)}</span
                            >
                        </div>
                        {#if item.steps.length > 0}
                            <ul>
                                {#each item.steps as step, index (index)}
                                    <li
                                        class={stepClass(step.state)}
                                        class:still={item.state === "paused" || isHeld(item, $items)}
                                        data-testid="goalStep"
                                    >
                                        <span class="dot">{step.state === "done" ? "✓" : ""}</span>{step.text}
                                    </li>
                                {/each}
                            </ul>
                        {/if}
                        {#if item.asking && item.state === "on"}
                            <div class="askrow" data-testid="goalAsk">
                                <span class="bkg-cn asked" role="status" dir="auto">{askedLine(item, $LL)}</span>
                                <div class="row">
                                    <PageButton
                                        disabled={busy.has(item.id)}
                                        testId="goalClose"
                                        on:click={() => tap(item, "done")}>{$LL.chat.brick.goals.askClose()}</PageButton
                                    >
                                    <PageButton
                                        disabled={busy.has(item.id)}
                                        testId="goalKeep"
                                        on:click={() => tap(item, "keep")}
                                        >{$LL.chat.brick.goals.keepGoing()}</PageButton
                                    >
                                    <PageButton testId="goalChange" on:click={() => change(item)}
                                        >{$LL.chat.brick.goals.askChange()}</PageButton
                                    >
                                </div>
                            </div>
                        {:else}
                            <div class="row">
                                <PageButton testId="goalChange" on:click={() => change(item)}
                                    >{$LL.chat.brick.goals.change()}</PageButton
                                >
                                <PageButton
                                    disabled={busy.has(item.id) || started.has(item.id)}
                                    testId="goalRun"
                                    on:click={() => tap(item, "run")}
                                    >{started.has(item.id)
                                        ? $LL.chat.brick.goals.runStarted()
                                        : $LL.chat.brick.goals.runNow()}</PageButton
                                >
                                <PageButton
                                    disabled={busy.has(item.id)}
                                    testId={item.state === "paused" ? "goalResume" : "goalPause"}
                                    on:click={() => tap(item, item.state === "paused" ? "resume" : "pause")}
                                    >{item.state === "paused"
                                        ? $LL.chat.brick.goals.resume()
                                        : $LL.chat.brick.goals.pause()}</PageButton
                                >
                                <PageButton
                                    disabled={busy.has(item.id)}
                                    testId="goalDone"
                                    on:click={() => tap(item, "done")}>{$LL.chat.brick.goals.markDone()}</PageButton
                                >
                            </div>
                        {/if}
                    </div>
                {/each}
            {/if}
            {#if parts.scheduled.length > 0}
                <div class="bkg-cap gap">{$LL.chat.brick.goals.scheduled()}</div>
                {#each parts.scheduled as item (item.id)}
                    <div class="bkg-tap" class:hours={keepsHours(item)} data-testid="goalScheduled">
                        <span class="bkg-ico">
                            {#if item.kind === "reminder"}<IconBell font-size="20" />
                            {:else if item.kind === "watch"}<IconRadar font-size="20" />
                            {:else}<IconCalendarRepeat font-size="20" />{/if}
                        </span>
                        <span class="bkg-mtx"
                            ><span class="bkg-t">{item.words}</span><span class="bkg-cn"
                                >{sayScheduled(item, $items, by(item, $LL), Date.now(), $LL, $locale)}</span
                            ></span
                        >
                        {#if isPausedWithGoal(item, $items)}
                            <!-- Paused with its goal: only the goal's own Resume brings it back, so no button of its own -->
                        {:else}
                            <span class="bkg-acts">
                                {#if keepsHours(item)}
                                    <PageButton testId="goalChange" on:click={() => change(item)}
                                        >{$LL.chat.brick.goals.change()}</PageButton
                                    >
                                {/if}
                                <PageButton
                                    disabled={busy.has(item.id) || started.has(item.id)}
                                    testId="goalRun"
                                    on:click={() => tap(item, "run")}
                                    >{started.has(item.id)
                                        ? $LL.chat.brick.goals.runStarted()
                                        : $LL.chat.brick.goals.runNow()}</PageButton
                                >
                                {#if item.state === "paused"}
                                    <PageButton
                                        disabled={busy.has(item.id)}
                                        testId="goalResume"
                                        on:click={() => tap(item, "resume")}>{$LL.chat.brick.goals.resume()}</PageButton
                                    >
                                {:else if item.kind === "reminder" && item.cadence.type === "once"}
                                    <PageButton
                                        disabled={busy.has(item.id)}
                                        testId="goalSnooze"
                                        on:click={() => tap(item, "snooze")}>{$LL.chat.brick.goals.snooze()}</PageButton
                                    >
                                {:else}
                                    <PageButton
                                        disabled={busy.has(item.id)}
                                        testId="goalPause"
                                        on:click={() => tap(item, "pause")}>{$LL.chat.brick.goals.pause()}</PageButton
                                    >
                                {/if}
                            </span>
                        {/if}
                    </div>
                {/each}
                {#if parts.scheduled.some(keepsHours)}
                    <p class="bkg-note" data-testid="goalsChangeHours">{$LL.chat.brick.goals.changeHours({ name })}</p>
                {/if}
            {/if}
            {#if parts.done.length > 0}
                <div class="bkg-cap gap">{$LL.chat.brick.goals.done()}</div>
                {#each shownDone as item (item.id)}
                    <div class="bkg-tap" data-testid="goalDoneRow">
                        <span class="bkg-ico ok"><IconCircleCheck font-size="20" /></span>
                        <span class="bkg-mtx"
                            ><span class="bkg-t">{item.words}</span><span class="bkg-cn"
                                >{sayDone(item, $LL, $locale)}</span
                            ></span
                        >
                        <PageButton
                            disabled={busy.has(item.id)}
                            testId="goalReopen"
                            on:click={() => tap(item, "reopen")}>{$LL.chat.brick.goals.reopen()}</PageButton
                        >
                    </div>
                {/each}
                {#if !allDone && parts.done.length > FIRST_DONE}
                    <button type="button" class="bkg-tap" data-testid="goalsSeeAll" on:click={() => (allDone = true)}>
                        <span class="bkg-mtx"
                            ><span class="bkg-t">{$LL.chat.brick.goals.seeAll({ count: parts.done.length })}</span
                            ></span
                        >
                    </button>
                {/if}
            {/if}
            {#if onOpenDid && $items.length > 0}
                <!-- Under Done, as in the mock: shown whenever it has anything, since a failed run shows there at once -->
                <button type="button" class="bkg-tap" data-testid="goalsDidRow" on:click={onOpenDid}>
                    <span class="bkg-ico"><IconHistory font-size="20" /></span>
                    <span class="bkg-mtx"
                        ><span class="bkg-t">{$LL.chat.brick.goals.didRow({ name })}</span><span class="bkg-cn"
                            >{$LL.chat.brick.goals.didRowNote()}</span
                        ></span
                    >
                    <IconChevronRight class="bkg-go" font-size="18" />
                </button>
            {/if}
            <div class="bkg-off">
                <PageButton tall testId="goalsNew" on:click={openChat}
                    >{$LL.chat.brick.goals.giveMore({ name })}</PageButton
                >
                <span class="bkg-cn">{$LL.chat.brick.goals.giveMoreNote()}</span>
            </div>
        {/if}
    </div>
</PageGroup>

<style>
    .hours {
        flex-wrap: wrap;
    }
    .hours > .bkg-acts {
        flex-basis: 100%;
        max-width: 100%;
        margin-top: 0;
        padding-inline-start: 44px;
    }
    .goal {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px;
        border-radius: 14px;
        background: #0a0814;
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
    }
    .goal :global(.bkg-cap) {
        padding: 0;
    }
    .mid {
        overflow-wrap: anywhere;
        font-size: 16px;
        font-weight: 700;
    }
    .goal .needs {
        color: #fcd34d;
    }
    .askrow {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding-top: 10px;
        border-top: 1px solid rgb(255 255 255 / 0.08);
    }
    .asked {
        overflow-wrap: anywhere;
    }
    ul {
        display: flex;
        flex-direction: column;
        gap: 7px;
        margin: 0;
        padding: 0;
        list-style: none;
    }
    li {
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 13.5px;
        color: rgba(244, 242, 250, 0.64);
    }
    li.done {
        color: rgba(244, 242, 250, 0.86);
    }
    li.now {
        color: #fff;
        font-weight: 600;
    }
    .dot {
        display: grid;
        place-items: center;
        flex: none;
        width: 18px;
        height: 18px;
        border-radius: 50%;
        box-shadow: inset 0 0 0 1.5px rgba(244, 242, 250, 0.4);
        font-size: 11px;
        font-weight: 700;
    }
    li.done .dot {
        background: rgba(255, 255, 255, 0.16);
        box-shadow: none;
        color: #fff;
    }
    li.now .dot {
        background: linear-gradient(135deg, #8629fc, #4156f6);
        box-shadow: 0 0 0 3px rgb(134 41 252 / 0.25);
    }
    /* Paused, or waiting for usage: nothing is working on the step in hand */
    li.now.still .dot {
        background: rgba(255, 255, 255, 0.16);
        box-shadow: none;
    }
    .row {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }
    /* A row's own buttons: they wrap under each other on a narrow phone, so the words keep their room */
    .bkg-acts {
        display: flex;
        flex: none;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 6px;
        max-width: 55%;
    }
    .bkg :global(.bkg-ico.ok) {
        color: #6ee7a8;
    }
</style>
