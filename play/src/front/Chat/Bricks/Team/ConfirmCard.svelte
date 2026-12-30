<script lang="ts">
    /**
     * A question about a shared Brick, asked before it is done: who it is about, what happens, and two buttons. Drawn as
     * the game's question cards are (mock 22 Dec): an eyebrow, the question, a line, yes and no.
     */
    export let eyebrow: string | undefined = undefined;
    export let title: string;
    export let yes: string;
    export let no: string;
    /** The yes takes something away: it is drawn red. */
    export let danger = false;
    export let busy = false;
    /** The yes cannot be given yet (something is still to be picked); the no stays. */
    export let yesDisabled = false;
    export let testId = "brickConfirm";
    export let onYes: () => void;
    export let onNo: () => void;
</script>

<div class="bkc" role="group" aria-label={title} data-testid={testId}>
    {#if eyebrow}
        <span class="bkc-eyebrow">{eyebrow}</span>
    {/if}
    <span class="bkc-title">{title}</span>
    <slot />
    <div class="bkc-acts">
        <button
            type="button"
            class="bkc-btn yes"
            class:danger
            disabled={busy || yesDisabled}
            data-testid="{testId}Yes"
            on:click={onYes}>{yes}</button
        >
        <button type="button" class="bkc-btn" disabled={busy} data-testid="{testId}No" on:click={onNo}>{no}</button>
    </div>
</div>

<style>
    .bkc {
        display: flex;
        flex-direction: column;
        gap: 6px;
        flex: none;
        margin: 6px 0;
        padding: 14px;
        border-radius: 18px;
        border: 1.5px solid rgba(167, 139, 250, 0.5);
        background: rgba(255, 255, 255, 0.03);
    }
    .bkc-eyebrow {
        font-size: 12.5px;
        font-weight: 600;
        color: #c4b5fd;
    }
    .bkc-title {
        font-size: 16px;
        font-weight: 700;
        line-height: 1.35;
    }
    .bkc :global(p) {
        margin: 0;
        font-size: 13.5px;
        line-height: 1.45;
        color: rgba(244, 242, 250, 0.86);
    }
    .bkc-acts {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 8px;
    }
    .bkc-btn {
        display: flex;
        flex: 1 1 100px;
        align-items: center;
        justify-content: center;
        min-height: 46px;
        margin: 0;
        padding: 0 14px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.12);
        font: inherit;
        font-size: 14px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .bkc-btn.yes {
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    .bkc-btn.yes.danger {
        background: #a3242b;
    }
    .bkc-btn:disabled {
        opacity: 0.6;
        cursor: default;
    }
    .bkc-btn:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
</style>
