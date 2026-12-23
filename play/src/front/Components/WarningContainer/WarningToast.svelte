<script lang="ts">
    import { fly } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { IconX } from "@wa-icons";

    $: shown = $warningMessageStore[$warningMessageStore.length - 1];
    $: waiting = $warningMessageStore.length - 1;
</script>

{#if shown}
    <div class="warning-toast" transition:fly={{ y: -80, duration: 300 }} data-testid="warning-toast">
        <span class="warning-toast-icon" aria-hidden="true">⚠️</span>
        <div class="warning-toast-message" role="alert" data-testid="warning-toast-message">{shown.message}</div>
        {#if waiting > 0}
            <span class="warning-toast-count" dir="ltr" data-testid="warning-toast-count">+{waiting}</span>
        {/if}
        <button
            type="button"
            class="warning-toast-close"
            aria-label={$LL.actionbar.close()}
            data-testid="warning-toast-close"
            on:click={() => warningMessageStore.close(shown.id)}
        >
            <IconX font-size="18" aria-hidden="true" />
        </button>
    </div>
{/if}
