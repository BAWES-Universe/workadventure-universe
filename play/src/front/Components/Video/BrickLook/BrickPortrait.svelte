<script lang="ts">
    import type { BotFeeling } from "../../../Chat/Bots/BotMood";
    import type { BrickLook } from "../../../Chat/Bricks/Brick";
    import Woka from "../../Woka/Woka.svelte";
    import BrickTile from "./BrickTile.svelte";

    /**
     * A native Brick's picture in its video tile (Living Bricks): the picture it has today, and over it the Brick's own
     * face, which takes its place once it is drawn. Only for a bot wearing one of the twelve Brick looks.
     */
    export let src: string;
    export let look: BrickLook;
    export let feeling: BotFeeling | undefined = undefined;
    export let talking = false;
    export let small = false;
    export let grayscale = false;
    export let customWidth = "100%";
    /** True while the Brick's own face is what the tile shows. */
    export let ready = false;
</script>

<div class="brick-portrait">
    <!-- Hidden, not removed, so the tile keeps its size and the picture is back at once if the face goes -->
    <div class:hidden-picture={ready}>
        <Woka {src} {customWidth} {grayscale} />
    </div>
    <BrickTile {look} {feeling} {talking} {small} {grayscale} bind:ready />
</div>

<style>
    .brick-portrait {
        position: relative;
        width: 100%;
        line-height: 0;
    }

    .hidden-picture {
        visibility: hidden;
    }
</style>
