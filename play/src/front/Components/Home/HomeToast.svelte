<script lang="ts">
    import { fade } from "svelte/transition";
    import { homeToastStore } from "../../Home/HomeToast";

    /** What just happened, in one line over the bottom of the screen (HomeToast.ts). */
</script>

<svelte:window on:pagehide={() => homeToastStore.leave()} />

<div class="home-toast-place uh" role="status" aria-live="polite">
    {#if $homeToastStore}
        <div class="home-toast uh-surf" data-testid="homeToast" transition:fade={{ duration: 150 }}>
            <span>{$homeToastStore.text}</span>
            {#if $homeToastStore.action}
                <button type="button" on:click={() => homeToastStore.act()}>{$homeToastStore.action.label}</button>
            {/if}
        </div>
    {/if}
</div>

<style>
    .home-toast-place {
        position: absolute;
        inset-inline: 12px;
        bottom: calc(max(28px, var(--u-home-bar-space, 0px) + 66px) + env(safe-area-inset-bottom, 0px));
        z-index: 2004;
        display: flex;
        justify-content: center;
        pointer-events: none;
    }
    .home-toast {
        display: flex;
        align-items: center;
        gap: 12px;
        max-width: 100%;
        min-height: 44px;
        padding: 8px 16px;
        border-radius: 22px;
        font-size: 14px;
        pointer-events: auto;
    }
    .home-toast button {
        flex: none;
        min-height: 32px;
        color: #c4b5fd;
        font-weight: 600;
    }
</style>
