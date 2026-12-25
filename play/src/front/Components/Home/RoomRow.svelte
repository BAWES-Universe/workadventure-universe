<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { goToRoom } from "../../Home/HomeRooms";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import type { LivePlace } from "../../Home/LivePlaces";
    import { lookingInStore } from "../../Home/LookIn";
    import { whoIsIn } from "../../Home/placeWords";
    import { sameRoom } from "../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import { whoIsHereStore } from "../../Stores/WhoIsHereStore";
    import RoomPicture from "./RoomPicture.svelte";

    /** A room on a line: a corner of it, who is there, and Walk in. Pressed, it opens for a closer look. */
    export let place: LivePlace;
    /** Outside its universe's own page a room says which universe it is of. */
    export let sayUniverse = true;

    $: onScreen = sameRoom(place.url, $whoIsHereStore.roomUrl);
    $: here = onScreen && !$lookingInStore;
</script>

<div class="uh-row" data-testid="homeRoom">
    <button
        type="button"
        class="room-open"
        data-testid="homeRoomOpen"
        on:click={() => homeSheetStore.open({ kind: "peek", place })}
    >
        <span class="uh-pic sq"><RoomPicture roomUrl={place.url} name={place.name} view="spot" /></span>
        <span class="uh-grow">
            <span class="uh-t1">
                {place.name}
                {#if place.count > 0 && sayUniverse && place.universe}<span class="of">{place.universe.name}</span>{/if}
            </span>
            <span class="uh-t2">
                {#if place.count > 0}<span class="uh-dot" />{/if}
                {place.count > 0 || !sayUniverse || !place.universe ? whoIsIn($LL, place) : place.universe.name}
            </span>
        </span>
    </button>
    {#if here}
        <span class="uh-mut here">{$LL.home.place.youAreHere()}</span>
    {:else}
        <button
            type="button"
            class="uh-sec s"
            aria-label="{$LL.home.place.walkIn()}: {place.name}"
            data-testid="homeRoomWalkIn"
            on:click={() => {
                homeSheetStore.set(undefined);
                goToRoom(place.url, true, place.name);
            }}
        >
            {$LL.home.place.walkIn()}
        </button>
    {/if}
</div>

<style>
    :global(.uh) .room-open {
        display: flex;
        flex: 1 1 auto;
        align-items: center;
        gap: 12px;
        min-width: 0;
        border-radius: 14px;
    }
    .of {
        unicode-bidi: isolate;
        margin-inline-start: 3px;
        color: var(--uh-mut);
        font-size: 13px;
        font-weight: 400;
    }
    .here {
        flex: none;
        font-size: 13px;
    }
    .uh-dot {
        margin-inline-end: 4px;
        vertical-align: 1px;
    }
</style>
