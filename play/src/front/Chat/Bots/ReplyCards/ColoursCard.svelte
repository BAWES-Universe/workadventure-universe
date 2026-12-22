<script lang="ts">
    import type { ColoursCard } from "@workadventure/shared-utils/src/ReplyCards";
    import LL from "../../../../i18n/i18n-svelte";
    import CardFrame from "./CardFrame.svelte";

    /** Named colours. A tap on one copies its code; nothing is sent. */
    export let card: ColoursCard;
    export let stale = false;

    let copied: string | undefined;
    let failed = false;

    async function copy(hex: string) {
        copied = undefined;
        failed = false;
        try {
            await navigator.clipboard.writeText(hex);
            copied = hex;
        } catch {
            failed = true;
        }
    }
</script>

<CardFrame
    title={`${card.title ?? $LL.chat.replyCards.coloursTitle()} · ${$LL.chat.replyCards.tapToCopy()}`}
    testid="replyCardColours"
>
    <div class="swatches">
        {#each card.colours as colour, index (index)}
            <button
                type="button"
                class="swatch"
                aria-label={$LL.chat.replyCards.copyColour({ hex: colour.hex, name: colour.name })}
                on:click={() => copy(colour.hex)}
            >
                <i style:background={colour.hex} aria-hidden="true" />
                <span dir="auto">{colour.name}</span>
                <span dir="ltr">{colour.hex.toUpperCase()}</span>
            </button>
        {/each}
    </div>
    <span class="state" role="status"
        >{copied ? $LL.chat.replyCards.copied({ hex: copied }) : failed ? $LL.chat.replyCards.copyFailed() : ""}</span
    >
    {#if stale}<span class="state">{$LL.chat.replyCards.gone()}</span>{/if}
</CardFrame>

<style>
    .swatches {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 8px;
    }
    .swatch {
        display: flex;
        flex-direction: column;
        gap: 1px;
        min-width: 0;
        padding: 0;
        border: 0;
        background: transparent;
        color: rgba(255, 255, 255, 0.85);
        font-size: 11.5px;
        line-height: 1.3;
        text-align: start;
        overflow-wrap: anywhere;
        cursor: pointer;
    }
    i {
        display: block;
        width: 100%;
        height: 34px;
        margin-bottom: 3px;
        border-radius: 9px;
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.2);
    }
</style>
