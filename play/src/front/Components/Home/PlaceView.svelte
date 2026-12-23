<script lang="ts">
    import type { LivePlace } from "../../Home/LivePlaces";
    import RoomPicture from "./RoomPicture.svelte";
    import StillWoka from "./StillWoka.svelte";

    /**
     * A place with who is in it: its own map, and the avatars of the people you may know about, with their names. Where
     * exactly they stand is not known from outside the room, so they stand together in the middle of the picture.
     */
    export let place: LivePlace;
    /** How many people there is room for. */
    export let most = 3;

    // How far from the middle each one stands, in px: across, and down.
    const SPOTS = [
        { x: -34, y: 4 },
        { x: 34, y: -6 },
        { x: 92, y: 12 },
        { x: -92, y: -4 },
        { x: 0, y: 26 },
        { x: 128, y: -12 },
    ];
    $: shown = place.people.filter((person) => person.woka.length > 0).slice(0, Math.min(most, SPOTS.length));
</script>

<span class="place-view" aria-hidden="true">
    <RoomPicture roomUrl={place.url} name={place.name} />
    {#each shown as person, i (person.uuid)}
        {@const spot = shown.length === 1 ? { x: 0, y: 0 } : SPOTS[i]}
        <span class="place-person" style="--x: {spot.x}px; --y: {spot.y}px">
            <span class="place-person-name"><span class="uh-dot" />{person.name}</span>
            <StillWoka layers={person.woka} />
        </span>
    {/each}
</span>

<style>
    .place-view {
        position: absolute;
        inset: 0;
        display: block;
    }
    .place-person {
        position: absolute;
        /* In a small window they stand closer together, beside its corner tag (PlaceWindows.svelte). */
        top: calc(42% + var(--y) * var(--place-down, 1));
        left: calc(50% + var(--x) * var(--place-across, 1) + var(--place-aside, 0px));
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 1px;
        transform: translate(-50%, -70%);
        filter: drop-shadow(0 2px 0 rgba(0, 0, 0, 0.25));
    }
    .place-person-name {
        display: flex;
        align-items: center;
        gap: 4px;
        max-width: 92px;
        height: 16px;
        padding: 0 7px;
        overflow: hidden;
        text-overflow: ellipsis;
        border-radius: 9px;
        background: rgba(20, 18, 30, 0.88);
        color: #fff;
        font-size: 10px;
        font-weight: 600;
        line-height: 16px;
        white-space: nowrap;
    }
    .place-person-name .uh-dot {
        width: 6px;
        height: 6px;
        box-shadow: none;
    }
</style>
