<script lang="ts">
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import type { TranslationFunctions } from "../../../i18n/i18n-types";
    import PanelHeader from "../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { typeInBrickChat } from "./BrickChat";
    import {
        isHeld,
        isPausedWithGoal,
        keepsHours,
        myGoalsList,
        nextCheckAt,
        sayAsked,
        sayDone,
        sayMoment,
        sayScheduled,
        sayStatus,
        sayTapProblem,
        type GoalItem,
        type GoalTap,
    } from "./BrickGoals";
    import BrickPicture from "./BrickPicture.svelte";
    import { IconCircle, IconCircleCheck, IconClock } from "@wa-icons";

    /**
     * One goal or task, chosen on the Goals and tasks page: its Brick, its words and how it stands, its steps, when the
     * Brick looks next, and the buttons the same row has on the Brick's page. On a wide panel it opens beside the list.
     * The parent keys it by the item, so what was just tapped never carries over to another one.
     */
    export let item: GoalItem;
    /** The whole list: a goal's own checks say when it looks next, and whether it waits for usage. */
    export let items: readonly GoalItem[] = [];
    export let look: string | null | undefined = undefined;
    export let name: string;
    /** Set where it takes the list's place (a panel made narrow): back to the list. */
    export let onBack: (() => void) | undefined = undefined;
    /** Opens the Brick's own page, on its Goals and tasks. */
    export let onOpenBrick: (brickId: string) => void;

    const STARTED_FOR_MS = 4000;
    let busy = false;
    // Run now changes nothing to see here, so its button says so for a moment
    let started = false;

    $: held = isHeld(item, items);
    $: asking = item.group === "progress" && item.asking !== null && item.state === "on";
    $: firstTodo = item.steps.findIndex((step) => step.state === "todo");
    // A one-off's line and a check with hours already say their time, and a held or paused one has none to say
    $: nextAt =
        item.group === "progress"
            ? nextCheckAt(item, items)
            : item.group === "scheduled" &&
              item.state === "on" &&
              !held &&
              item.cadence.type !== "once" &&
              !keepsHours(item)
            ? item.nextDueAt
            : null;

    function tap(action: GoalTap) {
        if (busy) return;
        busy = true;
        myGoalsList
            .tap(item.id, action)
            .then((result) => {
                const problem = sayTapProblem(result, $LL);
                if (problem !== null) warningMessageStore.addWarningMessage(problem);
                if (result === "started") {
                    started = true;
                    setTimeout(() => (started = false), STARTED_FOR_MS);
                }
            })
            .catch((error) => console.error(error))
            .finally(() => (busy = false));
    }

    /** "Change" opens this Brick's chat with the message begun: the person says what to change, and sends it themselves. */
    function change() {
        typeInBrickChat(item.brickId, $LL.chat.brick.goals.changeAsk({ words: item.words })).catch((error) =>
            console.error(error)
        );
    }

    // $LL and $locale are passed in from the markup, so a change of language redraws these lines
    const groupWords = (one: GoalItem, ll: TranslationFunctions) =>
        one.group === "progress"
            ? ll.chat.brick.goals.inProgress()
            : one.group === "scheduled"
            ? ll.chat.brick.goals.scheduled()
            : ll.chat.brick.goals.done();
    const line = (
        one: GoalItem,
        all: readonly GoalItem[],
        brickName: string,
        ll: TranslationFunctions,
        lang: string
    ) => {
        if (one.group === "done") return sayDone(one, ll, lang);
        if (one.group === "progress") return sayStatus(one, ll, lang, all);
        const by =
            one.setBy === "brick" ? ll.chat.brick.goals.byBrick({ name: brickName }) : ll.chat.brick.goals.byYou();
        return sayScheduled(one, all, by, Date.now(), ll, lang);
    };
</script>

