<script lang="ts">
    import type { ComponentType } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { warningMessageStore, type WarningIcon, type WarningMessage } from "../../Stores/ErrorStore";
    import {
        IconAlertTriangle,
        IconFileOff,
        IconKey,
        IconLogin,
        IconPencilOff,
        IconPhoneOff,
        IconPlugConnected,
        IconVideoOff,
        IconX,
    } from "@wa-icons";

    export let warning: WarningMessage;
    /** The one in front is read out as it comes. */
    export let alert = false;

    const ICONS: Record<WarningIcon, ComponentType> = {
        camera: IconVideoOff,
        edit: IconPencilOff,
        signIn: IconLogin,
        app: IconPlugConnected,
        key: IconKey,
        files: IconFileOff,
        call: IconPhoneOff,
    };

    function fix() {
        const { id, action } = warning;
        warningMessageStore.close(id);
        action?.run();
    }
</script>

<div class="warning-card">
    <span class="warning-card-icon" aria-hidden="true">
        <svelte:component this={warning.icon ? ICONS[warning.icon] : IconAlertTriangle} font-size="21" />
    </span>
    <div class="warning-card-words" role={alert ? "alert" : undefined}>
        {#if warning.title}
            <div class="warning-card-title" data-testid="warning-toast-title">{warning.title}</div>
        {/if}
        <div class={warning.title ? "warning-card-detail" : "warning-card-line"} data-testid="warning-toast-message">
            {warning.message}
        </div>
    </div>
    {#if warning.action}
        <button type="button" class="warning-card-action" data-testid="warning-toast-action" on:click={fix}
            >{warning.action.label}</button
        >
    {/if}
    <button
        type="button"
        class="warning-card-close"
        aria-label={$LL.actionbar.close()}
        data-testid="warning-toast-close"
        on:click={() => warningMessageStore.close(warning.id)}
    >
        <IconX font-size="20" aria-hidden="true" />
    </button>
</div>
