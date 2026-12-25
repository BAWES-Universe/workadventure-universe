<script lang="ts">
    import { AvailabilityStatus } from "@workadventure/messages";
    import { readable } from "svelte/store";
    import LL from "../../../i18n/i18n-svelte";
    import { moodOf } from "../../Home/Mood";
    import { defaultWoka } from "../../Chat/Connection/Matrix/MatrixChatConnection";
    import type { HomePerson } from "../../Home/People";
    import StillWoka from "./StillWoka.svelte";

    /** Someone's avatar, as they look right now, with a dot while they are online: green, or the colour of what they set. */
    export let person: Pick<HomePerson, "woka" | "picture" | "online" | "availability">;
    export let size: "sm" | "m" | "l" | "xl" = "m";
    export let dot = true;

    const SCALE = { sm: 0.82, m: 1, l: 1.28, xl: 2.2 };
    const nobody = readable<string | undefined>(undefined);
    const ONLINE = readable(AvailabilityStatus.ONLINE);
    $: picture = person.picture ?? nobody;
    $: availability = person.availability ?? ONLINE;
</script>

<span class="uh-pic {size === 'l' ? '' : size}" aria-hidden="true">
    {#if person.woka.length > 0}
        <StillWoka layers={person.woka} scale={SCALE[size]} />
    {:else}
        <img src={$picture ?? defaultWoka} alt="" style="--side: {32 * SCALE[size]}px" draggable="false" />
    {/if}
    {#if dot && person.online}<span class="uh-dot {moodOf($availability, $LL).dot}" />{/if}
</span>

<style>
    /* A picture may be taller than it is wide: the whole figure stays in its circle. */
    img {
        width: var(--side);
        height: var(--side);
        object-fit: contain;
    }
</style>
