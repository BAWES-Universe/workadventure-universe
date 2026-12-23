<script lang="ts">
    /** An avatar standing still, facing you, from the layers it is made of (Orbit's live view gives their addresses). */
    export let layers: string[];
    /** Its usual size is a square of 32px. */
    export let scale = 1;

    // The first picture of the list is the one on top.
    $: images = [...layers]
        .reverse()
        .map((layer) => `url(${JSON.stringify(layer)})`)
        .join(", ");
</script>

<span class="still-woka" style="background-image: {images}; --woka-scale: {scale}" aria-hidden="true" />

<style>
    /* Its pictures hold 3 steps by 4 directions of 32px: the middle step of the first line faces you. */
    .still-woka {
        display: block;
        flex: none;
        width: calc(32px * var(--woka-scale));
        height: calc(32px * var(--woka-scale));
        background-position: calc(-32px * var(--woka-scale)) 0;
        background-size: calc(96px * var(--woka-scale)) calc(128px * var(--woka-scale));
        background-repeat: no-repeat;
        image-rendering: pixelated;
    }
</style>
