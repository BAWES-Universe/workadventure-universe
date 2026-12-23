<script lang="ts">
    import { createEventDispatcher, onDestroy } from "svelte";
    import { LL } from "../../../i18n/i18n-svelte";
    import {
        dockedRect,
        floatingHeight,
        KEY_STEP,
        moveRect,
        resizeRect,
        type PanelLimits,
        type PanelPlace,
        type PanelSide,
        type Rect,
        type ResizeEdge,
        type Size,
    } from "./panelGeometry";
    import { dockPreviewStore, panelDraggingStore } from "./PanelPlaceStore";
    import { IconArrowBackUp, IconGripVertical } from "@wa-icons";

    /** The panel's box on screen: what is measured and moved. */
    export let panel: HTMLElement;
    export let title: string;
    export let place: PanelPlace | null;
    /** The side the panel sits on when nobody has moved it. */
    export let homeSide: PanelSide;
    export let limits: PanelLimits;
    /** Whether the panel differs from how it comes, so there is something to put back. */
    export let moved: boolean;
    /** Room kept at the end of the bar for buttons laid over it from outside. */
    export let reservedEnd = 0;

    const dispatch = createEventDispatcher<{
        /** While a drag lasts: the place to show, not yet kept. */
        preview: { place: PanelPlace; width: number };
        /** A move or a resize is over: keep it. */
        place: { place: PanelPlace; width: number };
        /** A drag was given up: show what there was before it. */
        cancel: undefined;
        reset: undefined;
        /** A double click on the inner edge of a panel locked to a side. */
        edgedblclick: undefined;
    }>();

    /** Below this, a press on the bar is a click, not a drag. */
    const DRAG_SLOP = 4;

    $: side = place ? place.docked : homeSide;
    // Locked to a side, only the edge facing the map is dragged; floating, every edge and corner.
    const allEdges: ResizeEdge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
    $: edges = side === null ? allEdges : ([side === "left" ? "e" : "w"] as ResizeEdge[]);

    function measure(): { rect: Rect; area: Size } {
        const game = document.getElementById("game");
        const bounds = game?.getBoundingClientRect();
        const box = panel.getBoundingClientRect();
        return {
            rect: {
                x: box.x - (bounds?.x ?? 0),
                y: box.y - (bounds?.y ?? 0),
                width: box.width,
                height: box.height,
            },
            area: { width: bounds?.width || window.innerWidth, height: bounds?.height || window.innerHeight },
        };
    }

    /** A panel pulled off a side takes its floating height, not the full height it had. */
    function liftedRect(rect: Rect, area: Size): Rect {
        return side === null ? rect : { ...rect, height: floatingHeight(place?.height ?? null, area) };
    }

    function floatAt(rect: Rect): PanelPlace {
        return { docked: null, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }

    function movedPlace(start: Rect, lifted: Rect, dx: number, dy: number, area: Size) {
        const { rect, dock } = moveRect(lifted, dx, dy, area);
        if (dock === null) return { place: floatAt(rect), dock };
        return {
            place: {
                docked: dock,
                x: rect.x,
                y: rect.y,
                width: start.width,
                // The height it floated at, not the full height of a side.
                height: place?.height ?? null,
            },
            dock,
        };
    }

    function resizedPlace(start: Rect, edge: ResizeEdge, dx: number, dy: number, area: Size): PanelPlace {
        const rect = resizeRect(start, edge, dx, dy, area, limits);
        if (side === null) return floatAt(rect);
        return { docked: side, x: rect.x, y: rect.y, width: rect.width, height: place?.height ?? null };
    }

    let endDrag: ((keep: boolean) => void) | undefined;
    let dragging = false;

    /** Follows the pointer from a press until it is let go, over the frames in other panels too. */
    function drag(
        event: PointerEvent,
        onMove: (dx: number, dy: number) => { place: PanelPlace; width: number; dock: PanelSide | null }
    ) {
        if (event.button !== 0 || endDrag) return;
        event.preventDefault();
        const target = event.currentTarget as HTMLElement;
        const pointerId = event.pointerId;
        const startX = event.clientX;
        const startY = event.clientY;
        let latest: { place: PanelPlace; width: number } | undefined;

        const move = (e: PointerEvent) => {
            if (e.pointerId !== pointerId) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            if (!dragging && Math.hypot(dx, dy) < DRAG_SLOP) return;
            dragging = true;
            const next = onMove(dx, dy);
            latest = { place: next.place, width: next.width };
            dockPreviewStore.set(next.dock ? dockedRect(next.dock, next.width, measure().area) : null);
            // Shown where it is under the pointer; it locks to the side only when let go there.
            dispatch("preview", {
                place: next.dock ? { ...next.place, docked: null, height: liftedHeight } : next.place,
                width: next.width,
            });
        };
        const up = (e: PointerEvent) => {
            if (e.pointerId === pointerId) endDrag?.(true);
        };
        const cancel = (e: PointerEvent) => {
            if (e.pointerId === pointerId) endDrag?.(false);
        };

        endDrag = (keep) => {
            endDrag = undefined;
            dragging = false;
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", cancel);
            document.body.classList.remove("panel-dragging");
            panelDraggingStore.set(false);
            dockPreviewStore.set(null);
            if (!latest) return;
            if (keep) dispatch("place", latest);
            else dispatch("cancel");
        };

        // The pages in windows (Orbit, room websites) would take the mouse as it crosses them: they ignore it until
        // the button is let go. Capture keeps the pointer's events coming when it leaves the game's window.
        document.body.classList.add("panel-dragging");
        panelDraggingStore.set(true);
        target.setPointerCapture?.(pointerId);
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", cancel);
    }

    // The height the panel shows while it is dragged, also when it is about to lock to a side.
    let liftedHeight = 0;

    function onBarDown(event: PointerEvent) {
        if ((event.target as HTMLElement).closest("button")) return;
        const { rect, area } = measure();
        const lifted = liftedRect(rect, area);
        liftedHeight = lifted.height;
        drag(event, (dx, dy) => ({ ...movedPlace(rect, lifted, dx, dy, area), width: rect.width }));
    }

    function onEdgeDown(event: PointerEvent, edge: ResizeEdge) {
        event.stopPropagation();
        const { rect, area } = measure();
        liftedHeight = rect.height;
        drag(event, (dx, dy) => {
            const next = resizedPlace(rect, edge, dx, dy, area);
            return { place: next, width: next.width ?? rect.width, dock: null };
        });
    }

    function onBarDoubleClick(event: MouseEvent) {
        if ((event.target as HTMLElement).closest("button")) return;
        dispatch("reset");
    }

    // The same moves without a mouse: arrows move, Shift and arrows resize, Home puts the panel back.
    function onGripKey(event: KeyboardEvent) {
        const step: Record<string, [number, number]> = {
            ArrowLeft: [-KEY_STEP, 0],
            ArrowRight: [KEY_STEP, 0],
            ArrowUp: [0, -KEY_STEP],
            ArrowDown: [0, KEY_STEP],
        };
        const delta = step[event.key];
        if (!delta && event.key !== "Home") return;
        // The arrows belong to the panel here: they must not also walk the avatar or scroll.
        event.preventDefault();
        event.stopPropagation();
        if (!delta) {
            dispatch("reset");
            return;
        }
        const [dx, dy] = delta;
        const { rect, area } = measure();
        if (!event.shiftKey) {
            const next = movedPlace(rect, liftedRect(rect, area), dx, dy, area);
            dispatch("place", { place: next.place, width: rect.width });
            return;
        }
        // Sideways, the edge facing the map follows the arrow. Up and down pull a docked panel off its side.
        const edge: ResizeEdge = dy !== 0 ? "s" : side === "right" ? "w" : "e";
        const next =
            dy !== 0 && side !== null
                ? floatAt(resizeRect(rect, edge, 0, dy, area, limits))
                : resizedPlace(rect, edge, dx, dy, area);
        dispatch("place", { place: next, width: next.width ?? rect.width });
    }

    onDestroy(() => endDrag?.(false));
</script>

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div
    class="panel-bar flex shrink-0 items-center gap-1 h-11 ps-1 pe-2 select-none"
    style={reservedEnd ? `padding-inline-end: ${reservedEnd}px;` : undefined}
    data-testid="panelBar"
    on:pointerdown={onBarDown}
    on:dblclick={onBarDoubleClick}
>
    <!-- A div, so that block-user-action stops the game taking the arrow keys while it has the focus. -->
    <div
        role="button"
        tabindex="0"
        class="panel-grip block-user-action flex h-8 w-7 items-center justify-center rounded-lg text-white/60"
        data-testid="panelGrip"
        aria-label={$LL.chat.panel.move({ title })}
        title={$LL.chat.panel.move({ title })}
        on:keydown={onGripKey}
    >
        <IconGripVertical font-size="18" />
    </div>
    <span class="grow min-w-0 truncate text-sm font-bold text-white">{title}</span>
    {#if moved}
        <button
            type="button"
            class="u-ab-btn u-ab-icon h-8 w-8 p-0 m-0 rounded-none flex items-center justify-center"
            data-testid="panelReset"
            aria-label={$LL.chat.panel.reset({ title })}
            title={$LL.chat.panel.reset({ title })}
            on:click={() => dispatch("reset")}
        >
            <span class="u-ab-state" aria-hidden="true" />
            <IconArrowBackUp font-size="18" class="text-white" />
        </button>
    {/if}
    <slot />
</div>

{#each edges as edge (edge)}
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <div
        class="panel-edge edge-{edge}"
        data-testid="panelEdge-{edge}"
        on:pointerdown={(event) => onEdgeDown(event, edge)}
        on:dblclick={() => side !== null && dispatch("edgedblclick")}
    />
{/each}
{#if side === null}
    <div class="panel-corner" aria-hidden="true" />
{/if}

<style>
    .panel-bar {
        cursor: move;
        /* Or a finger on a touch screen laptop would scroll instead of dragging. */
        touch-action: none;
        border-bottom: 1px solid rgb(255 255 255 / 0.08);
    }
    .panel-grip {
        cursor: move;
    }
    .panel-grip:focus-visible {
        outline: 2px solid #a78bfa;
    }
    /* Invisible strips along the edges, above the page inside the panel. */
    .panel-edge {
        position: absolute;
        z-index: 60;
        touch-action: none;
    }
    .edge-n,
    .edge-s {
        left: 16px;
        right: 16px;
        height: 8px;
        cursor: ns-resize;
    }
    .edge-e,
    .edge-w {
        top: 16px;
        bottom: 16px;
        width: 8px;
        cursor: ew-resize;
    }
    .edge-n {
        top: -4px;
    }
    .edge-s {
        bottom: -4px;
    }
    /* Wholly outside the sides, clear of the scroll bars inside them. */
    .edge-e {
        right: -8px;
    }
    .edge-w {
        left: -8px;
    }
    .edge-e::after,
    .edge-w::after {
        content: "";
        position: absolute;
        top: calc(50% - 64px);
        height: 128px;
        left: 2px;
        width: 4px;
        border-radius: 4px;
        background: #a78bfa;
        opacity: 0;
    }
    .edge-e:hover::after,
    .edge-w:hover::after,
    .edge-e:active::after,
    .edge-w:active::after {
        opacity: 1;
    }
    .edge-ne,
    .edge-nw,
    .edge-se,
    .edge-sw {
        width: 20px;
        height: 20px;
    }
    .edge-ne {
        top: -4px;
        right: -4px;
        cursor: nesw-resize;
    }
    .edge-nw {
        top: -4px;
        left: -4px;
        cursor: nwse-resize;
    }
    .edge-se {
        bottom: -4px;
        right: -4px;
        cursor: nwse-resize;
    }
    .edge-sw {
        bottom: -4px;
        left: -4px;
        cursor: nesw-resize;
    }
    /* The two strokes that say "drag this corner". */
    .panel-corner {
        position: absolute;
        right: 6px;
        bottom: 6px;
        width: 12px;
        height: 12px;
        z-index: 59;
        pointer-events: none;
        background: linear-gradient(
            135deg,
            transparent 45%,
            #c4b5fd 45%,
            #c4b5fd 55%,
            transparent 55%,
            transparent 70%,
            #c4b5fd 70%,
            #c4b5fd 80%,
            transparent 80%
        );
    }
</style>
