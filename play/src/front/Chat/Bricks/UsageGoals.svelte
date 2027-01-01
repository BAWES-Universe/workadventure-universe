<script lang="ts">
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import PageNote from "../../external-modules/bots/components/page/PageNote.svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { newTapKey } from "../Bots/BotHeld";
    import { fullAgainWhen, type GoalUsage } from "./Usage";
    import { refreshMyUsage } from "./UsageStore";
    import { IconChevronDown } from "@wa-icons";

    /**
     * Goals and tasks on the Usage page (universe-ux #71, step 1). `part` says which piece of the page this is: what is waiting (at
     * the top), how the window is shared (under the Universe AI bar), or this window's runs (with Activity). All the figures are
     * Orbit's, from the same calculation that holds a run; nothing is worked out again here.
     */
    export let part: "waiting" | "share" | "runs";
    export let goals: GoalUsage;
    /** Universe AI replies still there for chat; undefined when they can't be read */
    export let chatLeft: number | undefined = undefined;
    export let onOpenBrick: (brickId: string, group: "mind" | "goals") => void = () => {};

    $: text = $LL.chat.brick.usage.goals;
    $: first = goals.waiting[0];
    // "Used" is what was counted, the same figure everywhere on the page; what runs going now hold is said apart
    $: full = goals.full && goals.share > 0;
    $: used = goals.split.tasks;
    let showTask = false;
    let advanced = false;

    // "Go on" for a task whose Brick has moved to an AI account of its owner's: it is listed first, with no time
    let going: string | undefined;
    // With the task it is about: it says nothing under another one
    let problem: { itemId: string; words: string } | undefined;
    function goOn(item: GoalUsage["waiting"][number]) {
        if (!item.goOn || going) return;
        going = item.itemId;
        problem = undefined;
        botApiService
            .tapBrickItem(item.brickId, item.itemId, "run", newTapKey(), item.goOn.key)
            .catch((error) => {
                console.warn("Could not go on with the task", error);
                const code = (error as { code?: unknown } | null)?.code;
                // Moved to another account meanwhile: the page is read again and names that one
                if (code !== "account_changed") {
                    const words = code === "busy" ? $LL.chat.brick.goals.runBusy() : $LL.chat.brick.goals.tapFailed();
                    problem = { itemId: item.itemId, words };
                }
            })
            .then(refreshMyUsage)
            .catch((error) => console.warn("Could not read your usage again", error))
            .finally(() => (going = undefined));
    }

    type Words = typeof $LL.chat.brick.usage.goals;
    function waitingTitle(kind: string, brick: string, text: Words): string {
        if (kind === "goal") return text.waitingGoal({ brick });
        if (kind === "schedule") return text.waitingSchedule({ brick });
        return text.waitingWatch({ brick });
    }
    function why(reason: string, goals: GoalUsage, chatLeft: number | undefined, text: Words): string {
        // Chat can have a bigger amount of its own: then it is only goals and tasks that have no room
        if (reason === "window_full") return chatLeft === 0 ? text.whyWindow() : text.whyWindowGoals();
        if (reason === "daily_runs") return text.whyDaily({ used: goals.runsToday.used, max: goals.runsToday.max });
        return text.whyShare({ used: goals.split.tasks, share: goals.share });
    }
    const kindName = (kind: string, text: Words) =>
        kind === "goal" ? text.runGoal() : kind === "schedule" ? text.runSchedule() : text.runCheck();
</script>

