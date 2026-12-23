<script lang="ts">
    import { phonePageStore, placesAboveChatsStore } from "../../Home/HomePhone";
    import PlaceWindows from "./PlaceWindows.svelte";

    /** The places with people in them, above the chats of an upright phone. It is there before the room is, or without it. */
</script>

{#if $placesAboveChatsStore}
    <div class="places-above uh" style="height: {$phonePageStore.top}px" data-testid="placesAboveChats">
        <PlaceWindows />
    </div>
{/if}

<style>
    .places-above {
        position: fixed;
        inset: 0 0 auto;
        z-index: 1;
        padding-top: env(safe-area-inset-top, 0px);
        background: #14121e;
        pointer-events: auto;
    }
    /* The chats below have round corners: this goes on behind them. */
    .places-above::after {
        content: "";
        position: absolute;
        inset: 100% 0 auto;
        height: 30px;
        background: inherit;
    }
    .places-above :global(.live-head) {
        margin: 8px 16px;
    }
    .places-above :global(.uh-shelf) {
        padding-bottom: 0;
    }
</style>
