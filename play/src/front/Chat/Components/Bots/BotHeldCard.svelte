<script lang="ts">
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import type { BotHeld, HeldKind } from "../../Bots/BotHeld";
    import { replyLimitTime } from "../../Bots/BotReplyLimit";
    import { openUsagePage } from "../../Bricks/OpenUsage";
    import { openBrickMind } from "../../Bricks/Templates/OpenBrick";

    /**
     * The card for a goal or task that waits for usage (universe-ux #71, step 1): what waits, why, what still works, when it can be
     * checked again and the ways out. The task's own words are behind "See the task"; only its owner is in this chat.
     */
    export let held: BotHeld;

    $: text = $LL.chat.brick.usage.goals;
    $: figures = held.figures;
    $: ahead = Date.parse(held.resumesAt) > Date.now();
    let showTask = false;

    type Words = typeof $LL.chat.brick.usage.goals;
    function title(kind: HeldKind, brick: string, text: Words): string {
        if (kind === "goal") return text.waitingGoal({ brick });
        if (kind === "watch") return text.waitingWatch({ brick });
        return text.waitingSchedule({ brick });
    }
    function why(figures: BotHeld["figures"], text: Words): string {
        if (!figures) return text.whyNow();
        if (figures.reason === "share_full") return text.whyShare({ used: figures.used, share: figures.share });
        return figures.chatLeft > 0 ? text.whyWindowGoals() : text.whyWindow();
    }
</script>

<div class="held mx-3 mb-3 flex flex-col" data-testid="botHeldCard">
    <b class="title" dir="auto">{title(held.kind, held.botName, text)}</b>
    <p class="line" dir="auto">{why(figures, text)}</p>
    {#if figures && figures.held > 0}
        <p class="line" dir="auto">{text.held({ count: figures.held })}</p>
    {/if}
    {#if figures && figures.chatLeft > 0}
        <p class="ok" dir="auto" data-testid="botHeldChat">✓ {text.chatStill({ count: figures.chatLeft })}</p>
    {/if}
    {#if ahead}
        <p class="next" dir="auto">{text.nextRun({ when: replyLimitTime(held.resumesAt, $locale) })}</p>
    {/if}
    {#if showTask}
        <p class="task" data-testid="botHeldTask"><bdi>{held.words}</bdi></p>
    {/if}
    <div class="btns">
        <PageButton tall go testId="botHeldKey" on:click={() => openBrickMind(held.botId, "pick-model")}>
            {text.useOwnKey()}
        </PageButton>
        <PageButton tall testId="botHeldUsage" on:click={() => openUsagePage()}>{text.viewUsage()}</PageButton>
        <PageButton tall testId="botHeldSee" on:click={() => (showTask = !showTask)}>
            {showTask ? text.hideTask() : text.seeTask()}
        </PageButton>
    </div>
    <p class="note" dir="auto">{text.ownKeyNote()}</p>
</div>

<style>
    .held {
        gap: 6px;
        padding: 12px;
        border-radius: 16px;
        color: #fff;
        background: linear-gradient(160deg, rgba(31, 28, 47, 0.96), rgba(20, 18, 30, 0.97));
        box-shadow: 0 0 0 1px rgba(245, 166, 35, 0.45);
        overflow-wrap: anywhere;
    }
    p {
        margin: 0;
    }
    .title {
        font-size: 14px;
        line-height: 19px;
    }
    .line {
        font-size: 13px;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.75);
    }
    .ok {
        font-size: 13px;
        color: #6fdc8c;
    }
    .next {
        font-size: 13px;
        font-weight: 700;
    }
    .task {
        padding: 8px 10px;
        border-radius: 10px;
        background: rgb(0 0 0 / 0.3);
        font-size: 13px;
        line-height: 1.4;
        white-space: pre-wrap;
    }
    .btns {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }
    .note {
        font-size: 12px;
        line-height: 16px;
        color: rgba(255, 255, 255, 0.5);
    }
</style>