{#if part === "waiting" && first}
    <div class="wait" data-testid="usageWaiting">
        <div class="wt">{waitingTitle(first.kind, first.brickName, text)}</div>
        {#if first.goOn}
            <div class="wm">
                {first.goOn.once
                    ? text.whyResume({ account: first.goOn.account })
                    : text.whyUseAccount({ account: first.goOn.account })}
            </div>
        {:else}
            <div class="wm">{why(first.reason, goals, chatLeft, text)}</div>
            {#if first.reason !== "daily_runs" && goals.split.inFlight > 0}
                <div class="wm">{text.held({ count: goals.split.inFlight })}</div>
            {/if}
            {#if chatLeft !== undefined && chatLeft > 0}
                <div class="wok" data-testid="usageWaitingChat">✓ {text.chatStill({ count: chatLeft })}</div>
            {/if}
        {/if}
        {#if first.eligibleAt}
            <div class="wnext">{text.nextRun({ when: fullAgainWhen(first.eligibleAt, $locale) })}</div>
        {/if}
        {#if showTask}
            <p class="wtask" data-testid="usageWaitingTask"><bdi>{first.words}</bdi></p>
        {/if}
        <div class="wbtns">
            {#if first.goOn}
                <PageButton
                    tall
                    go
                    testId="usageWaitingGoOn"
                    disabled={going !== undefined}
                    on:click={() => goOn(first)}
                >
                    {first.goOn.once ? text.resumeTask() : text.useMyAccount()}
                </PageButton>
            {:else}
                <PageButton tall go testId="usageWaitingKey" on:click={() => onOpenBrick(first.brickId, "mind")}>
                    {text.useOwnKey()}
                </PageButton>
            {/if}
            <PageButton tall testId="usageWaitingSee" on:click={() => (showTask = !showTask)}>
                {showTask ? text.hideTask() : text.seeTask()}
            </PageButton>
        </div>
        {#if problem?.itemId === first.itemId}
            <div class="wm" role="status">{problem.words}</div>
        {/if}
        {#if goals.waiting.length > 1 || goals.moreWaiting > 0}
            <div class="wm">{text.moreWaiting({ count: goals.waiting.length - 1 + goals.moreWaiting })}</div>
        {/if}
    </div>
    {#if !first.goOn}
        <PageNote>{text.ownKeyNote()}</PageNote>
    {/if}
{:else if part === "share"}
    {#if !goals.noLimit}
        <div class="box" data-testid="usageGoalsBox">
            <div class="bh">
                <span class="bt">{text.title()}</span>
                <span class="chip" class:full>
                    {full && goals.resumesAt
                        ? text.stepsBack({ used, share: goals.share, when: fullAgainWhen(goals.resumesAt, $locale) })
                        : text.steps({ used, share: goals.share })}
                </span>
            </div>
            <div class="bar" class:full aria-hidden="true">
                <span style="width:{goals.share > 0 ? Math.min(100, Math.round((used / goals.share) * 100)) : 0}%" />
            </div>
            <div class="bm">{text.note({ total: goals.total })}</div>
            {#if goals.split.inFlight > 0}
                <div class="bm">{text.held({ count: goals.split.inFlight })}</div>
            {/if}
        </div>
        <div class="box more" data-testid="usageWantMore">
            <span class="bt">{text.moreTitle()}</span>
            <div class="bm">{text.moreBody()}</div>
        </div>
    {/if}
    <button
        type="button"
        class="adv"
        aria-expanded={advanced}
        data-testid="usageAdvanced"
        on:click={() => (advanced = !advanced)}
    >
        <span>{text.advanced()}</span>
        <span class="chev" class:open={advanced}><IconChevronDown font-size="18" /></span>
    </button>
    {#if advanced}
        <dl class="rows" data-testid="usageAdvancedRows">
            {#if !goals.noLimit}
                <dt>{text.advRepliesPer({ hours: goals.replies.windowHours })}</dt>
                <dd>
                    {goals.replies.extra
                        ? text.advRepliesNow({ count: goals.replies.perWindow })
                        : goals.replies.exception
                        ? text.advRepliesYours({ count: goals.replies.perWindow })
                        : text.advRepliesUsual({ count: goals.replies.perWindow })}
                </dd>
                <dt>{text.advShare()}</dt>
                <dd>{text.advShareValue({ percent: goals.percent, total: goals.total, share: goals.share })}</dd>
            {/if}
            <dt>{text.advRuns()}</dt>
            <dd>{text.advRunsValue({ used: goals.runsToday.used, max: goals.runsToday.max })}</dd>
            {#each goals.ownKeyBricks as brick (brick.id)}
                <dt><bdi>{brick.name}</bdi></dt>
                <dd>{text.advOwnKey()}</dd>
            {/each}
        </dl>
        {#if !goals.noLimit}
            <PageNote>{text.advBasis()}</PageNote>
        {/if}
    {/if}
{:else if part === "runs" && goals.windowStartedAt && (goals.runs.length > 0 || goals.stepsWithoutRun > 0)}
    <div class="sec" data-testid="usageSecRuns">{text.runsTitle()}</div>
    {#each goals.runs as run (run.id)}
        <div class="run" data-testid="usageRun">
            <div class="rt">{kindName(run.kind, text)} · <bdi>{run.brickName}</bdi></div>
            <div class="bm">
                {[
                    fullAgainWhen(run.at, $locale),
                    run.running ? text.runGoing() : run.manual ? text.runNow() : text.runScheduled(),
                    text.runSteps({ count: run.steps }),
                    $LL.chat.brick.usage.universeAi(),
                ].join(" · ")}
            </div>
        </div>
    {/each}
    {#if goals.moreRuns.runs > 0}
        <div class="bm" data-testid="usageMoreRuns">
            {text.runsMore({ runs: goals.moreRuns.runs, steps: goals.moreRuns.steps })}
        </div>
    {/if}
    {#if goals.stepsWithoutRun > 0}
        <div class="bm" data-testid="usageStepsApart">{text.runsApart({ count: goals.stepsWithoutRun })}</div>
    {/if}
    {#if !goals.noLimit}
        <PageNote>
            {text.runsTotal({
                when: fullAgainWhen(goals.windowStartedAt, $locale),
                tasks: goals.split.tasks,
                chat: goals.split.chat,
                used: goals.split.tasks + goals.split.chat,
                total: goals.replies.perWindow,
            })}
        </PageNote>
    {/if}
{/if}

<style>
    .wait {
        display: flex;
        flex-direction: column;
        gap: 6px;
        flex: none;
        padding: 12px;
        border-radius: 14px;
        border: 1px solid rgb(245 166 35 / 0.45);
        background: rgb(245 166 35 / 0.14);
    }
    .wt,
    .bt,
    .rt,
    .wnext {
        font-size: 14px;
        font-weight: 700;
    }
    .wm,
    .bm {
        font-size: 12.5px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.72);
    }
    .wok {
        font-size: 12.5px;
        color: #6fdc8c;
    }
    .wtask {
        margin: 0;
        padding: 8px 10px;
        border-radius: 10px;
        background: rgb(0 0 0 / 0.25);
        font-size: 13px;
        line-height: 1.4;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
    }
    .wbtns {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }
    .box {
        display: flex;
        flex-direction: column;
        gap: 6px;
        flex: none;
        margin-top: 4px;
        padding: 10px 12px;
        border-radius: 12px;
        background: rgb(255 255 255 / 0.06);
    }
    .box.more {
        border: 1px solid rgb(65 86 246 / 0.4);
        background: rgb(65 86 246 / 0.14);
    }
    .bh {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
    }
    .chip {
        padding: 2px 8px;
        border-radius: 999px;
        background: rgb(255 255 255 / 0.1);
        font-size: 11.5px;
        font-weight: 700;
    }
    .chip.full {
        background: rgb(245 166 35 / 0.22);
        color: #ffc15a;
    }
    .bar {
        height: 6px;
        border-radius: 999px;
        background: rgb(255 255 255 / 0.12);
        overflow: hidden;
    }
    .bar span {
        display: block;
        height: 100%;
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    .bar.full span {
        background: #f5a623;
    }
    .adv {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex: none;
        width: 100%;
        min-height: 44px;
        margin: 0;
        padding: 0 8px;
        border: 0;
        background: none;
        color: inherit;
        font: inherit;
        font-size: 13px;
        text-align: start;
        cursor: pointer;
    }
    .chev {
        display: grid;
        place-items: center;
    }
    .chev.open {
        transform: rotate(180deg);
    }
    .rows {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 6px 12px;
        margin: 0;
        padding: 0 8px;
        font-size: 12.5px;
    }
    .rows dt {
        font-weight: 400;
    }
    .rows dd {
        margin: 0;
        text-align: end;
        color: rgba(244, 242, 250, 0.72);
    }
    .sec {
        display: flex;
        align-items: center;
        flex: none;
        min-height: 36px;
        margin-top: 6px;
        padding: 0 8px;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: rgba(244, 242, 250, 0.5);
    }
    .run {
        flex: none;
        padding: 6px 8px;
    }
</style>
