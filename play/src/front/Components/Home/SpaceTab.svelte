<script lang="ts">
    import { homeUniverseStore } from "../../Home/HomeUniverse";
    import SpacePage from "./SpacePage.svelte";
    import UniversePage from "./UniversePage.svelte";

    /** Where to go: every place of yours, or the one universe that is open. */
</script>

{#if $homeUniverseStore}
    {#key $homeUniverseStore.id}
        <UniversePage universe={$homeUniverseStore} />
    {/key}
{:else}
    <SpacePage />
{/if}
