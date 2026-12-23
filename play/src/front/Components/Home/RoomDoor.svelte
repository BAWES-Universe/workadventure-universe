<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { leaveHere, walkInHere } from "../../Home/HomeRooms";
    import { lookingInStore } from "../../Home/LookIn";
    import { IconDoorExit } from "@wa-icons";

    /** Walk in, while the player only looks in the room; Leave, once they are in it. Always the last thing in the bar. */
    export let iconOnly = false;
</script>

<div class="uh room-door-place">
    {#if $lookingInStore}
        <button type="button" class="room-door uh-cta" data-testid="walkInHere" on:click={walkInHere}>
            {$LL.home.place.walkIn()}
        </button>
    {:else}
        <button
            type="button"
            class="room-door leave uh-surf uh-red"
            class:icon-only={iconOnly}
            aria-label={$LL.home.place.leave()}
            title={$LL.home.place.leaveHint()}
            data-testid="leaveHere"
            on:click={leaveHere}
        >
            <IconDoorExit font-size="22" class="rtl:-scale-x-100" aria-hidden="true" />
            {#if !iconOnly}<span>{$LL.home.place.leave()}</span>{/if}
        </button>
    {/if}
</div>

<style>
    .room-door-place {
        flex: none;
        pointer-events: auto;
    }
    :global(.uh) .room-door.room-door {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        height: 48px;
        min-height: 48px;
        padding: 0 18px;
        border-radius: 24px;
        font-size: 15.5px;
        font-weight: 600;
        white-space: nowrap;
    }
    :global(.uh) .room-door.uh-cta {
        padding: 0 22px;
    }
    @media (min-width: 1024px) {
        :global(.uh) .room-door.room-door {
            height: 52px;
            border-radius: 26px;
        }
    }
    :global(.uh) .room-door.icon-only {
        width: 48px;
        padding: 0;
    }
    @media (hover: hover) {
        :global(.uh) .room-door.leave:hover {
            background: linear-gradient(160deg, rgb(48 44 70 / 0.97), rgb(31 28 47 / 0.98));
        }
    }
</style>
