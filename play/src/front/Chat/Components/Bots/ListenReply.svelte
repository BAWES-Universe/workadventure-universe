<script lang="ts">
    import { onDestroy } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { playingSample, stopSample, toggleSample } from "../../../external-modules/bots/voicePlayer";
    import { listenSource } from "../../Bots/ListenAudio";
    import type { ListenableReply } from "../../Bots/ListenReply";
    import { IconVolume2 } from "@wa-icons";

    /**
     * Inside a Brick's reply to a voice note: a Listen button, past a thin line. It never plays by itself. While it plays the
     * same place is the "Speaking / Stop speaking" row of a reply heard in a bubble.
     */
    export let reply: ListenableReply;

    type Failure = "used_up" | "failed";
    let loading = false;
    let failure: Failure | undefined;

    $: id = `listen:${reply.eventId}`;
    $: playing = $playingSample === id && !loading;

    async function onTap() {
        if (loading) return;
        failure = undefined;
        loading = true;
        let why = "failed" as Failure;
        // Called straight from the tap: the browser lets sound start only from a person's own gesture
        await toggleSample(
            id,
            async () => {
                try {
                    return await listenSource(reply);
                } catch (error) {
                    const body = (error as { body?: { error?: unknown } } | undefined)?.body;
                    if (body?.error === "used_up") why = "used_up";
                    throw error;
                } finally {
                    loading = false;
                }
            },
            () => (failure = why)
        );
    }

    // Gone from the screen, so is its Stop: the sound stops with it
    onDestroy(() => {
        if ($playingSample === id) stopSample();
    });
</script>

<div class="listen" data-testid="listenReply">
    {#if playing}
        <span class="label">
            <span class="bars" aria-hidden="true"><i /><i /><i /><i /></span>
            <span dir="auto">{$LL.say.voice.listen.speaking()}</span>
        </span>
        <button type="button" class="act" data-testid="listenReplyStop" on:click={stopSample}
            >{$LL.say.voice.listen.stopSpeaking()}</button
        >
    {:else}
        <button
            type="button"
            class="act"
            data-testid="listenReplyPlay"
            aria-busy={loading}
            disabled={loading}
            on:click={onTap}
        >
            <span class="icon" aria-hidden="true"><IconVolume2 font-size="18" /></span>
            {$LL.say.voice.replyListen.listen()}
        </button>
    {/if}
    {#if failure}
        <span class="failure" role="status" dir="auto" data-testid="listenReplyFailure"
            >{failure === "used_up" ? $LL.say.voice.allowanceUsedUp() : $LL.say.voice.replyListen.failed()}</span
        >
    {/if}
</div>

<style>
    .listen {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 8px 12px;
        margin: 8px 8px 4px;
        padding-top: 10px;
        border-top: 1px solid rgba(255, 255, 255, 0.1);
    }
    .label {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 0.875rem;
        font-weight: 600;
        color: #a78bfa;
    }
    .bars {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        height: 14px;
    }
    .bars i {
        display: block;
        width: 3px;
        height: 100%;
        border-radius: 2px;
        background: currentColor;
        animation: talk 0.9s ease-in-out infinite;
    }
    .bars i:nth-child(1) {
        height: 45%;
        animation-delay: -0.3s;
    }
    .bars i:nth-child(2) {
        animation-delay: -0.6s;
    }
    .bars i:nth-child(3) {
        height: 70%;
    }
    .bars i:nth-child(4) {
        height: 45%;
        animation-delay: -0.45s;
    }
    @keyframes talk {
        50% {
            transform: scaleY(0.55);
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .bars i {
            animation: none;
        }
    }
    .act {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        min-height: 44px;
        padding: 0 18px;
        border-radius: 9999px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: rgba(255, 255, 255, 0.06);
        color: #fff;
        font: inherit;
        font-weight: 700;
        font-size: 0.875rem;
        line-height: 1.2;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
    }
    .act:disabled {
        cursor: progress;
        opacity: 0.6;
    }
    .icon {
        display: inline-flex;
        color: #a78bfa;
    }
    @media (hover: hover) {
        .act:enabled:hover {
            background: rgba(255, 255, 255, 0.1);
        }
    }
    .act:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .failure {
        flex-basis: 100%;
        font-size: 0.75rem;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.7);
    }
</style>
