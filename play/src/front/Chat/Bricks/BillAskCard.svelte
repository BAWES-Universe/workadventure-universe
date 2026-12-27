<script lang="ts">
    import { readable, type Readable } from "svelte/store";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { billAnswers, type BillAsk } from "./Bill";

    /**
     * "Ask the Universe team about this bill?" (item 6): under a Brick's answer when the person says a bill is wrong. Nothing is
     * sent until they tap; then that one bill and what they wrote go, and nothing else. "Not now" sends nothing. Only they see it.
     */
    export let ask: BillAsk;
    export let messageId: string;
    /** The message was taken back: the card goes with it */
    export let deleted: Readable<boolean> = readable(false);

    let sending = false;
    let failed = false;
    const busy = new Set<string>();

    $: answer = $billAnswers.get(messageId);
    $: time = answer?.askedAt ? answer.askedAt.toLocaleTimeString($locale, { hour: "numeric", minute: "2-digit" }) : "";

    async function request(): Promise<void> {
        if (busy.size > 0) return;
        busy.add("request");
        sending = true;
        failed = false;
        await botApiService
            .requestAssistanceAboutBill(
                ask.grantKey ? { grantKey: ask.grantKey } : { lotId: ask.lotId ?? "" },
                ask.words
            )
            .then(() => billAnswers.set(messageId, { askedAt: new Date() }))
            .catch((error) => {
                console.error(error);
                failed = true;
            });
        busy.delete("request");
        sending = false;
    }
</script>

{#if !answer?.declined && !$deleted}
    <div class="bill-ask mx-3 mb-3 flex flex-col" data-testid="billAskCard">
        <b class="bill-ask-title" dir="auto">{$LL.chat.billAsk.title()}</b>
        <p class="bill-ask-line m-0" dir="auto">{$LL.chat.billAsk.line()}</p>
        <button
            class="bill-ask-go"
            class:done={!!answer?.askedAt}
            disabled={sending || !!answer?.askedAt}
            on:click={request}
            data-testid="billAskRequest"
        >
            {answer?.askedAt ? $LL.chat.usedUp.askedToday({ time }) : $LL.chat.usedUp.requestAssistance()}
        </button>
        {#if failed}
            <span class="bill-ask-hint" role="status">{$LL.chat.usedUp.askFailed()}</span>
        {/if}
        {#if !answer?.askedAt}
            <button
                class="bill-ask-plain"
                disabled={sending}
                on:click={() => billAnswers.set(messageId, { declined: true })}
                data-testid="billAskNotNow"
            >
                {$LL.chat.billAsk.notNow()}
            </button>
        {/if}
    </div>
{/if}

<style>
    .bill-ask {
        gap: 8px;
        padding: 12px;
        border-radius: 16px;
        color: #fff;
        background: linear-gradient(160deg, rgba(31, 28, 47, 0.96), rgba(20, 18, 30, 0.97));
        box-shadow: 0 0 0 1px rgba(167, 139, 250, 0.22), 0 0 24px -12px rgba(134, 41, 252, 0.55);
        overflow-wrap: anywhere;
    }
    .bill-ask-title {
        font-size: 14px;
        line-height: 19px;
    }
    .bill-ask-line {
        font-size: 13px;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.75);
    }
    button {
        width: 100%;
        min-height: 44px;
        padding: 0 16px;
        border: 0;
        border-radius: 999px;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    button:disabled {
        cursor: default;
    }
    .bill-ask-go {
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -10px rgba(134, 41, 252, 0.7);
    }
    .bill-ask-go.done {
        background: rgba(52, 211, 153, 0.14);
        box-shadow: none;
        color: #86efac;
    }
    .bill-ask-plain {
        background: rgba(255, 255, 255, 0.08);
    }
    .bill-ask-hint {
        font-size: 12px;
        color: #ffd9cf;
    }
</style>
