<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { livePeopleCountStore } from "../../Home/LivePlaces";

    /** Over the live places, wherever they are: what they are, how many people there are in all, and every one of them. */
</script>

<div class="uh-sh live-head" data-testid="liveHead">
    {#if $livePeopleCountStore > 0}
        <span class="uh-dot" aria-hidden="true" />
        <h3>{$LL.home.space.liveNow()}</h3>
        <span class="uh-mut" data-testid="liveCount">{$LL.home.space.peopleCount($livePeopleCountStore)}</span>
    {:else}
        <h3>{$LL.home.place.quiet()}</h3>
    {/if}
    <button
        type="button"
        aria-label={$LL.home.space.seeAllLive()}
        data-testid="liveSeeAll"
        on:click={() => homeSheetStore.set({ kind: "live", only: "all" })}>{$LL.home.space.seeAll()}</button
    >
</div>

<style>
    .live-head .uh-mut {
        flex: none;
        font-size: 13px;
    }
</style>
