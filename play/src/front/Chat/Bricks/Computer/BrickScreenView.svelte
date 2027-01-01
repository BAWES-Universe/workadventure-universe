<script lang="ts">
    // The screen of a Brick's computer, shown in the game itself (not in a frame): the picture comes through the bot server, which
    // Orbit lets carry it only while the job works, and only as long as the person may see it. Watching is view only, and the bot
    // server drops everything a viewer sends besides; the keyboard and mouse are the person's only after they take over.
    // When the connection ends (the job moved on, the keyboard was handed back) it asks again with the ticket that now fits.
    //
    // On a phone or tablet (item 53, mock approved 23 Dec) the picture fits the width and can be zoomed and moved, a layer over it
    // turns fingers into the computer's mouse (only after take over, see screenTouch.ts), and a hidden text box opens the phone's
    // keyboard. With a mouse nothing of this is added: the viewer takes the mouse and keyboard itself, as before.
    import { onDestroy, onMount } from "svelte";
    import LL from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { KEEP_OUT_OF_RECORDINGS } from "../../../Administration/AnalyticsPrivacy";
    import { loadNoVnc } from "./novnc";
    import { createScreenSession, documentVisibility, type ScreenSession } from "./BrickScreenSession";
    import {
        createScreenTouch,
        BUTTON_LEFT,
        BUTTON_RIGHT,
        SCROLL_DOWN,
        SCROLL_LEFT,
        SCROLL_RIGHT,
        SCROLL_UP,
        type Point,
    } from "./screenTouch";
    import {
        DOUBLE_TAP_ZOOM,
        FIT,
        canvasFor,
        panBy,
        place,
        visibleShare,
        zoomAt,
        zoomText,
        type Region,
        type ScreenViewState,
    } from "./screenView";
    import {
        KEY_BOX_SEED,
        KEY_ENTER,
        KEY_BACKSPACE,
        KEY_ESCAPE,
        KEY_TAB,
        keysForChange,
        type KeyStroke,
    } from "./screenKeys";
    import { IconAspectRatio, IconEye, IconLoader2 } from "@wa-icons";

    export let brickId: string;
    export let title: string;
    /** The person has taken over: the screen takes their mouse and keyboard. */
    export let inControl: boolean;
    /** There is a screen to show: the computer is working. */
    export let active: boolean;
    /** A touch screen: the picture is zoomed and moved here, and fingers and the phone keyboard are turned into the computer's. */
    export let handheld = false;
    export let brickName = "";
    /** The part of the screen to show (a phone page); null shows it all. Only on a phone. */
    export let region: Region | null = null;
    /** The room the picture has, whenever it changes: a phone page is asked for at this size. */
    export let onSpace: (width: number, height: number) => void = () => {};
    /** The phone keyboard opened or closed. */
    export let onKeyboard: (open: boolean) => void = () => {};

    /** The computer's screen until the viewer says its size (Orbit makes it 1440 × 900). */
    const SCREEN = { width: 1440, height: 900 };
    const MAP_WIDTH = 84;
    const RING_MS = 900;

    let target: HTMLDivElement;
    let layer: HTMLDivElement | undefined;
    let keyBox: HTMLTextAreaElement | undefined;
    let map: HTMLCanvasElement | undefined;
    let live = false;
    /** Told whether the screen is connected: keys pressed before it is go nowhere. */
    export let onLive: ((live: boolean) => void) | undefined = undefined;
    $: onLive?.(live);
    let session: ScreenSession | undefined;

    let screen = SCREEN;
    let spaceWidth = 0;
    let spaceHeight = 0;
    let view: ScreenViewState = FIT;
    $: space = { width: spaceWidth, height: spaceHeight };
    // The two numbers, not the object: a new object each time would be told again and again
    $: onSpace(spaceWidth, spaceHeight);
    /** What is shown: the region, or the whole screen. */
    $: content = region ? { width: region.width, height: region.height } : screen;
    $: placed = place(view, content, space, !!region);
    $: drawn = canvasFor(placed, screen, region);
    $: zoomed = view.zoom > 1;
    // Another part of the screen: it starts fitted
    let regionKey = "";
    function regionChanged(next: string) {
        if (next === regionKey) return;
        regionKey = next;
        view = FIT;
        mark = undefined;
    }
    $: regionChanged(region ? `${region.x},${region.y},${region.width},${region.height}` : "");
    $: share = visibleShare(placed);

    // Where the last click landed, as a share of the screen, so it stays on the same spot when the view moves
    let mark: { x: number; y: number; right: boolean; ringing: boolean } | undefined;
    let ringTimer: ReturnType<typeof setTimeout> | undefined;

    // The screen is asked for again when the computer starts or stops having something to show, and when the keyboard changes hands
    $: session?.want(active ? (inControl ? "input" : "watch") : "");

    // Handed back or taken: whatever a finger or the keyboard was doing is dropped
    let wasInControl = false;
    function changedHands(now: boolean) {
        if (now === wasInControl) return;
        wasInControl = now;
        touch.reset();
        mouse = undefined;
        if (!now) {
            closeKeyboard();
            mark = undefined;
        }
    }
    $: changedHands(inControl);

    /** The drawn screen (the viewer's canvas): where it is on the page. */
    function canvas(): HTMLCanvasElement | null {
        return target?.querySelector("canvas") ?? null;
    }

    /** Whether a point of the touch layer is on the drawn screen, not on the bars beside it. */
    function onPicture(point: Point): boolean {
        const picture = canvas();
        if (!picture || !layer) return false;
        const at = layer.getBoundingClientRect();
        const box = picture.getBoundingClientRect();
        const x = at.left + point.x - box.left;
        const y = at.top + point.y - box.top;
        return x >= 0 && y >= 0 && x < box.width && y < box.height;
    }

    /** A point of the touch layer as a point of the drawn screen, one beside it moved to its edge (a drag may leave it). */
    function onScreen(point: Point): { x: number; y: number; width: number; height: number } | undefined {
        const picture = canvas();
        if (!picture || !layer) return undefined;
        const at = layer.getBoundingClientRect();
        const box = picture.getBoundingClientRect();
        // A finger beside the part that is shown lands on its edge, never on what is cut away
        const scale = region && screen.width > 0 ? box.width / screen.width : 0;
        const from = { x: region ? region.x * scale : 0, y: region ? region.y * scale : 0 };
        const to = {
            x: region ? (region.x + region.width) * scale : box.width,
            y: region ? (region.y + region.height) * scale : box.height,
        };
        return {
            x: Math.min(Math.max(from.x, at.left + point.x - box.left), Math.max(from.x, to.x - 1)),
            y: Math.min(Math.max(from.y, at.top + point.y - box.top), Math.max(from.y, to.y - 1)),
            width: box.width,
            height: box.height,
        };
    }

    const zoomedAt = (at: Point): ScreenViewState =>
        view.zoom > 1 ? FIT : zoomAt(view, DOUBLE_TAP_ZOOM, at, content, space, undefined, !!region);

    /** The zoom button of a phone held sideways: in on the middle, or back to Fit. */
    export function toggleZoom(): void {
        view = zoomedAt({ x: placed.box.width / 2, y: placed.box.height / 2 });
    }

    function send(point: Point, buttons: number) {
        const at = onScreen(point);
        if (at && inControl) session?.viewer()?._sendMouse(at.x, at.y, buttons);
    }

    const touch = createScreenTouch({
        inControl: () => inControl,
        onPicture,
        send,
        pan: (dx, dy) => (view = panBy(view, dx, dy, content, space, !!region)),
        pinch: (factor, at, by) => (view = zoomAt(view, view.zoom * factor, at, content, space, by, !!region)),
        toggleZoom: (at) => (view = zoomedAt(at)),
        landed(point, right) {
            const at = onScreen(point);
            if (!at || at.width <= 0 || at.height <= 0) return;
            mark = { x: at.x / at.width, y: at.y / at.height, right, ringing: true };
            if (ringTimer !== undefined) clearTimeout(ringTimer);
            ringTimer = setTimeout(() => {
                if (mark) mark = { ...mark, ringing: false };
            }, RING_MS);
            // Another place on the page may be another text field: the keyboard starts afresh for it, and a keyboard the person
            // attached to a tablet types into the screen as it did before
            if (document.activeElement === keyBox) resetKeys();
            else session?.viewer()?.focus({ preventScroll: true });
        },
    });

    function pointOf(event: PointerEvent | WheelEvent): Point {
        const box = layer?.getBoundingClientRect();
        return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
    }

    /** A mouse plugged into a tablet keeps its own buttons: left is 1, right 4, middle 2, as the screen protocol counts them. */
    const mouseButtons = (event: PointerEvent): number =>
        (event.buttons & 1 ? BUTTON_LEFT : 0) | (event.buttons & 2 ? BUTTON_RIGHT : 0) | (event.buttons & 4 ? 2 : 0);

    /** The plugged-in mouse while a button is down: where it was, and whether the press began on the picture. */
    let mouse: { point: Point; onPicture: boolean } | undefined;

    /** A press that began beside the picture does nothing until every button is up; one that began on it may leave it. */
    function mouseAt(event: PointerEvent, pressing: boolean) {
        const point = pointOf(event);
        const buttons = mouseButtons(event);
        if (pressing || (buttons && !mouse)) mouse = { point, onPicture: pressing && onPicture(point) };
        if (mouse) mouse.point = point;
        if (inControl && (mouse ? mouse.onPicture : onPicture(point))) send(point, buttons);
        if (!buttons) mouse = undefined;
    }

    /** The system took the mouse away: a button it holds on the computer is let go. */
    function dropMouse(event: PointerEvent) {
        if (event.pointerType !== "mouse" || !mouse) return;
        if (mouse.onPicture) send(mouse.point, 0);
        mouse = undefined;
    }

    function down(event: PointerEvent) {
        // The text box keeps the keyboard open while the person taps the screen
        event.preventDefault();
        layer?.setPointerCapture?.(event.pointerId);
        if (event.pointerType === "mouse") {
            mouseAt(event, true);
            return;
        }
        touch.down(event.pointerId, pointOf(event));
    }
    function move(event: PointerEvent) {
        if (event.pointerType === "mouse") {
            mouseAt(event, false);
            return;
        }
        touch.move(event.pointerId, pointOf(event));
    }
    function up(event: PointerEvent) {
        if (event.pointerType === "mouse") {
            mouseAt(event, false);
            return;
        }
        touch.up(event.pointerId, pointOf(event));
    }
    function wheel(event: WheelEvent) {
        if (!inControl) return;
        const step = (button: number) => {
            send(pointOf(event), button);
            send(pointOf(event), 0);
        };
        if (event.deltaY) step(event.deltaY < 0 ? SCROLL_UP : SCROLL_DOWN);
        if (event.deltaX) step(event.deltaX < 0 ? SCROLL_LEFT : SCROLL_RIGHT);
    }

    // ---------- The phone's keyboard ----------

    let typed = KEY_BOX_SEED;

    function resetKeys() {
        typed = KEY_BOX_SEED;
        if (!keyBox) return;
        keyBox.value = KEY_BOX_SEED;
        keyBox.setSelectionRange(KEY_BOX_SEED.length, KEY_BOX_SEED.length);
    }

    /** One key to the computer. Nothing while watching. */
    export function pressKey(keysym: number): void {
        if (!inControl) return;
        session?.viewer()?.sendKey(keysym, null);
    }

    /** Several keys in order, some held down while others are pressed. Nothing while watching. */
    export function pressKeys(strokes: readonly KeyStroke[]): void {
        if (!inControl) return;
        const viewer = session?.viewer();
        for (const stroke of strokes) viewer?.sendKey(stroke.key, null, stroke.down);
    }

    /** Opens the phone's keyboard. Must be called inside the person's own tap, or a phone does not open it. */
    export function openKeyboard(): void {
        if (!inControl || !keyBox) return;
        keyBox.focus({ preventScroll: true });
        resetKeys();
    }

    export function closeKeyboard(): void {
        keyBox?.blur();
    }

    function input() {
        if (!keyBox) return;
        const now = keyBox.value;
        for (const key of keysForChange(typed, now)) pressKey(key);
        typed = now;
        // Deleted into the seed: fill it again, so the next Backspace still has something to take
        if (now.length < 2) resetKeys();
    }

    const NAMED_KEYS: Record<string, number> = {
        Enter: KEY_ENTER,
        Backspace: KEY_BACKSPACE,
        Tab: KEY_TAB,
        Escape: KEY_ESCAPE,
        Delete: 0xffff,
        ArrowLeft: 0xff51,
        ArrowUp: 0xff52,
        ArrowRight: 0xff53,
        ArrowDown: 0xff54,
    };

    function keydown(event: KeyboardEvent) {
        const key = NAMED_KEYS[event.key];
        if (key === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        pressKey(key);
        if (key === KEY_ENTER || key === KEY_TAB) resetKeys();
    }

    // ---------- The small map, while zoomed ----------

    function drawMap() {
        const source = canvas();
        if (source && source.width > 0 && source.height > 0) {
            if (source.width !== screen.width || source.height !== screen.height)
                screen = { width: source.width, height: source.height };
            const from = region ?? { x: 0, y: 0, width: source.width, height: source.height };
            if (map)
                map.getContext("2d")?.drawImage(
                    source,
                    from.x,
                    from.y,
                    from.width,
                    from.height,
                    0,
                    0,
                    map.width,
                    map.height
                );
        }
    }

    // The keyboard takes half the phone: the spot the person tapped stays in view
    let lastSpaceHeight = 0;
    function keepMarkInView(height: number) {
        const shrank = height < lastSpaceHeight;
        lastSpaceHeight = height;
        if (!shrank || !mark || (view.zoom === 1 && !region)) return;
        const now = place(view, content, space, !!region);
        const all = canvasFor(now, screen, region);
        const x = all.x + mark.x * all.width;
        const y = all.y + mark.y * all.height;
        const inside = x >= 0 && x <= now.box.width && y >= 0 && y <= now.box.height;
        if (!inside) view = panBy(view, now.box.width / 2 - x, now.box.height / 2 - y, content, space, !!region);
    }
    $: keepMarkInView(spaceHeight);

    let redraw: ReturnType<typeof setInterval> | undefined;

    // The computer's own page opens the screen (see BrickScreenView); this page only follows what the job is doing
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
                live = isLive;
                if (handheld && isLive) drawMap();
            }
        );
        if (handheld) redraw = setInterval(drawMap, 700);
    });
    onDestroy(() => {
        touch.reset();
        if (redraw !== undefined) clearInterval(redraw);
        if (ringTimer !== undefined) clearTimeout(ringTimer);
        session?.destroy();
    });
