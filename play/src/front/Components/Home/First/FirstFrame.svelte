<script lang="ts">
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import { chatSheetLayoutStore } from "../../../Chat/ChatSheetStore";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import bgMap from "../../images/map-exemple-blur-960.webp";
    import HomeSheets from "../HomeSheets.svelte";
    import RoomPicture from "../RoomPicture.svelte";

    /** What a new person sees before their first room: one page or dialog over it, and what they open from it instead. */

    const room = gameManager.currentStartedRoom;
    const backdrop = room.backgroundSceneImage ?? bgMap;
</script>

<div class="backdrop" style="background-image: url('{backdrop}')">
    {#if !$chatSheetLayoutStore}<RoomPicture roomUrl={room.href} name="" />{/if}
</div>
<div class="first" class:under={$homeSheetStore !== undefined && !$chatSheetLayoutStore}>
    <slot />
</div>
<HomeSheets />

<style>
    .backdrop {
        position: fixed;
        inset: 0;
        background-color: #14121e;
        background-position: center;
        background-size: cover;
    }
    /* Nothing in its place while it is drawn, or when it cannot be: the picture behind it shows. */
    .backdrop :global(.room-picture) {
        background: none;
    }
    .first {
        position: fixed;
        inset: 0;
        z-index: 1;
        background: rgba(10, 8, 18, 0.62);
        pointer-events: auto;
    }
    /* One window at a time in the middle of the screen. */
    .under {
        visibility: hidden;
    }
</style>
