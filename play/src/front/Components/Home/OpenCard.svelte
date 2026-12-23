<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { hereNowByUniverseStore } from "../../Home/HereNow";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { openHomeTab } from "../../Home/HomeTabs";
    import { homeUniverseStore } from "../../Home/HomeUniverse";
    import type { OpenUniverse, OpenWorld } from "../../Home/OrbitPlaces";
    import { roomUrlOf } from "../../Home/OrbitPlaces";
    import PlaceStar from "./PlaceStar.svelte";
    import PlaceStats from "./PlaceStats.svelte";
    import RoomPicture from "./RoomPicture.svelte";

    /** A world or a universe that is open to everyone, as a picture of its most visited room. Pressed, its universe opens. */
    export let place: OpenWorld | OpenUniverse;

    $: words = $LL.home.space;
    $: world = "universe" in place ? place : undefined;
    $: universe = "universe" in place ? place.universe : { id: place.id, name: place.name };
    $: here = world ? 0 : $hereNowByUniverseStore.get(place.id) ?? 0;
    $: size =
        "universe" in place
            ? [place.universe.name, words.roomCount(place.rooms)]
            : [words.worldCount(place.worlds), words.memberCount(place.members)];

    function open() {
        homeSheetStore.set(undefined);
        homeUniverseStore.open(universe);
        openHomeTab("space");
    }
</script>

<div class="uh-rc" data-testid="openCard">
    <button type="button" data-testid="openCardOpen" on:click={open}>
        <span class="uh-rc-picture">
            <RoomPicture roomUrl={place.picture ? roomUrlOf(place.picture) : place.id} name={place.name} />
        </span>
        <span class="uh-rc-text">
            <span class="uh-t1">{place.name}</span>
            {#if place.description}<span class="uh-t2 about">{place.description}</span>{/if}
            <span class="uh-t2 wraps">{size.join(" · ")}</span>
            <PlaceStats {place} />
        </span>
    </button>
    {#if here > 0}
        <span class="uh-rc-live"><span class="uh-dot" />{$LL.home.place.here(here)}</span>
    {:else if place.featured}
        <span class="uh-rc-live featured">{words.featured()}</span>
    {/if}
    <PlaceStar {place} kind={world ? "world" : "universe"} />
</div>

<style>
    .about {
        display: -webkit-box;
        overflow: hidden;
        color: #cfc9e6;
        white-space: normal;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
    }
    .wraps {
        white-space: normal;
    }
    .featured {
        color: #e9c74c;
    }
</style>
