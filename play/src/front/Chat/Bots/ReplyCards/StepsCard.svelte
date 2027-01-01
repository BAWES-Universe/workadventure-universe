<script lang="ts">
    import type { StepsCard } from "@workadventure/shared-utils/src/ReplyCards";
    import LL from "../../../../i18n/i18n-svelte";
    import CardFrame from "./CardFrame.svelte";

    /** Where a goal stands, as the goal itself keeps it. Read only: nothing here changes anything. */
    export let card: StepsCard;
    export let stale = false;

    $: done = card.steps.filter((step) => step.state === "done").length;
    $: count = $LL.chat.replyCards.stepsCount({ done, total: card.steps.length });
</script>

<CardFrame title={`${card.title ?? $LL.chat.replyCards.stepsTitle()} · ${count}`} testid="replyCardSteps">
    <ul>
        {#each card.steps as step, index (index)}
            <li>
                <span class="mark {step.state}" aria-hidden="true">{step.state === "done" ? "✓" : ""}</span>
                <span class="label">
                    {#if step.state !== "next"}
                        <span class="sr-only"
                            >{step.state === "done" ? $LL.chat.replyCards.stepDone() : $LL.chat.replyCards.stepTodo()}:
                        </span>
                    {/if}
                    {#if step.state === "next"}
                        <b dir="auto">{step.label}</b> · {$LL.chat.replyCards.stepNext()}
                    {:else}
                        <span dir="auto">{step.label}</span>
                    {/if}
                </span>
            </li>
        {/each}
    </ul>
    {#if stale}<span class="state">{$LL.chat.replyCards.gone()}</span>{/if}
</CardFrame>

<style>
    ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    li {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        font-size: 13px;
        line-height: 1.35;
    }
    .label {
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .mark {
        flex: none;
        display: grid;
        place-items: center;
        width: 18px;
        height: 18px;
        border-radius: 50%;
        font-size: 11px;
    }
    .mark.done {
        background: #173d2d;
        color: #3ecf8e;
    }
    .mark.next {
        box-shadow: inset 0 0 0 2px #8a5cff;
    }
    .mark.todo {
        box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.3);
    }
</style>
