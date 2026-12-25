<script context="module" lang="ts">
    import type { OpenSort } from "../../../Home/OrbitPlaces";

    /** The order that was picked last, for as long as the page is. */
    let lastSort: OpenSort = "popular";
    function remember(sort: OpenSort) {
        lastSort = sort;
    }
</script>

<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { openPlacesOf } from "../../../Home/OpenPlaces";
    import type { OpenKind } from "../../../Home/OrbitPlaces";
    import HomeSheet from "../HomeSheet.svelte";
    import OpenCard from "../OpenCard.svelte";
    import RoomCard from "../RoomCard.svelte";
    import { IconSearch } from "@wa-icons";

    /** The rooms, worlds and universes open to everyone: the most visited, the newest, or the ones with people in them. */
    export let view: { tab: OpenKind };

    const TABS: OpenKind[] = ["rooms", "worlds", "universes"];
    const SORTS: OpenSort[] = ["popular", "new", "live"];

    let tab = view.tab;
    let sort: OpenSort = lastSort;

    $: words = $LL.home.space;
    $: tabNames = { rooms: words.rooms(), worlds: words.worlds(), universes: words.universes() };
    $: sortNames = { popular: words.orderPopular(), new: words.orderNew(), live: words.orderLive() };
    // What was opened from here comes back to the same list.
    $: view.tab = tab;
    $: remember(sort);
    $: list = openPlacesOf(tab, sort);
    $: list.refresh().catch((error: unknown) => console.error(error));
    $: places = $list.places;

    /** The next page is read before the end of this one is reached. */
    function onScroll(event: UIEvent & { currentTarget: HTMLElement }) {
        const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
        if (scrollHeight - scrollTop - clientHeight < 600)
            list.readOn().catch((error: unknown) => console.error(error));
    }
</script>

<HomeSheet label={words.openToEveryone()} title={words.openToEveryone()} page>
    <button
        slot="head"
        type="button"
        class="uh-ib g"
        aria-label={words.find()}
        data-testid="openSearch"
        on:click={() => homeSheetStore.open({ kind: "search", query: "" })}
    >
        <IconSearch font-size="20" />
    </button>
    <div class="uh-seg" role="tablist" aria-label={words.which()}>
        {#each TABS as kind (kind)}
            <button
                type="button"
                role="tab"
                aria-selected={tab === kind}
                data-testid="openTab-{kind}"
                on:click={() => (tab = kind)}>{tabNames[kind]}</button
            >
        {/each}
    </div>
    <div class="uh-chips" role="group" aria-label={words.order()}>
        {#each SORTS as kind (kind)}
            <button
                type="button"
                class="uh-chip"
                aria-pressed={sort === kind}
                data-testid="openSort-{kind}"
                on:click={() => (sort = kind)}>{sortNames[kind]}</button
            >
        {/each}
    </div>
    {#key `${tab} ${sort}`}
        <div class="uh-scroll" data-testid="openPlaces" on:scroll={onScroll}>
            {#if places && places.places.length > 0}
                <div class="uh-grid">
                    {#if places.kind === "rooms"}
                        {#each places.places as room (room.id)}<RoomCard {room} />{/each}
                    {:else}
                        {#each places.places as place (place.id)}<OpenCard {place} />{/each}
                    {/if}
                </div>
            {:else if places}
                <div class="uh-none"><p>{words.noneOpen()}</p></div>
            {:else if $list.status === "failed"}
                <div class="uh-none" role="status">
                    <h3 class="uh-h">{words.failed()}</h3>
                    <p>{words.failedHint()}</p>
                    <button type="button" class="uh-sec" on:click={() => list.refresh()}>{words.retry()}</button>
                </div>
            {:else}
                <div class="uh-grid" aria-hidden="true">
                    {#each [0, 1, 2, 3, 4, 5] as card (card)}<span class="uh-sk card" />{/each}
                </div>
            {/if}
        </div>
    {/key}
</HomeSheet>

<style>
    .card {
        height: 214px;
        border-radius: 20px;
    }
</style>
