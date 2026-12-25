<script context="module" lang="ts">
    export type Shelf = "lately" | "starred" | "yours";
    /** The shelf that was open, for as long as the page is. */
    let lastShelf: Shelf = "lately";
</script>

<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { openOrbitPage } from "../../external-modules/admin-api/index";
    import { orbitInReachStore } from "../../Home/OrbitReach";
    import { newInvitationStore, refreshInvitations } from "../../Home/Invitations";
    import { placeWindowsStore } from "../../Home/LivePlaces";
    import type { PlaceRoom } from "../../Home/OrbitPlaces";
    import { myPlacesStore } from "../../Home/OrbitPlaces";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { knownOnlineStore } from "../../Home/People";
    import { openPeople } from "../../Home/OpenPeople";
    import { exploreStore } from "../../Stores/ExploreStore";
    import { displayName } from "../Exploration/exploreText";
    import FinderButton from "./FinderButton.svelte";
    import InvitationCard from "./InvitationCard.svelte";
    import MeRow from "./MeRow.svelte";
    import PersonRow from "./PersonRow.svelte";
    import PlaceWindows from "./PlaceWindows.svelte";
    import RoomCard from "./RoomCard.svelte";
    import RoomRow from "./RoomRow.svelte";
    import SheetAction from "./SheetAction.svelte";
    import UniverseRow from "./UniverseRow.svelte";
    import { IconPlanet, IconPlus, IconWorld } from "@wa-icons";

    /**
     * Where to go: the places with people in them now, an invitation that waits, your rooms, the ones everyone goes to,
     * your universes, who is online, and more places open to everyone. Making rooms and universes starts here too.
     */

    const PEOPLE_SHOWN = 3;
    const SHELVES: Shelf[] = ["lately", "starred", "yours"];

    // What is known shows at once, and is read again.
    onMount(() => {
        refresh();
        refreshInvitations().catch((error: unknown) => console.error(error));
    });
    function refresh() {
        myPlacesStore.refresh().catch((error: unknown) => console.error(error));
        exploreStore.refresh();
    }

    let shelf: Shelf = lastShelf;
    function showShelf(kind: Shelf) {
        shelf = kind;
        lastShelf = kind;
    }

    $: words = $LL.home.space;
    $: orbit = $orbitInReachStore;
    $: places = $myPlacesStore.places;
    $: live = $placeWindowsStore.filter((place) => place.count > 0);
    $: open = places?.open;
    let shelves: Record<Shelf, PlaceRoom[]>;
    $: shelves = { lately: places?.recent ?? [], starred: places?.starred ?? [], yours: places?.yours ?? [] };
    $: none = { lately: words.noLately(), starred: words.noStars(), yours: words.noYours() }[shelf];
    $: names = { lately: words.lately(), starred: words.starred(), yours: words.yoursShelf() };
    $: brandNew =
        places !== undefined &&
        places.recent.length + places.starred.length + places.yours.length + places.universes.length === 0;
    $: people = $knownOnlineStore;

    // Where Orbit cannot say what is yours, the rooms of this universe are what there is to show.
    $: around = places === undefined && $myPlacesStore.status === "failed" ? $exploreStore.universe?.worlds ?? [] : [];
</script>

