<script lang="ts">
    import { LL } from "../../../i18n/i18n-svelte";
    import { IconAlertTriangle } from "@wa-icons";

    /** Why the last Save did not do all it should */
    export let error = "";
    export let saving = false;
    export let disabled = false;
</script>

<div class="you-footer">
    {#if error}
        <p class="you-error" role="alert">
            <IconAlertTriangle font-size="18" />
            <span>{error}</span>
        </p>
    {/if}
    <button type="submit" class="u-join-btn u-cta w-full youPanelSave" disabled={saving || disabled}>
        {saving ? $LL.you.saving() : $LL.you.save()}
    </button>
</div>

<style lang="scss">
    .you-footer {
        display: flex;
        flex: none;
        flex-direction: column;
        gap: 0.625rem;
        padding-top: 0.25rem;
    }
    .you-error {
        display: flex;
        align-items: flex-start;
        gap: 0.5rem;
        margin: 0;
        padding: 0.625rem 0.75rem;
        border-radius: 12px;
        background: rgba(233, 109, 81, 0.22);
        color: #ffd9cf;
        font-size: 13px;
        line-height: 1.35;
    }
    .you-error :global(svg) {
        flex: none;
        margin-top: 1px;
    }
</style>
