<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { hereNowByUniverseStore } from "../../Home/HereNow";
    import { homeUniverseStore } from "../../Home/HomeUniverse";
    import type { PlaceUniverse } from "../../Home/OrbitPlaces";
    import { roleIn } from "../../Home/OrbitPlaces";
    import Badge from "./Badge.svelte";
    import RoleName from "./RoleName.svelte";
    import { IconChevronRight } from "@wa-icons";

    /** A universe on a line: what you are in it, and how many are there now. Pressed, its page opens. */
    export let universe: PlaceUniverse;

    $: role = roleIn(universe);
    $: here = $hereNowByUniverseStore.get(universe.id) ?? 0;
</script>

<button type="button" class="uh-row k" data-testid="homeUniverse" on:click={() => homeUniverseStore.open(universe)}>
    <Badge id={universe.id} name={universe.name} />
    <span class="uh-grow">
        <span class="uh-t1">{universe.name}</span>
        <span class="uh-t2">
            {#if role}<RoleName {role} /><span aria-hidden="true">&nbsp;·&#32;</span>{/if}
            {here > 0
                ? $LL.home.space.hereNow(here)
                : universe.members > 0
                ? $LL.home.space.memberCount(universe.members)
                : $LL.home.space.roomCount(universe.rooms)}
        </span>
    </span>
    <IconChevronRight font-size="18" class="rtl:-scale-x-100" aria-hidden="true" />
</button>
