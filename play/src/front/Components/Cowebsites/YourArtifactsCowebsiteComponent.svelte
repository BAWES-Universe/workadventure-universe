<script lang="ts">
    import { onMount } from "svelte";
    import { yourArtifactsList } from "../../Artifacts/chatArtifactsList";
    import WindowTop from "../../Artifacts/Discover/WindowTop.svelte";

    /**
     * Yours in the window (game #1609): the bar at the top, over the gallery the container puts into the list below. What
     * you made shows there as cards on your page. The list read here is what Yours' "Continue with your Brick" works from.
     */
    export let visible: boolean;

    const list = yourArtifactsList();

    // Coming back to this tab: what was made in the meantime is counted again
    let wasVisible = visible;
    $: if (visible !== wasVisible) {
        wasVisible = visible;
        if (visible && $list.loaded) list.refresh().catch((error) => console.error(error));
    }

    onMount(() => {
        if (!$list.loaded && !$list.loading) list.refresh().catch((error) => console.error(error));
    });

    // Escape inside a page goes one step back, as its arrow does; with no page open the window has the key as before
    function onKeyDown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if ((event.target as Element | null)?.closest?.("input, textarea, select, dialog")) return;
        // A card's open menu takes the key first: it closes and keeps the page
        if (event.currentTarget.querySelector('.actions [aria-expanded="true"]')) return;
        const back = event.currentTarget.querySelector<HTMLElement>(
            '.page-slot > :last-child [data-testid="savedBack"]'
        );
        if (!back) return;
        event.preventDefault();
        back.click();
    }
</script>

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="your-artifacts" class:hidden={!visible} data-testid="yourArtifacts" on:keydown={onKeyDown}>
    <WindowTop />
    <div class="list">
        <!-- The gallery is put here by the container. -->
        <span hidden data-gallery-anchor />
    </div>
</div>

<style>
    .your-artifacts {
        position: relative;
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        color: #fff;
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .hidden {
        display: none;
    }
    /* Under the row, as an artifact's page sits under its row */
    .list {
        flex: 1;
        min-height: 0;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        gap: 12px;
        padding: 12px 16px 16px;
        overflow-y: auto;
        background: #0a0814;
    }
</style>
