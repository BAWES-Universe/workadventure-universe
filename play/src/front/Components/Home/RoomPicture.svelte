<script lang="ts">
    /** A room's own map, small. Until it is drawn, and for a room whose map cannot be, the first letter of its name. */
    export let roomUrl: string;
    export let name: string;
    export let small = false;

    // Each room keeps its own colour, so the ones without a picture can still be told apart.
    $: hue = [...roomUrl].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360, 7);
</script>

<span class="room-picture" class:small style="--room-hue: {hue}" aria-hidden="true">
    <span class="room-letter">{[...name.trim()][0]?.toLocaleUpperCase() ?? ""}</span>
</span>

<style>
    .room-picture {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: linear-gradient(145deg, hsl(var(--room-hue) 42% 36%), hsl(calc(var(--room-hue) + 40) 45% 22%));
    }
    .room-letter {
        font-size: 34px;
        font-weight: 700;
        color: rgba(255, 255, 255, 0.55);
    }
    .room-picture.small .room-letter {
        font-size: 18px;
        color: rgba(255, 255, 255, 0.9);
    }
</style>
