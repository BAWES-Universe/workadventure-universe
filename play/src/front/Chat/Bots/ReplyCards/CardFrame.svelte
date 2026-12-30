<script lang="ts">
    /** The frame the cards of a Brick's reply share (not the shortlist, which has its own): a titled box, and the look of its parts. */
    export let title: string;
    export let testid: string;
    /** The widest the card gets, in CSS px. */
    export let width = 300;
</script>

<section class="reply-card" data-testid={testid} aria-label={title} style:width={`${width}px`}>
    <h4 class="head" dir="auto">{title}</h4>
    <slot />
</section>

<style>
    .reply-card {
        box-sizing: border-box;
        max-width: calc(100% - 16px);
        margin: 4px 8px 8px;
        padding: 8px 10px 10px;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: white;
        /* The card's own width decides how a compare is laid out */
        container-type: inline-size;
    }
    .head {
        margin: 0 0 8px;
        /* The app gives every heading its poster font in capitals; a card's title is written as it was said */
        font-family: inherit;
        text-transform: none;
        font-size: 13px;
        font-weight: 700;
        line-height: 1.3;
        overflow-wrap: anywhere;
    }
    .reply-card :global(.why) {
        margin: 0 0 8px;
        font-size: 11.5px;
        line-height: 1.35;
        color: rgba(255, 255, 255, 0.75);
        overflow-wrap: anywhere;
    }
    .reply-card :global(a.link) {
        display: inline-block;
        min-height: 24px;
        color: #fff;
        text-decoration: underline;
        text-underline-offset: 2px;
        overflow-wrap: anywhere;
    }
    .reply-card :global(.site) {
        font-size: 11px;
        color: rgba(255, 255, 255, 0.75);
        overflow-wrap: anywhere;
    }
    .reply-card :global(.pill) {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        min-height: 32px;
        min-width: 24px;
        padding: 3px 13px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 700;
        border: 1px solid rgba(255, 255, 255, 0.25);
        background: transparent;
        color: white;
        cursor: pointer;
        text-decoration: none;
    }
    .reply-card :global(.pill.pick) {
        width: 100%;
        background: rgba(255, 255, 255, 0.92);
        color: #1b1b2f;
        border-color: transparent;
    }
    .reply-card :global(.pill:disabled) {
        opacity: 0.55;
        cursor: default;
    }
    .reply-card :global(a:focus-visible),
    .reply-card :global(button:focus-visible) {
        outline: 2px solid white;
        outline-offset: 2px;
    }
    .reply-card :global(.state) {
        display: block;
        font-size: 11px;
        color: rgba(255, 255, 255, 0.75);
    }
    .reply-card :global(.sr-only) {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
    }
</style>
