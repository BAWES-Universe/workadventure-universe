<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../../i18n/discover";
    import { showcaseWords } from "../../../../i18n/showcase";
    import type { DiscoverCard } from "../api";
    import Card from "../Card.svelte";
    import type { ShowcaseDestination } from "../open";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { creditLine } from "../credit";
    import { changeShowcase, showcaseCard, type ShowcaseEntry } from "./api";
    import { openShowcaseWork } from "./openWork";
    import { keepShowcase, roomShowcase } from "./state";
    import { IconLock, IconPlus } from "@wa-icons";

    /* The first row of Discover's home: what the universe the player stands in picked to show. */
    export let onOpen: (card: DiscoverCard) => void;
    export let show: (to: ShowcaseDestination) => void;

    $: w = showcaseWords($locale);
    $: view = $roomShowcase;
    $: universe = view?.universeName ?? "";
    $: cards = view?.open
        ? view.entries
              .filter((entry) => !entry.unavailable)
              .slice(0, 8)
              .map((entry) => ({ entry, card: showcaseCard(entry) }))
        : [];

    function open(entry: ShowcaseEntry, card: DiscoverCard) {
        openFailed = false;
        if (!entry.membersOnly || !view) return onOpen(card);
        const credit = creditLine(entry, $locale);
        void openShowcaseWork(
            view.universeId,
            universe,
            entry,
            credit ? savedWords($locale).byName.replace("{name}", () => credit) : ""
        ).catch(() => (openFailed = true));
    }

    let busy = false;
    let failed = false;
    let openFailed = false;
    async function start() {
        if (!view || busy) return;
        const { universeId, open } = view;
        busy = true;
        failed = false;
        try {
            if (!open) keepShowcase(universeId, (await changeShowcase(universeId, { action: "open" })).showcase);
            show({ universeId });
        } catch {
            failed = true;
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second tap returns while the first is at work.
            busy = false;
        }
    }
</script>

{#if view && cards.length}
    <div class="head" data-testid="showcaseRow">
        <span>
            <h3><bdi>{w.name.replace("{universe}", () => universe)}</bdi></h3>
            {#if view.membersOnly}
                <small class="lock" data-testid="showcaseRowLock"><IconLock font-size="14" />{w.membersCanSee}</small>
            {:else}
                <small>{w.pickedBy.replace("{universe}", () => universe)}</small>
            {/if}
        </span>
        <button type="button" data-testid="showcaseAll" on:click={() => view && show({ universeId: view.universeId })}
            >{discoverWords($locale).seeAll}</button
        >
    </div>
    <div class="rail">
        {#each cards as { entry, card } (entry.entryId)}
            <Card
                {card}
                onOpen={() => open(entry, card)}
                plain={entry.membersOnly}
                note={entry.membersOnly && !view.membersOnly ? w.onlyMembers : undefined}
            />
        {/each}
    </div>
    {#if openFailed}<p role="alert">{discoverWords($locale).offline}</p>{/if}
{:else if view?.organiser}
    <button type="button" class="start" data-testid="showcaseStart" disabled={busy} on:click={start}>
        <span class="plus" aria-hidden="true"><IconPlus font-size="20" /></span>
        <span class="words">
            <strong><bdi>{w.startTitle.replace("{universe}", () => universe)}</bdi></strong>
            <small>{w.startNote}</small>
        </span>
    </button>
    {#if failed}<p role="alert">{discoverWords($locale).offline}</p>{/if}
{/if}

<style>
    button {
        font: inherit;
        color: inherit;
        margin: 0;
        padding: 0;
        border: 0;
        background: none;
        cursor: pointer;
    }
    button:focus-visible {
        outline: 2px solid #c5b2ff;
        outline-offset: 1px;
    }
    .head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .head > span,
    .words {
        display: grid;
        min-width: 0;
        text-align: start;
    }
    .lock {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    h3 {
        font-family: inherit;
        text-transform: none;
        margin: 4px 0 0;
        font-weight: 700;
        font-size: 16px;
        line-height: 1.3;
        overflow-wrap: anywhere;
    }
    small,
    p {
        font-size: 13px;
        color: #b9b3ca;
    }
    .head button {
        flex: none;
        font-size: 13px;
        font-weight: 600;
        color: #d7c7ff;
    }
    .rail {
        display: flex;
        gap: 10px;
        overflow-x: auto;
        scrollbar-width: thin;
        scrollbar-color: #665a88 transparent;
        padding: 3px 2px;
    }
    .rail :global(article) {
        flex: 0 0 clamp(132px, 42%, 168px);
    }
    .start {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-height: 44px;
        padding: 12px 14px;
        border: 1px dashed #ffffff40;
        border-radius: 16px;
        background: #ffffff08;
    }
    .start strong {
        font-size: 15px;
        font-weight: 650;
        overflow-wrap: anywhere;
    }
    .plus {
        display: grid;
        place-items: center;
        width: 40px;
        height: 40px;
        border-radius: 12px;
        background: #8b3dff40;
        flex: none;
    }
</style>
