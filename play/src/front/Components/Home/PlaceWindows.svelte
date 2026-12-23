<script lang="ts">
    import { onMount } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { placeWindowsStore } from "../../Home/LivePlaces";
    import { myPlacesStore } from "../../Home/OrbitPlaces";
    import { exploreStore } from "../../Stores/ExploreStore";
    import LiveHead from "./LiveHead.svelte";
    import PlaceWindow from "./PlaceWindow.svelte";

    /** Live now: how many people there are, and the places with them in it side by side. */

    /** With the place the player is in or was in last. Beside the map, where it is in view anyway, without it. */
    export let withMine = true;
    /** Only the ones with someone in them. */
    export let liveOnly = false;
    export let small = false;

    onMount(() => {
        myPlacesStore.refresh().catch((error: unknown) => console.error(error));
        exploreStore.refresh();
    });

    $: places = $placeWindowsStore.filter((place) => (withMine || !place.mine) && (!liveOnly || place.count > 0));
</script>

{#if places.length > 0}
    <LiveHead />
    <div class="uh-shelf place-windows" class:small role="group" aria-label={$LL.home.place.livePlaces()}>
        {#each places as place (place.url)}
            <PlaceWindow {place} />
        {/each}
    </div>
{/if}

<style>
    .place-windows {
        gap: 10px;
        scroll-snap-type: x proximity;
        scroll-padding: 16px;
    }
    .place-windows.small :global(.uh-win) {
        width: 250px;
        height: 126px;
        --place-across: 0.72;
        --place-down: 1.7;
        --place-aside: 24px;
    }
    /* One place alone takes the whole row. */
    .place-windows :global(.uh-win:only-child) {
        flex: 1 1 auto;
    }
</style>
