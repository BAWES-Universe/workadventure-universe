<script lang="ts">
    import { onMount } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import { inDiscover } from "../../Artifacts/Discover/open";
    import { libraryHeader } from "../../Artifacts/Library/state";
    import { fill, libraryWords } from "../../../i18n/library";
    import { YOUR_ARTIFACTS_ICON, YOUR_ARTIFACTS_ICON_BACKGROUND } from "../../Artifacts/artifactBadge";
    import { yourArtifactsList } from "../../Artifacts/chatArtifactsList";
    import OpenHereRow from "../EmbedScreens/OpenHereRow.svelte";
    import OpenHereItemIcon from "../EmbedScreens/OpenHereItemIcon.svelte";
    import { wordsFor } from "../../../i18n/dailyPublishing";

    /**
     * Yours in the window (game #1609): the header row, over the gallery the container puts into the list below. What you
     * made shows there as cards on your page. The list read here gives the header its count.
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
</script>

<div class="your-artifacts" class:hidden={!visible} data-testid="yourArtifacts">
    <OpenHereRow
        name={$libraryHeader
            ? libraryWords($locale).title
            : $inDiscover
            ? discoverWords($locale).title
            : wordsFor($locale).yours}
        line={$libraryHeader
            ? $libraryHeader.team
                ? fill(libraryWords($locale).line, { team: $libraryHeader.team })
                : undefined
            : $inDiscover
            ? discoverWords($locale).line
            : $LL.chat.artifacts.yoursLine({ count: $list.total })}
    >
        <span slot="icon">
            {#if $libraryHeader}
                <span class="discovery library">
                    <svg
                        width="22"
                        height="22"
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.8"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                    >
                        <path d="M4 5h4v14H4zM10 5h4v14h-4zM16.5 5.5l3.5 13.3" />
                    </svg>
                </span>
            {:else if $inDiscover}
                <span class="discovery">
                    <svg
                        width="22"
                        height="22"
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.8"
                        stroke-linejoin="round"
                    >
                        <circle cx="12" cy="12" r="9" /><path d="m16 8-2.4 5.6L8 16l2.4-5.6Z" />
                    </svg>
                </span>
            {:else}
                <OpenHereItemIcon src={YOUR_ARTIFACTS_ICON} background={YOUR_ARTIFACTS_ICON_BACKGROUND} />
            {/if}
        </span>
    </OpenHereRow>
    <div class="list">
        <!-- The gallery is put here by the container. -->
        <span hidden data-gallery-anchor />
    </div>
</div>

<style>
    .discovery {
        display: grid;
        place-items: center;
        width: 36px;
        height: 36px;
        border-radius: 10px;
        background: linear-gradient(120deg, #8128ff, #4654fa);
    }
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
