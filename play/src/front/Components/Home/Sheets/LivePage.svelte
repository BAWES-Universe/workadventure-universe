<script lang="ts">
    import LL from "../../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { fullestFirst, liveNowStore } from "../../../Home/LivePlaces";
    import { chatSheetLayoutStore } from "../../../Chat/ChatSheetStore";
    import { homePeopleStore } from "../../../Home/People";
    import { homePlaceStore } from "../../../Home/HomePlace";
    import { sameRoom } from "../../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import { openOrbitPage } from "../../../external-modules/admin-api/index";
    import { orbitInReachStore } from "../../../Home/OrbitReach";
    import HomeSheet from "../HomeSheet.svelte";
    import PersonRow from "../PersonRow.svelte";
    import PlaceWindow from "../PlaceWindow.svelte";
    import { IconEyeOff } from "@wa-icons";

    /** Everyone who is around: every place with people in it, and who they are, in all universes, one, or your friends only. */
    export let view: { only: string };

    $: words = $LL.home.space;
    $: places = fullestFirst($liveNowStore.places);
    $: universes = [
        ...new Map(places.flatMap(({ universe }) => (universe ? [[universe.id, universe.name] as const] : []))),
    ];
    $: filters = [["all", words.everywhere()] as const, ...universes, ["friends", words.friends()] as const];
    // The last one of a universe may leave while it is open.
    $: only = view.only === "friends" || universes.some(([id]) => id === view.only) ? view.only : "all";

    $: people = $homePeopleStore.online.filter(
        ({ place, friend }) =>
            place &&
            (only !== "friends" || friend) &&
            (only === "friends" || only === "all" || shown.some(({ url }) => sameRoom(url, place.url)))
    );
    $: shown = places.filter(
        (place) =>
            only === "all" ||
            (only === "friends" ? place.people.some(({ friend }) => friend) : place.universe?.id === only)
    );
    $: count = only === "friends" ? people.length : shown.reduce((sum, place) => sum + place.count, 0);
    $: who = only === "friends" ? words.friendCount(count) : words.peopleCount(count);

    function changeSharing() {
        homeSheetStore.set(undefined);
        openOrbitPage("/admin/sharing");
    }
    function show(kind: string) {
        view.only = kind;
    }
</script>

<HomeSheet label={words.liveNow()} page size="lg">
    <div slot="title" class="uh-grow">
        <h2 class="uh-h">{words.liveNow()}</h2>
        <p class="uh-t2" data-testid="livePageCount">{words.inRooms({ who, rooms: words.roomCount(shown.length) })}</p>
    </div>
    <div class="uh-chips" role="group" aria-label={words.which()}>
        {#each filters as [kind, name] (kind)}
            <button
                type="button"
                class="uh-chip"
                aria-pressed={only === kind}
                data-testid="livePageFilter"
                on:click={() => show(kind)}>{name}</button
            >
        {/each}
    </div>
    <div class="uh-scroll" data-testid="livePage">
        {#if shown.length > 0}
            <div class="uh-lvg">
                {#each shown as place (place.url)}
                    <PlaceWindow place={{ ...place, mine: sameRoom(place.url, $homePlaceStore?.url) }} most={5} />
                {/each}
            </div>
        {:else}
            <div class="uh-none"><p>{words.nobodyLive()}</p></div>
        {/if}
        {#if people.length > 0}
            <div class="uh-sh">
                <h3>{$LL.home.search.people()}</h3>
                <span class="uh-count q">{people.length}</span>
            </div>
            {#each people as person (person.uuid)}<PersonRow {person} sayUniverse={!$chatSheetLayoutStore} />{/each}
        {/if}
        <div class="uh-row k shown-note">
            <IconEyeOff font-size="18" aria-hidden="true" />
            <span class="uh-grow">{words.whoIsShown()}</span>
            {#if $orbitInReachStore}
                <button type="button" class="change" data-testid="livePageChange" on:click={changeSharing}>
                    {words.change()}
                </button>
            {/if}
        </div>
    </div>
</HomeSheet>

<style>
    .shown-note {
        gap: 10px;
        color: var(--uh-mut);
        font-size: 12.5px;
        line-height: 1.4;
    }
    :global(.uh) .change {
        flex: none;
        min-height: 44px;
        padding: 0 4px;
        color: #c4b5fd;
        font-size: 13.5px;
        font-weight: 600;
    }
</style>
