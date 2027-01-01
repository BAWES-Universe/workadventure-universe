<script lang="ts">
    import type { FactsCard } from "@workadventure/shared-utils/src/ReplyCards";
    import LL from "../../../../i18n/i18n-svelte";
    import CardFrame from "./CardFrame.svelte";
    import { siteOfLink } from "./replyCardWords";
    import { IconExternalLink } from "@wa-icons";

    /** Facts of a booking, an order or one thing. Read only; its one link opens the page, outside Universe. */
    export let card: FactsCard;
    export let stale = false;

    $: site = siteOfLink(card.link);
</script>

<CardFrame title={card.title ?? $LL.chat.replyCards.factsTitle()} testid="replyCardFacts">
    <dl>
        {#each card.facts as fact, index (index)}
            <dt><bdi>{fact.label}</bdi></dt>
            <dd><bdi>{fact.value}</bdi></dd>
        {/each}
    </dl>
    {#if card.link && site}
        <p class="open">
            <a
                class="pill"
                href={card.link}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={$LL.chat.replyCards.openLabel({ site })}
            >
                {$LL.chat.replyCards.open()}<IconExternalLink font-size={12} aria-hidden="true" />
            </a>
            <span class="site" dir="ltr">{site}</span>
        </p>
    {/if}
    {#if stale}<span class="state">{$LL.chat.replyCards.gone()}</span>{/if}
</CardFrame>

<style>
    dl {
        display: grid;
        grid-template-columns: fit-content(45%) minmax(0, 1fr);
        gap: 4px 12px;
        margin: 0;
        font-size: 13px;
        line-height: 1.35;
    }
    dt {
        color: rgba(255, 255, 255, 0.65);
        overflow-wrap: anywhere;
    }
    dd {
        margin: 0;
        overflow-wrap: anywhere;
    }
    .open {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        margin: 10px 0 0;
    }
</style>
