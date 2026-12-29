<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { IconAlertTriangle } from "@wa-icons";

    /**
     * The strip over the message box when something that looks like a key is put into a Brick's chat (game #2044). A key in
     * chat would sit in the conversation and in the Brick's memory, so it is never sent. A pasted or spoken key has already
     * left the box; a typed one is held until the person clears it (`onClear`). "Safe form" leads to where keys are added,
     * and is left out for someone who has no account to add one to.
     */
    export let onClear: (() => void) | undefined = undefined;
    export let onSafeForm: (() => void) | undefined = undefined;

    $: text = $LL.chat.brick.apps;
    $: line = onClear
        ? onSafeForm
            ? text.keyPasteLine()
            : text.keyPasteNotSent()
        : onSafeForm
        ? text.keyTakenLine()
        : text.keyTakenNotSent();
</script>

<div class="kp pointer-events-auto u-surface text-white" role="alert" data-testid="keyPasteStrip">
    {#if onClear}
        <IconAlertTriangle font-size="20" />
    {/if}
    <div class="kp-tx">
        <span class="kp-t">{text.keyPasteTitle()}</span>
        <span class="kp-l">{line}</span>
        {#if onSafeForm || onClear}
            <span class="kp-b">
                {#if onSafeForm}
                    <button
                        type="button"
                        class="kp-form"
                        class:kp-wide={!onClear}
                        data-testid="keyPasteSafeForm"
                        on:click={onSafeForm}>{text.keyPasteSafeForm()}</button
                    >
                {/if}
                {#if onClear}
                    <button type="button" class="kp-btn" data-testid="keyPasteClear" on:click={onClear}
                        >{text.keyPasteClear()}</button
                    >
                {/if}
            </span>
        {/if}
    </div>
</div>

<style>
    .kp {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 12px 14px;
        border-radius: 14px;
        color: #ffd89a;
    }
    .kp-tx {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }
    .kp-t {
        font-size: 14px;
        font-weight: 700;
        color: #fff;
    }
    .kp-l {
        font-size: 13px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.74);
    }
    .kp-b {
        display: flex;
        align-items: center;
        gap: 14px;
        margin-top: 8px;
    }
    .kp-form {
        margin: 0;
        padding: 8px 18px;
        border: 0;
        border-radius: 999px;
        background: linear-gradient(90deg, #7c2df5, #4a53f5);
        font: inherit;
        font-size: 13px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .kp-wide {
        flex: 1;
    }
    .kp-btn {
        margin: 0;
        padding: 6px 0;
        border: 0;
        background: transparent;
        font: inherit;
        font-size: 13px;
        font-weight: 700;
        color: #a78bfa;
        cursor: pointer;
    }
</style>
