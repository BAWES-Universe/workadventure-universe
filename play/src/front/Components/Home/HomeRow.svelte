<script lang="ts">
    import { IconChevronRight } from "@wa-icons";

    /** One line of a tab's panel: a picture or an icon, a name, a line under it, and what the row does at its end. */
    export let title: string;
    export let line: string | undefined = undefined;
    export let testId: string | undefined = undefined;
    export let current = false;
    export let chevron = true;
</script>

<div class="home-row" class:current>
    <button
        type="button"
        class="home-row-main"
        aria-current={current ? "location" : undefined}
        data-testid={testId}
        on:click
    >
        <span class="home-row-picture"><slot name="picture" /></span>
        <span class="home-row-text">
            <span class="home-row-title">{title}</span>
            {#if $$slots.line}
                <span class="home-row-line"><slot name="line" /></span>
            {:else if line}
                <span class="home-row-line">{line}</span>
            {/if}
        </span>
        {#if chevron && !$$slots.end}
            <IconChevronRight font-size="18" class="home-row-go rtl:-scale-x-100" aria-hidden="true" />
        {/if}
    </button>
    <slot name="end" />
</div>

<style>
    .home-row {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 0 8px;
        padding-inline-end: 8px;
        border-radius: 14px;
    }
    .home-row.current {
        background: rgba(255, 255, 255, 0.05);
    }
    .home-row-main {
        display: flex;
        flex: 1 1 auto;
        align-items: center;
        gap: 12px;
        min-width: 0;
        min-height: 60px;
        margin: 0;
        padding: 6px 8px;
        border-radius: 14px;
        background: transparent;
        color: #fff;
        text-align: start;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
    }
    .home-row-picture {
        display: flex;
        flex: none;
        align-items: center;
        justify-content: center;
        width: 48px;
        height: 48px;
        overflow: hidden;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.07);
    }
    .home-row-text {
        display: flex;
        flex: 1 1 auto;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }
    .home-row-title,
    .home-row-line {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .home-row-title {
        font-size: 15px;
        font-weight: 600;
        line-height: 20px;
    }
    .home-row-line {
        font-size: 13px;
        font-weight: 400;
        line-height: 18px;
        color: rgba(255, 255, 255, 0.62);
    }
    .home-row :global(.home-row-go) {
        flex: none;
        color: rgba(255, 255, 255, 0.45);
    }
    .home-row-main:focus-visible {
        outline: none;
        box-shadow: inset 0 0 0 2px #fff;
    }
    @media (hover: hover) {
        .home-row-main:hover {
            background: rgba(255, 255, 255, 0.06);
        }
    }
    .home-row-main:active {
        background: rgba(255, 255, 255, 0.1);
    }
</style>
