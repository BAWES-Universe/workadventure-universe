<script lang="ts">
    import { getListedArtifact } from "./api";
    import Actions from "./Actions.svelte";

    export let id: string;
    export let version: number;
    $: detail = getListedArtifact(id);
</script>

{#await detail then result}
    {#if result.item.version === version}
        <Actions card={result.item} />
    {/if}
{:catch}
    <!-- The existing page and version controls still work if the listing is absent or offline. -->
{/await}
