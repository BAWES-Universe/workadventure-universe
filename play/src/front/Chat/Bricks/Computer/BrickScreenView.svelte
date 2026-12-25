<script lang="ts">
    // The screen of a Brick's computer, shown in the game itself (not in a frame): the picture comes through the bot server, which
    // Orbit lets carry it only while the job works, and only as long as the person may see it. Watching is view only, and the bot
    // server drops everything a viewer sends besides; the keyboard and mouse are the person's only after they take over.
    // When the connection ends (the job moved on, the keyboard was handed back) it asks again with the ticket that now fits.
    //
    // On a phone (`touch`) the screen is also zoomable and usable by touch (mock "Brick's computer on a phone"): the box hugs the picture,
    // pinch and double-tap zoom it, and once the person has taken over a tap clicks, press and hold right-clicks and a drag scrolls. The
    // viewer's own touch handling is never used: our touch layer sees the touches first, and what reaches the computer goes through
    // `session.input()`, which exists only while the person has the keyboard.
    import { onDestroy, onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { KEEP_OUT_OF_RECORDINGS } from "../../../Administration/AnalyticsPrivacy";
    import { loadNoVnc } from "./novnc";
    import { createScreenSession, documentVisibility, type ScreenSession } from "./BrickScreenSession";
    import type { ScreenInput } from "./BrickScreenInput";
    import {
        FIT,
        clampView,
        createGestures,
        doubleTapView,
        panView,
        pictureSize,
        shownPart,
        zoomAround,
        zoomLabel,
        type Geometry,
        type Gestures,
        type GestureHost,
        type Point,
        type ZoomView,
    } from "./BrickScreenTouch";
    import { IconArrowsMaximize, IconArrowsMinimize, IconEye, IconLoader2, IconRectangle } from "@wa-icons";

    export let brickId: string;
    export let title: string;
    /** The person has taken over: the screen takes their mouse and keyboard. */
    export let inControl: boolean;
    /** There is a screen to show: the computer is working. */
    export let active: boolean;
    /** On a phone (or any window where the screen covers the chat): the picture is zoomable and fingers use it. Beside the chat it is as it always was. */
    export let touch = false;
    /** The screen takes the whole window. */
    export let full = false;
    /** Turns full screen on or off. */
    export let onToggleFull: (() => void) | undefined = undefined;
    /** Set when the zoom is not the whole screen. */
    export let zoomed = false;
    /** Set once a tap while watching has been told it went nowhere. */
    export let tappedWhileWatching = false;

    /** What the screen's own picture is, until the computer says (1440 × 900 is what a Brick's computer has). */
    const DEFAULT_ASPECT = 1440 / 900;
    /** How long a ring stays, and how long a note stays (ms). */
    const RING_MS = 650;
    const HOLD_RING_MS = 600;
    const NOTE_MS = 2600;
    /** How often the little map takes a new look at the screen while it is shown (ms). */
    const MAP_REFRESH_MS = 800;

    let box: HTMLDivElement;
    let scroller: HTMLDivElement;
    let stage: HTMLDivElement;
    let target: HTMLDivElement;
    let miniMap: HTMLCanvasElement | undefined;
    let live = false;
    let session: ScreenSession | undefined;
    let aspect = DEFAULT_ASPECT;
    let view: ZoomView = FIT;
    // The box and the picture as last measured (the little map and the zoom both read it)
    let geom: Geometry = { boxWidth: 1, boxHeight: 1, aspect: DEFAULT_ASPECT };
    $: zoomed = view.zoom > 1.01;
    $: part = shownPart(view, geom);

    type Mark = { id: number; nx: number; ny: number; kind: "watch" | "control" | "hold" };
    let marks: Mark[] = [];
    let markId = 0;
    // Where the mouse is on the computer, as the last tap left it (control only)
    let pointer: { nx: number; ny: number } | undefined;
    let note: string | undefined;
    let noteTimer: ReturnType<typeof setTimeout> | undefined;
    const timers = new Set<ReturnType<typeof setTimeout>>();

    // The screen is asked for again when the computer starts or stops having something to show, and when the keyboard changes hands
    $: session?.want(active ? (inControl ? "input" : "watch") : "");
    /** What the person's fingers and phone keyboard may send to the computer: nothing unless they have the keyboard. */
    export function getInput(): ScreenInput | undefined {
        return session?.input();
    }

    function later(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
        const handle = setTimeout(() => {
            timers.delete(handle);
            fn();
        }, ms);
        timers.add(handle);
        return handle;
    }

    function boxRect(): DOMRect {
        return box.getBoundingClientRect();
    }

    /** Where a finger is, in the picture's own 0..1 coordinates (so a ring stays on its spot when the view moves). */
    function onPicture(at: Point): { nx: number; ny: number } {
        const rect = stage.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return { nx: 0.5, ny: 0.5 };
        return { nx: (at.x - rect.left) / rect.width, ny: (at.y - rect.top) / rect.height };
    }

    function addMark(at: Point, kind: Mark["kind"]) {
        const spot = onPicture(at);
        const mark = { id: (markId += 1), ...spot, kind };
        marks = [...marks, mark];
        later(() => (marks = marks.filter((one) => one.id !== mark.id)), kind === "hold" ? HOLD_RING_MS : RING_MS);
        return spot;
    }

    function tell(words: string) {
        note = words;
        if (noteTimer) clearTimeout(noteTimer);
        noteTimer = setTimeout(() => (note = undefined), NOTE_MS);
    }

    // ---- The view: zoom and move ----

    let mapTimer: ReturnType<typeof setInterval> | undefined;

    function measure(): Geometry {
        return { boxWidth: box?.clientWidth ?? 1, boxHeight: box?.clientHeight ?? 1, aspect };
    }

    function applyView() {
        if (!stage || !scroller) return;
        geom = measure();
        view = clampView(view, geom);
        if (view.zoom <= 1.01) {
            // The whole screen: the viewer fits it into the box itself
            stage.style.width = "100%";
            stage.style.height = "100%";
            scroller.scrollLeft = 0;
            scroller.scrollTop = 0;
        } else {
            const size = pictureSize(view.zoom, geom);
            stage.style.width = `${size.width}px`;
            stage.style.height = `${size.height}px`;
            scroller.scrollLeft = view.cx * size.width - geom.boxWidth / 2;
            scroller.scrollTop = view.cy * size.height - geom.boxHeight / 2;
        }
        drawMap();
    }

    function setView(next: ZoomView) {
        view = next;
        applyView();
    }

    function drawMap() {
        const mini = miniMap;
        const picture = target?.querySelector("canvas");
        if (!mini || !picture || picture.width === 0) return;
        const context = mini.getContext("2d");
        context?.drawImage(picture, 0, 0, mini.width, mini.height);
    }

    $: if (zoomed && !mapTimer) {
        mapTimer = setInterval(drawMap, MAP_REFRESH_MS);
    } else if (!zoomed && mapTimer) {
        clearInterval(mapTimer);
        mapTimer = undefined;
    }

    function fit() {
        setView(FIT);
    }

    // ---- The fingers ----

    const host: GestureHost = {
        control: () => inControl && !!session?.input(),
        now: () => Date.now(),
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),

        pinch(ratio, at, move) {
            const rect = boxRect();
            if (rect.width === 0 || rect.height === 0) return;
            const g = measure();
            const px = (at.x - rect.left) / rect.width;
            const py = (at.y - rect.top) / rect.height;
            setView(panView(zoomAround(view, view.zoom * ratio, px, py, g), move.x, move.y, g));
        },
        pan(dx, dy) {
            if (view.zoom <= 1.01) return;
            setView(panView(view, dx, dy, measure()));
        },
        watchTap(at) {
            if (inControl) return;
            addMark(at, "watch");
            tappedWhileWatching = true;
            tell($LL.chat.brick.computer.watchTapNote());
        },
        watchDoubleTap(at) {
            if (inControl) return;
            const rect = boxRect();
            setView(doubleTapView(view, (at.x - rect.left) / rect.width, (at.y - rect.top) / rect.height, measure()));
        },

        click(at) {
            const input = session?.input();
            if (!input) return;
            pointer = addMark(at, "control");
            // Pressing moves the mouse there first
            input.mouse("down", at, "left");
            input.mouse("up", at, "left");
        },
        rightClick(at) {
            const input = session?.input();
            if (!input) return;
            pointer = onPicture(at);
            tell($LL.chat.brick.computer.rightClick());
            input.mouse("down", at, "right");
            input.mouse("up", at, "right");
        },
        holdBegin(at) {
            addMark(at, "hold");
        },
        holdEnd() {
            marks = marks.filter((one) => one.kind !== "hold");
        },
        dragStart(at) {
            const input = session?.input();
            if (!input) return;
            note = undefined;
            input.mouse("down", at, "left");
        },
        dragMove(at) {
            const input = session?.input();
            if (!input) return;
            pointer = onPicture(at);
            input.mouse("move", at);
        },
        dragEnd(at) {
            // Always let the button go, even when the keyboard was handed back in the middle of the drag: then there is no input to let it go on,
            // and the computer was taken back with the connection
            session?.input()?.mouse("up", at, "left");
        },
        scroll(at, dx, dy) {
            const input = session?.input();
            if (!input) return;
            // The finger drags the page: finger up, page up (the wheel goes down)
            input.wheel(at, -dx, -dy);
        },
    };
    let gestures: Gestures | undefined = createGestures(host);
    // Giving the keyboard back lets go of anything half done
    $: if (!inControl) {
        pointer = undefined;
        gestures?.reset();
    }

    function points(list: TouchList): Point[] {
        const out: Point[] = [];
        for (let i = 0; i < list.length; i += 1) out.push({ x: list[i].clientX, y: list[i].clientY });
        return out;
    }

    /** Our own touch layer. It sees touches before the viewer does, and the viewer never gets them. */
    function touchLayer(node: HTMLElement) {
        function handle(type: "start" | "move" | "end" | "cancel") {
            return (event: TouchEvent) => {
                if (!touch) return;
                // The buttons on the screen are the page's own
                if (event.target instanceof Element && event.target.closest("[data-bsv-ui]")) return;
                event.preventDefault();
                event.stopPropagation();
                gestures?.update(type, points(event.touches));
            };
        }
        const events = {
            touchstart: handle("start"),
            touchmove: handle("move"),
            touchend: handle("end"),
            touchcancel: handle("cancel"),
        };
        for (const [name, listener] of Object.entries(events)) {
            node.addEventListener(name, listener as EventListener, { capture: true, passive: false });
        }
        return {
            destroy() {
                for (const [name, listener] of Object.entries(events)) {
                    node.removeEventListener(name, listener as EventListener, { capture: true });
                }
            },
        };
    }

    // ---- The picture's own shape ----

    function lookAtPicture() {
        const picture = target?.querySelector("canvas");
        if (picture && picture.width > 0 && picture.height > 0) {
            const next = picture.width / picture.height;
            if (Math.abs(next - aspect) > 0.001) {
                aspect = next;
                applyView();
            }
        }
    }

    let sizes: ResizeObserver | undefined;
    let shape: MutationObserver | undefined;

    onMount(() => {
        session = createScreenSession(
            {
                ticket: (mode) => botApiService.screenTicketForBrick(brickId, mode),
                socketUrl: (ticket) => botApiService.screenSocketUrl(ticket),
                load: loadNoVnc,
                // The page opens the screen's socket itself, so taking the keyboard and giving it back is a message on the open screen, not a new connection
                createSocket: (url) => new WebSocket(url, "binary"),
                // A tab out of sight closes the screen and a tab seen again opens it
                visibility: documentVisibility(document),
            },
            target,
            (isLive) => {
                // A finger held down belongs to the connection it began on: when the screen drops or comes back, the touch ends with nothing sent
                // and the finger is ignored until it lifts, so it can never start a drag or a click on the new connection
                gestures?.reset();
                live = isLive;
                if (isLive) lookAtPicture();
            }
        );
        if (typeof ResizeObserver !== "undefined") {
            // A turn of the phone or a keyboard coming up changes the box: the same part of the picture stays in view
            sizes = new ResizeObserver(() => applyView());
            sizes.observe(box);
        }
        if (typeof MutationObserver !== "undefined") {
            shape = new MutationObserver(lookAtPicture);
            shape.observe(target, {
                subtree: true,
                childList: true,
                attributes: true,
                attributeFilter: ["width", "height"],
            });
        }
    });
    onDestroy(() => {
        session?.destroy();
        gestures?.reset();
        gestures = undefined;
        sizes?.disconnect();
        shape?.disconnect();
        if (mapTimer) clearInterval(mapTimer);
        if (noteTimer) clearTimeout(noteTimer);
        for (const handle of timers) clearTimeout(handle);
        timers.clear();
    });
