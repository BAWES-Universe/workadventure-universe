<script lang="ts">
    import { onDestroy, onMount } from "svelte";
    import type { BotFeeling } from "../../../Chat/Bots/BotMood";
    import type { BrickLook } from "../../../Chat/Bricks/Brick";
    import { subscribeBrickClock } from "./brickClock";
    import { BRICK_CANVAS_HEIGHT, BRICK_CANVAS_WIDTH, drawBrick, performBrick } from "./brickMotion";
    import { BrickStage, type StageInput } from "./brickStage";
    import { loadBrickSprite, type BrickSprite } from "./brickSprite";

    /**
     * A Brick's own face in its video tile (Living Bricks), drawn from the same pixels as its picture. It sits over the
     * picture and takes its place only after its first good drawing; any failure gives the picture back. It draws only
     * when something changes, and nothing while hidden, off the screen, or when the device asks for less motion. Put it
     * in a box that is as wide as the Brick's picture, with the picture's top edge as its own.
     */
    export let look: BrickLook;
    export let feeling: BotFeeling | undefined = undefined;
    /** The Brick's voice is playing. */
    export let talking = false;
    /** A small tile: a lower hop and no particles. */
    export let small = false;
    export let grayscale = false;
    /** True while this tile's own drawing is the Brick's picture. */
    export let ready = false;

    let canvas: HTMLCanvasElement | undefined;
    let sprite: BrickSprite | undefined;
    let stage: BrickStage | undefined;
    let loadedLook: BrickLook | undefined;
    let mounted = false;
    let onScreen = true;
    let reduced = false;
    let lastKey = "";
    let stopClock: (() => void) | undefined;
    let wake: ReturnType<typeof setTimeout> | undefined;
    let observer: IntersectionObserver | undefined;
    let motionQuery: MediaQueryList | undefined;

    function inputOf(current: BotFeeling | undefined, speaking: boolean): StageInput {
        return {
            work: current?.work,
            waiting: !!current?.waiting,
            talking: speaking,
            quietSeq: current?.quietSeq ?? 0,
            cue: current?.cue,
            cueFace: current?.cueFace,
            cueSeq: current?.cueSeq ?? 0,
        };
    }

    function awake(): boolean {
        return mounted && !!sprite && !!stage && onScreen && !reduced && !document.hidden;
    }

    function paint(now: number): void {
        const g = canvas?.getContext("2d");
        if (!g || !sprite || !stage) return;
        const frame = stage.frame(now);
        const pose = performBrick({ kind: frame.kind, age: frame.age, face: frame.face, small, blink: frame.blink });
        const key = JSON.stringify(pose);
        if (key === lastKey) return;
        drawBrick(g, sprite, pose);
        lastKey = key;
        ready = true;
    }

    function tick(): void {
        const now = performance.now();
        paint(now);
        if (stage && stage.nextChange(now) !== 0) settle();
    }

    /** Draw what is true now, then ask for frames only as long as something moves. */
    function settle(): void {
        stopClock?.();
        stopClock = undefined;
        if (wake) clearTimeout(wake);
        wake = undefined;
        if (reduced && ready) {
            canvas?.getContext("2d")?.clearRect(0, 0, BRICK_CANVAS_WIDTH, BRICK_CANVAS_HEIGHT);
            lastKey = "";
            ready = false;
        }
        if (!awake() || !stage) return;
        const now = performance.now();
        paint(now);
        const wait = stage.nextChange(now);
        if (wait === 0) stopClock = subscribeBrickClock(tick);
        else if (Number.isFinite(wait)) wake = setTimeout(settle, wait);
    }

    async function load(wanted: BrickLook): Promise<void> {
        try {
            const next = await loadBrickSprite(wanted);
            // The look changed while it loaded: that load is the one that counts
            if (!mounted || wanted !== look) return;
            sprite = next;
            // eslint-disable-next-line svelte/infinite-reactive-loop -- it ends: the look it waits for is the one now loaded
            loadedLook = wanted;
            lastKey = "";
            const now = performance.now();
            stage ??= new BrickStage(inputOf(feeling, talking), now, 5000 + Math.random() * 7000);
            settle();
        } catch (error) {
            // The picture stays: a Brick that cannot be drawn is still seen
            console.warn("Could not draw the Brick's own face", error);
            if (wanted === look) {
                sprite = undefined;
                ready = false;
            }
        }
    }

    $: if (stage) {
        stage.update(inputOf(feeling, talking), performance.now());
        settle();
    }
    // eslint-disable-next-line svelte/infinite-reactive-loop -- load sets loadedLook to the look it was asked for, then stops
    $: if (mounted && look !== loadedLook) void load(look);

    onMount(() => {
        mounted = true;
        motionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
        reduced = motionQuery?.matches ?? false;
        motionQuery?.addEventListener?.("change", onMotionChange);
        document.addEventListener("visibilitychange", settle);
        if (canvas && typeof IntersectionObserver !== "undefined") {
            observer = new IntersectionObserver((entries) => {
                onScreen = entries[entries.length - 1]?.isIntersecting ?? true;
                settle();
            });
            observer.observe(canvas);
        }
    });

    function onMotionChange(event: MediaQueryListEvent): void {
        reduced = event.matches;
        settle();
    }

    onDestroy(() => {
        mounted = false;
        stopClock?.();
        if (wake) clearTimeout(wake);
        observer?.disconnect();
        motionQuery?.removeEventListener?.("change", onMotionChange);
        document.removeEventListener("visibilitychange", settle);
    });
</script>

<canvas
    bind:this={canvas}
    class="brick-tile"
    class:shown={ready}
    class:grayscale
    width={BRICK_CANVAS_WIDTH}
    height={BRICK_CANVAS_HEIGHT}
    aria-hidden="true"
    data-testid="brickTile"
/>

<style>
    /*
     * The body fills the box exactly as the picture does. The canvas is twice as wide so the prop, the hop and the confetti
     * have room, and a third of its height (the 16 rows above the 32-row body) lies above the picture's top edge. It is hung
     * from the box's top, not its bottom, because the picture is an inline image: the box can be a few pixels taller than it.
     */
    .brick-tile {
        position: absolute;
        left: -50%;
        top: 0;
        transform: translateY(-33.3333%);
        width: 200%;
        height: auto;
        aspect-ratio: 64 / 48;
        image-rendering: pixelated;
        pointer-events: none;
        opacity: 0;
    }

    .brick-tile.shown {
        opacity: 1;
    }

    .grayscale {
        filter: grayscale(1);
    }
</style>
