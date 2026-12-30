<script lang="ts">
    import { createEventDispatcher, onMount, tick } from "svelte";
    import { writable } from "svelte/store";
    import { locale } from "../../../../i18n/i18n-svelte";
    import {
        readSlides,
        SlideError,
        type SlideFailure,
        type Slides,
        type SlideMatch,
    } from "../../../FileViewer/slides";
    import { listenForPinch } from "../../../FileViewer/pinchGesture";
    import { slideLabels } from "../../../FileViewer/slidesStrings";
    import type { ViewerController, ViewerView } from "../../../FileViewer/viewerController";
    import FileViewerOpening from "./FileViewerOpening.svelte";

    export let bytes: ArrayBuffer;
    export let name: string;
    export let compact: boolean;
    export let controller: ViewerController | undefined = undefined;
    export let view: ViewerView | undefined = undefined;

    const dispatch = createEventDispatcher<{ loaded: { pageCount: number }; failed: SlideFailure }>();
    const abort = new AbortController();
    const thumbs = writable(view?.thumbs ?? true);
    const pages = writable({ page: view?.slide ?? 1, count: 0 });
    const matches = writable<{ current: number; total: number } | undefined>(undefined);
    const zoomPercent = writable(typeof view?.zoom === "number" ? view.zoom : 100);
    let results: SlideMatch[] = [];
    let hit: SlideMatch | undefined;
    let deck: Slides | undefined;
    let area: HTMLDivElement;
    let rail: HTMLElement | undefined;
    let width = 0;
    let height = 0;
    let focused = 0;

    $: labels = slideLabels($locale);
    $: numbers = Array.from({ length: $pages.count }, (_, i) => i + 1);
    $: ratio = deck ? deck.width / deck.height : 1;
    $: fit = compact ? width - 24 : Math.min(width - 48, (height - 48) * ratio);
    $: fitted = (Math.max(0, fit) * $zoomPercent) / 100;
    $: if (fitted > 0 && deck) void restorePosition(fitted);

    export function getView(): ViewerView | undefined {
        return deck ? { slide: $pages.page, zoom: $zoomPercent, thumbs: $thumbs } : undefined;
    }

    async function restorePosition(expected: number) {
        await tick();
        if (area && fitted === expected && !abort.signal.aborted) go($pages.page);
    }

    function select(page: number) {
        if (page !== $pages.page) $pages = { ...$pages, page };
        const button = rail?.children[page - 1] as HTMLElement | undefined;
        if (
            rail &&
            button &&
            (button.offsetTop < rail.scrollTop ||
                button.offsetTop + button.offsetHeight > rail.scrollTop + rail.clientHeight)
        ) {
            rail.scrollTop = button.offsetTop;
        }
    }

    function go(page: number) {
        const next = Math.min(Math.max(1, page), $pages.count);
        const article = area?.children[next - 1] as HTMLElement | undefined;
        if (!article) return;
        select(next);
        area.scrollTop = article.offsetTop;
    }

    function followScroll() {
        if (!area.clientHeight || !deck) return;
        // Where each slide starts, as go() scrolls to it: a height rounded to whole pixels would add up to a wrong slide.
        // A scroll can stop part of a pixel short.
        const anchor = (compact ? area.scrollTop : area.scrollTop + area.clientHeight / 2) + 1;
        const articles = Array.from(area.children) as HTMLElement[];
        let page = 1;
        while (page < articles.length && articles[page].offsetTop <= anchor) page++;
        select(Math.min(deck.count, page));
    }

    function onKey(event: KeyboardEvent) {
        if (event.altKey || event.metaKey || event.ctrlKey) return;
        switch (event.key) {
            case "PageUp":
            case "ArrowUp":
                go($pages.page - 1);
                break;
            case "PageDown":
            case "ArrowDown":
                go($pages.page + 1);
                break;
            case "Home":
                go(1);
                break;
            case "End":
                go($pages.count);
                break;
            default:
                return;
        }
        event.preventDefault();
        event.stopPropagation();
    }

    function zoom(factor: number) {
        // Same limits and steps as the Word viewer. The pinch and toolbar update a single scale.
        $zoomPercent = Math.max(50, Math.min(500, Math.round($zoomPercent * factor)));
    }

    function focusMatch(index: number) {
        if (!results.length) return;
        focused = (index + results.length) % results.length;
        hit = results[focused];
        go(hit.page);
        matches.set({ current: focused + 1, total: results.length });
        void tick().then(() => area?.querySelector(".match")?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    }

    function clearSearch() {
        results = [];
        hit = undefined;
        matches.set(undefined);
    }

    function failed(error: unknown) {
        if (abort.signal.aborted) return;
        abort.abort();
        dispatch("failed", error instanceof SlideError ? error.reason : "invalid");
    }

    /** Allocate only the frames that are on screen, including thumbnails. The sandbox has no permissions. */
    function preview(host: HTMLSpanElement, page: number) {
        const model = deck;
        if (!model) return {};
        const width = model.width;
        let frame: HTMLIFrameElement | undefined;
        let generation = 0;

        function resize() {
            if (frame) frame.style.transform = `scale(${host.clientWidth / width})`;
        }

        const size = new ResizeObserver(resize);
        size.observe(host);
        const visibility = new IntersectionObserver((entries) => {
            const version = ++generation;
            if (!entries[entries.length - 1].isIntersecting) {
                frame?.remove();
                frame = undefined;
                return;
            }
            if (frame) return;
            model
                .render(page)
                .then((html) => {
                    if (version !== generation || abort.signal.aborted) return;
                    frame = document.createElement("iframe");
                    frame.title = labels.slide(page);
                    frame.setAttribute("sandbox", "");
                    frame.tabIndex = -1;
                    frame.style.cssText = `display:block;border:0;pointer-events:none;transform-origin:top left;width:${model.width}px;height:${model.height}px`;
                    frame.srcdoc = html;
                    host.append(frame);
                    resize();
                })
                .catch(failed);
        });
        visibility.observe(host);
        return {
            destroy() {
                generation++;
                size.disconnect();
                visibility.disconnect();
                frame?.remove();
            },
        };
    }

    onMount(() => {
        let stopPinch: (() => void) | undefined;
        readSlides(bytes, abort.signal)
            .then(async (result) => {
                if (abort.signal.aborted) return;
                deck = result;
                pages.set({ page: Math.min($pages.page, deck.count), count: deck.count });
                controller = {
                    pages,
                    zoomPercent,
                    zoomIn: () => zoom(1.25),
                    zoomOut: () => zoom(1 / 1.25),
                    pageList: { shown: thumbs, toggle: () => thumbs.update((shown) => !shown) },
                    search: {
                        matches,
                        clear: clearSearch,
                        find: (query) => {
                            clearSearch();
                            results = result.find(query);
                            if (results.length) focusMatch(0);
                            else if (query.trim()) matches.set({ current: 0, total: 0 });
                        },
                        next: (backwards) => focusMatch(focused + (backwards ? -1 : 1)),
                    },
                };
                dispatch("loaded", { pageCount: deck.count });
                await tick();
                if (!abort.signal.aborted) stopPinch = listenForPinch(area, zoom);
            })
            .catch(failed);
        return () => {
            abort.abort();
            stopPinch?.();
        };
    });
</script>

<div class="slides" class:compact data-testid="fileViewerSlides">
    {#if deck}
        {#if !compact && $thumbs}
            <nav aria-label={labels.list} bind:this={rail}>
                {#each numbers as page (page)}
                    <button
                        type="button"
                        aria-current={$pages.page === page ? "page" : undefined}
                        aria-label={labels.slide(page)}
                        on:click={() => go(page)}
                    >
                        <span aria-hidden="true" class="canvas" style:aspect-ratio={ratio} use:preview={page} />
                    </button>
                {/each}
            </nav>
        {/if}
        <!-- A keyboard scroll region whose arrows and Page Up/Down go to a whole slide. -->
        <!-- svelte-ignore a11y-no-noninteractive-tabindex a11y-no-noninteractive-element-interactions -->
        <div
            class="area"
            role="region"
            aria-label={name}
            tabindex="0"
            bind:this={area}
            bind:clientWidth={width}
            bind:clientHeight={height}
            on:scroll={followScroll}
            on:keydown={onKey}
        >
            {#each numbers as page (page)}
                <article aria-label={labels.slide(page)}>
                    <span class="canvas" style:width="{fitted}px" style:aspect-ratio={ratio} use:preview={page}>
                        {#if hit?.page === page}
                            <span
                                class="match"
                                style:left="{(100 * hit.bounds.x) / deck.width}%"
                                style:top="{(100 * hit.bounds.y) / deck.height}%"
                                style:width="{(100 * hit.bounds.w) / deck.width}%"
                                style:height="{(100 * hit.bounds.h) / deck.height}%"
                            />
                        {/if}
                    </span>
                </article>
            {/each}
        </div>
        <span class="slide-pill" class:sr-only={compact} aria-live="polite"
            >{labels.progress($pages.page, $pages.count)}</span
        >
    {:else}
        <FileViewerOpening />
    {/if}
</div>

<style>
    .slides {
        position: relative;
        flex: 1;
        min-height: 0;
        display: flex;
        direction: ltr;
        background: #3a3950;
    }
    nav {
        position: relative;
        width: clamp(94px, 16%, 160px);
        box-sizing: border-box;
        flex: none;
        overflow: auto;
        background: #242335;
        padding: 10px;
    }
    button {
        display: block;
        padding: 0;
        background: none;
        border: 3px solid transparent;
        border-radius: 6px;
        width: 100%;
        /* https://www.w3.org/WAI/WCAG21/Understanding/target-size.html */
        min-height: 44px;
        margin-bottom: 6px;
        cursor: pointer;
    }
    button[aria-current] {
        border-color: #ae91fc;
    }
    button:focus-visible,
    .area:focus-visible {
        outline: 2px solid white;
        outline-offset: -2px;
    }
    .area {
        position: relative;
        flex: 1;
        min-width: 0;
        overflow: auto;
        touch-action: pan-x pan-y;
    }
    article {
        display: flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        min-height: 100%;
        padding: 24px;
        width: max-content;
        min-width: 100%;
    }
    .compact article {
        min-height: 0;
        padding: 12px 12px 0;
    }
    .compact article:last-child {
        padding-bottom: 12px;
    }
    .canvas {
        position: relative;
        display: block;
        overflow: hidden;
        background: white;
        border-radius: 4px;
        flex: none;
    }
    .match {
        position: absolute;
        z-index: 1;
        background: #ffe16555;
        box-shadow: inset 0 0 0 2px #f89a16;
        pointer-events: none;
    }
    .slide-pill {
        position: absolute;
        bottom: 16px;
        left: 50%;
        transform: translateX(-50%);
        border-radius: 20px;
        background: #19182b;
        padding: 8px 14px;
        color: white;
        font-size: 12px;
        line-height: 1.2;
        pointer-events: none;
    }
    .sr-only {
        left: -100vw;
        width: 1px;
        height: 1px;
        overflow: hidden;
    }
</style>
