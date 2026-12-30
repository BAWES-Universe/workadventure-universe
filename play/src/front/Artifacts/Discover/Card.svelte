<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import { measureDiscovery, type DiscoverCard, type Format } from "./api";
    import Actions from "./Actions.svelte";
    import { requestedMaker } from "./Saved/navigation";
    import AddButton from "./Saved/AddButton.svelte";
    import Cover from "./Cover.svelte";

    export let card: DiscoverCard;
    export let onOpen: (card: DiscoverCard) => void;
    $: words = discoverWords($locale);
    let format: Format;
    $: format = card.kind === "brick_template" ? "brick_template" : card.artifactKind ?? "page";
    $: credit = card.kind === "brick_template" && card.brickName === card.title ? null : card.brickName;
    // Orbit sends no handle for a maker without a public name: that line is said in the person's language.
    $: maker = card.makerName && card.makerHandle === null ? words.member : card.makerName;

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

<article data-testid="discoverCard" class="discover-card ph-no-capture" use:seen>
    <button type="button" class="open" data-testid="discoverOpen" on:click={() => onOpen(card)}>
        <Cover title={card.title} {format} line={card.firstThing} />
        <strong dir="auto">{card.title}</strong>
        <span class="sr">{words[format]}{card.firstThing ? ". " + card.firstThing : ""}</span>
        {#if card.kind === "brick_template"}<small>{words.make}</small>{/if}
    </button>
    {#if maker || credit}
        <div class="credit">
            {#if card.makerHandle}
                <button
                    type="button"
                    class="maker"
                    data-testid="discoverMakerName"
                    on:click={() => card.makerHandle && requestedMaker.set(card.makerHandle)}
                    ><bdi>{card.makerName || card.makerHandle}</bdi></button
                >
            {:else if maker}<bdi>{maker}</bdi>{/if}
            {#if maker && credit}<span> · </span>{/if}
            {#if credit}<bdi>{credit}</bdi>{/if}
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
    .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
    }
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
