<script lang="ts">
    import { onMount } from "svelte";
    import { showRoomPicture } from "../../Home/Pictures/RoomPictures";

    /** A room's own map, small. Until it is drawn, and for a room whose map cannot be, the first letter of its name. */
    export let roomUrl: string;
    export let name: string;
    export let small = false;

    // Each room keeps its own colour, so the ones without a picture can still be told apart.
    $: hue = [...roomUrl].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360, 7);

    let element: HTMLElement;
    let inView = false;
    let picture: string | undefined;
    let shownFor: string | undefined;

    // A room is only drawn once its picture is about to be seen.
    onMount(() => {
        const observer = new IntersectionObserver(
            (entries) => {
                if (!entries.some((entry) => entry.isIntersecting)) return;
                inView = true;
                observer.disconnect();
            },
            { rootMargin: "200px" }
        );
        observer.observe(element);
        return () => observer.disconnect();
    });

    $: if (inView && shownFor !== roomUrl) {
        const url = roomUrl;
        shownFor = url;
        picture = undefined;
        showRoomPicture(url, (drawn) => {
            if (url === roomUrl) picture = drawn;
        }).catch((error: unknown) => console.error(error));
    }
</script>

<span class="room-picture" class:small style="--room-hue: {hue}" aria-hidden="true" bind:this={element}>
    <span class="room-letter">{[...name.trim()][0]?.toLocaleUpperCase() ?? ""}</span>
    {#if picture}
        <img src={picture} alt="" draggable="false" data-testid="roomPicture" />
    {/if}
</span>

<style>
    .room-picture {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: linear-gradient(145deg, hsl(var(--room-hue) 42% 36%), hsl(calc(var(--room-hue) + 40) 45% 22%));
    }
    .room-picture img {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        animation: room-picture-in 0.25s ease-out;
    }
    @keyframes room-picture-in {
        from {
            opacity: 0;
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .room-picture img {
            animation: none;
        }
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