<FinderButton placeholder={words.find()} testId="spaceSearch" />
<div class="uh-scroll" data-testid="spaceTab">
    {#if live.length > 0}
        <section class="first" data-testid="liveNow" aria-label={words.liveNow()}>
            <PlaceWindows liveOnly small={!$chatSheetLayoutStore} />
        </section>
    {/if}

    {#if $newInvitationStore}
        <InvitationCard invitation={$newInvitationStore} />
    {/if}

    {#if places}
        {#if brandNew && orbit}
            <div class="uh-none" data-testid="spaceFirstRoom">
                <h3 class="uh-h">{words.firstRoom()}</h3>
                <p>{words.firstRoomHint()}</p>
                <button type="button" class="uh-cta" on:click={() => openOrbitPage("/admin/rooms/new")}>
                    {words.newRoom()}
                </button>
            </div>
        {:else}
            <section aria-label={words.rooms()} data-testid="spaceRooms">
                <div class="uh-sh">
                    <h3>{words.rooms()}</h3>
                    {#if orbit}
                        <button
                            type="button"
                            data-testid="spaceNewRoom"
                            on:click={() => openOrbitPage("/admin/rooms/new")}>{words.newRoom()}</button
                        >
                    {/if}
                </div>
                <div class="uh-chips" role="group" aria-label={words.shelves()}>
                    {#each SHELVES as kind (kind)}
                        <button
                            type="button"
                            class="uh-chip"
                            aria-pressed={shelf === kind}
                            data-testid="spaceShelf"
                            on:click={() => showShelf(kind)}>{names[kind]}</button
                        >
                    {/each}
                </div>
                {#if shelves[shelf].length === 0 && !(shelf === "yours" && orbit)}
                    <p class="uh-mut quiet">{none}</p>
                {:else}
                    {#key shelf}
                        <div class="uh-shelf">
                            {#each shelves[shelf] as room (room.id)}<RoomCard {room} />{/each}
                            {#if shelf === "yours" && orbit}
                                <button type="button" class="uh-new" on:click={() => openOrbitPage("/admin/rooms/new")}>
                                    <IconPlus font-size="26" />{words.newRoom()}
                                </button>
                            {/if}
                        </div>
                    {/key}
                {/if}
            </section>
        {/if}

        {#if places.popular.length > 0}
            <section aria-label={words.popularRooms()} data-testid="popularRooms">
                <div class="uh-sh">
                    <h3>{words.popularRooms()}</h3>
                    <button
                        type="button"
                        data-testid="spacePopular"
                        on:click={() => homeSheetStore.set({ kind: "open", tab: "rooms" })}>{words.seeAll()}</button
                    >
                </div>
                <div class="uh-shelf">
                    {#each places.popular as room (room.id)}<RoomCard {room} />{/each}
                </div>
            </section>
        {/if}

        <section aria-label={words.yourUniverses()} data-testid="yourUniverses">
            <div class="uh-sh">
                <h3>{words.yourUniverses()}</h3>
                {#if orbit}
                    <button
                        type="button"
                        data-testid="spaceNewUniverse"
                        on:click={() => openOrbitPage("/admin/universes/new")}>{words.newUniverse()}</button
                    >
                {/if}
            </div>
            {#if places.universes.length === 0}
                <p class="uh-mut quiet">{words.noUniverses()}</p>
            {:else}
                <div class="uh-box">
                    {#each places.universes as universe (universe.id)}<UniverseRow {universe} />{/each}
                </div>
            {/if}
        </section>
    {:else if $myPlacesStore.status === "loading"}
        <div aria-hidden="true" data-testid="spaceLoading">
            <div class="uh-sh"><span class="uh-sk head" /></div>
            <div class="uh-shelf">
                {#each [0, 1, 2] as card (card)}<span class="uh-sk card" />{/each}
            </div>
            <div class="uh-sh"><span class="uh-sk head" /></div>
            {#each [0, 1, 2] as row (row)}
                <div class="uh-row">
                    <span class="uh-sk uh-pic sq" />
                    <span class="uh-grow"><span class="uh-sk line" /></span>
                </div>
            {/each}
        </div>
    {:else if around.length === 0}
        <div class="uh-none" role="status">
            <h3 class="uh-h">{words.failed()}</h3>
            <p>{words.failedHint()}</p>
            <button type="button" class="uh-sec" on:click={refresh}>{words.retry()}</button>
        </div>
    {/if}

    {#each around as world (world.slug)}
        <section aria-label={displayName(world.name)}>
            <div class="uh-sh"><h3>{displayName(world.name)}</h3></div>
            {#each world.rooms as room (room.roomUrl)}
                <RoomRow
                    sayUniverse={false}
                    place={{
                        url: room.roomUrl,
                        name: displayName(room.name),
                        count: room.peopleNow ?? 0,
                        people: [],
                    }}
                />
            {/each}
        </section>
    {/each}

    {#if people.length > 0}
        <section aria-label={words.peopleOnline()} data-testid="peopleOnline">
            <div class="uh-sh">
                <h3>{words.peopleOnline()}</h3>
                <span class="uh-count q">{people.length + 1}</span>
                <button type="button" data-testid="spaceSeePeople" on:click={openPeople}>{words.seeAll()}</button>
            </div>
            <MeRow />
            {#each people.slice(0, PEOPLE_SHOWN) as person (person.uuid)}<PersonRow {person} />{/each}
        </section>
    {/if}

    {#if open}
        <section aria-label={words.lookFurther()} data-testid="lookFurther">
            <div class="uh-sh"><h3>{words.lookFurther()}</h3></div>
            <div class="uh-box">
                <SheetAction
                    icon={IconPlanet}
                    color="#a78bfa"
                    title={words.universes()}
                    hint={words.popularHint()}
                    count={open.universes}
                    testId="lookUniverses"
                    on:click={() => homeSheetStore.set({ kind: "open", tab: "universes" })}
                />
                <SheetAction
                    icon={IconWorld}
                    color="#2dd4bf"
                    title={words.worlds()}
                    hint={words.worldsHint()}
                    count={open.worlds}
                    testId="lookWorlds"
                    on:click={() => homeSheetStore.set({ kind: "open", tab: "worlds" })}
                />
            </div>
        </section>
    {/if}
</div>

<style>
    .first :global(.live-head) {
        margin-top: 8px;
    }
    .quiet {
        padding: 6px 16px 10px;
        font-size: 14px;
    }
    .head {
        width: 110px;
        height: 18px;
    }
    .card {
        flex: none;
        width: 168px;
        height: 160px;
        border-radius: 20px;
    }
    .line {
        display: block;
        width: 55%;
        height: 14px;
    }
</style>
