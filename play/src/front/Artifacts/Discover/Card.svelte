<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import { savedWords } from "../../../i18n/savedGallery";
    import { showcaseWords } from "../../../i18n/showcase";
    import { creditLine } from "./credit";
    import { measureDiscovery, type DiscoverCard, type Format } from "./api";
    import Actions from "./Actions.svelte";
    import { requestedMaker } from "./Saved/navigation";
    import AddButton from "./Saved/AddButton.svelte";
    import Cover from "./Cover.svelte";

    export let card: DiscoverCard;
    export let onOpen: (card: DiscoverCard) => void;
    // On a universe's Showcase, its maker can take their own work out from the card's menu
    export let takeOut: (() => void) | undefined = undefined;
    // A Showcase's members-only work: no star, collection or report, and its maker can move it to a newer version
    export let plain = false;
    export let update: (() => void) | undefined = undefined;
    export let note: string | undefined = undefined;
    $: words = discoverWords($locale);
    let format: Format;
    $: format = card.kind === "brick_template" ? "brick_template" : card.artifactKind ?? "page";
    $: line = creditLine(card, $locale);
    $: credit = line && savedWords($locale).byName.replace("{name}", () => line ?? "");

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
        <Cover item={card} {format} />
        <strong dir="auto">{card.title}</strong>
        {#if card.line}<small class="summary" dir="auto">{card.line}</small>{/if}
        <span class="sr">{words[format]}</span>
        {#if card.kind === "brick_template"}<small>{words.make}</small>{/if}
    </button>
    {#if credit}
        <div class="credit">
            {#if card.makerHandle}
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
    {#if note}<div class="note">{note}</div>{/if}
    <!-- With nothing to do with it, a card has no menu -->
    {#if !plain || takeOut || update}
        <Actions {card} {plain} compact>
            <svelte:fragment slot="extra">
                {#if !plain}<AddButton item={card} />{/if}
                {#if update}
                    <button type="button" class="take-out" data-testid="showcaseUpdate" on:click={update}
                        >{showcaseWords($locale).updateVersion}</button
                    >
                {/if}
                {#if takeOut}
                    <button type="button" class="take-out" data-testid="showcaseTakeOut" on:click={takeOut}
                        >{showcaseWords($locale).takeOut}</button
                    >
                {/if}
            </svelte:fragment>
        </Actions>
    {/if}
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
    .note,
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
    .take-out {
        min-height: 40px;
        padding: 6px 8px;
        font-size: 13px;
    }
    .credit {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
    }
</style>
