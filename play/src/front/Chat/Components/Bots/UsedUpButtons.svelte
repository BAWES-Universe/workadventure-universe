<script lang="ts">
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { replyLimitTime } from "../../Bots/BotReplyLimit";
    import { IconCheck } from "@wa-icons";

    /**
     * The two buttons of a "used up" card (approved 27 Dec 2026): "Ask for more" first, which turns into when you asked,
     * and under it the other way that really helps here, when there is one.
     */
    export let askedAt: string | undefined = undefined;
    /** An ask that is still open, when we don't know when it was made. */
    export let askedEarlier = false;
    export let asking = false;
    export let failed = false;
    export let onAsk: () => void;
    export let second: { label: string; onPress: () => void; testId: string; done?: boolean } | undefined = undefined;
    export let secondFailed: string | undefined = undefined;

    $: askedToday = askedAt ? new Date(askedAt).toDateString() === new Date().toDateString() : false;
    $: askedTime = askedAt ? replyLimitTime(askedAt, $locale) : "";
</script>

<button
    class="used-up-ask"
    class:done={!!askedAt || askedEarlier}
    disabled={asking || !!askedAt || askedEarlier}
    on:click={onAsk}
    data-testid="usedUpAsk"
>
    {#if askedAt}
        <IconCheck />{askedToday
            ? $LL.chat.usedUp.askedToday({ time: askedTime })
            : $LL.chat.usedUp.asked({ time: askedTime })}
    {:else if askedEarlier}
        <IconCheck />{$LL.chat.replyLimit.asked()}
    {:else}
        {$LL.chat.usedUp.askForMore()}
    {/if}
</button>
{#if failed}
    <span class="used-up-hint" role="status">{$LL.chat.usedUp.askFailed()}</span>
{/if}
{#if second}
    <button class="used-up-second" disabled={second.done} on:click={second.onPress} data-testid={second.testId}>
        {#if second.done}<IconCheck />{/if}{second.label}
    </button>
    {#if secondFailed}
        <span class="used-up-hint" role="status">{secondFailed}</span>
    {/if}
{/if}

<style>
    button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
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
    button :global(svg) {
        width: 18px;
        height: 18px;
    }
    button:disabled {
        cursor: default;
    }
    .used-up-ask {
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -10px rgba(134, 41, 252, 0.7);
    }
    .used-up-ask.done {
        background: rgba(52, 211, 153, 0.14);
        box-shadow: none;
        color: #86efac;
    }
    .used-up-second {
        background: rgba(255, 255, 255, 0.08);
    }
    .used-up-hint {
        font-size: 12px;
        color: #ffd9cf;
    }
</style>
