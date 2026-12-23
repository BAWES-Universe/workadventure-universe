<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { countLocaleStore } from "../../Home/Digits";
    import type { StarredKind } from "../../Home/OrbitPlaces";
    import { starsOfStore, toggleStar } from "../../Home/RoomFacts";
    import { IconStar, IconStarFilled } from "@wa-icons";

    /** A place's star: yours to give or take back, with how many people gave theirs. */
    export let place: { id: string; name: string; stars: number; starred: boolean };
    export let kind: StarredKind = "room";
    /** On the corner of its card, or in the head of its page. */
    export let onCard = true;
    export let size = onCard ? 17 : 20;
    export let testId = "roomCardStar";

    $: ({ starred, stars } = $starsOfStore(place));

    let saving = false;
    async function press() {
        if (saving) return;
        saving = true;
        await toggleStar(place, kind);
        // eslint-disable-next-line require-atomic-updates -- A second press returns until this one is saved.
        saving = false;
    }
</script>

<button
    type="button"
    class={onCard ? "uh-star" : "uh-ib g uh-star-big"}
    class:counted={stars > 0}
    aria-pressed={starred}
    aria-label={starred ? $LL.home.space.takeStarOff({ room: place.name }) : $LL.home.space.star({ room: place.name })}
    data-testid={testId}
    on:click={press}
>
    {#if starred}<IconStarFilled font-size={size} />{:else}<IconStar font-size={size} />{/if}
    {#if stars > 0}<b>{stars.toLocaleString($countLocaleStore)}</b>{/if}
</button>