</script>

<div
    class="bsv {KEEP_OUT_OF_RECORDINGS}"
    class:handheld
    aria-label={title}
    data-testid="brickScreenView"
    data-live={live ? "yes" : "no"}
>
    <div class="bsv-space" bind:clientWidth={spaceWidth} bind:clientHeight={spaceHeight}>
        <!-- The computer's screen is never mirrored, whatever the language reads -->
        <div
            class="bsv-box"
            class:ctl={inControl}
            dir="ltr"
            style={handheld && placed.picture.width > 0 ? `height: ${placed.box.height}px` : undefined}
            data-testid="brickScreenBox"
        >
            <div
                class="bsv-target"
                bind:this={target}
                style={handheld && placed.picture.width > 0
                    ? `width: ${drawn.width}px; height: ${drawn.height}px; transform: translate(${drawn.x}px, ${drawn.y}px)` +
                      (drawn.cut ? `; clip-path: inset(${drawn.cut.map((side) => `${side}px`).join(" ")})` : "")
                    : undefined}
            />
            {#if handheld}
                <!-- Over the picture, so the viewer's own touch handling never runs: what a finger does is decided here -->
                <div
                    class="bsv-touch"
                    role="application"
                    aria-label={title}
                    bind:this={layer}
                    data-testid="brickScreenTouch"
                    on:pointerdown={down}
                    on:pointermove={move}
                    on:pointerup={up}
                    on:pointercancel={(event) => {
                        dropMouse(event);
                        touch.cancel(event.pointerId);
                    }}
                    on:lostpointercapture={dropMouse}
                    on:wheel|preventDefault={wheel}
                    on:contextmenu|preventDefault
                />
                {#if mark && inControl}
                    <span
                        class="bsv-mark"
                        style="left: {drawn.x + mark.x * drawn.width}px; top: {drawn.y + mark.y * drawn.height}px"
                        data-testid="brickScreenTapMark"
                    >
                        {#if mark.ringing}<span class="bsv-ring" />{/if}
                        <svg class="bsv-arrow" viewBox="0 0 16 22" width="14" height="19" aria-hidden="true"
                            ><path
                                d="M1 1v17l4.5-4 2.8 7 3-1.2-2.8-6.8h6z"
                                fill="#fff"
                                stroke="#000"
                                stroke-width="1.2"
                            /></svg
                        >
                        {#if mark.right && mark.ringing}<span class="bsv-label"
                                >{$LL.chat.brick.screenTouch.rightClick()}</span
                            >{/if}
                    </span>
                {/if}
                {#if !inControl && live}
                    <span class="bsv-pill start" data-testid="brickScreenWatchingLabel"
                        ><IconEye font-size="14" />{$LL.chat.brick.screenTouch.watching()}</span
                    >
                {/if}
                {#if zoomed}
                    <button
                        type="button"
                        class="bsv-pill end"
                        data-testid="brickScreenFit"
                        on:click={() => (view = FIT)}
                        ><IconAspectRatio font-size="14" />{inControl
                            ? $LL.chat.brick.screenTouch.fit()
                            : $LL.chat.brick.screenTouch.fitZoom({ zoom: zoomText(view.zoom) })}</button
                    >
                    {#if !inControl}
                        <span class="bsv-map" data-testid="brickScreenMap" aria-hidden="true">
                            <canvas
                                bind:this={map}
                                width={MAP_WIDTH}
                                height={Math.round((MAP_WIDTH * content.height) / content.width)}
                            />
                            <span
                                class="bsv-seen"
                                style="left: {share.left * 100}%; top: {share.top * 100}%; width: {share.width *
                                    100}%; height: {share.height * 100}%"
                            />
                        </span>
                    {/if}
                {/if}
            {/if}
            {#if !live}
                <div class="bsv-wait" data-testid="brickScreenConnecting">
                    <IconLoader2 font-size="22" class="bsv-spin" />
                </div>
            {/if}
        </div>
        {#if handheld && !zoomed}<slot name="under" />{/if}
    </div>
    {#if handheld}
        <textarea
            class="bsv-keys"
            bind:this={keyBox}
            aria-label={$LL.chat.brick.screenTouch.typingBox({ name: brickName })}
            tabindex="-1"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
            data-testid="brickScreenKeys"
            on:input={input}
            on:keydown={keydown}
            on:focus={() => onKeyboard(true)}
            on:blur={() => onKeyboard(false)}
        />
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
    .bsv-space,
    .bsv-box {
        width: 100%;
        height: 100%;
    }
    .bsv-box {
        position: relative;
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

    /* A phone: the box hugs the picture at the top of the space, so there are no black bands around it */
    .handheld {
        background: transparent;
    }
    .handheld .bsv-space {
        display: flex;
        flex-direction: column;
        gap: 10px;
        overflow: hidden;
    }
    .handheld .bsv-box {
        flex: none;
        overflow: hidden;
        min-height: 120px;
        border-radius: 12px;
        background: #0a0814;
    }
    .handheld .bsv-box.ctl::after {
        content: "";
        position: absolute;
        inset: 0;
        border: 2px solid #8629fc;
        border-radius: inherit;
        pointer-events: none;
    }
    .handheld .bsv-target {
        inset: 0 auto auto 0;
    }
    .bsv-touch {
        position: absolute;
        inset: 0;
        /* The fingers are the screen's here: the chat sheet never drags and the page never zooms */
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
        -webkit-touch-callout: none;
    }
    .bsv-pill {
        position: absolute;
        top: 8px;
        display: flex;
        align-items: center;
        gap: 6px;
        min-height: 28px;
        margin: 0;
        padding: 3px 10px;
        border: 0;
        border-radius: 999px;
        background: rgb(12 10 24 / 0.85);
        color: #fff;
        font: inherit;
        font-size: 12px;
        font-weight: 700;
    }
    .bsv-pill.start {
        left: 8px;
        pointer-events: none;
    }
    .bsv-pill.end {
        right: 8px;
        cursor: pointer;
    }
    /* The picture is never mirrored; the words over it read the way the language does */
    :global([dir="rtl"]) .bsv-pill {
        direction: rtl;
    }
    :global([dir="rtl"]) .bsv-pill.start {
        right: 8px;
        left: auto;
    }
    :global([dir="rtl"]) .bsv-pill.end {
        right: auto;
        left: 8px;
    }
    /* A 44px target around the small chip */
    .bsv-pill.end::before {
        content: "";
        position: absolute;
        inset: -8px;
    }
    .bsv-map {
        position: absolute;
        right: 8px;
        bottom: 8px;
        display: block;
        width: 84px;
        overflow: hidden;
        border: 1px solid rgb(255 255 255 / 0.5);
        border-radius: 6px;
        background: #0a0814;
        line-height: 0;
        pointer-events: none;
    }
    .bsv-map canvas {
        width: 100%;
        height: auto;
    }
    .bsv-seen {
        position: absolute;
        border: 1.5px solid #8629fc;
        background: rgb(134 41 252 / 0.25);
    }
    .bsv-mark {
        position: absolute;
        width: 0;
        height: 0;
        pointer-events: none;
    }
    .bsv-ring {
        position: absolute;
        left: -20px;
        top: -20px;
        width: 40px;
        height: 40px;
        border: 2px solid #8629fc;
        border-radius: 50%;
        background: rgb(134 41 252 / 0.3);
    }
    .bsv-arrow {
        position: absolute;
        left: -1px;
        top: -1px;
    }
    .bsv-label {
        position: absolute;
        left: 16px;
        top: 16px;
        padding: 2px 8px;
        border-radius: 999px;
        background: rgb(12 10 24 / 0.9);
        font-size: 11px;
        font-weight: 700;
        white-space: nowrap;
    }
    /* Out of sight but real: a phone opens its keyboard only for a text box that is on the page. 16px keeps iOS from zooming in */
    .bsv-keys {
        position: absolute;
        left: 0;
        bottom: 0;
        width: 1px;
        height: 1px;
        margin: 0;
        padding: 0;
        border: 0;
        opacity: 0;
        font-size: 16px;
        resize: none;
        pointer-events: none;
    }
</style>
