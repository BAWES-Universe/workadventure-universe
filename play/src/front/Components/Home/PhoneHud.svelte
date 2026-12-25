<script lang="ts">
    import { onDestroy } from "svelte";
    import { fade } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { openHereSheetHeightStore, roomStripHeightStore, tallestSheetHeightStore } from "../../Chat/ChatSheetStore";
    import { homeBarSpaceStore } from "../../Home/HomeNavSize";
    import { phonePageStore, STRIP_BAR_PX, videosOnPhoneStore } from "../../Home/HomePhone";
    import { leaveHere, walkInHere } from "../../Home/HomeRooms";
    import { openHomeTab } from "../../Home/HomeTabs";
    import { lookingInStore } from "../../Home/LookIn";
    import { talkingWithStore } from "../../Home/TalkingWith";
    import { windowSize } from "../../Stores/CoWebsiteStore";
    import { silentStore } from "../../Stores/MediaStore";
    import { inExternalServiceStore, proximityMeetingStore } from "../../Stores/MyMediaStore";
    import { streamableCollectionStore } from "../../Stores/StreamableCollectionStore";
    import { whoIsHereStore } from "../../Stores/WhoIsHereStore";
    import MicAndCamera from "../ActionBar/MicAndCamera.svelte";
    import PhoneHardware from "./PhoneHardware.svelte";
    import RoomDoor from "./RoomDoor.svelte";
    import RoomPill from "./RoomPill.svelte";

    /**
     * What an upright phone has around the map: the place and Leave at the top, the microphone and camera above the tabs.
     * Under a tab's page only a strip of the map is left, and one bar holds all of it. Looking in, the places with people
     * in them are above the chats instead (PlacesAboveChats.svelte). HomePhone.ts has the heights.
     */

    $: videosOnPhoneStore.set(
        $streamableCollectionStore.size > 0 && $proximityMeetingStore === true && !$inExternalServiceStore
    );

    $: covered = $tallestSheetHeightStore > 0;
    // Someone who only looks in has nothing of their own above a page, unless a broadcast shows there.
    $: strip =
        covered &&
        $openHereSheetHeightStore === 0 &&
        (!$lookingInStore || $videosOnPhoneStore) &&
        $windowSize.height - $tallestSheetHeightStore >= STRIP_BAR_PX;
    $: roomStripHeightStore.set(strip ? STRIP_BAR_PX : 0);
    // The page is where it rests: what shows above it is only a strip, and pressing it goes to the map.
    $: atRest = strip && $windowSize.height - $tallestSheetHeightStore <= $phonePageStore.top + 1;

    onDestroy(() => {
        videosOnPhoneStore.set(false);
        roomStripHeightStore.set(0);
    });

    $: roomName = $whoIsHereStore.roomName ?? $LL.home.place.thisRoom();
    $: names = $talkingWithStore;
    $: line = $lookingInStore
        ? $LL.home.place.lookingIn()
        : $silentStore
        ? $LL.camera.my.silentZone()
        : names.length > 0
        ? $LL.home.place.talkingWith({ names: names.join(", ") })
        : $LL.home.place.youAreHere();

    function toTheMap() {
        if (!$lookingInStore) openHomeTab("map");
    }
</script>

{#if strip}
    {#if atRest && !$lookingInStore}
        <!-- The strip itself: the bar's name is its button for whoever does not use a finger. -->
        <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
        <div
            class="strip-map"
            style="height: {$windowSize.height - $tallestSheetHeightStore}px"
            data-testid="stripMap"
            on:click={toTheMap}
        />
    {/if}
    <div
        class="strip-bar uh uh-surf"
        style="bottom: {$tallestSheetHeightStore + 10 - $homeBarSpaceStore}px"
        data-testid="roomStrip"
        transition:fade={{ duration: 120 }}
    >
        <button
            type="button"
            class="strip-name"
            aria-label="{$LL.home.place.backToMap()}: {roomName}, {line}"
            on:click={toTheMap}
        >
            <span class="uh-dot" aria-hidden="true" />
            <span class="uh-grow">
                <span class="uh-t1">{roomName}</span>
                <span class="uh-t2" data-testid="roomStripLine">{line}</span>
            </span>
        </button>
        {#if $lookingInStore}
            <button type="button" class="uh-cta s" data-testid="walkInHere" on:click={walkInHere}>
                {$LL.home.place.walkIn()}
            </button>
        {:else}
            <div class="uh-hw"><MicAndCamera withDevices={false} withScreen={false} /></div>
            <button type="button" class="strip-leave uh-red" data-testid="leaveHere" on:click={leaveHere}>
                {$LL.home.place.leave()}
            </button>
        {/if}
    </div>
{:else if !covered}
    <div class="hud-top">
        <RoomPill />
        <RoomDoor />
    </div>
    {#if !$lookingInStore}
        <div class="hud-bottom">
            <PhoneHardware />
        </div>
    {/if}
{/if}

<style>
    .strip-map {
        position: absolute;
        inset-inline: 0;
        top: 0;
        z-index: 1;
        cursor: pointer;
        pointer-events: auto;
        -webkit-tap-highlight-color: transparent;
    }
    .strip-bar {
        position: absolute;
        inset-inline: 10px;
        z-index: 301;
        display: flex;
        align-items: center;
        gap: 4px;
        height: 48px;
        padding-inline: 14px 4px;
        border-radius: 24px;
        pointer-events: auto;
    }
    :global(.uh) .strip-name {
        display: flex;
        flex: 1 1 auto;
        align-items: center;
        gap: 9px;
        min-width: 0;
        height: 100%;
    }
    .strip-name .uh-t1 {
        font-size: 14px;
        line-height: 18px;
    }
    .strip-name .uh-t2 {
        font-size: 12px;
        line-height: 16px;
    }
    :global(.uh) .strip-leave {
        flex: none;
        height: 44px;
        padding: 0 12px;
        border-radius: 22px;
        font-size: 14px;
        font-weight: 600;
    }
    .hud-top {
        position: absolute;
        inset-inline: 10px;
        top: calc(12px + env(safe-area-inset-top, 0px));
        z-index: 301;
        display: flex;
        justify-content: space-between;
        gap: 10px;
        pointer-events: none;
    }
    .hud-bottom {
        position: absolute;
        inset-inline: 0;
        bottom: 2px;
        z-index: 301;
        display: flex;
        justify-content: center;
        pointer-events: none;
    }
    /* With what a conversation adds it would reach under the round button in the corner: it keeps to what is left. */
    .hud-bottom :global(.hud-hardware.long) {
        margin-right: 74px;
    }
</style>
