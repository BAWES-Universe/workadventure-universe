<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import { savedWords } from "../../../i18n/savedGallery";
    import { sharePanelWords } from "../../../i18n/sharePanel";
    import { creditLine } from "./credit";
    import { measureDiscovery, type DiscoverCard, type Format } from "./api";
    import Actions from "./Actions.svelte";
    import { requestedMaker } from "./Saved/navigation";
    import AddButton from "./Saved/AddButton.svelte";
    import Cover from "./Cover.svelte";

    export let card: DiscoverCard;
    export let onOpen: (card: DiscoverCard) => void;
    /** The maker's own card, told to them alone: "Yours" takes the place of its kind. */
    export let yours = false;
    /** On a person's own page the credit names only the Brick ("with Scout"), and leads nowhere. */
    export let by: string | undefined = undefined;
    $: panelWords = sharePanelWords($locale);
    $: words = discoverWords($locale);
    let format: Format;
    $: format = card.kind === "brick_template" ? "brick_template" : card.artifactKind ?? "page";
    $: line = creditLine(card, $locale);
    $: credit = by ?? (line && savedWords($locale).byName.replace("{name}", () => line ?? ""));

    function seen(node: HTMLElement) {
        if (typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
                observer.disconnect();
                measureDiscovery("impression", card);
            }
        });
        observer.observe(node);
        return { destroy: () => observer.disconnect() };
    }
</script>

<article
    data-testid="discoverCard"
    class="discover-card ph-no-capture"
    class:yours
    class:rtl={$locale.startsWith("ar")}
    use:seen
>
    <button type="button" class="open" data-testid="discoverOpen" on:click={() => onOpen(card)}>
        <span class="art">
            <Cover item={card} {format} />
            {#if yours}<span class="mark" data-testid="discoverYours">{panelWords.yours}</span>{/if}
        </span>
        <strong dir="auto">{card.title}</strong>
        {#if card.line}<small class="summary" dir="auto">{card.line}</small>{/if}
        {#if !yours}<span class="sr">{words[format]}</span>{/if}
        {#if card.kind === "brick_template"}<small>{words.make}</small>{/if}
    </button>
    {#if credit}
        <div class="credit">
            {#if card.makerHandle && by === undefined}
                <button
                    type="button"
                    class="maker"
                    data-testid="discoverMakerName"
                    on:click={() => card.makerHandle && requestedMaker.set(card.makerHandle)}
                    ><bdi>{credit}</bdi></button
                >
            {:else}<bdi>{credit}</bdi>{/if}
        </div>
    {/if}
    <Actions {card} compact><AddButton slot="extra" item={card} /></Actions>
</article>

<style>
    article {
        min-width: 0;
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 3px;
        align-self: start;
    }
    button {
        display: block;
        color: inherit;
        text-align: start;
        font: inherit;
        cursor: pointer;
        padding: 0;
        margin: 0;
        border: 0;
        background: none;
    }
    .open {
        width: 100%;
        border-radius: 12px;
    }
    .open:focus-visible {
        outline: 2px solid #c5b2ff;
        outline-offset: 2px;
    }
    .art {
        display: block;
        position: relative;
        border-radius: 12px;
    }
    .yours .art {
        box-shadow: 0 0 0 2px #14121e, 0 0 0 4px #a78bfa;
        margin: 4px;
    }
    .mark {
        position: absolute;
        inset-inline-start: 7px;
        top: 7px;
        z-index: 1;
        padding: 2px 10px;
        border-radius: 99px;
        background: #6d28d9;
        color: #fff;
        font-size: 13px;
        font-weight: 600;
    }
    .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
    }
    /* A title in another script stays on the reading side of the card */
    .rtl strong,
    .rtl .summary {
        text-align: right;
    }
    .summary,
    strong {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        display: block;
        font-size: 14px;
        margin-block-start: 6px;
        line-height: 1.32;
    }
    small,
    .credit {
        font-size: 12px;
        color: #c2bbd0;
    }
    small {
        color: #d0c4ff;
    }
    .maker {
        display: inline-block;
        text-decoration: underline;
        text-underline-offset: 3px;
        min-height: 26px;
    }
    .credit {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }
</style>
