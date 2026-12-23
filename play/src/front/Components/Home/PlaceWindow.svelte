<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { comingRoomStore } from "../../Home/ChatBeforeRoom";
    import { goToRoom, tryRoomAgain, walkInHere } from "../../Home/HomeRooms";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { openHomeTab } from "../../Home/HomeTabs";
    import type { PlaceWindow } from "../../Home/LivePlaces";
    import { lookingInStore } from "../../Home/LookIn";
    import { sameRoom } from "../../Chat/Components/Room/DirectChat/PartnerNowIn";
    import { whoIsHereStore } from "../../Stores/WhoIsHereStore";
    import { placeLine, whoIsIn } from "../../Home/placeWords";
    import PlaceView from "./PlaceView.svelte";
    import { IconEye } from "@wa-icons";

    /** One place, live: its map with the people in it, and how many there are. Pressed, it opens for a closer look. */
    export let place: PlaceWindow;
    /** How many people are drawn in it. */
    export let most = 3;

    $: here = place.mine && !$lookingInStore;
    $: seen = place.mine && $lookingInStore && sameRoom(place.url, $whoIsHereStore.roomUrl);

    // Your last place, when it did not open.
    $: failure = place.mine ? $comingRoomStore?.failure : undefined;
    $: tag = here
        ? $LL.home.place.youAreHereNow()
        : seen
        ? $LL.home.place.lookingIn()
        : place.mine && $comingRoomStore?.lastPlace && $LL.home.place.lastPlace();
    $: mayOpen = failure === "failed" || failure === "full";

    function look() {
        if (failure) return openHomeTab("map");
        homeSheetStore.open(here ? { kind: "place" } : { kind: "peek", place });
    }
    function walkIn() {
        homeSheetStore.set(undefined);
        if (place.mine) walkInHere();
        else goToRoom(place.url, true, place.name);
    }
</script>

<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
<div class="uh-win" class:bad={failure} data-testid="placeWindow" on:click={look}>
    <PlaceView {place} {most} />
    <span class="uh-win-shade" />
    {#if place.count > 0 && !failure}
        <span class="uh-win-tag count" data-testid="placeWindowCount">
            <span class="uh-dot" />{$LL.home.place.here(place.count)}
        </span>
    {/if}
    {#if tag && !failure}
        <span class="uh-win-tag" class:aft={place.count > 0}>
            {#if seen}<IconEye font-size="14" class="uh-vio" aria-hidden="true" />{/if}
            {tag}
        </span>
    {/if}
    <div class="uh-win-foot">
        <button type="button" class="uh-grow window-name" data-testid="placeWindowName">
            <span class="uh-t1">{place.name || $LL.home.place.thisRoom()}</span>
            <span class="uh-t2">
                {failure ? $LL.home.place.didNotOpen() : placeLine($LL, place) || whoIsIn($LL, place)}
            </span>
        </button>
        {#if mayOpen}
            <button
                type="button"
                class="uh-sec uh-over-map s"
                aria-label="{$LL.home.place.tryAgain()}: {place.name}"
                data-testid="placeWindowTryAgain"
                on:click|stopPropagation={tryRoomAgain}
            >
                {$LL.home.place.tryAgain()}
            </button>
        {:else if !here && !failure}
            <button
                type="button"
                class="{place.mine ? 'uh-cta' : 'uh-sec uh-over-map'} s"
                aria-label="{$LL.home.place.walkIn()}: {place.name}"
                data-testid="placeWindowWalkIn"
                on:click|stopPropagation={walkIn}
            >
                {$LL.home.place.walkIn()}
            </button>
        {/if}
    </div>
</div>

<style>
    .bad :global(.place-view) {
        filter: grayscale(1) brightness(0.5);
    }
    .bad :global(.place-person) {
        display: none;
    }
    .window-name .uh-t1 {
        font-size: 15px;
    }
    .window-name .uh-t2 {
        font-size: 12.5px;
        color: rgba(255, 255, 255, 0.85);
    }
</style>
