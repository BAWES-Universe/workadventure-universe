<script lang="ts">
    import type { BrickTellCard } from "./BrickTellCard";

    /** The buttons under something a Brick tells its owner. A place in Universe is followed by the chat's own link handling. */
    export let card: BrickTellCard;
</script>

<div class="brick-tell-card" class:with-words={card.title || card.line} data-testid="brickTellCard">
    {#if card.title}
        <span class="brick-tell-title">{card.title}</span>
    {/if}
    {#if card.line}
        <span class="brick-tell-line">{card.line}</span>
    {/if}
    <div class="brick-tell-actions">
        {#each card.buttons as button, index (index)}
            <a
                class="brick-tell-button"
                class:u-cta={index === 0}
                class:second={index > 0}
                href={button.href}
                target={button.href.startsWith("#") ? undefined : "_blank"}
                rel="noreferrer noopener">{button.label}</a
            >
        {/each}
    </div>
</div>

<style lang="scss">
    .brick-tell-card {
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        gap: 4px;
        /* As wide as its buttons side by side, so they wrap only when the chat is too narrow for both. */
        width: max-content;
        max-width: calc(100% - 16px);
        margin: 2px 8px 8px;
    }
    /* With words of its own it is a card; with only buttons they sit under the message. */
    .brick-tell-card.with-words {
        width: 300px;
        padding: 9px 10px 10px;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: white;
    }
    .brick-tell-title {
        font-size: 13.5px;
        font-weight: 700;
        line-height: 1.3;
        overflow-wrap: anywhere;
    }
    .brick-tell-line {
        font-size: 12px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.65);
        overflow-wrap: anywhere;
    }
    .brick-tell-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        padding-top: 2px;
    }
    .brick-tell-button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 32px;
        padding: 0 14px;
        border-radius: 9999px;
        font-size: 12px;
        font-weight: 700;
        line-height: 1;
        white-space: nowrap;
        text-decoration: none;
        color: white;
        -webkit-tap-highlight-color: transparent;
    }
    .brick-tell-button.second {
        background: rgba(255, 255, 255, 0.1);
    }
    /* On a touch screen each button is a full 44px tap target. */
    @media (pointer: coarse) {
        .brick-tell-button {
            height: 44px;
            padding: 0 18px;
            font-size: 13px;
        }
    }
</style>
