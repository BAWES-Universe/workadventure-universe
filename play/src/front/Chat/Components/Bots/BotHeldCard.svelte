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
     * The card for a goal or task that waits for usage, as approved: which task, why, what still works, when the Brick tries
     * again and the ways out. The start of each task's words shows; "See the task" shows all. Only its owner is in this chat.
     */
    export let held: BotHeld;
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
    function why(figures: BotHeld["figures"], text: Words): string {
        if (!figures) return text.cardWhyNow();
        if (figures.reason === "share_full") {
            return text.cardWhyShare({ used: figures.used + figures.held, share: figures.share });
        }
        if (figures.reason === "day_full") return text.cardWhyDaily({ used: figures.used, max: figures.share });
        return figures.chatLeft > 0 ? text.cardWhyRoom() : text.cardWhyUsed();
    }
    /** The month's end, "1 January": the month Orbit counts is a UTC one */
    function monthEnd(iso: string, language: string): string {
        const of = language.startsWith("en") ? "en-GB" : `${language}-u-ca-gregory`;
        return new Intl.DateTimeFormat(of, { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(iso));
    }
    $: tasks = [held.words, ...(held.more ?? [])];
    $: many = tasks.length > 1;
</script>

{#if $deleted}
    <p class="mx-3 mb-3 py-2 px-2 m-0 text-xs flex items-center italic gap-2 opacity-50" data-testid="botHeldDeleted">
        <IconTrash font-size={12} />
        {$LL.chat.messageDeleted()}
    </p>
{:else}
    <div class="held mx-3 mb-3 flex flex-col" data-testid="botHeldCard">
        {#if held.slow}
            <b class="title" dir="auto">
                {ahead ? text.slowTitle({ brick: held.botName }) : text.slowWas({ brick: held.botName })}
            </b>
        {:else if ahead}
            <b class="title" dir="auto">
                {many ? text.cardTitleMany({ brick: held.botName }) : text.cardTitle({ brick: held.botName })}
            </b>
        {:else}
            <b class="title" dir="auto">{text.waited({ brick: held.botName })}</b>
        {/if}
        {#if ahead || showTask}
            {#each tasks as words, index (index)}
                <p class="task" class:short={!showTask} data-testid="botHeldTask"><bdi>“{words}”</bdi></p>
            {/each}
        {/if}
        {#if held.slow}
            {#if ahead}
                <p class="line" dir="auto">{text.slowWhy()}</p>
                <p class="ok" dir="auto" data-testid="botHeldChat">✓ {text.slowChat()}</p>
                <p class="next" dir="auto">{text.slowNext({ date: monthEnd(held.resumesAt, $locale) })}</p>
            {:else}
                <p class="line" dir="auto">{text.slowOver({ date: monthEnd(held.resumesAt, $locale) })}</p>
            {/if}
        {:else if ahead}
            <p class="line" dir="auto">{why(figures, text)}</p>
            {#if figures && figures.chatLeft > 0}
                <p class="ok" dir="auto" data-testid="botHeldChat">✓ {text.cardChat({ count: figures.chatLeft })}</p>
            {/if}
            <p class="next" dir="auto">{text.cardNext({ when: replyLimitTime(held.resumesAt, $locale) })}</p>
        {:else}
            <p class="line" dir="auto">{text.waitedFrom({ when: replyLimitTime(held.resumesAt, $locale) })}</p>
        {/if}
        <div class="btns">
            {#if ahead}
                <PageButton tall go testId="botHeldKey" on:click={() => openBrickMind(held.botId, "pick-model")}>
                    {text.useOwnKey()}
                </PageButton>
                <PageButton tall testId="botHeldUsage" on:click={() => openUsagePage()}>{text.viewUsage()}</PageButton>
            {/if}
            <PageButton tall testId="botHeldSee" on:click={() => (showTask = !showTask)}>
                {#if many}
                    {showTask ? text.hideTasks() : text.seeTasks()}
                {:else}
                    {showTask ? text.hideTask() : text.seeTask()}
                {/if}
            </PageButton>
        </div>
        {#if ahead}
            <p class="note" dir="auto">{text.cardOwnKey()}</p>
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
    .task.short {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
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