<div class="gd" class:alone={onBack} data-testid="goalDetail">
    {#if onBack}
        <PanelHeader
            title={$LL.chat.brick.goals.title()}
            {onBack}
            backLabel={$LL.chat.brick.goals.title()}
            canHide={false}
        />
    {/if}
    <button
        type="button"
        class="who"
        aria-label={$LL.chat.brick.goals.openOnPage({ words: item.words, name })}
        data-testid="goalDetailBrick"
        on:click={() => onOpenBrick(item.brickId)}
    >
        <span class="face"><BrickPicture {look} /></span>
        <span>{name} · {groupWords(item, $LL)}</span>
    </button>
    <h2 class="words" dir="auto" data-testid="goalDetailWords">{item.words}</h2>
    <p class="status" class:needs={asking} data-testid="goalDetailStatus">
        {line(item, items, name, $LL, $locale)}
    </p>

    {#if item.steps.length > 0}
        <div class="cap">{$LL.chat.brick.goals.steps()}</div>
        <ul>
            {#each item.steps as step, index (index)}
                {@const now = step.state === "doing" && item.state === "on" && !held}
                <li class={step.state} data-testid="goalDetailStep">
                    <span class="mark" aria-hidden="true">
                        {#if step.state === "done"}<IconCircleCheck font-size="22" />
                        {:else if step.state === "doing"}<IconClock font-size="22" />
                        {:else}<IconCircle font-size="12" />{/if}
                    </span>
                    <span class="text" dir="auto">{step.text}</span>
                    <span class="said">
                        {#if step.state === "done"}{$LL.chat.brick.goals.done()}
                        {:else if now}{$LL.chat.brick.goals.inProgress()}
                        {:else if index === firstTodo}{$LL.chat.brick.goals.nextStep()}{/if}
                    </span>
                </li>
            {/each}
        </ul>
    {/if}

    {#if nextAt !== null}
        <div class="cap">
            {item.group === "progress" ? $LL.chat.brick.goals.nextCheckTitle() : $LL.chat.brick.goals.nextTime()}
        </div>
        <p class="next" data-testid="goalDetailNext">{sayMoment(nextAt, Date.now(), $LL, $locale)}</p>
    {/if}

    {#if asking}
        <p class="asked" role="status" dir="auto" data-testid="goalDetailAsk">{sayAsked(item, name, $LL)}</p>
        <div class="acts">
            <PageButton tall disabled={busy} testId="goalDetailClose" on:click={() => tap("done")}
                >{$LL.chat.brick.goals.askClose()}</PageButton
            >
            <PageButton tall disabled={busy} testId="goalDetailKeep" on:click={() => tap("keep")}
                >{$LL.chat.brick.goals.keepGoing()}</PageButton
            >
            <PageButton tall testId="goalDetailChange" on:click={change}>{$LL.chat.brick.goals.askChange()}</PageButton>
        </div>
    {:else if item.group === "progress"}
        <div class="acts">
            <PageButton
                tall
                disabled={busy}
                testId={item.state === "paused" ? "goalDetailResume" : "goalDetailPause"}
                on:click={() => tap(item.state === "paused" ? "resume" : "pause")}
                >{item.state === "paused" ? $LL.chat.brick.goals.resume() : $LL.chat.brick.goals.pause()}</PageButton
            >
            <PageButton tall testId="goalDetailChange" on:click={change}>{$LL.chat.brick.goals.change()}</PageButton>
            <PageButton tall disabled={busy} testId="goalDetailDone" on:click={() => tap("done")}
                >{$LL.chat.brick.goals.markDone()}</PageButton
            >
            <PageButton tall disabled={busy || started} testId="goalDetailRun" on:click={() => tap("run")}
                >{started ? $LL.chat.brick.goals.runStarted() : $LL.chat.brick.goals.runNow()}</PageButton
            >
        </div>
    {:else if item.group === "scheduled"}
        <!-- Paused with its goal: only the goal's own Resume brings it back, so no button of its own -->
        {#if !isPausedWithGoal(item, items)}
            <div class="acts">
                {#if keepsHours(item)}
                    <PageButton tall testId="goalDetailChange" on:click={change}
                        >{$LL.chat.brick.goals.change()}</PageButton
                    >
                {/if}
                <PageButton tall disabled={busy || started} testId="goalDetailRun" on:click={() => tap("run")}
                    >{started ? $LL.chat.brick.goals.runStarted() : $LL.chat.brick.goals.runNow()}</PageButton
                >
                {#if item.state === "paused"}
                    <PageButton tall disabled={busy} testId="goalDetailResume" on:click={() => tap("resume")}
                        >{$LL.chat.brick.goals.resume()}</PageButton
                    >
                {:else if item.kind === "reminder" && item.cadence.type === "once"}
                    <PageButton tall disabled={busy} testId="goalDetailSnooze" on:click={() => tap("snooze")}
                        >{$LL.chat.brick.goals.snooze()}</PageButton
                    >
                {:else}
                    <PageButton tall disabled={busy} testId="goalDetailPause" on:click={() => tap("pause")}
                        >{$LL.chat.brick.goals.pause()}</PageButton
                    >
                {/if}
            </div>
        {/if}
        {#if keepsHours(item)}
            <p class="note" data-testid="goalDetailHours">{$LL.chat.brick.goals.changeHours({ name })}</p>
        {/if}
    {:else}
        <div class="acts">
            <PageButton tall disabled={busy} testId="goalDetailReopen" on:click={() => tap("reopen")}
                >{$LL.chat.brick.goals.reopen()}</PageButton
            >
        </div>
    {/if}
</div>

<style>
    .gd {
        display: flex;
        flex-direction: column;
        box-sizing: border-box;
        min-height: 100%;
        padding: 20px 28px 28px;
        color: #fff;
    }
    /* Where it takes the list's place, its insets are the list pages' own */
    .gd.alone {
        padding: 12px 14px 14px;
    }
    .who {
        display: flex;
        align-items: center;
        align-self: flex-start;
        gap: 10px;
        min-height: 44px;
        margin: 0;
        padding: 0 8px 0 0;
        border: 0;
        border-radius: 12px;
        background: transparent;
        font: inherit;
        font-size: 13px;
        text-align: start;
        color: rgba(244, 242, 250, 0.64);
        cursor: pointer;
    }
    :global([dir="rtl"]) .who {
        padding: 0 0 0 8px;
    }
    /* The goal's own words may be in another language: they keep their reading order and sit on this language's side */
    :global([dir="rtl"]) .words,
    :global([dir="rtl"]) .text,
    :global([dir="rtl"]) .asked {
        text-align: right;
    }
    @media (hover: hover) {
        .who:hover {
            color: #fff;
        }
    }
    .who:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .face {
        display: grid;
        place-items: center;
        flex: none;
        width: 32px;
        height: 32px;
    }
    .words {
        margin: 10px 0 0;
        overflow-wrap: anywhere;
        font-size: 20px;
        font-weight: 700;
        line-height: 1.3;
        /* The game styles its headings in capitals: these are the person's own words */
        text-transform: none;
    }
    .status {
        margin: 4px 0 0;
        font-size: 14px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.86);
    }
    .status.needs {
        color: #c4b5fd;
    }
    .cap {
        margin-top: 24px;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: rgba(244, 242, 250, 0.64);
    }
    ul {
        display: flex;
        flex-direction: column;
        margin: 6px 0 0;
        padding: 0;
        list-style: none;
    }
    li {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 40px;
        font-size: 14px;
    }
    .mark {
        display: grid;
        place-items: center;
        flex: none;
        width: 22px;
        color: rgba(244, 242, 250, 0.64);
    }
    li.done .mark {
        color: #86efac;
    }
    .text {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .said {
        flex: none;
        font-size: 12.5px;
        color: rgba(244, 242, 250, 0.64);
    }
    .next {
        margin: 4px 0 0;
        font-size: 14px;
    }
    .asked {
        margin: 20px 0 0;
        padding: 10px 12px;
        border-radius: 10px;
        background: rgb(134 41 252 / 0.16);
        font-size: 14px;
        line-height: 1.4;
    }
    .note {
        margin: 12px 0 0;
        font-size: 13px;
        color: rgba(244, 242, 250, 0.64);
    }
    .acts {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin-top: 24px;
    }
</style>
