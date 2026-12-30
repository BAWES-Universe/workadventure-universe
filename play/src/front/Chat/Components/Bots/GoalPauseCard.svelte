<script lang="ts">
    import { onMount } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { canOpenOrbit, openOrbitPage } from "../../../external-modules/admin-api/index";
    import {
        goalPauseChoices,
        goalPausePage,
        goalPauseRemaining,
        goalPauseTypedNote,
        type GoalPause,
    } from "../../Bots/GoalPause";
    import { IconCheck } from "@wa-icons";

    export let pause: GoalPause;
    export let name: string;
    export let onSay: (words: string) => Promise<void>;

    $: ar = $locale.startsWith("ar");
    $: page = goalPausePage(pause);
    $: choices = goalPauseChoices(pause, ar);
    $: less = pause.stage === "less";
    $: key = pause.stage === "key";
    $: raise = ar ? "ارفع حصة الأهداف" : "Raise the goals share";

    let sending = false;
    let failed = false;
    let unavailable = false;
    let expired = !goalPauseRemaining(pause);

    onMount(() => {
        let timer: ReturnType<typeof setTimeout>;
        function refresh() {
            const remaining = goalPauseRemaining(pause);
            expired = remaining <= 0;
            if (!expired) timer = setTimeout(refresh, Math.min(remaining, 2 ** 31 - 1));
        }
        refresh();
        return () => clearTimeout(timer);
    });

    async function say(words: string) {
        if (sending || !goalPauseRemaining(pause)) return;
        sending = true;
        failed = false;
        try {
            await onSay(words);
        } catch {
            sayFailed();
        }
    }
    function sayFailed() {
        sending = false;
        failed = true;
    }
    function openSettings() {
        if (!page || !goalPauseRemaining(pause)) return;
        unavailable = !canOpenOrbit();
        if (!unavailable) openOrbitPage(page);
    }
</script>

{#if pause.stage === "changed" || pause.stage === "requested"}
    <span class="receipt" role="status" dir={ar ? "rtl" : "ltr"}>
        <IconCheck />
        {#if pause.stage === "changed"}
            {ar ? "تم تغيير موعد التحقّق" : "Check changed"}
        {:else}
            {ar ? "تم إرسال الطلب" : "Request sent"}
        {/if}
    </span>
{:else if !expired}
    <section class="goal-pause" data-testid="goalPauseCard" dir={ar ? "rtl" : "ltr"}>
        <div>
            <span class="heading">
                {#if less}
                    {ar ? "يسأل" : ""} <bdi>{name}</bdi> {ar ? "" : "asks"}
                {:else}
                    {$LL.chat.brick.suggests({ name })}
                {/if}
            </span>
            <strong>
                {#if less}
                    {ar ? "كم مرّة تريدني أن أتحقّق؟" : "How often should I check?"}
                {:else if key}
                    {ar ? "أضف مفتاح الذكاء الاصطناعي الخاص بك" : "Add your AI key"}
                {:else if page}
                    {raise}
                {:else}
                    {ar ? "هل تريدني أن أستأنف التحقّق مبكرًا؟" : "Want me to keep checking sooner?"}
                {/if}
            </strong>
        </div>
        {#if page}
            <button class="primary" on:click={openSettings}>
                {key ? (ar ? "أضف مفتاح الذكاء الاصطناعي الخاص بي" : "Add my AI key") : raise}
            </button>
            {#if unavailable}
                <span role="status">{ar ? "تعذّر فتح Orbit. حاول مجددًا." : "Couldn’t open Orbit. Try again."}</span>
            {/if}
        {:else}
            {#each choices as choice, index (choice)}
                <button class:primary={!less && index === 0} disabled={sending} on:click={() => say(choice)}>
                    {choice}
                </button>
            {/each}
            {#if failed}
                <span role="status">{ar ? "تعذّر الإرسال. حاول مجددًا." : "Couldn’t send. Try again."}</span>
            {:else if less && choices.length > 0}
                <span>{goalPauseTypedNote(ar)}</span>
            {:else if pause.canRaise}
                <span>
                    {ar
                        ? "أنت تدير هذا الكون. يمكنك تغيير حصة الأهداف من حدود الذكاء الاصطناعي في Orbit."
                        : "You run this universe, so you can change the share goals may use (Orbit, Universe AI limits)."}
                </span>
            {/if}
        {/if}
    </section>
{/if}

<style>
    .goal-pause {
        display: grid;
        gap: 6px;
        margin: 0 12px 12px;
        padding: 12px;
        max-height: 45dvh;
        overflow: auto;
        overflow-wrap: anywhere;
        border-radius: 16px;
        border: 1px solid rgba(167, 139, 250, 0.55);
        background: #1b1a29;
        color: #fff;
        font-size: 14px;
        line-height: 1.35;
    }
    .goal-pause span {
        color: #b5b1c4;
        font-size: 12px;
    }
    .goal-pause .heading {
        display: block;
        color: #c4b5fd;
        font-weight: 600;
    }
    button {
        min-height: 40px;
        border: 1px solid rgba(255, 255, 255, 0.25);
        border-radius: 999px;
        padding: 4px 12px;
        cursor: pointer;
        background: transparent;
        color: inherit;
        font-weight: 700;
    }
    button.primary,
    button:hover:enabled,
    button:focus-visible {
        background: linear-gradient(90deg, #8629fc, #4156f6);
        border-color: transparent;
    }
    button:focus-visible {
        outline: 2px solid #ffe18d;
        outline-offset: 2px;
    }
    button:disabled {
        opacity: 0.65;
        cursor: default;
    }
    .receipt {
        display: inline-flex;
        align-items: center;
        align-self: flex-start;
        gap: 4px;
        margin: 0 12px 12px;
        padding: 4px 10px;
        border-radius: 999px;
        background: #123129;
        color: #83e6ad;
        font-size: 12px;
    }
    .receipt :global(svg) {
        width: 14px;
        height: 14px;
    }
</style>
