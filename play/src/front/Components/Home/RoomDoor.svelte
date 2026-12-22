<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { leaveHere, walkInHere } from "../../Home/HomeRooms";
    import { lookingInStore } from "../../Home/LookIn";
    import { IconDoorExit } from "@wa-icons";

    /** Walk in, while the player only looks in the room; Leave, once they are in it. Always the last thing in the bar. */
    export let iconOnly = false;
</script>

{#if $lookingInStore}
    <button
        type="button"
        class="room-door walk-in rounded-xl h-16 @sm/actions:h-14 @xl/actions:h-16"
        data-testid="walkInHere"
        on:click={walkInHere}
    >
        {$LL.home.place.walkIn()}
    </button>
{:else}
    <button
        type="button"
        class="room-door leave u-surface-flat rounded-xl h-16 @sm/actions:h-14 @xl/actions:h-16"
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

<style>
    .room-door {
        display: flex;
        flex: none;
        align-items: center;
        justify-content: center;
        gap: 8px;
        margin: 0;
        padding: 0 20px;
        color: #fff;
        font-size: 15px;
        font-weight: 700;
        white-space: nowrap;
        cursor: pointer;
        pointer-events: auto;
        -webkit-tap-highlight-color: transparent;
    }
    .walk-in {
        padding: 0 26px;
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    .leave {
        color: #ff8a7a;
    }
    .leave.icon-only {
        width: 4rem;
        padding: 0;
    }
    .room-door:focus-visible {
        outline: none;
        box-shadow: inset 0 0 0 2px #fff;
    }
    @media (hover: hover) {
        .walk-in:hover {
            filter: brightness(1.12);
        }
        .leave:hover {
            color: #ffb0a5;
        }
    }
    .walk-in:active {
        filter: brightness(1.2);
    }
</style>
