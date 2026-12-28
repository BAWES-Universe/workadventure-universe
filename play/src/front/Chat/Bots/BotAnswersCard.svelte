<script lang="ts">
    import { onDestroy } from "svelte";
    import type { Readable } from "svelte/store";
    import type { AnswersCard } from "@workadventure/shared-utils/src/AnswerSetting";
    import { LL } from "../../../i18n/i18n-svelte";
    import { IconAdjustmentsHorizontal } from "@wa-icons";

    /**
     * "How much your Brick says" (approved 25 Dec 2026): the slim card under the Brick's answer when the person changed it
     * in chat. It says what was saved and offers Undo. The bot server edits the same notice once it is taken back.
     */
    export let answers: Readable<AnswersCard | undefined>;
    export let undo: (() => Promise<void>) | undefined = undefined;

    let sending = false;
    let failed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    /** Which tap is the one being waited for: an earlier one that fails late says nothing about it */
    let attempt = 0;

    $: card = $answers;
    $: how = card
        ? card.length === "full"
            ? $LL.chat.answersCard.detailed()
            : card.length === "short"
            ? $LL.chat.answersCard.short()
            : card.topic
            ? $LL.chat.answersCard.rest()
            : $LL.chat.answersCard.match()
        : "";
    $: subject = card?.topic ? card.topic.charAt(0).toLocaleUpperCase() + card.topic.slice(1) : "";
    $: title = subject ? $LL.chat.answersCard.topicTitle({ topic: subject, how }) : $LL.chat.answersCard.title({ how });

    function take() {
        if (!undo || sending) return;
        sending = true;
        failed = false;
        // The card changes once the Brick has taken it back; if it never does, say so and let them tap again
        const mine = ++attempt;
        retry = setTimeout(notTaken, 8000);
        undo().catch((error) => {
            console.warn("Could not undo how much the Brick says", error);
            if (mine !== attempt) return;
            clearTimeout(retry);
            notTaken();
        });
    }

    function notTaken() {
        sending = false;
        failed = true;
    }

    onDestroy(() => clearTimeout(retry));
</script>

{#if card}
    <div class="answers-card" data-testid="botAnswers">
        <IconAdjustmentsHorizontal class="answers-card-icon" font-size={19} />
        <span class="answers-card-words">
            {title}
            {#if failed && card.state === "set"}
                <small role="status" data-testid="botAnswersFailed">{$LL.chat.answersCard.failed()}</small>
            {/if}
        </span>
        {#if card.state !== "set"}
            <span class="answers-card-state" data-testid="botAnswersState">
                {card.state === "undone" ? $LL.chat.answersCard.undone() : $LL.chat.answersCard.changed()}
            </span>
        {:else if undo}
            <button type="button" disabled={sending} on:click={take} data-testid="botAnswersUndo">
                {$LL.chat.answersCard.undo()}
            </button>
        {/if}
    </div>
{/if}

<style lang="scss">
    .answers-card {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
        max-width: 100%;
        padding: 8px 8px 8px 14px;
        border: 1px solid rgb(167 139 250 / 0.26);
        border-radius: 14px;
        background: #211d30;
        color: white;
    }
    .answers-card:dir(rtl) {
        padding: 8px 14px 8px 8px;
    }
    .answers-card :global(.answers-card-icon) {
        flex: none;
        color: #b9a6ff;
    }
    .answers-card-words {
        flex: 1;
        min-width: 0;
        font-size: 13px;
        font-weight: 700;
        overflow-wrap: anywhere;
    }
    .answers-card-words small {
        display: block;
        font-size: 12px;
        font-weight: 400;
        color: rgb(255 255 255 / 0.6);
    }
    .answers-card-state {
        flex: none;
        padding: 0 8px;
        min-height: 36px;
        display: inline-flex;
        align-items: center;
        font-size: 12px;
        color: rgb(255 255 255 / 0.6);
    }
    button {
        flex: none;
        height: 36px;
        margin: 0;
        padding: 0 16px;
        border: 1px solid rgb(255 255 255 / 0.18);
        border-radius: 999px;
        background: rgb(255 255 255 / 0.06);
        color: white;
        font-size: 13px;
        font-weight: 700;
    }
    button:hover:not(:disabled) {
        background: rgb(255 255 255 / 0.12);
    }
    button:focus-visible {
        outline: 2px solid #c4b5fd;
        outline-offset: 1px;
    }
    button:disabled {
        opacity: 0.6;
    }
</style>
