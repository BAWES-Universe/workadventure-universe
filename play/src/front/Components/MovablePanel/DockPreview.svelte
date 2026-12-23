<script lang="ts">
    import { dockPreviewStore } from "./PanelPlaceStore";
</script>

{#if $dockPreviewStore}
    <!-- Under both panels (the main layout is z-10, the chat 2000), over the map only. -->
    <div
        data-testid="dockPreview"
        aria-hidden="true"
        class="dock-preview absolute z-[9] pointer-events-none"
        style="left: {$dockPreviewStore.x}px; top: {$dockPreviewStore.y}px; width: {$dockPreviewStore.width}px; height: {$dockPreviewStore.height}px;"
    />
{/if}

<style>
    .dock-preview {
        border: 2px dashed #a78bfa;
        border-radius: 24px;
        background: rgb(124 58 237 / 0.22);
    }
</style>
