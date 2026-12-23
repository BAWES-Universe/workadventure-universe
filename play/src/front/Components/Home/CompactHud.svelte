<script lang="ts">
    import { chatFloatInsetStore, chatSidebarWidthStore } from "../../Chat/ChatSidebarWidthStore";
    import { chatOrPanelOpenStore } from "../../Home/HomePanelStore";
    import { COMPACT_INSET_PX, homeRailWidthStore } from "../../Home/HomeNavSize";
    import { lookingInStore } from "../../Home/LookIn";
    import { windowSize } from "../../Stores/CoWebsiteStore";
    import PhoneHardware from "./PhoneHardware.svelte";
    import RoomDoor from "./RoomDoor.svelte";
    import RoomPill from "./RoomPill.svelte";

    /**
     * What a phone on its side, or a small window, has around the map: the place and Leave at the top of the end side, the
     * microphone and camera at the bottom of it, left of Express. What is open leaves less of it, and so they do too.
     */

    // Leave without its word, and the place, are this wide at least.
    const ROOM_FOR_BOTH_PX = 420;
    const ROOM_FOR_PILL_PX = 250;
    const ROOM_FOR_HARDWARE_PX = 240;
    const ROOM_FOR_DOOR_PX = 130;

    $: free =
        $windowSize.width -
        ($chatOrPanelOpenStore ? $chatFloatInsetStore + $chatSidebarWidthStore : $homeRailWidthStore) -
        2 * COMPACT_INSET_PX;
    // Someone who only looks in has nothing at the bottom: the place goes there when the top has no room for both.
    $: pillBelow = $lookingInStore && free < ROOM_FOR_BOTH_PX;
</script>

{#if free >= ROOM_FOR_DOOR_PX}
    <div class="hud hud-top" style="max-width: {free}px">
        {#if free >= ROOM_FOR_PILL_PX && !pillBelow}<RoomPill />{/if}
        <RoomDoor iconOnly={free < ROOM_FOR_BOTH_PX} />
    </div>
    {#if pillBelow && free >= ROOM_FOR_PILL_PX}
        <div class="hud hud-bottom" style="max-width: {free - 56}px"><RoomPill /></div>
    {:else if !$lookingInStore && free >= ROOM_FOR_HARDWARE_PX}
        <div class="hud hud-bottom"><PhoneHardware /></div>
    {/if}
{/if}

<style>
    .hud {
        position: absolute;
        z-index: 301;
        display: flex;
        gap: 8px;
        pointer-events: none;
    }
    .hud-top {
        top: calc(8px + env(safe-area-inset-top, 0px));
        right: calc(8px + env(safe-area-inset-right, 0px));
    }
    /* Left of Express and the map's own buttons (MainLayout.svelte). */
    .hud-bottom {
        right: calc(74px + env(safe-area-inset-right, 0px));
        bottom: 8px;
        justify-content: flex-end;
    }
</style>
