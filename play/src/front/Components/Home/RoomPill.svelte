<script lang="ts">
    import { onDestroy } from "svelte";
    import LL from "../../../i18n/i18n-svelte";
    import { roomPillWidthStore } from "../../Home/HomeNavSize";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { lookersStore, lookingInStore } from "../../Home/LookIn";
    import { whoIsHereStore } from "../../Stores/WhoIsHereStore";
    import { IconChevronDown, IconEye } from "@wa-icons";

    /** The place on screen and how many are in it. It opens the place's own sheet: who is here, invite, star, map tools. */

    $: roomName = $whoIsHereStore.roomName ?? $LL.home.place.thisRoom();
    // The people in it, the player too once they are in. Bricks are not counted, and lookers are apart.
    $: count = $whoIsHereStore.here?.people ?? 0;
    $: open = $homeSheetStore?.kind === "place";

    let width = 0;
    $: roomPillWidthStore.set(width);
    onDestroy(() => roomPillWidthStore.set(0));
</script>

<div class="uh room-pill-place" bind:offsetWidth={width}>
    <button
        type="button"
        class="room-pill uh-surf"
        aria-label={$LL.home.place.about({ room: roomName })}
        aria-expanded={open}
        title={roomName}
        data-testid="roomPill"
        on:click={() => homeSheetStore.set(open ? undefined : { kind: "place" })}
    >
        {#if $lookingInStore}
            <IconEye font-size="17" class="room-pill-eye" aria-hidden="true" />
        {:else}
            <span class="uh-dot" aria-hidden="true" />
        {/if}
        <span class="room-pill-name">{roomName}</span>
        {#if $lookingInStore}<span class="room-pill-looking">{$LL.home.place.lookingIn()}</span>{/if}
        <span class="room-pill-count" data-testid="roomPillLine">
            {count > 0 ? $LL.home.place.here(count) : $LL.home.place.nobodyHere()}
        </span>
        {#if !$lookingInStore && $lookersStore > 0}
            <span class="room-pill-count lookers" data-testid="roomPillLookers">
                <IconEye font-size="15" aria-hidden="true" />
                <span class="sr-only">{$LL.home.place.lookers($lookersStore)}</span>
                <span aria-hidden="true">{$lookersStore}</span>
            </span>
        {/if}
        <IconChevronDown font-size="18" class="room-pill-more" aria-hidden="true" />
    </button>
</div>

<style>
    .room-pill-place {
        min-width: 0;
        /* As wide as what the open cards leave (HomeNav.svelte). */
        max-width: var(--u-room-pill-max, none);
        pointer-events: auto;
    }
    :global(.uh) .room-pill {
        display: flex;
        align-items: center;
        gap: 8px;
        max-width: 100%;
        height: 48px;
        padding: 0 14px 0 16px;
        border-radius: 24px;
        white-space: nowrap;
    }
    @media (min-width: 1024px) {
        :global(.uh) .room-pill {
            height: 52px;
            border-radius: 26px;
        }
    }
    .room-pill-name {
        min-width: 0;
        max-width: 240px;
        overflow: hidden;
        text-overflow: ellipsis;
        font-size: 15.5px;
        font-weight: 600;
    }
    .room-pill-count {
        flex: none;
        font-size: 13.5px;
        font-weight: 500;
        color: var(--uh-mut);
    }
    .room-pill-looking {
        flex: none;
        color: #c4b5fd;
        font-size: 13.5px;
        font-weight: 600;
    }
    .lookers {
        display: inline-flex;
        align-items: center;
        gap: 4px;
    }
    /* On a phone the eye alone says it, so the name has room. */
    @media (max-width: 599px) {
        .room-pill-looking {
            display: none;
        }
    }
    /* A phone on its side says that you look in, and leaves the number to the place's own sheet. */
    :global(.u-home-compact) .room-pill-looking + .room-pill-count {
        display: none;
    }
    /* So does a computer whose open cards leave the pill little room. */
    :global(.u-room-pill-short) .room-pill-looking {
        display: none;
    }
    .room-pill :global(.room-pill-eye),
    .room-pill :global(.room-pill-more) {
        flex: none;
    }
    @media (hover: hover) {
        :global(.uh) .room-pill:hover {
            background: linear-gradient(160deg, rgb(48 44 70 / 0.97), rgb(31 28 47 / 0.98));
        }
    }
</style>
