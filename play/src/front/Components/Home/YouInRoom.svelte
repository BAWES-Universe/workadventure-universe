<script lang="ts">
    import type { HomePlace } from "../../Home/HomePlace";
    import MyWoka from "../Join/MyWoka.svelte";
    import SheetSprite from "../Join/SheetSprite.svelte";
    import RoomPicture from "./RoomPicture.svelte";

    /** You, and who comes along, standing where people come into a room. The slot is you, when it is not who you were. */
    export let room: HomePlace | undefined;
    export let size: number;
    /** How high above the bottom of the frame the feet are. */
    export let feet: number;
    /** The picture of who comes along. */
    export let companion: string | undefined;
    /** Its bottom goes over into the page under it. */
    export let fade = false;
</script>

<div class="scene" class:fade>
    {#if room}
        <RoomPicture roomUrl={room.url} name={room.name} view="door" avatar={size} {feet} />
    {/if}
    <span class="us" style="bottom: {feet}px" aria-hidden="true">
        <span class="one"><slot><MyWoka {size} walking={false} /></slot></span>
        {#if companion}
            <span class="one"><SheetSprite url={companion} size={size * 0.75} /></span>
        {/if}
    </span>
</div>

<style>
    .scene {
        position: relative;
        height: 100%;
        overflow: hidden;
    }
    .scene.fade::after {
        content: "";
        position: absolute;
        inset: auto 0 0;
        height: 90px;
        background: linear-gradient(transparent, var(--uh-ink));
        pointer-events: none;
    }
    .us {
        position: absolute;
        left: 50%;
        z-index: 1;
        display: flex;
        align-items: flex-end;
        transform: translateX(-50%);
    }
    /* What stands on a floor darkens it a little. */
    .one {
        position: relative;
        display: block;
    }
    .one::before {
        content: "";
        position: absolute;
        inset: auto 18% -5%;
        height: 14%;
        border-radius: 50%;
        background: radial-gradient(closest-side, rgba(0, 0, 0, 0.45), transparent);
    }
    .one > :global(*) {
        position: relative;
    }
</style>
