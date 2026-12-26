<script lang="ts">
    import { onDestroy } from "svelte";
    import { readable, type Readable } from "svelte/store";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import type { BotHeld, HeldKind } from "../../Bots/BotHeld";
    import { replyLimitTime } from "../../Bots/BotReplyLimit";
    import { openUsagePage } from "../../Bricks/OpenUsage";
    import { openBrickMind } from "../../Bricks/Templates/OpenBrick";
    import { IconTrash } from "@wa-icons";

    /**
     * The card for a goal or task that waits for usage (universe-ux #71, step 1): what waits, why, what still works, when it can be
     * checked again and the ways out. The task's own words are behind "See the task"; only its owner is in this chat.
     */
    export let held: BotHeld;
    /** When the notice was sent: its figures are of that moment */
    export let sentAt: Date | undefined = undefined;
    /** A deleted notice shows nothing of the task, as any deleted message */
    export let deleted: Readable<boolean> = readable(false);

    $: text = $LL.chat.brick.usage.goals;
    $: figures = held.figures;
    let showTask = false;

    // Past its time the card says only what was so: no figures, no buttons. It turns over by itself in an open chat
    let now = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    $: ahead = Date.parse(held.resumesAt) > now;
    $: wakeAt(Date.parse(held.resumesAt));
    function wakeAt(at: number) {
        clearTimeout(timer);
        if (at > Date.now()) timer = setTimeout(() => (now = Date.now()), Math.min(at - Date.now() + 50, 2 ** 31 - 1));
    }
    onDestroy(() => clearTimeout(timer));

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

{#if $deleted}
    <p class="mx-3 mb-3 py-2 px-2 m-0 text-xs flex items-center italic gap-2 opacity-50" data-testid="botHeldDeleted">
        <IconTrash font-size={12} />
        {$LL.chat.messageDeleted()}
    </p>
{:else}
    <div class="held mx-3 mb-3 flex flex-col" data-testid="botHeldCard">
        {#if ahead}
            <b class="title" dir="auto">{title(held.kind, held.botName, text)}</b>
            <p class="line" dir="auto">{why(figures, text)}</p>
            {#if figures && figures.held > 0}
                <p class="line" dir="auto">{text.held({ count: figures.held })}</p>
            {/if}
            {#if figures && figures.chatLeft > 0}
                <p class="ok" dir="auto" data-testid="botHeldChat">✓ {text.chatStill({ count: figures.chatLeft })}</p>
            {/if}
            <p class="next" dir="auto">{text.nextRun({ when: replyLimitTime(held.resumesAt, $locale) })}</p>
            {#if figures && sentAt}
                <p class="note" dir="auto">{text.asOf({ when: replyLimitTime(sentAt.toISOString(), $locale) })}</p>
            {/if}
        {:else}
            <b class="title" dir="auto">{text.waited({ brick: held.botName })}</b>
            <p class="line" dir="auto">{text.waitedFrom({ when: replyLimitTime(held.resumesAt, $locale) })}</p>
        {/if}
        {#if showTask}
            <p class="task" data-testid="botHeldTask"><bdi>{held.words}</bdi></p>
        {/if}
        <div class="btns">
            {#if ahead}
                <PageButton tall go testId="botHeldKey" on:click={() => openBrickMind(held.botId, "pick-model")}>
                    {text.useOwnKey()}
                </PageButton>
                <PageButton tall testId="botHeldUsage" on:click={() => openUsagePage()}>{text.viewUsage()}</PageButton>
            {/if}
            <PageButton tall testId="botHeldSee" on:click={() => (showTask = !showTask)}>
                {showTask ? text.hideTask() : text.seeTask()}
            </PageButton>
        </div>
        {#if ahead}
            <p class="note" dir="auto">{text.ownKeyNote()}</p>
        {/if}
    </div>
{/if}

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
