<script lang="ts">
    import type { BotFeeling } from "../../../Chat/Bots/BotMood";
    import type { BrickLook } from "../../../Chat/Bricks/Brick";
    import Woka from "../../Woka/Woka.svelte";
    import BrickTile from "./BrickTile.svelte";
    import { isSmallBrickTile } from "./brickLook";

    /**
     * A native Brick's picture in its video tile (Living Bricks): the picture it has today, and over it the Brick's own
     * face, which takes its place once it is drawn. Only for a bot wearing one of the twelve Brick looks.
     */
    export let src: string;
    export let look: BrickLook;
    export let feeling: BotFeeling | undefined = undefined;
    export let talking = false;
    /** The layout already knows this tile is small. A picture under 48 px wide is small whatever the layout says. */
    export let small = false;
    export let grayscale = false;
    export let customWidth = "100%";
    /** True while the Brick's own face is what the tile shows. */
    export let ready = false;

    let width = 0;
    $: tileIsSmall = isSmallBrickTile(width, small);
</script>

<!-- No line-height or display here: the picture sits in the page exactly as it did without the face -->
<div class="brick-portrait" bind:clientWidth={width}>
    <!-- Hidden, not removed, so the tile keeps its size and the picture is back at once if the face goes -->
    <div class:hidden-picture={ready}>
        <Woka {src} {customWidth} {grayscale} />
    </div>
    <BrickTile {look} {feeling} {talking} small={tileIsSmall} {grayscale} bind:ready />
</div>

<style>
    .brick-portrait {
        position: relative;
        width: 100%;
    }

    .hidden-picture {
        visibility: hidden;
    }
</style>
