<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { countLocaleStore } from "../../Home/Digits";
    import { sayHour, sayWhen } from "../../Home/placeWords";

    /** At the foot of a place's card: how often it was visited, when it is busiest, and when you were last there. */
    export let place: { visits: number; peakHourUtc: number | null; yourLastVisit?: string | null };

    $: words = $LL.home.space;
</script>

<span class="uh-mx" data-testid="placeStats">
    <span><small>{words.visits()}</small><b>{place.visits.toLocaleString($countLocaleStore)}</b></span>
    <span><small>{words.busiestHour()}</small><b>{sayHour(place.peakHourUtc, $countLocaleStore)}</b></span>
</span>
{#if place.yourLastVisit}
    <span class="uh-lst">
        <small>{words.yourLastVisit()}</small> <b>{sayWhen($LL, place.yourLastVisit, $countLocaleStore)}</b>
    </span>
{/if}
