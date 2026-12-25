<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { liveNowStore, quietPlace } from "../../Home/LivePlaces";
    import { whoIsIn } from "../../Home/placeWords";
    import type { PlaceRoom } from "../../Home/OrbitPlaces";
    import { sameRoom } from "../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import PlaceStar from "./PlaceStar.svelte";
    import PlaceStats from "./PlaceStats.svelte";
    import RoomPicture from "./RoomPicture.svelte";

    /** A room as a picture of itself, with its stars, how many are in it and how busy it is. Pressed, it opens for a closer look. */
    export let room: PlaceRoom;
    /** On its universe's own page the line says who is there instead of which universe. */
    export let inUniverse = false;

    $: quiet = quietPlace(room);
    $: place = $liveNowStore.places.find((live) => sameRoom(live.url, quiet.url)) ?? quiet;
</script>

<div class="uh-rc" data-testid="roomCard">
    <button type="button" data-testid="roomCardOpen" on:click={() => homeSheetStore.open({ kind: "peek", place })}>
        <span class="uh-rc-picture"><RoomPicture roomUrl={quiet.url} name={room.name} /></span>
        <span class="uh-rc-text">
            <span class="uh-t1">{room.name}</span>
            <span class="uh-t2">{inUniverse ? whoIsIn($LL, place) : room.universe.name}</span>
            <PlaceStats place={inUniverse ? { ...room, yourLastVisit: null } : room} />
        </span>
    </button>
    {#if place.count > 0}
        <span class="uh-rc-live" data-testid="roomCardHere"
            ><span class="uh-dot" />{$LL.home.place.here(place.count)}</span
        >
    {/if}
    <PlaceStar place={room} />
</div>
