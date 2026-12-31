<script lang="ts">
    import { imageSource } from "./api";

    export let layers: string[] | undefined = undefined;
</script>

{#if layers?.length}
    <span class="face" aria-hidden="true">
        {#each layers as layer, position (position)}
            {@const src = imageSource(layer)}
            {#if src}<img {src} alt="" loading="lazy" draggable="false" referrerpolicy="no-referrer" />{/if}
        {/each}
    </span>
{/if}

<style>
    .face {
        display: inline-block;
        position: relative;
        flex: none;
        width: 1.55em;
        height: 1.55em;
        border-radius: 50%;
        overflow: hidden;
        background: #26233a;
        vertical-align: middle;
    }
    img {
        position: absolute;
        width: 300%;
        height: 400%;
        max-width: none;
        top: 0;
        left: -100%;
        image-rendering: pixelated;
    }
</style>
