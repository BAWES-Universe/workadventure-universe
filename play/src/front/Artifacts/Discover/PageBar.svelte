<script lang="ts">
    import { onDestroy } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { savedWords } from "../../../i18n/savedGallery";
    import { intoTop } from "./top";
    import { IconChevronLeft } from "@wa-icons";
    import "./Saved/saved.css";

    /**
     * What the window's bar shows while a page is open: the way back, the page's name, and what it can do (its menu or
     * share, in the slot). A page with a picture on top has no bar: the same buttons sit on the picture.
     */
    export let back: () => void;
    export let name = "";
    export let picture = false;
    /** The page's own big title. The bar says the name only once that has scrolled away. */
    export let title: HTMLElement | undefined = undefined;

    $: w = savedWords($locale);
    let inView = false;
    let observer: IntersectionObserver | undefined;
    $: watch(title);
    function watch(element: HTMLElement | undefined) {
        observer?.disconnect();
        observer = undefined;
        inView = !!element && typeof IntersectionObserver !== "undefined";
        if (!element || typeof IntersectionObserver === "undefined") return;
        observer = new IntersectionObserver((entries) => (inView = !!entries[entries.length - 1]?.isIntersecting), {
            root: element.closest(".list"),
        });
        observer.observe(element);
    }
    onDestroy(() => observer?.disconnect());
</script>

<div class="home">
    <div
        class="saved-gallery page-top ph-no-capture"
        class:quiet={inView}
        data-picture={picture ? "" : undefined}
        dir={$locale.startsWith("ar") ? "rtl" : "ltr"}
        use:intoTop={"page"}
    >
        <button type="button" class="back" data-testid="savedBack" aria-label={w.back} title={w.back} on:click={back}>
            <span class="arrow" aria-hidden="true"><IconChevronLeft font-size="24" /></span>
        </button>
        <h2><bdi>{picture || inView ? "" : name}</bdi></h2>
        <slot />
    </div>
</div>

<style>
    /* The box the bar is moved out of takes no room of its own */
    .home {
        display: contents;
    }
    .page-top {
        display: flex;
        flex: 1;
        align-items: center;
        gap: 6px;
        min-width: 0;
    }
    .page-top h2 {
        flex: 1;
        min-width: 0;
        margin: 0;
        overflow: hidden;
        font-size: 18px;
        white-space: nowrap;
        text-overflow: ellipsis;
    }
    .page-top .back,
    .page-top :global(button.round),
    .page-top :global(button.icon) {
        display: grid;
        flex: none;
        place-items: center;
        width: 44px;
        height: 44px;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: none;
    }
    /* On a picture the buttons carry their own dark ground */
    .page-top[data-picture] .back,
    .page-top[data-picture] :global(button.icon) {
        background: #0f0d15b8;
    }
    .arrow {
        display: flex;
    }
    /* What Share says (copied, or the address to copy by hand) goes under the buttons */
    .page-top[data-picture] {
        flex-wrap: wrap;
    }
    .page-top[data-picture] :global(p) {
        flex: 1 1 100%;
        margin: 0;
        padding: 6px 10px;
        border-radius: 10px;
        background: #0f0d15e6;
        pointer-events: auto;
    }
    .page-top[dir="rtl"] .arrow {
        transform: rotate(180deg);
    }
</style>
