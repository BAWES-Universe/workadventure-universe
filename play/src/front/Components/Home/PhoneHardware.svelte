<script lang="ts">
    import { bottomActionBarVisibilityStore } from "../../Stores/BottomActionBarStore";
    import { followStateStore } from "../../Stores/FollowStore";
    import { inLivekitStore, silentStore } from "../../Stores/MediaStore";
    import { screenSharingAvailableStore } from "../../Stores/ScreenSharingStore";
    import MicAndCamera from "../ActionBar/MicAndCamera.svelte";
    import FollowMenuItem from "../ActionBar/MenuIcons/FollowMenuItem.svelte";
    import LockDiscussionMenuItem from "../ActionBar/MenuIcons/LockDiscussionMenuItem.svelte";
    import ScreenSharingMenuItem from "../ActionBar/MenuIcons/ScreenSharingMenuItem.svelte";
    import SilentBlock from "../ActionBar/SilentBlock.svelte";

    /** The microphone and camera over the map, with what a conversation adds: follow, lock and the screen. */

    $: talking = ($bottomActionBarVisibilityStore && !$inLivekitStore) || $followStateStore !== "off";
</script>

<div class="uh-hw uh-surf hud-hardware" class:long={talking} data-testid="phoneHardware">
    {#if talking}
        <FollowMenuItem />
        {#if $bottomActionBarVisibilityStore && !$inLivekitStore}<LockDiscussionMenuItem />{/if}
    {/if}
    <MicAndCamera withScreen={false} />
    {#if talking && $screenSharingAvailableStore}
        <ScreenSharingMenuItem />
    {/if}
</div>
{#if $silentStore}
    <SilentBlock placement="above" />
{/if}

<style>
    .hud-hardware {
        padding: 4px;
        border-radius: 28px;
        pointer-events: auto;
    }
</style>
