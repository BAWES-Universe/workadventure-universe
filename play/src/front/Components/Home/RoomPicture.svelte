<script lang="ts">
    import { onMount } from "svelte";
    import type { PictureFraming } from "../../Home/Pictures/PictureFraming";
    import { middleForDoor, PAINTED_SCALE, placeInFrame } from "../../Home/Pictures/PictureFraming";
    import type { RoomPictureView } from "../../Home/Pictures/RoomPictures";
    import { showRoomPicture } from "../../Home/Pictures/RoomPictures";

    /** A room's own map. Until it is drawn, and for a room whose map cannot be, the first letter of its name. */
    export let roomUrl: string;
    export let name: string;
    /**
     * "scene" is a part of the room the size the game shows it (more of it, where the map is a painting). On a card it
     * is half that, and as good as the whole of a painting, so rooms can be told apart. "spot" is a corner of it one can
     * make out, for a picture the size of a button. "door" is where people come in, as close as an avatar this large.
     */
    export let view: "scene" | "spot" | "door" = "scene";
    /** How large an avatar standing at the door is shown, and how high above the bottom of the frame its feet are. */
    export let avatar = 32;
    export let feet = 0;
    /** How far across the frame it stands, from where a line of text begins: 0.5 is the middle. */
    export let across = 0.5;

    const SCALE = { scene: 1, spot: 0.55 };
    /** Narrower than this it is a card among others, not a window. */
    const CARD_PX = 300;

    function scaleOf({ painted, scale }: PictureFraming, width: number): number {
        // An avatar is as wide as one of the room's squares. A painting would blur that close.
        if (view === "door") return ((avatar / 32) * (painted ? 0.7 : 1)) / scale;
        if (view === "scene" && width < CARD_PX) return painted ? 0 : 0.5;
        return (SCALE[view] * (painted ? PAINTED_SCALE : 1)) / scale;
    }

    function middleOf(framing: PictureFraming, scale: number, frame: { width: number; height: number }) {
        if (view !== "door") return framing[view];
        const fromRight = getComputedStyle(element).direction === "rtl";
        return middleForDoor(framing.door, frame, scale, { across: fromRight ? 1 - across : across, feet });
    }

    // Each room keeps its own colour, so the ones without a picture can still be told apart.
    $: hue = [...roomUrl].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360, 7);

    let element: HTMLElement;
    let frame: { width: number; height: number } | undefined;
    let picture: RoomPictureView | undefined;
    let shownFor: string | undefined;

    onMount(() => {
        // A room is only drawn once its picture is about to be seen.
        const inView = new IntersectionObserver(
            (entries) => {
                if (!entries.some((entry) => entry.isIntersecting)) return;
                inView.disconnect();
                size.observe(element);
            },
            { rootMargin: "200px" }
        );
        const size = new ResizeObserver((entries) => {
            const { width, height } = entries[0].contentRect;
            if (width > 0 && height > 0) frame = { width, height };
        });
        inView.observe(element);
        return () => {
            inView.disconnect();
            size.disconnect();
        };
    });

    $: if (frame && shownFor !== roomUrl) {
        const url = roomUrl;
        shownFor = url;
        picture = undefined;
        showRoomPicture(url, (drawn) => {
            if (url === roomUrl) picture = drawn;
        }).catch((error: unknown) => console.error(error));
    }

    $: painted = picture?.framing.painted ?? false;
    $: scale = picture && frame ? scaleOf(picture.framing, frame.width) : 1;
    $: place =
        picture && frame
            ? placeInFrame(picture.framing, middleOf(picture.framing, scale, frame), frame, scale)
            : undefined;
    // At the game's own size or larger, the same sharp squares as in the game.
    $: sharp = !painted && scale >= 1;
</script>

<span class="room-picture {view}" class:sharp style="--room-hue: {hue}" aria-hidden="true" bind:this={element}>
    <span class="room-letter">{[...name.trim()][0]?.toLocaleUpperCase() ?? ""}</span>
    {#if picture && place}
        <img
            src={picture.url}
            alt=""
            draggable="false"
            style="left: {place.left}px; top: {place.top}px; width: {place.width}px; height: {place.height}px"
            data-testid="roomPicture"
        />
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
        max-width: none;
        animation: room-picture-in 0.25s ease-out;
    }
    .room-picture.sharp img {
        image-rendering: pixelated;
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
    .room-picture.spot .room-letter {
        font-size: 18px;
        color: rgba(255, 255, 255, 0.9);
    }
</style>
