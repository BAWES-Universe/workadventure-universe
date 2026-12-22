<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import { measureDiscovery, type DiscoverCard, type Format } from "./api";
    import Actions from "./Actions.svelte";
    import { requestedMaker } from "./Saved/navigation";
    import AddButton from "./Saved/AddButton.svelte";
    import { IconApps, IconWorld, IconRobot, IconFileText, IconPhoto } from "@wa-icons";

    export let card: DiscoverCard;
    export let onOpen: (card: DiscoverCard) => void;
    $: words = discoverWords($locale);
    let format: Format;
    $: format = card.kind === "brick_template" ? "brick_template" : card.artifactKind ?? "page";
    $: credit = card.kind === "brick_template" && card.brickName === card.title ? null : card.brickName;
    // Orbit sends no handle for a maker without a public name: that line is said in the person's language.
    $: maker = card.makerName && card.makerHandle === null ? words.member : card.makerName;
    const icons = { app: IconApps, page: IconWorld, brick_template: IconRobot, markdown: IconFileText, svg: IconPhoto };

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
        <span class="tile {format}" aria-hidden="true">
            <span class="kind">{words[format]}</span>
            <svelte:component this={icons[format]} font-size="34" />
        </span>
        <strong dir="auto">{card.title}</strong>
        <span class="sr">{words[format]}</span>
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
    .tile {
        display: grid;
        place-items: center;
        position: relative;
        width: 100%;
        border: 1px solid #ffffff20;
        border-radius: 12px;
        aspect-ratio: 1.55;
        min-height: 92px;
        background: radial-gradient(circle, #ffffff14 1px, transparent 1px) 0 0 / 9px 9px,
            linear-gradient(125deg, #241950, #403491);
        padding-block-start: 12px;
        color: #d7d1ff;
    }
    .open:hover .tile {
        border-color: #c4abff;
    }
    .brick_template {
        background: linear-gradient(135deg, #471558, #72268c);
        color: #ffd7fa;
    }
    .markdown {
        background: #fff1c5;
        color: #6c4208;
    }
    .page {
        background: linear-gradient(135deg, #08243e, #17445d);
        color: #b2efff;
    }
    .svg {
        background: linear-gradient(135deg, #642045, #8e164c);
        color: #ffd0e7;
    }
    .kind {
        position: absolute;
        inset-block-start: 7px;
        inset-inline-start: 7px;
        border-radius: 6px;
        padding: 2px 7px;
        font-size: 10px;
        font-weight: 700;
        line-height: 1.4;
        text-transform: uppercase;
        max-width: calc(100% - 48px);
        color: #fff;
        background: #0a0814ba;
    }
    .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
    }
    strong {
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