</script>

<div
    class="bsv {KEEP_OUT_OF_RECORDINGS}"
    class:touch
    class:zoomed
    class:full
    class:ctl={touch && inControl}
    style="--bsv-aspect: {aspect}"
    aria-label={title}
    data-testid="brickScreenView"
    data-live={live ? "yes" : "no"}
    bind:this={box}
    use:touchLayer
>
    <div class="bsv-scroll" bind:this={scroller}>
        <div class="bsv-stage" bind:this={stage}>
            <div class="bsv-target" bind:this={target} />
            {#if touch}
                <div class="bsv-marks" aria-hidden="true">
                    {#each marks as mark (mark.id)}
                        <span
                            class="bsv-ring {mark.kind}"
                            style="left: {mark.nx * 100}%; top: {mark.ny * 100}%;"
                            data-testid="brickScreenRing"
                        >
                            {#if mark.kind === "hold"}
                                <svg viewBox="0 0 58 58"
                                    ><circle cx="29" cy="29" r="25" class="back" /><circle
                                        cx="29"
                                        cy="29"
                                        r="25"
                                        class="fill"
                                    /></svg
                                >
                            {/if}
                        </span>
                    {/each}
                    {#if pointer && inControl}
                        <svg
                            class="bsv-arrow"
                            style="left: {pointer.nx * 100}%; top: {pointer.ny * 100}%;"
                            width="22"
                            height="26"
                            viewBox="0 0 22 26"
                            data-testid="brickScreenArrow"
                            ><path
                                d="M2 2l0 19 5-5 4 8 3-1.5-4-8h7z"
                                fill="#fff"
                                stroke="#111"
                                stroke-width="1.6"
                                stroke-linejoin="round"
                            /></svg
                        >
                    {/if}
                </div>
            {/if}
        </div>
    </div>
    {#if !live}
        <div class="bsv-wait" data-testid="brickScreenConnecting"><IconLoader2 font-size="22" class="bsv-spin" /></div>
    {/if}
    {#if touch}
        {#if !inControl}
            <span class="bsv-pill" data-testid="brickScreenWatchingLabel"
                ><IconEye font-size="15" />{$LL.chat.brick.computer.watchingLabel()}</span
            >
        {/if}
        <div class="bsv-tools" data-bsv-ui>
            {#if zoomed}
                <button type="button" class="bsv-chip" data-testid="brickScreenFit" on:click={fit}
                    ><IconRectangle font-size="15" />{$LL.chat.brick.computer.fitZoomed({
                        zoom: zoomLabel(view.zoom),
                    })}</button
                >
            {/if}
            {#if onToggleFull}
                <button
                    type="button"
                    class="bsv-tool"
                    aria-label={full ? $LL.chat.brick.computer.leaveFullScreen() : $LL.chat.brick.computer.fullScreen()}
                    data-testid="brickScreenFullToggle"
                    on:click={onToggleFull}
                    >{#if full}<IconArrowsMinimize font-size="18" />{:else}<IconArrowsMaximize
                            font-size="18"
                        />{/if}</button
                >
            {/if}
        </div>
        {#if note}
            <span class="bsv-note" role="status" data-testid="brickScreenNote">{note}</span>
        {/if}
        {#if zoomed}
            <div class="bsv-map" aria-label={$LL.chat.brick.computer.screenMap()} data-testid="brickScreenMap">
                <canvas bind:this={miniMap} width="184" height="116" />
                <b
                    style="left: {part.x * 100}%; top: {part.y * 100}%; width: {part.w * 100}%; height: {part.h *
                        100}%;"
                />
            </div>
        {/if}
    {/if}
</div>

<style>
    .bsv {
        position: relative;
        width: 100%;
        height: 100%;
        min-height: 0;
        background: rgb(var(--u-ink));
    }
    .bsv-scroll {
        position: absolute;
        inset: 0;
        overflow: hidden;
        display: flex;
    }
    /* The picture's own space: as big as the box at the whole screen, bigger zoomed (see applyView). Auto margins centre it while it is smaller than the box. */
    .bsv-stage {
        position: relative;
        flex: none;
        margin: auto;
        width: 100%;
        height: 100%;
    }
    .bsv-target {
        position: absolute;
        inset: 0;
        overflow: hidden;
    }
    .bsv-wait {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        color: rgb(255 255 255 / 0.6);
        pointer-events: none;
    }
    :global(.bsv-spin) {
        animation: bsv-turn 1s linear infinite;
    }
    @keyframes bsv-turn {
        to {
            transform: rotate(360deg);
        }
    }

    /* On a phone: a box that is as tall as the picture is (no black above and below), the whole width. Zoomed in or full screen it takes what room there is. */
    .bsv.touch {
        flex: 0 1 auto;
        height: auto;
        aspect-ratio: var(--bsv-aspect);
        border-radius: 16px;
        overflow: hidden;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
        -webkit-touch-callout: none;
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
    }
    .bsv.touch.zoomed,
    .bsv.touch.full {
        flex: 1 1 0;
        aspect-ratio: auto;
    }
    .bsv.touch.full {
        border-radius: 0;
    }
    /* In control the screen is outlined: it is yours now. */
    .bsv.touch.ctl {
        box-shadow: 0 0 0 2px #8629fc, 0 0 18px rgba(134, 41, 252, 0.45);
    }
    .bsv.touch .bsv-target :global(canvas) {
        touch-action: none;
    }

    .bsv-marks {
        position: absolute;
        inset: 0;
        pointer-events: none;
    }
    .bsv-ring {
        position: absolute;
        width: 44px;
        height: 44px;
        margin: -22px 0 0 -22px;
        border-radius: 50%;
        animation: bsv-ring 0.65s ease-out forwards;
    }
    .bsv-ring.watch {
        border: 2px solid rgba(255, 255, 255, 0.7);
        background: rgba(255, 255, 255, 0.18);
    }
    .bsv-ring.control {
        border: 2px solid #c4b5fd;
        background: rgba(134, 41, 252, 0.28);
    }
    .bsv-ring.hold {
        width: 58px;
        height: 58px;
        margin: -29px 0 0 -29px;
        animation: none;
    }
    .bsv-ring.hold svg {
        width: 100%;
        height: 100%;
    }
    .bsv-ring.hold .back {
        fill: rgba(134, 41, 252, 0.25);
        stroke: rgba(196, 181, 253, 0.35);
        stroke-width: 4;
    }
    .bsv-ring.hold .fill {
        fill: none;
        stroke: #c4b5fd;
        stroke-width: 4;
        stroke-dasharray: 157;
        stroke-dashoffset: 157;
        transform: rotate(-90deg);
        transform-origin: 29px 29px;
        animation: bsv-fill 0.5s linear 0.15s forwards;
    }
    @keyframes bsv-ring {
        from {
            transform: scale(0.6);
            opacity: 1;
        }
        to {
            transform: scale(1.15);
            opacity: 0;
        }
    }
    @keyframes bsv-fill {
        to {
            stroke-dashoffset: 0;
        }
    }
    .bsv-arrow {
        position: absolute;
        margin: -2px 0 0 -2px;
    }

    .bsv-pill,
    .bsv-chip,
    .bsv-tool,
    .bsv-note {
        position: absolute;
        background: rgba(16, 13, 28, 0.86);
        box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14);
        color: #fff;
    }
    .bsv-pill {
        top: 8px;
        inset-inline-start: 8px;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 5px 10px 5px 8px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        pointer-events: none;
    }
    .bsv-tools {
        position: absolute;
        top: 8px;
        inset-inline-end: 8px;
        display: flex;
        gap: 8px;
    }
    .bsv-chip,
    .bsv-tool {
        position: static;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        height: 34px;
        margin: 0;
        padding: 0 12px;
        border: 0;
        font: inherit;
        color: #fff;
        cursor: pointer;
    }
    .bsv-chip {
        border-radius: 999px;
        font-size: 13px;
        font-weight: 600;
    }
    .bsv-tool {
        width: 34px;
        padding: 0;
        border-radius: 10px;
    }
    .bsv-note {
        bottom: 10px;
        inset-inline-start: 50%;
        transform: translateX(-50%);
        max-width: calc(100% - 20px);
        padding: 9px 14px;
        border-radius: 12px;
        font-size: 13px;
        font-weight: 600;
        text-align: center;
        pointer-events: none;
    }
    .bsv.zoomed .bsv-note {
        bottom: 78px;
    }
    :global([dir="rtl"]) .bsv-note {
        transform: translateX(50%);
    }
    .bsv-map {
        position: absolute;
        bottom: 10px;
        inset-inline-end: 10px;
        width: 92px;
        height: 58px;
        border-radius: 6px;
        overflow: hidden;
        background: rgb(var(--u-ink));
        box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.4), 0 4px 12px rgba(0, 0, 0, 0.5);
        pointer-events: none;
    }
    .bsv-map canvas {
        width: 100%;
        height: 100%;
        display: block;
        opacity: 0.85;
    }
    .bsv-map b {
        position: absolute;
        border: 2px solid #a78bfa;
        border-radius: 2px;
        background: rgba(167, 139, 250, 0.15);
        box-sizing: border-box;
    }
    /* Sideways and full screen, the rail has the way out */
    @media (orientation: landscape) {
        .bsv.full .bsv-tool {
            display: none;
        }
    }
    @media (prefers-reduced-motion: reduce) {
        .bsv-ring {
            animation-duration: 0.01s;
        }
    }
</style>
