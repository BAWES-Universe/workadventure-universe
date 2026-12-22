<script lang="ts">
    /** A titled part of a tab's panel, with an optional button at the end of the title's row. */
    export let title: string;
    export let action: string | undefined = undefined;
    export let onAction: (() => void) | undefined = undefined;
    export let testId: string | undefined = undefined;
</script>

<section class="home-section" aria-label={title} data-testid={testId}>
    <div class="home-section-head">
        <h3>{title}</h3>
        <slot name="note" />
        {#if action && onAction}
            <button type="button" class="home-section-action" on:click={onAction}>{action}</button>
        {/if}
    </div>
    <slot />
</section>

<style>
    .home-section {
        margin-top: 18px;
    }
    .home-section-head {
        display: flex;
        align-items: center;
        gap: 8px;
        min-height: 32px;
        padding: 0 16px;
    }
    h3 {
        margin: 0;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: inherit;
        font-size: 15px;
        font-weight: 700;
        line-height: 20px;
        text-transform: none;
        letter-spacing: 0;
        color: #fff;
    }
    .home-section-action {
        flex: none;
        margin: 0;
        margin-inline-start: auto;
        min-height: 32px;
        padding: 0 10px;
        border-radius: 999px;
        background: transparent;
        color: #c4b5fd;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
    }
    .home-section-action:focus-visible {
        outline: none;
        box-shadow: 0 0 0 2px #fff;
    }
    @media (hover: hover) {
        .home-section-action:hover {
            background: rgba(255, 255, 255, 0.08);
            color: #fff;
        }
    }
</style>
